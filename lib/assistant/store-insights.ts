/**
 * Store analysis for Linko's analisar_loja: the client's own shipments only, read-only, pure (tested on its own).
 * Rows come from shipments plus the latest snapshot (country, COD). Drafts and cancelled shipments never count.
 */
import { canInvoiceShipment } from "@/lib/billing/shipment-eligibility"

export type StoreRow = {
  id: string; status: string | null; sell_price?: number | string | null; created_at: string
  recipient_name?: string | null; recipient_phone?: string | null; recipient_email?: string | null
  recipient_zip4?: string | null; recipient_country?: string; carrier_code?: string | null
  cod_value?: unknown; cod_enabled?: boolean
}

const fold = (value: unknown) => String(value || "").normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().replace(/\s+/g, " ").trim()
const euros = (cents: number) => `${(cents / 100).toFixed(2).replace(".", ",")} €`
const pct = (part: number, total: number) => total ? `${Math.round((part / total) * 1000) / 10} %`.replace(".", ",") : "0 %"
const returned = (r: StoreRow) => r.status === "devolvido"
const incident = (r: StoreRow) => r.status === "incidencia" || r.status === "com_incidencia"
const delivered = (r: StoreRow) => String(r.status || "").startsWith("entregue")
export const counted = (rows: StoreRow[]) => rows.filter(r => canInvoiceShipment(r))
export function codCentsOf(r: StoreRow) {
  if (!r.cod_enabled) return 0
  const n = typeof r.cod_value === "number" ? r.cod_value : Number.parseFloat(String(r.cod_value ?? "").replace(",", "."))
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) : 0
}

/** Same person across orders: phone first, then email, then the name as written. */
export function customerKey(r: StoreRow) {
  const phone = String(r.recipient_phone || "").replace(/\D/g, "").slice(-9)
  if (phone.length === 9) return `t${phone}`
  const email = String(r.recipient_email || "").trim().toLowerCase()
  if (email.includes("@")) return `e${email}`
  const name = fold(r.recipient_name)
  return name ? `n${name}` : ""
}

type Customer = { nome: string; envios: number; devolvidos: number; codCents: number }
function customers(rows: StoreRow[]) {
  const map = new Map<string, Customer>()
  for (const r of counted(rows)) {
    const key = customerKey(r)
    if (!key) continue
    const c = map.get(key) || { nome: String(r.recipient_name || "").trim() || "(sem nome)", envios: 0, devolvidos: 0, codCents: 0 }
    c.envios++; if (returned(r)) c.devolvidos++
    c.codCents += codCentsOf(r)
    map.set(key, c)
  }
  return map
}

/** Best customers, repeat buyers and who returns most. `before`: shipments before the period, to tell new from returning customers. */
export function storeCustomers(rows: StoreRow[], before: StoreRow[]) {
  const map = customers(rows), earlier = new Set(counted(before).map(customerKey).filter(Boolean))
  const all = [...map.entries()]
  return {
    clientes_diferentes: map.size,
    repetiram_no_periodo: all.filter(([, c]) => c.envios >= 2).length,
    ja_tinham_comprado_antes: all.filter(([k]) => earlier.has(k)).length,
    melhores_clientes: all.map(([, c]) => c).sort((a, b) => b.envios - a.envios || b.codCents - a.codCents).slice(0, 5)
      .map(c => ({ destinatario: c.nome, envios: c.envios, cobrancas: c.codCents ? euros(c.codCents) : undefined, devolvidos: c.devolvidos || undefined })),
    devolvem_mais: all.map(([, c]) => c).filter(c => c.devolvidos > 0).sort((a, b) => b.devolvidos - a.devolvidos || b.devolvidos / b.envios - a.devolvidos / a.envios).slice(0, 5)
      .map(c => ({ destinatario: c.nome, devolvidos: c.devolvidos, envios: c.envios })),
  }
}

/** District for Portugal (by CP4), «Espanha», or the country code. */
export type PlaceOf = (r: StoreRow) => string
type Place = { envios: number; devolvidos: number; incidencias: number }
function byPlace(rows: StoreRow[], placeOf: PlaceOf) {
  const map = new Map<string, Place>()
  for (const r of counted(rows)) {
    const key = placeOf(r), p = map.get(key) || { envios: 0, devolvidos: 0, incidencias: 0 }
    p.envios++; if (returned(r)) p.devolvidos++
    if (incident(r)) p.incidencias++
    map.set(key, p)
  }
  return map
}

/** Where the store sells, where it grows, and where returns and incidents concentrate (places with 5+ shipments). */
export function storeZones(rows: StoreRow[], previous: StoreRow[], placeOf: PlaceOf) {
  const now = byPlace(rows, placeOf), then = byPlace(previous, placeOf)
  const list = [...now.entries()].map(([zona, p]) => ({ zona, ...p, antes: then.get(zona)?.envios ?? 0 }))
  const rate = (p: { envios: number; devolvidos: number; incidencias: number }) => (p.devolvidos + p.incidencias) / p.envios
  return {
    mais_envios: list.sort((a, b) => b.envios - a.envios).slice(0, 8).map(p => ({ zona: p.zona, envios: p.envios, devolucoes: pct(p.devolvidos, p.envios), incidencias: pct(p.incidencias, p.envios) })),
    a_crescer: list.filter(p => p.envios >= 3 && p.envios > p.antes).sort((a, b) => (b.envios - b.antes) - (a.envios - a.antes)).slice(0, 3)
      .map(p => ({ zona: p.zona, envios: p.envios, periodo_anterior: p.antes })),
    mais_devolucoes_ou_incidencias: list.filter(p => p.envios >= 5 && p.devolvidos + p.incidencias > 0).sort((a, b) => rate(b) - rate(a)).slice(0, 3)
      .map(p => ({ zona: p.zona, envios: p.envios, devolucoes: pct(p.devolvidos, p.envios), incidencias: pct(p.incidencias, p.envios) })),
  }
}

const WEEKDAYS = ["domingo", "segunda-feira", "terça-feira", "quarta-feira", "quinta-feira", "sexta-feira", "sábado"]
/** This period against the previous one, and the busiest weekday. `dayOf` gives the Lisbon YYYY-MM-DD of a row. */
export function storeRhythm(rows: StoreRow[], previous: StoreRow[], dayOf: (r: StoreRow) => string) {
  const totals = (list: StoreRow[]) => { const c = counted(list); return { envios: c.length, cents: c.reduce((s, r) => s + Math.round(Number(r.sell_price || 0) * 100), 0), devolvidos: c.filter(returned).length } }
  const a = totals(rows), b = totals(previous)
  const change = (x: number, y: number) => y ? `${x >= y ? "+" : ""}${Math.round(((x - y) / y) * 100)} %` : undefined
  const weekdays = WEEKDAYS.map(() => 0)
  for (const r of counted(rows)) weekdays[new Date(`${dayOf(r)}T12:00:00Z`).getUTCDay()]++
  const order = [1, 2, 3, 4, 5, 6, 0]
  return {
    este_periodo: { envios: a.envios, gastos_sem_iva: euros(a.cents), devolucoes: a.devolvidos },
    periodo_anterior: { envios: b.envios, gastos_sem_iva: euros(b.cents), devolucoes: b.devolvidos },
    variacao: { envios: change(a.envios, b.envios), gastos: change(a.cents, b.cents) },
    envios_por_dia_da_semana: order.map(d => ({ dia: WEEKDAYS[d], envios: weekdays[d] })),
    dia_com_mais_envios: a.envios ? WEEKDAYS[order.reduce((best, d) => weekdays[d] > weekdays[best] ? d : best, 1)] : undefined,
  }
}

/** COD per month: how many, how much, and how many came back (returned) instead of being paid. */
export function storeCod(rows: StoreRow[], dayOf: (r: StoreRow) => string) {
  const months = new Map<string, { envios: number; cents: number; devolvidas: number; entregues: number }>()
  for (const r of counted(rows)) {
    const cents = codCentsOf(r)
    if (!cents) continue
    const key = dayOf(r).slice(0, 7), m = months.get(key) || { envios: 0, cents: 0, devolvidas: 0, entregues: 0 }
    m.envios++; m.cents += cents
    if (returned(r)) m.devolvidas++
    if (delivered(r)) m.entregues++
    months.set(key, m)
  }
  const list = [...months.entries()].sort(([a], [b]) => a.localeCompare(b))
  const sum = list.reduce((s, [, m]) => ({ envios: s.envios + m.envios, cents: s.cents + m.cents, devolvidas: s.devolvidas + m.devolvidas }), { envios: 0, cents: 0, devolvidas: 0 })
  return {
    por_mes: list.map(([mes, m]) => ({ mes: `${mes.slice(5)}/${mes.slice(0, 4)}`, envios_a_cobranca: m.envios, valor: euros(m.cents), entregues: m.entregues, devolvidas: m.devolvidas, taxa_devolvidas: pct(m.devolvidas, m.envios) })),
    total: { envios_a_cobranca: sum.envios, valor: euros(sum.cents), devolvidas: sum.devolvidas, taxa_devolvidas: pct(sum.devolvidas, sum.envios) },
  }
}
