'use server'
import { revalidatePath } from 'next/cache'
import { requireEmployee } from '@/lib/auth/context'
import { createAdminClient } from '@/lib/supabase/server'
import { createIndemnity, IndemnityError, listIndemnities, settleIndemnity, type Indemnity, type IndemnityInput, type IndemnitySettlement } from '@/lib/billing/indemnities'
import { issueIndemnityCreditNote, readIndemnity, type IndemnityBeneficiary } from '@/lib/billing/indemnity-credit-note'
import { getActiveMoloniConnection, moloniClientFor } from '@/lib/moloni/connection'
import { getClientBillingAddress, withInvoiceRecipient } from '@/lib/client-addresses'
import { getBillingConfigAction } from './billing-config'
import { getClientesAction } from './clientes'

type Result<T> = { success: true; data: T } | { success: false; error: string }
async function respond<T>(operation: () => Promise<T>): Promise<Result<T>> {
  try { return { success: true, data: await operation() } } catch (error) {
    return { success: false, error: error instanceof IndemnityError ? error.message : 'Não foi possível guardar. Atualize a página e confirme antes de repetir.' }
  }
}
const finance = () => requireEmployee('Faturação & Contas Correntes')

export async function listIndemnitiesAction(): Promise<Indemnity[]> {
  const ctx = await finance()
  return listIndemnities(createAdminClient(), ctx.tenant_id)
}

export async function createIndemnityAction(id: string, input: IndemnityInput) {
  return respond(async () => {
    const ctx = await finance()
    let clientName: string | null = null
    if (input?.clientId) {
      const client = (await getClientesAction(input.clientId)).find(c => c.id === input.clientId)
      if (!client) throw new IndemnityError('Cliente não encontrado nesta empresa.')
      clientName = client.short_name || client.legal_name || 'Cliente'
    }
    const record = await createIndemnity(createAdminClient(), ctx, id, input, clientName)
    revalidatePath('/ops/faturacao/indemnizacoes')
    return record
  })
}

export async function settleIndemnityAction(id: string, settlement: IndemnitySettlement) {
  return respond(async () => {
    const ctx = await finance()
    const record = await settleIndemnity(createAdminClient(), ctx, id, settlement)
    revalidatePath('/ops/faturacao/indemnizacoes')
    return record
  })
}

/** Issues the indemnity's Moloni credit note (rappel, no invoice, no VAT) in the active Moloni company. */
export async function issueIndemnityCreditNoteAction(id: string) {
  return respond(async () => {
    const ctx = await finance()
    const db = createAdminClient()
    const connection = await getActiveMoloniConnection(db, ctx.tenant_id)
    if (!connection) throw new IndemnityError('Ligue a conta Moloni em Faturação antes de emitir a nota de crédito.')
    const indemnity = await readIndemnity(db, ctx.tenant_id, id)
    let beneficiary: IndemnityBeneficiary
    if (indemnity.client_id) {
      const found = (await getClientesAction(indemnity.client_id)).find(c => c.id === indemnity.client_id)
      if (!found) throw new IndemnityError('Cliente não encontrado nesta empresa.')
      const client = withInvoiceRecipient(found), address = getClientBillingAddress(client)
      if (!client.nif) throw new IndemnityError('O cliente não tem NIF: complete a ficha do cliente antes de emitir.')
      beneficiary = { vat: client.nif, name: client.legal_name || client.short_name || indemnity.client_name, address: address.address,
        zipCode: address.postal_code, city: address.city, countryCode: address.country_code, email: client.billing_email || client.email }
    } else {
      const c = indemnity.beneficiary_contact
      beneficiary = { vat: indemnity.beneficiary_nif || '999999990', name: indemnity.client_name, address: c?.address, zipCode: c?.zip_code,
        city: c?.city, countryCode: c?.country_code, email: c?.email }
    }
    const { defaultDocumentSetId } = await getBillingConfigAction()
    const record = await issueIndemnityCreditNote(db, ctx, id, { moloni: moloniClientFor(connection, ctx.tenant_id),
      companyId: connection.companyId, beneficiary, documentSetId: defaultDocumentSetId })
    revalidatePath('/ops/faturacao/indemnizacoes')
    return record
  })
}
