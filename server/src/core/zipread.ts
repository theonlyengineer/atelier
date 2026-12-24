/**
 * Reading a zip.
 *
 * The other half of http/extension.ts, which only writes. A project file is a
 * zip a person may have opened and saved again with whatever their system uses,
 * so this reads stored entries and deflated ones, and nothing else: no zip64, no
 * encryption, no spanned archives. Anything outside that is refused by name
 * rather than half-read.
 *
 * Nothing here ever touches the filesystem. Entries are looked up by name in
 * memory, so a name like `../../etc/x` has nowhere to escape to; it is rejected
 * anyway, because a file that contains one was not made by this program.
 */
import { inflateRawSync } from 'node:zlib'

export class ZipError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ZipError'
  }
}

export interface ZipLimits {
  /** Most entries a file may hold. */
  entries: number
  /** Most bytes the entries may add up to once unpacked — the zip-bomb bound. */
  unpacked: number
}

export const DEFAULT_LIMITS: ZipLimits = { entries: 60_000, unpacked: 2 * 1024 ** 3 }

/** Names a person could not have meant: absolute, drive-lettered, or climbing out. */
export function safeName(name: string): boolean {
  if (!name || name.includes('\0') || name.includes('\\')) return false
  if (name.startsWith('/') || /^[A-Za-z]:/.test(name)) return false
  return !name.split('/').some((part) => part === '..')
}

/** Every file in the archive, by name. Directory entries are dropped. */
export function readZip(buf: Buffer, limits: ZipLimits = DEFAULT_LIMITS, want?: (name: string) => boolean): Map<string, Buffer> {
  // The end-of-central-directory record is the last 22 bytes unless a comment
  // follows it, so look backwards for the signature.
  let end = -1
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      end = i
      break
    }
  }
  if (end < 0) throw new ZipError('this is not a zip file')

  const count = buf.readUInt16LE(end + 10)
  let at = buf.readUInt32LE(end + 16)
  if (count === 0xffff || at === 0xffffffff) throw new ZipError('zip64 files are not supported')
  if (count > limits.entries) throw new ZipError(`too many files in the zip (${count})`)

  const out = new Map<string, Buffer>()
  let unpacked = 0
  for (let n = 0; n < count; n++) {
    if (at + 46 > buf.length || buf.readUInt32LE(at) !== 0x02014b50) throw new ZipError('the zip is damaged')
    const flags = buf.readUInt16LE(at + 8)
    const method = buf.readUInt16LE(at + 10)
    const packed = buf.readUInt32LE(at + 20)
    const size = buf.readUInt32LE(at + 24)
    const nameLen = buf.readUInt16LE(at + 28)
    const extraLen = buf.readUInt16LE(at + 30)
    const commentLen = buf.readUInt16LE(at + 32)
    const local = buf.readUInt32LE(at + 42)
    const name = buf.subarray(at + 46, at + 46 + nameLen).toString('utf-8')
    at += 46 + nameLen + extraLen + commentLen

    // A caller after a few entries of a large archive does not pay to unpack the rest.
    if (name.endsWith('/') || (want && !want(name))) continue
    if (flags & 1) throw new ZipError('encrypted zips are not supported')
    if (!safeName(name)) throw new ZipError(`the zip holds a file with an unsafe name: ${name}`)
    if (out.has(name)) throw new ZipError(`the zip holds ${name} twice`)

    unpacked += size
    if (unpacked > limits.unpacked) throw new ZipError('the zip unpacks to more than this daemon will take')

    if (local + 30 > buf.length || buf.readUInt32LE(local) !== 0x04034b50) throw new ZipError('the zip is damaged')
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28)
    if (start + packed > buf.length) throw new ZipError('the zip is truncated')
    const raw = buf.subarray(start, start + packed)

    let data: Buffer
    if (method === 0) data = Buffer.from(raw)
    else if (method === 8) {
      try {
        // maxOutputLength is what turns a bomb into an error instead of an
        // out-of-memory: the declared size is the file's own claim.
        data = inflateRawSync(raw, { maxOutputLength: size + 1 })
      } catch {
        throw new ZipError(`${name} could not be unpacked`)
      }
    } else throw new ZipError(`${name} uses a compression method this reader does not have`)
    if (data.length !== size) throw new ZipError(`${name} is not the size the zip says it is`)
    out.set(name, data)
  }
  return out
}
