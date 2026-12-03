const test = require('node:test')
const assert = require('node:assert/strict')
const { createLoader } = require('./helpers/load-typescript.cjs')
const { archivePeriods, archiveFileName, documentsOfMonth } = createLoader({
  '@/lib/moloni/connection': {}, '@/lib/moloni/pdf-download': {},
})('lib/billing/document-archive.ts')

test('the daily job covers the previous and the current month, across the year boundary', () => {
  assert.deepEqual(archivePeriods('2026-12-03'), ['2026-11', '2026-12'])
  assert.deepEqual(archivePeriods('2027-01-02'), ['2026-12', '2027-01'])
})

test('only issued documents dated in the month are archived, once each', () => {
  const docs = [
    { document_id: 1, date: '2026-11-05T00:00:00+0000', status: 1 },
    { document_id: 2, date: '2026-11-06T00:00:00+0000', status: 0 },
    { document_id: 3, date: '2026-12-01T00:00:00+0000', status: 1 },
    { document_id: 1, date: '2026-11-05T00:00:00+0000', status: 1 },
    { document_id: 4, date: '2026-11-30T00:00:00+0000', status: 2 },
  ]
  assert.deepEqual(documentsOfMonth(docs, '2026-11').map(d => d.document_id), [1, 4])
})

test('file names start with the Moloni id and are safe for storage', () => {
  assert.equal(archiveFileName({ document_id: 991, number: 12, document_type: { saft_code: 'FT' }, document_set: { name: 'Série 2026/A' } }), '991-FT_Serie_2026_A_12.pdf')
  assert.equal(archiveFileName({ document_id: 5 }), '5-documento.pdf')
})
