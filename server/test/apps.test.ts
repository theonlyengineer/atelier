/**
 * The app store: publishing an APK, a phone asking what there is, and installing
 * on it. The sample packages are built by fixtures/apk/make.sh.
 */
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readApk } from '../src/core/apk.ts'

process.env.ATELIER_HOME = mkdtempSync(join(tmpdir(), 'atelier-apps-'))
const PORT = 7814
const BASE = `http://127.0.0.1:${PORT}`
const { startDaemon } = await import('../src/daemon.ts')
const repo = await import('../src/db/repo.ts')
const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js')

const apk = (name: string) => readFileSync(new URL(`./fixtures/apk/${name}.apk`, import.meta.url))

let stop: () => void
before(async () => {
  stop = (await startDaemon(PORT)).close
})
after(() => stop?.())

type Who = { cookie?: string; session?: string; bearer?: string }
const headersOf = (who: Who) => ({
  ...(who.cookie ? { cookie: who.cookie, 'x-atelier-ui': '1' } : {}),
  ...(who.session ? { 'x-atelier-session': who.session, 'x-atelier-client': 'app' } : {}),
  ...(who.bearer ? { authorization: `Bearer ${who.bearer}` } : {}),
})
async function call(path: string, body: unknown = {}, who: Who = {}) {
  const res = await fetch(`${BASE}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headersOf(who) }, body: JSON.stringify(body) })
  const json: any = await res.json().catch(() => null)
  const set = res.headers.get('set-cookie')
  return { status: res.status, result: json?.result, error: json?.error as string | undefined, cookie: set ? set.split(';')[0]! : undefined }
}
async function send(path: string, data: Buffer) {
  const res = await fetch(`${BASE}${path}`, { method: 'POST', body: new Uint8Array(data) })
  return { status: res.status, ...((await res.json()) as { result?: any; error?: string }) }
}
const publish = async (who: Who, file: string, about: Record<string, string> = {}) =>
  send((await call('/api/apps.upload', about, who)).result.path, apk(file))

test('a package says what it is and who signed it', () => {
  const one = readApk(apk('v1'))
  assert.deepEqual([one.package, one.versionCode, one.versionName, one.label, one.minSdk, one.targetSdk], ['dev.sample.notes', 1, '1.0', 'Sample Notes', 26, 35])
  assert.equal(one.icon?.mime, 'image/png')
  assert.equal(readApk(apk('v2')).signer, one.signer)
  assert.notEqual(readApk(apk('other-key')).signer, one.signer)
  assert.throws(() => readApk(apk('test-only')), /test-only/)
  assert.throws(() => readApk(apk('old-signature')), /v2 signature/)
  assert.throws(() => readApk(Buffer.from('not a zip at all, not even close to one')), /not an APK/)
})

let admin: Who = {}
let phone: Who = {}
let reporter: Who = {}
let project: { id: string; token: string }
let connector = ''
const device = { id: 'dev-1', name: 'Test phone', model: 'Sample 1', sdk: 34 }
const sync = async (extra: Record<string, unknown> = {}, who: Who = phone) => (await call('/api/devices.sync', { device, ...extra }, who))

test('publishing: an upload address works once, and a version a phone would refuse is refused', async () => {
  project = repo.activeProject()
  admin = { cookie: (await call('/api/auth.setup', { name: 'Ada', email: 'ada@example.com', password: 'pw' })).cookie! }
  const login = await fetch(`${BASE}/api/auth.login`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-atelier-client': 'app' }, body: JSON.stringify({ email: 'ada@example.com', password: 'pw' }) })
  phone = { session: ((await login.json()) as any).result.token }
  const invite = (await call('/api/invites.create', { projectId: project.id, role: 'reporter' }, admin)).result
  reporter = { cookie: (await call('/api/auth.acceptInvite', { token: invite.secret ?? invite.token, name: 'Rae', email: 'rae@example.com', password: 'pw' })).cookie! }
  const asks = await import('../src/db/asks.ts')
  connector = asks.connectorToken((await call('/api/auth.me', {}, admin)).result.account.id, project.id)

  assert.equal((await call('/api/apps.upload', {}, reporter)).status, 403)
  assert.equal((await call('/api/apps.list', {}, reporter)).status, 403)

  const ticket = (await call('/api/apps.upload', { notes: 'First one' }, { bearer: connector })).result
  const ok = await send(ticket.path, apk('v1'))
  assert.equal(ok.status, 200, ok.error)
  assert.deepEqual(ok.result, { app: 'Sample Notes', package: 'dev.sample.notes', versionCode: 1, versionName: '1.0' })
  assert.equal((await send(ticket.path, apk('v2'))).status, 403, 'the address is spent')

  assert.match((await publish(admin, 'v1')).error!, /not newer/)
  assert.match((await publish(admin, 'other-key')).error!, /different key/)
  assert.match((await publish(admin, 'test-only')).error!, /test-only/)

  const listed = (await call('/api/apps.list', {}, admin)).result
  assert.equal(listed.apps[0].latest.publishedBy, "Ada's agent")
  assert.equal(listed.apps[0].latest.notes, 'First one')
})

test('a phone signs in, is told what there is, and is woken by a new version', async () => {
  const first = await sync()
  assert.equal(first.status, 200, first.error)
  assert.deepEqual(first.result.apps.map((a: any) => [a.package, a.latest.versionName]), [['dev.sample.notes', '1.0']])
  assert.equal((await sync({}, { bearer: connector })).status, 403, 'an agent is not a phone')
  assert.deepEqual((await call('/api/devices.list', {}, admin)).result.devices.map((d: any) => [d.name, d.online]), [['Test phone', true]])

  const started = Date.now()
  const waiting = sync({ since: first.result.seq, wait: 20 })
  await new Promise((r) => setTimeout(r, 300))
  await publish(admin, 'v2', { notes: 'Faster' })
  const woken = await waiting
  assert.ok(Date.now() - started < 10_000, 'it did not sit out the wait')
  assert.equal(woken.result.apps[0].latest.versionName, '1.1')
  assert.equal(woken.result.apps[0].latest.notes, 'Faster')
})

test('the file and the icon go to the team and to nobody else', async () => {
  const { apps } = (await sync()).result
  const get = (path: string, who: Who) => fetch(`${BASE}${path}`, { headers: headersOf(who) })
  const file = await get(`/apk/${apps[0].latest.releaseId}`, phone)
  assert.equal(file.status, 200)
  // Not deepEqual: when two files differ it writes out the difference byte by byte, and takes all the memory there is.
  assert.ok(Buffer.from(await file.arrayBuffer()).equals(apk('v2')), 'the file arrives as it was')
  assert.equal((await get(apps[0].icon, phone)).headers.get('content-type'), 'image/png')
  assert.equal((await get(`/apk/${apps[0].latest.releaseId}`, reporter)).status, 403)
  assert.equal((await get(`/apk/${apps[0].latest.releaseId}`, {})).status, 401)
})

test('installing: asked from the dashboard, reported by the phone, settled by what is installed', async () => {
  const made = await call('/api/installs.create', { app: 'Sample Notes' }, admin)
  assert.equal(made.status, 200, made.error)
  const id = made.result.install.id
  let got = (await sync()).result
  assert.deepEqual(got.installs.map((i: any) => [i.id, i.status, i.versionName]), [[id, 'queued', '1.1']])
  await sync({ results: [{ id, status: 'confirm' }] })
  assert.equal((await call('/api/installs.list', {}, admin)).result.installs[0].status, 'confirm')
  got = (await sync({ installed: { 'dev.sample.notes': { versionCode: 2, versionName: '1.1' } } })).result
  assert.equal(got.installs[0].status, 'installed')
  const view = (await call('/api/apps.get', { app: 'dev.sample.notes' }, admin)).result
  assert.equal(view.devices[0].update, false)
  assert.equal(view.releases.length, 2)
  assert.match((await call('/api/installs.create', { app: 'Sample Notes', version: '1.0' }, admin)).error!, /newer version/)
  assert.deepEqual((await call('/api/installs.cancel', { id }, admin)).result, { cancelled: false, status: 'installed' })
})

test('an agent does the same through its tools', async () => {
  const client = new Client({ name: 'test', version: '0' })
  await client.connect(new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), { requestInit: { headers: { authorization: `Bearer ${connector}` } } }) as never)
  const tool = async (name: string, args: Record<string, unknown> = {}) => {
    const r: any = await client.callTool({ name, arguments: args })
    return { text: r.content[0].text as string, failed: Boolean(r.isError) }
  }
  const how = await tool('publish_app', { notes: 'x' })
  assert.match(how.text, new RegExp(`curl .* ${BASE}/app-upload/`))
  assert.match((await tool('list_apps')).text, /dev\.sample\.notes/)
  assert.match((await tool('list_devices')).text, /Test phone/)
  await sync({ installed: {} })
  assert.match((await tool('install_app', { app: 'dev.sample.notes' })).text, /queued for Test phone/)
  const listed = JSON.parse((await tool('list_installs')).text)
  assert.match((await tool('cancel_install', { id: listed.installs[0].id })).text, /Cancelled/)
  assert.equal((await tool('install_app', { app: 'nothing' })).failed, true)
  await client.close()
})

test('a project with apps is not empty, and deleting an app takes its files', async () => {
  const other = (await call('/api/projects.create', { name: 'Other' }, admin)).result.project
  const t = (await call('/api/apps.upload', { projectId: other.id }, admin))
  assert.equal(t.status, 200, t.error)
  await send(t.result.path, apk('v1'))
  assert.throws(() => repo.deleteProject(other.id), /published apps/)
  assert.equal((await call('/api/apps.delete', { app: 'dev.sample.notes', projectId: other.id }, admin)).status, 200)
  const { apps } = (await sync()).result
  assert.equal((await fetch(`${BASE}/apk/${apps[0].latest.releaseId}`, { headers: headersOf(phone) })).status, 200, 'the other project keeps its copy')
})

/* ------------------------------------------------------------ the dashboard */

const CHROME = [process.env.CHROME_PATH, '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find((p) => p && existsSync(p))

test('the Apps page lists, opens one, asks a phone to install and shows how it went', { skip: CHROME ? false : 'no Chrome on this machine' }, async () => {
  const puppeteer = (await import('puppeteer-core')).default
  const browser = await puppeteer.launch({ executablePath: CHROME!, args: ['--no-sandbox'] })
  try {
    const page = await browser.newPage()
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(String(e)))
    await page.setViewport({ width: 1280, height: 900 })
    const [name, value] = admin.cookie!.split('=') as [string, string]
    await browser.setCookie({ name, value, domain: '127.0.0.1' })
    // Back to the first project, with a second version so there is an update to offer.
    await call('/api/projects.activate', { id: project.id }, admin)
    await call('/api/apps.delete', { app: 'dev.sample.notes' }, admin)
    const again = await publish(admin, 'v1', { notes: 'First build', description: 'Notes, kept simple.' })
    assert.equal(again.status, 200, again.error)
    await sync({ installed: { 'dev.sample.notes': { versionCode: 1, versionName: '1.0' } } })
    await publish(admin, 'v2', { notes: 'Faster search\nDark mode' })

    const shot = async (file: string) => { if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${file}.png` as `${string}.png` }) }
    await page.goto(`${BASE}/#apps`)
    await page.waitForSelector('.st-tile')
    await page.waitForSelector('[data-stinstall]')
    assert.equal(await page.$eval('#badge-apps', (e) => e.textContent), '1')
    await shot('apps')
    await page.click('.st-tile')
    await page.waitForSelector('.st-head h2')
    await shot('app')
    await page.click('[data-stinstall]')
    await page.waitForSelector('[data-stcancel]')
    assert.match(await page.$eval('#store', (e) => e.textContent ?? ''), /Waiting for the phone/)
    await sync({ installed: { 'dev.sample.notes': { versionCode: 2, versionName: '1.1' } } })
    await page.waitForSelector('.st-done', { timeout: 15_000 })

    const input = (await page.$('#st-file'))!
    await page.click('.st-back')
    await page.waitForSelector('.st-tile')
    await input.uploadFile(fileURLToPath(new URL('./fixtures/apk/other-key.apk', import.meta.url)))
    await page.waitForSelector('#ask-go')
    await page.click('#ask-go')
    await page.waitForFunction(() => /different key/.test(document.getElementById('ask-card')?.textContent ?? ''))
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})
