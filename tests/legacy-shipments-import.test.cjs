const test = require('node:test')
const assert = require('node:assert/strict')
const { lisbon, mapRows, selectRows } = require('../scripts/import-legacy-shipments.cjs')

test('old platform dates are Lisbon time, summer and winter', () => {
  assert.equal(lisbon('2026-07-01 10:00:00'), '2026-07-01T09:00:00.000Z')
  assert.equal(lisbon('2026-11-26 10:43:23'), '2026-11-26T10:43:23.000Z')
  assert.equal(lisbon(''), null)
})

test('rows of another customer are refused and multi-parcel trackings are kept', () => {
  const client = { id: 'c', name: 'BORDADO INOVADOR', tenant_id: 't' }
  const row = { TRK: '001 ', Customer: 'BORDADO INOVADOR', 'Secondary TRK': 'EG1PT;EG2PT', 'Creation Date': '2026-03-26 20:14:08', Volumes: 2, 'Weight (Kg)': '' }
  const [mapped] = mapRows([row], client, 'f.xlsx')
  assert.equal(mapped.legacy_trk, '001')
  assert.equal(mapped.carrier_tracking_number, 'EG1PT · EG2PT')
  assert.equal(mapped.weight_kg, null)
  assert.throws(() => mapRows([{ ...row, Customer: 'OUTRA LOJA' }], client, 'f.xlsx'), /não é/)
})

test('old price is transport + fees + fuel without VAT, and a broken total is refused', () => {
  const client = { id: 'c', name: 'BORDADO INOVADOR', tenant_id: 't' }
  const row = { TRK: '1', Customer: 'BORDADO INOVADOR', 'Creation Date': '', 'Transportation Price': 2.98, 'Fees Price': '', 'Fuel Price': 0.425, 'Fuel Tax': 14.25, Total: 3.4, 'VAT Tax': 23, Invoice: 'FT/2026 262' }
  const [mapped] = mapRows([row], client, 'f.xlsx')
  assert.equal(mapped.total_net, 3.4)
  assert.equal(mapped.vat_pct, 23)
  assert.equal(mapped.invoice, 'FT/2026 262')
  assert.throws(() => mapRows([{ ...row, Total: 5 }], client, 'f.xlsx'), /não bate/)
})

test('a Portuguese export with several customers keeps only this customer since the date, with statuses the portal knows', () => {
  const client = { id: 'c', name: 'COD- 2', tenant_id: 't' }
  const pt = (TRK, customer, created, status) => ({ TRK, 'TRK Secundário': 'EG1PT', 'Nome Cliente': customer, 'Referência': 'R1', 'Serviço': 'CTT', 'Destinatário': 'Ana', 'Morada Destinatário': 'Rua', 'CP Destinatário': '4800-001',
    'Localidade Destinatário': 'Guimarães', 'País Destinatário': 'pt', 'Contacto Destinatário': '', 'E-mail Destinatário': '', Volumes: 1, 'Peso (Kg)': 2, 'Último Estado': status, 'Data Último Estado': created, 'Nome Receptor': '',
    'Data Criação': created, 'Valor Transporte': 3, 'Valor Taxas': 0, 'Valor Combustível': 0.4, 'Taxa Combustível': 14, Total: 3.4, 'Taxa IVA': 23, Fatura: '' })
  const rows = [pt('1', 'COD- 2', '2026-09-07 00:00:01', 'Entregue PUDO'), pt('2', 'COD- 2', '2026-09-06 23:59:59', 'Entregue'), pt('3', 'COD-PT', '2026-10-01 10:00:00', 'Entregue'), pt('4', 'COD- 2', '2026-12-04 10:00:00', 'Em transporte')]
  const mapped = mapRows(selectRows(rows, client, { since: '2026-09-07', onlyThisClient: true }), client, 'f.xlsx')
  assert.deepEqual(mapped.map(r => [r.legacy_trk, r.status, r.recipient_name, r.recipient_country, r.total_net]), [['1', 'Delivered', 'Ana', 'PT', 3.4], ['4', 'Em transporte', 'Ana', 'PT', 3.4]])
  assert.throws(() => mapRows(selectRows(rows, client, { since: '2026-09-07' }), client, 'f.xlsx'), /não é/)
  assert.throws(() => selectRows(rows, client, { since: '7/9/2026' }), /AAAA-MM-DD/)
  const { Fatura, ...incomplete } = rows[0]
  assert.throws(() => selectRows([incomplete], client), /Fatura/)
})
