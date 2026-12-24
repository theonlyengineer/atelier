/**
 * Signing in with Google. One web client and one flow, for the dashboard, the extension and the
 * phone app: the person's own browser goes to Google and comes back here, and this daemon alone
 * holds the client's secret.
 *
 * The dashboard gets its cookie on the way back. The other two get a one-time code at an address
 * only they receive, worth nothing without the verifier that never left them. Nothing here can be
 * polled for: a client that could ask "has anybody signed in yet" could be handed a stranger's
 * sign-in by sending them a link.
 *
 * On when ATELIER_GOOGLE_ID and ATELIER_GOOGLE_SECRET are set.
 */
import { ICON_LINKS } from './icon.ts'
import { PROJECT_PATH } from '../core/names.ts'
import { createHash } from 'node:crypto'
import * as accounts from '../db/accounts.ts'
import { hashSecret, newSecret, normaliseEmail } from '../core/auth.ts'

export interface GoogleClaims {
  iss: string; aud: string; exp: number; nonce?: string
  sub: string; email?: string; email_verified?: boolean; name?: string; hd?: string
}
type Exchange = (code: string, verifier: string, redirect: string) => Promise<GoogleClaims>

let stub: Exchange | null = null
/** Tests answer for Google through this. */
export const setGoogle = (e: Exchange | null): void => { stub = e }

const clientId = (): string => (stub ? 'test-client' : process.env.ATELIER_GOOGLE_ID ?? '')
export const googleOn = (): boolean => stub !== null || Boolean(process.env.ATELIER_GOOGLE_ID && process.env.ATELIER_GOOGLE_SECRET)

/** Read straight from Google over TLS in answer to our secret, so its signature has nothing to add. */
const askGoogle: Exchange = async (code, verifier, redirect) => {
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirect,
      client_id: clientId(), client_secret: process.env.ATELIER_GOOGLE_SECRET!,
    }),
    signal: AbortSignal.timeout(15_000),
  })
  const body = (await res.json().catch(() => ({}))) as { id_token?: string; error?: string }
  if (!res.ok || !body.id_token) throw new Error(`google answered ${res.status} ${body.error ?? ''}`)
  return JSON.parse(Buffer.from(body.id_token.split('.')[1] ?? '', 'base64url').toString()) as GoogleClaims
}

/** Why somebody is back without being signed in. A code and not a sentence: it travels in an address. */
export type Problem = 'google_off' | 'google_cancelled' | 'google_failed' | 'google_link' | 'google_taken'

const FLOW_MS = 10 * 60_000
const CODE_MS = 2 * 60_000
const MOST = 2000

interface Flow {
  at: number; nonce: string; verifier: string; redirect: string; next: string
  /** Where a client other than a page is waiting, and the hash of the verifier it holds. */
  handoff: { returnTo: string; challenge: string; app: boolean } | null
  /** Connecting Google to the account that asked, not signing in. */
  linkTo: string | null
}
const flows = new Map<string, Flow>()
const codes = new Map<string, { at: number; accountId: string; challenge: string }>()

function remember<T extends { at: number }>(map: Map<string, T>, key: string, value: T, life: number): void {
  for (const [k, v] of map) if (Date.now() - v.at > life || map.size >= MOST) map.delete(k); else break
  map.set(key, value)
}
function spend<T extends { at: number }>(map: Map<string, T>, key: string, life: number): T | null {
  const v = map.get(key)
  map.delete(key)
  return v && Date.now() - v.at <= life ? v : null
}

/** The only places a code is ever sent: an extension's own address, and the phone app's. */
const EXTENSION = /^https:\/\/[a-p]{32}\.chromiumapp\.org\/$/
const APP = /^dev\.atelier\.app(\.test)?:\/signed-in$/
const NEXT = { test: (n: string) => /^(#\S*|\/join\/[A-Za-z0-9_-]+|\/account)$/.test(n) || /^[^#]+(#\S*)?$/.test(n) && PROJECT_PATH.test(n.split('#')[0]!) }
const s256 = (s: string): string => createHash('sha256').update(s).digest('base64url')

/** What to answer: go there, holding this secret if there is one. */
export interface Step { to: string; state?: string; signIn?: string; page?: 'app' }

const signinPage = (problem: Problem, next = ''): string =>
  `/signin?problem=${problem}${next ? `&next=${encodeURIComponent(next)}` : ''}`

const back = (f: Flow, params: Record<string, string>): Step =>
  ({ to: `${f.handoff!.returnTo}?${new URLSearchParams(params)}`, ...(f.handoff!.app ? { page: 'app' as const } : {}) })

function refused(f: Flow, problem: Problem): Step {
  if (f.handoff) return back(f, { error: problem })
  return { to: f.linkTo ? `/account?problem=${problem}` : signinPage(problem, f.next) }
}

export function startGoogle(q: URLSearchParams, origin: string, accountId: string | null): Step {
  const returnTo = q.get('return') ?? ''
  const challenge = q.get('challenge') ?? ''
  const app = APP.test(returnTo)
  if (returnTo && ((!app && !EXTENSION.test(returnTo)) || !/^[A-Za-z0-9_-]{43}$/.test(challenge))) return { to: signinPage('google_failed') }
  const next = q.get('next') ?? ''
  const f: Flow = {
    at: Date.now(), nonce: newSecret(), verifier: newSecret(), redirect: `${origin}/auth/google/callback`,
    next: NEXT.test(next) ? next : '',
    handoff: returnTo ? { returnTo, challenge, app } : null,
    linkTo: !returnTo && q.get('link') === '1' ? accountId : null,
  }
  // The first account is made with a password: it takes over every project already here.
  if (!googleOn() || !accounts.accountsExist()) return refused(f, 'google_off')
  if (q.get('link') === '1' && !f.linkTo) return { to: '/signin?next=%2Faccount' }
  const state = newSecret()
  remember(flows, hashSecret(state), f, FLOW_MS)
  return {
    state,
    to: `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
      client_id: clientId(), redirect_uri: f.redirect, response_type: 'code', scope: 'openid email profile',
      state, nonce: f.nonce, code_challenge: s256(f.verifier), code_challenge_method: 'S256', prompt: 'select_account',
    })}`,
  }
}

/** Google sent the person back. `held` is the state from their cookie: without it this could be
 *  somebody else's sign-in, pushed into their browser. */
export async function finishGoogle(q: URLSearchParams, held: string, accountId: string | null, log: (line: string) => void): Promise<Step> {
  const state = q.get('state') ?? ''
  if (!state || state !== held) return { to: signinPage('google_failed') }
  const f = spend(flows, hashSecret(state), FLOW_MS)
  if (!f) return { to: signinPage('google_failed') }
  if (q.get('error') || !q.get('code')) return refused(f, 'google_cancelled')
  try {
    const c = await (stub ?? askGoogle)(q.get('code')!, f.verifier, f.redirect)
    if (!['https://accounts.google.com', 'accounts.google.com'].includes(c.iss) || c.aud !== clientId() || !(c.exp * 1000 > Date.now()) || c.nonce !== f.nonce || !c.sub) {
      throw new Error('google answered about something else')
    }
    if (f.linkTo) {
      if (f.linkTo !== accountId) return refused(f, 'google_failed')
      return accounts.linkGoogle(accountId, c.sub, c.email ?? '') ? { to: '/account' } : refused(f, 'google_taken')
    }
    if (!c.email || c.email_verified !== true) return refused(f, 'google_failed')
    const email = normaliseEmail(c.email)
    // Google speaks for its own mailboxes and for a Workspace's. For any other address it only
    // knows that somebody once confirmed it, which is not enough to open an account that exists.
    const speaksFor = /@(gmail|googlemail)\.com$/.test(email) || Boolean(c.hd)
    const account = accounts.enterWithGoogle({ sub: c.sub, email, name: c.name ?? '', speaksFor })
    if (!account) return refused(f, 'google_link')
    if (f.handoff) {
      const code = newSecret()
      remember(codes, hashSecret(code), { at: Date.now(), accountId: account.id, challenge: f.handoff.challenge }, CODE_MS)
      return back(f, { code })
    }
    return { to: f.next.startsWith('/') ? f.next : `/${f.next}`, signIn: accounts.openSession(account.id).secret }
  } catch (e) {
    log(`google sign-in failed: ${(e as Error).message}`)
    return refused(f, 'google_failed')
  }
}

/** The account a one-time code is for, once, to whoever holds its verifier. */
export function redeem(code: unknown, verifier: unknown): accounts.Account | null {
  const c = spend(codes, hashSecret(String(code ?? '')), CODE_MS)
  return c && s256(String(verifier ?? '')) === c.challenge ? accounts.getAccount(c.accountId) : null
}

/** The phone's browser may refuse to open an app without a tap, so there is something to tap. */
export const appPage = (to: string): string => {
  const href = to.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Signed in · Atelier</title>${ICON_LINKS}` +
    `<meta http-equiv="refresh" content="0;url=${href}"><body style="font-family:sans-serif;display:grid;place-items:center;min-height:90vh">` +
    `<a href="${href}" style="background:#1f1d1a;color:#fff;padding:14px 22px;border-radius:10px;text-decoration:none">Return to Atelier</a></body></html>`
}
