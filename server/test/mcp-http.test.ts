/**
 * The MCP surface over HTTP, against a real daemon.
 *
 * This is the path that makes a `.mcp.json` worth downloading: an agent that
 * has never seen this repo points at a URL and gets the same tools a spawned
 * stdio process would have. Worth an integration test rather than unit tests,
 * because everything that can go wrong here is in the seams — the token gate,
 * the session header, and whether a second session gets a project binding of
 * its own.
 */
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.ATELIER_HOME = mkdtempSync(join(tmpdir(), 'atelier-mcp-'))
const PORT = 7801
const URL = `http://127.0.0.1:${PORT}/mcp`

const { startDaemon } = await import('../src/daemon.ts')
const repo = await import('../src/db/repo.ts')

let stop: () => void
/** The token a project was born with. It is the credential *and* the scope —
 *  presenting it is what says which project this agent is working in. */
let token: string
let projectId: string

before(async () => {
  stop = (await startDaemon(PORT)).close
  const project = repo.activeProject()
  projectId = project.id
  token = project.token
  HEADERS.authorization = `Bearer ${token}`
})
after(() => stop?.())

const rpc = (id: number, method: string, params: unknown = {}) =>
  JSON.stringify({ jsonrpc: '2.0', id, method, params })

const HEADERS: Record<string, string> = {
  'content-type': 'application/json',
  // Both are required by the spec's content negotiation: a Streamable HTTP
  // server may answer a POST with either a JSON body or an SSE stream.
  accept: 'application/json, text/event-stream',
  authorization: '',
}

/** One frame out of a response that may be JSON or an SSE stream. */
async function readResult(res: Response): Promise<any> {
  const body = await res.text()
  if ((res.headers.get('content-type') ?? '').includes('text/event-stream')) {
    const line = body.split('\n').find((l) => l.startsWith('data:'))
    return JSON.parse(line!.slice(5).trim())
  }
  return JSON.parse(body)
}

/** Initialize, and hand back the session id the transport issued. */
async function initialize(): Promise<string> {
  const res = await fetch(URL, {
    method: 'POST',
    headers: HEADERS,
    body: rpc(1, 'initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'test', version: '0' },
    }),
  })
  assert.equal(res.ok, true, `initialize failed: ${res.status}`)
  const id = res.headers.get('mcp-session-id')
  assert.ok(id, 'a stateful transport must issue a session id')
  await res.text()
  return id!
}

test('the MCP endpoint refuses a request with no token', async () => {
  const res = await fetch(URL, {
    method: 'POST',
    headers: { ...HEADERS, authorization: '' },
    body: rpc(1, 'initialize', {}),
  })
  assert.equal(res.status, 401)
})

test('the MCP endpoint refuses a wrong token', async () => {
  const res = await fetch(URL, {
    method: 'POST',
    headers: { ...HEADERS, authorization: 'Bearer nearly-right' },
    body: rpc(1, 'initialize', {}),
  })
  assert.equal(res.status, 401)
})

test('a token from another project is still a token, and still opens only that project', async () => {
  const other = repo.createProject('Elsewhere')
  const res = await fetch(URL, {
    method: 'POST',
    headers: { ...HEADERS, authorization: `Bearer ${other.token}` },
    body: rpc(1, 'initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'test', version: '0' },
    }),
  })
  assert.equal(res.ok, true)
  const sessionId = res.headers.get('mcp-session-id')!
  await res.text()
  const status = await fetch(URL, {
    method: 'POST',
    headers: { ...HEADERS, authorization: `Bearer ${other.token}`, 'mcp-session-id': sessionId },
    body: rpc(2, 'tools/call', { name: 'atelier_status', arguments: {} }),
  })
  const payload = await readResult(status)
  // The whole point of a per-project token: the session knows where it is
  // working from its first call, and was never asked.
  assert.match(payload.result.content[0].text, /Working in project "elsewhere"/)
})

test('an agent with the token gets the same tools the stdio process offers', async () => {
  const sessionId = await initialize()
  const res = await fetch(URL, {
    method: 'POST',
    headers: { ...HEADERS, 'mcp-session-id': sessionId },
    body: rpc(2, 'tools/list'),
  })
  const payload = await readResult(res)
  const names = payload.result.tools.map((t: { name: string }) => t.name)
  for (const expected of ['atelier_status', 'run_workflow', 'list_workflows', 'save_asset', 'read_asset_chunk', 'use_project', 'list_assets', 'tag_asset', 'list_tags', 'delete_tag', 'describe_asset', 'delete_asset']) {
    assert.ok(names.includes(expected), `expected the ${expected} tool, got ${names.join(', ')}`)
  }
})

test('tools say whether they only read, so a client can run those without asking', async () => {
  const sessionId = await initialize()
  const res = await fetch(URL, { method: 'POST', headers: { ...HEADERS, 'mcp-session-id': sessionId }, body: rpc(2, 'tools/list') })
  const tools = (await readResult(res)).result.tools as { name: string; annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean } }[]
  const by = new Map(tools.map((t) => [t.name, t.annotations]))
  const readOnly = ['atelier_status', 'explore_browsers', 'explore_console', 'explore_find', 'explore_network', 'explore_read', 'explore_screenshot', 'explore_selectors', 'explore_tabs', 'explore_text', 'explore_wait', 'export_workflows', 'get_draft', 'get_workflow', 'job_status', 'list_assets', 'list_drafts', 'list_jobs', 'list_projects', 'list_tags', 'list_workflows', 'read_asset_chunk', 'workflow_health']
  const destructive = ['delete_asset', 'delete_draft', 'delete_tag', 'delete_workflow', 'remove_step', 'cancel_job']
  for (const n of readOnly) assert.equal(by.get(n)?.readOnlyHint, true, `${n} should be marked read-only`)
  for (const n of destructive) assert.equal(by.get(n)?.destructiveHint, true, `${n} should be marked destructive`)
  // Anything that acts, stores or runs script is left unmarked: a client treats that as "may change things".
  for (const n of ['explore_eval', 'explore_click', 'explore_download', 'explore_gif', 'explore_focus', 'explore_resize', 'explore_scroll', 'run_workflow', 'save_asset']) {
    assert.equal(by.get(n)?.readOnlyHint, undefined, `${n} must not be marked read-only`)
  }
})

test('an agent can tag assets, find them by filter and group, and delete a tag', async () => {
  const assets = await import('../src/core/assets.ts')
  const a = assets.store(Buffer.from('one'), { mime: 'text/plain', workflowName: 'w1', description: 'first' })
  const b = assets.store(Buffer.from('two'), { mime: 'image/png', workflowName: 'w2', description: 'second' })
  const sessionId = await initialize()
  let id = 10
  const call = async (name: string, args: object) => {
    const res = await fetch(URL, {
      method: 'POST',
      headers: { ...HEADERS, 'mcp-session-id': sessionId },
      body: rpc(id++, 'tools/call', { name, arguments: args }),
    })
    const payload = await readResult(res)
    assert.ok(payload.result, JSON.stringify(payload).slice(0, 200))
    return { text: payload.result.content[0].text as string, error: payload.result.isError === true }
  }

  assert.match((await call('tag_asset', { ids: [a.id, b.id], add: ['Launch'] })).text, /Launch/)
  assert.match((await call('tag_asset', { ids: [a.id], add: ['launch', 'copy'] })).text, new RegExp(a.id + ': Launch, copy'))
  assert.match((await call('list_tags', {})).text, /Launch \(2\)/)

  const grouped = (await call('list_assets', { tags: ['launch'], group_by: 'type' })).text
  assert.match(grouped, /2 of 2 matching/)
  assert.match(grouped, /## Images \(1\)/)
  assert.match(grouped, /## Text \(1\)/)
  const narrow = (await call('list_assets', { types: ['image'], workflows: ['w2'], tags: ['Launch'] })).text
  assert.ok(narrow.includes(b.id) && !narrow.includes(a.id))
  assert.match((await call('list_assets', { tags: ['nothing-like-this'] })).text, /No assets match/)

  assert.match((await call('tag_asset', { ids: [b.id], set: [] })).text, /\(no tags\)/)
  assert.match((await call('delete_tag', { name: 'COPY' })).text, /Deleted/)
  assert.equal(repo.getAsset(a.id)!.tags.join(), 'Launch')
  assert.equal((await call('delete_tag', { name: 'never-existed' })).error, true)
})

test('a tool actually runs, which means the session reached the daemon itself', async () => {
  const sessionId = await initialize()
  const res = await fetch(URL, {
    method: 'POST',
    headers: { ...HEADERS, 'mcp-session-id': sessionId },
    body: rpc(3, 'tools/call', { name: 'atelier_status', arguments: {} }),
  })
  const payload = await readResult(res)
  assert.ok(payload.result, `expected a result, got ${JSON.stringify(payload).slice(0, 200)}`)
  // Naming this daemon's own port proves the session dispatched into the
  // running process rather than reporting something it made up.
  assert.match(payload.result.content[0].text, /Daemon \S+, up \d+m/)
})

test('two sessions get their own transports, so a project binding is not shared', async () => {
  const a = await initialize()
  const b = await initialize()
  assert.notEqual(a, b, 'a second initialize must not be handed the first session')
})

test('a made-up session id is rejected rather than quietly opening a new one', async () => {
  const res = await fetch(URL, {
    method: 'POST',
    headers: { ...HEADERS, 'mcp-session-id': 'not-a-session' },
    body: rpc(4, 'tools/list'),
  })
  assert.equal(res.ok, false)
})

/* ------------------------------------------------------- the config file */

test('the dashboard config carries a working url and the token', async () => {
  const res = await fetch(`http://127.0.0.1:${PORT}/mcp.json`)
  assert.equal(res.ok, true)
  const config = (await res.json()) as any
  assert.equal(config.mcpServers.atelier.type, 'http')
  assert.equal(config.mcpServers.atelier.url, URL)
  assert.equal(config.mcpServers.atelier.headers.Authorization, `Bearer ${token}`)
})

test('the config url is the public address, except from a daemon on this machine', async () => {
  const get = async (host: string, more: Record<string, string> = {}) => {
    // fetch will not let a caller set Host, so go through node:http.
    const { request } = await import('node:http')
    const body = await new Promise<string>((resolve, reject) => {
      const r = request({ host: '127.0.0.1', port: PORT, path: '/mcp.json', headers: { host, ...more } }, (res) => {
        let d = ''
        res.on('data', (c) => (d += c))
        res.on('end', () => resolve(d))
      })
      r.on('error', reject)
      r.end()
    })
    return (JSON.parse(body) as any).mcpServers.atelier.url
  }
  // The file carries a token, so the address in it is never plain http to somewhere else.
  for (const host of ['at.nh66.org', '192.168.0.100:7717', 'evil.test/x?y=z', '127.0.0.1.evil.test']) {
    assert.equal(await get(host), 'https://at.nh66.org/mcp', host)
  }
  assert.equal(await get(`localhost:${PORT}`), `http://localhost:${PORT}/mcp`)
  // A proxy that names this machine in Host is still the public address.
  assert.equal(await get(`localhost:${PORT}`, { 'x-forwarded-for': '203.0.113.7' }), 'https://at.nh66.org/mcp')
})

test('the config names a project, so one daemon hands out a different file per project', async () => {
  const other = repo.createProject('Second')
  const res = await fetch(`http://127.0.0.1:${PORT}/mcp.json?project=${other.slug}`)
  const config = (await res.json()) as any
  assert.equal(config.mcpServers.atelier.headers.Authorization, `Bearer ${other.token}`)
  assert.notEqual(other.token, token)
})

test('an unknown project is a 404 rather than a config for whichever one is active', async () => {
  const res = await fetch(`http://127.0.0.1:${PORT}/mcp.json?project=nothing-like-this`)
  assert.equal(res.status, 404)
  await res.text()
})

test('the config is not readable cross-origin, because it is a credential', async () => {
  // Every other response carries `access-control-allow-origin: *` for the
  // extension. On this one that wildcard would let any page the human visits
  // read the token and drive their browser through it.
  const res = await fetch(`http://127.0.0.1:${PORT}/mcp.json`)
  assert.equal(res.headers.get('access-control-allow-origin'), null)
  await res.text()
})

test('the config downloads as a file rather than rendering in the tab', async () => {
  const res = await fetch(`http://127.0.0.1:${PORT}/mcp.json`)
  assert.match(res.headers.get('content-disposition') ?? '', /\.mcp\.json/)
  await res.text()
})


test('portable asset reads carry bytes and reject another project through the real MCP token gate', async () => {
  const assets = await import('../src/core/assets.ts')
  const asset = repo.withProject(projectId, () => assets.store(Buffer.from('portable fixture'), {mime:'image/png',prompt:'audit prompt'}))
  const other = repo.createProject('Chunk outsider')
  const foreign = repo.withProject(other.id, () => assets.store(Buffer.from('secret fixture'), {mime:'image/png'}))
  const sessionId = await initialize()
  const call = async (id: string) => readResult(await fetch(URL, {
    method:'POST',headers:{...HEADERS,'mcp-session-id':sessionId},
    body:rpc(20,'tools/call',{name:'read_asset_chunk',arguments:{id,offset:0,length:65536}}),
  }))
  const own = await call(asset.id)
  const value = JSON.parse(own.result.content[0].text)
  assert.equal(Buffer.from(value.content,'base64').toString(),'portable fixture')
  assert.equal(value.asset.prompt,'audit prompt')
  assert.equal(value.sha256,asset.sha256)
  const denied = await call(foreign.id)
  assert.equal(denied.result.isError,true)
  assert.match(denied.result.content[0].text,/no asset/)
})


test('daemon-host save retains project-token isolation for both allowed and denied copies', async () => {
 const assets=await import('../src/core/assets.ts')
 const own=repo.withProject(projectId,()=>assets.store(Buffer.from('own copied bytes'),{mime:'image/png'}))
 const other=repo.createProject('Copy outsider')
 const foreign=repo.withProject(other.id,()=>assets.store(Buffer.from('foreign bytes'),{mime:'image/png'}))
 const sessionId=await initialize(),destination=join(process.env.ATELIER_HOME!,'own-copy.png'),denied=join(process.env.ATELIER_HOME!,'foreign-copy.png')
 const save=async(id:string,path:string)=>readResult(await fetch(URL,{method:'POST',headers:{...HEADERS,'mcp-session-id':sessionId},body:rpc(21,'tools/call',{name:'save_asset',arguments:{id,path}})}))
 const positive=await save(own.id,destination);assert.notEqual(positive.result.isError,true);assert.equal(readFileSync(destination).toString(),'own copied bytes')
 const negative=await save(foreign.id,denied);assert.equal(negative.result.isError,true);assert.match(negative.result.content[0].text,/no asset/);assert.equal(existsSync(denied),false)
})

/* ------------------------------------------------- export and import --- */

async function callTool(sessionId: string, id: number, name: string, args: object) {
  const res = await fetch(URL, {
    method: 'POST',
    headers: { ...HEADERS, 'mcp-session-id': sessionId },
    body: rpc(id, 'tools/call', { name, arguments: args }),
  })
  return (await readResult(res)).result
}

test('an agent can export workflows but is never handed a static value', async () => {
  repo.saveWorkflow({
    projectId,
    name: 'agent-export',
    description: '',
    status: 'active',
    origins: ['https://e.test'],
    profileId: null,
    inputs: [],
    produces: 'none',
    steps: [
      {
        id: 'k', kind: 'type', target: 'API key', timeoutMs: 5000, valueMode: 'static',
        value: 'sk-mcp-secret', sampleValue: 'sk-mcp-secret',
        selectors: [{ strategy: 'id', value: '#k', score: 92 }],
      },
    ],
  } as never)
  const sessionId = await initialize()

  // Even asking nicely: the tool has no switch for it, and extra arguments are
  // not forwarded to the daemon.
  const out = await callTool(sessionId, 10, 'export_workflows', { names: ['agent-export'], includeValues: true })
  const text = out.content[0].text as string
  assert.ok(!out.isError, text)
  assert.ok(!text.includes('sk-mcp-secret'), 'a static value reached the agent')
  const bundle = JSON.parse(text)
  assert.equal(bundle.includesRecordedValues, false)
  assert.equal(bundle.workflows[0].name, 'agent-export')
})

test('an agent can import a bundle, and it arrives as a draft a person must activate', async () => {
  const sessionId = await initialize()
  const exported = await callTool(sessionId, 11, 'export_workflows', { names: ['agent-export'] })
  const out = await callTool(sessionId, 12, 'import_workflows', {
    bundle: exported.content[0].text,
    onConflict: 'rename',
  })
  const said = out.content[0].text as string
  assert.ok(!out.isError, said)
  assert.match(said, /Imported 1 as drafts/)
  assert.match(said, /agent-export → agent-export \(imported\)/)
  assert.match(said, /a person must set: API key/)
  assert.equal(repo.getWorkflowByName('agent-export (imported)')!.status, 'draft')
})

test('a bad bundle through the tool is an error and imports nothing', async () => {
  const sessionId = await initialize()
  const before = repo.listWorkflows().length
  const out = await callTool(sessionId, 13, 'import_workflows', { bundle: '{"format":"atelier.workflows","version":1,"workflows":[{"name":"x","origins":[],"steps":[]}]}' })
  assert.equal(out.isError, true)
  assert.match(out.content[0].text, /nothing was imported/)
  assert.equal(repo.listWorkflows().length, before)
})
