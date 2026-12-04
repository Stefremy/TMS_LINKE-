const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createLoader } = require('./helpers/load-typescript.cjs')

const ID = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

const { PDFDocument } = require('pdf-lib')
const { bundleShipmentLabels } = createLoader({ 'pdf-lib': require('pdf-lib'), '@/lib/label-utils': { convertZplToPdfBase64: async () => { throw new Error('no zpl here') } } })('lib/services/shipments/label-bundle.ts')
const onePagePdf = async () => { const doc = await PDFDocument.create(); doc.addPage([288, 432]); return Buffer.from(await doc.save()).toString('base64') }

function harness(labels) {
  const asked = []
  const action = ids => bundleShipmentLabels(ids, async id => { asked.push(id); return labels[id] ?? null })
  return { action, asked }
}

test('bulk labels join every available label in the selected order and report the missing ones', async () => {
  const { action } = harness({ [ID(1)]: await onePagePdf(), [ID(3)]: await onePagePdf() })
  const result = await action([ID(1), ID(2), ID(3)])
  assert.deepEqual(result.missing, [ID(2)])
  const merged = await PDFDocument.load(Buffer.from(result.pdf, 'base64'))
  assert.equal(merged.getPageCount(), 2, 'one page per available label')
})

test('bulk labels ignore invalid ids and duplicates, and stop at 100', async () => {
  const labels = {}
  const { action, asked } = harness(labels)
  await action([ID(0), ID(0), "' or 1=1", 'abc', ...Array.from({ length: 120 }, (_, i) => ID(i))])
  assert.equal(asked.length, 100)
  assert.ok(asked.every(id => /^[0-9a-f-]{36}$/.test(id)))
})

test('no label available returns no PDF', async () => {
  const { action } = harness({})
  assert.deepEqual(await action([ID(1)]), { pdf: null, missing: [ID(1)] })
  assert.deepEqual(await action('nope'), { pdf: null, missing: [] })
})

test('the print-later preference is stored and offered in Conta > Etiquetas', () => {
  const store = new Map()
  global.window = { localStorage: { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) } }
  const pref = createLoader({ react: { useCallback: f => f, useSyncExternalStore: () => null } })('lib/client-portal/label-preference.ts')
  pref.writeLabelPreference('C1', 'later')
  assert.equal(pref.readLabelPreference('C1'), 'later')
  assert.ok(pref.LABEL_PREFERENCES.some(o => o.id === 'later' && /em massa/.test(o.title)))
  delete global.window
})
