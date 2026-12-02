const {test}=require('node:test')
const assert=require('node:assert/strict')
const {createLoader}=require('./helpers/load-typescript.cjs')
const {viewPendingClients}=createLoader({})('lib/billing/pending-clients-view.ts')

const row=(short_name,nif,activeCount,totalValue,unpaid=0)=>({client:{short_name,nif},activeCount,totalValue,clientUnpaid:unpaid?[{}]:[],unpaidTotal:unpaid})
const rows=[row('ENCANTO PERFEITO','221912932',33,112.83),row('Afranio Luiz Cavallier Junior','297050818',19,68.21,364.85),
  row('O Estranho Pomar do Rua','227075919',0,0,25.26),row('Ábaco Lda','500000000',1,3.39,38.82)]
const names=list=>list.map(r=>r.client.short_name)

test('default keeps the current order: biggest total (to invoice + awaiting receipt) first',()=>{
  assert.deepEqual(names(viewPendingClients(rows,{})),['Afranio Luiz Cavallier Junior','ENCANTO PERFEITO','Ábaco Lda','O Estranho Pomar do Rua'])
})
test('search matches name or NIF, ignoring accents and case',()=>{
  assert.deepEqual(names(viewPendingClients(rows,{search:'encanto'})),['ENCANTO PERFEITO'])
  assert.deepEqual(names(viewPendingClients(rows,{search:'abaco'})),['Ábaco Lda'])
  assert.deepEqual(names(viewPendingClients(rows,{search:'2970'})),['Afranio Luiz Cavallier Junior'])
  assert.deepEqual(viewPendingClients(rows,{search:'nobody'}),[])
})
test('filters: only to invoice, only awaiting receipt, or both',()=>{
  assert.equal(viewPendingClients(rows,{filter:'to_invoice'}).length,3)
  assert.deepEqual(names(viewPendingClients(rows,{filter:'awaiting',sort:'name_asc'})),['Ábaco Lda','Afranio Luiz Cavallier Junior','O Estranho Pomar do Rua'])
  assert.deepEqual(names(viewPendingClients(rows,{filter:'both',sort:'name_asc'})),['Ábaco Lda','Afranio Luiz Cavallier Junior'])
})
test('sorts by value to invoice, awaiting value, shipment count and name both ways (accents sort as letters)',()=>{
  assert.equal(names(viewPendingClients(rows,{sort:'to_invoice'}))[0],'ENCANTO PERFEITO')
  assert.equal(names(viewPendingClients(rows,{sort:'awaiting'}))[0],'Afranio Luiz Cavallier Junior')
  assert.equal(names(viewPendingClients(rows,{sort:'shipments'}))[0],'ENCANTO PERFEITO')
  assert.deepEqual(names(viewPendingClients(rows,{sort:'name_asc'})),['Ábaco Lda','Afranio Luiz Cavallier Junior','ENCANTO PERFEITO','O Estranho Pomar do Rua'])
  assert.equal(names(viewPendingClients(rows,{sort:'name_desc'}))[0],'O Estranho Pomar do Rua')
})
test('the input list is never mutated',()=>{
  const before=names(rows);viewPendingClients(rows,{sort:'name_desc'});assert.deepEqual(names(rows),before)
})
