/**
 * Exporting and importing workflows.
 *
 * What is being held here is three guards, not a feature: a file never carries
 * the text typed while recording unless a person asked, nothing arrives active,
 * and a bad file imports nothing. Plus the property that makes the feature
 * worth having — what goes out comes back doing the same thing.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.ATELIER_HOME = mkdtempSync(join(tmpdir(), 'atelier-portable-'))

const repo = await import('../src/db/repo.ts')
const portable = await import('../src/core/portable.ts')
const { routes } = await import('../src/http/api.ts')

const API_KEY = 'sk-live-do-not-leak'
const sel = (value: string) => [{ strategy: 'id' as const, value, score: 92 }]

const saveSample = (name = 'Make a thing', projectId = '') =>
  repo.saveWorkflow({
    projectId,
    name,
    description: 'Fills the form and grabs the result.',
    status: 'active',
    origins: ['https://app.example.test'],
    profileId: null,
    inputs: [{ name: 'prompt', description: 'What to make', required: true }],
    produces: 'text',
    stepDelayMs: 1500,
    steps: [
      { id: 'a', kind: 'navigate', selectors: [], value: 'https://app.example.test/new', timeoutMs: 5000 },
      {
        id: 'b', kind: 'type', selectors: sel('#key'), target: 'API key', timeoutMs: 5000,
        value: API_KEY, valueMode: 'static', sampleValue: API_KEY,
      },
      {
        id: 'c', kind: 'type', selectors: sel('#prompt'), target: 'Prompt', timeoutMs: 5000,
        value: '{{prompt}}', valueMode: 'dynamic', inputName: 'prompt', sampleValue: 'a red kite',
      },
      {
        id: 'd', kind: 'click', selectors: sel('#go'), target: 'Go', timeoutMs: 5000,
        waitAfter: { kind: 'visible', selectors: sel('#result') },
      },
      {
        id: 'e', kind: 'capture', selectors: sel('#result'), target: 'Result', timeoutMs: 5000,
        capture: { as: 'text', from: 'text' },
      },
    ],
  })

const bundleOf = (w: unknown, extra: Record<string, unknown> = {}) => ({
  format: portable.FORMAT,
  version: portable.FORMAT_VERSION,
  exportedAt: '2026-12-07T00:00:00.000Z',
  includesRecordedValues: false,
  workflows: [w],
  ...extra,
})

const minimal = () => ({
  name: 'Tiny',
  origins: ['https://x.test'],
  steps: [{ id: 's1', kind: 'click', selectors: sel('#a'), timeoutMs: 1000 }],
})

/* ----------------------------------------------------------------- export */

test('an export leaves the install behind: no ids, project, profile, status or times', () => {
  const w = saveSample()
  const b = portable.exportBundle([w], { includeValues: false, now: 'T' })
  const out = b.workflows[0] as unknown as Record<string, unknown>
  for (const local of ['id', 'projectId', 'profileId', 'status', 'createdAt', 'updatedAt']) {
    assert.ok(!(local in out), `${local} must not travel`)
  }
  assert.equal(b.format, portable.FORMAT)
  assert.equal(b.includesRecordedValues, false)
})

test('without values, no typed text is in the file — a static value is never in a bundle by default', () => {
  const w = saveSample('No leak')
  const b = portable.exportBundle([w], { includeValues: false, now: 'T' })
  const json = JSON.stringify(b)
  assert.ok(!json.includes(API_KEY), 'the static value leaked')
  assert.ok(!json.includes('a red kite'), 'a dynamic sample leaked')
  const steps = b.workflows[0]!.steps
  assert.equal(steps[1]!.value, undefined)
  assert.equal(steps[1]!.valueMode, 'static', 'it is still known to be static')
  assert.equal(steps[2]!.value, '{{prompt}}', 'a placeholder is the signature, not typed text')
  assert.equal(steps[0]!.value, 'https://app.example.test/new', 'a navigate URL is not typed text')
})

test('with values, the file says so and carries them', () => {
  const w = saveSample('With values')
  const b = portable.exportBundle([w], { includeValues: true, now: 'T' })
  assert.equal(b.includesRecordedValues, true)
  assert.equal(b.workflows[0]!.steps[1]!.value, API_KEY)
})

test('exporting does not touch the saved workflow', () => {
  const w = saveSample('Untouched')
  portable.exportBundle([w], { includeValues: false, now: 'T' })
  assert.equal(repo.getWorkflow(w.id)!.steps[1]!.value, API_KEY)
})

/* ------------------------------------------------------------------ parse */

test('a file that is not a bundle is refused', () => {
  assert.throws(() => portable.parseBundle({ workflows: [] }), /not an Atelier workflow bundle/)
  assert.throws(() => portable.parseBundle('nope'), /not an Atelier workflow bundle/)
  assert.throws(() => portable.parseBundle(null), /not an Atelier workflow bundle/)
})

test('a bundle from a newer format is refused rather than half-understood', () => {
  assert.throws(() => portable.parseBundle(bundleOf(minimal(), { version: 99 })), /newer than this build/)
})

test('a workflow with no origins is refused — the guard the API holds on save holds here too', () => {
  const w = { ...minimal(), origins: [] }
  assert.throws(() => portable.parseBundle(bundleOf(w)), /at least one origin/)
})

test('an origin must be a real http(s) origin, and is normalised to one', () => {
  assert.throws(() => portable.parseBundle(bundleOf({ ...minimal(), origins: ['*'] })), /not an origin/)
  assert.throws(() => portable.parseBundle(bundleOf({ ...minimal(), origins: ['file:///etc'] })), /http or https/)
  const [w] = portable.parseBundle(bundleOf({ ...minimal(), origins: ['https://x.test/some/path?q=1', 'https://x.test'] }))
  assert.deepEqual(w!.origins, ['https://x.test'], 'path stripped, duplicate collapsed')
})

test('an unknown step kind, selector strategy or capture source is refused, and says where', () => {
  const step = (over: object) => ({ ...minimal(), steps: [{ ...minimal().steps[0], ...over }] })
  assert.throws(() => portable.parseBundle(bundleOf(step({ kind: 'teleport' }))), /Tiny", step 1.*unknown step kind/)
  assert.throws(
    () => portable.parseBundle(bundleOf(step({ selectors: [{ strategy: 'magic', value: 'x', score: 1 }] }))),
    /unknown selector strategy/,
  )
  assert.throws(
    () => portable.parseBundle(bundleOf(step({ kind: 'capture', capture: { as: 'text', from: 'psychic' } }))),
    /unknown capture source/,
  )
})

test('duplicate step ids, empty step lists and duplicate names are refused', () => {
  const dupe = { ...minimal(), steps: [minimal().steps[0], minimal().steps[0]] }
  assert.throws(() => portable.parseBundle(bundleOf(dupe)), /used twice/)
  assert.throws(() => portable.parseBundle(bundleOf({ ...minimal(), steps: [] })), /no steps/)
  assert.throws(
    () => portable.parseBundle({ ...bundleOf(minimal()), workflows: [minimal(), minimal()] }),
    /this name twice/,
  )
})

test('an imported workflow is a draft with no profile, and its inputs are derived, not believed', () => {
  const w = saveSample('Derive')
  const exported = portable.exportBundle([w], { includeValues: false, now: 'T' })
  // A hand-edited file that advertises an input nothing types.
  exported.workflows[0]!.inputs.push({ name: 'ghost', description: 'nothing types this', required: true })
  const [parsed] = portable.parseBundle(JSON.parse(JSON.stringify(exported)))
  const made = portable.toWorkflow(parsed!)
  assert.equal(made.status, 'draft')
  assert.equal(made.profileId, null)
  assert.deepEqual(made.inputs.map((i) => i.name), ['prompt'], 'ghost dropped, real one kept')
  assert.equal(made.inputs[0]!.description, 'What to make', 'the person\'s wording survives')
})

test('static text steps that arrived empty are reported as needing a value', () => {
  const w = saveSample('Needs')
  const [parsed] = portable.parseBundle(portable.exportBundle([w], { includeValues: false, now: 'T' }))
  assert.deepEqual(portable.missingValues(parsed!), ['API key'])
  const [full] = portable.parseBundle(portable.exportBundle([w], { includeValues: true, now: 'T' }))
  assert.deepEqual(portable.missingValues(full!), [])
})

/* -------------------------------------------------------------------- API */

const exportRoute = (b: object) => routes['/api/workflows.export']!(b, {} as never) as any
const importRoute = (b: object) => routes['/api/workflows.import']!(b, {} as never) as any

test('round trip: what is exported into another project comes back doing the same thing, as a draft', () => {
  const source = saveSample('Round trip')
  const other = repo.createProject('Elsewhere')
  const { bundle } = exportRoute({ names: ['Round trip'], includeValues: true })

  repo.withProject(other.id, () => {
    const r = importRoute({ bundle })
    assert.deepEqual(r.imported, [{ name: 'Round trip', savedAs: 'Round trip' }])
    assert.deepEqual(r.needValues, [])
    const back = repo.getWorkflowByName('Round trip')!
    assert.equal(back.projectId, other.id)
    assert.notEqual(back.id, source.id)
    assert.equal(back.status, 'draft', 'nothing arrives active')
    assert.deepEqual(back.steps, source.steps)
    assert.deepEqual(back.origins, source.origins)
    assert.equal(back.produces, source.produces)
    assert.equal(back.stepDelayMs, 1500)
  })
  assert.equal(repo.getWorkflow(source.id)!.status, 'active', 'the source is untouched')
})

test('a bundle made without values imports, and says which steps still need one', () => {
  saveSample('Stripped')
  const other = repo.createProject('Stripped target')
  const { bundle } = exportRoute({ names: ['Stripped'] })
  repo.withProject(other.id, () => {
    const r = importRoute({ bundle })
    assert.deepEqual(r.needValues, [{ workflow: 'Stripped', steps: ['API key'] }])
    assert.equal(repo.getWorkflowByName('Stripped')!.steps[1]!.value, undefined)
  })
})

test('importing never overwrites: a taken name is skipped by default', () => {
  saveSample('Collide')
  const { bundle } = exportRoute({ names: ['Collide'], includeValues: true })
  const r = importRoute({ bundle })
  assert.deepEqual(r.skipped, ['Collide'])
  assert.deepEqual(r.imported, [])
  assert.equal(repo.getWorkflowByName('Collide')!.status, 'active', 'the original still runs')
})

test('rename saves the newcomer beside the original, under the next free name', () => {
  saveSample('Twin')
  const { bundle } = exportRoute({ names: ['Twin'], includeValues: true })
  const first = importRoute({ bundle, onConflict: 'rename' })
  const second = importRoute({ bundle, onConflict: 'rename' })
  assert.equal(first.imported[0].savedAs, 'Twin (imported)')
  assert.equal(second.imported[0].savedAs, 'Twin (imported 2)')
  assert.equal(repo.getWorkflowByName('Twin')!.status, 'active')
  assert.equal(repo.getWorkflowByName('Twin (imported)')!.status, 'draft')
})

test('one bad workflow in a file imports none of it', () => {
  const good = { ...minimal(), name: 'Good one' }
  const bad = { ...minimal(), name: 'Bad one', origins: [] }
  const before = repo.listWorkflows().length
  assert.throws(
    () => importRoute({ bundle: { ...bundleOf(good), workflows: [good, bad] } }),
    /nothing was imported — workflow "Bad one": origins/,
  )
  assert.equal(repo.listWorkflows().length, before)
  assert.equal(repo.getWorkflowByName('Good one'), null)
})

test('the bundle may arrive as text, as the MCP tool sends it, and bad JSON is a clean error', () => {
  const text = JSON.stringify(bundleOf({ ...minimal(), name: 'As text' }))
  assert.equal(importRoute({ bundle: text }).imported[0].savedAs, 'As text')
  assert.throws(() => importRoute({ bundle: '{not json' }), /not valid JSON/)
})

test('exporting a name that does not exist, or from an empty project, is an error', () => {
  assert.throws(() => exportRoute({ names: ['No such thing'] }), /no workflow named/)
  const empty = repo.createProject('Empty')
  repo.withProject(empty.id, () => assert.throws(() => exportRoute({}), /no workflows to export/))
})

test('export is a read: it must not push a state frame', async () => {
  const { mutates } = await import('../src/http/api.ts')
  assert.equal(mutates('/api/workflows.export'), false)
  assert.equal(mutates('/api/workflows.import'), true)
})
