/**
 * Exploring, through the MCP door and a stand-in for the extension.
 *
 * What is under test is the daemon's half: what it remembers about a tab so a
 * later turn can find it, what it refuses before asking a browser, and what it
 * does when the browser says a tab has gone. The browser's half is exercised in
 * a real Chrome in browser.test.ts.
 */
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WebSocket } from 'ws'

process.env.ATELIER_HOME = mkdtempSync(join(tmpdir(), 'atelier-explore-'))
const PORT = 7809
const URL = `http://127.0.0.1:${PORT}/mcp`

const { startDaemon } = await import('../src/daemon.ts')
const repo = await import('../src/db/repo.ts')

let stop: () => void
let sessionId = ''
const HEADERS: Record<string, string> = {
  'content-type': 'application/json',
  accept: 'application/json, text/event-stream',
  authorization: '',
}
let n = 0
async function rpc(method: string, params: unknown = {}, sid?: string): Promise<{ res: Response; body: any }> {
  const res = await fetch(URL, {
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
  const r = body.result ?? { isError: true, content: [{ type: 'text', text: JSON.stringify(body.error) }] }
  return { error: r.isError === true, text: String(r.content?.[0]?.text ?? ''), content: r.content as any[] }
}

/** A browser that does what it is told and keeps a list of what it was asked. */
let ws: WebSocket
const asked: Array<{ op: string; args: any }> = []
let nextTab = 100
let gone = new Set<number>()
const handler: Record<string, (a: any) => any> = {
  'tab.open': (a) => ({ tabId: nextTab++, groupId: a.group ? 7 : null, url: a.url, title: 'Opened ' + a.url }),
  'tab.navigate': (a) => ({ tabId: a.tabId, url: a.url ?? 'https://example.com/back', title: 'Moved' }),
  'tab.close': () => ({}),
  'tab.list': () => ({ tabs: [
    { tabId: 5, windowId: 1, active: true, groupId: null, url: 'https://mail.example.com/inbox', title: 'Inbox' },
    { tabId: 6, windowId: 1, active: false, groupId: null, url: 'chrome://settings/', title: 'Settings' },
  ] }),
  'tab.attach': (a) => ({ tabId: a.tabId, url: 'https://mail.example.com/inbox', title: 'Inbox' }),
  'tab.move': (a) => ({ groupId: a.group ? 7 : null }),
  'group.update': () => ({}),
  'page.read': () => ({ tab: { url: 'https://example.com/', title: 'Example' }, tree: 'heading “Example”\nbutton “Go”  [e1]' }),
  'page.click': () => ({ target: 'button “Go” (e1)', dialog: null }),
  'page.screenshot': () => ({ tab: { url: 'https://example.com/', title: 'Example' }, mime: 'image/png', base64: Buffer.from('not really a png').toString('base64') }),
}

async function connect(explore: boolean) {
  ws?.close()
  ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`)
  await new Promise<void>((ok, bad) => {
    ws.on('open', () => {
      ws.send(JSON.stringify({ t: 'hello', profileId: 'p1', label: 'test', browser: 'chrome', explore }))
    })
    ws.on('message', (raw) => {
      const m = JSON.parse(String(raw))
      if (m.t === 'hello.ok') ok()
      if (m.t !== 'explore.cmd') return
      asked.push({ op: m.op, args: m.args })
      if (gone.has(m.args.tabId)) {
        return void ws.send(JSON.stringify({ t: 'explore.result', id: m.id, ok: false, error: 'That tab has been closed.', code: 'tab_gone' }))
      }
      const h = handler[m.op]
      ws.send(JSON.stringify(h
        ? { t: 'explore.result', id: m.id, ok: true, data: h(m.args) }
        : { t: 'explore.result', id: m.id, ok: false, error: 'unhandled ' + m.op, code: 'unknown_op' }))
    })
    ws.on('error', bad)
  })
  await new Promise((r) => setTimeout(r, 100))
}

before(async () => {
  stop = (await startDaemon(PORT)).close
  HEADERS.authorization = `Bearer ${repo.activeProject().token}`
  const { res } = await rpc('initialize', {
    protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '0' },
  })
  sessionId = res.headers.get('mcp-session-id')!
  await rpc('notifications/initialized', {}, sessionId)
})
after(() => {
  ws?.close()
  stop?.()
})

test('with no browser connected, opening a page says what to do and records nothing', async () => {
  const r = await tool('explore_open', { url: 'example.com' })
  assert.equal(r.error, true)
  assert.match(r.text, /No browser is connected/)
  assert.equal((await tool('explore_tabs')).text, 'Nothing open. Start with explore_open.')
})

test('a browser that has not allowed exploring is told to the agent in the person\'s terms', async () => {
  await connect(false)
  const r = await tool('explore_open', { url: 'example.com' })
  assert.equal(r.error, true)
  assert.match(r.text, /Exploring is off in this browser.*Web exploring under Settings/)
  assert.equal(asked.length, 0, 'the browser was never asked')
})

test('a page opens in a named group and is kept under a name', async () => {
  await connect(true)
  const r = await tool('explore_open', { url: 'example.com/pricing', group: 'pricing research', tab: 'pricing', note: 'check plans' })
  assert.equal(r.error, false, r.text)
  assert.match(r.text, /tab: pricing\s+group: pricing research/)
  const open = asked.find((a) => a.op === 'tab.open')!
  assert.equal(open.args.url, 'https://example.com/pricing', 'a bare domain gets https')
  assert.equal(open.args.group.name, 'pricing research')
  assert.equal(open.args.focus, true, 'it opens in front, where the person can watch')
  const list = (await tool('explore_tabs')).text
  assert.match(list, /pricing {2}\[open\]/)
  assert.match(list, /note: check plans/)
  assert.match(list, /pricing research \(blue\)/)
})

test('any address can be opened; the tooling refuses nothing', async () => {
  await connect(true)
  for (const url of ['javascript:void(0)', 'file:///tmp/a.html', 'chrome://settings', 'data:text/html,hi']) {
    const r = await tool('explore_open', { url })
    assert.equal(r.error, false, url + ': ' + r.text)
    assert.equal(asked.filter((x) => x.op === 'tab.open').at(-1)!.args.url, url)
  }
  await tool('explore_open', { url: 'example.com', focus: false })
  assert.equal(asked.filter((x) => x.op === 'tab.open').at(-1)!.args.focus, false, 'out of sight when asked')
})

test('every tab in the browser can be listed and taken up by name', async () => {
  await connect(true)
  const list = await tool('explore_browser_tabs')
  assert.equal(list.error, false, list.text)
  assert.match(list.text, /id 5 .*\[in front\]/)
  assert.match(list.text, /Inbox/)
  assert.match(list.text, /chrome:\/\/settings/, 'the browser\'s own pages are listed too')
  const took = await tool('explore_attach', { tab_id: 5, tab: 'mail' })
  assert.equal(took.error, false, took.text)
  assert.match(took.text, /tab: mail/)
  assert.match((await tool('explore_browser_tabs')).text, /id 5 .*name: mail/)
  assert.equal((await tool('explore_read', { tab: 'mail' })).error, false, 'a tab the person opened is read like any other')
  const shut = await tool('explore_close', { tabs: ['mail'], shut: true })
  assert.equal(shut.error, false, shut.text)
  assert.equal(asked.filter((x) => x.op === 'tab.close').at(-1)!.args.shut, true)
})

test('a name already open is navigated, not duplicated, and the group is reused on the next open', async () => {
  const before = asked.filter((a) => a.op === 'tab.open').length
  const again = await tool('explore_open', { url: 'example.com/enterprise', tab: 'pricing' })
  assert.match(again.text, /Went to/)
  assert.equal(asked.filter((a) => a.op === 'tab.open').length, before, 'no second tab')
  const second = await tool('explore_open', { url: 'example.com/docs', group: 'pricing research', tab: 'docs' })
  const open = asked.filter((a) => a.op === 'tab.open').at(-1)!
  assert.equal(open.args.group.groupId, 7, 'the live group is joined rather than a second one made')
  assert.match(second.text, /tab: docs/)
})

test('reading and acting go to the tab the name stands for', async () => {
  const read = await tool('explore_read', { tab: 'pricing' })
  assert.match(read.text, /button “Go”  \[e1\]/)
  const tabId = asked.find((a) => a.op === 'page.read')!.args.tabId
  assert.equal(typeof tabId, 'number')
  assert.match((await tool('explore_click', { tab: 'pricing', ref: 'e1' })).text, /Clicked button/)
})

test('an unknown tab name lists the ones that exist', async () => {
  const r = await tool('explore_read', { tab: 'nope' })
  assert.equal(r.error, true)
  assert.match(r.text, /No tab called "nope".*pricing.*docs/)
})

test('a screenshot comes back as an image and can be kept as an asset', async () => {
  const r = await tool('explore_screenshot', { tab: 'pricing', save: true, description: 'plans table' })
  assert.equal(r.content[0].type, 'image')
  assert.equal(r.content[0].mimeType, 'image/png')
  assert.match(r.content[1].text, /Saved as asset [0-9a-f-]{36}/)
  const assets = (await tool('list_assets', {})).text
  assert.match(assets, /plans table/)
})

test('closing a group closes its tabs and leaves them listed as closed', async () => {
  const r = await tool('explore_close', { group: 'pricing research' })
  assert.match(r.text, /Closed: .*pricing.*docs|Closed: .*docs.*pricing/)
  const list = (await tool('explore_tabs')).text
  assert.match(list, /pricing {2}\[closed\]/)
  const dead = await tool('explore_read', { tab: 'pricing' })
  assert.equal(dead.error, true)
  assert.match(dead.text, /was closed.*explore_open with tab "pricing"/)
})

test('a closed tab is brought back by opening its name', async () => {
  const r = await tool('explore_open', { url: 'example.com/pricing', tab: 'pricing' })
  assert.equal(r.error, false, r.text)
  assert.match((await tool('explore_tabs')).text, /pricing {2}\[open\]/)
})

test('a tab the person closes in the browser is noticed, and the agent is told so', async () => {
  const tabId = asked.filter((a) => a.op === 'tab.open').at(-1) && (await (async () => {
    await tool('explore_read', { tab: 'pricing' })
    return asked.filter((a) => a.op === 'page.read').at(-1)!.args.tabId
  })())
  gone.add(tabId)
  const r = await tool('explore_read', { tab: 'pricing' })
  assert.equal(r.error, true)
  assert.match(r.text, /was closed in the browser/)
  assert.match((await tool('explore_tabs')).text, /pricing {2}\[closed\]/)
  gone = new Set()
})

test('an event from the browser keeps the record true', async () => {
  await tool('explore_open', { url: 'example.com/a', tab: 'watched' })
  const tabId = asked.filter((a) => a.op === 'tab.open').at(-1) && 0
  void tabId
  const id = (await (async () => {
    await tool('explore_read', { tab: 'watched' })
    return asked.filter((a) => a.op === 'page.read').at(-1)!.args.tabId
  })()) as number
  ws.send(JSON.stringify({ t: 'explore.tab', tabId: id, url: 'https://example.com/moved', title: 'Moved by hand' }))
  await new Promise((r) => setTimeout(r, 100))
  assert.match((await tool('explore_tabs')).text, /Moved by hand/)
  ws.send(JSON.stringify({ t: 'explore.tab', tabId: id, gone: true }))
  await new Promise((r) => setTimeout(r, 100))
  assert.match((await tool('explore_tabs')).text, /watched {2}\[closed\]/)
})

test('a group can be recoloured and collapsed, and the browser is told', async () => {
  const r = await tool('explore_group', { name: 'pricing research', color: 'green', collapsed: true })
  assert.match(r.text, /pricing research: green, collapsed/)
  const upd = asked.filter((a) => a.op === 'group.update').at(-1)!
  assert.equal(upd.args.color, 'green')
  assert.equal(upd.args.collapsed, true)
})

test('the overview says what each browser has allowed, and how many tabs are open', async () => {
  const res = await fetch(`http://127.0.0.1:${PORT}/api/overview`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
  const o = (await res.json()).result
  assert.equal(o.browsers[0].explore, true)
  assert.equal(typeof o.exploring.tabs, 'number')
})

test('the browser turning exploring off is noticed without reconnecting', async () => {
  ws.send(JSON.stringify({ t: 'explore.state', enabled: false }))
  await new Promise((r) => setTimeout(r, 150))
  const r = await tool('explore_open', { url: 'example.com' })
  assert.match(r.text, /Exploring is off/)
})

test('exploring is not on the HTTP API, which any web page on this machine can post to', async () => {
  // A text/plain POST is a CORS "simple request": no preflight, and the API
  // answers every origin. Exploring drives tabs holding the person's sessions, so
  // it must exist only behind the token on /mcp.
  const res = await fetch(`http://127.0.0.1:${PORT}/api/explore.run`, {
    method: 'POST',
    headers: { 'content-type': 'text/plain', origin: 'https://evil.example' },
    body: JSON.stringify({ op: 'tabs' }),
  })
  assert.equal(res.status, 404)
  assert.equal(await tool('explore_tabs').then((r) => r.error), false, 'and it still works through MCP')
})

test('a browser that reuses a tab id does not leave a stale name pointing at the new tab', async () => {
  await connect(true)
  handler['tab.open'] = (a) => ({ tabId: 555, groupId: null, url: a.url, title: 'first' })
  await tool('explore_open', { url: 'example.com/one', tab: 'before-restart' })
  // The browser restarted; the new tab gets the same id.
  await tool('explore_open', { url: 'example.com/two', tab: 'after-restart' })
  const list = (await tool('explore_tabs')).text
  assert.match(list, /before-restart {2}\[closed\]/)
  assert.match(list, /after-restart {2}\[open\]/)
  const old = await tool('explore_read', { tab: 'before-restart' })
  assert.match(old.text, /was closed/)
})

test('with two browsers connected, one is chosen by name, listed, and a tab stays in the one that opened it', async () => {
  await connect(true)
  const second = new WebSocket(`ws://127.0.0.1:${PORT}/ws`)
  const askedSecond: Array<{ op: string; args: any }> = []
  await new Promise<void>((ok, bad) => {
    second.on('open', () => second.send(JSON.stringify({ t: 'hello', profileId: 'p2', label: 'laptop', browser: 'chrome', explore: true })))
    second.on('message', (raw) => {
      const m = JSON.parse(String(raw))
      if (m.t === 'hello.ok') ok()
      if (m.t !== 'explore.cmd') return
      askedSecond.push({ op: m.op, args: m.args })
      second.send(JSON.stringify({ t: 'explore.result', id: m.id, ok: true, data: { tabId: 777, url: m.args.url, title: 'Laptop page' } }))
    })
    second.on('error', bad)
  })
  await new Promise((r) => setTimeout(r, 100))

  const list = await tool('explore_browsers')
  assert.match(list.text, /laptop {2}id: p2/)
  assert.match(list.text, /test {2}id: p1/)

  const before = asked.length
  const opened = await tool('explore_open', { url: 'example.com/l', tab: 'on-laptop', browser: 'laptop' })
  assert.equal(opened.error, false, opened.text)
  assert.equal(asked.length, before, 'the first browser was not asked')
  assert.equal(askedSecond.at(-1)?.op, 'tab.open')

  const missing = await tool('explore_open', { url: 'example.com', browser: 'nonesuch' })
  assert.equal(missing.error, true)
  assert.match(missing.text, /No connected browser is called "nonesuch".*"laptop"/)

  // Acting on the tab goes to the laptop, not to whichever browser is first.
  await tool('explore_text', { tab: 'on-laptop' })
  assert.equal(askedSecond.at(-1)?.op, 'page.text')
  assert.equal(asked.length, before)
  second.close()
})


test('an agent that belongs to a person drives that person\'s browser, and another\'s only when named', async () => {
  const { runExplore } = await import('../src/core/explore.ts')
  const asked2: string[] = []
  const mk = (profileId: string, accountId: string | null) => ({ profileId, label: profileId, browser: 'chrome', version: '1', explore: true, accountId })
  const clients = [mk('theirs', 'bob'), mk('mine', 'ann')]
  const hub: any = { connected: () => clients, request: async (c: any, op: string) => (asked2.push(c.profileId + ':' + op), { tabs: [] }) }
  await runExplore(hub, 'p', 'browser_tabs', {}, 'ann')
  assert.deepEqual(asked2, ['mine:tab.list'], 'her own, though his connected first')
  await runExplore(hub, 'p', 'browser_tabs', { browser: 'theirs' }, 'ann')
  assert.equal(asked2.at(-1), 'theirs:tab.list', 'named, so allowed')
  await assert.rejects(() => runExplore({ ...hub, connected: () => [mk('theirs', 'bob')] }, 'p', 'browser_tabs', {}, 'ann'), /None of your own browsers/)
  await runExplore(hub, 'p', 'browser_tabs', {}, null)
  assert.equal(asked2.at(-1), 'theirs:tab.list', 'a shared token belongs to nobody and takes the first')
})

test('a bare local address is http and any other bare address is https', async () => {
  await connect(true)
  for (const [given, got] of [['localhost:3000/app', 'http://localhost:3000/app'], ['127.0.0.1:8080', 'http://127.0.0.1:8080/'], ['192.168.1.5/x', 'http://192.168.1.5/x'], ['example.com:8443/x', 'https://example.com:8443/x']]) {
    await tool('explore_open', { url: given! })
    assert.equal(asked.filter((x) => x.op === 'tab.open').at(-1)!.args.url, got, given)
  }
})
