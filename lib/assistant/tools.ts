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
import { nextPickupDay, pickupDayClosed, pickupRequestToday, type ClientPickupRequest } from "@/lib/client-pickup-requests"
import { normalizeOrderPostal } from "@/lib/ecommerce/order-shipment-prefill"
import { requiresShipmentDimensions } from "@/lib/services/shipments/parcel-dimensions"
import { isDestinationPostalReady } from "@/lib/services/shipment-service-options"
import { isShipmentDestinationAvailable } from "@/lib/services/shipment-destination-policy"
import { lookupPostalCode } from "@/lib/services/geo/postal-code.service"
import { getCttPickupCutoff } from "@/lib/ctt-pickup-cutoff"
import { canInvoiceShipment } from "@/lib/billing/shipment-eligibility"
import { checkAddress } from "./address-check"
import { attachCodFromSnapshots } from "@/lib/services/reembolsos/client-cod-data"
import { storeCod, storeCustomers, storeRhythm, storeZones, type StoreRow } from "./store-insights"
import { addDays, holidayOn, lisbonDay, shortDay, upcomingHolidays, weekday } from "./calendar"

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
    name: "pedir_anulacao",
    description: "O cliente quer anular (cancelar) um envio deste cliente. Tu não anulas nada: mostra um cartão com o envio e o motivo, e só o cliente, depois de conferir, carrega em «Enviar pedido de anulação», que chega à equipa Linke em Pedidos de apoio.",
    input_schema: { type: "object", properties: {
      codigo: { type: "string", description: "Número da guia ou código de rastreio do envio a anular" },
      motivo: { type: "string", description: "Motivo que o cliente indicou (opcional, máx. 300 caracteres)" },
    }, required: ["codigo"] },
  },
  {
    name: "consultar_recolhas",
    description: "Pedidos de recolha deste cliente (mais recentes primeiro): dia e período, estado, transportadora e referência.",
    input_schema: { type: "object", properties: { limite: { type: "integer", minimum: 1, maximum: 10 } } },
  },
  {
    name: "resumo_gastos",
    description: "Resumo dos gastos deste cliente em envios num período: número de envios, total e média por envio (sem IVA, como no Painel), por zona (Continente, Madeira, Açores, Espanha, outros países), os distritos com envio mais caro em média, devoluções e envios em incidência.",
    input_schema: { type: "object", properties: { periodo: { type: "string", enum: ["este_mes", "mes_passado", "ultimos_30_dias", "este_ano"], description: "este_mes se o cliente não disser" } } },
  },
  {
    name: "analisar_loja",
    description: "Análise da loja deste cliente com os envios dele (só leitura). tema: «clientes» (melhores clientes, quem repete compra, quem devolve mais), «zonas» (distritos/países com mais envios, onde está a crescer, onde há mais devoluções e incidências), «ritmo» (este período vs. o anterior: envios, gastos sem IVA e devoluções; dia da semana com mais envios) ou «cobrancas» (total à cobrança por mês e taxa de cobranças devolvidas).",
    input_schema: { type: "object", properties: {
      tema: { type: "string", enum: ["clientes", "zonas", "ritmo", "cobrancas"] },
      periodo: { type: "string", enum: ["este_mes", "mes_passado", "ultimos_30_dias", "ultimos_3_meses", "este_ano", "ultimos_12_meses"], description: "este_mes se o cliente não disser; ultimos_3_meses para clientes e zonas se não disser" },
    }, required: ["tema"] },
  },
  {
    name: "consultar_prazos",
    description: "Prazos para este cliente: hoje, feriados nacionais nos próximos 60 dias, hora-limite para pedir uma recolha hoje (pela morada do cliente) e o último dia para enviar antes do Natal, se a Linke o tiver indicado.",
    input_schema: { type: "object", properties: {} },
  },
  {
    name: "validar_morada",
    description: "Verifica uma morada de Portugal ou Espanha: se o código postal existe, se a localidade corresponde ao código postal, se a rua aparece nas ruas desse código e se a morada tem número de porta. Usar quando o cliente pede para confirmar uma morada ou antes de preparar um envio com morada duvidosa.",
    input_schema: { type: "object", properties: {
      morada: { type: "string" }, codigo_postal: { type: "string" }, localidade: { type: "string" }, pais: { type: "string", description: "PT ou ES (PT se o cliente não disser)" },
    }, required: ["codigo_postal"] },
  },
]

type SpendRow = { status: string | null; sell_price?: number | string | null; recipient_country?: string | null; recipient_postal?: string | null; recipient_zip4?: string | null; created_at: string }

/** Inclusive Lisbon-day range for a resumo_gastos period. */
export function spendingRange(period: unknown, today: string): { from: string; to: string; label: string } {
  const [y, m] = [Number(today.slice(0, 4)), Number(today.slice(5, 7))]
  if (period === "mes_passado") {
    const py = m === 1 ? y - 1 : y, pm = m === 1 ? 12 : m - 1, start = `${py}-${String(pm).padStart(2, "0")}-01`
    return { from: start, to: addDays(`${y}-${String(m).padStart(2, "0")}-01`, -1), label: "mês passado" }
  }
  if (period === "ultimos_30_dias") return { from: addDays(today, -29), to: today, label: "últimos 30 dias" }
  if (period === "ultimos_3_meses") return { from: addDays(today, -89), to: today, label: "últimos 3 meses" }
  if (period === "ultimos_12_meses") return { from: addDays(today, -364), to: today, label: "últimos 12 meses" }
  if (period === "este_ano") return { from: `${y}-01-01`, to: today, label: `ano de ${y}` }
  return { from: `${today.slice(0, 7)}-01`, to: today, label: "este mês" }
}

/** The period to compare with: the same days of the month before (este_mes), the month before, the same span last year (este_ano), or the same length just before. */
export function previousRange(period: unknown, range: { from: string; to: string }): { from: string; to: string } {
  const monthBefore = (day: string) => { const y = Number(day.slice(0, 4)), m = Number(day.slice(5, 7)); return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}` }
  const lastDay = (ym: string) => new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0)).toISOString().slice(0, 10)
  if (!period || period === "este_mes") {
    const ym = monthBefore(range.from), end = lastDay(ym), to = `${ym}-${range.to.slice(8, 10)}`
    return { from: `${ym}-01`, to: to > end ? end : to }
  }
  if (period === "mes_passado") { const ym = monthBefore(range.from); return { from: `${ym}-01`, to: lastDay(ym) } }
  if (period === "este_ano") { const y = Number(range.from.slice(0, 4)) - 1; return { from: `${y}-01-01`, to: `${y}${range.to.slice(4)}` } }
  const days = Math.round((Date.parse(range.to) - Date.parse(range.from)) / 86_400_000) + 1
  return { from: addDays(range.from, -days), to: addDays(range.from, -1) }
}

/** Zone of a destination, the way clients think about prices. */
export function spendingZone(country: string | null | undefined, zip4: number) {
  const c = String(country || "PT").toUpperCase()
  if (c === "ES") return "Espanha"
  if (c !== "PT") return "Outros países"
  if (zip4 >= 9000 && zip4 < 9500) return "Madeira"
  if (zip4 >= 9500 && zip4 < 10000) return "Açores"
  return "Continente"
}

/** Totals for resumo_gastos (pure: tested on its own). `district` maps a Portuguese CP4 to its district. */
export function summarizeSpending(rows: SpendRow[], district: (zip4: string) => string | undefined) {
  const shipped = rows.filter(r => canInvoiceShipment(r))
  const cents = (r: SpendRow) => Math.round(Number(r.sell_price || 0) * 100)
  type Group = { envios: number; cents: number }
  const add = (map: Map<string, Group>, key: string, r: SpendRow) => { const g = map.get(key) || { envios: 0, cents: 0 }; g.envios++; g.cents += cents(r); map.set(key, g) }
  const zones = new Map<string, Group>(), districts = new Map<string, Group>()
  for (const r of shipped) {
    const zip4 = String(r.recipient_zip4 || r.recipient_postal || "").replace(/\D/g, "").slice(0, 4)
    const zone = spendingZone(r.recipient_country, Number(zip4) || 0)
    add(zones, zone, r)
    if (zone === "Continente" && zip4.length === 4) { const d = district(zip4); if (d) add(districts, d, r) }
  }
  const total = shipped.reduce((sum, r) => sum + cents(r), 0)
  const row = ([zona, g]: [string, Group]) => ({ zona, envios: g.envios, total_sem_iva: euros(g.cents), media_por_envio_sem_iva: euros(Math.round(g.cents / g.envios)), _avg: g.cents / g.envios })
  const byZone = [...zones].map(row).sort((a, b) => b._avg - a._avg)
  const priciest = byZone.filter(z => z.envios >= 3)[0] ?? byZone[0]
  return {
    envios: shipped.length, total_sem_iva: euros(total), media_por_envio_sem_iva: shipped.length ? euros(Math.round(total / shipped.length)) : undefined,
    zona_mais_cara_em_media: priciest?.zona,
    por_zona: byZone.map(({ _avg, ...z }) => { void _avg; return z }),
    distritos_mais_caros_em_media: [...districts].map(row).filter(d => d.envios >= 3).sort((a, b) => b._avg - a._avg).slice(0, 3).map(({ zona, envios, media_por_envio_sem_iva }) => ({ distrito: zona, envios, media_por_envio_sem_iva })),
    devolucoes: shipped.filter(r => r.status === "devolvido").length,
    em_incidencia_agora: shipped.filter(r => r.status === "incidencia" || r.status === "com_incidencia").length,
  }
}

/** Options the route passes in: the Christmas date set in Ops and the clock (tests). */
export type LinkoToolOptions = { christmasLastDay?: string | null; now?: Date }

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
/** Cancellation request: always a support request the team handles; Linko never cancels anything. */
export type LinkoCancelDraft = { guia: string; codigoTransportadora: string; destinatario: string; estado: string; motivo: string }
export type LinkoCard = { kind: "envio" | "preco"; draft: LinkoDraft } | { kind: "recolha"; pickup: LinkoPickupDraft } | { kind: "internacional"; quote: LinkoQuoteDraft } | { kind: "anulacao"; cancel: LinkoCancelDraft }
/** States where there is nothing left to cancel. */
const FINAL_STATES = ["Entregue", "Entregue (PUDO)", "Devolvido", "Anulado"]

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
  else if (pickupDayClosed(date)) missing.push(`dia útil para a recolha (${pickupDayClosed(date)} O próximo dia útil é ${nextPickupDay(date)}.)`)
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

const STORE_MAX_ROWS = 5000
/**
 * The client's shipments created in a Lisbon-day range, newest first, at most STORE_MAX_ROWS.
 * Country and COD live in the shipment snapshots, not in the shipments table: `snapshots` loads them.
 */
async function loadStoreShipments(db: SupabaseClient, scope: LinkoToolScope, range: { from: string; to: string }, snapshots: boolean) {
  // A day of margin each side for the Lisbon/UTC offset; the exact Lisbon day is checked below.
  const from = `${addDays(range.from, -1)}T00:00:00Z`, to = `${addDays(range.to, 1)}T23:59:59Z`
  const rows: (StoreRow & { client_id: string })[] = []
  for (let page = 0; page <= STORE_MAX_ROWS / 1000; page++) {
    const { data, error } = await db.from("shipments").select("id, client_id, status, sell_price, recipient_name, recipient_phone, recipient_email, recipient_zip4, carrier_code, created_at")
      .eq("tenant_id", scope.tenant).eq("client_id", scope.client).gte("created_at", from).lte("created_at", to)
      .order("created_at", { ascending: false }).range(page * 1000, page * 1000 + 999)
    if (error) throw new Error("store shipments lookup failed")
    rows.push(...((data || []) as (StoreRow & { client_id: string })[]))
    if (!data || data.length < 1000) break
  }
  const inRange = rows.filter(r => { const d = lisbonDay(new Date(r.created_at)); return r.client_id === scope.client && d >= range.from && d <= range.to })
  const kept = inRange.slice(0, STORE_MAX_ROWS)
  if (snapshots && kept.length) await attachCodFromSnapshots(db, scope.tenant, kept)
  return { rows: kept, capped: inRange.length > STORE_MAX_ROWS }
}

/** Runs one tool call and returns its result as compact JSON text for the model. `onCard` receives a card to show under the answer. */
export async function runLinkoTool(db: SupabaseClient, scope: LinkoToolScope, name: string, input: unknown, onCard?: (card: LinkoCard) => void, options: LinkoToolOptions = {}): Promise<string> {
  const args = (input && typeof input === "object" ? input : {}) as Record<string, unknown>
  if (name === "preparar_envio" || name === "simular_preco") {
    const { card, missing } = linkoDraft(name, args)
    if (!card) return JSON.stringify({ cartao_mostrado: false, faltam: missing, nota: "Pede ao cliente só o que falta, numa frase. Não inventes." })
    onCard?.(card)
    const avisos = name === "preparar_envio" && card.kind === "envio"
      ? checkAddress({ country: card.draft.recipientCountry, postal: card.draft.recipientPostal, city: card.draft.recipientCity, address: card.draft.recipientAddress }, lookupPostalCode).problems : []
    if (avisos.length) return JSON.stringify({ cartao_mostrado: true, avisos_morada: avisos,
      nota: "O cartão aparece por baixo da tua resposta. Antes de mais nada, diz ao cliente, numa frase curta, o que parece errado na morada (avisos_morada) e pede-lhe para confirmar ou corrigir antes de carregar em «Emitir etiqueta». Não alteres os dados tu. Não digas preços nem que o envio já foi criado." })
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
  if (name === "pedir_anulacao") {
    const code = String(args.codigo || "").replace(/\s+/g, "").toUpperCase()
    if (!/^[A-Z0-9-]{4,40}$/.test(code)) return JSON.stringify({ cartao_mostrado: false, faltam: ["número da guia do envio a anular"], nota: "Pede ao cliente o número da guia (ex.: LTK1234567). Se não souber, usa listar_envios." })
    const shipment = await shipmentByCode(db, scope, code)
    if (!shipment) return JSON.stringify({ cartao_mostrado: false, encontrado: false, nota: "Nenhum envio deste cliente com esse código. Pede para confirmar o número." })
    const info = summary(shipment)
    if (FINAL_STATES.includes(info.estado)) return JSON.stringify({ cartao_mostrado: false, estado: info.estado, nota: `O envio está «${info.estado}»: já não há nada para anular. Explica isso numa frase; se houver um problema, sugere um pedido de apoio.` })
    onCard?.({ kind: "anulacao", cancel: { guia: info.guia || code, codigoTransportadora: info.codigo_transportadora || "", destinatario: info.destinatario || "", estado: info.estado, motivo: text(args.motivo, 300) } })
    return JSON.stringify({ cartao_mostrado: true, estado: info.estado, nota: "O cartão aparece por baixo da tua resposta. Diz numa frase curta para conferir o envio e carregar em «Enviar pedido de anulação». A equipa Linke trata da anulação com a transportadora; se o envio já tiver sido recolhido, pode não ser possível. Não digas que o envio foi anulado." })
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
      nota: "O cliente pede os valores disponíveis em Reembolsos; a Linke transfere até 5 dias úteis depois de a transportadora lhe pagar (ver condições gerais).",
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
  if (name === "validar_morada") {
    const check = checkAddress({ country: text(args.pais, 4) || "PT", postal: text(args.codigo_postal, 20), city: text(args.localidade, 100), address: text(args.morada, 200) }, lookupPostalCode)
    return JSON.stringify({ morada_parece_certa: check.ok, problemas: check.problems, codigo_postal: check.postal, localidade_do_codigo_postal: check.expectedCity, concelho: check.municipality,
      nota: check.ok ? "Diz que a morada parece correta segundo a base dos CTT; o número de porta não é verificado." : "Explica os problemas numa frase cada e pede ao cliente para confirmar com o destinatário. Não inventes a morada certa." })
  }
  if (name === "consultar_prazos") {
    const now = options.now ?? new Date(), today = lisbonDay(now), tomorrow = addDays(today, 1)
    const { data: client } = await db.from("clients").select("postal_code").eq("tenant_id", scope.tenant).eq("id", scope.client).maybeSingle()
    const postal = String(client?.postal_code || "")
    const cutoff = postal ? getCttPickupCutoff({ postalCode: postal, country: "PT", destination: "PT", date: today, period: "09:00-19:00" }, now) : null
    const xmas = options.christmasLastDay ?? null
    return JSON.stringify({
      hoje: `${weekday(today)}, ${shortDay(today)}`,
      feriado_hoje: holidayOn(today)?.name, feriado_amanha: holidayOn(tomorrow)?.name,
      proximos_feriados_nacionais: upcomingHolidays(today, 60).map(h => ({ dia: `${weekday(h.day)}, ${shortDay(h.day)}`, feriado: h.name })),
      recolha_hoje: cutoff ? { estado: cutoff.title, hora_limite: cutoff.cutoff, detalhe: cutoff.message, codigo_postal_da_recolha: postal } : { nota: "Sem código postal de recolha na ficha do cliente: indica o menu Recolhas, onde aparece a hora-limite." },
      recolha_para_espanha_ou_internacional: "Pedido até às 12:00 do dia da recolha (CTT, canal Webservices).",
      natal: xmas ? { ultimo_dia_para_enviar: `${weekday(xmas)}, ${shortDay(xmas)}`, ja_passou: today > xmas } : { nota: "A Linke ainda não indicou o último dia antes do Natal: sugere falar com a equipa." },
      nota: "Feriados nacionais apenas (os municipais variam). Nos feriados normalmente não há recolhas nem entregas. A hora-limite é de referência da tabela CTT: não garante a recolha.",
    })
  }
  if (name === "resumo_gastos") {
    const today = lisbonDay(options.now ?? new Date()), range = spendingRange(args.periodo, today)
    const { rows } = await loadStoreShipments(db, scope, range, true)
    const districts = new Map<string, string | undefined>()
    const district = (zip4: string) => { if (!districts.has(zip4)) districts.set(zip4, lookupPostalCode(zip4, "PT")?.district || undefined); return districts.get(zip4) }
    return JSON.stringify({ periodo: `${range.label} (${shortDay(range.from)} a ${shortDay(range.to)})`, ...summarizeSpending(rows, district),
      nota: "Valores dos envios sem IVA, como no Painel (rascunhos e anulados não contam). Não incluem cobranças. Para o valor faturado, ver consultar_faturas." })
  }
  if (name === "analisar_loja") {
    const tema = ["clientes", "zonas", "ritmo", "cobrancas"].includes(String(args.tema)) ? String(args.tema) : ""
    if (!tema) return JSON.stringify({ erro: "Indica o tema: clientes, zonas, ritmo ou cobrancas." })
    const today = lisbonDay(options.now ?? new Date())
    const periodo = args.periodo || (tema === "clientes" || tema === "zonas" ? "ultimos_3_meses" : "este_mes")
    const range = spendingRange(periodo, today), label = `${range.label} (${shortDay(range.from)} a ${shortDay(range.to)})`
    const dayOf = (r: StoreRow) => lisbonDay(new Date(r.created_at))
    const nota = "Só envios desta loja; rascunhos e anulados não contam. Fala dos destinatários pelo nome, nunca mostres telefones nem emails."
    const current = await loadStoreShipments(db, scope, range, tema !== "ritmo")
    const aviso = current.capped ? `Só foram analisados os ${STORE_MAX_ROWS} envios mais recentes do período.` : undefined
    if (tema === "cobrancas") return JSON.stringify({ periodo: label, ...storeCod(current.rows, dayOf), aviso,
      nota: `${nota} Devolvidas = envios à cobrança que voltaram sem serem pagos. Os envios ainda a caminho não contam como entregues nem devolvidos.` })
    if (tema === "clientes") {
      const before = await loadStoreShipments(db, scope, { from: addDays(range.from, -365), to: addDays(range.from, -1) }, false)
      return JSON.stringify({ periodo: label, ...storeCustomers(current.rows, before.rows), aviso,
        nota: `${nota} O mesmo cliente é reconhecido pelo telefone, depois pelo email e só por fim pelo nome. «ja_tinham_comprado_antes» olha para os 12 meses antes do período.` })
    }
    const prev = previousRange(periodo, range), previous = await loadStoreShipments(db, scope, prev, tema === "zonas")
    const comparado_com = `${shortDay(prev.from)} a ${shortDay(prev.to)}`
    if (tema === "ritmo") return JSON.stringify({ periodo: label, comparado_com, ...storeRhythm(current.rows, previous.rows, dayOf), aviso,
      nota: `${nota} Gastos sem IVA, como no Painel.` })
    const districts = new Map<string, string>()
    const placeOf = (r: StoreRow) => {
      const country = String(r.recipient_country || "PT").toUpperCase()
      if (country === "ES") return "Espanha"
      if (country !== "PT") return country
      const zip4 = String(r.recipient_zip4 || "").replace(/\D/g, "").slice(0, 4)
      if (!districts.has(zip4)) districts.set(zip4, (zip4 && lookupPostalCode(zip4, "PT")?.district) || "Portugal (código postal desconhecido)")
      return districts.get(zip4)!
    }
    return JSON.stringify({ periodo: label, comparado_com, ...storeZones(current.rows, previous.rows, placeOf), aviso,
      nota: `${nota} Percentagens sobre os envios de cada zona; «mais_devolucoes_ou_incidencias» só considera zonas com 5 ou mais envios.` })
  }
  return JSON.stringify({ erro: "Ferramenta desconhecida." })
}
