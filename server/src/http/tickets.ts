/**
 * Tickets: what a person files from a page, and what an agent does about it.
 *
 * Filing is a person's act, from a page, so `tickets.create` refuses an agent.
 * Everything after that is shared: a person or an agent reads, comments and moves
 * a ticket on, and every change records who made it. A reporter — a customer or a
 * tester outside the team — reaches only the tickets they filed, and may only shut
 * or reopen those.
 */
import * as repo from '../db/repo.ts'
import * as accounts from '../db/accounts.ts'
import * as store from '../db/tickets.ts'
import { markRead, wasNotified } from '../db/notifications.ts'
import { changed } from './apps.ts'
import * as assets from '../core/assets.ts'
import { displayTitle, hostMatches, hostOf, isKind, isPriority, normalisePattern, normaliseSite, pagePath, siteHost, ticketTags } from '../core/tickets.ts'
import { roleFor, type Caller } from './accounts.ts'
import type { Role } from '../core/auth.ts'

const missing = (name: string) => {
  throw new Error(`${name} is required`)
}

const MAX_SHOT = 8 * 1024 * 1024
const MAX_JSON = 200_000
/** What a person may attach to one ticket. The form says the same (extension/src/qa/shared.js). */
export const MAX_FILES = 10
export const MAX_FILES_BYTES = 25 * 1024 * 1024
/** A comment on one file, in characters. */
export const MAX_NOTE = 500
/** How many things one ticket may point at, and so how many pictures: one of each, and of each page. */
export const MAX_ELEMENTS = 10
const MAX_SHOTS = MAX_ELEMENTS * 2
/** One message to the person who filed a ticket. */
const MAX_MESSAGE = 4000
/** Room for those files and the pictures, once written as base64. */
export const TICKET_BODY = 64 * 1024 * 1024

/** A file's name as it is kept: the last part of a path, with nothing that breaks a line. */
const fileName = (v: unknown) => String(v ?? '').split(/[\\/]/).pop()!.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '').trim().slice(0, 200) || 'file'

/** A ticket as it is shown: the title it has or the one composed for it, and what a screenshot is called. */
export function ticketView(t: store.Ticket) {
  const title = displayTitle(t)
  return {
    id: t.id, number: t.number, ref: `T-${t.number}`, kind: t.kind, status: t.status, priority: t.priority,
    title: title.text, titleStandingIn: title.standingIn, written: t.title, description: t.description,
    url: t.url, pageTitle: t.pageTitle, host: t.host, selection: t.selection, elements: t.elements, env: t.env, errors: t.errors,
    screenshots: t.screenshots,
    files: t.files.flatMap((f) => {
      const a = repo.getProjectAsset(f.assetId, t.projectId)
      return a ? [{ ...f, mime: a.mime, bytes: a.bytes }] : []
    }),
    reporter: t.reporter, reporterId: t.reporterId, assignee: t.assignee,
    createdAt: t.createdAt, updatedAt: t.updatedAt, archivedAt: t.archivedAt,
  }
}

/** A project's sites as an admin wrote them, and their hosts alone, which is what a browser gives permission for. */
const sitesOf = (projectId: string) => {
  const sites = store.qaDomains(projectId)
  return { sites, domains: [...new Set(sites.map(siteHost))] }
}

type Who = { kind: 'person' | 'agent'; id: string | null; name: string; role: Role | null; accountId: string | null }

function whoIs(caller: Caller | undefined, projectId: string, said?: unknown): Who {
  if (caller?.kind === 'account') {
    return { kind: 'person', id: caller.account.id, name: caller.account.name, role: roleFor(caller, projectId), accountId: caller.account.id }
  }
  if (caller?.kind === 'agent') {
    const owner = caller.accountId ? accounts.getAccount(caller.accountId) : null
    return { kind: 'agent', id: caller.accountId, name: owner ? `${owner.name}'s agent` : 'an agent', role: 'user', accountId: caller.accountId }
  }
  // Before accounts exist nobody is signed in: a person says who they are, or is left unnamed.
  return { kind: 'person', id: null, name: String(said ?? '').trim().slice(0, 80) || 'Someone', role: 'admin', accountId: null }
}

/** A ticket this person may reach: in the project, and for a reporter, their own. */
function reach(id: unknown, who: Who): store.Ticket {
  const project = repo.activeProject()
  const t = store.findTicket(project.id, id ?? missing('id'))
  if (!t || (who.role === 'reporter' && t.reporterId !== who.accountId)) throw new Error('no such ticket')
  return t
}

/** Only the person who filed it. Not an admin, and not that person's agent. */
const filedBy = (t: store.Ticket, who: Who) => who.kind === 'person' && t.reporterId === who.accountId

/** What the person who filed it may do from where they read it: take it back until it is
 *  moved, and answer whoever is working on it after that, or as soon as an agent has written to them. */
const owned = (t: store.Ticket, who: Who) => {
  const mine = filedBy(t, who), untouched = mine && store.neverMoved(t)
  return { canDelete: untouched, canComment: mine && (!untouched || wasNotified(t.id)) }
}

const list = (v: unknown): string[] => (Array.isArray(v) ? v : v === undefined || v === null || v === '' ? [] : [v]).map(String)

function projectCards(caller: Caller | undefined) {
  if (caller?.kind === 'account') return accounts.projectsOf(caller.account.id).map(({ project, role }) => ({ id: project.id, name: project.name, slug: project.slug, owner: project.owner, role }))
  if (caller?.kind === 'agent') return []
  return repo.listProjects().map((p) => ({ id: p.id, name: p.name, slug: p.slug, owner: p.owner, role: 'admin' as Role }))
}

function teamOnly(caller: Caller | undefined) {
  if (caller?.kind === 'agent') throw new Error('the board\'s columns are arranged by a person')
}

export const ticketRoutes: Record<string, (body: any, deps: any, caller?: Caller) => unknown> = {
  /** What the extension needs to draw the button: every project this person is in, with its sites and their role there. */
  '/api/qa.config': (_b, _d, caller) => {
    if (caller?.kind === 'agent') throw new Error('this is for the browser extension')
    return {
      accounts: accounts.accountsExist(),
      projects: projectCards(caller).map((p) => ({ ...p, ...sitesOf(p.id) })),
    }
  },

  '/api/qa.domains.get': () => sitesOf(repo.activeProject().id),

  '/api/qa.domains.set': (b) => {
    const id = repo.activeProject().id
    // `sites` is the list as it will be. `domains` is hosts only, from an extension that knows no other
    // kind: it says which hosts, and what is already known about the parts of each is kept.
    const whole = Array.isArray(b?.sites)
    const had = store.qaDomains(id)
    const patterns: string[] = []
    for (const raw of whole ? b.sites : Array.isArray(b?.domains) ? b.domains : missing('sites')) {
      const n = whole ? normaliseSite(raw) : normalisePattern(raw)
      if ('error' in n) throw new Error(n.error)
      const parts = whole ? [] : had.filter((s) => siteHost(s) === n.pattern)
      patterns.push(...(parts.length ? parts : [n.pattern]))
    }
    store.setQaDomains(id, patterns)
    return sitesOf(id)
  },

  '/api/tickets.create': (b, _d, caller) => {
    if (caller?.kind === 'agent') throw new Error('tickets are filed by a person, from a page')
    const project = repo.activeProject()
    const who = whoIs(caller, project.id, b?.reporterName)
    const url = String(b?.url ?? missing('url'))
    let host = ''
    try {
      host = new URL(url).host
    } catch {
      throw new Error('url is not an address')
    }
    const { domains } = sitesOf(project.id)
    /** An address this project takes tickets from; every page a ticket shows has to be one. */
    const onSite = (address: string) => {
      const h = hostOf(address)
      if (!h) throw new Error(`${address.slice(0, 80)} is not an address`)
      if (!hostMatches(h, domains)) throw new Error(`${h} is not one of this project's QA sites. An admin can add it in the extension popup or the project settings.`)
      return address
    }
    onSite(url)
    const kind = isKind(b?.kind) ? b.kind : 'bug'
    const title = String(b?.title ?? '').trim().slice(0, 200)
    const description = String(b?.description ?? '').trim().slice(0, 20_000)
    if (!title && !description && !b?.selection && !(Array.isArray(b?.elements) && b.elements.length) && !(Array.isArray(b?.files) && b.files.length)) throw new Error('say something about it, or point at something')
    const env = b?.env && typeof b.env === 'object' ? b.env : {}
    const errors = Array.isArray(b?.errors) ? b.errors.slice(0, 50) : []
    // One element, as it was before there could be several, or all of them with the page each is on.
    const pointed = (Array.isArray(b?.elements) ? b.elements : [b?.selection]).filter((e: unknown) => e && typeof e === 'object')
    if (pointed.length > MAX_ELEMENTS) throw new Error(`a ticket points at up to ${MAX_ELEMENTS} elements`)
    const elements = pointed.map((e: any) => ({ ...e, url: onSite(String(e.url ?? url)), pageTitle: String(e.pageTitle ?? b?.pageTitle ?? '').slice(0, 300) }))
    const selection = elements[0] ?? null
    if (JSON.stringify([env, errors, elements]).length > MAX_JSON) throw new Error('the page details are too large')
    // Everything attached is looked at before anything is stored, so a refusal leaves nothing behind.
    const sent = Array.isArray(b?.files) ? b.files : []
    if (sent.length > MAX_FILES) throw new Error(`a ticket takes up to ${MAX_FILES} files`)
    const attached = sent.map((f: any) => ({
      name: fileName(f?.name), note: String(f?.note ?? '').trim().slice(0, MAX_NOTE), data: Buffer.from(String(f?.base64 ?? ''), 'base64'),
      mime: /^[\w.+-]{1,60}\/[\w.+-]{1,100}$/.test(String(f?.mime)) ? String(f.mime).toLowerCase() : 'application/octet-stream',
    }))
    for (const f of attached) if (!f.data.length) throw new Error(`${f.name} is empty`)
    if (attached.reduce((n: number, f: { data: Buffer }) => n + f.data.length, 0) > MAX_FILES_BYTES) throw new Error('the files are larger than 25 MB together')
    const pictures = Array.isArray(b?.screenshots) ? b.screenshots : []
    if (pictures.length > MAX_SHOTS) throw new Error(`a ticket takes up to ${MAX_SHOTS} screenshots`)
    const taken = pictures.map((s: any) => ({
      role: String(s?.role ?? 'page').slice(0, 20), url: onSite(String(s?.url ?? url)), data: Buffer.from(String(s?.base64 ?? ''), 'base64'),
      mime: /^image\/(png|jpeg|webp)$/.test(String(s?.mime)) ? String(s.mime) : 'image/png',
      ...(Number.isInteger(s?.element) && elements[s.element] ? { element: s.element as number } : {}),
    })).filter((s: { data: Buffer }) => s.data.length)
    if (taken.some((s: { data: Buffer }) => s.data.length > MAX_SHOT)) throw new Error('a screenshot is larger than 8 MB')
    // With several pages, a picture of one is called by its path.
    const several = taken.filter((s: { role: string }) => s.role === 'page').length > 1
    const shots: store.Shot[] = taken.map((s: { role: string; url: string; data: Buffer; mime: string; element?: number }) => {
      const path = several && s.role === 'page' ? pagePath(s.url) : ''
      const asset = assets.store(s.data, { mime: s.mime, description: path || `Ticket screenshot (${s.role}) from ${hostOf(s.url)}` }, project.id)
      repo.tagAssets([asset.id], { add: ticketTags(s.url) }, project.id)
      return { assetId: asset.id, role: s.role, ...(path ? { path } : {}), ...(s.element !== undefined ? { element: s.element } : {}) }
    })
    const files = attached.map((f: { name: string; note: string; data: Buffer; mime: string }) => ({
      assetId: assets.store(f.data, { mime: f.mime, description: `${f.name}, attached to a ticket from ${host}` }, project.id).id, name: f.name, ...(f.note ? { note: f.note } : {}),
    }))
    if (files.length) repo.tagAssets(files.map((f: { assetId: string }) => f.assetId), { add: ticketTags(url) }, project.id)
    const t = store.createTicket({
      projectId: project.id, kind, priority: isPriority(b?.priority) ? b.priority : 'normal', title, description, url,
      pageTitle: String(b?.pageTitle ?? '').slice(0, 300), selection, elements, env, errors, screenshots: shots, files,
      reporterId: who.accountId, reporter: who.name,
    })
    return ticketView(t)
  },

  '/api/tickets.list': (b, _d, caller) => {
    const project = repo.activeProject()
    const who = whoIs(caller, project.id)
    const status = list(b?.status).map((x) => store.resolveStatus(project.id, x)?.name).filter((x): x is string => !!x)
    const kind = list(b?.kind).filter(isKind)
    const mine = who.role === 'reporter' || b?.mine === true
    store.archiveDue(project.id)
    const r = store.listTickets(project.id, {
      ...(status.length ? { status } : {}), ...(b?.open === true ? { open: true } : {}), ...(b?.archived === true ? { archived: true } : {}), ...(kind.length ? { kind } : {}),
      ...(typeof b?.host === 'string' && b.host ? { host: b.host } : {}),
      ...(typeof b?.text === 'string' ? { text: b.text } : {}),
      ...(typeof b?.assignee === 'string' ? { assignee: b.assignee } : {}),
      ...(typeof b?.since === 'string' ? { since: b.since } : {}),
      ...(mine && who.accountId ? { reporterId: who.accountId } : {}),
      ...(typeof b?.limit === 'number' ? { limit: b.limit } : {}), ...(typeof b?.offset === 'number' ? { offset: b.offset } : {}),
    })
    return {
      tickets: r.tickets.map((t) => ({ ...ticketView(t), ...owned(t, who) })), total: r.total,
      counts: store.countsByStatus(project.id, mine && who.accountId ? who.accountId : undefined),
      archiveDays: project.archiveDays,
      archived: store.archivedCount(project.id, mine && who.accountId ? who.accountId : undefined),
      hosts: store.hostsOf(project.id, mine && who.accountId ? who.accountId : undefined),
      statuses: store.statuses(project.id),
    }
  },

  '/api/tickets.get': (b, _d, caller) => {
    store.archiveDue(repo.activeProject().id)
    const who = whoIs(caller, repo.activeProject().id)
    const t = reach(b?.id, who)
    // The pictures themselves, for an agent that cannot fetch an address behind a session.
    const images = b?.images === true
      ? t.screenshots.flatMap((s) => {
          const a = repo.getProjectAsset(s.assetId, t.projectId)
          return a ? [{ role: s.role, ...(s.path ? { path: s.path } : {}), ...(s.element !== undefined ? { element: s.element } : {}), mime: a.mime, base64: assets.read(a).toString('base64') }] : []
        })
      : undefined
    // An attached picture is shown to an agent like a screenshot; anything else it reads by its id.
    const attached = b?.images === true
      ? t.files.flatMap((f) => {
          const a = repo.getProjectAsset(f.assetId, t.projectId)
          return a && /^image\/(png|jpeg|webp|gif)$/.test(a.mime) && a.bytes <= 4 * 1024 * 1024 ? [{ role: f.name, mime: a.mime, base64: assets.read(a).toString('base64'), attached: true }] : []
        })
      : []
    return {
      ...ticketView(t),
      ...owned(t, who),
      ...(images ? { images: [...images, ...attached] } : {}),
      events: store.events(t.id).map((e) => ({
        id: e.id, by: e.author, byKind: e.authorKind, body: e.body, from: e.fromStatus, to: e.toStatus, at: e.createdAt,
      })),
    }
  },

  '/api/tickets.update': (b, _d, caller) => {
    const project = repo.activeProject()
    const who = whoIs(caller, project.id)
    const t = reach(b?.id, who)
    const patch: store.Patch = {}
    const columns = store.statuses(project.id)
    const named = (v: unknown) => store.resolveStatus(project.id, v) ?? (() => { throw new Error(`status is one of: ${columns.map((c) => c.name).join(', ')}`) })()
    if (b?.status !== undefined) patch.status = named(b.status).name
    if (b?.priority !== undefined) {
      if (!isPriority(b.priority)) throw new Error('priority is low, normal, high or urgent')
      patch.priority = b.priority
    }
    if (b?.kind !== undefined) {
      if (!isKind(b.kind)) throw new Error('kind is bug, improvement, task or question')
      patch.kind = b.kind
    }
    if (typeof b?.title === 'string') patch.title = b.title.trim().slice(0, 200)
    if (typeof b?.description === 'string') patch.description = b.description.trim().slice(0, 20_000)
    if (typeof b?.assignee === 'string') patch.assignee = b.assignee.trim().slice(0, 80)
    if (who.role === 'reporter') {
      // A reporter follows their ticket: they can say something, shut it, or reopen it.
      // Shut it is one status: the one called Closed, or else the first finished one.
      const shut = (store.resolveStatus(project.id, 'closed') ?? columns.find((c) => c.finished))?.name
      const allowed = (name: string) => name === columns[0]!.name || name === shut
      if (Object.keys(patch).some((k) => k !== 'status') || (patch.status && !allowed(patch.status))) {
        throw new Error('you can comment on a ticket, close it, or reopen it')
      }
    }
    // An agent that takes a ticket on is its assignee, unless it said otherwise.
    if (who.kind === 'agent' && patch.status && t.status === columns[0]!.name && !columns.find((c) => c.name === patch.status)!.finished && patch.status !== t.status && !t.assignee && patch.assignee === undefined) patch.assignee = who.name
    const expect = b?.expect === undefined ? undefined : named(b.expect).name
    const done = store.updateTicket(t.id, patch, { kind: who.kind, id: who.id, name: who.name }, {
      ...(expect ? { expect } : {}), comment: typeof b?.comment === 'string' ? b.comment.slice(0, 20_000) : '',
    })
    if ('conflict' in done) {
      return { updated: false, reason: `it is ${done.conflict.status} now, not ${expect}`, ticket: ticketView(done.conflict) }
    }
    // Whoever answers has read what they were told.
    if (b?.comment && filedBy(t, who) && who.accountId && markRead(who.accountId, { ticketId: t.id })) changed()
    return { updated: true, ticket: ticketView(done.ticket) }
  },

  /** An agent writes to the person who filed it: a comment on the ticket that is also brought to them, wherever they are. */
  '/api/tickets.notify': (b, _d, caller) => {
    if (caller?.kind !== 'agent') throw new Error('this is how an agent reaches the person who filed a ticket; a person comments on it')
    const project = repo.activeProject()
    const who = whoIs(caller, project.id)
    const t = reach(b?.id, who)
    const message = String(b?.message ?? missing('message')).trim() || missing('message')
    if (message.length > MAX_MESSAGE) throw new Error(`that is ${message.length} characters; a message is up to ${MAX_MESSAGE}`)
    const to = t.reporterId
    if (!to || !accounts.getAccount(to)) throw new Error(`T-${t.number} was filed by somebody without an account, so there is nobody to notify. Nothing was sent; update_ticket can leave a comment on it`)
    if (!accounts.roleIn(to, project.id)) throw new Error(`${t.reporter || 'the person who filed it'} is no longer in this project, so they cannot be notified. Nothing was sent; update_ticket can leave a comment on it`)
    store.notifyReporter(t, to, { kind: 'agent', id: who.id, name: who.name }, message)
    changed()
    return { ref: `T-${t.number}`, to: t.reporter }
  },

  /** The person who filed it takes it back, while nobody has started on it. Its pictures and files go too. */
  '/api/tickets.delete': (b, _d, caller) => {
    const who = whoIs(caller, repo.activeProject().id)
    const t = reach(b?.id, who)
    if (!filedBy(t, who)) throw new Error('only the person who filed a ticket can delete it')
    const gone = store.withdrawTicket(t.id)
    for (const s of [...gone.screenshots, ...gone.files]) if (repo.getProjectAsset(s.assetId, gone.projectId)) assets.remove(s.assetId)
    return { deleted: `T-${gone.number}` }
  },

  /* The columns of the board. They are the team's to arrange, so a reporter is not let in (they are
     not on the reporter list) and neither is an agent: what a project calls its stages is a person's call. */
  '/api/tickets.statuses.add': (b, _d, caller) => {
    teamOnly(caller)
    return { statuses: store.addStatus(repo.activeProject().id, b?.name, b?.finished === true) }
  },
  '/api/tickets.statuses.update': (b, _d, caller) => {
    teamOnly(caller)
    return { statuses: store.updateStatus(repo.activeProject().id, b?.name ?? missing('name'), { ...(b?.to !== undefined ? { name: b.to } : {}), ...(typeof b?.finished === 'boolean' ? { finished: b.finished } : {}) }) }
  },
  '/api/tickets.statuses.reorder': (b, _d, caller) => {
    teamOnly(caller)
    return { statuses: store.reorderStatuses(repo.activeProject().id, Array.isArray(b?.order) ? b.order : missing('order')) }
  },
  '/api/tickets.statuses.remove': (b, _d, caller) => {
    teamOnly(caller)
    return { statuses: store.removeStatus(repo.activeProject().id, b?.name ?? missing('name'), b?.into) }
  },

  '/api/tickets.comment': (b, d, caller) => {
    const text = String(b?.body ?? missing('body')).trim() || missing('body')
    return (ticketRoutes['/api/tickets.update'] as any)({ id: b?.id, comment: text }, d, caller)
  },
}
