const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { createLoader } = require('./helpers/load-typescript.cjs')

const load = createLoader({ 'node:fs': fs, 'node:path': path, 'node:sqlite': require('node:sqlite'), zod: require('zod') })
const cal = load('lib/assistant/calendar.ts')
const { checkAddress, normalizePtPostal } = load('lib/assistant/address-check.ts')

// A tiny fake of the CTT postal base: enough to exercise every rule without the 34 MB database.
const POSTAL = {
  '1000-001': { found: true, postalCode: '1000-001', city: 'Lisboa', cities: ['Lisboa'], municipality: 'Lisboa', district: 'Lisboa', streets: ['Avenida Almirante Reis', 'Rua Pascoal de Melo'] },
  '4000-322': { found: true, postalCode: '4000-322', city: 'Porto', cities: ['Porto'], municipality: 'Porto', district: 'Porto', street: 'Rua de Santa Catarina' },
  '4410-001': { found: true, postalCode: '4410-001', city: 'Canelas VNG', cities: ['Canelas VNG'], municipality: 'Vila Nova de Gaia', district: 'Porto' },
  '28001': { found: true, postalCode: '28001', city: 'Madrid', municipality: 'Madrid', district: 'Madrid' },
}
const lookup = (code) => POSTAL[code] || null

test('Easter and the moving Portuguese holidays', () => {
  assert.equal(cal.easter(2026), '2026-04-05')
  assert.equal(cal.easter(2027), '2027-03-28')
  const h2026 = cal.portugueseHolidays(2026)
  assert.equal(h2026.length, 13)
  assert.deepEqual(h2026.find(h => h.name === 'Sexta-feira Santa'), { day: '2026-04-03', name: 'Sexta-feira Santa' })
  assert.deepEqual(h2026.find(h => h.name === 'Corpo de Deus'), { day: '2026-06-04', name: 'Corpo de Deus' })
  assert.equal(cal.holidayOn('2026-12-08').name, 'Imaculada Conceição')
  assert.equal(cal.holidayOn('2026-12-09'), null)
})

test('upcoming holidays cross the new year', () => {
  const days = cal.upcomingHolidays('2026-12-20', 15).map(h => h.day)
  assert.deepEqual(days, ['2026-12-25', '2027-01-01'])
})

test('Lisbon day, weekday and short day', () => {
  assert.equal(cal.lisbonDay(new Date('2026-12-10T23:30:00Z')), '2026-12-10')
  assert.equal(cal.lisbonDay(new Date('2026-07-10T23:30:00Z')), '2026-07-11') // summer time, UTC+1
  assert.equal(cal.weekday('2026-12-25'), 'sexta-feira')
  assert.equal(cal.shortDay('2026-12-08'), '08/12')
  assert.equal(cal.addDays('2026-12-31', 1), '2027-01-01')
  for (const day of ['2026-12-02', '2026-12-25', '2026-12-31', '2027-01-01', '2027-01-06']) assert.equal(cal.isChristmasSeason(day), true, day)
  for (const day of ['2026-11-30', '2026-12-01', '2027-01-07', '2026-07-15']) assert.equal(cal.isChristmasSeason(day), false, day)
})

test('milestones: the highest one reached', () => {
  assert.equal(cal.milestoneFor(0), null)
  assert.equal(cal.milestoneFor(1), 1)
  assert.equal(cal.milestoneFor(99), 50)
  assert.equal(cal.milestoneFor(100), 100)
  assert.equal(cal.milestoneFor(2600), 2500)
})

test('address check: a correct address passes', () => {
  const r = checkAddress({ postal: '1000-001', city: 'Lisboa', address: 'Avenida Almirante Reis 12, 3.º Esq' }, lookup)
  assert.deepEqual(r.problems, [])
  assert.equal(r.ok, true)
  // Municipality or district also count as the locality; postal codes are normalized.
  assert.equal(checkAddress({ postal: '4410 001', city: 'Vila Nova de Gaia', address: 'Rua Nova 5' }, lookup).ok, true)
  assert.equal(normalizePtPostal('1000001'), '1000-001')
})

test('address check: locality from elsewhere, unknown and incomplete codes', () => {
  const wrong = checkAddress({ postal: '1000-001', city: 'Porto', address: 'Avenida Almirante Reis 12' }, lookup)
  assert.equal(wrong.ok, false)
  assert.match(wrong.problems[0], /«Porto» não corresponde ao código postal 1000-001, que é de Lisboa/)
  assert.match(checkAddress({ postal: '9999-999', city: 'Lisboa' }, lookup).problems[0], /não existe na base dos CTT/)
  assert.match(checkAddress({ postal: '1000', city: 'Lisboa' }, lookup).problems[0], /0000-000/)
})

test('address check: door number and street', () => {
  assert.match(checkAddress({ postal: '1000-001', city: 'Lisboa', address: 'Avenida Almirante Reis' }, lookup).problems[0], /número de porta/)
  assert.match(checkAddress({ postal: '1000-001', city: 'Lisboa', address: 'R. 5' }, lookup).problems[0], /incompleta/)
  const street = checkAddress({ postal: '4000-322', city: 'Porto', address: 'Rua das Flores 20' }, lookup)
  assert.match(street.problems[0], /A rua não aparece nas ruas do código postal 4000-322 \(ex\.: Rua de Santa Catarina\)/)
  // Abbreviations do not count against the street.
  assert.equal(checkAddress({ postal: '4000-322', city: 'Porto', address: 'R. Sta Catarina 100' }, lookup).ok, true)
  assert.equal(checkAddress({ postal: '4000-322', city: 'Porto', address: 'R. Santa Catarina 100' }, lookup).ok, true)
  assert.equal(checkAddress({ postal: '4000-322', city: 'Porto', address: 'Lugar do Monte s/n' }, lookup).problems.some(p => /número de porta/.test(p)), false)
})

test('address check: Spain and other countries', () => {
  assert.equal(checkAddress({ country: 'ES', postal: '28001', city: 'Madrid', address: 'Calle Mayor 1' }, lookup).ok, true)
  assert.match(checkAddress({ country: 'ES', postal: '28001', city: 'Sevilla' }, lookup).problems[0], /não corresponde/)
  assert.match(checkAddress({ country: 'ES', postal: '2800' }, lookup).problems[0], /5 dígitos/)
  assert.equal(checkAddress({ country: 'FR', postal: '75001', city: 'Paris', address: 'Rue de Rivoli 10' }, lookup).ok, true)
})

test('address check against the real CTT base (when present)', () => {
  const db = path.join(__dirname, '..', 'data', 'postal-codes.db')
  if (!fs.existsSync(db)) return
  const { lookupPostalCode } = load('lib/services/geo/postal-code.service.ts')
  const real = checkAddress({ postal: '1950-013', city: 'Porto', address: 'Rua Afonso Annes Penedo 5' }, lookupPostalCode)
  assert.equal(real.ok, false)
  assert.ok(real.problems.some(p => p.includes('não corresponde')), real.problems.join(' | '))
  assert.equal(checkAddress({ postal: '1950-013', city: 'Lisboa', address: 'Rua Afonso Annes Penedo 5' }, lookupPostalCode).ok, true)
  assert.match(checkAddress({ postal: '1950-013', city: 'Lisboa', address: 'Rua do Ouro 5' }, lookupPostalCode).problems[0], /A rua não aparece/)
})

test('extras: holiday and Christmas notices', () => {
  const { calendarNotices, streetOnly } = load('lib/assistant/extras.ts')
  const eve = calendarNotices('2026-12-07', null)
  assert.equal(eve.length, 1)
  assert.equal(eve[0].id, 'feriado:2026-12-08')
  assert.match(eve[0].text, /Amanhã, 08\/12, é feriado \(Imaculada Conceição\)/)
  assert.match(calendarNotices('2026-12-08', null)[0].text, /^Hoje é feriado/)
  assert.deepEqual(calendarNotices('2026-12-10', null), [])
  const xmas = calendarNotices('2026-12-10', '2026-12-18')
  assert.equal(xmas[0].id, 'natal:2026-12-18:inicio')
  assert.match(xmas[0].text, /envie até sexta-feira, 18\/12/)
  assert.equal(calendarNotices('2026-12-16', '2026-12-18')[0].id, 'natal:2026-12-18:fim')
  assert.match(calendarNotices('2026-12-17', '2026-12-18')[0].text, /envie até amanhã/)
  assert.deepEqual(calendarNotices('2026-12-19', '2026-12-18'), [])
  assert.deepEqual(calendarNotices('2026-11-20', '2026-12-18'), [])
  assert.equal(streetOnly('Rua A 1, Porto', 'Porto'), 'Rua A 1')
  assert.equal(streetOnly('Rua A 1, ', ''), 'Rua A 1')
})

test('extras: everything is scoped to the client and only celebrates recent milestones', async () => {
  const { loadLinkoExtras } = load('lib/assistant/extras.ts')
  const { linkoDefaults } = load('lib/assistant/settings.ts')
  const T = '11111111-1111-4111-8111-111111111111', C = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  const calls = []
  const makeDb = (reached) => ({ from(table) {
    const st = { table, filters: [] }
    const q = {
      select(cols, opts) { st.cols = cols; st.opts = opts; return q }, eq(f, v) { st.filters.push(['eq', f, v]); return q },
      not(f, op, v) { st.filters.push(['not', f, op, v]); return q }, in(f, v) { st.filters.push(['in', f, v]); return q },
      gte(f, v) { st.filters.push(['gte', f, v]); return q }, order(f, o) { st.order = o; return q }, limit() { return q },
      range(a) { st.range = a; return q }, maybeSingle() { st.single = true; return q },
      then(res) { calls.push(st)
        if (st.opts?.head) return Promise.resolve({ count: 103 }).then(res)
        if (st.range === 99) return Promise.resolve({ data: { created_at: reached } }).then(res)
        if (st.single) return Promise.resolve({ data: { tracking_number: 'LTK0000103', recipient_city: 'Braga' } }).then(res)
        return Promise.resolve({ data: [{ tracking_number: 'LTK0000102', status: 'pendente', recipient_city: 'Porto', recipient_address: 'Avenida Almirante Reis 12, Porto', recipient_postal: '1000-001', recipient_country: 'PT' }] }).then(res)
      } }
    return q } })
  const db = makeDb('2026-12-05T10:00:00Z')
  const settings = { ...linkoDefaults({}), christmasLastDay: '2026-12-18' }
  const out = await loadLinkoExtras(db, { tenant: T, client: C }, settings, new Date('2026-12-10T12:00:00Z'), lookup)
  assert.equal(out.season, 'natal')
  assert.deepEqual(out.milestone, { n: 100, day: '2026-12-05' })
  assert.deepEqual(out.dream, { guia: 'LTK0000103', localidade: 'Braga' })
  assert.equal(out.notices[0].id, 'morada:LTK0000102')
  assert.match(out.notices[0].text, /«Porto» não corresponde/)
  assert.equal(out.notices[1].id, 'natal:2026-12-18:inicio')
  for (const st of calls) {
    assert.ok(st.filters.some(f => f[0] === 'eq' && f[1] === 'tenant_id' && f[2] === T), 'tenant filter')
    assert.ok(st.filters.some(f => f[0] === 'eq' && f[1] === 'client_id' && f[2] === C), 'client filter')
  }
  // Reached 40 days ago: no party now.
  const old = await loadLinkoExtras(makeDb('2026-10-31T10:00:00Z'), { tenant: T, client: C }, settings, new Date('2026-12-10T12:00:00Z'), lookup)
  assert.equal(old.milestone, null)
  // Switched off in Ops: no hat, no party, no dream, no notices, and no queries for them.
  calls.length = 0
  const off = await loadLinkoExtras(db, { tenant: T, client: C }, { ...settings, extras: { natal: false, marcos: false, sonhoEnvio: false, avisos: false } }, new Date('2026-12-10T12:00:00Z'), lookup)
  assert.deepEqual(off, { season: null, milestone: null, dream: null, notices: [] })
  assert.equal(calls.length, 0)
})

test('spending summary: zones, districts, returns and drafts left out', () => {
  const tools = load('lib/assistant/tools.ts')
  assert.deepEqual(tools.spendingRange('este_mes', '2026-12-10'), { from: '2026-12-01', to: '2026-12-10', label: 'este mês' })
  assert.deepEqual(tools.spendingRange('mes_passado', '2026-01-10'), { from: '2025-12-01', to: '2025-12-31', label: 'mês passado' })
  assert.equal(tools.spendingRange('ultimos_30_dias', '2026-12-10').from, '2026-11-11')
  assert.equal(tools.spendingZone('PT', 9050), 'Madeira')
  assert.equal(tools.spendingZone('PT', 9500), 'Açores')
  assert.equal(tools.spendingZone('ES', 0), 'Espanha')
  assert.equal(tools.spendingZone('FR', 0), 'Outros países')
  const row = (status, price, zip4, country = 'PT') => ({ status, sell_price: price, recipient_zip4: zip4, recipient_postal: null, recipient_country: country, created_at: '2026-12-02T10:00:00Z' })
  const rows = [row('entregue', 4, '1000'), row('entregue', 4, '1000'), row('devolvido', 4, '1000'), row('entregue', 6, '4000'), row('entregue', 6, '4000'), row('incidencia', 6, '4000'),
    row('entregue', 12, '9000'), row('rascunho', 99, '1000'), row('anulado', 99, '1000'), row('entregue', 8.5, null, 'ES')]
  const sum = tools.summarizeSpending(rows, zip4 => ({ 1000: 'Lisboa', 4000: 'Porto' })[zip4])
  assert.equal(sum.envios, 8)
  assert.equal(sum.total_sem_iva, '50,50 €')
  assert.equal(sum.devolucoes, 1)
  assert.equal(sum.em_incidencia_agora, 1)
  // Madeira is dearer per shipment but has one; the priciest zone needs at least 3 shipments when one does.
  assert.equal(sum.por_zona[0].zona, 'Madeira')
  assert.equal(sum.zona_mais_cara_em_media, 'Continente')
  assert.deepEqual(sum.distritos_mais_caros_em_media.map(d => d.distrito), ['Porto', 'Lisboa'])
  assert.equal(sum.distritos_mais_caros_em_media[0].media_por_envio_sem_iva, '6,00 €')
})

test('Linko settings keep the personality switches and a valid Christmas date', () => {
  const { normalizeLinkoSettings, LINKO_CAPABILITIES } = load('lib/assistant/settings.ts')
  const d = normalizeLinkoSettings({})
  assert.deepEqual(d.extras, { natal: true, marcos: true, sonhoEnvio: true, avisos: true })
  assert.equal(d.christmasLastDay, null)
  const s = normalizeLinkoSettings({ extras: { natal: false }, christmasLastDay: '2026-12-18' })
  assert.equal(s.extras.natal, false)
  assert.equal(s.extras.avisos, true)
  assert.equal(s.christmasLastDay, '2026-12-18')
  assert.equal(normalizeLinkoSettings({ christmasLastDay: '2026-02-31' }).christmasLastDay, null)
  for (const id of ['gastos', 'prazos', 'moradas']) assert.ok(LINKO_CAPABILITIES.some(c => c.id === id))
})
