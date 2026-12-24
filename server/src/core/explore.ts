/**
 * An agent exploring the browser freely.
 *
 * Recorded workflows are what an agent can *repeat*; this is what it can do the
 * first time. It opens pages in tab groups of its own, reads them, clicks and
 * types, and comes back to the same tab on a later turn by the name it gave it.
 *
 * Nothing here limits what the agent may do in the browser; the limits belong to
 * the agent and its model. What is decided here is only bookkeeping:
 *
 *   • What the agent has open is a record in the daemon, kept by a name the agent
 *     chose, so "go back to the pricing page" is a lookup and not a search.
 *   • Any tab in the browser can be taken up under a name (browser_tabs lists
 *     them, attach names one), and any address can be opened.
 *   • The person has a switch in the browser that turns exploring off. A daemon
 *     that asks while it is off is told so, in words that say who has to do what.
 */
import * as repo from '../db/repo.ts'
import * as store from '../db/exploreRepo.ts'
import { RemoteError, type Client, type Hub } from '../ws/hub.ts'
import * as assets from './assets.ts'

export const COLORS = ['grey', 'blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan', 'orange']

export class ExploreError extends Error {
  readonly code: string
  constructor(message: string, code = 'failed') {
    super(message)
    this.name = 'ExploreError'
    this.code = code
  }
}

/** Tool name → what the browser is asked to do, for everything that happens in a tab. */
const TAB_OPS: Record<string, string> = {
  navigate: 'tab.navigate', focus: 'tab.focus',
  read: 'page.read', text: 'page.text', find: 'page.find', selectors: 'page.selectors', click: 'page.click', hover: 'page.hover',
  type: 'page.type', key: 'page.key', fill: 'page.fill', scroll: 'page.scroll', drag: 'page.drag',
  screenshot: 'page.screenshot', eval: 'page.eval', console: 'page.console', network: 'page.network', networkbody: 'page.networkBody', download: 'page.download',
  gifstart: 'gif.start', gifstop: 'gif.stop', giftake: 'gif.take', gifclear: 'gif.clear',
  wait: 'page.wait', resize: 'page.resize', upload: 'page.upload', dialog: 'page.dialog',
}

/** Operations that wait on the page and so are given longer than the default. */
const SLOW: Record<string, number> = { navigate: 70_000, wait: 130_000, screenshot: 40_000, giftake: 120_000 }
const MAX_UPLOAD = 8 * 1024 * 1024

/* ---------------------------------------------------------------- helpers */

export function normaliseUrl(raw: unknown): string {
  let u = String(raw ?? '').trim()
  if (!u) throw new ExploreError('a url is needed')
  if (/^about:/i.test(u)) return u
  if (!/^[a-z][a-z0-9+.-]*:/i.test(u) || /^[a-z0-9.-]+:\d+(\/|$)/i.test(u)) {
    // A bare address on this machine or a private network is a dev server, which speaks http.
    const host = u.split(/[/?#]/)[0]!.replace(/:\d+$/, '').toLowerCase()
    const local = host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host === '[::1]' ||
      /^(127|10)\./.test(host) || /^192\.168\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host) || host === '0.0.0.0'
    u = (local ? 'http://' : 'https://') + u
  }
  let parsed: URL
  try {
    parsed = new URL(u)
  } catch {
    throw new ExploreError(`"${raw}" is not an address`)
  }
  // Any scheme the browser can open is the agent's to open. What cannot be driven
  // (the browser's own pages) is refused by the browser, with its own words.
  return parsed.href
}

const validHandle = (h: string): string => {
  if (!/^[A-Za-z0-9._-]{1,40}$/.test(h)) throw new ExploreError('a tab name is letters, digits, dot, dash and underscore, up to 40')
  return h
}

function freshHandle(projectId: string, url: string): string {
  let base = 'tab'
  try {
    base = new URL(url).hostname.replace(/^www\./, '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) || 'tab'
  } catch { /* about:blank */ }
  let name = base
  for (let i = 2; store.getTab(projectId, name); i++) name = `${base}-${i}`
  return name
}

function clientFor(hub: Hub, profileId: string | null, want?: string, owner?: string | null): Client {
  if (profileId) {
    const c = hub.connected().find((x) => x.profileId === profileId)
    if (!c) throw new ExploreError('The browser that holds this tab is not connected. Open it again, or use explore_open to open the page afresh.', 'disconnected')
    if (!c.explore) throw offError()
    return c
  }
  const all = hub.connected()
  if (!all.length) throw new ExploreError('No browser is connected. Load the Atelier extension in Chrome (dashboard → Connect → Browser).', 'no_browser')
  if (want) {
    const w = want.trim().toLowerCase()
    const named = all.filter((c) => c.profileId.toLowerCase() === w || c.label.toLowerCase() === w)
    if (!named.length) {
      throw new ExploreError(`No connected browser is called "${want}". Connected: ${all.map((c) => `"${c.label}"`).join(', ')} (explore_browsers lists them).`, 'no_browser')
    }
    if (named.length > 1) throw new ExploreError(`More than one browser is called "${want}"; use its id from explore_browsers.`, 'no_browser')
    if (!named[0]!.explore) throw new ExploreError(`Exploring is off in "${named[0]!.label}". The person has to turn on Web exploring in that browser's Atelier popup, under Settings.`, 'not_allowed')
    return named[0]!
  }
  // An agent that belongs to a person drives that person's browser unless it names another.
  // Exploring is on by default, so "the first browser that allows it" would otherwise be
  // whichever teammate's connected first, and their tabs would be driven with nobody there
  // to have agreed. Naming a browser (explore_browsers lists them) is how to reach one.
  if (owner) {
    const mine = all.filter((c) => c.accountId === owner)
    if (!mine.length) {
      throw new ExploreError(`None of your own browsers is connected. Connected: ${all.map((c) => `"${c.label}"`).join(', ')}; name one with browser (explore_browsers lists them).`, 'no_browser')
    }
    const own = mine.find((c) => c.explore)
    if (!own) throw offError()
    return own
  }
  const allowed = all.find((c) => c.explore)
  if (!allowed) throw offError()
  return allowed
}
const offError = () =>
  new ExploreError('Exploring is off in this browser. Ask the person to open the Atelier popup and turn on Web exploring under Settings, then try again.', 'not_allowed')

function ensureGroup(projectId: string, name: string, color?: string) {
  const clean = name.trim().slice(0, 60)
  if (!clean) throw new ExploreError('a group needs a name')
  if (color && !COLORS.includes(color)) throw new ExploreError(`a colour is one of ${COLORS.join(', ')}`)
  return store.getGroup(projectId, clean) ?? store.saveGroup({ projectId, name: clean, color: color ?? 'blue' })
}

const summary = (t: store.ExploreTab) => ({
  tab: t.handle, status: t.status, group: t.groupName, url: t.url, title: t.title, note: t.note,
})

async function ask<T>(hub: Hub, client: Client, op: string, args: Record<string, unknown>, timeout?: number): Promise<T> {
  try {
    return await hub.request<T>(client, op, args, timeout)
  } catch (e) {
    if (e instanceof RemoteError) throw new ExploreError(e.message, e.code)
    throw e
  }
}

interface TabResult { tabId: number; groupId?: number | null; url?: string; title?: string }

function record(projectId: string, handle: string, client: Client, r: TabResult, extra: Partial<store.ExploreTab> = {}) {
  // A browser reuses tab ids across restarts. A record still holding this id is
  // about a tab that no longer exists, and left open it would send the next
  // command aimed at it to this one.
  const stale = store.tabByBrowserId(client.profileId, r.tabId)
  if (stale && !(stale.projectId === projectId && stale.handle === handle)) {
    store.saveTab({ projectId: stale.projectId, handle: stale.handle, profileId: stale.profileId, status: 'closed', tabId: null })
  }
  return store.saveTab({
    projectId, handle, profileId: client.profileId, tabId: r.tabId, status: 'open',
    ...(r.url !== undefined ? { url: r.url } : {}), ...(r.title !== undefined ? { title: r.title } : {}), ...extra,
  })
}

function remember(projectId: string, name: string | null, client: Client, groupId: number | null | undefined) {
  if (!name || groupId == null) return
  const g = store.getGroup(projectId, name)
  if (g) store.saveGroup({ projectId, name: g.name, profileId: client.profileId, groupId })
}

/* ------------------------------------------------------------- operations */

export async function runExplore(hub: Hub, projectId: string, op: string, a: Record<string, any>, owner: string | null = null): Promise<unknown> {
  switch (op) {
    case 'tabs':
      return {
        tabs: store.listTabs(projectId).map(summary),
        groups: store.listGroups(projectId).map((g) => ({
          group: g.name, color: g.color, collapsed: g.collapsed,
          tabs: store.listTabs(projectId, false).filter((t) => t.groupName?.toLowerCase() === g.name.toLowerCase()).map((t) => t.handle),
        })),
      }

    case 'browsers': {
      const open = store.listTabs(projectId, false).filter((t) => t.status === 'open')
      return {
        browsers: hub.connected().map((c) => ({
          id: c.profileId, label: c.label, browser: c.browser, version: c.version, explore: c.explore,
          tabs: open.filter((t) => t.profileId === c.profileId).length,
        })),
      }
    }

    case 'browser_tabs': {
      const client = clientFor(hub, null, a.browser ? String(a.browser) : undefined, owner)
      const r = await ask<{ tabs: any[] }>(hub, client, 'tab.list', {})
      const named = store.listTabs(projectId, false).filter((t) => t.status === 'open' && t.profileId === client.profileId)
      return {
        browser: client.label,
        tabs: r.tabs.map((t) => ({ ...t, name: named.find((n) => n.tabId === t.tabId)?.handle ?? null })),
      }
    }

    case 'attach': {
      const client = clientFor(hub, null, a.browser ? String(a.browser) : undefined, owner)
      const tabId = Number(a.tab_id)
      if (!Number.isInteger(tabId)) throw new ExploreError('give tab_id, a number from explore_browser_tabs')
      const had = store.tabByBrowserId(client.profileId, tabId)
      if (had && had.status === 'open' && had.projectId === projectId) return summary(had)
      const r = await ask<TabResult>(hub, client, 'tab.attach', { tabId })
      const handle = a.tab ? validHandle(String(a.tab)) : freshHandle(projectId, r.url ?? '')
      return summary(record(projectId, handle, client, r, { groupName: null }))
    }

    case 'note': {
      const t = need(projectId, a.tab)
      return summary(store.saveTab({ projectId, handle: t.handle, profileId: t.profileId, note: String(a.note ?? '').slice(0, 500) || null }))
    }

    case 'open': {
      const url = normaliseUrl(a.url)
      const existing = a.tab ? store.getTab(projectId, validHandle(String(a.tab))) : null
      const handle = a.tab ? validHandle(String(a.tab)) : freshHandle(projectId, url)
      const groupName = a.group ? String(a.group).trim() : (existing?.groupName ?? null)
      const group = groupName ? ensureGroup(projectId, groupName, a.color) : null
      const note = a.note !== undefined ? String(a.note).slice(0, 500) : undefined

      // A name that is already open means "go there": navigate the tab that has it.
      if (existing?.status === 'open' && existing.tabId != null) {
        try {
          const client = clientFor(hub, existing.profileId)
          const r = await ask<TabResult>(hub, client, 'tab.navigate', { tabId: existing.tabId, url, focus: a.focus !== false }, SLOW.navigate)
          return { ...summary(record(projectId, handle, client, r, { groupName, ...(note !== undefined ? { note } : {}) })), reused: true }
        } catch (e) {
          if (!(e instanceof ExploreError) || e.code !== 'tab_gone') throw e
        }
      }

      const client = clientFor(hub, null, a.browser ? String(a.browser) : undefined, owner)
      const live = group && group.profileId === client.profileId ? group.groupId : null
      const r = await ask<TabResult>(hub, client, 'tab.open', {
        url, focus: a.focus !== false, group: group ? { name: group.name, color: group.color, groupId: live } : null,
      }, SLOW.navigate)
      remember(projectId, groupName, client, r.groupId)
      return summary(record(projectId, handle, client, r, { groupName, ...(note !== undefined ? { note } : {}) }))
    }

    case 'close': {
      const handles: string[] = [...(Array.isArray(a.tabs) ? a.tabs : []), ...(a.tab ? [a.tab] : [])]
      if (a.group) {
        const g = String(a.group).toLowerCase()
        for (const t of store.listTabs(projectId, false)) if (t.groupName?.toLowerCase() === g) handles.push(t.handle)
      }
      if (!handles.length) throw new ExploreError('name the tabs to close, or a group')
      const closed: string[] = []
      const released: string[] = []
      for (const h of [...new Set(handles)]) {
        const t = need(projectId, h)
        if (t.status === 'open' && t.tabId != null) {
          try {
            const res = await ask<{ released?: boolean }>(hub, clientFor(hub, t.profileId), 'tab.close', { tabId: t.tabId, shut: a.shut === true })
            if (res?.released) released.push(t.handle)
          } catch (e) {
            if (!(e instanceof ExploreError) || (e.code !== 'tab_gone' && e.code !== 'disconnected')) throw e
          }
        }
        store.saveTab({ projectId, handle: t.handle, profileId: t.profileId, status: 'closed', tabId: null })
        closed.push(t.handle)
      }
      return { closed, released }
    }

    case 'group': {
      const name = String(a.name ?? '').trim()
      const was = store.getGroup(projectId, name)
      if (a.color && !COLORS.includes(a.color)) throw new ExploreError(`a colour is one of ${COLORS.join(', ')}`)
      let g = was ?? ensureGroup(projectId, name, a.color)
      if (a.rename && String(a.rename).trim() !== g.name) {
        const to = String(a.rename).trim()
        if (store.getGroup(projectId, to)) throw new ExploreError(`there is already a group called "${to}"`)
        store.renameGroup(projectId, g.name, to)
        g = store.getGroup(projectId, to)!
      }
      g = store.saveGroup({
        projectId, name: g.name, ...(a.color ? { color: a.color } : {}),
        ...(typeof a.collapsed === 'boolean' ? { collapsed: a.collapsed } : {}),
      })
      // If the browser has it on screen, change it there too.
      if (g.groupId != null && g.profileId) {
        try {
          await ask(hub, clientFor(hub, g.profileId), 'group.update', { groupId: g.groupId, title: g.name, color: g.color, collapsed: g.collapsed })
        } catch (e) {
          if (!(e instanceof ExploreError) || !['tab_gone', 'group_gone', 'disconnected'].includes(e.code)) throw e
        }
      }
      return { group: g.name, color: g.color, collapsed: g.collapsed, shown: g.groupId != null }
    }

    case 'move': {
      const t = need(projectId, a.tab)
      if (t.status !== 'open' || t.tabId == null) throw new ExploreError(`"${t.handle}" is closed`, 'closed')
      const client = clientFor(hub, t.profileId)
      const group = a.group ? ensureGroup(projectId, String(a.group)) : null
      const live = group && group.profileId === client.profileId ? group.groupId : null
      const r = await ask<{ groupId: number | null }>(hub, client, 'tab.move', {
        tabId: t.tabId, group: group ? { name: group.name, color: group.color, groupId: live } : null,
      })
      remember(projectId, group?.name ?? null, client, r.groupId)
      return summary(store.saveTab({ projectId, handle: t.handle, profileId: t.profileId, groupName: group?.name ?? null }))
    }
  }

  // Everything else is something to do inside one tab.
  const extOp = TAB_OPS[op]
  if (!extOp) throw new ExploreError(`no such explore operation: ${op}`)
  const t = need(projectId, a.tab)
  if (t.status !== 'open' || t.tabId == null) {
    throw new ExploreError(`"${t.handle}" was closed. Use explore_open with tab "${t.handle}" to open it again${t.url ? ` at ${t.url}` : ''}.`, 'closed')
  }
  const client = clientFor(hub, t.profileId)
  const { tab: _ignored, ...args } = a
  if (op === 'download') args.url = normaliseUrl(args.url)
  if (op === 'navigate') {
    if (args.url) args.url = normaliseUrl(args.url)
    else if (!['back', 'forward', 'reload'].includes(String(args.action))) throw new ExploreError('give a url, or action back, forward or reload')
  }
  if (op === 'upload') {
    const ids: string[] = Array.isArray(args.assets) ? args.assets.map(String) : args.asset ? [String(args.asset)] : []
    if (!ids.length) throw new ExploreError('give asset (an id from list_assets) or assets (several)')
    if (ids.length > 10) throw new ExploreError('up to 10 files at once')
    let total = 0
    args.files = ids.map((id) => {
      const asset = repo.getProjectAsset(id, projectId)
      if (!asset) throw new ExploreError(`asset ${id} is not in this project — explore_upload takes ids from list_assets`)
      total += asset.bytes
      if (asset.bytes > MAX_UPLOAD || total > MAX_UPLOAD * 3) {
        throw new ExploreError(`uploads are limited to ${MAX_UPLOAD / 1024 ** 2} MB a file and ${(MAX_UPLOAD * 3) / 1024 ** 2} MB together`)
      }
      const ext = (asset.mime.split('/')[1] ?? 'bin').replace(/[^a-z0-9]/gi, '').slice(0, 5) || 'bin'
      return { name: `${asset.id.slice(0, 8)}.${ext}`, mime: asset.mime, base64: assets.read(asset).toString('base64') }
    })
    delete args.asset
    delete args.assets
  }

  let data: any
  try {
    data = await ask<any>(hub, client, extOp, { tabId: t.tabId, ...args }, SLOW[op])
  } catch (e) {
    if (e instanceof ExploreError && e.code === 'tab_gone') {
      store.saveTab({ projectId, handle: t.handle, profileId: t.profileId, status: 'closed', tabId: null })
      throw new ExploreError(`"${t.handle}" was closed in the browser. Use explore_open with tab "${t.handle}" to open it again${t.url ? ` at ${t.url}` : ''}.`, 'closed')
    }
    throw e
  }
  if (data?.tab) store.saveTab({ projectId, handle: t.handle, profileId: t.profileId, url: data.tab.url, title: data.tab.title })

  if (op === 'giftake' && data?.frames) {
    const { encodeGif } = await import('./gif.ts')
    const out = encodeGif(data.frames.map((f: { png: string }) => Buffer.from(f.png, 'base64')), {
      frameMs: Math.min(Math.max(Number(a.frame_ms) || 800, 100), 5000),
    })
    const saved = assets.store(out.gif, {
      mime: 'image/gif', description: a.description ? String(a.description) : `Recording of ${t.title || t.url || t.handle}`,
    }, projectId)
    return { assetId: saved.id, frames: out.frames, width: out.width, height: out.height, bytes: out.gif.length, full: data.full, skipped: data.skipped }
  }

  if (op === 'download' && data?.base64) {
    const saved = assets.store(Buffer.from(data.base64, 'base64'), {
      mime: data.mime, description: a.description ? String(a.description) : `Downloaded from ${String(args.url).slice(0, 200)}`,
    }, projectId)
    return { assetId: saved.id, mime: data.mime, size: data.size, status: data.status }
  }

  if (op === 'screenshot' && data?.base64) {
    let assetId: string | undefined
    if (a.save) {
      const saved = assets.store(Buffer.from(data.base64, 'base64'), {
        mime: data.mime, description: a.description ? String(a.description) : `Screenshot of ${data.tab?.title || t.title || t.url}`,
      }, projectId)
      assetId = saved.id
    }
    return { ...data, assetId }
  }
  return data
}

function need(projectId: string, handle: unknown): store.ExploreTab {
  const h = String(handle ?? '')
  if (!h) throw new ExploreError('say which tab — its name from explore_tabs')
  const t = store.getTab(projectId, h)
  if (!t) {
    const names = store.listTabs(projectId).map((x) => x.handle)
    throw new ExploreError(`No tab called "${h}".${names.length ? ` This project has: ${names.join(', ')}.` : ' Open one with explore_open.'}`, 'no_tab')
  }
  return t
}

/** Keep the record true when the person closes or navigates a tab themselves. */
export function watchExplore(hub: Hub): void {
  hub.onMessage((msg, client) => {
    if (msg.t !== 'explore.tab') return

    // The browser says a page the agent is on opened another one. It joins the
    // opener's project and group under a name of its own.
    if (msg.opener != null) {
      const parent = store.tabByBrowserId(client.profileId, msg.opener)
      if (!parent) return
      let handle = `${parent.handle}-popup`
      for (let i = 2; store.getTab(parent.projectId, handle); i++) handle = `${parent.handle}-popup-${i}`
      store.saveTab({
        projectId: parent.projectId, handle, profileId: client.profileId, tabId: msg.tabId, status: 'open',
        groupName: parent.groupName, url: msg.url ?? '', title: msg.title ?? '', note: `opened by ${parent.handle}`,
      })
      return
    }
    // The person handed over a tab of their own, from the popup. It goes into the
    // project on screen, ungrouped, and is the agent's to use until taken back.
    if (msg.adopted) {
      const projectId = repo.activeProject().id
      const handle = freshHandle(projectId, msg.url ?? '')
      store.saveTab({
        projectId, handle, profileId: client.profileId, tabId: msg.tabId, status: 'open',
        url: msg.url ?? '', title: msg.title ?? '', note: 'handed over from your browser',
      })
      return
    }
    const t = store.tabByBrowserId(client.profileId, msg.tabId)
    if (!t) return
    if (msg.gone) store.saveTab({ projectId: t.projectId, handle: t.handle, profileId: t.profileId, status: 'closed', tabId: null })
    else {
      store.saveTab({
        projectId: t.projectId, handle: t.handle, profileId: t.profileId,
        ...(msg.url !== undefined ? { url: msg.url } : {}), ...(msg.title !== undefined ? { title: msg.title } : {}),
      })
    }
  })
}
