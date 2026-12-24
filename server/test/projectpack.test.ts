/**
 * A project as a file: out, and back in.
 *
 * Held here: the file is a real zip an outside tool can read; what comes back is
 * what went out (bytes by hash, dates, tags nothing wears, runs on the right
 * workflows); what must not travel does not (the token, typed text unless asked,
 * what was typed into a run); and a bad file, however it is bad, makes nothing.
 */
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.ATELIER_HOME = mkdtempSync(join(tmpdir(), 'atelier-pack-'))
const PORT = 7805

const repo = await import('../src/db/repo.ts')
const { open } = await import('../src/db/index.ts')
const assets = await import('../src/core/assets.ts')
const pack = await import('../src/core/projectpack.ts')
const { readZip } = await import('../src/core/zipread.ts')
const { zip } = await import('../src/http/extension.ts')
const { startDaemon } = await import('../src/daemon.ts')

let stop: () => void
before(async () => {
  stop = (await startDaemon(PORT)).close
})
after(() => stop?.())

const API_KEY = 'sk-live-do-not-leak'
const sel = (value: string) => [{ strategy: 'id' as const, value, score: 92 }]
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex')
const DAY = 86_400_000

const source = repo.createProject('Source project', 'for the tests')

function workflow(name: string, projectId: string) {
  return repo.saveWorkflow({
    projectId, name, description: 'Does a thing.', status: 'active', origins: ['https://app.example.test'],
    profileId: null, inputs: [{ name: 'prompt', description: 'What', required: true }], produces: 'text', stepDelayMs: 1000,
    steps: [
      { id: 'a', kind: 'navigate', selectors: [], value: 'https://app.example.test/', timeoutMs: 5000 },
      { id: 'b', kind: 'type', selectors: sel('#key'), target: 'Key', timeoutMs: 5000, value: API_KEY, valueMode: 'static', sampleValue: API_KEY },
      { id: 'c', kind: 'type', selectors: sel('#p'), target: 'Prompt', timeoutMs: 5000, value: '{{prompt}}', valueMode: 'dynamic', inputName: 'prompt', sampleValue: 'a kite' },
      { id: 'd', kind: 'click', selectors: sel('#go'), target: 'Go', timeoutMs: 5000 },
    ],
  })
}

const wfA = workflow('Alpha flow', source.id)
const wfB = workflow('Beta flow', source.id)
repo.recordStepMatch(wfA.id, 'd', 'aria', 61)

const png = Buffer.from('89504e470d0a1a0a0000000d49484452' + '00000010000000080806000000', 'hex')
const blobs = [Buffer.concat([png, Buffer.from('one')]), Buffer.from('plain words'), Buffer.concat([png, Buffer.from('two')])]
const made = [
  assets.store(blobs[0]!, { mime: 'image/png', workflowName: 'Alpha flow', prompt: 'a red kite', description: 'Red kite' }),
  assets.store(blobs[1]!, { mime: 'text/plain', workflowName: null, description: 'Notes' }),
  assets.store(blobs[2]!, { mime: 'image/png', workflowName: 'Beta flow', description: 'Blue boat' }),
]
const when = [new Date(Date.now() - 40 * DAY).toISOString(), new Date(Date.now() - 3 * DAY).toISOString(), new Date(Date.now() - 1 * DAY).toISOString()]
made.forEach((a, i) => {
  open().prepare(`UPDATE asset SET project_id = ?, created_at = ? WHERE id = ?`).run(source.id, when[i], a.id)
})
repo.tagAssets([made[0]!.id, made[2]!.id], { add: ['hero', 'Launch'] }, source.id)
repo.tagAssets([made[1]!.id], { add: ['notes'] }, source.id)
repo.getOrCreateTags(['nobody wears me'], source.id)

// Runs: three finished, one still going. Typed values live in `inputs`.
const job = (wf: string, status: string, at: number, isTest = 0) => {
  const id = `job-${wf}-${at}`
  open().prepare(
    `INSERT INTO job (id, project_id, workflow_id, inputs, status, step_index, step_count, is_test, created_at, updated_at)
     VALUES (?, ?, ?, '{"prompt":"SECRET-PROMPT"}', ?, 2, 4, ?, ?, ?)`,
  ).run(id, source.id, wf, status, isTest, new Date(Date.now() - at * DAY).toISOString(), new Date(Date.now() - at * DAY + 1000).toISOString())
  return id
}
const runDone = job(wfA.id, 'done', 5)
job(wfA.id, 'failed', 4)
job(wfB.id, 'done', 2, 1)
job(wfB.id, 'running', 0)
open().prepare(`UPDATE asset SET job_id = ? WHERE id = ?`).run(runDone, made[0]!.id)

const ALL = { workflows: true, assets: true, stats: true, values: false }
const out = (o = ALL) => pack.exportProject(source.id, o, { version: 'test' })

const active = repo.activeProject().id

/* ------------------------------------------------------------- the file */

test('the file is a zip an outside reader accepts, with a tree and a manifest', () => {
  const { body, manifest, filename } = out()
  assert.match(filename, /^atelier-source-project-\d{4}-\d\d-\d\d\.zip$/)
  const dir = mkdtempSync(join(tmpdir(), 'atelier-zipcheck-'))
  const file = join(dir, 'p.zip')
  writeFileSync(file, body)
  const verdict = execFileSync('python3', ['-I', '-m', 'zipfile', '-t', file], { encoding: 'utf-8' })
  assert.match(verdict, /Done testing/)
  const listing = execFileSync('python3', ['-I', '-m', 'zipfile', '-l', file], { encoding: 'utf-8' })
  for (const part of ['manifest.json', 'workflows/alpha-flow.json', 'workflows/beta-flow.json', 'assets/assets.json',
    'assets/images/', 'assets/text/', 'stats/runs.json', 'stats/step-health.json', 'stats/summary.json']) {
    assert.ok(listing.includes(part), `expected ${part} in\n${listing}`)
  }
  assert.deepEqual(manifest.counts, { workflows: 2, assets: 3, tags: 4, runs: 3 })
  assert.equal(manifest.format, 'atelier.project')
})

test('what must not travel does not: token, profile, typed text, run inputs', () => {
  const { body } = out()
  const everything = [...readZip(body).values()].map((b) => b.toString('latin1')).join('\n')
  assert.ok(!everything.includes(source.token), 'the project token is in the file')
  assert.ok(!everything.includes(API_KEY), 'typed text is in a file made without it')
  assert.ok(!everything.includes('SECRET-PROMPT'), 'what a run was given is in the file')
  assert.equal(JSON.parse(readZip(body).get('manifest.json')!.toString()).includesRecordedValues, false)

  const withValues = out({ ...ALL, values: true })
  const text = [...readZip(withValues.body).values()].map((b) => b.toString('latin1')).join('\n')
  assert.ok(text.includes(API_KEY), 'asked for typed text, did not get it')
  assert.equal(withValues.manifest.includesRecordedValues, true)
  assert.ok(!text.includes(source.token))
})

test('the ones still running are not exported, and a file needs something in it', () => {
  assert.equal(out().manifest.counts.runs, 3)
  assert.throws(() => out({ workflows: false, assets: false, stats: false, values: false }), /choose something/)
})

/* ------------------------------------------------------------ the round trip */

test('imported, it is a new project with everything where it was', () => {
  const projectsBefore = repo.listProjects().length
  const r = pack.importPack(out().body, { workflows: true, assets: true, stats: true })

  assert.equal(repo.activeProject().id, active, 'the project on screen must not move')
  assert.equal(repo.listProjects().length, projectsBefore + 1)
  assert.equal(r.project.name, 'Source project (imported)')
  assert.equal(r.project.note, 'for the tests')
  assert.notEqual(r.project.token, source.token)
  assert.deepEqual(r.imported, { workflows: 2, assets: 3, tags: 4, runs: 3 })

  const id = r.project.id
  const wfs = repo.listWorkflows(undefined, id)
  assert.deepEqual(wfs.map((w) => w.name).sort(), ['Alpha flow', 'Beta flow'])
  assert.ok(wfs.every((w) => w.status === 'draft' && w.profileId === null), 'imported workflows arrive as drafts')
  assert.deepEqual(r.needValues.map((n) => n.workflow).sort(), ['Alpha flow', 'Beta flow'])

  const got = repo.listAssets(100, undefined, id)
  assert.equal(got.length, 3)
  for (const a of got) {
    const original = made.find((m) => m.sha256 === a.sha256)!
    assert.equal(sha(assets.read(a)), original.sha256, 'bytes differ')
    assert.equal(a.description, original.description)
    assert.equal(a.createdAt, when[made.indexOf(original)], 'the date was not kept')
    assert.deepEqual(a.tags, repo.getAsset(original.id)!.tags)
  }
  assert.deepEqual(repo.listTags(id).map((t) => t.name).sort(), ['Launch', 'hero', 'nobody wears me', 'notes'])

  const alpha = wfs.find((w) => w.name === 'Alpha flow')!
  const jobs = repo.listJobs(undefined, 100, id)
  assert.equal(jobs.length, 3)
  assert.deepEqual(jobs.filter((j) => j.workflowName === 'Alpha flow').map((j) => j.status).sort(), ['done', 'failed'])
  assert.ok(jobs.every((j) => JSON.stringify(j.inputs) === '{}'), 'run inputs came across')
  assert.equal(jobs.filter((j) => j.isTest).length, 1)
  assert.deepEqual(repo.stepMatches(alpha.id).map((m) => [m.stepId, m.strategy, m.score]), [['d', 'aria', 61]])
  const kite = got.find((a) => a.description === 'Red kite')!
  assert.equal(repo.getJob(kite.jobId!)!.workflowName, 'Alpha flow', 'an asset follows its run')

  // Nothing leaked into the project it came from.
  assert.equal(repo.listAssets(100, undefined, source.id).length, 3)
})

test('each part comes across alone, and run history needs the workflows it belongs to', () => {
  const body = out().body
  const only = (o: object) => pack.importPack(body, { workflows: false, assets: false, stats: false, ...o })

  const a = only({ assets: true })
  assert.deepEqual(a.imported, { workflows: 0, assets: 3, tags: 4, runs: 0 })
  assert.ok(repo.listAssets(100, undefined, a.project.id).every((x) => x.jobId === null))

  const w = only({ workflows: true })
  assert.deepEqual(w.imported, { workflows: 2, assets: 0, tags: 0, runs: 0 })

  assert.throws(() => only({ stats: true }), /belongs to workflows/)
  const s = only({ assets: true, stats: true })
  assert.equal(s.imported.runs, 0, 'runs need workflows')
  assert.match(s.notes.join(' '), /Run history was left out/)

  const ws = only({ workflows: true, stats: true })
  assert.equal(ws.imported.runs, 3)
  assert.throws(() => only({}), /nothing selected/)
})

test('a name already taken gets a suffix, and a name asked for is used', () => {
  const body = out().body
  const named = pack.importPack(body, { workflows: true, assets: false, stats: false, name: 'Fresh name' })
  assert.equal(named.project.name, 'Fresh name')
  const again = pack.importPack(body, { workflows: true, assets: false, stats: false, name: 'Fresh name' })
  assert.equal(again.project.name, 'Fresh name (imported)')
})

test('inspect says what is inside and writes nothing', () => {
  const before = repo.listProjects().length
  const info = pack.inspectPack(out().body)
  assert.equal(info.project.name, 'Source project')
  assert.deepEqual(info.counts, { workflows: 2, assets: 3, tags: 4, runs: 3 })
  assert.equal(info.includesRecordedValues, false)
  assert.equal(info.assetBytes, blobs.reduce((n, b) => n + b.length, 0))
  assert.equal(repo.listProjects().length, before)
})

/* ---------------------------------------------------------------- bad files */

function rezip(mutate: (files: Map<string, Buffer>) => void): Buffer {
  const files = readZip(out().body)
  mutate(files)
  return zip([...files].map(([name, data]) => ({ name, data, mtime: new Date() })))
}
const refused = (body: Buffer, pattern: RegExp) => {
  const before = [repo.listProjects().length, repo.listAssets(10000, undefined, active).length]
  assert.throws(() => pack.importPack(body, { workflows: true, assets: true, stats: true }), pattern)
  assert.deepEqual([repo.listProjects().length, repo.listAssets(10000, undefined, active).length], before, 'a refused file left something behind')
}

test('a file that is not one of ours makes nothing', () => {
  refused(Buffer.from('definitely not a zip file'), /not a zip/)
  refused(zip([{ name: 'hello.txt', data: Buffer.from('x'), mtime: new Date() }]), /no manifest/)
  refused(rezip((f) => f.set('manifest.json', Buffer.from('{"format":"something.else"}'))), /not an Atelier project/)
  refused(rezip((f) => f.set('manifest.json', Buffer.from('{ nope'))), /not valid JSON/)
  refused(rezip((f) => {
    const m = JSON.parse(f.get('manifest.json')!.toString())
    m.version = 99
    f.set('manifest.json', Buffer.from(JSON.stringify(m)))
  }), /upgrade/)
})

test('a file that was edited or damaged makes nothing', () => {
  refused(rezip((f) => {
    const name = [...f.keys()].find((k) => k.startsWith('assets/images/'))!
    f.set(name, Buffer.from('swapped'))
  }), /does not match the manifest/)
  refused(rezip((f) => f.delete('stats/runs.json')), /missing from the zip/)
  refused(rezip((f) => {
    const name = [...f.keys()].find((k) => k.startsWith('workflows/'))!
    const text = f.get(name)!.toString().replace('"steps"', '"stepz"')
    f.set(name, Buffer.from(text))
    const m = JSON.parse(f.get('manifest.json')!.toString())
    m.files.find((x: any) => x.path === name).sha256 = sha(Buffer.from(text))
    f.set('manifest.json', Buffer.from(JSON.stringify(m)))
  }), /no steps/)
})

test('a name that climbs out of the folder is refused, not written anywhere', () => {
  const evil = zip([
    { name: 'manifest.json', data: Buffer.from('{}'), mtime: new Date() },
    { name: '../../outside.txt', data: Buffer.from('x'), mtime: new Date() },
  ])
  refused(evil, /unsafe name/)
  assert.equal(existsSync(join(process.env.ATELIER_HOME!, '..', 'outside.txt')), false)
})

test('a failure part way through leaves no project behind', () => {
  const before = repo.listProjects().length
  const original = repo.createAsset
  // Only the asset step can be made to fail from outside; the workflows and
  // runs before it have already been written inside the transaction by then.
  const body = out().body
  const db = open()
  db.exec(`CREATE TRIGGER fail_asset BEFORE INSERT ON asset WHEN NEW.description = 'Blue boat' BEGIN SELECT RAISE(ABORT, 'forced'); END`)
  try {
    assert.throws(() => pack.importPack(body, { workflows: true, assets: true, stats: true, name: 'Doomed' }), /forced/)
  } finally {
    db.exec(`DROP TRIGGER fail_asset`)
  }
  assert.equal(repo.listProjects().length, before)
  assert.equal((repo.listProjects().find((p) => p.slug === 'doomed') ?? null), null)
  assert.equal(typeof original, 'function')
  assert.equal(repo.listJobs(undefined, 1000, active).length, 0)
})

/* ---------------------------------------------------------------- over HTTP */

const base = `http://127.0.0.1:${PORT}`
const q = (o: Record<string, string>) => new URLSearchParams(o).toString()

test('the download carries no CORS header, so a page in the browser cannot read it', async () => {
  const res = await fetch(`${base}/project.zip?${q({ project: source.slug, workflows: '1', assets: '1', stats: '1' })}`)
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('access-control-allow-origin'), null)
  assert.match(res.headers.get('content-disposition') ?? '', /atelier-source-project-.*\.zip/)
  const files = readZip(Buffer.from(await res.arrayBuffer()))
  assert.ok(files.has('manifest.json'))
  assert.equal((await fetch(`${base}/project.zip?project=nope&workflows=1`)).status, 404)
  assert.equal((await fetch(`${base}/project.zip?project=${source.slug}`)).status, 400, 'nothing chosen')
})

test('an import needs the dashboard header, inspects without writing, and then imports', async () => {
  const body = out().body
  const send = (mode: string, extra: Record<string, string> = {}, headers: Record<string, string> = { 'x-atelier-ui': '1' }) =>
    fetch(`${base}/project-import?${q({ mode, ...extra })}`, { method: 'POST', body, headers })

  assert.equal((await send('inspect', {}, {})).status, 403, 'no header, no import')
  const before = repo.listProjects().length

  const seen = await (await send('inspect')).json() as any
  assert.equal(seen.pack.counts.assets, 3)
  assert.ok(seen.pack.suggestedName)
  assert.equal(repo.listProjects().length, before)

  const done = await send('import', { assets: '1', workflows: '0', stats: '0', name: 'Over http' })
  assert.equal(done.status, 200)
  const r = await done.json() as any
  assert.equal(r.project.name, 'Over http')
  assert.equal(r.imported.assets, 3)
  assert.equal(repo.listProjects().length, before + 1)

  const bad = await fetch(`${base}/project-import?mode=import`, { method: 'POST', body: Buffer.from('nope'), headers: { 'x-atelier-ui': '1' } })
  assert.equal(bad.status, 400)
  assert.match(((await bad.json()) as any).error, /not a zip/)
})

test('an active-content file is sandboxed when opened from the dashboard origin', async () => {
  const html = assets.store(Buffer.from('<script>1</script>'), { mime: 'text/html', description: 'x' })
  const res = await fetch(`${base}/asset/${html.id}`)
  assert.equal(res.headers.get('content-security-policy'), 'sandbox')
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff')
  const img = await fetch(`${base}/asset/${made[0]!.id}`)
  assert.equal(img.headers.get('content-security-policy'), null)
})
