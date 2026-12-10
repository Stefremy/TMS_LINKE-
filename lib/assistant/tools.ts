import "server-only"
import type { SupabaseClient } from "@supabase/supabase-js"
import { getShipmentStatusConfig } from "@/lib/status-helpers"

/**
 * Read-only tools Linko may call. Every query is bound to the client authorized for this chat
 * (`scope`), never to anything the model sends, so he can only ever see that client's shipments.
 * Prices, costs and internal fields are never returned.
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
]

type Row = { id: string; tracking_number: string | null; carrier_tracking_number: string | null; status: string | null; ops_substatus: string | null
  recipient_name: string | null; recipient_zip4: string | null; recipient_zip3: string | null; service_type: string | null; carrier_code: string | null; created_at: string; updated_at: string | null }
const COLUMNS = "id, tracking_number, carrier_tracking_number, status, ops_substatus, recipient_name, recipient_zip4, recipient_zip3, service_type, carrier_code, created_at, updated_at"
const when = (iso: string | null) => iso ? new Intl.DateTimeFormat("pt-PT", { dateStyle: "short", timeStyle: "short", timeZone: "Europe/Lisbon" }).format(new Date(iso)) : null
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
    const limit = Math.min(Math.max(Number.parseInt(String(args.limite || 5), 10) || 5, 1), 10)
    const { data, error } = await db.from("shipments").select(COLUMNS).eq("tenant_id", scope.tenant).eq("client_id", scope.client)
      .order("created_at", { ascending: false }).limit(100)
    if (error) throw new Error("shipments list failed")
    const state = typeof args.estado === "string" ? args.estado : "", who = fold(args.destinatario)
    const rows = ((data || []) as Row[]).map(summary)
      .filter(s => (!state || s.estado === state) && (!who || fold(s.destinatario).includes(who))).slice(0, limit)
    return JSON.stringify({ total: rows.length, nota: "Só os 100 envios mais recentes são pesquisados.", envios: rows })
  }
  return JSON.stringify({ erro: "Ferramenta desconhecida." })
}
