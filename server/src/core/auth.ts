/**
 * Accounts, roles and who may call what. Pure: no database, no clock it does not
 * receive, so every rule here is testable on its own and the daemon only has to
 * apply them.
 *
 * Two roles, per project: `admin` and `user`. A user can do everything in a
 * project except open its settings; an admin can also do that. The settings page
 * is the one a person's mistakes there cost somebody else — it holds the
 * project's credential, its deletion and its membership — so the line is drawn
 * around exactly that page and its routes, and nowhere else.
 */
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'

export type Role = 'admin' | 'user'
export const ROLES: readonly Role[] = ['admin', 'user']

export const isRole = (v: unknown): v is Role => v === 'admin' || v === 'user'

/** The session cookie. HttpOnly: a page's script never needs to read it. */
export const SESSION_COOKIE = 'atelier_session'
/** Sent by the extension, which has no cookie jar worth trusting. */
export const SESSION_HEADER = 'x-atelier-session'
/** Required on a cookie-authenticated write. It is not in the CORS allow-list, so
 *  a page on another origin cannot get a preflight past it. */
export const UI_HEADER = 'x-atelier-ui'

export const SESSION_DAYS = 30
export const INVITE_DAYS = 7
export const MIN_PASSWORD = 10

export function normaliseEmail(raw: unknown): string {
  const email = String(raw ?? '').trim().toLowerCase()
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error('that is not an email address')
  }
  return email
}

export function checkPassword(raw: unknown): string {
  const password = String(raw ?? '')
  if (password.length < MIN_PASSWORD) throw new Error(`a password needs at least ${MIN_PASSWORD} characters`)
  if (password.length > 200) throw new Error('that password is too long')
  return password
}

export function checkName(raw: unknown, email: string): string {
  const name = String(raw ?? '').trim().slice(0, 80)
  return name || email.split('@')[0]!
}

/* ---------------------------------------------------------------- secrets */

/** A secret handed to a person once (a session, an invite). Only its hash is kept. */
export const newSecret = (): string => randomBytes(32).toString('base64url')
export const hashSecret = (secret: string): string => createHash('sha256').update(secret).digest('hex')

const KEYLEN = 64

function derive(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password.normalize('NFKC'), salt, KEYLEN, (err, key) => (err ? reject(err) : resolve(key)))
  })
}

/** `scrypt$<salt>$<hash>`, both base64url. Asynchronous so a login does not stall
 *  the event loop the live stream runs on. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16)
  return `scrypt$${salt.toString('base64url')}$${(await derive(password, salt)).toString('base64url')}`
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [kind, salt, hash] = stored.split('$')
  if (kind !== 'scrypt' || !salt || !hash) return false
  const want = Buffer.from(hash, 'base64url')
  const got = await derive(password, Buffer.from(salt, 'base64url'))
  return want.length === got.length && timingSafeEqual(want, got)
}

/* ------------------------------------------------------------- the rules */

/**
 * Routes only a project's admin may call, and the HTTP-level paths that are the
 * same thing by another door. Enforced by the daemon, not just hidden by the page.
 *
 * Framed as a list of what is restricted rather than a list of what is allowed,
 * and checked by a test that walks every route: a route that is neither here nor
 * in OPEN_TO_ANY_ACCOUNT is a member route, which is the right default for the
 * work and the wrong one for anything about the project itself — so the test
 * makes a new `projects.` or `members.` route say which it is.
 */
export const ADMIN_ROUTES: ReadonlySet<string> = new Set([
  '/api/projects.rename',
  '/api/projects.setNote',
  '/api/projects.rotateToken',
  '/api/projects.delete',
  '/api/members.list',
  '/api/members.setRole',
  '/api/members.remove',
  '/api/invites.list',
  '/api/invites.create',
  '/api/invites.revoke',
])

/** Routes about the account rather than a project: no membership is asked for. */
export const ACCOUNT_ROUTES: ReadonlySet<string> = new Set([
  '/api/auth.me',
  '/api/auth.logout',
  '/api/projects.list',
  '/api/projects.create',
  '/api/projects.activate',
  '/api/overview',
  // The person's half of an ask. A project token is refused on both, so an agent
  // cannot answer its own question or approve its own permission prompt.
  '/api/asks.list',
  '/api/asks.answer',
])

/** Reachable with no session at all. Everything else, once an account exists,
 *  needs one. */
export const PUBLIC_ROUTES: ReadonlySet<string> = new Set([
  '/api/auth.status',
  '/api/auth.setup',
  '/api/auth.login',
  '/api/auth.inviteInfo',
  '/api/auth.acceptInvite',
])

export type Access = 'public' | 'account' | 'admin' | 'member'

export function accessFor(path: string): Access {
  if (PUBLIC_ROUTES.has(path)) return 'public'
  if (ACCOUNT_ROUTES.has(path)) return 'account'
  if (ADMIN_ROUTES.has(path)) return 'admin'
  return 'member'
}

/** What a request may do given the caller's role in the project it names. */
export function mayCall(path: string, role: Role | null): boolean {
  const need = accessFor(path)
  if (need === 'public' || need === 'account') return true
  if (role === null) return false
  return need === 'member' ? true : role === 'admin'
}

/** Would this change leave a project without an admin? The rule that stops a
 *  project from becoming something nobody can open the settings of. */
export function leavesNoAdmin(members: Array<{ accountId: string; role: Role }>, change: { accountId: string; role: Role | null }): boolean {
  const after = members
    .map((m) => (m.accountId === change.accountId ? { ...m, role: change.role } : m))
    .filter((m) => m.role === 'admin')
  return after.length === 0
}

/* ------------------------------------------------------ failed-login limit */

/** Failures per key, within a window. In memory: a restart forgives, which costs
 *  an attacker nothing they did not already have and costs a person nothing. */
export class Throttle {
  private readonly seen = new Map<string, number[]>()
  private readonly limit: number
  private readonly windowMs: number

  constructor(limit = 8, windowMs = 10 * 60_000) {
    this.limit = limit
    this.windowMs = windowMs
  }

  blocked(key: string, now = Date.now()): boolean {
    return this.recent(key, now).length >= this.limit
  }

  fail(key: string, now = Date.now()): void {
    this.seen.set(key, [...this.recent(key, now), now])
  }

  clear(key: string): void {
    this.seen.delete(key)
  }

  private recent(key: string, now: number): number[] {
    const kept = (this.seen.get(key) ?? []).filter((t) => now - t < this.windowMs)
    if (kept.length) this.seen.set(key, kept)
    else this.seen.delete(key)
    return kept
  }
}
