import { canInvoiceShipment } from "@/lib/billing/shipment-eligibility"

/** Pure analyses for Linko Ops (tested on their own). Money in cents, without VAT. */
export type InsightRow = { id: string; client_id: string | null; status: string | null; carrier_code: string | null; sell_price: number | string | null; buy_price: number | string | null
  created_at: string; recipient_zip4: string | null; recipient_country?: string }
export type OverdueByClient = Map<string, { faturas: number; cents: number; maxDias: number }>
export type Light = "vermelho" | "amarelo" | "verde"

const cents = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? Math.round(n * 100) : 0 }
const euros = (c: number) => `${(c / 100).toFixed(2).replace(".", ",")} €`
const pct = (part: number, total: number) => total ? `${(Math.round((part / total) * 1000) / 10).toString().replace(".", ",")} %` : "0 %"
const dayDiff = (from: string, to: string) => Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000)

/**
 * Client health from the last 90 days of shipments and the overdue invoices. Points per signal:
 * stopped sending (3), shipments fell by half (2) or a quarter (1), invoice overdue > 30 days (2) or any (1),
 * returns+incidents ≥ 10 % (1), margin < 10 % (1) or negative (2). ≥ 3 points = vermelho, 1–2 = amarelo.
 */
export function clientHealth(rows: InsightRow[], today: string, overdue: OverdueByClient, lisbonDay: (iso: string) => string) {
  type G = { recent: number; previous: number; last: string; sell: number; sellC: number; buy: number; bad: number; count60: number }
  const groups = new Map<string, G>()
  for (const r of rows) {
    if (!r.client_id || !canInvoiceShipment(r)) continue
    const d = lisbonDay(r.created_at), age = dayDiff(d, today)
    const g = groups.get(r.client_id) || { recent: 0, previous: 0, last: "", sell: 0, sellC: 0, buy: 0, bad: 0, count60: 0 }
    if (age < 30) g.recent++; else if (age < 60) g.previous++
    if (age < 60) {
      g.count60++; g.sell += cents(r.sell_price)
      if (cents(r.buy_price)) { g.buy += cents(r.buy_price); g.sellC += cents(r.sell_price) }
      if (r.status === "devolvido" || r.status === "incidencia") g.bad++
    }
    if (d > g.last) g.last = d
    groups.set(r.client_id, g)
  }
  for (const id of overdue.keys()) if (!groups.has(id)) groups.set(id, { recent: 0, previous: 0, last: "", sell: 0, sellC: 0, buy: 0, bad: 0, count60: 0 })
  return [...groups].map(([id, g]) => {
    const reasons: string[] = []
    let points = 0
    const idle = g.last ? dayDiff(g.last, today) : null
    if (idle !== null && idle >= 14 && g.previous + g.recent >= 5) { points += 3; reasons.push(`sem envios há ${idle} dias`) }
    else if (g.previous >= 5 && g.recent < g.previous * 0.5) { points += 2; reasons.push(`envios caíram de ${g.previous} para ${g.recent} (últimos 30 dias)`) }
    else if (g.previous >= 5 && g.recent < g.previous * 0.75) { points += 1; reasons.push(`envios caíram de ${g.previous} para ${g.recent} (últimos 30 dias)`) }
    const o = overdue.get(id)
    if (o) { points += o.maxDias > 30 ? 2 : 1; reasons.push(`${o.faturas} ${o.faturas === 1 ? "fatura" : "faturas"} em atraso (${euros(o.cents)} sem IVA, ${o.maxDias} dias)`) }
    if (g.count60 >= 10 && g.bad / g.count60 >= 0.1) { points += 1; reasons.push(`${pct(g.bad, g.count60)} devoluções e incidências`) }
    if (g.count60 >= 10 && g.sellC > 0) {
      const margin = g.sellC - g.buy
      if (margin < 0) { points += 2; reasons.push(`margem negativa (${euros(margin)})`) }
      else if (margin / g.sellC < 0.1) { points += 1; reasons.push(`margem baixa (${pct(margin, g.sellC)})`) }
    }
    const light: Light = points >= 3 ? "vermelho" : points >= 1 ? "amarelo" : "verde"
    return { id, light, points, reasons, recent: g.recent, previous: g.previous, idle, sellCents: g.sell }
  })
}

/** Margin by carrier and by zone. `zoneOf` maps a row to its zone (country / Madeira / Açores / Continente). */
export function carrierMargins(rows: InsightRow[], zoneOf: (r: InsightRow) => string) {
  type G = { envios: number; sell: number; buy: number; negativos: number; perda: number }
  const add = (map: Map<string, G>, key: string, r: InsightRow) => {
    const g = map.get(key) || { envios: 0, sell: 0, buy: 0, negativos: 0, perda: 0 }, s = cents(r.sell_price), b = cents(r.buy_price)
    g.envios++; g.sell += s; g.buy += b; if (s - b < 0) { g.negativos++; g.perda += b - s }
    map.set(key, g)
  }
  const byCarrier = new Map<string, G>(), byZone = new Map<string, G>(), byCarrierZone = new Map<string, G>()
  let semCusto = 0
  for (const r of rows) {
    if (!canInvoiceShipment(r)) continue
    if (!cents(r.buy_price)) { semCusto++; continue }
    const carrier = r.carrier_code === "correos" || r.carrier_code === "correos_express" ? "Correos Express" : "CTT Expresso", zone = zoneOf(r)
    add(byCarrier, carrier, r); add(byZone, zone, r); add(byCarrierZone, `${carrier} · ${zone}`, r)
  }
  const line = ([name, g]: [string, G]) => ({ nome: name, envios: g.envios, faturado_sem_iva: euros(g.sell), custo_sem_iva: euros(g.buy), margem_sem_iva: euros(g.sell - g.buy),
    margem_pct: pct(g.sell - g.buy, g.sell), envios_com_prejuizo: g.negativos, perda_nesses_envios_sem_iva: g.negativos ? euros(g.perda) : undefined })
  const sorted = (map: Map<string, G>) => [...map].sort((a, b) => (b[1].sell - b[1].buy) - (a[1].sell - a[1].buy)).map(line)
  return {
    por_transportadora: sorted(byCarrier),
    por_zona: sorted(byZone),
    com_prejuizo: [...byCarrierZone].filter(([, g]) => g.sell - g.buy < 0 || g.negativos > 0).sort((a, b) => (a[1].sell - a[1].buy) - (b[1].sell - b[1].buy)).slice(0, 10).map(line),
    envios_sem_custo_registado: semCusto,
  }
}

/** What the shipment's frozen tariff (weight_pricing_basis) says it should cost; null = no tariff recorded. */
export type TariffCheck = { manual: boolean; expectedCents: number | null }

/**
 * Cost control over billable shipments: sold below carrier cost, no cost recorded, price changed by hand,
 * and price different from the tariff frozen when the shipment was created. Cents, without VAT.
 */
export function costControl<R extends InsightRow>(rows: R[], tariff: Map<string, TariffCheck>) {
  const belowCost: { row: R; lossCents: number }[] = [], noCost: R[] = [], manual: R[] = [], offTariff: { row: R; expectedCents: number }[] = []
  let noTariff = 0
  for (const r of rows) {
    if (!canInvoiceShipment(r)) continue
    const sell = cents(r.sell_price), buy = cents(r.buy_price), t = tariff.get(r.id)
    if (!buy) noCost.push(r)
    else if (sell < buy) belowCost.push({ row: r, lossCents: buy - sell })
    if (t?.manual) manual.push(r)
    else if (t && t.expectedCents === null) noTariff++
    else if (t && t.expectedCents !== sell) offTariff.push({ row: r, expectedCents: t.expectedCents! })
  }
  return { belowCost: belowCost.sort((a, b) => b.lossCents - a.lossCents), lossCents: belowCost.reduce((s, b) => s + b.lossCents, 0), noCost, manual, offTariff, noTariff }
}
