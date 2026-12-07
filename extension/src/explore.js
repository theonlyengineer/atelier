/**
 * Exploring: the browser half of an agent opening pages, reading them and acting
 * on them, which is what the daemon asks for with `explore.cmd`.
 *
 * What the rules are, because they are the point of this file:
 *
 *   • Off until the person allows it. Chrome does not let the debugger permission
 *     be optional, so it is declared outright and the consent is a setting kept
 *     here: "Allow exploring" in the popup turns it on and "Turn off" turns it
 *     off. Nothing in this file acts on a page while it is off, and the browser
 *     shows its own "debugging this browser" bar whenever a tab is attached.
 *   • Only tabs opened here are ever touched. The daemon names a tab by its
 *     browser id, and this file does not believe it: an id that was not recorded
 *     as opened by this feature is refused, whatever the daemon says.
 *   • Nothing is guessed about a page. A ref that no longer resolves is an error
 *     that says to read again; an element that is not on screen is scrolled to
 *     before it is clicked.
 *
 * Pages are driven over the DevTools protocol, which is what lets one mechanism
 * do all of it: the accessibility tree, real mouse and key events, screenshots,
 * the console, the network. The browser shows its "debugging this browser" bar
 * while a tab is attached; that is the browser being honest, and stays.
 */
import { MSG } from './protocol.js'

const SETTING = 'exploreOn'
const OWNED = 'exploreOwned'
const MAX_BUFFER = 500

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const fail = (code, message) => Object.assign(new Error(message), { code })

export async function exploreAllowed() {
  const got = await chrome.storage.local.get(SETTING)
  return got[SETTING] === true
}

export async function setExplore(on) {
  await chrome.storage.local.set({ [SETTING]: on === true })
}

/* --------------------------------------------------------- what is owned */

async function owned() {
  const got = await chrome.storage.session.get(OWNED)
  return got[OWNED] || {}
}
async function own(tabId) {
  const o = await owned()
  o[tabId] = true
  await chrome.storage.session.set({ [OWNED]: o })
}
async function disown(tabId) {
  const o = await owned()
  if (!(tabId in o)) return false
  delete o[tabId]
  await chrome.storage.session.set({ [OWNED]: o })
  return true
}

/** The only way a command gets a tab. */
async function ownedTab(tabId) {
  const o = await owned()
  if (!o[tabId]) {
    throw fail('tab_gone', 'That tab was not opened by exploring, so it is not available. Open pages with explore_open.')
  }
  try {
    return await chrome.tabs.get(tabId)
  } catch {
    await disown(tabId)
    throw fail('tab_gone', 'That tab has been closed.')
  }
}

/* ---------------------------------------------------- per-tab page state */

const pages = new Map()

function page(tabId) {
  let p = pages.get(tabId)
  if (!p) {
    p = { attached: false, console: [], network: [], dialog: null, refs: new Map(), nextRef: 1 }
    pages.set(tabId, p)
  }
  return p
}

const push = (list, item) => {
  list.push(item)
  if (list.length > MAX_BUFFER) list.shift()
}

// Every protocol call is bounded. A tab that is not being shown can leave some
// of them (input especially) unanswered, and an agent waiting on a hung call
// learns nothing, where an error says what to do.
const cdp = (tabId, method, params = {}) =>
  withTimeout(chrome.debugger.sendCommand({ tabId }, method, params), 30000, `${method} did not complete`)

let debuggerWired = false
/** Wired the first time a tab is attached rather than at load, so a worker that
 *  never explores never listens. */
function wireDebugger() {
  if (debuggerWired) return
  debuggerWired = true
  chrome.debugger.onEvent.addListener(onDebuggerEvent)
  chrome.debugger.onDetach.addListener((src) => {
    if (src.tabId != null) pages.delete(src.tabId)
  })
}

async function attach(tabId) {
  wireDebugger()
  const p = page(tabId)
  if (p.attached) return p
  try {
    await chrome.debugger.attach({ tabId }, '1.3')
  } catch (e) {
    if (!/already attached/i.test(String(e.message))) {
      throw fail('debugger_busy', 'Another tool is already debugging this tab, so it cannot be driven. ' + e.message)
    }
  }
  p.attached = true
  for (const domain of ['Page', 'Runtime', 'Network', 'Log', 'DOM']) {
    try {
      await cdp(tabId, domain + '.enable')
    } catch {
      /* a domain that will not enable is one fewer thing to read, not a failure */
    }
  }
  return p
}

/** A tab ready to be driven: owned, attached, and not stuck behind a dialog. */
async function ready(tabId, { allowDialog = false } = {}) {
  const tab = await ownedTab(tabId)
  const p = await attach(tabId)
  if (p.dialog && !allowDialog) {
    throw fail('dialog', `A dialog is open: “${p.dialog.message}”. Answer it with explore_dialog before doing anything else.`)
  }
  return { tab, p }
}

function onDebuggerEvent(src, method, params) {
    if (src.tabId == null) return
    const p = pages.get(src.tabId)
    if (!p) return
    if (method === 'Runtime.consoleAPICalled') {
      const text = (params.args || []).map((a) => (a.value !== undefined ? (typeof a.value === 'string' ? a.value : JSON.stringify(a.value)) : a.description || a.type)).join(' ')
      push(p.console, { level: params.type === 'warning' ? 'warn' : params.type, text })
    } else if (method === 'Runtime.exceptionThrown') {
      const d = params.exceptionDetails || {}
      push(p.console, { level: 'exception', text: (d.exception && d.exception.description) || d.text || 'uncaught exception' })
    } else if (method === 'Log.entryAdded') {
      push(p.console, { level: params.entry.level, text: params.entry.text + (params.entry.url ? ' (' + params.entry.url + ')' : '') })
    } else if (method === 'Network.requestWillBeSent') {
      push(p.network, { id: params.requestId, method: params.request.method, url: params.request.url, status: null, failed: null })
    } else if (method === 'Network.responseReceived') {
      const e = p.network.find((x) => x.id === params.requestId)
      if (e) e.status = params.response.status
    } else if (method === 'Network.loadingFailed') {
      const e = p.network.find((x) => x.id === params.requestId)
      if (e) e.failed = params.errorText || 'failed'
    } else if (method === 'Page.javascriptDialogOpening') {
      p.dialog = { message: params.message, type: params.type }
    } else if (method === 'Page.javascriptDialogClosed') {
      p.dialog = null
    } else if (method === 'Page.frameNavigated' && !params.frame.parentId) {
      p.refs = new Map()
      p.nextRef = 1
    }
}

export function registerExploreListeners(send) {
  chrome.tabs.onRemoved.addListener(async (tabId) => {
    pages.delete(tabId)
    if (await disown(tabId)) send({ t: MSG.EXPLORE_TAB, tabId, gone: true })
  })
  chrome.tabs.onUpdated.addListener(async (tabId, info, tab) => {
    if (!(info.url || info.title || info.status === 'complete')) return
    const o = await owned()
    if (o[tabId]) send({ t: MSG.EXPLORE_TAB, tabId, url: tab.url, title: tab.title })
  })
  chrome.storage.onChanged.addListener(async (changes, area) => {
    if (area === 'local' && SETTING in changes) send({ t: MSG.EXPLORE_STATE, enabled: await exploreAllowed() })
  })
}

export async function exploreSummary() {
  const o = await owned()
  return { allowed: await exploreAllowed(), tabs: Object.keys(o).length }
}

export async function closeAllExplored(send) {
  const o = await owned()
  for (const id of Object.keys(o)) {
    const tabId = Number(id)
    try {
      await chrome.tabs.remove(tabId)
    } catch {
      /* already gone */
    }
    await disown(tabId)
    send({ t: MSG.EXPLORE_TAB, tabId, gone: true })
  }
}

/* ------------------------------------------------------------- commands */

export async function handleExplore(msg, send) {
  const { id, op, args } = msg
  try {
    if (!(await exploreAllowed())) {
      throw fail('not_allowed', 'Exploring is off in this browser. Open the Atelier popup and choose Allow exploring.')
    }
    const fn = OPS[op]
    if (!fn) throw fail('unknown_op', 'This extension does not know ' + op + ' — update it from the dashboard.')
    const data = await fn(args || {})
    send({ t: MSG.EXPLORE_RESULT, id, ok: true, data })
  } catch (e) {
    send({ t: MSG.EXPLORE_RESULT, id, ok: false, error: String((e && e.message) || e), code: (e && e.code) || 'failed' })
  }
}

const info = (tab) => ({ url: tab.url || '', title: tab.title || '' })

/** Resolves once a navigation has finished, or after the time, saying which. */
function navigated(tabId, start, timeoutMs = 30000) {
  return new Promise((resolve) => {
    let sawLoading = false
    const done = (loading) => {
      clearTimeout(timer)
      clearTimeout(settle)
      chrome.tabs.onUpdated.removeListener(listener)
      resolve(loading)
    }
    const listener = (id, change) => {
      if (id !== tabId) return
      if (change.status === 'loading') sawLoading = true
      if (change.status === 'complete' && sawLoading) done(false)
    }
    chrome.tabs.onUpdated.addListener(listener)
    const timer = setTimeout(() => done(true), timeoutMs)
    // A navigation that never goes through "loading" (a hash change, the same
    // address) is finished already; do not wait out the clock for it.
    const settle = setTimeout(async () => {
      if (!sawLoading) {
        const t = await chrome.tabs.get(tabId).catch(() => null)
        if (t && t.status === 'complete') done(false)
      }
    }, 2500)
    start().catch(() => done(false))
  })
}

async function putInGroup(tabId, group) {
  let groupId = group.groupId
  if (groupId != null) {
    try {
      await chrome.tabGroups.get(groupId)
    } catch {
      groupId = null
    }
  }
  const made = await chrome.tabs.group(groupId != null ? { tabIds: [tabId], groupId } : { tabIds: [tabId] })
  if (groupId == null) await chrome.tabGroups.update(made, { title: group.name, color: group.color })
  return made
}

const OPS = {
  /* ------------------------------------------------------------- tabs */
  async 'tab.open'({ url, focus, group }) {
    const win = await chrome.windows.getLastFocused({ windowTypes: ['normal'] }).catch(() => null)
    // Opened blank and navigated once attached, so nothing the page logs or
    // requests while it loads is missed.
    const tab = await chrome.tabs.create({ url: 'about:blank', active: !!focus, ...(win ? { windowId: win.id } : {}) })
    await own(tab.id)
    let groupId = null
    if (group) groupId = await putInGroup(tab.id, group)
    const p = await attach(tab.id)
    if (url !== 'about:blank') {
      const stillLoading = await navigated(tab.id, () => cdp(tab.id, 'Page.navigate', { url }))
      p.loading = stillLoading
    }
    const now = await chrome.tabs.get(tab.id)
    return { tabId: tab.id, groupId, ...info(now) }
  },

  async 'tab.navigate'({ tabId, url, action, focus }) {
    await ready(tabId)
    if (focus) await chrome.tabs.update(tabId, { active: true })
    const start =
      url ? () => cdp(tabId, 'Page.navigate', { url })
      : action === 'back' ? () => chrome.tabs.goBack(tabId)
      : action === 'forward' ? () => chrome.tabs.goForward(tabId)
      : () => chrome.tabs.reload(tabId)
    const stillLoading = await navigated(tabId, start)
    const now = await chrome.tabs.get(tabId)
    return { tabId, loading: stillLoading, tab: info(now), ...info(now) }
  },

  async 'tab.focus'({ tabId }) {
    const tab = await ownedTab(tabId)
    await chrome.tabs.update(tabId, { active: true })
    await chrome.windows.update(tab.windowId, { focused: true })
    return {}
  },

  async 'tab.close'({ tabId }) {
    await ownedTab(tabId)
    try {
      await chrome.debugger.detach({ tabId })
    } catch {
      /* not attached */
    }
    await chrome.tabs.remove(tabId)
    await disown(tabId)
    return {}
  },

  async 'tab.move'({ tabId, group }) {
    await ownedTab(tabId)
    if (!group) {
      await chrome.tabs.ungroup(tabId)
      return { groupId: null }
    }
    return { groupId: await putInGroup(tabId, group) }
  },

  async 'group.update'({ groupId, title, color, collapsed }) {
    try {
      await chrome.tabGroups.update(groupId, { title, color, collapsed: !!collapsed })
    } catch {
      throw fail('group_gone', 'That group is no longer in the browser.')
    }
    return {}
  },

  /* ------------------------------------------------------------ reading */
  async 'page.read'({ tabId, filter, ref }) {
    const { tab, p } = await ready(tabId)
    const tree = await axTree(tabId, p, { filter: filter || 'interactive', ref })
    return { tab: info(tab), tree }
  },

  async 'page.text'({ tabId }) {
    const { tab } = await ready(tabId)
    const r = await evaluate(tabId, 'document.body ? document.body.innerText : ""')
    return { tab: info(tab), text: String(r.value || '') }
  },

  async 'page.find'({ tabId, query, role, limit }) {
    const { p } = await ready(tabId)
    const nodes = await axNodes(tabId)
    const q = String(query || '').toLowerCase()
    const matches = []
    for (const n of nodes) {
      if (n.ignored || n.backendDOMNodeId == null) continue
      const r = roleOf(n)
      if (role && r !== role.toLowerCase()) continue
      const name = nameOf(n)
      const hay = (name + ' ' + valueOf(n) + ' ' + r).toLowerCase()
      if (q && !hay.includes(q)) continue
      if (!INTERACTIVE.has(r) && !HEADING.has(r) && !(q && name)) continue
      matches.push({ ref: refFor(p, n), role: r, name })
      if (matches.length >= (limit || 20)) break
    }
    return { matches }
  },

  /**
   * How a workflow step could find this element again, in Atelier's own terms.
   *
   * A workflow never stores where something is on the screen; it stores ways of
   * naming it, tried best first, and replay reports which one it used. So an agent
   * that has found an element by exploring should not guess those names: it asks
   * for them here and gets each one checked against the live page — how many
   * elements it matches, and whether the first of them (what replay picks) is this
   * one. A candidate that matches exactly one element is the resilient kind.
   *
   * The strategies and scores are the recorder's (content/recorder.js selectorsFor)
   * and the matching is replay's (content/replay.js resolveOne). They are written
   * out again in SELECTORS_FN because content scripts cannot be imported; change
   * one, change the others.
   */
  async 'page.selectors'({ tabId, ref }) {
    const { p } = await ready(tabId)
    const out = await callOn(tabId, nodeOf(p, ref), SELECTORS_FN, [])
    return { ref, ...out }
  },

  async 'page.console'({ tabId, pattern, errors_only, limit, clear }) {
    const { p } = await ready(tabId, { allowDialog: true })
    let list = p.console
    if (errors_only) list = list.filter((e) => e.level === 'error' || e.level === 'exception')
    if (pattern) {
      const re = regex(pattern)
      list = list.filter((e) => re.test(e.text))
    }
    const entries = list.slice(-(limit || 100))
    if (clear) p.console = []
    return { entries }
  },

  async 'page.network'({ tabId, url_pattern, limit, clear }) {
    const { p } = await ready(tabId, { allowDialog: true })
    let list = p.network
    if (url_pattern) {
      const re = regex(url_pattern)
      list = list.filter((e) => re.test(e.url))
    }
    const entries = list.slice(-(limit || 100)).map(({ method, url, status, failed }) => ({ method, url, status, failed }))
    if (clear) p.network = []
    return { entries }
  },

  async 'page.screenshot'({ tabId, full_page, ref, format }) {
    const { tab, p } = await ready(tabId)
    const type = format === 'jpeg' ? 'jpeg' : 'png'
    const params = { format: type, ...(type === 'jpeg' ? { quality: 80 } : {}), fromSurface: true }
    if (ref) {
      const box = await boxOf(tabId, p, ref)
      const s = await evaluate(tabId, '({x: window.scrollX, y: window.scrollY})')
      params.clip = { x: box.x + s.value.x, y: box.y + s.value.y, width: Math.max(1, box.w), height: Math.max(1, box.h), scale: 1 }
      params.captureBeyondViewport = true
    } else if (full_page) {
      const m = await cdp(tabId, 'Page.getLayoutMetrics')
      const size = m.cssContentSize || m.contentSize
      params.clip = { x: 0, y: 0, width: Math.ceil(size.width), height: Math.min(Math.ceil(size.height), 16000), scale: 1 }
      params.captureBeyondViewport = true
    }
    const shot = async () => (await withTimeout(cdp(tabId, 'Page.captureScreenshot', params), 5000)).data
    let data
    try {
      data = await shot()
    } catch {
      // A tab in the background may not be painting. Showing it is the only way
      // to get a picture, so do that once rather than hang.
      await chrome.tabs.update(tabId, { active: true })
      await sleep(300)
      data = await shot()
    }
    return { tab: info(tab), mime: 'image/' + type, base64: data }
  },

  async 'page.eval'({ tabId, expression }) {
    await ready(tabId)
    const r = await evaluate(tabId, String(expression || ''), { raw: true })
    return r
  },

  /* ------------------------------------------------------------- acting */
  async 'page.click'({ tabId, ref, x, y, button, clicks, modifiers }) {
    const { p } = await ready(tabId)
    const at = await pointFor(tabId, p, { ref, x, y })
    const btn = button || 'left'
    const mods = modBits(modifiers)
    await mouse(tabId, 'mouseMoved', at, { modifiers: mods })
    for (let i = 1; i <= (clicks || 1); i++) {
      await mouse(tabId, 'mousePressed', at, { button: btn, clickCount: i, modifiers: mods })
      await mouse(tabId, 'mouseReleased', at, { button: btn, clickCount: i, modifiers: mods })
    }
    await sleep(150)
    return { target: at.label, dialog: p.dialog ? p.dialog.message : null }
  },

  async 'page.hover'({ tabId, ref, x, y }) {
    const { p } = await ready(tabId)
    const at = await pointFor(tabId, p, { ref, x, y })
    await mouse(tabId, 'mouseMoved', at, {})
    return { target: at.label }
  },

  async 'page.type'({ tabId, text, ref, clear }) {
    const { p } = await ready(tabId)
    let label = ''
    if (ref) {
      const node = nodeOf(p, ref)
      label = describe(ref, node)
      await focusNode(tabId, node)
    }
    if (clear) await cdp(tabId, 'Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, commands: ['selectAll'] })
    if (text) await cdp(tabId, 'Input.insertText', { text: String(text) })
    else if (clear) await pressKey(tabId, 'Backspace')
    return { target: label }
  },

  async 'page.key'({ tabId, keys, ref }) {
    const { p } = await ready(tabId)
    if (ref) await focusNode(tabId, nodeOf(p, ref))
    for (const combo of String(keys || '').split(/\s+/).filter(Boolean)) await pressKey(tabId, combo)
    return {}
  },

  async 'page.fill'({ tabId, ref, value }) {
    const { p } = await ready(tabId)
    const node = nodeOf(p, ref)
    const out = await callOn(tabId, node, `function (value) {
      const el = this, tag = el.tagName, fire = (t) => el.dispatchEvent(new Event(t, { bubbles: true }))
      if (tag === 'SELECT') {
        const want = String(value).trim().toLowerCase(), opts = [...el.options]
        const o = opts.find((o) => o.value === String(value)) || opts.find((o) => o.text.trim().toLowerCase() === want) ||
                  opts.find((o) => o.text.toLowerCase().includes(want))
        if (!o) throw new Error('no option "' + value + '" — it has: ' + opts.map((o) => o.text.trim()).join(', '))
        el.value = o.value; fire('input'); fire('change'); return 'option ' + o.text.trim()
      }
      if (el.type === 'checkbox' || el.type === 'radio') {
        const want = value === true || value === 'true'
        if (el.checked !== want) el.click()
        return want ? 'checked' : 'unchecked'
      }
      if (el.isContentEditable) { el.focus(); document.execCommand('selectAll'); document.execCommand('insertText', false, String(value)); return 'text' }
      if (tag !== 'INPUT' && tag !== 'TEXTAREA') throw new Error('this is not a form field')
      const set = Object.getOwnPropertyDescriptor(tag === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, 'value').set
      set.call(el, String(value)); fire('input'); fire('change'); return 'text'
    }`, [{ value }])
    return { target: describe(ref, node), result: out }
  },

  async 'page.scroll'({ tabId, direction, amount, ref }) {
    const { p } = await ready(tabId)
    if (ref) {
      await scrollTo(tabId, nodeOf(p, ref))
    } else {
      const v = (await evaluate(tabId, '({w: innerWidth, h: innerHeight})')).value
      // Scrolled by the page itself: a wheel event is only acknowledged by a tab
      // that is being painted, and the agent's tabs are in the background.
      const d = direction || 'down', n = amount || Math.round((d === 'up' || d === 'down' ? v.h : v.w) * 0.8)
      const dx = d === 'left' ? -n : d === 'right' ? n : 0, dy = d === 'up' ? -n : d === 'down' ? n : 0
      // Many apps scroll an inner container and leave the window still. If the
      // window did not move, the biggest scrollable area on the page is scrolled.
      await evaluate(tabId, `(() => {
        const was = [scrollX, scrollY]
        window.scrollBy({ left: ${dx}, top: ${dy}, behavior: 'instant' })
        if (scrollX !== was[0] || scrollY !== was[1]) return
        let best = null, size = 0
        for (const el of document.querySelectorAll('*')) {
          const s = getComputedStyle(el)
          const can = (${dy} !== 0 && el.scrollHeight > el.clientHeight + 4 && /(auto|scroll)/.test(s.overflowY)) ||
                      (${dx} !== 0 && el.scrollWidth > el.clientWidth + 4 && /(auto|scroll)/.test(s.overflowX))
          const area = el.clientWidth * el.clientHeight
          if (can && area > size) { best = el; size = area }
        }
        if (best) best.scrollBy({ left: ${dx}, top: ${dy}, behavior: 'instant' })
      })()`)
      await sleep(100)
    }
    const s = (await evaluate(tabId, '({x: Math.round(scrollX), y: Math.round(scrollY), width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight})')).value
    return s
  },

  async 'page.drag'({ tabId, from, to }) {
    const { p } = await ready(tabId)
    const a = await pointFor(tabId, p, typeof from === 'string' ? { ref: from } : from)
    const b = await pointFor(tabId, p, typeof to === 'string' ? { ref: to } : to)
    await mouse(tabId, 'mouseMoved', a, {})
    await mouse(tabId, 'mousePressed', a, { button: 'left', clickCount: 1 })
    for (let i = 1; i <= 8; i++) {
      await mouse(tabId, 'mouseMoved', { x: a.x + ((b.x - a.x) * i) / 8, y: a.y + ((b.y - a.y) * i) / 8 }, { button: 'left', buttons: 1 })
    }
    await mouse(tabId, 'mouseReleased', b, { button: 'left', clickCount: 1 })
    return {}
  },

  async 'page.upload'({ tabId, ref, file }) {
    const { p } = await ready(tabId)
    const node = nodeOf(p, ref)
    await callOn(tabId, node, `function (f) {
      if (this.tagName !== 'INPUT' || this.type !== 'file') throw new Error('this is not a file input')
      const bin = atob(f.base64), bytes = new Uint8Array(bin.length)
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
      const dt = new DataTransfer()
      dt.items.add(new File([bytes], f.name, { type: f.mime }))
      this.files = dt.files
      this.dispatchEvent(new Event('input', { bubbles: true }))
      this.dispatchEvent(new Event('change', { bubbles: true }))
    }`, [file])
    return { name: file.name }
  },

  async 'page.wait'({ tabId, ms, text, gone_text, timeout }) {
    await ready(tabId, { allowDialog: true })
    const started = Date.now()
    if (ms && !text && !gone_text) {
      await sleep(Math.min(ms, 120000))
      return { ok: true, waited: Date.now() - started }
    }
    const limit = timeout || 30000
    while (Date.now() - started < limit) {
      const here = (await evaluate(tabId, 'document.body ? document.body.innerText : ""')).value || ''
      if (text && here.includes(text)) return { ok: true, waited: Date.now() - started }
      if (gone_text && !here.includes(gone_text)) return { ok: true, waited: Date.now() - started }
      await sleep(250)
    }
    return { ok: false, waited: Date.now() - started, why: text ? `“${text}” did not appear` : `“${gone_text}” did not go away` }
  },

  async 'page.resize'({ tabId, width, height }) {
    const tab = await ownedTab(tabId)
    const w = await chrome.windows.update(tab.windowId, { width, height, state: 'normal' })
    return { width: w.width, height: w.height }
  },

  async 'page.dialog'({ tabId, accept, text }) {
    const { p } = await ready(tabId, { allowDialog: true })
    if (!p.dialog) throw fail('no_dialog', 'There is no dialog open on that tab.')
    await cdp(tabId, 'Page.handleJavaScriptDialog', { accept: accept !== false, ...(text !== undefined ? { promptText: text } : {}) })
    p.dialog = null
    return {}
  },
}

/* ------------------------------------------------------------- helpers */

function withTimeout(promise, ms, what = 'the page did not respond') {
  let timer
  return Promise.race([
    promise,
    new Promise((_, rej) => { timer = setTimeout(() => rej(fail('timeout', what)), ms) }),
  ]).finally(() => clearTimeout(timer))
}

function regex(source) {
  try {
    return new RegExp(source, 'i')
  } catch {
    throw fail('bad_pattern', `“${source}” is not a valid regular expression`)
  }
}

async function evaluate(tabId, expression, { raw } = {}) {
  const r = await cdp(tabId, 'Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true })
  if (r.exceptionDetails) {
    const d = r.exceptionDetails
    const message = (d.exception && (d.exception.description || d.exception.value)) || d.text
    if (raw) return { error: String(message) }
    throw fail('eval_failed', String(message))
  }
  const v = r.result
  return { value: v.value !== undefined ? v.value : v.type === 'undefined' ? null : v.description }
}

/**
 * Runs in the page, with `this` as the element. Sent as source (see 'page.selectors'),
 * so it must stand alone: nothing here may refer to anything outside it.
 */
const SELECTORS_FN = function () {
  const el = this
  const esc = (s) => (window.CSS && CSS.escape ? CSS.escape(s) : String(s).replace(/["\\]/g, '\\$&'))
  const generated = (s) => /^[a-z]*[-_]?[0-9a-f]{6,}$/i.test(s) || /^(css|sc|jsx|emotion)-/.test(s) || /\d{4,}/.test(s)
  const editable = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el.isContentEditable === true
  const implicitRole = () => {
    if (el.tagName === 'BUTTON') return 'button'
    if (el.tagName === 'A' && el.href) return 'link'
    if (el.tagName === 'TEXTAREA') return 'textbox'
    if (el.tagName === 'SELECT') return 'combobox'
    if (el.tagName === 'INPUT') {
      const t = (el.type || 'text').toLowerCase()
      if (['button', 'submit', 'reset'].includes(t)) return 'button'
      if (t === 'checkbox') return 'checkbox'
      if (t === 'radio') return 'radio'
      return 'textbox'
    }
    return null
  }
  const cssPath = () => {
    const parts = []
    let node = el
    while (node && node.nodeType === 1 && parts.length < 5) {
      let part = node.tagName.toLowerCase()
      const parent = node.parentElement
      if (parent) {
        const same = [...parent.children].filter((c) => c.tagName === node.tagName)
        if (same.length > 1) part += ':nth-of-type(' + (same.indexOf(node) + 1) + ')'
      }
      parts.unshift(part)
      if (node.id && !generated(node.id)) {
        parts.unshift('#' + esc(node.id))
        break
      }
      node = parent
    }
    return parts.join(' > ')
  }
  const xPath = () => {
    const parts = []
    let node = el
    while (node && node.nodeType === 1 && node !== document.body) {
      const parent = node.parentElement
      const same = parent ? [...parent.children].filter((c) => c.tagName === node.tagName) : [node]
      parts.unshift(node.tagName.toLowerCase() + '[' + (same.indexOf(node) + 1) + ']')
      node = parent
    }
    return '/html/body/' + parts.join('/')
  }

  const list = []
  const push = (strategy, value, score) => value && list.push({ strategy, value, score })
  for (const attr of ['data-testid', 'data-test-id', 'data-test', 'data-cy', 'data-qa']) {
    const v = el.getAttribute(attr)
    push('testid', v && '[' + attr + '="' + esc(v) + '"]', 98)
  }
  if (el.id && !generated(el.id)) push('id', '#' + esc(el.id), 92)
  const aria = el.getAttribute('aria-label')
  push('aria', aria && '[aria-label="' + esc(aria) + '"]', 88)
  const role = el.getAttribute('role') || implicitRole()
  const name = (aria || (editable ? '' : el.textContent) || '').trim().slice(0, 60)
  if (role && name) push('role', role + ':' + name, 84)
  if (el.name) push('name', '[name="' + esc(el.name) + '"]', 80)
  const ph = el.getAttribute('placeholder')
  push('placeholder', ph && '[placeholder="' + esc(ph) + '"]', 76)
  if (name && ['BUTTON', 'A', 'LABEL'].includes(el.tagName)) push('text', name, 60)
  push('css', cssPath(), 40)
  push('xpath', xPath(), 30)

  const matching = (c) => {
    try {
      switch (c.strategy) {
        case 'role': {
          const i = c.value.indexOf(':')
          const r = c.value.slice(0, i)
          const want = c.value.slice(i + 1).trim().toLowerCase()
          return [...document.querySelectorAll('[role="' + r + '"], ' + r)].filter(
            (n) => (n.getAttribute('aria-label') || n.textContent || n.value || '').trim().toLowerCase() === want,
          )
        }
        case 'text': {
          const want = c.value.trim().toLowerCase()
          return [...document.querySelectorAll('button, a, [role="button"], label, span, div')].filter(
            (n) => (n.textContent || '').trim().toLowerCase() === want,
          )
        }
        case 'xpath': {
          const snap = document.evaluate(c.value, document, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null)
          const nodes = []
          for (let i = 0; i < snap.snapshotLength; i++) nodes.push(snap.snapshotItem(i))
          return nodes
        }
        default:
          return [...document.querySelectorAll(c.value)]
      }
    } catch (e) {
      return []
    }
  }
  const candidates = list.map((c) => {
    const found = matching(c)
    return { strategy: c.strategy, value: c.value, score: c.score, matches: found.length, first: found[0] === el }
  })
  const line = (el.innerText || el.textContent || '').split('\n').map((t) => t.trim()).find(Boolean) || ''
  return { target: (aria || line || el.tagName.toLowerCase()).replace(/\s+/g, ' ').slice(0, 60), candidates }
}.toString()

/* ------------------------------------------------- the accessibility tree */

const INTERACTIVE = new Set([
  'button', 'link', 'textbox', 'searchbox', 'combobox', 'checkbox', 'radio', 'switch', 'slider', 'spinbutton',
  'menuitem', 'menuitemcheckbox', 'menuitemradio', 'tab', 'option', 'listbox', 'treeitem', 'popupbutton',
  'disclosuretriangle', 'colorwell',
])
const HEADING = new Set(['heading'])
const QUIET = new Set(['generic', 'none', 'presentation', 'ignored', 'inlinetextbox', 'linebreak'])

const roleOf = (n) => String((n.role && n.role.value) || '').toLowerCase()
const nameOf = (n) => String((n.name && n.name.value) || '').replace(/\s+/g, ' ').trim()
const valueOf = (n) => (n.value && n.value.value !== undefined ? String(n.value.value) : '')
const propOf = (n, name) => {
  const p = (n.properties || []).find((x) => x.name === name)
  return p ? p.value.value : undefined
}

async function axNodes(tabId) {
  const { nodes } = await cdp(tabId, 'Accessibility.getFullAXTree')
  return nodes
}

function refFor(p, n) {
  for (const [ref, node] of p.refs) if (node.id === n.backendDOMNodeId) return ref
  const ref = 'e' + p.nextRef++
  p.refs.set(ref, { id: n.backendDOMNodeId, role: roleOf(n), name: nameOf(n) })
  return ref
}

async function axTree(tabId, p, { filter, ref }) {
  const nodes = await axNodes(tabId)
  const byId = new Map(nodes.map((n) => [n.nodeId, n]))
  // A read of the whole page starts the refs over. A read of one part keeps every
  // ref already handed out: renumbering them would break the ones the agent is
  // still holding for the rest of the page.
  const before = ref ? nodeOf(p, ref) : null
  if (!ref) {
    p.refs = new Map()
    p.nextRef = 1
  }
  let roots = nodes.filter((n) => !n.parentId)
  if (ref) {
    const want = before
    const hit = nodes.find((n) => n.backendDOMNodeId === want.id)
    if (!hit) throw fail('stale_ref', `${ref} is no longer on the page — read the page again.`)
    roots = [hit]
  }
  const lines = []
  const all = filter === 'all'
  const walk = (n, depth) => {
    if (lines.length > 6000) return
    const role = roleOf(n)
    const interactive = INTERACTIVE.has(role)
    const show = !n.ignored && !QUIET.has(role) && (interactive || HEADING.has(role) || all)
    let child = depth
    if (show) {
      const name = nameOf(n)
      if (role === 'statictext') {
        if (name) lines.push('  '.repeat(depth) + `“${name}”`)
      } else {
        let line = '  '.repeat(depth) + role + (name ? ` “${name}”` : '')
        const value = valueOf(n)
        if (value && value !== name) line += ` = “${value}”`
        for (const flag of ['checked', 'selected', 'expanded', 'disabled', 'required', 'invalid', 'readonly']) {
          const v = propOf(n, flag)
          if (v === true || v === 'true' || v === 'mixed') line += ` [${flag}${v === 'mixed' ? ': mixed' : ''}]`
        }
        const url = propOf(n, 'url')
        if (role === 'link' && url) line += ` → ${url}`
        if (n.backendDOMNodeId != null && role !== 'rootwebarea' && role !== 'webarea') line += `  [${refFor(p, n)}]`
        lines.push(line)
      }
      child = depth + 1
    }
    for (const id of n.childIds || []) {
      const c = byId.get(id)
      if (c) walk(c, child)
    }
  }
  for (const r of roots) walk(r, 0)
  return lines.join('\n') || '(nothing on this page that can be acted on — try filter "all", or explore_text)'
}

/** A ref's node, or the error that says to read again. */
function nodeOf(p, ref) {
  const node = p.refs.get(String(ref))
  if (!node) {
    throw fail('stale_ref', `${ref} is not a ref on this tab right now. Refs belong to the latest explore_read or explore_find — read the page again.`)
  }
  return node
}
const describe = (ref, node) => `${node.role}${node.name ? ` “${node.name}”` : ''} (${ref})`

async function boxOf(tabId, p, ref) {
  const node = nodeOf(p, ref)
  const c = await centreOf(tabId, node, ref)
  return { x: c.left, y: c.top, w: c.right - c.left, h: c.bottom - c.top }
}

async function scrollTo(tabId, node) {
  try {
    await cdp(tabId, 'DOM.scrollIntoViewIfNeeded', { backendNodeId: node.id })
  } catch {
    throw fail('stale_ref', 'That element is no longer on the page — read it again.')
  }
}

async function centreOf(tabId, node, ref) {
  await scrollTo(tabId, node)
  let quads
  try {
    quads = (await cdp(tabId, 'DOM.getContentQuads', { backendNodeId: node.id })).quads
  } catch {
    throw fail('stale_ref', `${ref || 'that element'} is no longer on the page, or is not showing — read the page again.`)
  }
  if (!quads || !quads.length) throw fail('not_visible', `${describe(ref || '?', node)} has no size on the page, so it cannot be reached.`)
  const q = quads[0]
  const xs = [q[0], q[2], q[4], q[6]], ys = [q[1], q[3], q[5], q[7]]
  const left = Math.min(...xs), right = Math.max(...xs), top = Math.min(...ys), bottom = Math.max(...ys)
  return { left, right, top, bottom, x: (left + right) / 2, y: (top + bottom) / 2 }
}

async function pointFor(tabId, p, { ref, x, y }) {
  if (ref) {
    const node = nodeOf(p, ref)
    const c = await centreOf(tabId, node, ref)
    return { x: c.x, y: c.y, label: describe(ref, node) }
  }
  if (typeof x === 'number' && typeof y === 'number') return { x, y, label: `the point ${Math.round(x)},${Math.round(y)}` }
  throw fail('bad_args', 'give a ref, or both x and y')
}

async function focusNode(tabId, node) {
  await scrollTo(tabId, node)
  try {
    await cdp(tabId, 'DOM.focus', { backendNodeId: node.id })
  } catch {
    throw fail('stale_ref', 'That element is no longer on the page — read it again.')
  }
}

async function callOn(tabId, node, functionDeclaration, args) {
  let objectId
  try {
    objectId = (await cdp(tabId, 'DOM.resolveNode', { backendNodeId: node.id })).object.objectId
  } catch {
    throw fail('stale_ref', 'That element is no longer on the page — read the page again.')
  }
  const r = await cdp(tabId, 'Runtime.callFunctionOn', {
    objectId, functionDeclaration, arguments: args, returnByValue: true, awaitPromise: true, userGesture: true,
  })
  if (r.exceptionDetails) {
    const d = r.exceptionDetails
    throw fail('page_error', String((d.exception && (d.exception.description || d.exception.value)) || d.text).replace(/^Error: /, '').split('\n')[0])
  }
  return r.result.value
}

/* ---------------------------------------------------------------- input */

const modBits = (m) => (m || []).reduce((n, k) => n | ({ alt: 1, ctrl: 2, meta: 4, shift: 8 }[k] || 0), 0)

function mouse(tabId, type, at, extra) {
  return cdp(tabId, 'Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'none', ...extra })
}

const NAMED = {
  enter: { key: 'Enter', code: 'Enter', vk: 13, text: '\r' },
  tab: { key: 'Tab', code: 'Tab', vk: 9 },
  escape: { key: 'Escape', code: 'Escape', vk: 27 },
  esc: { key: 'Escape', code: 'Escape', vk: 27 },
  backspace: { key: 'Backspace', code: 'Backspace', vk: 8 },
  delete: { key: 'Delete', code: 'Delete', vk: 46 },
  space: { key: ' ', code: 'Space', vk: 32, text: ' ' },
  arrowup: { key: 'ArrowUp', code: 'ArrowUp', vk: 38 },
  arrowdown: { key: 'ArrowDown', code: 'ArrowDown', vk: 40 },
  arrowleft: { key: 'ArrowLeft', code: 'ArrowLeft', vk: 37 },
  arrowright: { key: 'ArrowRight', code: 'ArrowRight', vk: 39 },
  home: { key: 'Home', code: 'Home', vk: 36 },
  end: { key: 'End', code: 'End', vk: 35 },
  pageup: { key: 'PageUp', code: 'PageUp', vk: 33 },
  pagedown: { key: 'PageDown', code: 'PageDown', vk: 34 },
}
const EDIT = { a: 'selectAll', c: 'copy', x: 'cut', v: 'paste', z: 'undo' }

async function pressKey(tabId, combo) {
  const parts = combo.split('+')
  const last = parts.pop()
  const mods = modBits(parts.map((m) => m.toLowerCase().replace('cmd', 'meta').replace('control', 'ctrl')))
  const named = NAMED[last.toLowerCase()]
  let def
  if (named) def = named
  else if (last.length === 1) {
    const up = last.toUpperCase()
    def = {
      key: last, vk: up.charCodeAt(0), text: last,
      code: /[A-Z]/.test(up) ? 'Key' + up : /[0-9]/.test(up) ? 'Digit' + up : '',
    }
  } else throw fail('bad_key', `“${last}” is not a key this knows — try Enter, Tab, Escape, ArrowDown or a single character`)
  const typing = def.text && !(mods & (1 | 2 | 4))
  const command = mods & (2 | 4) && last.length === 1 ? EDIT[last.toLowerCase()] : undefined
  const base = { key: def.key, code: def.code, windowsVirtualKeyCode: def.vk, nativeVirtualKeyCode: def.vk, modifiers: mods }
  await cdp(tabId, 'Input.dispatchKeyEvent', { ...base, type: typing ? 'keyDown' : 'rawKeyDown', ...(typing ? { text: def.text } : {}), ...(command ? { commands: [command] } : {}) })
  await cdp(tabId, 'Input.dispatchKeyEvent', { ...base, type: 'keyUp' })
}
