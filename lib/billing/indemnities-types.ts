/** Shared with the browser; the rules and storage live in indemnities.ts (server only). */
export type IndemnityState = 'pending' | 'paid' | 'offset' | 'cancelled'
export const INDEMNITY_STATE_LABELS: Record<IndemnityState, string> = { pending: 'Por pagar', paid: 'Paga', offset: 'Compensada', cancelled: 'Anulada' }

export interface Indemnity {
  /** `client_id` null = someone without a Linke account (e.g. the recipient); `client_name` is then the beneficiary's name. */
  id: string; client_id: string | null; client_name: string; beneficiary_nif: string | null
  /** Someone without a Linke account: what the Moloni customer record is created with (optional fields). */
  beneficiary_contact?: BeneficiaryContact | null
  /** `outside_tms`: the shipment is not in the TMS (old platform), so `shipment_id` is null. `tracking` '' = no shipment. */
  shipment_id: string | null; tracking: string; outside_tms: boolean
  amount_cents: number; reason: string; incident_date: string
  state: IndemnityState; settled_at: string | null; settlement_ref: string | null
  created_at: string; created_by: string; updated_at: string; updated_by: string
  /** Moloni rappel credit note (no invoice, no VAT); absent until issued. */
  credit_note?: IndemnityCreditNote
}
export interface BeneficiaryContact { address: string; zip_code: string; city: string; country_code: string; email: string }
export interface IndemnityCreditNote {
  /** `creating`: sent to Moloni, result not confirmed yet; the next attempt searches by `reference` before creating. */
  state: 'creating' | 'issued'; reference: string; company_id: string; customer_id: number; attempted_at: string
  document_id?: number; number?: string
}
/** Beneficiary: a TMS client (`clientId`) or anyone else (`otherName`, optional `otherNif`). */
export interface IndemnityInput { clientId?: string; otherName?: string; otherNif?: string; otherContact?: Partial<BeneficiaryContact>; tracking: string; outsideTms?: boolean; noShipment?: boolean; amount: number; reason: string; incidentDate: string }
export type IndemnitySettlement = { state: 'paid' | 'offset'; date: string; reference: string } | { state: 'cancelled'; reason: string }

