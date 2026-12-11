const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { createLoader } = require('./helpers/load-typescript.cjs')

const T = '11111111-1111-4111-8111-111111111111'
const CLIENT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const OTHER_CLIENT = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const USER = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const CONV = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
const MSG = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'

const load = createLoader({ 'node:fs': fs, 'node:path': path })
const anthropic = load('lib/assistant/anthropic.ts')
const server = load('lib/assistant/server.ts')
const { loadLinkoKnowledge, LINKO_KNOWLEDGE_MAX_CHARS } = load('lib/assistant/knowledge.ts')
const { LINKO_PERSONA } = load('lib/assistant/persona.ts')
const config = load('lib/assistant/config.ts')

const ctx = (role = 'client', client_id = CLIENT) => ({ user: { id: USER }, role, tenant_id: T, client_id, colaborador_id: null, permissions: [] })

// Records every query; `answer(state)` decides what each one returns. No network, no database.
function database(answer) {
  const calls = []
  return {
    calls,
    from(table) {
      const state = { table, op: 'select', filters: [] }
      const q = {
        select(cols, opts) { if (state.op === 'select') { state.cols = cols; state.opts = opts } return q },
        insert(value) { state.op = 'insert'; state.value = value; return q },
        update(value) { state.op = 'update'; state.value = value; return q },
        delete() { state.op = 'delete'; return q }, lt(f, v) { state.filters.push(['lt', f, v]); return q },
        eq(f, v) { state.filters.push(['eq', f, v]); return q },
        gte(f, v) { state.filters.push(['gte', f, v]); return q },
        is(f, v) { state.filters.push(['is', f, v]); return q },
        order() { return q }, limit(n) { state.limit = n; return q }, range() { return q },
        maybeSingle() { state.single = true; return q }, single() { state.single = true; return q },
        then(resolve, reject) { calls.push(state); return Promise.resolve(answer(state)).then(resolve, reject) },
      }
      return q
    },
  }
}
const has = (state, op, field, value) => state.filters.some(([o, f, v]) => o === op && f === field && v === value)

test('request caches persona and knowledge together, and keeps turns valid', () => {
  const body = anthropic.buildLinkoRequest({
    model: 'claude-haiku-5-5', maxTokens: 700, persona: 'P', knowledge: 'K', clientName: 'Loja "X"\nY', now: new Date('2026-12-10T12:00:00Z'),
    history: [
      { role: 'assistant', content: 'stray greeting' },
      { role: 'user', content: 'a' }, { role: 'assistant', content: 'b' },
      { role: 'user', content: 'unanswered' },
    ],
    question: 'nova pergunta',
  })
  assert.equal(body.stream, true)
  assert.equal(body.system.length, 3)
  assert.equal(body.system[0].cache_control, undefined)
  assert.deepEqual(body.system[1].cache_control, { type: 'ephemeral', ttl: '1h' })
  assert.match(body.system[1].text, /K$/)
  assert.equal(body.system[2].cache_control, undefined)
  assert.doesNotMatch(body.system[2].text, /"X"|\n/)
  assert.deepEqual(body.messages.map(m => m.role), ['user', 'assistant', 'user'])
  assert.equal(body.messages.at(-1).content, 'nova pergunta')
})

function sse(events) {
  const text = events.map(e => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('')
  return new ReadableStream({ start(c) { const bytes = new TextEncoder().encode(text); for (let i = 0; i < bytes.length; i += 7) c.enqueue(bytes.slice(i, i + 7)); c.close() } })
}

test('stream yields text and usage from the Messages API events', async () => {
  let sent
  const fetchImpl = async (url, init) => {
    sent = { url, init }
    return new Response(sse([
      { type: 'message_start', message: { usage: { input_tokens: 40, cache_read_input_tokens: 3000, cache_creation_input_tokens: 0, output_tokens: 1 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Olá, ' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'sou o Linko.' } },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 9 } },
      { type: 'message_stop' },
    ]), { status: 200 })
  }
  let text = '', done
  for await (const event of anthropic.streamLinko('key', { a: 1 }, fetchImpl)) {
    if (event.type === 'text') text += event.text
    else done = event
  }
  assert.equal(sent.url, 'https://api.anthropic.com/v1/messages')
  assert.equal(sent.init.headers['x-api-key'], 'key')
  assert.equal(text, 'Olá, sou o Linko.')
  assert.deepEqual(done.usage, { inputTokens: 40, outputTokens: 9, cacheReadTokens: 3000, cacheWriteTokens: 0 })
  assert.equal(done.stopReason, 'end_turn')
})

test('an API refusal surfaces as an upstream error before any text', async () => {
  const fetchImpl = async () => new Response('{"type":"error","error":{"type":"overloaded_error"}}', { status: 529 })
  const events = anthropic.streamLinko('key', {}, fetchImpl)
  await assert.rejects(events.next(), error => error instanceof anthropic.LinkoUpstreamError && error.status === 529)
})

test('knowledge pack loads every topic except the README and stays small', () => {
  const knowledge = loadLinkoKnowledge(path.join(__dirname, '..', 'knowledge'))
  const files = fs.readdirSync(path.join(__dirname, '..', 'knowledge')).filter(f => f.endsWith('.md') && f !== 'README.md')
  assert.ok(files.length >= 5)
  for (const file of files) assert.match(knowledge, new RegExp(`nome="${file.replace('.', '\\.')}"`))
  assert.doesNotMatch(knowledge, /Este README não é enviado/)
  assert.ok(knowledge.length < LINKO_KNOWLEDGE_MAX_CHARS / 2, 'knowledge pack is getting large')
  assert.doesNotMatch(knowledge, /(sk-ant-|ck_[0-9a-f]{20}|cs_[0-9a-f]{20}|shpat_[0-9a-f]{10})/)
})

test('persona keeps the safety rules', () => {
  for (const rule of [/português de Portugal/, /Nunca inventes/, /palavras-passe/, /Falar com a equipa/, /assistente virtual \(IA\)/]) assert.match(LINKO_PERSONA, rule)
})

test('config falls back to safe defaults', () => {
  assert.equal(config.linkoModel({}), 'claude-haiku-5-5')
  assert.equal(config.linkoModel({ ASSISTANT_MODEL: ' claude-sonnet-5-5 ' }), 'claude-sonnet-5-5')
  assert.equal(config.linkoDailyLimit({}), 50)
  assert.equal(config.linkoDailyLimit({ ASSISTANT_DAILY_LIMIT: 'x' }), 50)
  assert.equal(config.linkoDailyLimit({ ASSISTANT_DAILY_LIMIT: '99999' }), 1000)
  assert.equal(config.linkoApiKey({ ANTHROPIC_API_KEY: '  ' }), null)
})

function turnDb({ asked = 0, conversation = null, history = [] } = {}) {
  return database(state => {
    if (state.table === 'clients') return { data: has(state, 'eq', 'id', CLIENT) ? { id: CLIENT } : null, error: null }
    if (state.table === 'assistant_messages' && state.opts?.head) return { count: asked, error: null }
    if (state.table === 'assistant_conversations' && state.op === 'select') return { data: conversation, error: null }
    if (state.table === 'assistant_conversations' && state.op === 'insert') return { data: { id: CONV }, error: null }
    if (state.table === 'assistant_messages' && state.op === 'select') return { data: history, error: null }
    return { data: null, error: null }
  })
}

test('a new question opens a conversation and is stored for this user and client', async () => {
  const db = turnDb()
  const turn = await server.startLinkoTurn(db, ctx(), { clientId: CLIENT, message: '  Como crio um envio?  ' }, 50)
  assert.equal(turn.conversationId, CONV)
  assert.equal(turn.question, 'Como crio um envio?')
  assert.deepEqual(turn.history, [])
  const count = db.calls.find(c => c.opts?.head)
  assert.ok(has(count, 'eq', 'user_id', USER) && has(count, 'eq', 'role', 'user') && count.filters.some(f => f[0] === 'gte'))
  const stored = db.calls.find(c => c.table === 'assistant_messages' && c.op === 'insert')
  assert.deepEqual(stored.value, { tenant_id: T, conversation_id: CONV, client_id: CLIENT, user_id: USER, role: 'user', body: 'Como crio um envio?' })
})

test('history is read only from the user\'s own conversation, oldest first', async () => {
  const db = turnDb({ conversation: { id: CONV }, history: [{ role: 'assistant', body: 'b' }, { role: 'user', body: 'a' }] })
  const turn = await server.startLinkoTurn(db, ctx(), { clientId: CLIENT, conversationId: CONV, message: 'e agora?' }, 50)
  assert.deepEqual(turn.history, [{ role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }])
  const lookup = db.calls.find(c => c.table === 'assistant_conversations' && c.op === 'select')
  assert.ok(has(lookup, 'eq', 'user_id', USER) && has(lookup, 'eq', 'client_id', CLIENT) && has(lookup, 'eq', 'tenant_id', T))
  assert.equal(db.calls.find(c => c.table === 'assistant_messages' && c.op === 'select' && !c.opts?.head).limit, 10)
})

test('someone else\'s conversation id starts a new conversation instead', async () => {
  const db = turnDb({ conversation: null })
  const turn = await server.startLinkoTurn(db, ctx(), { clientId: CLIENT, conversationId: CONV, message: 'olá' }, 50)
  assert.ok(db.calls.some(c => c.table === 'assistant_conversations' && c.op === 'insert'))
  assert.deepEqual(turn.history, [])
})

test('daily limit, access and input are enforced before anything is stored', async () => {
  await assert.rejects(server.startLinkoTurn(turnDb({ asked: 50 }), ctx(), { clientId: CLIENT, message: 'olá' }, 50), e => e.status === 429)
  await assert.rejects(server.startLinkoTurn(turnDb(), ctx('client', OTHER_CLIENT), { clientId: CLIENT, message: 'olá' }, 50), e => e.status === 403)
  await assert.rejects(server.startLinkoTurn(turnDb(), null, { clientId: CLIENT, message: 'olá' }, 50), e => e.status === 401)
  await assert.rejects(server.startLinkoTurn(turnDb(), ctx(), { clientId: CLIENT, message: '   ' }, 50), e => e.status === 400)
  await assert.rejects(server.startLinkoTurn(turnDb(), ctx(), { clientId: CLIENT, message: 'x'.repeat(1501) }, 50), e => e.status === 400)
  for (const db of [turnDb({ asked: 50 }), turnDb()]) {
    await server.startLinkoTurn(db, ctx('client', OTHER_CLIENT), { clientId: CLIENT, message: 'olá' }, 50).catch(() => {})
    assert.ok(!db.calls.some(c => c.op === 'insert'))
  }
})

test('answers are saved with token usage; ratings only touch the user\'s own answers', async () => {
  const db = database(() => ({ data: null, error: null }))
  const turn = { scope: { tenant: T, client: CLIENT, user: USER }, conversationId: CONV, history: [], question: 'q' }
  await server.finishLinkoTurn(db, turn, MSG, ' Resposta ', { inputTokens: 1, outputTokens: 2, cacheReadTokens: 3, cacheWriteTokens: 4 }, 'claude-haiku-5-5')
  const saved = db.calls.find(c => c.op === 'insert').value
  assert.equal(saved.id, MSG); assert.equal(saved.role, 'assistant'); assert.equal(saved.body, 'Resposta'); assert.equal(saved.cache_read_tokens, 3)

  const rated = database(() => ({ data: null, error: null }))
  await server.updateLinkoFeedback(rated, ctx(), { messageId: MSG, rating: -1 })
  const update = rated.calls[0]
  assert.deepEqual(update.value, { rating: -1 })
  assert.ok(has(update, 'eq', 'user_id', USER) && has(update, 'eq', 'role', 'assistant') && has(update, 'eq', 'tenant_id', T))
  await assert.rejects(server.updateLinkoFeedback(rated, ctx(), { messageId: MSG, rating: 5 }), e => e.status === 400)
  await assert.rejects(server.updateLinkoFeedback(rated, null, { messageId: MSG, rating: 1 }), e => e.status === 401)
})

test('migration keeps the Linko tables away from browser roles', () => {
  const sql = fs.readFileSync(path.join(__dirname, '..', 'supabase/migrations/20261210120000_linko_assistant.sql'), 'utf8')
  for (const table of ['assistant_conversations', 'assistant_messages']) {
    assert.match(sql, new RegExp(`ALTER TABLE public\\.${table} ENABLE ROW LEVEL SECURITY`))
    assert.match(sql, new RegExp(`REVOKE ALL ON public\\.${table} FROM PUBLIC, anon, authenticated`))
  }
})

test('the route checks origin, sign-in and the API key, and never sends the key to the browser', () => {
  const route = fs.readFileSync(path.join(__dirname, '..', 'app/api/assistente/route.ts'), 'utf8')
  assert.match(route, /request\.headers\.get\("origin"\) !== new URL\(request\.url\)\.origin/)
  assert.match(route, /getAuthContext\(\)/)
  assert.match(route, /linkoApiKey\(\)/)
  const widget = fs.readFileSync(path.join(__dirname, '..', 'app/app/components/LinkoAssistant.tsx'), 'utf8')
  assert.doesNotMatch(widget, /ANTHROPIC|dangerouslySetInnerHTML/)
})

const tools = createLoader({ 'server-only': {}, 'node:crypto': require('node:crypto'), 'node:fs': fs, 'node:path': path, zod: require('zod') })('lib/assistant/tools.ts')
const SHIP = { id: 's1', tracking_number: 'LTK1234567', carrier_tracking_number: 'DA123456789PT', status: 'em_transito', ops_substatus: null, recipient_name: 'Maria Silva',
  recipient_zip4: '4800', recipient_zip3: '019', service_type: 'Linke Expresso', carrier_code: 'ctt', created_at: '2026-12-09T10:00:00Z', updated_at: '2026-12-10T09:00:00Z', buy_price: 2.1, sell_price: 4.5 }

test('Linko tools only ever read the authorized client and never return prices', async () => {
  const db = database(state => state.table === 'tracking_events' ? { data: [{ description: 'Em trânsito (Centro Operacional)', timestamp: '2026-12-10T09:00:00Z' }] }
    : has(state, 'eq', 'client_id', CLIENT) && (has(state, 'eq', 'carrier_tracking_number', 'DA123456789PT') || state.limit === 100) ? { data: state.limit === 100 ? [SHIP] : SHIP } : { data: null })
  const found = JSON.parse(await tools.runLinkoTool(db, { tenant: T, client: CLIENT }, 'consultar_envio', { codigo: ' da123456789pt ' }))
  assert.equal(found.encontrado, true); assert.equal(found.estado, 'Em Trânsito'); assert.equal(found.eventos.length, 1)
  assert.doesNotMatch(JSON.stringify(found), /2\.1|4\.5|price/)
  const shipmentQueries = db.calls.filter(c => c.table === 'shipments')
  assert.ok(shipmentQueries.every(c => has(c, 'eq', 'client_id', CLIENT) && has(c, 'eq', 'tenant_id', T)))
  // Another client asking for the same code gets nothing.
  const other = JSON.parse(await tools.runLinkoTool(db, { tenant: T, client: OTHER_CLIENT }, 'consultar_envio', { codigo: 'DA123456789PT' }))
  assert.equal(other.encontrado, false)
  const list = JSON.parse(await tools.runLinkoTool(db, { tenant: T, client: CLIENT }, 'listar_envios', { destinatario: 'maria', estado: 'Em Trânsito' }))
  assert.equal(list.envios.length, 1); assert.equal(list.envios[0].guia, 'LTK1234567')
  assert.match(await tools.runLinkoTool(db, { tenant: T, client: CLIENT }, 'consultar_envio', { codigo: "x' or 1=1" }), /Código inválido/)
})

test('invoice and pickup tools only read the authorized client', async () => {
  const mine = { id: 'st1', client_id: CLIENT, statement_number: 'EXT-1', moloni_document_number: 'FT 2026/9', total_value: 50, created_at: '2026-12-01T10:00:00Z', due_date: '2026-12-31' }
  const theirs = { ...mine, id: 'st2', client_id: OTHER_CLIENT, statement_number: 'EXT-2', total_value: 999 }
  const pickup = { id: 'p1', reference: 'REC-1', client_id: CLIENT, status: 'completed', pickup: { date: '2026-12-11', period: '09:00-13:00' }, carrier_name: 'CTT Expresso', carrier_reference: 'R123', created_at: '2026-12-10T08:00:00Z' }
  const db = database(state => state.table !== 'audit_log' ? { data: [] }
    : has(state, 'eq', 'action', 'billing_statement') ? { data: [{ id: 'a1', details: mine }, { id: 'a2', details: theirs }] }
    : has(state, 'eq', 'action', 'client_pickup_request') ? { data: [{ details: pickup }, { details: { ...pickup, client_id: OTHER_CLIENT, reference: 'REC-X' } }] }
    : { data: [] })
  const invoices = JSON.parse(await tools.runLinkoTool(db, { tenant: T, client: CLIENT }, 'consultar_faturas', {}))
  assert.deepEqual(invoices.faturas.map(f => f.numero), ['EXT-1'])
  assert.equal(invoices.total_em_divida_sem_iva, '50,00 €')
  const pickups = JSON.parse(await tools.runLinkoTool(db, { tenant: T, client: CLIENT }, 'consultar_recolhas', {}))
  assert.deepEqual(pickups.recolhas.map(r => r.pedido), ['REC-1'])
  assert.equal(pickups.recolhas[0].estado, 'Confirmada na transportadora')
  for (const call of db.calls.filter(c => c.table === 'audit_log')) {
    assert.ok(has(call, 'eq', 'tenant_id', T)); assert.ok(has(call, 'eq', 'details->>client_id', CLIENT))
  }
})

test('Linko drafts never invent data and only become a card when complete', async () => {
  const db = database(() => ({ data: null }))
  const ask = JSON.parse(await tools.runLinkoTool(db, { tenant: T, client: CLIENT }, 'preparar_envio', { nome: 'João Silva', peso_kg: 2 }))
  assert.equal(ask.cartao_mostrado, false)
  assert.ok(ask.faltam.some(f => /código postal/.test(f)) && ask.faltam.includes('morada') && ask.faltam.some(f => /telefone/.test(f)))
  let card = null
  const ok = JSON.parse(await tools.runLinkoTool(db, { tenant: T, client: CLIENT }, 'preparar_envio',
    { nome: 'João Silva', morada: 'Rua X 10', codigo_postal: '4000 123', localidade: 'Porto', telefone: '912345678', peso_kg: '2,5', cobranca_eur: 35 }, c => { card = c }))
  assert.equal(ok.cartao_mostrado, true)
  assert.equal(card.kind, 'envio'); assert.equal(card.draft.recipientPostal, '4000-123'); assert.equal(card.draft.weightKg, 2.5); assert.equal(card.draft.codValue, 35)
  assert.equal(db.calls.length, 0) // drafting reads and writes nothing
  // Islands are priced by real measurements: never assumed.
  const island = tools.linkoDraft('simular_preco', { codigo_postal: '9000-100', peso_kg: 5 })
  assert.equal(island.card, undefined); assert.ok(island.missing.some(f => /medidas/.test(f)))
  assert.equal(tools.linkoDraft('simular_preco', { codigo_postal: '9000-100', peso_kg: 5, comprimento_cm: 30, largura_cm: 20, altura_cm: 10 }).card.kind, 'preco')
})

test('Linko pickup drafts read the day, never go to the past and need the weights', async () => {
  const today = '2026-12-11'
  assert.equal(tools.pickupDay('hoje', today), today); assert.equal(tools.pickupDay('amanhã', today), '2026-12-12')
  assert.equal(tools.pickupDay('15/12', today), '2026-12-15'); assert.equal(tools.pickupDay('05/01', today), '2027-01-05'); assert.equal(tools.pickupDay('sexta', today), '')
  assert.ok(tools.linkoPickup({ dia: '2026-12-10', peso_kg: 3 }, today).missing.some(f => /a partir de hoje/.test(f)))
  assert.ok(tools.linkoPickup({ dia: '31/02', peso_kg: 3 }, today).missing.includes('dia da recolha'))
  assert.ok(tools.linkoPickup({ dia: 'amanhã' }, today).missing.some(f => /peso total/.test(f)))
  assert.ok(tools.linkoPickup({ dia: 'amanhã', volumes: 3, peso_kg: 10 }, today).missing.some(f => /mais pesado/.test(f)))
  // 12/12 is a Saturday and 25/12 Christmas: Linko asks for a working day and names the next one.
  assert.ok(tools.linkoPickup({ dia: 'amanhã', peso_kg: 3 }, today).missing.some(f => /sábado/.test(f) && /2026-12-14/.test(f)))
  assert.ok(tools.linkoPickup({ dia: '25/12', peso_kg: 3 }, today).missing.some(f => /Natal é feriado/.test(f) && /2026-12-28/.test(f)))
  const ok = tools.linkoPickup({ dia: '15/12', volumes: 3, peso_kg: 10, peso_maior_kg: 5, transportadora: 'Correos', observacoes: 'x'.repeat(80) }, today).card
  assert.equal(ok.kind, 'recolha'); assert.equal(ok.pickup.carrier, 'correos_express'); assert.equal(ok.pickup.notes.length, 50)
  assert.equal(tools.linkoPickup({ dia: 'hoje', peso_kg: 2 }, today).card.pickup.heaviestWeightKg, 2) // one volume: same weight, as the form requires
  const db = database(() => ({ data: null }))
  let card = null
  const shown = JSON.parse(await tools.runLinkoTool(db, { tenant: T, client: CLIENT }, 'preparar_recolha', { dia: 'hoje', peso_kg: 2 }, c => { card = c }))
  assert.equal(shown.cartao_mostrado, true); assert.equal(card.kind, 'recolha'); assert.equal(db.calls.length, 0) // drafting reads and writes nothing
})

test('Linko international quotes only open the prefilled form, never for PT/ES', () => {
  assert.ok(tools.linkoQuote({ pais: 'PT', peso_kg: 2 }).missing[0].includes('simular_preco'))
  assert.ok(tools.linkoQuote({ pais: 'Estados Unidos', peso_kg: 2 }).missing.includes('país de destino'))
  assert.ok(tools.linkoQuote({ pais: 'us' }).missing.includes('peso em kg'))
  const card = tools.linkoQuote({ pais: 'us', peso_kg: '3,5', volumes: 2, comprimento_cm: 40, largura_cm: 30, altura_cm: 20 }).card
  assert.equal(card.kind, 'internacional'); assert.equal(card.quote.country, 'US'); assert.equal(card.quote.weightKg, 3.5)
  const prefill = createLoader({})('lib/ecommerce/order-shipment-prefill.ts').quotationPrefillFromParams
  const params = new URLSearchParams('dest_country=us&dest_weight=3.5&dest_volumes=2&dest_length=40&dest_width=999')
  assert.deepEqual(prefill(params), { recipientCountry: 'US', weightKg: 3.5, volumesCount: 2, lengthCm: 40, widthCm: 300 })
  assert.equal(prefill(new URLSearchParams('dest_country=ES')), undefined) // Spain is not international
})

test('Linko prepares EU shipments with the client table and sends customs destinations to the quotation', () => {
  const fr = tools.linkoDraft('simular_preco', { pais: 'fr', codigo_postal: '75001', peso_kg: 2, comprimento_cm: 30, largura_cm: 20, altura_cm: 10 })
  assert.equal(fr.card.kind, 'preco'); assert.equal(fr.card.draft.recipientCountry, 'FR')
  assert.ok(tools.linkoDraft('simular_preco', { pais: 'FR', codigo_postal: '75001', peso_kg: 2 }).missing.some(f => /medidas/.test(f)))
  assert.ok(tools.linkoDraft('simular_preco', { pais: 'FR', codigo_postal: '7', peso_kg: 2 }).missing.some(f => /código postal/.test(f)))
  for (const country of ['CH', 'NO', 'UK', 'US']) assert.match(tools.linkoDraft('preparar_envio', { pais: country, codigo_postal: '8001', peso_kg: 2 }).missing[0], /preparar_cotacao_internacional/)
  assert.match(tools.linkoDraft('simular_preco', { pais: 'ES', codigo_postal: '35001', peso_kg: 2 }).missing[0], /alfândega/) // Canaries
  assert.equal(tools.linkoDraft('simular_preco', { codigo_postal: '4000-123', peso_kg: 2 }).card.draft.recipientCountry, 'PT') // PT by default
})

test('the route strips the card separator from model text and the widget only emits after a checked confirmation', () => {
  const route = fs.readFileSync(path.join(__dirname, '..', 'app/api/assistente/route.ts'), 'utf8')
  assert.match(route, /replaceAll\(LINKO_CARD_SEPARATOR, ""\)/)
  const card = fs.readFileSync(path.join(__dirname, '..', 'app/app/components/LinkoShipmentCard.tsx'), 'utf8')
  assert.match(card, /if \(!checked \|\| busy \|\| done \|\| !services\) return/)
  assert.match(card, /submitShipmentFormAction\(/)
  assert.match(card, /draft\.codValue > 0 && !cod/)
})

const settingsLib = createLoader({ 'server-only': {}, 'node:crypto': require('node:crypto') })('lib/assistant/settings.ts')

test('Linko settings: safe defaults, validation, access modes and tool switches', () => {
  const d = settingsLib.normalizeLinkoSettings(undefined, {})
  assert.equal(d.enabled, true); assert.equal(d.model, 'claude-haiku-5-5'); assert.equal(d.dailyLimit, 50); assert.equal(d.access.mode, 'all')
  const s = settingsLib.normalizeLinkoSettings({ model: 'gpt-x', dailyLimit: 5000, monthlyBudgetUsd: '-3', capabilities: { criar_envio: false },
    access: { mode: 'only', clientIds: [CLIENT, 'nope', CLIENT] }, clientLimits: { [CLIENT]: 200, bad: 3 }, credit: { balanceUsd: 20, setAt: 'x' } }, {})
  assert.equal(s.model, 'claude-haiku-5-5'); assert.equal(s.dailyLimit, 50); assert.equal(s.monthlyBudgetUsd, null); assert.equal(s.credit, null)
  assert.deepEqual(s.access.clientIds, [CLIENT]); assert.deepEqual(s.clientLimits, { [CLIENT]: 200 })
  assert.equal(settingsLib.linkoClientAllowed(s, CLIENT), true); assert.equal(settingsLib.linkoClientAllowed(s, OTHER_CLIENT), false)
  assert.equal(settingsLib.linkoClientAllowed({ ...s, access: { mode: 'except', clientIds: [CLIENT] } }, CLIENT), false)
  assert.equal(settingsLib.linkoClientAllowed({ ...s, enabled: false, access: { mode: 'all', clientIds: [] } }, CLIENT), false)
  assert.equal(settingsLib.linkoToolAllowed(s, 'preparar_envio'), false); assert.equal(settingsLib.linkoToolAllowed(s, 'consultar_envio'), true)
  assert.equal(settingsLib.linkoToolAllowed(s, 'unknown_tool'), false)
})

test('Linko cost per answer and the Lisbon month start', () => {
  const cost = settingsLib.linkoCostUsd({ model: 'claude-haiku-5-5', input_tokens: 1_000_000, output_tokens: 1_000_000, cache_read_tokens: 1_000_000, cache_write_tokens: 1_000_000 })
  assert.ok(Math.abs(cost - 0.81) < 1e-9)
  // Unknown models are priced as the dearest, so the budget is never under-counted.
  assert.ok(settingsLib.linkoCostUsd({ model: 'mystery', input_tokens: 1_000_000 }) >= 2)
  assert.equal(settingsLib.linkoMonthStart(new Date('2026-12-10T12:00:00Z')), '2026-12-01T00:00:00.000Z')
  assert.equal(settingsLib.linkoMonthStart(new Date('2026-07-15T12:00:00Z')), '2026-06-30T23:00:00.000Z')
})

test('the route applies Linko settings before storing the question, and admins only edit them', () => {
  const route = fs.readFileSync(path.join(__dirname, '..', 'app/api/assistente/route.ts'), 'utf8')
  assert.match(route, /startLinkoTurn\(db, ctx, body, async scope => \{\s+const blocked = await linkoBlockedReason/)
  assert.match(route, /LINKO_TOOLS\.filter\(tool => linkoToolAllowed\(settings, tool\.name\)\)/)
  const actions = fs.readFileSync(path.join(__dirname, '..', 'app/actions/linko-settings.ts'), 'utf8')
  assert.equal((actions.match(/export async function/g) || []).length, (actions.match(/await requireAdmin\(\)/g) || []).length)
})

test('retention deletes only Linko data older than 12 months, messages before conversations', async () => {
  const db = database(state => ({ data: null, count: state.table === 'assistant_messages' ? 7 : 2 }))
  const result = await server.purgeOldLinkoConversations(db, new Date('2026-12-10T04:45:00Z'))
  assert.deepEqual(result, { cutoff: '2025-12-10T04:45:00.000Z', messages: 7, conversations: 2 })
  assert.deepEqual(db.calls.map(c => [c.table, c.op]), [['assistant_messages', 'delete'], ['assistant_conversations', 'delete']])
  assert.ok(has(db.calls[0], 'lt', 'created_at', result.cutoff) && has(db.calls[1], 'lt', 'updated_at', result.cutoff))
  const vercel = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'vercel.json'), 'utf8'))
  assert.ok(vercel.crons.some(c => c.path === '/api/cron/linko-retention'))
})

test('runLinko answers tool calls and continues, then streams the final text', async () => {
  const sse = events => ({ ok: true, body: new ReadableStream({ start(c) { for (const e of events) c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(e)}\n\n`)); c.close() } }) })
  const bodies = []
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body); bodies.push(body)
    return bodies.length === 1 ? sse([
      { type: 'message_start', message: { usage: { input_tokens: 10 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'tu1', name: 'consultar_envio' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"codigo":"LTK' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '1234567"}' } },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 5 } },
    ]) : sse([
      { type: 'message_start', message: { usage: { input_tokens: 20 } } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Está em trânsito.' } },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 7 } },
    ])
  }
  const calls = []
  const out = []
  for await (const e of anthropic.runLinko('k', { messages: [{ role: 'user', content: 'onde está?' }], tools: [{}] }, async (n, i) => { calls.push([n, i]); return '{"estado":"Em Trânsito"}' }, fetchImpl)) out.push(e)
  assert.deepEqual(calls, [['consultar_envio', { codigo: 'LTK1234567' }]])
  assert.equal(out.filter(e => e.type === 'text').map(e => e.text).join(''), 'Está em trânsito.')
  assert.equal(out.at(-1).usage.inputTokens, 30)
  assert.deepEqual(bodies[1].messages.at(-1).content, [{ type: 'tool_result', tool_use_id: 'tu1', content: '{"estado":"Em Trânsito"}' }])
})

test('Linko reads entrada_rede and recolhido as Em Trânsito, like the portal, and keeps PUDO', async () => {
  for (const [status, sub, label] of [['entrada_rede', 'emf', 'Em Trânsito'], ['recolhido', null, 'Em Trânsito'], ['entrada_rede', 'emw', 'PUDO'], ['pendente', null, 'Aguarda Entrada']]) {
    const db = database(state => state.table === 'tracking_events' ? { data: [] } : { data: { ...SHIP, status, ops_substatus: sub } })
    assert.equal(JSON.parse(await tools.runLinkoTool(db, { tenant: T, client: CLIENT }, 'consultar_envio', { codigo: 'LTK1234567' })).estado, label, status)
  }
})

test('Linko cancellation only shows a card for the client\'s own open shipment and writes nothing', async () => {
  const ship = status => database(state => has(state, 'eq', 'client_id', CLIENT) && has(state, 'eq', 'tracking_number', 'LTK1234567') ? { data: { ...SHIP, status } } : { data: null })
  let card = null
  const db = ship('em_transito')
  const shown = JSON.parse(await tools.runLinkoTool(db, { tenant: T, client: CLIENT }, 'pedir_anulacao', { codigo: 'ltk1234567', motivo: 'Cliente desistiu' }, c => { card = c }))
  assert.equal(shown.cartao_mostrado, true); assert.equal(card.kind, 'anulacao')
  assert.deepEqual(card.cancel, { guia: 'LTK1234567', codigoTransportadora: 'DA123456789PT', destinatario: 'Maria Silva', estado: 'Em Trânsito', motivo: 'Cliente desistiu' })
  assert.ok(db.calls.every(c => c.op === 'select' && has(c, 'eq', 'client_id', CLIENT)))
  card = null
  const delivered = JSON.parse(await tools.runLinkoTool(ship('entregue'), { tenant: T, client: CLIENT }, 'pedir_anulacao', { codigo: 'LTK1234567' }, c => { card = c }))
  assert.equal(delivered.cartao_mostrado, false); assert.equal(card, null)
  const foreign = JSON.parse(await tools.runLinkoTool(ship('em_transito'), { tenant: T, client: OTHER_CLIENT }, 'pedir_anulacao', { codigo: 'LTK1234567' }, c => { card = c }))
  assert.equal(foreign.encontrado, false); assert.equal(card, null)
  assert.equal(JSON.parse(await tools.runLinkoTool(db, { tenant: T, client: CLIENT }, 'pedir_anulacao', { codigo: "x' or 1=1" })).cartao_mostrado, false)
})
