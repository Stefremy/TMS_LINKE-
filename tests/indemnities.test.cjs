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

function fakeMoloni({insertFails,lostAnswer}={}) {
 const docs=[],calls=[]
 const moloni={calls,docs,
  async getCustomerByVat(vat){calls.push(['getByVat',vat]);return vat==='227185315'?{customer_id:501}:null},
  async createCustomer(c){calls.push(['createCustomer',c.vat,c.name]);return 777},
  async resolveDocumentSet(){return 983263},
  async getGenericProductId(){return 246997032},
  async request(endpoint,payload){
   calls.push([endpoint,payload])
   if (endpoint==='creditNotes/getAll') return docs.filter(d=>d.our_reference===payload.our_reference)
   if (endpoint==='documents/getOne') return docs.find(d=>d.document_id===payload.document_id)
   if (endpoint==='creditNotes/insert') {
    if (insertFails) {const e=new Error('Moloni API Error [creditNotes/insert]: customer_id: inválido');e.name='MoloniRejectedError';throw e}
    const doc={document_id:9000+docs.length,company_id:406890,our_reference:payload.our_reference,customer_id:payload.customer_id,document_type:{saft_code:'NC'},
     net_value:payload.products[0].price,taxes_value:0,status:payload.status,number:7,document_set:{name:'2026'}}
    docs.push(doc)
    if (lostAnswer) throw new Error('fetch failed')
    return {valid:1,document_id:doc.document_id}
   }
   throw new Error('unexpected '+endpoint)
  }}
 return moloni
}
const deps=(moloni,extra={})=>({moloni,companyId:'406890',beneficiary:{vat:'227185315',name:'Alexandre Gomes'},...extra})

test('an indemnity gets one rappel credit note: no invoice, no VAT, M99, issued once',async()=>{
 const h=harness(),lib=createLoader({'./indemnities':h.lib})('lib/billing/indemnity-credit-note.ts'),m=fakeMoloni()
 await h.lib.createIndemnity(h.db,ctx,OP,input,'Loja A')
 const done=await lib.issueIndemnityCreditNote(h.db,ctx,OP,deps(m))
 assert.equal(done.credit_note.state,'issued');assert.equal(done.credit_note.number,'NC 2026/7');assert.equal(done.credit_note.customer_id,501)
 const [,payload]=m.calls.find(c=>c[0]==='creditNotes/insert')
 assert.equal(payload.associated_documents,undefined);assert.deepEqual(payload.rappel,{date_start:'2026-11-20',date_end:'2026-11-20'})
 assert.equal(payload.status,1);assert.equal(payload.our_reference,`TMS-IND-${OP}`)
 assert.deepEqual(payload.products.map(p=>[p.name,p.price,p.exemption_reason,p.taxes.length]),[['Indemnização',45.9,'M99',0]])
 await lib.issueIndemnityCreditNote(h.db,ctx,OP,deps(m))
 assert.equal(m.docs.length,1,'a second click never issues a second note')
 await assert.rejects(h.lib.settleIndemnity(h.db,ctx,OP,{state:'cancelled',reason:'Engano no registo'}),/anule-a no Moloni/)
 const paid=await h.lib.settleIndemnity(h.db,ctx,OP,{state:'offset',date:'2026-12-01',reference:'FT 2026/99'})
 assert.equal(paid.credit_note.number,'NC 2026/7','settling keeps the credit note')
})

test('a lost Moloni answer is found by reference instead of issuing again',async()=>{
 const h=harness(),lib=createLoader({'./indemnities':h.lib})('lib/billing/indemnity-credit-note.ts'),m=fakeMoloni({lostAnswer:true})
 await h.lib.createIndemnity(h.db,ctx,OP,input,'Loja A')
 await assert.rejects(lib.issueIndemnityCreditNote(h.db,ctx,OP,deps(m)),/Sem resposta do Moloni/)
 const retried=await lib.issueIndemnityCreditNote(h.db,ctx,OP,deps(fakeMolonWith(m)))
 assert.equal(retried.credit_note.state,'issued');assert.equal(m.docs.length,1)
})
function fakeMolonWith(m){return {...m,async request(e,p){if(e==='creditNotes/insert') throw new Error('must not insert again');return m.request(e,p)}}}

test('a refused insert is cleared and can be fixed; an unconfirmed one waits before creating another',async()=>{
 const h=harness(),lib=createLoader({'./indemnities':h.lib})('lib/billing/indemnity-credit-note.ts')
 await h.lib.createIndemnity(h.db,ctx,OP,input,'Loja A')
 await assert.rejects(lib.issueIndemnityCreditNote(h.db,ctx,OP,deps(fakeMoloni({insertFails:true}))),/recusou a nota de crédito: customer_id: inválido/)
 assert.equal((await lib.readIndemnity(h.db,TENANT,OP)).credit_note,undefined)
 // Unconfirmed attempt (answer lost and the document not visible yet): no second insert within 2 minutes.
 const lost=fakeMoloni({lostAnswer:true});await assert.rejects(lib.issueIndemnityCreditNote(h.db,ctx,OP,deps(lost)),/Sem resposta/)
 lost.docs.length=0
 await assert.rejects(lib.issueIndemnityCreditNote(h.db,ctx,OP,deps(lost)),/Aguarde 2 minutos/)
 const later=await lib.issueIndemnityCreditNote(h.db,ctx,OP,deps(fakeMoloni(),{now:new Date(Date.now()+180000)}))
 assert.equal(later.credit_note.state,'issued')
})

test('someone without a Linke account is a Moloni customer by NIF, or final consumer by name',async()=>{
 const h=harness(),lib=createLoader({'./indemnities':h.lib})('lib/billing/indemnity-credit-note.ts'),m=fakeMoloni()
 await h.lib.createIndemnity(h.db,ctx,OP,{tracking:'DB999PT',amount:20,reason:'Caixa danificada',incidentDate:'2026-11-20',otherName:'Maria Silva'},null)
 const done=await lib.issueIndemnityCreditNote(h.db,ctx,OP,deps(m,{beneficiary:{vat:'999999990',name:'Maria Silva'}}))
 assert.equal(done.credit_note.customer_id,777);assert.deepEqual(m.calls.find(c=>c[0]==='createCustomer'),['createCustomer','999999990','Maria Silva'])
})

test('an indemnity can have no shipment; its credit note then has no shipment reference',async()=>{
 const h=harness(),lib=createLoader({'./indemnities':h.lib})('lib/billing/indemnity-credit-note.ts'),m=fakeMoloni()
 const record=await h.lib.createIndemnity(h.db,ctx,OP,{...input,tracking:'qualquer',noShipment:true,outsideTms:true},'Loja A')
 assert.equal(record.tracking,'');assert.equal(record.shipment_id,null);assert.equal(record.outside_tms,false)
 await lib.issueIndemnityCreditNote(h.db,ctx,OP,deps(m))
 const [,payload]=m.calls.find(c=>c[0]==='creditNotes/insert')
 assert.equal(payload.products[0].summary,'');assert.doesNotMatch(payload.notes,/envio/)
 assert.throws(()=>h.lib.indemnityInput({...input,tracking:''},'2026-12-09'),/Tracking do envio/)
})

test('a new person gets a Moloni customer with the contact typed in the form',async()=>{
 const h=harness(),other={tracking:'DB999PT',amount:20,reason:'Caixa danificada',incidentDate:'2026-11-20',otherName:'Maria Silva'}
 const r=await h.lib.createIndemnity(h.db,ctx,OP,{...other,otherContact:{address:' Rua A, 1 ',zip_code:'4700-123',city:'Braga',country_code:'pt',email:'m@x.pt'}},null)
 assert.deepEqual(r.beneficiary_contact,{address:'Rua A, 1',zip_code:'4700-123',city:'Braga',country_code:'PT',email:'m@x.pt'})
 assert.equal(h.lib.indemnityInput(other,'2026-12-09').other.contact.country_code,'PT')
 assert.throws(()=>h.lib.indemnityInput({...other,otherContact:{zip_code:'4700'}},'2026-12-09'),/0000-000/)
 assert.throws(()=>h.lib.indemnityInput({...other,otherContact:{email:'nope'}},'2026-12-09'),/E-mail/)
})
