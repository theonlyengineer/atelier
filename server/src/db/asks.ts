/**
 * Personal connector tokens, and the things agents ask people.
 *
 * Both live apart from accounts.ts because they are about an agent rather than
 * a person: a connector is what an agent holds, an ask is what it says.
 */
import { randomUUID } from 'node:crypto'
import { open, nowIso } from './index.ts'
import * as repo from './repo.ts'
import type { Project } from './repo.ts'
import { newSecret } from '../core/auth.ts'
import { accountsExist, roleIn } from './accounts.ts'

/* ------------------------------------------------------------ connectors */

/** This person's token for this project, made on first use and the same ever after. */
export function connectorToken(accountId: string, projectId: string): string {
  const db = open()
  const row = db.prepare(`SELECT token FROM connector WHERE account_id = ? AND project_id = ?`).get(accountId, projectId) as
    | { token: string }
    | undefined
  if (row) return row.token
  const token = `atc_${newSecret()}`
  db.prepare(`INSERT INTO connector (account_id, project_id, token, created_at) VALUES (?, ?, ?, ?)`).run(accountId, projectId, token, nowIso())
  return token
}

export interface Resolved {
  project: Project
  /** Whose agent this is. Null for the project's shared token, and before accounts exist. */
  accountId: string | null
}

/**
 * Who a presented token belongs to. A personal token is only as good as its
 * owner's membership: checked on every request, so removing someone from a
 * project ends their agents' access in the same moment.
 */
export function resolveToken(token: string): Resolved | null {
  const offered = (token ?? '').trim()
  if (!offered) return null
  if (accountsExist()) {
    const row = open().prepare(`SELECT account_id, project_id FROM connector WHERE token = ?`).get(offered) as
      | { account_id: string; project_id: string }
      | undefined
    if (row) {
      const project = repo.getProject(row.project_id)
      if (!project || roleIn(row.account_id, row.project_id) === null) return null
      return { project, accountId: row.account_id }
    }
  }
  const project = repo.projectByToken(offered)
  return project ? { project, accountId: null } : null
}

/* ------------------------------------------------------------------ asks */

export interface Ask {
  id: string
  projectId: string
  /** Whose agent asked; null when the shared project token did. */
  accountId: string | null
  kind: 'question' | 'permission'
  title: string
  detail: string
  options: string[]
  status: 'open' | 'answered' | 'expired'
  answer: string | null
  answeredBy: string | null
  createdAt: string
  expiresAt: string
}

const toAsk = (r: Record<string, unknown>): Ask => ({
  id: String(r.id),
  projectId: String(r.project_id),
  accountId: r.account_id ? String(r.account_id) : null,
  kind: r.kind === 'permission' ? 'permission' : 'question',
  title: String(r.title),
  detail: String(r.detail ?? ''),
  options: JSON.parse(String(r.options || '[]')) as string[],
  status: r.status === 'answered' ? 'answered' : r.status === 'expired' ? 'expired' : 'open',
  answer: r.answer === null || r.answer === undefined ? null : String(r.answer),
  answeredBy: r.answered_by ? String(r.answered_by) : null,
  createdAt: String(r.created_at),
  expiresAt: String(r.expires_at),
})

const DEFAULT_TTL_S = 3600

export function createAsk(input: {
  projectId: string
  accountId: string | null
  kind: 'question' | 'permission'
  title: string
  detail?: string
  options?: string[]
  ttlSeconds?: number
}): Ask {
  const id = randomUUID()
  const ttl = Math.min(Math.max(Math.round(input.ttlSeconds ?? DEFAULT_TTL_S), 10), 7 * 86400)
  open()
    .prepare(
      `INSERT INTO ask (id, project_id, account_id, kind, title, detail, options, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id, input.projectId, input.accountId, input.kind, input.title.slice(0, 300), (input.detail ?? '').slice(0, 4000),
      JSON.stringify((input.options ?? []).map((o) => String(o).slice(0, 80)).slice(0, 8)), nowIso(),
      new Date(Date.now() + ttl * 1000).toISOString(),
    )
  return getAsk(id)!
}

/** An ask, with an overdue open one turned into an expired one first. */
export function getAsk(id: string): Ask | null {
  const db = open()
  db.prepare(`UPDATE ask SET status = 'expired' WHERE id = ? AND status = 'open' AND expires_at <= ?`).run(id, nowIso())
  const r = db.prepare(`SELECT * FROM ask WHERE id = ?`).get(id) as Record<string, unknown> | undefined
  return r ? toAsk(r) : null
}

/** Answer an open ask, once. Returns null when it is no longer open. */
export function answerAsk(id: string, by: string, answer: string): Ask | null {
  const done = open()
    .prepare(`UPDATE ask SET status = 'answered', answer = ?, answered_by = ?, answered_at = ? WHERE id = ? AND status = 'open' AND expires_at > ?`)
    .run(answer.slice(0, 4000), by, nowIso(), id, nowIso())
  return done.changes ? getAsk(id) : null
}

/** An agent gave up waiting (a hook timed out): the app must not offer a button that does nothing. */
export function expireAsk(id: string): void {
  open().prepare(`UPDATE ask SET status = 'expired' WHERE id = ? AND status = 'open'`).run(id)
}

/** Whether this person may see and answer this ask: their own agent's, or — for the
 *  shared token's — any admin of its project. */
export function mayAnswer(ask: Ask, accountId: string): boolean {
  if (ask.accountId) return ask.accountId === accountId && roleIn(accountId, ask.projectId) !== null
  return roleIn(accountId, ask.projectId) === 'admin'
}

/** What is waiting on this person, newest first, plus the last few they dealt with. */
export function asksFor(accountId: string): Ask[] {
  const db = open()
  db.prepare(`UPDATE ask SET status = 'expired' WHERE status = 'open' AND expires_at <= ?`).run(nowIso())
  const rows = db
    .prepare(
      `SELECT ask.* FROM ask
         LEFT JOIN membership m ON m.project_id = ask.project_id AND m.account_id = ?
        WHERE (ask.account_id = ? AND m.account_id IS NOT NULL)
           OR (ask.account_id IS NULL AND m.role = 'admin')
        ORDER BY ask.created_at DESC LIMIT 100`,
    )
    .all(accountId, accountId) as Record<string, unknown>[]
  return rows.map(toAsk)
}

/** Hold until an ask is answered or the time runs out. Polling the row is plenty:
 *  it is one indexed read every half second, for a call that lasts under a minute. */
export async function waitForAnswer(id: string, ms: number): Promise<Ask | null> {
  const until = Date.now() + ms
  for (;;) {
    const ask = getAsk(id)
    if (!ask || ask.status !== 'open' || Date.now() >= until) return ask
    await new Promise((r) => setTimeout(r, 500))
  }
}
