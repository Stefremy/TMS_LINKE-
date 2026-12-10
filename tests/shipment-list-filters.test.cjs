const test=require('node:test')
const assert=require('node:assert/strict')
const {createLoader}=require('./helpers/load-typescript.cjs')
const {fakeSupabase}=require('./helpers/fake-supabase.cjs')
const pure=createLoader({})('lib/services/shipments/shipment-list-filters.ts')
const {EMPTY_SHIPMENT_FILTERS:empty,matchesShipmentListFilters:match,shipmentFiltersError,shipmentListQuery,readShipmentListFilters}=pure
const row={id:'a',service_type:'Guia DD',carrier_code:'ctt',status:'em_transito',recipient_country:'PT',recipient_postal:'4000-001',created_at:'2026-10-28T23:30:00Z',updated_at:'2026-10-29T10:00:00Z',picked_up_at:'2026-10-29T09:00:00Z',is_return:false,recipient_name:'Álvaro',driver_id:'d1',driver_name:'João'}
test('all filters intersect, support carrier exclusion, and keep missing-driver and return types distinct',()=>{
 assert.equal(match(row,{...empty,service:'Guia DD',carrier:'ctt',context:'mainland',type:'shipment',driver:'d1'}),true)
 for(const filters of [{service:'Guia DB'},{carrier:'ctt',carrierOp:'neq'},{context:'islands'},{type:'return'},{driver:'d2'}])assert.equal(match(row,{...empty,...filters}),false)
 assert.equal(match({...row,driver_id:undefined,driver_name:undefined},{...empty,driver:'__none__'}),true)
 assert.equal(match({...row,recipient_country:'ES',recipient_postal:'07001'},{...empty,context:'spain'}),true)
 assert.equal(match({...row,recipient_country:'BE',is_return:true},{...empty,context:'international',type:'return'}),true)
 assert.equal(match(row,empty,'alvaro','Em Trânsito'),true)
 assert.equal(match(row,empty,'alvaro','Entregue'),false)
 // Cancelled shipments are labelled "Anulado"; the Cancelado tab must still find them.
 for(const status of ['cancelado','anulado'])assert.equal(match({...row,status},empty,'','Cancelado'),true)
 assert.equal(match(row,empty,'','Cancelado'),false)
})
test('client filter keeps shipments of any chosen client and survives the URL roundtrip',()=>{
 assert.equal(match({...row,client_id:'c1'},{...empty,client:'c1'}),true)
 assert.equal(match({...row,client_id:'c2'},{...empty,client:'c1,c2'}),true)
 assert.equal(match({...row,client_id:'c3'},{...empty,client:'c1,c2'}),false)
 assert.equal(match({...row,client_id:null},{...empty,client:'c1'}),false)
 const filters={...empty,client:'c1,c2'}
 assert.deepEqual(readShipmentListFilters(Object.fromEntries(new URLSearchParams(shipmentListQuery(filters,'','Todos')))),filters)
})
test('date ranges are inclusive in Lisbon, use the selected field, and never treat label creation as collection',()=>{
 assert.equal(match(row,{...empty,dateFrom:'2026-10-29',dateTo:'2026-10-29'}),true)
 assert.equal(match({...row,picked_up_at:null},{...empty,dateFrom:'2026-10-29'}),false)
 // Portugal summer time: 23:30 UTC belongs to the next calendar day in Lisbon.
 assert.equal(match({...row,created_at:'2026-07-01T23:30:00Z'},{...empty,dateField:'created',dateFrom:'2026-07-02',dateTo:'2026-07-02'}),true)
 assert.equal(match(row,{...empty,dateField:'created',dateFrom:'2026-10-29'}),false)
 assert.equal(match(row,{...empty,dateField:'updated',dateTo:'2026-10-29'}),true)
 assert.ok(shipmentFiltersError({...empty,dateFrom:'2026-10-30',dateTo:'2026-10-29'}))
 assert.ok(shipmentFiltersError({...empty,dateFrom:'2026-02-30'}))
})
test('query roundtrip preserves all active filters and resets page without losing zeroes or accented values',()=>{
 const filters={...empty,dateField:'created',dateFrom:'2026-10-01',dateTo:'2026-10-29',service:'Guia DD · Ilhas',carrier:'ctt',carrierOp:'neq',context:'islands',type:'return',driver:'d1',country:'PT',originPostal:'4800',destinationPostal:'9000-001',extras:'cod,fragil'}
 const query=shipmentListQuery(filters,'CE123PT','Entregue')
 assert.deepEqual(readShipmentListFilters(Object.fromEntries(new URLSearchParams(query))),filters)
 assert.equal(new URLSearchParams(query).has('page'),false)
})
const TENANT='t1',CLIENT='c1'
function harness({rows=[],snapshots=[],events=[],ctx={tenant_id:TENANT,role:'employee'},failure}={}){
 const db=fakeSupabase({shipments:rows,audit_log:snapshots,tracking_events:events},failure)
 const load=createLoader({
  '@/lib/supabase/server':{createAdminClient:()=>db.client},'@/lib/auth/context':{requireUser:async()=>ctx},
  './shipment-fetcher':{SHIPMENT_LIST_COLUMNS:'id,tenant_id,client_id,service_type,carrier_code,status,created_at,updated_at,recipient_name,tracking_number'},
  './shipment-parcel-summaries':{loadShipmentParcelSummaries:async()=>new Map()},
 })
 return{db,load:load('lib/services/shipments/filtered-shipment-list.ts').loadFilteredShipmentPage}
}
const native=(id,extra={})=>({id,tenant_id:TENANT,client_id:CLIENT,service_type:'DD',status:'pendente',created_at:'2026-10-29T10:00:00Z',carrier_code:'ctt',...extra})
const snapshot=(id,details,tenant=TENANT)=>({id:`audit-${id}`,tenant_id:tenant,action:'shipment_data',created_at:'2026-10-29T10:00:00Z',details:{id,...details}})
test('global filtering reaches later database batches and happens before pagination with exact totals and complete facets',async()=>{
 const rows=Array.from({length:1005},(_,i)=>native(String(i).padStart(4,'0'),{service_type:i<1000?'DD':'DB'}))
 const h=harness({rows})
 const result=await h.load({page:2,pageSize:2,filters:{...empty,service:'DB'}})
 assert.equal(result.total,5);assert.equal(result.totalPages,3)
 assert.deepEqual(result.data.map(s=>s.id),['1002','1003'])
 assert.deepEqual(result.facets.services,['DB','DD'])
 const nativeReads=h.db.queries.filter(q=>q.table==='shipments')
 assert.deepEqual(nativeReads.map(q=>q.range),[[0,999],[1000,1999]])
 assert.ok(nativeReads.every(q=>q.filters.some(f=>f.field==='tenant_id'&&f.value===TENANT)))
})
test('metadata is scoped to authorized rows; newest snapshot wins and PDFs are not requested',async()=>{
 const h=harness({ctx:{tenant_id:TENANT,role:'client',client_id:CLIENT},rows:[native('a'),native('other-client',{client_id:'c2'}),native('foreign',{tenant_id:'t2'})],snapshots:[
  {...snapshot('a',{recipient_country:'PT',recipient_postal:'9000-001',is_return:true}),created_at:'2026-10-29T11:00:00Z'},
  snapshot('a',{recipient_country:'BE',is_return:false}),snapshot('a',{recipient_country:'ES'},'t2'),snapshot('other-client',{recipient_country:'ES'}),
 ]})
 const result=await h.load({filters:{...empty,context:'islands',type:'return'}})
 assert.deepEqual(result.data.map(s=>s.id),['a'])
 for(const q of h.db.queries.filter(q=>q.table==='audit_log')){
  assert.ok(q.filters.some(f=>f.field==='tenant_id'&&f.value===TENANT))
  assert.ok(q.filters.some(f=>f.field==='details->>id'&&f.value.length===1&&f.value[0]==='a'))
  assert.doesNotMatch(q.projection,/ctt_label|base64|credentials|\*/)
 }
})
test('pickup filtering uses the earliest confirmed collection, not arrival scans or a later duplicate',async()=>{
 const h=harness({rows:[native('a'),native('b'),native('c')],events:[
  {id:'arrival',tenant_id:TENANT,shipment_id:'a',event_code:'EMO',timestamp:'2026-10-29T10:00:00Z'},
  {id:'first',tenant_id:TENANT,shipment_id:'b',event_code:'EMP',timestamp:'2026-10-28T10:00:00Z'},
  {id:'again',tenant_id:TENANT,shipment_id:'b',event_code:'EMP',timestamp:'2026-10-29T10:00:00Z'},
  {id:'ok',tenant_id:TENANT,shipment_id:'c',event_code:'EMP',timestamp:'2026-10-29T10:00:00Z'},
 ]})
 const result=await h.load({filters:{...empty,dateFrom:'2026-10-29',dateTo:'2026-10-29'}})
 assert.deepEqual(result.data.map(s=>s.id),['c'])
 assert.equal(result.total,1)
})
test('invalid ranges return a clear error; database failures cannot silently broaden or partially return the results',async()=>{
 const h=harness({rows:[native('a')]})
 const invalid=await h.load({filters:{...empty,dateFrom:'2026-10-30',dateTo:'2026-10-29'}})
 assert.equal(invalid.total,0);assert.match(invalid.filterError,/posterior/)
 const failed=harness({rows:[native('a')],failure:q=>q.table==='audit_log'?{message:'offline'}:null})
 await assert.rejects(failed.load(),/Não foi possível/)
})

test('legacy Correos shipments use the same carrier identity as the displayed list',()=>{
 for(const legacy of [{carrier_code:undefined,service_type:'Correos Paq 24'},{carrier_code:undefined,tracking_number:'1234567890123456'},{carrier_code:'correos_express'}]){
  assert.equal(match({...row,...legacy},{...empty,carrier:'correos'}),true)
  assert.equal(match({...row,...legacy},{...empty,carrier:'ctt'}),false)
 }
})
test('search finds recipient and sender phones regardless of spaces or the +351 prefix',()=>{
 const phoned={...row,recipient_phone:'+351 912 345 678',sender_phone:'253000111'}
 for(const q of ['912345678','912 345 678','+351912345678','00351 912345678','345678','253 000 111'])assert.equal(match(phoned,empty,q),true,q)
 for(const q of ['913345678','4567','abc912345678'])assert.equal(match(phoned,empty,q),false,q)
 assert.equal(match({...phoned,recipient_phone:'912345678'},empty,'+351 912 345 678'),true)
 assert.equal(match(phoned,empty,'912345678','Entregue'),false) // os outros filtros continuam a aplicar-se
})
test('default view and status tabs read only the page in full and return exactly what the full scan returns',async()=>{
 const statuses=['pendente','rascunho','entrada_rede','recolhido','em_transito','em_distribuicao','entregue','incidencia','devolvido','cancelado']
 const rows=Array.from({length:130},(_,i)=>native(`s${String(i).padStart(3,'0')}`,{
  status:statuses[i%statuses.length],
  created_at:`2026-10-${String(1+(i%28)).padStart(2,'0')}T10:00:00Z`, // repeated dates: the id breaks ties
  service_type:i%3?'DD':'DB',...(i%10===0?{carrier_code:undefined,tracking_number:'1234567890123456'}:{})}))
 const snapshots=[
  {...snapshot('s001',{driver_id:'d-old',driver_name:'Antigo'}),created_at:'2026-10-01T09:00:00Z'},
  {...snapshot('s001',{driver_id:'d1',driver_name:'João',recipient_country:'PT',recipient_postal:'9000-001'}),created_at:'2026-10-02T09:00:00Z'},
  snapshot('s050',{driver_id:'d2',driver_name:'Rita'}),snapshot('gone',{driver_id:'d3',driver_name:'Apagado'}),
 ]
 const everything={...empty,carrierOp:'neq'} // no carrier chosen: matches every row but forces the full scan
 const cases=[[undefined,1,50],[undefined,2,50],[undefined,3,50],[undefined,9,50],[undefined,1,200],
  ...['Todos','Pendente','Em Trânsito','Em Distribuição','Entregue','Incidência','Devolvido','Cancelado','Entregue (PUDO)'].map(st=>[st,1,50]),['Em Trânsito',2,10]]
 for(const [status,page,pageSize] of cases){
  const fast=harness({rows,snapshots}),full=harness({rows,snapshots})
  const a=await fast.load({page,pageSize,status}),b=await full.load({page,pageSize,status,filters:everything})
  const label=`${status} page ${page}`
  assert.deepEqual(a.data,b.data,label);assert.deepEqual([a.total,a.page,a.totalPages],[b.total,b.page,b.totalPages],label)
  assert.deepEqual(a.facets,b.facets,label)
  if(['Pendente','Em Trânsito','Entregue','Devolvido','Cancelado'].includes(status))assert.ok(a.total>0,label) // a real comparison, not two empty lists
  // Only the page is read in full and enriched.
  const fullReads=fast.db.queries.filter(q=>q.table==='shipments'&&q.projection?.includes('recipient_name'))
  assert.ok(fullReads.length<=1,label)
  for(const q of fullReads)assert.ok(q.filters.find(f=>f.field==='id').value.length<=pageSize,label)
  for(const q of fast.db.queries.filter(q=>q.table==='audit_log'&&q.filters.some(f=>f.field==='details->>id')))assert.ok(q.filters.find(f=>f.field==='details->>id').value.length<=pageSize,label)
 }
})
test('country, origin and destination postal codes filter by the start of the code, with or without the dash',()=>{
 const r={...row,sender_zip4:'4800',sender_zip3:'123',recipient_zip4:'4000',recipient_zip3:'001'}
 for(const f of [{country:'PT'},{originPostal:'48'},{originPostal:'4800-123'},{destinationPostal:'4000 001'},{originPostal:'4800',destinationPostal:'4000'}])assert.equal(match(r,{...empty,...f}),true,JSON.stringify(f))
 for(const f of [{country:'ES'},{originPostal:'4000'},{destinationPostal:'4800'}])assert.equal(match(r,{...empty,...f}),false,JSON.stringify(f))
 assert.equal(match({...row,recipient_country:'ES',recipient_postal:'28001'},{...empty,country:'ES',destinationPostal:'28'}),true)
})
test('extras filter needs every chosen extra; search reads reference and observações; another client snapshot never counts',async()=>{
 const {DEFAULT_STANDARD_SPECIAL_FEES:fees}=createLoader({})('lib/pricing/special-fee-catalogue.ts')
 const fee=fees.find(f=>!/cod$/.test(f.special_service_code)),key=fee.special_service_code.replace(/^correos_/,'')
 const paid=JSON.stringify([{name:fee.special_service_name,amount:1}])
 const data={rows:['a','b','c'].map(id=>native(id)),snapshots:[snapshot('a',{client_id:CLIENT,special_fees_description:paid,cod_value:10,observations:'Ligar antes',client_reference:'ENC-77'}),
  snapshot('b',{client_id:CLIENT,special_fees_description:paid}),snapshot('c',{client_id:'other',special_fees_description:paid,cod_value:5,observations:'Ligar antes'})]}
 const ids=async o=>(await harness(data).load(o)).data.map(s=>s.id)
 assert.deepEqual(await ids({filters:{...empty,extras:key}}),['a','b'])
 assert.deepEqual(await ids({filters:{...empty,extras:`${key},cod`}}),['a'])
 assert.deepEqual(await ids({search:'ligar'}),['a'])
 assert.deepEqual(await ids({search:'enc-77'}),['a'])
})
test('without the database function a plain search still works, and the extras filter fails instead of showing a wrong list',async()=>{
 const h=harness({rows:[native('a',{recipient_name:'Rita'})]}),rpc=h.db.client.rpc
 h.db.client.rpc=async(name,p)=>name==='shipment_list_details'?{data:null,error:{message:'missing'}}:rpc(name,p)
 assert.equal((await h.load({search:'rita'})).total,1)
 await assert.rejects(h.load({filters:{...empty,extras:'cod'}}),/serviços extra/)
})
test('pickup dates of a long list are read in requests of at most 200 shipments',async()=>{
 const {loadShipmentPickupDates}=createLoader({})('lib/services/shipments/shipment-pickup-dates.ts')
 const ids=Array.from({length:450},(_,i)=>`s${i}`)
 const db=fakeSupabase({tracking_events:['s0','s449'].map(id=>({id,tenant_id:TENANT,shipment_id:id,event_code:'EMP',timestamp:'2026-10-29T10:00:00Z'}))})
 assert.deepEqual([...(await loadShipmentPickupDates(db.client,TENANT,ids)).keys()],['s0','s449'])
 assert.deepEqual(db.queries.map(q=>q.filters.find(f=>f.field==='shipment_id').value.length).sort(),[200,200,50])
})

test('a CTT parcel waiting at a Ponto CTT (EMW) is listed under PUDO, not Em Trânsito',()=>{
 for(const sub of ['emw','chegada à estação de depósito (ponto ctt monte da caparica i)']){
  const atPoint={...row,status:'entrada_rede',ops_substatus:sub}
  assert.equal(match(atPoint,empty,'','PUDO'),true)
  assert.equal(match(atPoint,empty,'','Em Trânsito'),false)
 }
 assert.equal(match({...row,status:'entregue',ops_substatus:'emw'},empty,'','PUDO'),false)
 assert.equal(match({...row,ops_substatus:'emj'},empty,'','PUDO'),false)
})

test('the default Ops page carries Frágil and Back so the list can show their icons',async()=>{
 const fees=JSON.stringify([{name:'Fragil (Tratamento Diferenciado Frágil)',amount:1.5},{name:'Back (Devolução ao Remetente)',amount:0.5}])
 const h=harness({rows:[native('a'),native('b')],snapshots:[snapshot('a',{client_id:CLIENT,special_fees_description:fees}),snapshot('b',{client_id:CLIENT})]})
 const result=await h.load({})
 assert.deepEqual(result.data.find(s=>s.id==='a').extra_services.sort(),['back','fragil'])
 assert.deepEqual(result.data.find(s=>s.id==='b').extra_services,[])
})
