const test = require('node:test')
const assert = require('node:assert/strict')
const { createLoader } = require('./helpers/load-typescript.cjs')
const load = createLoader({})
const { paidShareCents, paidPercent, isPartiallyPaid, validReceiptAmount, invoiceReceipts } = load('lib/billing/partial-payments.ts')
const { invoiceCreditSummary } = load('lib/billing/credit-notes/balances.ts')

const partial = { invoice_gross: 160, status: 'partial', receipts: [{ receipt_id: 1, date: '2026-12-05', amount: 70 }] }

test('the paid share follows the gross received, in the archive units of the invoice', () => {
  assert.equal(paidShareCents(partial, 16000), 7000)          // gross archive (custom invoice)
  assert.equal(paidShareCents(partial, 13008), 5691)          // net archive: 130,08 × 70/160
  assert.equal(paidPercent(partial), 43)
  assert.equal(isPartiallyPaid(partial), true)
  assert.equal(isPartiallyPaid({ ...partial, status: 'paid', moloni_receipt_id: 2 }), false)
  assert.equal(isPartiallyPaid({ ...partial, outstanding_value: 0 }), false) // rest closed by a credit note
  assert.equal(paidShareCents({ receipts: [] }, 1000), 0)
  assert.deepEqual(invoiceReceipts({ receipts: [{ receipt_id: 0, amount: 1 }, null, { receipt_id: 3, amount: 2, date: 'x' }] }).map(r => r.receipt_id), [3])
})

test('outstanding value deducts partial receipts and credit notes', () => {
  const summary = invoiceCreditSummary({ id: 'i', client_id: 'c', moloni_document_id: 9, total_value: 160, ...partial }, 'custom_invoice', [])
  assert.equal(summary.outstanding_value, 90)
})

test('receipt amounts must be above zero and at most what is still owed', () => {
  assert.equal(validReceiptAmount(undefined, 90), 90)
  assert.equal(validReceiptAmount(70, 160), 70)
  assert.equal(validReceiptAmount(0.15, 0.4), 0.15)
  for (const bad of [0, -1, 90.01, 'abc']) assert.throws(() => validReceiptAmount(bad, 90), /Valor do recibo inválido/)
})
