/**
 * Account mail against a real daemon, through a transport that keeps what it is given, and one
 * that refuses: a stub that always succeeds would hide every failure a person can meet.
 */
import { test, before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

process.env.ATELIER_HOME = mkdtempSync(join(tmpdir(), 'atelier-mail-'))
delete process.env.ATELIER_MAIL_KEY
delete process.env.ATELIER_MAIL_FROM
const PORT = 7841
const BASE = `http://127.0.0.1:${PORT}`
const { startDaemon } = await import('../src/daemon.ts')
const { setTransport, mailHeld, sendMail, resetMail, inviteMail } = await import('../src/mail.ts')
const { open } = await import('../src/db/index.ts')
type Mail = import('../src/mail.ts').Mail

let stop: () => void
let box: Mail[] = []
const keep = async (m: Mail) => { box.push(m) }
const refuse = async () => { throw new Error('provider said no') }
before(async () => { stop = (await startDaemon(PORT)).close })
after(() => { setTransport(null); stop?.() })
beforeEach(() => { box = []; setTransport(keep) })

async function call(path: string, body: unknown = {}, cookie = '', headers: Record<string, string> = {}) {
  const res = await fetch(`${BASE}/api/${path}`, {
    method: 'POST', body: JSON.stringify(body),
    headers: { 'content-type': 'application/json', ...(cookie ? { cookie, 'x-atelier-ui': '1' } : {}), ...headers },
  })
  const j = await res.json() as any
  return { status: res.status, result: j.result, error: j.error as string, cookie: res.headers.get('set-cookie')?.split(';')[0] ?? '' }
}
const linkIn = (m: Mail | undefined) => /\/(reset|verify|join)\/([A-Za-z0-9_-]+)/.exec(m?.text ?? '')![2]!
const last = (kind: string) => box.filter((m) => m.kind === kind).at(-1)
const expireLinks = () => open().prepare(`UPDATE mail_token SET expires_at = '2000-01-01T00:00:00.000Z'`).run()

let ada = ''

test('with mail off nobody is asked to confirm, and a reset says why it cannot be had', async () => {
  setTransport(null)
  assert.equal((await call('auth.status')).result.mail, false)
  const made = await call('auth.setup', { email: 'ada@example.com', name: 'Ada', password: 'first password' })
  ada = made.cookie
  assert.equal(made.result.account.verified, true)
  assert.match((await call('auth.forgot', { email: 'ada@example.com' })).error, /not set up to send email/)
})

test('a sign-up is asked to confirm, and cannot make a project until it does', async () => {
  const bo = await call('auth.signup', { email: 'bo@example.com', name: 'http://spam.example', password: 'pw one' })
  assert.equal(bo.result.account.verified, false)
  const mail = last('verify')!
  assert.equal(mail.to, 'bo@example.com')
  assert.doesNotMatch(mail.text + mail.html, /spam/, 'a name typed by a stranger is not sent to a stranger')
  assert.match((await call('projects.create', { name: 'Mine' }, bo.cookie)).error, /confirm your email/)

  const token = linkIn(mail)
  assert.equal((await call('auth.linkInfo', { token })).result.email, 'bo@example.com')
  assert.match((await call('auth.reset', { token, password: 'x' })).error, /not valid/, 'a confirmation link is not a reset link')
  assert.equal((await call('auth.verify', { token })).status, 200)
  assert.match((await call('auth.verify', { token })).error, /not valid/, 'used once')
  assert.equal((await call('projects.create', { name: 'Mine' }, bo.cookie)).status, 200)
})

test('a sign-up survives the mail failing, and can ask again', async () => {
  setTransport(refuse)
  const cy = await call('auth.signup', { email: 'cy@example.com', name: 'Cy', password: 'pw' })
  assert.equal(cy.status, 200)
  setTransport(refuse)
  const asked = await call('auth.sendVerification', {}, cy.cookie)
  assert.match(asked.error, /could not be sent/)
  assert.doesNotMatch(asked.error, /provider said no/)
  setTransport(keep)
  assert.equal((await call('auth.sendVerification', {}, cy.cookie)).result.sent, true)
  assert.match((await call('auth.sendVerification', {}, cy.cookie)).error, /wait a minute/)
})

test('forgot says the same thing for an address nobody has', async () => {
  const real = await call('auth.forgot', { email: 'ada@example.com' })
  const none = await call('auth.forgot', { email: 'nobody@example.com' })
  assert.deepEqual([none.status, none.result], [real.status, real.result])
  assert.deepEqual(box.map((m) => m.to), ['ada@example.com'])
  // Asked again at once: the same answer, and no second mail.
  assert.deepEqual((await call('auth.forgot', { email: 'ada@example.com' })).result, real.result)
  assert.equal(box.length, 1)
})

test('a reset changes the password, signs every device out, and spends every reset link', async () => {
  await call('auth.forgot', { email: 'ada@example.com' })
  const first = linkIn(last('reset'))
  setTransport(keep) // forgets the wait
  await call('auth.forgot', { email: 'ada@example.com' })
  const second = linkIn(last('reset'))
  const phone = await call('auth.login', { email: 'ada@example.com', password: 'first password' }, '', { 'x-atelier-client': 'app' })

  assert.match((await call('auth.verify', { token: first })).error, /not valid/, 'a reset link confirms nothing')
  const done = await call('auth.reset', { token: first, password: 'second password' })
  assert.equal(done.status, 200)
  assert.match((await call('auth.reset', { token: second, password: 'third' })).error, /not valid/)

  assert.equal((await call('auth.me', {}, ada)).status, 401)
  assert.equal((await call('auth.me', {}, '', { 'x-atelier-session': phone.result.token })).status, 401)
  assert.equal((await call('auth.refresh', { refresh: phone.result.refresh })).status, 401)
  assert.match((await call('auth.login', { email: 'ada@example.com', password: 'first password' })).error, /not right/)
  ada = done.cookie
  assert.equal((await call('auth.me', {}, ada)).status, 200)
  assert.equal(last('notice')!.to, 'ada@example.com')
})

test('an old link does not work', async () => {
  await call('auth.forgot', { email: 'ada@example.com' })
  const token = linkIn(last('reset'))
  expireLinks()
  assert.match((await call('auth.linkInfo', { token })).error, /not valid/)
  assert.match((await call('auth.reset', { token, password: 'x' })).error, /not valid/)
})

test('changing the password needs the current one, and keeps only this device', async () => {
  const other = await call('auth.login', { email: 'ada@example.com', password: 'second password' })
  assert.match((await call('auth.changePassword', { current: 'wrong', password: 'n' }, ada)).error, /current password/)
  assert.equal((await call('auth.changePassword', { current: 'second password', password: 'fourth password' }, ada)).status, 200)
  assert.equal((await call('auth.me', {}, ada)).status, 200)
  assert.equal((await call('auth.me', {}, other.cookie)).status, 401)
})

test('an email changes when the new address answers, and the old one is told', async () => {
  assert.match((await call('auth.changeEmail', { email: 'bo@example.com', password: 'fourth password' }, ada)).error, /already has an account/)
  await call('auth.changeEmail', { email: 'ada@new.example', password: 'fourth password' }, ada)
  assert.equal((await call('auth.me', {}, ada)).result.account.email, 'ada@example.com')
  await call('auth.forgot', { email: 'ada@example.com' })
  const oldReset = linkIn(last('reset'))
  assert.equal((await call('auth.verify', { token: linkIn(last('email')) })).result.email, 'ada@new.example')
  assert.equal(last('notice')!.to, 'ada@example.com')
  assert.match((await call('auth.reset', { token: oldReset, password: 'x' })).error, /not valid/, 'the old mailbox is no way in')
})

test('an invite by mail goes only to the mailbox, and joining with it confirms the address', async () => {
  const projectId = (await call('auth.me', {}, ada)).result.projects[0].id
  const sent = await call('invites.create', { projectId, role: 'user', email: 'Di@Example.com' }, ada)
  assert.equal(sent.result.token, undefined, 'the admin is not shown a link that proves somebody else’s address')
  assert.equal((await call('invites.list', { projectId }, ada)).result.invites[0].email, 'di@example.com')
  const joined = await call('auth.acceptInvite', { token: linkIn(last('invite')), email: 'di@example.com', name: 'Di', password: 'pw' })
  assert.equal(joined.result.account.verified, true)
  assert.equal(last('verify'), undefined)

  // By a plain link it joins too, but proves nothing.
  const link = await call('invites.create', { projectId, role: 'user' }, ada)
  const ed = await call('auth.acceptInvite', { token: link.result.token, email: 'ed@example.com', name: 'Ed', password: 'pw' })
  assert.equal(ed.result.account.verified, false)
  assert.equal((await call('workflows.list', {}, ed.cookie)).status, 200)

  setTransport(refuse)
  assert.match((await call('invites.create', { projectId, role: 'user', email: 'fy@example.com' }, ada)).error, /could not be sent/)
  assert.equal((await call('invites.list', { projectId }, ada)).result.invites.length, 0, 'an invite nobody received does not stay')
})

test('names in an invite are plain text on one line', () => {
  const m = inviteMail('x@example.com', 'https://h/join/a', '<b>Win</b> https://evil.example/x', 'Eve\nBcc: y')
  assert.doesNotMatch(m.html, /<b>|https:\/\/evil/)
  assert.doesNotMatch(m.text, /Eve\n/)
})

test('a flood of sign-ups leaves room for resets', async () => {
  for (let i = 0; i < 200; i++) await sendMail({ ...resetMail(`p${i}@example.com`, 'u'), kind: 'verify' })
  assert.match(mailHeld('verify', 'new@example.com')!, /too many emails/)
  assert.equal(mailHeld('reset', 'new@example.com'), null)
})

test('accounts from before addresses were confirmed count as confirmed, once', async () => {
  const { execFileSync } = await import('node:child_process')
  const home = mkdtempSync(join(tmpdir(), 'atelier-mailold-'))
  const run = (code: string) => execFileSync(process.execPath, ['--experimental-strip-types', '--no-warnings', '--input-type=module', '-e', code],
    { env: { ...process.env, ATELIER_HOME: home }, cwd: new URL('..', import.meta.url).pathname }).toString()
  const boot = `const {ensureDirs}=await import('./src/paths.ts'); ensureDirs(); const {open}=await import('./src/db/index.ts'); const db=open();`
  run(boot + `const a=await import('./src/db/accounts.ts'); a.createAccount('old@example.com','Old','h')`)
  const db = new DatabaseSync(join(home, 'atelier.db'))
  db.exec('ALTER TABLE account DROP COLUMN email_verified_at')
  db.close()
  run(boot + `const a=await import('./src/db/accounts.ts'); a.createAccount('new@example.com','New','h')`)
  const out = run(boot + `console.log(JSON.stringify(db.prepare('SELECT email, email_verified_at IS NOT NULL AS ok FROM account ORDER BY email').all()))`)
  assert.deepEqual(JSON.parse(out), [{ email: 'new@example.com', ok: 0 }, { email: 'old@example.com', ok: 1 }])
})
