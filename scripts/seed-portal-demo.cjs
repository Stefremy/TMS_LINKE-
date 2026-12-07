// Envios de exemplo na conta de um potencial cliente, para explorar o portal. Não chama transportadoras, Moloni, email ou WhatsApp.
// Uso: node --env-file=.env.local scripts/seed-portal-demo.cjs CL940            (só mostra)
//      ... CL940 --apply    (cria)      ... CL940 --remove   (apaga só o que este script criou)
const crypto = require('node:crypto')
const { createClient } = require('@supabase/supabase-js')

const TAG = 'portal-demo'
const uuid = (...parts) => { const h = crypto.createHash('sha256').update([TAG, ...parts].join(':')).digest('hex'); return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}` }
const EVENTS = { EMA: 'Aceitação CTT', EMP: 'Recolha Efetuada', EMF: 'Expedição Nacional', EMC: 'Expedição Internacional', EMG: 'Recepção no Centro de Distribuição Destino', EMZ: 'Em Distribuição (Com estafeta)', EMI: 'Entrega Conseguida', EMH: 'Entrega Não Conseguida (Incidência)', EDF: 'Objeto Retido / Parado', EMN: 'Erro de Encaminhamento', EMV: 'Devolução em Curso', EMM: 'Entregue ao Remetente (Devolvido)' }
const FRAGILE = 'Fragil (Tratamento Diferenciado Frágil)', SATURDAY = 'Saturday (Entrega ao Sábado 10h-14h)', SIGNED = 'ReturnDocumentSigned (Guia / Fatura Assinada e Carimbada)'
const PLACES = { porto: ['4000', '001', 'Porto'], lisboa: ['1100', '001', 'Lisboa'], braga: ['4700', '001', 'Braga'], coimbra: ['3000', '001', 'Coimbra'], faro: ['8000', '001', 'Faro'], evora: ['7000', '001', 'Évora'], funchal: ['9000', '001', 'Funchal'], ponta: ['9500', '001', 'Ponta Delgada'], madrid: ['28001', '', 'Madrid', 'ES'], paris: ['75001', '', 'Paris', 'FR'] }

// Percursos: [dias úteis depois da emissão, hora, código, nota]
const transit = [[0, 17, 'EMP'], [0, 20, 'EMA'], [0, 22, 'EMF']], out = [...transit, [1, 7, 'EMG'], [1, 9, 'EMZ']], delivered = [...out, [1, 12, 'EMI']]
const second = [...out, [1, 15, 'EMH', 'Destinatário ausente'], [2, 9, 'EMZ'], [2, 11, 'EMI']]
const abroad = [[0, 17, 'EMP'], [0, 20, 'EMA'], [1, 6, 'EMC'], [3, 8, 'EMG'], [3, 9, 'EMZ'], [3, 13, 'EMI']]
// ago = dias úteis desde a emissão; price = valor ilustrativo s/ IVA
const SCENARIOS = [
  { ago: 0, to: 'porto', status: 'pendente', kg: 2, price: 4.2, obs: 'Entregar na receção' },
  { ago: 0, to: 'lisboa', status: 'pendente', kg: 8, vol: 3, price: 7.9, extras: [FRAGILE] },
  { ago: 0, to: 'coimbra', status: 'pendente', kg: 1, price: 5.7, cod: 49.9 },
  { ago: 1, to: 'faro', status: 'entrada_rede', kg: 5, price: 5.6, path: transit },
  { ago: 1, to: 'madrid', status: 'entrada_rede', kg: 3, price: 11.4, path: [[0, 17, 'EMP'], [0, 20, 'EMA']], service: 'Internacional Expresso' },
  { ago: 1, to: 'braga', status: 'em_distribuicao', kg: 2, price: 4.2, path: out, obs: 'Ligar antes de entregar' },
  { ago: 1, to: 'evora', status: 'em_distribuicao', kg: 4, price: 6.8, path: out, cod: 120 },
  { ago: 2, to: 'lisboa', status: 'incidencia', kg: 3, price: 4.9, path: [...out, [1, 15, 'EMH', 'Destinatário ausente']] },
  { ago: 3, to: 'porto', status: 'incidencia', kg: 6, price: 6.1, path: [...out, [1, 16, 'EMH', 'Morada incompleta: falta o andar']] },
  { ago: 4, to: 'coimbra', status: 'incidencia', kg: 2, price: 5.7, cod: 75, path: [...out, [1, 14, 'EMH', 'Destinatário recusou pagar a cobrança']] },
  { ago: 4, to: 'ponta', status: 'incidencia', kg: 7, price: 18.3, service: 'Expresso Ilhas', path: [...transit, [2, 10, 'EDF', 'A aguardar ligação aérea']] },
  { ago: 3, to: 'faro', status: 'incidencia', kg: 1, price: 4.2, path: [...transit, [1, 8, 'EMN', 'Encaminhado para outro centro']] },
  { ago: 8, to: 'braga', status: 'devolvido', kg: 2, price: 4.2, path: [...out, [1, 15, 'EMH', 'Envio recusado'], [2, 10, 'EMV'], [4, 11, 'EMM']] },
  { ago: 5, to: 'evora', status: 'cancelado', kg: 1, price: 4.2, obs: 'Encomenda anulada pelo comprador' },
  { ago: 3, to: 'lisboa', status: 'entregue', kg: 2, price: 4.2, path: delivered },
  { ago: 4, to: 'porto', status: 'entregue', kg: 12, vol: 2, price: 9.8, path: delivered, extras: [FRAGILE, SIGNED] },
  { ago: 5, to: 'coimbra', status: 'entregue', kg: 3, price: 6.4, path: delivered, cod: 89.9 },
  { ago: 6, to: 'faro', status: 'entregue', kg: 1, price: 4.2, path: second, obs: 'Entregue à segunda tentativa' },
  { ago: 7, to: 'funchal', status: 'entregue', kg: 5, price: 16.5, service: 'Expresso Ilhas', path: [...transit, [2, 8, 'EMG'], [2, 9, 'EMZ'], [2, 13, 'EMI']] },
  { ago: 9, to: 'paris', status: 'entregue', kg: 4, price: 19.9, service: 'Internacional Expresso', path: abroad },
  { ago: 10, to: 'madrid', status: 'entregue', kg: 2, price: 11.4, service: 'Internacional Expresso', path: abroad },
  { ago: 11, to: 'braga', status: 'entregue', kg: 9, price: 7.6, path: delivered, adjust: { action: 'shipment_weight_adjustment', previousWeightKg: 5, weightKg: 9, previousPrice: 5.6 } },
  { ago: 12, to: 'lisboa', status: 'entregue', kg: 3, price: 4.4, path: delivered, adjust: { action: 'shipment_price_adjustment', previousPrice: 4.9 } },
  { ago: 14, to: 'porto', status: 'entregue', kg: 2, price: 8.2, path: delivered, extras: [SATURDAY] },
  { ago: 15, to: 'evora', status: 'entregue', kg: 4, price: 7.1, path: delivered, cod: 35 },
]

function addWorkingDays(date, days) {
  const d = new Date(date), step = days < 0 ? -1 : 1
  const weekend = () => [0, 6].includes(d.getUTCDay())
  while (weekend()) d.setUTCDate(d.getUTCDate() - 1)
  for (let left = Math.abs(days); left > 0;) { d.setUTCDate(d.getUTCDate() + step); if (!weekend()) left-- }
  return d
}

function buildDemo(client, now = new Date()) {
  const rows = { shipments: [], audit_log: [], packages: [], tracking_events: [] }, scope = [client.tenant_id, client.id]
  // Códigos ZZ não existem em nenhuma transportadora; o bloco por cliente evita repetir números entre contas.
  const block = parseInt(uuid(...scope).slice(0, 5), 16) % 100000
  SCENARIOS.forEach((s, i) => {
    const n = i + 1, id = uuid(...scope, 'shipment', n), [zip4, zip3, city, country = 'PT'] = PLACES[s.to]
    const day = addWorkingDays(now, -s.ago), path = s.path || [], total = path.length + 1
    // Nada pode ficar no futuro quando o script corre de manhã.
    const at = (base, hour, position) => { const d = new Date(base); d.setUTCHours(hour, (n * 7) % 50, 0, 0); return new Date(Math.min(+d, +now - (total - position) * 300000)).toISOString() }
    const created = at(day, 9, 0), times = path.map(([days, hour], k) => at(addWorkingDays(day, days), hour, k + 1)), updated = times.at(-1) || created
    const row = {
      id, tenant_id: client.tenant_id, client_id: client.id, tracking_number: `DEMO-${client.code}-${String(n).padStart(2, '0')}`,
      carrier_tracking_number: `ZZ${String(block).padStart(5, '0')}${String(n).padStart(4, '0')}ZZ`, carrier_code: 'ctt', status: s.status, service_type: s.service || 'Expresso 24H',
      sender_name: client.name, sender_address: 'Rua de Exemplo 1, Guimarães', sender_zip4: '4800', sender_zip3: '019',
      recipient_name: `Cliente Exemplo ${n}`, recipient_address: `Rua de Exemplo ${n}, ${city}`, recipient_zip4: zip4, recipient_zip3: zip3,
      // Sem telefone nem email: os avisos automáticos não têm para onde enviar.
      recipient_phone: '', recipient_email: '', buy_price: 0, sell_price: s.price,
      // Já fechado: não pode entrar num fecho de manifesto real nos CTT.
      ctt_closed_at: created, created_at: created, updated_at: updated,
    }
    const audit = (key, action, created_at, details) => rows.audit_log.push({ id: uuid(...scope, key, n), tenant_id: client.tenant_id, action, created_at, details: { ...details, demo_fixture: TAG } })
    rows.shipments.push(row)
    audit('snapshot', 'shipment_data', created, { ...row, recipient_city: city, recipient_country: country, recipient_postal: zip3 ? `${zip4}-${zip3}` : zip4, weight_kg: s.kg, package_count: s.vol || 1,
      client_reference: `ENC-${1000 + n}`, observations: s.obs || '', is_cod: !!s.cod, cod_value: s.cod || 0, special_fees_description: s.extras ? JSON.stringify(s.extras.map(name => ({ name, amount: 1 }))) : null,
      // Fora do saldo pré-pago (client_wallet_snapshot ignora conta_corrente).
      billing_type: 'conta_corrente' })
    rows.packages.push({ id: uuid(...scope, 'package', n), tenant_id: client.tenant_id, shipment_id: id, weight_g: s.kg * 1000, dimensions: { length_cm: 30, width_cm: 20, height_cm: 15, unit: 'cm' } })
    path.forEach(([, , code, note], k) => rows.tracking_events.push({ id: uuid(...scope, 'event', n, k), tenant_id: client.tenant_id, shipment_id: id, event_code: code, description: `${EVENTS[code]}${note ? ` | Razão: ${note}` : ''} (${k < 3 ? 'Guimarães' : city})`, timestamp: times[k], created_at: times[k] }))
    if (s.adjust) { const { action, ...values } = s.adjust; audit('adjustment', action, updated, { ...values, shipment_id: id, client_id: client.id, price: s.price, difference: Math.round((s.price - values.previousPrice) * 100) / 100 }) }
  })
  return rows
}

async function run(db, code, mode, now = new Date()) {
  const check = async query => { const r = await query; if (r.error) throw Error(r.error.message); return r.data }
  if (!/^CL\d+$/.test(code || '')) throw Error('Indique o código do cliente, por exemplo CL940.')
  const found = await check(db.from('audit_log').select('tenant_id,details,created_at').eq('action', 'client_data').eq('details->>code', code).order('created_at', { ascending: false }))
  const accounts = new Set(found.map(p => `${p.tenant_id}:${p.details.id}`))
  if (accounts.size !== 1) throw Error(`Encontrei ${accounts.size} contas com o código ${code}; nada foi alterado.`)
  const { tenant_id } = found[0], id = found[0].details.id
  const [profile] = await check(db.from('audit_log').select('details,created_at').eq('tenant_id', tenant_id).eq('action', 'client_data').eq('details->>id', id).order('created_at', { ascending: false }).limit(1))
  if (profile.details.code !== code) throw Error(`A conta já não usa o código ${code}; nada foi alterado.`)
  const client = { id, tenant_id, code, name: profile.details.short_name || profile.details.legal_name || 'Cliente' }
  const demo = buildDemo(client, now), ids = demo.shipments.map(s => s.id)
  const existing = await check(db.from('shipments').select('id,billing_statement_id').eq('tenant_id', tenant_id).eq('client_id', id).in('id', ids))
  const summary = { conta: `${code} · ${client.name}`, envios: ids.length, estados: demo.shipments.reduce((all, s) => ({ ...all, [s.status]: (all[s.status] || 0) + 1 }), {}), jaExistem: existing.length }

  if (mode === 'remove') {
    if (existing.some(s => s.billing_statement_id)) throw Error('Há envios de exemplo já associados a uma fatura; nada foi apagado.')
    const own = table => db.from(table).delete().eq('tenant_id', tenant_id)
    // As mensagens são criadas pela própria base de dados para incidências e ajustes de peso.
    const keys = [...ids.map(x => `incident:${x}:%`), ...demo.audit_log.map(a => `weight:${a.id}`)]
    for (const key of keys) await check(own('client_messages').eq('client_id', id).like('source_key', key))
    for (const table of ['tracking_events', 'packages']) await check(own(table).in('shipment_id', ids))
    await check(own('shipments').eq('client_id', id).in('id', ids))
    await check(own('audit_log').in('id', demo.audit_log.map(a => a.id)))
    return { ...summary, feito: 'apagado' }
  }
  // Em conta corrente a faturação automática emitiria uma fatura Moloni verdadeira destes envios.
  if (profile.details.billing_type !== 'pay_as_you_go') throw Error(`${code} não está em Pré-pagamento: os envios de exemplo seriam faturados a sério no Moloni. Mude a ficha para Pré-pagamento e repita.`)
  const wallet = await check(db.rpc('client_wallet_snapshot', { p_tenant: tenant_id, p_client: id }))
  summary.saldo = Number(wallet.balance)
  if (!(summary.saldo <= 0)) summary.aviso = 'A conta tem saldo: quem entrar consegue emitir guias reais.'
  if (mode !== 'apply') return { ...summary, feito: 'nada (simulação)' }
  if (existing.length) throw Error('Os envios de exemplo já existem nesta conta. Use --remove antes de criar de novo.')
  for (const table of ['shipments', 'audit_log', 'packages', 'tracking_events']) {
    try { await check(db.from(table).insert(demo[table])) }
    catch (error) { throw Error(`Falhou em ${table}: ${error.message}. Corra com --remove para limpar o que ficou a meio.`) }
  }
  return { ...summary, feito: 'criado' }
}

module.exports = { buildDemo, run }
if (require.main === module) {
  const flags = process.argv.slice(3)
  if (flags.length > 1 || flags.some(f => !['--apply', '--remove'].includes(f))) { console.error('Opção inválida. Use --apply ou --remove.'); process.exit(1) }
  const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } })
  run(db, process.argv[2], flags[0]?.slice(2)).then(r => console.log(JSON.stringify(r, null, 2))).catch(e => { console.error(e.message); process.exitCode = 1 })
}
