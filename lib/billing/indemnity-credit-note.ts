import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { MoloniClient } from '@/lib/moloni/moloni-client'
import { lisbonDate } from './recurring-periods'
import { IndemnityError } from './indemnities'
import type { Indemnity, IndemnityCreditNote } from './indemnities-types'

/**
 * Credit note for an indemnity. Moloni only accepts a credit note without an invoice when it is a
 * "rappel" (tested on 10/12/2026: otherwise `associated_documents` and `related_id` are required), so
 * the note is a rappel for the incident date, one "Indemnização" line, not subject to VAT (M99).
 */
export const INDEMNITY_EXEMPTION_REASON = 'M99'
/** A lost answer may still create the document: wait this long before a retry may create another. */
const RETRY_AFTER_MS = 120_000

export interface IndemnityBeneficiary { vat: string; name: string; address?: string; zipCode?: string; city?: string; countryCode?: string; email?: string }
type Moloni = Pick<MoloniClient, 'request' | 'getCustomerByVat' | 'createCustomer' | 'resolveDocumentSet' | 'getGenericProductId'>
export interface IndemnityCreditDeps { moloni: Moloni; companyId: string; beneficiary: IndemnityBeneficiary; documentSetId?: number | null; now?: Date }

type Actor = { tenant_id: string; user: { id: string } }
const record = (value: unknown) => (value && typeof value === 'object' ? value as Record<string, unknown> : {})
const day = (key: string) => key.split('-').reverse().join('/')

export async function readIndemnity(db: SupabaseClient, tenantId: string, id: string) {
  const { data, error } = await db.from('audit_log').select('details').eq('tenant_id', tenantId).eq('action', 'client_indemnity').eq('id', id).maybeSingle()
  if (error || !data) throw new IndemnityError('Indemnização não encontrada.')
  return data.details as Indemnity
}

/** Guarded by `updated_at`: a concurrent change makes this fail instead of being overwritten. */
async function saveCredit(db: SupabaseClient, ctx: Actor, current: Indemnity, credit: IndemnityCreditNote | undefined) {
  const next: Indemnity = { ...current, credit_note: credit, updated_at: new Date().toISOString(), updated_by: ctx.user.id }
  if (!credit) delete next.credit_note
  const { data, error } = await db.from('audit_log').update({ details: next }).eq('tenant_id', ctx.tenant_id).eq('action', 'client_indemnity')
    .eq('id', current.id).eq('details->>updated_at', current.updated_at).select('id').maybeSingle()
  if (error || !data) throw new IndemnityError('A indemnização foi alterada entretanto. Atualize a página.')
  return next
}

/** Reads the document back and checks it is this indemnity's closed credit note before recording it. */
async function confirm(db: SupabaseClient, ctx: Actor, current: Indemnity, moloni: Moloni, documentId: number) {
  const credit = current.credit_note!
  const doc = record(await moloni.request('documents/getOne', { document_id: documentId }))
  if (Number(doc.document_id) !== documentId || String(doc.company_id) !== credit.company_id || doc.our_reference !== credit.reference
    || String(record(doc.document_type).saft_code) !== 'NC' || Number(doc.customer_id) !== credit.customer_id) {
    throw new IndemnityError('O documento Moloni não corresponde a esta indemnização. Confirme no Moloni.')
  }
  if (Math.round(Number(doc.net_value) * 100) !== current.amount_cents || Number(doc.taxes_value) !== 0) {
    throw new IndemnityError('O valor da nota de crédito no Moloni não corresponde à indemnização. Confirme no Moloni.')
  }
  if (Number(doc.status) !== 1) throw new IndemnityError('A nota de crédito ficou em rascunho no Moloni. Feche-a ou apague-a no Moloni antes de continuar.')
  const series = String(record(doc.document_set).name || '')
  return saveCredit(db, ctx, current, { ...credit, state: 'issued', document_id: documentId, number: `NC ${series ? `${series}/` : ''}${String(doc.number || documentId)}` })
}

/**
 * Issues the credit note once. The reference is fixed per indemnity and Moloni is searched by it before
 * any new insert, so a repeated click or a lost answer never issues a second document.
 */
export async function issueIndemnityCreditNote(db: SupabaseClient, ctx: Actor, id: string, deps: IndemnityCreditDeps) {
  let current = await readIndemnity(db, ctx.tenant_id, id)
  if (current.state === 'cancelled') throw new IndemnityError('Esta indemnização está anulada.')
  const prior = current.credit_note
  if (prior?.state === 'issued') return current
  const { moloni } = deps, now = deps.now || new Date(), reference = `TMS-IND-${id}`
  if (prior) {
    if (prior.company_id !== deps.companyId) throw new IndemnityError('A tentativa anterior foi feita noutra empresa Moloni. Confirme no Moloni antes de continuar.')
    const found: unknown = await moloni.request('creditNotes/getAll', { our_reference: reference, qty: 50, offset: 0 })
    if (!Array.isArray(found)) throw new IndemnityError('Não foi possível consultar o Moloni.')
    if (found.length > 1) throw new IndemnityError('O Moloni tem mais de uma nota de crédito para esta indemnização. Anule a repetida no Moloni.')
    if (found.length === 1) return confirm(db, ctx, current, moloni, Number(record(found[0]).document_id))
    if (now.getTime() - Date.parse(prior.attempted_at) < RETRY_AFTER_MS) throw new IndemnityError('O Moloni ainda não confirmou a tentativa anterior. Aguarde 2 minutos e tente de novo.')
  }
  const b = deps.beneficiary
  const existing = await moloni.getCustomerByVat(b.vat, b.name)
  const customerId = Number(existing?.customer_id) || Number(await moloni.createCustomer({ vat: b.vat, number: `C${now.getTime()}`, name: b.name,
    address: b.address || 'Desconhecido', zipCode: b.zipCode || '0000-000', city: b.city || 'Desconhecido', countryCode: b.countryCode, email: b.email }))
  const series = Number(await moloni.resolveDocumentSet(deps.documentSetId))
  const product = Number(await moloni.getGenericProductId(0, 'INDEMNIZACAO', 'Indemnização'))
  if (!(customerId > 0) || !(series > 0) || !(product > 0)) throw new IndemnityError('Configuração Moloni incompleta (cliente, série ou artigo).')
  current = await saveCredit(db, ctx, current, { state: 'creating', reference, company_id: deps.companyId, customer_id: customerId, attempted_at: now.toISOString() })
  const payload = { date: lisbonDate(), document_set_id: series, customer_id: customerId, status: 1, our_reference: reference,
    rappel: { date_start: current.incident_date, date_end: current.incident_date },
    notes: `Indemnização${current.tracking ? ` do envio ${current.tracking}` : ''} (ocorrência ${day(current.incident_date)}): ${current.reason}`,
    products: [{ product_id: product, name: 'Indemnização', summary: current.tracking ? `Envio ${current.tracking}` : '', qty: 1, price: current.amount_cents / 100,
      discount: 0, exemption_reason: INDEMNITY_EXEMPTION_REASON, taxes: [] }] }
  let documentId: number
  try { documentId = Number(record(await moloni.request('creditNotes/insert', payload)).document_id) }
  catch (error) {
    // Moloni refused: nothing was created, so the attempt is cleared and can be corrected and repeated now.
    if (error instanceof Error && error.name === 'MoloniRejectedError') {
      await saveCredit(db, ctx, current, undefined)
      throw new IndemnityError(`O Moloni recusou a nota de crédito: ${error.message.replace(/^Moloni API Error \[[^\]]*\]:\s*/, '')}`)
    }
    throw new IndemnityError('Sem resposta do Moloni. Daqui a 2 minutos carregue de novo: o TMS procura a nota antes de criar outra.')
  }
  if (!(documentId > 0)) throw new IndemnityError('Sem resposta do Moloni. Daqui a 2 minutos carregue de novo: o TMS procura a nota antes de criar outra.')
  return confirm(db, ctx, current, moloni, documentId)
}
