// Linko must follow the same shipment rules as the new-shipment form: a card he shows has to pass the form schema and
// the client's service table, and anything the form would refuse he must ask for (or send to the quotation) instead.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createLoader } = require('./helpers/load-typescript.cjs')

const load = createLoader({ 'server-only': {}, 'node:crypto': require('node:crypto'), 'node:fs': require('node:fs'), 'node:path': require('node:path'), zod: require('zod'), react: { useMemo: fn => fn() } })
const tools = load('lib/assistant/tools.ts')
const { linkoFormValues } = load('lib/assistant/linko-form-values.ts')
const { shipmentFormSchema } = load('components/shipments/form/schema.ts')
const { getShipmentQuote } = load('components/shipments/form/useShipmentQuote.ts')
const { isShipmentDestinationAvailable } = load('lib/services/shipment-destination-policy.ts')
const { requiresShipmentDimensions } = load('lib/services/shipments/parcel-dimensions.ts')

const tier = { id: 't', label: 'Até 30 kg', weight_max: 30, sell_price: 5, cost_price: 2, margin_pct: 25, enabled: true }
const zones = codes => codes.map(zone_code => ({ zone_code, tiers: [tier] }))
// One CTT table covering mainland, islands, Spain and EU 1 (France, Germany, Italy…); EU 2 (Poland…) is not in it.
const ctt = { id: 'ctt', code: 'LK-STD', name: 'CTT Expresso', carrier_group: 'ctt', webservice_service_code: 'EMSF056.01', is_active: true, fuel_surcharge_pct: 0,
  zones: zones(['PT-CONT', 'PT-ILHAS', 'ES-PENIN', 'ES-ILHAS', 'EU 1']) }
const mainlandOnly = { ...ctt, id: 'pt', zones: zones(['PT-CONT']) }
const client = { id: 'client', is_active: true, short_name: 'Loja', address: 'Rua da Loja 1', city: 'Porto', postal_code: '4000-001', phone: '912345678',
  assigned_linke_service_ids: ['ctt'], pricing: { standard_fuel_surcharge_pct: 0, special_services_fees: [] } }
const box = { comprimento_cm: 30, largura_cm: 20, altura_cm: 10 }
const person = { nome: 'Ana Silva', morada: 'Rua de Destino 2', localidade: 'Cidade', telefone: '912345678' }

/** What the card would emit for this draft with the first service it offers (as the card does when there is one). */
function emitted(draft, { services = [ctt], who = client, island = '' } = {}) {
  const values = linkoFormValues(who, draft, '', island)
  const quote = getShipmentQuote({ client: who, services, values, role: 'client' })
  const options = quote.options.filter(o => !o.requiresQuotation)
  if (!options.length) return { options }
  const final = { ...values, serviceId: options[0].service.id }
  const priced = getShipmentQuote({ client: who, services, values: final, role: 'client' })
  return { options, priced, schema: shipmentFormSchema.safeParse({ ...final, selectedSpecialServices: priced.activeSpecialServices, codValue: priced.activeSpecialServices.length ? draft.codValue : 0 }) }
}

const destinations = [
  { label: 'Portugal continental', pais: 'PT', codigo_postal: '4000-123' },
  { label: 'Madeira', pais: 'PT', codigo_postal: '9000-100', island: 'air' },
  { label: 'Açores', pais: 'PT', codigo_postal: '9500-100', island: 'air' },
  { label: 'Espanha peninsular', pais: 'ES', codigo_postal: '28013' },
  { label: 'Baleares', pais: 'ES', codigo_postal: '07001' },
  { label: 'França', pais: 'FR', codigo_postal: '75001' },
  { label: 'Alemanha', pais: 'DE', codigo_postal: '10115' },
  { label: 'Itália', pais: 'IT', codigo_postal: '00184' },
]
const customs = [
  { label: 'Canárias', pais: 'ES', codigo_postal: '35001' }, { label: 'Tenerife', pais: 'ES', codigo_postal: '38001' },
  { label: 'Ceuta', pais: 'ES', codigo_postal: '51001' }, { label: 'Suíça', pais: 'CH', codigo_postal: '8001' },
  { label: 'Noruega', pais: 'NO', codigo_postal: '0150' }, { label: 'Reino Unido', pais: 'UK', codigo_postal: 'SW1A 1AA' },
  { label: 'EUA', pais: 'US', codigo_postal: '10001' },
]

test('every card Linko shows passes the form schema and gets a price from the client table', () => {
  for (const d of destinations) {
    const { card, missing } = tools.linkoDraft('preparar_envio', { ...person, ...d, peso_kg: 2, ...box })
    assert.ok(card, `${d.label}: ${missing}`)
    const result = emitted(card.draft, { island: d.island || '' })
    assert.ok(result.options.length, `${d.label}: sem serviço`)
    assert.equal(result.priced.isBlocked, false, `${d.label}: ${result.priced.blockedReason}`)
    assert.equal(result.schema.success, true, `${d.label}: ${JSON.stringify(result.schema.error?.issues)}`)
  }
})

test('customs destinations never become a shipment card: Linko sends them to the quotation, like the form blocks them', () => {
  for (const d of customs) {
    const iso = d.pais === 'UK' ? 'GB' : d.pais
    assert.equal(isShipmentDestinationAvailable(iso, d.codigo_postal), false, `${d.label} deveria ter alfândega`)
    for (const tool of ['preparar_envio', 'simular_preco']) {
      const { card, missing } = tools.linkoDraft(tool, { ...person, ...d, peso_kg: 2, ...box })
      assert.equal(card, undefined, `${d.label}/${tool}`); assert.match(missing[0], /preparar_cotacao_internacional/, d.label)
    }
    if (iso !== 'ES') assert.equal(tools.linkoQuote({ pais: iso, peso_kg: 2 }).card.kind, 'internacional', d.label)
  }
})

test('dimensions: Linko asks for them exactly where the form requires them (islands, Spain, abroad), never on the mainland', () => {
  for (const d of destinations) {
    const { card, missing } = tools.linkoDraft('simular_preco', { ...d, peso_kg: 2 })
    const needs = requiresShipmentDimensions(d.pais, d.codigo_postal)
    assert.equal(!card, needs, d.label)
    if (needs) assert.ok(missing.some(m => /medidas/.test(m)), d.label)
    else assert.equal(emitted({ ...card.draft, recipientName: 'Ana', recipientAddress: 'Rua 1', recipientCity: 'Porto', recipientPhone: '912345678' }).schema.success, true)
  }
  // Below the form's 0.1 cm minimum is not a measurement either.
  assert.ok(tools.linkoDraft('simular_preco', { pais: 'FR', codigo_postal: '75001', peso_kg: 2, comprimento_cm: 0.05, largura_cm: 20, altura_cm: 10 }).missing.some(m => /medidas/.test(m)))
})

test('postal codes: Linko accepts exactly what the form accepts', () => {
  const cases = [['PT', '4000-123', true], ['PT', '4000123', true], ['PT', '4000', false], ['ES', '28013', true], ['ES', '99999', false], ['ES', '2801', false],
    ['FR', '75001', true], ['FR', '7500', false], ['DE', '10115', true], ['NL', '1011 AB', true], ['NL', '1011', false], ['IT', '00184', true]]
  for (const [pais, codigo_postal, ok] of cases) {
    const { missing } = tools.linkoDraft('simular_preco', { pais, codigo_postal, peso_kg: 2, ...box })
    assert.equal(!missing.some(m => /código postal/.test(m)), ok, `${pais} ${codigo_postal}`)
  }
})

test('recipient contacts: a card always has a contact the form accepts', () => {
  const base = { ...person, pais: 'PT', codigo_postal: '4000-123', peso_kg: 2 }
  for (const [patch, ok] of [[{ telefone: '912345678' }, true], [{ telefone: '+351 912 345 678' }, true], [{ telefone: '', email: 'ana@exemplo.pt' }, true],
    [{ telefone: 'liga-me', email: '' }, false], [{ telefone: '', email: 'ana-arroba-exemplo' }, false], [{ telefone: '', email: '' }, false]]) {
    const { card } = tools.linkoDraft('preparar_envio', { ...base, ...patch })
    assert.equal(Boolean(card), ok, JSON.stringify(patch))
    if (card) assert.equal(emitted(card.draft).schema.success, true, JSON.stringify(patch))
  }
})

test('weights, volumes and text lengths stay inside the form limits', () => {
  const { card } = tools.linkoDraft('preparar_envio', { ...person, pais: 'PT', codigo_postal: '4000-123', peso_kg: 99999, volumes: 500, referencia: 'R'.repeat(300), observacoes: 'O'.repeat(900) })
  assert.equal(card.draft.weightKg, 2000); assert.equal(card.draft.volumesCount, 20)
  assert.ok(card.draft.reference.length <= 100 && card.draft.observations.length <= 500)
  const values = linkoFormValues(client, card.draft, 'ctt', '')
  for (const field of ['weightKg', 'volumesCount', 'reference', 'observations']) assert.equal(shipmentFormSchema.safeParse(values).error?.issues.some(i => i.path[0] === field) ?? false, false, field)
  assert.ok(tools.linkoDraft('simular_preco', { pais: 'PT', codigo_postal: '4000-123', peso_kg: 0 }).missing.some(m => /peso/.test(m)))
})

test('cash on delivery is kept only where the service allows it, and then passes the form', () => {
  const { card } = tools.linkoDraft('preparar_envio', { ...person, pais: 'PT', codigo_postal: '4000-123', peso_kg: 2, cobranca_eur: 35 })
  assert.deepEqual(linkoFormValues(client, card.draft, '', '').selectedSpecialServices, ['cod', 'correos_cod'])
  const result = emitted(card.draft)
  // The card refuses to emit when the chosen service drops the COD (see LinkoShipmentCard.emit); when it keeps it, the form accepts it.
  if (result.priced.activeSpecialServices.length) assert.equal(result.schema.success, true)
})

test('services: Linko offers only what the client table prices; no service for the country falls back to the quotation', () => {
  const france = tools.linkoDraft('preparar_envio', { ...person, pais: 'FR', codigo_postal: '75001', peso_kg: 2, ...box }).card.draft
  assert.ok(emitted(france).options.length, 'EU 1 na tabela')
  assert.equal(emitted(france, { services: [mainlandOnly], who: { ...client, assigned_linke_service_ids: ['pt'] } }).options.length, 0, 'tabela só continente')
  const poland = tools.linkoDraft('preparar_envio', { ...person, pais: 'PL', codigo_postal: '00-001', peso_kg: 2, ...box }).card.draft
  assert.equal(emitted(poland).options.length, 0, 'EU 2 fora da tabela')
  // With no option outside PT/ES the card shows the prefilled quotation (LinkoShipmentCard), which accepts these countries.
  for (const draft of [france, poland]) assert.equal(tools.linkoQuote({ pais: draft.recipientCountry, peso_kg: draft.weightKg }).card.kind, 'internacional')
  // A client without that service assigned gets nothing, even if the service exists.
  assert.equal(emitted(france, { who: { ...client, assigned_linke_service_ids: [] } }).options.length, 0)
  // Suspended clients are blocked by the same quote rules the form uses.
  assert.equal(getShipmentQuote({ client: { ...client, portal_access_status: 'suspended' }, services: [ctt], values: linkoFormValues(client, france, 'ctt', ''), role: 'client' }).isBlocked, true)
})

test('islands keep real measurements (no bulk island shipments) and need the transport mode the card asks for', () => {
  const { card } = tools.linkoDraft('preparar_envio', { ...person, pais: 'PT', codigo_postal: '9000-100', peso_kg: 2, ...box })
  assert.ok(card.draft.lengthCm && card.draft.widthCm && card.draft.heightCm)
  assert.equal(linkoFormValues(client, card.draft, 'ctt', 'air').islandTransportMode, 'air')
})
