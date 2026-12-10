import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import { isDateKey, lisbonDate } from './recurring-periods'
import { validatePortugueseNif } from '@/lib/tax/vies'

/**
 * Indemnities owed to a client (lost or damaged goods). They carry no VAT and are not a price correction:
 * the TMS records what is owed and how it was settled (bank transfer, or deducted from a later invoice).
 * The Moloni credit note, when issued, lives in indemnity-credit-note.ts. Balances are not changed here.
 */
import { INDEMNITY_STATE_LABELS, type BeneficiaryContact, type Indemnity, type IndemnityInput, type IndemnitySettlement } from './indemnities-types'
export { INDEMNITY_STATE_LABELS, type Indemnity, type IndemnityInput, type IndemnitySettlement } from './indemnities-types'

export class IndemnityError extends Error {}
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const text = (value: unknown, min: number, max: number, label: string) => {
  const v = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : ''
  if (v.length < min || v.length > max) throw new IndemnityError(`${label}: entre ${min} e ${max} caracteres.`)
  return v
}

/** Validated new indemnity; `today` is the Lisbon date. */
export function indemnityInput(input: IndemnityInput, today: string) {
  if (!input) throw new IndemnityError('Pedido inválido.')
  const client = input.clientId ? String(input.clientId) : null
  if (client && !uuid.test(client)) throw new IndemnityError('Selecione o cliente.')
  let other: { name: string; nif: string | null; contact: BeneficiaryContact } | null = null
  if (!client) {
    const name = typeof input.otherName === 'string' ? input.otherName.trim() : ''
    if (!name) throw new IndemnityError('Selecione o cliente ou indique o nome do beneficiário.')
    const nif = typeof input.otherNif === 'string' ? input.otherNif.replace(/[\s.-]+/g, '').toUpperCase() : ''
    // Digits only = Portuguese NIF, checked; letters = a foreign tax number, kept as typed.
    if (nif && (/^(PT)?\d+$/.test(nif) ? !validatePortugueseNif(nif) : !/^[A-Z0-9]{4,20}$/.test(nif))) throw new IndemnityError(`O NIF ${input.otherNif} não é válido.`)
    const c = input.otherContact || {}, field = (v: unknown, max: number, what: string) => {
      const value = typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : ''
      if (value.length > max) throw new IndemnityError(`${what}: até ${max} caracteres.`)
      return value
    }
    const country = field(c.country_code, 2, 'País').toUpperCase() || 'PT', zip = field(c.zip_code, 20, 'Código postal'), email = field(c.email, 160, 'E-mail')
    if (!/^[A-Z]{2}$/.test(country)) throw new IndemnityError('País inválido.')
    if (zip && country === 'PT' && !/^\d{4}-\d{3}$/.test(zip)) throw new IndemnityError('Código postal português: 0000-000.')
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new IndemnityError('E-mail inválido.')
    other = { name: text(name, 2, 120, 'Nome do beneficiário'), nif: nif ? nif.replace(/^PT/, '') : null,
      contact: { address: field(c.address, 200, 'Morada'), zip_code: zip, city: field(c.city, 80, 'Localidade'), country_code: country, email } }
  }
  // No shipment: a goodwill or commercial indemnity; then nothing is looked up.
  const noShipment = input.noShipment === true
  const tracking = noShipment ? '' : text(input.tracking, 3, 60, 'Tracking do envio').toUpperCase()
  const cents = Math.round(Number(input.amount) * 100)
  if (!Number.isFinite(Number(input.amount)) || Math.abs(Number(input.amount) * 100 - cents) > 1e-6 || cents < 1 || cents > 100_000_000) {
    throw new IndemnityError('Indique um valor entre 0,01 € e 1 000 000 €, com até 2 casas decimais.')
  }
  if (!isDateKey(input.incidentDate) || input.incidentDate > today) throw new IndemnityError('Indique a data da ocorrência (até hoje).')
  return { clientId: client, other, noShipment, outsideTms: !noShipment && input.outsideTms === true, tracking, cents, reason: text(input.reason, 5, 1000, 'Motivo'), incidentDate: input.incidentDate }
}

/** Only a pending indemnity can be settled or cancelled; settled ones are final. */
export function settlementUpdate(current: Indemnity, settlement: IndemnitySettlement, today: string) {
  if (current.state !== 'pending') throw new IndemnityError(`Esta indemnização já está ${INDEMNITY_STATE_LABELS[current.state].toLowerCase()}.`)
  if (settlement?.state === 'cancelled' && current.credit_note) throw new IndemnityError('Já tem nota de crédito no Moloni: anule-a no Moloni antes de anular a indemnização.')
  if (settlement?.state === 'cancelled') return { state: 'cancelled' as const, settled_at: null, settlement_ref: text(settlement.reason, 5, 500, 'Motivo da anulação') }
  if (settlement?.state !== 'paid' && settlement?.state !== 'offset') throw new IndemnityError('Estado inválido.')
  if (!isDateKey(settlement.date) || settlement.date > today || settlement.date < current.incident_date) {
    throw new IndemnityError('Indique a data do pagamento ou compensação (entre a ocorrência e hoje).')
  }
  return { state: settlement.state, settled_at: settlement.date,
    settlement_ref: text(settlement.reference, 3, 200, settlement.state === 'paid' ? 'Referência da transferência' : 'Onde foi descontada') }
}

type Actor = { tenant_id: string; user: { id: string } }

export async function listIndemnities(db: SupabaseClient, tenantId: string): Promise<Indemnity[]> {
  const rows: Indemnity[] = []
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await db.from('audit_log').select('details').eq('tenant_id', tenantId).eq('action', 'client_indemnity')
      .order('created_at', { ascending: false }).order('id').range(offset, offset + 999)
    if (error) throw new IndemnityError('Não foi possível carregar as indemnizações.')
    rows.push(...(data || []).map(row => row.details as Indemnity))
    if (!data || data.length < 1000) return rows
  }
}

/**
 * `id` comes from the form, so a repeated click returns the same record instead of a second one.
 * The tracking must be a shipment of this client, so the money is always tied to a real shipment.
 */
export async function createIndemnity(db: SupabaseClient, ctx: Actor, id: string, raw: IndemnityInput, clientName: string | null) {
  if (!uuid.test(id)) throw new IndemnityError('Pedido inválido.')
  const input = indemnityInput(raw, lisbonDate())
  const { data: prior, error: priorError } = await db.from('audit_log').select('details').eq('tenant_id', ctx.tenant_id).eq('action', 'client_indemnity').eq('id', id).maybeSingle()
  if (priorError) throw new IndemnityError('Não foi possível verificar o pedido anterior.')
  if (prior) return prior.details as Indemnity
  if (input.clientId && !clientName) throw new IndemnityError('Cliente não encontrado nesta empresa.')
  let shipment: { id: string; client_id: string } | null = null
  for (const column of input.noShipment ? [] : ['tracking_number', 'carrier_tracking_number']) {
    const { data, error } = await db.from('shipments').select('id,client_id').eq('tenant_id', ctx.tenant_id).eq(column, input.tracking).limit(1).maybeSingle()
    if (error) throw new IndemnityError('Não foi possível confirmar o envio.')
    if (data) { shipment = { id: String(data.id), client_id: String(data.client_id) }; break }
  }
  // A client is only indemnified for its own shipments; "outside the TMS" can never hide a TMS shipment.
  if (shipment && input.clientId && shipment.client_id !== input.clientId) throw new IndemnityError(`O envio ${input.tracking} pertence a outro cliente.`)
  if (shipment && input.outsideTms) throw new IndemnityError(`O envio ${input.tracking} existe no TMS: desmarque «Envio fora do TMS».`)
  if (!shipment && !input.outsideTms && !input.noShipment) throw new IndemnityError(`O envio ${input.tracking} não foi encontrado no TMS. Se for da plataforma antiga, marque «Envio fora do TMS».`)
  const now = new Date().toISOString()
  const record: Indemnity = { id, client_id: input.clientId, client_name: input.clientId ? clientName! : input.other!.name,
    beneficiary_nif: input.other?.nif ?? null, ...(input.other ? { beneficiary_contact: input.other.contact } : {}), shipment_id: shipment?.id ?? null, tracking: input.tracking, outside_tms: input.outsideTms,
    amount_cents: input.cents, reason: input.reason, incident_date: input.incidentDate, state: 'pending', settled_at: null, settlement_ref: null,
    created_at: now, created_by: ctx.user.id, updated_at: now, updated_by: ctx.user.id }
  const { error } = await db.from('audit_log').insert({ id, tenant_id: ctx.tenant_id, action: 'client_indemnity', details: record })
  if (error) throw new IndemnityError('Não foi possível guardar a indemnização.')
  return record
}

export async function settleIndemnity(db: SupabaseClient, ctx: Actor, id: string, settlement: IndemnitySettlement) {
  if (!uuid.test(id)) throw new IndemnityError('Indemnização inválida.')
  const { data, error } = await db.from('audit_log').select('details').eq('tenant_id', ctx.tenant_id).eq('action', 'client_indemnity').eq('id', id).maybeSingle()
  if (error || !data) throw new IndemnityError('Indemnização não encontrada.')
  const current = data.details as Indemnity
  const next: Indemnity = { ...current, ...settlementUpdate(current, settlement, lisbonDate()), updated_at: new Date().toISOString(), updated_by: ctx.user.id }
  // Guarded by the state just read: two people settling at once cannot both succeed.
  const { data: saved, error: saveError } = await db.from('audit_log').update({ details: next }).eq('tenant_id', ctx.tenant_id)
    .eq('action', 'client_indemnity').eq('id', id).eq('details->>state', 'pending').select('id').maybeSingle()
  if (saveError || !saved) throw new IndemnityError('A indemnização foi alterada entretanto. Atualize a página.')
  return next
}
