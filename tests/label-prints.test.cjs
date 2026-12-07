const { test } = require('node:test')
const assert = require('node:assert/strict')
const React = require('react')
const { renderToStaticMarkup } = require('react-dom/server')
const { createLoader } = require('./helpers/load-typescript.cjs')

const { loadLabelPrints, recordLabelPrint } = createLoader({})('lib/services/shipments/label-prints.ts')

function fakeDb(rows = []) {
  const inserted = []
  return {
    inserted,
    from() {
      let out = [...rows]
      const q = {
        insert(row) { inserted.push(row); return Promise.resolve({ error: null }) },
        select() { return q },
        eq(col, v) { out = out.filter(r => (col === 'tenant_id' ? r.tenant_id : r.action) === v); return q },
        in(_col, ids) { out = out.filter(r => ids.includes(r.details.shipment_id)); return q },
        then(resolve) { resolve({ data: out, error: null }) },
      }
      return q
    },
  }
}
const log = (id, at, byClient, tenant = 'T1') => ({ tenant_id: tenant, action: 'shipment_label_printed', created_at: at, details: { shipment_id: id, at, by_client: byClient } })

test('a print is recorded with who printed it; a failure never blocks printing', async () => {
  const db = fakeDb()
  await recordLabelPrint(db, { tenant_id: 'T1', role: 'client', user: { id: 'U1' } }, 'S1')
  assert.equal(db.inserted[0].action, 'shipment_label_printed')
  assert.deepEqual([db.inserted[0].details.shipment_id, db.inserted[0].details.by_client, db.inserted[0].details.user_id], ['S1', true, 'U1'])
  assert.equal(db.inserted[0].user_id, undefined, 'client logins are not in public.users: the foreign key would reject the record')
  await recordLabelPrint({ from() { throw new Error('down') } }, { tenant_id: 'T1', role: 'client' }, 'S1')
  // Ops prints are never proof that the client printed: nothing is recorded.
  for (const role of ['admin', 'employee']) await recordLabelPrint(db, { tenant_id: 'T1', role }, 'S2')
  assert.equal(db.inserted.length, 1)
  // Staff inside the client area do count, recorded as staff.
  await recordLabelPrint(db, { tenant_id: 'T1', role: 'admin', user: { id: 'A1' } }, 'S2', true)
  assert.deepEqual([db.inserted[1].details.by_client, db.inserted[1].details.from_portal], [false, true])
})

test('lists get the first client print, ignore staff records and other tenants', async () => {
  const db = fakeDb([log('S1', '2026-12-02T08:00:00Z', false), log('S1', '2026-12-04T10:00:00Z', true), log('S1', '2026-12-03T09:00:00Z', true), log('S2', '2026-12-04T11:00:00Z', true, 'OTHER'), log('S4', '2026-12-04T11:00:00Z', false)])
  const prints = await loadLabelPrints(db, 'T1', ['S1', 'S2', 'S3', 'S4'])
  assert.deepEqual(prints.get('S1'), { at: '2026-12-03T09:00:00Z', byClient: true, count: 2 })
  assert.equal(prints.has('S4'), false, 'printed only by Ops: still grey')
  assert.equal(prints.has('S2'), false)
  assert.equal(prints.has('S3'), false)
})

test('staff prints inside the client area turn green, but a client print always wins', async () => {
  const staff = (id, at) => { const row = log(id, at, false); row.details.from_portal = true; return row }
  const rows = [staff('S1', '2026-12-01T10:00:00Z'), staff('S2', '2026-12-01T10:00:00Z'), log('S2', '2026-12-03T10:00:00Z', true)]
  for (const order of [rows, [...rows].reverse()]) {
    const prints = await loadLabelPrints(fakeDb(order), 'T1', ['S1', 'S2'])
    assert.deepEqual(prints.get('S1'), { at: '2026-12-01T10:00:00Z', byClient: false, count: 1 })
    assert.deepEqual(prints.get('S2'), { at: '2026-12-03T10:00:00Z', byClient: true, count: 2 })
  }
})

test('icon: coloured when printed or downloaded, grey without a record at any status (proof for disputes)', () => {
  const { LabelPrintIcon } = createLoader({ react: React, 'react/jsx-runtime': require('react/jsx-runtime'), 'lucide-react': require('lucide-react') })('components/shipments/LabelPrintIcon.tsx')
  const html = props => renderToStaticMarkup(React.createElement(LabelPrintIcon, props))
  const printed = { status: 'pendente', label_print: { at: '2026-12-03T09:00:00Z', byClient: true, count: 1 } }
  assert.match(html({ shipment: printed }), /aria-label="Etiqueta impressa a [^"]+"/)
  assert.doesNotMatch(html({ shipment: printed }), /pelo cliente/, 'the client does not need to be told it was them')
  assert.match(html({ shipment: printed, staffView: true }), /Etiqueta impressa pelo cliente a /, 'Ops sees that the client printed it')
  assert.match(html({ shipment: { status: 'pendente' }, staffView: true }), /Etiqueta ainda não impressa nem descarregada na área do cliente/)
  assert.match(html({ shipment: { status: 'pendente' } }), /Etiqueta ainda não impressa nem descarregada/)
  assert.match(html({ shipment: { status: 'pendente' } }), /text-tertiary/)
  assert.match(html({ shipment: { status: 'entrada_rede' } }), /não impressa/, 'already in the network but never printed here: still grey')
})

test('after a print the row turns green at once and keeps the first print', () => {
  const { withLabelPrint } = createLoader({ react: React, 'react/jsx-runtime': require('react/jsx-runtime'), 'lucide-react': require('lucide-react') })('components/shipments/LabelPrintIcon.tsx')
  const fresh = withLabelPrint({ id: 'S1', status: 'pendente' }, true)
  assert.equal(fresh.label_print.byClient, true)
  assert.ok(!Number.isNaN(Date.parse(fresh.label_print.at)))
  const first = { id: 'S1', label_print: { at: '2026-12-01T10:00:00Z', byClient: false, count: 1 } }
  assert.equal(withLabelPrint(first, true), first, 'an earlier print is never overwritten')
})

test('client print/download entry points mark the row straight away; the Ops menu never does', () => {
  const fs = require('node:fs')
  for (const [file, marker] of [
    ['app/app/components/ClientDashboard.tsx', /printCttLabel\(label\)\) markPrinted/],
    ['app/app/components/ClientShipmentsHistory.tsx', /downloadCttLabel\([^)]*\)\) markPrinted/],
    ['app/app/components/ClientShipmentDetailModal.tsx', /printCttLabel\(label\) && clientView\) onUpdateShipment\?\.\(withLabelPrint/],
    ['app/ops/envios/components/ShipmentLateralDrawer.tsx', /downloadCttLabel\([^)]*\)\) onUpdateShipment\?\.\(withLabelPrint/],
  ]) assert.match(fs.readFileSync(file, 'utf8'), marker, file)
  // The Ops menu never marks a row: staff prints are not proof of a client print.
  assert.doesNotMatch(fs.readFileSync('app/ops/envios/components/ActionMenu.tsx', 'utf8'), /label_print|withLabelPrint/)
})
