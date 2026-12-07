/**
 * Exploring in a real browser: the extension's half, loaded for real.
 *
 * A page is opened, read, filled, clicked, scrolled, screenshotted, watched for
 * console and network, and closed — by an agent speaking MCP to a real daemon,
 * through a real extension, in a real Chrome. Nothing between is stubbed.
 *
 * The extension is loaded from a temporary copy pointed at this test's daemon
 * rather than the real port, so it can never find a daemon somebody is using.
 * Exploring is switched on through the setting the popup's Allow button writes.
 *
 * Skipped when there is no Chrome that can load an extension.
 */
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const SRC = join(HERE, '..', '..', 'extension')
const CHROME = [process.env.CHROME_PATH, '/usr/bin/google-chrome', '/usr/bin/chromium'].find((p) => p && existsSync(p))

process.env.ATELIER_HOME = mkdtempSync(join(tmpdir(), 'atelier-xchrome-'))
const PORT = 7806
const SITE_PORT = 7807

const { startDaemon } = await import('../src/daemon.ts')
const repo = await import('../src/db/repo.ts')

const PAGE = `<!doctype html><html><head><title>Fixture</title></head><body>
<h1>Order form</h1>
<label>Name <input id="name" name="name"></label>
<label>Plan <select id="plan"><option>Free</option><option>Team</option></select></label>
<label><input type="checkbox" id="agree"> I agree</label>
<button id="go">Place order</button>
<p id="out">waiting</p>
<div style="height:3000px">tall</div>
<div id="inner" style="position:fixed;right:0;top:0;width:200px;height:150px;overflow:auto"><div style="height:2000px">inner</div></div>
<button class="same">Twin</button><button class="same">Twin</button>
<script>
  console.log('page loaded');
  document.getElementById('go').addEventListener('click', () => {
    document.getElementById('out').textContent = 'ordered ' + document.getElementById('name').value + ' ' + document.getElementById('plan').value + ' ' + document.getElementById('agree').checked;
    fetch('/api/order?name=' + encodeURIComponent(document.getElementById('name').value));
    console.error('order placed');
  });
  document.getElementById('name').addEventListener('keydown', (e) => { if (e.key === 'Enter') document.getElementById('out').textContent = 'enter pressed' });
</script></body></html>`

let stop: () => void
let site: Server
let browser: any
let sessionId = ''
const HEADERS: Record<string, string> = {
  'content-type': 'application/json',
  accept: 'application/json, text/event-stream',
  authorization: '',
}
let n = 0
async function rpc(method: string, params: unknown = {}, sid?: string) {
  const res = await fetch(`http://127.0.0.1:${PORT}/mcp`, {
    method: 'POST',
    headers: { ...HEADERS, ...(sid ? { 'mcp-session-id': sid } : {}) },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++n, method, params }),
  })
  const raw = await res.text()
  const line = (res.headers.get('content-type') ?? '').includes('event-stream')
    ? raw.split('\n').find((l) => l.startsWith('data:'))!.slice(5).trim()
    : raw
  return { res, body: line ? JSON.parse(line) : null }
}
async function tool(name: string, args: Record<string, unknown> = {}) {
  const { body } = await rpc('tools/call', { name, arguments: args }, sessionId)
  const r = body.result
  return { error: r.isError === true, text: String(r.content?.[0]?.text ?? ''), content: r.content as any[] }
}
const ref = (text: string, pattern: RegExp) => {
  const line = text.split('\n').find((l) => pattern.test(l))
  const m = line && /\[(e\d+)\]/.exec(line)
  assert.ok(m, `no ref for ${pattern} in:\n${text}`)
  return m[1]!
}

before(async () => {
  if (!CHROME) return
  site = createServer((req, res) => {
    res.setHeader('content-type', req.url?.startsWith('/api') ? 'application/json' : 'text/html')
    res.end(req.url?.startsWith('/api') ? '{"ok":true}' : PAGE)
  })
  await new Promise<void>((ok) => site.listen(SITE_PORT, '127.0.0.1', ok))

  stop = (await startDaemon(PORT)).close
  HEADERS.authorization = `Bearer ${repo.activeProject().token}`
  const init = await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '0' } })
  sessionId = init.res.headers.get('mcp-session-id')!
  await rpc('notifications/initialized', {}, sessionId)

  const dir = mkdtempSync(join(tmpdir(), 'atelier-ext-'))
  cpSync(SRC, dir, { recursive: true })
  // Only in this copy: a way for the test to hand the worker a command directly.
  writeFileSync(join(dir, 'src', 'background.js'), readFileSync(join(dir, 'src', 'background.js'), 'utf-8') + '\nglobalThis.__handleExplore = handleExplore\n')
  const proto = readFileSync(join(dir, 'src', 'protocol.js'), 'utf-8').replace(/CANDIDATE_PORTS = \[[^\]]*\]/, `CANDIDATE_PORTS = [${PORT}]`)
  writeFileSync(join(dir, 'src', 'protocol.js'), proto)

  const puppeteer = (await import('puppeteer-core')).default
  browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: true,
    pipe: true,
    enableExtensions: [dir],
    args: ['--no-sandbox', '--disable-gpu'],
  })
  // The extension connects on its own; switch exploring on the way the popup does.
  const until0 = Date.now() + 15000
  let sw: any
  while (!(sw = browser.targets().find((t: any) => t.type() === 'service_worker'))) {
    if (Date.now() > until0) throw new Error('no extension worker')
    await new Promise((r) => setTimeout(r, 200))
  }
  await (await sw.worker()).evaluate(() => chrome.storage.local.set({ exploreOn: true }))
  const until = Date.now() + 15000
  for (;;) {
    const r = await fetch(`http://127.0.0.1:${PORT}/api/overview`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
    const o = (await r.json()).result
    if (o.browsers.some((b: any) => b.explore)) break
    if (Date.now() > until) throw new Error('the extension never connected with exploring allowed: ' + JSON.stringify(o.browsers))
    await new Promise((r) => setTimeout(r, 300))
  }
})
after(async () => {
  await browser?.close()
  site?.close()
  stop?.()
})

const skip = { skip: CHROME ? false : 'no Chrome on this machine' }
const URL_ = `http://127.0.0.1:${SITE_PORT}/`

test('an agent opens a page in a group and reads what can be acted on', skip, async () => {
  const open = await tool('explore_open', { url: URL_, group: 'orders', tab: 'form' })
  assert.equal(open.error, false, open.text)
  assert.match(open.text, /Fixture/)
  const read = await tool('explore_read', { tab: 'form' })
  assert.equal(read.error, false, read.text)
  assert.match(read.text, /heading “Order form”/)
  assert.match(read.text, /textbox “Name”/)
  assert.match(read.text, /button “Place order”/)
  assert.match(read.text, /combobox “Plan”/)
  assert.match(read.text, /checkbox “I agree”/)
})

test('a form is filled, a button clicked, and the page answers', skip, async () => {
  const read = (await tool('explore_read', { tab: 'form' })).text
  await tool('explore_fill', { tab: 'form', ref: ref(read, /textbox “Name”/), value: 'Ada' })
  await tool('explore_fill', { tab: 'form', ref: ref(read, /combobox “Plan”/), value: 'Team' })
  await tool('explore_fill', { tab: 'form', ref: ref(read, /checkbox “I agree”/), value: true })
  const click = await tool('explore_click', { tab: 'form', ref: ref(read, /button “Place order”/) })
  assert.equal(click.error, false, click.text)
  const text = (await tool('explore_text', { tab: 'form' })).text
  assert.match(text, /ordered Ada Team true/)
})

test('typing and a real key press reach the page', skip, async () => {
  const read = (await tool('explore_read', { tab: 'form' })).text
  const name = ref(read, /textbox “Name”/)
  await tool('explore_type', { tab: 'form', ref: name, text: 'Grace', clear: true })
  assert.equal((await tool('explore_eval', { tab: 'form', expression: 'document.getElementById("name").value' })).text, 'Grace')
  await tool('explore_key', { tab: 'form', keys: 'Enter' })
  assert.match((await tool('explore_text', { tab: 'form' })).text, /enter pressed/)
})

test('find locates an element by what it says, without reading the page', skip, async () => {
  const r = await tool('explore_find', { tab: 'form', query: 'place order' })
  assert.match(r.text, /e\d+\s+button “Place order”/)
})

test('console messages and network requests are kept for the tab', skip, async () => {
  const con = await tool('explore_console', { tab: 'form' })
  assert.match(con.text, /\[log\] page loaded/)
  assert.match(con.text, /\[error\] order placed/)
  const only = await tool('explore_console', { tab: 'form', errors_only: true })
  assert.doesNotMatch(only.text, /page loaded/)
  const net = await tool('explore_network', { tab: 'form', url_pattern: '/api/order' })
  assert.match(net.text, /GET 200 http:\/\/127\.0\.0\.1:\d+\/api\/order\?name=Ada/)
})

test('a page can be scrolled, and a screenshot is a real image', skip, async () => {
  const s = await tool('explore_scroll', { tab: 'form', direction: 'down', amount: 500 })
  assert.match(s.text, /Position 0,500/)
  const shot = await tool('explore_screenshot', { tab: 'form' })
  assert.equal(shot.content[0].type, 'image')
  const bytes = Buffer.from(shot.content[0].data, 'base64')
  assert.equal(bytes.subarray(1, 4).toString(), 'PNG')
  const full = await tool('explore_screenshot', { tab: 'form', full_page: true })
  assert.ok(Buffer.from(full.content[0].data, 'base64').length > bytes.length / 2)
})

test('a dialog blocks the tab until it is answered', skip, async () => {
  await tool('explore_eval', { tab: 'form', expression: 'setTimeout(() => alert("hello"), 50); 1' })
  await new Promise((r) => setTimeout(r, 400))
  const blocked = await tool('explore_read', { tab: 'form' })
  assert.equal(blocked.error, true)
  assert.match(blocked.text, /A dialog is open: “hello”.*explore_dialog/)
  assert.equal((await tool('explore_dialog', { tab: 'form' })).error, false)
  assert.equal((await tool('explore_read', { tab: 'form' })).error, false)
})

test('a stale ref says to read again rather than clicking something else', skip, async () => {
  const r = await tool('explore_click', { tab: 'form', ref: 'e9999' })
  assert.equal(r.error, true)
  assert.match(r.text, /not a ref on this tab.*read the page again/)
})

test('navigation, waiting and eval work, and only http addresses are accepted', skip, async () => {
  await tool('explore_navigate', { tab: 'form', url: `${URL_}second` })
  assert.match((await tool('explore_wait', { tab: 'form', text: 'Order form', timeout: 5000 })).text, /Done/)
  const gave = await tool('explore_wait', { tab: 'form', text: 'never appears', timeout: 1000 })
  assert.match(gave.text, /Gave up.*did not appear/)
  assert.match((await tool('explore_navigate', { tab: 'form', action: 'back' })).text, /Now at/)
  assert.equal((await tool('explore_navigate', { tab: 'form', url: 'javascript:alert(1)' })).error, true)
})

test('tabs live in a group, and closing the group closes them in the browser', skip, async () => {
  const pagesBefore = (await browser.pages()).length
  await tool('explore_open', { url: URL_, group: 'orders', tab: 'second' })
  assert.equal((await browser.pages()).length, pagesBefore + 1)
  const r = await tool('explore_close', { group: 'orders' })
  assert.match(r.text, /Closed: /)
  await new Promise((r) => setTimeout(r, 300))
  assert.equal((await browser.pages()).length, pagesBefore - 1, 'both of the agent\'s tabs are gone')
  assert.match((await tool('explore_tabs')).text, /form {2}\[closed\]/)
})

test('a tab the extension did not open cannot be reached by an id from the daemon', skip, async () => {
  const mine = await tool('explore_open', { url: URL_, tab: 'mine' })
  assert.equal(mine.error, false, mine.text)
  const theirs = await browser.newPage()
  await theirs.goto(`${URL_}theirs`)
  const id = await theirs.evaluate(() => 0).then(async () => {
    // Ask the extension's own worker what id that tab has.
    const target = browser.targets().find((t: any) => t.type() === 'service_worker')
    const worker = await target.worker()
    return worker.evaluate(async (u: string) => (await chrome.tabs.query({ url: u + '*' })).map((t: any) => t.id)[0], `${URL_}theirs`)
  })
  assert.equal(typeof id, 'number')
  const target = browser.targets().find((t: any) => t.type() === 'service_worker')
  const worker = await target.worker()
  const refused = await worker.evaluate(async (tabId: number) => {
    let out: any
    await (globalThis as any).__handleExplore({ id: 'x', op: 'page.text', args: { tabId } }, (m: any) => (out = m))
    return out
  }, id)
  assert.equal(refused.ok, false)
  assert.equal(refused.code, 'tab_gone')
  assert.match(refused.error, /not opened by exploring/)
  await theirs.close()
})

test('reading one part of a page keeps the refs already handed out for the rest', skip, async () => {
  await tool('explore_open', { url: URL_, tab: 'refs' })
  const whole = (await tool('explore_read', { tab: 'refs' })).text
  const name = ref(whole, /textbox “Name”/)
  const heading = ref(whole, /heading “Order form”/)
  const part = await tool('explore_read', { tab: 'refs', ref: heading })
  assert.equal(part.error, false, part.text)
  const click = await tool('explore_click', { tab: 'refs', ref: name })
  assert.equal(click.error, false, 'a ref from the whole-page read still works: ' + click.text)
  await tool('explore_close', { tabs: ['refs'] })
})

test('when the window does not scroll, the page\'s scrollable area does', skip, async () => {
  await tool('explore_open', { url: URL_, tab: 'inner' })
  await tool('explore_eval', { tab: 'inner', expression: '[...document.querySelectorAll("div")].filter((d) => d.style.height === "3000px").forEach((d) => d.remove()); scrollY' })
  await tool('explore_scroll', { tab: 'inner', direction: 'down', amount: 300 })
  const top = (await tool('explore_eval', { tab: 'inner', expression: 'document.getElementById("inner").scrollTop' })).text
  assert.equal(top, '300')
  await tool('explore_close', { tabs: ['inner'] })
})

test('selectors come back in the recorder\'s terms, checked against the page, never as a position', skip, async () => {
  await tool('explore_open', { url: URL_, tab: 'sel' })
  const read = (await tool('explore_read', { tab: 'sel' })).text
  const r = await tool('explore_selectors', { tab: 'sel', ref: ref(read, /button “Place order”/) })
  assert.equal(r.error, false, r.text)
  assert.match(r.text, /92\s+id\s+#go\s+\(only match\)/)
  assert.match(r.text, /84\s+role\s+button:Place order\s+\(only match\)/)
  const json = JSON.parse(/^selectors: (\[.*\])$/m.exec(r.text)![1]!)
  assert.deepEqual(json[0], { strategy: 'id', value: '#go', score: 92 })
  assert.ok(json.every((c: any) => !/^\d+\s*,\s*\d+$/.test(c.value)), 'no coordinates')
  assert.doesNotMatch(r.text, /Nothing stable/)

  // Two identical buttons: the name does not single either out, and it says so.
  const twins = (await tool('explore_find', { tab: 'sel', query: 'Twin' })).text
  const second = twins.split('\n')[1]!.match(/^(e\d+)/)![1]!
  const t = await tool('explore_selectors', { tab: 'sel', ref: second })
  assert.match(t.text, /role\s+button:Twin\s+\((first of 2|wrong: finds 2 others)\)/)
  assert.match(t.text, /Nothing stable names this element/)
  await tool('explore_close', { tabs: ['sel'] })
})
