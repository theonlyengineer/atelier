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
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { extensionFor } from './extcopy.ts'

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
  const dir = extensionFor(PORT)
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

  assert.equal(await page.evaluate(`document.getElementById('tabs').hidden`), true, 'the sign-in is the whole popup')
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
  await page.waitForFunction(`!document.getElementById('acct-signout').hidden`, { timeout: 15000 })
  assert.match(await page.evaluate(`document.getElementById('acct-who').textContent`), /Ada/)
  await page.click('#tabs [data-view=settings]')
  await page.click('#acct-signout')
  await page.waitForFunction(`!document.getElementById('signin-section').hidden`, { timeout: 15000 })
  assert.equal(await page.evaluate(`document.getElementById('view-settings').hidden`), true)
  await waitFor('the browser to detach', async () => (await browsers()).length === 0)
  await page.close()
})

test('the real extension outlives its access token, and stops asking once its sign-in is over', skip, async () => {
  const { open } = await import('../src/db/index.ts')
  const page = await browser.newPage()
  await page.goto(`chrome-extension://${extId}/src/panel/panel.html`)
  await page.waitForFunction(`!document.getElementById('signin-section').hidden`, { timeout: 15000 })
  await page.type('#signin-email', WHO.email)
  await page.type('#signin-pass', WHO.password)
  await page.click('#signin-go')
  await page.waitForFunction(`document.getElementById('signin-section').hidden`, { timeout: 15000 })
  await waitFor('the browser to attach', async () => (await browsers()).length === 1)
  const stored = () => page.evaluate(`chrome.storage.local.get(['session', 'access', 'signedOut'])`) as Promise<any>
  const was = await stored()

  // The access token dies on the daemon while the browser still believes in it.
  open().prepare(`DELETE FROM access`).run()
  await waitFor('a new access token', async () => { const s = await stored(); return s.access && s.access !== was.access })
  assert.equal((await stored()).session, was.session, 'the same sign-in')
  assert.equal(await page.evaluate(`document.getElementById('signin-section').hidden`), true)

  // The sign-in itself ends: the login page, and then silence.
  const seen: string[] = []
  page.on('request', (r: any) => { if (r.url().startsWith(BASE)) seen.push(r.url()) })
  open().prepare(`DELETE FROM session WHERE id IN (SELECT session_id FROM access)`).run()
  await page.waitForFunction(`!document.getElementById('signin-section').hidden`, { timeout: 15000 })
  await waitFor('the browser to detach', async () => (await browsers()).length === 0)
  assert.deepEqual((await stored()).session, undefined)
  await new Promise((r) => setTimeout(r, 500))
  seen.length = 0
  const worker = await (await browser.waitForTarget((t: any) => t.type() === 'service_worker')).worker()
  await worker.evaluate(`(() => { self.__asked = []; const f = self.fetch; self.fetch = (u, i) => { self.__asked.push(String(u)); return f(u, i) } })()`)
  // The popup polls every couple of seconds, and the worker's alarm goes off every thirty.
  await new Promise((r) => setTimeout(r, 33_000))
  assert.deepEqual(seen, [], 'the popup asks nothing')
  assert.deepEqual(await worker.evaluate('self.__asked'), [], 'nor does the worker')
  await page.close()
})

test('the pages for a forgotten password and a new address work in a browser', skip, async () => {
  const { setTransport } = await import('../src/mail.ts')
  const box: Array<{ kind: string; text: string }> = []
  setTransport(async (m) => { box.push(m) })
  const link = (kind: string) => /http:\/\/\S+/.exec(box.filter((m) => m.kind === kind).at(-1)!.text)![0]!
  const ctx = await browser.createBrowserContext()
  const page = await ctx.newPage()
  const says = (t: string) => page.waitForFunction(`document.getElementById('gate-card').textContent.includes(${JSON.stringify(t)})`, { timeout: 10000 })
  const errors: string[] = []
  page.on('pageerror', (e: Error) => errors.push(e.message))
  try {
    await page.goto(`${BASE}/signin`)
    await page.waitForSelector('a[href="/forgot"]')
    await page.click('a[href="/forgot"]')
    await says('Reset your password')
    await page.type('#g-email', WHO.email)
    await page.click('#gate-go')
    await says('Check your email')
    await page.goto(link('reset'))
    await says('Choose a new password')
    await page.type('#g-pass', 'a brand new one')
    await page.click('#gate-go')
    await page.waitForFunction(`!document.body.classList.contains('authing') && /^\\/[a-z0-9-]+\\/default$/.test(location.pathname)`, { timeout: 10000 })

    // The name in the header opens the account; a frame arriving does not close it.
    await page.waitForSelector('#who:not([hidden])')
    await page.click('#who')
    await says('Change password')
    await new Promise((r) => setTimeout(r, 500))
    assert.equal(await page.evaluate(`location.pathname`), '/account')
    await page.goto(link('reset'))
    await says('This link does not work')

    // A new account waits for its address, and moves on by itself when the link is used elsewhere.
    const other = await (await browser.createBrowserContext()).newPage()
    await other.goto(`${BASE}/signup`)
    await other.waitForSelector('#g-name')
    await other.type('#g-name', 'Bo'); await other.type('#g-email', 'bo@example.com'); await other.type('#g-pass', 'pw')
    await other.click('#gate-go')
    await other.waitForSelector('#gate-resend')
    await page.goto(link('verify'))
    await says('Confirm your email')
    await page.click('#gate-go')
    await says('Email confirmed')
    await other.waitForFunction(`document.getElementById('gate-card').textContent.includes('not in a project')`, { timeout: 10000 })
    assert.deepEqual(errors, [])
  } finally {
    setTransport(null)
    await ctx.close()
  }
})

test('the real extension signs in with Google through its worker', skip, async () => {
  const { setGoogle } = await import('../src/http/google.ts')
  let nonce = ''
  setGoogle(async () => ({ iss: 'accounts.google.com', aud: 'test-client', exp: Date.now() / 1000 + 60, nonce, sub: 'x1', email: 'gi@gmail.com', email_verified: true, name: 'Gi' }))
  const page = await browser.newPage()
  try {
    await page.goto(`chrome-extension://${extId}/src/panel/panel.html`)
    await page.evaluate(`chrome.runtime.sendMessage({ t: 'panel.logout' })`)
    await page.reload()
    await page.waitForFunction(`!document.getElementById('signin-section').hidden`)
    const worker = await (await browser.waitForTarget((t: any) => t.type() === 'service_worker' && t.url().includes(extId))).worker()
    // Stands in for the window: what it was asked to open, and where it came back to.
    await worker.evaluate(`chrome.identity.launchWebAuthFlow = ({ url }) => new Promise((r) => { globalThis.asked = url; globalThis.comeBack = r })`)
    await page.click('#signin-google')
    let asked = ''
    await waitFor('the window', async () => Boolean(asked = await worker.evaluate(`globalThis.asked || ''`)))
    const s = await fetch(asked, { redirect: 'manual' })
    const u = new URL(s.headers.get('location')!)
    nonce = u.searchParams.get('nonce')!
    const c = await fetch(`${BASE}/auth/google/callback?code=c&state=${u.searchParams.get('state')}`, { redirect: 'manual', headers: { cookie: s.headers.getSetCookie()[0]!.split(';')[0]! } })
    assert.ok(c.headers.get('location')!.startsWith(`https://${extId}.chromiumapp.org/?code=`))
    await worker.evaluate(`globalThis.comeBack(${JSON.stringify(c.headers.get('location'))})`)
    await page.waitForFunction(`document.getElementById('signin-section').hidden`, { timeout: 10000 })
    assert.equal(await page.evaluate(`document.getElementById('acct-email').textContent`), 'gi@gmail.com')
  } finally {
    setGoogle(null)
    await page.close()
  }
})

test('freshly installed, the real extension contacts nobody until the person has agreed', skip, async () => {
  const { createServer } = await import('node:http')
  const seen: string[] = []
  const daemon = createServer((q, r) => { seen.push(q.url ?? ''); r.writeHead(503).end() }).listen(7811, '127.0.0.1')
  const puppeteer = (await import('puppeteer-core')).default
  const fresh = await puppeteer.launch({ executablePath: CHROME!, headless: true, pipe: true, enableExtensions: [extensionFor(7811, { ask: true })], args: ['--no-sandbox', '--disable-gpu'] })
  try {
    const worker = await fresh.waitForTarget((t: any) => t.type() === 'service_worker', { timeout: 15000 })
    const page = await fresh.newPage()
    await page.goto(`chrome-extension://${new URL(worker.url()).host}/src/panel/panel.html`)
    await page.waitForFunction(`!document.getElementById('consent').hidden`, { timeout: 15000 })
    await new Promise((r) => setTimeout(r, 3000))
    assert.deepEqual(seen, [])
    await page.click('#consent-go')
    await waitFor('it to speak', async () => seen.length > 0)
  } finally {
    await fresh.close()
    daemon.close()
  }
})
