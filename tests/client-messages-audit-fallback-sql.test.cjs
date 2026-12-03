const test=require('node:test'),{before,after}=test,assert=require('node:assert/strict'),fs=require('node:fs')
const{PGlite}=require('@electric-sql/pglite')
// Production has no public.client_messages: the trigger must write the audit_log rows the portal inbox reads.
const T='11111111-1111-1111-1111-111111111111',A='22222222-2222-2222-2222-222222222222'
const OLD='77777777-7777-4777-8777-777777777777',STMT='88888888-8888-4888-8888-888888888888',NC='99999999-9999-4999-8999-999999999999'
let db
before(async()=>{
 db=await PGlite.create();await db.exec(`CREATE ROLE anon;CREATE ROLE authenticated;
 CREATE TABLE clients(id uuid PRIMARY KEY,tenant_id uuid NOT NULL);
 CREATE TABLE shipments(id uuid PRIMARY KEY,tenant_id uuid,client_id uuid,status text,ops_substatus text,tracking_number text,carrier_tracking_number text,updated_at timestamptz);
 CREATE TABLE audit_log(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),tenant_id uuid NOT NULL,action text NOT NULL,details jsonb,created_at timestamptz DEFAULT now());`)
 await db.query('INSERT INTO clients VALUES($1,$2)',[A,T])
 // An invoice issued before the fix: later updates must not announce it.
 await db.query(`INSERT INTO audit_log(id,tenant_id,action,details) VALUES($1,$2,'billing_statement',$3)`,[OLD,T,{client_id:A,moloni_document_id:50,moloni_document_number:'FT 2026/50'}])
 await db.exec(fs.readFileSync('supabase/migrations/20261203150000_client_messages_partial_receipts_credit_notes.sql','utf8'))
 await db.exec(fs.readFileSync('supabase/migrations/20261203170000_client_messages_audit_log_fallback.sql','utf8'))
})
after(async()=>db?.close())
const put=async(id,action,details)=>db.query(`INSERT INTO audit_log(id,tenant_id,action,details) VALUES($1,$2,$3,$4)
 ON CONFLICT(id) DO UPDATE SET details=EXCLUDED.details`,[id,T,action,details])
const inbox=async()=>(await db.query(`SELECT details FROM audit_log WHERE action='client_message' ORDER BY created_at,details->>'created_at',details->>'source_key'`)).rows.map(r=>r.details)

test('SQL fallback: messages land in audit_log in the shape the portal reads, once each, never for old invoices',async()=>{
 await put(OLD,'billing_statement',{client_id:A,moloni_document_id:50,moloni_document_number:'FT 2026/50',email_sent:true})
 assert.deepEqual(await inbox(),[])
 const invoice={client_id:A,moloni_document_number:'FT 2026/312'}
 await put(STMT,'billing_statement',invoice) // draft, not yet in Moloni
 await put(STMT,'billing_statement',{...invoice,moloni_document_id:123})
 const r1={receipt_id:501,date:'2026-12-05',amount:70}
 await put(STMT,'billing_statement',{...invoice,moloni_document_id:123,status:'partial',remaining_gross:90,receipts:[r1]})
 await put(STMT,'billing_statement',{...invoice,moloni_document_id:123,status:'partial',remaining_gross:90,receipts:[r1],email_sent:true})
 await put(NC,'credit_note',{client_id:A,invoice_number:'FT 2026/312',state:'issued',number:'NC 2026/5',total:9})
 await put(NC,'credit_note',{client_id:A,invoice_number:'FT 2026/312',state:'issued',number:'NC 2026/5',total:9,pdf:'x'})
 const rows=await inbox()
 assert.deepEqual(rows.map(r=>[r.source_key,r.title]),[['invoice:123','Nova fatura disponível'],['receipt:501','Pagamento parcial registado'],['credit:'+NC,'Nota de crédito emitida']])
 for(const r of rows){
  assert.equal(r.client_id,A);assert.equal(r.section,'faturas');assert.match(r.id,/^[0-9a-f-]{36}$/);assert.ok(!Number.isNaN(Date.parse(r.created_at)))
 }
 assert.equal(rows[1].body,'Recebemos 70,00 € referentes à fatura FT 2026/312. Fica em dívida 90,00 €. O recibo está disponível em Faturas e Extratos.')
})
