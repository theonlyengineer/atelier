/**
 * A default install, in a real browser: exploring not allowed.
 *
 * This is the state every real user starts in, and the one the other Chrome test
 * cannot see, because that test grants the optional permissions to be able to
 * drive pages. Without them `chrome.debugger` does not exist, and the extension
 * has to start, connect, record and replay all the same — a service worker that
 * throws at load does not register, and would take everything else with it.
 *
 * The extension is loaded unmodified, apart from the port it looks for.
 */
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const SRC = join(HERE, '..', '..', 'extension')
const CHROME = [process.env.CHROME_PATH, '/usr/bin/google-chrome', '/usr/bin/chromium'].find((p) => p && existsSync(p))

process.env.ATELIER_HOME = mkdtempSync(join(tmpdir(), 'atelier-xdefault-'))
const PORT = 7808

const { startDaemon } = await import('../src/daemon.ts')
const repo = await import('../src/db/repo.ts')

let stop: () => void
let browser: any
let extId = ''
let sessionId = ''
const HEADERS: Record<string, string> = { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: '' }
let n = 0
async function rpc(method: string, params: unknown = {}, sid?: string) {
  const res = await fetch(`http://127.0.0.1:${PORT}/mcp`, {
    method: 'POST', headers: { ...HEADERS, ...(sid ? { 'mcp-session-id': sid } : {}) },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++n, method, params }),
  })
  const raw = await res.text()
  const line = (res.headers.get('content-type') ?? '').includes('event-stream') ? raw.split('\n').find((l) => l.startsWith('data:'))!.slice(5).trim() : raw
  return { res, body: line ? JSON.parse(line) : null }
}
const overview = async () =>
  (await (await fetch(`http://127.0.0.1:${PORT}/api/overview`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).json()).result

before(async () => {
  if (!CHROME) return
  stop = (await startDaemon(PORT)).close
  HEADERS.authorization = `Bearer ${repo.activeProject().token}`
  const init = await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '0' } })
  sessionId = init.res.headers.get('mcp-session-id')!
  await rpc('notifications/initialized', {}, sessionId)

  const dir = mkdtempSync(join(tmpdir(), 'atelier-extdef-'))
  cpSync(SRC, dir, { recursive: true })
  const proto = readFileSync(join(dir, 'src', 'protocol.js'), 'utf-8').replace(/CANDIDATE_PORTS = \[[^\]]*\]/, `CANDIDATE_PORTS = [${PORT}]`)
  writeFileSync(join(dir, 'src', 'protocol.js'), proto)

  const puppeteer = (await import('puppeteer-core')).default
  browser = await puppeteer.launch({ executablePath: CHROME, headless: true, pipe: true, enableExtensions: [dir], args: ['--no-sandbox', '--disable-gpu'] })
  const until = Date.now() + 15000
  for (;;) {
    if ((await overview()).browsers.length) break
    if (Date.now() > until) throw new Error('the extension never connected')
    await new Promise((r) => setTimeout(r, 300))
  }
  const worker = browser.targets().find((t: any) => t.type() === 'service_worker')
  extId = new URL(worker.url()).host
})
after(async () => {
  await browser?.close()
  stop?.()
})
const skip = { skip: CHROME ? false : 'no Chrome on this machine' }

test('without the permissions the extension still starts, connects, and says exploring is off', skip, async () => {
  const b = (await overview()).browsers[0]
  assert.equal(b.explore, false)
  const worker = await browser.targets().find((t: any) => t.type() === 'service_worker').worker()
  assert.equal(await worker.evaluate(() => typeof chrome.debugger), 'undefined', 'the test is really running without the API')
})

test('an agent that tries to explore is told, in words for the person, what to do', skip, async () => {
  const { body } = await rpc('tools/call', { name: 'explore_open', arguments: { url: 'example.com' } }, sessionId)
  assert.equal(body.result.isError, true)
  assert.match(body.result.content[0].text, /Exploring is off.*Allow exploring/)
})

test('the popup draws the Allow button and nothing throws', skip, async () => {
  const page = await browser.newPage()
  const errors: string[] = []
  page.on('pageerror', (e: Error) => errors.push(e.message))
  await page.goto(`chrome-extension://${extId}/src/panel/panel.html`)
  await page.waitForFunction(() => document.getElementById('explore-text')?.textContent?.includes('explore'), { timeout: 8000 })
  const state = await page.evaluate(() => ({
    allow: !document.getElementById('explore-allow')!.hidden,
    off: !document.getElementById('explore-off')!.hidden,
    close: !document.getElementById('explore-close')!.hidden,
    text: document.getElementById('explore-text')!.textContent,
  }))
  assert.deepEqual(state, { allow: true, off: false, close: false, text: 'Let your agent explore the web' })
  assert.deepEqual(errors, [])
  await page.close()
})

test('recording still works without the debugger: the worker answers the popup', skip, async () => {
  const page = await browser.newPage()
  await page.goto(`chrome-extension://${extId}/src/panel/panel.html`)
  const hello = await page.evaluate(() => chrome.runtime.sendMessage({ t: 'panel.hello' }))
  assert.equal(hello.connected, true)
  const sum = await page.evaluate(() => chrome.runtime.sendMessage({ t: 'panel.explore.status' }))
  assert.deepEqual(sum, { allowed: false, tabs: 0 })
  await page.close()
})
