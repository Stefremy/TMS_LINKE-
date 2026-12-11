import "server-only"
import { z } from "zod"
import type { SupabaseClient } from "@supabase/supabase-js"
import { getShipmentStatusConfig } from "@/lib/status-helpers"
import { loadClientCodPage } from "@/lib/services/reembolsos/client-cod-payout"
import { codStage, COD_STAGES } from "@/lib/services/reembolsos/client-cod"
import { loadInvoiceCredits, invoiceCreditSummary } from "@/lib/billing/credit-notes/balances"
import { isPartiallyPaid } from "@/lib/billing/partial-payments"
import { PICKUP_REQUEST_ACTION, pickupWhen } from "@/lib/pickup-request-notifications"
import type { BillingStatement } from "@/lib/billing/types"
import { pickupRequestToday, type ClientPickupRequest } from "@/lib/client-pickup-requests"
import { normalizeOrderPostal } from "@/lib/ecommerce/order-shipment-prefill"
import { requiresShipmentDimensions } from "@/lib/services/shipments/parcel-dimensions"
import { isDestinationPostalReady } from "@/lib/services/shipment-service-options"
import { isShipmentDestinationAvailable } from "@/lib/services/shipment-destination-policy"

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
    name: "preparar_envio",
    description: "Prepara um NOVO envio com os dados que o cliente escreveu. Não cria nada: mostra ao cliente um cartão com os dados e o preço, e só o cliente, depois de conferir, carrega em «Emitir etiqueta». Usa só dados que o cliente escreveu; nunca inventes nem completes moradas, códigos postais ou telefones. Portugal, Espanha e países da UE (o cartão usa a tabela do cliente); fora da UE usa preparar_cotacao_internacional.",
    input_schema: { type: "object", properties: {
      nome: { type: "string", description: "Nome do destinatário" }, morada: { type: "string" }, codigo_postal: { type: "string" }, localidade: { type: "string" },
      pais: { type: "string", description: "Código ISO de 2 letras do país (PT se o cliente não disser)" }, telefone: { type: "string" }, email: { type: "string" },
      peso_kg: { type: "number" }, volumes: { type: "integer", minimum: 1, maximum: 20 }, cobranca_eur: { type: "number", description: "Valor à cobrança, se houver" },
      comprimento_cm: { type: "number" }, largura_cm: { type: "number" }, altura_cm: { type: "number" },
      referencia: { type: "string" }, observacoes: { type: "string" },
    } },
  },
  {
    name: "simular_preco",
    description: "Simula o preço de um envio com a tabela deste cliente. Mostra um cartão com os serviços disponíveis e os preços; tu não sabes nem dizes valores.",
    input_schema: { type: "object", properties: {
      codigo_postal: { type: "string" }, pais: { type: "string", description: "Código ISO de 2 letras do país (PT se o cliente não disser)" }, peso_kg: { type: "number" }, volumes: { type: "integer", minimum: 1, maximum: 20 },
      cobranca_eur: { type: "number" }, comprimento_cm: { type: "number" }, largura_cm: { type: "number" }, altura_cm: { type: "number" },
    }, required: ["codigo_postal", "peso_kg"] },
  },
  {
    name: "preparar_recolha",
    description: "Prepara um pedido de recolha (a transportadora vem buscar as encomendas ao cliente). Não pede nada: mostra ao cliente um cartão com os dados e a morada de recolha, e só o cliente, depois de conferir, carrega em «Enviar pedido à Linke». Usa só dados que o cliente escreveu.",
    input_schema: { type: "object", properties: {
      dia: { type: "string", description: "Dia pretendido: «hoje», «amanhã», AAAA-MM-DD ou DD/MM" },
      transportadora: { type: "string", enum: ["CTT", "Correos"], description: "CTT Expresso se o cliente não disser" },
      volumes: { type: "integer", minimum: 1, maximum: 1000 }, peso_kg: { type: "number", description: "Peso total de todos os volumes" },
      peso_maior_kg: { type: "number", description: "Peso do volume mais pesado (só se houver mais de um volume)" },
      observacoes: { type: "string", description: "Máx. 50 caracteres" },
    } },
  },
  {
    name: "preparar_cotacao_internacional",
    description: "Para envios fora de Portugal e Espanha (ex.: EUA, Brasil, Reino Unido): a Linke não tem preço automático, a equipa faz uma proposta. Mostra ao cliente um cartão que abre o pedido de envio aéreo internacional já preenchido com o país, o peso e as medidas; o cliente completa o destinatário e o conteúdo e envia. Usa só dados que o cliente escreveu.",
    input_schema: { type: "object", properties: {
      pais: { type: "string", description: "Código ISO de 2 letras do país de destino (ex.: US, BR, GB)" }, peso_kg: { type: "number" },
      volumes: { type: "integer", minimum: 1, maximum: 1000 }, comprimento_cm: { type: "number" }, largura_cm: { type: "number" }, altura_cm: { type: "number" },
      codigo_postal: { type: "string" }, localidade: { type: "string" },
    }, required: ["pais"] },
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

/** Draft shown in the chat card. It is only a proposal: the browser prices it and the client emits it through the normal form action. */
export type LinkoDraft = { recipientName: string; recipientAddress: string; recipientPostal: string; recipientCity: string; recipientCountry: string
  recipientPhone: string; recipientEmail: string; weightKg: number; volumesCount: number; lengthCm: number; widthCm: number; heightCm: number
  codValue: number; reference: string; observations: string }
/** Pickup proposal: the browser adds the pickup address and sends it through the same action as the Recolhas page. */
export type LinkoPickupDraft = { date: string; carrier: "ctt_expresso" | "correos_express"; volumes: number; weightKg: number; heaviestWeightKg: number; notes: string }
/** International air quotation: only opens the request form prefilled; the client completes and sends it there. */
export type LinkoQuoteDraft = { country: string; weightKg: number; volumes: number; lengthCm: number; widthCm: number; heightCm: number; postal: string; city: string }
export type LinkoCard = { kind: "envio" | "preco"; draft: LinkoDraft } | { kind: "recolha"; pickup: LinkoPickupDraft } | { kind: "internacional"; quote: LinkoQuoteDraft }

const text = (value: unknown, max: number) => typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : ""
const PHONE = /^\+?[\d\s().-]{7,22}$/ // the shipment form's phone rule
/** Box measurement in cm; under the form's 0.1 cm minimum it is not a measurement. */
const size = (value: unknown, max: number) => { const n = amount(value, max); return n >= 0.1 ? n : 0 }
const amount = (value: unknown, max: number) => { const n = typeof value === "number" ? value : Number.parseFloat(String(value ?? "").replace(",", ".")); return Number.isFinite(n) && n > 0 ? Math.min(Math.round(n * 1000) / 1000, max) : 0 }

/** Builds the card for preparar_envio / simular_preco, or lists what is still missing. */
export function linkoDraft(name: string, args: Record<string, unknown>): { card?: LinkoCard; missing: string[] } {
  const asked = text(args.pais, 40).toUpperCase(), country = asked === "UK" ? "GB" : asked || "PT"
  if (!/^[A-Z]{2}$/.test(country)) return { missing: ["país de destino (código de 2 letras, ex.: FR)"] }
  const draft: LinkoDraft = {
    recipientName: text(args.nome, 100), recipientAddress: text(args.morada, 200), recipientCity: text(args.localidade, 100), recipientCountry: country,
    recipientPostal: normalizeOrderPostal(text(args.codigo_postal, 20), country), recipientPhone: text(args.telefone, 22), recipientEmail: text(args.email, 120),
    weightKg: amount(args.peso_kg, 2000), volumesCount: Math.min(Math.max(Number.parseInt(String(args.volumes ?? 1), 10) || 1, 1), 20),
    lengthCm: size(args.comprimento_cm, 500), widthCm: size(args.largura_cm, 300), heightCm: size(args.altura_cm, 300),
    codValue: Math.round(amount(args.cobranca_eur, 100000) * 100) / 100, reference: text(args.referencia, 100), observations: text(args.observacoes, 500),
  }
  // Customs destinations (outside the EU, Canaries…) are closed for normal shipments: only the air quotation applies.
  if (!isShipmentDestinationAvailable(country, draft.recipientPostal)) return { missing: ["destino com alfândega: não há envio normal; usa preparar_cotacao_internacional"] }
  const missing: string[] = []
  if (!isDestinationPostalReady(country, draft.recipientPostal)) missing.push(country === "PT" ? "código postal completo (0000-000)" : country === "ES" ? "código postal (5 dígitos)" : "código postal completo do destino")
  if (!draft.weightKg) missing.push("peso em kg")
  // Islands and Spain are priced by real measurements (see no-bulk-island rule): never assume them.
  if (requiresShipmentDimensions(country, draft.recipientPostal) && !(draft.lengthCm && draft.widthCm && draft.heightCm)) missing.push("medidas da caixa (comprimento, largura e altura em cm)")
  if (name === "preparar_envio") {
    if (!draft.recipientName) missing.push("nome do destinatário")
    if (!draft.recipientAddress) missing.push("morada")
    if (!draft.recipientCity) missing.push("localidade")
    // Same contact rules as the shipment form: a card must never fail at emission.
    if (draft.recipientPhone && !PHONE.test(draft.recipientPhone)) missing.push("telefone válido do destinatário")
    if (draft.recipientEmail && !z.email().safeParse(draft.recipientEmail).success) missing.push("email válido do destinatário")
    if (!draft.recipientPhone && !draft.recipientEmail) missing.push("telefone ou email do destinatário")
  }
  return missing.length ? { missing } : { missing, card: { kind: name === "preparar_envio" ? "envio" : "preco", draft } }
}

/** Day the client asked for, as YYYY-MM-DD in Lisbon time; "" when it cannot be read. */
export function pickupDay(value: unknown, today = pickupRequestToday()) {
  const raw = fold(value), base = new Date(`${today}T12:00:00Z`)
  const shift = (days: number) => new Date(base.getTime() + days * 86_400_000).toISOString().slice(0, 10)
  if (raw === "hoje") return today
  if (raw === "amanha") return shift(1)
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw
  const m = raw.match(/^(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{4}))?$/)
  if (!m) return ""
  const year = m[3] ? Number(m[3]) : Number(today.slice(0, 4)), date = `${year}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`
  // DD/MM without a year that is already past means next year (e.g. 05/01 asked in December).
  return !m[3] && date < today ? `${year + 1}${date.slice(4)}` : date
}

/** Builds the card for preparar_recolha, or lists what is still missing. */
export function linkoPickup(args: Record<string, unknown>, today = pickupRequestToday()): { card?: LinkoCard; missing: string[] } {
  const date = pickupDay(args.dia, today), volumes = Math.min(Math.max(Number.parseInt(String(args.volumes ?? 1), 10) || 1, 1), 1000)
  const weightKg = amount(args.peso_kg, 20000), heaviestWeightKg = volumes === 1 ? weightKg : amount(args.peso_maior_kg, 20000)
  const missing: string[] = []
  const valid = date && Number.isFinite(Date.parse(`${date}T00:00:00Z`)) && new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) === date
  if (!valid) missing.push("dia da recolha")
  else if (date < today) missing.push("dia da recolha a partir de hoje")
  if (!weightKg) missing.push("peso total em kg")
  if (volumes > 1 && (!heaviestWeightKg || heaviestWeightKg > weightKg)) missing.push("peso do volume mais pesado (até ao peso total)")
  if (missing.length) return { missing }
  return { missing, card: { kind: "recolha", pickup: { date, carrier: fold(args.transportadora).startsWith("correos") ? "correos_express" : "ctt_expresso",
    volumes, weightKg, heaviestWeightKg, notes: text(args.observacoes, 50) } } }
}

/** Builds the card for preparar_cotacao_internacional, or lists what is still missing. */
export function linkoQuote(args: Record<string, unknown>): { card?: LinkoCard; missing: string[] } {
  const country = text(args.pais, 40).toUpperCase() // checked whole: «Estados Unidos» must not become «ES»
  const quote: LinkoQuoteDraft = { country, weightKg: amount(args.peso_kg, 2000), volumes: Math.min(Math.max(Number.parseInt(String(args.volumes ?? 1), 10) || 1, 1), 1000),
    lengthCm: amount(args.comprimento_cm, 500), widthCm: amount(args.largura_cm, 300), heightCm: amount(args.altura_cm, 300), postal: text(args.codigo_postal, 20), city: text(args.localidade, 100) }
  const missing: string[] = []
  if (!/^[A-Z]{2}$/.test(country)) missing.push("país de destino")
  else if (country === "PT" || country === "ES") return { missing: ["Portugal e Espanha não são internacionais: usa simular_preco ou preparar_envio"] }
  if (!quote.weightKg) missing.push("peso em kg")
  return missing.length ? { missing } : { missing, card: { kind: "internacional", quote } }
}

/** Runs one tool call and returns its result as compact JSON text for the model. `onCard` receives a card to show under the answer. */
export async function runLinkoTool(db: SupabaseClient, scope: LinkoToolScope, name: string, input: unknown, onCard?: (card: LinkoCard) => void): Promise<string> {
  const args = (input && typeof input === "object" ? input : {}) as Record<string, unknown>
  if (name === "preparar_envio" || name === "simular_preco") {
    const { card, missing } = linkoDraft(name, args)
    if (!card) return JSON.stringify({ cartao_mostrado: false, faltam: missing, nota: "Pede ao cliente só o que falta, numa frase. Não inventes." })
    onCard?.(card)
    return JSON.stringify({ cartao_mostrado: true, nota: name === "preparar_envio"
      ? "O cartão com os dados e o preço aparece por baixo da tua resposta. Diz numa frase curta para conferir os dados e escolher o serviço, e carregar em «Emitir etiqueta». Não digas preços nem que o envio já foi criado."
      : "O cartão com os serviços e os preços aparece por baixo da tua resposta. Diz numa frase curta que os preços estão no cartão. Não digas valores." })
  }
  if (name === "preparar_cotacao_internacional") {
    const { card, missing } = linkoQuote(args)
    if (!card) return JSON.stringify({ cartao_mostrado: false, faltam: missing, nota: "Pede ao cliente só o que falta, numa frase. Não inventes." })
    onCard?.(card)
    return JSON.stringify({ cartao_mostrado: true, nota: "O cartão aparece por baixo da tua resposta e abre o pedido de envio aéreo internacional já preenchido. Diz numa frase curta que para fora de Portugal e Espanha a Linke faz uma proposta: basta completar o destinatário e o conteúdo e enviar o pedido. A proposta chega em Envio aéreo internacional e na Caixa de Entrada. Não digas preços nem prazos." })
  }
  if (name === "preparar_recolha") {
    const { card, missing } = linkoPickup(args)
    if (!card) return JSON.stringify({ cartao_mostrado: false, hoje: day(pickupRequestToday()), faltam: missing, nota: "Pede ao cliente só o que falta, numa frase. Não inventes." })
    onCard?.(card)
    return JSON.stringify({ cartao_mostrado: true, nota: "O cartão com os dados e a morada de recolha aparece por baixo da tua resposta. Diz numa frase curta para conferir e carregar em «Enviar pedido à Linke». O dia e o período são preferências que a equipa confirma com a transportadora. Não digas que a recolha já foi pedida." })
  }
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
