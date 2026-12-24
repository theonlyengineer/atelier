/**
 * Tickets and the sites they are filed from. All the SQL for both.
 */
import { addNotification } from './notifications.ts'
import { randomUUID } from 'node:crypto'
import { open, nowIso } from './index.ts'
import { DEFAULT_STATUSES, cleanStatusName, hostOf, isKind, isPriority, statusKey, type Kind, type Priority, type Status } from '../core/tickets.ts'

export interface Selection {
  name?: string
  tag?: string
  [k: string]: unknown
}

/** A picture. `path` is on a page's when the ticket has several pages; `element` is which one an element's is of. */
export interface Shot { assetId: string; role: string; path?: string; element?: number }

export interface Ticket {
  id: string
  projectId: string
  number: number
  kind: Kind
  status: Status
  priority: Priority
  title: string
  description: string
  url: string
  pageTitle: string
  host: string
  /** The first thing they pointed at. */
  selection: Selection | null
  /** Everything they pointed at, in order, each with the page it is on. */
  elements: Selection[]
  env: Record<string, unknown>
  errors: unknown[]
  screenshots: Shot[]
  /** What the reporter attached, by the name it had on their machine. */
  files: Array<{ assetId: string; name: string; note?: string }>
  reporterId: string | null
  reporter: string
  assignee: string
  createdAt: string
  updatedAt: string
  /** Since when it is off the board, in the archive; null while it is on it. */
  archivedAt: string | null
}

export interface TicketEvent {
  id: string
  ticketId: string
  authorKind: 'person' | 'agent'
  authorId: string | null
  author: string
  body: string
  fromStatus: Status | null
  toStatus: Status | null
  createdAt: string
}

const json = (s: unknown, fallback: unknown) => {
  try {
    return JSON.parse(String(s))
  } catch {
    return fallback
  }
}

/** A ticket from before there could be several has the one. */
const elementsOf = (r: any): Selection[] => {
  const all = json(r.elements, []) as Selection[], one = json(r.selection, null) as Selection | null
  return all.length ? all : one ? [one] : []
}

const rowToTicket = (r: any): Ticket => ({
  id: r.id, projectId: r.project_id, number: r.number,
  kind: isKind(r.kind) ? r.kind : 'bug', status: String(r.status),
  priority: isPriority(r.priority) ? r.priority : 'normal',
  title: r.title, description: r.description, url: r.url, pageTitle: r.page_title, host: r.host,
  selection: json(r.selection, null), elements: elementsOf(r), env: json(r.env, {}), errors: json(r.errors, []), screenshots: json(r.screenshots, []), files: json(r.files, []),
  reporterId: r.reporter_id ?? null, reporter: r.reporter, assignee: r.assignee,
  createdAt: r.created_at, updatedAt: r.updated_at, archivedAt: r.archived_at ?? null,
})

const rowToEvent = (r: any): TicketEvent => ({
  id: r.id, ticketId: r.ticket_id, authorKind: r.author_kind, authorId: r.author_id ?? null, author: r.author,
  body: r.body, fromStatus: r.from_status ?? null, toStatus: r.to_status ?? null, createdAt: r.created_at,
})

function transaction<T>(fn: () => T): T {
  const db = open()
  // Inside one already (making the default statuses while a ticket is being filed), join it.
  if (db.isTransaction) return fn()
  db.exec('BEGIN IMMEDIATE')
  try {
    const out = fn()
    db.exec('COMMIT')
    return out
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }
}

/* ---------------------------------------------------------------- tickets */

export interface NewTicket {
  projectId: string
  kind: Kind
  priority?: Priority
  title: string
  description: string
  url: string
  pageTitle: string
  selection: Selection | null
  elements?: Selection[]
  env: Record<string, unknown>
  errors: unknown[]
  screenshots: Shot[]
  files?: Array<{ assetId: string; name: string; note?: string }>
  reporterId: string | null
  reporter: string
}

/* ------------------------------------------------------------ statuses */

export interface StatusRow { name: string; finished: boolean }

/** A project's statuses, in column order. The first read of a project makes the defaults, and moves
 *  tickets filed before statuses were labels (`in_progress`) onto the label that means the same. */
export function statuses(projectId: string): StatusRow[] {
  const db = open()
  const read = () => (db.prepare(`SELECT name, finished FROM ticket_status WHERE project_id = ? ORDER BY position`).all(projectId) as Array<{ name: string; finished: number }>)
    .map((r) => ({ name: r.name, finished: !!r.finished }))
  let rows = read()
  if (rows.length) return rows
  transaction(() => {
    DEFAULT_STATUSES.forEach((d, i) => {
      db.prepare(`INSERT OR IGNORE INTO ticket_status (project_id, name, position, finished) VALUES (?, ?, ?, ?)`).run(projectId, d.name, i, d.finished ? 1 : 0)
      // Two of the old fixed ones have no column of their own any more.
      for (const old of [statusKey(d.name), ...(d.name === 'In Progress' ? ['blocked'] : d.name === 'Closed' ? ['archived'] : [])]) {
        db.prepare(`UPDATE ticket SET status = ? WHERE project_id = ? AND status = ?`).run(d.name, projectId, old)
        db.prepare(`UPDATE ticket_event SET from_status = ? WHERE from_status = ? AND ticket_id IN (SELECT id FROM ticket WHERE project_id = ?)`).run(d.name, old, projectId)
        db.prepare(`UPDATE ticket_event SET to_status = ? WHERE to_status = ? AND ticket_id IN (SELECT id FROM ticket WHERE project_id = ?)`).run(d.name, old, projectId)
      }
    })
  })
  rows = read()
  return rows
}

/** The status a person or agent meant by this text, as the project spells it; null if there is none. */
export function resolveStatus(projectId: string, input: unknown): StatusRow | null {
  const k = statusKey(input)
  return k ? statuses(projectId).find((s) => statusKey(s.name) === k) ?? null : null
}

const list = (rows: StatusRow[]) => rows.map((s) => s.name).join(', ')
export const statusList = (projectId: string): string => list(statuses(projectId))

export function addStatus(projectId: string, rawName: unknown, finished = false): StatusRow[] {
  const n = cleanStatusName(rawName)
  if ('error' in n) throw new Error(n.error)
  return transaction(() => {
    const rows = statuses(projectId)
    if (rows.some((r) => statusKey(r.name) === statusKey(n.name))) throw new Error(`there is already a status called "${n.name}"`)
    open().prepare(`INSERT INTO ticket_status (project_id, name, position, finished) VALUES (?, ?, ?, ?)`).run(projectId, n.name, rows.length, finished ? 1 : 0)
    return statuses(projectId)
  })
}

/** Rename a status (its tickets and their history follow), and/or say whether it counts as finished. */
export function updateStatus(projectId: string, current: unknown, patch: { name?: unknown; finished?: unknown }): StatusRow[] {
  return transaction(() => {
    const was = resolveStatus(projectId, current)
    if (!was) throw new Error(`no status called "${String(current)}". There are: ${statusList(projectId)}`)
    const db = open()
    if (patch.name !== undefined) {
      const n = cleanStatusName(patch.name)
      if ('error' in n) throw new Error(n.error)
      if (n.name !== was.name) {
        if (statuses(projectId).some((r) => r.name !== was.name && statusKey(r.name) === statusKey(n.name))) throw new Error(`there is already a status called "${n.name}"`)
        db.prepare(`UPDATE ticket_status SET name = ? WHERE project_id = ? AND name = ?`).run(n.name, projectId, was.name)
        db.prepare(`UPDATE ticket SET status = ? WHERE project_id = ? AND status = ?`).run(n.name, projectId, was.name)
        db.prepare(`UPDATE ticket_event SET from_status = ? WHERE from_status = ? AND ticket_id IN (SELECT id FROM ticket WHERE project_id = ?)`).run(n.name, was.name, projectId)
        db.prepare(`UPDATE ticket_event SET to_status = ? WHERE to_status = ? AND ticket_id IN (SELECT id FROM ticket WHERE project_id = ?)`).run(n.name, was.name, projectId)
      }
    }
    if (typeof patch.finished === 'boolean') {
      db.prepare(`UPDATE ticket_status SET finished = ? WHERE project_id = ? AND name = ?`).run(patch.finished ? 1 : 0, projectId, patch.name !== undefined ? (cleanStatusName(patch.name) as { name: string }).name : was.name)
    }
    return statuses(projectId)
  })
}

/** Put the columns in this order. It has to name every status exactly once. */
export function reorderStatuses(projectId: string, order: unknown[]): StatusRow[] {
  return transaction(() => {
    const rows = statuses(projectId)
    const names = order.map((o) => resolveStatus(projectId, o)?.name)
    if (names.some((n) => !n) || new Set(names).size !== rows.length || names.length !== rows.length) {
      throw new Error(`the order has to list every status once: ${list(rows)}`)
    }
    const up = open().prepare(`UPDATE ticket_status SET position = ? WHERE project_id = ? AND name = ?`)
    names.forEach((n, i) => up.run(i, projectId, n!))
    return statuses(projectId)
  })
}

/** Remove a status. Its tickets on the board go to `into`, which is needed only when there are any.
 *  Archived ones keep the name as a record of where they ended. */
export function removeStatus(projectId: string, current: unknown, into?: unknown): StatusRow[] {
  return transaction(() => {
    const rows = statuses(projectId)
    const was = resolveStatus(projectId, current)
    if (!was) throw new Error(`no status called "${String(current)}". There are: ${list(rows)}`)
    if (rows.length === 1) throw new Error('a project needs at least one status')
    const db = open()
    const n = (db.prepare(`SELECT COUNT(*) AS n FROM ticket WHERE project_id = ? AND status = ? AND archived_at IS NULL`).get(projectId, was.name) as { n: number }).n
    if (n) {
      const to = into === undefined ? null : resolveStatus(projectId, into)
      if (!to || to.name === was.name) throw new Error(`${n} ticket${n === 1 ? ' is' : 's are'} in "${was.name}". Say which status they move to: ${list(rows.filter((r) => r.name !== was.name))}`)
      db.prepare(`UPDATE ticket SET status = ?, status_at = ? WHERE project_id = ? AND status = ? AND archived_at IS NULL`).run(to.name, nowIso(), projectId, was.name)
    }
    db.prepare(`DELETE FROM ticket_status WHERE project_id = ? AND name = ?`).run(projectId, was.name)
    rows.filter((r) => r.name !== was.name).forEach((r, i) => db.prepare(`UPDATE ticket_status SET position = ? WHERE project_id = ? AND name = ?`).run(i, projectId, r.name))
    return statuses(projectId)
  })
}

export function createTicket(t: NewTicket): Ticket {
  return transaction(() => {
    const db = open()
    const intake = statuses(t.projectId)[0]!.name
    const next = (db.prepare(`SELECT MAX(COALESCE((SELECT MAX(number) FROM ticket WHERE project_id = ?), 0), COALESCE((SELECT number FROM ticket_last_number WHERE project_id = ?), 0)) + 1 AS n`).get(t.projectId, t.projectId) as { n: number }).n
    const id = randomUUID()
    const at = nowIso()
    db.prepare(
      `INSERT INTO ticket (id, project_id, number, kind, status, priority, title, description, url, page_title, host, selection, elements, env, errors, screenshots, files, reporter_id, reporter, created_at, updated_at, status_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id, t.projectId, next, t.kind, intake, t.priority ?? 'normal', t.title, t.description, t.url, t.pageTitle, hostOf(t.url),
      JSON.stringify(t.selection), JSON.stringify(t.elements ?? []), JSON.stringify(t.env), JSON.stringify(t.errors), JSON.stringify(t.screenshots), JSON.stringify(t.files ?? []),
      t.reporterId, t.reporter, at, at, at,
    )
    return getTicket(id)!
  })
}

export function getTicket(id: string): Ticket | null {
  const r = open().prepare(`SELECT * FROM ticket WHERE id = ?`).get(id)
  return r ? rowToTicket(r) : null
}

/** A ticket by what a person says: its number ("12" or "T-12"), or its id. */
export function findTicket(projectId: string, ref: unknown): Ticket | null {
  const text = String(ref ?? '').trim()
  const n = /^(?:t-?)?(\d+)$/i.exec(text)
  const r = n
    ? open().prepare(`SELECT * FROM ticket WHERE project_id = ? AND number = ?`).get(projectId, Number(n[1]))
    : open().prepare(`SELECT * FROM ticket WHERE project_id = ? AND id = ?`).get(projectId, text)
  return r ? rowToTicket(r) : null
}

export interface Filter {
  status?: Status[]
  /** Not in a finished status. */
  open?: boolean
  kind?: Kind[]
  host?: string
  text?: string
  assignee?: string
  reporterId?: string
  since?: string
  limit?: number
  offset?: number
  /** The archive instead of the board. */
  archived?: boolean
}

/**
 * Move to the archive what has been finished for as long as the project says. Done when tickets are
 * read, so there is no clock to keep running and nobody can see one that should have gone. The first
 * column is never finished work, whatever it is marked as: that is where new tickets land.
 */
export function archiveDue(projectId: string): void {
  const db = open()
  const days = (db.prepare(`SELECT archive_days AS n FROM project WHERE id = ?`).get(projectId) as { n: number } | undefined)?.n ?? 0
  const done = statuses(projectId).slice(1).filter((s) => s.finished).map((s) => s.name)
  if (!days || !done.length) return
  db.prepare(`UPDATE ticket SET archived_at = ? WHERE project_id = ? AND archived_at IS NULL AND status_at <= ? AND status IN (${done.map(() => '?').join(',')})`)
    .run(nowIso(), projectId, new Date(Date.now() - days * 86_400_000).toISOString(), ...done)
}

export function archivedCount(projectId: string, reporterId?: string): number {
  const mine = reporterId ? ' AND reporter_id = ?' : ''
  return (open().prepare(`SELECT COUNT(*) AS n FROM ticket WHERE project_id = ? AND archived_at IS NOT NULL${mine}`).get(projectId, ...(reporterId ? [reporterId] : [])) as { n: number }).n
}

export function listTickets(projectId: string, f: Filter = {}): { tickets: Ticket[]; total: number } {
  const where = ['project_id = ?', f.archived ? 'archived_at IS NOT NULL' : 'archived_at IS NULL']
  const args: Array<string | number> = [projectId]
  if (f.status?.length) {
    where.push(`status IN (${f.status.map(() => '?').join(',')})`)
    args.push(...f.status)
  }
  if (f.open) {
    const done = statuses(projectId).filter((x) => x.finished).map((x) => x.name)
    if (done.length) {
      where.push(`status NOT IN (${done.map(() => '?').join(',')})`)
      args.push(...done)
    }
  }
  if (f.kind?.length) {
    where.push(`kind IN (${f.kind.map(() => '?').join(',')})`)
    args.push(...f.kind)
  }
  if (f.host) {
    where.push(`host = ?`)
    args.push(f.host.toLowerCase())
  }
  if (f.assignee !== undefined) {
    where.push(`assignee = ?`)
    args.push(f.assignee)
  }
  if (f.reporterId) {
    where.push(`reporter_id = ?`)
    args.push(f.reporterId)
  }
  if (f.since) {
    where.push(`updated_at > ?`)
    args.push(f.since)
  }
  if (f.text?.trim()) {
    const like = `%${f.text.trim().replace(/[\\%_]/g, (c) => '\\' + c)}%`
    where.push(`(title LIKE ? ESCAPE '\\' OR description LIKE ? ESCAPE '\\' OR url LIKE ? ESCAPE '\\' OR page_title LIKE ? ESCAPE '\\' OR reporter LIKE ? ESCAPE '\\')`)
    args.push(like, like, like, like, like)
  }
  // What is most urgent comes first, and the latest change among equals. The archive is a record: latest first.
  const order = f.archived ? 'archived_at DESC' : `CASE priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'low' THEN 3 ELSE 2 END`
  const db = open()
  const total = (db.prepare(`SELECT COUNT(*) AS n FROM ticket WHERE ${where.join(' AND ')}`).get(...args) as { n: number }).n
  const rows = db
    .prepare(`SELECT * FROM ticket WHERE ${where.join(' AND ')} ORDER BY ${order}, updated_at DESC, number DESC LIMIT ? OFFSET ?`)
    .all(...args, Math.min(Math.max(f.limit ?? 50, 1), 200), Math.max(f.offset ?? 0, 0))
  return { tickets: rows.map(rowToTicket), total }
}

export function countsByStatus(projectId: string, reporterId?: string): Record<string, number> {
  const rows = (reporterId
    ? open().prepare(`SELECT status, COUNT(*) AS n FROM ticket WHERE project_id = ? AND archived_at IS NULL AND reporter_id = ? GROUP BY status`).all(projectId, reporterId)
    : open().prepare(`SELECT status, COUNT(*) AS n FROM ticket WHERE project_id = ? AND archived_at IS NULL GROUP BY status`).all(projectId)) as Array<{ status: string; n: number }>
  return Object.fromEntries(rows.map((r) => [r.status, r.n]))
}

/** The sites a project's tickets came from, so a filter can offer them whatever else is filtered. */
export function hostsOf(projectId: string, reporterId?: string): string[] {
  const rows = (reporterId
    ? open().prepare(`SELECT DISTINCT host FROM ticket WHERE project_id = ? AND reporter_id = ? ORDER BY host`).all(projectId, reporterId)
    : open().prepare(`SELECT DISTINCT host FROM ticket WHERE project_id = ? ORDER BY host`).all(projectId)) as Array<{ host: string }>
  return rows.map((r) => r.host).filter(Boolean)
}

export interface Patch {
  status?: Status
  priority?: Priority
  kind?: Kind
  title?: string
  description?: string
  assignee?: string
}

export type Author = { kind: 'person' | 'agent'; id: string | null; name: string }

/**
 * Change a ticket, and record who did what in the same step. `expect` is the status the
 * caller believes it has: two agents asking for the same new ticket would otherwise both
 * be told yes, and both do the work. A mismatch changes nothing and says what it is now.
 */
export function updateTicket(
  id: string,
  patch: Patch,
  author: Author,
  opts: { expect?: Status; comment?: string } = {},
): { ticket: Ticket } | { conflict: Ticket } {
  return transaction(() => {
    const db = open()
    const was = getTicket(id)
    if (!was) throw new Error('no such ticket')
    if (opts.expect && was.status !== opts.expect) return { conflict: was }
    const sets: string[] = []
    const args: Array<string | number | null> = []
    const set = (col: string, v: string | null) => {
      sets.push(`${col} = ?`)
      args.push(v)
    }
    if (patch.status && (patch.status !== was.status || was.archivedAt)) set('status', patch.status)
    if (patch.priority) set('priority', patch.priority)
    if (patch.kind) set('kind', patch.kind)
    if (patch.title !== undefined) set('title', patch.title)
    if (patch.description !== undefined) set('description', patch.description)
    if (patch.assignee !== undefined) set('assignee', patch.assignee)
    const comment = (opts.comment ?? '').trim()
    if (sets.length || comment) {
      const at = nowIso()
      set('updated_at', at)
      // Moving it starts its days again, and brings it back to the board if it was archived.
      if (sets.some((x) => x.startsWith('status ='))) { set('status_at', at); set('archived_at', null) }
      db.prepare(`UPDATE ticket SET ${sets.join(', ')} WHERE id = ?`).run(...args, id)
      const changed = patch.status && patch.status !== was.status
      if (changed || comment) {
        db.prepare(
          `INSERT INTO ticket_event (id, ticket_id, author_kind, author_id, author, body, from_status, to_status, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(randomUUID(), id, author.kind, author.id, author.name, comment, changed ? was.status : null, changed ? patch.status! : null, at)
      }
    }
    return { ticket: getTicket(id)! }
  })
}

/** Say something on a ticket and bring it to the person who filed it. Both or neither. */
export function notifyReporter(t: Ticket, accountId: string, author: Author, message: string): void {
  transaction(() => {
    updateTicket(t.id, {}, author, { comment: message })
    addNotification({ accountId, projectId: t.projectId, ticketId: t.id, author: author.name, message })
  })
}

/** Still where it landed, and nobody has ever moved it: nothing has been done about it yet. */
export function neverMoved(t: Ticket): boolean {
  if (t.status !== statuses(t.projectId)[0]!.name) return false
  return !open().prepare(`SELECT 1 FROM ticket_event WHERE ticket_id = ? AND to_status IS NOT NULL LIMIT 1`).get(t.id)
}

/** Take back a ticket nobody has started on. Asked and done in one step, so an agent that
 *  takes it at the same moment either has it or finds it gone. Returns what was deleted. */
export function withdrawTicket(id: string): Ticket {
  return transaction(() => {
    const t = getTicket(id)
    if (!t) throw new Error('no such ticket')
    if (!neverMoved(t)) throw new Error(`T-${t.number} has been moved from "${statuses(t.projectId)[0]!.name}", so it can no longer be deleted`)
    const db = open()
    db.prepare(`INSERT INTO ticket_last_number (project_id, number) VALUES (?, ?) ON CONFLICT (project_id) DO UPDATE SET number = MAX(number, excluded.number)`).run(t.projectId, t.number)
    db.prepare(`DELETE FROM ticket WHERE id = ?`).run(id)
    return t
  })
}

export function events(ticketId: string): TicketEvent[] {
  return (open().prepare(`SELECT * FROM ticket_event WHERE ticket_id = ? ORDER BY created_at, rowid`).all(ticketId) as any[]).map(rowToEvent)
}

export function latestEventAt(ticketId: string): string | null {
  const r = open().prepare(`SELECT MAX(created_at) AS at FROM ticket_event WHERE ticket_id = ?`).get(ticketId) as { at: string | null }
  return r.at
}

/* ------------------------------------------------------------ QA domains */

export function qaDomains(projectId: string): string[] {
  return (open().prepare(`SELECT pattern FROM qa_domain WHERE project_id = ? ORDER BY pattern`).all(projectId) as Array<{ pattern: string }>).map((r) => r.pattern)
}

/** Replace the project's list as a whole, so what is saved is what was seen. */
export function setQaDomains(projectId: string, patterns: string[]): string[] {
  return transaction(() => {
    const db = open()
    db.prepare(`DELETE FROM qa_domain WHERE project_id = ?`).run(projectId)
    const at = nowIso()
    for (const p of [...new Set(patterns)]) db.prepare(`INSERT INTO qa_domain (project_id, pattern, created_at) VALUES (?, ?, ?)`).run(projectId, p, at)
    return qaDomains(projectId)
  })
}

/** Is this asset a screenshot or a file on a ticket that this person filed? What a reporter may fetch of the asset store. */
export function reporterOwnsAsset(assetId: string, accountId: string): boolean {
  // The key is part of the match: a file may be *named* anything, another asset's id included.
  const has = `%"assetId":"${assetId}"%`
  const r = open().prepare(`SELECT 1 AS ok FROM ticket WHERE reporter_id = ? AND (screenshots LIKE ? OR files LIKE ?) LIMIT 1`).get(accountId, has, has)
  return !!r
}
