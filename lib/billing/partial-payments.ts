/** One Moloni receipt archived on its invoice. `amount` is what was received, VAT included. */
export type ReceiptEntry = { receipt_id: number; number?: string; date: string; amount: number; pdf?: string }

type PaymentDetails = { receipts?: unknown; invoice_gross?: unknown; moloni_receipt_id?: unknown; moloni_receipt_pdf?: unknown; status?: unknown; outstanding_value?: unknown }

const toCents = (value: unknown) => {
  const n = Number(value)
  return Number.isFinite(n) ? Math.round(n * 100) : 0
}

/** Receipts stored on an invoice (valid entries only, in issue order). */
export function invoiceReceipts(details: PaymentDetails | null | undefined): ReceiptEntry[] {
  if (!Array.isArray(details?.receipts)) return []
  return details.receipts.filter((r): r is ReceiptEntry => Boolean(r) && Number((r as ReceiptEntry).receipt_id) > 0 && toCents((r as ReceiptEntry).amount) > 0)
}

/** Received so far, VAT included, in cents. */
export function paidGrossCents(details: PaymentDetails | null | undefined): number {
  return invoiceReceipts(details).reduce((sum, r) => sum + toCents(r.amount), 0)
}

/**
 * Part of `originalCents` already received, in the same units as `originalCents` (net for transport statements,
 * gross for custom invoices): receipts are VAT-inclusive, so the share is proportional to the invoice gross.
 */
export function paidShareCents(details: PaymentDetails | null | undefined, originalCents: number): number {
  const gross = toCents(details?.invoice_gross), paid = paidGrossCents(details)
  if (!gross || !paid || !(originalCents > 0)) return 0
  return Math.min(originalCents, Math.round(originalCents * paid / gross))
}

/** Percentage received (0–100), or null when the invoice has no partial receipts. */
export function paidPercent(details: PaymentDetails | null | undefined): number | null {
  const gross = toCents(details?.invoice_gross), paid = paidGrossCents(details)
  if (!gross || !paid) return null
  return Math.min(100, Math.floor(paid * 100 / gross))
}

/** True while some, but not all, of the invoice has been received (a credit note may have closed the rest). */
export function isPartiallyPaid(details: PaymentDetails | null | undefined): boolean {
  const settled = details?.status === 'paid' || Boolean(details?.moloni_receipt_id || details?.moloni_receipt_pdf)
  const nothingOwed = details?.outstanding_value != null && Number(details.outstanding_value) <= 0
  return !settled && !nothingOwed && paidGrossCents(details) > 0
}

/** Checks a requested receipt amount (euros, VAT included) against what is still owed in Moloni. */
export function validReceiptAmount(requested: unknown, remaining: number): number {
  const remainingCents = Math.round(remaining * 100)
  if (requested === undefined || requested === null || requested === '') return remainingCents / 100
  const cents = Math.round(Number(requested) * 100)
  if (!Number.isFinite(cents) || cents <= 0 || cents > remainingCents) {
    throw new Error(`Valor do recibo inválido: indique entre 0,01 € e ${(remainingCents / 100).toLocaleString('pt-PT', { minimumFractionDigits: 2 })} € (em dívida no Moloni).`)
  }
  return cents / 100
}
