import { NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/server'
import { archiveMonthDocuments, archivePeriods, type ArchiveRunResult } from '@/lib/billing/document-archive'
import { lisbonDate } from '@/lib/billing/recurring-periods'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

/** Daily copy of every issued Moloni document (previous + current month) into the TMS archive. */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET
  if (!secret) return NextResponse.json({ error: 'CRON_SECRET is not configured' }, { status: 503 })
  if (request.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'Não autorizado' }, { status: 401 })
  }
  const db = createAdminClient()
  const { data, error } = await db.from('audit_log').select('tenant_id').eq('action', 'moloni_connection_config')
  if (error) return NextResponse.json({ error: 'Não foi possível listar ligações Moloni.' }, { status: 500 })
  // Leave headroom under maxDuration; whatever is left is picked up the next day.
  const deadline = Date.now() + 240_000
  const results: ({ tenant: string; error?: string } & Partial<ArchiveRunResult>)[] = []
  for (const tenant of new Set((data || []).map(r => r.tenant_id as string))) {
    for (const period of archivePeriods(lisbonDate())) {
      try {
        const result = await archiveMonthDocuments(db, tenant, period, deadline)
        if (result) results.push({ tenant, ...result })
      } catch (err) {
        results.push({ tenant, period, error: err instanceof Error ? err.message : String(err) })
      }
    }
  }
  const ok = results.every(r => !r.error && !r.failed)
  return NextResponse.json({ success: ok, results }, { status: ok ? 200 : 207, headers: { 'Cache-Control': 'private, no-store' } })
}
