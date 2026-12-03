"use server"
import { createAdminClient } from "@/lib/supabase/server"
import { requireEmployee } from "@/lib/auth/context"
import { errorMessage } from "@/lib/errors"
import { ARCHIVE_BUCKET, archiveFolder, archiveMonthDocuments, type ArchiveRunResult } from "@/lib/billing/document-archive"

const PERMISSION = "Faturação & Contas Correntes"
const PERIOD = /^\d{4}-(0[1-9]|1[0-2])$/

export type ArchivedFile = { name: string; url: string | null; size: number | null }

/** Files archived for one month, each with a 1-hour download link. */
export async function getArchivedDocumentsAction(period: string): Promise<{ files: ArchivedFile[]; error?: string }> {
  const ctx = await requireEmployee(PERMISSION)
  if (!PERIOD.test(period)) return { files: [], error: "Mês inválido." }
  const storage = createAdminClient().storage.from(ARCHIVE_BUCKET)
  const folder = archiveFolder(ctx.tenant_id, period)
  const { data, error } = await storage.list(folder, { limit: 10_000, sortBy: { column: "name", order: "asc" } })
  if (error) return { files: [], error: "Não foi possível abrir o arquivo." }
  const files = (data || []).filter(file => file.name.endsWith(".pdf"))
  if (!files.length) return { files: [] }
  const { data: signed } = await storage.createSignedUrls(files.map(file => `${folder}/${file.name}`), 3600, { download: true })
  return { files: files.map((file, i) => ({ name: file.name.replace(/^\d+-/, ""), url: signed?.[i]?.signedUrl || null, size: Number(file.metadata?.size) || null })) }
}

/** Archives one month now (e.g. months before the daily job existed); bounded so the request finishes. */
export async function archiveMonthNowAction(period: string): Promise<{ result?: ArchiveRunResult; error?: string }> {
  const ctx = await requireEmployee(PERMISSION)
  if (!PERIOD.test(period)) return { error: "Mês inválido." }
  try {
    const result = await archiveMonthDocuments(createAdminClient(), ctx.tenant_id, period, Date.now() + 45_000)
    return result ? { result } : { error: "Sem ligação Moloni de Produção." }
  } catch (err) {
    return { error: errorMessage(err) || "Não foi possível arquivar este mês." }
  }
}
