/**
 * Accounts, roles and the gate, against a real daemon.
 *
 * Every test here is about a refusal as much as an allowance: a gate that was
 * never shown to say no is a gate nobody knows is there.
 */
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WebSocket } from 'ws'

process.env.ATELIER_HOME = mkdtempSync(join(tmpdir(), 'atelier-acct-'))
const PORT = 7802
const BASE = `http://127.0.0.1:${PORT}`

const { startDaemon } = await import('../src/daemon.ts')
const repo = await import('../src/db/repo.ts')
const { open } = await import('../src/db/index.ts')
const { accessFor, ADMIN_ROUTES, ACCOUNT_ROUTES, PUBLIC_ROUTES, leavesNoAdmin, Throttle } = await import('../src/core/auth.ts')
const { routes } = await import('../src/http/api.ts')
const { accountRoutes } = await import('../src/http/accounts.ts')

let stop: () => void
before(async () => {
  stop = (await startDaemon(PORT)).close
})
after(() => stop?.())

interface Who {
  cookie?: string
  bearer?: string
  /** Send the header a page cannot (default: yes, as the dashboard does). */
  ui?: boolean
}

async function call(path: string, body: unknown = {}, who: Who = {}) {
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (who.cookie) headers.cookie = who.cookie
  if (who.bearer) headers.authorization = `Bearer ${who.bearer}`
  if (who.cookie && who.ui !== false) headers['x-atelier-ui'] = '1'
  const res = await fetch(`${BASE}${path}`, { method: 'POST', headers, body: JSON.stringify(body) })
  const text = await res.text()
  let json: any = null
  try { json = JSON.parse(text) } catch { /* not json */ }
  const set = res.headers.get('set-cookie')
  return { status: res.status, json, result: json?.result, error: json?.error as string | undefined, cookie: set ? set.split(';')[0]! : undefined }
}

const get = (path: string, who: Who = {}) =>
  fetch(`${BASE}${path}`, { headers: who.cookie ? { cookie: who.cookie } : {} })

let admin: Who
let member: Who
let projectA: { id: string; slug: string; token: string }
let projectB: { id: string; slug: string; token: string }

test('before any account exists the daemon is open, and says so', async () => {
  const s = await call('/api/auth.status')
  assert.equal(s.result.accounts, false)
  assert.equal((await call('/api/workflows.list')).status, 200)
  // The dashboard is the only place the first account is made, and logging in
  // before there is one is a plain refusal.
  assert.match((await call('/api/auth.login', { email: 'a@b.co', password: 'whatever-long' })).error!, /no accounts/)
})

test('the first account is made with ordinary credentials, and only the first can be made', async () => {
  const weak = await call('/api/auth.setup', { email: 'ada@example.com', name: 'Ada', password: 'short' })
  assert.match(weak.error!, /at least/)

  const ok = await call('/api/auth.setup', { email: 'Ada@Example.com', name: 'Ada', password: 'correct horse battery' })
  assert.equal(ok.status, 200)
  assert.equal(ok.result.account.email, 'ada@example.com')
  assert.ok(ok.cookie?.startsWith('atelier_session='))
  admin = { cookie: ok.cookie! }

  const again = await call('/api/auth.setup', { email: 'eve@example.com', name: 'Eve', password: 'correct horse battery' })
  assert.match(again.error!, /already has accounts/)
})

test('the first account is admin of every project that was already there', async () => {
  const me = await call('/api/auth.me', {}, admin)
  assert.equal(me.status, 200)
  assert.ok(me.result.projects.length >= 1)
  assert.ok(me.result.projects.every((p: any) => p.role === 'admin'))
  projectA = repo.activeProject()
})

test('with an account, everything but the shell wants a session', async () => {
  assert.equal((await call('/api/workflows.list')).status, 401)
  assert.equal((await call('/api/overview')).status, 401)
  assert.equal((await get('/events')).status, 401)
  assert.equal((await get('/mcp.json')).status, 401)
  assert.equal((await get(`/project.zip?project=${projectA.id}`)).status, 401)
  assert.equal((await get('/asset/nothing')).status, 401)
  assert.equal((await get('/health')).status, 200)
  assert.equal((await get('/')).status, 200)
  assert.equal((await get('/extension.zip')).status, 200)
})

test('a request carrying only a cookie cannot write: the page-only header is required', async () => {
  const forged = await call('/api/workflows.list', {}, { cookie: admin.cookie!, ui: false })
  assert.equal(forged.status, 403)
  assert.equal((await call('/api/workflows.list', {}, admin)).status, 200)
  // A GET reads, and the response carries no CORS header for the token file.
  assert.equal((await get('/mcp.json', admin)).headers.get('access-control-allow-origin'), null)
})

test('an admin makes a second project and is its admin', async () => {
  const made = await call('/api/projects.create', { name: 'Second' }, admin)
  assert.equal(made.status, 200)
  projectB = repo.getProjectBySlug('second')!
  const list = await call('/api/projects.list', {}, admin)
  assert.deepEqual(list.result.projects.map((p: any) => p.role).sort(), ['admin', 'admin'])
})

test('an invite adds a user to one project, once', async () => {
  const inv = await call('/api/invites.create', { projectId: projectA.id, role: 'user' }, admin)
  assert.equal(inv.status, 200)
  const token = inv.result.token as string
  assert.match((await call('/api/auth.inviteInfo', { token })).result.project, /./)

  const joined = await call('/api/auth.acceptInvite', { token, email: 'bo@example.com', name: 'Bo', password: 'another long password' })
  assert.equal(joined.status, 200)
  assert.equal(joined.result.role, 'user')
  member = { cookie: joined.cookie! }

  const reused = await call('/api/auth.acceptInvite', { token, email: 'cy@example.com', name: 'Cy', password: 'another long password' })
  assert.match(reused.error!, /not valid any more/)

  const stale = await call('/api/invites.create', { projectId: projectA.id, role: 'user' }, admin)
  open().prepare(`UPDATE invite SET expires_at = ?`).run(new Date(Date.now() - 1000).toISOString())
  const late = await call('/api/auth.acceptInvite', { token: stale.result.token, email: 'di@example.com', name: 'Di', password: 'another long password' })
  assert.match(late.error!, /not valid any more/)
})

test('a user can use everything in the project and sees only their own projects', async () => {
  assert.equal((await call('/api/workflows.list', {}, member)).status, 200)
  assert.equal((await call('/api/jobs.list', {}, member)).status, 200)
  assert.equal((await call('/api/assets.list', {}, member)).status, 200)
  assert.equal((await get('/mcp.json', member)).status, 200)
  const o = await call('/api/overview', {}, member)
  assert.equal(o.result.role, 'user')
  assert.deepEqual(o.result.projects.map((p: any) => p.id), [projectA.id])
  assert.equal(o.result.me.email, 'bo@example.com')
  // Not a member of the second project: not shown it, not let into it.
  assert.equal((await call('/api/workflows.list', { projectId: projectB.id }, member)).status, 403)
  assert.equal((await call('/api/projects.activate', { id: projectB.id }, member)).status, 400)
})

test('a user is refused every admin route, by the server and not just the page', async () => {
  for (const path of ADMIN_ROUTES) {
    const r = await call(path, { id: projectA.id, projectId: projectA.id, accountId: 'x', role: 'user', name: 'x' }, member)
    assert.equal(r.status, 403, `${path} let a user in`)
  }
  assert.equal((await get(`/project.zip?project=${projectA.id}&workflows=1`, member)).status, 403)
  assert.equal((await get(`/project.zip?project=${projectA.id}&workflows=1`, admin)).status, 200)
  // The token is still there to be rotated, and the user's copy keeps working
  // until an admin does.
  const rotated = await call('/api/projects.rotateToken', { id: projectA.id }, admin)
  assert.equal(rotated.status, 200)
  projectA = repo.getProject(projectA.id)! as any
})

test('every route about a project, its members or an account says which kind it is', () => {
  const named = new Set<string>([...Object.keys(routes), ...Object.keys(accountRoutes)])
  // The agent's half of an ask is deliberately a member route; the person's half must not be.
  for (const p of ['/api/asks.create', '/api/asks.wait', '/api/asks.get']) assert.equal(accessFor(p), 'member')
  for (const p of ['/api/asks.list', '/api/asks.answer']) assert.equal(accessFor(p), 'account', `${p} must be refused to a project token`)
  const sensitive = [...named].filter((p) => /\/api\/(projects|members|invites|auth)\./.test(p))
  for (const p of sensitive) {
    const known = ADMIN_ROUTES.has(p) || ACCOUNT_ROUTES.has(p) || PUBLIC_ROUTES.has(p)
    assert.ok(known, `${p} is not classified in core/auth.ts — decide who may call it`)
  }
  assert.equal(accessFor('/api/workflows.run'), 'member')
})

test('a project never loses its last admin', async () => {
  const members = (await call('/api/members.list', { projectId: projectA.id }, admin)).result.members
  const ada = members.find((m: any) => m.email === 'ada@example.com')
  assert.match((await call('/api/members.setRole', { projectId: projectA.id, accountId: ada.id, role: 'user' }, admin)).error!, /at least one admin/)
  assert.match((await call('/api/members.remove', { projectId: projectA.id, accountId: ada.id }, admin)).error!, /at least one admin/)

  const bo = members.find((m: any) => m.email === 'bo@example.com')
  assert.equal((await call('/api/members.setRole', { projectId: projectA.id, accountId: bo.id, role: 'admin' }, admin)).status, 200)
  // With a second admin the first may step down.
  assert.equal((await call('/api/members.setRole', { projectId: projectA.id, accountId: ada.id, role: 'user' }, admin)).status, 200)
  assert.equal((await call('/api/members.setRole', { projectId: projectA.id, accountId: ada.id, role: 'admin' }, member)).status, 200)
  assert.equal((await call('/api/members.setRole', { projectId: projectA.id, accountId: bo.id, role: 'user' }, member)).status, 200)
})

test('an id from another project is refused even to a member of this one', async () => {
  const job = repo.withProject(projectB.id, () => {
    const wf = repo.saveWorkflow({
      name: 'secret', description: '', status: 'active', origins: ['https://example.com'], profileId: null, inputs: [], steps: [], produces: 'none',
      stepDelayMs: 1000, projectId: projectB.id,
    } as any)
    return repo.createJob(wf.id, {}, 0)
  })
  const bo = (await call('/api/auth.login', { email: 'bo@example.com', password: 'another long password' })).cookie!
  assert.equal((await call('/api/jobs.status', { id: (job as any).id }, { cookie: bo })).status, 403)
})

test('a project token is a plain user of one project, never an admin and never another project', async () => {
  const t = projectA.token
  assert.equal((await call('/api/workflows.list', {}, { bearer: t })).status, 200)
  assert.equal((await call('/api/members.list', { projectId: projectA.id }, { bearer: t })).status, 403)
  assert.equal((await call('/api/projects.rotateToken', { id: projectA.id }, { bearer: t })).status, 403)
  assert.equal((await call('/api/projects.create', { name: 'Sneaky' }, { bearer: t })).status, 403)
  assert.equal((await call('/api/workflows.list', { projectId: projectB.id }, { bearer: t })).status, 403)
  assert.equal((await call('/api/workflows.list', {}, { bearer: 'not-a-token' })).status, 401)
  assert.equal((await get(`/project.zip?project=${projectA.id}`, {})).status, 401)
})

test('a browser that says hello without a session is turned away', async () => {
  const closed = await new Promise<number>((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`)
    ws.on('open', () => ws.send(JSON.stringify({ t: 'hello', profileId: 'p1', label: 'x', browser: 'chrome' })))
    ws.on('close', (code) => resolve(code))
    ws.on('error', reject)
  })
  assert.equal(closed, 4001)
})

test('a browser that presents a session is let in and works in its own project', async () => {
  const login = await call('/api/auth.login', { email: 'ada@example.com', password: 'correct horse battery' }, {})
  assert.equal(login.status, 200)
  const withToken = await fetch(`${BASE}/api/auth.login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-atelier-client': 'extension' },
    body: JSON.stringify({ email: 'ada@example.com', password: 'correct horse battery' }),
  })
  const token = ((await withToken.json()) as any).result.token as string
  assert.ok(token)
  assert.equal(withToken.headers.get('set-cookie'), null, 'the extension gets its token in the body, not a cookie')
  const frames: any[] = []
  await new Promise<void>((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`)
    ws.on('open', () => ws.send(JSON.stringify({ t: 'hello', profileId: 'p2', label: 'x', browser: 'chrome', session: token })))
    ws.on('message', (m) => {
      frames.push(JSON.parse(String(m)))
      if (frames.some((f) => f.t === 'hello.ok') && frames.some((f) => f.t === 'state')) { ws.close(); resolve() }
    })
    ws.on('error', reject)
    setTimeout(() => reject(new Error('no hello.ok')), 3000)
  })
  assert.ok(frames.some((f) => f.t === 'hello.ok'))
})

test('bad passwords are refused alike for a missing account and a wrong one, and repeated failures are throttled', async () => {
  const a = await call('/api/auth.login', { email: 'nobody@example.com', password: 'whatever long' })
  const b = await call('/api/auth.login', { email: 'ada@example.com', password: 'whatever long' })
  assert.equal(a.error, b.error)
  let last = ''
  for (let i = 0; i < 10; i++) last = (await call('/api/auth.login', { email: 'ada@example.com', password: 'nope nope nope' })).error!
  assert.match(last, /too many attempts/)
})

test('signing out ends the session', async () => {
  const fresh = (await call('/api/auth.login', { email: 'bo@example.com', password: 'another long password' }))
  // The throttle is per address and email; bo has not failed.
  assert.equal(fresh.status, 200)
  const who = { cookie: fresh.cookie! }
  assert.equal((await call('/api/auth.logout', {}, who)).status, 200)
  assert.equal((await call('/api/workflows.list', {}, who)).status, 401)
})

test('units: the last-admin rule and the throttle', () => {
  const m = [{ accountId: 'a', role: 'admin' as const }, { accountId: 'b', role: 'user' as const }]
  assert.equal(leavesNoAdmin(m, { accountId: 'a', role: 'user' }), true)
  assert.equal(leavesNoAdmin(m, { accountId: 'a', role: null }), true)
  assert.equal(leavesNoAdmin(m, { accountId: 'b', role: null }), false)
  const t = new Throttle(2, 1000)
  t.fail('k', 0); t.fail('k', 10)
  assert.equal(t.blocked('k', 20), true)
  assert.equal(t.blocked('k', 5000), false)
})

test('an agent can drive only the browsers of people who are in its project', async () => {
  const { Hub } = await import('../src/ws/hub.ts')
  const accounts = await import('../src/db/accounts.ts')
  const hub = new Hub()
  const ada = accounts.accountForLogin('ada@example.com')!
  const bo = accounts.accountForLogin('bo@example.com')!
  const second = repo.getProjectBySlug('second')!
  // Ada is in both projects; make a third person who is only in the first.
  const outsider = accounts.createAccount('out@example.com', 'Out', 'x')
  accounts.grant(outsider.id, repo.activeProject().id, 'user')
  for (const [id, who] of [['b-ada', ada], ['b-out', outsider]] as const) {
    const c = hub.register({} as any, { t: 'hello', profileId: id, label: id, browser: 'chrome' })
    c.accountId = who.id
  }
  const inSecond = hub.scoped((c) => c.accountId !== null && accounts.roleIn(c.accountId, second.id) !== null)
  assert.deepEqual(inSecond.connected().map((c) => c.profileId), ['b-ada'])
  assert.equal(hub.connected().length, 2, 'the hub itself still sees both')
  void bo
})

test('a job may only be handed to the browser of someone in its project, with or without a recorded profile', async () => {
  const { Hub } = await import('../src/ws/hub.ts')
  const hub = new Hub()
  const a = hub.register({} as any, { t: 'hello', profileId: 'mine', label: 'mine', browser: 'chrome' })
  const b = hub.register({} as any, { t: 'hello', profileId: 'theirs', label: 'theirs', browser: 'chrome' })
  a.accountId = 'in'
  b.accountId = 'out'
  const keep = (c: { accountId: string | null }) => c.accountId === 'in'
  assert.equal(hub.clientFor(null, keep)?.profileId, 'mine')
  assert.equal(hub.clientFor('mine', keep)?.profileId, 'mine')
  assert.equal(hub.clientFor('theirs', keep), undefined, 'a recorded profile outside the project is not used')
  assert.equal(hub.clientFor(null)?.profileId, 'mine', 'unrestricted, as before accounts')
})
