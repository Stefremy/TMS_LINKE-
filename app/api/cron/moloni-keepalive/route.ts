import { NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/server'
import { getMoloniConnection, moloniClientFor } from '@/lib/moloni/connection'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

/** Daily renewal of the live (Produção) token so an idle Moloni connection never reaches the refresh-token expiry. */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET
  if (!secret) return NextResponse.json({ error: 'CRON_SECRET is not configured' }, { status: 503 })
  if (request.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'Não autorizado' }, { status: 401 })
  }
  const db = createAdminClient()
  const { data, error } = await db.from('audit_log').select('tenant_id').eq('action', 'moloni_connection_config')
  if (error) return NextResponse.json({ error: 'Não foi possível listar ligações Moloni.' }, { status: 500 })

  const results: { tenant: string; ok: boolean; error?: string }[] = []
  for (const tenant of new Set((data || []).map(r => r.tenant_id as string))) {
    const connection = await getMoloniConnection(db, tenant, 'live').catch(() => null)
    if (!connection) continue
    try {
      await moloniClientFor(connection, tenant).getAccessToken()
      results.push({ tenant, ok: true })
    } catch (err) {
      results.push({ tenant, ok: false, error: err instanceof Error ? err.message : String(err) })
    }
  }
  return NextResponse.json({ success: results.every(r => r.ok), results }, { status: results.every(r => r.ok) ? 200 : 207 })
}
