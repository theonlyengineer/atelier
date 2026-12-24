/** What agents told the people who filed tickets, and whether each has been read. */
import { randomUUID } from 'node:crypto'
import { nowIso, open } from './index.ts'

export interface Notification {
  id: string
  projectId: string
  ticketId: string
  number: number
  title: string
  description: string
  selection: { name?: string; tag?: string } | null
  pageTitle: string
  url: string
  kind: string
  by: string
  message: string
  createdAt: string
  read: boolean
  /** What this person has said on the ticket since, the first of it. */
  reply: string
}

export function addNotification(n: { accountId: string; projectId: string; ticketId: string; author: string; message: string }): void {
  open()
    .prepare(`INSERT INTO notification (id, account_id, project_id, ticket_id, author, message, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(randomUUID(), n.accountId, n.projectId, n.ticketId, n.author, n.message, nowIso())
}

/** This person's, newest first, from the projects they are in now. */
export function notificationsFor(accountId: string, opts: { unread?: boolean } = {}): Notification[] {
  const rows = open()
    .prepare(
      `SELECT n.*, t.number, t.title, t.description, t.selection, t.page_title, t.url, t.kind,
         (SELECT e.body FROM ticket_event e WHERE e.ticket_id = n.ticket_id AND e.author_kind = 'person' AND e.author_id = n.account_id AND e.body <> '' AND e.created_at >= n.created_at ORDER BY e.created_at LIMIT 1) AS reply
         FROM notification n
         JOIN membership m ON m.project_id = n.project_id AND m.account_id = n.account_id
         JOIN ticket t ON t.id = n.ticket_id
        WHERE n.account_id = ? ${opts.unread ? 'AND n.read_at IS NULL' : ''}
        ORDER BY n.created_at DESC, n.rowid DESC LIMIT 50`,
    )
    .all(accountId) as Array<Record<string, unknown>>
  return rows.map((r) => ({
    id: String(r.id), projectId: String(r.project_id), ticketId: String(r.ticket_id), number: Number(r.number),
    title: String(r.title), description: String(r.description), selection: JSON.parse(String(r.selection || 'null')),
    pageTitle: String(r.page_title), url: String(r.url), kind: String(r.kind),
    by: String(r.author), message: String(r.message), createdAt: String(r.created_at), read: r.read_at !== null, reply: String(r.reply ?? ''),
  }))
}

/** Read: one, everything about one ticket, or all of them. Only ever this person's own. */
export function markRead(accountId: string, which: { id?: string; ticketId?: string }): number {
  const [where, args] = which.id !== undefined ? ['AND id = ?', [which.id]] : which.ticketId !== undefined ? ['AND ticket_id = ?', [which.ticketId]] : ['', []]
  return Number(open().prepare(`UPDATE notification SET read_at = ? WHERE account_id = ? AND read_at IS NULL ${where}`).run(nowIso(), accountId, ...(args as string[])).changes)
}

/** Whether an agent has written to the person who filed this. */
export function wasNotified(ticketId: string): boolean {
  return !!open().prepare(`SELECT 1 FROM notification WHERE ticket_id = ? LIMIT 1`).get(ticketId)
}
