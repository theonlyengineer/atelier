/**
 * Tickets: what is stored, who can reach what, and what an agent sees.
 *
 * The part worth the most is the reporter: a customer files tickets and follows their
 * own, and nothing else in the project — not the connection file, not the asset store,
 * not another person's ticket, and their browser is never one an agent can drive.
 */
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { displayTitle, hostMatches, normalisePattern, normaliseSite, ticketTags, toMatchPattern, KINDS } from '../src/core/tickets.ts'

process.env.ATELIER_HOME = mkdtempSync(join(tmpdir(), 'atelier-tickets-'))
const PORT = 7813
const BASE = `http://127.0.0.1:${PORT}`
const { startDaemon } = await import('../src/daemon.ts')
const repo = await import('../src/db/repo.ts')

let stop: () => void
before(async () => {
  stop = (await startDaemon(PORT)).close
})
after(() => stop?.())

async function call(path: string, body: unknown = {}, who: { cookie?: string; bearer?: string } = {}) {
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (who.cookie) { headers.cookie = who.cookie; headers['x-atelier-ui'] = '1' }
  if (who.bearer) headers.authorization = `Bearer ${who.bearer}`
  const res = await fetch(`${BASE}${path}`, { method: 'POST', headers, body: JSON.stringify(body) })
  const json: any = await res.json().catch(() => null)
  const set = res.headers.get('set-cookie')
  return { status: res.status, result: json?.result, error: json?.error as string | undefined, cookie: set ? set.split(';')[0]! : undefined }
}

/* ---------------------------------------------------------------- the rules */

test('a site is a host with a port when it matters, and nothing else', () => {
  assert.deepEqual(normalisePattern('https://App.Example.com/path?x=1'), { pattern: 'app.example.com' })
  assert.deepEqual(normalisePattern('*.example.com'), { pattern: '*.example.com' })
  assert.deepEqual(normalisePattern('localhost:3000'), { pattern: 'localhost:3000' })
  for (const bad of ['', 'not a site', 'exa mple.com', '*example.com', 'a..b']) assert.ok('error' in normalisePattern(bad), bad)
})

test('a host belongs to a pattern by name, and by port only when the pattern has one', () => {
  assert.equal(hostMatches('app.example.com', ['*.example.com']), true)
  assert.equal(hostMatches('example.com', ['*.example.com']), true, 'the bare domain too')
  assert.equal(hostMatches('evilexample.com', ['*.example.com']), false)
  assert.equal(hostMatches('example.com.evil.io', ['example.com']), false)
  assert.equal(hostMatches('localhost:3000', ['localhost:3000']), true)
  assert.equal(hostMatches('localhost:4000', ['localhost:3000']), false)
  assert.equal(hostMatches('localhost:4000', ['localhost']), true, 'no port in the pattern means any')
  assert.equal(toMatchPattern('localhost:3000'), '*://localhost/*', 'the browser has no ports in a match pattern')
})

test('a title nobody wrote is composed, and says it was', () => {
  const base = { title: '', description: '', kind: 'bug', pageTitle: 'Pricing', url: 'https://x.test/p', selection: null }
  assert.deepEqual(displayTitle({ ...base, title: 'Button is cut off' }), { text: 'Button is cut off', standingIn: false })
  assert.deepEqual(displayTitle({ ...base, description: 'The total is wrong\nmore' }), { text: 'The total is wrong', standingIn: true })
  assert.deepEqual(displayTitle({ ...base, selection: { name: 'Buy now' } }), { text: 'Issue about Buy now on Pricing', standingIn: true })
})

/* -------------------------------------------------------------- the daemon */

let admin = { cookie: '' }
let rep = { cookie: '' }
let rep2 = { cookie: '' }
let mate = { cookie: '' }
let project: { id: string; token: string }
let repId = ''
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64').toString('base64')

test('an admin sets the QA sites, and a person who is not an admin cannot', async () => {
  project = repo.activeProject()
  admin = { cookie: (await call('/api/auth.setup', { name: 'Ada', email: 'ada@example.com', password: 'correct horse battery' })).cookie! }
  const invite = async (role: string) => {
    const inv = (await call('/api/invites.create', { projectId: project.id, role }, admin)).result
    return inv.secret ?? inv.token
  }
  const join = async (name: string, role: string) => {
    const r = await call('/api/auth.acceptInvite', { token: await invite(role), name, email: `${name.toLowerCase()}@example.com`, password: 'another long password' })
    assert.equal(r.status, 200, r.error)
    return r.cookie!
  }
  rep = { cookie: await join('Rae', 'reporter') }
  rep2 = { cookie: await join('Rob', 'reporter') }
  mate = { cookie: await join('Mia', 'user') }
  repId = (await call('/api/auth.me', {}, rep)).result.account.id
  for (const who of [rep, mate]) assert.equal((await call('/api/qa.domains.set', { domains: ['x.test'] }, who)).status, 403)
  const set = await call('/api/qa.domains.set', { domains: ['app.example.com', '*.shop.test', 'localhost:3000'] }, admin)
  assert.deepEqual(set.result.domains, ['*.shop.test', 'app.example.com', 'localhost:3000'])
  assert.match((await call('/api/qa.domains.set', { domains: ['no good'] }, admin)).error!, /not a site/)
})

test('the extension is told which sites each of the person\'s projects supports, and their role in it', async () => {
  const r = (await call('/api/qa.config', {}, rep)).result
  assert.equal(r.accounts, true)
  const p = r.projects.find((x: any) => x.id === project.id)
  assert.equal(p.role, 'reporter')
  assert.deepEqual(p.domains, ['*.shop.test', 'app.example.com', 'localhost:3000'])
})

const file = (over: Record<string, unknown> = {}) => ({
  kind: 'bug', title: 'Total is wrong', description: 'It says 12 and should say 14.', url: 'https://app.example.com/cart?x=1',
  pageTitle: 'Cart', selection: { name: 'Order total', tag: 'span', selectors: [{ css: '[data-test=total]' }] },
  env: { viewport: '1280x800' }, errors: [{ message: 'TypeError: x is undefined' }], screenshots: [{ role: 'element', mime: 'image/png', base64: PNG }],
  ...over,
})

test('a reporter files a ticket, and it is numbered, stored with its screenshot, and theirs', async () => {
  const r = await call('/api/tickets.create', file(), rep)
  assert.equal(r.status, 200, r.error)
  assert.equal(r.result.ref, 'T-1')
  assert.equal(r.result.status, 'New')
  assert.equal(r.result.reporter, 'Rae')
  assert.equal(r.result.screenshots.length, 1)
  assert.equal((await call('/api/tickets.create', file({ title: 'Second' }), rep2)).result.ref, 'T-2', 'the project counts, not the person')
})

test('a ticket can only be filed from a site the project supports, and not by an agent', async () => {
  const off = await call('/api/tickets.create', file({ url: 'https://elsewhere.test/' }), rep)
  assert.match(off.error!, /not one of this project's QA sites/)
  assert.equal((await call('/api/tickets.create', file({ url: 'https://www.shop.test/x' }), rep)).status, 200, 'a subdomain pattern')
  const agent = await call('/api/tickets.create', file(), { bearer: project.token })
  assert.match(agent.error!, /filed by a person/)
  assert.match((await call('/api/tickets.create', { kind: 'bug', url: 'https://app.example.com/' }, rep)).error!, /say something/)
})

test('a reporter sees only their own tickets; the team sees all', async () => {
  const mine = (await call('/api/tickets.list', {}, rep)).result
  assert.deepEqual(mine.tickets.map((t: any) => t.reporter), ['Rae', 'Rae'])
  const all = (await call('/api/tickets.list', {}, mate)).result
  assert.equal(all.total, 3)
  assert.deepEqual(all.counts, { New: 3 })
  assert.match((await call('/api/tickets.get', { id: 'T-2' }, rep)).error!, /no such ticket/, 'not even by number')
  assert.equal((await call('/api/tickets.get', { id: 'T-2' }, mate)).status, 200)
})

test('a reporter may comment, shut and reopen their ticket, and nothing more', async () => {
  assert.equal((await call('/api/tickets.comment', { id: 'T-1', body: 'Still happening' }, rep)).status, 200)
  assert.equal((await call('/api/tickets.update', { id: 'T-1', status: 'closed' }, rep)).result.ticket.status, 'Closed')
  assert.equal((await call('/api/tickets.update', { id: 'T-1', status: 'new' }, rep)).result.ticket.status, 'New')
  for (const body of [{ status: 'done' }, { status: 'in_progress' }, { title: 'Mine now' }, { priority: 'urgent' }]) {
    assert.match((await call('/api/tickets.update', { id: 'T-1', ...body }, rep)).error!, /comment on a ticket, close it, or reopen it/)
  }
  assert.match((await call('/api/tickets.update', { id: 'T-2', status: 'closed' }, rep)).error!, /no such ticket/)
})

test('a reporter reaches nothing else: no connection file, no workflows, no upload, no other assets', async () => {
  for (const path of ['/api/workflows.list', '/api/assets.list', '/api/jobs.list', '/api/health']) {
    assert.equal((await call(path, {}, rep)).status, 403, path)
  }
  assert.equal((await fetch(`${BASE}/mcp.json`, { headers: { cookie: rep.cookie } })).status, 403)
  assert.equal((await fetch(`${BASE}/upload`, { method: 'POST', headers: { cookie: rep.cookie, 'x-atelier-ui': '1', 'x-atelier-mime': 'image/png' }, body: Buffer.from('x') })).status, 403)
  const t1 = (await call('/api/tickets.get', { id: 'T-1' }, rep)).result
  const t2 = (await call('/api/tickets.get', { id: 'T-2' }, mate)).result
  const get = (id: string, who: { cookie: string }) => fetch(`${BASE}/asset/${id}`, { headers: { cookie: who.cookie } })
  assert.equal((await get(t1.screenshots[0].assetId, rep)).status, 200, 'the screenshot on their own ticket')
  assert.equal((await get(t2.screenshots[0].assetId, rep)).status, 403, 'not someone else\'s')
  assert.equal((await get(t2.screenshots[0].assetId, mate)).status, 200)
  const o = (await call('/api/overview', {}, rep)).result
  assert.deepEqual([o.role, o.workflows, o.jobs, o.assets], ['reporter', [], [], []])
})

test('a reporter\'s browser is never one an agent can drive', async () => {
  const { visibleBrowsers } = await import('../src/http/accounts.ts')
  const accountsDb = await import('../src/db/accounts.ts')
  const mateId = (await call('/api/auth.me', {}, mate)).result.account.id
  const browsers = [{ accountId: repId }, { accountId: mateId }]
  assert.deepEqual(visibleBrowsers(browsers, { kind: 'agent', projectId: project.id, accountId: null }), [{ accountId: mateId }])
  assert.equal(accountsDb.roleIn(repId, project.id), 'reporter')
})

/* ---------------------------------------------------------------- the agent */

const HEADERS = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }
let n = 0
async function mcp(token: string, method: string, params: unknown = {}, session?: string) {
  const res = await fetch(`${BASE}/mcp`, {
    method: 'POST', headers: { ...HEADERS, authorization: `Bearer ${token}`, ...(session ? { 'mcp-session-id': session } : {}) },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++n, method, params }),
  })
  const raw = await res.text()
  const line = (res.headers.get('content-type') ?? '').includes('event-stream') ? raw.split('\n').find((l) => l.startsWith('data:'))!.slice(5) : raw
  return { session: res.headers.get('mcp-session-id'), json: JSON.parse(line) }
}
let sid = ''
const tool = async (name: string, args: unknown) => (await mcp(project.token, 'tools/call', { name, arguments: args }, sid)).json.result

test('an agent lists, reads and takes a ticket, and a second agent is told it is taken', async () => {
  sid = (await mcp(project.token, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } })).session!
  const listed = (await tool('list_tickets', {})).content[0].text as string
  assert.match(listed, /T-1 {2}\[New\]/)
  assert.match(listed, /3 of 3 shown/)
  assert.match((await tool('list_tickets', { text: 'second' })).content[0].text, /1 of 1 shown/)
  assert.match((await tool('list_tickets', { status: ['done'] })).content[0].text, /No tickets match/)

  const got = (await tool('get_ticket', { ticket: 'T-1' })).content
  assert.match(got[0].text, /Order total/)
  assert.match(got[0].text, /TypeError: x is undefined/)
  assert.match(got[0].text, /explore_open https:\/\/app\.example\.com\/cart\?x=1/)
  assert.ok(got.some((c: any) => c.type === 'image' && c.mimeType === 'image/png'), 'the screenshot comes back as an image')

  const took = await tool('update_ticket', { ticket: 'T-1', status: 'in_progress', expect: 'new', comment: 'Looking.' })
  assert.match(took.content[0].text, /T-1 is In Progress, assigned to an agent/)
  const again = await tool('update_ticket', { ticket: 'T-1', status: 'in_progress', expect: 'new' })
  assert.equal(again.isError, true)
  assert.match(again.content[0].text, /it is In Progress now, not New/)
  assert.match((await tool('list_tickets', { status: ['new'] })).content[0].text, /2 of 2 shown/)
  assert.match((await tool('list_tickets', { assignee: 'an agent' })).content[0].text, /T-1/)
})

test('the reporter reads what the agent did, and who did it', async () => {
  await tool('update_ticket', { ticket: 'T-1', status: 'done', comment: 'Rounded the total in the cart.' })
  const t = (await call('/api/tickets.get', { id: 'T-1' }, rep)).result
  assert.equal(t.status, 'Done')
  const last = t.events.at(-1)
  assert.deepEqual([last.byKind, last.from, last.to, last.body], ['agent', 'In Progress', 'Done', 'Rounded the total in the cart.'])
  assert.ok(t.events.some((e: any) => e.byKind === 'person' && e.body === 'Still happening'))
})

test('the new tools are marked: reading is read-only, updating is not', async () => {
  const tools = (await mcp(project.token, 'tools/list', {}, sid)).json.result.tools
  const by = (n: string) => tools.find((t: any) => t.name === n)
  assert.equal(by('list_tickets').annotations.readOnlyHint, true)
  assert.equal(by('get_ticket').annotations.readOnlyHint, true)
  assert.equal(by('update_ticket').annotations, undefined)
})

test('statuses and kinds are the ones the extension mirrors', async () => {
  const { readFileSync } = await import('node:fs')
  const src = readFileSync(new URL('../../extension/src/qa/shared.js', import.meta.url), 'utf-8')
  for (const w of KINDS) assert.ok(src.includes(`'${w}'`), w)
})

test('statuses are labels the team makes: added, renamed, reordered and removed, and the order stays', async () => {
  const names = async () => (await call('/api/tickets.list', {}, admin)).result.statuses.map((x: any) => x.name)
  const before = await names()
  assert.deepEqual(before, ['New', 'In Progress', 'Testing', 'Done', 'Closed'])

  const added = await call('/api/tickets.statuses.add', { name: 'In review' }, admin)
  assert.equal(added.status, 200, added.error)
  assert.match((await call('/api/tickets.statuses.add', { name: 'in  REVIEW' }, admin)).error!, /already a status/)
  assert.match((await call('/api/tickets.statuses.add', { name: '   ' }, admin)).error!, /needs a name/)

  // The tickets in a column follow its name, and so does what the history says.
  const t = (await call('/api/tickets.update', { id: 'T-2', status: 'in review' }, admin)).result.ticket
  assert.equal(t.status, 'In review')
  assert.equal((await call('/api/tickets.statuses.update', { name: 'In review', to: 'Needs QA' }, admin)).status, 200)
  const moved = (await call('/api/tickets.get', { id: 'T-2' }, admin)).result
  assert.equal(moved.status, 'Needs QA')
  assert.equal(moved.events.at(-1).to, 'Needs QA')

  // Arranging the columns is kept, and has to name every one.
  const order = ['Needs QA', ...before]
  assert.match((await call('/api/tickets.statuses.reorder', { order: order.slice(1) }, admin)).error!, /every status once/)
  assert.equal((await call('/api/tickets.statuses.reorder', { order: [...before.slice(0, 2), 'Needs QA', ...before.slice(2)] }, admin)).status, 200)
  assert.deepEqual(await names(), ['New', 'In Progress', 'Needs QA', 'Testing', 'Done', 'Closed'])
  assert.equal((await call('/api/tickets.statuses.update', { name: 'Needs QA', finished: true }, admin)).result.statuses[2].finished, true)
  assert.equal((await call('/api/tickets.statuses.update', { name: 'Needs QA', finished: false }, admin)).result.statuses[2].finished, false)

  // A new ticket lands in the first column, whatever it is called.
  assert.equal((await call('/api/tickets.statuses.update', { name: 'New', to: 'Inbox' }, admin)).status, 200)
  const filed = (await call('/api/tickets.create', { url: 'https://app.example.com/x', kind: 'bug', description: 'Lands first' }, rep)).result
  assert.equal(filed.status, 'Inbox')

  // A column with tickets in it says where they go; one without is just removed.
  assert.match((await call('/api/tickets.statuses.remove', { name: 'Needs QA' }, admin)).error!, /Say which status they move to/)
  assert.equal((await call('/api/tickets.statuses.remove', { name: 'Needs QA', into: 'testing' }, admin)).status, 200)
  assert.equal((await call('/api/tickets.get', { id: 'T-2' }, admin)).result.status, 'Testing')
  assert.equal((await call('/api/tickets.statuses.remove', { name: 'Closed' }, admin)).status, 200)

  // Open is everything not finished; and an unknown status is told what there is.
  const open = (await call('/api/tickets.list', { open: true }, admin)).result.tickets
  assert.ok(open.length > 0 && open.every((x: any) => !['Done', 'Closed'].includes(x.status)))
  assert.match((await call('/api/tickets.update', { id: 'T-2', status: 'nonsense' }, admin)).error!, /status is one of: Inbox, In Progress, Testing, Done/)

  // It is a person's board: not a reporter's, not an agent's.
  assert.equal((await call('/api/tickets.statuses.add', { name: 'Mine' }, rep)).status, 403)
  const viaAgent = await mcp(project.token, 'tools/call', { name: 'list_tickets', arguments: {} }, sid)
  assert.match(viaAgent.json.result.content[0].text, /Inbox \d+/)
  const agentCall = await fetch(`${BASE}/api/tickets.statuses.add`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${project.token}`, 'x-atelier-ui': '1' }, body: JSON.stringify({ name: 'Agent made' }) })
  assert.notEqual(agentCall.status, 200)
})

test('the person who filed a ticket can delete it until it is moved, and nobody else can', async () => {
  const mine = async () => (await call('/api/tickets.create', file(), rep)).result
  const t = await mine()
  const can = async (who: { cookie?: string; bearer?: string }) => (await call('/api/tickets.get', { id: t.id }, who)).result?.canDelete
  assert.equal(await can(rep), true)
  assert.equal(await can(admin), false, 'an admin did not file it')
  const row = (await call('/api/tickets.list', {}, rep)).result.tickets.find((x: any) => x.id === t.id)
  assert.deepEqual([row.canDelete, row.canComment], [true, false], 'the list says so too, for the extension')
  for (const who of [admin, mate, rep2, { bearer: project.token }]) {
    const r = await call('/api/tickets.delete', { id: t.id }, who)
    assert.notEqual(r.status, 200)
    assert.match(r.error!, /only the person who filed|no such ticket/)
  }
  // A comment is not a move.
  await call('/api/tickets.comment', { id: t.id, body: 'Seen' }, mate)
  const shot = t.screenshots[0].assetId
  assert.ok(repo.getAsset(shot))
  assert.equal((await call('/api/tickets.delete', { id: t.id }, rep)).result.deleted, t.ref)
  assert.equal((await call('/api/tickets.get', { id: t.id }, rep)).result, undefined)
  assert.equal(repo.getAsset(shot), null, 'its screenshot goes with it')
  // Its number is not given to another ticket.
  const next = await mine()
  assert.equal(next.number, t.number + 1)
  // Moved, even if it was moved back: somebody has worked on it.
  await call('/api/tickets.update', { id: next.id, status: 'In Progress' }, { bearer: project.token })
  assert.match((await call('/api/tickets.delete', { id: next.id }, rep)).error!, /has been moved/)
  for (const [who, yes] of [[rep, true], [admin, false]] as const) assert.equal((await call('/api/tickets.get', { id: next.id }, who)).result.canComment, yes)
  await call('/api/tickets.update', { id: next.id, status: 'New' }, { bearer: project.token })
  assert.match((await call('/api/tickets.delete', { id: next.id }, rep)).error!, /has been moved/)
  // Somebody on the team who files one can take theirs back too.
  const theirs = (await call('/api/tickets.create', file(), mate)).result
  assert.equal((await call('/api/tickets.delete', { id: theirs.id }, mate)).status, 200)
})

test('tickets filed before statuses were labels move onto the label that means the same', async () => {
  const { open } = await import('../src/db/index.ts')
  const store = await import('../src/db/tickets.ts')
  const other = (await call('/api/projects.create', { name: 'Legacy' }, admin)).result.project
  const db = open()
  const at = new Date().toISOString()
  db.prepare(`INSERT INTO ticket (id, project_id, number, kind, status, title, created_at, updated_at) VALUES ('legacy-1', ?, 1, 'bug', 'in_progress', 'Old', ?, ?)`).run(other.id, at, at)
  db.prepare(`INSERT INTO ticket_event (id, ticket_id, author_kind, author, body, from_status, to_status, created_at) VALUES ('legacy-e', 'legacy-1', 'person', 'x', '', 'new', 'in_progress', ?)`).run(at)
  assert.equal(store.statuses(other.id)[0]!.name, 'New')
  assert.equal((db.prepare(`SELECT status FROM ticket WHERE id = 'legacy-1'`).get() as any).status, 'In Progress')
  const e = db.prepare(`SELECT from_status AS f, to_status AS t FROM ticket_event WHERE id = 'legacy-e'`).get() as any
  assert.deepEqual([e.f, e.t], ['New', 'In Progress'])
})

test('every ticket and QA route says who may call it', async () => {
  const { routes } = await import('../src/http/api.ts')
  const { REPORTER_ROUTES, ADMIN_ROUTES } = await import('../src/core/auth.ts')
  const mine = Object.keys(routes).filter((p) => /^\/api\/(tickets|qa)\./.test(p))
  assert.ok(mine.length >= 8)
  for (const p of mine) assert.ok(REPORTER_ROUTES.has(p) || ADMIN_ROUTES.has(p) || p.startsWith('/api/tickets.statuses.') || p === '/api/tickets.notify', `${p} is neither a reporter route nor an admin one — decide`)
  // A reporter's list is an allow-list: nothing outside tickets and the QA config.
  for (const p of REPORTER_ROUTES) assert.match(p, /^\/api\/(tickets|qa)\./)
})

test('a database made before reporters existed is rebuilt to hold one, keeping what it had', async () => {
  const { execFileSync } = await import('node:child_process')
  const home = mkdtempSync(join(tmpdir(), 'atelier-oldroles-'))
  const script = `
    import { DatabaseSync } from 'node:sqlite'
    import { DB_PATH, ensureDirs } from ${JSON.stringify(new URL('../src/paths.ts', import.meta.url).href)}
    ensureDirs()
    const old = new DatabaseSync(DB_PATH)
    old.exec("CREATE TABLE membership (account_id TEXT NOT NULL, project_id TEXT NOT NULL, role TEXT NOT NULL CHECK (role IN ('admin', 'user')), created_at TEXT NOT NULL, PRIMARY KEY (account_id, project_id))")
    old.exec("CREATE TABLE invite (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, role TEXT NOT NULL CHECK (role IN ('admin', 'user')), created_by TEXT, created_at TEXT NOT NULL, expires_at TEXT NOT NULL, used_at TEXT)")
    old.exec("INSERT INTO membership VALUES ('a', 'p', 'user', 'now')")
    old.close()
    const { open } = await import(${JSON.stringify(new URL('../src/db/index.ts', import.meta.url).href)})
    const db = open()
    db.exec('PRAGMA foreign_keys = OFF')
    db.exec("INSERT INTO membership VALUES ('b', 'p', 'reporter', 'now')")
    db.exec("INSERT INTO invite (id, project_id, role, created_at, expires_at) VALUES ('i', 'p', 'reporter', 'now', 'later')")
    console.log(JSON.stringify(db.prepare('SELECT account_id, role FROM membership ORDER BY account_id').all()))
  `
  const out = execFileSync(process.execPath, ['--experimental-strip-types', '--disable-warning=ExperimentalWarning', '--input-type=module', '-e', script], {
    env: { ...process.env, ATELIER_HOME: home }, encoding: 'utf-8',
  })
  assert.deepEqual(JSON.parse(out.trim().split('\n').pop()!), [{ account_id: 'a', role: 'user' }, { account_id: 'b', role: 'reporter' }])
})

test('the sites are kept per project: setting them for one project leaves another alone', async () => {
  const other = (await call('/api/projects.create', { name: 'Second' }, admin)).result.project
  const before = (await call('/api/qa.domains.get', { projectId: project.id }, admin)).result.domains
  const set = await call('/api/qa.domains.set', { projectId: other.id, domains: ['second.test'] }, admin)
  assert.deepEqual(set.result.domains, ['second.test'])
  assert.deepEqual((await call('/api/qa.domains.get', { projectId: project.id }, admin)).result.domains, before)
  assert.deepEqual((await call('/api/qa.domains.get', { projectId: other.id }, admin)).result.domains, ['second.test'])
  // And the list of sites a filter can offer is the project's, whatever else is filtered.
  const l = (await call('/api/tickets.list', { projectId: project.id, status: ['closed'], host: 'nowhere.test' }, admin)).result
  assert.ok(Array.isArray(l.hosts) && l.hosts.length >= 1, JSON.stringify(l.hosts))
})

test('a reporter can fetch the extension, which is how they get to the one place they work', async () => {
  const res = await fetch(`http://127.0.0.1:${PORT}/extension.zip`, { headers: { cookie: rep.cookie } })
  assert.equal(res.status, 200)
  assert.match(res.headers.get('content-type') ?? '', /zip/)
})

test('files travel with a ticket: kept by name, read by the people and agents on it, gone when it is', async () => {
  const b64 = (s: string) => Buffer.from(s).toString('base64')
  const make = (files: unknown[], who: any = rep) => call('/api/tickets.create', file({ files }), who)
  const count = () => repo.listAssets(500, undefined, project.id).length
  // A refusal stores nothing.
  const before = count()
  assert.match((await make([{ name: 'a.txt', mime: 'text/plain', base64: b64('hi') }, { name: 'no.txt', base64: '' }])).error!, /no\.txt is empty/)
  assert.match((await make(Array.from({ length: 11 }, (_, i) => ({ name: `${i}.txt`, base64: b64('x') })))).error!, /up to 10 files/)
  assert.match((await make([{ name: 'big.bin', base64: Buffer.alloc(25 * 1024 * 1024 + 1).toString('base64') }])).error!, /25 MB together/)
  assert.equal(count(), before)
  // Larger than any other request may be, and still one ticket.
  assert.equal((await make([{ name: 'film.mp4', mime: 'video/mp4', base64: Buffer.alloc(12 * 1024 * 1024, 7).toString('base64') }])).status, 200)

  const theirs = (await make([{ name: 'private.txt', mime: 'text/plain', base64: b64('secret') }], rep2)).result
  const other = theirs.files[0].assetId
  const t = (await make([
    { name: 'C:\\logs\\run\n1.html', mime: 'text/html', base64: b64('<script>1</script>') },
    { name: 'pic.png', mime: 'image/png', base64: PNG },
    { name: other, mime: 'text/plain; x"', base64: b64('named after a file of somebody else') },
  ])).result
  assert.deepEqual(t.files.map((f: any) => [f.name, f.mime, f.bytes > 0]), [['run1.html', 'text/html', true], ['pic.png', 'image/png', true], [other, 'application/octet-stream', true]])
  const get = (id: string, who: { cookie: string }) => fetch(`${BASE}/asset/${id}`, { headers: { cookie: who.cookie } })
  const page = await get(t.files[0].assetId, rep)
  assert.equal(await page.text(), '<script>1</script>')
  assert.equal(page.headers.get('content-security-policy'), 'sandbox', 'a page somebody attached cannot run as the dashboard')
  assert.equal((await get(t.files[0].assetId, rep2)).status, 403)
  assert.equal((await get(other, rep)).status, 403, 'naming a file after another one does not open it')
  assert.equal((await get(t.files[0].assetId, mate)).status, 200)

  const got = (await tool('get_ticket', { ticket: t.ref })).content
  assert.match(got[0].text, new RegExp(`"run1\\.html" {2}text/html {2}18 bytes {2}asset ${t.files[0].assetId}`))
  assert.ok(got.some((c: any) => c.type === 'text' && /Attached picture "pic\.png"/.test(c.text)))
  assert.equal(got.filter((c: any) => c.type === 'image').length, 2, 'the screenshot and the attached picture')

  assert.equal((await call('/api/tickets.delete', { id: t.id }, rep)).status, 200)
  for (const f of t.files) assert.equal(repo.getAsset(f.assetId), null)
  // The form's limits and the daemon's are the same ones.
  const shared = await import('../../extension/src/qa/shared.js' as string)
  const routes = await import('../src/http/tickets.ts')
  assert.deepEqual([shared.MAX_FILES, shared.MAX_FILES_BYTES, shared.MAX_NOTE], [routes.MAX_FILES, routes.MAX_FILES_BYTES, routes.MAX_NOTE])
})

test('one site can be several projects: the address says which when it can, and nobody is guessed for', async () => {
  const { pickProject } = await import('../../extension/src/qa/shared.js' as string)
  const at = (url: string, last?: string) => pickProject(url, [
    { id: 'store', sites: ['shop.test'] }, { id: 'admin', sites: ['shop.test/admin'] }, { id: 'reports', sites: ['shop.test/admin/reports'] }, { id: 'any', sites: ['*.shop.test'] },
  ], last)
  assert.equal(at('https://shop.test/cart?x=/admin'), 'store')
  assert.equal(at('https://shop.test/admin'), 'admin')
  assert.equal(at('https://shop.test/admin/users#a', 'store'), 'admin', 'the address is stronger than habit')
  assert.equal(at('https://shop.test/administrators'), 'store', 'a part is whole words of the address')
  assert.equal(at('https://shop.test/admin/reports/3'), 'reports')
  assert.equal(at('https://eu.shop.test/admin'), 'any')
  const two = [{ id: 'a', sites: ['shop.test'] }, { id: 'b', sites: ['shop.test'] }]
  assert.equal(pickProject('https://shop.test/', two), '', 'asked, not guessed')
  assert.equal(pickProject('https://shop.test/', two, 'b'), 'b')
  assert.equal(pickProject('https://shop.test/', two, 'one that is gone'), '')
  assert.equal(pickProject('https://shop.test/', two.slice(1)), 'b')
  // From a daemon that sends hosts only.
  assert.equal(pickProject('https://shop.test/', [{ id: 'a', domains: ['shop.test'] }, { id: 'b', domains: ['*.shop.test'] }]), 'a')

  assert.deepEqual(normaliseSite('https://Shop.Test/Admin/?q=1#x'), { pattern: 'shop.test/Admin' })
  assert.deepEqual(normaliseSite('localhost:3000/'), { pattern: 'localhost:3000' })
  for (const bad of ['shop.test/a b', 'shop.test/*', 'no good/x']) assert.ok('error' in normaliseSite(bad), bad)
})

test('the part of a site is kept, and an extension that knows only hosts does not lose it', async () => {
  const p = (await call('/api/projects.create', { name: 'Parts' }, admin)).result.project
  const set = (body: any) => call('/api/qa.domains.set', { projectId: p.id, ...body }, admin)
  assert.deepEqual((await set({ sites: ['shop.test/admin', 'shop.test/pay', 'other.test'] })).result, { sites: ['other.test', 'shop.test/admin', 'shop.test/pay'], domains: ['other.test', 'shop.test'] })
  const config = (await call('/api/qa.config', {}, admin)).result.projects.find((x: any) => x.id === p.id)
  assert.deepEqual(config.domains, ['other.test', 'shop.test'], 'what a browser gives permission for')
  assert.deepEqual((await set({ domains: ['other.test', 'shop.test', 'new.test'] })).result.sites, ['new.test', 'other.test', 'shop.test/admin', 'shop.test/pay'])
  // A problem seen in one part may belong to the project of another, so the host is what is checked.
  const made = await call('/api/tickets.create', { projectId: p.id, description: 'x', url: 'https://shop.test/cart' }, admin)
  assert.equal(made.status, 200, made.error)
  assert.deepEqual((await set({ sites: [] })).result.sites, [])
})

test('finished tickets leave the board for the archive after the days the project says, and moving one brings it back', async () => {
  const { open } = await import('../src/db/index.ts')
  const db = open()
  const p = (await call('/api/projects.create', { name: 'Archive' }, admin)).result.project
  await call('/api/qa.domains.set', { projectId: p.id, sites: ['arch.test'] }, admin)
  const file = async (what: string, status: string, daysAgo: number) => {
    const t = (await call('/api/tickets.create', { projectId: p.id, description: what, url: 'https://arch.test/' }, admin)).result
    if (status !== 'New') await call('/api/tickets.update', { projectId: p.id, id: t.id, status }, admin)
    db.prepare(`UPDATE ticket SET status_at = ? WHERE id = ?`).run(new Date(Date.now() - daysAgo * 86_400_000).toISOString(), t.id)
    return t.ref as string
  }
  const old = await file('done long ago', 'Done', 8), shut = await file('closed long ago', 'Closed', 30), fresh = await file('done lately', 'Done', 6)
  const testing = await file('in testing for a month', 'Testing', 30), untouched = await file('nobody looked', 'New', 30)
  const see = async (body: any = {}) => (await call('/api/tickets.list', { projectId: p.id, ...body }, admin)).result
  const refs = (l: any) => l.tickets.map((t: any) => t.ref).sort()
  const set = (days: unknown, who = admin) => call('/api/projects.setArchive', { id: p.id, days }, who)

  let board = await see()
  assert.deepEqual(refs(board), [fresh, testing, untouched].sort(), 'seven days unless told otherwise')
  assert.deepEqual([board.archived, board.archiveDays, board.counts], [2, 7, { Done: 1, Testing: 1, New: 1 }])
  const archive = await see({ archived: true })
  assert.deepEqual(refs(archive), [old, shut].sort())
  assert.ok(archive.tickets.every((t: any) => t.archivedAt), 'and says since when')
  assert.equal(archive.tickets.find((t: any) => t.ref === shut).status, 'Closed', 'it keeps where it ended')

  // Off: nothing more goes, and nothing comes back.
  assert.equal((await set(0)).result.project.archiveDays, 0)
  db.prepare(`UPDATE ticket SET status_at = '2020-01-01T00:00:00.000Z' WHERE project_id = ? AND status = 'Done'`).run(p.id)
  assert.deepEqual([refs(await see()).includes(fresh), (await see()).archived], [true, 2])
  assert.equal((await set(30)).status, 200)
  assert.equal(refs(await see()).includes(fresh), false, 'on again, by the new number')
  for (const bad of [-1, 1.5, 366, '7', null, undefined]) assert.match((await set(bad)).error ?? '', /whole number of days/, String(bad))
  assert.equal((await set(3, mate)).status, 403, 'an admin decides')
  assert.equal((await call('/api/projects.setArchive', { id: p.id, days: 3 }, { bearer: p.token })).status, 403)

  // A comment leaves it there; a status brings it back, with its days started again.
  await call('/api/tickets.comment', { projectId: p.id, id: old, body: 'thanks' }, admin)
  assert.equal(refs(await see({ archived: true })).includes(old), true)
  const back = (await call('/api/tickets.update', { projectId: p.id, id: old, status: 'Done' }, { bearer: p.token })).result
  assert.equal(back.ticket.archivedAt, null, 'even the status it had')
  assert.equal(refs(await see()).includes(old), true)

  // A column can go although archived tickets ended in it.
  assert.equal((await call('/api/tickets.statuses.remove', { projectId: p.id, name: 'Closed' }, admin)).status, 200)
  assert.equal((await call('/api/tickets.get', { projectId: p.id, id: shut }, admin)).result.status, 'Closed')
})

test('a board nobody arranged gets the new default columns; an arranged one, or one in use there, is left alone', async () => {
  const { execFileSync } = await import('node:child_process')
  const script = `
    process.env.ATELIER_HOME = ${JSON.stringify(mkdtempSync(join(tmpdir(), 'atelier-arch-')))}
    const { DatabaseSync } = await import('node:sqlite')
    const { join } = await import('node:path')
    const index = await import(${JSON.stringify(new URL('../src/db/index.ts', import.meta.url).href)})
    const db0 = index.open()
    const at = new Date(Date.now() - 20 * 86400000).toISOString()
    const boards = { a: 'In progress', b: 'Blocked', c: null }
    for (const id of Object.keys(boards)) {
      db0.prepare("INSERT INTO project (id, name, slug, token, created_at) VALUES (?, ?, ?, ?, ?)").run(id, id, id, id, at)
      const cols = id === 'c' ? [['New', 1]] : [['New', 0], ['In progress', 0], ['Blocked', 0], ['Done', 1], ['Closed', 1], ['Archived', 1]]
      cols.forEach(([n, f], i) => db0.prepare("INSERT INTO ticket_status (project_id, name, position, finished) VALUES (?, ?, ?, ?)").run(id, n, i, f))
      if (boards[id]) {
        db0.prepare("INSERT INTO ticket (id, project_id, number, kind, status, title, created_at, updated_at) VALUES (?, ?, 1, 'bug', ?, 'x', ?, ?)").run('t' + id, id, boards[id], at, at)
        db0.prepare("INSERT INTO ticket_event (id, ticket_id, author_kind, author, body, from_status, to_status, created_at) VALUES (?, ?, 'person', 'x', '', 'New', ?, '2026-01-02T00:00:00.000Z')").run('e' + id, 't' + id, boards[id])
      }
    }
    // As it was before there was an archive.
    db0.exec("ALTER TABLE ticket DROP COLUMN archived_at; ALTER TABLE ticket DROP COLUMN status_at; ALTER TABLE project DROP COLUMN archive_days")
    index.close()
    const db = index.open()
    const names = (id) => db.prepare("SELECT name FROM ticket_status WHERE project_id = ? ORDER BY position").all(id).map((r) => r.name).join()
    const t = db.prepare("SELECT status, status_at, archived_at FROM ticket WHERE id = 'ta'").get()
    console.log(JSON.stringify({ a: names('a'), b: names('b'), c: names('c'), t, e: db.prepare("SELECT to_status AS s FROM ticket_event WHERE id = 'ea'").get().s, days: db.prepare("SELECT archive_days AS n FROM project WHERE id = 'a'").get().n }))
  `
  const out = execFileSync(process.execPath, ['--experimental-strip-types', '--no-warnings', '--input-type=module', '-e', script], { encoding: 'utf-8' })
  assert.deepEqual(JSON.parse(out.trim().split('\n').pop()!), {
    a: 'New,In Progress,Testing,Done,Closed', b: 'New,In progress,Blocked,Done,Closed,Archived', c: 'New',
    t: { status: 'In Progress', status_at: '2026-01-02T00:00:00.000Z', archived_at: null }, e: 'In Progress', days: 7,
  })
})

/* ------------------------------------------------ what its files are tagged */

test('a ticket is tagged with its domain when it has one', () => {
  assert.deepEqual(ticketTags('https://App.Example.com:8443/cart?x=1'), ['app.example.com', 'Ticket'])
  assert.deepEqual(ticketTags('http://192.168.1.4:3000/'), ['Ticket'], 'a number is not a name')
  assert.deepEqual(ticketTags('http://[::1]/'), ['Ticket'])
  assert.deepEqual(ticketTags(''), ['Ticket'])
})

test('the pictures and files of a ticket are tagged with its domain and Ticket', async () => {
  const p = (await call('/api/projects.create', { name: 'Tagged files' }, admin)).result.project
  const long = 'a-rather-long-name-for-a-customer-portal.staging.example.com'
  await call('/api/qa.domains.set', { projectId: p.id, sites: ['app.example.com', long] }, admin)
  const tagsOf = (t: any) => [...t.screenshots, ...t.files].map((f: any) => repo.getAsset(f.assetId)!.tags)
  const files = [{ name: 'log.txt', mime: 'text/plain', base64: Buffer.from('hello').toString('base64') }]
  const one = await call('/api/tickets.create', file({ projectId: p.id, files }), admin)
  assert.equal(one.status, 200, one.error)
  assert.deepEqual(tagsOf(one.result), [['app.example.com', 'Ticket'], ['app.example.com', 'Ticket']])
  const two = await call('/api/tickets.create', file({ projectId: p.id, url: `https://${long}/` }), admin)
  assert.deepEqual(tagsOf(two.result), [[long, 'Ticket']], 'the whole name')
  await call('/api/tickets.create', file({ projectId: p.id, screenshots: [] }), admin)
  assert.deepEqual(repo.listTags(p.id), [{ name: 'Ticket', count: 3 }, { name: 'app.example.com', count: 2 }, { name: long, count: 1 }])
})

test('files of tickets from before are tagged once, keeping what they had', async () => {
  const { execFileSync } = await import('node:child_process')
  const script = `
    process.env.ATELIER_HOME = ${JSON.stringify(mkdtempSync(join(tmpdir(), 'atelier-tagged-')))}
    const index = await import(${JSON.stringify(new URL('../src/db/index.ts', import.meta.url).href)})
    let db = index.open()
    const at = new Date().toISOString()
    db.prepare("INSERT INTO project (id, name, slug, token, created_at) VALUES ('p', 'p', 'p', 'p', ?)").run(at)
    for (const [id, tags] of [['shot', '["hero"]'], ['file', '[]'], ['other', '[]']]) db.prepare("INSERT INTO asset (id, project_id, sha256, mime, bytes, tags, created_at) VALUES (?, 'p', ?, 'image/png', 1, ?, ?)").run(id, id, tags, at)
    db.prepare("INSERT INTO tag (id, project_id, name, created_at) VALUES ('t', 'p', 'ticket', ?)").run(at)
    db.prepare("INSERT INTO ticket (id, project_id, number, kind, title, url, screenshots, files, created_at, updated_at) VALUES ('k', 'p', 1, 'bug', 'x', 'https://app.example.com/x', ?, ?, ?, ?)").run('[{"assetId":"shot","role":"page"},{"assetId":"gone","role":"page"}]', '[{"assetId":"file","name":"a"}]', at, at)
    db.exec("DELETE FROM meta WHERE key = 'ticket_tags'")
    const again = () => { index.close(); db = index.open(); return Object.fromEntries(db.prepare('SELECT id, tags FROM asset').all().map((r) => [r.id, JSON.parse(r.tags)])) }
    const first = again()
    db.exec("UPDATE asset SET tags = '[]' WHERE id = 'file'")
    console.log(JSON.stringify({ first, then: again().file }))
  `
  const out = execFileSync(process.execPath, ['--experimental-strip-types', '--no-warnings', '--input-type=module', '-e', script], { encoding: 'utf-8' })
  assert.deepEqual(JSON.parse(out.trim().split('\n').pop()!), {
    first: { shot: ['hero', 'app.example.com', 'ticket'], file: ['app.example.com', 'ticket'], other: [] }, then: [],
  })
})

test('the most urgent come first, and the latest among equals', async () => {
  const p = (await call('/api/projects.create', { name: 'Order' }, admin)).result.project
  await call('/api/qa.domains.set', { projectId: p.id, sites: ['app.example.com'] }, admin)
  for (const priority of ['urgent', 'low', 'normal', 'high', 'normal']) {
    assert.equal((await call('/api/tickets.create', file({ projectId: p.id, priority, screenshots: [] }), admin)).status, 200)
    await new Promise((r) => setTimeout(r, 5))
  }
  const refs = async (body = {}) => (await call('/api/tickets.list', { projectId: p.id, ...body }, admin)).result.tickets.map((t: any) => t.ref)
  assert.deepEqual(await refs(), ['T-1', 'T-4', 'T-5', 'T-3', 'T-2'])
  assert.deepEqual(await refs({ limit: 2 }), ['T-1', 'T-4'], 'a short list has the urgent ones')
  await call('/api/tickets.update', { projectId: p.id, id: 'T-2', priority: 'urgent' }, { bearer: p.token })
  assert.deepEqual((await refs()).slice(0, 2), ['T-2', 'T-1'])
})

/* ------------------------------------------------------- several elements */

test('a ticket can point at several things on several pages, each checked against the sites', async () => {
  const p = (await call('/api/projects.create', { name: 'Several' }, admin)).result.project
  await call('/api/qa.domains.set', { projectId: p.id, sites: ['app.example.com', 'pay.example.com'] }, admin)
  const at = (u: string, name: string) => ({ name, tag: 'button', url: u, selectors: [{ css: '#' + name, matches: 1 }] })
  const [a, b] = ['https://app.example.com/cart?x=1', 'https://pay.example.com/#/cards?id=2']
  const elements = [at(a, 'one'), at(a, 'two'), at(b, 'three')]
  const shot = (role: string, url: string, element?: number) => ({ role, url, element, mime: 'image/png', base64: PNG })
  const screenshots = [shot('element', a, 0), shot('element', a, 1), shot('element', b, 2), shot('page', a), shot('page', b)]
  const made = await call('/api/tickets.create', file({ projectId: p.id, selection: undefined, elements, screenshots, url: a }), admin)
  assert.equal(made.status, 200, made.error)
  const t = made.result
  assert.deepEqual(t.elements.map((e: any) => [e.name, e.url]), [['one', a], ['two', a], ['three', b]])
  assert.equal(t.selection.name, 'one')
  assert.deepEqual(t.screenshots.map((s: any) => s.path ?? s.element), [0, 1, 2, '/cart', '/#/cards'])
  assert.deepEqual(repo.getAsset(t.screenshots[4].assetId)!.tags, ['pay.example.com', 'Ticket'], 'each by its own page')

  const count = repo.listAssets(1000, undefined, p.id).length
  const refused = async (over: Record<string, unknown>, why: RegExp) => assert.match((await call('/api/tickets.create', file({ projectId: p.id, selection: undefined, ...over }), admin)).error!, why)
  await refused({ elements: [at(a, 'one'), at('https://elsewhere.test/', 'x')] }, /elsewhere\.test is not one of/)
  await refused({ elements, screenshots: [shot('page', a), shot('page', 'https://elsewhere.test/')] }, /elsewhere\.test is not one of/)
  await refused({ elements: Array.from({ length: 11 }, () => at(a, 'one')) }, /up to 10 elements/)
  await refused({ elements, screenshots: Array.from({ length: 21 }, () => shot('page', a)) }, /up to 20 screenshots/)
  assert.equal(repo.listAssets(1000, undefined, p.id).length, count, 'refused, nothing was stored')

  // As an extension from before sends it, and as a ticket from before is stored.
  const old = (await call('/api/tickets.create', file({ projectId: p.id }), admin)).result
  assert.deepEqual(old.elements.map((e: any) => e.name), ['Order total'])
  const { open } = await import('../src/db/index.ts')
  open().prepare("UPDATE ticket SET elements = '[]' WHERE id = ?").run(old.id)
  assert.equal((await call('/api/tickets.get', { projectId: p.id, id: old.ref }, admin)).result.elements[0].name, 'Order total')
})

/* ------------------------------------------------ writing to the reporter */

/** The frames an open page is sent, until one passes or the time runs out. */
async function frameWhere(who: { cookie: string }, ok: (f: any) => boolean, act: () => Promise<unknown>, ms = 4000) {
  const stop = new AbortController()
  const timer = setTimeout(() => stop.abort(), ms)
  try {
    const res = await fetch(`${BASE}/events`, { headers: { cookie: who.cookie }, signal: stop.signal })
    const reader = res.body!.getReader()
    let text = '', acted = false
    for (;;) {
      const { value, done } = await reader.read()
      if (done) return null
      text += Buffer.from(value).toString()
      const parts = text.split('\n\n')
      text = parts.pop()!
      for (const p of parts) {
        const f = JSON.parse(p.slice(p.indexOf('{')))
        if (acted && ok(f)) return f
      }
      if (!acted) { acted = true; await act() }
    }
  } catch { return null } finally { clearTimeout(timer); stop.abort() }
}
const inbox = async (who: { cookie: string }) => (await call('/api/overview', {}, who)).result.notifications as any[]

test('an agent writes to the person who filed a ticket, and only that person is told, at once', async () => {
  const t = (await call('/api/tickets.create', file({ title: 'Blue button' }), rep)).result
  const said = 'Which button do you mean?\nThere are two.'
  let sent: any
  const f = await frameWhere(rep, (x) => x.notifications.some((n: any) => n.ref === t.ref), async () => { sent = await tool('notify_reporter', { ticket: t.ref, message: said }) })
  assert.match(sent.content[0].text, /Sent to Rae/)
  assert.ok(f, 'an open page is told without waiting for the next heartbeat')
  const n = f.notifications.find((x: any) => x.ref === t.ref)
  assert.deepEqual([n.message, n.title, n.by, n.read, n.projectId, n.ticketId], [said, 'Blue button', 'an agent', false, project.id, t.id])
  for (const other of [rep2, mate, admin]) assert.equal((await inbox(other)).length, 0)

  // It is on the ticket, which can be answered although nobody has moved it, and still taken back.
  const seen = (await call('/api/tickets.get', { id: t.id }, rep)).result
  assert.equal(seen.events.at(-1).body, said)
  assert.deepEqual([seen.canComment, seen.canDelete], [true, true])

  // The phone hears of it on the request it keeps open, and again when it is read.
  const phone = { id: 'rae-phone', name: 'Phone', model: 'x', sdk: 30 }
  const got = (await call('/api/devices.sync', { device: phone }, rep)).result
  assert.deepEqual(got.notifications.map((x: any) => x.ref), [t.ref])
  const held = call('/api/devices.sync', { device: phone, since: got.seq, wait: 20 }, rep)
  await call('/api/tickets.comment', { projectId: project.id, id: t.id, body: 'The left one' }, rep)
  assert.deepEqual((await held).result.notifications, [], 'answering it is having read it')
  assert.equal((await inbox(rep))[0].read, true)
  assert.match((await tool('get_ticket', { ticket: t.ref })).content[0].text, /Rae: The left one/)
})

test('what an agent said is marked read by its reader alone', async () => {
  await tool('notify_reporter', { ticket: 'T-1', message: 'one' })
  await tool('notify_reporter', { ticket: 'T-1', message: 'two' })
  await tool('notify_reporter', { ticket: 'T-2', message: 'for Rob' })
  const unread = async (who: { cookie: string }) => (await inbox(who)).filter((n) => !n.read).map((n) => n.message)
  assert.deepEqual(await unread(rep), ['two', 'one'], 'newest first')
  const [two] = await inbox(rep)
  assert.equal((await call('/api/notifications.seen', { id: two.id }, rep2)).result.seen, 0)
  assert.equal((await call('/api/notifications.seen', { id: two.id }, { bearer: project.token })).status, 403)
  assert.deepEqual(await unread(rep), ['two', 'one'])
  await call('/api/notifications.seen', { id: two.id }, rep)
  assert.deepEqual(await unread(rep), ['one'])
  await call('/api/notifications.seen', {}, rep)
  assert.deepEqual([await unread(rep), await unread(rep2)], [[], ['for Rob']])
})

test('an agent is told when nobody can be reached, and nothing is left half sent', async () => {
  assert.equal((await call('/api/tickets.notify', { id: 'T-1', message: 'x' }, mate)).status === 200, false, 'a person comments instead')
  assert.equal((await tool('notify_reporter', { ticket: 'T-1', message: 'x'.repeat(4001) })).isError, true)
  const before = (await call('/api/tickets.get', { id: 'T-2' }, admin)).result.events.length
  const robId = (await call('/api/auth.me', {}, rep2)).result.account.id
  assert.equal((await call('/api/members.remove', { projectId: project.id, accountId: robId }, admin)).status, 200)
  const r = await tool('notify_reporter', { ticket: 'T-2', message: 'hello?' })
  assert.equal(r.isError, true)
  assert.match(r.content[0].text, /no longer in this project/)
  assert.equal((await call('/api/tickets.get', { id: 'T-2' }, admin)).result.events.length, before)
  assert.equal((await inbox(rep2)).length, 0, 'and what was said before went with the project')
})
