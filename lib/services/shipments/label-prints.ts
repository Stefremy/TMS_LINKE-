import type { SupabaseClient } from '@supabase/supabase-js'

/** First print or download of a label in the client area. byClient: the client did it (proof for disputes), not staff inside the portal. */
export type LabelPrint = { at: string; byClient: boolean; count: number }

const ACTION = 'shipment_label_printed'

/** Records prints made in the client area, by the client or by staff inside it; prints from Ops never count. Never blocks printing: a failed record only leaves the marker grey. */
export async function recordLabelPrint(db: SupabaseClient, ctx: { tenant_id: string | null; role: string | null; user?: { id?: string } | null }, shipmentId: string, fromPortal = false) {
  if (!ctx.tenant_id || (ctx.role !== 'client' && !fromPortal)) return
  try {
    // The login goes in details: audit_log.user_id references public.users, which the app never fills, so the insert would be rejected.
    const { error } = await db.from('audit_log').insert({ tenant_id: ctx.tenant_id, action: ACTION,
      details: { shipment_id: shipmentId, by_client: ctx.role === 'client', from_portal: fromPortal, user_id: ctx.user?.id ?? null, at: new Date().toISOString() } })
    if (error) console.error('recordLabelPrint: print not saved:', error.message)
  } catch (err) { console.error('recordLabelPrint: print not saved:', err) }
}

export async function loadLabelPrints(db: SupabaseClient, tenantId: string, shipmentIds: string[]) {
  const prints = new Map<string, LabelPrint>()
  const ids = [...new Set(shipmentIds.filter(Boolean))]
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error } = await db.from('audit_log').select('details, created_at').eq('tenant_id', tenantId)
      .eq('action', ACTION).in('details->>shipment_id', ids.slice(i, i + 100))
    if (error) throw new Error('Não foi possível carregar as impressões de etiquetas.')
    for (const row of data ?? []) {
      const d = row.details ?? {}, id = String(d.shipment_id ?? '')
      // Older staff records do not say where they were printed: they never count.
      if (!id || (d.by_client !== true && d.from_portal !== true)) continue
      const at = String(d.at ?? row.created_at ?? ''), prev = prints.get(id)
      const byClient = d.by_client === true, count = (prev?.count ?? 0) + 1
      // A client print always wins over a staff one; between equals, the first.
      const keepPrev = prev && (prev.byClient === byClient ? prev.at < at : prev.byClient)
      prints.set(id, keepPrev ? { ...prev, count } : { at, byClient, count })
    }
  }
  return prints
}
