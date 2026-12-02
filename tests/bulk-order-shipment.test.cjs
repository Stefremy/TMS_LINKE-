const {test}=require('node:test')
const assert=require('node:assert/strict')
const {createLoader}=require('./helpers/load-typescript.cjs')
const load=createLoader({react:{useMemo:fn=>fn()},zod:require('zod')})
const {bulkOrderShipment,canBulkShip}=load('lib/ecommerce/bulk-order-shipment.ts')

const tier={id:'t',label:'Até 30 kg',weight_max:30,sell_price:5,cost_price:2,margin_pct:25,enabled:true}
const service={id:'std',code:'LK-DD-STD',name:'CTT Expresso',carrier_group:'ctt',webservice_service_code:'EMSF056.01',is_active:true,fuel_surcharge_pct:10,
  zones:[{zone_code:'PT-CONT',tiers:[tier]},{zone_code:'PT-ILHAS',tiers:[{...tier,sell_price:15}]}]}
const codFee={special_service_code:'cod',special_service_name:'Cobrança',fee_type:'fixed',fixed_value:1,is_enabled:true}
const client={id:'c',short_name:'Loja',address:'Rua 1',city:'Porto',postal_code:'4000-001',phone:'910000000',is_active:true,
  assigned_linke_service_ids:['std'],pricing:{standard_fuel_surcharge_pct:0,special_services_fees:[codFee]}}
const order={order_number:'#7838',customer_name:'Ana',customer_phone:'912345678',shipping_address:'Rua 2',shipping_city:'Aveiro',
  shipping_postal:'3800-189',shipping_country:'PT',line_items:[{name:'Casaco - Cinza, L',quantity:1}],is_cod:false,cod_amount:0}
const run=(o={},opts={})=>bulkOrderShipment({...order,...o},{client,services:[service],serviceId:'std',weightKg:1,...opts})

test('a mainland order becomes the same payload the single form submits',()=>{
  const r=run()
  assert.equal(r.error,undefined)
  assert.equal(r.values.recipientPostal,'3800-189');assert.equal(r.values.serviceId,'std');assert.equal(r.values.weightKg,1)
  assert.equal(r.values.observations,'Casaco-Cinza,L');assert.equal(r.values.reference,'#7838');assert.equal(r.values.senderName,'Loja')
  assert.equal(r.values.codValue,0);assert.deepEqual(r.values.selectedSpecialServices,[])
  assert.equal(r.price,5)
})
test('islands, abroad and already-shipped orders never go in bulk',()=>{
  for(const o of [{shipping_postal:'9900-144'},{shipping_postal:'9560-313'},{shipping_country:'ES',shipping_postal:'28001'},{tracking_number:'EA1PT'}]){
    assert.equal(canBulkShip({...order,...o}),false);assert.ok(run(o).error)
  }
  assert.equal(canBulkShip(order),true)
})
test('cash on delivery is kept, or the order is refused, never silently dropped',()=>{
  const r=run({is_cod:true,cod_amount:39.9})
  assert.equal(r.values.codValue,39.9);assert.deepEqual(r.values.selectedSpecialServices,['cod'])
  const noFee=bulkOrderShipment({...order,is_cod:true,cod_amount:39.9},{client:{...client,pricing:{special_services_fees:[{...codFee,is_enabled:false}]}},services:[service],serviceId:'std',weightKg:1})
  assert.match(noFee.error,/cobrança/i)
})
test('store weight wins over the batch default; unavailable services are reported',()=>{
  assert.equal(run({total_weight_kg:2.5}).values.weightKg,2.5)
  assert.ok(run({},{serviceId:'missing'}).error)
})

// Edge cases seen in real store data: every order either becomes a payload the server accepts, or is
// reported before emission. Nothing should only fail after the user pressed "Emitir".
const {shipmentFormSchema}=load('components/shipments/form/schema.ts')
const serverAccepts=r=>r.values&&shipmentFormSchema.safeParse(r.values).success
test('postcodes typed without dash or with spaces are handled, islands still excluded',()=>{
  for(const p of ['3800189',' 3800-189 ']){const r=run({shipping_postal:p});assert.ok(r.error||serverAccepts(r),`${p}: ${r.error}`)}
  for(const p of [' 9500-100','9500100']) assert.equal(canBulkShip({...order,shipping_postal:p}),false,p)
})
test('an empty or lowercase country is treated as Portugal',()=>{
  assert.ok(serverAccepts(run({shipping_country:''})));assert.ok(serverAccepts(run({shipping_country:'pt'})))
})
test('orders the server would reject are reported up front, not after emitting',()=>{
  const cases={
    'no phone and no email':{customer_phone:'',customer_email:''},
    'name over 100 characters':{customer_name:'A'.repeat(120)},
    'address over 200 characters':{shipping_address:'Rua '.repeat(60)},
    'invalid phone':{customer_phone:'abc'},
    'invalid email, no phone':{customer_phone:'',customer_email:'not-an-email'},
  }
  for(const [label,o] of Object.entries(cases)){const r=run(o);assert.ok(r.error||serverAccepts(r),`${label} would fail on the server`)}
})
test('a store profile without a sender postcode blocks every order up front',()=>{
  const r=bulkOrderShipment(order,{client:{...client,postal_code:''},services:[service],serviceId:'std',weightKg:1})
  assert.ok(r.error||serverAccepts(r),'missing sender data would fail on the server')
})
test('Correos services carry cash on delivery with their own code',()=>{
  const correos={...service,id:'cor',code:'LK-COR-72',name:'Correos Express',carrier_group:'correos',webservice_service_code:'93'}
  const c={...client,assigned_linke_service_ids:['cor'],pricing:{standard_fuel_surcharge_pct:0,special_services_fees:[{...codFee,special_service_code:'correos_cod'}]}}
  const r=bulkOrderShipment({...order,is_cod:true,cod_amount:20},{client:c,services:[correos],serviceId:'cor',weightKg:1})
  assert.equal(r.error,undefined);assert.deepEqual(r.values.selectedSpecialServices,['correos_cod']);assert.equal(r.values.codValue,20)
})
test('a zero or missing store weight falls back to the batch default; observations stay within 500',()=>{
  assert.equal(run({total_weight_kg:0}).values.weightKg,1)
  const r=run({line_items:Array.from({length:60},(_,i)=>({name:`Artigo comprido número ${i}`,quantity:2}))})
  assert.ok(r.values.observations.length<=500);assert.ok(r.values.observations.startsWith('2xArtigo'))
})
test('Portuguese postcodes without dash are normalised for the carrier',()=>{
  assert.equal(run({shipping_postal:'3800189'}).values.recipientPostal,'3800-189')
  assert.equal(run({shipping_postal:' 3800 189 '}).values.recipientPostal,'3800-189')
})
test('Spain and any other country never go in bulk, only mainland Portugal',()=>{
  for(const o of [{shipping_country:'ES',shipping_postal:'28001'},{shipping_country:'es',shipping_postal:'07001'},{shipping_country:'FR',shipping_postal:'75001'},{shipping_country:'DE',shipping_postal:'10115'}]){
    assert.equal(canBulkShip({...order,...o}),false,o.shipping_country);assert.match(run(o).error,/Espanha/)
  }
})
