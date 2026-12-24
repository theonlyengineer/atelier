/**
 * The one daemon this extension talks to.
 *
 * The address is fixed: it is not asked for, stored, or guessed, and there is no
 * setting for it. The background worker and the popup both read it from here, and
 * `host_permissions` in the manifest names the same host, so the three cannot
 * disagree. A test that needs its own daemon edits a copy of the extension.
 */
export const BACKEND = 'https://at.nh66.org'

export const SOCKET_URL = `${BACKEND.replace(/^http/, 'ws')}/ws`

/** Why a request got no answer, in words. "Failed to fetch" is all a browser says
 *  about a refused connection, a dead network and a blocked request alike. */
export function unreachable(e) {
  const host = new URL(BACKEND).host
  // A proxy's own error page, where the daemon's JSON should be.
  if (e instanceof SyntaxError) return `${host} is not answering properly. It may be restarting.`
  return e?.name === 'TimeoutError' ? `${host} did not answer in time.` : `${host} could not be reached. Check your internet connection.`
}

/** Ask whether the daemon is there, and say why not when it is not. */
export async function probe() {
  try {
    const res = await fetch(`${BACKEND}/health`, { credentials: 'omit', signal: AbortSignal.timeout(6000) })
    return res.ok ? { ok: true } : { error: `${new URL(BACKEND).host} answered ${res.status}.` }
  } catch (e) {
    return { error: unreachable(e) }
  }
}

/* -------------------------------------------------------------- the sign-in */

/**
 * Two tokens. The refresh token is the sign-in: sixty days from when it was last used, and
 * sent to one route only. The access token goes with every request, lasts an hour, and is
 * replaced without anybody noticing. Only the daemon saying that the *refresh* token is over
 * signs this browser out; an expired access token, a dead network or a server that is
 * restarting does not.
 *
 * They are kept in chrome.storage.local with the address that issued them, because the popup
 * and the worker share them and the worker is stopped every half minute. A sign-in kept by a
 * version that could be pointed elsewhere has no such address and does not count.
 */
const KEPT = ['session', 'sessionFrom', 'access', 'accessUntil', 'signedOut']

async function kept() {
  const s = await chrome.storage.local.get(KEPT)
  const ours = s.sessionFrom === BACKEND
  return {
    refresh: (ours && s.session) || '',
    access: ours && s.accessUntil > Date.now() ? s.access || '' : '',
    signedOut: s.signedOut === BACKEND,
  }
}

/** The refresh token, or '' when nobody is signed in here. */
export const getSession = async () => (await kept()).refresh

const accessOf = (r) => ({ access: r.token, accessUntil: Date.now() + (r.expiresIn - 60) * 1000 })

/** What signing in returned. */
export async function saveSession(result) {
  await chrome.storage.local.set({ session: result.refresh, sessionFrom: BACKEND, ...accessOf(result) })
  await chrome.storage.local.remove(['signedOut'])
}

/**
 * What the extension does with what it sees is said in the popup and agreed to there, before anybody can
 * sign in and before the worker opens a connection. Raise the number when that text changes in what it
 * covers, and people are asked again the next time they sign in. Somebody signed in has been through it.
 */
const CONSENT = 2
export const hasAgreed = async () =>
  ((await chrome.storage.local.get(['agreed'])).agreed ?? 0) >= CONSENT || Boolean(await getSession())
export const agree = () => chrome.storage.local.set({ agreed: CONSENT })

/** Signed out, and known to be: nothing is asked of the daemon until somebody signs in. */
export async function dropSession() {
  await chrome.storage.local.remove(['session', 'sessionFrom', 'access', 'accessUntil'])
  await chrome.storage.local.set({ signedOut: BACKEND })
}

/** The daemon said nobody is signed in. True of the moment it was asked: an answer that comes
 *  back after somebody has signed in is about before, and must not undo it. */
export async function nobodySignedIn() {
  if (await getSession()) return false
  await dropSession()
  return true
}

export const isSignedOut = async () => (await kept()).signedOut

/** The daemon wants a person. An answer, never a transport failure. */
export class SignedOut extends Error {
  constructor(message = 'Sign in first.') {
    super(message)
    this.name = 'SignedOut'
    this.signIn = true
    this.fromDaemon = true
  }
}

const bodyOf = (res) => res.json().catch(() => ({}))

/** One renewal at a time here. The popup and the worker may still each make one, which is
 *  why the daemon keeps every access token it has given out. */
let renewing = null
const renew = (stale) => (renewing ??= renewOnce(stale).finally(() => { renewing = null }))

async function renewOnce(stale) {
  const { refresh, access, signedOut: out } = await kept()
  if (out || !refresh) throw new SignedOut()
  if (access && access !== stale) return access // somebody else has just renewed it
  const res = await fetch(`${BACKEND}/api/auth.refresh`, {
    method: 'POST',
    credentials: 'omit',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ refresh }),
    signal: AbortSignal.timeout(8000),
  })
  const payload = await bodyOf(res)
  const now = await kept()
  // Somebody signed in or out while this was on its way: what it says is about the old one.
  if (now.refresh !== refresh) {
    if (now.access) return now.access
    throw new SignedOut()
  }
  if (res.ok && payload.result?.token) {
    await chrome.storage.local.set(accessOf(payload.result))
    return payload.result.token
  }
  if (res.status === 401 && payload.ended === true) {
    await dropSession()
    throw new SignedOut(payload.error)
  }
  throw new SyntaxError(`no usable answer (${res.status})`)
}

/** An access token that works now, or '' on a daemon that has no accounts. */
export async function accessToken(stale = '') {
  const { refresh, access, signedOut: out } = await kept()
  if (out) throw new SignedOut()
  if (!refresh) return ''
  return access && access !== stale ? access : renew(stale)
}

/**
 * Every request to the daemon goes through here, from the popup and the worker alike, so one
 * place decides what a status means. Returns the response for the caller to read. A 401 is
 * answered by renewing once and asking again; signed out, nothing is sent at all.
 * `open` is for signing in, which needs no sign-in.
 */
export async function callDaemon(path, { body, headers = {}, timeout = 0, open = false } = {}) {
  if (!(await hasAgreed())) throw new SignedOut('Open Atelier and agree first.')
  const attempt = (token) => fetch(`${BACKEND}${path}`, {
    method: 'POST',
    // Never the dashboard's cookie. A person signed in to the dashboard in this same browser
    // leaves one for this host, and an extension with host access sends it too; the daemon
    // refuses a cookie-borne write that lacks the page header.
    credentials: 'omit',
    headers: { ...headers, ...(token ? { 'x-atelier-session': token } : {}) },
    body,
    ...(timeout ? { signal: AbortSignal.timeout(timeout) } : {}),
  })
  if (open) return attempt('')
  const token = await accessToken()
  const res = await attempt(token)
  if (res.status !== 401) return res
  if (token) return attempt(await accessToken(token))
  // No sign-in was sent and the daemon wants one. A proxy's own 401 does not say so.
  if ((await bodyOf(res.clone())).signIn !== true) return res
  if (await nobodySignedIn()) throw new SignedOut()
  return attempt(await accessToken())
}
