const { test } = require('node:test')
const assert = require('node:assert/strict')
const React = require('react')
const { renderToStaticMarkup } = require('react-dom/server')
const { createLoader } = require('./helpers/load-typescript.cjs')
const { fakeSupabase } = require('./helpers/fake-supabase.cjs')

const log = (id, tenant, action, details) => ({ id, tenant_id: tenant, action, created_at: '2026-12-01', details })
const { loadPriceAdjustmentTotals } = createLoader({})('lib/services/shipments/price-adjustment-totals.ts')

test('the list sums every price change of a shipment, of both kinds, within the tenant only', async () => {
  const db = fakeSupabase({ audit_log: [
    log('1', 'T1', 'shipment_weight_adjustment', { shipment_id: 's1', previousPrice: 3.59, price: 4.12, difference: 0.53 }),
    log('2', 'T1', 'shipment_price_adjustment', { shipment_id: 's1', previousPrice: 4.12, price: 4.0 }),
    log('3', 'T1', 'shipment_price_adjustment', { shipment_id: 's2', previousPrice: 5, price: 5 }),
    log('4', 'T2', 'shipment_price_adjustment', { shipment_id: 's3', difference: 9 }),
    log('5', 'T1', 'shipment_data', { shipment_id: 's3', difference: 9 }),
  ] })
  const totals = await loadPriceAdjustmentTotals(db.client, 'T1', ['s1', 's2', 's3'])
  assert.deepEqual(totals.get('s1'), { difference: 0.41, count: 2, weight: true, manual: true })
  assert.equal(totals.get('s2').difference, 0)
  assert.equal(totals.has('s3'), false)
})

test('the chip shows the signed change, and a neutral 0,00 € without a real change', () => {
  const { PriceAdjustmentChip } = createLoader({ react: React, 'react/jsx-runtime': require('react/jsx-runtime') })('components/shipments/PriceAdjustmentChip.tsx')
  const html = a => renderToStaticMarkup(React.createElement(PriceAdjustmentChip, { adjustment: a })).replace(/[\u00a0\u202f]/g, ' ')
  assert.match(html({ difference: 0.41, count: 2, weight: true, manual: true }), />\+0,41 €<.*/)
  assert.match(html({ difference: 0.41, count: 2, weight: true, manual: true }), /peso CTT \+ ajuste manual · 2 ajustes/)
  assert.match(html({ difference: -1.5, count: 1, weight: false, manual: true }), />−1,50 €</)
  for (const none of [{ difference: 0, count: 1, weight: false, manual: true }, null]) {
    assert.match(html(none), /aria-label="Sem ajustes de preço"[^>]*>0,00 €</)
  }
})
