/** Test helpers: a PNG writer that uses every row filter, and a GIF reader, so the encoder is checked against the format and not against itself. */
import { deflateSync } from 'node:zlib'

const crcTable = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()
const crc = (b: Buffer) => {
  let c = 0xffffffff
  for (const x of b) c = crcTable[(c ^ x) & 0xff]! ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}
const chunk = (type: string, body: Buffer) => {
  const head = Buffer.alloc(8)
  head.writeUInt32BE(body.length, 0)
  head.write(type, 4, 'ascii')
  const tail = Buffer.alloc(4)
  tail.writeUInt32BE(crc(Buffer.concat([head.subarray(4), body])), 0)
  return Buffer.concat([head, body, tail])
}

/** An RGBA picture as a PNG; row y uses filter y % 5, so all five are exercised. */
export function writePng(width: number, height: number, rgba: Uint8Array, colorType: 6 | 2 = 6): Buffer {
  const ch = colorType === 6 ? 4 : 3
  const stride = width * ch
  const px = Buffer.alloc(stride * height)
  for (let i = 0; i < width * height; i++) for (let c = 0; c < ch; c++) px[i * ch + c] = rgba[i * 4 + c]!
  const rows: Buffer[] = []
  for (let y = 0; y < height; y++) {
    const filter = y % 5
    const row = Buffer.alloc(stride + 1)
    row[0] = filter
    for (let x = 0; x < stride; x++) {
      const raw = px[y * stride + x]!
      const left = x >= ch ? px[y * stride + x - ch]! : 0
      const up = y > 0 ? px[(y - 1) * stride + x]! : 0
      const ul = y > 0 && x >= ch ? px[(y - 1) * stride + x - ch]! : 0
      let sub = 0
      if (filter === 1) sub = left
      else if (filter === 2) sub = up
      else if (filter === 3) sub = (left + up) >> 1
      else if (filter === 4) {
        const p = left + up - ul
        const pa = Math.abs(p - left), pb = Math.abs(p - up), pc = Math.abs(p - ul)
        sub = pa <= pb && pa <= pc ? left : pb <= pc ? up : ul
      }
      row[1 + x] = (raw - sub) & 0xff
    }
    rows.push(row)
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = colorType
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0)),
  ])
}

function lzwDecode(data: Buffer, minCode: number): number[] {
  const clear = 1 << minCode, eoi = clear + 1
  let size = minCode + 1
  let table: number[][] = []
  const reset = () => {
    table = []
    for (let i = 0; i < clear; i++) table[i] = [i]
    table[clear] = []
    table[eoi] = []
    size = minCode + 1
  }
  reset()
  let bit = 0
  const read = () => {
    let v = 0
    for (let i = 0; i < size; i++, bit++) v |= ((data[bit >> 3]! >> (bit & 7)) & 1) << i
    return v
  }
  const out: number[] = []
  let prev: number[] | null = null
  while (bit < data.length * 8) {
    const code = read()
    if (code === clear) { reset(); prev = null; continue }
    if (code === eoi) break
    const entry: number[] = code < table.length ? table[code]! : [...prev!, prev![0]!]
    for (const v of entry) out.push(v)
    if (prev && table.length < 4096) {
      table.push([...prev, entry[0]!])
      if (table.length === 1 << size && size < 12) size++
    }
    prev = entry
  }
  return out
}

export interface DecodedGif {
  width: number
  height: number
  loops: boolean
  delays: number[]
  /** Each frame as RGB triples. */
  frames: Uint8Array[]
}

export function readGif(gif: Buffer): DecodedGif {
  if (gif.toString('ascii', 0, 6) !== 'GIF89a') throw new Error('not a GIF89a')
  const width = gif.readUInt16LE(6), height = gif.readUInt16LE(8)
  const flags = gif[10]!
  let at = 13
  const table = gif.subarray(at, at + 3 * (1 << ((flags & 7) + 1)))
  at += table.length
  const frames: Uint8Array[] = []
  const delays: number[] = []
  let loops = false
  while (at < gif.length && gif[at] !== 0x3b) {
    if (gif[at] === 0x21) {
      const label = gif[at + 1]!
      if (label === 0xf9) delays.push(gif.readUInt16LE(at + 4) * 10)
      if (label === 0xff && gif.toString('ascii', at + 3, at + 14) === 'NETSCAPE2.0') loops = true
      at += 2
      while (gif[at]) at += gif[at]! + 1
      at++
    } else if (gif[at] === 0x2c) {
      at += 10
      const min = gif[at++]!
      const parts: Buffer[] = []
      while (gif[at]) { parts.push(gif.subarray(at + 1, at + 1 + gif[at]!)); at += gif[at]! + 1 }
      at++
      const idx = lzwDecode(Buffer.concat(parts), min)
      const rgb = new Uint8Array(width * height * 3)
      for (let i = 0; i < width * height; i++) for (let c = 0; c < 3; c++) rgb[i * 3 + c] = table[idx[i]! * 3 + c]!
      frames.push(rgb)
    } else throw new Error('unexpected block ' + gif[at])
  }
  return { width, height, loops, delays, frames }
}
