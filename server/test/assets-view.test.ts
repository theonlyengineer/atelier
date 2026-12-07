/**
 * Filtering and grouping assets, for an agent.
 *
 * The dashboard applies the same rules in the browser; its test compares the
 * two. What is held here is the rules themselves and that the MCP tools and the
 * API expose all of them.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.ATELIER_HOME = mkdtempSync(join(tmpdir(), 'atelier-view-'))

const repo = await import('../src/db/repo.ts')
const { open } = await import('../src/db/index.ts')
const q = await import('../src/core/assetquery.ts')
const { routes } = await import('../src/http/api.ts')

const NOW = new Date('2026-12-07T15:00:00').getTime()
const at = (days: number, hours = 0) => new Date(NOW - days * 86_400_000 - hours * 3_600_000).toISOString()

let n = 0
function made(over: { mime?: string; wf?: string | null; tags?: string[]; when: string }) {
  const a = repo.createAsset({
    sha256: String(++n).padStart(64, '0'),
    mime: over.mime ?? 'image/png',
    bytes: 5,
    width: null,
    height: null,
    jobId: null,
    workflowName: over.wf === undefined ? 'hero' : over.wf,
    prompt: null,
    description: null,
    tags: [],
  })
  open().prepare('UPDATE asset SET created_at = ? WHERE id = ?').run(over.when, a.id)
  if (over.tags?.length) repo.tagAssets([a.id], { add: over.tags })
  return repo.getAsset(a.id)!
}

const items = [
  made({ when: at(0, 1), tags: ['hero', 'brand'] }), //                    image, today
  made({ when: at(1, 1), tags: ['hero'] }), //                             image, yesterday
  made({ when: at(3), mime: 'audio/mpeg', wf: 'narrate', tags: [] }), //   audio, this week
  made({ when: at(10), mime: 'application/pdf', wf: 'invoices', tags: ['finance', 'brand'] }),
  made({ when: at(45), mime: 'text/plain', wf: null, tags: ['finance'] }), // text, no workflow, old
]
const ids = (list: Array<{ id: string }>) => list.map((a) => a.id)
const all = () => repo.listAssets(100)
const run = (query: object) => q.queryAssets(all(), query, NOW)

test('filters narrow by type, workflow, date and tags, and combine', () => {
  assert.equal(run({}).matched, 5)
  assert.deepEqual(ids(run({ types: ['image'] }).assets).sort(), ids(items.slice(0, 2)).sort())
  assert.deepEqual(ids(run({ workflows: ['narrate', 'invoices'] }).assets).length, 2)
  assert.deepEqual(ids(run({ workflows: [''] }).assets), [items[4]!.id], 'made by none')
  assert.equal(run({ date: 'today' }).matched, 1)
  assert.equal(run({ date: 'week' }).matched, 3)
  assert.equal(run({ date: 'month' }).matched, 4)
  assert.equal(run({ date: 'older' }).matched, 1)
  assert.equal(run({ tags: ['brand'] }).matched, 2)
  assert.equal(run({ tags: ['BRAND', 'finance'] }).matched, 1, 'every tag, whatever the case')
  assert.equal(run({ untagged: true }).matched, 1)
  assert.equal(run({ types: ['image'], tags: ['hero'], date: 'week' }).matched, 2)
  assert.equal(run({ after: at(2), before: at(0) }).matched, 2, 'a range by instant')
})

test('grouping puts an asset under each of its tags, and what is left over last', () => {
  const byTag = run({ group: 'tag' }).groups
  assert.deepEqual(byTag.map((g) => [g.label, g.assets.length]), [
    ['brand', 2], ['finance', 2], ['hero', 2], ['Untagged', 1],
  ])
  const byType = run({ group: 'type' }).groups.map((g) => g.label)
  assert.deepEqual(byType, ['Images', 'Audio', 'PDFs', 'Text'])
  const byWorkflow = run({ group: 'workflow' }).groups.map((g) => g.label)
  assert.equal(byWorkflow[0], 'hero')
  assert.equal(byWorkflow.at(-1), 'No workflow')
  const byDate = run({ group: 'date' }).groups.map((g) => g.label)
  assert.deepEqual(byDate, ['Today', 'Yesterday', 'Last 7 days', 'Last 30 days', 'January 2026'.replace('January', 'October')])
})

test('the API takes every filter, and an unfiltered call is unchanged', () => {
  const list = routes['/api/assets.list']!
  const plain = list({}, {} as never) as any
  assert.equal(plain.groups, undefined)
  assert.equal(plain.assets.length, 5)

  const r = list({ types: ['image'], group: 'tag', tags: ['hero'] }, {} as never) as any
  assert.equal(r.matched, 2)
  assert.equal(r.total, 5)
  assert.deepEqual(r.groups.map((g: any) => g.label).sort(), ['brand', 'hero'])
  assert.equal((list({ tag: 'finance' }, {} as never) as any).matched, 2, 'the old single tag still works')
})
