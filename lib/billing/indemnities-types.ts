/** Shared with the browser; the rules and storage live in indemnities.ts (server only). */
export type IndemnityState = 'pending' | 'paid' | 'offset' | 'cancelled'
export const INDEMNITY_STATE_LABELS: Record<IndemnityState, string> = { pending: 'Por pagar', paid: 'Paga', offset: 'Compensada', cancelled: 'Anulada' }

export interface Indemnity {
  /** `client_id` null = someone without a Linke account (e.g. the recipient); `client_name` is then the beneficiary's name. */
  id: string; client_id: string | null; client_name: string; beneficiary_nif: string | null
  /** `outside_tms`: the shipment is not in the TMS (old platform), so `shipment_id` is null. */
  shipment_id: string | null; tracking: string; outside_tms: boolean
  amount_cents: number; reason: string; incident_date: string
  state: IndemnityState; settled_at: string | null; settlement_ref: string | null
  created_at: string; created_by: string; updated_at: string; updated_by: string
}
/** Beneficiary: a TMS client (`clientId`) or anyone else (`otherName`, optional `otherNif`). */
export interface IndemnityInput { clientId?: string; otherName?: string; otherNif?: string; tracking: string; outsideTms?: boolean; amount: number; reason: string; incidentDate: string }
export type IndemnitySettlement = { state: 'paid' | 'offset'; date: string; reference: string } | { state: 'cancelled'; reason: string }

