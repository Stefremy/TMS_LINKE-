import { resolveShipmentTaxRate } from './shipment-invoice-lines'

type VatSnapshot = { service_type?: string | null; recipient_country?: string | null; recipient_zip4?: string | null; recipient_zip3?: string | null; island_transport_mode?: string | null; vat_pct?: unknown }
/** VAT the client really pays on a shipment: the prepaid reservation's rate, otherwise the invoice destination rule. */
export function clientShipmentVat(snapshot: VatSnapshot | null | undefined, shipment: { id: string; service_type?: string | null },
  reservation: { vat_pct: unknown; state: string } | null | undefined): { vatPct: number; prepaid: boolean } {
  const wallet = reservation && reservation.state !== 'released' && reservation.vat_pct != null ? reservation : null
  const snapshotVat = Number(snapshot?.vat_pct)
  const vatPct = wallet ? Number(wallet.vat_pct) : resolveShipmentTaxRate({
    ...(snapshot || {}), id: shipment.id, service_type: snapshot?.service_type ?? shipment.service_type,
    vat_pct: Number.isFinite(snapshotVat) && snapshot?.vat_pct != null ? snapshotVat : null,
  } as Parameters<typeof resolveShipmentTaxRate>[0]).vatRate
  return { vatPct, prepaid: Boolean(wallet) }
}
