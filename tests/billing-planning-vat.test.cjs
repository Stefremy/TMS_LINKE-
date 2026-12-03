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

test('amount search parses Portuguese amounts and matches net or VAT totals',()=>{
  const {parseAmountQuery,amountMatches}=createLoader({})('lib/billing/planning.ts')
  assert.deepEqual(parseAmountQuery('26,04 €'),{cents:2604,wholeEuros:false})
  assert.deepEqual(parseAmountQuery('1.234,56'),{cents:123456,wholeEuros:false})
  assert.deepEqual(parseAmountQuery('1.234'),{cents:123400,wholeEuros:true})
  assert.deepEqual(parseAmountQuery('443.57'),{cents:44357,wholeEuros:false})
  assert.equal(parseAmountQuery('abc'),null)
  assert.equal(amountMatches(parseAmountQuery('26,04'),[2526,2604]),true)
  assert.equal(amountMatches(parseAmountQuery('26'),[2604]),true)
  assert.equal(amountMatches(parseAmountQuery('26,05'),[2526,2604,null]),false)
})
