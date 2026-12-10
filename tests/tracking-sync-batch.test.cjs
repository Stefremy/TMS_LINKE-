const test = require('node:test')
const assert = require('node:assert/strict')
const { createLoader } = require('./helpers/load-typescript.cjs')

const event = (code) => ({ status: 'entrada_rede', displayStatus: 'em_transito', eventCode: code, eventName: code, description: code,
  location: 'CTT', timestamp: '2026-12-10T10:00:00Z', isTerminal: false, isIncidencia: false, carrierCode: 'ctt' })

function loadDispatcher(shipments, { batchError } = {}) {
  const calls = { batch: [], recorded: [], correos: [] }
  const supabase = { from: () => ({ select: () => ({ not: async () => ({ data: shipments, error: null }) }) }) }
  const dispatcher = createLoader({
    '@/lib/supabase/server': { createAdminClient: () => supabase },
    '@/lib/auth/context': { getTenantId: async () => 't' },
    './ctt-tracking-sync': {
      fetchCttTrackingEvents: async () => { throw new Error('single CTT call must not be used by the cron') },
      fetchCttTrackingEventsBatch: async (numbers) => {
        calls.batch.push(numbers)
        if (batchError) throw new Error(batchError)
        return new Map(numbers.filter(n => n !== 'EQ000000002PT').map(n => [n, [event('EMA')]]))
      },
    },
    './correos-tracking-sync': { fetchCorreosTrackingEvents: async (trk) => { calls.correos.push(trk); return { success: true, events: [event('C1')] } } },
    './tracking-recorder': { recordTrackingEvents: async (_sb, id) => { calls.recorded.push(id); return { success: true, carrier: 'ctt', count: 1 } } },
  })('lib/services/tracking/tracking-dispatcher.ts')
  return { dispatcher, calls }
}

const shipments = [
  { id: 'a', tracking_number: 'LTK1', carrier_tracking_number: 'EQ000000001PT', carrier_code: 'ctt' },
  { id: 'b', tracking_number: 'LTK2', carrier_tracking_number: 'EQ000000002PT', carrier_code: 'ctt' }, // no events at CTT yet
  { id: 'c', tracking_number: 'LTK3', carrier_tracking_number: null, carrier_code: 'ctt' }, // not emitted: CTT does not know LTK numbers
  { id: 'd', tracking_number: 'LTK4', carrier_tracking_number: 'EQ000000004PT', carrier_code: 'ctt', ops_substatus: 'tracking_fedex_externo' },
  { id: 'e', tracking_number: 'LTK5', carrier_tracking_number: '1234567890123456', carrier_code: 'correos' },
  { id: 'f', tracking_number: 'LTK6', carrier_tracking_number: 'EQ000000001PT', carrier_code: 'ctt' }, // same CTT object as "a"
]

test('cron asks CTT once for all objects and records only those with events', async () => {
  const { dispatcher, calls } = loadDispatcher(shipments)
  const result = await dispatcher.syncAllActiveShipmentsTracking({ skipAuth: true })
  assert.deepEqual(calls.batch, [['EQ000000001PT', 'EQ000000002PT']])
  assert.deepEqual(calls.recorded.sort(), ['a', 'e', 'f'])
  assert.deepEqual(calls.correos, ['1234567890123456'])
  assert.equal(result.count, 3)
  assert.ok(result.errors.some(e => e.includes('1 envio(s) CTT ainda sem eventos')))
})

test('a CTT failure is reported and Correos still syncs', async () => {
  const { dispatcher, calls } = loadDispatcher(shipments, { batchError: 'ECONNRESET' })
  const result = await dispatcher.syncAllActiveShipmentsTracking({ skipAuth: true })
  assert.deepEqual(calls.recorded, ['e'])
  assert.ok(result.errors.some(e => e.includes('ECONNRESET')))
})

test('runWithConcurrency never exceeds the limit and handles every item', async () => {
  const { dispatcher } = loadDispatcher([])
  let inFlight = 0, peak = 0
  const done = []
  await dispatcher.runWithConcurrency([1, 2, 3, 4, 5, 6, 7], 3, async (n) => {
    inFlight++; peak = Math.max(peak, inFlight)
    await new Promise(r => setTimeout(r, 5))
    done.push(n); inFlight--
  })
  assert.equal(peak, 3)
  assert.deepEqual(done.sort(), [1, 2, 3, 4, 5, 6, 7])
})

test('EventosWS batch maps each object (and relabel) to its own events, ignoring per-object errors', async () => {
  let sentBody = ''
  const response = { GetEventosObjectos_V3Response: { GetEventosObjectos_V3Result: {
    _erros: { string: 'Objecto XX000000000PT inválido' },
    _Objectos: { DadosObjectos_V3BE: [
      { _NObjecto: 'EQ000000001PT', _Eventos: { DadosEventos_V3BE: { _CodigoEvento: 'EMA', _DataEvento: '10-12-2026 10:00:00', _DescricaoNoEvento: 'Lisboa' } } },
      { _NObjecto: 'EQ999999999PT', _NRelable: 'EQ000000002PT', _Eventos: { DadosEventos_V3BE: [
        { _CodigoEvento: 'EMA', _DataEvento: '09-12-2026 09:00:00' }, { _CodigoEvento: 'EMI', _DataEvento: '10-12-2026 12:00:00' }] } },
    ] },
  } } }
  class CTTSoapClient {
    static escapeXml(v) { return String(v) }
    async callSoap({ soapBodyXml }) { sentBody = soapBodyXml; return response }
  }
  const { CTTTrackingService } = createLoader({ './ctt-soap-client': { CTTSoapClient } })('lib/services/ctt/ctt-tracking.service.ts')
  const creds = { client_number: '1', auth_id: 'k', environment: 'production' }
  const map = await CTTTrackingService.fetchRealTrackingEventsBatch(['EQ000000001PT', 'EQ000000002PT', 'XX000000000PT'], creds)

  assert.equal((sentBody.match(/<arr:string>/g) || []).length, 3)
  assert.deepEqual([...map.keys()].sort(), ['EQ000000001PT', 'EQ000000002PT'])
  assert.deepEqual(map.get('EQ000000002PT').map(e => e.eventCode), ['EMA', 'EMI'])
  assert.deepEqual((await CTTTrackingService.fetchRealTrackingEvents('EQ000000001PT', creds)).map(e => e.eventCode), ['EMA'])
  await assert.rejects(CTTTrackingService.fetchRealTrackingEventsBatch(Array(101).fill('EQ'), creds), /máximo 100/)
})

test('recording an EMW arrival triggers the instant PUDO notice once the event is saved; other events do not', async () => {
  const { fakeSupabase } = require('./helpers/fake-supabase.cjs')
  const notified = []
  const ID = 's1'
  const db = fakeSupabase({ shipments: [{ id: ID, tenant_id: 't', status: 'entrada_rede', ops_substatus: 'emf' }], tracking_events: [] }, null, { persistInserts: true })
  const { recordTrackingEvents } = createLoader({
    '@/lib/auth/context': { getTenantId: async () => 't' },
    './carrier-measurements-store': { saveCarrierMeasurements: async () => false },
    '@/lib/services/communications/auto-notifier': { notifyPudoArrivalNow: async (id) => {
      notified.push([id, db.tables?.tracking_events?.length ?? null]); return { sent: 1, errors: [] } } },
    '@/lib/email/tracking-notifications': { sendTrackingEmailNotification: async () => ({}) },
  })('lib/services/tracking/tracking-recorder.ts')
  const ev = (code) => ({ ...event(code), status: 'entrada_rede' })

  await recordTrackingEvents(db.client, ID, { id: ID, tenant_id: 't', status: 'entrada_rede', ops_substatus: 'emf' }, [ev('EMW')])
  assert.deepEqual(notified.map(n => n[0]), [ID])
  await recordTrackingEvents(db.client, ID, { id: ID, tenant_id: 't', status: 'entrada_rede', ops_substatus: 'emw' }, [ev('EMW')])
  await recordTrackingEvents(db.client, ID, { id: ID, tenant_id: 't', status: 'entrada_rede', ops_substatus: 'emw' }, [ev('EMZ')])
  assert.equal(notified.length, 1, 'no new arrival, no notice')
  // Moved to another point: same status (EMW) but a new arrival event.
  await recordTrackingEvents(db.client, ID, { id: ID, tenant_id: 't', status: 'entrada_rede', ops_substatus: 'emw' }, [{ ...ev('EMW'), timestamp: '2026-12-11T09:00:00Z' }])
  assert.equal(notified.length, 2, 'a new EMW arrival notifies again')
})
