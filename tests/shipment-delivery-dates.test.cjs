const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createLoader } = require('./helpers/load-typescript.cjs')
const { isDeliveryEvent, loadShipmentDeliveryDates } = createLoader({})('lib/services/shipments/shipment-delivery-dates.ts')

test('CTT and Correos delivery events count; failed attempts and returns do not', () => {
  for (const e of [['EMI', 'Entrega Conseguida'], ['4', 'ENTREGADO'], ['CTT', 'Envio entregue (Braga)'], ['CORREOS', 'Entregado']]) assert.ok(isDeliveryEvent({ event_code: e[0], description: e[1] }), e[1])
  for (const e of [['EMH', 'Entrega Não Conseguida (Incidência)'], ['EMM', 'Entregue ao Remetente (Devolvido)'], ['CTT', 'Não entregue'], ['X', 'No entregado'], ['EMZ', 'Em Distribuição']]) assert.equal(isDeliveryEvent({ event_code: e[0], description: e[1] }), false, e[1])
})

test('only delivered shipments are read, and the last delivery event wins', async () => {
  const asked = []
  const rows = [{ shipment_id: 'a', event_code: 'EMI', timestamp: '2026-12-04T11:00:00Z' }, { shipment_id: 'a', event_code: 'EMI', timestamp: '2026-12-03T11:00:00Z' }]
  const q = { select: () => q, eq: () => q, or: () => q, order: () => q, in: (_c, ids) => { asked.push(...ids); return q }, range: async () => ({ data: rows, error: null }) }
  const dates = await loadShipmentDeliveryDates({ from: () => q }, 'T1', [{ id: 'a', status: 'entregue' }, { id: 'b', status: 'pendente' }])
  assert.deepEqual(asked, ['a'])
  assert.deepEqual([...dates], [['a', '2026-12-04T11:00:00Z']])
})
