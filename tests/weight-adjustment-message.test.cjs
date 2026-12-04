// Client message of a carrier weight adjustment (tiers move both ways since 2026-12-04), on a real Postgres.
// Figures from client «frm teste», Linke Expresso Continente: Até 1 Kg 3,62 €, Até 5 Kg 4,34 €, Até 10 Kg 4,77 €, fuel 11,2 %.
const test=require('node:test'),{before,after}=test,assert=require('node:assert/strict'),fs=require('node:fs')
const {PGlite}=require('@electric-sql/pglite')
const T='11111111-1111-1111-1111-111111111111',C='22222222-2222-2222-2222-222222222222',S='33333333-3333-4333-8333-333333333333',SN='44444444-4444-4444-8444-444444444444',M='55555555-5555-4555-8555-555555555555'
const sql=f=>fs.readFileSync(`supabase/migrations/${f}`,'utf8')
let db
before(async()=>{
 db=await PGlite.create();await db.exec(`CREATE ROLE anon;CREATE ROLE authenticated;CREATE ROLE service_role;
 CREATE TABLE public.clients(id uuid PRIMARY KEY,tenant_id uuid NOT NULL);
 CREATE TABLE public.audit_log(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),tenant_id uuid NOT NULL,action text NOT NULL,details jsonb,created_at timestamptz DEFAULT clock_timestamp());
 CREATE TABLE public.shipments(id uuid PRIMARY KEY,tenant_id uuid NOT NULL,client_id uuid,status text,carrier_code text,sell_price numeric,buy_price numeric,billing_statement_id uuid,tracking_number text,carrier_tracking_number text,created_at timestamptz DEFAULT now());
 CREATE TABLE public.billing_emission_claims(tenant_id uuid,shipment_id uuid,emission_id uuid,PRIMARY KEY(tenant_id,shipment_id));`)
 for(const f of ['20260921100000_client_transactions.sql','20261022180000_atomic_wallet_operations.sql','20261123150000_wallet_no_overdraft.sql','20261124120000_wallet_debit_with_vat.sql'])await db.exec(sql(f))
 const billing=sql('20261016140000_recurring_moloni_invoices.sql'),start=billing.indexOf('create or replace function public.claim_billing_shipments(')
 await db.exec(billing.slice(start,billing.indexOf('end $$;',start)+7))
 await db.exec(sql('20261023160000_carrier_weight_adjustments.sql'));await db.exec(sql('20261204120000_carrier_weight_adjustment_both_ways.sql'))
 await db.exec(sql('20261204130000_weight_adjustment_message_vat.sql'))
 // Same trigger as production (20261203150000); without client_messages the inbox reads audit_log rows.
 await db.exec(`CREATE TRIGGER client_message_audit_event AFTER INSERT OR UPDATE ON public.audit_log FOR EACH ROW
  WHEN (NEW.action IN ('shipment_weight_adjustment','billing_statement','custom_invoice','credit_note')) EXECUTE FUNCTION public.notify_client_system_event();`)
})
after(async()=>db?.close())

async function shipment({price,weight,vat=null}){
 await db.exec('TRUNCATE public.clients,public.audit_log,public.shipments,public.billing_emission_claims,public.wallet_reservations,public.client_transactions CASCADE')
 await db.query('INSERT INTO public.clients VALUES($1,$2)',[C,T])
 await db.query("INSERT INTO public.shipments(id,tenant_id,client_id,status,carrier_code,sell_price,buy_price,tracking_number) VALUES($1,$2,$3,'entregue','ctt',$4,2.98,'LTK8015792')",[S,T,C,price])
 await db.query("INSERT INTO public.audit_log(tenant_id,action,details)VALUES($1,'client_data',$2)",[T,{id:C,credit_limit:50,billing_type:vat===null?'conta_corrente':'pay_as_you_go'}])
 const [base,fuel]=price===4.83?[4.34,0.49]:price===5.3?[4.77,0.53]:[3.62,0.41]
 await db.query("INSERT INTO public.audit_log(id,tenant_id,action,details)VALUES($1,$2,'shipment_data',$3),($4,$2,'shipment_carrier_measurements',$5)",
  [SN,T,{id:S,client_id:C,weight_kg:weight,base_price:base,fuel_tax_amount:fuel,special_fees_amount:0,weight_pricing_basis:{version:1}},M,{shipment_id:S,carrier:'ctt'}])
 if(vat!==null)await db.query("INSERT INTO public.wallet_reservations(shipment_id,tenant_id,client_id,amount,state,reference,vat_pct) VALUES($1,$2,$3,$4,'consumed','LTK8015792',$5)",[S,T,C,price,vat])
}
const adjust=(plan,expected)=>db.query('SELECT public.apply_carrier_weight_adjustment($1,$2,$3,$4,$5,$6,$7,$8) result',[T,C,S,SN,M,expected,2.98,plan])
const message=async()=>{const r=(await db.query("SELECT details FROM public.audit_log WHERE action='client_message'")).rows;assert.equal(r.length,1,'exactly one inbox message');return r[0].details}
const balance=async()=>Number((await db.query('SELECT public.client_wallet_snapshot($1,$2) result',[T,C])).rows[0].result.balance)
const down={previousWeightKg:5,weightKg:0.8,previousPrice:4.83,price:4.03,difference:-0.8,buyPrice:2.71,basePrice:3.62,fuelAmount:0.41,fuelRatePct:11.2,previousTier:'Até 5 Kg',tier:'Até 1 Kg'}

test('pay as you go, 5 kg → 0,8 kg: short message with the new price; the VAT-inclusive difference returns to the balance',async()=>{
 await shipment({price:4.83,weight:5,vat:23});const before=await balance()
 assert.equal((await adjust({...down,vatPct:23,prepaid:true},4.83)).rows[0].result.status,'adjusted')
 const m=await message()
 assert.equal(m.title,'Ajuste de escalão por peso');assert.equal(m.reference,'LTK8015792')
 assert.equal(m.body,'O envio LTK8015792 foi ajustado para 4,03 € + IVA (−0,80 €).')
 assert.equal(Math.round((await balance()-before)*100)/100,0.98,'the wallet gets back the difference with VAT')
})

test('pay as you go, a heavier tier: the new price, and the difference with VAT debited from the balance',async()=>{
 await shipment({price:4.03,weight:1,vat:23});const before=await balance()
 const up={previousWeightKg:1,weightKg:7,previousPrice:4.03,price:5.3,difference:1.27,buyPrice:3.28,basePrice:4.77,fuelAmount:0.53,fuelRatePct:11.2,previousTier:'Até 1 Kg',tier:'Até 10 Kg',vatPct:23,prepaid:true}
 await adjust(up,4.03)
 assert.equal((await message()).body,'O envio LTK8015792 foi ajustado para 5,30 € + IVA (+1,27 €).')
 assert.equal(Math.round((before-await balance())*100)/100,1.56)
})

test('current account (frm teste), 12 kg → 4 kg: the message never mentions invoices',async()=>{
 await shipment({price:5.3,weight:12})
 await adjust({previousWeightKg:12,weightKg:4,previousPrice:5.3,price:4.83,difference:-0.47,buyPrice:2.98,basePrice:4.34,fuelAmount:0.49,fuelRatePct:11.2,tier:'Até 5 Kg',vatPct:23,prepaid:false},5.3)
 const body=(await message()).body;assert.equal(body,'O envio LTK8015792 foi ajustado para 4,83 € + IVA (−0,47 €).');assert.doesNotMatch(body,/fatur/i)
})

test('VAT-exempt destination (islands) shows the price without «+ IVA»',async()=>{
 await shipment({price:4.83,weight:5})
 await adjust({...down,vatPct:0,prepaid:false},4.83)
 assert.equal((await message()).body,'O envio LTK8015792 foi ajustado para 4,03 € (−0,80 €).')
})

test('an adjustment recorded without a VAT rate shows «+ IVA»',async()=>{
 await shipment({price:4.83,weight:5})
 await adjust(down,4.83)
 assert.equal((await message()).body,'O envio LTK8015792 foi ajustado para 4,03 € + IVA (−0,80 €).')
})

test('a malformed recorded value never drops the message',async()=>{
 await shipment({price:4.83,weight:5})
 await db.query("INSERT INTO public.audit_log(tenant_id,action,details)VALUES($1,'shipment_weight_adjustment',$2)",[T,{shipment_id:S,client_id:C,difference:'abc',price:'x',vatPct:'muito',weightKg:'?'}])
 const m=await message()
 assert.equal(m.body,'O envio LTK8015792 foi ajustado para um novo preço.')
})

test('shipment detail: a lighter tier reads as a credit (−), a heavier one as a charge (+), with VAT', () => {
 const React=require('react'),{renderToStaticMarkup}=require('react-dom/server'),{createLoader}=require('./helpers/load-typescript.cjs')
 const {WeightAdjustmentComparison}=createLoader({react:React,'react/jsx-runtime':require('react/jsx-runtime'),'lucide-react':require('lucide-react')})('components/shipments/CarrierMeasurementsPanel.tsx')
 const html=(a,prepaid)=>renderToStaticMarkup(React.createElement(WeightAdjustmentComparison,{carrier:'CTT',adjustment:{status:'adjusted',message:'',vatPct:23,prepaid,...a}})).replace(/[  ]/g,' ')
 const down=html({previousWeightKg:5,weightKg:0.8,previousPrice:4.83,price:4.03,previousTier:'Até 5 Kg',tier:'Até 1 Kg'},true)
 assert.match(down,/Diferença devolvida ao saldo/);assert.match(down,/−0,98 €/);assert.match(down,/\(−0,80 € s\/ IVA\)/);assert.doesNotMatch(down,/\+/)
 assert.match(html({previousWeightKg:12,weightKg:4,previousPrice:5.3,price:4.83},false),/Diferença a seu favor.*−0,58 €/)
 const up=html({previousWeightKg:1,weightKg:7,previousPrice:4.03,price:5.3},false)
 assert.match(up,/Diferença a cobrar.*\+1,56 €.*\(\+1,27 € s\/ IVA\)/)
})
