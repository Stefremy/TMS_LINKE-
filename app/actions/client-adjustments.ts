'use server'

import { requireClientAccess } from '@/lib/auth/context'
import { createAdminClient } from '@/lib/supabase/server'

export type ClientAdjustment = {
  id: string
  at: string
  kind: 'weight' | 'price'
  shipmentId: string
  tracking: string
  previousPrice: number
  price: number
  difference: number
  previousWeightKg: number | null
  weightKg: number | null
}

const num = (v: unknown) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v))

/** Weight-tier corrections and manual price changes of this client's shipments, newest first. */
export async function getClientAdjustmentsAction(clientId: string): Promise<ClientAdjustment[]> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(clientId)) throw new Error('Cliente inválido.')
  const ctx = await requireClientAccess(clientId)
  const db = createAdminClient()
  // shortcut: last 500 only, no paging; add paging if a client ever has more adjustments.
  const { data, error } = await db.from('audit_log').select('id, created_at, action, details').eq('tenant_id', ctx.tenant_id)
    .in('action', ['shipment_weight_adjustment', 'shipment_price_adjustment']).eq('details->>client_id', clientId)
    .order('created_at', { ascending: false }).limit(500)
  if (error) throw new Error('Não foi possível carregar os ajustes.')

  // Manual changes the team chose not to announce stay internal, as does their reason and author.
  const rows = (data ?? []).filter(r => r.action === 'shipment_weight_adjustment' || r.details?.notified === true)
  const ids = [...new Set(rows.map(r => String(r.details?.shipment_id ?? '')).filter(Boolean))]
  const { data: shipments, error: shipmentError } = ids.length
    ? await db.from('shipments').select('id, tracking_number, carrier_tracking_number').eq('tenant_id', ctx.tenant_id).eq('client_id', clientId).in('id', ids)
    : { data: [], error: null }
  if (shipmentError) throw new Error('Não foi possível carregar os ajustes.')
  const tracking = new Map((shipments ?? []).map(s => [s.id, s.tracking_number || s.carrier_tracking_number || s.id]))

  return rows.filter(r => tracking.has(r.details.shipment_id)).map(r => {
    const d = r.details
    const previousPrice = num(d.previousPrice) ?? 0, price = num(d.price) ?? 0
    return {
      id: String(r.id), at: r.created_at, kind: r.action === 'shipment_weight_adjustment' ? 'weight' : 'price',
      shipmentId: d.shipment_id, tracking: tracking.get(d.shipment_id)!,
      previousPrice, price, difference: num(d.difference) ?? Math.round((price - previousPrice) * 100) / 100,
      previousWeightKg: num(d.previousWeightKg), weightKg: num(d.weightKg),
    }
  })
}
