const test = require('node:test')
const assert = require('node:assert/strict')
const { createLoader } = require('./helpers/load-typescript.cjs')
const { fakeSupabase } = require('./helpers/fake-supabase.cjs')
const TENANT = '11111111-1111-1111-1111-111111111111'
const CLIENT = '22222222-2222-2222-2222-222222222222'
const SHIPMENT = '44444444-4444-4444-4444-444444444444'
const connection = (details = {}) => ({tenant_id: TENANT, action: 'moloni_connection_config', created_at:'2026-10-15', details:{company_id:'42',refresh_token:'saved-refresh',...details}})
function invoiceHarness({rejectInvoice=null,failInvoice=false,failPdf=false,connected=true, existing=[], failArchive=false, clientDueDays=undefined, shipmentRows, fiscalDocument, failPriceClaim=false,clientDetails={},failAddressSync=false}={}) {
  const db = fakeSupabase({clients:[{id:CLIENT,tenant_id:TENANT}],audit_log: [...(connected ? [connection()] : []), ...existing], shipments:shipmentRows || [
    {id:SHIPMENT,client_id:CLIENT,tenant_id:TENANT,sell_price:3.91,service_type:'Nacional'}
  ]}, q=>failArchive&&q.write?.kind==='insert'&&q.write.value.action==='billing_statement'?{message:'unavailable'}:null,{persistInserts:Boolean(fiscalDocument||existing.some(r=>r.action==='credit_note'))})
  let claims = 0
  db.client.rpc = async (name, args) => {
    claims++
    assert.equal(name, process.env.CARRIER_WEIGHT_REPRICING_ENABLED === 'true' ? 'claim_weight_safe_billing_shipments' : 'claim_billing_shipments')
    if (name === 'claim_weight_safe_billing_shipments') assert.deepEqual(args.p_expected, [{ id: SHIPMENT, price: 3.91 }])
    return { data: null, error: failPriceClaim ? { message: 'Shipment prices changed' } : null }
  }
  class Rejected extends Error {}
  let issued = 0, lastInvoicePayload, lastReceiptPayload, lastCustomerPayload, nextReceipt = 321
  const load = createLoader({
    'node:crypto':require('node:crypto'),
    '@/lib/supabase/server':{createAdminClient:()=>db.createAdminClient()},
    '@/lib/auth/context':{getTenantId:async()=>TENANT,requireEmployee:async()=>({tenant_id:TENANT,user:{id:'finance'},role:'employee',permissions:['Faturação & Contas Correntes']}),requireUser:async()=>({tenant_id:TENANT})},
    '@/lib/config/public-origins':{moloniRedirectUri:()=> 'https://fixture.invalid/callback'},
    '@/app/actions/clientes':{getClientesAction:async()=>[{id:CLIENT,tenant_id:TENANT,nif:'999999990',payment_due_days:clientDueDays,...clientDetails}]},
    '@/app/actions/shipments':{},
    '@/lib/services/shipments/shipment-fetcher':{SHIPMENT_LIST_COLUMNS:'*'},
    '@/app/actions/billing-config':{getBillingConfigAction:async()=>({defaultVatRate:23})},
    'next/cache':{revalidatePath(){}},
    '@/lib/moloni/moloni-client':{MoloniRejectedError:Rejected,MoloniClient:class {
      async request(endpoint,payload){
        assert.equal(endpoint,'documents/getOne')
        if(payload.document_id>=321&&payload.document_id<nextReceipt)return{document_id:payload.document_id,company_id:42,status:1,customer_id:lastReceiptPayload.customerId,
          document_type:{saft_code:'RE'},notes:lastReceiptPayload.notes,net_value:lastReceiptPayload.value,
          associated_documents:[{associated_id:123,value:lastReceiptPayload.value}]}
        return {document_type:{saft_code:'FT'},taxes_value:2.3,...fiscalDocument}
      }
      async createReceipt(payload){lastReceiptPayload=payload;return {document_id:nextReceipt++}}
      async getCustomerByVat(){return {customer_id:1}}
      async updateCustomer(id,payload){lastCustomerPayload=payload;if(failAddressSync)throw Error("Fiscal address sync failed")}
      async getTaxId(){return 1}
      async getDocumentSet(){return 1}
      async resolveDocumentSet(preferred){return preferred||this.getDocumentSet()}
      async getGenericProductId(){return 1}
      async createInvoice(payload){lastInvoicePayload=payload;if(rejectInvoice)throw new Rejected(rejectInvoice);issued++;if(failInvoice)throw new Error('Sessão Moloni expirada');return {document_id:123}}
      async getDocumentPDFLink(){if(failPdf)throw new Error('PDF unavailable');return 'https://fixture.invalid/invoice.pdf'}
      async getDocumentNumber(){return 'FT 2026/123'}
    }},
  })
  return {db,load, get lastCustomerPayload(){return lastCustomerPayload}, get lastReceiptPayload(){return lastReceiptPayload}, get claims(){return claims}, get lastInvoicePayload(){return lastInvoicePayload}, get issued(){return issued}, emit:status=>load('app/actions/moloni.ts').internalEmitInvoice(
    {id:CLIENT,tenant_id:TENANT,nif:'999999990'},[{id:SHIPMENT,status,sell_price:3.91,service_type:'Nacional'}])}
}

test('cancelled and draft shipments are rejected from authoritative rows before claiming or issuing, even with a forged pending status',async()=>{
  for (const status of ['cancelado','anulado','rascunho','draft','cancelled','canceled']) {
    const h=invoiceHarness({shipmentRows:[{id:SHIPMENT,tenant_id:TENANT,client_id:CLIENT,status,sell_price:3.91}]})
    await assert.rejects(h.emit('pendente'),/cancelados, anulados ou em rascunho/)
    assert.equal(h.claims,0);assert.equal(h.issued,0);assert.equal(h.db.writes.length,0)
  }
})

test('manual billing page excludes cancelled test fixtures and drafts while keeping pending and delivered shipments',async()=>{
  const shipments=['cancelado','anulado','rascunho','draft','cancelled','canceled','pendente','entrada_rede','entregue']
    .map((status,i)=>({id:String(i),client_id:CLIENT,status,sell_price:3.91}))
  const jsx=(type,props)=>({type,props})
  const load=createLoader({
    react:{},
    'react/jsx-runtime':{jsx,jsxs:jsx},
    '@/lib/auth/context':{requirePermission:async()=>({tenant_id:TENANT,role:'admin'})},
    '@/lib/auth/ops-page-access':{requireOpsPageAccess:async()=>{}},
    '@/app/actions/clientes':{getClientesAction:async()=>[]},
    '@/app/actions/shipments':{getShipmentsAction:async()=>shipments},
    '@/app/actions/moloni':{getBillingStatementsAction:async()=>[],getCustomInvoicesAction:async()=>[],getMoloniConfigAction:async()=>({})},
    '@/app/actions/billing-config':{getBillingConfigAction:async()=>({defaultPaymentDays:30})},
    './CustomInvoicesPanel':{CustomInvoicesPanel:()=>null},
    '@/lib/billing/recurring-statements':{recurringPlanningPreview:async()=>[],loadPeriodStatements:async()=>[]},
    './ContasCorrenteClient':{default:()=>null},
    './RecurringStatementsPanel':{RecurringStatementsPanel:()=>null},
    './BillingPlanningPanel':{BillingPlanningPanel:()=>null},
    '@/lib/billing/statistics-data':{loadBillingStatistics:async()=>({invoices:[]})},
    '@/app/actions/saft':{getSaftHistoryAction:async()=>[]},
  })
  const page=await load('app/ops/faturacao/contas-corrente/page.tsx').default({searchParams:Promise.resolve({from:'2026-10-01',to:'2026-10-30',grouping:'detailed'})})
  assert.deepEqual(page.props.children.props.initialSelection,{startDate:'2026-10-01',endDate:'2026-10-30',grouping:'detailed'})
  assert.equal(page.props.children.props.automationPanel,undefined)
  assert.deepEqual(page.props.children.props.shipments.map(s=>s.status),['pendente','entrada_rede','entregue'])
})

test('grouped invoices recover historical fuel and itemized supplements without changing the charged total',async()=>{
 const snapshot={id:SHIPMENT,client_id:CLIENT,sell_price:6.5,base_price:4,fuel_tax_amount:0.5,
  special_fees_amount:2,special_fees_description:JSON.stringify([{name:'Frágil',amount:1.5},{name:'SMS',amount:0.5}])}
 const h=invoiceHarness({shipmentRows:[{id:SHIPMENT,tenant_id:TENANT,client_id:CLIENT,sell_price:6.5,service_type:'Nacional'}],
  existing:[{tenant_id:TENANT,action:'shipment_data',created_at:'2026-10-01',details:snapshot}]})
 const result=await h.emit('pending');assert.equal(result.success,true)
 const lines=h.lastInvoicePayload.products
 assert.deepEqual(lines.map(l=>l.price),[4,0.5,1.5,0.5])
 assert.match(lines[1].name,/Combustível/);assert.match(lines[2].name,/Frágil/);assert.match(lines[3].name,/SMS/)
 assert.equal(lines.reduce((n,l)=>n+Math.round(l.price*100),0),650)
 const saved=h.db.writes.find(w=>w.kind==='insert'&&w.value.action==='billing_statement').value.details
 assert.equal(saved.total_value,6.5);assert.equal(saved.shipments[0].fuel_tax_amount,0.5)
 assert.equal(saved.shipments[0].special_fees_amount,2)
})

test('a previously issued invoice is never rebuilt or reissued to add breakdown, even if its PDF is missing',async()=>{
 const h=invoiceHarness({existing:[{id:'old-statement',tenant_id:TENANT,action:'billing_statement',
  details:{id:'old-statement',client_id:CLIENT,moloni_document_id:28,total_value:12.21,shipments:[]}}]})
 const result=await h.load('app/actions/moloni.ts').emitMoloniInvoiceForStatementAction('old-statement')
 assert.equal(result.alreadyEmitted,true);assert.equal(result.moloniDocumentId,28)
 assert.equal(h.issued,0);assert.equal(h.db.writes.length,0)
})

test('Moloni refusal is returned as failure, without statement or billed-shipment writes',async()=>{
  const h=invoiceHarness({failInvoice:true});const result=await h.emit('pending')
  assert.equal(result.success,false);assert.match(result.error,/expirada/);assert.equal(h.db.writes.length,0)
})
test('Missing Moloni connection never silently creates an internal statement',async()=>{
  const h=invoiceHarness({connected:false});const result=await h.emit('pending')
  assert.equal(result.success,false);assert.equal(h.issued,0);assert.equal(h.db.writes.length,0)
})
test('Both pending and delivered shipments can be invoiced; the official document ID is returned',async()=>{
  for(const status of ['pending','delivered']) {
    const h=invoiceHarness();const result=await h.emit(status)
    assert.equal(result.success,true);assert.equal(result.moloniDocumentId,123)
    assert.match(result.moloniDocumentPdf,/moloni-pdf$/)
    const saved=h.db.writes.find(w=>w.kind==='insert').value.details
    assert.equal(saved.moloni_document_id,123)
    assert.equal(saved.invoice_date,h.lastInvoicePayload.date)
    assert.equal(saved.due_date,h.lastInvoicePayload.expirationDate)
  }
})
test('PDF failure after issuance preserves the real invoice ID and warns rather than offering reissuance',async()=>{
  const h=invoiceHarness({failPdf:true});const result=await h.emit('pending')
  assert.equal(result.success,true);assert.equal(result.moloniDocumentId,123)
  assert.equal(result.moloniDocumentPdf,null);assert.match(result.moloniError,/PDF/)
  assert.equal(h.db.writes.find(w=>w.kind==='insert').value.details.moloni_document_id,123)
})
function tokenHarness(rows,handler) {
  process.env.MOLONI_CLIENT_SECRET ||= 'test-fixture-secret'
  const db=fakeSupabase({audit_log:rows})
  const load=createLoader({
    '@/lib/supabase/server':{createAdminClient:()=>db.createAdminClient()},
    '@/lib/auth/context':{getTenantId:async()=>TENANT},fetch:handler,
  })
  const {MoloniClient}=load('lib/moloni/moloni-client.ts')
  return {db,MoloniClient}
}
test('A saved rotated refresh token takes precedence over an obsolete deployment token',async()=>{
  const requests=[]
  const h=tokenHarness([connection()],async(url)=>{
    requests.push(url)
    return new Response(JSON.stringify(url.includes('/grant/')?{access_token:'fresh-access',refresh_token:'next-refresh',expires_in:3600}:{ok:true}))
  })
  await new h.MoloniClient({companyId:'42',refreshToken:'obsolete-deployment-token'}).request('fixture/read')
  assert.equal(new URL(requests[0]).searchParams.get('refresh_token'),'saved-refresh')
  assert.equal(h.db.writes[0].value.details.refresh_token,'next-refresh')
  assert.equal(h.db.writes[0].value.details.access_token,'fresh-access')
  assert.equal(h.db.writes[0].value.tenant_id,TENANT)
  assert.ok(h.db.queries[0].filters.some(f=>f.field==='tenant_id'&&f.value===TENANT))
  assert.ok(h.db.queries[0].filters.some(f=>f.field==='details->>company_id'&&f.value==='42'))
})
test('A cold server instance reuses the persisted valid access token without rotating again',async()=>{
  const requests=[]
  const h=tokenHarness([connection({access_token:'durable-access',access_token_expires_at:Date.now()+60000})],async(url)=>{
    requests.push(url);return new Response('{}')
  })
  await new h.MoloniClient({companyId:'42',refreshToken:'obsolete'}).request('fixture/read')
  assert.equal(requests.length,1);assert.ok(!requests[0].includes('/grant/'))
  assert.equal(new URL(requests[0]).searchParams.get('access_token'),'durable-access')
  assert.equal(h.db.writes.length,0)
})
test('Another tenant/company session is never used for authentication',async()=>{
  const foreign=connection();foreign.tenant_id='other-tenant'
  const h=tokenHarness([foreign,connection({company_id:'99'})],async(url)=>{
    assert.equal(new URL(url).searchParams.get('refresh_token'),'own-fallback')
    return new Response(JSON.stringify({error:'invalid_grant'}))
  })
  await assert.rejects(new h.MoloniClient({companyId:'42',refreshToken:'own-fallback'}).request('fixture/read'),/expirada/)
  assert.equal(h.db.writes.length,0)
})

test('Each mounted invoice button owns its loading state, from either row and after errors or cancellation',async()=>{
  const stores=new Map();let frame,resolveAction,rejectAction,confirmIssue=true;const alerts=[],calls=[],issueOptions=[]
  const react={
    useState(initial){const {slots}=frame,i=frame.cursor++;if(!(i in slots))slots[i]=typeof initial==='function'?initial():initial;return [slots[i],v=>{slots[i]=typeof v==='function'?v(slots[i]):v}]},
    useRef(initial){const {slots}=frame,i=frame.cursor++;return slots[i]||={current:initial}},
    useMemo(fn){return fn()},
  }
  const jsx=(type,props,key)=>({type,props:props||{},key})
  // Render every actual function component with its own persistent hook store.
  function renderNode(node,path='root') {
    if(Array.isArray(node))return node.map((child,i)=>renderNode(child,path+'/'+(child?.key??i)))
    if(!node||typeof node!=='object')return node
    if(typeof node.type==='function'){
      const previous=frame
      const slots=stores.get(path)||[];stores.set(path,slots);frame={slots,cursor:0}
      let output
      try{output=node.type(node.props)}finally{frame=previous}
      return renderNode(output,path+'/view')
    }
    return {...node,props:{...node.props,children:renderNode(node.props.children,path+'/children')}}
  }
  const load=createLoader({
    sonner:{toast:Object.assign(m=>alerts.push(m),{error:m=>alerts.push(m),warning:m=>alerts.push(m),info:m=>alerts.push(m),success:m=>alerts.push(m)})},
    react,'react/jsx-runtime':{jsx,jsxs:jsx,Fragment:'fragment'},
    'next/link':{default:'link'},'next/navigation':{useRouter:()=>({refresh(){}})},
    'lucide-react':new Proxy({},{get:(_,name)=>String(name)}),
    '../notas-credito/components/CreditNoteButton':{CreditNoteButton:()=>null},
    './MoloniConnectModal':{MoloniConnectModal:'modal'},
    // The issue dialog answers with the chosen options (document, deadline, date), or null when cancelled.
    './IssueInvoiceDialog':{useIssueInvoiceDialog:()=>({ask:async()=>confirmIssue?{paymentDays:3}:null,dialog:null})},
    '@/app/actions/moloni':{emitInvoiceAction:(clientId,_ids,_skip,_group,_proForma,options)=>{calls.push(clientId);issueOptions.push(options);return new Promise((resolve,reject)=>{resolveAction=resolve;rejectAction=reject})}},
  })
  const Component=load('app/ops/faturacao/contas-corrente/ContasCorrenteClient.tsx').default
  const clients=[{id:'a',legal_name:'Store A'},{id:'b',legal_name:'Store B'}]
  const props={clients,shipments:clients.map(c=>({id:c.id,client_id:c.id,sell_price:3.91,created_at:'2026-10-15'})),moloniConfig:{isConnected:true}}
  const render=()=>renderNode(jsx(Component,props))
  const flatten=node=>Array.isArray(node)?node.flatMap(flatten):node&&typeof node==='object'?[node,...flatten(node.props?.children)]:[]
  const text=node=>Array.isArray(node)?node.map(text).join(''):node&&typeof node==='object'?text(node.props?.children):String(node??'')
  const buttons=()=>flatten(render()).filter(n=>n.type==='button'&&/Emitir fatura|A emitir…/.test(text(n)))
  const oldConfirm=global.confirm,oldAlert=global.alert
  global.confirm=()=>true;global.alert=msg=>alerts.push(msg)
  try{
    for(const selected of [0,1]){
      const pending=buttons()[selected].props.onClick({stopPropagation(){}})
      await new Promise(resolve=>setImmediate(resolve))
      const active=buttons()
      assert.deepEqual(active.map(text),selected===0?['A emitir…','Emitir fatura']:['Emitir fatura','A emitir…'])
      assert.deepEqual(active.map(b=>b.props['aria-busy']),[selected===0,selected===1])
      const before=calls.length
      await active[1-selected].props.onClick({stopPropagation(){}})
      assert.equal(calls.length,before,'Disabled other row must not issue another invoice')
      if(selected===0)resolveAction({success:false,error:'Sessão expirada'})
      else rejectAction(new Error('Network unavailable'))
      await pending
      assert.deepEqual(buttons().map(text),['Emitir fatura','Emitir fatura'])
      assert.deepEqual(buttons().map(b=>b.props['aria-busy']),[false,false])
    }
    assert.match(alerts[0],/Sessão expirada/)
    assert.match(alerts[1],/confirmar o resultado/)
    assert.deepEqual(issueOptions[0],{paymentDays:3})
    confirmIssue=false
    const before=calls.length
    await buttons()[0].props.onClick({stopPropagation(){}})
    assert.equal(calls.length,before)
    assert.deepEqual(buttons().map(b=>b.props['aria-busy']),[false,false])
  }finally{global.confirm=oldConfirm;global.alert=oldAlert}
})

test('An already invoiced shipment is rejected before any Moloni mutation',async()=>{
  const h=invoiceHarness({existing:[{tenant_id:TENANT,action:'billing_statement',details:{client_id:CLIENT,moloni_document_id:77,shipment_ids:[SHIPMENT]}}]})
  const result=await h.load('app/actions/moloni.ts').emitInvoiceAction(CLIENT,[SHIPMENT])
  assert.equal(result.success,false);assert.match(result.error,/já tem fatura/);assert.equal(h.issued,0)
})
test('A shipment outside the selected client is rejected before invoicing',async()=>{
  const h=invoiceHarness()
  const result=await h.load('app/actions/moloni.ts').emitInvoiceAction('other-client',[SHIPMENT])
  assert.equal(result.success,false);assert.equal(h.issued,0)
})
test('An archive failure after invoice creation explicitly tells the operator not to repeat',async()=>{
  const h=invoiceHarness({failArchive:true})
  await assert.rejects(h.emit('pending'),/123.*Não repita/)
  assert.equal(h.issued,1)
})
test('Official PDF recovery uses the saved tenant connection when no deployment token exists',async t=>{
  const previous={refresh:process.env.MOLONI_REFRESH_TOKEN,company:process.env.MOLONI_COMPANY_ID}
  delete process.env.MOLONI_REFRESH_TOKEN;delete process.env.MOLONI_COMPANY_ID
  t.after(()=>{for(const [key,value] of [['MOLONI_REFRESH_TOKEN',previous.refresh],['MOLONI_COMPANY_ID',previous.company]])value===undefined?delete process.env[key]:process.env[key]=value})
  const db=fakeSupabase({audit_log:[connection()]});let config
  const load=createLoader({
    '@/lib/services/billing/document-access':{
      loadFinancialDocument:async()=>({supabase:db.client,ctx:{tenant_id:TENANT},document:{id:'stmt',details:{moloni_document_id:123,statement_number:'EXT-test'}}}),
      financialPdfResponse:(body,init)=>new Response(body,init),
    },
    '@/lib/moloni/moloni-client':{MoloniRejectedError:class extends Error{},MoloniClient:class{
      constructor(value){config=value}
      async getDocumentPDFLink(id){assert.equal(id,123);return 'https://fixture.invalid/official.pdf'}
    }},
    fetch:async()=>new Response('%PDF-1.7 fixture'),
  })
  const result=await load('app/api/statements/[id]/moloni-pdf/route.ts').GET({}, {params:Promise.resolve({id:'stmt'})})
  assert.equal(result.status,200);assert.equal(config.refreshToken,'saved-refresh')
  assert.ok(db.queries[0].filters.some(f=>f.field==='tenant_id'&&f.value===TENANT))
})

test('direct invoice actions reload the client and prices from server-owned records', async()=>{
 const h=invoiceHarness()
 const result=await h.load('app/actions/moloni.ts').internalEmitInvoice({id:CLIENT,tenant_id:'forged',nif:'forged'},[{id:SHIPMENT,sell_price:0.01}])
 assert.equal(result.success,true)
 const saved=h.db.writes.find(w=>w.kind==='insert'&&w.value.action==='billing_statement').value
 assert.equal(saved.tenant_id,TENANT);assert.equal(saved.details.total_value,3.91)
 assert.ok(h.db.queries.some(q=>q.table==='shipments'&&q.filters.some(f=>f.field==='tenant_id'&&f.value===TENANT)&&q.filters.some(f=>f.field==='client_id'&&f.value===CLIENT)))
})

test('manual shipment invoices also use the saved client deadline, including same-day payment',async()=>{
 const {addCalendarDays}=createLoader({})('lib/billing/recurring-periods.ts')
 for(const days of [0,10,30]){
  const h=invoiceHarness({clientDueDays:days})
  assert.equal((await h.emit('pending')).success,true)
  assert.equal(h.lastInvoicePayload.paymentDays,days)
  assert.equal(h.lastInvoicePayload.expirationDate,addCalendarDays(h.lastInvoicePayload.date,days))
 }
})

test('Invoice and proforma payloads use the selected payment deadline in Moloni', async()=>{
  for (const method of ['createInvoice','createProFormaInvoice']) {
    const requests=[]
    const h=tokenHarness([connection({access_token:'cached',access_token_expires_at:Date.now()+60000})],async(url,opts)=>{
      const payload=JSON.parse(opts.body);requests.push({url,payload})
      return new Response(JSON.stringify(url.includes('maturityDates/getAll')?[{days:10,maturity_date_id:77}]:{valid:1,document_id:123}))
    })
    await new h.MoloniClient({companyId:'42'})[method]({customerId:1,date:'2026-10-16',expirationDate:'2026-10-26',paymentDays:10,documentSetId:1,products:[]})
    const inserts=requests.filter(r=>r.url.includes('/insert'))
    assert.equal(inserts.length,1)
    assert.equal(inserts[0].payload.maturity_date_id,77)
    assert.equal(inserts[0].payload.expiration_date,'2026-10-26')
  }
})


test('receipts after credit notes use the authoritative Moloni remainder, including VAT, instead of the original TMS total',async()=>{
  const existing=[{id:'credit-statement',tenant_id:TENANT,action:'billing_statement',details:{id:'credit-statement',client_id:CLIENT,moloni_document_id:123,total_value:10}},
    {id:'nc',tenant_id:TENANT,action:'credit_note',details:{client_id:CLIENT,invoice_document_id:123,company_id:'42',state:'issued'}}]
  for(const mode of ['statement','legacy']){
    const h=invoiceHarness({existing:structuredClone(existing),fiscalDocument:{document_id:123,company_id:42,status:1,customer_id:7,net_value:12.3,reconciled_value:2.46}})
    const action=h.load('app/actions/moloni.ts')
    const result=mode==='statement'?await action.emitMoloniReceiptForStatementAction('credit-statement'):await action.emitReceiptAction('credit-statement',CLIENT,123,100)
    assert.equal(result.success,true);assert.equal(h.lastReceiptPayload.value,9.84);assert.equal(h.lastReceiptPayload.customerId,7)
  }
})
test('a partial receipt leaves the rest owed, and further receipts settle the invoice',async()=>{
  const row={id:'0b8c7d2e-1111-4a4a-9b9b-000000000010',tenant_id:TENANT,action:'billing_statement',details:{id:'part-statement',client_id:CLIENT,moloni_document_id:123,total_value:10}}
  const fiscal={document_id:123,company_id:42,status:1,customer_id:7,net_value:12.3,reconciled_value:0}
  const h=invoiceHarness({existing:[row],fiscalDocument:fiscal})
  const action=h.load('app/actions/moloni.ts')
  const first=await action.emitMoloniReceiptForStatementAction('part-statement',{amount:5})
  assert.equal(first.success,true,first.error);assert.equal(h.lastReceiptPayload.value,5)
  assert.equal(first.settled,false);assert.equal(first.remaining,7.3)
  assert.equal(row.details.status,'partial');assert.equal(row.details.moloni_receipt_id,undefined)
  assert.deepEqual(row.details.receipts.map(r=>[r.receipt_id,r.amount]),[[321,5]])
  // 10 € before VAT, 5 of 12,30 € received: 5,93 € before VAT still owed (used by the credit limit).
  assert.equal(row.details.outstanding_value,5.93)
  fiscal.reconciled_value=5
  const second=await action.emitMoloniReceiptForStatementAction('part-statement',{amount:3})
  assert.equal(second.success,true,second.error);assert.equal(second.remaining,4.3);assert.equal(row.details.status,'partial')
  fiscal.reconciled_value=8
  const last=await action.emitMoloniReceiptForStatementAction('part-statement')
  assert.equal(last.success,true,last.error);assert.equal(h.lastReceiptPayload.value,4.3);assert.equal(last.settled,true)
  assert.equal(row.details.status,'paid');assert.equal(row.details.moloni_receipt_id,323)
  assert.deepEqual(row.details.receipts.map(r=>[r.receipt_id,r.amount]),[[321,5],[322,3],[323,4.3]])
})
test('a receipt above what is still owed in Moloni is refused before anything is issued',async()=>{
  const row={id:'0b8c7d2e-1111-4a4a-9b9b-000000000011',tenant_id:TENANT,action:'billing_statement',details:{id:'over-statement',client_id:CLIENT,moloni_document_id:123,total_value:10}}
  const h=invoiceHarness({existing:[row],fiscalDocument:{document_id:123,company_id:42,status:1,customer_id:7,net_value:12.3,reconciled_value:5}})
  const action=h.load('app/actions/moloni.ts')
  for(const amount of [7.31,0,-1]){
    const result=await action.emitMoloniReceiptForStatementAction('over-statement',{amount})
    assert.equal(result.success,false);assert.match(result.error,/Valor do recibo inválido/)
  }
  assert.equal(h.lastReceiptPayload,undefined);assert.equal(row.details.status,undefined)
})
test('a credit-note operation awaiting confirmation prevents a new receipt',async()=>{
  const h=invoiceHarness({existing:[{id:'credit-statement',tenant_id:TENANT,action:'billing_statement',details:{id:'credit-statement',client_id:CLIENT,moloni_document_id:123,total_value:10}},
    {id:'nc',tenant_id:TENANT,action:'credit_note',details:{client_id:CLIENT,invoice_document_id:123,company_id:'42',state:'review_required'}}]})
  const result=await h.load('app/actions/moloni.ts').emitMoloniReceiptForStatementAction('credit-statement')
  assert.equal(result.success,false);assert.match(result.error,/nota de crédito/);assert.equal(h.lastReceiptPayload,undefined)
})


test('weight repricing: manual invoices validate the price inside the claim before contacting Moloni',async()=>{
  const enabled=process.env.CARRIER_WEIGHT_REPRICING_ENABLED
  process.env.CARRIER_WEIGHT_REPRICING_ENABLED='true'
  try {
    const changed=invoiceHarness({failPriceClaim:true})
    const refused=await changed.emit('pendente')
    assert.equal(refused.success,false);assert.match(refused.error,/preços|estado de faturação/i)
    assert.equal(changed.claims,1);assert.equal(changed.issued,0)
    const fresh=invoiceHarness();await fresh.emit('pendente');assert.equal(fresh.claims,1);assert.equal(fresh.issued,1)
  } finally { if(enabled===undefined)delete process.env.CARRIER_WEIGHT_REPRICING_ENABLED;else process.env.CARRIER_WEIGHT_REPRICING_ENABLED=enabled }
})

test('manual invoices use the persisted billing address instead of the pickup address',async()=>{
 const h=invoiceHarness({clientDetails:{address:'Armazém Guimarães',postal_code:'4800-019',city:'Guimarães',billing_same_as_pickup:false,billing_address:'Sede Madrid',billing_postal_code:'28001',billing_city:'Madrid',billing_country_code:'ES'}})
 const result=await h.emit('pending');assert.equal(result.success,true)
 assert.equal(h.lastCustomerPayload.address,'Sede Madrid');assert.equal(h.lastCustomerPayload.zipCode,'28001');assert.equal(h.lastCustomerPayload.countryCode,'ES')
})
test('a missing separate billing address or failed fiscal synchronization cannot silently invoice the pickup address',async()=>{
 const incomplete=invoiceHarness({clientDetails:{address:'Armazém',billing_same_as_pickup:false,billing_address:'Fiscal'}})
 await assert.rejects(incomplete.emit('pending'),/morada de faturação/)
 assert.equal(incomplete.issued,0);assert.equal(incomplete.claims,0)
 const failed=invoiceHarness({failAddressSync:true,clientDetails:{billing_same_as_pickup:false,billing_address:'Fiscal',billing_postal_code:'4000-001',billing_city:'Porto',billing_country_code:'PT'}})
 assert.equal((await failed.emit('pending')).success,false);assert.equal(failed.issued,0)
})
test('Moloni customer creation and update resolve the fiscal country from its ISO catalogue',async()=>{
 const {MoloniClient}=tokenHarness([],()=>{throw Error('No network in this test')})
 const moloni=new MoloniClient({companyId:'42',refreshToken:'fixture'}),calls=[]
 moloni.getMaturityDateId=async()=>1;moloni.getPaymentMethodId=async()=>1
 moloni.request=async(endpoint,payload)=>{calls.push({endpoint,payload});if(endpoint==='countries/getAll')return[{country_id:77,iso_3166_1:'ES'}];return{customer_id:9}}
 const data={vat:'fixture',name:'Fixture',address:'Fiscal',zipCode:'28001',city:'Madrid',countryCode:'ES'}
 await moloni.createCustomer(data);await moloni.updateCustomer(9,data)
 assert.equal(calls.find(c=>c.endpoint==='customers/insert').payload.country_id,77)
 assert.equal(calls.find(c=>c.endpoint==='customers/update').payload.country_id,77)
 await assert.rejects(moloni.createCustomer({...data,countryCode:'ZZ'}),/País de faturação/)
 assert.equal(calls.filter(c=>c.endpoint==='customers/insert').length,1)
})

test('custom invoice selection defaults to the persisted fiscal address and synchronizes existing Moloni customers',async()=>{
 const h=invoiceHarness({clientDetails:{nif:'518600300',address:'Pickup',billing_same_as_pickup:false,billing_address:'Fiscal Madrid',billing_postal_code:'28001',billing_city:'Madrid',billing_country_code:'ES'}})
 const result=await h.load('app/actions/moloni.ts').emitCustomInvoiceAction({clientId:CLIENT,clientName:'Fixture',clientVat:'518600300',invoiceDate:'2026-10-29',dueDate:'2026-10-29',items:[{title:'Fixture',qty:1,unitPrice:10,taxRate:23}]})
 assert.equal(result.success,true,result.error)
 assert.equal(h.lastCustomerPayload.address,'Fiscal Madrid');assert.equal(h.lastCustomerPayload.countryCode,'ES')
 const saved=h.db.writes.find(w=>w.table==='audit_log'&&w.value.action==='custom_invoice').value.details
 assert.equal(saved.client_address,'Fiscal Madrid');assert.equal(saved.client_country_code,'ES')
})

test('custom invoices for people outside the client list can be settled with a receipt from the conta corrente',async()=>{
  const AUDIT='0b8c7d2e-1111-4a4a-9b9b-000000000001'
  const row={id:AUDIT,tenant_id:TENANT,action:'custom_invoice',details:{id:'website-inv',invoice_number:'FAT-P-2026/11-1234',client_id:null,client_name:'Website Teste',moloni_document_id:123,total_value:12.3}}
  const h=invoiceHarness({existing:[row],
    fiscalDocument:{document_id:123,company_id:42,status:1,customer_id:7,net_value:12.3,taxes_value:2.3,reconciled_value:0}})
  const result=await h.load('app/actions/moloni.ts').emitCustomInvoiceReceiptAction('FAT-P-2026/11-1234')
  assert.equal(result.success,true,result.error);assert.equal(h.lastReceiptPayload.value,12.3);assert.equal(h.lastReceiptPayload.customerId,7)
  assert.equal(row.details.status,'paid');assert.equal(row.details.moloni_receipt_id,321)
  // A repeat only re-reads the confirmed operation; it never issues a second receipt.
  const again=await h.load('app/actions/moloni.ts').emitCustomInvoiceReceiptAction(AUDIT)
  assert.equal(again.receiptId,321)
})
test('custom invoice receipts refuse a Moloni document whose total differs from the TMS invoice',async()=>{
  const h=invoiceHarness({existing:[{id:'0b8c7d2e-1111-4a4a-9b9b-000000000002',tenant_id:TENANT,action:'custom_invoice',details:{id:'x',invoice_number:'FAT-P-X',moloni_document_id:123,total_value:50}}],
    fiscalDocument:{document_id:123,company_id:42,status:1,customer_id:7,net_value:12.3,taxes_value:2.3,reconciled_value:0}})
  const result=await h.load('app/actions/moloni.ts').emitCustomInvoiceReceiptAction('FAT-P-X')
  assert.equal(result.success,false);assert.match(result.error,/não correspondem/);assert.equal(h.lastReceiptPayload,undefined)
})
test('custom invoices send the chosen due date with the matching Moloni payment term, and refuse a due date before the invoice',async()=>{
  const h=invoiceHarness()
  const action=h.load('app/actions/moloni.ts')
  const base={clientName:'Website Teste',clientVat:'501234560',items:[{title:'Website',qty:1,unitPrice:100,taxRate:23}]}
  const ok=await action.emitCustomInvoiceAction({...base,invoiceDate:'2026-11-20',dueDate:'2026-12-20'})
  assert.equal(ok.success,true,ok.error);assert.equal(ok.moloniError,null)
  assert.equal(h.lastInvoicePayload.date,'2026-11-20');assert.equal(h.lastInvoicePayload.expirationDate,'2026-12-20');assert.equal(h.lastInvoicePayload.paymentDays,30)
  const issued=h.issued
  const bad=await action.emitCustomInvoiceAction({...base,invoiceDate:'2026-11-20',dueDate:'2026-11-10'})
  assert.equal(bad.success,false);assert.match(bad.error,/vencimento/);assert.equal(h.issued,issued)
})
test('the deadline adjusted when issuing overrides the client default for that invoice only, and invalid values are refused',async()=>{
 const {addCalendarDays}=createLoader({})('lib/billing/recurring-periods.ts')
 const h=invoiceHarness({clientDueDays:3})
 const issue=options=>h.load('app/actions/moloni.ts').internalEmitInvoice({id:CLIENT,tenant_id:TENANT,nif:'999999990'},[{id:SHIPMENT,status:'pendente',sell_price:3.91,service_type:'Nacional'}],false,true,false,options)
 assert.equal((await issue({paymentDays:7})).success,true)
 assert.equal(h.lastInvoicePayload.paymentDays,7)
 assert.equal(h.lastInvoicePayload.expirationDate,addCalendarDays(h.lastInvoicePayload.date,7))
 const refused=invoiceHarness({clientDueDays:3})
 const bad=await refused.load('app/actions/moloni.ts').internalEmitInvoice({id:CLIENT,tenant_id:TENANT,nif:'999999990'},[{id:SHIPMENT,status:'pendente',sell_price:3.91,service_type:'Nacional'}],false,true,false,{paymentDays:-2})
 assert.notEqual(bad?.success,true);assert.equal(refused.issued,0)
})

test('custom invoices refuse an invalid Portuguese NIF before contacting Moloni, and keep no record',async()=>{
  const h=invoiceHarness()
  const base={clientName:'Jose de Fora',invoiceDate:'2026-11-20',dueDate:'2026-11-23',items:[{title:'Website',qty:1,unitPrice:1,taxRate:23}]}
  const bad=await h.load('app/actions/moloni.ts').emitCustomInvoiceAction({...base,clientVat:'2588623469'})
  assert.equal(bad.success,false);assert.match(bad.error,/NIF 2588623469 não é um NIF português válido/)
  assert.equal(h.issued,0);assert.equal(h.db.writes.filter(w=>w.table==='audit_log').length,0)
  const foreign=await h.load('app/actions/moloni.ts').emitCustomInvoiceAction({...base,clientVat:'ESB12345678',clientCountryCode:'ES'})
  assert.equal(foreign.success,true,foreign.error)
})
test('a Moloni failure on a custom invoice keeps no internal invoice and warns to check Moloni before repeating',async()=>{
  const h=invoiceHarness({failInvoice:true})
  const res=await h.load('app/actions/moloni.ts').emitCustomInvoiceAction({clientName:'X',clientVat:'501234560',invoiceDate:'2026-11-20',dueDate:'2026-11-23',items:[{title:'Website',qty:1,unitPrice:1,taxRate:23}]})
  assert.equal(res.success,false);assert.match(res.error,/Confirme no Moloni/)
  assert.equal(h.db.writes.filter(w=>w.table==='audit_log'&&w.value?.action==='custom_invoice').length,0)
})
test('without a Moloni connection custom invoices are refused instead of saved as internal documents',async()=>{
  const h=invoiceHarness({connected:false})
  const res=await h.load('app/actions/moloni.ts').emitCustomInvoiceAction({clientName:'X',clientVat:'501234560',invoiceDate:'2026-11-20',dueDate:'2026-11-23',items:[{title:'Website',qty:1,unitPrice:1,taxRate:23}]})
  assert.equal(res.success,false);assert.match(res.error,/Ligue a conta Moloni/)
  assert.equal(h.db.writes.filter(w=>w.table==='audit_log'&&w.value?.action==='custom_invoice').length,0)
})

test('scenario: an external custom invoice is issued with its deadline, listed as outstanding, settled by receipt, then listed as paid',async()=>{
  const h=invoiceHarness({fiscalDocument:{document_id:123,company_id:42,status:1,customer_id:7,net_value:12.3,taxes_value:2.3,reconciled_value:0}})
  const action=h.load('app/actions/moloni.ts')
  const issued=await action.emitCustomInvoiceAction({clientName:'Cliente Externo Website',clientVat:'PT 501 234 560',invoiceDate:'2026-11-20',dueDate:'2026-11-23',paymentTerms:'3 dias',items:[{title:'Website',qty:1,unitPrice:10,taxRate:23}]})
  assert.equal(issued.success,true,issued.error)
  assert.equal(h.lastInvoicePayload.paymentDays,3);assert.equal(h.lastInvoicePayload.expirationDate,'2026-11-23')
  let [listed]=await action.getCustomInvoicesAction()
  assert.equal(listed.invoice_number,issued.invoiceNumber);assert.equal(listed.client_id,null)
  assert.equal(listed.client_vat,'501234560','NIF is stored normalized')
  assert.equal(listed.moloni_document_id,123);assert.equal(listed.outstanding_value,12.3);assert.notEqual(listed.status,'paid')
  const receipt=await action.emitCustomInvoiceReceiptAction(listed.audit_id,{date:'2026-11-21'})
  assert.equal(receipt.success,true,receipt.error);assert.equal(h.lastReceiptPayload.value,12.3);assert.equal(h.lastReceiptPayload.date,'2026-11-21')
  ;[listed]=await action.getCustomInvoicesAction()
  assert.equal(listed.status,'paid');assert.equal(listed.outstanding_value,0);assert.equal(listed.moloni_receipt_id,321)
})

test('a Moloni user without access to payment terms still issues the invoice with the right due date, without the term label',async()=>{
  const {moloniMaturityDateId}=createLoader({})('lib/billing/payment-terms.ts')
  const denied={request:async endpoint=>{throw new Error(`Moloni API Error [${endpoint}]: Your credentials don't allow access to the method 'getAll' of 'MaturityDates'.`)}}
  assert.equal(await moloniMaturityDateId(denied,3),null)
  const insertDenied={request:async endpoint=>{if(endpoint==='maturityDates/getAll')return[];throw new Error("Your credentials don't allow access to the method 'insert' of 'MaturityDates'.")}}
  assert.equal(await moloniMaturityDateId(insertDenied,3),null)
  const outage={request:async()=>{throw new Error('Moloni API Error [maturityDates/getAll]: 503 Service Unavailable')}}
  await assert.rejects(moloniMaturityDateId(outage,3),/503/,'other failures still stop the emission')
  const requests=[]
  const h=tokenHarness([connection({access_token:'cached',access_token_expires_at:Date.now()+60000})],async(url,opts)=>{
    const payload=JSON.parse(opts.body);requests.push({url,payload})
    if(url.includes('maturityDates/getAll'))return new Response(JSON.stringify({error:"Your credentials don't allow access to the method 'getAll' of 'MaturityDates'."}),{status:403})
    return new Response(JSON.stringify({valid:1,document_id:123}))
  })
  await new h.MoloniClient({companyId:'42'}).createInvoice({customerId:1,date:'2026-11-20',expirationDate:'2026-11-23',paymentDays:3,documentSetId:1,products:[]})
  const insert=requests.find(r=>r.url.includes('invoices/insert'))
  assert.ok(insert,'invoice is still issued');assert.equal(insert.payload.expiration_date,'2026-11-23');assert.equal('maturity_date_id' in insert.payload,false)
})

test('Teste and Produção can use separate Moloni applications: each token is renewed and each code exchanged with its own app and callback',async t=>{
  const keys=['MOLONI_TEST_CLIENT_ID','MOLONI_TEST_CLIENT_SECRET','MOLONI_TEST_REDIRECT_URI','MOLONI_LIVE_CLIENT_ID','MOLONI_LIVE_CLIENT_SECRET','OPS_ORIGIN']
  const previous=Object.fromEntries(keys.map(k=>[k,process.env[k]]))
  t.after(()=>{for(const k of keys){if(previous[k]===undefined)delete process.env[k];else process.env[k]=previous[k]}})
  Object.assign(process.env,{MOLONI_TEST_CLIENT_ID:'test-app',MOLONI_TEST_CLIENT_SECRET:'test-secret',MOLONI_TEST_REDIRECT_URI:'http://localhost:3000/api/moloni/callback',
    MOLONI_LIVE_CLIENT_ID:'live-app',MOLONI_LIVE_CLIENT_SECRET:'live-secret',OPS_ORIGIN:'https://tms-linke.vercel.app'})
  const {moloniAppCredentials,moloniAppRedirectUri}=createLoader({})('lib/moloni/app-credentials.ts')
  assert.deepEqual(moloniAppCredentials('test'),{clientId:'test-app',clientSecret:'test-secret',developerId:'test-app'})
  assert.equal(moloniAppCredentials('live').clientSecret,'live-secret')
  assert.equal(moloniAppRedirectUri('test'),'http://localhost:3000/api/moloni/callback')
  assert.equal(moloniAppRedirectUri('live'),'https://tms-linke.vercel.app/api/moloni/callback')
  for(const environment of ['test','live']){
    const grants=[]
    const h=tokenHarness([connection({environment})],async url=>{
      if(url.includes('/grant/'))grants.push(new URL(url).searchParams)
      return new Response(JSON.stringify(url.includes('/grant/')?{access_token:'a',refresh_token:'r',expires_in:3600}:[]))
    })
    await new h.MoloniClient({companyId:'42',tenantId:TENANT,environment}).request('countries/getAll',{})
    assert.equal(grants[0].get('client_id'),`${environment}-app`);assert.equal(grants[0].get('client_secret'),`${environment}-secret`)
    grants.length=0
    await h.MoloniClient.exchangeAuthCode('code',moloniAppRedirectUri(environment),environment)
    assert.equal(grants[0].get('client_id'),`${environment}-app`);assert.equal(grants[0].get('redirect_uri'),moloniAppRedirectUri(environment))
  }
})
test('without environment-specific variables Teste keeps the shared Moloni application and Produção borrows nothing',()=>{
  const {moloniAppCredentials}=createLoader({})('lib/moloni/app-credentials.ts')
  for(const k of ['MOLONI_TEST_CLIENT_ID','MOLONI_TEST_CLIENT_SECRET','MOLONI_LIVE_CLIENT_ID','MOLONI_LIVE_CLIENT_SECRET','MOLONI_LIVE_DEVELOPER_ID'])delete process.env[k]
  assert.equal(moloniAppCredentials('test').clientId,process.env.MOLONI_CLIENT_ID||'518600300')
  // A Produção token can only be renewed by its own app: never the shared sandbox credentials.
  assert.deepEqual(moloniAppCredentials('live'),{clientId:'',clientSecret:'',developerId:''})
})

test('the configured series is checked against the connected company: Teste falls back to its active series, Produção refuses',async()=>{
  for(const environment of ['test','live']){
    const requests=[]
    const h=tokenHarness([connection({access_token:'cached',access_token_expires_at:Date.now()+60000,environment})],async(url,opts)=>{
      requests.push({url,payload:JSON.parse(opts.body)})
      return new Response(JSON.stringify(url.includes('documentSets/getAll')?[{document_set_id:982885,active:0},{document_set_id:982890,active:1}]:{}))
    })
    const moloni=new h.MoloniClient({companyId:'42',tenantId:TENANT,environment})
    assert.equal(await moloni.resolveDocumentSet(982885),982885,'a valid configured series is kept')
    if(environment==='test')assert.equal(await moloni.resolveDocumentSet(111),982890,'Teste uses the active series of the connected company')
    else await assert.rejects(moloni.resolveDocumentSet(111),/série documental configurada \(111\) não existe/)
  }
})
test('a validation refusal from Moloni says nothing was issued instead of asking to check Moloni',async()=>{
  const h=invoiceHarness({rejectInvoice:"Moloni API Error [invoices/insert]: : Field 'document_set_id' must be valid."})
  const res=await h.load('app/actions/moloni.ts').emitCustomInvoiceAction({clientName:'X',clientVat:'501234560',invoiceDate:'2026-11-20',dueDate:'2026-11-23',items:[{title:'W',qty:1,unitPrice:1,taxRate:23}]})
  assert.equal(res.success,false);assert.match(res.error,/^O Moloni recusou a fatura: .*document_set_id/);assert.doesNotMatch(res.error,/Confirme no Moloni/)
})

test('pay as you go: shipments paid by the wallet are never invoiced; shipments from before the switch still are', async () => {
  const payg = { billing_type: 'pay_as_you_go', pay_as_you_go_since: '2026-11-09T00:00:00Z' }
  const prepaid = invoiceHarness({ clientDetails: payg, shipmentRows: [{ id: SHIPMENT, tenant_id: TENANT, client_id: CLIENT, status: 'entregue', sell_price: 3.91, created_at: '2026-11-10T10:00:00Z' }] })
  await assert.rejects(prepaid.emit('entregue'), /pré-pagamento são pagos pela wallet/)
  assert.equal(prepaid.claims, 0); assert.equal(prepaid.issued, 0); assert.equal(prepaid.db.writes.length, 0)

  const before = invoiceHarness({ clientDetails: payg, shipmentRows: [{ id: SHIPMENT, tenant_id: TENANT, client_id: CLIENT, status: 'entregue', sell_price: 3.91, created_at: '2026-11-01T10:00:00Z' }] })
  const result = await before.emit('entregue')
  assert.equal(result.success, true, result.error); assert.equal(before.issued, 1)
})
