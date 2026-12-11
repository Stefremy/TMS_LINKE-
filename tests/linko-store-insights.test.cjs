const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { createLoader } = require('./helpers/load-typescript.cjs')

const load = createLoader({ 'server-only': {}, 'node:crypto': require('node:crypto'), 'node:fs': fs, 'node:path': path, zod: require('zod') })
const insights = load('lib/assistant/store-insights.ts')
const tools = load('lib/assistant/tools.ts')
const T = '11111111-1111-1111-1111-111111111111', CLIENT = '22222222-2222-2222-2222-222222222222'

const row = (o) => ({ id: o.id || Math.random().toString(36).slice(2), status: 'entregue', sell_price: 4, created_at: '2026-12-08T10:00:00Z', recipient_zip4: '1000', ...o })

test('customers: same phone is one customer, best first, repeat and returning buyers, no phones in the output', () => {
  const rows = [
    row({ recipient_name: 'Ana Silva', recipient_phone: '+351 912 345 678', cod_enabled: true, cod_value: '20,50' }),
    row({ recipient_name: 'ANA SILVA', recipient_phone: '912345678', cod_enabled: true, cod_value: 10 }),
    row({ recipient_name: 'Ana', recipient_phone: '912345678', status: 'devolvido' }),
    row({ recipient_name: 'Rui', recipient_email: 'Rui@x.pt', status: 'devolvido' }),
    row({ recipient_name: 'Rui', recipient_email: 'rui@x.pt' }),
    row({ recipient_name: 'Zé', status: 'rascunho' }),
  ]
  const out = insights.storeCustomers(rows, [row({ recipient_email: 'rui@x.pt', created_at: '2026-06-01T10:00:00Z' })])
  assert.equal(out.clientes_diferentes, 2); assert.equal(out.repetiram_no_periodo, 2); assert.equal(out.ja_tinham_comprado_antes, 1)
  assert.deepEqual(out.melhores_clientes[0], { destinatario: 'Ana Silva', envios: 3, cobrancas: '30,50 €', devolvidos: 1 })
  assert.equal(out.devolvem_mais[0].destinatario, 'Rui') // 1 of 2 returned beats 1 of 3
  assert.doesNotMatch(JSON.stringify(out), /912|@/)
})

test('zones: busiest places, growth against the previous period and return/incident rates', () => {
  const place = r => r.recipient_country === 'ES' ? 'Espanha' : ({ 1000: 'Lisboa', 9500: 'Açores' })[r.recipient_zip4]
  const now = [...Array(6)].map((_, i) => row({ recipient_zip4: '1000' })).concat([...Array(5)].map((_, i) => row({ recipient_zip4: '9500', status: i < 2 ? 'devolvido' : i === 2 ? 'incidencia' : 'entregue' })), [row({ recipient_country: 'ES' })])
  const before = [row({ recipient_zip4: '1000' }), ...[...Array(5)].map(() => row({ recipient_zip4: '9500' }))]
  const out = insights.storeZones(now, before, place)
  assert.deepEqual(out.mais_envios.map(z => z.zona), ['Lisboa', 'Açores', 'Espanha'])
  assert.deepEqual(out.a_crescer, [{ zona: 'Lisboa', envios: 6, periodo_anterior: 1 }])
  assert.deepEqual(out.mais_devolucoes_ou_incidencias[0], { zona: 'Açores', envios: 5, devolucoes: '40 %', incidencias: '20 %' })
})

test('rhythm and COD: period vs previous, busiest weekday, COD per month and returned COD rate', () => {
  const dayOf = r => r.created_at.slice(0, 10)
  const out = insights.storeRhythm([row({ created_at: '2026-12-07T10:00:00Z' }), row({ created_at: '2026-12-07T11:00:00Z' }), row({ created_at: '2026-12-08T10:00:00Z', status: 'devolvido' })], [row({}), row({})], dayOf)
  assert.equal(out.este_periodo.envios, 3); assert.equal(out.variacao.envios, '+50 %'); assert.equal(out.dia_com_mais_envios, 'segunda-feira')
  assert.equal(out.envios_por_dia_da_semana[0].dia, 'segunda-feira')
  const cod = insights.storeCod([
    row({ created_at: '2026-11-03T10:00:00Z', cod_enabled: true, cod_value: 10 }), row({ created_at: '2026-11-04T10:00:00Z', cod_enabled: true, cod_value: 15, status: 'devolvido' }),
    row({ created_at: '2026-12-01T10:00:00Z', cod_enabled: true, cod_value: 5, status: 'em_transito' }), row({ created_at: '2026-12-02T10:00:00Z', cod_enabled: false, cod_value: 99 }),
  ], dayOf)
  assert.deepEqual(cod.por_mes.map(m => [m.mes, m.envios_a_cobranca, m.valor, m.taxa_devolvidas]), [['11/2026', 2, '25,00 €', '50 %'], ['12/2026', 1, '5,00 €', '0 %']])
  assert.deepEqual(cod.total, { envios_a_cobranca: 3, valor: '30,00 €', devolvidas: 1, taxa_devolvidas: '33,3 %' })
})

test('periods: este_mes compares with the same days of last month', () => {
  assert.deepEqual(tools.previousRange('este_mes', { from: '2026-12-01', to: '2026-12-11' }), { from: '2026-11-01', to: '2026-11-11' })
  assert.deepEqual(tools.previousRange('este_mes', { from: '2026-03-01', to: '2026-03-31' }), { from: '2026-02-01', to: '2026-02-28' })
  assert.deepEqual(tools.previousRange('mes_passado', { from: '2026-01-01', to: '2026-01-31' }), { from: '2025-12-01', to: '2025-12-31' })
  assert.deepEqual(tools.previousRange('ultimos_30_dias', { from: '2026-11-12', to: '2026-12-11' }), { from: '2026-10-13', to: '2026-11-11' })
  assert.deepEqual(tools.spendingRange('ultimos_3_meses', '2026-12-11'), { from: '2026-09-13', to: '2026-12-11', label: 'últimos 3 meses' })
})

/** Shipments table without country or COD columns, like production: those come from the snapshot function. */
function database(shipments, snapshots) {
  const calls = []
  return { calls,
    rpc(name, args) { calls.push({ rpc: name, args }); return Promise.resolve({ data: snapshots.filter(s => args.p_ids.includes(s.shipment_id)), error: null }) },
    from(table) {
      const state = { table, filters: [] }
      const q = { select(cols) { state.cols = cols; return q }, eq(f, v) { state.filters.push([f, v]); return q }, gte() { return q }, lte() { return q }, order() { return q }, range() { return q },
        then(res, rej) { calls.push(state); const own = shipments.filter(s => state.filters.every(([f, v]) => f === 'tenant_id' || s[f] === v)); return Promise.resolve({ data: own, error: null }).then(res, rej) } }
      return q
    } }
}

test('resumo_gastos and analisar_loja read only this client, never ask shipments for snapshot columns, and take country and COD from snapshots', async () => {
  const now = new Date('2026-12-11T12:00:00Z')
  const ships = [
    { id: 'a', client_id: CLIENT, status: 'entregue', sell_price: 5, recipient_name: 'Ana', recipient_phone: '912345678', recipient_zip4: '1000', created_at: '2026-12-02T10:00:00Z' },
    { id: 'b', client_id: CLIENT, status: 'devolvido', sell_price: 7, recipient_name: 'Ana', recipient_phone: '912345678', recipient_zip4: '0000', created_at: '2026-12-03T10:00:00Z' },
    { id: 'x', client_id: 'other', status: 'entregue', sell_price: 99, recipient_name: 'Outro', recipient_zip4: '1000', created_at: '2026-12-03T10:00:00Z' },
  ]
  const db = database(ships, [{ shipment_id: 'a', client_id: CLIENT, is_cod: true, cod_value: 12 }, { shipment_id: 'b', client_id: CLIENT, recipient_country: 'ES', is_cod: true, cod_value: 8 }])
  const spend = JSON.parse(await tools.runLinkoTool(db, { tenant: T, client: CLIENT }, 'resumo_gastos', {}, undefined, { now }))
  assert.equal(spend.envios, 2); assert.deepEqual(spend.por_zona.map(z => z.zona).sort(), ['Continente', 'Espanha'])
  const cod = JSON.parse(await tools.runLinkoTool(db, { tenant: T, client: CLIENT }, 'analisar_loja', { tema: 'cobrancas' }, undefined, { now }))
  assert.deepEqual(cod.total, { envios_a_cobranca: 2, valor: '20,00 €', devolvidas: 1, taxa_devolvidas: '50 %' })
  const people = JSON.parse(await tools.runLinkoTool(db, { tenant: T, client: CLIENT }, 'analisar_loja', { tema: 'clientes' }, undefined, { now }))
  assert.equal(people.melhores_clientes[0].destinatario, 'Ana'); assert.doesNotMatch(JSON.stringify(people), /912345678|Outro/)
  const zones = JSON.parse(await tools.runLinkoTool(db, { tenant: T, client: CLIENT }, 'analisar_loja', { tema: 'zonas' }, undefined, { now }))
  assert.ok(zones.mais_envios.some(z => z.zona === 'Espanha'))
  const rhythm = JSON.parse(await tools.runLinkoTool(db, { tenant: T, client: CLIENT }, 'analisar_loja', { tema: 'ritmo' }, undefined, { now }))
  assert.equal(rhythm.este_periodo.envios, 2); assert.equal(rhythm.comparado_com, '01/11 a 11/11')
  const reads = db.calls.filter(c => c.table)
  assert.ok(reads.every(c => c.table === 'shipments' && c.filters.some(([f, v]) => f === 'client_id' && v === CLIENT) && !/recipient_country|recipient_postal|cod_/.test(c.cols)))
  assert.match(JSON.parse(await tools.runLinkoTool(db, { tenant: T, client: CLIENT }, 'analisar_loja', { tema: 'tudo' })).erro, /tema/)
})
