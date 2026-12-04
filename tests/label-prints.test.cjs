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
  assert.deepEqual([db.inserted[0].details.shipment_id, db.inserted[0].details.by_client, db.inserted[0].user_id], ['S1', true, 'U1'])
  await recordLabelPrint({ from() { throw new Error('down') } }, { tenant_id: 'T1', role: 'admin' }, 'S1')
})

test('lists get the first print, whether the client printed, and only this tenant', async () => {
  const db = fakeDb([log('S1', '2026-12-04T10:00:00Z', false), log('S1', '2026-12-03T09:00:00Z', true), log('S2', '2026-12-04T11:00:00Z', false, 'OTHER')])
  const prints = await loadLabelPrints(db, 'T1', ['S1', 'S2', 'S3'])
  assert.deepEqual(prints.get('S1'), { at: '2026-12-03T09:00:00Z', byClient: true, count: 2 })
  assert.equal(prints.has('S2'), false)
  assert.equal(prints.has('S3'), false)
})

test('icon: coloured when printed, grey while the label is still unused, nothing for old shipments without a record', () => {
  const { LabelPrintIcon } = createLoader({ react: React, 'react/jsx-runtime': require('react/jsx-runtime'), 'lucide-react': require('lucide-react') })('components/shipments/LabelPrintIcon.tsx')
  const html = props => renderToStaticMarkup(React.createElement(LabelPrintIcon, props))
  const printed = { status: 'pendente', label_print: { at: '2026-12-03T09:00:00Z', byClient: true, count: 1 } }
  assert.match(html({ shipment: printed }), /aria-label="Etiqueta impressa a [^"]+"/)
  assert.doesNotMatch(html({ shipment: printed }), /pelo cliente/, 'the client does not need to be told it was them')
  assert.match(html({ shipment: printed, staffView: true }), /pelo cliente/, 'Ops sees that the client printed it')
  assert.match(html({ shipment: { status: 'pendente' } }), /Etiqueta ainda não impressa/)
  assert.match(html({ shipment: { status: 'pendente' } }), /text-tertiary/)
  assert.equal(html({ shipment: { status: 'entregue' } }), '')
})
