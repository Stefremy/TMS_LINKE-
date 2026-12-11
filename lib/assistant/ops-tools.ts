import "server-only"
import type { SupabaseClient } from "@supabase/supabase-js"
import type { Cliente } from "@/app/ops/entidades/clientes/types"
import { getShipmentStatusConfig } from "@/lib/status-helpers"
import { invoiceOutstandingCents, type BillingStatisticsData } from "@/lib/billing/statistics"
import { canInvoiceShipment } from "@/lib/billing/shipment-eligibility"
import { PICKUP_REQUEST_ACTION } from "@/lib/pickup-request-notifications"
import { addDays, lisbonDay, upcomingHolidays, weekday } from "./calendar"
import { spendingRange, previousRange } from "./tools"
import { carrierMargins, clientHealth, costControl, type InsightRow, type OverdueByClient, type TariffCheck } from "./ops-insights"
import { calculateShipmentPrice } from "@/lib/pricing/calculate-shipment-price"
import type { WeightPricingBasis } from "@/lib/billing/carrier-weight-pricing"
import { attachCodFromSnapshots } from "@/lib/services/reembolsos/client-cod-data"
import { describeOpsData, OpsDataError, runOpsDataQuery, sanitizeValue } from "./ops-data"

/**
 * Linko Ops tools: read-only, always bound to the caller's tenant (`scope.tenant`), never to anything the model sends.
 * Prices are without VAT, like the Ops billing pages.
 */
export type OpsToolScope = { tenant: string; user: string }
/** What the route injects (tests inject fakes): the same loaders the Ops pages use. */
export type OpsToolDeps = { billing: () => Promise<BillingStatisticsData>; clients: () => Promise<Cliente[]>; now?: Date; onCard?: (card: OpsCard) => void }

/**
 * Action cards: a preparar_* tool only builds a draft and shows it to the team member. Nothing is sent or changed
 * until a person clicks the card's button, which calls the normal Ops server action with its own permission check.
 */
export type OpsCard =
  | { kind: "cobranca"; clientId: string; cliente: string; para: string | null; assunto: string; texto: string; total: string; faturas: { numero: string; vencimento?: string; dias: number; valor: string }[]; ultimoLembrete?: string }
  | { kind: "recolha"; requestId: string; referencia: string; cliente: string; dia?: string; volumes?: number; localidade?: string; transportadora: string; diaPassou: boolean }
  | { kind: "incidencia"; shipmentId: string; guia: string; cliente: string; estado: string; diasSemAtualizacao?: number; motivo: string }
/** Audit action written when someone sends a payment reminder from a Linko Ops card. */
export const OPS_REMINDER_ACTION = "linko_ops_overdue_reminder"
const MAX_CARDS = 5

const PERIODS = ["este_mes", "mes_passado", "semana_passada", "ultimos_30_dias", "ultimos_3_meses", "este_ano", "ultimos_12_meses"]
/** Like spendingRange, plus last week (Monday to Sunday); previousRange then gives the week before. */
export function opsRange(periodo: string, today: string) {
  if (periodo !== "semana_passada") return spendingRange(periodo, today)
  const from = addDays(today, -((new Date(`${today}T12:00:00Z`).getUTCDay() + 6) % 7) - 7)
  return { from, to: addDays(from, 6), label: "semana passada" }
}
export const OPS_TOOLS = [
  {
    name: "faturas_em_atraso",
    description: "Faturas vencidas com valor em dívida (sem IVA), por cliente: número, vencimento, dias de atraso, valor em dívida e contacto do cliente. Mesma fonte e cálculo da Faturação › Estatística.",
    input_schema: { type: "object", properties: {
      cliente: { type: "string", description: "Parte do nome, código ou NIF do cliente (opcional)" },
      dias_minimos: { type: "integer", minimum: 0, maximum: 3650, description: "Só faturas com pelo menos estes dias de atraso" },
    } },
  },
  {
    name: "procurar_envio",
    description: "Procura envios de qualquer cliente pela guia (LTK…), código da transportadora, referência parcial ou nome do destinatário. Para um só resultado inclui os últimos eventos de tracking.",
    input_schema: { type: "object", properties: { texto: { type: "string" } }, required: ["texto"] },
  },
  {
    name: "envios_com_problemas",
    description: "Envios em incidência ou devolvidos nos últimos 30 dias, e envios parados (sem atualização há N dias) em pendente, entrada em rede ou em distribuição.",
    input_schema: { type: "object", properties: {
      dias_parado: { type: "integer", minimum: 1, maximum: 60, description: "Dias sem atualização para considerar parado (por omissão 4)" },
      cliente: { type: "string", description: "Parte do nome, código ou NIF do cliente (opcional)" },
    } },
  },
  {
    name: "recolhas_pendentes",
    description: "Pedidos de recolha dos clientes ainda por tratar (pendentes ou em tratamento), os que já passaram do dia pedido, e quantos há por cliente.",
    input_schema: { type: "object", properties: {} },
  },
  {
    name: "lojas_sem_sincronizar",
    description: "Lojas online (Shopify, WooCommerce) cuja última importação deu erro, encomendas com erro ao atualizar a loja (últimos 7 dias) e, só como informação, lojas ativas sem importar há mais de N horas (a importação é lançada pelo cliente).",
    input_schema: { type: "object", properties: { horas: { type: "integer", minimum: 1, maximum: 720, description: "Por omissão 72" } } },
  },
  {
    name: "resumo_cliente",
    description: "Resumo de um cliente: ficha (tipo de conta, condições, saldo, limite, estado), envios deste mês e do anterior (faturado e margem sem IVA), estados, faturas em atraso, recolhas por tratar e lojas.",
    input_schema: { type: "object", properties: { cliente: { type: "string", description: "Nome, código ou NIF" } }, required: ["cliente"] },
  },
  {
    name: "analise_clientes",
    description: "Análise de todos os clientes num período vs. o anterior: mais envios, quem cresceu ou caiu, mais devoluções e incidências, faturado, custo e margem (sem IVA).",
    input_schema: { type: "object", properties: { periodo: { type: "string", enum: PERIODS, description: "este_mes se não for dito" } } },
  },
  {
    name: "calendario",
    description: "Eventos do calendário da equipa (página Calendário do Ops) entre duas datas, com quem está associado, e os feriados nacionais do período. Por omissão: hoje e os próximos 7 dias.",
    input_schema: { type: "object", properties: {
      de: { type: "string", description: "AAAA-MM-DD (por omissão hoje)" },
      ate: { type: "string", description: "AAAA-MM-DD (por omissão de + 7 dias; máx. 92 dias)" },
      texto: { type: "string", description: "Só eventos cujo título ou descrição contenha este texto (opcional)" },
    } },
  },
  {
    name: "saude_clientes",
    description: "Semáforo de saúde dos clientes (vermelho, amarelo, verde): junta envios a parar ou a cair (últimos 30 vs 30 anteriores), faturas em atraso, devoluções/incidências e margem baixa. Responde a «quem está em risco de sair?» e «quem devo ligar esta semana?».",
    input_schema: { type: "object", properties: { cliente: { type: "string", description: "Só este cliente (opcional)" } } },
  },
  {
    name: "margem_transportadoras",
    description: "Faturado, custo e margem (sem IVA) por transportadora (CTT vs Correos) e por zona (Continente, Madeira, Açores, Espanha, outros), e as combinações com prejuízo.",
    input_schema: { type: "object", properties: { periodo: { type: "string", enum: PERIODS, description: "este_mes se não for dito" } } },
  },
  {
    name: "controlo_custos",
    description: "Controlo de custos num período: envios vendidos abaixo do custo da transportadora (e a perda), envios sem custo registado, envios com preço alterado à mão e envios cujo preço não bate com a tabela do cliente usada quando foram criados.",
    input_schema: { type: "object", properties: { periodo: { type: "string", enum: PERIODS, description: "este_mes se não for dito" } } },
  },
  {
    name: "preparar_email_cobranca",
    description: "Prepara (não envia) um email de lembrete de pagamento para um cliente com faturas em atraso. Mostra um cartão à equipa, que revê, pode editar e carrega em Enviar.",
    input_schema: { type: "object", properties: { cliente: { type: "string", description: "Nome, código ou NIF" } }, required: ["cliente"] },
  },
  {
    name: "preparar_recolha",
    description: "Prepara cartões para agendar pedidos de recolha pendentes (abre o formulário de Envios › Recolhas já preenchido). Sem referência: os pendentes mais urgentes (máx. 5).",
    input_schema: { type: "object", properties: { referencia: { type: "string", description: "Referência do pedido (PR-…), opcional" } } },
  },
  {
    name: "preparar_incidencia",
    description: "Prepara cartões para marcar envios parados como Incidência (a equipa confirma no cartão). Sem guia: os parados há mais tempo (máx. 5).",
    input_schema: { type: "object", properties: {
      guia: { type: "string", description: "Guia LTK… ou código da transportadora, opcional" },
      motivo: { type: "string", description: "Motivo a registar (opcional)" },
      dias_parado: { type: "integer", minimum: 1, maximum: 60, description: "Por omissão 4" },
    } },
  },
  {
    name: "descrever_dados",
    description: "Lista as tabelas, colunas e tipos de registo (audit_log actions) que consultar_dados pode ler. Usa antes de consultar_dados se não souberes o nome exato.",
    input_schema: { type: "object", properties: {} },
  },
  {
    name: "consultar_dados",
    description: "Consulta genérica só de leitura para o que as outras ferramentas não cobrem. Nunca SQL: indica a tabela, as colunas, os filtros, a ordenação e o limite (máx. 200). Datas/horas com fuso: para um dia de Lisboa use por exemplo 2026-07-10T00:00:00+01:00 no verão e +00:00 no inverno.",
    input_schema: { type: "object", properties: {
      tabela: { type: "string" },
      colunas: { type: "array", items: { type: "string" }, description: "Em audit_log pode usar details->>chave" },
      filtros: { type: "array", items: { type: "object", properties: {
        coluna: { type: "string" }, op: { type: "string", enum: ["eq", "neq", "gt", "gte", "lt", "lte", "in", "ilike", "is"] }, valor: {},
      }, required: ["coluna", "op"] } },
      ordenar: { type: "object", properties: { coluna: { type: "string" }, ascendente: { type: "boolean" } } },
      limite: { type: "integer", minimum: 1, maximum: 200 },
    }, required: ["tabela"] },
  },
]

const euros = (cents: number) => `${(cents / 100).toFixed(2).replace(".", ",")} €`
const pct = (part: number, total: number) => total ? `${Math.round((part / total) * 1000) / 10} %`.replace(".", ",") : "0 %"
const fold = (value: unknown) => String(value || "").normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().trim()
const text = (value: unknown, max: number) => typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : ""
const day = (iso: string | null | undefined) => iso ? iso.slice(0, 10).split("-").reverse().join("/") : undefined
const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000)
const clientName = (c: Pick<Cliente, "short_name" | "legal_name"> | undefined) => c?.short_name || c?.legal_name || "Cliente"

/** The reminder draft. Amounts in the TMS are without VAT, so the email lists invoices and due dates, not amounts. */
export function reminderCard(c: Cliente, faturas: { numero: string; vencimento?: string; dias_de_atraso: number; em_divida_sem_iva: string }[], total: string, lastSent?: string): OpsCard {
  const lines = faturas.map(f => `- Fatura ${f.numero}${f.vencimento ? `, vencida a ${f.vencimento}` : ""} (${f.dias_de_atraso} dias)`)
  return {
    kind: "cobranca", clientId: c.id, cliente: clientName(c), para: c.billing_email || c.email || null, total, ultimoLembrete: day(lastSent),
    assunto: faturas.length === 1 ? `Fatura ${faturas[0].numero} em atraso` : `${faturas.length} faturas em atraso`,
    texto: [`Bom dia${c.manager_name ? ` ${c.manager_name.split(/\s+/)[0]}` : ""},`, "",
      `Segundo os nossos registos, ${faturas.length === 1 ? "a seguinte fatura encontra-se vencida" : "as seguintes faturas encontram-se vencidas"}:`, "", ...lines, "",
      "Agradecemos que regularize o pagamento com a maior brevidade possível. Se já efetuou o pagamento, por favor envie-nos o comprovativo e ignore este email.", "",
      "Com os melhores cumprimentos,", "Equipa Linke"].join("\n"),
    faturas: faturas.map(f => ({ numero: f.numero, vencimento: f.vencimento, dias: f.dias_de_atraso, valor: f.em_divida_sem_iva })),
  }
}

/** Links to the right Ops page, for the answers (Linko writes them as Markdown links; the widget only follows /ops/ paths). */
const q = encodeURIComponent
export const opsLink = {
  envio: (guia: string | null | undefined) => guia ? `/ops/envios?search=${q(guia)}` : undefined,
  cliente: (nome: string) => `/ops/entidades/clientes?q=${q(nome)}`,
  faturas: (clientKey: string) => `/ops/faturacao/estatistica?cliente=${q(clientKey)}&estado=overdue`,
  recolha: (id: string) => `/ops/envios/recolhas?pedido=${q(id)}`,
}

/** Clients matching a name, code or NIF (exact code/NIF first). */
export function findClients(clients: Cliente[], query: unknown) {
  const q = fold(query)
  if (!q) return []
  const exact = clients.filter(c => fold(c.code) === q || String(c.nif || "") === q)
  return exact.length ? exact : clients.filter(c => fold(c.short_name).includes(q) || fold(c.legal_name).includes(q))
}

/** Overdue = due date passed and money still owed (net of credit notes and partial payments); pure. */
export function overdueInvoices(data: Pick<BillingStatisticsData, "invoices" | "today">, clients: Cliente[], filters: { clientIds?: string[]; minDays?: number } = {}) {
  const byKey = new Map(clients.map(c => [`client:${c.id}`, c]))
  const rows = data.invoices.flatMap(inv => {
    const owed = invoiceOutstandingCents(inv)
    if (inv.state !== "overdue" || !inv.dueDate || !owed) return []
    const late = daysBetween(inv.dueDate, data.today)
    if (late < (filters.minDays || 0)) return []
    const client = byKey.get(inv.clientKey)
    if (filters.clientIds && (!client || !filters.clientIds.includes(client.id))) return []
    return [{ inv, owed, late, client }]
  }).sort((a, b) => b.late - a.late)
  const groups = new Map<string, typeof rows>()
  for (const r of rows) groups.set(r.inv.clientKey, [...(groups.get(r.inv.clientKey) || []), r])
  const total = rows.reduce((s, r) => s + r.owed, 0)
  return {
    faturas: rows.length, total_em_divida_sem_iva: euros(total), totalCents: total,
    mais_antiga: rows[0] ? { cliente: rows[0].client ? clientName(rows[0].client) : rows[0].inv.clientName, fatura: rows[0].inv.reference, dias_de_atraso: rows[0].late, link: opsLink.faturas(rows[0].inv.clientKey) } : undefined,
    por_cliente: [...groups.values()].map(list => {
      const c = list[0].client
      return {
        cliente: c ? clientName(c) : list[0].inv.clientName, codigo: c?.code || undefined, link: opsLink.faturas(list[0].inv.clientKey),
        contacto: c ? { email: c.billing_email || c.email || undefined, telefone: c.mobile_phone || c.phone || undefined, responsavel: c.manager_name || undefined } : undefined,
        em_divida_sem_iva: euros(list.reduce((s, r) => s + r.owed, 0)),
        faturas: list.map(r => ({ numero: r.inv.reference, emitida: day(r.inv.issuedDate), vencimento: day(r.inv.dueDate), dias_de_atraso: r.late, em_divida_sem_iva: euros(r.owed) })),
      }
    }).sort((a, b) => b.faturas[0].dias_de_atraso - a.faturas[0].dias_de_atraso),
  }
}

type ShipRow = { id: string; client_id: string | null; tracking_number: string | null; carrier_tracking_number: string | null; carrier_code: string | null; status: string | null; ops_substatus: string | null
  service_type: string | null; recipient_name: string | null; recipient_zip4: string | null; recipient_zip3: string | null; sell_price: number | string | null; buy_price: number | string | null; created_at: string; updated_at: string | null }
const SHIP_COLUMNS = "id, client_id, tracking_number, carrier_tracking_number, carrier_code, status, ops_substatus, service_type, recipient_name, recipient_zip4, recipient_zip3, sell_price, buy_price, created_at, updated_at"
const cents = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? Math.round(n * 100) : 0 }
const statusLabel = (s: ShipRow) => getShipmentStatusConfig(["entrada_rede", "recolhido"].includes(s.status || "") ? "em_transito" : s.status, s.ops_substatus).label
function shipSummary(s: ShipRow, names: Map<string, string>) {
  return { guia: s.tracking_number, link: opsLink.envio(s.tracking_number || s.carrier_tracking_number), codigo_transportadora: s.carrier_tracking_number !== s.tracking_number ? s.carrier_tracking_number || undefined : undefined,
    cliente: s.client_id ? names.get(s.client_id) || "Cliente" : undefined, estado: statusLabel(s), transportadora: s.carrier_code === "correos" ? "Correos Express" : "CTT Expresso",
    servico: s.service_type || undefined, destinatario: s.recipient_name || undefined, codigo_postal: [s.recipient_zip4, s.recipient_zip3].filter(Boolean).join("-") || undefined,
    criado: day(s.created_at), atualizado: day(s.updated_at) }
}

/** Per-client totals for analise_clientes; pure. Margin = sell − buy, without VAT, only over shipments with a cost
 *  registered (sellC), like margem_transportadoras: a shipment without cost would otherwise count as 100 % margin. */
export function analyzeClients(rows: ShipRow[], previous: ShipRow[], names: Map<string, string>) {
  type G = { envios: number; sell: number; buy: number; sellC: number; semCusto: number; devolvidos: number; incidencias: number }
  const empty = (): G => ({ envios: 0, sell: 0, buy: 0, sellC: 0, semCusto: 0, devolvidos: 0, incidencias: 0 })
  const group = (list: ShipRow[]) => {
    const map = new Map<string, G>()
    for (const r of list) {
      if (!r.client_id || !canInvoiceShipment(r)) continue
      const g = map.get(r.client_id) || empty(), sell = cents(r.sell_price), buy = cents(r.buy_price)
      g.envios++; g.sell += sell
      if (buy) { g.buy += buy; g.sellC += sell } else g.semCusto++
      if (r.status === "devolvido") g.devolvidos++
      if (r.status === "incidencia" || r.status === "com_incidencia") g.incidencias++
      map.set(r.client_id, g)
    }
    return map
  }
  const now = group(rows), before = group(previous)
  const all = [...new Set([...now.keys(), ...before.keys()])].map(id => {
    const g = now.get(id) || empty(), b = before.get(id)?.envios ?? 0
    return { id, nome: names.get(id) || "Cliente", ...g, antes: b }
  })
  const line = (c: (typeof all)[number]) => ({ cliente: c.nome, link: opsLink.cliente(c.nome), envios: c.envios, periodo_anterior: c.antes, faturado_sem_iva: euros(c.sell), margem_sem_iva: euros(c.sellC - c.buy), margem_pct: pct(c.sellC - c.buy, c.sellC) })
  const active = all.filter(c => c.envios > 0)
  const totals = active.reduce((t, c) => ({ envios: t.envios + c.envios, sell: t.sell + c.sell, buy: t.buy + c.buy, sellC: t.sellC + c.sellC, semCusto: t.semCusto + c.semCusto }), { envios: 0, sell: 0, buy: 0, sellC: 0, semCusto: 0 })
  const was = [...before.values()].reduce((t, g) => ({ envios: t.envios + g.envios, sell: t.sell + g.sell }), { envios: 0, sell: 0 })
  return {
    periodo_anterior: { envios: was.envios, faturado_sem_iva: euros(was.sell), variacao_faturado: was.sell ? `${totals.sell >= was.sell ? "+" : "−"}${pct(Math.abs(totals.sell - was.sell), was.sell)}` : undefined },
    total: { clientes_ativos: active.length, envios: totals.envios, faturado_sem_iva: euros(totals.sell), custo_sem_iva: euros(totals.buy), margem_sem_iva: euros(totals.sellC - totals.buy), margem_pct: pct(totals.sellC - totals.buy, totals.sellC), envios_sem_custo_registado: totals.semCusto },
    mais_envios: [...active].sort((a, b) => b.envios - a.envios).slice(0, 10).map(line),
    cresceram: all.filter(c => c.envios > c.antes && c.envios >= 3).sort((a, b) => (b.envios - b.antes) - (a.envios - a.antes)).slice(0, 5).map(line),
    cairam: all.filter(c => c.antes >= 3 && c.envios < c.antes).sort((a, b) => (a.envios - a.antes) - (b.envios - b.antes)).slice(0, 5).map(line),
    sem_envios_no_periodo: all.filter(c => c.envios === 0 && c.antes >= 3).map(c => ({ cliente: c.nome, periodo_anterior: c.antes })).slice(0, 10),
    mais_devolucoes_ou_incidencias: active.filter(c => c.envios >= 5 && c.devolvidos + c.incidencias > 0)
      .sort((a, b) => (b.devolvidos + b.incidencias) / b.envios - (a.devolvidos + a.incidencias) / a.envios).slice(0, 5)
      .map(c => ({ cliente: c.nome, envios: c.envios, devolucoes: pct(c.devolvidos, c.envios), incidencias: pct(c.incidencias, c.envios) })),
    menor_margem: active.filter(c => c.envios >= 5 && c.sell > 0).sort((a, b) => (a.sell - a.buy) / a.sell - (b.sell - b.buy) / b.sell).slice(0, 5).map(line),
  }
}

async function readShipments(db: SupabaseClient, tenant: string, from: string, to: string, clientId?: string, max = 20_000) {
  const rows: ShipRow[] = []
  for (let page = 0; page * 1000 < max; page++) {
    let q = db.from("shipments").select(SHIP_COLUMNS).eq("tenant_id", tenant).gte("created_at", `${addDays(from, -1)}T00:00:00Z`).lte("created_at", `${addDays(to, 1)}T23:59:59Z`)
    if (clientId) q = q.eq("client_id", clientId)
    const { data, error } = await q.order("created_at", { ascending: false }).range(page * 1000, page * 1000 + 999)
    if (error) throw new Error("shipments lookup failed")
    rows.push(...((data || []) as ShipRow[]))
    if (!data || data.length < 1000) break
  }
  return rows.filter(r => { const d = lisbonDay(new Date(r.created_at)); return d >= from && d <= to })
}

type PickupRow = { id: string; created_at: string; details: { reference?: string; client_id?: string; client_name?: string; status?: string; pickup?: { date?: string; carrier?: string; volumes?: number; city?: string } } }

/** Runs one Linko Ops tool and returns compact JSON for the model. Never writes. */
export async function runOpsTool(db: SupabaseClient, scope: OpsToolScope, name: string, input: unknown, deps: OpsToolDeps): Promise<string> {
  const args = (input && typeof input === "object" ? input : {}) as Record<string, unknown>
  const today = lisbonDay(deps.now ?? new Date())
  const namesOf = async () => new Map((await deps.clients()).map(c => [c.id, clientName(c)]))

  if (name === "descrever_dados") return JSON.stringify(describeOpsData())
  if (name === "consultar_dados") {
    try { return JSON.stringify(await runOpsDataQuery(db, scope.tenant, args)) } catch (error) {
      if (error instanceof OpsDataError) return JSON.stringify({ erro: error.message })
      throw error
    }
  }
  if (name === "faturas_em_atraso") {
    const [data, clients] = await Promise.all([deps.billing(), deps.clients()])
    const match = args.cliente ? findClients(clients, args.cliente) : null
    if (match && !match.length) return JSON.stringify({ erro: "Nenhum cliente com esse nome, código ou NIF." })
    const { totalCents, ...result } = overdueInvoices(data, clients, { clientIds: match?.map(c => c.id), minDays: Number(args.dias_minimos) || 0 })
    void totalCents
    return JSON.stringify({ hoje: day(today), ...result, nota: "Valores sem IVA, depois de notas de crédito e pagamentos parciais. Fonte: faturas Moloni registadas no TMS." })
  }
  if (name === "procurar_envio") {
    const q = text(args.texto, 80)
    if (q.length < 3) return JSON.stringify({ erro: "Escreva pelo menos 3 caracteres." })
    const code = q.replace(/\s+/g, "").toUpperCase(), like = `%${q.replace(/[%_\\,()]/g, " ").trim()}%`
    const found = new Map<string, ShipRow>()
    for (const [column, value, op] of [["tracking_number", code, "eq"], ["carrier_tracking_number", code, "eq"], ["tracking_number", `%${code}%`, "ilike"], ["recipient_name", like, "ilike"]] as const) {
      const base = db.from("shipments").select(SHIP_COLUMNS).eq("tenant_id", scope.tenant)
      const { data, error } = await (op === "eq" ? base.eq(column, value) : base.ilike(column, value)).order("created_at", { ascending: false }).limit(10)
      if (error) throw new Error("shipments search failed")
      for (const r of (data || []) as ShipRow[]) found.set(r.id, r)
      if (found.size && op === "eq") break
    }
    const names = await namesOf(), list = [...found.values()].slice(0, 10)
    if (list.length !== 1) return JSON.stringify({ encontrados: list.length, envios: list.map(s => shipSummary(s, names)) })
    const { data: events } = await db.from("tracking_events").select("description, timestamp").eq("tenant_id", scope.tenant).eq("shipment_id", list[0].id).order("timestamp", { ascending: false }).limit(6)
    return JSON.stringify({ encontrados: 1, envio: { ...shipSummary(list[0], names), preco_sem_iva: euros(cents(list[0].sell_price)), custo_sem_iva: euros(cents(list[0].buy_price)) },
      eventos: (events || []).map(e => ({ quando: day(String(e.timestamp)), o_que: String(e.description || "").slice(0, 160) })) })
  }
  if (name === "envios_com_problemas") {
    const stale = Math.min(Math.max(Number.parseInt(String(args.dias_parado ?? 4), 10) || 4, 1), 60)
    const clients = await deps.clients(), match = args.cliente ? findClients(clients, args.cliente) : null
    if (match && !match.length) return JSON.stringify({ erro: "Nenhum cliente com esse nome, código ou NIF." })
    const ids = match?.map(c => c.id)
    let problemQuery = db.from("shipments").select(SHIP_COLUMNS).eq("tenant_id", scope.tenant).in("status", ["incidencia", "devolvido"]).gte("updated_at", `${addDays(today, -30)}T00:00:00Z`)
    let stuckQuery = db.from("shipments").select(SHIP_COLUMNS).eq("tenant_id", scope.tenant).in("status", ["pendente", "recolha", "recolhido", "entrada_rede", "em_distribuicao"])
      .lt("updated_at", `${addDays(today, -stale)}T00:00:00Z`).gte("created_at", `${addDays(today, -90)}T00:00:00Z`)
    if (ids) { problemQuery = problemQuery.in("client_id", ids); stuckQuery = stuckQuery.in("client_id", ids) }
    const [problems, stuck] = await Promise.all([problemQuery.order("updated_at", { ascending: false }).limit(100), stuckQuery.order("updated_at", { ascending: true }).limit(100)])
    if (problems.error || stuck.error) throw new Error("problem shipments lookup failed")
    const names = new Map(clients.map(c => [c.id, clientName(c)]))
    const p = (problems.data || []) as ShipRow[], s = (stuck.data || []) as ShipRow[]
    return JSON.stringify({
      incidencias_e_devolucoes_30_dias: { total: p.length, envios: p.slice(0, 40).map(x => shipSummary(x, names)) },
      parados: { criterio: `sem atualização há mais de ${stale} dias (envios dos últimos 90 dias)`, total: s.length, envios: s.slice(0, 40).map(x => ({ ...shipSummary(x, names), dias_sem_atualizacao: x.updated_at ? daysBetween(lisbonDay(new Date(x.updated_at)), today) : undefined })) },
      nota: p.length >= 100 || s.length >= 100 ? "Mostradas as 100 mais recentes de cada lista." : undefined,
    })
  }
  if (name === "recolhas_pendentes") {
    const { data, error } = await db.from("audit_log").select("id, created_at, details").eq("tenant_id", scope.tenant).eq("action", PICKUP_REQUEST_ACTION)
      .in("details->>status", ["pending", "processing"]).order("created_at", { ascending: true }).limit(500)
    if (error) throw new Error("pickup requests lookup failed")
    const rows = (data || []) as PickupRow[]
    const byClient = new Map<string, number>()
    for (const r of rows) byClient.set(r.details.client_name || "Cliente", (byClient.get(r.details.client_name || "Cliente") || 0) + 1)
    const line = (r: PickupRow) => ({ referencia: r.details.reference, link: r.details.status === "pending" ? opsLink.recolha(r.id) : "/ops/envios/recolhas", cliente: r.details.client_name, estado: r.details.status === "processing" ? "Em tratamento" : "Pendente",
      dia_pedido: day(r.details.pickup?.date), transportadora: r.details.pickup?.carrier === "correos_express" ? "Correos Express" : "CTT Expresso", volumes: r.details.pickup?.volumes, localidade: r.details.pickup?.city, pedido_em: day(r.created_at) })
    return JSON.stringify({
      total: rows.length, em_tratamento: rows.filter(r => r.details.status === "processing").length,
      dia_ja_passou: rows.filter(r => (r.details.pickup?.date || "9999") < today).map(line),
      pedidos: rows.slice(0, 40).map(line),
      por_cliente: [...byClient].map(([cliente, pedidos]) => ({ cliente, pedidos })).sort((a, b) => b.pedidos - a.pedidos),
      nota: "Em tratamento = alguém carregou em Agendar e a transportadora ainda não confirmou; ver Envios › Recolhas.",
    })
  }
  if (name === "lojas_sem_sincronizar") {
    const hours = Math.min(Math.max(Number.parseInt(String(args.horas ?? 72), 10) || 72, 1), 720)
    // Only plain fields are selected: the store row also holds credentials, which never leave the database.
    const { data, error } = await db.from("audit_log").select("id, created_at, store_id:details->>id, client_id:details->>client_id, name:details->>name, platform:details->>platform, store_url:details->>store_url, is_active:details->>is_active, last_sync_status:details->>last_sync_status, last_synced_at:details->>last_synced_at")
      .eq("tenant_id", scope.tenant).eq("action", "client_ecommerce_store").order("created_at", { ascending: false }).limit(1000)
    if (error) throw new Error("stores lookup failed")
    type Store = { store_id: string | null; client_id: string | null; name: string | null; platform: string | null; store_url: string | null; is_active: string | null; last_sync_status: string | null; last_synced_at: string | null; created_at: string }
    const latest = new Map<string, Store>()
    for (const s of (data || []) as unknown as Store[]) { const k = s.store_id || ""; if (k && !latest.has(k)) latest.set(k, s) }
    const cutoff = Date.now() - hours * 3_600_000, names = await namesOf()
    const active = [...latest.values()].filter(s => s.is_active !== "false")
    const failed = active.filter(s => /erro|error|fail/i.test(s.last_sync_status || ""))
    const idle = active.filter(s => !failed.includes(s) && (!s.last_synced_at || Date.parse(s.last_synced_at) < cutoff))
    const store = (s: Store) => ({ loja: s.name, plataforma: s.platform, cliente: s.client_id ? names.get(s.client_id) || "Cliente" : undefined, link: s.client_id ? opsLink.cliente(names.get(s.client_id) || "") : undefined, url: s.store_url,
      ultima_importacao: s.last_synced_at ? new Intl.DateTimeFormat("pt-PT", { dateStyle: "short", timeStyle: "short", timeZone: "Europe/Lisbon" }).format(new Date(s.last_synced_at)) : "nunca", estado: s.last_sync_status })
    const { data: failures } = await db.from("audit_log").select("created_at, store_name:details->>store_name, client_id:details->>client_id, order_number:details->>order_number, status:details->>status, last_error:details->>last_error")
      .eq("tenant_id", scope.tenant).eq("action", "client_ecommerce_fulfillment_sync").not("details->>last_error", "is", null).gte("created_at", new Date(Date.now() - 7 * 86_400_000).toISOString()).order("created_at", { ascending: false }).limit(30)
    return JSON.stringify({
      lojas: failed.map(store),
      lojas_ativas: active.length,
      sem_importar_ha_mais_de_horas: { horas: hours, lojas: idle.map(store), nota: "Só informação: a importação de encomendas é lançada pelo cliente no portal (não há importação automática), por isso pode ser normal." },
      erros_ao_atualizar_encomendas_7_dias: sanitizeValue((failures || []).map(f => ({ ...f, client_id: undefined, cliente: f.client_id ? names.get(String(f.client_id)) : undefined }))),
    })
  }
  if (name === "resumo_cliente") {
    const clients = await deps.clients(), match = findClients(clients, args.cliente)
    if (!match.length) return JSON.stringify({ erro: "Nenhum cliente com esse nome, código ou NIF." })
    if (match.length > 1) return JSON.stringify({ varios: match.slice(0, 10).map(c => ({ cliente: clientName(c), codigo: c.code, nif: c.nif })), nota: "Pergunta qual destes." })
    const c = match[0]
    const month = spendingRange("este_mes", today), prev = previousRange("mes_passado", { from: month.from, to: month.to })
    const [now, before, billing, pickups] = await Promise.all([
      readShipments(db, scope.tenant, month.from, month.to, c.id), readShipments(db, scope.tenant, prev.from, prev.to, c.id), deps.billing(),
      db.from("audit_log").select("id", { count: "exact", head: true }).eq("tenant_id", scope.tenant).eq("action", PICKUP_REQUEST_ACTION).eq("details->>client_id", c.id).in("details->>status", ["pending", "processing"]),
    ])
    const totals = (list: ShipRow[]) => { const ok = list.filter(r => canInvoiceShipment(r)), costed = ok.filter(r => cents(r.buy_price))
      const sell = ok.reduce((s, r) => s + cents(r.sell_price), 0), sellC = costed.reduce((s, r) => s + cents(r.sell_price), 0), buy = costed.reduce((s, r) => s + cents(r.buy_price), 0)
      return { envios: ok.length, faturado_sem_iva: euros(sell), margem_sem_iva: euros(sellC - buy), margem_pct: pct(sellC - buy, sellC), envios_sem_custo_registado: ok.length - costed.length } }
    const states = new Map<string, number>()
    for (const r of now) states.set(statusLabel(r), (states.get(statusLabel(r)) || 0) + 1)
    const { totalCents, ...overdue } = overdueInvoices(billing, clients, { clientIds: [c.id] })
    void totalCents
    return JSON.stringify({
      cliente: { nome: clientName(c), link: opsLink.cliente(clientName(c)), nome_legal: c.legal_name, codigo: c.code, nif: c.nif, ativo: c.is_active, acesso_portal: c.portal_access_status || "active",
        tipo_de_conta: c.billing_type === "pay_as_you_go" ? "Pré-pagamento" : "Conta corrente", condicoes: c.payment_terms, prazo_pagamento_dias: c.payment_due_days,
        saldo: c.balance, limite_credito: c.credit_limit, email: c.email, email_faturacao: c.billing_email, telefone: c.mobile_phone || c.phone, responsavel: c.manager_name },
      este_mes: totals(now), mes_passado: totals(before), estados_este_mes: Object.fromEntries(states),
      faturas_em_atraso: overdue, recolhas_por_tratar: pickups.count ?? 0,
    })
  }
  if (name === "calendario") {
    const iso = (v: unknown) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T12:00:00Z`)) ? v : null
    const from = iso(args.de) || today, to = iso(args.ate) || addDays(from, 7)
    if (to < from || daysBetween(from, to) > 92) return JSON.stringify({ erro: "Período inválido: a data final tem de ser depois da inicial e no máximo 92 dias." })
    // Same source as the Ops calendar page (all staff see every company event); multi-day events come grouped.
    const { data, error } = await db.rpc("calendar_read_groups", { p_tenant: scope.tenant, p_start: from, p_end: to })
    if (error) throw new Error("calendar lookup failed")
    type Ev = { id: string; start_date: string; end_date: string; title: string | null; description: string | null; time: string | null; all_day: boolean; collab_id: string | null; creator_email: string | null; shipment_tracking_number: string | null }
    const find = fold(args.texto)
    const events = ((data || []) as Ev[]).filter(e => e.end_date >= from && e.start_date <= to && (!find || fold(`${e.title} ${e.description}`).includes(find)))
      .sort((a, b) => a.start_date.localeCompare(b.start_date) || String(a.time || "").localeCompare(String(b.time || "")))
      // Older multi-day events are stored one row per day: join consecutive days of the same all-day event.
      .reduce<Ev[]>((list, e) => {
        const prev = list.findLast(p => p.all_day && e.all_day && p.title === e.title && p.collab_id === e.collab_id && addDays(p.end_date, 1) === e.start_date)
        if (prev) prev.end_date = e.end_date > prev.end_date ? e.end_date : prev.end_date; else list.push({ ...e })
        return list
      }, [])
    const collabIds = [...new Set(events.map(e => e.collab_id).filter(Boolean))] as string[]
    const people = collabIds.length ? (await db.from("colaboradores").select("id, name").eq("tenant_id", scope.tenant).in("id", collabIds)).data || [] : []
    const who = new Map((people as { id: string; name: string }[]).map(p => [p.id, p.name]))
    return JSON.stringify({
      periodo: `${day(from)} a ${day(to)}`, total: events.length,
      eventos: events.slice(0, 60).map(e => ({ dia: e.start_date === e.end_date ? `${weekday(e.start_date)}, ${day(e.start_date)}` : `${day(e.start_date)} a ${day(e.end_date)}`,
        hora: e.all_day || !e.time ? "todo o dia" : String(e.time).slice(0, 5), titulo: e.title, descricao: e.description ? text(e.description, 200) : undefined,
        colaborador: e.collab_id ? who.get(e.collab_id) || undefined : undefined, criado_por: e.creator_email || undefined,
        envio: e.shipment_tracking_number || undefined, link: e.shipment_tracking_number ? opsLink.envio(e.shipment_tracking_number) : undefined })),
      feriados: upcomingHolidays(from, daysBetween(from, to)).map(h => ({ dia: `${weekday(h.day)}, ${day(h.day)}`, nome: h.name })),
      nota: events.length > 60 ? `Mostrados 60 de ${events.length}; peça um período mais curto.` : "Ver e editar na página Calendário do Ops.",
    })
  }
  if (name === "saude_clientes") {
    const [billing, clients] = await Promise.all([deps.billing(), deps.clients()])
    const match = args.cliente ? findClients(clients, args.cliente) : null
    if (match && !match.length) return JSON.stringify({ erro: "Nenhum cliente com esse nome, código ou NIF." })
    const overdue: OverdueByClient = new Map()
    for (const inv of billing.invoices) {
      const owed = invoiceOutstandingCents(inv)
      if (inv.state !== "overdue" || !owed || !inv.dueDate || !inv.clientKey.startsWith("client:")) continue
      const id = inv.clientKey.slice(7), o = overdue.get(id) || { faturas: 0, cents: 0, maxDias: 0 }
      o.faturas++; o.cents += owed; o.maxDias = Math.max(o.maxDias, daysBetween(inv.dueDate, billing.today))
      overdue.set(id, o)
    }
    const rows = await readShipments(db, scope.tenant, addDays(today, -89), today, match?.length === 1 ? match[0].id : undefined)
    const byId = new Map(clients.map(c => [c.id, c]))
    const health = clientHealth(rows as InsightRow[], today, overdue, iso => lisbonDay(new Date(iso)))
      .filter(h => byId.has(h.id) && (!match || match.some(c => c.id === h.id)) && byId.get(h.id)?.is_active !== false)
    const line = (h: (typeof health)[number]) => { const c = byId.get(h.id)!
      return { cliente: clientName(c), link: opsLink.cliente(clientName(c)), semaforo: h.light, motivos: h.reasons, envios_ultimos_30_dias: h.recent, envios_30_anteriores: h.previous,
        faturado_60_dias_sem_iva: euros(h.sellCents), contacto: { responsavel: c.manager_name || undefined, telefone: c.mobile_phone || c.phone || undefined, email: c.email || undefined } } }
    const red = health.filter(h => h.light === "vermelho").sort((a, b) => b.points - a.points || b.sellCents - a.sellCents)
    const yellow = health.filter(h => h.light === "amarelo").sort((a, b) => b.points - a.points || b.sellCents - a.sellCents)
    return JSON.stringify({
      hoje: day(today), clientes_avaliados: health.length,
      totais: { vermelho: red.length, amarelo: yellow.length, verde: health.length - red.length - yellow.length },
      vermelho: red.slice(0, 12).map(line), amarelo: yellow.slice(0, 12).map(line),
      ligar_esta_semana: [...red, ...yellow].filter(h => h.points >= 2).sort((a, b) => b.sellCents - a.sellCents).slice(0, 5).map(line),
      regras: "Pontos: parou de enviar há 14+ dias (3); envios caíram para metade (2) ou um quarto (1); fatura em atraso > 30 dias (2) ou qualquer (1); devoluções+incidências ≥ 10 % (1); margem < 10 % (1) ou negativa (2). Vermelho ≥ 3, amarelo 1–2. Ligar esta semana: os de maior faturação com 2+ pontos.",
    })
  }
  if (name === "margem_transportadoras") {
    const periodo = PERIODS.includes(String(args.periodo)) ? String(args.periodo) : "este_mes"
    const range = opsRange(periodo, today)
    const all = await readShipments(db, scope.tenant, range.from, range.to)
    // shortcut: country comes from the shipment snapshots (5000 rows max); upgrade if a month ever has more.
    const rows = all.slice(0, 5000).map(r => ({ ...r, recipient_country: "" })) as (InsightRow & { recipient_country: string })[]
    await attachCodFromSnapshots(db, scope.tenant, rows).catch(() => undefined)
    const zoneOf = (r: InsightRow) => { const c = (r.recipient_country || "PT").toUpperCase(), z = Number(String(r.recipient_zip4 || "").replace(/\D/g, "").slice(0, 4))
      return c === "ES" ? "Espanha" : c !== "PT" ? "Outros países" : z >= 9000 && z < 9500 ? "Madeira" : z >= 9500 && z < 10000 ? "Açores" : "Continente" }
    return JSON.stringify({ periodo: `${range.label} (${day(range.from)} a ${day(range.to)})`, ...carrierMargins(rows, zoneOf),
      aviso: all.length > 5000 ? `Analisados os 5000 envios mais recentes de ${all.length}.` : undefined,
      nota: "Valores sem IVA. Margem = preço ao cliente − custo da transportadora registado no envio. Envios sem custo registado ficam fora das contas." })
  }
  if (name === "controlo_custos") {
    const periodo = PERIODS.includes(String(args.periodo)) ? String(args.periodo) : "este_mes"
    const range = opsRange(periodo, today)
    // shortcut: 5000 most recent shipments of the period (the tariff check reads one snapshot each); upgrade if a period ever has more.
    const [all, names] = await Promise.all([readShipments(db, scope.tenant, range.from, range.to), namesOf()])
    const rows = all.slice(0, 5000)
    const tariff = new Map<string, TariffCheck>()
    for (let i = 0; i < rows.length; i += 200) {
      const ids = rows.slice(i, i + 200).map(r => r.id)
      const { data, error } = await db.from("audit_log").select("shipment_id:details->>id, billing_weight_kg:details->billing_weight_kg, weight_kg:details->weight_kg, special:details->special_fees_amount, basis:details->weight_pricing_basis, manual:details->>manual_price_adjusted_at")
        .eq("tenant_id", scope.tenant).eq("action", "shipment_data").in("details->>id", ids).order("created_at", { ascending: false }).order("id", { ascending: false })
      if (error) throw new Error("shipment snapshots lookup failed")
      for (const snap of (data || []) as { shipment_id: string; billing_weight_kg: unknown; weight_kg: unknown; special: unknown; basis: WeightPricingBasis | null; manual: string | null }[]) {
        if (tariff.has(snap.shipment_id)) continue // newest snapshot only
        let expectedCents: number | null = null
        if (snap.basis?.service) try {
          const kg = Math.max(Number(snap.billing_weight_kg ?? snap.weight_kg), snap.basis.volumetricWeightKg ?? 0)
          expectedCents = cents(calculateShipmentPrice(kg, snap.basis.client, [snap.basis.service], snap.basis.country, snap.basis.postal, { requireConfiguredTariff: true }).sellPrice) + cents(snap.special)
        } catch { expectedCents = null }
        tariff.set(snap.shipment_id, { manual: Boolean(snap.manual), expectedCents })
      }
    }
    const k = costControl(rows as (ShipRow & InsightRow)[], tariff)
    const ship = (r: ShipRow) => ({ guia: r.tracking_number, link: opsLink.envio(r.tracking_number || r.carrier_tracking_number), cliente: r.client_id ? names.get(r.client_id) || "Cliente" : undefined,
      transportadora: r.carrier_code === "correos" || r.carrier_code === "correos_express" ? "Correos Express" : "CTT Expresso", criado: day(r.created_at), preco_sem_iva: euros(cents(r.sell_price)), custo_sem_iva: cents(r.buy_price) ? euros(cents(r.buy_price)) : undefined })
    return JSON.stringify({
      periodo: `${range.label} (${day(range.from)} a ${day(range.to)})`, envios_analisados: rows.length,
      abaixo_do_custo: { total: k.belowCost.length, perda_sem_iva: euros(k.lossCents), envios: k.belowCost.slice(0, 15).map(b => ({ ...ship(b.row), perda_sem_iva: euros(b.lossCents) })) },
      sem_custo_registado: { total: k.noCost.length, envios: k.noCost.slice(0, 15).map(ship) },
      preco_alterado_a_mao: { total: k.manual.length, envios: k.manual.slice(0, 15).map(ship) },
      fora_da_tabela: { total: k.offTariff.length, envios: k.offTariff.slice(0, 15).map(o => ({ ...ship(o.row), preco_da_tabela_sem_iva: euros(o.expectedCents) })) },
      sem_tabela_registada: k.noTariff,
      aviso: all.length > 5000 ? `Analisados os 5000 envios mais recentes de ${all.length}.` : undefined,
      nota: "Valores sem IVA. «Fora da tabela» compara o preço cobrado com a tabela do cliente gravada quando o envio foi criado (inclui taxas especiais). Envios antigos sem tabela gravada não são verificados.",
    })
  }
  if (name === "preparar_email_cobranca") {
    const [billing, clients] = await Promise.all([deps.billing(), deps.clients()])
    const match = findClients(clients, args.cliente)
    if (!match.length) return JSON.stringify({ erro: "Nenhum cliente com esse nome, código ou NIF." })
    if (match.length > 1) return JSON.stringify({ varios: match.slice(0, 10).map(c => ({ cliente: clientName(c), codigo: c.code })), nota: "Pergunta qual destes." })
    const c = match[0]
    const overdue = overdueInvoices(billing, clients, { clientIds: [c.id] })
    const list = overdue.por_cliente[0]?.faturas || []
    if (!list.length) return JSON.stringify({ erro: `${clientName(c)} não tem faturas em atraso.` })
    const { data: last } = await db.from("audit_log").select("created_at").eq("tenant_id", scope.tenant).eq("action", OPS_REMINDER_ACTION).eq("details->>client_id", c.id).order("created_at", { ascending: false }).limit(1).maybeSingle()
    deps.onCard?.(reminderCard(c, list, overdue.total_em_divida_sem_iva, last?.created_at))
    return JSON.stringify({ preparado: true, cliente: clientName(c), para: c.billing_email || c.email || "sem email", faturas: list.length, ultimo_lembrete: day(last?.created_at),
      nota: "Rascunho mostrado num cartão para a equipa rever e enviar. Nada foi enviado." })
  }
  if (name === "preparar_recolha") {
    const ref = text(args.referencia, 40)
    let read = db.from("audit_log").select("id, created_at, details").eq("tenant_id", scope.tenant).eq("action", PICKUP_REQUEST_ACTION)
    read = ref ? read.eq("details->>reference", ref.toUpperCase()) : read.eq("details->>status", "pending")
    const { data, error } = await read.order("created_at", { ascending: true }).limit(200)
    if (error) throw new Error("pickup requests lookup failed")
    const rows = ((data || []) as PickupRow[]).filter(r => r.details.status === "pending")
    if (!rows.length) return JSON.stringify({ erro: ref ? `O pedido ${ref} não existe ou já não está pendente.` : "Não há pedidos de recolha pendentes." })
    // Most urgent first: requested day already passed or soonest.
    const picked = rows.sort((a, b) => (a.details.pickup?.date || "9999").localeCompare(b.details.pickup?.date || "9999")).slice(0, MAX_CARDS)
    for (const r of picked) deps.onCard?.({ kind: "recolha", requestId: r.id, referencia: r.details.reference || "", cliente: r.details.client_name || "Cliente",
      dia: day(r.details.pickup?.date), volumes: r.details.pickup?.volumes, localidade: r.details.pickup?.city,
      transportadora: r.details.pickup?.carrier === "correos_express" ? "Correos Express" : "CTT Expresso", diaPassou: (r.details.pickup?.date || "9999") < today })
    return JSON.stringify({ preparados: picked.length, pendentes: rows.length, nota: "Cartões mostrados; cada um abre o formulário de agendamento já preenchido. Nada foi agendado." })
  }
  if (name === "preparar_incidencia") {
    const guia = text(args.guia, 60), stale = Math.min(Math.max(Number.parseInt(String(args.dias_parado ?? 4), 10) || 4, 1), 60)
    const motivo = text(args.motivo, 300)
    const active = ["pendente", "recolha", "recolhido", "entrada_rede", "em_distribuicao"]
    let read = db.from("shipments").select(SHIP_COLUMNS).eq("tenant_id", scope.tenant)
    read = guia ? read.or(`tracking_number.eq.${guia.replace(/[^\w-]/g, "")},carrier_tracking_number.eq.${guia.replace(/[^\w-]/g, "")}`)
      : read.in("status", active).lt("updated_at", `${addDays(today, -stale)}T00:00:00Z`).gte("created_at", `${addDays(today, -90)}T00:00:00Z`)
    const { data, error } = await read.order("updated_at", { ascending: true }).limit(guia ? 5 : MAX_CARDS)
    if (error) throw new Error("shipments lookup failed")
    const rows = (data || []) as ShipRow[]
    if (!rows.length) return JSON.stringify({ erro: guia ? "Envio não encontrado." : `Não há envios parados há mais de ${stale} dias.` })
    const names = await namesOf()
    const ok = rows.filter(r => active.includes(r.status || ""))
    if (!ok.length) return JSON.stringify({ erro: `O envio está «${statusLabel(rows[0])}»: só envios ativos podem ser marcados como incidência.` })
    for (const r of ok) {
      const idle = r.updated_at ? daysBetween(lisbonDay(new Date(r.updated_at)), today) : undefined
      deps.onCard?.({ kind: "incidencia", shipmentId: r.id, guia: r.tracking_number || r.carrier_tracking_number || "", cliente: r.client_id ? names.get(r.client_id) || "Cliente" : "Cliente",
        estado: statusLabel(r), diasSemAtualizacao: idle, motivo: motivo || `Envio parado: sem atualização da transportadora há ${idle ?? "vários"} dias (${statusLabel(r)}).` })
    }
    return JSON.stringify({ preparados: ok.length, nota: "Cartões mostrados para a equipa confirmar. Nenhum envio foi alterado." })
  }
  if (name === "analise_clientes") {
    const periodo = PERIODS.includes(String(args.periodo)) ? String(args.periodo) : "este_mes"
    const range = opsRange(periodo, today), prev = previousRange(periodo, range)
    const [rows, previous, names] = await Promise.all([readShipments(db, scope.tenant, range.from, range.to), readShipments(db, scope.tenant, prev.from, prev.to), namesOf()])
    return JSON.stringify({ periodo: `${range.label} (${day(range.from)} a ${day(range.to)})`, comparado_com: `${day(prev.from)} a ${day(prev.to)}`, ...analyzeClients(rows, previous, names),
      nota: "Valores sem IVA. Margem = preço ao cliente − custo da transportadora (sell_price − buy_price), só com envios que têm custo registado; rascunhos e anulados não contam." })
  }
  return JSON.stringify({ erro: "Ferramenta desconhecida." })
}
