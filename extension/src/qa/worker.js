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
import { LAST_PROJECT, MAX_ELEMENTS, hostMatches, pagePath, pickProject, toMatchPattern } from './shared.js'
import { beginDraft, draftTabs, dropAll, dropDraft, dropPart, getDraft, moveDraft, partName, putPart } from './draft.js'
import { cropOf, pageOf } from './pictures.js'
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
  // A tab's number means nothing after the browser restarts, and a closed tab's draft is nobody's.
  chrome.tabs.onRemoved.addListener((id) => { dropDraft(id).catch(() => {}) })
  chrome.runtime.onStartup.addListener(() => { dropAll().catch(() => {}) })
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
async function openTickets(ref, projectId, answer) {
  const origin = await deps.backendOrigin()
  if (!origin) return
  await chrome.storage.local.set({ [SEEN]: new Date().toISOString() })
  // At the project's own address, so it opens the right one whichever the dashboard was showing.
  const p = (await readConfig())?.projects?.find((x) => x.id === projectId)
  const url = `${origin}/${p?.owner ? `${p.owner}/${p.slug}` : ''}#tickets${ref ? `/${encodeURIComponent(ref)}${answer ? '/reply' : ''}` : ''}`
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
        // A ticket begun before this page loaded is carried on with here, when it can be filed from here.
        draft: signedIn && tabId != null && fits(await getDraft(tabId), mine),
      })
    }
    case 'qa.pick': {
      // Which page it is on is what the browser says this tab is on, never what the page or the form
      // says: a ticket is something an agent will act on.
      const { id: tab, url, title, windowId } = sender.tab ?? {}
      if (!/^https?:/.test(url ?? '')) return reply({ error: 'Tickets are filed from the page they are about.' })
      // A picture of a tab needs the browser's "all sites" permission, or a click on the toolbar icon;
      // a click on the button in the page is neither. Without it the ticket is still filed, and says why.
      let view = null
      let noShots = ''
      if (await canCapture()) {
        try {
          const blob = await (await fetch(await chrome.tabs.captureVisibleTab(windowId, { format: 'png' }))).blob()
          view = { blob, x: msg.scroll.x, y: msg.scroll.y, w: msg.viewport.w, h: msg.viewport.h }
        } catch (e) {
          noShots = String(e?.message || e)
        }
      } else noShots = 'permission'
      const was = msg.start ? null : await getDraft(tab)
      if (!was) await beginDraft(tab)
      const picks = was?.picks ?? []
      if (picks.length >= MAX_ELEMENTS) return reply({ error: `A ticket takes up to ${MAX_ELEMENTS} elements.` })
      const part = partName('pick')
      const page = pageKey(url)
      const before = picks.filter((p) => p.page === page).at(-1)
      await putPart(tab, part, {
        page, url, title: title ?? '', selection: msg.selection ?? null, rect: msg.rect ?? null, env: { ...msg.env, url }, errors: msg.errors ?? [],
        view, noShots, state: (msg.joins && before?.state) || part,
      })
      return reply({ ok: true })
    }
    case 'qa.draft': {
      const d = sender.tab && (await getDraft(sender.tab.id))
      return reply({ draft: d ? { ...(await drawn(d)), ...(msg.files ? {} : { files: [] }) } : null })
    }
    case 'qa.draft.save':
      if (sender.tab) await putPart(sender.tab.id, 'form', msg.form)
      return reply({ ok: true })
    case 'qa.draft.file':
      if (sender.tab) await putPart(sender.tab.id, `file/${msg.id}`, msg.file)
      return reply({ ok: true })
    case 'qa.draft.remove':
      if (sender.tab && /^(pick|file)\//.test(msg.part)) await dropPart(sender.tab.id, msg.part)
      return reply({ ok: true })
    case 'qa.draft.drop':
      if (sender.tab) await dropDraft(sender.tab.id)
      return reply({ ok: true })
    case 'qa.elsewhere':
      return reply({ found: sender.tab ? (await otherDraft(sender.tab)) !== null : false })
    case 'qa.take': {
      // The ticket being written in another tab goes on in this one, and its form there closes.
      const from = sender.tab ? await otherDraft(sender.tab) : null
      if (from === null) return reply({ error: 'That ticket is no longer open.' })
      await chrome.tabs.sendMessage(from, { t: 'qa.moved' }).catch(() => {})
      await moveDraft(from, sender.tab.id)
      return reply({ ok: true })
    }
    case 'qa.submit': {
      const at = sender.tab?.url
      if (!at || !/^https?:/.test(at)) return reply({ error: 'Tickets are filed from the page they are about.' })
      const { html, errors, ...said } = msg.ticket
      const d = await drawn((await getDraft(sender.tab.id)) ?? { form: {}, picks: [], files: [] })
      const first = d.picks[0]
      const pointed = d.picks.filter((p) => p.selection)
      const elements = pointed.map(({ selection, url, title }) => ({ ...selection, ...(html ? {} : { html: undefined }), url, pageTitle: title }))
      const screenshots = [
        ...pointed.flatMap((p, i) => (p.shot ? [{ role: 'element', element: i, url: p.url, ...p.shot }] : [])),
        ...d.pages.flatMap((p) => (p.shot ? [{ role: 'page', url: p.url, ...p.shot }] : [])),
      ]
      const url = first?.url ?? at
      const r = await deps.daemon('/api/tickets.create', {
        ...said, projectId: msg.projectId, url, pageTitle: first?.title ?? sender.tab.title ?? '', elements, screenshots,
        env: first?.env ?? { url }, errors: errors ? d.errors : [],
      })
      if (r.ok) {
        await dropDraft(sender.tab.id)
        const last = (await chrome.storage.local.get(LAST_PROJECT))[LAST_PROJECT] ?? {}
        const hosts = [url, ...d.picks.map((p) => p.url)].map((u) => new URL(u).host)
        await chrome.storage.local.set({ [LAST_PROJECT]: { ...last, ...Object.fromEntries(hosts.map((h) => [h, msg.projectId])) } })
      }
      return reply(r.ok ? { ok: true, ticket: r.result } : { error: r.error, signIn: !!r.signIn })
    }
    case 'qa.open':
      await openTickets(msg.ref, msg.projectId ?? (await projectFor(sender.tab?.url)), !!msg.answer)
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

/* ------------------------------------------------------- the ticket so far */

/** The same page: its address without a fragment, unless the fragment is what the site navigates by. */
function pageKey(url) {
  const u = new URL(url)
  return u.origin + u.pathname + u.search + (/^#!?\//.test(u.hash) ? u.hash : '')
}

/** Whether one of these projects takes tickets from every page the draft is about. */
function fits(draft, projects) {
  if (!draft) return false
  const hosts = draft.picks.map((p) => new URL(p.url).host)
  return projects.some((p) => hosts.every((h) => hostMatches(h, p.domains ?? [])))
}

/** Another tab whose ticket could go on in this one; null when there is none. */
async function otherDraft(tab) {
  const mine = ((await readConfig())?.projects ?? []).filter((p) => hostMatches(new URL(tab.url).host, p.domains ?? []))
  for (const id of (await draftTabs()).reverse()) {
    if (id !== tab.id && fits(await getDraft(id), mine)) return id
  }
  return null
}

/** The draft as it is shown and as it is filed: each thing pointed at with its picture and number, each page once. */
async function drawn(draft) {
  const several = draft.picks.filter((p) => p.selection).length > 1
  let n = 0
  const picks = draft.picks.map((p) => ({ ...p, no: several && p.selection ? ++n : 0 }))
  const keys = [...new Set(picks.map((p) => p.page))]
  const [shots, pages] = await Promise.all([
    Promise.all(picks.map((p) => (p.selection ? cropOf(p) : null))),
    Promise.all(keys.map(async (key) => {
      const on = picks.filter((p) => p.page === key)
      return { url: on[0].url, path: pagePath(on[0].url), shot: await pageOf(on) }
    })),
  ])
  // Each pick has what its page had logged by then, so the same error is in several.
  const errors = new Map()
  for (const p of picks) for (const e of p.errors) errors.set(JSON.stringify([p.page, e]), pages.length > 1 ? { ...e, page: pagePath(p.url) } : e)
  return {
    form: draft.form, files: draft.files, pages, errors: [...errors.values()].slice(-50), noShots: picks.find((p) => p.noShots)?.noShots ?? '',
    picks: picks.map((p, i) => ({ id: p.id, no: p.no, url: p.url, title: p.title, env: p.env, selection: p.selection, page: keys.indexOf(p.page), shot: shots[i] })),
  }
}
