/**
 * The ticket button and the picker, in a real browser.
 *
 * content/qa.js draws inside a closed shadow root, so that a page cannot reach into it,
 * and neither can a test: attachShadow is wrapped before the page loads so the root can be
 * found, and nothing else about the script is changed. The service worker is a stub that
 * says what the worker would say and records what it was asked.
 *
 * Skipped, rather than failed, when there is no Chrome to drive.
 */
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const CONTENT = join(HERE, '..', '..', 'extension', 'src', 'content')
const CHROME = [process.env.CHROME_PATH, '/usr/bin/google-chrome', '/usr/bin/chromium'].find((p) => p && existsSync(p))
const QA = readFileSync(join(CONTENT, 'qa.js'), 'utf-8')
const HOOK = readFileSync(join(CONTENT, 'qa-hook.js'), 'utf-8')

const PORT = 7814
const BASE = `http://127.0.0.1:${PORT}`

const PAGE = `<!doctype html><html><head><title>Shop</title></head><body>
  <h1>Checkout</h1>
  <button id="pay" class="btn primary">Pay now</button>
  <form><input id="email" type="email" value="ada@example.com"><input id="pw" type="password" value="hunter2-secret">
  <input id="card" autocomplete="cc-number" value="4111111111111111"></form>
  <dialog id="d"><p>A site dialog</p></dialog>
</body></html>`

/** Shadow roots stay reachable for the test, and the stub says what the worker would say. */
const SETUP = (opts: { show?: boolean; signedOut?: boolean } = {}) => `
  const real = Element.prototype.attachShadow
  Element.prototype.attachShadow = function (init) { const r = real.call(this, { ...init, mode: 'open' }); (window.__roots ||= []).push(r); return r }
  // The form lives in a frame that cannot load here, so the frame's window is a stand-in that
  // records what it is told. Messages from it are made by hand, with it as their source.
  const posts = (window.__posts = [])
  window.__formWindow = { postMessage: (m) => posts.push(m), focus() {} }
  Object.defineProperty(HTMLIFrameElement.prototype, 'contentWindow', { get() { return window.__formWindow }, configurable: true })
  window.__sent = []
  const listeners = (window.__listeners = [])
  window.chrome = {
    runtime: {
      id: 'x', lastError: undefined,
      getURL: (p) => 'http://127.0.0.1:1/' + p,
      getManifest: () => ({ version: '0.11.0' }),
      sendMessage: (msg, cb) => {
        window.__sent.push(msg)
        let res = { ok: true }
        if (msg.t === 'qa.hello') res = { show: ${opts.show !== false}, signedOut: ${!!opts.signedOut}, unseen: 2, projects: [{ id: 'p1', name: 'Shop', role: 'user' }] }
        setTimeout(() => cb && cb(res), 0)
      },
      onMessage: { addListener: (fn) => listeners.push(fn) },
    },
  }
`

let browser: any = null
let server: ReturnType<typeof createServer>
before(async () => {
  if (!CHROME) return
  server = createServer((req, res) => {
    const strict = req.url === '/strict'
    res.writeHead(200, {
      'content-type': 'text/html',
      ...(strict ? { 'content-security-policy': "default-src 'none'; style-src 'none'; require-trusted-types-for 'script'; trusted-types none" } : {}),
    })
    res.end(PAGE)
  }).listen(PORT)
  const puppeteer = (await import('puppeteer-core')).default
  browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox', '--disable-gpu', '--disable-features=Translate'] })
})
after(async () => {
  await browser?.close()
  server?.close()
})
const skip = { skip: CHROME ? false : 'no Chrome on this machine' }

async function open(path = '/', opts: Parameters<typeof SETUP>[0] = {}) {
  const page = await browser.newPage()
  await page.setViewport({ width: 1000, height: 700 })
  page.on('pageerror', (e: any) => console.log('PAGEERR', String(e).slice(0, 300)))
  await page.evaluateOnNewDocument(SETUP(opts))
  await page.goto(BASE + path)
  await page.evaluate(HOOK)
  await page.evaluate(QA)
  return page
}
const inRoot = (page: any, fn: string) => page.evaluate(`(() => { const root = window.__roots[window.__roots.length - 1]; return (${fn})(root) })()`)
const sent = (page: any) => page.evaluate('window.__sent.map((m) => m.t)') as Promise<string[]>
const bubbleBox = (page: any) => inRoot(page, `(r) => { const b = r.querySelector('.bubble').getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height } }`)
const until = async (page: any, expr: string) => page.waitForFunction(expr, { timeout: 4000 })

test('the button appears when the worker says this site is supported', skip, async () => {
  const page = await open()
  await until(page, 'window.__roots && window.__roots.length')
  assert.ok((await sent(page)).includes('qa.hello'))
  const b = await bubbleBox(page)
  assert.ok(b.w >= 48 && b.x > 0 && b.y > 0)
  // The two unseen changes are on it.
  assert.equal(await inRoot(page, `(r) => r.querySelector('.dot')?.textContent`), '2')
  await page.close()
})

test('nothing is drawn when the worker says not to', skip, async () => {
  const page = await open('/', { show: false })
  await new Promise((r) => setTimeout(r, 400))
  assert.equal(await page.evaluate('(window.__roots || []).length'), 0)
  assert.equal(await page.evaluate("!!document.getElementById('atelier-qa-root')"), false)
  await page.close()
})

test('the button drags anywhere, stays on screen, and is remembered', skip, async () => {
  const page = await open()
  await until(page, 'window.__roots && window.__roots.length')
  const b = await bubbleBox(page)
  await page.mouse.move(b.x + 26, b.y + 26)
  await page.mouse.down()
  await page.mouse.move(300, 200, { steps: 6 })
  await page.mouse.up()
  const moved = await bubbleBox(page)
  assert.ok(Math.abs(moved.x - (300 - 26)) < 8 && Math.abs(moved.y - (200 - 26)) < 8, JSON.stringify(moved))
  // A drag is not a click: the menu did not open.
  assert.equal(await inRoot(page, `(r) => !!r.querySelector('.menu')`), false)
  // Dragged past every edge it is pulled back, never lost.
  await page.mouse.move(moved.x + 26, moved.y + 26)
  await page.mouse.down()
  await page.mouse.move(-500, -500, { steps: 6 })
  await page.mouse.up()
  const edge = await bubbleBox(page)
  assert.ok(edge.x >= 0 && edge.y >= 0, JSON.stringify(edge))
  // A reload puts it back where it was left.
  await page.reload()
  await page.evaluate(HOOK)
  await page.evaluate(QA)
  await until(page, 'window.__roots && window.__roots.length')
  const again = await bubbleBox(page)
  assert.ok(Math.abs(again.x - edge.x) < 4 && Math.abs(again.y - edge.y) < 4, `${JSON.stringify(again)} vs ${JSON.stringify(edge)}`)
  await page.close()
})

test('a click opens the menu with the three things you can do', skip, async () => {
  const page = await open()
  await until(page, 'window.__roots && window.__roots.length')
  const b = await bubbleBox(page)
  await page.mouse.click(b.x + 26, b.y + 26)
  await until(page, `window.__roots[0].querySelector('.menu')`)
  const items = await inRoot(page, `(r) => [...r.querySelectorAll('.menu .item')].map((i) => i.textContent.trim().split('\\n')[0])`)
  assert.equal(items.length, 3, items.join('|'))
  assert.match(items.join('|'), /element/i)
  assert.match(items.join('|'), /page/i)
  assert.match(items.join('|'), /tickets/i)
  await page.close()
})

test('picking an element takes a picture of it and opens the form with what it is', skip, async () => {
  const page = await open()
  await until(page, 'window.__roots && window.__roots.length')
  const b = await bubbleBox(page)
  await page.mouse.click(b.x + 26, b.y + 26)
  await until(page, `window.__roots[0].querySelector('.menu')`)
  await inRoot(page, `(r) => r.querySelector('.menu .item').click()`)
  await until(page, `window.__roots[0].querySelector('.pick')`)
  const pay = await page.$eval('#pay', (e: Element) => { const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })
  await page.mouse.move(pay.x, pay.y)
  await page.mouse.click(pay.x, pay.y)
  await until(page, `window.__roots[0].querySelector('iframe')`)
  const cap = await page.evaluate(`window.__sent.find((m) => m.t === 'qa.pick')`)
  assert.equal(cap.start, true)
  assert.ok(cap.rect.w > 20 && cap.rect.h > 10, 'the element was cropped')
  const frame = await inRoot(page, `(r) => { const f = r.querySelector('iframe'); return { src: f.src, allow: f.allow } }`)
  assert.match(frame.src, /src\/qa\/composer\.html#[0-9a-f]{8,}/)
  assert.equal(frame.allow, 'microphone')
  await page.close()
})

/** The form is told what to show by a message from the page script; read what it was told. */
async function pickAndInit(page: any, selector: string) {
  await until(page, 'window.__roots && window.__roots.length')
  const b = await bubbleBox(page)
  await page.mouse.click(b.x + 26, b.y + 26)
  await until(page, `window.__roots[0].querySelector('.menu')`)
  await inRoot(page, `(r) => r.querySelector('.menu .item').click()`)
  await until(page, `window.__roots[0].querySelector('.pick')`)
  const at = await page.$eval(selector, (e: Element) => { const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })
  await page.mouse.move(at.x, at.y)
  await page.mouse.click(at.x, at.y)
  await until(page, `window.__roots[0].querySelector('iframe')`)
  // The form says it is ready, the way the real one does, with the nonce from its own address.
  await page.evaluate(`(() => {
    window.__fromForm = (data) => window.dispatchEvent(Object.assign(new Event('message'), { source: window.__formWindow, data, origin: 'chrome-extension://abc' }))
    const f = window.__roots[0].querySelector('iframe')
    const nonce = f.src.split('#')[1]
    window.__fromForm({ nonce, t: 'ready' })
  })()`)
  await until(page, `window.__posts.some((m) => m && m.t === 'init')`)
  // What a real frame is sent has to survive the structured clone; a stand-in that keeps the
  // object itself would never find out that it does not.
  await page.evaluate(`structuredClone(window.__posts.find((m) => m && m.t === 'init'))`)
  // What was pointed at goes to the worker, which keeps it; the form is told only where it is.
  return page.evaluate(`({ ...window.__posts.find((m) => m && m.t === 'init').payload, ...window.__sent.find((m) => m.t === 'qa.pick') })`)
}

test('another element is added to the same ticket, and it is known whether the page is still as it was', skip, async () => {
  const page = await open()
  await pickAndInit(page, '#pay')
  const seen = (r: string) => inRoot(page, `(r) => getComputedStyle(r.querySelector('.panel')).visibility === '${r}'`)
  const picks = () => page.evaluate(`window.__sent.filter((m) => m.t === 'qa.pick').map((m) => [m.start, m.joins, m.selection.tag])`)
  const more = async (selector: string) => {
    await page.evaluate(`window.__fromForm({ nonce: window.__roots[0].querySelector('iframe').src.split('#')[1], t: 'pick' })`)
    await until(page, `window.__roots[0].querySelector('.pick')`)
    assert.equal(await seen('hidden'), true, 'the form is out of the way')
    const at = await page.$eval(selector, (e: Element) => { const r = e.getBoundingClientRect(); return { x: r.x + 10, y: r.y + r.height / 2 } })
    const n = (await picks()).length
    await page.mouse.move(at.x, at.y)
    await page.mouse.click(at.x, at.y)
    await until(page, `window.__sent.filter((m) => m.t === 'qa.pick').length === ${n + 1}`)
    await until(page, `getComputedStyle(window.__roots[0].querySelector('.panel')).visibility === 'visible'`)
  }
  await page.evaluate(`window.__form = window.__roots[0].querySelector('iframe')`)
  await more('h1')
  // Something moved what was pointed at before: one view of the page no longer shows them all.
  await page.evaluate(`document.body.style.paddingTop = '60px'`)
  await more('#email')
  assert.deepEqual(await picks(), [[true, false, 'button'], [false, true, 'h1'], [false, false, 'input']])
  assert.equal(await page.evaluate(`window.__form === window.__roots[0].querySelector('iframe')`), true, 'the same form all along')
  assert.equal(await page.evaluate(`window.__posts.filter((m) => m.t === 'picked').length`), 2)
  // Escape goes back to the form with nothing added.
  await page.evaluate(`window.__fromForm({ nonce: window.__form.src.split('#')[1], t: 'pick' })`)
  await until(page, `window.__roots[0].querySelector('.pick')`)
  await page.keyboard.press('Escape')
  await until(page, `getComputedStyle(window.__roots[0].querySelector('.panel')).visibility === 'visible'`)
  assert.equal((await picks()).length, 3)
  await page.close()
})

test('what is sent says what the thing is, and never what was typed into the page', skip, async () => {
  const page = await open()
  const payload = await pickAndInit(page, '#pay')
  const sel = payload.selection
  assert.equal(sel.tag, 'button')
  assert.match(sel.name, /Pay now/)
  assert.ok(sel.selectors.length > 0 && sel.selectors[0].matches >= 1)
  assert.equal(payload.env.url, BASE + '/')
  assert.equal(payload.projects[0].id, 'p1')
  await page.close()
})

test('a form is described without a password, a card number, or an email typed into it', skip, async () => {
  const page = await open()
  // Pick the whole form, whose markup holds all three fields.
  const payload = await pickAndInit(page, 'form')
  const all = JSON.stringify(payload)
  assert.ok(!all.includes('hunter2-secret'), 'a password value travelled')
  assert.ok(!all.includes('4111111111111111'), 'a card number travelled')
  assert.ok(!all.includes('ada@example.com'), 'a typed email travelled')
  await page.close()
})

test('a message to the form from anyone but the form is ignored', skip, async () => {
  const page = await open()
  await pickAndInit(page, '#pay')
  const before = await page.evaluate(`window.__sent.length`)
  // The page itself claims the work is done, without the nonce, and then with the wrong source.
  await page.evaluate(`window.postMessage({ t: 'done', ref: 'T-1', nonce: 'guess' }, '*')`)
  await new Promise((r) => setTimeout(r, 200))
  assert.ok(await inRoot(page, `(r) => !!r.querySelector('iframe')`), 'the form was closed by a forged message')
  assert.equal(await page.evaluate(`window.__sent.length`), before)
  await page.close()
})

test('it draws on a page whose policy forbids inline style and script-built markup', skip, async () => {
  const page = await open('/strict')
  await until(page, 'window.__roots && window.__roots.length')
  const b = await bubbleBox(page)
  assert.ok(b.w >= 48, 'the button has a size, so its styles applied')
  await page.close()
})

test('a site dialog in the top layer does not bury it', skip, async () => {
  const page = await open()
  await until(page, 'window.__roots && window.__roots.length')
  await page.evaluate(`document.getElementById('d').showModal()`)
  await new Promise((r) => setTimeout(r, 1200))
  const b = await bubbleBox(page)
  const top = await page.evaluate(`(() => { const e = document.elementFromPoint(${0} + ${b.x + 26}, ${b.y + 26}); return e && (e.id || e.tagName) })()`)
  assert.equal(top, 'atelier-qa-root', `the dialog is on top of it: ${top}`)
  await page.close()
})

test('Escape leaves the picker without filing anything', skip, async () => {
  const page = await open()
  await until(page, 'window.__roots && window.__roots.length')
  const b = await bubbleBox(page)
  await page.mouse.click(b.x + 26, b.y + 26)
  await until(page, `window.__roots[0].querySelector('.menu')`)
  await inRoot(page, `(r) => r.querySelector('.menu .item').click()`)
  await until(page, `window.__roots[0].querySelector('.pick')`)
  await page.keyboard.press('Escape')
  await until(page, `!window.__roots[0].querySelector('.pick')`)
  assert.ok(!(await sent(page)).includes('qa.pick'))
  await page.close()
})

test('when the extension is reloaded the button goes, quietly', skip, async () => {
  const page = await open()
  await until(page, 'window.__roots && window.__roots.length')
  await page.evaluate(`window.chrome.runtime.id = undefined`)
  const b = await bubbleBox(page)
  await page.mouse.click(b.x + 26, b.y + 26)
  await until(page, `!document.getElementById('atelier-qa-root')`)
  await page.close()
})

test('a worker that refuses is not mistaken for one that answered', skip, async () => {
  const page = await browser.newPage()
  await page.evaluateOnNewDocument(SETUP().replace("setTimeout(() => cb && cb(res), 0)", "window.chrome.runtime.lastError = { message: 'worker asleep' }; setTimeout(() => cb && cb(undefined), 0)"))
  await page.goto(BASE + '/')
  await page.evaluate(HOOK)
  await page.evaluate(QA)
  await new Promise((r) => setTimeout(r, 400))
  assert.equal(await page.evaluate('(window.__roots || []).length'), 0, 'drew a button with no answer from the worker')
  await page.close()
})

test('nothing the ticket feature draws reaches for the browser’s own prompt, confirm or alert', () => {
  const ext = join(HERE, '..', '..', 'extension', 'src')
  for (const f of ['content/qa.js', 'content/qa-hook.js', 'qa/worker.js', 'qa/composer.js', 'qa/voice.js', 'panel/panel.js']) {
    const source = readFileSync(join(ext, f), 'utf-8')
    for (const banned of ['window.prompt(', 'window.confirm(', 'window.alert(', /(^|[^.\w])(confirm|alert|prompt)\(/]) {
      if (typeof banned === 'string') assert.ok(!source.includes(banned), `${f} has ${banned}`)
      else assert.ok(!banned.test(source), `${f} has a bare dialog call`)
    }
  }
})

test('a message from the form that is not from an extension page is not answered with the ticket', skip, async () => {
  const page = await open()
  await until(page, 'window.__roots && window.__roots.length')
  const b = await bubbleBox(page)
  await page.mouse.click(b.x + 26, b.y + 26)
  await until(page, `window.__roots[0].querySelector('.menu')`)
  await inRoot(page, `(r) => r.querySelector('.menu .item').click()`)
  await until(page, `window.__roots[0].querySelector('.pick')`)
  const at = await page.$eval('#pay', (e: Element) => { const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })
  await page.mouse.click(at.x, at.y)
  await until(page, `window.__roots[0].querySelector('iframe')`)
  // Right frame, right nonce, but the origin is a web page's: the ticket's contents are not sent to it.
  await page.evaluate(`(() => {
    const nonce = window.__roots[0].querySelector('iframe').src.split('#')[1]
    window.dispatchEvent(Object.assign(new Event('message'), { source: window.__formWindow, data: { nonce, t: 'ready' }, origin: 'https://evil.test' }))
  })()`)
  await new Promise((r) => setTimeout(r, 300))
  assert.equal(await page.evaluate(`window.__posts.some((m) => m && m.t === 'init')`), false)
  await page.close()
})
