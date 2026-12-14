/**
 * What an agent asks a person, and how the answer gets back.
 *
 * The part worth testing is who may do what: a question reaches the person whose
 * agent asked it, only that person answers, and an agent can never answer for them.
 */
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.ATELIER_HOME = mkdtempSync(join(tmpdir(), 'atelier-asks-'))
process.env.ATELIER_HOOK_WAIT_S = '3'
const PORT = 7811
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

const HEADERS = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }
async function mcp(token: string, id: number, method: string, params: unknown = {}, session?: string) {
  const res = await fetch(`${BASE}/mcp`, {
    method: 'POST',
    headers: { ...HEADERS, authorization: `Bearer ${token}`, ...(session ? { 'mcp-session-id': session } : {}) },
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
  })
  const body = await res.text()
  const line = (res.headers.get('content-type') ?? '').includes('event-stream') ? body.split('\n').find((l) => l.startsWith('data:'))!.slice(5) : body
  return { status: res.status, session: res.headers.get('mcp-session-id'), json: res.status === 200 ? JSON.parse(line) : null }
}
async function session(token: string) {
  const r = await mcp(token, 1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } })
  assert.equal(r.status, 200)
  return r.session!
}
const tool = async (token: string, sid: string, name: string, args: unknown) =>
  (await mcp(token, 2, 'tools/call', { name, arguments: args }, sid)).json.result.content[0].text as string

let ada: { cookie: string }
let bo: { cookie: string }
let project: { id: string; token: string }
let adaToken = ''

test('a person downloading the connector file gets a token of their own, and the same one each time', async () => {
  project = repo.activeProject()
  const made = await call('/api/auth.setup', { name: 'Ada', email: 'ada@example.com', password: 'correct horse battery' })
  ada = { cookie: made.cookie! }
  const file = async () => (await (await fetch(`${BASE}/mcp.json`, { headers: { cookie: ada.cookie } })).json()) as any
  adaToken = (await file()).mcpServers.atelier.headers.Authorization.replace('Bearer ', '')
  assert.match(adaToken, /^atc_/)
  assert.notEqual(adaToken, project.token, 'not the shared token')
  assert.equal((await file()).mcpServers.atelier.headers.Authorization, `Bearer ${adaToken}`)
})

test('an agent asks, the person answers, and the agent gets the answer over /mcp', async () => {
  const sid = await session(adaToken)
  const asked = await tool(adaToken, sid, 'ask_human', { title: 'Deploy to production?', options: ['Yes', 'No'] })
  const id = /id: (\S+)/.exec(asked)![1]!

  // Nothing yet: a short wait says so rather than inventing an answer.
  const waiting = await call('/api/asks.wait', { id, seconds: 1 }, { bearer: adaToken })
  assert.equal(waiting.result.status, 'open')

  const inbox = (await call('/api/asks.list', {}, ada)).result.asks
  assert.equal(inbox.length, 1)
  assert.equal(inbox[0].title, 'Deploy to production?')
  assert.deepEqual(inbox[0].options, ['Yes', 'No'])

  assert.equal((await call('/api/asks.answer', { id, answer: 'Yes' }, ada)).status, 200)
  assert.match(await tool(adaToken, sid, 'wait_for_answer', { id }), /Answer: Yes/)
  // An answer is final.
  assert.match((await call('/api/asks.answer', { id, answer: 'No' }, ada)).error!, /no longer open/)
})

test('an agent cannot answer, or even list, what people are asked', async () => {
  const sid = await session(adaToken)
  const id = /id: (\S+)/.exec(await tool(adaToken, sid, 'ask_human', { title: 'Delete the production database?' }))![1]!
  for (const bearer of [adaToken, project.token]) {
    const answered = await call('/api/asks.answer', { id, answer: 'Yes' }, { bearer })
    assert.equal(answered.status, 403, 'an agent approved its own request')
    assert.equal((await call('/api/asks.list', {}, { bearer })).status, 403)
  }
  assert.equal((await call('/api/asks.get', { id }, { bearer: adaToken })).result.status, 'open')
})

test("somebody else's agent's question is not yours to see or answer; a shared token's goes to the admins", async () => {
  const invite = (await call('/api/invites.create', { projectId: project.id, role: 'user' }, ada)).result
  const joined = await call('/api/auth.acceptInvite', { token: invite.secret ?? invite.token, name: 'Bo', email: 'bo@example.com', password: 'another long password' })
  assert.equal(joined.status, 200, joined.error)
  bo = { cookie: joined.cookie! }

  const adaAsk = (await call('/api/asks.list', {}, ada)).result.asks.find((a: any) => a.status === 'open')
  assert.ok(adaAsk)
  assert.equal((await call('/api/asks.list', {}, bo)).result.asks.length, 0)
  assert.match((await call('/api/asks.answer', { id: adaAsk.id, answer: 'Yes' }, bo)).error!, /not yours/)

  // The shared token belongs to nobody, so its questions go to the project's admins.
  const shared = await call('/api/asks.create', { title: 'From the shared token' }, { bearer: project.token })
  assert.equal(shared.status, 200)
  assert.ok((await call('/api/asks.list', {}, ada)).result.asks.some((a: any) => a.title === 'From the shared token'))
  assert.ok(!(await call('/api/asks.list', {}, bo)).result.asks.some((a: any) => a.title === 'From the shared token'))
})

test("a personal token stops working the moment its owner leaves the project", async () => {
  const boToken = ((await (await fetch(`${BASE}/mcp.json`, { headers: { cookie: bo.cookie } })).json()) as any).mcpServers.atelier.headers.Authorization.replace('Bearer ', '')
  assert.equal((await mcp(boToken, 1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } })).status, 200)
  const members = (await call('/api/members.list', { projectId: project.id }, ada)).result.members
  const id = members.find((m: any) => m.email === 'bo@example.com').id
  assert.equal((await call('/api/members.remove', { projectId: project.id, accountId: id }, ada)).status, 200)
  assert.equal((await mcp(boToken, 1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } })).status, 401)
  assert.equal((await call('/api/asks.create', { title: 'x' }, { bearer: boToken })).status, 401)
})

test('a request nobody answered in time is expired, and cannot be answered after', async () => {
  const made = (await call('/api/asks.create', { title: 'Quick one', ttlSeconds: 10 }, { bearer: adaToken })).result
  const db = (await import('../src/db/index.ts')).open()
  db.prepare(`UPDATE ask SET expires_at = ? WHERE id = ?`).run(new Date(Date.now() - 1000).toISOString(), made.id)
  assert.equal((await call('/api/asks.get', { id: made.id }, { bearer: adaToken })).result.status, 'expired')
  assert.match((await call('/api/asks.answer', { id: made.id, answer: 'late' }, ada)).error!, /no longer open/)
})

/* ------------------------------------------------- Claude Code's permission prompt */

const hook = (token: string | null, body: unknown) =>
  fetch(`${BASE}/hook/permission`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  })

/** Answer the newest open permission request, once it has appeared. */
async function answerNext(answer: string) {
  for (let i = 0; i < 40; i++) {
    const open = (await call('/api/asks.list', {}, ada)).result.asks.find((a: any) => a.kind === 'permission' && a.status === 'open')
    if (open) return call('/api/asks.answer', { id: open.id, answer }, ada)
    await new Promise((r) => setTimeout(r, 50))
  }
  throw new Error('the permission request never reached the inbox')
}

test('a forwarded permission prompt is allowed or denied by the person, in the shape Claude Code expects', async () => {
  const event = { hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'npm run lint' }, cwd: '/work/app' }

  const allowing = hook(adaToken, event)
  assert.equal((await answerNext('Allow')).status, 200)
  assert.deepEqual(await (await allowing).json(), { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } })

  const denying = hook(adaToken, event)
  assert.equal((await answerNext('Deny')).status, 200)
  const denied: any = await (await denying).json()
  assert.equal(denied.hookSpecificOutput.decision.behavior, 'deny')
  assert.match(denied.hookSpecificOutput.decision.message, /Denied from the Atelier app/)

  // The command and where it ran are what the person decides on.
  const shown = hook(adaToken, event)
  const seen = await (async () => {
    for (let i = 0; i < 40; i++) {
      const a = (await call('/api/asks.list', {}, ada)).result.asks.find((x: any) => x.kind === 'permission' && x.status === 'open')
      if (a) return a
      await new Promise((r) => setTimeout(r, 50))
    }
  })()
  assert.equal(seen.title, 'Allow Bash?')
  assert.match(seen.detail, /npm run lint/)
  await answerNext('Allow')
  await shown
})

test('nobody answering is no decision, so Claude Code asks in the terminal, and the request is closed', async () => {
  const res = await hook(adaToken, { tool_name: 'Write', tool_input: { file_path: '/x' } })
  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), {})
  const stale = (await call('/api/asks.list', {}, ada)).result.asks.find((a: any) => a.title === 'Allow Write?')
  assert.equal(stale.status, 'expired', 'the app must not offer a button that does nothing')
})

test('the hook is for a connector token only', async () => {
  assert.equal((await hook(null, { tool_name: 'Bash', tool_input: {} })).status, 401)
  assert.equal((await hook('atc_not-a-token', { tool_name: 'Bash', tool_input: {} })).status, 401)
})

test('the settings snippet carries the person\'s own token and the hook\'s address', async () => {
  const res = await fetch(`${BASE}/claude-hook.json`, { headers: { cookie: ada.cookie } })
  const snippet = (await res.json()) as any
  const h = snippet.hooks.PermissionRequest[0].hooks[0]
  assert.equal(h.type, 'http')
  assert.match(h.url, /\/hook\/permission$/)
  assert.equal(h.headers.Authorization, `Bearer ${adaToken}`)
  assert.ok(h.timeout > 3, 'the hook must outlast the daemon\'s own wait')
  assert.equal(res.headers.get('access-control-allow-origin'), null, 'a credential must not be readable cross-origin')
})

test('rotating the project token cuts off every personal connector too', async () => {
  assert.equal((await mcp(adaToken, 1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } })).status, 200)
  assert.equal((await call('/api/projects.rotateToken', { id: project.id }, ada)).status, 200)
  assert.equal((await mcp(adaToken, 1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } })).status, 401)
  // A fresh download mints a new one.
  const fresh = ((await (await fetch(`${BASE}/mcp.json`, { headers: { cookie: ada.cookie } })).json()) as any).mcpServers.atelier.headers.Authorization.replace('Bearer ', '')
  assert.notEqual(fresh, adaToken)
  assert.equal((await mcp(fresh, 1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } })).status, 200)
})
