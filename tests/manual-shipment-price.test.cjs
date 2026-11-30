const test = require('node:test'), assert = require('node:assert/strict')
const fs = require('node:fs'), path = require('node:path')
const { createLoader } = require('./helpers/load-typescript.cjs')
const { planManualPrice } = createLoader({})('lib/billing/manual-price.ts')

const split = { price: 5.9, basePrice: 4, fuelRatePct: 10, fuelAmount: 0.4, specialAmount: 1.5 }

test('lower freight recalculates fuel at its recorded % and keeps supplements', () => {
  assert.deepEqual(planManualPrice(split, 3), { basePrice: 3, fuelAmount: 0.3, price: 4.8, difference: -1.1 })
})
test('fuel without a recorded rate stays as charged; no fuel stays zero', () => {
  assert.equal(planManualPrice({ ...split, fuelRatePct: null }, 3).fuelAmount, 0.4)
  assert.equal(planManualPrice({ ...split, fuelAmount: 0 }, 3).fuelAmount, 0)
})
test('zero freight waives transport but still charges supplements', () => {
  assert.deepEqual(planManualPrice(split, 0), { basePrice: 0, fuelAmount: 0, price: 1.5, difference: -4.4 })
})
test('rejects negative, non-finite and sub-cent values', () => {
  for (const v of [-1, NaN, Infinity, 1.234, 100000]) assert.throws(() => planManualPrice(split, v), /preço de frete válido/)
  assert.equal(planManualPrice(split, 4.1).price, 6.01)
})
test('SQL refuses invoiced shipments, stale prices and totals that do not add up', () => {
  const sql = fs.readFileSync(path.join(__dirname, '../supabase/migrations/20261130150000_manual_shipment_price.sql'), 'utf8')
  assert.match(sql, /IF public\.shipment_price_locked\(p_tenant,p_shipment\) THEN RETURN '\{"status":"locked"\}'/)
  assert.match(sql, /IF s\.sell_price IS DISTINCT FROM p_expected_price THEN RETURN '\{"status":"changed"\}'/)
  assert.match(sql, /IF next_base\+next_fuel\+special<>next_price THEN RAISE EXCEPTION 'Adjustment total mismatch'/)
  assert.match(sql, /REVOKE ALL ON FUNCTION .*FROM PUBLIC,anon,authenticated/)
})
test('client notice is optional, idempotent per adjustment and never includes the internal reason', () => {
  const sql = fs.readFileSync(path.join(__dirname, '../supabase/migrations/20261130150000_manual_shipment_price.sql'), 'utf8')
  const notice = sql.slice(sql.indexOf("IF COALESCE((p_plan->>'notify')::boolean,false) THEN"), sql.indexOf('RETURN jsonb_build_object'))
  assert.match(notice, /Ajustámos o preço do envio/)
  assert.match(notice, /'price:'\|\|adj_id/)
  assert.doesNotMatch(notice, /reason/)
})
