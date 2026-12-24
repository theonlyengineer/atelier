/**
 * Who is calling, and what that caller may do. The daemon asks `authorize()`
 * before it runs any route; the routes here are the ones that exist only because
 * accounts do.
 *
 * Identity is passed in, never held in a module variable: the daemon serves
 * several people at once, and a variable here would be two of them sharing one
 * answer to "who am I".
 */
import { pickProject } from '../core/names.ts'
import { deviceSync } from './apps.ts'
import * as repo from '../db/repo.ts'
import * as accounts from '../db/accounts.ts'
import type { Account } from '../db/accounts.ts'
import { packCounts } from '../core/projectpack.ts'
import {
  Throttle, accessFor, checkName, checkPassword, hashPassword, isRole, isTeam, mayCall, normaliseEmail, verifyPassword,
  type Role,
} from '../core/auth.ts'
import type { ApiDeps } from './api.ts'
import { googleOn, redeem } from './google.ts'
import { changeEmailMail, emailNotice, inviteMail, mailHeld, mailOn, passwordNotice, postMail, resetMail, sendMail, verifyMail } from '../mail.ts'

/**
 * - `open`: no account exists yet, so the daemon behaves as it did before accounts.
 * - `account`: a signed-in person.
 * - `agent`: somebody holding a project's token. Acts as a plain user of that one
 *   project and never as an admin — a token is a copy-pasted string, and a string
 *   in a config file must not be able to grant itself anything.
 */
export type Caller =
  | { kind: 'open' }
  | { kind: 'account'; account: Account }
  | { kind: 'agent'; projectId: string; accountId: string | null }

export interface Ctx {
  caller: Caller
  /** Where the request came from, for throttling. */
  remote: string
  /** The session the request came in on, if any. */
  sessionId: string | null
  /** The caller asked for its tokens in the body (the extension and the app have no cookie). */
  wantsToken: boolean
  /** The address to put in a link, from originFor: never the Host header as it came. */
  origin: string
  /** Start a session for this response: a cookie for a page, a body for the extension. */
  startSession(secret: string): void
  endSession(): void
}

export class AccessError extends Error {
  readonly status: 401 | 403
  /** The sign-in itself is over, which is the only thing that logs a client out. */
  readonly ended: boolean
  constructor(status: 401 | 403, message: string, ended = false) {
    super(message)
    this.ended = ended
    this.name = 'AccessError'
    this.status = status
  }
}

type AccountHandler = (body: any, deps: ApiDeps, ctx: Ctx) => unknown | Promise<unknown>

const missing = (name: string) => {
  throw new Error(`${name} is required`)
}

/* ------------------------------------------------------------ authorising */

/** Routes whose body names the project they act on as `id`, not `projectId`. */
const TARGETS_BY_ID = new Set([
  '/api/projects.rename', '/api/projects.setNote', '/api/projects.setArchive', '/api/projects.rotateToken', '/api/projects.delete',
])

/** The project an id-bearing route's record belongs to, so a member of one
 *  project cannot reach another's job, recording or asset by guessing its id. */
function ownerOf(path: string, body: any): string | null {
  const kind = path.slice('/api/'.length).split('.')[0]
  const id = body?.id ?? body?.draftId
  if (typeof id !== 'string' || !id) return null
  const table = kind === 'jobs' ? 'job' : kind === 'drafts' ? 'draft' : kind === 'assets' ? 'asset' : kind === 'tickets' ? 'ticket' : null
  if (!table) return null
  return accounts.projectOf(table, id)
}

/**
 * Decide whether `caller` may make this call, and which project it runs in.
 *
 * The scope is never "whatever is active globally" once accounts exist: it is a
 * project the caller is a member of, or the call is refused. A request that names
 * a project it does not belong to is refused rather than quietly run somewhere
 * else, which is what the repo layer does with an unknown id.
 */
export function authorize(path: string, body: any, caller: Caller): { scope: string | null } {
  const need = accessFor(path)
  if (caller.kind === 'open') return { scope: typeof body?.projectId === 'string' ? body.projectId : null }
  if (need === 'public') return { scope: null }

  if (caller.kind === 'agent') {
    if (need === 'admin' || (need === 'account' && path !== '/api/projects.list' && path !== '/api/overview')) {
      throw new AccessError(403, 'that is for a person on the dashboard — a project token cannot do it')
    }
    if (body?.projectId && body.projectId !== caller.projectId) {
      throw new AccessError(403, 'this token belongs to a different project')
    }
    return { scope: caller.projectId }
  }

  const id = caller.account.id
  const active = accounts.activeFor(id)?.id ?? null
  if (need === 'account') return { scope: active }

  const target = need === 'admin' && TARGETS_BY_ID.has(path) ? body?.id : (body?.projectId ?? active)
  if (typeof target !== 'string' || !target) throw new AccessError(403, 'you are not in a project yet — create one or ask for an invite')
  const role = accounts.roleIn(id, target)
  if (!role) throw new AccessError(403, 'you are not in that project')
  if (!mayCall(path, role)) throw new AccessError(403, 'only a project admin can do that')
  const owner = ownerOf(path, body)
  if (owner && owner !== target) throw new AccessError(403, 'that belongs to a different project')
  return { scope: need === 'admin' && TARGETS_BY_ID.has(path) ? (active ?? target) : target }
}

/** The browsers this caller may see: its own, or — for a project token — those of
 *  people in the project. Without accounts, all of them, as before. */
export function visibleBrowsers<T extends { accountId: string | null }>(browsers: T[], caller: Caller): T[] {
  if (caller.kind === 'account') return browsers.filter((c) => c.accountId === caller.account.id)
  if (caller.kind === 'agent') return browsers.filter((c) => c.accountId !== null && isTeam(accounts.roleIn(c.accountId, caller.projectId)))
  return browsers
}

/** A person's role in a project, for the daemon's own HTTP paths. */
export function roleFor(caller: Caller, projectId: string): Role | null {
  if (caller.kind === 'open') return 'admin'
  if (caller.kind === 'agent') return caller.projectId === projectId ? 'user' : null
  return accounts.roleIn(caller.account.id, projectId)
}

/* ---------------------------------------------------------------- views */

/** The projects a caller can see, each with the caller's role in it. */
export function projectCards(caller: Caller) {
  const mine: Array<{ project: repo.Project; role: Role }> =
    caller.kind === 'account'
      ? accounts.projectsOf(caller.account.id)
      : caller.kind === 'agent'
        ? [{ project: repo.getProject(caller.projectId)!, role: 'user' }]
        : repo.listProjects().map((project) => ({ project, role: 'admin' as Role }))
  return mine.map(({ project: p, role }) => {
    const counts = packCounts(p.id)
    return {
      id: p.id, name: p.name, slug: p.slug, owner: p.owner, note: p.note, archiveDays: p.archiveDays, createdAt: p.createdAt, role,
      contents: { ...repo.projectContents(p.id), assetBytes: counts.assetBytes, finishedRuns: counts.runs },
    }
  })
}

/** The project a caller names, among those they can see: by id, by `owner/name`, or by a name only one has. */
export function namedProject(caller: Caller, asked: string): repo.Project | null {
  return pickProject(caller.kind === 'account' ? accounts.projectsOf(caller.account.id).map((m) => m.project)
    : caller.kind === 'agent' ? [repo.getProject(caller.projectId)!] : repo.listProjects(), asked)
}

/** The project this caller is looking at, or null when it belongs to none. */
export function activeProjectFor(caller: Caller): repo.Project | null {
  if (caller.kind === 'account') return accounts.activeFor(caller.account.id)
  if (caller.kind === 'agent') return repo.getProject(caller.projectId)
  return repo.activeProject()
}

function activeCard(caller: Caller) {
  const p = activeProjectFor(caller)
  return p ? { id: p.id, name: p.name, slug: p.slug, owner: p.owner, note: p.note } : null
}

/* ---------------------------------------------------------------- routes */

const logins = new Throttle()

/** With no mail there is no way to confirm an address, so nobody is asked to. */
const confirmed = (a: Account): boolean => a.emailVerified || !mailOn()

/** The one thing an unconfirmed address holds back. Joining by invite is not: an admin chose them. */
export function mayMakeProjects(caller: Caller): void {
  if (caller.kind === 'account' && !confirmed(caller.account)) throw new AccessError(403, 'confirm your email first — open the link we sent you')
}

export const view = (a: Account) => ({ id: a.id, email: a.email, name: a.name, verified: confirmed(a) })

const person = (ctx: Ctx): Account => {
  if (ctx.caller.kind !== 'account') throw new AccessError(403, 'that is for a signed-in person')
  return ctx.caller.account
}

const verification = (a: Account, origin: string) => verifyMail(a.email, `${origin}/verify/${accounts.openLink(a.id, 'verify', a.email)}`)

/** The account exists whether or not the mail goes out: the page offers to send it again. */
function askToConfirm(a: Account, origin: string): void {
  if (!a.emailVerified && mailOn()) postMail(verification(a, origin))
}

/** Check the password of somebody already signed in, with the same limit as signing in. */
async function samePerson(a: Account, password: unknown): Promise<void> {
  const key = `own|${a.id}`
  if (logins.blocked(key)) throw new Error('too many attempts — wait a few minutes')
  if (!(await verifyPassword(String(password ?? ''), accounts.accountForLogin(a.email)?.passwordHash ?? ''))) {
    logins.fail(key)
    throw new Error('your current password is not right')
  }
  logins.clear(key)
}

function me(caller: Caller) {
  if (caller.kind !== 'account') return null
  const mine = accounts.projectsOf(caller.account.id)
  const active = accounts.activeFor(caller.account.id)
  return {
    account: view(caller.account),
    projects: mine.map((m) => ({ id: m.project.id, name: m.project.name, slug: m.project.slug, owner: m.project.owner, role: m.role })),
    active: active ? active.id : null,
  }
}

/** Signing in: a person types credentials, and a session is started either way —
 *  the daemon turns it into a cookie, or into a body for the extension. */
async function enter(ctx: Ctx, account: Account): Promise<unknown> {
  const { secret, sessionId } = accounts.openSession(account.id)
  ctx.startSession(secret)
  return { account: view(account), ...(ctx.wantsToken ? { ...accounts.openAccess(sessionId), refresh: secret } : {}) }
}

/** Who is asking, and what this install offers them: the answer a page starts from. */
export const statusFor = (caller: Caller | null) => ({
  accounts: accounts.accountsExist(),
  signedIn: caller?.kind === 'account' ? { ...view(caller.account), ...accounts.waysIn(caller.account.id) } : null,
  mail: mailOn(),
  google: googleOn(),
})

export const accountRoutes: Record<string, AccountHandler> = {
  '/api/devices.sync': deviceSync,

  '/api/auth.status': (_b, _d, ctx) => statusFor(ctx.caller),

  '/api/auth.setup': async (b, _d, ctx) => {
    if (accounts.accountsExist()) throw new Error('this install already has accounts — sign in')
    const email = normaliseEmail(b?.email)
    const account = accounts.claimInstall(email, checkName(b?.name, email), await hashPassword(checkPassword(b?.password)))
    askToConfirm(account, ctx.origin)
    return enter(ctx, account)
  },

  /** Anyone who can reach the daemon may make an account. It belongs to no project until they make
   *  one or open an invite, so it grants nothing by itself. */
  '/api/auth.signup': async (b, _d, ctx) => {
    if (!accounts.accountsExist()) throw new Error('there are no accounts yet — create the first one')
    const email = normaliseEmail(b?.email)
    if (accounts.accountForLogin(email)) throw new Error('that email already has an account — sign in')
    const account = accounts.createAccount(email, checkName(b?.name, email), await hashPassword(checkPassword(b?.password)))
    askToConfirm(account, ctx.origin)
    return enter(ctx, account)
  },

  '/api/auth.login': async (b, _d, ctx) => {
    if (!accounts.accountsExist()) throw new Error('there are no accounts yet')
    let email: string
    try {
      email = normaliseEmail(b?.email)
    } catch {
      throw new Error('email or password is not right')
    }
    const key = `${ctx.remote}|${email}`
    if (logins.blocked(key)) throw new Error('too many attempts — wait a few minutes')
    const found = accounts.accountForLogin(email)
    // Verified even when there is no such account, so the time taken does not
    // say which emails exist.
    const ok = await verifyPassword(String(b?.password ?? ''), found?.passwordHash || 'scrypt$AAAAAAAAAAAAAAAAAAAAAA$AAAA')
    if (!found || !ok) {
      logins.fail(key)
      throw new Error('email or password is not right')
    }
    logins.clear(key)
    return enter(ctx, found)
  },

  /**
   * A new access token for a refresh token. The refresh token stays the same: two callers can ask
   * at once (the popup and the worker, the app and its service), and replacing it would sign out
   * whichever came second. `ended` on the refusal is what a client may log out on; any other
   * failure, a proxy's 401 included, is not the daemon saying so.
   */
  '/api/auth.refresh': (b) => {
    const found = accounts.sessionFor(typeof b?.refresh === 'string' ? b.refresh : '')
    if (!found) throw new AccessError(401, 'your sign-in has ended — sign in again', true)
    accounts.keepSession(found.sessionId)
    return accounts.openAccess(found.sessionId)
  },

  '/api/auth.logout': (_b, _d, ctx) => {
    if (ctx.sessionId) accounts.closeSession(ctx.sessionId)
    ctx.endSession()
    return { signedOut: true }
  },

  '/api/auth.exchange': (b, _d, ctx) => {
    const account = redeem(b?.code, b?.verifier)
    if (!account) throw new Error('that sign-in did not finish — try again')
    return enter(ctx, account)
  },

  '/api/auth.disconnectGoogle': (_b, _d, ctx) => {
    const account = person(ctx)
    if (!accounts.waysIn(account.id).password) throw new Error('set a password first, or you could not sign in again')
    accounts.unlinkGoogle(account.id)
    return { disconnected: true }
  },

  /** The answer is the same whether or not there is such an account, and does not wait for the mail. */
  '/api/auth.forgot': (b, _d, ctx) => {
    if (!mailOn()) throw new Error('this Atelier is not set up to send email')
    const email = normaliseEmail(b?.email)
    const found = accounts.accountForLogin(email)
    if (found && !mailHeld('reset', email)) postMail(resetMail(email, `${ctx.origin}/reset/${accounts.openLink(found.id, 'reset', email)}`))
    return { asked: true }
  },

  /** For the page a link opens. Reading it spends nothing: mail scanners open links too. */
  '/api/auth.linkInfo': (b) => {
    const link = accounts.linkInfo(String(b?.token ?? ''))
    if (!link) throw new Error('this link is not valid any more — ask for a new one')
    return { kind: link.kind, email: link.email }
  },

  '/api/auth.reset': async (b, _d, ctx) => {
    const token = String(b?.token ?? '')
    if (accounts.linkInfo(token)?.kind !== 'reset') throw new Error('this link is not valid any more — ask for a new one')
    const account = accounts.resetPassword(token, await hashPassword(checkPassword(b?.password)))
    if (mailOn()) postMail(passwordNotice(account.email, `${ctx.origin}/forgot`))
    return enter(ctx, account)
  },

  '/api/auth.verify': (b) => {
    const { account, changedFrom } = accounts.confirmAddress(String(b?.token ?? ''))
    if (changedFrom && mailOn()) postMail(emailNotice(changedFrom))
    return { email: account.email }
  },

  '/api/auth.sendVerification': async (_b, _d, ctx) => {
    const account = person(ctx)
    if (account.emailVerified) return { sent: false }
    const held = mailHeld('verify', account.email)
    if (held) throw new Error(held)
    await sendMail(verification(account, ctx.origin))
    return { sent: true }
  },

  '/api/auth.changePassword': async (b, _d, ctx) => {
    const account = person(ctx)
    await samePerson(account, b?.current)
    accounts.changePassword(account.id, await hashPassword(checkPassword(b?.password)), ctx.sessionId)
    if (mailOn()) postMail(passwordNotice(account.email, `${ctx.origin}/forgot`))
    return { changed: true }
  },

  /** The address changes when the link sent to the new one is used, not before. */
  '/api/auth.changeEmail': async (b, _d, ctx) => {
    const account = person(ctx)
    if (!mailOn()) throw new Error('this Atelier is not set up to send email')
    const email = normaliseEmail(b?.email)
    await samePerson(account, b?.password)
    if (email === account.email) throw new Error('that is already your email')
    if (accounts.accountForLogin(email)) throw new Error('that email already has an account')
    const held = mailHeld('email', email)
    if (held) throw new Error(held)
    await sendMail(changeEmailMail(email, `${ctx.origin}/verify/${accounts.openLink(account.id, 'email', email)}`))
    return { sentTo: email }
  },

  '/api/auth.me': (_b, _d, ctx) => me(ctx.caller) ?? missing('a signed-in person'),

  '/api/auth.inviteInfo': (b) => {
    const info = accounts.inviteInfo(String(b?.token ?? ''))
    if (!info) throw new Error('this invite is not valid any more — ask for a new one')
    return { project: info.project.name, role: info.role }
  },

  /** Join with the account you are signed in as, or make one. Either way the
   *  invite is spent in the same transaction that adds the membership. */
  '/api/auth.acceptInvite': async (b, _d, ctx) => {
    const token = String(b?.token ?? '')
    if (!accounts.inviteInfo(token)) throw new Error('this invite is not valid any more — ask for a new one')
    if (ctx.caller.kind === 'account') {
      const done = accounts.acceptInvite(token, ctx.caller.account.id)
      accounts.setActiveFor(done.account.id, done.project.id)
      return { joined: done.project.name, role: done.role }
    }
    const email = normaliseEmail(b?.email)
    if (accounts.accountForLogin(email)) throw new Error('that email already has an account — sign in, then open the invite again')
    const name = checkName(b?.name, email)
    const hash = await hashPassword(checkPassword(b?.password))
    const done = accounts.acceptInvite(token, () => accounts.createAccount(email, name, hash))
    accounts.setActiveFor(done.account.id, done.project.id)
    askToConfirm(accounts.getAccount(done.account.id)!, ctx.origin)
    return { joined: done.project.name, role: done.role, ...(await enter(ctx, accounts.getAccount(done.account.id)!) as object) }
  },

  /* A person's own projects, not the machine's. */
  '/api/projects.list': (_b, _d, ctx) => ({ projects: projectCards(ctx.caller).map((c) => c), active: activeCard(ctx.caller) }),

  '/api/projects.create': (b, _d, ctx) => {
    if (ctx.caller.kind !== 'account') throw new AccessError(403, 'projects are made by a person on the dashboard')
    mayMakeProjects(ctx.caller)
    return { project: accounts.createProjectFor(ctx.caller.account.id, b?.name ?? missing('name'), b?.note) }
  },

  '/api/projects.activate': (b, _d, ctx) => {
    if (ctx.caller.kind !== 'account') throw new AccessError(403, 'a project token stays in its own project')
    return { project: accounts.setActiveFor(ctx.caller.account.id, b?.id ?? missing('id')) }
  },

  /* Members and invites: admin only, enforced by authorize() above. */
  '/api/members.list': (b) => ({
    members: accounts.membersOf(b?.projectId ?? missing('projectId')).map((m) => ({ ...view(m), role: m.role, owner: repo.getProject(b.projectId)?.ownerId === m.id, joinedAt: m.joinedAt })),
  }),

  '/api/members.setRole': (b) => {
    if (!isRole(b?.role)) throw new Error('role must be admin, user or reporter')
    accounts.changeMembership(b?.projectId ?? missing('projectId'), b?.accountId ?? missing('accountId'), b.role)
    return { changed: true }
  },

  '/api/members.remove': (b) => {
    accounts.changeMembership(b?.projectId ?? missing('projectId'), b?.accountId ?? missing('accountId'), null)
    return { removed: true }
  },

  '/api/invites.list': (b) => ({ invites: accounts.pendingInvites(b?.projectId ?? missing('projectId')) }),

  '/api/invites.create': async (b, _d, ctx) => {
    const role = b?.role ?? 'user'
    if (!isRole(role)) throw new Error('role must be admin, user or reporter')
    const by = ctx.caller.kind === 'account' ? ctx.caller.account.id : null
    const projectId = b?.projectId ?? missing('projectId')
    // Mailed: the link goes to that mailbox and to nobody else, so it is not in the answer.
    if (b?.email) {
      const from = person(ctx)
      if (!confirmed(from)) throw new Error('confirm your own email before inviting people by email')
      const email = normaliseEmail(b.email)
      const held = mailHeld('invite', email)
      if (held) throw new Error(held)
      const mailed = accounts.createInvite(projectId, role, by, email)
      try {
        await sendMail(inviteMail(email, `${ctx.origin}/join/${mailed.secret}`, repo.getProject(projectId)!.name, from.name))
      } catch (e) {
        accounts.revokeInvite(projectId, mailed.invite.id)
        throw e
      }
      return { sentTo: email, invite: mailed.invite }
    }
    const made = accounts.createInvite(projectId, role, by)
    // The token is returned once and is the whole of the link; the page builds the
    // link from the address it was opened at.
    return { token: made.secret, invite: made.invite }
  },

  '/api/invites.revoke': (b) => ({
    revoked: accounts.revokeInvite(b?.projectId ?? missing('projectId'), b?.id ?? missing('id')),
  }),
}
