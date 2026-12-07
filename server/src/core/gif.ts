/**
 * An animated GIF from a list of PNG pictures, with no dependencies: node:zlib
 * reads a PNG, a median cut picks one palette for all of them, and the rest is the
 * GIF89a format, which is short.
 *
 * What is drawn on the pictures (click rings, captions, a progress bar) is not drawn
 * here: the browser has fonts and a canvas and this has neither, so it arrives
 * already drawn and this only turns pictures into a file.
 */
import { inflateSync } from 'node:zlib'

export interface Rgba {
  width: number
  height: number
  data: Uint8Array // width * height * 4
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

/** An 8-bit, non-interlaced PNG of the kinds a browser writes: grey, RGB, palette, and each with alpha. */
export function decodePng(png: Buffer): Rgba {
  if (png.length < 33 || !png.subarray(0, 8).equals(PNG_SIGNATURE)) throw new Error('not a PNG')
  let width = 0, height = 0, depth = 0, colorType = 0, interlace = 0
  let palette: Buffer | null = null
  let trns: Buffer | null = null
  const idat: Buffer[] = []
  for (let at = 8; at + 8 <= png.length; ) {
    const length = png.readUInt32BE(at)
    const type = png.toString('ascii', at + 4, at + 8)
    const body = png.subarray(at + 8, at + 8 + length)
    if (type === 'IHDR') {
      width = body.readUInt32BE(0)
      height = body.readUInt32BE(4)
      depth = body[8]!
      colorType = body[9]!
      interlace = body[12]!
    } else if (type === 'PLTE') palette = Buffer.from(body)
    else if (type === 'tRNS') trns = Buffer.from(body)
    else if (type === 'IDAT') idat.push(body)
    else if (type === 'IEND') break
    at += 12 + length
  }
  if (!width || !height) throw new Error('PNG has no header')
  if (depth !== 8 || interlace !== 0) throw new Error(`unsupported PNG (${depth}-bit${interlace ? ', interlaced' : ''})`)
  const channels = ({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 } as Record<number, number>)[colorType]
  if (!channels) throw new Error(`unsupported PNG colour type ${colorType}`)

  const raw = inflateSync(Buffer.concat(idat))
  const stride = width * channels
  if (raw.length < (stride + 1) * height) throw new Error('PNG is truncated')
  const px = Buffer.alloc(stride * height)
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]!
    const src = y * (stride + 1) + 1
    const dst = y * stride
    for (let x = 0; x < stride; x++) {
      const left = x >= channels ? px[dst + x - channels]! : 0
      const up = y > 0 ? px[dst - stride + x]! : 0
      const upLeft = y > 0 && x >= channels ? px[dst - stride + x - channels]! : 0
      let add = 0
      switch (filter) {
        case 0: break
        case 1: add = left; break
        case 2: add = up; break
        case 3: add = (left + up) >> 1; break
        case 4: {
          const p = left + up - upLeft
          const pa = Math.abs(p - left), pb = Math.abs(p - up), pc = Math.abs(p - upLeft)
          add = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft
          break
        }
        default: throw new Error(`PNG filter ${filter}`)
      }
      px[dst + x] = (raw[src + x]! + add) & 0xff
    }
  }

  const out = new Uint8Array(width * height * 4)
  for (let i = 0, n = width * height; i < n; i++) {
    const o = i * 4
    const s = i * channels
    if (colorType === 6) { out[o] = px[s]!; out[o + 1] = px[s + 1]!; out[o + 2] = px[s + 2]!; out[o + 3] = px[s + 3]! }
    else if (colorType === 2) { out[o] = px[s]!; out[o + 1] = px[s + 1]!; out[o + 2] = px[s + 2]!; out[o + 3] = 255 }
    else if (colorType === 0) { out[o] = out[o + 1] = out[o + 2] = px[s]!; out[o + 3] = 255 }
    else if (colorType === 4) { out[o] = out[o + 1] = out[o + 2] = px[s]!; out[o + 3] = px[s + 1]! }
    else {
      const k = px[s]! * 3
      if (!palette || k + 2 >= palette.length) throw new Error('PNG palette index out of range')
      out[o] = palette[k]!; out[o + 1] = palette[k + 1]!; out[o + 2] = palette[k + 2]!
      out[o + 3] = trns && px[s]! < trns.length ? trns[px[s]!]! : 255
    }
  }
  return { width, height, data: out }
}

/** The picture drawn onto white, at another size: nearest neighbour, which is enough for a frame that is off by a few pixels. */
function fit(img: Rgba, width: number, height: number): Rgba {
  if (img.width === width && img.height === height) return img
  const out = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y++) {
    const sy = Math.min(img.height - 1, Math.floor((y * img.height) / height))
    for (let x = 0; x < width; x++) {
      const sx = Math.min(img.width - 1, Math.floor((x * img.width) / width))
      const s = (sy * img.width + sx) * 4, o = (y * width + x) * 4
      out[o] = img.data[s]!; out[o + 1] = img.data[s + 1]!; out[o + 2] = img.data[s + 2]!; out[o + 3] = 255
    }
  }
  return { width, height, data: out }
}

/** One palette of up to 256 colours for every frame, by median cut over a 5-bit-per-channel histogram. */
export function buildPalette(frames: Rgba[]): { palette: Uint8Array; lut: Uint8Array } {
  const counts = new Uint32Array(32768)
  for (const f of frames) {
    for (let i = 0, n = f.width * f.height; i < n; i++) {
      const o = i * 4
      counts[((f.data[o]! >> 3) << 10) | ((f.data[o + 1]! >> 3) << 5) | (f.data[o + 2]! >> 3)]!++
    }
  }
  const used: number[] = []
  for (let b = 0; b < 32768; b++) if (counts[b]) used.push(b)
  const channel = (bin: number, c: number) => (c === 0 ? bin >> 10 : c === 1 ? (bin >> 5) & 31 : bin & 31)

  interface Box { bins: number[]; total: number }
  const boxes: Box[] = [{ bins: used, total: used.reduce((n, b) => n + counts[b]!, 0) }]
  const spread = (box: Box) => {
    const lo = [31, 31, 31], hi = [0, 0, 0]
    for (const b of box.bins) for (let c = 0; c < 3; c++) {
      const v = channel(b, c)
      if (v < lo[c]!) lo[c] = v
      if (v > hi[c]!) hi[c] = v
    }
    let best = 0
    for (let c = 1; c < 3; c++) if (hi[c]! - lo[c]! > hi[best]! - lo[best]!) best = c
    return { axis: best, range: hi[best]! - lo[best]! }
  }
  while (boxes.length < 256) {
    // Split the box that is widest, weighted by how many pixels it holds.
    let pick = -1, score = 0
    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i]!
      if (b.bins.length < 2) continue
      const s = (spread(b).range + 1) * Math.sqrt(b.total)
      if (s > score) { score = s; pick = i }
    }
    if (pick < 0) break
    const box = boxes[pick]!
    const { axis } = spread(box)
    box.bins.sort((x, y) => channel(x, axis) - channel(y, axis))
    let acc = 0, cut = 1
    for (let i = 0; i < box.bins.length - 1; i++) {
      acc += counts[box.bins[i]!]!
      cut = i + 1
      if (acc >= box.total / 2) break
    }
    const a = box.bins.slice(0, cut), b = box.bins.slice(cut)
    const sum = (bins: number[]) => bins.reduce((n, x) => n + counts[x]!, 0)
    boxes.splice(pick, 1, { bins: a, total: sum(a) }, { bins: b, total: sum(b) })
  }

  const palette = new Uint8Array(768)
  const lut = new Uint8Array(32768)
  boxes.forEach((box, index) => {
    let r = 0, g = 0, b = 0
    for (const bin of box.bins) {
      const w = counts[bin]!
      r += (bin >> 10) * w; g += ((bin >> 5) & 31) * w; b += (bin & 31) * w
      lut[bin] = index
    }
    const t = box.total || 1
    const expand = (v: number) => Math.min(255, Math.round(((v / t) * 255) / 31))
    palette[index * 3] = expand(r); palette[index * 3 + 1] = expand(g); palette[index * 3 + 2] = expand(b)
  })
  return { palette, lut }
}

/** GIF's LZW: variable-width codes from 9 to 12 bits, a clear code when the table fills. */
export function lzw(indices: Uint8Array, minCodeSize = 8): Buffer {
  const clear = 1 << minCodeSize
  const eoi = clear + 1
  const bytes: number[] = []
  let cur = 0, shift = 0
  let codeSize = minCodeSize + 1
  let next = eoi + 1
  let table = new Map<number, number>()
  const emit = (code: number) => {
    cur |= code << shift
    shift += codeSize
    while (shift >= 8) {
      bytes.push(cur & 0xff)
      cur >>>= 8
      shift -= 8
    }
  }
  emit(clear)
  let prefix = indices[0]!
  for (let i = 1; i < indices.length; i++) {
    const k = indices[i]!
    const key = (prefix << 8) | k
    const hit = table.get(key)
    if (hit !== undefined) {
      prefix = hit
      continue
    }
    emit(prefix)
    if (next === 4096) {
      emit(clear)
      next = eoi + 1
      codeSize = minCodeSize + 1
      table = new Map()
    } else {
      if (next >= 1 << codeSize) codeSize++
      table.set(key, next++)
    }
    prefix = k
  }
  emit(prefix)
  emit(eoi)
  if (shift > 0) bytes.push(cur & 0xff)
  return Buffer.from(bytes)
}

const u16 = (n: number) => Buffer.from([n & 0xff, (n >> 8) & 0xff])

function subBlocks(data: Buffer): Buffer {
  const parts: Buffer[] = []
  for (let i = 0; i < data.length; i += 255) {
    const chunk = data.subarray(i, i + 255)
    parts.push(Buffer.from([chunk.length]), chunk)
  }
  parts.push(Buffer.from([0]))
  return Buffer.concat(parts)
}

export interface GifOptions {
  /** How long each picture stays, in ms. */
  frameMs?: number
  /** How long the last one stays. */
  holdMs?: number
}

/** An animated GIF of the pictures, in order, looping. */
export function encodeGif(pngs: Buffer[], options: GifOptions = {}): { gif: Buffer; width: number; height: number; frames: number } {
  if (!pngs.length) throw new Error('no frames to encode')
  const decoded = pngs.map(decodePng)
  const width = decoded[0]!.width
  const height = decoded[0]!.height
  const frames = decoded.map((f) => fit(f, width, height))
  const { palette, lut } = buildPalette(frames)
  const delay = (ms: number) => Math.max(2, Math.round(ms / 10))

  const parts: Buffer[] = [
    Buffer.from('GIF89a', 'ascii'),
    u16(width), u16(height),
    Buffer.from([0xf7, 0, 0]),
    Buffer.from(palette),
    Buffer.from([0x21, 0xff, 0x0b]), Buffer.from('NETSCAPE2.0', 'ascii'), Buffer.from([0x03, 0x01, 0x00, 0x00, 0x00]),
  ]
  frames.forEach((f, n) => {
    const last = n === frames.length - 1
    const indices = new Uint8Array(width * height)
    for (let i = 0; i < indices.length; i++) {
      const o = i * 4
      indices[i] = lut[((f.data[o]! >> 3) << 10) | ((f.data[o + 1]! >> 3) << 5) | (f.data[o + 2]! >> 3)]!
    }
    parts.push(
      Buffer.from([0x21, 0xf9, 0x04, 0x04]), u16(delay(last ? (options.holdMs ?? 1500) : (options.frameMs ?? 800))), Buffer.from([0, 0]),
      Buffer.from([0x2c]), u16(0), u16(0), u16(width), u16(height), Buffer.from([0]),
      Buffer.from([8]), subBlocks(lzw(indices, 8)),
    )
  })
  parts.push(Buffer.from([0x3b]))
  return { gif: Buffer.concat(parts), width, height, frames: frames.length }
}

/** How many pictures a GIF holds, by counting its image descriptors. Used to check a file, not to read one. */
export function gifFrameCount(gif: Buffer): number {
  let count = 0
  let at = 13
  const flags = gif[10]!
  if (flags & 0x80) at += 3 * (1 << ((flags & 7) + 1))
  while (at < gif.length) {
    const b = gif[at]!
    if (b === 0x3b) break
    if (b === 0x21) {
      at += 2
      while (gif[at]) at += gif[at]! + 1
      at++
    } else if (b === 0x2c) {
      count++
      const local = gif[at + 9]!
      at += 10
      if (local & 0x80) at += 3 * (1 << ((local & 7) + 1))
      at++
      while (gif[at]) at += gif[at]! + 1
      at++
    } else break
  }
  return count
}
