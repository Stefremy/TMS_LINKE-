import { requireEmployee } from '@/lib/auth/context'
import { createAdminClient } from '@/lib/supabase/server'
import { financialPdfResponse } from '@/lib/services/billing/document-access'
import { creditMoloni } from '@/lib/billing/credit-notes/service'
import { readIndemnity } from '@/lib/billing/indemnity-credit-note'
import { downloadMoloniPdf, moloniPdfLinkWithRetry } from '@/lib/moloni/pdf-download'
export const dynamic = 'force-dynamic'

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const ctx = await requireEmployee('Faturação & Contas Correntes')
    const { id } = await params
    const db = createAdminClient()
    const note = await readIndemnity(db, ctx.tenant_id, id).then(i => i.credit_note).catch(() => undefined)
    if (note?.state !== 'issued' || !note.document_id) return financialPdfResponse('Documento não encontrado.', { status: 404 })
    const { moloni } = await creditMoloni(db, ctx.tenant_id, note.company_id)
    const link = await moloniPdfLinkWithRetry(moloni, note.document_id)
    if (!link) return financialPdfResponse('PDF ainda a ser processado pelo Moloni. Aguarde alguns segundos e tente novamente.', { status: 502 })
    const name = String(note.number || id).replace(/[\/\\]/g, '_')
    return financialPdfResponse(await downloadMoloniPdf(link), { headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="Nota_Credito_${name}.pdf"` } })
  } catch (err) {
    console.error('Indemnity credit note PDF error:', err)
    return financialPdfResponse('Não foi possível obter o PDF. Tente novamente mais tarde.', { status: 502 })
  }
}
