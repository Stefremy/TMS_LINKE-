const test = require('node:test')
const assert = require('node:assert/strict')
const { fakeSupabase } = require('./helpers/fake-supabase.cjs')
const { createLoader } = require('./helpers/load-typescript.cjs')
const { buildDemo, run } = require('../scripts/seed-portal-demo.cjs')

const T = 't1', C = 'c1', NOW = new Date('2026-12-07T09:10:00Z')
const profile = (extra = {}) => ({ id: 'p1', tenant_id: T, action: 'client_data', created_at: '2026-12-01', details: { id: C, code: 'CL940', short_name: 'Loja', billing_type: 'pay_as_you_go', ...extra } })
function setup(extra, balance = 0) {
  const tables = { audit_log: [profile(extra)], shipments: [{ id: 'real', tenant_id: T, client_id: C }], packages: [], tracking_events: [{ id: 'real-event', tenant_id: T, shipment_id: 'real' }], client_messages: [{ id: 'real-message', tenant_id: T, client_id: C, source_key: 'incident:real:1' }] }
  const db = fakeSupabase(tables, null, { persistInserts: true })
  db.client.rpc = async () => ({ data: { balance }, error: null })
  return { tables, db }
}

test('demo shipments cannot reach a person, a real carrier object, a manifest or the wallet, and nothing is in the future', () => {
  const demo = buildDemo({ id: C, tenant_id: T, code: 'CL940', name: 'Loja' }, NOW)
  const allowed = ['pendente', 'entrada_rede', 'em_distribuicao', 'entregue', 'incidencia', 'devolvido', 'cancelado']
  for (const s of demo.shipments) {
    assert.ok(allowed.includes(s.status)); assert.equal(s.recipient_phone + s.recipient_email, '')
    assert.match(s.carrier_tracking_number, /^ZZ\d{9}ZZ$/); assert.ok(s.ctt_closed_at)
    const times = [s.created_at, ...demo.tracking_events.filter(e => e.shipment_id === s.id).map(e => e.timestamp)]
    assert.deepEqual(times, [...times].sort(), s.tracking_number); assert.ok(times.at(-1) < NOW.toISOString())
  }
  assert.ok(demo.audit_log.filter(a => a.action === 'shipment_data').every(a => a.details.billing_type === 'conta_corrente'))
  const ids = Object.values(demo).flat().map(r => r.id)
  assert.equal(new Set(ids).size, ids.length)
})

test('the portal reads delivery and pickup dates from the demo events', () => {
  const load = createLoader({}), demo = buildDemo({ id: C, tenant_id: T, code: 'CL940', name: 'Loja' }, NOW)
  const { isDeliveryEvent } = load('lib/services/shipments/shipment-delivery-dates.ts'), { confirmedPickupTimestamp } = load('lib/services/shipments/shipment-pickup-dates.ts')
  for (const s of demo.shipments) {
    const events = demo.tracking_events.filter(e => e.shipment_id === s.id)
    assert.equal(events.some(isDeliveryEvent), s.status === 'entregue', s.tracking_number)
    assert.equal(events.some(e => !!confirmedPickupTimestamp(e)), !['pendente', 'cancelado'].includes(s.status), s.tracking_number)
  }
})

test('simulation writes nothing; a billed-by-invoice account is refused; a balance is reported', async () => {
  const dry = setup({}, 10)
  assert.match((await run(dry.db.client, 'CL940', undefined, NOW)).aviso, /guias reais/)
  assert.equal(dry.db.writes.length, 0)
  const credit = setup({ billing_type: 'conta_corrente' })
  await assert.rejects(run(credit.db.client, 'CL940', 'apply', NOW), /Pré-pagamento/)
  assert.equal(credit.db.writes.length, 0)
})

test('apply creates once and remove, even days later, deletes only the demo', async () => {
  const { tables, db } = setup(), before = structuredClone(tables)
  await run(db.client, 'CL940', 'apply', NOW)
  assert.equal(tables.shipments.length, 26)
  await assert.rejects(run(db.client, 'CL940', 'apply', NOW), /já existem/)
  const incident = tables.shipments.find(s => s.status === 'incidencia')
  tables.client_messages.push({ id: 'demo-message', tenant_id: T, client_id: C, source_key: `incident:${incident.id}:abc` })
  await run(db.client, 'CL940', 'remove', new Date('2026-12-20T09:00:00Z'))
  assert.deepEqual(tables, before)
})
