import { loadFinancialDocument, financialPdfResponse } from '@/lib/services/billing/document-access'
import { creditMoloni } from '@/lib/billing/credit-notes/service'
import { downloadMoloniPdf, moloniPdfLinkWithRetry } from '@/lib/moloni/pdf-download'
export const dynamic='force-dynamic'
export async function GET(_request:Request,{params}:{params:Promise<{id:string}>}) {
  try {
    const {id}=await params,access=await loadFinancialDocument(id,'credit_note')
    if (!access) return financialPdfResponse('Documento não encontrado.',{status:404})
    const note=access.document.details
    if (!note.document_id) return financialPdfResponse('Documento não disponível.',{status:404})
    if (note.state!=='issued' && access.ctx.role==='client') return financialPdfResponse('Documento não disponível.',{status:404})
    const {moloni}=await creditMoloni(access.supabase,access.ctx.tenant_id,String(note.company_id))
    const link = await moloniPdfLinkWithRetry(moloni, Number(note.document_id))
    if (!link) return financialPdfResponse('PDF ainda a ser processado pelo Moloni. Aguarde alguns segundos e tente novamente.',{status:502})
    const buffer=await downloadMoloniPdf(link)
    const cleanNumber = String(note.number || id).replace(/[\/\\]/g, '_')
    return financialPdfResponse(buffer,{headers:{'Content-Type':'application/pdf','Content-Disposition':`attachment; filename="Nota_Credito_${cleanNumber}.pdf"`}})
  } catch(err) {
    console.error('Credit note PDF download error:', err)
    return financialPdfResponse('Não foi possível obter o PDF. Tente novamente mais tarde.',{status:502})
  }
}
