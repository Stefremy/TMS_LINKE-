const test=require('node:test'),{before,after}=test,assert=require('node:assert/strict'),fs=require('node:fs')
const{PGlite}=require('@electric-sql/pglite')
const T='11111111-1111-1111-1111-111111111111',A='22222222-2222-2222-2222-222222222222'
const STMT='88888888-8888-4888-8888-888888888888',NC='99999999-9999-4999-8999-999999999999',CUSTOM='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
let db
before(async()=>{
 db=await PGlite.create();await db.exec(`CREATE ROLE anon;CREATE ROLE authenticated;CREATE ROLE service_role;
 CREATE TABLE clients(id uuid PRIMARY KEY,tenant_id uuid NOT NULL);
 CREATE TABLE audit_log(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),tenant_id uuid NOT NULL,action text,details jsonb);
 CREATE TABLE shipments(id uuid PRIMARY KEY,tenant_id uuid,client_id uuid,status text,ops_substatus text,tracking_number text,carrier_tracking_number text,updated_at timestamptz DEFAULT clock_timestamp());
 CREATE TABLE client_transactions(id uuid PRIMARY KEY,tenant_id uuid,client_id uuid,status text,amount numeric,credited_at timestamptz);`)
 for(const f of ['20261023180000_client_messages.sql','20261203150000_client_messages_partial_receipts_credit_notes.sql','20261203170000_client_messages_audit_log_fallback.sql'])await db.exec(fs.readFileSync(`supabase/migrations/${f}`,'utf8'))
 await db.query('INSERT INTO clients VALUES($1,$2)',[A,T])
})
after(async()=>db?.close())
const put=async(id,action,details)=>db.query(`INSERT INTO audit_log(id,tenant_id,action,details) VALUES($1,$2,$3,$4)
 ON CONFLICT(id) DO UPDATE SET details=EXCLUDED.details`,[id,T,action,details])
const inbox=async()=>(await db.query('SELECT kind,title,body FROM client_messages ORDER BY created_at,id')).rows

test('SQL: invoice, each partial receipt and the settling receipt each reach the client inbox once',async()=>{
 const invoice={id:'s',client_id:A,moloni_document_id:123,moloni_document_number:'FT 2026/312',total_value:130.08}
 await put(STMT,'billing_statement',invoice)
 const r1={receipt_id:501,date:'2026-12-05',amount:70}
 await put(STMT,'billing_statement',{...invoice,status:'partial',invoice_gross:160,remaining_gross:90,receipts:[r1]})
 await put(STMT,'billing_statement',{...invoice,status:'partial',invoice_gross:160,remaining_gross:90,receipts:[r1],email_sent:true}) // unrelated update: no repeat
 const r2={receipt_id:502,date:'2026-12-20',amount:50.5}
 await put(STMT,'billing_statement',{...invoice,status:'partial',invoice_gross:160,remaining_gross:39.5,receipts:[r1,r2]})
 const r3={receipt_id:503,date:'2027-01-08',amount:39.5}
 await put(STMT,'billing_statement',{...invoice,status:'paid',moloni_receipt_id:503,invoice_gross:160,remaining_gross:0,receipts:[r1,r2,r3]})
 assert.deepEqual(await inbox(),[
  {kind:'invoice',title:'Nova fatura disponível',body:'A fatura FT 2026/312 está disponível para consulta em Faturas e Extratos.'},
  {kind:'payment',title:'Pagamento parcial registado',body:'Recebemos 70,00 € referentes à fatura FT 2026/312. Fica em dívida 90,00 €. O recibo está disponível em Faturas e Extratos.'},
  {kind:'payment',title:'Pagamento parcial registado',body:'Recebemos 50,50 € referentes à fatura FT 2026/312. Fica em dívida 39,50 €. O recibo está disponível em Faturas e Extratos.'},
  {kind:'payment',title:'Pagamento registado',body:'O pagamento da fatura FT 2026/312 foi registado. O respetivo recibo está disponível em Faturas e Extratos.'}])
})

test('SQL: a credit note reaches the inbox only once it is issued; external custom invoices never notify',async()=>{
 await db.exec('TRUNCATE client_messages,audit_log CASCADE')
 const note={client_id:A,invoice_number:'FT 2026/312',reason:'Desconto de 10%',state:'draft',total:16}
 await put(NC,'credit_note',note)
 assert.deepEqual(await inbox(),[])
 await put(NC,'credit_note',{...note,state:'issued',number:'NC 2026/5'})
 await put(NC,'credit_note',{...note,state:'issued',number:'NC 2026/5'})
 assert.deepEqual(await inbox(),[{kind:'invoice',title:'Nota de crédito emitida',body:'Foi emitida a nota de crédito NC 2026/5 de 16,00 € sobre a fatura FT 2026/312. Motivo: Desconto de 10%. Está disponível em Faturas e Extratos.'}])
 await put(CUSTOM,'custom_invoice',{client_id:null,invoice_number:'FAT-P-1',moloni_document_id:9,status:'partial',remaining_gross:5,receipts:[{receipt_id:7,amount:5,date:'2026-12-05'}]})
 assert.equal((await inbox()).length,1)
})

test('SQL: a broken notification never blocks the billing write',async()=>{
 await put('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','billing_statement',{client_id:A,moloni_document_id:124,status:'partial',receipts:[{receipt_id:900,amount:'not-a-number'}]})
 assert.equal((await db.query("SELECT count(*)::int n FROM audit_log WHERE id='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'")).rows[0].n,1)
})
