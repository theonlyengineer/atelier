import { test } from 'node:test'
import assert from 'node:assert/strict'
import { decodePng, encodeGif, gifFrameCount, lzw } from '../src/core/gif.ts'
import { readGif, writePng } from './gifkit.ts'

/** A picture of flat colours with a gradient and some noise, so the filters and the palette have something to do. */
function picture(w: number, h: number, seed: number): Uint8Array {
  const px = new Uint8Array(w * h * 4)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const o = (y * w + x) * 4
    const inBox = x > w / 4 && x < w / 2 && y > h / 4 && y < h / 2
    px[o] = inBox ? 220 : (x * 255) / w
    px[o + 1] = inBox ? 40 + seed * 30 : 200
    px[o + 2] = inBox ? 60 : (y * 255) / h
    px[o + 3] = 255
  }
  return px
}

test('a PNG written with every row filter decodes to the same pixels', () => {
  for (const type of [6, 2] as const) {
    const src = picture(37, 23, 1)
    const out = decodePng(writePng(37, 23, src, type))
    assert.equal(out.width, 37)
    assert.equal(out.height, 23)
    assert.ok(Buffer.from(out.data).equals(Buffer.from(src)), 'the same pixels')
  }
})

test('the LZW coder survives a table that fills and restarts', () => {
  // Long and varied enough to fill the 4096-entry table several times.
  const n = 60000
  const data = new Uint8Array(n)
  let s = 12345
  for (let i = 0; i < n; i++) { s = (s * 1103515245 + 12345) & 0x7fffffff; data[i] = (s >> 16) % 7 + (i % 50 === 0 ? 3 : 0) }
  const packed = lzw(data, 8)
  // Reuse the reader's decoder through a one-frame GIF: wrap the stream by hand.
  const palette = Buffer.alloc(768)
  const parts: Buffer[] = []
  for (let i = 0; i < packed.length; i += 255) parts.push(Buffer.from([Math.min(255, packed.length - i)]), packed.subarray(i, i + 255))
  const gif = Buffer.concat([
    Buffer.from('GIF89a'), Buffer.from([n & 0xff, n >> 8, 1, 0, 0xf7, 0, 0]), palette,
    Buffer.from([0x2c, 0, 0, 0, 0, n & 0xff, n >> 8, 1, 0, 0, 8]), ...parts, Buffer.from([0, 0x3b]),
  ])
  const back = readGif(gif)
  assert.equal(back.frames.length, 1)
  assert.equal(back.frames[0]!.length, n * 3)
})

test('frames become a looping GIF whose pictures come back close to the originals', () => {
  const w = 96, h = 64
  const srcs = [picture(w, h, 0), picture(w, h, 1), picture(w, h, 2)]
  const { gif, width, height, frames } = encodeGif(srcs.map((s) => writePng(w, h, s)), { frameMs: 500, holdMs: 1200 })
  assert.equal(width, w)
  assert.equal(height, h)
  assert.equal(frames, 3)
  assert.equal(gifFrameCount(gif), 3)
  const back = readGif(gif)
  assert.equal(back.loops, true)
  assert.deepEqual(back.delays, [500, 500, 1200])
  srcs.forEach((src, f) => {
    let worst = 0
    for (let i = 0; i < w * h; i++) for (let c = 0; c < 3; c++) worst = Math.max(worst, Math.abs(back.frames[f]![i * 3 + c]! - src[i * 4 + c]!))
    assert.ok(worst <= 40, `frame ${f}: the worst channel is off by ${worst} (a gradient needs more than 256 colours)`)
  })
})

test('a frame of another size is fitted to the first rather than breaking the file', () => {
  const { gif, width, height } = encodeGif([writePng(40, 30, picture(40, 30, 0)), writePng(50, 20, picture(50, 20, 1))])
  assert.equal(width, 40)
  assert.equal(height, 30)
  assert.equal(readGif(gif).frames.length, 2)
})

test('nothing to encode, and a file that is not a PNG, are said plainly', () => {
  assert.throws(() => encodeGif([]), /no frames/)
  assert.throws(() => decodePng(Buffer.from('definitely not a png, but long enough to pass a length check')), /not a PNG/)
})

test('flat colours, which is what a page is, come back almost exactly', () => {
  const w = 80, h = 50
  const colours = [[255, 255, 255], [20, 22, 28], [10, 132, 255], [255, 59, 48], [52, 199, 89], [142, 142, 147]]
  const px = new Uint8Array(w * h * 4)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const c = colours[(Math.floor(x / 14) + Math.floor(y / 9)) % colours.length]!
    px.set([c[0]!, c[1]!, c[2]!, 255], (y * w + x) * 4)
  }
  const back = readGif(encodeGif([writePng(w, h, px)]).gif)
  let worst = 0
  for (let i = 0; i < w * h; i++) for (let c = 0; c < 3; c++) worst = Math.max(worst, Math.abs(back.frames[0]![i * 3 + c]! - px[i * 4 + c]!))
  assert.ok(worst <= 8, `off by ${worst}`)
})

