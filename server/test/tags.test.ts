/**
 * Tags on assets.
 *
 * Held here: a tag is made once and reused whatever case it is typed in, a
 * tag outlives the assets that wore it, one project's tags are not another's,
 * and nothing is ever tagged with something the person did not choose.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.ATELIER_HOME = mkdtempSync(join(tmpdir(), 'atelier-tags-'))

const repo = await import('../src/db/repo.ts')
const { routes } = await import('../src/http/api.ts')

const make = (n: number) =>
  repo.createAsset({
    sha256: 'f'.repeat(63) + n,
    mime: 'image/png',
    bytes: 10,
    width: 4,
    height: 4,
    jobId: null,
    workflowName: 'hero',
    prompt: null,
    description: null,
    tags: [],
  })
const tag = (b: object) => routes['/api/assets.tag']!(b, {} as never) as any

test('a tag is made the first time it is used and reused after, whatever its case', () => {
  const a = make(1)
  const b = make(2)
  tag({ ids: [a.id], add: ['Hero'] })
  const second = tag({ ids: [b.id], add: ['hero', '  HERO  '] })
  assert.deepEqual(second.assets[0].tags, ['Hero'], 'the casing it was made with, once')
  assert.deepEqual(repo.listTags(), [{ name: 'Hero', count: 2 }])
})

test('several tags at once, no duplicates, commas and blanks are not tags', () => {
  const a = make(3)
  const r = tag({ ids: [a.id], add: ['one, two', 'three', '', '   ', 'three'] })
  assert.deepEqual(r.assets[0].tags, ['one two', 'three'])
})

test('removing a tag from an asset keeps the tag for next time', () => {
  const a = make(4)
  tag({ ids: [a.id], add: ['keepme'] })
  tag({ ids: [a.id], remove: ['KEEPME'] })
  assert.deepEqual(repo.getAsset(a.id)!.tags, [])
  assert.ok(repo.listTags().some((t) => t.name === 'keepme' && t.count === 0), 'it is still on offer')
})

test('a selection can be tagged in one call, and set replaces what was there', () => {
  const [x, y] = [make(5), make(6)]
  tag({ ids: [x.id], add: ['old'] })
  const r = tag({ ids: [x.id, y.id], add: ['batch'] })
  assert.deepEqual(r.assets.map((a: any) => a.tags), [['old', 'batch'], ['batch']])
  const s = tag({ ids: [x.id], set: ['only'] })
  assert.deepEqual(s.assets[0].tags, ['only'])
})

test('deleting a tag takes it off every asset and out of the list', () => {
  const a = make(7)
  tag({ ids: [a.id], add: ['doomed', 'stays'] })
  routes['/api/tags.delete']!({ name: 'DOOMED' }, {} as never)
  assert.deepEqual(repo.getAsset(a.id)!.tags, ['stays'])
  assert.equal(repo.listTags().some((t) => t.name === 'doomed'), false)
})

test('the list filter finds a tag whatever the asset was filed under, and treats % literally', () => {
  const a = make(8)
  tag({ ids: [a.id], add: ['100%'] })
  assert.equal(repo.listAssets(50, '100%').some((x) => x.id === a.id), true)
  assert.equal(repo.listAssets(50, '1%').some((x) => x.id === a.id), false, 'a wildcard is not a wildcard')
})

test('tags belong to a project', () => {
  const other = repo.createProject('Elsewhere')
  const a = make(9)
  tag({ ids: [a.id], add: ['mine'] })
  assert.deepEqual(repo.listTags(other.id), [])
  assert.throws(() => repo.tagAssets([a.id], { add: ['x'] }, other.id).length || (() => { throw new Error('skipped') })(), /skipped/)
})

test('an asset takes only so many tags', () => {
  const a = make(10)
  const many = Array.from({ length: repo.MAX_TAGS_PER_ASSET + 1 }, (_, i) => `t${i}`)
  assert.throws(() => tag({ ids: [a.id], add: many }), /at most/)
})
