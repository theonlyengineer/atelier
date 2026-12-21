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
const assetStore = await import('../src/core/assets.ts')
const { readGif } = await import('./gifkit.ts')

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
<a id="pop" href="/popup" target="_blank">Open popup</a>
<div id="hov" style="position:fixed;left:0;bottom:0;width:120px;height:40px;background:#eee" onmouseover="this.textContent='hovered'">hover me</div>
<div id="pad" style="position:fixed;left:150px;bottom:0;width:300px;height:60px;background:#ddd"><div id="knob" style="position:absolute;left:0;top:0;width:30px;height:30px;background:#666"></div></div>
<input type="file" id="up" multiple aria-label="Files"><input type="file" id="one" aria-label="One file">
<div id="zone" style="width:200px;height:40px;border:1px dashed">Drop here</div><p id="dropped">nothing dropped</p>
<script>
  (() => {
    const knob = document.getElementById('knob'), pad = document.getElementById('pad');
    let down = false;
    knob.addEventListener('mousedown', () => { down = true });
    addEventListener('mousemove', (e) => { if (down) knob.style.left = (e.clientX - pad.getBoundingClientRect().left - 15) + 'px' });
    addEventListener('mouseup', () => { down = false });
  })();
  document.getElementById('zone').addEventListener('dragover', (e) => e.preventDefault());
  document.getElementById('zone').addEventListener('drop', (e) => { e.preventDefault(); document.getElementById('dropped').textContent = 'dropped ' + [...e.dataTransfer.files].map((f) => f.name + ':' + f.type + ':' + f.size).join(',') });
  console.log('page loaded');
  document.getElementById('go').addEventListener('click', () => {
    document.getElementById('out').textContent = 'ordered ' + document.getElementById('name').value + ' ' + document.getElementById('plan').value + ' ' + document.getElementById('agree').checked;
    fetch('/api/order?name=' + encodeURIComponent(document.getElementById('name').value));
    fetch('/api/x?token=abc123secret&q=1');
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
    if (req.url?.startsWith('/file.txt')) {
      res.setHeader('content-type', 'text/plain')
      res.end('hello from the other origin\n'.repeat(3))
      return
    }
    if (req.url?.startsWith('/missing')) {
      res.statusCode = 404
      res.end('no')
      return
    }
    if (req.url?.startsWith('/strict')) {
      // A site that forbids what a naive overlay does: innerHTML (Trusted Types) and inline styles.
      res.setHeader('content-security-policy', "require-trusted-types-for 'script'; style-src 'self'; default-src 'self'")
      res.end(`<!doctype html><title>Strict</title><button id=b>Press</button>`)
      return
    }
    if (req.url?.startsWith('/guard')) {
      res.end(`<!doctype html><title>Guard</title><p>Unsaved work</p><script>addEventListener('beforeunload', (e) => { e.preventDefault(); e.returnValue = 'unsaved' })</script><button onclick="document.title='touched'">Touch</button>`)
      return
    }
    if (req.url?.startsWith('/frame?')) {
      const who = new URL(req.url, 'http://x').searchParams.get('who') ?? 'same'
      res.end(`<!doctype html><title>${who}</title><label>Note <input id=n aria-label="Note in ${who}"></label><button id=b style="margin:30px" onclick="document.title='clicked ${who}';this.textContent='Done ${who}'">Press in ${who}</button>`)
      return
    }
    if (req.url?.startsWith('/frames')) {
      res.end(`<!doctype html><title>Frames</title><h1>Host page</h1><div style="height:260px"></div><iframe src="/frame?who=same" width=420 height=170 style="margin-left:60px"></iframe><iframe src="http://localhost:${SITE_PORT}/frame?who=cross" width=420 height=170 style="margin-left:30px"></iframe>`)
      return
    }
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
  writeFileSync(join(dir, 'src', 'background.js'), readFileSync(join(dir, 'src', 'background.js'), 'utf-8') + '\nglobalThis.__handleExplore = handleExplore\nglobalThis.__adoptTab = adoptTab\nglobalThis.__send = send\n')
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

test('navigation, waiting and eval work', skip, async () => {
  await tool('explore_navigate', { tab: 'form', url: `${URL_}second` })
  assert.match((await tool('explore_wait', { tab: 'form', text: 'Order form', timeout: 5000 })).text, /Done/)
  const gave = await tool('explore_wait', { tab: 'form', text: 'never appears', timeout: 1000 })
  assert.match(gave.text, /Gave up.*did not appear/)
  assert.match((await tool('explore_navigate', { tab: 'form', action: 'back' })).text, /Now at/)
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

test('a tab the person opened can be listed, taken up and driven, and is left open when let go', skip, async () => {
  const theirs = await browser.newPage()
  await theirs.goto(`${URL_}theirs`)
  const listed = (await tool('explore_browser_tabs')).text
  const m = new RegExp(`id (\\d+) [^\\n]*\\n\\s+[^\\n]*${URL_.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}theirs`).exec(listed)
  assert.ok(m, 'their tab is in the list: ' + listed)
  const took = await tool('explore_attach', { tab_id: Number(m![1]), tab: 'theirs' })
  assert.equal(took.error, false, took.text)
  assert.equal((await tool('explore_text', { tab: 'theirs' })).error, false, 'it can be read')
  await tool('explore_close', { tabs: ['theirs'] })
  assert.ok((await browser.pages()).includes(theirs), 'letting go leaves it open')
  await theirs.close()
})

test('the agent works with a cursor the page can show, on a page that forbids inline markup and styles too', skip, async () => {
  for (const [name, path] of [['cursor', ''], ['strict', 'strict']] as const) {
    await tool('explore_open', { url: URL_ + path, tab: name })
    const read = (await tool('explore_read', { tab: name })).text
    const ok = await tool('explore_click', { tab: name, ref: ref(read, /button “(Place order|Press)”/) })
    assert.equal(ok.error, false, ok.text)
    const pages = await browser.pages()
    const page = pages.find((p: any) => p.url() === URL_ + path)
    const host = await page.evaluate(() => {
      const h = document.getElementById('atelier-agent-cursor')
      return h && { shadow: !!h.shadowRoot, popover: h.getAttribute('popover'), events: getComputedStyle(h).pointerEvents, shown: getComputedStyle(h).visibility, pointer: !!h.shadowRoot!.querySelector('.cur svg path') }
    })
    assert.deepEqual(host, { shadow: true, popover: 'manual', events: 'none', shown: 'visible', pointer: true }, name)
    await tool('explore_close', { tabs: [name] })
  }
})

test('a screenshot is taken with the cursor hidden and it comes back after', skip, async () => {
  await tool('explore_open', { url: URL_, tab: 'cursor2' })
  const read = (await tool('explore_read', { tab: 'cursor2' })).text
  await tool('explore_click', { tab: 'cursor2', ref: ref(read, /button “Place order”/) })
  const page = (await browser.pages()).find((p: any) => p.url() === URL_)
  // The page records what the overlay's visibility was whenever a frame is painted.
  await page.evaluate(() => {
    ;(window as any).__seen = new Set()
    const tick = () => { const h = document.getElementById('atelier-agent-cursor'); if (h) (window as any).__seen.add(getComputedStyle(h).visibility); requestAnimationFrame(tick) }
    tick()
  })
  await tool('explore_screenshot', { tab: 'cursor2' })
  assert.ok((await page.evaluate(() => [...(window as any).__seen])).includes('hidden'), 'hidden while the picture was taken')
  assert.equal(await page.evaluate(() => getComputedStyle(document.getElementById('atelier-agent-cursor')!).visibility), 'visible', 'back afterwards')
  await tool('explore_close', { tabs: ['cursor2'] })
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

test('a screenshot is in the pixels every pointer tool uses, and can be made smaller or zoomed', skip, async () => {
  await tool('explore_open', { url: URL_, tab: 'shot' })
  const view = JSON.parse((await tool('explore_eval', { tab: 'shot', expression: 'JSON.stringify({w: innerWidth, h: innerHeight})' })).text)
  const full = await tool('explore_screenshot', { tab: 'shot' })
  assert.match(full.content[1].text, new RegExp(`Image ${view.w}×${view.h}px of viewport; the viewport is ${view.w}×${view.h}`))
  const half = await tool('explore_screenshot', { tab: 'shot', scale: 0.5 })
  const m = /Image (\d+)×(\d+)px/.exec(half.content[1].text)!
  assert.ok(Math.abs(Number(m[1]) - view.w / 2) <= 1 && Math.abs(Number(m[2]) - view.h / 2) <= 1, half.content[1].text)
  assert.match(half.content[1].text, new RegExp(`viewport is ${view.w}×${view.h}`), 'positions stay in full-size pixels')
  assert.ok(Buffer.from(half.content[0].data, 'base64').length < Buffer.from(full.content[0].data, 'base64').length)

  const zoom = await tool('explore_screenshot', { tab: 'shot', region: [0, 0, 200, 100] })
  const z = /Image (\d+)×(\d+)px of region 0,0 to 200,100/.exec(zoom.content[1].text)
  assert.ok(z && Number(z[1]) > 200, 'a zoom is drawn larger than the region: ' + zoom.content[1].text)

  // A position read off the picture works as a click position.
  const box = JSON.parse((await tool('explore_eval', { tab: 'shot', expression: 'JSON.stringify((() => { const r = document.getElementById("go").getBoundingClientRect(); return {x: r.x + r.width / 2, y: r.y + r.height / 2} })())' })).text)
  assert.equal((await tool('explore_click', { tab: 'shot', x: box.x, y: box.y })).error, false)
  assert.match((await tool('explore_text', { tab: 'shot' })).text, /ordered/)
  await tool('explore_close', { tabs: ['shot'] })
})

test('eval takes top-level await; keys repeat; scrolling from a point moves the area under it', skip, async () => {
  await tool('explore_open', { url: URL_, tab: 'misc' })
  assert.equal((await tool('explore_eval', { tab: 'misc', expression: 'await Promise.resolve(5) + 1' })).text, '6')
  const read = (await tool('explore_read', { tab: 'misc' })).text
  await tool('explore_key', { tab: 'misc', keys: 'a', ref: ref(read, /textbox “Name”/), repeat: 3 })
  assert.equal((await tool('explore_eval', { tab: 'misc', expression: 'document.getElementById("name").value' })).text, 'aaa')
  const at = await tool('explore_scroll', { tab: 'misc', direction: 'down', ticks: 2, x: 700, y: 50 })
  assert.equal(at.error, false, at.text)
  assert.equal((await tool('explore_eval', { tab: 'misc', expression: 'document.getElementById("inner").scrollTop' })).text, '200')
  const few = await tool('explore_find', { tab: 'misc', query: 'Twin', limit: 1 })
  assert.match(few.text, /more matches/)
  await tool('explore_close', { tabs: ['misc'] })
})

test('request addresses are listed as they were made, for the agent to use', skip, async () => {
  await tool('explore_open', { url: URL_, tab: 'net' })
  const read = (await tool('explore_read', { tab: 'net' })).text
  await tool('explore_click', { tab: 'net', ref: ref(read, /button “Place order”/) })
  await new Promise((r) => setTimeout(r, 400))
  const net = (await tool('explore_network', { tab: 'net', url_pattern: '/api/x' })).text
  assert.match(net, /token=abc123secret/)
  assert.match(net, /q=1/)
  await tool('explore_close', { tabs: ['net'] })
})

test('a batch runs several actions in one call and returns only the last in full', skip, async () => {
  const first = await tool('explore_batch', { actions: [{ tool: 'open', input: { url: URL_, tab: 'b' } }, { tool: 'read' }] })
  assert.equal(first.error, false, first.text)
  const all = first.content.map((c: any) => c.text).join('\n')
  assert.match(all, /1\/2 open: Opened/)
  assert.match(all, /2\/2 read:[\s\S]*button “Place order”/, 'the last action is in full')
  const read = all
  const second = await tool('explore_batch', {
    actions: [
      { tool: 'fill', input: { tab: 'b', ref: ref(read, /textbox “Name”/), value: 'Batch' } },
      { tool: 'fill', input: { ref: ref(read, /combobox “Plan”/), value: 'Team' } },
      { tool: 'click', input: { ref: ref(read, /button “Place order”/) } },
      { tool: 'text' },
    ],
  })
  const out = second.content.map((c: any) => c.text).join('\n')
  assert.match(out, /1\/4 fill: Set textbox/)
  assert.match(out, /4\/4 text:[\s\S]*ordered Batch Team/)
  // Within a batch the tab carries over: only the first action names it.
  const failed = await tool('explore_batch', { actions: [{ tool: 'click', input: { tab: 'b', ref: 'e9999' } }, { tool: 'text' }] })
  assert.equal(failed.error, true)
  assert.match(failed.text, /1\/2 click:.*not a ref/s)
  assert.match(failed.text, /Stopped; the actions after it did not run/)
  assert.doesNotMatch(failed.text, /2\/2/)
  assert.equal((await tool('explore_batch', { actions: [{ tool: 'nonsense' }] })).error, true)
  await tool('explore_close', { tabs: ['b'] })
})

test('a page the agent is on can open another, and it is the agent\'s too', skip, async () => {
  await tool('explore_open', { url: URL_, tab: 'pp', group: 'popups' })
  const read = (await tool('explore_read', { tab: 'pp' })).text
  await tool('explore_click', { tab: 'pp', ref: ref(read, /link “Open popup”/) })
  let list = ''
  for (let i = 0; i < 20 && !/pp-popup {2}\[open\]/.test(list); i++) {
    await new Promise((r) => setTimeout(r, 200))
    list = (await tool('explore_tabs')).text
  }
  assert.match(list, /pp-popup {2}\[open\]/, list)
  assert.match(list, /note: opened by pp/)
  const text = await tool('explore_text', { tab: 'pp-popup' })
  assert.equal(text.error, false, text.text)
  const pagesBefore = (await browser.pages()).length
  await tool('explore_close', { group: 'popups' })
  await new Promise((r) => setTimeout(r, 300))
  assert.equal((await browser.pages()).length, pagesBefore - 2, 'both the page and its popup are closed')
})

test('a tab the person hands over can be used, and closing it hands it back instead of closing it', skip, async () => {
  const theirs = await browser.newPage()
  await theirs.goto(`${URL_}theirs`)
  const worker = await browser.targets().find((t: any) => t.type() === 'service_worker').worker()
  const id = await worker.evaluate(async (u: string) => (await chrome.tabs.query({ url: u + '*' })).map((t: any) => t.id)[0], `${URL_}theirs`)
  await worker.evaluate(async (tabId: number) => { await (globalThis as any).__adoptTab(tabId, (globalThis as any).__send) }, id)
  let list = ''
  for (let i = 0; i < 20 && !/handed over from your browser/.test(list); i++) {
    await new Promise((r) => setTimeout(r, 200))
    list = (await tool('explore_tabs')).text
  }
  const handle = /• (\S+) {2}\[open\][^\n]*\n[^\n]*\n\s+note: handed over/.exec(list)?.[1]
  assert.ok(handle, list)
  assert.match((await tool('explore_text', { tab: handle! })).text, /Order form/, 'the agent can read their tab')
  const pagesBefore = (await browser.pages()).length
  const closed = await tool('explore_close', { tabs: [handle!] })
  assert.match(closed.text, /handed back and left open/)
  await new Promise((r) => setTimeout(r, 300))
  assert.equal((await browser.pages()).length, pagesBefore, 'their tab is still open')
  const after = await tool('explore_text', { tab: handle! })
  assert.equal(after.error, true, 'and the agent can no longer reach it')
  await theirs.close()
})

test('content inside same-site and cross-site frames is read, clicked, typed into and found', skip, async () => {
  await tool('explore_open', { url: `${URL_}frames`, tab: 'fr', group: 'frames' })
  const read = (await tool('explore_read', { tab: 'fr' })).text
  assert.match(read, /iframe “http:\/\/127\.0\.0\.1:\d+\/frame\?who=same”/, read)
  assert.match(read, /iframe “http:\/\/localhost:\d+\/frame\?who=cross”/, read)
  assert.match(read, /button “Press in same”/)
  assert.match(read, /button “Press in cross”/)
  // Both are real clicks at the right place on the page, below the fold of the host page.
  for (const who of ['same', 'cross']) {
    const out = await tool('explore_click', { tab: 'fr', ref: ref(read, new RegExp(`button “Press in ${who}”`)) })
    assert.equal(out.error, false, out.text)
  }
  const after = (await tool('explore_read', { tab: 'fr' })).text
  assert.match(after, /button “Done same”/, 'the click reached the same-site frame')
  assert.match(after, /button “Done cross”/, 'the click reached the cross-site frame')
  // Typing goes to the frame the field is in.
  for (const who of ['same', 'cross']) {
    const f = await tool('explore_find', { tab: 'fr', query: `Note in ${who}` })
    const r = /\[(e\d+)\]|\b(e\d+)\b/.exec(f.text)
    assert.ok(r, f.text)
    const typed = await tool('explore_type', { tab: 'fr', ref: (r![1] ?? r![2])!, text: `hello ${who}` })
    assert.equal(typed.error, false, typed.text)
  }
  const typed = (await tool('explore_read', { tab: 'fr', filter: 'all' })).text
  assert.match(typed, /hello same/)
  assert.match(typed, /hello cross/)
  // A read of one frame's element reads in that frame.
  const part = await tool('explore_read', { tab: 'fr', ref: ref(typed, /button “Done cross”/) })
  assert.match(part.text, /Done cross/)
  assert.doesNotMatch(part.text, /Done same/)
  await tool('explore_close', { group: 'frames' })
})

test('files are attached to an input (several at once) or dropped on an area', skip, async () => {
  await tool('explore_open', { url: URL_, tab: 'up', group: 'uploads' })
  const read = (await tool('explore_read', { tab: 'up', filter: 'all' })).text
  const shot = async () => { const r = await tool('explore_screenshot', { tab: 'up', save: true, scale: 0.3 }); return /asset ([0-9a-f-]{36})/.exec(r.content.map((c: any) => c.text ?? '').join('\n'))![1]! }
  const a = await shot(), b = await shot()
  const input = (await tool('explore_find', { tab: 'up', query: 'Files' })).text
  const inputRef = /\b(e\d+)\b/.exec(input)![1]!
  const many = await tool('explore_upload', { tab: 'up', ref: inputRef, assets: [a, b] })
  assert.equal(many.error, false, many.text)
  assert.match(many.text, /Attached .*, /)
  const count = await tool('explore_eval', { tab: 'up', expression: "[...document.getElementById('up').files].map((f) => f.type + ':' + (f.size > 0)).join()" })
  assert.match(count.text, /image\/png:true,image\/png:true/)
  // An input that takes one file refuses two.
  const oneRef = /\b(e\d+)\b/.exec((await tool('explore_find', { tab: 'up', query: 'One file' })).text)![1]!
  const refused = await tool('explore_upload', { tab: 'up', ref: oneRef, assets: [a, b] })
  assert.equal(refused.error, true)
  assert.match(refused.text, /takes one file/)
  // Dropped on an area, by position.
  await tool('explore_eval', { tab: 'up', expression: "document.getElementById('zone').scrollIntoView({ block: 'center' })" })
  const zone = JSON.parse((await tool('explore_eval', { tab: 'up', expression: "(() => { const r = document.getElementById('zone').getBoundingClientRect(); return JSON.stringify({ x: r.x + 20, y: r.y + 10 }) })()" })).text)
  const where = typeof zone === 'string' ? JSON.parse(zone) : zone
  const dropped = await tool('explore_upload', { tab: 'up', x: where.x, y: where.y, asset: a })
  assert.equal(dropped.error, false, dropped.text)
  assert.match(dropped.text, /^Dropped /)
  assert.match((await tool('explore_eval', { tab: 'up', expression: "document.getElementById('dropped').textContent" })).text, /dropped [0-9a-f]{8}\.png:image\/png:\d+/)
  await tool('explore_close', { group: 'uploads' })
})

test('leaving a page that asks "leave this page?" needs force, and says so otherwise', skip, async () => {
  await tool('explore_open', { url: `${URL_}guard`, tab: 'g', group: 'guard' })
  // A page only asks once the person has touched it.
  const read = (await tool('explore_read', { tab: 'g' })).text
  await tool('explore_click', { tab: 'g', ref: ref(read, /button “Touch”/) })
  const stuck = await tool('explore_navigate', { tab: 'g', url: URL_ })
  assert.equal(stuck.error, true, stuck.text)
  assert.match(stuck.text, /asking to confirm leaving/)
  const answered = await tool('explore_dialog', { tab: 'g', accept: false })
  assert.equal(answered.error, false, answered.text)
  const forced = await tool('explore_navigate', { tab: 'g', url: URL_, force: true })
  assert.equal(forced.error, false, forced.text)
  assert.match(forced.text, /Now at/)
  await tool('explore_close', { group: 'guard' })
})

test('a request in the network list can be opened to read what the response said', skip, async () => {
  await tool('explore_open', { url: URL_, tab: 'nb', group: 'nb' })
  const read = (await tool('explore_read', { tab: 'nb' })).text
  await tool('explore_click', { tab: 'nb', ref: ref(read, /button “Place order”/) })
  await tool('explore_wait', { tab: 'nb', text: 'ordered', ms: 3000 })
  const list = (await tool('explore_network', { tab: 'nb', url_pattern: '/api/order' })).text
  const n = /^#(\d+) GET 200 .*\/api\/order/m.exec(list)
  assert.ok(n, list)
  const body = await tool('explore_network', { tab: 'nb', body: Number(n![1]) })
  assert.equal(body.error, false, body.text)
  assert.match(body.text, /200 application\/json\n\{"ok":true\}/)
  const gone = await tool('explore_network', { tab: 'nb', body: 99999 })
  assert.equal(gone.error, true)
  assert.match(gone.text, /not in this tab's list/)
  await tool('explore_close', { group: 'nb' })
})

test('a file at a cross-origin address is kept as an asset, and a missing one says so', skip, async () => {
  await tool('explore_open', { url: URL_, tab: 'dl', group: 'dl' })
  // The page is on 127.0.0.1; the file is on localhost, which the page itself could not read.
  const blocked = await tool('explore_eval', { tab: 'dl', expression: `fetch('http://localhost:${SITE_PORT}/file.txt').then((r) => r.text()).catch((e) => 'blocked: ' + e.message)` })
  assert.match(blocked.text, /blocked/)
  const got = await tool('explore_download', { tab: 'dl', url: `http://localhost:${SITE_PORT}/file.txt` })
  assert.equal(got.error, false, got.text)
  const id = /asset ([0-9a-f-]{36}) \(text\/plain, (\d+) bytes\)/.exec(got.text)
  assert.ok(id, got.text)
  assert.equal(Number(id![2]), 'hello from the other origin\n'.length * 3)
  const missing = await tool('explore_download', { tab: 'dl', url: `${URL_}missing` })
  assert.equal(missing.error, true)
  assert.match(missing.text, /404/)
  await tool('explore_close', { group: 'dl' })
})

const centreOfElement = async (id: string) => JSON.parse((await tool('explore_eval', { tab: 'in', expression: `(() => { const el = document.getElementById('${id}'); el.scrollIntoView({ block: 'nearest' }); const r = el.getBoundingClientRect(); return JSON.stringify({ x: r.x + r.width / 2, y: r.y + r.height / 2 }) })()` })).text)

test('hovering and dragging reach the page as real pointer input', skip, async () => {
  await tool('explore_open', { url: URL_, tab: 'in', group: 'input' })
  const hov = await centreOfElement('hov')
  assert.equal((await tool('explore_hover', { tab: 'in', x: hov.x, y: hov.y })).error, false)
  assert.equal((await tool('explore_eval', { tab: 'in', expression: "document.getElementById('hov').textContent" })).text, 'hovered')
  const knob = await centreOfElement('knob')
  const pad = await centreOfElement('pad')
  const drag = await tool('explore_drag', { tab: 'in', from: { x: knob.x, y: knob.y }, to: { x: pad.x + 80, y: knob.y } })
  assert.equal(drag.error, false, drag.text)
  const left = Number((await tool('explore_eval', { tab: 'in', expression: "parseFloat(document.getElementById('knob').style.left)" })).text)
  assert.ok(left > 100, `the knob followed the drag (left: ${left})`)
  await tool('explore_close', { group: 'input' })
})

test('a page can be shown at another size without touching the window, and put back', skip, async () => {
  await tool('explore_open', { url: URL_, tab: 'rz', group: 'size' })
  const worker = await browser.targets().find((t: any) => t.type() === 'service_worker').worker()
  const win = () => worker.evaluate(async () => (await chrome.windows.getAll()).map((w: any) => [w.width, w.height]))
  const before = await win()
  const inner = async () => (await tool('explore_eval', { tab: 'rz', expression: 'innerWidth + "x" + innerHeight' })).text
  const normal = await inner()
  const r = await tool('explore_resize', { tab: 'rz', width: 390, height: 700 })
  assert.equal(r.error, false, r.text)
  assert.match(r.text, /Page is 390×700/)
  assert.equal(await inner(), '390x700')
  assert.deepEqual(await win(), before, 'the window itself was not resized')
  assert.match((await tool('explore_resize', { tab: 'rz', reset: true })).text, /normal size/)
  let back = ''
  for (let i = 0; i < 10 && back !== normal; i++) { await new Promise((r) => setTimeout(r, 200)); back = await inner() }
  assert.equal(back, normal)
  assert.equal((await tool('explore_resize', { tab: 'rz' })).error, true, 'a size or reset is required')
  await tool('explore_close', { group: 'size' })
})

test('a tab can be brought to the front and moved between groups', skip, async () => {
  await tool('explore_open', { url: `${URL_}?mv`, tab: 'mv', group: 'first', focus: false })
  const worker = await browser.targets().find((t: any) => t.type() === 'service_worker').worker()
  const state = () => worker.evaluate(async (u: string) => {
    const [t] = await chrome.tabs.query({ url: u + '*' })
    const g = t.groupId >= 0 ? (await chrome.tabGroups.get(t.groupId)).title : null
    return { active: t.active, group: g }
  }, `${URL_}?mv`)
  assert.deepEqual(await state(), { active: false, group: 'first' })
  assert.equal((await tool('explore_move', { tab: 'mv', group: 'second' })).error, false)
  assert.equal((await state()).group, 'second')
  assert.equal((await tool('explore_move', { tab: 'mv' })).error, false)
  assert.equal((await state()).group, null, 'taken out of its group')
  assert.equal((await tool('explore_focus', { tab: 'mv' })).error, false)
  assert.equal((await state()).active, true)
  await tool('explore_close', { tabs: ['mv'] })
})

test('a recording of what the agent does becomes a GIF with the click, a caption and a progress bar drawn on', skip, async () => {
  await tool('explore_open', { url: URL_, tab: 'rec', group: 'rec' })
  const read = (await tool('explore_read', { tab: 'rec' })).text
  assert.equal((await tool('explore_gif', { tab: 'rec', action: 'export' })).error, true, 'nothing recorded yet')
  const started = await tool('explore_gif', { tab: 'rec', action: 'start', max_frames: 20 })
  assert.equal(started.error, false, started.text)
  await tool('explore_type', { tab: 'rec', ref: ref(read, /textbox “Name”/), text: 'Secret Name' })
  await tool('explore_click', { tab: 'rec', ref: ref(read, /button “Place order”/) })
  await tool('explore_scroll', { tab: 'rec', direction: 'down', amount: 300 })
  const stopped = await tool('explore_gif', { tab: 'rec', action: 'stop' })
  assert.match(stopped.text, /Stopped with [4-9] pictures/, stopped.text)
  const exported = await tool('explore_gif', { tab: 'rec', action: 'export', frame_ms: 400 })
  assert.equal(exported.error, false, exported.text)
  const m = /asset ([0-9a-f-]{36}): (\d+) pictures, (\d+)×(\d+)/.exec(exported.text)
  assert.ok(m, exported.text)
  const asset = repo.getProjectAsset(m![1]!, repo.activeProject().id)!
  assert.equal(asset.mime, 'image/gif')
  const gif = readGif(assetStore.read(asset))
  assert.equal(gif.frames.length, Number(m![2]))
  assert.ok(gif.width <= 640, `scaled down for sharing (${gif.width} wide)`)
  assert.equal(gif.loops, true)
  // The click frame has a red ring that the first frame does not; the last has the progress bar's blue along the bottom.
  const reddish = (f: Uint8Array) => { let n = 0; for (let i = 0; i < f.length; i += 3) if (f[i]! > 200 && f[i + 1]! < 110 && f[i + 2]! < 110) n++; return n }
  assert.ok(reddish(gif.frames[0]!) < 20, 'the start frame has no ring')
  assert.ok(Math.max(...gif.frames.map(reddish)) > 60, 'a frame has the click ring drawn on it')
  const last = gif.frames.at(-1)!
  const bar = (y: number) => { let n = 0; for (let x = 0; x < gif.width; x++) { const o = (y * gif.width + x) * 3; if (last[o]! < 40 && last[o + 1]! > 100 && last[o + 2]! > 200) n++ } return n }
  assert.ok(bar(gif.height - 2) > gif.width * 0.9, 'the progress bar is full on the last frame')
  // What was typed is not in the caption: nothing but the element is named, so the label cannot be checked as text here,
  // but the daemon never sees the typed text in a label at all.
  await tool('explore_gif', { tab: 'rec', action: 'clear' })
  assert.equal((await tool('explore_gif', { tab: 'rec', action: 'export' })).error, true)
  await tool('explore_close', { group: 'rec' })
})

