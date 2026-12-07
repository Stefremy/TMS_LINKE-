const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createLoader } = require('./helpers/load-typescript.cjs')
const { pickRangeDay, shiftMonth, monthCells } = createLoader({})('lib/date-range.ts')

test('first click is the start, second the end, third starts again', () => {
  let range = pickRangeDay({ from: '', to: '' }, '2026-12-05')
  assert.deepEqual(range, { from: '2026-12-05', to: '' })
  range = pickRangeDay(range, '2026-12-09')
  assert.deepEqual(range, { from: '2026-12-05', to: '2026-12-09' })
  assert.deepEqual(pickRangeDay(range, '2026-12-01'), { from: '2026-12-01', to: '' })
})

test('an earlier second click swaps the two, and the same day twice is one day', () => {
  assert.deepEqual(pickRangeDay({ from: '2026-12-05', to: '' }, '2026-12-01'), { from: '2026-12-01', to: '2026-12-05' })
  assert.deepEqual(pickRangeDay({ from: '2026-12-05', to: '' }, '2026-12-05'), { from: '2026-12-05', to: '2026-12-05' })
})

test('months: year change, Monday first and leap years', () => {
  assert.equal(shiftMonth('2026-12', 1), '2027-01'); assert.equal(shiftMonth('2026-01', -1), '2025-12'); assert.equal(shiftMonth('2026-12', -12), '2025-12')
  const december = monthCells('2026-12') // 1 December 2026 is a Tuesday
  assert.deepEqual(december.slice(0, 2), [null, '2026-12-01']); assert.equal(december.at(-1), '2026-12-31')
  assert.equal(monthCells('2028-02').at(-1), '2028-02-29')
})
