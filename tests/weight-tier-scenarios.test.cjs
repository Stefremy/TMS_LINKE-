// Scenarios agreed with ops (2026-12-02): bulk guias go out at a default weight; CTT reweighs and the
// price only moves when the reading crosses into another tier of THAT client's own table.
// Updated 2026-12-04 (boss decision): it moves both ways; a lighter tier credits the difference back.
const {test}=require('node:test')
const assert=require('node:assert/strict')
const {createLoader}=require('./helpers/load-typescript.cjs')
const load=createLoader({})
const {captureWeightPricingBasis,planWeightAdjustment}=load('lib/billing/carrier-weight-pricing.ts')
const {calculateShipmentPrice}=load('lib/pricing/calculate-shipment-price.ts')

const tier=(max,price,cost)=>({id:String(max),label:`Até ${max} kg`,weight_max:max,sell_price:price,cost_price:cost,margin_pct:20,enabled:true})
const service={id:'svc',name:'CTT Expresso',is_active:true,fuel_surcharge_pct:10,
  zones:[{zone_code:'PT-CONT',zone_name:'Continente',tiers:[tier(3,4,2),tier(10,7,4),tier(30,12,8)]}]}
const ladder=(...tiers)=>({pricing:{service_weight_tiers:{'svc::PT-CONT':tiers.map(([max,price],i)=>({id:`t${i}`,label:`Até ${max} kg`,weight_max:max,sell_price:price}))}}})
const r2=n=>Math.round(n*100)/100

/** A shipment as emitted: price computed from the client's table at the declared weight, basis frozen. */
function emitted(client,declaredKg,extras=0){
  const basis=captureWeightPricingBasis(client,service,'PT','4800-001')
  const q=calculateShipmentPrice(declaredKg,basis.client,[basis.service],'PT','4800-001',{requireConfiguredTariff:true})
  return {basis,previousWeightKg:declaredKg,sellPrice:r2(q.sellPrice+extras),buyPrice:q.buyPrice,basePrice:q.basePrice,fuelAmount:q.fuelSurchargeAmount,specialAmount:extras}
}
const reweigh=(shipment,kg)=>planWeightAdjustment({...shipment,weightKg:kg})

test('table starting at 3 kg: 1 kg declared, CTT reads 2 kg or exactly 3 kg → same price, nothing happens',()=>{
  const s=emitted({},1)
  for(const kg of [1.2,2,2.999,3]) assert.equal(reweigh(s,kg),null,`${kg} kg stays in the first tier`)
})
test('crossing the first tier moves to the next one, with fuel recalculated',()=>{
  const p=reweigh(emitted({},1),3.001)
  assert.equal(p.tier,'Até 10 kg');assert.equal(p.basePrice,7);assert.equal(p.fuelAmount,0.7);assert.equal(p.price,7.7);assert.equal(p.difference,3.3)
  assert.equal(reweigh(emitted({},1),12).tier,'Até 30 kg','a jump over several tiers lands on the right one')
})
test('lighter readings credit back only when they drop to a cheaper tier',()=>{
  const heavy=emitted({},5)
  assert.equal(reweigh(heavy,4),null,'4 kg stays in the same tier')
  for(const kg of [3,1,0.2]){const p=reweigh(heavy,kg);assert.equal(p.tier,'Até 3 kg');assert.equal(p.price,4.4);assert.equal(p.difference,-3.3)}
})
test('each client is repriced on their own table: same box, same reading, different outcome',()=>{
  const a=ladder([5,4.5],[20,9])            // first tier up to 5 kg
  const b=ladder([1,3],[3,5],[20,10])       // first tier up to 1 kg
  assert.equal(reweigh(emitted(a,1),4),null,'client A: 4 kg is still inside its first tier')
  const pb=reweigh(emitted(b,1),4)
  assert.equal(pb.tier,'Até 20 kg');assert.equal(pb.basePrice,10);assert.equal(pb.previousPrice,3.3);assert.equal(pb.price,11)
  const pb2=reweigh(emitted(b,1),2)
  assert.equal(pb2.tier,'Até 3 kg');assert.equal(pb2.price,5.5,'client B already pays more from 1 kg up')
})
test('client table changed after emission: the reweigh still uses the table of the day',()=>{
  const client=ladder([3,4],[10,7])
  const s=emitted(client,1)
  client.pricing.service_weight_tiers['svc::PT-CONT'][1].sell_price=50
  assert.equal(reweigh(s,5).basePrice,7)
})
test('extras (e.g. COD fee) are kept on top and never repriced by weight',()=>{
  const p=reweigh(emitted({},1,1.5),5)
  assert.equal(p.previousPrice,5.9);assert.equal(p.price,9.2);assert.equal(p.difference,3.3)
})
test('a reading above the whole table fails closed instead of guessing a price',()=>{
  assert.throws(()=>reweigh(emitted(ladder([3,4],[10,7]),1),15),/escalão personalizado|Tarifa não configurada/)
})
