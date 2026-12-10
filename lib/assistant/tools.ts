import "server-only"
import type { SupabaseClient } from "@supabase/supabase-js"
import { getShipmentStatusConfig } from "@/lib/status-helpers"
import { loadClientCodPage } from "@/lib/services/reembolsos/client-cod-payout"
import { codStage, COD_STAGES } from "@/lib/services/reembolsos/client-cod"
import { loadInvoiceCredits, invoiceCreditSummary } from "@/lib/billing/credit-notes/balances"
import { isPartiallyPaid } from "@/lib/billing/partial-payments"
import { PICKUP_REQUEST_ACTION, pickupWhen } from "@/lib/pickup-request-notifications"
import type { BillingStatement } from "@/lib/billing/types"
import type { ClientPickupRequest } from "@/lib/client-pickup-requests"

/**
 * Read-only tools Linko may call. Every query is bound to the client authorized for this chat
 * (`scope`), never to anything the model sends, so he can only ever see that client's shipments.
 * Shipment prices, costs and internal fields are never returned; the client's own invoices and COD amounts are.
 */
export type LinkoToolScope = { tenant: string; client: string }

const STATUS_OPTIONS = ["Aguarda Entrada", "Em Trânsito", "Em Distribuição", "PUDO", "Entregue", "Entregue (PUDO)", "Incidência", "Devolvido", "Anulado"]

export const LINKO_TOOLS = [
  {
    name: "consultar_envio",
    description: "Estado atual, destinatário e últimos eventos de rastreio de UM envio deste cliente, pelo número da guia (ex.: LTK1234567) ou pelo código da transportadora (ex.: DA123456789PT).",
    input_schema: { type: "object", properties: { codigo: { type: "string", description: "Número da guia ou código de rastreio" } }, required: ["codigo"] },
  },
  {
    name: "listar_envios",
    description: "Últimos envios deste cliente (mais recentes primeiro), opcionalmente só num estado ou para um destinatário. Usar quando o cliente não sabe o número da guia.",
    input_schema: {
      type: "object",
      properties: {
        estado: { type: "string", enum: STATUS_OPTIONS },
        destinatario: { type: "string", description: "Parte do nome do destinatário" },
        limite: { type: "integer", minimum: 1, maximum: 10 },
      },
    },
  },
  {
    name: "consultar_reembolsos",
    description: "Cobranças (reembolsos à cobrança) deste cliente: quanto está disponível para pedir, quanto já foi pedido e aguarda transferência, quantos envios estão em cada fase e os últimos pedidos de reembolso.",
    input_schema: { type: "object", properties: {} },
  },
  {
    name: "consultar_faturas",
    description: "Faturas deste cliente (mais recentes primeiro): número, período, data, vencimento, valor, valor em dívida e se está paga. Inclui o total em dívida.",
    input_schema: { type: "object", properties: { limite: { type: "integer", minimum: 1, maximum: 10 } } },
  },
  {
    name: "consultar_recolhas",
    description: "Pedidos de recolha deste cliente (mais recentes primeiro): dia e período, estado, transportadora e referência.",
    input_schema: { type: "object", properties: { limite: { type: "integer", minimum: 1, maximum: 10 } } },
  },
]

type Row = { id: string; tracking_number: string | null; carrier_tracking_number: string | null; status: string | null; ops_substatus: string | null
  recipient_name: string | null; recipient_zip4: string | null; recipient_zip3: string | null; service_type: string | null; carrier_code: string | null; created_at: string; updated_at: string | null }
const COLUMNS = "id, tracking_number, carrier_tracking_number, status, ops_substatus, recipient_name, recipient_zip4, recipient_zip3, service_type, carrier_code, created_at, updated_at"
const when = (iso: string | null) => iso ? new Intl.DateTimeFormat("pt-PT", { dateStyle: "short", timeStyle: "short", timeZone: "Europe/Lisbon" }).format(new Date(iso)) : null
const euros = (cents: number) => `${(cents / 100).toFixed(2).replace(".", ",")} €`
const day = (iso: string | null | undefined) => iso ? iso.slice(0, 10).split("-").reverse().join("/") : undefined
const limitOf = (args: Record<string, unknown>) => Math.min(Math.max(Number.parseInt(String(args.limite || 5), 10) || 5, 1), 10)
const PICKUP_STATUS: Record<ClientPickupRequest["status"], string> = { pending: "Pedido enviado, a aguardar confirmação", processing: "Pedido enviado, a aguardar confirmação", completed: "Confirmada na transportadora", cancelled: "Cancelada" }
const fold = (value: unknown) => String(value || "").normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().trim()

function summary(s: Row) {
  return {
    guia: s.tracking_number, codigo_transportadora: s.carrier_tracking_number !== s.tracking_number ? s.carrier_tracking_number : undefined,
    // The database stores "in transit" as entrada_rede / recolhido; the portal shows both as Em Trânsito (see shipment-fetcher).
    estado: getShipmentStatusConfig(["entrada_rede", "recolhido"].includes(s.status || "") ? "em_transito" : s.status, s.ops_substatus).label, transportadora: s.carrier_code === "correos" ? "Correos Express" : "CTT Expresso",
    servico: s.service_type, destinatario: s.recipient_name, codigo_postal: [s.recipient_zip4, s.recipient_zip3].filter(Boolean).join("-") || undefined,
    criado: when(s.created_at), atualizado: when(s.updated_at),
  }
}

async function shipmentByCode(db: SupabaseClient, scope: LinkoToolScope, code: string) {
  for (const column of ["tracking_number", "carrier_tracking_number"]) {
    const { data, error } = await db.from("shipments").select(COLUMNS).eq("tenant_id", scope.tenant).eq("client_id", scope.client)
      .eq(column, code).order("created_at", { ascending: false }).limit(1).maybeSingle()
    if (error) throw new Error("shipments lookup failed")
    if (data) return data as Row
  }
  return null
}

/** Runs one tool call and returns its result as compact JSON text for the model. */
export async function runLinkoTool(db: SupabaseClient, scope: LinkoToolScope, name: string, input: unknown): Promise<string> {
  const args = (input && typeof input === "object" ? input : {}) as Record<string, unknown>
  if (name === "consultar_envio") {
    const code = String(args.codigo || "").replace(/\s+/g, "").toUpperCase()
    if (!/^[A-Z0-9-]{4,40}$/.test(code)) return JSON.stringify({ erro: "Código inválido. Peça ao cliente o número da guia." })
    const shipment = await shipmentByCode(db, scope, code)
    if (!shipment) return JSON.stringify({ encontrado: false, nota: "Nenhum envio deste cliente com esse código." })
    const { data: events } = await db.from("tracking_events").select("description, timestamp").eq("tenant_id", scope.tenant)
      .eq("shipment_id", shipment.id).order("timestamp", { ascending: false }).limit(6)
    return JSON.stringify({ encontrado: true, ...summary(shipment),
      eventos: (events || []).map(e => ({ quando: when(e.timestamp as string), o_que: String(e.description || "").slice(0, 160) })) })
  }
  if (name === "listar_envios") {
    const limit = limitOf(args)
    const { data, error } = await db.from("shipments").select(COLUMNS).eq("tenant_id", scope.tenant).eq("client_id", scope.client)
      .order("created_at", { ascending: false }).limit(100)
    if (error) throw new Error("shipments list failed")
    const state = typeof args.estado === "string" ? args.estado : "", who = fold(args.destinatario)
    const rows = ((data || []) as Row[]).map(summary)
      .filter(s => (!state || s.estado === state) && (!who || fold(s.destinatario).includes(who))).slice(0, limit)
    return JSON.stringify({ total: rows.length, nota: "Só os 100 envios mais recentes são pesquisados.", envios: rows })
  }
  if (name === "consultar_reembolsos") {
    const page = await loadClientCodPage(db, scope.tenant, scope.client)
    const claimed = new Set(page.payout.history.flatMap(r => r.shipmentIds)), available = new Set(page.payout.eligible.map(r => r.id))
    const stages = page.rows.map(row => codStage(row, claimed, available))
    return JSON.stringify({
      disponivel_para_pedir: euros(page.payout.availableCents), pedido_a_aguardar_transferencia: euros(page.payout.pendingCents),
      envios_por_fase: COD_STAGES.map(s => ({ fase: s.label, explicacao: s.hint, envios: stages.filter(x => x === s.id).length })).filter(s => s.envios),
      ultimos_pedidos: page.payout.history.slice(-5).reverse().map(r => ({ pedido_em: day(r.createdAt), valor: euros(r.amountCents), envios: r.shipmentIds.length,
        estado: r.state === "paid" ? "Pago" : r.state === "review" ? "Em revisão" : "Solicitado, a aguardar transferência", pago_em: day(r.paidAt) })),
      nota: "Não há data fixa de reembolso: o cliente pede os valores disponíveis em Reembolsos e a Linke transfere depois.",
    })
  }
  if (name === "consultar_faturas") {
    const { data, error } = await db.from("audit_log").select("id, details, created_at").eq("tenant_id", scope.tenant)
      .eq("action", "billing_statement").eq("details->>client_id", scope.client).order("created_at", { ascending: false }).limit(200)
    if (error) throw new Error("statements lookup failed")
    const notes = await loadInvoiceCredits(db, scope.tenant, scope.client)
    const all = (data || []).map(row => ({ ...(row.details as BillingStatement), audit_id: row.id, created_at: (row.details as BillingStatement)?.created_at || row.created_at }))
      .filter(s => s.client_id === scope.client && !s.is_pro_forma).map(s => ({ ...s, ...invoiceCreditSummary(s, "billing_statement", notes) }))
    const owed = all.reduce((sum, s) => sum + Math.round((s.outstanding_value || 0) * 100), 0)
    return JSON.stringify({
      total_em_divida_sem_iva: euros(owed), faturas_em_divida: all.filter(s => (s.outstanding_value || 0) > 0).length,
      faturas: all.slice(0, limitOf(args)).map(s => ({ numero: s.statement_number, // the number the portal shows (moloni_document_number is a bare sequence number)
       
        periodo: s.period_start && s.period_end ? `${day(s.period_start)} a ${day(s.period_end)}` : undefined, data: day(s.invoice_date || s.created_at), vencimento: day(s.due_date),
        envios: s.shipments_count, valor_sem_iva: euros(Math.round(Number(s.total_value || 0) * 100)), em_divida_sem_iva: euros(Math.round((s.outstanding_value || 0) * 100)),
        estado: s.moloni_receipt_pdf || s.status === "paid" || s.outstanding_value === 0 ? "Paga" : isPartiallyPaid(s) ? "Paga em parte" : "Pendente",
        notas_de_credito: s.credit_notes?.map(n => n.number).filter(Boolean) })),
      nota: "Valores das faturas de envios sem IVA. Os PDF (fatura e recibo) descarregam-se em Faturação.",
    })
  }
  if (name === "consultar_recolhas") {
    const { data, error } = await db.from("audit_log").select("details").eq("tenant_id", scope.tenant).eq("action", PICKUP_REQUEST_ACTION)
      .eq("details->>client_id", scope.client).order("created_at", { ascending: false }).limit(limitOf(args))
    if (error) throw new Error("pickup requests lookup failed")
    const rows = (data || []).map(row => row.details as ClientPickupRequest).filter(r => r?.client_id === scope.client && r.pickup)
    return JSON.stringify({ hoje: day(new Date().toISOString()), total: rows.length, recolhas: rows.map(r => ({ pedido: r.reference, quando: pickupWhen(r).label, estado: PICKUP_STATUS[r.status] || r.status,
      transportadora: r.carrier_name, referencia_transportadora: r.carrier_reference, motivo_cancelamento: r.cancel_reason, pedido_em: day(r.created_at) })) })
  }
  return JSON.stringify({ erro: "Ferramenta desconhecida." })
}
