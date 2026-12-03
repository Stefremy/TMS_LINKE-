const test=require('node:test'),assert=require('node:assert/strict')
const {createLoader}=require('./helpers/load-typescript.cjs'),{fakeSupabase}=require('./helpers/fake-supabase.cjs')
// Production has no servicos_linke table: pricing must read services from audit_log without first requesting the table.
const T='11111111-1111-1111-1111-111111111111',C='22222222-2222-4222-8222-222222222222'
test('pricing skips the missing servicos_linke table and still finds the service in audit_log',async()=>{
 const service={id:'srv-1',name:'Standard',is_active:true}
 const db=fakeSupabase({clients:[{id:C,tenant_id:T,is_active:true}],audit_log:[{tenant_id:T,action:'servicos_linke_data',details:service,created_at:'2026-12-01'}]})
 db.client.rpc=async name=>name==='linke_schema_capabilities'?{data:{servicos_linke:false},error:null}:{data:null,error:null}
 const load=createLoader({'@/lib/pricing/standard-special-fees':{loadStandardSpecialFees:async()=>({fees:[],fuelSurchargePct:0})}})
 const {loadShipmentPricingContext}=load('lib/pricing/shipment-pricing-context.ts')
 const res=await loadShipmentPricingContext(db.client,{tenant_id:T,role:'employee'},C,{serviceId:'srv-1'})
 assert.equal(res.service.id,'srv-1')
 assert.ok(!db.queries.some(q=>q.table==='servicos_linke'),'no request to the missing table')
})
