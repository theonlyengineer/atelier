/**
 * The QA button's half in the service worker: which sites it appears on, the scripts
 * that draw it, and the few things a page cannot do for itself (take a picture of
 * its tab, talk to the daemon, open the tickets page).
 *
 * The daemon decides which sites (per project, set by an admin). The browser decides
 * whether this extension may touch them, and grants that only to a click in the popup,
 * so the scripts are registered for the sites that are both. Nothing is drawn anywhere
 * else.
 */
import { LAST_PROJECT, hostMatches, pickProject, toMatchPattern } from './shared.js'
import { isExploreTab } from '../explore.js'

const CONFIG = 'qaConfig'
const ON = 'qaOn'
const SEEN = 'qaSeenAt'
const IDS = ['atelier-qa-hook', 'atelier-qa']
let lastSync = 0

/** Everything here needs the worker's way of reaching the daemon, handed in once. */
let deps = null
export function initQa(d) {
  deps = d
}

const patternsOf = (config) => [...new Set((config?.projects ?? []).flatMap((p) => p.domains ?? []))]

/** The person's switch for the button, kept per browser. On by default. */
export async function qaOn() {
  return (await chrome.storage.local.get(ON))[ON] !== false
}

export async function readConfig() {
  return (await chrome.storage.local.get(CONFIG))[CONFIG] ?? null
}

/** Taking a picture of a tab is allowed only with every site, whatever sites the button is on. */
const canCapture = () => chrome.permissions.contains({ origins: ['<all_urls>'] })

/** Which of the sites this browser has been given, and which it has not. A site the
 *  person denied is neither: no button there, and no asking again. */
async function access(patterns) {
  const granted = []
  const missing = []
  const no = (await chrome.storage.local.get('deniedSites')).deniedSites ?? []
  const denied = patterns.filter((p) => no.includes(p))
  for (const p of patterns.filter((p) => !no.includes(p))) {
    ;(await chrome.permissions.contains({ origins: [toMatchPattern(p)] }) ? granted : missing).push(p)
  }
  return { granted, missing, denied }
}

/**
 * Bring the registered scripts into line with the daemon's list and the browser's
 * permissions. Safe to call as often as is useful: it asks the daemon only when it
 * has not lately, and registering the same thing twice is replaced, not doubled.
 */
export async function syncQa({ force = false } = {}) {
  if (!deps) return
  if (!force && Date.now() - lastSync < 60_000) return
  lastSync = Date.now()
  const got = await deps.daemon('/api/qa.config', {})
  let config = null
  if (got.ok) {
    config = got.result
    await chrome.storage.local.set({ [CONFIG]: config })
  } else {
    // Signed out, or the daemon is away: what was known still holds, so the button keeps
    // appearing and can say what is wrong.
    config = await readConfig()
  }
  await register(config)
}

async function register(config) {
  const have = await chrome.scripting.getRegisteredContentScripts({ ids: IDS }).catch(() => [])
  if (have.length) await chrome.scripting.unregisterContentScripts({ ids: have.map((s) => s.id) }).catch(() => {})
  if (!(await qaOn())) return
  const { granted } = await access(patternsOf(config))
  if (!granted.length) return
  const matches = [...new Set(granted.map(toMatchPattern))]
  await chrome.scripting.registerContentScripts([
    { id: IDS[0], matches, js: ['src/content/qa-hook.js'], runAt: 'document_start', world: 'MAIN', allFrames: false, persistAcrossSessions: true },
    { id: IDS[1], matches, js: ['src/content/qa.js'], runAt: 'document_idle', allFrames: false, persistAcrossSessions: true },
  ])
  // A tab that was open before the scripts were registered would show nothing until reloaded.
  for (const tab of await chrome.tabs.query({ url: matches })) {
    try {
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['src/content/qa-hook.js'], world: 'MAIN' })
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['src/content/qa.js'] })
    } catch {
      /* a tab the browser will not script (an error page, a store page) */
    }
  }
}

/** Take the button off every page, now: the person turned it off, or signed out. */
async function hideEverywhere() {
  for (const tab of await chrome.tabs.query({})) chrome.tabs.sendMessage(tab.id, { t: 'qa.hide' }).catch(() => {})
}

export function wireQaListeners() {
  chrome.permissions.onAdded.addListener(() => syncQa({ force: true }))
  chrome.permissions.onRemoved.addListener(() => syncQa({ force: true }))
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes[ON]) syncQa({ force: true }).then(() => (changes[ON].newValue === false ? hideEverywhere() : null))
  })
}

/* ----------------------------------------------------------- the page's half */

const originOf = (url) => {
  try {
    return new URL(url).origin
  } catch {
    return ''
  }
}

/**
 * Tickets live on the dashboard, one click from here: its Tickets page, in the tab that already
 * has the dashboard open or a new one. Opening it counts as having looked.
 */
async function openTickets(ref, projectId) {
  const origin = await deps.backendOrigin()
  if (!origin) return
  await chrome.storage.local.set({ [SEEN]: new Date().toISOString() })
  // At the project's own address, so it opens the right one whichever the dashboard was showing.
  const p = (await readConfig())?.projects?.find((x) => x.id === projectId)
  const url = `${origin}/${p?.owner ? `${p.owner}/${p.slug}` : ''}#tickets${ref ? `/${encodeURIComponent(ref)}` : ''}`
  const open = await chrome.tabs.query({ url: `${origin}/*` }).catch(() => [])
  const existing = open.find((t) => /^\/$|^\/(?!(?:join|reset|verify|account|asset|auth)\/)[a-z0-9-]+\/[a-z0-9-]+$/.test(new URL(t.url).pathname))
  if (existing) {
    await chrome.tabs.update(existing.id, { active: true, url })
    await chrome.windows.update(existing.windowId, { focused: true })
  } else {
    await chrome.tabs.create({ url })
  }
}

/** The project a page's tickets are most likely in, when nobody has said. */
async function projectFor(address) {
  if (!address) return undefined
  const host = new URL(address).host
  const mine = ((await readConfig())?.projects ?? []).filter((p) => hostMatches(host, p.domains ?? []))
  return pickProject(address, mine, ((await chrome.storage.local.get(LAST_PROJECT))[LAST_PROJECT] ?? {})[host]) || mine[0]?.id
}

/** How many of this person's tickets have changed since they last looked. Nothing the first time. */
async function unseen(projects) {
  const since = (await chrome.storage.local.get(SEEN))[SEEN] ?? ''
  if (!since) return 0
  let n = 0
  for (const p of projects) {
    const r = await deps.daemon('/api/tickets.list', { projectId: p.id, mine: true, since, limit: 50 })
    if (r.ok) n += r.result.tickets.length
  }
  return n
}

/**
 * Messages from the in-page button and the pages of the extension. Returns true when
 * it handled one, so the caller can fall through to its own.
 */
export async function handleQa(msg, sender, reply) {
  switch (msg.t) {
    case 'qa.hello': {
      const tabId = sender.tab?.id
      const config = await readConfig()
      const host = String(msg.host ?? '')
      const mine = (config?.projects ?? []).filter((p) => hostMatches(host, p.domains ?? []))
      const base = { show: false, accounts: !!config?.accounts }
      if (!(await qaOn()) || !mine.length) return reply(base)
      if (originOf(sender.tab?.url ?? '') === (await deps.backendOrigin())) return reply(base)
      if (tabId != null && (await isExploreTab(tabId))) return reply(base)
      // Signed out, the button still appears, and offers to sign in: a customer who has not
      // yet would otherwise see nothing and have no way to know there was something to do.
      const signedIn = !config?.accounts || (await deps.hasSession())
      return reply({
        ...base, show: true, signedOut: !signedIn, projects: mine.map((p) => ({ id: p.id, name: p.name, owner: p.owner, slug: p.slug, role: p.role, sites: p.sites ?? p.domains })),
        unseen: signedIn ? await unseen(mine) : 0,
      })
    }
    case 'qa.capture': {
      // A picture of a tab needs the browser's "all sites" permission, or a click on the toolbar icon;
      // a click on the button in the page is neither. Without it the ticket is still filed, and says why.
      if (!(await canCapture())) return reply({ shots: [], noShots: 'permission' })
      try {
        const shot = await chrome.tabs.captureVisibleTab(sender.tab.windowId, { format: 'png' })
        return reply({ shots: await makeShots(shot, msg.viewport, msg.rect) })
      } catch (e) {
        return reply({ shots: [], noShots: String(e?.message || e) })
      }
    }
    case 'qa.submit': {
      // Where it was filed from is what the browser says this tab is on, not what the form was
      // told: the form can be framed by any page, and a ticket is something an agent will act on.
      const at = sender.tab?.url
      if (!at || !/^https?:/.test(at)) return reply({ error: 'Tickets are filed from the page they are about.' })
      const ticket = { ...msg.ticket, url: at, pageTitle: sender.tab.title ?? msg.ticket?.pageTitle ?? '', env: { ...(msg.ticket?.env ?? {}), url: at } }
      const r = await deps.daemon('/api/tickets.create', { projectId: msg.projectId, ...ticket })
      if (r.ok) {
        const last = (await chrome.storage.local.get(LAST_PROJECT))[LAST_PROJECT] ?? {}
        await chrome.storage.local.set({ [LAST_PROJECT]: { ...last, [new URL(at).host]: msg.projectId } })
      }
      return reply(r.ok ? { ok: true, ticket: r.result } : { error: r.error, signIn: !!r.signIn })
    }
    case 'qa.open':
      await openTickets(msg.ref, msg.projectId ?? (await projectFor(sender.tab?.url)))
      return reply({ ok: true })
    case 'qa.signin':
      try {
        await chrome.action.openPopup()
      } catch {
        /* a browser that will not open it from here: the page says to click the icon */
        return reply({ error: 'Click the Atelier icon in the toolbar to sign in.' })
      }
      return reply({ ok: true })
    case 'qa.seen':
      await chrome.storage.local.set({ [SEEN]: new Date().toISOString() })
      return reply({ ok: true })
    case 'qa.voice.open': {
      const url = chrome.runtime.getURL(`src/qa/voice.html?tab=${sender.tab?.id ?? ''}&to=${encodeURIComponent(msg.to ?? '')}`)
      await chrome.windows.create({ url, type: 'popup', width: 360, height: 260 })
      return reply({ ok: true })
    }
    case 'qa.voice.text': {
      // From the voice window to the composer that asked, in the tab that asked.
      if (msg.tab) chrome.tabs.sendMessage(Number(msg.tab), { t: 'qa.voice', text: msg.text, final: !!msg.final, state: msg.state }).catch(() => {})
      return reply({ ok: true })
    }
    case 'panel.qa.status': {
      const config = await readConfig()
      const patterns = patternsOf(config)
      const { granted, missing, denied } = await access(patterns)
      return reply({
        shots: await canCapture(), on: await qaOn(), accounts: !!config?.accounts, projects: config?.projects ?? [], granted, missing, denied,
        unseen: config && (!config.accounts || (await deps.hasSession())) ? await unseen(config.projects) : 0, known: !!config,
      })
    }
    case 'panel.qa.set':
      await chrome.storage.local.set({ [ON]: msg.on !== false })
      return reply({ ok: true })
    case 'panel.qa.sync':
      await syncQa({ force: true })
      return reply({ ok: true })
    default:
      return false
  }
}

/* ---------------------------------------------------------------- pictures */

const toB64 = async (blob) => {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000))
  return btoa(bin)
}

/**
 * What a ticket carries as a picture: the page as the person sees it, with the thing
 * they pointed at outlined, and that thing alone. Cut here, in the worker, because a
 * page's own security policy can forbid the content script from reading a picture back.
 * The outline is drawn on the copy, never on the page.
 */
async function makeShots(dataUrl, viewport, rect) {
  const raw = await (await fetch(dataUrl)).blob()
  const bmp = await createImageBitmap(raw)
  const scale = bmp.width / Math.max(1, viewport?.w || bmp.width)
  const out = []
  if (rect && rect.w > 1 && rect.h > 1) {
    const x = Math.max(0, Math.round(rect.x * scale)), y = Math.max(0, Math.round(rect.y * scale))
    const w = Math.min(bmp.width - x, Math.round(rect.w * scale)), h = Math.min(bmp.height - y, Math.round(rect.h * scale))
    if (w > 1 && h > 1) {
      const c = new OffscreenCanvas(w, h)
      c.getContext('2d').drawImage(bmp, x, y, w, h, 0, 0, w, h)
      out.push({ role: 'element', mime: 'image/png', base64: await toB64(await c.convertToBlob({ type: 'image/png' })) })
    }
  }
  const down = Math.min(1, 1600 / bmp.width)
  const c = new OffscreenCanvas(Math.round(bmp.width * down), Math.round(bmp.height * down))
  const g = c.getContext('2d')
  g.drawImage(bmp, 0, 0, c.width, c.height)
  if (rect && rect.w > 1 && rect.h > 1) {
    g.strokeStyle = '#e5484d'
    g.lineWidth = Math.max(2, Math.round(3 * scale * down))
    g.strokeRect(rect.x * scale * down, rect.y * scale * down, rect.w * scale * down, rect.h * scale * down)
  }
  out.push({ role: 'page', mime: 'image/jpeg', base64: await toB64(await c.convertToBlob({ type: 'image/jpeg', quality: 0.85 })) })
  bmp.close()
  return out
}
