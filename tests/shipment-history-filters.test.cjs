const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createLoader } = require('./helpers/load-typescript.cjs')

const { recipientStreet, recipientPlace, foreignCountries, hasHistoryFilters, EMPTY_HISTORY_FILTERS, shipmentEntry, legacyEntry, matchesHistoryFilters, historyFiltersError } = createLoader({})('lib/client-portal/shipment-history-filters.ts')
const { clientExtraServices } = createLoader({})('lib/services/shipments/shipment-extras.ts')
const base = { id: 's', status: 'pendente', created_at: '2026-12-05T10:00:00Z', service_type: 'Linke Expresso 24H', recipient_country: 'PT', recipient_zip4: '4800', recipient_zip3: '123' }
const hit = (row, filters) => matchesHistoryFilters(shipmentEntry({ ...base, ...row }, clientExtraServices({}).keyOf), { ...EMPTY_HISTORY_FILTERS, ...filters })
const old = (row, filters) => matchesHistoryFilters(legacyEntry({ id: 'l', status: 'Delivered', shipped_at: '2025-01-10T10:00:00Z', ...row }), { ...EMPTY_HISTORY_FILTERS, ...filters })

test('no filters shows everything', () => { assert.ok(hit({}, {})); assert.ok(old({}, {})) })

test('every stored variant of a status is found under its option', () => {
  for (const [status, option] of [['em_transito', 'em_transito'], ['anulado', 'anulado'], ['cancelado', 'anulado'], ['entregue_pudo', 'entregue'], ['rascunho', 'pendente']]) assert.ok(hit({ status }, { status: option }), status)
  assert.equal(hit({ status: 'entregue' }, { status: 'pendente' }), false)
  for (const [status, option] of [['Delivered', 'entregue'], ['Returned', 'devolvido'], ['Picked Up', 'em_transito'], ['In Distribution', 'em_distribuicao']]) assert.ok(old({ status }, { status: option }), status)
})

test('dates are inclusive Lisbon days and an inverted range is an error', () => {
  assert.ok(hit({}, { dateFrom: '2026-12-05', dateTo: '2026-12-05' }))
  assert.equal(hit({}, { dateFrom: '2026-12-06' }), false)
  assert.ok(hit({ created_at: '2026-07-01T23:30:00Z' }, { dateFrom: '2026-07-02', dateTo: '2026-07-02' }), 'after midnight in Lisbon')
  assert.ok(historyFiltersError({ ...EMPTY_HISTORY_FILTERS, dateFrom: '2026-12-06', dateTo: '2026-12-05' }))
})

const fee = (special_service_code, special_service_name, is_enabled = true) => ({ special_service_code, special_service_name, is_enabled })
const extrasOf = names => JSON.stringify(names.map(name => ({ name, amount: 1 })))

test('extras: only those active on the account, one option for CTT and Correos', () => {
  const { options } = clientExtraServices({ pricing: { special_services_fees: [fee('cod', 'AgainstReimbursement (Cobrança / Reembolso - COD)'), fee('correos_cod', 'Cobrança / Reembolso (COD)'),
    fee('fragil', 'Fragil (Tratamento Diferenciado Frágil)', false), fee('correos_fragil', 'Frágil — aviso nas observações'), fee('insurance', 'SpecialInsurance (Seguro)', false)] } })
  assert.deepEqual(options.map(o => o.value), ['cod', 'fragil'])
  assert.equal(options[0].label, 'Cobrança / Reembolso - COD')
})

test('extras combine: the shipment must have every one chosen, from either carrier', () => {
  const both = { cod_value: 10, special_fees_description: extrasOf(['Fragil (Tratamento Diferenciado Frágil)', 'AgainstReimbursement (Cobrança / Reembolso - COD)']) }
  assert.ok(hit(both, { extras: ['cod', 'fragil'] }))
  assert.equal(hit({ cod_value: 10 }, { extras: ['cod', 'fragil'] }), false)
  assert.equal(hit(both, { extras: ['cod', 'saturday'] }), false)
  assert.ok(hit({ special_fees_description: extrasOf(['Frágil — aviso nas observações']) }, { extras: ['fragil'] }))
  assert.ok(hit({ special_fees_description: 'Entrega ao sábado' }, { extras: ['saturday'] }), 'older plain text')
  assert.ok(hit({ cod_value: 0, cod_enabled: true }, { extras: ['cod'] }))
  assert.equal(hit({ special_fees_description: '{broken' }, { extras: ['fragil'] }), false)
})

test('old-platform rows have no extras on record, so no choice claims them', () => {
  for (const key of ['cod', 'fragil']) assert.equal(old({}, { extras: [key] }), false)
  assert.equal(hasHistoryFilters(EMPTY_HISTORY_FILTERS), false)
  assert.ok(hasHistoryFilters({ ...EMPTY_HISTORY_FILTERS, extras: ['cod'] }))
})

test('destination: mainland, islands and abroad', () => {
  assert.ok(hit({}, { destination: 'mainland' })); assert.ok(hit({ recipient_zip4: '9000' }, { destination: 'islands' }))
  for (const recipient_country of ['ES', 'FR']) assert.ok(hit({ recipient_country, recipient_zip4: '28001' }, { destination: 'abroad' }))
  assert.ok(old({ recipient_zip: '4800-123' }, { destination: 'mainland' })); assert.ok(old({ recipient_zip: '9500-001' }, { destination: 'islands' }))
  assert.ok(old({ recipient_zip: '28001' }, { destination: 'abroad' })); assert.equal(old({ recipient_zip: null }, { destination: 'abroad' }), false)
})

test('country: all of Portugal, one foreign country, and only the countries in the list', () => {
  assert.ok(hit({}, { destination: 'PT' })); assert.ok(hit({ recipient_zip4: '9000' }, { destination: 'PT' }))
  assert.ok(hit({ recipient_country: 'ES' }, { destination: 'ES' })); assert.equal(hit({ recipient_country: 'FR' }, { destination: 'ES' }), false)
  const entries = ['PT', 'FR', 'ES', 'FR'].map(recipient_country => shipmentEntry({ ...base, recipient_country }, () => undefined))
  assert.deepEqual(foreignCountries(entries).map(c => c.name), ['Espanha', 'França'])
})

test('service uses the name the client sees', () => {
  const { service } = shipmentEntry(base, () => undefined)
  assert.ok(hit({}, { service })); assert.equal(hit({ service_type: 'Outro' }, { service }), false)
})

test('search finds the client reference and the observações, ignoring accents and case', () => {
  assert.ok(hit({ client_reference: 'ENC-778' }, { search: 'enc-778' }))
  assert.ok(hit({ observations: 'Ligar antes da Receção' }, { search: 'RECECAO' }))
  assert.ok(old({ reference: 'REF9' }, { search: 'ref9' }))
  assert.equal(hit({ client_reference: 'ENC-778' }, { search: 'nada' }), false)
})

test('postal code and town under the recipient', () => {
  assert.equal(recipientPlace({ ...base, recipient_address: 'Rua Rómulo De Carvalho, 388, Guimarães' }), '4800-123 Guimarães')
  assert.equal(recipientPlace({ ...base, recipient_address: 'Rua Nova, 12' }), '4800-123', 'a door number is not a town')
  assert.equal(recipientPlace({ ...base, recipient_zip4: '28001', recipient_zip3: '', recipient_address: 'Calle Mayor 1, Madrid' }), '28001 Madrid')
  assert.equal(recipientPlace({ id: 's' }), '')
  assert.equal(recipientStreet({ ...base, recipient_address: 'Rua Rómulo De Carvalho, 388, Guimarães' }), 'Rua Rómulo De Carvalho, 388', 'the town is not repeated')
  assert.equal(recipientStreet({ ...base, recipient_address: 'Rua Nova, 12' }), 'Rua Nova, 12')
})

test('postal codes: full or only the start, with or without the hyphen', () => {
  const row = { sender_zip4: '1000', sender_zip3: '205' }
  for (const originPostal of ['1000-205', '1000205', '1000 2', '10']) assert.ok(hit(row, { originPostal }), originPostal)
  for (const destinationPostal of ['4800-123', '48']) assert.ok(hit(row, { destinationPostal }), destinationPostal)
  assert.equal(hit(row, { originPostal: '4800' }), false, 'origin is not destination')
  assert.equal(hit(row, { destinationPostal: '800' }), false, 'only from the start')
  assert.ok(hit(row, { originPostal: '1000', destinationPostal: '4800' }))
  assert.ok(old({ recipient_zip: '4800-123' }, { destinationPostal: '4800' })); assert.equal(old({}, { originPostal: '1000' }), false)
})

test('old-platform statuses in Portuguese fall under the option the client picks', () => {
  for (const [status, option] of [['Aceite', 'pendente'], ['Aguarda Realização', 'pendente'], ['Em transporte', 'em_transito'], ['Entrada em Rede', 'em_transito'], ['Entrada Armazém', 'em_transito'], ['Armazem Destino', 'em_transito'], ['Incidência', 'incidencia']])
    assert.equal(old({ status }, { status: option }), true, status)
})
