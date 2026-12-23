/**
 * Reading an Android package: enough of it to list it in a store.
 *
 * Which app it is and which version come from the compiled manifest, its name and
 * picture from the resource table, and who signed it from the signing block. The
 * last is compared between versions, because a phone refuses an update signed by
 * somebody else, and it is better refused at publish than on the phone. Nothing is
 * verified here: the phone does that. Pure: bytes in, facts out.
 */
import { createHash } from 'node:crypto'
import { readZip } from './zipread.ts'

export class ApkError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ApkError'
  }
}

export interface Apk {
  package: string
  versionCode: number
  versionName: string
  minSdk: number
  targetSdk: number
  /** The app's own name, when the package says it in a way that can be read here. */
  label: string
  /** A bitmap launcher icon. An app that only ships vector icons has none; the phone sends one later. */
  icon: { mime: string; data: Buffer } | null
  /** SHA-256 of the signing certificate. */
  signer: string
}

/* ---------------------------------------------------------- binary chunks */

const STRING_POOL = 0x0001

function stringPool(buf: Buffer, at: number): string[] {
  const count = buf.readUInt32LE(at + 8)
  const utf8 = (buf.readUInt32LE(at + 16) & 0x100) !== 0
  const start = at + buf.readUInt32LE(at + 20)
  const offsets = at + buf.readUInt16LE(at + 2)
  const out: string[] = []
  for (let i = 0; i < count; i++) {
    let p = start + buf.readUInt32LE(offsets + i * 4)
    if (utf8) {
      p += buf[p]! & 0x80 ? 2 : 1
      let n = buf[p++]!
      if (n & 0x80) n = ((n & 0x7f) << 8) | buf[p++]!
      out.push(buf.toString('utf-8', p, p + n))
    } else {
      let n = buf.readUInt16LE(p)
      p += 2
      if (n & 0x8000) {
        n = ((n & 0x7fff) << 16) | buf.readUInt16LE(p)
        p += 2
      }
      out.push(buf.toString('utf16le', p, p + n * 2))
    }
  }
  return out
}

interface Value { type: number; data: number; text?: string }
const REFERENCE = 0x01
const STRING = 0x03

/** Attributes are matched on their resource id, since a shrinker may blank their names. */
const ATTR: Record<number, string> = {
  0x0101021b: 'versionCode', 0x0101021c: 'versionName', 0x0101020c: 'minSdkVersion', 0x01010270: 'targetSdkVersion',
  0x01010001: 'label', 0x01010002: 'icon', 0x01010272: 'testOnly',
}

/** The elements of a compiled XML file, in order, with their attributes by name. */
function elements(xml: Buffer): Array<{ name: string; attrs: Map<string, Value> }> {
  if (xml.length < 8 || xml.readUInt16LE(0) !== 0x0003) throw new ApkError('the manifest is not a compiled Android manifest')
  let strings: string[] = []
  let ids: number[] = []
  const out: Array<{ name: string; attrs: Map<string, Value> }> = []
  for (let at = 8; at + 8 <= xml.length; ) {
    const type = xml.readUInt16LE(at)
    const header = xml.readUInt16LE(at + 2)
    const size = xml.readUInt32LE(at + 4)
    if (size < 8 || at + size > xml.length) break
    if (type === STRING_POOL) strings = stringPool(xml, at)
    else if (type === 0x0180) ids = Array.from({ length: (size - header) / 4 }, (_, i) => xml.readUInt32LE(at + header + i * 4))
    else if (type === 0x0102) {
      const body = at + header
      const attrs = new Map<string, Value>()
      const first = body + xml.readUInt16LE(body + 8)
      const each = xml.readUInt16LE(body + 10)
      for (let i = 0; i < xml.readUInt16LE(body + 12); i++) {
        const a = first + i * each
        const nameAt = xml.readUInt32LE(a + 4)
        const valueType = xml[a + 15]!
        const data = xml.readUInt32LE(a + 16)
        attrs.set(ATTR[ids[nameAt] ?? 0] ?? strings[nameAt] ?? '', {
          type: valueType, data, ...(valueType === STRING ? { text: strings[data] ?? '' } : {}),
        })
      }
      out.push({ name: strings[xml.readUInt32LE(body + 4)] ?? '', attrs })
    }
    at += size
  }
  return out
}

/** Every value a resource has, across configurations. */
function resource(table: Buffer, id: number): Array<{ value: Value; language: string; density: number }> {
  const found: Array<{ value: Value; language: string; density: number }> = []
  if (table.length < 12 || table.readUInt16LE(0) !== 0x0002) return found
  const wantPackage = id >>> 24
  const wantType = (id >>> 16) & 0xff
  const wantEntry = id & 0xffff
  let strings: string[] = []
  for (let at = table.readUInt16LE(2); at + 8 <= table.length; ) {
    const type = table.readUInt16LE(at)
    const size = table.readUInt32LE(at + 4)
    if (size < 8 || at + size > table.length) break
    if (type === STRING_POOL) strings = stringPool(table, at)
    if (type === 0x0200 && table.readUInt32LE(at + 8) === wantPackage) {
      for (let c = at + table.readUInt16LE(at + 2); c + 8 <= at + size; ) {
        const chunk = table.readUInt16LE(c)
        const header = table.readUInt16LE(c + 2)
        const length = table.readUInt32LE(c + 4)
        if (length < 8) break
        if (chunk === 0x0201 && table[c + 8] === wantType) {
          const flags = table[c + 9]!
          const count = table.readUInt32LE(c + 12)
          const entries = c + table.readUInt32LE(c + 16)
          const config = c + 20
          let offset = -1
          if (flags & 0x01) {
            for (let i = 0; i < count; i++) if (table.readUInt16LE(c + header + i * 4) === wantEntry) offset = table.readUInt16LE(c + header + i * 4 + 2) * 4
          } else if (wantEntry < count) {
            if (flags & 0x02) {
              const o = table.readUInt16LE(c + header + wantEntry * 2)
              if (o !== 0xffff) offset = o * 4
            } else {
              const o = table.readUInt32LE(c + header + wantEntry * 4)
              if (o !== 0xffffffff) offset = o
            }
          }
          if (offset >= 0) {
            const e = entries + offset
            const entryFlags = table.readUInt16LE(e + 2)
            let value: Value | null = null
            if (entryFlags & 0x0008) value = { type: entryFlags >>> 8, data: table.readUInt32LE(e + 4) }
            else if (!(entryFlags & 0x0001)) {
              const v = e + table.readUInt16LE(e)
              value = { type: table[v + 3]!, data: table.readUInt32LE(v + 4) }
            }
            if (value) {
              if (value.type === STRING) value.text = strings[value.data] ?? ''
              found.push({ value, language: table.toString('latin1', config + 8, config + 10).replace(/\0/g, ''), density: table.readUInt16LE(config + 14) })
            }
          }
        }
        c += length
      }
    }
    at += size
  }
  return found
}

function resolveText(table: Buffer | undefined, value: Value | undefined, depth = 0): string {
  if (!value) return ''
  if (value.type === STRING) return value.text ?? ''
  if (value.type !== REFERENCE || !table || depth > 4) return ''
  const all = resource(table, value.data)
  const pick = all.find((r) => r.language === '') ?? all.find((r) => r.language === 'en') ?? all[0]
  return resolveText(table, pick?.value, depth + 1)
}

/** The sharpest bitmap among a resource's files. */
function iconPath(table: Buffer | undefined, value: Value | undefined): string {
  if (!table || value?.type !== REFERENCE) return ''
  // 0xfffe and 0xffff are "any" and "none", which is where the vector versions live.
  const files = resource(table, value.data)
    .filter((r) => /\.(png|webp)$/i.test(r.value.text ?? ''))
    .sort((a, b) => (b.density >= 0xfffe ? 0 : b.density) - (a.density >= 0xfffe ? 0 : a.density))
  return files[0]?.value.text ?? ''
}

/* -------------------------------------------------------------- signature */

/** The first certificate of the newest signature scheme in the APK signing block. */
function blockCertificate(apk: Buffer): Buffer | null {
  let end = -1
  for (let i = apk.length - 22; i >= Math.max(0, apk.length - 22 - 0xffff); i--) {
    if (apk.readUInt32LE(i) === 0x06054b50) { end = i; break }
  }
  if (end < 0) return null
  const directory = apk.readUInt32LE(end + 16)
  if (directory < 32 || apk.toString('latin1', directory - 16, directory) !== 'APK Sig Block 42') return null
  const size = Number(apk.readBigUInt64LE(directory - 24))
  const start = directory - size - 8
  if (start < 0) return null
  const blocks = new Map<number, Buffer>()
  for (let at = start + 8; at + 12 <= directory - 24; ) {
    const length = Number(apk.readBigUInt64LE(at))
    if (length < 4 || at + 8 + length > directory) break
    blocks.set(apk.readUInt32LE(at + 8), apk.subarray(at + 12, at + 8 + length))
    at += 8 + length
  }
  const block = blocks.get(0xf05368c0) ?? blocks.get(0x7109871a)
  if (!block) return null
  // Every level is length-prefixed: signers, the first signer, its signed data, then the digests before the certificates.
  const inner = (b: Buffer, at = 0) => b.subarray(at + 4, at + 4 + b.readUInt32LE(at))
  const signed = inner(inner(inner(block)))
  const certificates = inner(signed, 4 + signed.readUInt32LE(0))
  return inner(certificates)
}

/** The first certificate in an old-style (v1) signature file, which is PKCS#7. */
function pkcs7Certificate(der: Buffer): Buffer | null {
  const read = (at: number) => {
    const tag = der[at]!
    let length = der[at + 1]!
    let body = at + 2
    if (length & 0x80) {
      const n = length & 0x7f
      length = der.readUIntBE(body, n)
      body += n
    }
    return { tag, body, end: body + length }
  }
  const content = read(read(read(0).body).end) // [0] after the content type
  const signedData = read(content.body)
  for (let at = signedData.body; at < signedData.end; ) {
    const item = read(at)
    if (item.tag === 0xa0) return der.subarray(item.body, read(item.body).end)
    at = item.end
  }
  return null
}

/* ----------------------------------------------------------------- reading */

export function readApk(buf: Buffer): Apk {
  const wanted = (name: string) => name === 'AndroidManifest.xml' || name === 'resources.arsc' || /^META-INF\/[^/]+\.(RSA|DSA|EC)$/.test(name)
  let files: Map<string, Buffer>
  try {
    files = readZip(buf, undefined, (n) => wanted(n) || n === 'base/manifest/AndroidManifest.xml' || n === 'BundleConfig.pb')
  } catch (e) {
    throw new ApkError(`this is not an APK: ${(e as Error).message}`)
  }
  if (files.has('BundleConfig.pb') || files.has('base/manifest/AndroidManifest.xml')) {
    throw new ApkError('this is an app bundle (.aab), which a phone cannot install. Build an APK: ./gradlew assembleRelease or assembleDebug')
  }
  const manifest = files.get('AndroidManifest.xml')
  if (!manifest) throw new ApkError('this is not an APK: there is no AndroidManifest.xml in it')

  try {
    const all = elements(manifest)
    const root = all.find((e) => e.name === 'manifest')?.attrs
    const application = all.find((e) => e.name === 'application')?.attrs
    const usesSdk = all.find((e) => e.name === 'uses-sdk')?.attrs
    const table = files.get('resources.arsc')

    const pkg = root?.get('package')?.text ?? ''
    const versionCode = root?.get('versionCode')?.data ?? 0
    if (!/^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z0-9_]+)+$/.test(pkg)) throw new ApkError('the manifest has no package name')
    if (!versionCode) throw new ApkError('the manifest has no versionCode; set one and build again')
    if (root?.get('split')) throw new ApkError('this is one piece of a split APK. Build a single universal APK')
    if (application?.get('testOnly')?.data) {
      throw new ApkError('this APK is marked test-only, which a phone refuses to install. Build it with ./gradlew assembleDebug or assembleRelease rather than the IDE Run button')
    }

    const block = blockCertificate(buf)
    if (!block && (usesSdk?.get('targetSdkVersion')?.data ?? 0) >= 30) {
      throw new ApkError('this APK has no v2 signature, which a phone requires for its target Android version. Sign it with apksigner or a normal Gradle build')
    }
    const certificate = block ??
      [...files].filter(([n]) => n.startsWith('META-INF/')).map(([, d]) => pkcs7Certificate(d))[0]
    if (!certificate) throw new ApkError('this APK is not signed, so a phone would refuse it')

    const path = iconPath(table, application?.get('icon'))
    const data = path ? readZip(buf, undefined, (n) => n === path).get(path) : undefined
    const min = usesSdk?.get('minSdkVersion')?.data ?? 1

    return {
      package: pkg,
      versionCode,
      versionName: resolveText(table, root?.get('versionName')) || String(versionCode),
      minSdk: min,
      targetSdk: usesSdk?.get('targetSdkVersion')?.data ?? min,
      label: resolveText(table, application?.get('label')).slice(0, 80),
      icon: data ? { mime: path.toLowerCase().endsWith('.webp') ? 'image/webp' : 'image/png', data } : null,
      signer: createHash('sha256').update(certificate).digest('hex'),
    }
  } catch (e) {
    if (e instanceof ApkError) throw e
    throw new ApkError('this APK could not be read; it may be damaged')
  }
}
