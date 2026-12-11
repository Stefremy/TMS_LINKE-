const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { createLoader } = require('./helpers/load-typescript.cjs')

const load = createLoader({ 'server-only': {}, 'node:crypto': require('node:crypto'), 'node:fs': fs, 'node:path': path, zod: require('zod'), '@/lib/billing/statistics-data': { loadBillingStatisticsForTenant: async () => ({ invoices: [], today: '' }) } })
const settings = load('lib/assistant/ops-settings.ts')
const server = load('lib/assistant/ops-server.ts')
const data = load('lib/assistant/ops-data.ts')
const tools = load('lib/assistant/ops-tools.ts')
const knowledge = load('lib/assistant/knowledge.ts')
const summary = load('lib/assistant/ops-summary.ts')
const T = '11111111-1111-1111-1111-111111111111'

/** A Supabase query stub that records every call and returns `rows`. */
function fakeDb(rows) {
  const calls = []
  const q = new Proxy({}, { get(_, name) {
    if (name === 'then') return (ok) => ok({ data: rows, error: null })
    return (...args) => { calls.push([name, ...args]); return q }
  } })
  return { calls, from: (table) => { calls.push(['from', table]); return q } }
}

test('access: clients and non-admin staff are refused; admins always allowed', () => {
  const base = settings.normalizeLinkoOpsSettings({})
  assert.equal(base.access, 'admins')
  assert.equal(settings.linkoOpsUserAllowed(base, { role: 'admin', permissions: [] }), true)
  assert.equal(settings.linkoOpsUserAllowed(base, { role: 'employee', permissions: ['Acesso Total (Super-Admin)'] }), false)
  assert.equal(settings.linkoOpsUserAllowed({ ...base, access: 'staff' }, { role: 'client', permissions: [] }), false)
  assert.equal(settings.linkoOpsUserAllowed({ ...base, access: 'staff' }, { role: 'employee', permissions: [] }), true)
  assert.throws(() => server.opsScope({ role: 'client', tenant_id: T, user: { id: 'u' } }), e => e.status === 403)
  assert.throws(() => server.opsScope(null), e => e.status === 401)
  // Staff mode: consultar_dados needs full access; a staff member without it never gets the tool.
  assert.equal(settings.linkoOpsToolAllowed({ ...base, access: 'staff' }, { role: 'employee', permissions: [] }, 'consultar_dados'), false)
})

test('consultar_dados: tenant always forced by the server, even if the model tries to filter it', async () => {
  const db = fakeDb([{ id: 'a' }])
  await data.runOpsDataQuery(db, T, { tabela: 'shipments', colunas: ['id', 'status'], filtros: [{ coluna: 'status', op: 'eq', valor: 'entregue' }] })
  assert.deepEqual(db.calls.find(c => c[0] === 'eq'), ['eq', 'tenant_id', T])
  await assert.rejects(data.runOpsDataQuery(fakeDb([]), T, { tabela: 'shipments', filtros: [{ coluna: 'tenant_id', op: 'eq', valor: 'other' }] }), data.OpsDataError)
})

test('consultar_dados: tables off the list and secret columns are refused; secrets are stripped from results', async () => {
  for (const tabela of ['auth.users', 'client_ecommerce_store', 'staff_documents', 'client_chat_messages', 'profiles']) assert.throws(() => data.planOpsQuery({ tabela }), data.OpsDataError)
  assert.throws(() => data.planOpsQuery({ tabela: 'audit_log', colunas: ['id'], filtros: [{ coluna: 'action', op: 'eq', valor: 'carrier_connection' }] }), data.OpsDataError)
  assert.throws(() => data.planOpsQuery({ tabela: 'audit_log', colunas: ['details->>access_token'], filtros: [{ coluna: 'action', op: 'eq', valor: 'client_data' }] }), data.OpsDataError)
  for (const t of Object.keys(data.OPS_DATA_TABLES)) for (const c of data.describeOpsData().tabelas.find(x => x.nome === t).colunas) assert.doesNotMatch(c, /token|secret|password|api_?key|iban|hash|refresh/i, `${t}.${c}`)
  const out = await data.runOpsDataQuery(fakeDb([{ id: 'x', details: { name: 'Loja', api_key: 'k', nested: { client_secret: 's', iban: 'PT50', ok: 1 } } }]), T,
    { tabela: 'audit_log', colunas: ['id', 'details'], filtros: [{ coluna: 'action', op: 'eq', valor: 'client_data' }] })
  assert.doesNotMatch(JSON.stringify(out), /api_key|client_secret|iban|PT50/)
  assert.match(JSON.stringify(out), /Loja/)
})

test('overdue: overdue with debt counts; paid or not yet due does not', () => {
  const inv = (o) => ({ id: o.reference, clientKey: 'client:c1', clientName: 'Loja A', clientVat: '', kind: 'transport', issuedDate: '2026-10-01', pdfUrl: null, receiptNeedsReview: false, paid: false, amountCents: 10000, ...o })
  const out = tools.overdueInvoices({ today: '2026-12-11', invoices: [
    inv({ reference: 'FT 1', state: 'overdue', dueDate: '2026-11-01', paidCents: 2500 }),
    inv({ reference: 'FT 2', state: 'overdue', dueDate: '2026-11-01', paid: true }),
    inv({ reference: 'FT 3', state: 'open', dueDate: '2026-12-20' }),
    inv({ reference: 'FT 4', state: 'paid', dueDate: '2026-10-01', paid: true }),
  ] }, [{ id: 'c1', short_name: 'Loja A', code: 'C1' }])
  assert.equal(out.faturas, 1)
  assert.equal(out.totalCents, 7500)
  assert.equal(out.mais_antiga.fatura, 'FT 1'); assert.equal(out.mais_antiga.dias_de_atraso, 40)
})

test('knowledge: the client loader never reads knowledge/ops; the ops loader does', () => {
  const client = knowledge.loadLinkoKnowledge(path.join(process.cwd(), 'knowledge'))
  for (const name of fs.readdirSync(path.join(process.cwd(), 'knowledge', 'ops'))) assert.ok(!client.includes(`nome="${name}"`) || fs.existsSync(path.join(process.cwd(), 'knowledge', name)), name)
  assert.doesNotMatch(client, /Linko Ops/)
  assert.match(knowledge.loadLinkoOpsKnowledge(), /Menus e páginas do Ops/)
})

test('daily summary text: counts only, no client data', () => {
  const text = summary.opsSummaryText('quinta-feira, 11 de dezembro de 2026', { faturas: 2, total_em_divida_sem_iva: '150,00 €' }, { incidencias_e_devolucoes_30_dias: { total: 3 }, parados: { total: 1 } }, { total: 4, dia_ja_passou: [{}] }, { lojas: [] })
  assert.match(text, /Faturas em atraso: 2 \(150,00 € sem IVA\)/)
  assert.match(text, /Recolhas pendentes: 4 \(1 com o dia já passado\)/)
  assert.match(text, /com erro na importação: 0/)
})

test('cards: reminder goes to the billing email and lists invoices without amounts', () => {
  const card = tools.reminderCard({ id: 'c1', short_name: 'Loja A', billing_email: 'fat@loja.pt', email: 'geral@loja.pt', manager_name: 'Ana Silva' },
    [{ numero: 'FT 2026/10', vencimento: '01/11/2026', dias_de_atraso: 40, em_divida_sem_iva: '75,00 €' }], '75,00 €')
  assert.equal(card.kind, 'cobranca'); assert.equal(card.para, 'fat@loja.pt'); assert.equal(card.assunto, 'Fatura FT 2026/10 em atraso')
  assert.match(card.texto, /^Bom dia Ana,/); assert.match(card.texto, /FT 2026\/10, vencida a 01\/11\/2026 \(40 dias\)/)
  assert.doesNotMatch(card.texto, /€/)
})

test('cards: preparar_recolha only prepares pending requests, most urgent first, and changes nothing', async () => {
  const pending = (id, date) => ({ id, created_at: '2026-12-01T10:00:00Z', details: { reference: `PR-${id}`, client_name: 'Loja', status: 'pending', pickup: { date, carrier: 'ctt_expresso', volumes: 2, city: 'Porto' } } })
  const db = fakeDb([pending('b', '2026-12-12'), pending('a', '2026-12-09'), { ...pending('c', '2026-12-08'), details: { ...pending('c').details, status: 'processing' } }])
  const cards = []
  const out = JSON.parse(await tools.runOpsTool(db, { tenant: T, user: 'u' }, 'preparar_recolha', {}, { billing: async () => ({}), clients: async () => [], now: new Date('2026-12-11T10:00:00Z'), onCard: c => cards.push(c) }))
  assert.equal(out.preparados, 2)
  assert.deepEqual(cards.map(c => [c.referencia, c.diaPassou]), [['PR-a', true], ['PR-b', false]])
  assert.ok(!db.calls.some(c => ['insert', 'update', 'upsert', 'delete'].includes(c[0])))
  assert.deepEqual(db.calls.find(c => c[0] === 'eq'), ['eq', 'tenant_id', T])
})

test('cards: preparar_incidencia refuses delivered shipments', async () => {
  const db = fakeDb([{ id: 's1', tracking_number: 'LTK1', status: 'entregue', client_id: null, updated_at: '2026-12-01T10:00:00Z' }])
  const cards = []
  const out = JSON.parse(await tools.runOpsTool(db, { tenant: T, user: 'u' }, 'preparar_incidencia', { guia: 'LTK1' }, { billing: async () => ({}), clients: async () => [], now: new Date('2026-12-11T10:00:00Z'), onCard: c => cards.push(c) }))
  assert.match(out.erro, /só envios ativos/); assert.equal(cards.length, 0)
})

const insights = load('lib/assistant/ops-insights.ts')
const ship = (o) => ({ id: Math.random().toString(36).slice(2), client_id: 'c1', status: 'entregue', carrier_code: 'ctt', sell_price: 5, buy_price: 3, recipient_zip4: '1000', ...o })
const ago = (n) => new Date(Date.parse('2026-12-11T12:00:00Z') - n * 86_400_000).toISOString()

test('health: stopped client with overdue invoice is red; steady client is green', () => {
  const rows = [
    ...[...Array(8)].map((_, i) => ship({ client_id: 'gone', created_at: ago(35 + i) })),
    ...[...Array(6)].map((_, i) => ship({ client_id: 'ok', created_at: ago(5 + i) })), ...[...Array(6)].map((_, i) => ship({ client_id: 'ok', created_at: ago(35 + i) })),
    ship({ client_id: 'draft', status: 'rascunho', created_at: ago(1) }),
  ]
  const overdue = new Map([['gone', { faturas: 1, cents: 5000, maxDias: 45 }]])
  const out = insights.clientHealth(rows, '2026-12-11', overdue, iso => iso.slice(0, 10))
  const by = Object.fromEntries(out.map(h => [h.id, h]))
  assert.equal(by.gone.light, 'vermelho'); assert.equal(by.gone.points, 5)
  assert.match(by.gone.reasons.join(' | '), /sem envios há 35 dias.*fatura em atraso/)
  assert.equal(by.ok.light, 'verde')
  assert.equal(by.draft, undefined)
})

test('margins: by carrier and zone, losses flagged, shipments without cost left out', () => {
  const rows = [
    ship({ carrier_code: 'ctt', sell_price: 10, buy_price: 6 }), ship({ carrier_code: 'correos', sell_price: 8, buy_price: 9, recipient_zip4: '9500' }),
    ship({ carrier_code: 'ctt', sell_price: 5, buy_price: 0 }), ship({ status: 'cancelado', sell_price: 99, buy_price: 1 }),
  ]
  const zone = r => Number(r.recipient_zip4) >= 9500 ? 'Açores' : 'Continente'
  const out = insights.carrierMargins(rows, zone)
  assert.deepEqual(out.por_transportadora.map(c => [c.nome, c.margem_sem_iva]), [['CTT Expresso', '4,00 €'], ['Correos Express', '-1,00 €']])
  assert.deepEqual(out.com_prejuizo.map(c => c.nome), ['Correos Express · Açores'])
  assert.equal(out.envios_sem_custo_registado, 1)
})

test('calendario: tenant-scoped RPC, consecutive daily rows joined, holidays only inside the period', async () => {
  const ev = (d, o = {}) => ({ id: d, start_date: d, end_date: d, title: 'FÉRIAS ANA', description: null, time: null, all_day: true, collab_id: null, creator_email: null, shipment_tracking_number: null, ...o })
  const rpcCalls = []
  const db = { ...fakeDb([]), rpc: async (name, params) => { rpcCalls.push([name, params]); return { data: [ev('2026-12-21'), ev('2026-12-22'), ev('2026-12-23'), ev('2026-12-22', { title: 'Reunião', all_day: false, time: '10:00:00' })], error: null } } }
  const out = JSON.parse(await tools.runOpsTool(db, { tenant: T, user: 'u' }, 'calendario', { de: '2026-12-20', ate: '2026-12-31' }, { billing: async () => ({}), clients: async () => [] }))
  assert.deepEqual(rpcCalls, [['calendar_read_groups', { p_tenant: T, p_start: '2026-12-20', p_end: '2026-12-31' }]])
  assert.deepEqual(out.eventos.map(e => [e.dia, e.titulo, e.hora]), [['21/12/2026 a 23/12/2026', 'FÉRIAS ANA', 'todo o dia'], ['terça-feira, 22/12/2026', 'Reunião', '10:00']])
  assert.deepEqual(out.feriados.map(f => f.nome), ['Natal'])
  assert.match(JSON.parse(await tools.runOpsTool(db, { tenant: T, user: 'u' }, 'calendario', { de: '2026-12-20', ate: '2026-01-01' }, { billing: async () => ({}), clients: async () => [] })).erro, /Período inválido/)
})

test('cost control: below cost, no cost, manual price and off-tariff are separated', () => {
  const insights = load('lib/assistant/ops-insights.ts')
  const r = (id, sell, buy, o = {}) => ({ id, client_id: 'c', status: 'entregue', carrier_code: 'ctt', sell_price: sell, buy_price: buy, created_at: '2026-12-01T10:00:00Z', recipient_zip4: '1000', ...o })
  const rows = [r('ok', 5, 3), r('loss', 3, 4.5), r('nocost', 5, 0), r('manual', 9, 3), r('off', 6, 3), r('old', 5, 3), r('draft', 1, 9, { status: 'rascunho' })]
  const tariff = new Map([['ok', { manual: false, expectedCents: 500 }], ['loss', { manual: false, expectedCents: 300 }], ['nocost', { manual: false, expectedCents: 500 }],
    ['manual', { manual: true, expectedCents: 500 }], ['off', { manual: false, expectedCents: 500 }], ['old', { manual: false, expectedCents: null }]])
  const k = insights.costControl(rows, tariff)
  assert.deepEqual(k.belowCost.map(b => [b.row.id, b.lossCents]), [['loss', 150]])
  assert.equal(k.lossCents, 150)
  assert.deepEqual(k.noCost.map(x => x.id), ['nocost'])
  assert.deepEqual(k.manual.map(x => x.id), ['manual'])
  assert.deepEqual(k.offTariff.map(o => [o.row.id, o.expectedCents]), [['off', 500]])
  assert.equal(k.noTariff, 1)
})

test('weekly summary: last week is Monday to Sunday, compared with the week before; settings default off', () => {
  assert.deepEqual(tools.opsRange('semana_passada', '2026-12-14'), { from: '2026-12-07', to: '2026-12-13', label: 'semana passada' })
  assert.deepEqual(tools.opsRange('semana_passada', '2026-12-13'), { from: '2026-11-30', to: '2026-12-06', label: 'semana passada' })
  assert.equal(settings.normalizeLinkoOpsSettings({}).dailySummary.weekly, false)
  assert.equal(settings.normalizeLinkoOpsSettings({ dailySummary: { weekly: true } }).dailySummary.weekly, true)
  const text = summary.opsWeeklySummaryText(
    { periodo: 'semana passada (07/12/2026 a 13/12/2026)', total: { faturado_sem_iva: '800,00 €', envios: 200, clientes_ativos: 15, margem_sem_iva: '200,00 €', margem_pct: '25 %' },
      periodo_anterior: { faturado_sem_iva: '700,00 €', envios: 180, variacao_faturado: '+14,3 %' }, mais_envios: [{ cliente: 'Loja A', envios: 90, faturado_sem_iva: '360,00 €' }], cairam: [{ cliente: 'Loja B', periodo_anterior: 20, envios: 5 }] },
    { por_transportadora: [{ nome: 'CTT Expresso', margem_sem_iva: '190,00 €', margem_pct: '26 %', envios: 195 }] },
    { totais: { vermelho: 1 }, vermelho: [{ cliente: 'Loja C', motivos: ['sem envios há 20 dias'] }] },
    { abaixo_do_custo: { total: 2, perda_sem_iva: '3,10 €' }, sem_custo_registado: { total: 4 }, preco_alterado_a_mao: { total: 1 }, fora_da_tabela: { total: 0 } })
  assert.match(text, /Faturado: 800,00 € sem IVA, 200 envios, 15 clientes \(semana anterior: 700,00 €, 180 envios, \+14,3 %\)/)
  assert.match(text, /Top 5 clientes: Loja A \(90 envios, 360,00 €\)/)
  assert.match(text, /Caíram: Loja B \(20 → 5\)/)
  assert.match(text, /No vermelho \(1\): Loja C: sem envios há 20 dias/)
  assert.match(text, /2 abaixo do custo \(perda 3,10 €\), 4 sem custo, 1 com preço alterado à mão, 0 fora da tabela/)
})
