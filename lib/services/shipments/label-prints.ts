import type { SupabaseClient } from '@supabase/supabase-js'

/** When the client first printed or downloaded a shipment's label. Only the client counts: it is the proof for disputes. */
export type LabelPrint = { at: string; byClient: boolean; count: number }

const ACTION = 'shipment_label_printed'

/** Records client prints only (staff prints never prove anything). Never blocks printing: a failed record only leaves the marker grey. */
export async function recordLabelPrint(db: SupabaseClient, ctx: { tenant_id: string | null; role: string | null; user?: { id?: string } | null }, shipmentId: string) {
  if (!ctx.tenant_id || ctx.role !== 'client') return
  try {
    await db.from('audit_log').insert({ tenant_id: ctx.tenant_id, user_id: ctx.user?.id ?? null, action: ACTION,
      details: { shipment_id: shipmentId, by_client: ctx.role === 'client', at: new Date().toISOString() } })
  } catch { /* marker only */ }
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
      // Older staff records (before only client prints were kept) never count.
      if (!id || d.by_client !== true) continue
      const at = String(d.at ?? row.created_at ?? ''), prev = prints.get(id)
      prints.set(id, { at: prev && prev.at < at ? prev.at : at, byClient: true, count: (prev?.count ?? 0) + 1 })
    }
  }
  return prints
}
