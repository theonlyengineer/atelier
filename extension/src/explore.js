/**
 * Exploring: the browser half of an agent opening pages, reading them and acting
 * on them, which is what the daemon asks for with `explore.cmd`.
 *
 * Nothing here limits what the agent may do; what it should and should not do is
 * decided by the agent and its model. What is kept is only what makes it work:
 *
 *   • A switch the person has. Exploring is on by default and "Web exploring" in the
 *     popup's Settings turns it off; nothing in this file acts on a page while it is off.
 *     The browser shows its own "debugging this browser" bar whenever a tab is
 *     attached, which is the browser being honest and stays.
 *   • Any tab can be driven, whoever opened it. A tab the agent opened is closed
 *     when the agent closes it; one it took up (`tab.attach`) is let go, and left
 *     open, unless it says to shut it.
 *   • The agent works in front of the person: the tab is brought forward when it
 *     acts, and a cursor travels to every click, hover, drag and field so the
 *     person can follow. `focus: false` on open keeps a tab out of sight.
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
  return got[SETTING] !== false
}

export async function setExplore(on) {
  await chrome.storage.local.set({ [SETTING]: on === true })
}

/* --------------------------------------------------------- what is owned */

async function owned() {
  const got = await chrome.storage.session.get(OWNED)
  return got[OWNED] || {}
}
// The record is one object read and written whole, and opening a tab, a popup
// arriving and a click in the popup can all happen at once: changes are queued so
// none overwrites another.
let chain = Promise.resolve()
function mutate(fn) {
  const run = chain.then(async () => {
    const o = await owned()
    const result = fn(o)
    await chrome.storage.session.set({ [OWNED]: o })
    return result
  })
  chain = run.catch(() => {})
  return run
}
/** kind: true for a tab opened here, 'popup' for one an owned tab opened, 'adopted'
 *  for one the person handed over. An adopted tab is theirs: it is released, never closed. */
// A page the agent takes over is not one for a person to be filing tickets from: its button
// would be in the agent's screenshots and under its pointer.
const own = (tabId, kind = true) => mutate((o) => { o[tabId] = kind }).then((r) => {
  chrome.tabs.sendMessage(tabId, { t: 'qa.hide' }).catch(() => {})
  return r
})

/** Is this tab one the agent is driving? Read by the QA button, which stays off such tabs. */
export async function isExploreTab(tabId) {
  return !!(await owned())[tabId]
}
const disown = (tabId) => mutate((o) => (tabId in o ? (delete o[tabId], true) : false))

/** The way a command gets a tab: any tab the browser has. */
async function ownedTab(tabId) {
  try {
    return await chrome.tabs.get(tabId)
  } catch {
    await disown(tabId)
    throw fail('tab_gone', 'That tab has been closed.')
  }
}

// Tabs the agent asked to work in out of sight; every other tab it acts on is brought
// forward. Kept in session storage with the rest of what must outlive the worker.
const QUIET_KEY = 'exploreQuiet'
async function isQuiet(tabId) {
  const got = await chrome.storage.session.get(QUIET_KEY)
  return !!(got[QUIET_KEY] || {})[tabId]
}
async function setQuiet(tabId, on) {
  const got = await chrome.storage.session.get(QUIET_KEY)
  const q = got[QUIET_KEY] || {}
  if (on) q[tabId] = true
  else delete q[tabId]
  await chrome.storage.session.set({ [QUIET_KEY]: q })
}

/** The tab in front of its window, which keeps it painting. The window itself is not taken
 *  here: moving the person's keyboard focus on every click would put their typing into
 *  whatever the agent just raised. Only opening a page and explore_focus do that. */
async function bringForward(tab) {
  if (!tab.active) await chrome.tabs.update(tab.id, { active: true }).catch(() => {})
}
async function focusWindow(windowId) {
  await chrome.windows.update(windowId, { focused: true }).catch(() => {})
}

/* ---------------------------------------------------- per-tab page state */

const pages = new Map()

function page(tabId) {
  let p = pages.get(tabId)
  if (!p) {
    p = { attached: false, console: [], network: [], dialog: null, refs: new Map(), nextRef: 1, sessions: new Map(), pending: [] }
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
/** `sessionId` addresses a cross-site frame, which lives in a process of its own
 *  and is driven as a separate target; without it the command goes to the tab. */
const cdp = (tabId, method, params = {}, sessionId) =>
  withTimeout(chrome.debugger.sendCommand(sessionId ? { tabId, sessionId } : { tabId }, method, params), 30000, `${method} did not complete`)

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
      throw fail('debugger_busy', 'This tab cannot be driven: ' + e.message + ' (The browser refuses its own pages, the extensions store and a tab another debugger holds. Everything else can be driven.)')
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
  // Cross-site frames are separate targets. Attaching to them (flat, so they are
  // addressed by session id) is what lets their content be read and acted on.
  try {
    await cdp(tabId, 'Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true })
    await settled(p)
  } catch {
    /* a browser that cannot do this still has every same-site frame */
  }
  return p
}

/** Frames that attached while this was running are ready to be used. */
async function settled(p) {
  await sleep(150)
  while (p.pending.length) await Promise.allSettled(p.pending.splice(0))
}

async function enableChild(tabId, p, sessionId) {
  for (const domain of ['Page', 'Runtime', 'Network', 'Log', 'DOM']) {
    try {
      await cdp(tabId, domain + '.enable', {}, sessionId)
    } catch {
      /* as above */
    }
  }
  // Frames inside the frame.
  try {
    await cdp(tabId, 'Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, sessionId)
  } catch {
    /* no deeper frames */
  }
}

/** A tab ready to be driven: owned, attached, and not stuck behind a dialog. */
async function ready(tabId, { allowDialog = false, show = false } = {}) {
  const tab = await ownedTab(tabId)
  if (show && !(await isQuiet(tabId))) await bringForward(tab)
  const p = await attach(tabId)
  if (p.pending.length) await settled(p)
  if (p.dialog && !allowDialog) {
    throw fail('dialog', `A dialog is open: “${p.dialog.message}”. Answer it with explore_dialog before doing anything else.`)
  }
  return { tab, p }
}

function onDebuggerEvent(src, method, params) {
    if (src.tabId == null) return
    const p = pages.get(src.tabId)
    if (!p) return
    if (method === 'Target.attachedToTarget') {
      const info = params.targetInfo
      if (info.type !== 'iframe') {
        // Workers and the like are not pages to read.
        cdp(src.tabId, 'Target.detachFromTarget', { sessionId: params.sessionId }, src.sessionId).catch(() => {})
        return
      }
      p.sessions.set(params.sessionId, { targetId: info.targetId, url: info.url, parent: src.sessionId || null })
      p.pending.push(enableChild(src.tabId, p, params.sessionId))
      return
    }
    if (method === 'Target.detachedFromTarget') {
      p.sessions.delete(params.sessionId)
      for (const [ref, node] of p.refs) if (node.sessionId === params.sessionId) p.refs.delete(ref)
      return
    }
    if (method === 'Target.targetInfoChanged') {
      for (const s of p.sessions.values()) if (s.targetId === params.targetInfo.targetId) s.url = params.targetInfo.url
      return
    }
    if (method === 'Runtime.consoleAPICalled') {
      const text = (params.args || []).map((a) => (a.value !== undefined ? (typeof a.value === 'string' ? a.value : JSON.stringify(a.value)) : a.description || a.type)).join(' ')
      push(p.console, { level: params.type === 'warning' ? 'warn' : params.type, text })
    } else if (method === 'Runtime.exceptionThrown') {
      const d = params.exceptionDetails || {}
      push(p.console, { level: 'exception', text: (d.exception && d.exception.description) || d.text || 'uncaught exception' })
    } else if (method === 'Log.entryAdded') {
      push(p.console, { level: params.entry.level, text: params.entry.text + (params.entry.url ? ' (' + params.entry.url + ')' : '') })
    } else if (method === 'Network.requestWillBeSent') {
      push(p.network, { id: params.requestId, n: (p.netSeq = (p.netSeq || 0) + 1), sessionId: src.sessionId || null, method: params.request.method, url: params.request.url, status: null, failed: null, mime: null })
    } else if (method === 'Network.responseReceived') {
      const e = p.network.find((x) => x.id === params.requestId)
      if (e) {
        e.status = params.response.status
        e.mime = params.response.mimeType || null
      }
    } else if (method === 'Network.loadingFailed') {
      const e = p.network.find((x) => x.id === params.requestId)
      if (e) e.failed = params.errorText || 'failed'
    } else if (method === 'Page.javascriptDialogOpening') {
      p.dialog = { message: params.message, type: params.type, sessionId: src.sessionId || null }
    } else if (method === 'Page.javascriptDialogClosed') {
      p.dialog = null
    } else if (method === 'Page.frameNavigated' && !src.sessionId && !params.frame.parentId) {
      p.refs = new Map()
      p.nextRef = 1
    }
}

export function registerExploreListeners(send) {
  // A page the agent is on opens another (a link with a new window, window.open).
  // It is the agent's too, decided here from the opener and nowhere else, so the
  // new tab can be read and closed like the first.
  // Not tabs.onCreated: its openerTabId is the tab in front, not the page that
  // opened it, and the agent's tabs are in the background.
  chrome.webNavigation.onCreatedNavigationTarget.addListener(async (d) => {
    if (!(await exploreAllowed())) return
    if (!(await owned())[d.sourceTabId]) return
    await own(d.tabId, 'popup')
    const tab = await chrome.tabs.get(d.tabId).catch(() => null)
    send({ t: MSG.EXPLORE_TAB, tabId: d.tabId, opener: d.sourceTabId, url: d.url || tab?.pendingUrl || '', title: tab?.title || '' })
  })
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

export async function exploreSummary(tabId) {
  const o = await owned()
  return {
    allowed: await exploreAllowed(),
    tabs: Object.keys(o).length,
    current: tabId == null ? null : { owned: !!o[tabId], adopted: o[tabId] === 'adopted' },
  }
}

/**
 * Hand a tab over, one at a time, by a click on the popup — never at the
 * daemon's request and never as a list to choose from. The agent can then read
 * and act on it like one it opened, and the person can take it back.
 */
export async function adoptTab(tabId, send) {
  if (!(await exploreAllowed())) throw fail('not_allowed', 'Exploring is off.')
  const tab = await chrome.tabs.get(tabId)
  await own(tabId, 'adopted')
  send({ t: MSG.EXPLORE_TAB, tabId, adopted: true, url: tab.url, title: tab.title })
}

export async function releaseTab(tabId, send) {
  try {
    await chrome.debugger.detach({ tabId })
  } catch {
    /* not attached */
  }
  pages.delete(tabId)
  if (await disown(tabId)) send({ t: MSG.EXPLORE_TAB, tabId, gone: true })
}

export async function closeAllExplored(send) {
  const o = await owned()
  for (const id of Object.keys(o)) {
    const tabId = Number(id)
    // A tab the person handed over is given back, not closed.
    if (o[id] === 'adopted') {
      await releaseTab(tabId, send)
      continue
    }
    try {
      await chrome.tabs.remove(tabId)
    } catch {
      /* already gone */
    }
    await disown(tabId)
    send({ t: MSG.EXPLORE_TAB, tabId, gone: true })
  }
}

/* ---------------------------------------------------------- recording */

// What is worth a frame: the things that change what the page shows.
const GIF_OPS = new Set(['page.click', 'page.hover', 'page.type', 'page.key', 'page.fill', 'page.scroll', 'page.drag', 'page.upload', 'page.dialog', 'page.wait', 'tab.navigate'])
const GIF_LABEL = {
  'page.click': 'Click', 'page.hover': 'Hover', 'page.type': 'Type', 'page.key': 'Key', 'page.fill': 'Fill', 'page.scroll': 'Scroll',
  'page.drag': 'Drag', 'page.upload': 'Upload', 'page.dialog': 'Dialog', 'page.wait': 'Wait', 'tab.navigate': 'Go to page',
}
// The label names the element, never what was typed into it: a recording is meant to be shared.
const gifLabel = (op, data) => (GIF_LABEL[op] || op) + (data && data.target ? ' ' + String(data.target).replace(/ \(e\d+\)/g, '') : '')

/** A picture of the tab after an action, small enough that forty of them are a file worth sharing. */
async function gifFrame(tabId, p, label, at) {
  const g = p.gif
  if (!g || !g.on) return
  if (g.frames.length >= g.max) {
    g.full = true
    return
  }
  try {
    const m = await cdp(tabId, 'Page.getLayoutMetrics')
    const vp = m.cssVisualViewport || m.visualViewport
    const dpr = (await evaluate(tabId, 'window.devicePixelRatio')).value || 1
    const s = Math.min(1, 640 / vp.clientWidth)
    const take = () => withTimeout(cdp(tabId, 'Page.captureScreenshot', {
      format: 'png', fromSurface: true, clip: { x: vp.pageX, y: vp.pageY, width: vp.clientWidth, height: vp.clientHeight, scale: s / dpr },
    }), 3000)
    let shot
    await hideCursor(tabId, true)
    try {
      shot = await take()
    } catch {
      // A tab in the background may not be painting. As with a single screenshot, showing
      // it is the only way to get the picture, so it is done rather than leave a gap.
      await chrome.tabs.update(tabId, { active: true })
      await sleep(300)
      shot = await take()
    } finally {
      await hideCursor(tabId, false)
    }
    g.frames.push({ png: shot.data, label, at: at ? { x: at.x * s, y: at.y * s } : null })
  } catch {
    g.skipped++
  }
}

async function toBase64(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000))
  return btoa(bin)
}

/** The recorded pictures with what was asked drawn on them, as PNGs. */
async function composeFrames(frames, { clicks, labels, progress }) {
  const out = []
  for (const [i, f] of frames.entries()) {
    const bmp = await createImageBitmap(await (await fetch('data:image/png;base64,' + f.png)).blob())
    const w = bmp.width, h = bmp.height
    const canvas = new OffscreenCanvas(w, h)
    const c = canvas.getContext('2d')
    c.drawImage(bmp, 0, 0)
    bmp.close()
    if (clicks && f.at) {
      c.lineWidth = 3
      c.strokeStyle = '#ff3b30'
      c.fillStyle = 'rgba(255, 59, 48, 0.25)'
      c.beginPath()
      c.arc(f.at.x, f.at.y, 16, 0, Math.PI * 2)
      c.fill()
      c.stroke()
    }
    if (labels && f.label) {
      const size = Math.max(12, Math.round(w / 48))
      c.font = `600 ${size}px system-ui, sans-serif`
      const text = f.label.length > 80 ? f.label.slice(0, 79) + '…' : f.label
      const pad = Math.round(size * 0.6)
      const tw = Math.min(w - 2 * pad, c.measureText(text).width)
      c.fillStyle = 'rgba(20, 20, 24, 0.82)'
      c.fillRect(pad, h - size - 3 * pad, tw + 2 * pad, size + 1.5 * pad)
      c.fillStyle = '#ffffff'
      c.textBaseline = 'middle'
      c.fillText(text, 2 * pad, h - size / 2 - 2.25 * pad, w - 4 * pad)
    }
    if (progress && frames.length > 1) {
      c.fillStyle = '#0a84ff'
      c.fillRect(0, h - 4, Math.round((w * (i + 1)) / frames.length), 4)
    }
    out.push({ png: await toBase64(await canvas.convertToBlob({ type: 'image/png' })), width: w, height: h })
  }
  return out
}

/* ------------------------------------------------------------- commands */

export async function handleExplore(msg, send) {
  const { id, op, args } = msg
  try {
    if (!(await exploreAllowed())) {
      throw fail('not_allowed', 'Exploring is off in this browser. Turn on Web exploring in the Atelier popup, under Settings.')
    }
    const fn = OPS[op]
    if (!fn) throw fail('unknown_op', 'This extension does not know ' + op + ' — update it from the dashboard.')
    const data = await fn(args || {})
    if (GIF_OPS.has(op) && args && pages.get(args.tabId)?.gif?.on) await gifFrame(args.tabId, pages.get(args.tabId), gifLabel(op, data), data && data.at)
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
    const tab = await chrome.tabs.create({ url: 'about:blank', active: focus !== false, ...(win ? { windowId: win.id } : {}) })
    await own(tab.id)
    if (focus === false) await setQuiet(tab.id, true)
    else if (win) await focusWindow(win.id)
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

  async 'tab.navigate'({ tabId, url, action, focus, force }) {
    const { p } = await ready(tabId)
    if (focus !== false && !(await isQuiet(tabId))) await bringForward(await ownedTab(tabId))
    const start =
      url ? () => cdp(tabId, 'Page.navigate', { url })
      : action === 'back' ? () => chrome.tabs.goBack(tabId)
      : action === 'forward' ? () => chrome.tabs.goForward(tabId)
      : () => chrome.tabs.reload(tabId)
    // A page that asks "leave this page?" holds the navigation until someone answers.
    // With force that is answered yes; without it the call comes back saying so,
    // rather than waiting out the clock on a page that will never finish.
    let blocked = null
    let release
    const stuck = new Promise((r) => (release = r))
    const watcher = setInterval(async () => {
      const d = p.dialog
      if (!d || d.type !== 'beforeunload') return
      if (force) {
        p.dialog = null
        try {
          await cdp(tabId, 'Page.handleJavaScriptDialog', { accept: true }, d.sessionId || undefined)
        } catch {
          /* it closed itself */
        }
      } else {
        blocked = d.message || 'Leave this page?'
        release()
      }
    }, 100)
    let stillLoading
    try {
      stillLoading = await Promise.race([navigated(tabId, start), stuck.then(() => false)])
    } finally {
      clearInterval(watcher)
    }
    const now = await chrome.tabs.get(tabId)
    return { tabId, loading: stillLoading, blocked, tab: info(now), ...info(now) }
  },

  async 'tab.focus'({ tabId }) {
    const tab = await ownedTab(tabId)
    await setQuiet(tabId, false)
    await chrome.tabs.update(tabId, { active: true })
    await chrome.windows.update(tab.windowId, { focused: true })
    return {}
  },

  async 'tab.list'() {
    const tabs = await chrome.tabs.query({})
    return { tabs: tabs.map((t) => ({ tabId: t.id, windowId: t.windowId, active: !!t.active, groupId: t.groupId >= 0 ? t.groupId : null, url: t.url || t.pendingUrl || '', title: t.title || '' })) }
  },

  async 'tab.attach'({ tabId }) {
    const tab = await ownedTab(tabId)
    if (!(await owned())[tabId]) await own(tabId, 'adopted')
    await attach(tabId)
    return { tabId, ...info(tab) }
  },

  async 'tab.close'({ tabId, shut }) {
    await ownedTab(tabId)
    const adopted = (await owned())[tabId] === 'adopted' && !shut
    try {
      await chrome.debugger.detach({ tabId })
    } catch {
      /* not attached */
    }
    pages.delete(tabId)
    if (adopted) {
      // Theirs, not the agent's: let go of it and leave it open.
      await disown(tabId)
      return { released: true }
    }
    await chrome.tabs.remove(tabId)
    await disown(tabId)
    await setQuiet(tabId, false)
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
  async 'page.read'({ tabId, filter, ref, depth }) {
    const { tab, p } = await ready(tabId)
    const tree = await axTree(tabId, p, { filter: filter || 'interactive', ref, depth: depth == null ? undefined : Number(depth) })
    return { tab: info(tab), tree }
  },

  async 'page.text'({ tabId }) {
    const { tab } = await ready(tabId)
    // The main content when the page marks one and it holds most of the text,
    // otherwise the whole body: navigation and footers are rarely what is wanted.
    const r = await evaluate(tabId, `(() => {
      const body = document.body ? document.body.innerText : ''
      const main = document.querySelector('article, main, [role=main]')
      const text = main ? main.innerText : ''
      return text.length > 200 && text.length > body.length * 0.3 ? text : body
    })()`)
    return { tab: info(tab), text: String(r.value || '') }
  },

  async 'page.find'({ tabId, query, role, limit }) {
    const { p } = await ready(tabId)
    const q = String(query || '').toLowerCase()
    const matches = []
    for (const group of await axFrames(tabId, p)) {
      for (const n of group.nodes) {
        if (n.ignored || n.backendDOMNodeId == null) continue
        const r = roleOf(n)
        if (role && r !== role.toLowerCase()) continue
        const name = nameOf(n)
        const hay = (name + ' ' + valueOf(n) + ' ' + r).toLowerCase()
        if (q && !hay.includes(q)) continue
        if (!INTERACTIVE.has(r) && !HEADING.has(r) && !(q && name)) continue
        if (matches.length >= (limit || 20)) return { matches, more: true }
        matches.push({ ref: refFor(p, n, group.frame), role: r, name })
      }
    }
    return { matches, more: false }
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
    const entries = list.slice(-(limit || 100)).map(({ n, method, url, status, failed, mime }) => ({ n, method, url, status, failed, mime }))
    if (clear) p.network = []
    return { entries }
  },

  /**
   * A file at an address, fetched the way the tab itself would: with its cookies and
   * sign-in, and without the page's cross-origin rules, which exist to stop a page
   * reading another site's data and are not in the way of the person who owns both.
   */
  async 'page.download'({ tabId, url, max_bytes }) {
    const { p } = await ready(tabId, { allowDialog: true })
    const cap = Math.min(Number(max_bytes) || 100 * 1024 * 1024, 200 * 1024 * 1024)
    const frameId = (await cdp(tabId, 'Page.getFrameTree')).frameTree.frame.id
    const r = (await cdp(tabId, 'Network.loadNetworkResource', { frameId, url, options: { disableCache: false, includeCredentials: true } })).resource
    if (!r.success) throw fail('download_failed', `Could not fetch that address${r.netErrorName ? ' (' + r.netErrorName + ')' : ''}${r.httpStatusCode ? ', status ' + r.httpStatusCode : ''}.`)
    if (r.httpStatusCode && r.httpStatusCode >= 400) {
      if (r.stream) await cdp(tabId, 'IO.close', { handle: r.stream }).catch(() => {})
      throw fail('download_failed', `The server answered ${r.httpStatusCode}.`)
    }
    const chunks = []
    let size = 0
    let eof = false
    while (!eof) {
      const part = await cdp(tabId, 'IO.read', { handle: r.stream, size: 1024 * 1024 })
      const bin = atob(part.base64Encoded ? part.data : btoa(part.data))
      size += bin.length
      if (size > cap) {
        await cdp(tabId, 'IO.close', { handle: r.stream }).catch(() => {})
        throw fail('too_big', 'That file is larger than ' + Math.round(cap / 1024 / 1024) + ' MB.')
      }
      chunks.push(part.base64Encoded ? part.data : btoa(part.data))
      eof = part.eof
    }
    await cdp(tabId, 'IO.close', { handle: r.stream }).catch(() => {})
    const headers = r.headers || {}
    const key = Object.keys(headers).find((k) => k.toLowerCase() === 'content-type')
    // Base64 pieces of whole megabytes join as bytes, not as one string.
    const bytes = new Uint8Array(size)
    let at = 0
    for (const c of chunks) {
      const bin = atob(c)
      for (let i = 0; i < bin.length; i++) bytes[at++] = bin.charCodeAt(i)
    }
    let b64 = ''
    for (let i = 0; i < bytes.length; i += 0x8000) b64 += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000))
    return { base64: btoa(b64), mime: key ? String(headers[key]).split(';')[0].trim() : 'application/octet-stream', size, status: r.httpStatusCode || 200 }
  },

  // Recording: frames are taken as the agent acts, then drawn on and sent out as one batch.
  async 'gif.start'({ tabId, max_frames }) {
    const { p } = await ready(tabId)
    p.gif = { on: true, frames: [], max: Math.min(Math.max(Number(max_frames) || 40, 2), 300), skipped: 0, full: false }
    await gifFrame(tabId, p, 'Start', null)
    return { max: p.gif.max, frames: p.gif.frames.length }
  },

  async 'gif.stop'({ tabId }) {
    const { p } = await ready(tabId, { allowDialog: true })
    if (!p.gif) throw fail('no_recording', 'Nothing is being recorded on that tab.')
    if (p.gif.on) {
      await gifFrame(tabId, p, 'End', null)
      p.gif.on = false
    }
    return { frames: p.gif.frames.length, full: p.gif.full, skipped: p.gif.skipped }
  },

  async 'gif.take'({ tabId, clicks, labels, progress }) {
    const { p } = await ready(tabId, { allowDialog: true })
    if (!p.gif || !p.gif.frames.length) throw fail('no_recording', 'There is no recording on that tab. Start one, act, stop, then export.')
    const frames = await composeFrames(p.gif.frames, { clicks: clicks !== false, labels: labels !== false, progress: progress !== false })
    return { frames, full: p.gif.full, skipped: p.gif.skipped }
  },

  async 'gif.clear'({ tabId }) {
    const { p } = await ready(tabId, { allowDialog: true })
    p.gif = null
    return {}
  },

  /** What one response said. Text only, and cut: a body is read to answer a question, not to be copied. */
  async 'page.networkBody'({ tabId, n, max_chars }) {
    const { p } = await ready(tabId, { allowDialog: true })
    const e = p.network.find((x) => x.n === Number(n))
    if (!e) throw fail('no_request', `Request #${n} is not in this tab's list any more. Call explore_network to see what is kept.`)
    if (e.status == null) throw fail('not_ready', `Request #${n} has no response yet${e.failed ? ' (it failed: ' + e.failed + ')' : ''}.`)
    if (e.mime && /^(image|audio|video|font)\//i.test(e.mime) || e.mime === 'application/octet-stream') {
      return { n: e.n, mime: e.mime, binary: true }
    }
    let r
    try {
      r = await cdp(tabId, 'Network.getResponseBody', { requestId: e.id }, e.sessionId || undefined)
    } catch {
      throw fail('no_body', `The browser no longer has the body of request #${n}.`)
    }
    const text = r.base64Encoded ? '(binary body)' : r.body
    const cap = Math.min(Number(max_chars) || 20000, 2000000)
    return { n: e.n, mime: e.mime, status: e.status, body: text.slice(0, cap), cut: text.length > cap ? text.length : 0 }
  },

  /**
   * A picture of the tab, in the units every other tool uses.
   *
   * The image is drawn at CSS-pixel scale whatever the screen's pixel ratio, so a
   * position read off it is the x,y that explore_click takes. `scale` below 1 makes
   * a smaller, cheaper picture without changing that: positions are always in the
   * viewport's own pixels, which is reported with the image. `region` is a zoom: a
   * part of the viewport drawn larger, so small text and icons can be read.
   */
  async 'page.screenshot'({ tabId, full_page, ref, region, scale, format }) {
    const { tab, p } = await ready(tabId)
    const type = format === 'jpeg' ? 'jpeg' : 'png'
    const params = { format: type, ...(type === 'jpeg' ? { quality: 80 } : {}), fromSurface: true }
    const m = await cdp(tabId, 'Page.getLayoutMetrics')
    const vp = m.cssVisualViewport || m.visualViewport
    const view = { width: Math.round(vp.clientWidth), height: Math.round(vp.clientHeight) }
    const dpr = (await evaluate(tabId, 'window.devicePixelRatio')).value || 1
    const user = Math.min(1, Math.max(0.1, Number(scale) || 1))
    let clip, base = 1, what = 'viewport'
    if (ref) {
      const box = await boxOf(tabId, p, ref)
      const s = await evaluate(tabId, '({x: window.scrollX, y: window.scrollY})')
      clip = { x: box.x + s.value.x, y: box.y + s.value.y, width: Math.max(1, box.w), height: Math.max(1, box.h) }
      params.captureBeyondViewport = true
      what = 'element ' + ref
    } else if (Array.isArray(region) && region.length === 4) {
      const [x0, y0, x1, y1] = region.map(Number)
      if (!(x1 > x0 && y1 > y0)) throw fail('bad_args', 'region is [x0, y0, x1, y1] with x1 > x0 and y1 > y0')
      clip = { x: vp.pageX + x0, y: vp.pageY + y0, width: x1 - x0, height: y1 - y0 }
      // Drawn larger so detail can be read, up to four times, about a thousand pixels across.
      base = Math.min(4, Math.max(1, 1000 / Math.max(clip.width, clip.height)))
      what = `region ${x0},${y0} to ${x1},${y1}`
    } else if (full_page) {
      const size = m.cssContentSize || m.contentSize
      clip = { x: 0, y: 0, width: Math.ceil(size.width), height: Math.min(Math.ceil(size.height), 16000) }
      params.captureBeyondViewport = true
      what = 'whole page'
    } else {
      clip = { x: vp.pageX, y: vp.pageY, width: view.width, height: view.height }
    }
    // CDP multiplies a clip's scale by the device pixel ratio; undo that so the
    // image is in CSS pixels on every screen.
    params.clip = { ...clip, scale: (base * user) / dpr }
    const shot = async () => (await withTimeout(cdp(tabId, 'Page.captureScreenshot', params), 5000)).data
    let data
    await hideCursor(tabId, true)
    try {
      try {
        data = await shot()
      } catch {
        // A tab in the background may not be painting. Showing it is the only way
        // to get a picture, so do that once rather than hang.
        await chrome.tabs.update(tabId, { active: true })
        await sleep(300)
        data = await shot()
      }
    } finally {
      await hideCursor(tabId, false)
    }
    const bitmap = await createImageBitmap(await (await fetch(`data:image/${type};base64,${data}`)).blob())
    const size = { width: bitmap.width, height: bitmap.height }
    bitmap.close()
    return { tab: info(tab), mime: 'image/' + type, base64: data, ...size, view, what }
  },

  async 'page.eval'({ tabId, expression }) {
    await ready(tabId)
    const r = await evaluate(tabId, String(expression || ''), { raw: true })
    return r
  },

  /* ------------------------------------------------------------- acting */
  async 'page.click'({ tabId, ref, x, y, button, clicks, modifiers }) {
    const { p } = await ready(tabId, { show: true })
    const at = await pointFor(tabId, p, { ref, x, y })
    const btn = button || 'left'
    const mods = modBits(modifiers)
    await cursor(tabId, at)
    await mouse(tabId, 'mouseMoved', at, { modifiers: mods })
    for (let i = 1; i <= (clicks || 1); i++) {
      await mouse(tabId, 'mousePressed', at, { button: btn, clickCount: i, modifiers: mods })
      await mouse(tabId, 'mouseReleased', at, { button: btn, clickCount: i, modifiers: mods })
    }
    cursor(tabId, at, 'click').catch(() => {})
    await sleep(150)
    return { target: at.label, dialog: p.dialog ? p.dialog.message : null, at: { x: at.x, y: at.y } }
  },

  async 'page.hover'({ tabId, ref, x, y }) {
    const { p } = await ready(tabId, { show: true })
    const at = await pointFor(tabId, p, { ref, x, y })
    // A move in a hidden tab is not delivered until the next one arrives, so a lone move
    // would be left sitting there. Two, the second on the target, is.
    await cursor(tabId, at)
    const near = { ...at, x: at.x - 1, own: at.own && { x: at.own.x - 1, y: at.own.y } }
    await mouse(tabId, 'mouseMoved', near, {}, 250)
    await mouse(tabId, 'mouseMoved', at, {}, 250)
    await sleep(100)
    return { target: at.label, at: { x: at.x, y: at.y } }
  },

  async 'page.type'({ tabId, text, ref, clear }) {
    const { p } = await ready(tabId, { show: true })
    let label = '', sid
    if (ref) {
      const node = nodeOf(p, ref)
      await cursorToRef(tabId, p, ref)
      label = describe(ref, node)
      sid = node.sessionId || undefined
      await focusNode(tabId, node)
    }
    if (clear) await cdp(tabId, 'Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, commands: ['selectAll'] }, sid)
    if (text) await cdp(tabId, 'Input.insertText', { text: String(text) }, sid)
    else if (clear) await pressKey(tabId, 'Backspace', sid)
    return { target: label }
  },

  async 'page.key'({ tabId, keys, ref, repeat }) {
    const { p } = await ready(tabId, { show: true })
    let sid
    if (ref) {
      const node = nodeOf(p, ref)
      await cursorToRef(tabId, p, ref)
      sid = node.sessionId || undefined
      await focusNode(tabId, node)
    }
    const combos = String(keys || '').split(/\s+/).filter(Boolean)
    for (let i = 0; i < Math.min(100, Math.max(1, Number(repeat) || 1)); i++) for (const combo of combos) await pressKey(tabId, combo, sid)
    return {}
  },

  async 'page.fill'({ tabId, ref, value }) {
    const { p } = await ready(tabId, { show: true })
    const node = nodeOf(p, ref)
    await cursorToRef(tabId, p, ref)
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

  async 'page.scroll'({ tabId, direction, amount, ticks, ref, x, y }) {
    const { p } = await ready(tabId, { show: true })
    if (ref) {
      await scrollTo(tabId, nodeOf(p, ref))
    } else {
      const v = (await evaluate(tabId, '({w: innerWidth, h: innerHeight})')).value
      // Scrolled by the page itself: a wheel event is only acknowledged by a tab
      // that is being painted, and the agent's tabs are in the background.
      const d = direction || 'down'
      const n = amount || (ticks ? ticks * 100 : Math.round((d === 'up' || d === 'down' ? v.h : v.w) * 0.8))
      const dx = d === 'left' ? -n : d === 'right' ? n : 0, dy = d === 'up' ? -n : d === 'down' ? n : 0
      // From a point: the nearest scrollable thing under it. Otherwise the window,
      // and when the window will not move (many apps scroll an inner container) the
      // biggest scrollable area on the page.
      await evaluate(tabId, `(() => {
        const dx = ${dx}, dy = ${dy}, at = ${typeof x === 'number' && typeof y === 'number' ? `[${x}, ${y}]` : 'null'}
        const scrolls = (el) => {
          const s = getComputedStyle(el)
          return (dy !== 0 && el.scrollHeight > el.clientHeight + 4 && /(auto|scroll)/.test(s.overflowY)) ||
                 (dx !== 0 && el.scrollWidth > el.clientWidth + 4 && /(auto|scroll)/.test(s.overflowX))
        }
        if (at) {
          for (let el = document.elementFromPoint(at[0], at[1]); el && el !== document.documentElement; el = el.parentElement) {
            if (scrolls(el)) return el.scrollBy({ left: dx, top: dy, behavior: 'instant' })
          }
        }
        const was = [scrollX, scrollY]
        window.scrollBy({ left: dx, top: dy, behavior: 'instant' })
        if (scrollX !== was[0] || scrollY !== was[1]) return
        let best = null, size = 0
        for (const el of document.querySelectorAll('*')) {
          const area = el.clientWidth * el.clientHeight
          if (area > size && scrolls(el)) { best = el; size = area }
        }
        if (best) best.scrollBy({ left: dx, top: dy, behavior: 'instant' })
      })()`)
      await sleep(100)
    }
    const s = (await evaluate(tabId, '({x: Math.round(scrollX), y: Math.round(scrollY), width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight})')).value
    return s
  },

  async 'page.drag'({ tabId, from, to }) {
    const { p } = await ready(tabId, { show: true })
    const a = await pointFor(tabId, p, typeof from === 'string' ? { ref: from } : from)
    const b = await pointFor(tabId, p, typeof to === 'string' ? { ref: to } : to)
    await cursor(tabId, a)
    await mouse(tabId, 'mouseMoved', a, {})
    await mouse(tabId, 'mousePressed', a, { button: 'left', clickCount: 1 })
    cursor(tabId, b).catch(() => {})
    for (let i = 1; i <= 8; i++) {
      await mouse(tabId, 'mouseMoved', { x: a.x + ((b.x - a.x) * i) / 8, y: a.y + ((b.y - a.y) * i) / 8, sessionId: a.sessionId, own: a.own && b.own ? { x: a.own.x + ((b.own.x - a.own.x) * i) / 8, y: a.own.y + ((b.own.y - a.own.y) * i) / 8 } : undefined }, { button: 'left', buttons: 1 })
    }
    await mouse(tabId, 'mouseReleased', b, { button: 'left', clickCount: 1 })
    cursor(tabId, b, 'click').catch(() => {})
    return { target: `${a.label} to ${b.label}`, at: { x: b.x, y: b.y } }
  },

  // Files go in as if chosen: into a file input (several, when it takes several), or
  // dropped on whatever is at a ref or a point, which is how most upload areas work.
  async 'page.upload'({ tabId, ref, x, y, files }) {
    const { p } = await ready(tabId, { show: true })
    const body = `function (files) {
      const dt = new DataTransfer()
      for (const f of files) {
        const bin = atob(f.base64), bytes = new Uint8Array(bin.length)
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
        dt.items.add(new File([bytes], f.name, { type: f.mime }))
      }
      const el = this
      if (el.tagName === 'INPUT' && el.type === 'file') {
        if (files.length > 1 && !el.multiple) throw new Error('this input takes one file, and ' + files.length + ' were given')
        el.files = dt.files
        el.dispatchEvent(new Event('input', { bubbles: true }))
        el.dispatchEvent(new Event('change', { bubbles: true }))
        return 'input'
      }
      const r = el.getBoundingClientRect()
      const at = { clientX: r.x + r.width / 2, clientY: r.y + r.height / 2, bubbles: true, cancelable: true, dataTransfer: dt }
      for (const type of ['dragenter', 'dragover', 'drop']) el.dispatchEvent(new DragEvent(type, at))
      return 'drop'
    }`
    let how
    if (ref) {
      how = await callOn(tabId, nodeOf(p, ref), body, [{ value: files }])
    } else if (typeof x === 'number' && typeof y === 'number') {
      const r = await cdp(tabId, 'Runtime.evaluate', { expression: `document.elementFromPoint(${Number(x)}, ${Number(y)})` })
      if (!r.result || !r.result.objectId) throw fail('not_visible', `Nothing is at ${x},${y}.`)
      const out = await cdp(tabId, 'Runtime.callFunctionOn', { objectId: r.result.objectId, functionDeclaration: body, arguments: [{ value: files }], returnByValue: true, userGesture: true })
      if (out.exceptionDetails) throw fail('page_error', String((out.exceptionDetails.exception && out.exceptionDetails.exception.description) || out.exceptionDetails.text).replace(/^Error: /, '').split('\n')[0])
      how = out.result.value
    } else {
      throw fail('bad_args', 'give a ref (a file input or a drop area), or x and y')
    }
    return { names: files.map((f) => f.name), how }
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

  // The page is shown at that size by emulation, on this tab only. The person's
  // window, which holds their own tabs too, is not touched unless asked for.
  async 'page.resize'({ tabId, width, height, window: real, reset }) {
    const tab = await ownedTab(tabId)
    const { p } = await ready(tabId, { allowDialog: true })
    if (real) {
      const w = await chrome.windows.update(tab.windowId, { width, height, state: 'normal' })
      return { width: w.width, height: w.height, window: true }
    }
    if (reset) {
      // Setting the size the tab had first puts it back at once. Clearing the override
      // afterwards is only done on a tab that is showing: on one in the background the
      // browser answers a clear by re-applying the previous emulated size, so there the
      // override stays, at the original size, until the debugger lets go of the tab.
      if (p.baseSize) {
        await cdp(tabId, 'Emulation.setDeviceMetricsOverride', { width: p.baseSize.w, height: p.baseSize.h, deviceScaleFactor: 0, mobile: false })
        p.baseSize = null
      }
      const shown = await evaluate(tabId, 'document.visibilityState')
      if (shown.value === 'visible') await cdp(tabId, 'Emulation.clearDeviceMetricsOverride')
      return { reset: true }
    }
    if (!p.baseSize) {
      const was = await evaluate(tabId, '[innerWidth, innerHeight]')
      p.baseSize = { w: was.value[0], h: was.value[1] }
    }
    await cdp(tabId, 'Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 0, mobile: false })
    return { width, height }
  },

  async 'page.dialog'({ tabId, accept, text }) {
    const { p } = await ready(tabId, { allowDialog: true })
    if (!p.dialog) throw fail('no_dialog', 'There is no dialog open on that tab.')
    await cdp(tabId, 'Page.handleJavaScriptDialog', { accept: accept !== false, ...(text !== undefined ? { promptText: text } : {}) }, p.dialog.sessionId || undefined)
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
  // The value is taken as an object first and read back by value second. Asking for it
  // by value straight away would hand back a promise as {}: a REPL wraps the whole input
  // in a promise of its own, so an expression that is itself a promise needs awaiting
  // once more, which reading it back does.
  let r = await cdp(tabId, 'Runtime.evaluate', { expression, returnByValue: false, awaitPromise: true, userGesture: true, replMode: true })
  if (!r.exceptionDetails && r.result && r.result.objectId) {
    const back = await cdp(tabId, 'Runtime.callFunctionOn', {
      objectId: r.result.objectId, functionDeclaration: 'function () { return this }', returnByValue: true, awaitPromise: true, userGesture: true,
    })
    r = back.exceptionDetails ? back : { result: back.result }
  }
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
    const found = matching(c).filter((n) => !n.closest('#atelier-root, #atelier-qa-root, #atelier-toast'))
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

/**
 * The accessibility tree of the page and of every frame in it, as a list of
 * { frame, nodes }, the page first. A tree does not include what is inside a
 * frame: a same-site frame is asked for by its id, and a cross-site frame, which
 * lives in another process, by the session it was attached as.
 */
async function axFrames(tabId, p) {
  const groups = [{ frame: { sessionId: null, frameId: null, url: null }, nodes: (await cdp(tabId, 'Accessibility.getFullAXTree')).nodes }]
  try {
    const walk = async (t, top) => {
      if (!top) {
        const nodes = (await cdp(tabId, 'Accessibility.getFullAXTree', { frameId: t.frame.id })).nodes
        groups.push({ frame: { sessionId: null, frameId: t.frame.id, url: t.frame.url }, nodes })
      } else {
        groups[0].frame.url = t.frame.url
      }
      for (const c of t.childFrames || []) await walk(c, false)
    }
    await walk((await cdp(tabId, 'Page.getFrameTree')).frameTree, true)
  } catch {
    /* the page alone */
  }
  for (const [sessionId, s] of p.sessions) {
    try {
      const nodes = (await cdp(tabId, 'Accessibility.getFullAXTree', {}, sessionId)).nodes
      groups.push({ frame: { sessionId, frameId: null, url: s.url }, nodes })
    } catch {
      /* a frame that went away while we asked */
    }
  }
  return groups
}

function refFor(p, n, frame) {
  const sessionId = frame.sessionId || null, frameId = frame.frameId || null
  for (const [ref, node] of p.refs) if (node.id === n.backendDOMNodeId && node.sessionId === sessionId) return ref
  const ref = 'e' + p.nextRef++
  p.refs.set(ref, { id: n.backendDOMNodeId, role: roleOf(n), name: nameOf(n), sessionId, frameId })
  return ref
}

async function axTree(tabId, p, { filter, ref, depth }) {
  let groups = await axFrames(tabId, p)
  // A read of the whole page starts the refs over. A read of one part keeps every
  // ref already handed out: renumbering them would break the ones the agent is
  // still holding for the rest of the page.
  const before = ref ? nodeOf(p, ref) : null
  if (!ref) {
    p.refs = new Map()
    p.nextRef = 1
  } else {
    // One part of the page is read in the frame it is in.
    groups = groups.filter((g) => (g.frame.sessionId || null) === before.sessionId && (g.frame.frameId || null) === before.frameId)
    if (!groups.length) throw fail('stale_ref', `${ref} is no longer on the page — read the page again.`)
  }
  const lines = []
  const all = filter === 'all'
  const limit = Number.isFinite(depth) ? depth : Infinity
  for (const [gi, group] of groups.entries()) {
    const nodes = group.nodes
    const byId = new Map(nodes.map((n) => [n.nodeId, n]))
    let roots = nodes.filter((n) => !n.parentId)
    if (ref) {
      const hit = nodes.find((n) => n.backendDOMNodeId === before.id)
      if (!hit) throw fail('stale_ref', `${ref} is no longer on the page — read the page again.`)
      roots = [hit]
    }
    const base = gi === 0 ? 0 : 1
    if (gi > 0) lines.push(`iframe${group.frame.url ? ' “' + group.frame.url + '”' : ''}`)
    const walk = (n, level, d) => {
      if (lines.length > 6000 || d > limit) return
      const role = roleOf(n)
      const interactive = INTERACTIVE.has(role)
      const show = !n.ignored && !QUIET.has(role) && (interactive || HEADING.has(role) || all)
      let child = level
      if (show) {
        const name = nameOf(n)
        if (role === 'statictext') {
          if (name) lines.push('  '.repeat(level) + `“${name}”`)
        } else {
          let line = '  '.repeat(level) + role + (name ? ` “${name}”` : '')
          const value = valueOf(n)
          if (value && value !== name) line += ` = “${value}”`
          for (const flag of ['checked', 'selected', 'expanded', 'disabled', 'required', 'invalid', 'readonly']) {
            const v = propOf(n, flag)
            if (v === true || v === 'true' || v === 'mixed') line += ` [${flag}${v === 'mixed' ? ': mixed' : ''}]`
          }
          const url = propOf(n, 'url')
          if (role === 'link' && url) line += ` → ${url}`
          if (n.backendDOMNodeId != null && role !== 'rootwebarea' && role !== 'webarea') line += `  [${refFor(p, n, group.frame)}]`
          lines.push(line)
        }
        child = level + 1
      }
      for (const id of n.childIds || []) {
        const c = byId.get(id)
        if (c) walk(c, child, d + 1)
      }
    }
    for (const r of roots) walk(r, base, 0)
  }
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
    await cdp(tabId, 'DOM.scrollIntoViewIfNeeded', { backendNodeId: node.id }, node.sessionId)
  } catch {
    throw fail('stale_ref', 'That element is no longer on the page — read it again.')
  }
}

/** Where a cross-site frame's own top-left sits in the page: the frame's element
 *  as its parent sees it, added up through every frame above. */
async function frameOffset(tabId, p, sessionId) {
  let x = 0, y = 0, sid = sessionId
  while (sid) {
    const s = p.sessions.get(sid)
    if (!s) break
    const owner = await cdp(tabId, 'DOM.getFrameOwner', { frameId: s.targetId }, s.parent || undefined)
    const q = (await cdp(tabId, 'DOM.getContentQuads', { backendNodeId: owner.backendNodeId }, s.parent || undefined)).quads[0]
    x += q[0]
    y += q[1]
    sid = s.parent
  }
  return { x, y }
}

async function centreOf(tabId, node, ref) {
  await scrollTo(tabId, node)
  const p = page(tabId)
  let quads
  try {
    quads = (await cdp(tabId, 'DOM.getContentQuads', { backendNodeId: node.id }, node.sessionId)).quads
  } catch {
    throw fail('stale_ref', `${ref || 'that element'} is no longer on the page, or is not showing — read the page again.`)
  }
  if (!quads || !quads.length) throw fail('not_visible', `${describe(ref || '?', node)} has no size on the page, so it cannot be reached.`)
  const q = quads[0]
  // Where it is on the page (for a picture), and where it is in its own frame (for
  // input: a cross-site frame is sent its events directly, in its own pixels).
  const own = { x: (q[0] + q[4]) / 2, y: (q[1] + q[5]) / 2 }
  const off = node.sessionId ? await frameOffset(tabId, p, node.sessionId) : { x: 0, y: 0 }
  const xs = [q[0], q[2], q[4], q[6]].map((v) => v + off.x), ys = [q[1], q[3], q[5], q[7]].map((v) => v + off.y)
  const left = Math.min(...xs), right = Math.max(...xs), top = Math.min(...ys), bottom = Math.max(...ys)
  return { left, right, top, bottom, x: (left + right) / 2, y: (top + bottom) / 2, own, sessionId: node.sessionId || null }
}

async function pointFor(tabId, p, { ref, x, y }) {
  if (ref) {
    const node = nodeOf(p, ref)
    const c = await centreOf(tabId, node, ref)
    return { x: c.x, y: c.y, label: describe(ref, node), sessionId: c.sessionId, own: c.own }
  }
  if (typeof x === 'number' && typeof y === 'number') return { x, y, label: `the point ${Math.round(x)},${Math.round(y)}` }
  throw fail('bad_args', 'give a ref, or both x and y')
}

async function focusNode(tabId, node) {
  await scrollTo(tabId, node)
  try {
    await cdp(tabId, 'DOM.focus', { backendNodeId: node.id }, node.sessionId)
  } catch {
    throw fail('stale_ref', 'That element is no longer on the page — read it again.')
  }
}

async function callOn(tabId, node, functionDeclaration, args) {
  let objectId
  try {
    objectId = (await cdp(tabId, 'DOM.resolveNode', { backendNodeId: node.id }, node.sessionId)).object.objectId
  } catch {
    throw fail('stale_ref', 'That element is no longer on the page — read the page again.')
  }
  const r = await cdp(tabId, 'Runtime.callFunctionOn', {
    objectId, functionDeclaration, arguments: args, returnByValue: true, awaitPromise: true, userGesture: true,
  }, node.sessionId)
  if (r.exceptionDetails) {
    const d = r.exceptionDetails
    throw fail('page_error', String((d.exception && (d.exception.description || d.exception.value)) || d.text).replace(/^Error: /, '').split('\n')[0])
  }
  return r.result.value
}

/* --------------------------------------------------------------- cursor */

// What the person sees while the agent works: a pointer that travels to each target,
// a ripple where it clicks, and a faint frame round the page while it is busy. It is
// drawn in the page (under one host element, in a shadow root, in the top layer so a
// site's own dialog cannot cover it) and takes no input, so it never gets in the way of
// the events sent through the debugger. It is hidden for the instant of a screenshot,
// so the agent does not see its own pointer and mistake it for part of the page.
const CURSOR_FN = `function (x, y, mode) {
  // Built with the DOM and styled through the CSSOM only: a page that enforces Trusted
  // Types refuses innerHTML, and one whose style-src lacks unsafe-inline refuses a style
  // element or a style attribute, but neither touches element.style or element.animate.
  const ID = 'atelier-agent-cursor'
  const NS = 'http://www.w3.org/2000/svg'
  const css = (el, props) => { for (const k in props) el.style.setProperty(k, props[k], 'important') }
  let host = document.getElementById(ID)
  if (!host) {
    host = document.createElement('div')
    host.id = ID
    host.setAttribute('popover', 'manual')
    css(host, { all: 'initial', position: 'fixed', inset: '0', width: '100vw', height: '100vh', margin: '0', padding: '0', border: '0', background: 'none', overflow: 'visible', 'pointer-events': 'none', display: 'block' })
    const root = host.attachShadow({ mode: 'open' })
    const frame = document.createElement('div')
    frame.className = 'frame'
    css(frame, { position: 'fixed', inset: '0', 'pointer-events': 'none', opacity: '0', transition: 'opacity .4s', 'box-shadow': 'inset 0 0 0 3px rgba(217,119,87,.8), inset 0 0 36px rgba(217,119,87,.3)' })
    const cur = document.createElement('div')
    cur.className = 'cur'
    css(cur, { position: 'fixed', left: '0', top: '0', 'pointer-events': 'none', 'will-change': 'transform', filter: 'drop-shadow(0 1px 2px rgba(0,0,0,.45))' })
    const svg = document.createElementNS(NS, 'svg')
    svg.setAttribute('width', '26'); svg.setAttribute('height', '26'); svg.setAttribute('viewBox', '0 0 26 26')
    const path = document.createElementNS(NS, 'path')
    path.setAttribute('d', 'M3 2 L3 20 L8 15.5 L11.6 23 L14.6 21.7 L11.1 14.4 L18 14.2 Z')
    path.setAttribute('fill', '#d97757'); path.setAttribute('stroke', '#fff'); path.setAttribute('stroke-width', '1.6'); path.setAttribute('stroke-linejoin', 'round')
    svg.appendChild(path)
    cur.appendChild(svg)
    root.appendChild(frame)
    root.appendChild(cur)
    document.documentElement.appendChild(host)
  }
  try {
    const modal = document.querySelector('dialog:modal')
    const want = modal || document.documentElement
    if (host.parentNode !== want) {
      try { host.hidePopover() } catch (e) {}
      want.appendChild(host)
    }
    if (!host.matches(':popover-open')) host.showPopover()
  } catch (e) {}
  host.style.setProperty('visibility', 'visible', 'important')
  const root = host.shadowRoot, cur = root.querySelector('.cur'), frame = root.querySelector('.frame')
  frame.style.setProperty('opacity', '1')
  clearTimeout(host.__t)
  host.__t = setTimeout(() => frame.style.setProperty('opacity', '0'), 4000)
  let travel = 0
  if (mode === 'click') {
    const ring = document.createElement('div')
    css(ring, { position: 'fixed', left: (x - 17) + 'px', top: (y - 17) + 'px', width: '34px', height: '34px', 'border-radius': '50%', border: '3px solid rgba(217,119,87,.9)', 'pointer-events': 'none' })
    root.appendChild(ring)
    const anim = ring.animate([{ transform: 'scale(.2)', opacity: 1 }, { transform: 'scale(1.3)', opacity: 0 }], { duration: 600, easing: 'ease-out' })
    anim.onfinish = () => ring.remove()
    setTimeout(() => ring.remove(), 900)
  } else {
    const had = host.__x !== undefined
    const from = had ? [host.__x, host.__y] : [Math.max(0, x - 140), Math.max(0, y - 90)]
    const dist = Math.hypot(x - from[0], y - from[1])
    if (!had) {
      cur.style.setProperty('transition', 'none')
      cur.style.setProperty('transform', 'translate(' + from[0] + 'px,' + from[1] + 'px)')
      cur.getBoundingClientRect()
    }
    travel = dist < 4 ? 0 : Math.round(Math.min(650, 220 + dist * 0.45))
    cur.style.setProperty('transition', travel ? 'transform ' + travel + 'ms cubic-bezier(.22,.7,.2,1)' : 'none')
    cur.style.setProperty('transform', 'translate(' + x + 'px,' + y + 'px)')
    host.__x = x
    host.__y = y
  }
  return travel
}`

/** Move the pointer to where an action lands (mode move), or show the click there (mode click). */
async function cursor(tabId, at, mode = 'move') {
  if (!at || typeof at.x !== 'number' || typeof at.y !== 'number') return
  try {
    const r = await evaluate(tabId, `(${CURSOR_FN})(${Math.round(at.x)}, ${Math.round(at.y)}, ${JSON.stringify(mode)})`)
    if (r.value) await sleep(Number(r.value) + 40)
  } catch {
    /* a page that will not take the overlay is still driven */
  }
}

/** The pointer goes to an element before something is done to it. A failure to find
 *  it is left for the action itself to report. */
async function cursorToRef(tabId, p, ref) {
  try {
    await cursor(tabId, await pointFor(tabId, p, { ref }))
  } catch {
    /* reported by the action */
  }
}

async function hideCursor(tabId, hidden) {
  try {
    await evaluate(tabId, `(() => { const h = document.getElementById('atelier-agent-cursor'); if (h) h.style.setProperty('visibility', '${hidden ? 'hidden' : 'visible'}', 'important') })()`)
  } catch {
    /* nothing drawn, nothing to hide */
  }
}

/* ---------------------------------------------------------------- input */

const modBits = (m) => (m || []).reduce((n, k) => n | ({ alt: 1, ctrl: 2, meta: 4, shift: 8 }[k] || 0), 0)

/**
 * A pointer event, in order. The browser answers one only once the page has drawn a
 * frame, and a tab in the background draws none, so some answers never come even
 * though the event was delivered (a drag in a hidden tab hung for the whole timeout
 * with the knob already moved). So the wait is bounded: long enough that a visible
 * page has answered, short enough that a hidden one does not stall the sequence.
 */
function mouse(tabId, type, at, extra, waitMs) {
  const local = at.sessionId && at.own ? at.own : at
  const sent = cdp(tabId, 'Input.dispatchMouseEvent', { type, x: local.x, y: local.y, button: 'none', ...extra }, at.sessionId || undefined)
  const bound = waitMs ?? (type === 'mouseMoved' ? 300 : 1500)
  sent.catch(() => {}) // a late failure of one that was given up on is not news
  return Promise.race([sent, sleep(bound)])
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

async function pressKey(tabId, combo, sessionId) {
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
  await cdp(tabId, 'Input.dispatchKeyEvent', { ...base, type: typing ? 'keyDown' : 'rawKeyDown', ...(typing ? { text: def.text } : {}), ...(command ? { commands: [command] } : {}) }, sessionId)
  await cdp(tabId, 'Input.dispatchKeyEvent', { ...base, type: 'keyUp' }, sessionId)
}
