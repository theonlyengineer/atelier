/**
 * The extension, handed out by the daemon.
 *
 * Chrome will not install an extension for you, so the most the dashboard can do
 * is make the folder arrive in one click and say, truthfully, whether it worked.
 * Both halves are held here: the zip has to be a real zip with the right folder
 * in it, and "connected" has to come from the extension actually saying hello.
 */
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { crc32 as nodeCrc32 } from 'node:zlib'
import { WebSocket } from 'ws'

process.env.ATELIER_HOME = mkdtempSync(join(tmpdir(), 'atelier-ext-'))
const PORT = 7803

const ext = await import('../src/http/extension.ts')
const { startDaemon } = await import('../src/daemon.ts')

/** A zip reader written independently of the writer, so the two cannot agree
 *  about a mistake. Stored entries only, which is all the writer makes. */
function unzip(buf: Buffer): Map<string, Buffer> {
  const out = new Map<string, Buffer>()
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  assert.ok(eocd >= 0, 'no end-of-central-directory record')
  const count = buf.readUInt16LE(eocd + 10)
  let at = buf.readUInt32LE(eocd + 16)
  for (let i = 0; i < count; i++) {
    assert.equal(buf.readUInt32LE(at), 0x02014b50, 'central directory entry')
    assert.equal(buf.readUInt16LE(at + 10), 0, 'stored, not compressed')
    const crc = buf.readUInt32LE(at + 16)
    const size = buf.readUInt32LE(at + 24)
    const nameLen = buf.readUInt16LE(at + 28)
    const local = buf.readUInt32LE(at + 42)
    const name = buf.subarray(at + 46, at + 46 + nameLen).toString('utf-8')
    assert.equal(buf.readUInt32LE(local), 0x04034b50, 'local header')
    const dataAt = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28)
    const data = buf.subarray(dataAt, dataAt + size)
    assert.equal(nodeCrc32(data), crc, `crc of ${name}`)
    out.set(name, Buffer.from(data))
    at += 46 + nameLen
  }
  return out
}

/* ------------------------------------------------------------------ zip */

test('crc32 agrees with the one in node', () => {
  for (const text of ['', 'a', 'atelier', 'x'.repeat(5000)]) {
    assert.equal(ext.crc32(Buffer.from(text)), nodeCrc32(Buffer.from(text)))
  }
})

test('a zip round-trips its files, under one folder, with names and bytes intact', () => {
  const entries = [
    { name: 'f/a.txt', data: Buffer.from('hello'), mtime: new Date() },
    { name: 'f/ü.bin', data: Buffer.from([0, 1, 2, 255]), mtime: new Date() },
    { name: 'f/empty', data: Buffer.alloc(0), mtime: new Date() },
  ]
  const back = unzip(ext.zip(entries))
  assert.deepEqual([...back.keys()], ['f/a.txt', 'f/ü.bin', 'f/empty'])
  assert.equal(back.get('f/a.txt')!.toString(), 'hello')
  assert.deepEqual([...back.get('f/ü.bin')!], [0, 1, 2, 255])
})

test('the bundled extension is the real one: manifest, scripts, and nothing hidden', () => {
  const built = ext.extensionZip()
  assert.ok(built, 'the checkout carries an extension')
  const files = unzip(built!.body)
  const manifest = JSON.parse(files.get(`${ext.FOLDER}/manifest.json`)!.toString())
  assert.equal(manifest.version, built!.version)
  assert.ok(files.has(`${ext.FOLDER}/src/background.js`))
  assert.ok(files.has(`${ext.FOLDER}/src/panel/panel.html`))
  for (const name of files.keys()) {
    assert.ok(name.startsWith(`${ext.FOLDER}/`), `${name} is outside the folder`)
    assert.ok(!name.split('/').some((part) => part.startsWith('.')), `${name} is hidden`)
    assert.ok(!name.includes('node_modules'))
  }
  // Byte for byte what is on disk, so what a person loads is what was reviewed.
  assert.deepEqual(
    files.get(`${ext.FOLDER}/src/background.js`),
    readFileSync(join(ext.extensionDir()!, 'src/background.js')),
  )
})

test('a different folder can be pointed at, and hidden files and dependencies stay out', () => {
  const dir = mkdtempSync(join(tmpdir(), 'atelier-extdir-'))
  mkdirSync(join(dir, 'src'))
  mkdirSync(join(dir, 'node_modules'))
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ version: '9.9.9' }))
  writeFileSync(join(dir, 'src', 'a.js'), 'a')
  writeFileSync(join(dir, '.DS_Store'), 'junk')
  writeFileSync(join(dir, 'node_modules', 'x.js'), 'junk')
  process.env.ATELIER_EXTENSION_DIR = dir
  try {
    assert.equal(ext.bundledVersion(), '9.9.9')
    const names = [...unzip(ext.extensionZip()!.body).keys()]
    assert.deepEqual(names, [`${ext.FOLDER}/manifest.json`, `${ext.FOLDER}/src/a.js`])
  } finally {
    delete process.env.ATELIER_EXTENSION_DIR
  }
})

/* --------------------------------------------------------------- daemon */

let stop: () => void
before(async () => {
  stop = (await startDaemon(PORT)).close
})
after(() => stop?.())

const overview = async () =>
  (await (await fetch(`http://127.0.0.1:${PORT}/api/overview`, { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } })).json() as any).result

test('the daemon serves the extension as a download named for its version', async () => {
  const res = await fetch(`http://127.0.0.1:${PORT}/extension.zip`)
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('content-type'), 'application/zip')
  const version = ext.bundledVersion()!
  assert.match(res.headers.get('content-disposition')!, new RegExp(`atelier-extension-${version.replace(/\./g, '\\.')}\\.zip`))
  const files = unzip(Buffer.from(await res.arrayBuffer()))
  assert.ok(files.has(`${ext.FOLDER}/manifest.json`))
})

test('the overview says which extension version this daemon carries', async () => {
  assert.equal((await overview()).extension.version, ext.bundledVersion())
})

test('"connected" comes from the extension saying hello, and carries the version it reported', async () => {
  assert.deepEqual((await overview()).browsers, [])
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`)
  await new Promise<void>((resolve, reject) => {
    ws.on('open', () => ws.send(JSON.stringify({ t: 'hello', profileId: 'ext-test', label: 'Test Chrome', browser: 'chrome', version: '0.0.1' })))
    ws.on('message', (m) => { if (JSON.parse(String(m)).t === 'hello.ok') resolve() })
    ws.on('error', reject)
  })
  const seen = (await overview()).browsers
  assert.equal(seen.length, 1)
  assert.equal(seen[0].label, 'Test Chrome')
  assert.equal(seen[0].version, '0.0.1')
  ws.close()
})

test('an older extension that sends no version is still connected, with the version unknown', async () => {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`)
  await new Promise<void>((resolve, reject) => {
    ws.on('open', () => ws.send(JSON.stringify({ t: 'hello', profileId: 'ext-old', label: 'Old Chrome', browser: 'chrome' })))
    ws.on('message', (m) => { if (JSON.parse(String(m)).t === 'hello.ok') resolve() })
    ws.on('error', reject)
  })
  const old = (await overview()).browsers.find((b: any) => b.profileId === 'ext-old')
  assert.equal(old.version, null)
  ws.close()
})
