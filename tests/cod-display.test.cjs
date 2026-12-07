const { test } = require('node:test')
const assert = require('node:assert/strict')
const React = require('react')
const jsx = require('react/jsx-runtime')
const { renderToStaticMarkup } = require('react-dom/server')
const { createLoader } = require('./helpers/load-typescript.cjs')

// In-memory PostgREST stand-in: eq/in on columns or `details->>key`, select aliases, order, range/limit.
function fakeDb(tables, { failOn, rpc = async () => ({ data: null, error: { message: 'function missing' } }) } = {}) {
  const read = (row, path) => {
    const m = /^details->>?(\w+)$/.exec(path)
    if (!m) return row[path]
    const v = row.details?.[m[1]]
    return path.includes('->>') && v !== undefined && v !== null ? String(v) : v
  }
  return {
    rpc,
    from(table) {
      let rows = [...(tables[table] || [])], columns = '*', from = 0, to = Infinity
      const q = {
        select(c) { columns = c; return q },
        eq(col, value) { rows = rows.filter(r => String(read(r, col)) === String(value)); return q },
        in(col, values) { rows = rows.filter(r => values.map(String).includes(String(read(r, col)))); return q },
        order(col, { ascending } = {}) { rows.sort((a, b) => (a[col] < b[col] ? -1 : a[col] > b[col] ? 1 : 0) * (ascending ? 1 : -1)); return q },
        range(a, b) { from = a; to = b; return q },
        limit(n) { to = n - 1; return q },
        project() {
          const page = rows.slice(from, to + 1)
          if (columns === '*') return page
          return page.map(r => Object.fromEntries(columns.split(',').map(part => {
            const [alias, path] = part.includes(':') ? part.split(':') : [part, part]
            return [alias.trim(), read(r, path.trim())]
          })))
        },
        then(resolve) { resolve(failOn === table ? { data: null, error: { message: 'boom' } } : { data: q.project(), error: null }) },
        maybeSingle() { return Promise.resolve(failOn === table ? { data: null, error: { message: 'boom' } } : { data: q.project()[0] ?? null, error: null }) },
      }
      return q
    },
  }
}

const snapshot = (id, details, created_at = '2026-12-01T10:00:00Z') =>
  ({ id: `log-${id}-${created_at}`, tenant_id: 'T1', action: 'shipment_data', created_at, details: { id, ...details } })

// ─── 1. Reading the COD value from shipment snapshots (lists in Ops and portal) ──────────────

const { attachCodFromSnapshots } = createLoader({})('lib/services/reembolsos/client-cod-data.ts')

test('lists take the COD value from the latest snapshot of each shipment', async () => {
  const db = fakeDb({ audit_log: [
    snapshot('s1', { client_id: 'C1', cod_value: 10 }, '2026-12-01T10:00:00Z'),
    snapshot('s1', { client_id: 'C1', cod_value: 25 }, '2026-12-02T10:00:00Z'),
    snapshot('s2', { client_id: 'C1', cod_amount: '12.50' }),
  ] })
  const rows = [{ id: 's1', client_id: 'C1' }, { id: 's2', client_id: 'C1' }, { id: 's3', client_id: 'C1' }]
  await attachCodFromSnapshots(db, 'T1', rows)
  assert.equal(rows[0].cod_value, 25, 'newest snapshot wins')
  assert.equal(rows[1].cod_value, '12.50', 'older shipments stored cod_amount')
  assert.equal(rows[2].cod_value, undefined, 'no snapshot: nothing invented')
})

test('a COD switched off, or a snapshot of another client, never shows an amount', async () => {
  const db = fakeDb({ audit_log: [
    snapshot('off', { client_id: 'C1', cod_value: 30, is_cod: false }),
    snapshot('foreign', { client_id: 'OTHER', cod_value: 99 }),
    snapshot('on', { client_id: 'C1', cod_value: 0, is_cod: true }),
  ] })
  const rows = [{ id: 'off', client_id: 'C1' }, { id: 'foreign', client_id: 'C1' }, { id: 'on', client_id: 'C1' }]
  await attachCodFromSnapshots(db, 'T1', rows)
  assert.equal(rows[0].cod_value, 0)
  assert.deepEqual([rows[1].cod_value, rows[1].cod_enabled], [0, false])
  assert.equal(rows[2].cod_enabled, true, 'marked COD without amount stays marked')
})

test('lists get the observações of the latest snapshot, never those of another client', async () => {
  const db = fakeDb({ audit_log: [
    snapshot('s1', { client_id: 'C1', observations: 'Antiga' }, '2026-12-01T10:00:00Z'),
    snapshot('s1', { client_id: 'C1', observations: 'Ligar antes', client_reference: 'ENC-1', recipient_country: 'ES' }, '2026-12-02T10:00:00Z'),
    snapshot('s2', { client_id: 'C1' }),
    snapshot('foreign', { client_id: 'OTHER', observations: 'Privado' }),
  ] })
  const rows = ['s1', 's2', 'foreign'].map(id => ({ id, client_id: 'C1' }))
  await attachCodFromSnapshots(db, 'T1', rows)
  assert.deepEqual(rows.map(row => row.observations ?? null), ['Ligar antes', null, null])
  assert.deepEqual([rows[0].client_reference, rows[0].recipient_country], ['ENC-1', 'ES'])
})

test('with the database function the list reads it once and never the snapshots, with the same client check', async () => {
  const calls = []
  const db = fakeDb({}, { failOn: 'audit_log', rpc: async (name, args) => {
    calls.push([name, args])
    return { data: [{ shipment_id: 's1', client_id: 'C1', cod_value: 25, observations: 'Ligar antes' }, { shipment_id: 'foreign', client_id: 'OTHER', cod_value: 99, observations: 'Privado' }], error: null }
  } })
  const rows = ['s1', 'foreign'].map(id => ({ id, client_id: 'C1' }))
  await attachCodFromSnapshots(db, 'T1', rows)
  assert.deepEqual(calls, [['shipment_list_details', { p_tenant: 'T1', p_ids: ['s1', 'foreign'] }]])
  assert.deepEqual([rows[0].cod_value, rows[0].observations], [25, 'Ligar antes'])
  assert.deepEqual([rows[1].cod_value || 0, rows[1].observations ?? null], [0, null])
})

test('snapshots of other tenants are ignored', async () => {
  const db = fakeDb({ audit_log: [{ ...snapshot('s1', { client_id: 'C1', cod_value: 40 }), tenant_id: 'T2' }] })
  const rows = [{ id: 's1', client_id: 'C1' }]
  await attachCodFromSnapshots(db, 'T1', rows)
  assert.equal(rows[0].cod_value, undefined)
})

test('long lists are read in batches and every shipment gets its own value', async () => {
  const ids = Array.from({ length: 250 }, (_, i) => `s${i}`)
  const db = fakeDb({ audit_log: ids.map((id, i) => snapshot(id, { client_id: 'C1', cod_value: i + 1 })) })
  const rows = ids.map(id => ({ id, client_id: 'C1' }))
  await attachCodFromSnapshots(db, 'T1', rows)
  assert.ok(rows.every((row, i) => row.cod_value === i + 1))
})

test('a database error is reported, not shown as "no COD"', async () => {
  await assert.rejects(attachCodFromSnapshots(fakeDb({}, { failOn: 'audit_log' }), 'T1', [{ id: 's1', client_id: 'C1' }]))
})

// ─── 2. The marker in the lists ─────────────────────────────────────────────────────────────

const ui = createLoader({ react: React, 'react/jsx-runtime': jsx, 'lucide-react': require('lucide-react') })
const { CodIcon } = ui('components/shipments/CodIcon.tsx')
const icon = shipment => renderToStaticMarkup(React.createElement(CodIcon, { shipment }))
const euros = text => text.replace(/ /g, ' ')

test('a COD shipment shows the amount, visibly and for screen readers', () => {
  const html = euros(icon({ cod_value: 25 }))
  assert.match(html, /aria-label="À cobrança · 25,00 €"/)
  assert.match(html, /<\/svg>25,00 €<\/span>/)
})

test('amounts stored as text or cod_amount are shown in euros', () => {
  assert.match(euros(icon({ cod_value: '12.5' })), /12,50 €/)
  assert.match(euros(icon({ cod_amount: 7 })), /7,00 €/)
  assert.match(euros(icon({ cod_value: 1234.5 })), /1234,50 €|1\s?234,50 €/)
})

test('marked COD without an amount shows the marker only', () => {
  for (const shipment of [{ is_cod: true }, { cod_enabled: true, cod_value: 0 }]) {
    const html = icon(shipment)
    assert.match(html, /aria-label="À cobrança"/)
    assert.doesNotMatch(html, /€/)
  }
})

test('shipments without COD show nothing', () => {
  for (const shipment of [{}, { cod_value: 0 }, { cod_value: null }, { cod_value: -5 }, { cod_value: 'abc' }, { cod_value: '' }])
    assert.equal(icon(shipment), '', JSON.stringify(shipment))
})

// ─── 3. Shipment detail (portal and Ops) ────────────────────────────────────────────────────

function detailsHarness({ role = 'client', clientId = 'C1', shipments, logs }) {
  const db = fakeDb({ shipments, audit_log: logs })
  return createLoader({
    '@/lib/auth/context': { requireUser: async () => ({ role, tenant_id: 'T1', client_id: role === 'client' ? clientId : null }) },
    '@/lib/supabase/server': { createAdminClient: () => db },
  })('app/actions/shipment-details.ts').getShipmentDetailsAction
}
const SHIP = '11111111-1111-4111-8111-111111111111'
const shipmentRow = { id: SHIP, tenant_id: 'T1', client_id: 'C1' }

test('the detail returns the COD amount and readable special services', async () => {
  const get = detailsHarness({ shipments: [shipmentRow], logs: [snapshot(SHIP, {
    client_id: 'C1', cod_value: 39.9, buy_price: 2.1, weight_pricing_basis: { cost: 1 },
    special_fees_description: JSON.stringify([{ name: 'AgainstReimbursement (Cobrança / Reembolso - COD)', amount: 1.2 },
      { name: 'Volumes fora de medida/peso (1 × 69,90 €)', amount: 69.9 }]),
  })] })
  const d = await get(SHIP)
  assert.equal(d.codValue, 39.9)
  assert.deepEqual(d.specialFees, [{ name: 'Cobrança / Reembolso - COD', amount: 1.2 }, { name: 'Volumes fora de medida/peso (1 × 69,90 €)', amount: 69.9 }])
  assert.doesNotMatch(JSON.stringify(d), /buy_price|2\.1|weight_pricing_basis/, 'no costs leave the server')
})

test('special services stored as plain text or broken JSON still read well', async () => {
  const run = async value => (await detailsHarness({ shipments: [shipmentRow], logs: [snapshot(SHIP, { client_id: 'C1', special_fees_description: value })] })(SHIP)).specialFees
  assert.deepEqual(await run('Cobrança'), [{ name: 'Cobrança', amount: null }])
  assert.deepEqual(await run('[{"name":'), [{ name: '[{"name":', amount: null }])
  assert.deepEqual(await run('{"name":"x"}'), [])
  assert.deepEqual(await run(JSON.stringify([{ amount: 3 }, null, { name: '  ' }])), [])
})

test('COD switched off in the snapshot reads as zero', async () => {
  const get = detailsHarness({ shipments: [shipmentRow], logs: [snapshot(SHIP, { client_id: 'C1', cod_value: 20, is_cod: false })] })
  assert.equal((await get(SHIP)).codValue, 0)
})

test("a client never opens another client's shipment detail", async () => {
  const get = detailsHarness({ clientId: 'C2', shipments: [shipmentRow], logs: [snapshot(SHIP, { client_id: 'C1', cod_value: 20 })] })
  assert.equal(await get(SHIP), null)
})

test('a snapshot belonging to another client is not used', async () => {
  const get = detailsHarness({ role: 'employee', shipments: [shipmentRow], logs: [snapshot(SHIP, { client_id: 'C9', cod_value: 20 })] })
  assert.equal(await get(SHIP), null)
})

test('staff see the detail of any shipment of their company; invalid ids return nothing', async () => {
  const get = detailsHarness({ role: 'employee', shipments: [shipmentRow], logs: [snapshot(SHIP, { client_id: 'C1', cod_value: 5 })] })
  assert.equal((await get(SHIP)).codValue, 5)
  assert.equal(await get('not-a-uuid'), null)
  assert.equal(await get("' or 1=1 --"), null)
})

// ─── 4. Detail window header ────────────────────────────────────────────────────────────────

test('the detail window header shows the COD amount from the list row', () => {
  const noop = async () => null
  const load = createLoader({
    react: React, 'react/jsx-runtime': jsx, 'lucide-react': require('lucide-react'),
    'next/link': { __esModule: true, default: ({ children, ...props }) => React.createElement('a', props, children) },
    '@/app/actions/shipments': { getShipmentTrackingTimelineAction: async () => [], getShipmentLabelAction: noop, deleteShipmentAction: noop, createReturnShipmentAction: noop },
    '@/app/actions/ctt': { convertZplToPdfAction: noop, syncCttTrackingAction: noop, injectTrackingEventAction: noop },
    '@/app/actions/shipment-details': { getShipmentDetailsAction: noop },
    '@/app/actions/shipment-notes': { getShipmentNotesAction: noop },
    '@/app/actions/shipment-charges': { getShipmentChargeBreakdownAction: noop },
    '@/components/shipments/CarrierMeasurementsPanel': { CarrierMeasurementsPanel: () => null },
    '@/components/ui/confirm-dialog': { confirmAction: async () => false },
  })
  const { ClientShipmentDetailModal } = load('app/app/components/ClientShipmentDetailModal.tsx')
  const render = shipment => euros(renderToStaticMarkup(React.createElement(ClientShipmentDetailModal, { clientView: true, onClose() {},
    shipment: { id: SHIP, tracking_number: 'LTK8015792', carrier_tracking_number: 'DD501787199PT', status: 'em_transito', created_at: '2026-12-03T12:27:00Z', sell_price: 4.51, ...shipment } })))
  assert.match(render({ cod_value: 39.9 }), /aria-label="À cobrança · 39,90 €"/)
  assert.doesNotMatch(render({ cod_value: 0 }), /À cobrança/)
})
