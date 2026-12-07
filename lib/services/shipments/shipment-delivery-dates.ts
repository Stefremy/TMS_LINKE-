import type { SupabaseClient } from '@supabase/supabase-js'
import { isDeliveredStatus } from '@/lib/status-helpers'

type DeliveryEvent = { shipment_id: string; event_code?: string | null; description?: string | null; timestamp?: string | null }

/** CTT: EMI. Correos: 4. Older records only have the carrier's text; a failed attempt or a return to the sender is not delivery. */
export function isDeliveryEvent(event: Pick<DeliveryEvent, 'event_code' | 'description'>): boolean {
  if (['EMI', '4', '04'].includes((event.event_code || '').trim().toUpperCase())) return true
  const text = `${event.event_code || ''} ${event.description || ''}`.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  return /\b(?:entregue|entregad[oa]|entrega conseguida|delivered)\b/.test(text) &&
    !/\b(?:nao|no|not)\s+(?:\w+\s+)?(?:entreg|delivered)|remetente|remitente|devol/.test(text)
}

/** Delivery time of the delivered shipments in the list, from their saved tracking events; no carrier requests. */
export async function loadShipmentDeliveryDates(db: SupabaseClient, tenantId: string, shipments: { id: string; status?: string | null }[]) {
  const dates = new Map<string, string>()
  const ids = shipments.filter(s => isDeliveredStatus(s.status)).map(s => s.id)
  for (let start = 0; start < ids.length; start += 100) {
    for (let offset = 0; ; offset += 1000) {
      const { data, error } = await db.from('tracking_events').select('shipment_id,event_code,description,timestamp')
        .eq('tenant_id', tenantId).in('shipment_id', ids.slice(start, start + 100))
        .or('event_code.in.(EMI,4,04),event_code.ilike.*entreg*,description.ilike.*entreg*,description.ilike.*delivered*')
        .order('timestamp', { ascending: false }).order('id').range(offset, offset + 999)
      if (error) throw new Error('Não foi possível consultar as datas de entrega.')
      // Newest first: the last delivery event is the one that closed the shipment.
      for (const event of (data || []) as DeliveryEvent[])
        if (event.timestamp && !dates.has(event.shipment_id) && isDeliveryEvent(event)) dates.set(event.shipment_id, event.timestamp)
      if (!data || data.length < 1000) break
    }
  }
  return dates
}
