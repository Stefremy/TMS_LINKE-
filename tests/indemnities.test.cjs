const test=require('node:test'),assert=require('node:assert/strict')
const {createLoader}=require('./helpers/load-typescript.cjs'),{fakeSupabase}=require('./helpers/fake-supabase.cjs')
const TENANT='11111111-1111-1111-1111-111111111111',CLIENT='22222222-2222-2222-2222-222222222222',OTHER='33333333-3333-4333-8333-333333333333',OP='44444444-4444-4444-8444-444444444444'
const ctx={tenant_id:TENANT,user:{id:'staff-1'}}
const input={clientId:CLIENT,tracking:'da123456789pt',amount:45.9,reason:'Encomenda extraviada',incidentDate:'2026-11-20'}

function harness() {
 const tables={audit_log:[],shipments:[{id:'ship-1',tenant_id:TENANT,client_id:CLIENT,tracking_number:'DA123456789PT'},{id:'ship-2',tenant_id:TENANT,client_id:OTHER,tracking_number:'DB999PT'}]}
 const db=fakeSupabase(tables,undefined,{persistInserts:true}).createAdminClient()
 return {tables,db,lib:createLoader({})('lib/billing/indemnities.ts')}
}

test('an indemnity is tied to a shipment of that client and stored once per request',async()=>{
 const h=harness()
 const record=await h.lib.createIndemnity(h.db,ctx,OP,input,'Loja A')
 assert.equal(record.state,'pending');assert.equal(record.amount_cents,4590);assert.equal(record.shipment_id,'ship-1');assert.equal(record.tracking,'DA123456789PT')
 assert.equal((await h.lib.createIndemnity(h.db,ctx,OP,input,'Loja A')).id,OP)
 assert.equal(h.tables.audit_log.filter(r=>r.action==='client_indemnity').length,1)
 await assert.rejects(h.lib.createIndemnity(h.db,ctx,'55555555-5555-4555-8555-555555555555',{...input,tracking:'DB999PT'},'Loja A'),/pertence a outro cliente/)
})

test('old-platform shipments need the explicit flag, which can never hide a TMS shipment',async()=>{
 const h=harness(),ids=['66666666-6666-4666-8666-666666666661','66666666-6666-4666-8666-666666666662','66666666-6666-4666-8666-666666666663']
 await assert.rejects(h.lib.createIndemnity(h.db,ctx,ids[0],{...input,tracking:'OLD123'},'Loja A'),/marque «Envio fora do TMS»/)
 const old=await h.lib.createIndemnity(h.db,ctx,ids[1],{...input,tracking:'OLD123',outsideTms:true},'Loja A')
 assert.equal(old.outside_tms,true);assert.equal(old.shipment_id,null)
 await assert.rejects(h.lib.createIndemnity(h.db,ctx,ids[2],{...input,outsideTms:true},'Loja A'),/existe no TMS/)
})

test('someone without a Linke account can be indemnified by name, with an optional valid NIF',async()=>{
 const h=harness(),other={tracking:'DB999PT',amount:20,reason:'Destinatário recebeu caixa danificada',incidentDate:'2026-11-20'}
 const record=await h.lib.createIndemnity(h.db,ctx,'77777777-7777-4777-8777-777777777777',{...other,otherName:'Maria Silva',otherNif:'PT 503 504 564'},null)
 assert.equal(record.client_id,null);assert.equal(record.client_name,'Maria Silva');assert.equal(record.beneficiary_nif,'503504564');assert.equal(record.shipment_id,'ship-2')
 assert.throws(()=>h.lib.indemnityInput({...other,otherName:'Maria Silva',otherNif:'123456780'},'2026-12-09'),/não é válido/)
 assert.throws(()=>h.lib.indemnityInput({...other},'2026-12-09'),/nome do beneficiário/)
})

test('a pending indemnity is settled once; settled ones are final',async()=>{
 const h=harness()
 await h.lib.createIndemnity(h.db,ctx,OP,input,'Loja A')
 const paid=await h.lib.settleIndemnity(h.db,ctx,OP,{state:'paid',date:'2026-12-01',reference:'TRF 0042'})
 assert.equal(paid.state,'paid');assert.equal(paid.settled_at,'2026-12-01');assert.equal(paid.settlement_ref,'TRF 0042')
 await assert.rejects(h.lib.settleIndemnity(h.db,ctx,OP,{state:'cancelled',reason:'Engano no registo'}),/já está paga/)
})

test('input and settlement rules',()=>{
 const {lib}=harness(),today='2026-12-09'
 assert.throws(()=>lib.indemnityInput({...input,amount:0},today),/0,01/)
 assert.throws(()=>lib.indemnityInput({...input,amount:10.005},today),/2 casas decimais/)
 assert.throws(()=>lib.indemnityInput({...input,incidentDate:'2026-12-10'},today),/até hoje/)
 assert.throws(()=>lib.indemnityInput({...input,reason:'x'},today),/Motivo/)
 const pending={state:'pending',incident_date:'2026-11-20'}
 assert.throws(()=>lib.settlementUpdate(pending,{state:'paid',date:'2026-11-19',reference:'TRF 1'},today),/entre a ocorrência e hoje/)
 assert.throws(()=>lib.settlementUpdate(pending,{state:'offset',date:'2026-12-01',reference:''},today),/Onde foi descontada/)
 assert.deepEqual(lib.settlementUpdate(pending,{state:'cancelled',reason:'Registo em duplicado'},today),{state:'cancelled',settled_at:null,settlement_ref:'Registo em duplicado'})
})
