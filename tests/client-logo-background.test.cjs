const assert = require('node:assert/strict')
const { test } = require('node:test')
const { createLoader } = require('./helpers/load-typescript.cjs')

const { clearWhiteBackground } = createLoader({})('lib/client-portal/logo-background.ts')

// 6×6 white image with a red L-shape at (2,2),(3,2),(2,3).
function image(bg = [255, 255, 255]) {
  const d = new Uint8ClampedArray(6 * 6 * 4)
  for (let p = 0; p < 36; p++) d.set([...bg, 255], p * 4)
  for (const [x, y] of [[2, 2], [3, 2], [2, 3]]) d.set([200, 0, 0, 255], (y * 6 + x) * 4)
  d.set([255, 255, 255, 255], (3 * 6 + 3) * 4)
  return d
}

test('clears border-connected white and crops to the artwork', () => {
  const d = image()
  assert.deepEqual(clearWhiteBackground(d, 6, 6), { x: 2, y: 2, w: 2, h: 2 })
  assert.equal(d[3], 0) // corner now transparent
  assert.equal(d[(2 * 6 + 2) * 4 + 3], 255) // artwork kept
})

test('leaves logos without a white backdrop untouched', () => {
  const d = image([20, 40, 60])
  assert.equal(clearWhiteBackground(d, 6, 6), null)
  assert.equal(d[3], 255)
})
