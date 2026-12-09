/**
 * Accounts, memberships, sessions and invites. All the SQL for them lives here.
 *
 * The rules that must hold across several statements — the first account claims
 * a database exactly once, a project never loses its last admin, an invite is
 * spent once — are done inside one transaction each, because two requests that
 * each read "fine" and then each write is how a rule like these is broken.
 */
import { randomUUID } from 'node:crypto'
import { open, nowIso } from './index.ts'
import * as repo from './repo.ts'
import type { Project } from './repo.ts'
import { INVITE_DAYS, SESSION_DAYS, hashSecret, isRole, leavesNoAdmin, newSecret, type Role } from '../core/auth.ts'

export interface Account {
  id: string
  email: string
  name: string
  createdAt: string
}

export interface Member extends Account {
  role: Role
  joinedAt: string
}

const rowToAccount = (r: Record<string, unknown>): Account => ({
  id: String(r.id),
  email: String(r.email),
  name: String(r.name),
  createdAt: String(r.created_at),
})

const inDays = (days: number): string => new Date(Date.now() + days * 86_400_000).toISOString()

function transaction<T>(fn: () => T): T {
  const db = open()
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

/* --------------------------------------------------------------- accounts */

export function accountCount(): number {
  return Number((open().prepare(`SELECT COUNT(*) AS n FROM account`).get() as { n: number }).n)
}

export const accountsExist = (): boolean => accountCount() > 0

export function getAccount(id: string): Account | null {
  const r = open().prepare(`SELECT * FROM account WHERE id = ?`).get(id) as Record<string, unknown> | undefined
  return r ? rowToAccount(r) : null
}

/** The account and its stored hash, for checking a password. */
export function accountForLogin(email: string): (Account & { passwordHash: string }) | null {
  const r = open().prepare(`SELECT * FROM account WHERE email = ?`).get(email) as Record<string, unknown> | undefined
  return r ? { ...rowToAccount(r), passwordHash: String(r.password_hash) } : null
}

function insertAccount(email: string, name: string, passwordHash: string): Account {
  const id = randomUUID()
  open()
    .prepare(`INSERT INTO account (id, email, name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)`)
    .run(id, email, name, passwordHash, nowIso())
  return getAccount(id)!
}

/**
 * The first account. Refused once any account exists, decided inside the same
 * transaction that creates it. It becomes admin of every project already there,
 * so an install that had work before it had people loses none of it.
 */
export function claimInstall(email: string, name: string, passwordHash: string): Account {
  return transaction(() => {
    if (accountsExist()) throw new Error('this install already has accounts — sign in')
    const account = insertAccount(email, name, passwordHash)
    for (const p of repo.listProjects()) grant(account.id, p.id, 'admin')
    return account
  })
}

/* --------------------------------------------------------------- sessions */

/** A new session; the returned secret is shown once and only its hash is kept. */
export function openSession(accountId: string): { secret: string; expiresAt: string } {
  const secret = newSecret()
  const expiresAt = inDays(SESSION_DAYS)
  const db = open()
  db.prepare(`DELETE FROM session WHERE expires_at < ?`).run(nowIso())
  db.prepare(`INSERT INTO session (id, account_id, created_at, expires_at) VALUES (?, ?, ?, ?)`).run(
    hashSecret(secret), accountId, nowIso(), expiresAt,
  )
  return { secret, expiresAt }
}

export function accountForSession(secret: string): Account | null {
  if (!secret) return null
  const r = open()
    .prepare(
      `SELECT a.* FROM session s JOIN account a ON a.id = s.account_id WHERE s.id = ? AND s.expires_at > ?`,
    )
    .get(hashSecret(secret), nowIso()) as Record<string, unknown> | undefined
  return r ? rowToAccount(r) : null
}

export function closeSession(secret: string): void {
  open().prepare(`DELETE FROM session WHERE id = ?`).run(hashSecret(secret))
}

/* ------------------------------------------------------------ memberships */

export function roleIn(accountId: string, projectId: string): Role | null {
  const r = open()
    .prepare(`SELECT role FROM membership WHERE account_id = ? AND project_id = ?`)
    .get(accountId, projectId) as { role: string } | undefined
  return r && isRole(r.role) ? r.role : null
}

export function grant(accountId: string, projectId: string, role: Role): void {
  open()
    .prepare(
      `INSERT INTO membership (account_id, project_id, role, created_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(account_id, project_id) DO NOTHING`,
    )
    .run(accountId, projectId, role, nowIso())
}

/** The projects an account belongs to, oldest first, with its role in each. */
export function projectsOf(accountId: string): Array<{ project: Project; role: Role }> {
  const rows = open()
    .prepare(`SELECT project_id, role FROM membership WHERE account_id = ? ORDER BY created_at, project_id`)
    .all(accountId) as Array<{ project_id: string; role: string }>
  const out: Array<{ project: Project; role: Role }> = []
  for (const r of rows) {
    const project = repo.getProject(r.project_id)
    if (project && isRole(r.role)) out.push({ project, role: r.role })
  }
  return out
}

export function membersOf(projectId: string): Member[] {
  const rows = open()
    .prepare(
      `SELECT a.*, m.role AS role, m.created_at AS joined_at
       FROM membership m JOIN account a ON a.id = m.account_id
       WHERE m.project_id = ? ORDER BY (m.role = 'admin') DESC, a.name COLLATE NOCASE`,
    )
    .all(projectId) as Array<Record<string, unknown>>
  return rows.map((r) => ({ ...rowToAccount(r), role: r.role as Role, joinedAt: String(r.joined_at) }))
}

/** Change a member's role, or remove them (`role: null`), never leaving a project
 *  with nobody who can open its settings. */
export function changeMembership(projectId: string, accountId: string, role: Role | null): void {
  transaction(() => {
    const members = membersOf(projectId).map((m) => ({ accountId: m.id, role: m.role }))
    if (!members.some((m) => m.accountId === accountId)) throw new Error('that person is not in this project')
    if (leavesNoAdmin(members, { accountId, role })) {
      throw new Error('a project needs at least one admin — make someone else an admin first')
    }
    const db = open()
    if (role === null) {
      db.prepare(`DELETE FROM membership WHERE account_id = ? AND project_id = ?`).run(accountId, projectId)
    } else {
      db.prepare(`UPDATE membership SET role = ? WHERE account_id = ? AND project_id = ?`).run(role, accountId, projectId)
    }
  })
}

/* ---------------------------------------------------------- active project */

/**
 * The project an account is looking at: the one it chose if it is still in it,
 * otherwise the first it belongs to, otherwise none. Never falls back to the
 * daemon's own active project — that one belongs to nobody in particular.
 */
export function activeFor(accountId: string): Project | null {
  const r = open().prepare(`SELECT active_project FROM account WHERE id = ?`).get(accountId) as
    | { active_project: string | null }
    | undefined
  const mine = projectsOf(accountId)
  const chosen = mine.find((m) => m.project.id === r?.active_project)
  return (chosen ?? mine[0])?.project ?? null
}

export function setActiveFor(accountId: string, projectId: string): Project {
  if (!roleIn(accountId, projectId)) throw new Error('you are not in that project')
  open().prepare(`UPDATE account SET active_project = ? WHERE id = ?`).run(projectId, accountId)
  return repo.getProject(projectId)!
}

/** A new project, with its creator as its admin, in one transaction. */
export function createProjectFor(accountId: string, name: string, note?: string): Project {
  return transaction(() => {
    const project = repo.createProject(name, note)
    grant(accountId, project.id, 'admin')
    return project
  })
}

/* ---------------------------------------------------------------- invites */

export interface InviteView {
  id: string
  role: Role
  createdAt: string
  expiresAt: string
  createdBy: string | null
}

/** The secret goes into a link and is shown once. */
export function createInvite(projectId: string, role: Role, by: string | null): { secret: string; invite: InviteView } {
  if (!repo.getProject(projectId)) throw new Error('no such project')
  const secret = newSecret()
  const id = hashSecret(secret)
  const expiresAt = inDays(INVITE_DAYS)
  open()
    .prepare(`INSERT INTO invite (id, project_id, role, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)`)
    .run(id, projectId, role, by, nowIso(), expiresAt)
  return { secret, invite: { id, role, createdAt: nowIso(), expiresAt, createdBy: by } }
}

export function pendingInvites(projectId: string): InviteView[] {
  const rows = open()
    .prepare(
      `SELECT i.*, a.name AS by_name FROM invite i LEFT JOIN account a ON a.id = i.created_by
       WHERE i.project_id = ? AND i.used_at IS NULL AND i.expires_at > ? ORDER BY i.created_at DESC`,
    )
    .all(projectId, nowIso()) as Array<Record<string, unknown>>
  return rows.map((r) => ({
    id: String(r.id),
    role: r.role as Role,
    createdAt: String(r.created_at),
    expiresAt: String(r.expires_at),
    createdBy: r.by_name ? String(r.by_name) : null,
  }))
}

export function revokeInvite(projectId: string, id: string): boolean {
  return open().prepare(`DELETE FROM invite WHERE id = ? AND project_id = ? AND used_at IS NULL`).run(id, projectId).changes > 0
}

/** What an unused, unexpired invite is for, or null. Says nothing else about the
 *  project: the page that shows it has not signed anybody in yet. */
export function inviteInfo(secret: string): { project: { name: string }; role: Role } | null {
  const r = open()
    .prepare(`SELECT project_id, role FROM invite WHERE id = ? AND used_at IS NULL AND expires_at > ?`)
    .get(hashSecret(secret), nowIso()) as { project_id: string; role: string } | undefined
  const project = r ? repo.getProject(r.project_id) : null
  return r && project && isRole(r.role) ? { project: { name: project.name }, role: r.role } : null
}

/**
 * Spend an invite: make `accountId` (or a new account, built by `make`) a member.
 * One transaction, so two people opening the same link cannot both get in.
 */
export function acceptInvite(secret: string, who: string | (() => Account)): { account: Account; project: Project; role: Role } {
  return transaction(() => {
    const id = hashSecret(secret)
    const r = open()
      .prepare(`SELECT project_id, role FROM invite WHERE id = ? AND used_at IS NULL AND expires_at > ?`)
      .get(id, nowIso()) as { project_id: string; role: string } | undefined
    const project = r ? repo.getProject(r.project_id) : null
    if (!r || !project || !isRole(r.role)) throw new Error('this invite is not valid any more — ask for a new one')
    const account = typeof who === 'string' ? getAccount(who) : who()
    if (!account) throw new Error('no such account')
    if (roleIn(account.id, project.id)) throw new Error('you are already in that project')
    grant(account.id, project.id, r.role)
    open().prepare(`UPDATE invite SET used_at = ? WHERE id = ?`).run(nowIso(), id)
    return { account, project, role: r.role }
  })
}

/** Used by acceptInvite's `make`: an account created inside its transaction. */
export const createAccount = insertAccount

/** The project a record belongs to, for refusing an id that names someone else's. */
export function projectOf(table: 'job' | 'draft' | 'asset', id: string): string | null {
  const r = open().prepare(`SELECT project_id FROM ${table} WHERE id = ?`).get(id) as { project_id: string } | undefined
  return r?.project_id ?? null
}
