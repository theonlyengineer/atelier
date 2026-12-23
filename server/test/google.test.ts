/** Signing in with Google, with somebody else answering for Google. Mostly about who is refused. */
import { test, before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.ATELIER_HOME = mkdtempSync(join(tmpdir(), 'atelier-google-'))
for (const k of ['ATELIER_MAIL_KEY', 'ATELIER_GOOGLE_ID', 'ATELIER_GOOGLE_SECRET']) delete process.env[k]
const PORT = 7843
const BASE = `http://127.0.0.1:${PORT}`
const { startDaemon } = await import('../src/daemon.ts')
const { setGoogle } = await import('../src/http/google.ts')
const { setTransport } = await import('../src/mail.ts')

let stop: () => void
let who: Record<string, unknown> = {}
let nonce = ''
const claims = () => ({ iss: 'https://accounts.google.com', aud: 'test-client', exp: Date.now() / 1000 + 60, nonce, email_verified: true, name: 'N', ...who }) as any
before(async () => { stop = (await startDaemon(PORT)).close })
after(() => { setGoogle(null); setTransport(null); stop?.() })
beforeEach(() => { who = {}; setGoogle(async () => claims()); setTransport(async () => {}) })

const go = async (path: string, cookie = '') => {
  const res = await fetch(`${BASE}${path}`, { redirect: 'manual', headers: cookie ? { cookie } : {} })
  const jar = Object.fromEntries(res.headers.getSetCookie().map((c) => c.split(';')[0]!.split(/=(.*)/s)))
  return { status: res.status, to: res.headers.get('location') ?? '', jar, text: await res.text() }
}
async function call(path: string, body: unknown = {}, session = '', headers: Record<string, string> = {}) {
  const res = await fetch(`${BASE}/api/${path}`, { method: 'POST', body: JSON.stringify(body),
    headers: { 'content-type': 'application/json', ...(session ? { cookie: `atelier_session=${session}`, 'x-atelier-ui': '1' } : {}), ...headers } })
  const j = await res.json() as any
  return { status: res.status, result: j.result, error: j.error as string, session: /atelier_session=([^;]+)/.exec(res.headers.get('set-cookie') ?? '')?.[1] ?? '' }
}
/** There and back, as a browser would. */
async function google(claim: Record<string, unknown>, query = '', session = '') {
  const s = await go(`/auth/google/start${query}`, session && `atelier_session=${session}`)
  const u = new URL(s.to, BASE)
  if (u.host !== 'accounts.google.com') return s
  nonce = u.searchParams.get('nonce')!
  who = { ...who, ...claim }
  return go(`/auth/google/callback?code=c&state=${u.searchParams.get('state')}`, `atelier_google=${s.jar.atelier_google}${session ? `; atelier_session=${session}` : ''}`)
}
const me = async (session: string) => (await call('auth.status', {}, session)).result.signedIn

test('it is not offered before the first account, or when it is not set up', async () => {
  assert.match((await google({})).to, /problem=google_off/)
  await call('auth.setup', { email: 'ada@example.com', name: 'Ada', password: 'pw' })
  setGoogle(null)
  assert.equal((await call('auth.status')).result.google, false)
  assert.match((await google({})).to, /problem=google_off/)
})

test('a new person gets an account, and the same one next time even with another address', async () => {
  const s = await go('/auth/google/start')
  const q = new URL(s.to).searchParams
  assert.equal(q.get('scope'), 'openid email profile')
  assert.equal(q.get('redirect_uri'), `${BASE}/auth/google/callback`)
  const first = await google({ sub: 'g1', email: 'bo@gmail.com', name: 'Bo' })
  assert.equal(first.to, '/')
  const a = await me(first.jar.atelier_session!)
  assert.deepEqual([a.email, a.verified, a.password, a.google], ['bo@gmail.com', true, false, 'bo@gmail.com'])
  const again = await google({ sub: 'g1', email: 'moved@gmail.com' })
  assert.equal((await me(again.jar.atelier_session!)).id, a.id)
  // No password matches an account that has none.
  assert.match((await call('auth.login', { email: 'bo@gmail.com', password: '' })).error, /not right/)
  assert.match((await call('auth.disconnectGoogle', {}, first.jar.atelier_session!)).error, /set a password first/)
})

test('an answer that is not for this sign-in is refused', async () => {
  const s = await go('/auth/google/start')
  const u = new URL(s.to)
  const state = u.searchParams.get('state')!
  nonce = u.searchParams.get('nonce')!
  who = { sub: 'g2', email: 'cy@gmail.com' }
  // Another browser, without the cookie: somebody pushing their own sign-in at a person.
  assert.match((await go(`/auth/google/callback?code=c&state=${state}`)).to, /google_failed/)
  const mine = `atelier_google=${s.jar.atelier_google}`
  assert.equal((await go(`/auth/google/callback?code=c&state=${state}`, mine)).to, '/')
  assert.match((await go(`/auth/google/callback?code=c&state=${state}`, mine)).to, /google_failed/, 'once')
  for (const bad of [{ aud: 'other' }, { iss: 'https://evil.example' }, { exp: 1 }, { nonce: 'x' }, { email_verified: false }]) {
    who = {}
    assert.match((await google({ sub: 'g3', email: 'di@gmail.com', ...bad })).to, /google_failed/, JSON.stringify(bad))
  }
  who = {}
  setGoogle(async () => { throw new Error('google said no') })
  assert.match((await google({})).to, /google_failed/)
})

test('an address Google does not speak for never opens an account that exists', async () => {
  assert.match((await google({ sub: 'g4', email: 'ada@example.com' })).to, /problem=google_link/)
  const ada = (await call('auth.login', { email: 'ada@example.com', password: 'pw' })).session
  // Its owner connects it, and then it does.
  assert.equal((await google({ sub: 'g4', email: 'ada@example.com' }, '?link=1', ada)).to, '/account')
  const by = await google({ sub: 'g4', email: 'ada@example.com' })
  assert.equal((await me(by.jar.atelier_session!)).email, 'ada@example.com')
  // One that belongs to somebody else cannot be taken.
  await call('auth.disconnectGoogle', {}, ada)
  assert.match((await google({ sub: 'g1', email: 'bo@gmail.com' }, '?link=1', ada)).to, /google_taken/)
})

test('an account made with somebody else’s address keeps nothing when its owner arrives', async () => {
  const thief = await call('auth.signup', { email: 'eve@gmail.com', name: 'Thief', password: 'mine' })
  assert.equal(thief.result.account.verified, false)
  const owner = await google({ sub: 'g5', email: 'eve@gmail.com' })
  assert.equal((await me(owner.jar.atelier_session!)).verified, true)
  assert.equal((await call('auth.me', {}, thief.session)).status, 401)
  assert.match((await call('auth.login', { email: 'eve@gmail.com', password: 'mine' })).error, /not right/)
})

test('the extension and the app get a code only they can use, once', async () => {
  const verifier = randomBytes(32).toString('base64url')
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  const q = (r: string) => `?${new URLSearchParams({ return: r, challenge })}`
  for (const r of ['https://evil.example/', `https://${'a'.repeat(32)}.chromiumapp.org.evil.example/`, 'dev.atelier.app.other:/signed-in', 'javascript:1']) {
    assert.match((await google({}, q(r))).to, /google_failed/, r)
  }
  const ext = `https://${'abcdefgh'.repeat(4)}.chromiumapp.org/`
  const back = await google({ sub: 'g1', email: 'bo@gmail.com' }, q(ext))
  assert.ok(back.to.startsWith(`${ext}?code=`))
  assert.equal(back.jar.atelier_session, undefined, 'the browser itself is not signed in')
  const code = new URL(back.to).searchParams.get('code')!
  assert.match((await call('auth.exchange', { code, verifier: 'guess' })).error, /did not finish/)
  assert.match((await call('auth.exchange', { code, verifier })).error, /did not finish/, 'a wrong guess spends it')

  const app = await google({ sub: 'g1', email: 'bo@gmail.com' }, q('dev.atelier.app:/signed-in'))
  assert.equal(app.status, 200)
  const link = /href="dev\.atelier\.app:\/signed-in\?code=([^"]+)"/.exec(app.text)!
  const done = await call('auth.exchange', { code: link[1], verifier }, '', { 'x-atelier-client': 'app' })
  assert.ok(done.result.refresh && done.result.token)
})

test('the privacy page is there for anybody, and names who to write to', async () => {
  process.env.ATELIER_CONTACT = 'help@example.com'
  const page = await go('/privacy')
  assert.equal(page.status, 200)
  assert.match(page.text, /mailto:help@example\.com/)
})

test('it goes on to the invite somebody was opening, and nowhere outside', async () => {
  assert.equal((await google({ sub: 'g1', email: 'bo@gmail.com' }, '?next=%2Fjoin%2Fabc')).to, '/join/abc')
  assert.equal((await google({ sub: 'g1', email: 'bo@gmail.com' }, '?next=%2F%2Fevil.example')).to, '/')
})
