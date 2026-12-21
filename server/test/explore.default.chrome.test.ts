/**
 * A default install, in a real browser: exploring on, with the person's own
 * switch in the popup.
 *
 * This is the state every real user starts in. The switch is the one thing here
 * that is not a stub: Turn off and Allow are clicked in the popup, and the
 * daemon is expected to hear about each. An earlier version of this feature made
 * the debugger permission optional, which Chrome refuses ("cannot be listed as
 * optional"); a test that edited the manifest to get around the prompt is exactly
 * how that went unseen, so this one loads the manifest as shipped, and checks it
 * for warnings.
 *
 * The extension is unmodified, apart from the port it looks for.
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

test('a default install connects with exploring on', skip, async () => {
  const b = (await overview()).browsers[0]
  assert.equal(b.explore, true)
  const worker = await browser.targets().find((t: any) => t.type() === 'service_worker').worker()
  assert.equal(await worker.evaluate(() => typeof chrome.debugger?.attach), 'function')
})

test('the permissions exploring needs are granted by the manifest as shipped', skip, async () => {
  // Chrome refuses "debugger" as an optional permission ("cannot be listed as
  // optional. This permission will be omitted"), and an omitted permission is a
  // missing API, not an error anyone sees at run time. Checked against the real
  // grant: moving it back to optional makes this false.
  const worker = await browser.targets().find((t: any) => t.type() === 'service_worker').worker()
  const granted = await worker.evaluate(() => chrome.permissions.contains({ permissions: ['debugger', 'tabGroups'] }))
  assert.equal(granted, true)
  const manifest = JSON.parse(readFileSync(join(SRC, 'manifest.json'), 'utf-8'))
  assert.ok(!(manifest.optional_permissions ?? []).includes('debugger'), 'debugger cannot be optional')
})

test('an agent on a default install is not turned away', skip, async () => {
  const { body } = await rpc('tools/call', { name: 'explore_open', arguments: { url: 'about:blank', tab: 'first' } }, sessionId)
  assert.notEqual(body.result.isError, true, JSON.stringify(body.result))
  await rpc('tools/call', { name: 'explore_close', arguments: { tabs: ['first'] } }, sessionId)
})

test('Turn off in the popup turns exploring off for the daemon, and Allow turns it back on', skip, async () => {
  const page = await browser.newPage()
  await page.goto(`chrome-extension://${extId}/src/panel/panel.html`)
  await page.waitForSelector('#explore-off:not([hidden])')
  assert.match(await page.evaluate(() => document.getElementById('explore-text')!.textContent!), /Exploring/)
  await page.click('#explore-off')
  await page.waitForSelector('#explore-allow:not([hidden])', { timeout: 5000 })
  for (let i = 0; i < 40 && (await overview()).browsers[0].explore; i++) await new Promise((r) => setTimeout(r, 150))
  assert.equal((await overview()).browsers[0].explore, false)
  const { body } = await rpc('tools/call', { name: 'explore_open', arguments: { url: 'about:blank' } }, sessionId)
  assert.equal(body.result.isError, true)
  assert.match(body.result.content[0].text, /Exploring is off.*Allow exploring/, 'the person\'s own switch is respected')
  await page.click('#explore-allow')
  await page.waitForSelector('#explore-off:not([hidden])', { timeout: 5000 })
  for (let i = 0; i < 40 && !(await overview()).browsers[0].explore; i++) await new Promise((r) => setTimeout(r, 150))
  assert.equal((await overview()).browsers[0].explore, true)
  await page.close()
})

test('a tab the person is looking at can be handed to the agent from the popup, and taken back', skip, async () => {
  const toolCall = async (name: string, args: Record<string, unknown> = {}) => {
    const { body } = await rpc('tools/call', { name, arguments: args }, sessionId)
    return { error: body.result.isError === true, text: String(body.result.content?.[0]?.text ?? '') }
  }
  const theirs = await browser.newPage()
  await theirs.goto(`http://127.0.0.1:${PORT}/?theirs`)
  const setup = await browser.newPage()
  await setup.goto(`chrome-extension://${extId}/src/panel/panel.html`)
  const tabId = await setup.evaluate(async (u: string) => (await chrome.tabs.query({ url: u + '*' }))[0].id, `http://127.0.0.1:${PORT}/?theirs`)
  await setup.close()
  const page = await browser.newPage()
  await page.goto(`chrome-extension://${extId}/src/panel/panel.html?tab=${tabId}`)
  await page.waitForSelector('#explore-off:not([hidden])', { timeout: 5000 })
  await page.waitForSelector('#explore-adopt:not([hidden])', { timeout: 5000 })
  const shown = () => page.evaluate(() => ({
    adopt: !document.getElementById('explore-adopt')!.hidden,
    release: !document.getElementById('explore-release')!.hidden,
    text: document.getElementById('explore-this-text')!.textContent,
  }))
  assert.deepEqual(await shown(), { adopt: true, release: false, text: '' })
  await page.click('#explore-adopt')
  await page.waitForSelector('#explore-release:not([hidden])', { timeout: 5000 })
  assert.deepEqual(await shown(), { adopt: false, release: true, text: 'The agent is using this tab' })
  let list = ''
  for (let i = 0; i < 30 && !/handed over from your browser/.test(list); i++) {
    await new Promise((r) => setTimeout(r, 150))
    list = (await toolCall('explore_tabs')).text
  }
  assert.match(list, /handed over from your browser/)
  await page.click('#explore-release')
  await page.waitForSelector('#explore-adopt:not([hidden])', { timeout: 5000 })
  assert.match((await toolCall('explore_tabs')).text, /\[closed\]/)
  assert.ok((await browser.pages()).some((p: any) => p.url().includes('?theirs')), 'their tab is still open')
  await page.click('#explore-off')
  await theirs.close()
  await page.close()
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
  assert.deepEqual(sum, { allowed: false, tabs: 0, current: null })
  await page.close()
})
