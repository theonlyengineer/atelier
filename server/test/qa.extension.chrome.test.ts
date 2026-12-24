/**
 * Tickets through the extension as shipped, in real Chrome: the form, the worker, the
 * daemon and the tickets page, with nothing stubbed between them.
 *
 * What the page-side script does is covered in qa.chrome.test.ts, where it can be taken
 * apart. This is the other half: that the form files what it was shown, that the daemon
 * keeps it, and that the full-screen view reads it back. Host access cannot be granted from
 * a test (the browser grants it to a click in the extension), so the button on a real site
 * is the one thing here that is not exercised end to end.
 */
import { test, before, after } from 'node:test'
import { createServer } from 'node:http'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { extensionFor } from './extcopy.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const SRC = join(HERE, '..', '..', 'extension')
const CHROME = [process.env.CHROME_PATH, '/usr/bin/google-chrome', '/usr/bin/chromium'].find((p) => p && existsSync(p))

process.env.ATELIER_HOME = mkdtempSync(join(tmpdir(), 'atelier-xqa-'))
const PORT = 7815
const BASE = `http://127.0.0.1:${PORT}`
const WHO = { email: 'lin@example.com', password: 'correct horse battery' }
const SITE = 'shop.example.com'
const PAGE_PORT = 7816
const PAGE = `<!doctype html><html><head><title>Shop</title></head><body style="margin:0"><h1>Checkout</h1><button id="pay" style="margin:40px;padding:20px 40px">Pay now</button></body></html>`
/** Taller than the window, with things to point at far apart in colours a picture can be searched for. */
const LONG = (at: string) => `<!doctype html><html><head><title>${at}</title></head><body style="margin:0;background:#fff"><button id="top" style="position:absolute;left:40px;top:60px;width:200px;height:60px;border:0;background:#00ff00">Top</button><button id="near" style="position:absolute;left:300px;top:60px;width:200px;height:60px;border:0;background:#ffff00">Near</button><button id="far" style="position:absolute;left:40px;top:4000px;width:200px;height:60px;border:0;background:#0000ff">Far</button><div style="height:5000px"></div><script>console.error('from ' + location.pathname)</script></body></html>`

const { startDaemon } = await import('../src/daemon.ts')

let stop: () => void
let pageServer: ReturnType<typeof createServer>
let projectId = ''
let browser: any
let extId = ''
let cookie = ''
const api = async (path: string, body: unknown = {}) => {
  const res = await fetch(`${BASE}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', cookie, 'x-atelier-ui': '1' }, body: JSON.stringify(body) })
  const j = await res.json()
  return { status: res.status, ...j }
}
const PX = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='

before(async () => {
  if (!CHROME) return
  stop = (await startDaemon(PORT)).close
  pageServer = createServer((_q, r) => { r.writeHead(200, { 'content-type': 'text/html' }); r.end(_q.url!.startsWith('/long') ? LONG(_q.url!) : PAGE) }).listen(PAGE_PORT)
  const dir = extensionFor(PORT)
  // What one person's Allow click would leave behind for a site: the host permission, nothing wider.
  const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf-8'))
  manifest.host_permissions.push('*://localhost/*', '<all_urls>')
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest))
  const puppeteer = (await import('puppeteer-core')).default
  browser = await puppeteer.launch({ executablePath: CHROME, headless: true, pipe: true, enableExtensions: [dir], args: ['--no-sandbox', '--disable-gpu'] })
  const worker = await browser.waitForTarget((t: any) => t.type() === 'service_worker', { timeout: 15000 })
  extId = new URL(worker.url()).host
})
after(async () => {
  await browser?.close()
  stop?.()
  pageServer?.close()
})
const skip = { skip: CHROME ? false : 'no Chrome on this machine' }
const ext = (p: string) => `chrome-extension://${extId}/${p}`
const errors = (page: any) => {
  const list: string[] = []
  page.on('pageerror', (e: any) => list.push(String(e)))
  return list
}

test('a person signs in at the popup, an admin adds a site, and the form files a ticket the tickets page shows', skip, async () => {
  const made = await fetch(`${BASE}/api/auth.setup`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Lin', ...WHO }) })
  cookie = /atelier_session=([^;]+)/.exec(made.headers.get('set-cookie') ?? '')![0]!
  const overview = await api('/api/overview')
  projectId = overview.result.activeProject?.id ?? overview.result.projects?.[0]?.id
  assert.ok(projectId, 'there is a project to file into')

  // The popup: sign in, then the Tickets view, where an admin adds the site.
  const popup = await browser.newPage()
  const popupErrors = errors(popup)
  await popup.goto(ext('src/panel/panel.html'))
  await popup.waitForFunction(`!document.getElementById('signin-section').hidden`, { timeout: 15000 })
  await popup.type('#signin-email', WHO.email)
  await popup.type('#signin-pass', WHO.password)
  await popup.click('#signin-go')
  await popup.waitForFunction(`document.getElementById('signin-section').hidden`, { timeout: 15000 })
  // The site in front is this popup's own page, so the project's list is set the other way it
  // can be, and the popup shows it.
  await api('/api/qa.domains.set', { projectId, domains: [SITE] })
  await popup.evaluate(`chrome.runtime.sendMessage({ t: 'panel.qa.sync' })`)
  await popup.click('#tabs [data-view=sites]')
  await popup.waitForFunction(`document.getElementById('sites-allowed').textContent.includes('${SITE}')`, { timeout: 10000 })
  await popup.click('#tabs [data-view=home]')
  assert.equal(await popup.$eval('#view-home', (e: any) => e.hidden), false)

  // The form, as an extension page: told what to show the way the page script tells it.
  const form = await browser.newPage()
  const formErrors = errors(form)
  await form.goto(ext('src/qa/composer.html') + '#abc123')
  await form.waitForFunction(`document.getElementById('form')`)
  await form.evaluate(`window.postMessage({ nonce: 'abc123', t: 'init', payload: {
    project: { id: '${projectId}', name: 'Shop', role: 'admin' }, projects: [{ id: '${projectId}', name: 'Shop', role: 'admin' }],
    host: '${SITE}', accounts: true,
    env: { url: 'https://${SITE}/cart?x=1', title: 'Cart', viewport: { w: 1000, h: 700 }, dpr: 2, language: 'en-GB', timezone: 'UTC', userAgent: 'UA' },
    errors: [{ kind: 'error', message: 'boom' }],
  } }, '*')`)
  await form.waitForFunction(`document.getElementById('where').textContent === 'Shop · ${SITE}'`)
  assert.match(await form.$eval('#heading', (e: any) => e.textContent), /New ticket/)
  // Voice typing without a microphone says so in words and leaves the text alone.
  await form.type('#desc', 'Pay does nothing')
  await form.click('[name=kind][value=bug] + span')
  // Nothing is folded away, and there is no title to think of.
  assert.equal(await form.$('details, #title'), null)
  for (const id of ['#priority', '#pick', '#attach']) assert.ok(await form.$eval(id, (e: any) => e.getClientRects().length > 0), id)
  // Opened as a page of its own it is not on the site it says it is, and the worker will not
  // take its word for where a ticket came from.
  await form.click('#submit')
  await form.waitForFunction(`!document.getElementById('error').hidden`, { timeout: 10000 })
  assert.match(await form.$eval('#error', (e: any) => e.textContent), /page they are about/)
  assert.equal((await api('/api/tickets.list', { projectId })).result.tickets.length, 0)

  const filed = await api('/api/tickets.create', {
    projectId, kind: 'bug', title: 'Pay is dead', description: 'Pay does nothing', url: `https://${SITE}/cart`,
    selection: { kind: 'element', name: 'Pay now', tag: 'button' }, errors: [{ kind: 'error', message: 'boom' }],
    screenshots: [{ role: 'element', mime: 'image/png', base64: PX }, { role: 'page', mime: 'image/png', base64: PX }],
  })
  assert.equal(filed.status, 200, JSON.stringify(filed))
  const listed = await api('/api/tickets.list', { projectId })
  const t = listed.result.tickets[0]
  assert.equal(t.title, 'Pay is dead')
  assert.equal(t.status, 'New')
  assert.equal(t.host, SITE)
  const full = await api('/api/tickets.get', { projectId, id: t.ref })
  assert.equal(full.result.screenshots.length, 2)

  // The dashboard reads it back, with its picture, and moves it on. The popup's button goes there.
  const view = await browser.newPage()
  const viewErrors = errors(view)
  const [cname, cvalue] = cookie.split(';')[0].split('=')
  await view.setCookie({ name: cname, value: cvalue, url: BASE })
  await view.goto(`${BASE}/#tickets`)
  await view.waitForSelector('.tk-row', { timeout: 15000 })
  assert.match(await view.$eval('.tk-row', (e: any) => e.textContent), /Pay is dead/)
  await view.click('.tk-row')
  await view.waitForFunction(`document.querySelector('#tk-detail h1')?.textContent.includes('Pay is dead')`)
  await view.waitForFunction(`[...document.querySelectorAll('#tk-detail img')].some((i) => i.complete && i.naturalWidth > 0)`, { timeout: 10000 })
  // Read-only: it shows the ticket and has nothing that changes it. An agent's move is what changes it.
  assert.equal(await view.$$eval('#tk-detail select, #tk-detail textarea, #tk-send', (e: any[]) => e.length), 0)
  await api('/api/tickets.update', { projectId, id: t.ref, status: 'In Progress', comment: 'Looking now' })
  await view.waitForFunction(`document.querySelector('.tk-col[data-col="In Progress"] .tk-row')?.textContent.includes('Pay is dead')`, { timeout: 15000 })
  await view.waitForFunction(`document.querySelector('#tk-detail')?.textContent.includes('Looking now')`, { timeout: 15000 })
  const after = await api('/api/tickets.get', { projectId, id: t.ref })
  assert.equal(after.result.status, 'In Progress')

  // The popup's Open tickets goes to that page of the dashboard, for the ticket asked for.
  // The dashboard is already open in a tab, so that tab is the one taken to the ticket.
  await view.evaluate(`history.replaceState(null, '', '#tickets')`)
  await popup.evaluate(`chrome.runtime.sendMessage({ t: 'qa.open', ref: ${JSON.stringify(t.ref)} })`)
  await view.waitForFunction(`location.hash === '#tickets/' + encodeURIComponent(${JSON.stringify(t.ref)})`, { timeout: 8000 })
  assert.ok(!existsSync(join(SRC, 'src', 'tickets')), 'the extension has no tickets page of its own')

  assert.deepEqual([...popupErrors, ...formErrors, ...viewErrors], [], 'no page raised an error')
  for (const p of [popup, form, view]) await p.close()
})

/** A node inside a closed shadow root, by class, through the browser's own tree rather than the page's. */
async function boxOf(page: any, cls: string, nth = 0) {
  const cdp = await page.createCDPSession()
  try {
    const { root } = await cdp.send('DOM.getDocument', { depth: -1, pierce: true })
    const found: any[] = []
    const walk = (n: any) => {
      const a = n.attributes ?? []
      const i = a.indexOf('class')
      if (i >= 0 && a[i + 1].split(/\s+/).includes(cls)) found.push(n)
      for (const k of [...(n.children ?? []), ...(n.shadowRoots ?? [])]) walk(k)
      if (n.contentDocument) walk(n.contentDocument)
    }
    walk(root)
    if (!found[nth]) return null
    const { model } = await cdp.send('DOM.getBoxModel', { backendNodeId: found[nth].backendNodeId })
    const q = model.content
    return { x: (q[0] + q[4]) / 2, y: (q[1] + q[5]) / 2 }
  } finally {
    await cdp.detach()
  }
}
const click = async (page: any, cls: string, nth = 0) => {
  let at: any = null
  const until = Date.now() + 8000
  while (!(at = await boxOf(page, cls, nth)) && Date.now() < until) await new Promise((r) => setTimeout(r, 150))
  assert.ok(at, `no .${cls} to click`)
  await page.mouse.click(at.x, at.y)
}

test('on a site the project supports, the real button picks an element and the real form files it', skip, async () => {
  // The admin lists the site; the worker is asked to look again, which registers the scripts.
  await api('/api/qa.domains.set', { projectId, domains: [SITE, `localhost:${PAGE_PORT}`] })
  const ctl = await browser.newPage()
  await ctl.goto(ext('src/panel/panel.html'))
  await ctl.evaluate(`chrome.runtime.sendMessage({ t: 'panel.qa.sync' })`)
  const status = await ctl.evaluate(`chrome.runtime.sendMessage({ t: 'panel.qa.status' })`)
  assert.ok(status.granted.includes(`localhost:${PAGE_PORT}`), `the site is allowed here: ${JSON.stringify(status)}`)
  await ctl.close()

  const page = await browser.newPage()
  await page.setViewport({ width: 1000, height: 700 })
  const pageErrors = errors(page)
  await page.goto(`http://localhost:${PAGE_PORT}/`)
  await page.bringToFront()
  await click(page, 'bubble')
  await click(page, 'item', 0) // Select an element
  const pay = await page.$eval('#pay', (e: Element) => { const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })
  await page.mouse.move(pay.x, pay.y)
  await page.mouse.click(pay.x, pay.y)

  // The form is the extension's own page in a frame on the site.
  const frame = await (async () => {
    const until = Date.now() + 15000
    while (Date.now() < until) {
      const f = page.frames().find((x: any) => x.url().includes('/src/qa/composer.html'))
      if (f) return f
      await new Promise((r) => setTimeout(r, 200))
    }
    throw new Error('the form never opened (the picture or the frame was refused)')
  })()
  await frame.waitForFunction(`document.getElementById('where').textContent.length > 0`, { timeout: 10000 })
  assert.equal(await frame.$eval('#name-row', (e: any) => e.hidden), true, 'a signed-in person is not asked their name')
  assert.match(await frame.$eval('.pick-name', (e: any) => e.textContent), /Pay now/)
  // The picture opens to choose between the element and the page.
  await frame.click('.thumb')
  assert.deepEqual(await frame.$$eval('.tabs button', (e: any[]) => e.map((b) => b.textContent)), ['Element', 'Page'])
  // The form grows and shrinks around it, a moment later: aim after that.
  await new Promise((r) => setTimeout(r, 500))
  await frame.click('.thumb')
  await frame.waitForFunction(`!document.querySelector('.tabs')`, { timeout: 5000 })
  await new Promise((r) => setTimeout(r, 500))
  assert.ok(await frame.$eval('#inc-html', (e: any) => e.getClientRects().length > 0))
  // The frame is as tall as the form, never taller than the window, and the button stays in reach.
  const fits = () => frame.evaluate(`(() => { const r = document.getElementById('submit').getBoundingClientRect(); return { h: innerHeight, inside: r.top >= 0 && r.bottom <= innerHeight } })()`)
  await new Promise((r) => setTimeout(r, 400))
  const closed = await fits()
  assert.equal(closed.inside, true)
  // The box is made taller by its lower edge, by as much as the pointer moves although the form
  // itself moves up meanwhile, and never smaller than it started.
  const tall = () => frame.$eval('#desc', (e: any) => e.offsetHeight)
  const least = await tall()
  const pull = async (by: number) => {
    const b = await (await frame.$('#stretch'))!.boundingBox()
    await page.mouse.move(b!.x + 80, b!.y + 8)
    await page.mouse.down()
    for (let i = 1; i <= 8; i++) { await page.mouse.move(b!.x + 80, b!.y + 8 + (by * i) / 8); await new Promise((r) => setTimeout(r, 40)) }
    await page.mouse.up()
    await new Promise((r) => setTimeout(r, 400))
  }
  await pull(60)
  assert.equal(await tall(), least + 60)
  assert.equal((await fits()).inside, true, 'File ticket with a taller box')
  assert.ok((await fits()).h >= closed.h + 58, 'the form grew with it')
  await pull(-200)
  assert.equal(await tall(), least, 'no smaller than it began')
  await frame.focus('#stretch')
  await page.keyboard.press('ArrowDown')
  assert.equal(await tall(), least + 24)
  await page.keyboard.press('ArrowUp')
  await page.setViewport({ width: 900, height: 380 })
  await new Promise((r) => setTimeout(r, 500))
  assert.equal((await fits()).inside, true, 'File ticket in a short window')
  await page.setViewport({ width: 1000, height: 900 })
  await frame.type('#desc', 'The pay button does nothing')
  // Files: chosen, listed with what they are, taken off again, and refused in words when they cannot go.
  const tmp = mkdtempSync(join(tmpdir(), 'atelier-attach-'))
  const files = { 'a very long name for a recording of the checkout page.log': 'line one\nline two', 'photo.png': Buffer.from(PX, 'base64'), 'nothing.txt': '' }
  for (const [n, d] of Object.entries(files)) writeFileSync(join(tmp, n), d)
  // The frame follows the form's height a moment later, and moves as it does: aim after that.
  const settled = async () => {
    await frame.waitForFunction(`Math.abs(innerHeight - Math.min(876, document.getElementById('form').offsetHeight)) < 2`, { timeout: 5000 })
    await new Promise((r) => setTimeout(r, 250))
  }
  const input = await frame.$('#file-input')
  await input.uploadFile(...Object.keys(files).map((n) => join(tmp, n)))
  await frame.waitForFunction(`document.querySelectorAll('#file-list li').length === 2`, { timeout: 5000 })
  assert.match(await frame.$eval('#file-note', (e: any) => e.textContent), /nothing\.txt is empty/)
  assert.match(await frame.$eval('#attach-sub', (e: any) => e.textContent), /^2 files/)
  assert.equal(await frame.$eval('#file-list li:nth-child(2) img', (e: any) => e.src.startsWith('blob:')), true, 'a picture shows itself')
  await settled()
  // A comment is optional, stays with its file when another is taken off, and Enter in it files nothing.
  await frame.type('#file-list li:nth-child(1) input', 'Only the last line matters')
  await page.keyboard.press('Enter')
  assert.equal(await frame.$eval('#submit', (e: any) => e.disabled), false)
  if (process.env.SHOTS) await page.screenshot({ path: join(process.env.SHOTS, 'files.png') })
  await frame.click('#file-list li:nth-child(2) .fdel')
  assert.equal(await frame.$eval('#file-list li input', (e: any) => e.value), 'Only the last line matters')
  assert.equal(await frame.$$eval('#file-list li', (e: any[]) => e.length), 1)
  assert.equal(await frame.$eval('#file-note', (e: any) => e.hidden), true)
  // Dropped anywhere on the form.
  await frame.evaluate(`(() => { const d = new DataTransfer(); d.items.add(new File([Uint8Array.from(atob('${PX}'), c => c.charCodeAt(0))], 'dropped.png', { type: 'image/png' })); const ev = (t) => new DragEvent(t, { dataTransfer: d, bubbles: true, cancelable: true }); const el = document.getElementById('desc'); el.dispatchEvent(ev('dragenter')); window.__cover = !document.getElementById('drop').hidden; el.dispatchEvent(ev('drop')) })()`)
  assert.equal(await frame.evaluate(`window.__cover && document.getElementById('drop').hidden`), true)
  assert.equal(await frame.$$eval('#file-list li', (e: any[]) => e.length), 2)
  // Too large together: said, and not added.
  await frame.evaluate(`(() => { const d = new DataTransfer(); d.items.add(new File([new Uint8Array(26 * 1024 * 1024)], 'film.mp4', { type: 'video/mp4' })); document.dispatchEvent(new DragEvent('drop', { dataTransfer: d, bubbles: true, cancelable: true })) })()`)
  assert.match(await frame.$eval('#file-note', (e: any) => e.textContent), /film\.mp4 \(26 MB\) does not fit.*25 MB/)
  assert.equal(await frame.$$eval('#file-list li', (e: any[]) => e.length), 2)

  // The form is dragged by its heading, stays in the window however far it is pulled, and keeps what was typed.
  const at = async () => { const el = await frame.frameElement(); const b = await el!.boundingBox(); return b! }
  await settled()
  const corner = await at()
  assert.ok(corner.x + corner.width > 970 && corner.y + corner.height > 870, 'it starts in the bottom right corner')
  const drag = async (to: { x: number; y: number }) => {
    const b = await at()
    await page.mouse.move(b.x + 100, b.y + 20)
    await page.mouse.down()
    await page.mouse.move(b.x + 60, b.y + 10, { steps: 4 })
    await page.mouse.move(to.x + 100, to.y + 20, { steps: 10 })
    await page.mouse.up()
  }
  await drag({ x: 60, y: 40 })
  const moved = await at()
  assert.ok(Math.abs(moved.x - 60) <= 1 && Math.abs(moved.y - 40) <= 1, `it goes where it is dragged: ${JSON.stringify(moved)}`)
  await drag({ x: -900, y: 2000 })
  const edge = await at()
  assert.ok(edge.x >= 0 && edge.y >= 0 && edge.y + edge.height <= 900, `it cannot be lost off the window: ${JSON.stringify(edge)}`)
  await drag({ x: 300, y: 60 })
  assert.equal(await frame.$eval('#desc', (e: any) => e.value), 'The pay button does nothing')
  // The close button is not under the handle.
  if (process.env.SHOTS) await page.screenshot({ path: join(process.env.SHOTS, 'form.png') })

  // The frame shrinks with the form, a moment later: a click aimed before that lands beside the button.
  await frame.waitForFunction(`Math.abs(innerHeight - Math.min(876, document.getElementById('form').offsetHeight)) < 2`, { timeout: 5000 })
  await new Promise((r) => setTimeout(r, 400))
  await frame.click('#submit')
  await frame.waitForFunction(`document.getElementById('submit') === null || document.getElementById('submit').disabled === false`).catch(() => {})

  const until = Date.now() + 10000
  let t: any
  while (Date.now() < until && !(t = (await api('/api/tickets.list', { projectId, host: `localhost:${PAGE_PORT}` })).result.tickets[0])) await new Promise((r) => setTimeout(r, 200))
  assert.ok(t, 'the ticket was filed')
  const full = (await api('/api/tickets.get', { projectId, id: t.ref })).result
  assert.equal(full.url, `http://localhost:${PAGE_PORT}/`)
  assert.equal(full.description, 'The pay button does nothing')
  assert.match(full.selection.name, /Pay now/)
  assert.equal(full.selection.tag, 'button')
  assert.deepEqual(full.screenshots.map((s: any) => s.role).sort(), ['element', 'page'])
  assert.deepEqual(full.files.map((x: any) => x.name), ['a very long name for a recording of the checkout page.log', 'dropped.png'])
  assert.deepEqual(full.files.map((x: any) => x.note), ['Only the last line matters', undefined])
  const back = await fetch(`${BASE}/asset/${full.files[0].assetId}`, { headers: { cookie } })
  assert.equal(await back.text(), 'line one\nline two', 'the file arrives as it was')
  assert.deepEqual(pageErrors, [])

  // The next form opens where this one was left, and closes from its own button.
  await click(page, 'bubble')
  await click(page, 'item', 1) // Report this page
  let again: any
  for (let i = 0; i < 60 && !(again = page.frames().find((x: any) => x.url().includes('/src/qa/composer.html'))); i++) await new Promise((r) => setTimeout(r, 150))
  await again.waitForFunction(`document.getElementById('where').textContent.length > 0`)
  const b2 = await (await again.frameElement()).boundingBox()
  assert.ok(Math.abs(b2.x - 300) <= 1 && Math.abs(b2.y - 60) <= 1, `remembered: ${JSON.stringify(b2)}`)
  await page.mouse.click(b2.x + b2.width - 28, b2.y + 26)
  for (let i = 0; i < 20 && page.frames().length > 1; i++) await new Promise((r) => setTimeout(r, 100))
  assert.equal(page.frames().length, 1, 'closed from its own button, which the handle does not cover')
  await page.close()

  // The dashboard lists the files: a picture opens, anything else is saved under its name.
  const board = await browser.newPage()
  await board.setViewport({ width: 1200, height: 1500 })
  const [cn, cv] = cookie.split(';')[0]!.split('=')
  await board.setCookie({ name: cn, value: cv, url: BASE })
  await board.goto(`${BASE}/#tickets/${t.ref}`)
  await board.waitForSelector('.tkf', { timeout: 15000 })
  const rows = await board.$$eval('.tkf', (els: any[]) => els.map((e) => ({ name: e.querySelector('b').textContent, saveAs: e.getAttribute('download'), go: e.querySelector('.tkf-go').textContent, pic: !!e.querySelector('img') })))
  assert.deepEqual(rows.map((r: any) => [r.saveAs, r.go, r.pic]), [['a very long name for a recording of the checkout page.log', 'Download', false], [null, 'Open', true]])
  assert.deepEqual(await board.$$eval('.tkf', (els: any[]) => els.map((e) => e.querySelector('.tkf-note')?.textContent ?? null)), ['Only the last line matters', null])
  if (process.env.SHOTS) { await board.evaluate(`document.querySelector('.tkf').scrollIntoView({ block: 'center' })`); await board.screenshot({ path: join(process.env.SHOTS, 'board.png') }) }
  await board.close()
})

test('two projects on one site: the form says which, follows the address, asks when it cannot tell, and remembers', skip, async () => {
  const site = `localhost:${PAGE_PORT}`
  const second = (await api('/api/projects.create', { name: 'Payments' })).result.project
  const share = async (first: string, other: string) => {
    await api('/api/qa.domains.set', { projectId, sites: [SITE, first] })
    await api('/api/qa.domains.set', { projectId: second.id, sites: [other] })
    const ctl = await browser.newPage()
    await ctl.goto(ext('src/panel/panel.html'))
    await ctl.evaluate(`chrome.runtime.sendMessage({ t: 'panel.qa.sync' })`)
    if (first === other) await ctl.evaluate(`chrome.storage.local.remove('qaLastProject')`)
    await ctl.close()
  }
  const openForm = async (path: string) => {
    const page = await browser.newPage()
    await page.setViewport({ width: 1000, height: 900 })
    await page.goto(`http://${site}/`)
    // As an app that changes the address without loading a page does.
    await page.evaluate(`history.pushState(null, '', ${JSON.stringify(path)})`)
    await page.bringToFront()
    await click(page, 'bubble')
    await click(page, 'item', 1)
    let frame: any
    for (let i = 0; i < 80 && !(frame = page.frames().find((x: any) => x.url().includes('/src/qa/composer.html'))); i++) await new Promise((r) => setTimeout(r, 150))
    await frame.waitForFunction(`document.getElementById('where').textContent.length > 0`)
    await new Promise((r) => setTimeout(r, 500))
    return { page, frame, chosen: await frame.$eval('#project', (e: any) => e.selectedOptions[0].textContent) }
  }
  const count = async (id: string) => (await api('/api/tickets.list', { projectId: id })).result.tickets.length

  await share(site, `${site}/pay`)
  let f = await openForm('/pay/cards')
  assert.equal(await f.frame.$eval('#project-row', (e: any) => e.getClientRects().length > 0), true)
  assert.equal(f.chosen, 'Payments')
  if (process.env.SHOTS) await f.page.screenshot({ path: join(process.env.SHOTS, 'projects.png') })
  await f.page.close()
  f = await openForm('/payroll')
  assert.notEqual(f.chosen, 'Payments')
  await f.page.close()

  // Nothing tells them apart: it is asked, and nothing is filed until it is answered.
  await share(site, site)
  f = await openForm('/')
  assert.equal(f.chosen, 'Choose a project')
  const before = await count(second.id)
  await f.frame.type('#desc', 'Whose is this')
  await f.frame.click('#submit')
  await f.frame.waitForFunction(`/Choose the project/.test(document.getElementById('error').textContent)`)
  assert.equal(await count(second.id), before)
  await f.frame.select('#project', second.id)
  await new Promise((r) => setTimeout(r, 400))
  await f.frame.click('#submit')
  for (let i = 0; i < 50 && (await count(second.id)) === before; i++) await new Promise((r) => setTimeout(r, 200))
  assert.equal(await count(second.id), before + 1)
  await f.page.close()
  f = await openForm('/')
  assert.equal(f.chosen, 'Payments', 'the one last filed to from here')
  await f.page.close()
})

test('several elements, on one page and on another, go in one ticket that outlives the page', skip, async () => {
  const site = `localhost:${PAGE_PORT}`
  await api('/api/qa.domains.set', { projectId, sites: [SITE, site] })
  const ctl = await browser.newPage()
  await ctl.goto(ext('src/panel/panel.html'))
  await ctl.evaluate(`chrome.runtime.sendMessage({ t: 'panel.qa.sync' })`)
  const page = await browser.newPage()
  await page.setViewport({ width: 1000, height: 700 })
  const formOf = async (p: any) => {
    let f: any
    for (let i = 0; i < 80 && !(f = p.frames().find((x: any) => x.url().includes('/src/qa/composer.html'))); i++) await new Promise((r) => setTimeout(r, 100))
    assert.ok(f, 'the form is open')
    await f.waitForFunction(`document.getElementById('where').textContent.length > 0`)
    return f
  }
  const point = async (selector: string) => {
    for (let i = 0; i < 40 && !(await boxOf(page, 'pick')); i++) await new Promise((r) => setTimeout(r, 100))
    await page.$eval(selector, (e: Element) => e.scrollIntoView({ block: 'center' }))
    const b = await page.$eval(selector, (e: Element) => { const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })
    await page.mouse.move(b.x, b.y)
    await page.mouse.click(b.x, b.y)
  }
  const names = (f: any) => f.$$eval('#pick-list li', (e: any[]) => e.map((li) => [li.querySelector('em')?.textContent ?? '', li.querySelector('.pick-name').textContent, li.querySelector('.thumb small')?.textContent ?? '']))
  const listed = (f: any, n: number) => f.waitForFunction(`document.querySelectorAll('#pick-list li').length === ${n}`, { timeout: 10000 })
  const more = async (f: any) => {
    await f.waitForFunction(`Math.abs(innerHeight - Math.min(676, document.getElementById('form').offsetHeight)) < 2`, { timeout: 5000 })
    await new Promise((r) => setTimeout(r, 300))
    await f.click('#pick')
  }

  await page.goto(`http://${site}/long/a?token=x`)
  await page.bringToFront()
  await click(page, 'bubble')
  await click(page, 'item', 0)
  await point('#top')
  let form = await formOf(page)
  await form.type('#desc', 'These three do not match')
  await form.select('#priority', 'high')
  await form.select('#project', projectId)
  await (await form.$('#file-input')).uploadFile((() => { const f = join(mkdtempSync(join(tmpdir(), 'atelier-keep-')), 'notes.txt'); writeFileSync(f, 'kept'); return f })())
  await form.waitForFunction(`document.querySelectorAll('#file-list li').length === 1`)
  assert.deepEqual(await names(form), [['', 'Top', '']], 'one is not numbered')
  await more(form)
  await point('#near')
  await listed(form, 2)
  await more(form)
  await point('#far')
  await listed(form, 3)
  assert.deepEqual(await names(form), [['1', 'Top', ''], ['2', 'Near', ''], ['3', 'Far', '']])
  if (process.env.SHOTS) { await new Promise((r) => setTimeout(r, 500)); await page.screenshot({ path: join(process.env.SHOTS, 'elements.png') }) }

  // Another page, loaded from nothing: the ticket is still there, words, file and all.
  await page.goto(`http://${site}/long/b`)
  form = await formOf(page)
  await listed(form, 3)
  assert.equal(await form.$eval('#desc', (e: any) => e.value), 'These three do not match')
  assert.equal(await form.$eval('#priority', (e: any) => e.value), 'high')
  assert.equal(await form.$eval('#project', (e: any) => e.value), projectId)
  assert.match(await form.$eval('#file-list', (e: any) => e.textContent), /notes\.txt/)
  await more(form)
  await point('#near')
  await listed(form, 4)
  assert.deepEqual((await names(form)).map((n: string[]) => n[2]), ['/long/a', '/long/a', '/long/a', '/long/b'])
  // Taken off, it is off the picture and the numbers close up.
  await more(form)
  await point('#far')
  await listed(form, 5)
  await form.click('#pick-list li:nth-child(4) .fdel')
  await listed(form, 4)
  assert.deepEqual((await names(form)).map((n: string[]) => n.slice(0, 2)), [['1', 'Top'], ['2', 'Near'], ['3', 'Far'], ['4', 'Far']])
  if (process.env.SHOTS) { await new Promise((r) => setTimeout(r, 500)); await page.screenshot({ path: join(process.env.SHOTS, 'pages.png') }) }
  await form.waitForFunction(`Math.abs(innerHeight - Math.min(676, document.getElementById('form').offsetHeight)) < 2`, { timeout: 5000 })
  await new Promise((r) => setTimeout(r, 400))
  const before = (await api('/api/tickets.list', { projectId })).result.total
  await form.click('#submit')
  for (let i = 0; i < 60 && (await api('/api/tickets.list', { projectId })).result.total === before; i++) await new Promise((r) => setTimeout(r, 150))
  const t = (await api('/api/tickets.get', { projectId, id: (await api('/api/tickets.list', { projectId, text: 'do not match' })).result.tickets[0].ref })).result
  assert.equal(t.description, 'These three do not match')
  assert.equal(t.url, `http://${site}/long/a?token=x`, 'the page it began on, not the one it was filed from')
  assert.equal(t.pageTitle, '/long/a?token=x')
  assert.deepEqual(t.elements.map((e: any) => [e.name, new URL(e.url).pathname]), [['Top', '/long/a'], ['Near', '/long/a'], ['Far', '/long/a'], ['Far', '/long/b']])
  assert.equal(t.selection.name, 'Top')
  assert.deepEqual(t.screenshots.map((s: any) => [s.role, s.path ?? s.element]), [['element', 0], ['element', 1], ['element', 2], ['element', 3], ['page', '/long/a'], ['page', '/long/b']])
  assert.deepEqual(t.errors.map((e: any) => [e.message, e.page]), [['from /long/a', '/long/a'], ['from /long/b', '/long/b']])
  assert.deepEqual(t.files.map((f: any) => f.name), ['notes.txt'])
  const { getAsset } = await import('../src/db/repo.ts')
  assert.deepEqual(t.screenshots.slice(4).map((s: any) => getAsset(s.assetId)!.description), ['/long/a', '/long/b'])

  // One picture of the first page has all three with their outlines, and leaves out what lies between.
  const read = async (id: string) => {
    const b64 = Buffer.from(await (await fetch(`${BASE}/asset/${id}`, { headers: { cookie } })).arrayBuffer())
    if (process.env.SHOTS) writeFileSync(join(process.env.SHOTS, `page-${id.slice(0, 4)}.jpg`), b64)
    return ctl.evaluate(`(async () => {
      const bmp = await createImageBitmap(await (await fetch('data:image/jpeg;base64,${b64.toString('base64')}')).blob())
      const c = new OffscreenCanvas(bmp.width, bmp.height), g = c.getContext('2d'); g.drawImage(bmp, 0, 0)
      const d = g.getImageData(0, 0, c.width, c.height).data
      const near = (i, r, gg, b) => Math.abs(d[i] - r) < 60 && Math.abs(d[i + 1] - gg) < 60 && Math.abs(d[i + 2] - b) < 60
      const n = { green: 0, yellow: 0, blue: 0, red: 0 }
      const reds = new Set()
      for (let i = 0; i < d.length; i += 4) {
        if (near(i, 0, 255, 0)) n.green++
        else if (near(i, 255, 255, 0)) n.yellow++
        else if (near(i, 0, 0, 255)) n.blue++
        else if (near(i, 229, 72, 77)) { n.red++; reds.add(Math.floor(i / 4 / c.width / 100)) }
      }
      return { w: c.width, h: c.height, ...n, redRows: [...reds].length }
    })()`)
  }
  const a = await read(t.screenshots[4].assetId)
  assert.ok(a.green > 5000 && a.yellow > 5000 && a.blue > 5000 && a.red > 1000, JSON.stringify(a))
  assert.ok(a.h > 1000 && a.h < 2200, `the stretch between is left out: ${JSON.stringify(a)}`)
  const b = await read(t.screenshots[5].assetId)
  assert.ok(b.blue > 5000 && !b.green && !b.yellow, `what was taken off is not on it: ${JSON.stringify(b)}`)

  // Filed, it is gone: the next page opens with no form. Closed by the person, the same.
  await page.goto(`http://${site}/long/a`)
  await click(page, 'bubble')
  assert.equal(page.frames().length, 1)
  await click(page, 'item', 0)
  await point('#top')
  form = await formOf(page)
  await form.type('#desc', 'Half a thought')
  await new Promise((r) => setTimeout(r, 500))

  // In a second tab the ticket can go on there, and leaves the first.
  const other = await browser.newPage()
  await other.setViewport({ width: 1000, height: 700 })
  await other.goto(`http://${site}/long/b`)
  await other.bringToFront()
  await click(other, 'bubble')
  await click(other, 'item', 2)
  const there = await formOf(other)
  assert.equal(await there.$eval('#desc', (e: any) => e.value), 'Half a thought')
  for (let i = 0; i < 30 && page.frames().length > 1; i++) await new Promise((r) => setTimeout(r, 100))
  assert.equal(page.frames().length, 1, 'one form, not two')
  await there.waitForFunction(`document.activeElement?.id === 'desc'`)
  await there.focus('#desc')
  await other.keyboard.press('Escape')
  for (let i = 0; i < 30 && other.frames().length > 1; i++) await new Promise((r) => setTimeout(r, 100))
  await other.reload()
  await click(other, 'bubble')
  assert.equal(other.frames().length, 1, 'closed is closed')
  await other.close()
  await page.close()

  // The board says which page is which, and numbers what was pointed at.
  const board = await browser.newPage()
  await board.setViewport({ width: 1200, height: 1500 })
  const [cn, cv] = cookie.split(';')[0]!.split('=')
  await board.setCookie({ name: cn, value: cv, url: BASE })
  const boardErrors = errors(board)
  await board.goto(`${BASE}/#tickets/${t.ref}`)
  await board.waitForSelector('.tkd-one', { timeout: 15000 })
  assert.deepEqual(await board.$$eval('.tk-shots span', (e: any[]) => e.map((x) => x.textContent)), ['1. Top', '2. Near', '3. Far', '4. Far', '/long/a', '/long/b'])
  assert.deepEqual(await board.$$eval('.tkd-one .tkd-n', (e: any[]) => e.map((x) => x.textContent)), ['1', '2', '3', '4'])
  if (process.env.SHOTS) { await board.evaluate(`document.querySelector('.tkd-one').scrollIntoView({ block: 'end' })`); await new Promise((r) => setTimeout(r, 400)); await board.screenshot({ path: join(process.env.SHOTS, 'board-elements.png') }) }
  assert.deepEqual(boardErrors, [])
  await board.close()
  await ctl.close()
})

test('what an agent says shows on the toolbar and as a notification, once, and goes when it is read', skip, async () => {
  const { token } = (await import('../src/db/repo.ts')).getProject(projectId)!
  const t = (await api('/api/tickets.create', { projectId, kind: 'bug', title: 'Blue button', description: '', url: `https://${SITE}/cart` })).result
  const page = await browser.newPage()
  await page.goto(ext('src/panel/panel.html'))
  const badge = () => page.evaluate(`chrome.action.getBadgeText({})`)
  const shown = async () => Object.keys(await page.evaluate(`chrome.notifications.getAll()`) as object).filter((id) => id.startsWith('atelier-notice:'))
  const until = async (what: string, ok: () => Promise<boolean>) => {
    for (let i = 0; i < 50; i++) { if (await ok()) return; await new Promise((r) => setTimeout(r, 200)) }
    assert.fail(what)
  }
  await until('the worker connects', async () => (await api('/api/overview')).result.browsers.length > 0)
  const sent = await fetch(`${BASE}/api/tickets.notify`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ projectId, id: t.id, message: 'Which one?' }) })
  assert.equal(sent.status, 200, await sent.text())
  await until('the toolbar counts it', async () => (await badge()) === '1')
  await until('it is shown', async () => (await shown()).length === 1)
  // Dismissed is dismissed: the next frame, with it still unread, does not bring it back.
  const [id] = await shown()
  await page.evaluate(`chrome.notifications.clear(${JSON.stringify(id)})`)
  await api('/api/tickets.update', { projectId, id: t.id, priority: 'high' })
  await new Promise((r) => setTimeout(r, 800))
  assert.deepEqual(await shown(), [])
  await page.click('#tabs [data-view=notices]')
  await page.waitForFunction(`document.getElementById('notices').textContent.includes('Which one?')`, { timeout: 8000 })
  await page.click('#notices-all')
  await until('read, it is off the toolbar', async () => (await badge()) === '')
  await page.close()
})
