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
import { ownerName } from '../core/names.ts'
import { ACCESS_MINUTES, INVITE_DAYS, SESSION_DAYS, checkName, hashSecret, isRole, leavesNoAdmin, newSecret, type Role } from '../core/auth.ts'

export interface Account {
  id: string
  email: string
  name: string
  createdAt: string
  emailVerified: boolean
  /** The person's name in addresses. */
  handle: string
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
  emailVerified: r.email_verified_at != null,
  handle: String(r.handle ?? ''),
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
  const db = open()
  const handle = ownerName(name, (n) => !!db.prepare(`SELECT 1 FROM account WHERE handle = ?`).get(n))
  db.prepare(`INSERT INTO account (id, email, name, password_hash, created_at, handle) VALUES (?, ?, ?, ?, ?, ?)`)
    .run(id, email, name, passwordHash, nowIso(), handle)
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
    open().prepare(`UPDATE project SET owner_id = ? WHERE owner_id IS NULL`).run(account.id)
    return account
  })
}

/* --------------------------------------------------------------- sessions */

/** A new session; the returned secret is shown once and only its hash is kept. */
export function openSession(accountId: string): { secret: string; sessionId: string; expiresAt: string } {
  const secret = newSecret()
  const expiresAt = inDays(SESSION_DAYS)
  const db = open()
  db.prepare(`DELETE FROM session WHERE expires_at < ?`).run(nowIso())
  db.prepare(`INSERT INTO session (id, account_id, created_at, expires_at) VALUES (?, ?, ?, ?)`).run(
    hashSecret(secret), accountId, nowIso(), expiresAt,
  )
  return { secret, sessionId: hashSecret(secret), expiresAt }
}

export interface Live { sessionId: string; account: Account; expiresAt: string }

const live = (r: Record<string, unknown> | undefined): Live | null =>
  r ? { sessionId: String(r.session_id), account: rowToAccount(r), expiresAt: String(r.session_expires) } : null

/** Whose session this is: a page's cookie, or a refresh token. */
export function sessionFor(secret: string): Live | null {
  if (!secret) return null
  return live(open()
    .prepare(`SELECT a.*, s.id AS session_id, s.expires_at AS session_expires FROM session s JOIN account a ON a.id = s.account_id WHERE s.id = ? AND s.expires_at > ?`)
    .get(hashSecret(secret), nowIso()) as Record<string, unknown> | undefined)
}

/** Whose access token this is. It is worth nothing once its session has ended. */
export function sessionForAccess(token: string): Live | null {
  if (!token) return null
  const now = nowIso()
  return live(open()
    .prepare(`SELECT a.*, s.id AS session_id, s.expires_at AS session_expires FROM access t JOIN session s ON s.id = t.session_id
              JOIN account a ON a.id = s.account_id WHERE t.id = ? AND t.expires_at > ? AND s.expires_at > ?`)
    .get(hashSecret(token), now, now) as Record<string, unknown> | undefined)
}

export function sessionLives(sessionId: string): boolean {
  return !!open().prepare(`SELECT 1 FROM session WHERE id = ? AND expires_at > ?`).get(sessionId, nowIso())
}

/** A new access token for a session. The ones already given out keep working. */
export function openAccess(sessionId: string): { token: string; expiresIn: number } {
  const token = newSecret()
  const db = open()
  db.prepare(`DELETE FROM access WHERE expires_at < ?`).run(nowIso())
  db.prepare(`INSERT INTO access (id, session_id, expires_at) VALUES (?, ?, ?)`)
    .run(hashSecret(token), sessionId, new Date(Date.now() + ACCESS_MINUTES * 60_000).toISOString())
  return { token, expiresIn: ACCESS_MINUTES * 60 }
}

/** A session in use does not run out. Written at most once a day; says whether it was. */
export function keepSession(sessionId: string): boolean {
  return open().prepare(`UPDATE session SET expires_at = ? WHERE id = ? AND expires_at > ? AND expires_at < ?`)
    .run(inDays(SESSION_DAYS), sessionId, nowIso(), inDays(SESSION_DAYS - 1)).changes > 0
}

export function closeSession(sessionId: string): void {
  open().prepare(`DELETE FROM session WHERE id = ?`).run(sessionId)
}

/** Sign an account out everywhere, or everywhere but here. */
function closeSessionsOf(accountId: string, except: string | null): void {
  open().prepare(`DELETE FROM session WHERE account_id = ? AND id IS NOT ?`).run(accountId, except)
}

/* ------------------------------------------------------------------ google */

/** How an account can be signed in to. */
export function waysIn(accountId: string): { password: boolean; google: string | null } {
  const r = open().prepare(`SELECT a.password_hash AS h, g.email AS g FROM account a LEFT JOIN google_identity g ON g.account_id = a.id WHERE a.id = ?`)
    .get(accountId) as { h: string; g: string | null } | undefined
  return { password: Boolean(r?.h), google: r?.g ?? null }
}

/** Connect a Google account to this one. False when either already has another. */
export function linkGoogle(accountId: string, sub: string, email: string): boolean {
  const db = open()
  const have = db.prepare(`SELECT sub, account_id FROM google_identity WHERE sub = ? OR account_id = ?`).all(sub, accountId) as Array<{ sub: string; account_id: string }>
  if (have.length) return have.length === 1 && have[0]!.sub === sub && have[0]!.account_id === accountId
  db.prepare(`INSERT INTO google_identity (sub, account_id, email, created_at) VALUES (?, ?, ?, ?)`).run(sub, accountId, email, nowIso())
  return true
}

export function unlinkGoogle(accountId: string): void {
  open().prepare(`DELETE FROM google_identity WHERE account_id = ?`).run(accountId)
}

/**
 * The account a Google sign-in opens, made if there is none. Null when an account has that address
 * and Google does not speak for it: its owner signs in as before and connects Google themselves.
 */
export function enterWithGoogle(who: { sub: string; email: string; name: string; speaksFor: boolean }): Account | null {
  return transaction(() => {
    const db = open()
    const known = db.prepare(`SELECT account_id FROM google_identity WHERE sub = ?`).get(who.sub) as { account_id: string } | undefined
    if (known) return getAccount(known.account_id)
    const existing = accountForLogin(who.email)
    if (existing) {
      if (!who.speaksFor || waysIn(existing.id).google) return null
      if (!existing.emailVerified) {
        // Whoever made this account never showed the address was theirs, and Google says whose it is.
        // Nothing they set up may go on working: not the password, a sign-in, a mailed link or an agent.
        db.prepare(`UPDATE account SET password_hash = '' WHERE id = ?`).run(existing.id)
        closeSessionsOf(existing.id, null)
        db.prepare(`DELETE FROM mail_token WHERE account_id = ?`).run(existing.id)
        db.prepare(`DELETE FROM connector WHERE account_id = ?`).run(existing.id)
      }
      linkGoogle(existing.id, who.sub, who.email)
      markVerified(existing.id)
      return getAccount(existing.id)
    }
    const made = insertAccount(who.email, checkName(who.name, who.email), '')
    linkGoogle(made.id, who.sub, who.email)
    markVerified(made.id)
    return getAccount(made.id)
  })
}

/* ------------------------------------------------------- links sent by mail */

export type LinkKind = 'verify' | 'reset' | 'email'
const LINK_MINUTES: Record<LinkKind, number> = { verify: 24 * 60, reset: 60, email: 24 * 60 }

/** A link for one purpose. Earlier ones keep working until one is used: people click the older mail. */
export function openLink(accountId: string, kind: LinkKind, email: string): string {
  const secret = newSecret()
  const db = open()
  db.prepare(`DELETE FROM mail_token WHERE expires_at < ?`).run(nowIso())
  db.prepare(`INSERT INTO mail_token (id, account_id, kind, email, expires_at) VALUES (?, ?, ?, ?, ?)`)
    .run(hashSecret(secret), accountId, kind, email, new Date(Date.now() + LINK_MINUTES[kind] * 60_000).toISOString())
  return secret
}

/** What an unspent link is for, or null. */
export function linkInfo(secret: string): { account: Account; kind: LinkKind; email: string } | null {
  const r = open().prepare(`SELECT account_id, kind, email FROM mail_token WHERE id = ? AND expires_at > ?`)
    .get(hashSecret(secret), nowIso()) as { account_id: string; kind: LinkKind; email: string } | undefined
  const account = r ? getAccount(r.account_id) : null
  return r && account ? { account, kind: r.kind, email: r.email } : null
}

const DEAD_LINK = 'this link is not valid any more — ask for a new one'

/** Use a link that confirms an address: the account's own, or the one it is changing to. */
export function confirmAddress(secret: string): { account: Account; changedFrom: string | null } {
  return transaction(() => {
    const link = linkInfo(secret)
    if (!link || link.kind === 'reset') throw new Error(DEAD_LINK)
    const db = open()
    const { account, email } = link
    if (link.kind === 'verify') {
      if (account.email !== email) throw new Error(DEAD_LINK)
      db.prepare(`DELETE FROM mail_token WHERE account_id = ? AND kind = 'verify'`).run(account.id)
      markVerified(account.id)
      return { account: getAccount(account.id)!, changedFrom: null }
    }
    if (accountForLogin(email)) throw new Error('that email already has an account')
    // Every other link was for the old address, a password reset included.
    db.prepare(`DELETE FROM mail_token WHERE account_id = ?`).run(account.id)
    db.prepare(`UPDATE account SET email = ?, email_verified_at = ? WHERE id = ?`).run(email, nowIso(), account.id)
    return { account: getAccount(account.id)!, changedFrom: account.email }
  })
}

function markVerified(accountId: string): void {
  open().prepare(`UPDATE account SET email_verified_at = COALESCE(email_verified_at, ?) WHERE id = ?`).run(nowIso(), accountId)
}

/** Use a reset link. Whoever was signed in is signed out: a reset is also how somebody is put out. */
export function resetPassword(secret: string, passwordHash: string): Account {
  return transaction(() => {
    const link = linkInfo(secret)
    if (!link || link.kind !== 'reset' || link.account.email !== link.email) throw new Error(DEAD_LINK)
    changePassword(link.account.id, passwordHash, null)
    markVerified(link.account.id)
    return getAccount(link.account.id)!
  })
}

/** Set a password, end every other sign-in, and spend links that could still change the account. */
export function changePassword(accountId: string, passwordHash: string, keepSessionId: string | null): void {
  const db = open()
  db.prepare(`UPDATE account SET password_hash = ? WHERE id = ?`).run(passwordHash, accountId)
  db.prepare(`DELETE FROM mail_token WHERE account_id = ? AND kind IN ('reset', 'email')`).run(accountId)
  closeSessionsOf(accountId, keepSessionId)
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
    // Its address carries their name, so it stays theirs whoever else runs it.
    if (role !== 'admin' && repo.getProject(projectId)?.ownerId === accountId) throw new Error('this is their project, so they stay its admin')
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
    const project = repo.createProject(name, note, accountId)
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
  /** The address it was mailed to, if it was. */
  email: string | null
}

/** The secret goes into a link and is shown once. */
export function createInvite(projectId: string, role: Role, by: string | null, email: string | null = null): { secret: string; invite: InviteView } {
  if (!repo.getProject(projectId)) throw new Error('no such project')
  const secret = newSecret()
  const id = hashSecret(secret)
  const expiresAt = inDays(INVITE_DAYS)
  open()
    .prepare(`INSERT INTO invite (id, project_id, role, created_by, created_at, expires_at, email) VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(id, projectId, role, by, nowIso(), expiresAt, email)
  return { secret, invite: { id, role, createdAt: nowIso(), expiresAt, createdBy: by, email } }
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
    email: r.email ? String(r.email) : null,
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
      .prepare(`SELECT project_id, role, email FROM invite WHERE id = ? AND used_at IS NULL AND expires_at > ?`)
      .get(id, nowIso()) as { project_id: string; role: string; email: string | null } | undefined
    const project = r ? repo.getProject(r.project_id) : null
    if (!r || !project || !isRole(r.role)) throw new Error('this invite is not valid any more — ask for a new one')
    const account = typeof who === 'string' ? getAccount(who) : who()
    if (!account) throw new Error('no such account')
    if (roleIn(account.id, project.id)) throw new Error('you are already in that project')
    grant(account.id, project.id, r.role)
    open().prepare(`UPDATE invite SET used_at = ? WHERE id = ?`).run(nowIso(), id)
    if (r.email && r.email === account.email) markVerified(account.id)
    return { account, project, role: r.role }
  })
}

/** Used by acceptInvite's `make`: an account created inside its transaction. */
export const createAccount = insertAccount

/** The project a record belongs to, for refusing an id that names someone else's. */
export function projectOf(table: 'job' | 'draft' | 'asset' | 'ticket', id: string): string | null {
  const r = open().prepare(`SELECT project_id FROM ${table} WHERE id = ?`).get(id) as { project_id: string } | undefined
  return r?.project_id ?? null
}
