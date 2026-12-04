/** A pixel counts as background when it is near-white (or already transparent). */
const isBackground = (d: Uint8ClampedArray, i: number) =>
  d[i + 3] < 16 || (d[i] > 235 && d[i + 1] > 235 && d[i + 2] > 235)

/**
 * If the logo sits on a white backdrop (most of its border is white), clear the white that is
 * connected to the border, in place, and return the box of what is left so the margin can be
 * cropped. White inside the artwork stays. Returns null when there is no white backdrop.
 */
export function clearWhiteBackground(d: Uint8ClampedArray, w: number, h: number) {
  const border: number[] = []
  for (let x = 0; x < w; x++) border.push(x, (h - 1) * w + x)
  for (let y = 1; y < h - 1; y++) border.push(y * w, y * w + w - 1)
  const white = border.filter(p => isBackground(d, p * 4)).length
  if (white < border.length * 0.8) return null

  // Flood fill from the border through background pixels.
  const seen = new Uint8Array(w * h)
  const stack = border.filter(p => isBackground(d, p * 4))
  for (const p of stack) seen[p] = 1
  while (stack.length) {
    const p = stack.pop()!
    d[p * 4 + 3] = 0
    const x = p % w
    for (const n of [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, p - w, p + w]) {
      if (n >= 0 && n < w * h && !seen[n] && isBackground(d, n * 4)) { seen[n] = 1; stack.push(n) }
    }
  }

  let left = w, top = h, right = -1, bottom = -1
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (d[(y * w + x) * 4 + 3] === 0) continue
    if (x < left) left = x
    if (x > right) right = x
    if (y < top) top = y
    if (y > bottom) bottom = y
  }
  return right < 0 ? null : { x: left, y: top, w: right - left + 1, h: bottom - top + 1 }
}
