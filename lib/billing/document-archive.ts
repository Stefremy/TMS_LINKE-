import type { SupabaseClient } from '@supabase/supabase-js'
import { getMoloniConnection, moloniClientFor } from '@/lib/moloni/connection'
import { downloadMoloniPdf, moloniPdfLinkWithRetry } from '@/lib/moloni/pdf-download'

export const ARCHIVE_BUCKET = 'billing-archive'

/** Fields of Moloni documents/getModifiedSince that the archive uses. */
export type MoloniListedDocument = {
  document_id: number
  number?: number | string
  date?: string
  status?: number
  entity_name?: string
  document_type?: { saft_code?: string } | null
  document_set?: { name?: string } | null
}

export type ArchiveRunResult = { period: string; found: number; archived: number; alreadyArchived: number; failed: number; pending: number }

/** The month (YYYY-MM) to archive is the one before `today` plus the current one, so late documents are still caught. */
export function archivePeriods(today: string): string[] {
  const [year, month] = today.split('-').map(Number)
  const previous = month === 1 ? `${year - 1}-12` : `${year}-${String(month - 1).padStart(2, '0')}`
  return [previous, today.slice(0, 7)]
}

/** Stable, readable file name: the leading document id makes it unique and lets us tell what is already stored. */
export function archiveFileName(doc: MoloniListedDocument): string {
  const clean = (value: unknown) => String(value ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9-]+/g, '_').replace(/^_+|_+$/g, '')
  const label = [doc.document_type?.saft_code, doc.document_set?.name, doc.number].map(clean).filter(Boolean).join('_')
  return `${doc.document_id}-${label || 'documento'}.pdf`
}

/** Issued (not draft) documents dated inside the month. */
export function documentsOfMonth(docs: MoloniListedDocument[], period: string): MoloniListedDocument[] {
  const seen = new Set<number>()
  return docs.filter(doc => {
    if (!doc.document_id || seen.has(doc.document_id) || doc.status === 0 || !String(doc.date || '').startsWith(period)) return false
    seen.add(doc.document_id)
    return true
  })
}

export const archiveFolder = (tenantId: string, period: string) => `${tenantId}/${period}`

/** Copies every issued Moloni document of the month (live company) into storage; stops cleanly at `deadline` (ms epoch). */
export async function archiveMonthDocuments(db: SupabaseClient, tenantId: string, period: string, deadline: number): Promise<ArchiveRunResult | null> {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) throw new Error('Mês inválido.')
  const connection = await getMoloniConnection(db, tenantId, 'live')
  if (!connection) return null
  const moloni = moloniClientFor(connection, tenantId)
  const listed: MoloniListedDocument[] = []
  for (let offset = 0; offset < 20_000; offset += 50) {
    const page = await moloni.request('documents/getModifiedSince', { lastmodified: `${period}-01 00:00:00`, qty: 50, offset }) as MoloniListedDocument[]
    if (!Array.isArray(page)) break
    listed.push(...page)
    if (page.length < 50) break
  }
  const docs = documentsOfMonth(listed, period)
  const folder = archiveFolder(tenantId, period)
  const { data: existing, error } = await db.storage.from(ARCHIVE_BUCKET).list(folder, { limit: 10_000 })
  if (error) throw new Error('Não foi possível consultar o arquivo.')
  const stored = new Set((existing || []).map(file => file.name.split('-')[0]))
  const result: ArchiveRunResult = { period, found: docs.length, archived: 0, alreadyArchived: 0, failed: 0, pending: 0 }
  for (const doc of docs) {
    if (stored.has(String(doc.document_id))) { result.alreadyArchived++; continue }
    if (Date.now() > deadline) { result.pending++; continue }
    try {
      const link = await moloniPdfLinkWithRetry(moloni, doc.document_id)
      if (!link) throw new Error('PDF indisponível')
      const pdf = await downloadMoloniPdf(link)
      const { error: uploadError } = await db.storage.from(ARCHIVE_BUCKET).upload(`${folder}/${archiveFileName(doc)}`, pdf, { contentType: 'application/pdf', upsert: false })
      if (uploadError) throw uploadError
      result.archived++
    } catch (err) {
      console.warn(`Arquivo: documento ${doc.document_id} não arquivado`, err)
      result.failed++
    }
  }
  return result
}
