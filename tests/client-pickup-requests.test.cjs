const test = require('node:test')
const assert = require('node:assert/strict')
const { createLoader } = require('./helpers/load-typescript.cjs')
const { fakeSupabase } = require('./helpers/fake-supabase.cjs')
const T = '11111111-1111-1111-1111-111111111111', A = '22222222-2222-2222-2222-222222222222', B = '33333333-3333-3333-3333-333333333333'
const ID = '44444444-4444-4444-4444-444444444444', OTHER = '55555555-5555-5555-5555-555555555555'
const { nextPickupDay, pickupDayClosed } = createLoader({ zod: require('zod') })('lib/client-pickup-requests.ts')
// A working day: weekends and national holidays are refused.
const pickupDate = nextPickupDay(new Date(Date.now() + 2 * 86400000).toISOString().slice(0,10))
const input = () => ({ date: pickupDate, period: '09:00-19:00', carrier: 'ctt_expresso',
  volumes: 1, weightKg: 3, heaviestWeightKg: 3, name: 'Armazém A', address: 'Rua A 1', city: 'Porto', postal: '4000-001', contact: 'Ana', phone: '912345678', email: '', notes: 'Campainha do armazém' })
function harness(options = {}) {
  let role = options.role || 'client', allow = true
  const tables = { audit_log: [], recolhas: [], clients: [{ id: A, tenant_id: T }] }, db = fakeSupabase(tables, options.failure, { persistInserts: true }), calls = [], emails = [], staffEmails = [], cancelEmails = []
  const ctx = () => ({ role, tenant_id: T, client_id: role === 'client' ? A : null, user: { id: 'trusted-actor' } })
  const auth = { requireUser: async permission => { if (!allow) throw Error('Forbidden'); assert.equal(permission, 'Pedidos de Recolha & Distribuição'); return ctx() },
    requireEmployee: async permission => { if (!allow || role === 'client') throw Error('Forbidden'); assert.equal(permission, 'Pedidos de Recolha & Distribuição'); return ctx() } }
  const load = createLoader({ zod: require('zod'), '@/lib/auth/context': auth, '@/lib/supabase/server': { createAdminClient: () => db.client },
    './clientes': { getClientesAction: async id => id === A ? [{ id: A, short_name: 'Loja A', is_active: options.active !== false }] : [] },
    '@/lib/client-portal/suspension': { readPortalAccess: async () => ({ suspended: !!options.suspended, blocked: !!options.blocked }) },
    '@/lib/email/pickup-confirmation': { notifyPickupConfirmation: async (db, tenant, request) => { if (request.status !== 'completed') throw Error('Ainda não confirmado'); assert.equal(tables.audit_log.find(row => row.id === request.id).details.status, 'completed'); emails.push(request.id); if (options.emailFailure) throw Error('Fixture email unavailable'); return { skipped: false } },
      notifyPickupCancellation: async (db, tenant, request) => { assert.equal(request.status, 'cancelled'); assert.equal(tables.audit_log.find(row => row.id === request.id).details.status, 'cancelled'); cancelEmails.push(request); if (options.cancelEmailFailure && !options.cancelEmailFailure.recovered) throw Error('Resend unavailable') } },
    // Team alert for a new request: recorded, never sent.
    '@/lib/email/resend': { sendEmail: async message => { staffEmails.push(message); if (options.staffEmailFailure) throw Error('Resend unavailable'); return { success: true } } },
    './ctt': { scheduleCttPickupAction: async booking => { calls.push(booking); if (options.throwCarrier) throw Error('Timeout'); return options.carrierResult || { success: true, pickupNumber: '1519176/26', carrier_name: 'CTT Expresso', carrier_code: 'ctt_expresso' } } },
  })
  return { cancelEmails, api: load('app/actions/client-pickup-requests.ts'), agenda: load('app/actions/client-pickup-locations.ts'), tables, db, calls, emails, staffEmails, staff: () => { role = 'employee' }, deny: () => { allow = false },
    request: (values = input(), id = ID, client = B) => load('app/actions/client-pickup-requests.ts').requestClientPickupAction(values, id, client) }
}

const pickupSite = { label: 'Armazém do Porto', name: 'Loja A', address: 'Rua A 1', city: 'Porto',
  postal: '4000-001', contact: 'Ana', phone: '912345678', email: '' }

test('the pickup agenda saves multiple locations per store and requests keep the original address after an edit or removal', async () => {
  const h = harness()
  const { listClientPickupLocationsAction: list, saveClientPickupLocationAction: save, deleteClientPickupLocationAction: remove } = h.agenda
  const otherSite = { ...pickupSite, label: 'Armazém de Lisboa', address: 'Rua B 2', city: 'Lisboa', postal: '1100-001' }
  const results = await Promise.all([save(pickupSite, ID, 'create', B), save(pickupSite, ID, 'create', B), save(otherSite, OTHER, 'create', B)])
  assert.ok(results.every(result => result.success))
  assert.deepEqual((await list(B)).locations.map(row => row.label).sort(), ['Armazém de Lisboa', 'Armazém do Porto'])
  assert.ok(h.tables.audit_log.every(row => row.details.client_id === A && row.tenant_id === T))

  const { label, ...pickupAddress } = otherSite
  const requestId = '66666666-6666-6666-6666-666666666666'
  assert.equal((await h.request({ ...input(), ...pickupAddress }, requestId)).success, true)
  assert.equal((await save({ ...otherSite, address: 'Rua Nova' }, OTHER, 'edit')).location.address, 'Rua Nova')
  assert.equal((await remove(OTHER)).success, true)
  assert.equal((await remove(OTHER)).success, true)
  assert.equal((await list()).locations.length, 1)
  assert.equal((await h.api.listClientPickupRequestsAction()).requests[0].pickup.address, 'Rua B 2')
})

test('agenda reads and writes stay within the client and tenant, and invalid or suspended writes are rejected', async () => {
  const h = harness()
  const { listClientPickupLocationsAction: list, saveClientPickupLocationAction: save, deleteClientPickupLocationAction: remove } = h.agenda
  h.tables.audit_log.push({ id: ID, tenant_id: T, action: 'client_pickup_location', details: { client_id: B, location: pickupSite } },
    { id: OTHER, tenant_id: 'foreign-tenant', action: 'client_pickup_location', details: { client_id: A, location: pickupSite } })
  assert.deepEqual((await list(B)).locations, [])
  for (const id of [ID, OTHER]) {
    assert.equal((await save(pickupSite, id, 'edit', B)).success, false)
    assert.equal((await save(pickupSite, id, 'create', B)).success, false)
    await remove(id, B)
  }
  assert.equal(h.tables.audit_log.length, 2)
  assert.equal((await save({ ...pickupSite, postal: 'invalido' }, crypto.randomUUID(), 'create')).success, false)
  h.staff()
  assert.equal((await save(pickupSite, crypto.randomUUID(), 'create', B)).success, false)
  h.deny()
  await assert.rejects(list(A), /Forbidden/)
  for (const status of [{ suspended: true }, { blocked: true }, { active: false }]) {
    const inactive = harness(status)
    assert.equal((await inactive.agenda.saveClientPickupLocationAction(pickupSite, ID, 'create')).success, false)
    assert.equal(inactive.tables.audit_log.length, 0)
  }
})

test('one default pickup location persists per store and falls back to the principal address when removed', async () => {
  const h = harness()
  const { listClientPickupLocationsAction: list, saveClientPickupLocationAction: save,
    deleteClientPickupLocationAction: remove, setDefaultClientPickupLocationAction: setDefault } = h.agenda
  await save(pickupSite, ID, 'create')
  await save({ ...pickupSite, label: 'Armazém Sul' }, OTHER, 'create')
  assert.equal((await list()).defaultLocationId, null)
  const initialChanges = await Promise.all([setDefault(ID), setDefault(OTHER)])
  assert.ok(initialChanges.every(result => result.success))
  assert.equal(h.tables.audit_log.filter(row => row.action === 'client_pickup_location_default').length, 1)

  assert.equal((await setDefault(ID, B)).defaultLocationId, ID)
  assert.equal((await list(B)).defaultLocationId, ID)
  h.staff()
  assert.equal((await list(B)).defaultLocationId, null)
  assert.equal((await setDefault(ID, B)).success, false)
  assert.equal((await setDefault(null, A)).success, true)
  assert.equal((await list(A)).defaultLocationId, null)

  assert.equal((await setDefault(OTHER, A)).success, true)
  await remove(OTHER, A)
  assert.equal((await list(A)).defaultLocationId, null)
  assert.equal((await setDefault(OTHER, A)).success, false)
  await save(pickupSite, OTHER, 'create', A)
  h.tables.audit_log.find(row => row.id === OTHER).created_at = '2099-12-01T12:00:00Z'
  assert.equal((await list(A)).defaultLocationId, null)
})

test('client creates a real pending Ops request scoped to the session, without carrier, shipment or wallet calls', async () => {
  const h = harness(), result = await h.request()
  assert.equal(result.success, true); assert.equal(result.request.status, 'pending'); assert.equal(result.request.client_id, A)
  assert.equal(h.calls.length, 0); assert.equal(h.db.writes.length, 1)
  assert.equal(h.emails.length, 0)
  const row = h.tables.audit_log[0]
  assert.equal(row.tenant_id, T); assert.equal(row.action, 'client_pickup_request'); assert.equal(row.details.created_by, 'trusted-actor')
  assert.equal(result.request.created_by, undefined); assert.equal(row.details.pickup.address, 'Rua A 1')
})

test('double clicks and retries create one request even after JSONB changes key order', async () => {
  const h = harness(), values = input()
  const results = await Promise.all([h.request(values), h.request(values)])
  assert.ok(results.every(result => result.success)); assert.equal(h.tables.audit_log.length, 1)
  h.tables.audit_log[0].details.pickup = Object.fromEntries(Object.entries(values).reverse())
  assert.equal((await h.request(values)).success, true)
  assert.equal((await h.request({ ...values, weightKg: 4, heaviestWeightKg: 4 })).success, false)
  assert.equal(h.tables.audit_log.length, 1)
})

test('invalid, forged and suspended requests cannot be saved', async () => {
  for (const patch of [{ status: 'completed' }, { client_id: B }, { date: '2000-01-01' }, { date: '2099-02-30' }, { date: '2099-01-03' }, { date: '2099-12-25' }, { weightKg: 0 }, { volumes: 1.5 }, { heaviestWeightKg: 4 }, { phone: '' }]) {
    const h = harness(); assert.equal((await h.request({ ...input(), ...patch })).success, false); assert.equal(h.db.writes.length, 0)
  }
  for (const options of [{ suspended: true }, { blocked: true }, { active: false }]) {
    const h = harness(options); assert.equal((await h.request()).success, false); assert.equal(h.db.writes.length, 0)
  }
})

test('Ops filters requests by several clients and by requested pickup date; a client cannot widen its own scope', async () => {
  const h = harness(); await h.request()
  const base = h.tables.audit_log[0]
  const C = '66666666-6666-6666-6666-666666666666'
  const add = (id, client, date) => h.tables.audit_log.push({ ...base, id, details: { ...base.details, id, client_id: client, pickup: { ...base.details.pickup, date } } })
  base.details.pickup.date = '2026-12-05'
  add('77777777-7777-7777-7777-777777777777', B, '2026-12-10')
  add('88888888-8888-8888-8888-888888888888', C, '2026-12-20')
  h.staff()
  const ids = result => result.requests.map(r => r.id).sort()
  assert.equal((await h.api.listClientPickupRequestsAction({ clientIds: [B, C] })).total, 2)
  assert.deepEqual(ids(await h.api.listClientPickupRequestsAction({ clientIds: [C] })), ['88888888-8888-8888-8888-888888888888'])
  assert.deepEqual(ids(await h.api.listClientPickupRequestsAction({ dateFrom: '2026-12-06', dateTo: '2026-12-20' })), ['77777777-7777-7777-7777-777777777777', '88888888-8888-8888-8888-888888888888'])
  assert.deepEqual(ids(await h.api.listClientPickupRequestsAction({ clientIds: [A, B], dateTo: '2026-12-09' })), [ID])
  for (const bad of [{ clientIds: ['x'] }, { dateFrom: '05/12/2026' }, { dateFrom: '2026-12-20', dateTo: '2026-12-01' }])
    assert.equal((await h.api.listClientPickupRequestsAction(bad)).success, false)
  const client = harness(); await client.request()
  client.tables.audit_log.push({ ...client.tables.audit_log[0], id: OTHER, details: { ...client.tables.audit_log[0].details, id: OTHER, client_id: C } })
  assert.deepEqual(ids(await client.api.listClientPickupRequestsAction({ clientIds: [C] })), [ID])
})

test('client listing is paginated, ignores a foreign client override and redacts Ops processing and actors', async () => {
  const h = harness(); await h.request()
  const original = h.tables.audit_log[0]
  original.details.status = 'processing'; original.details.processing_by = 'private-operator'
  h.tables.audit_log.push({ ...original, id: OTHER, details: { ...original.details, id: OTHER, client_id: B } },
    { ...original, id: 'foreign-tenant', tenant_id: 'foreign' })
  const result = await h.api.listClientPickupRequestsAction({ clientId: B })
  assert.equal(result.total, 1); assert.equal(result.requests[0].id, ID); assert.equal(result.requests[0].status, 'pending')
  assert.doesNotMatch(JSON.stringify(result), /private-operator|processing_by|created_by/)
  h.staff()
  const ops = await h.api.listClientPickupRequestsAction({ pendingOnly: true })
  assert.equal(ops.total, 2); assert.equal(ops.requests[0].status, 'processing')
  assert.equal((await h.api.listClientPickupRequestsAction({ page: 1 })).requests.length, 0)
  assert.equal((await h.api.listClientPickupRequestsAction({ page: -1 })).success, false)
  assert.ok(h.db.queries.filter(query => !query.write).every(query => query.filters.some(filter => filter.field === 'tenant_id' && filter.value === T)))
})

test('client accounts and staff without permissions cannot book, complete or reopen a pickup', async () => {
  const h = harness(); await h.request(); const count = h.db.queries.length
  for (const call of [() => h.api.scheduleClientPickupRequestAction(ID, {}), () => h.api.completeClientPickupRequestAction(ID, 'REF', 'CTT Expresso'), () => h.api.reopenClientPickupRequestAction(ID, true), () => h.api.getPendingClientPickupRequestsCountAction(), () => h.api.sendClientPickupConfirmationEmailAction(ID)]) await assert.rejects(call, /Forbidden/)
  assert.equal(h.db.queries.length, count); assert.equal(h.calls.length, 0)
  h.staff(); h.deny()
  await assert.rejects(h.api.listClientPickupRequestsAction(), /Forbidden/)
  await assert.rejects(h.api.scheduleClientPickupRequestAction(ID, {}), /Forbidden/)
})

test('history paginates beyond the first page without mixing companies or losing requests', async () => {
  const h = harness(); await h.request()
  const original = h.tables.audit_log[0]
  for (let i = 0; i < 30; i++) {
    const id = `aaaaaaaa-aaaa-aaaa-aaaa-${String(i).padStart(12, '0')}`
    h.tables.audit_log.push({ ...original, id, details: { ...original.details, id } })
  }
  const first = await h.api.listClientPickupRequestsAction(), second = await h.api.listClientPickupRequestsAction({ page: 1 })
  assert.equal(first.total, 31); assert.equal(first.requests.length, 25); assert.equal(second.requests.length, 6)
  assert.equal(new Set([...first.requests, ...second.requests].map(row => row.id)).size, 31)
})

test('sidebar counts all outstanding requests beyond page limits, excluding completed requests and other companies', async () => {
  const h = harness(); await h.request(); h.staff()
  const original = h.tables.audit_log[0]
  for (let i = 0; i < 1005; i++) h.tables.audit_log.push({ ...original, id: `request-${i}`, details: { ...original.details, status: i % 2 ? 'pending' : 'processing' } })
  h.tables.audit_log.push({ ...original, id: 'done', details: { ...original.details, status: 'completed' } }, { ...original, id: 'foreign', tenant_id: 'foreign' })
  assert.equal(await h.api.getPendingClientPickupRequestsCountAction(), 1006)
  const query = h.db.queries.at(-1)
  assert.equal(query.projection, 'id'); assert.equal(query.count, 'exact'); assert.equal(query.range, undefined)
  assert.equal(h.calls.length, 0)
})

test('foreign company request IDs cannot be booked or marked completed by staff', async () => {
  const h = harness(); await h.request(); h.staff()
  const original = h.tables.audit_log[0]
  h.tables.audit_log.push({ ...original, id: OTHER, tenant_id: 'foreign-tenant', details: { ...original.details, id: OTHER } })
  const count = h.db.writes.length
  assert.equal((await h.api.scheduleClientPickupRequestAction(OTHER, {})).success, false)
  assert.equal((await h.api.completeClientPickupRequestAction(OTHER, 'REF', 'CTT Expresso')).success, false)
  assert.equal(h.db.writes.length, count); assert.equal(h.calls.length, 0)
})

test('Ops booking claims the request once, reuses the current scheduler, and marks it completed after carrier acceptance', async () => {
  const h = harness(); await h.request(); h.staff()
  const results = await Promise.all([h.api.scheduleClientPickupRequestAction(ID, { client_id: B }), h.api.scheduleClientPickupRequestAction(ID, { client_id: B })])
  assert.equal(results.filter(result => result.success).length, 1); assert.equal(h.calls.length, 1)
  assert.equal(h.calls[0].client_id, A); assert.equal(h.calls[0].client_request_id, ID)
  const saved = h.tables.audit_log[0].details
  assert.equal(saved.status, 'completed'); assert.equal(saved.carrier_reference, '1519176/26'); assert.equal(saved.completed_by, 'trusted-actor')
  assert.deepEqual(h.emails, [ID])
  assert.equal((await h.api.listClientPickupRequestsAction({ pendingOnly: true })).total, 0)
})

test('uncertain or failed carrier responses stay pending to the client and cannot be booked again automatically', async () => {
  for (const options of [{ throwCarrier: true }, { carrierResult: { success: false, error: 'Carrier error' } }, { carrierResult: { success: true, carrier_name: 'CTT Expresso' } }]) {
    const h = harness(options); await h.request(); h.staff()
    assert.equal((await h.api.scheduleClientPickupRequestAction(ID, {})).success, false)
    assert.equal(h.tables.audit_log[0].details.status, 'processing')
    assert.equal((await h.api.scheduleClientPickupRequestAction(ID, {})).success, false); assert.equal(h.calls.length, 1)
    assert.equal((await h.api.reopenClientPickupRequestAction(ID, false)).success, false)
    assert.equal((await h.api.reopenClientPickupRequestAction(ID, true)).success, true)
    assert.equal(h.tables.audit_log[0].details.status, 'pending')
  }
})

test('manual completion requires a confirmed carrier reference and never calls a carrier', async () => {
  const h = harness(); await h.request(); h.staff()
  assert.equal((await h.api.completeClientPickupRequestAction(ID, '', 'CTT Expresso')).success, false)
  assert.equal((await h.api.completeClientPickupRequestAction(OTHER, 'REF', 'CTT Expresso')).success, false)
  assert.equal((await h.api.completeClientPickupRequestAction(ID, 'CEX123', 'Correos Express')).success, true)
  const before = h.db.writes.length
  assert.equal((await h.api.completeClientPickupRequestAction(ID, 'CEX123', 'Correos Express')).success, true)
  assert.equal(h.db.writes.length, before); assert.equal(h.calls.length, 0)
})

test('a manually registered reference appears in the pickup list once, with the client and address of the request', async () => {
  const h = harness(); await h.request(); h.staff()
  assert.equal((await h.api.completeClientPickupRequestAction(ID, '1884252/26', 'CTT Expresso')).success, true)
  assert.equal(h.tables.recolhas.length, 1)
  assert.equal(h.tables.recolhas[0].ctt_pickup_id, '1884252/26'); assert.equal(h.tables.recolhas[0].tenant_id, T); assert.equal(h.tables.recolhas[0].scheduled_date, input().date)
  const data = h.tables.audit_log.find(row => row.action === 'recolha_data')
  assert.equal(data.details.recolha_id, h.tables.recolhas[0].id); assert.equal(data.details.client_id, A); assert.equal(data.details.sender_address, 'Rua A 1')
  // Already listed (the API booking saves it itself): no second row.
  const other = harness(); await other.request(); other.staff()
  other.tables.recolhas.push({ id: 'existing', tenant_id: T, ctt_pickup_id: 'X1/26', status: 'Agendado' })
  assert.equal((await other.api.completeClientPickupRequestAction(ID, 'X1/26', 'CTT Expresso')).success, true)
  assert.equal(other.tables.recolhas.length, 1); assert.equal(other.tables.audit_log.some(row => row.action === 'recolha_data'), false)
})

test('failed confirmation emails preserve the booked pickup and can be retried without another carrier request', async () => {
  const h = harness({ emailFailure: true }); await h.request(); h.staff()
  assert.equal((await h.api.sendClientPickupConfirmationEmailAction(ID)).success, false)
  const result = await h.api.scheduleClientPickupRequestAction(ID, {})
  assert.equal(result.success, true); assert.match(result.notification_warning, /Email de confirmação/)
  assert.equal(h.tables.audit_log[0].details.status, 'completed')
  assert.equal((await h.api.sendClientPickupConfirmationEmailAction(ID)).success, false)
  assert.equal(h.calls.length, 1)
  assert.equal((await h.api.sendClientPickupConfirmationEmailAction(OTHER)).success, false)
})

test('database failures cannot report success or book after a failed claim', async () => {
  let fail = true
  const h = harness({ failure: q => fail && q.write ? { message: 'Fixture storage unavailable' } : null })
  assert.equal((await h.request()).success, false); assert.equal(h.tables.audit_log.length, 0)
  fail = false; await h.request(); h.staff(); fail = true
  assert.equal((await h.api.scheduleClientPickupRequestAction(ID, {})).success, false); assert.equal(h.calls.length, 0)
})

test('accepted bookings retain success and the carrier reference if the final request update fails', async () => {
  const h = harness({ failure: q => q.write?.value?.details?.status === 'completed' ? { message: 'Fixture final write failure' } : null })
  await h.request(); h.staff()
  const result = await h.api.scheduleClientPickupRequestAction(ID, {})
  assert.equal(result.success, true); assert.equal(result.pickupNumber, '1519176/26'); assert.match(result.request_update_warning, /Registar referência/)
  assert.equal(h.tables.audit_log[0].details.status, 'processing')
  assert.equal((await h.api.scheduleClientPickupRequestAction(ID, {})).success, false); assert.equal(h.calls.length, 1)
})

test('the team is alerted once per new request, even after double clicks and retries, and an email failure never fails the request', async () => {
  const h = harness(), values = input()
  const results = await Promise.all([h.request(values), h.request(values)])
  assert.ok(results.every(result => result.success))
  assert.equal((await h.request(values)).success, true)
  assert.equal(h.staffEmails.length, 1, 'one alert per request')
  assert.equal(h.staffEmails[0].idempotencyKey, `pickup-request-staff-${ID}`)
  assert.match(h.staffEmails[0].subject, /Novo pedido de recolha · Loja A/)
  const failing = harness({ staffEmailFailure: true })
  const saved = await failing.request()
  assert.equal(saved.success, true); assert.equal(failing.tables.audit_log.length, 1)
})

// ── Cancelamento: só pedidos pendentes, nunca chama a transportadora, avisa o cliente uma vez ──
test('staff cancels a pending request: the client sees "cancelled", gets one email, and it leaves the pending queue', async () => {
  const h = harness(); assert.equal((await h.request()).success, true)
  h.staff()
  const result = await h.api.cancelClientPickupRequestAction(ID, '  pedido   em duplicado ')
  assert.equal(result.success, true, result.error); assert.equal(result.email_warning, undefined)
  assert.equal(result.request.status, 'cancelled'); assert.equal(result.request.cancel_reason, 'pedido em duplicado'); assert.ok(result.request.cancelled_at)
  assert.equal(h.cancelEmails.length, 1); assert.equal(h.cancelEmails[0].cancel_reason, 'pedido em duplicado')
  assert.equal(h.calls.length, 0, 'the carrier is never called')
  assert.equal((await h.api.listClientPickupRequestsAction({ pendingOnly: true })).total, 0)
  assert.equal(await h.api.getPendingClientPickupRequestsCountAction(), 0)
  const again = await h.api.cancelClientPickupRequestAction(ID)
  assert.equal(again.success, true); assert.equal(h.cancelEmails.length, 1, 'repeating the cancel never emails twice')
  const client = harness(); client.tables.audit_log.push(...h.tables.audit_log)
  const seen = (await client.api.listClientPickupRequestsAction()).requests[0]
  assert.equal(seen.status, 'cancelled'); assert.equal(seen.cancel_reason, 'pedido em duplicado')
})

test('clients cannot cancel, and requests already in treatment or completed cannot be cancelled', async () => {
  const h = harness(); await h.request()
  await assert.rejects(h.api.cancelClientPickupRequestAction(ID), /Forbidden/)
  h.staff()
  const row = h.tables.audit_log.find(r => r.id === ID)
  for (const [status, message] of [['processing', /em tratamento/], ['completed', /já foi feito à transportadora/]]) {
    row.details = { ...row.details, status }
    const result = await h.api.cancelClientPickupRequestAction(ID)
    assert.equal(result.success, false); assert.match(result.error, message); assert.equal(row.details.status, status)
  }
  assert.equal(h.cancelEmails.length, 0); assert.equal(h.calls.length, 0)
  row.details = { ...row.details, status: 'pending' }
  assert.equal((await h.api.cancelClientPickupRequestAction(ID, 'x'.repeat(301))).success, false)
  assert.equal(row.details.status, 'pending')
})

test('two operators cancelling at once cancel once and email once', async () => {
  const h = harness(); await h.request(); h.staff()
  const results = await Promise.all([h.api.cancelClientPickupRequestAction(ID), h.api.cancelClientPickupRequestAction(ID)])
  assert.ok(results.some(r => r.success))
  assert.equal(h.cancelEmails.length, 1)
  assert.equal(h.tables.audit_log.find(r => r.id === ID).details.status, 'cancelled')
})

test('a failed cancellation email keeps the request cancelled and can be resent', async () => {
  const failure = { recovered: false }
  const h = harness({ cancelEmailFailure: failure }); await h.request(); h.staff()
  const first = await h.api.cancelClientPickupRequestAction(ID, 'cliente desistiu')
  assert.equal(first.success, true); assert.match(first.email_warning, /Pedido cancelado, mas o email/)
  assert.equal(h.tables.audit_log.find(r => r.id === ID).details.status, 'cancelled')
  failure.recovered = true
  const retry = await h.api.cancelClientPickupRequestAction(ID)
  assert.equal(retry.success, true); assert.equal(retry.email_warning, undefined)
  assert.equal(h.cancelEmails.length, 2); assert.equal(h.tables.audit_log.find(r => r.id === ID).details.cancel_reason, 'cliente desistiu')
})

test('the date the team actually books at the carrier is stored and used in the confirmation; manual registration keeps the requested date', async () => {
  const h = harness(); await h.request(); h.staff()
  const booked = await h.api.scheduleClientPickupRequestAction(ID, { date: '2026-12-01', startHour: '10:00', endHour: '13:00' })
  assert.equal(booked.success, true, booked.error)
  const saved = h.tables.audit_log.find(r => r.id === ID).details
  assert.equal(saved.scheduled_date, '2026-12-01'); assert.equal(saved.scheduled_period, '10:00-13:00')
  assert.equal(h.calls[0].date, '2026-12-01')
  const seen = (await h.api.listClientPickupRequestsAction()).requests[0]
  assert.equal(seen.scheduled_date, '2026-12-01'); assert.equal(seen.scheduled_period, '10:00-13:00')

  const manual = harness(); await manual.request(); manual.staff()
  manual.tables.audit_log.find(r => r.id === ID).details.status = 'processing'
  assert.equal((await manual.api.completeClientPickupRequestAction(ID, 'REF1', 'CTT Expresso', { date: 'amanhã', period: '<b>' })).success, true)
  const kept = manual.tables.audit_log.find(r => r.id === ID).details
  assert.equal(kept.scheduled_date, undefined); assert.equal(kept.scheduled_period, undefined, 'malformed schedule values are ignored')
})

test('pickups are refused on weekends and national holidays, and the form starts on the next working day', () => {
  assert.match(pickupDayClosed('2026-12-12'), /sábado/)
  assert.match(pickupDayClosed('2026-12-13'), /domingo/)
  assert.match(pickupDayClosed('2026-12-25'), /Natal é feriado/)
  assert.match(pickupDayClosed('2027-03-26'), /Sexta-feira Santa/)
  assert.equal(pickupDayClosed('2026-12-14'), null)
  assert.equal(nextPickupDay('2026-12-12'), '2026-12-14')
  assert.equal(nextPickupDay('2026-12-24'), '2026-12-24')
  assert.equal(nextPickupDay('2026-12-25'), '2026-12-28')
})
