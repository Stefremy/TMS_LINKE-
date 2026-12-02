const {test}=require('node:test')
const assert=require('node:assert/strict')
const {createLoader}=require('./helpers/load-typescript.cjs')
const {saftReminder,saftMonthLabel}=createLoader({})('lib/billing/saft-reminder.ts')

test('first days of the month ask for the previous month',()=>{
  assert.deepEqual(saftReminder('2026-12-02'),{period:'2026-11',label:'novembro de 2026'})
  assert.deepEqual(saftReminder('2026-12-10'),{period:'2026-11',label:'novembro de 2026'})
})
test('january asks for december of the previous year',()=>{
  assert.deepEqual(saftReminder('2027-01-01'),{period:'2026-12',label:'dezembro de 2026'})
})
test('no reminder after the window or for a bad date',()=>{
  assert.equal(saftReminder('2026-12-11'),null)
  assert.equal(saftReminder(''),null)
})
test('history labels',()=>{
  assert.equal(saftMonthLabel('2026-11'),'novembro de 2026')
  assert.equal(saftMonthLabel('bad'),'bad')
})
