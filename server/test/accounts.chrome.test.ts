/**
 * Accounts against the extension as shipped, in real Chrome.
 *
 * Every other test of the extension's network path stubs `fetch`, and a stub that
 * answers yes cannot show what the browser itself would refuse: a custom request
 * header the daemon never allowed, a WebSocket whose hello carries no session.
 * This loads the real extension, turns accounts on underneath it, and signs in
 * through the real popup.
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

process.env.ATELIER_HOME = mkdtempSync(join(tmpdir(), 'atelier-xacct-'))
const PORT = 7810
const BASE = `http://127.0.0.1:${PORT}`
const WHO = { email: 'ada@example.com', password: 'correct horse battery' }

const { startDaemon } = await import('../src/daemon.ts')

let stop: () => void
let browser: any
let extId = ''
let cookie = ''
const post = (path: string, body: unknown = {}, headers: Record<string, string> = {}) =>
  fetch(`${BASE}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) })
const browsers = async () =>
  (await (await post('/api/overview', {}, { cookie, 'x-atelier-ui': '1' })).json()).result.browsers as unknown[]
const waitFor = async (what: string, ok: () => Promise<boolean>, ms = 15000) => {
  const until = Date.now() + ms
  while (!(await ok())) {
    if (Date.now() > until) throw new Error(`timed out waiting for ${what}`)
    await new Promise((r) => setTimeout(r, 250))
  }
}

before(async () => {
  if (!CHROME) return
  stop = (await startDaemon(PORT)).close
  const dir = mkdtempSync(join(tmpdir(), 'atelier-extacct-'))
  cpSync(SRC, dir, { recursive: true })
  // Only the port it looks for is changed; both files that probe for one.
  const patch = (rel: string, from: RegExp, to: string) => {
    const f = join(dir, rel)
    writeFileSync(f, readFileSync(f, 'utf-8').replace(from, to))
  }
  patch('src/protocol.js', /CANDIDATE_PORTS = \[[^\]]*\]/, `CANDIDATE_PORTS = [${PORT}]`)
  patch('src/panel/panel.js', /const PORTS = \[[^\]]*\]/, `const PORTS = [${PORT}]`)
  const puppeteer = (await import('puppeteer-core')).default
  browser = await puppeteer.launch({ executablePath: CHROME, headless: true, pipe: true, enableExtensions: [dir], args: ['--no-sandbox', '--disable-gpu'] })
  const worker = await browser.waitForTarget((t: any) => t.type() === 'service_worker', { timeout: 15000 })
  extId = new URL(worker.url()).host
})
after(async () => {
  await browser?.close()
  stop?.()
})
const skip = { skip: CHROME ? false : 'no Chrome on this machine' }

test('with accounts on, the real popup asks for a sign-in and the real extension signs in and reconnects', skip, async () => {
  // Before accounts: open, and the extension simply connects.
  const made = await post('/api/auth.setup', { name: 'Ada', ...WHO })
  assert.equal(made.status, 200)
  cookie = /atelier_session=([^;]+)/.exec(made.headers.get('set-cookie') ?? '')![0]!

  const page = await browser.newPage()
  // The person is also signed in to the dashboard in this browser, which leaves a
  // cookie for the daemon's host. The extension must not send it: it is refused as
  // a write a page could have forged, which used to read as "no daemon".
  await page.setCookie({ name: 'atelier_session', value: cookie.split('=')[1]!, url: BASE })
  await page.goto(`chrome-extension://${extId}/src/panel/panel.html`)
  // The popup's own request is answered 401: that is "sign in", not "not connected".
  await page.waitForFunction(`!document.getElementById('signin-section').hidden`, { timeout: 15000 })
  assert.equal(await page.evaluate(`document.getElementById('offline').hidden`), true)
  assert.equal((await browsers()).length, 0, 'a browser with no session is not attached')

  // Signed out is one button; the form is behind it.
  assert.equal(await page.evaluate(`document.getElementById('signin-form').hidden`), true)
  await page.click('#signin-show')
  await page.type('#signin-email', WHO.email)
  await page.type('#signin-pass', 'definitely wrong')
  await page.click('#signin-go')
  await page.waitForFunction(`document.getElementById('signin-err').textContent.length > 0`, { timeout: 10000 })

  await page.$eval('#signin-pass', (el: any) => { el.value = '' })
  await page.type('#signin-pass', WHO.password)
  await page.click('#signin-go')
  await page.waitForFunction(`document.getElementById('signin-section').hidden`, { timeout: 15000 })
  // The worker presented the session in its hello, and the daemon let it in.
  await waitFor('the browser to attach', async () => (await browsers()).length === 1)
  // Signed in: the footer says who, and offers the way out.
  await page.waitForFunction(`!document.getElementById('account').hidden`, { timeout: 15000 })
  assert.match(await page.evaluate(`document.getElementById('account-name').textContent`), /Ada/)
  await page.click('#signout')
  await page.waitForFunction(`!document.getElementById('signin-section').hidden && !document.getElementById('signin-prompt').hidden`, { timeout: 15000 })
  assert.equal(await page.evaluate(`document.getElementById('account').hidden`), true)
  await waitFor('the browser to detach', async () => (await browsers()).length === 0)
  await page.close()
})
