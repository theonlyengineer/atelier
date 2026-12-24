/**
 * Accounts, roles and who may call what. Pure: no database, no clock it does not
 * receive, so every rule here is testable on its own and the daemon only has to
 * apply them.
 *
 * Three roles, per project: `admin`, `user` and `reporter`. A user can do
 * everything in a project except open its settings; an admin can also do that.
 * The settings page is the one a person's mistakes there cost somebody else — it
 * holds the project's credential, its deletion and its membership — so the line
 * is drawn around exactly that page and its routes, and nowhere else.
 *
 * A reporter is a customer or a tester who files tickets and follows them, and
 * does nothing else: no connection file, no runs, no assets, no workflows. The
 * list of what they may call is REPORTER_ROUTES, an allow-list, because the
 * default for a new route is a member route and a member route is far too much
 * for someone who is not part of the team.
 */
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'

export type Role = 'admin' | 'user' | 'reporter'
export const ROLES: readonly Role[] = ['admin', 'user', 'reporter']

export const isRole = (v: unknown): v is Role => v === 'admin' || v === 'user' || v === 'reporter'

/** Part of the team: may work in the project, and its agent may drive their browser. */
export const isTeam = (role: Role | null): boolean => role === 'admin' || role === 'user'

/** The session cookie. HttpOnly: a page's script never needs to read it. */
export const SESSION_COOKIE = 'atelier_session'
/** An access token, sent by the extension and the phone app: neither has a cookie jar worth trusting. */
export const SESSION_HEADER = 'x-atelier-session'
/** Required on a cookie-authenticated write. It is not in the CORS allow-list, so
 *  a page on another origin cannot get a preflight past it. */
export const UI_HEADER = 'x-atelier-ui'

/** How long a sign-in lasts without being used. Using it starts the count again. */
export const SESSION_DAYS = 60
/** How long an access token lasts. Its expiry signs nobody out: the client trades its
 *  refresh token for another. */
export const ACCESS_MINUTES = 60
/** Routes that make or renew a sign-in, so a dead access token sent with one is ignored.
 *  Every other route answers it with 401, the public ones too: told "nobody is signed in",
 *  a client would show the login to somebody who only needed a new token. */
export const SIGNIN_ROUTES: ReadonlySet<string> = new Set([
  '/api/auth.refresh', '/api/auth.login', '/api/auth.signup', '/api/auth.setup',
  '/api/auth.exchange', '/api/auth.forgot', '/api/auth.linkInfo', '/api/auth.reset', '/api/auth.verify',
])
export const INVITE_DAYS = 7

export function normaliseEmail(raw: unknown): string {
  const email = String(raw ?? '').trim().toLowerCase()
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error('that is not an email address')
  }
  return email
}

export function checkPassword(raw: unknown): string {
  const password = String(raw ?? '')
  if (!password) throw new Error('a password is required')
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
  '/api/projects.setArchive',
  '/api/projects.rotateToken',
  '/api/projects.delete',
  '/api/members.list',
  '/api/members.setRole',
  '/api/members.remove',
  '/api/invites.list',
  '/api/invites.create',
  '/api/invites.revoke',
  // Which sites the QA button appears on. Not an agent tool, like the rest of the
  // project's own settings: a string in a config file must not decide what a
  // customer's browser draws on a page.
  '/api/qa.domains.get',
  '/api/qa.domains.set',
])

/** Every route a reporter may call, and no other member route. Tickets are further
 *  narrowed in the handler: a reporter reaches only their own. */
export const REPORTER_ROUTES: ReadonlySet<string> = new Set([
  '/api/qa.config',
  '/api/tickets.create',
  '/api/tickets.list',
  '/api/tickets.get',
  '/api/tickets.comment',
  '/api/tickets.update',
  '/api/tickets.delete',
])

/** Routes about the account rather than a project: no membership is asked for. */
export const ACCOUNT_ROUTES: ReadonlySet<string> = new Set([
  '/api/devices.sync',
  '/api/auth.me',
  '/api/auth.logout',
  '/api/auth.sendVerification',
  '/api/auth.changePassword',
  '/api/auth.changeEmail',
  '/api/auth.disconnectGoogle',
  '/api/projects.list',
  '/api/projects.create',
  '/api/projects.activate',
  '/api/overview',
  // The person's half of an ask. A project token is refused on both, so an agent
  // cannot answer its own question or approve its own permission prompt.
  '/api/asks.list',
  '/api/asks.answer',
  // Likewise what an agent told this person: only they can say it was read.
  '/api/notifications.seen',
])

/** Reachable with no session at all. Everything else, once an account exists,
 *  needs one. */
export const PUBLIC_ROUTES: ReadonlySet<string> = new Set([
  '/api/auth.status',
  '/api/auth.setup',
  '/api/auth.login',
  '/api/auth.refresh',
  '/api/auth.signup',
  // Trades the one-time code a Google sign-in ends with; useless without its verifier.
  '/api/auth.exchange',
  // What a link in a mail opens: whoever holds the link is the person it was sent to.
  '/api/auth.forgot',
  '/api/auth.linkInfo',
  '/api/auth.reset',
  '/api/auth.verify',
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
  if (role === 'reporter') return need === 'member' && REPORTER_ROUTES.has(path)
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
