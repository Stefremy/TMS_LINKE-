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

test('client portal: every adjustment shows, manual ones too, even without an inbox message', async () => {
  const db = fakeSupabase({ audit_log: [
    log('1', 'T1', 'shipment_weight_adjustment', { shipment_id: 's1', difference: -0.8 }),
    log('2', 'T1', 'shipment_price_adjustment', { shipment_id: 's1', difference: 0.3, notified: false }),
  ] })
  assert.deepEqual((await loadPriceAdjustmentTotals(db.client, 'T1', ['s1'])).get('s1'), { difference: -0.5, count: 2, weight: true, manual: true })
})

test('the chip shows original and adjusted price; in the client list it hides when nothing changed', () => {
  const { PriceAdjustmentChip } = createLoader({ react: React, 'react/jsx-runtime': require('react/jsx-runtime') })('components/shipments/PriceAdjustmentChip.tsx')
  const html = props => renderToStaticMarkup(React.createElement(PriceAdjustmentChip, props)).replace(/[  ]/g, ' ')
  const out = html({ adjustment: { difference: -0.8, count: 1, weight: true, manual: false }, price: 4.03 })
  assert.match(out, /title="Original 4,83 € → ajustado 4,03 € · Preço ajustado −0,80 € \(peso CTT\)"/)
  assert.match(out, />−0,80 €</)
  assert.equal(html({ adjustment: null, hideWhenNone: true }), '')
  assert.equal(html({ adjustment: { difference: 0, count: 1, weight: true, manual: false }, hideWhenNone: true }), '')
})

test('client history lists manual adjustments even without a message, never their internal reason or author', async () => {
  const C = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  const db = fakeSupabase({
    shipments: [{ id: 's1', tenant_id: 'T1', client_id: C, tracking_number: 'LTK1' }],
    audit_log: [log('1', 'T1', 'shipment_price_adjustment', { shipment_id: 's1', client_id: C, previousPrice: 4.83, price: 4.03, difference: -0.8, notified: false, reason: 'Erro interno XPTO', userName: 'Ana' })],
  })
  const action = createLoader({ '@/lib/auth/context': { requireClientAccess: async () => ({ tenant_id: 'T1', role: 'client', client_id: C }) }, '@/lib/supabase/server': { createAdminClient: () => db.client } })('app/actions/client-adjustments.ts').getClientAdjustmentsAction
  const rows = await action(C)
  assert.equal(rows.length, 1); assert.equal(rows[0].kind, 'price'); assert.equal(rows[0].difference, -0.8); assert.equal(rows[0].tracking, 'LTK1')
  assert.doesNotMatch(JSON.stringify(rows), /XPTO|Ana|notified/)
})

test('colours: Ops sees a higher price in green; the client sees a lower price in green', () => {
  const { PriceAdjustmentChip } = createLoader({ react: React, 'react/jsx-runtime': require('react/jsx-runtime') })('components/shipments/PriceAdjustmentChip.tsx')
  const tone = props => /status-success/.test(renderToStaticMarkup(React.createElement(PriceAdjustmentChip, props))) ? 'green' : 'red'
  const down = { difference: -0.8, count: 1, weight: true, manual: false }, up = { difference: 0.8, count: 1, weight: true, manual: false }
  assert.equal(tone({ adjustment: up }), 'green')
  assert.equal(tone({ adjustment: down }), 'red')
  assert.equal(tone({ adjustment: down, clientView: true }), 'green')
  assert.equal(tone({ adjustment: up, clientView: true }), 'red')
})
