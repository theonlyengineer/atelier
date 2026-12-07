/**
 * The browser extension, served by the daemon that it talks to.
 *
 * Installing it used to mean finding a checkout, which is the one thing a
 * container is supposed to spare you: the image has the daemon and nothing else.
 * So the daemon carries a copy of the extension and hands it out as a download,
 * and the dashboard walks you through loading it.
 *
 * Chrome will not let a web page, or anything else, install an extension that
 * is not in its store — "Load unpacked" is a person choosing a folder in
 * Developer mode, and that is the floor. What this module can do is make the
 * folder arrive in one click, already the right shape, with the version in its
 * name so that an old copy is recognisable.
 *
 * No dependencies: a zip is a short, well-specified format, and the extension
 * is a dozen small text files, so entries are stored rather than compressed.
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

/** The folder everything is zipped under, so extracting gives one folder to pick. */
export const FOLDER = 'atelier-extension'

/**
 * Where the extension lives. `src/http` and `dist/http` are the same depth under
 * `server/`, so the checkout and the container image (which copies it to
 * `/app/extension`) share one relative path. ATELIER_EXTENSION_DIR overrides it,
 * which is what the tests use.
 */
export function extensionDir(): string | null {
  const here = dirname(fileURLToPath(import.meta.url))
  const candidates = [process.env.ATELIER_EXTENSION_DIR, join(here, '..', '..', '..', 'extension')]
  for (const dir of candidates) {
    if (dir && existsSync(join(dir, 'manifest.json'))) return dir
  }
  return null
}

/** The version in the bundled manifest, or null when there is nothing bundled. */
export function bundledVersion(): string | null {
  const dir = extensionDir()
  if (!dir) return null
  try {
    const v = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf-8')).version
    return typeof v === 'string' ? v : null
  } catch {
    return null
  }
}

/** Every file worth shipping, relative to the folder, in a stable order. Hidden
 *  files and dependency folders are editor and tooling residue, not extension. */
function files(root: string): string[] {
  const out: string[] = []
  const walk = (dir: string) => {
    for (const name of readdirSync(dir).sort()) {
      if (name.startsWith('.') || name === 'node_modules') continue
      const full = join(dir, name)
      if (statSync(full).isDirectory()) walk(full)
      else out.push(relative(root, full).split(sep).join('/'))
    }
  }
  walk(root)
  return out
}

/* ------------------------------------------------------------------- zip */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

export function crc32(data: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]!) & 0xff]! ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

/** MS-DOS date and time, which is what a zip entry stamps. */
function dosStamp(d: Date): { time: number; date: number } {
  const year = Math.max(1980, d.getFullYear())
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
    date: ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  }
}

export interface Entry {
  name: string
  data: Buffer
  mtime: Date
}

/** A zip of the given entries, stored uncompressed, UTF-8 names, unix modes. */
export function zip(entries: Entry[]): Buffer {
  const parts: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0

  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf-8')
    const crc = crc32(e.data)
    const { time, date } = dosStamp(e.mtime)

    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4) // version needed
    local.writeUInt16LE(0x0800, 6) // flags: names are UTF-8
    local.writeUInt16LE(0, 8) // method: stored
    local.writeUInt16LE(time, 10)
    local.writeUInt16LE(date, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(e.data.length, 18)
    local.writeUInt32LE(e.data.length, 22)
    local.writeUInt16LE(name.length, 26)
    local.writeUInt16LE(0, 28)
    parts.push(local, name, e.data)

    const entry = Buffer.alloc(46)
    entry.writeUInt32LE(0x02014b50, 0)
    entry.writeUInt16LE((3 << 8) | 20, 4) // made by: unix, so the mode below is read
    entry.writeUInt16LE(20, 6)
    entry.writeUInt16LE(0x0800, 8)
    entry.writeUInt16LE(0, 10)
    entry.writeUInt16LE(time, 12)
    entry.writeUInt16LE(date, 14)
    entry.writeUInt32LE(crc, 16)
    entry.writeUInt32LE(e.data.length, 20)
    entry.writeUInt32LE(e.data.length, 24)
    entry.writeUInt16LE(name.length, 28)
    entry.writeUInt32LE(((0o100644 << 16) >>> 0), 38) // regular file, rw-r--r--
    entry.writeUInt32LE(offset, 42)
    central.push(entry, name)

    offset += local.length + name.length + e.data.length
  }

  const directory = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...parts, directory, end])
}

/**
 * The extension as a zip, or null when none is bundled.
 *
 * Rebuilt per request: it is a dozen small files and a download is a rare event,
 * and caching would only add a way for the zip to disagree with the folder.
 */
export function extensionZip(): { body: Buffer; version: string } | null {
  const dir = extensionDir()
  const version = bundledVersion()
  if (!dir || !version) return null
  const entries = files(dir).map((name) => ({
    name: `${FOLDER}/${name}`,
    data: readFileSync(join(dir, name)),
    mtime: statSync(join(dir, name)).mtime,
  }))
  return { body: zip(entries), version }
}
