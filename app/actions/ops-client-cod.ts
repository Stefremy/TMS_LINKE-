'use server'

import { revalidatePath } from 'next/cache'
import { loadOpsCodWorkflow, MISSING_REVIEWED_ACTION } from '@/lib/services/reembolsos/ops-cod-workflow'
import { requestClientCodPayout, recordCodRequestPayment, setCodDispute } from '@/lib/services/reembolsos/client-cod-payout'
import { requirePermission } from '@/lib/auth/context'
import { createAdminClient } from '@/lib/supabase/server'
import { isDateKey, lisbonDate } from '@/lib/billing/recurring-periods'
import { loadOpsCodClients } from '@/lib/services/reembolsos/ops-cod-data'
import { loadClientCodOverview } from '@/lib/services/reembolsos/client-cod-data'
import { filterClientCodRows } from '@/lib/services/reembolsos/client-cod'

export async function getOpsCodClientsAction() {
  const ctx=await requirePermission('Faturação & Contas Correntes')
  return loadOpsCodClients(createAdminClient(),ctx.tenant_id)
}
export async function getOpsClientCodCollectionsAction(clientId:string,from:string,to:string) {
  const ctx=await requirePermission('Faturação & Contas Correntes')
  if(typeof clientId!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(clientId)) throw new Error('Selecione um cliente válido.')
  if(typeof from!=='string'||typeof to!=='string'||!isDateKey(from)||!isDateKey(to)||from>to) throw new Error('Escolha um intervalo de datas válido.')
  const overview=await loadClientCodOverview(createAdminClient(),ctx.tenant_id,clientId)
  return {...overview,from,to,rows:filterClientCodRows(overview.rows,{state:'all',search:'',from,to})}
}

export async function getOpsCodWorkflowAction() {
  const ctx=await requirePermission('Faturação & Contas Correntes')
  return loadOpsCodWorkflow(createAdminClient(),ctx.tenant_id)
}

function validateClientId(clientId:string) {
  if(typeof clientId!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(clientId)) throw new Error('Cliente inválido.')
}
function refreshCodPages() {
  revalidatePath('/ops/tesouraria/reembolsos')
  revalidatePath('/app/[storeSlug]/reembolsos','page')
}
export async function prepareOpsCodPaymentAction(clientId:string) {
  const ctx=await requirePermission('Faturação & Contas Correntes');validateClientId(clientId)
  const result=await requestClientCodPayout(createAdminClient(),ctx,clientId)
  refreshCodPages();return result
}
export async function recordOpsCodPaymentAction(clientId:string,requestId:string,paymentRef:string,paymentDate:string) {
  const ctx=await requirePermission('Faturação & Contas Correntes');validateClientId(clientId)
  if(typeof paymentDate!=='string'||!isDateKey(paymentDate)||paymentDate>lisbonDate()) throw new Error('Escolha uma data de pagamento válida, até hoje.')
  const result=await recordCodRequestPayment(createAdminClient(),ctx,clientId,requestId,paymentRef,paymentDate)
  refreshCodPages();return result
}
export async function setOpsCodDisputeAction(clientId:string,shipmentId:string,reason:string|null) {
  const ctx=await requirePermission('Faturação & Contas Correntes');validateClientId(clientId)
  const result=await setCodDispute(createAdminClient(),ctx,clientId,shipmentId,reason)
  refreshCodPages();return result
}

/** Marks Excel divergence lines as verified: they leave the list and the tab count. The import records are not changed. */
export async function markOpsCodMissingReviewedAction(keys:string[]) {
  const ctx=await requirePermission('Faturação & Contas Correntes')
  if(!Array.isArray(keys)||!keys.length||keys.length>20000||!keys.every(key=>typeof key==='string'&&/^[\w-]{1,80}:\d{1,6}$/.test(key))) throw new Error('Linhas inválidas.')
  const {error}=await createAdminClient().from('audit_log').insert({id:crypto.randomUUID(),tenant_id:ctx.tenant_id,user_id:ctx.user.id,action:MISSING_REVIEWED_ACTION,details:{keys,reviewedAt:new Date().toISOString()}})
  if(error) throw new Error('Não foi possível marcar as linhas como verificadas.')
  refreshCodPages();return {success:true as const}
}

export async function getOpsCodReceiptAction(clientId:string,requestId:string,format:'pdf'|'xlsx'='pdf') {
  const ctx=await requirePermission('Faturação & Contas Correntes')
  validateClientId(clientId)
  if(typeof requestId!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(requestId)) throw new Error('Pedido inválido.')
  if(format!=='pdf'&&format!=='xlsx') throw new Error('Formato de documento inválido.')
  const {loadCodReceiptData}=await import('@/lib/services/reembolsos/reembolso-receipt-data')
  const data=await loadCodReceiptData(createAdminClient(),ctx.tenant_id,clientId,requestId)
  if(format==='xlsx') {
    const {generateCodReceiptExcel}=await import('@/lib/services/reembolsos/reembolso-receipt-excel')
    const document=generateCodReceiptExcel(data)
    return {filename:`Reembolso_${requestId}.xlsx`,base64:document.toString('base64')}
  }
  const {generateCodReceiptPdf}=await import('@/lib/services/reembolsos/reembolso-receipt-pdf')
  const pdf=await generateCodReceiptPdf(data)
  return {filename:`Reembolso_${requestId}.pdf`,base64:pdf.toString('base64')}
}
