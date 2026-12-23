import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
// @ts-ignore the extension is plain JS with no declarations
import { BACKEND, SOCKET_URL, accessToken, callDaemon, dropSession, getSession, isSignedOut, saveSession, unreachable } from '../../extension/src/backend.js'

const EXT = fileURLToPath(new URL('../../extension', import.meta.url))
let kept: Record<string, unknown> = {}
beforeEach(() => {
  kept = {}
  ;(globalThis as any).chrome = { storage: { local: {
    get: async (keys: string[]) => Object.fromEntries(keys.filter((k) => k in kept).map((k) => [k, kept[k]])),
    set: async (more: object) => { Object.assign(kept, more) },
    remove: async (keys: string[]) => { for (const k of keys) delete kept[k] },
  } } }
})

test('the address is one https origin, and the manifest may reach exactly that', () => {
  assert.equal(BACKEND, 'https://at.nh66.org')
  assert.equal(SOCKET_URL, 'wss://at.nh66.org/ws')
  const manifest = JSON.parse(readFileSync(join(EXT, 'manifest.json'), 'utf-8'))
  assert.deepEqual(manifest.host_permissions, [`${BACKEND}/*`])
  assert.equal(manifest.options_ui, undefined, 'there is nothing to set')
})

/** The daemon, answering each path as told and remembering what it was asked. */
let asked: Array<{ path: string; token?: string }> = []
function daemon(answer: (path: string, token: string | undefined, body: any) => [number, unknown] | Promise<[number, unknown]>) {
  asked = []
  globalThis.fetch = (async (url: string, init: any) => {
    const path = url.slice(BACKEND.length)
    const token = init.headers['x-atelier-session']
    asked.push({ path, ...(token ? { token } : {}) })
    const [status, body] = await answer(path, token, init.body ? JSON.parse(init.body) : {})
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })
  }) as any
}
const signedIn = (over = {}) => { kept = { session: 'refresh-1', sessionFrom: BACKEND, access: 'old', accessUntil: Date.now() + 60_000, ...over } }
const NO: [number, unknown] = [401, { ok: false, signIn: true, error: 'sign in first' }]

test('an expired access token is replaced and the request asked again, and nobody is signed out', async () => {
  signedIn()
  daemon((path, token, body) => path === '/api/auth.refresh'
    ? (assert.equal(body.refresh, 'refresh-1'), [200, { ok: true, result: { token: 'new', expiresIn: 3600 } }])
    : token === 'new' ? [200, { ok: true, result: 1 }] : NO)
  const all = await Promise.all([callDaemon('/api/a'), callDaemon('/api/b'), callDaemon('/api/c')])
  assert.deepEqual(all.map((r: any) => r.status), [200, 200, 200])
  assert.equal(asked.filter((a) => a.path === '/api/auth.refresh').length, 1, 'three refusals, one renewal')
  assert.equal(await getSession(), 'refresh-1')
  // One known to be over is replaced before it is sent.
  signedIn({ accessUntil: Date.now() - 1 })
  asked = []
  assert.equal((await callDaemon('/api/a')).status, 200)
  assert.deepEqual(asked.map((a) => a.path), ['/api/auth.refresh', '/api/a'])
})

test('a refused refresh token signs out, and then nothing is asked until signing in', async () => {
  signedIn({ accessUntil: 0 })
  daemon((path) => path === '/api/auth.refresh' ? [401, { ok: false, signIn: true, ended: true, error: 'over' }] : NO)
  await assert.rejects(callDaemon('/api/a'), (e: any) => e.signIn === true)
  assert.equal(await getSession(), '')
  assert.equal(await isSignedOut(), true)
  asked = []
  for (const path of ['/api/a', '/api/auth.status', '/upload']) await assert.rejects(callDaemon(path), (e: any) => e.signIn === true)
  await assert.rejects(accessToken())
  assert.deepEqual(asked, [])
  await saveSession({ refresh: 'refresh-2', token: 't', expiresIn: 3600 })
  daemon(() => [200, { ok: true }])
  assert.equal((await callDaemon('/api/a')).status, 200)
})

test('a server that is down, restarting or behind a refusing proxy signs nobody out', async () => {
  const bad: Array<() => [number, unknown]> = [() => [502, '<html>bad gateway'], () => [500, { ok: false }], () => [401, '<html>proxy says no'], () => NO, () => { throw new TypeError('Failed to fetch') }]
  for (const answer of bad) {
    signedIn({ accessUntil: 0 })
    daemon(answer)
    await assert.rejects(callDaemon('/api/a'), (e: any) => !e.signIn)
    assert.equal(await getSession(), 'refresh-1')
    assert.equal(await isSignedOut(), false)
  }
})

test('a late refusal does not undo a sign-in that has just happened', async () => {
  signedIn({ accessUntil: 0 })
  daemon(async (path) => {
    if (path !== '/api/auth.refresh') return [200, { ok: true }]
    await saveSession({ refresh: 'refresh-2', token: 'fresh', expiresIn: 3600 })
    return [401, { ok: false, ended: true }]
  })
  assert.equal((await callDaemon('/api/a')).status, 200)
  assert.equal(await getSession(), 'refresh-2')
  assert.equal(asked.at(-1)!.token, 'fresh')
})

test('no file asks the daemon anything except through the shared handler', () => {
  for (const f of readdirSync(join(EXT, 'src'), { recursive: true }) as string[]) {
    if (!/\.js$/.test(f) || f === 'backend.js') continue
    assert.ok(!/fetch\([^)]*BACKEND/.test(readFileSync(join(EXT, 'src', f), 'utf-8')), `${f} has a request of its own`)
  }
  const page = readFileSync(fileURLToPath(new URL('../src/http/dashboard.ts', import.meta.url)), 'utf-8')
  assert.equal(page.match(/[^a-zA-Z]fetch\(/g)?.length, 1, 'the dashboard asks through request()')
})

test('no file of the extension names another address for it', () => {
  for (const f of readdirSync(join(EXT, 'src'), { recursive: true }) as string[]) {
    if (!/\.(js|html)$/.test(f) || f === 'backend.js') continue
    const text = readFileSync(join(EXT, 'src', f), 'utf-8')
    assert.ok(!/127\.0\.0\.1|:7717|at\.nh66\.org/.test(text), `${f} has an address of its own`)
  }
})

test('a session is only ever used with the address that issued it', async () => {
  kept = { session: 'from-another-daemon' }
  assert.equal(await getSession(), '', 'one kept by an older version is not sent here')
  await saveSession({ refresh: 'mine', token: 't', expiresIn: 3600 })
  assert.equal(await getSession(), 'mine')
  await dropSession()
  assert.deepEqual(kept, { signedOut: BACKEND })
})

test('no answer is explained in words', () => {
  assert.match(unreachable(new TypeError('Failed to fetch')), /could not be reached/)
  assert.match(unreachable(Object.assign(new Error(), { name: 'TimeoutError' })), /did not answer in time/)
  assert.match(unreachable(new SyntaxError('Unexpected token <')), /restarting/)
})
