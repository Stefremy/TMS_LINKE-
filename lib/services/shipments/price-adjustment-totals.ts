import type { SupabaseClient } from '@supabase/supabase-js'

/** Net price change of a shipment after creation: CTT weight corrections plus manual price edits. */
export type PriceAdjustmentTotal = { difference: number; count: number; weight: boolean; manual: boolean }

const num = (v: unknown) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v))

export async function loadPriceAdjustmentTotals(db: SupabaseClient, tenantId: string, shipmentIds: string[]) {
  const totals = new Map<string, PriceAdjustmentTotal>()
  const ids = [...new Set(shipmentIds.filter(Boolean))]
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error } = await db.from('audit_log').select('action, details').eq('tenant_id', tenantId)
      .in('action', ['shipment_weight_adjustment', 'shipment_price_adjustment']).in('details->>shipment_id', ids.slice(i, i + 100))
    if (error) throw new Error('Não foi possível carregar os ajustes de preço.')
    for (const row of data ?? []) {
      const d = row.details ?? {}, id = String(d.shipment_id ?? '')
      if (!id) continue
      const cents = Math.round((num(d.difference) ?? (num(d.price) ?? 0) - (num(d.previousPrice) ?? 0)) * 100)
      const t = totals.get(id) ?? { difference: 0, count: 0, weight: false, manual: false }
      t.difference = Math.round(t.difference * 100 + cents) / 100
      t.count++
      if (row.action === 'shipment_weight_adjustment') t.weight = true; else t.manual = true
      totals.set(id, t)
    }
  }
  return totals
}
