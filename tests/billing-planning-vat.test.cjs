const {test}=require('node:test')
const assert=require('node:assert/strict')
const {createLoader}=require('./helpers/load-typescript.cjs')
const {outstandingWithVat}=createLoader({})('lib/billing/planning.ts')

test('the VAT-inclusive amount is Moloni\'s issued total when nothing was credited',()=>{
  assert.equal(outstandingWithVat(3107,2526,2526),3107)
})
test('a partial credit note reduces the VAT-inclusive amount in the same proportion',()=>{
  assert.equal(outstandingWithVat(12300,5000,10000),6150)
})
test('an exempt invoice (islands, abroad) keeps total = net',()=>{
  assert.equal(outstandingWithVat(2526,2526,2526),2526)
})
test('unknown Moloni total or unknown net shows as unavailable, never a guess',()=>{
  assert.equal(outstandingWithVat(null,2526,2526),null);assert.equal(outstandingWithVat(3107,null,2526),null)
})
