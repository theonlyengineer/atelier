/** Publishing to the store, against a stand-in for it: what is sent, and when nothing is. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
// @ts-ignore a plain script
import { compareVersions, publish } from '../../scripts/store.mjs'

const rev = (state: string, crxVersion: string) => ({ state, distributionChannels: [{ deployPercentage: 100, crxVersion }] })

function store(answers: { status: any[]; upload?: any; publish?: any; refuse?: string }) {
  const calls: Array<{ what: string; method: string; body: any; auth: string }> = []
  const fetch = async (url: string, init: any) => {
    const what = url.split(':').pop()!
    calls.push({ what, method: init.method, body: init.body, auth: init.headers.authorization })
    assert.ok(url.startsWith(`https://chromewebstore.googleapis.com/${what === 'upload' ? 'upload/' : ''}v2/publishers/pub/items/item:`), url)
    if (answers.refuse === what) return new Response('{"error":"no"}', { status: 403 })
    const a = what === 'fetchStatus' ? (answers.status.length > 1 ? answers.status.shift() : answers.status[0]) : what === 'upload' ? answers.upload : answers.publish
    return new Response(JSON.stringify(a))
  }
  const run = () => publish({ version: '0.20.0', zip: Buffer.from('zip'), token: 't', publisher: 'pub', item: 'item', fetch, pause: 1, say: () => {} })
  return { calls, run, did: () => calls.map((c) => c.what) }
}
const older = { publishedItemRevisionStatus: rev('PUBLISHED', '0.15.0') }

test('a newer version is uploaded and submitted', async () => {
  const s = store({ status: [older], upload: { uploadState: 'SUCCEEDED' }, publish: { state: 'PENDING_REVIEW' } })
  assert.equal(await s.run(), 'submitted')
  assert.deepEqual(s.calls.map((c) => [c.method, c.what]), [['GET', 'fetchStatus'], ['POST', 'upload'], ['POST', 'publish']])
  assert.equal(String(s.calls[1]!.body), 'zip')
  assert.ok(s.calls.every((c) => c.auth === 'Bearer t'))
})

test('an upload that takes a while is waited for', async () => {
  const s = store({ status: [older, { ...older, lastAsyncUploadState: 'IN_PROGRESS' }, { ...older, lastAsyncUploadState: 'SUCCEEDED' }], upload: { uploadState: 'IN_PROGRESS' }, publish: { state: 'PENDING_REVIEW' } })
  assert.equal(await s.run(), 'submitted')
  assert.deepEqual(s.did(), ['fetchStatus', 'upload', 'fetchStatus', 'fetchStatus', 'publish'])
})

test('nothing is sent when the store has it, or is reviewing something', async () => {
  for (const [status, want] of [
    [{ publishedItemRevisionStatus: rev('PUBLISHED', '0.20.0') }, 'current'],
    [{ ...older, submittedItemRevisionStatus: rev('PENDING_REVIEW', '0.20.0') }, 'current'],
    [{ ...older, submittedItemRevisionStatus: rev('PENDING_REVIEW', '0.19.0') }, 'waiting'],
  ] as const) {
    const s = store({ status: [status] })
    assert.equal(await s.run(), want)
    assert.deepEqual(s.did(), ['fetchStatus'])
  }
})

test('what needs a person fails, and says why', async () => {
  const ok = { upload: { uploadState: 'SUCCEEDED' }, publish: { state: 'PENDING_REVIEW' } }
  await assert.rejects(store({ status: [{ ...older, submittedItemRevisionStatus: rev('REJECTED', '0.20.0') }] }).run(), /was rejected/)
  await assert.rejects(store({ status: [{ publishedItemRevisionStatus: rev('PUBLISHED', '0.21.0') }] }).run(), /older than the published/)
  await assert.rejects(store({ status: [{ ...older, takenDown: true }] }).run(), /taken the extension down/)
  await assert.rejects(store({ status: [older], refuse: 'fetchStatus' }).run(), /403 to fetchStatus/)
  const refused = store({ status: [older], ...ok, refuse: 'upload' })
  await assert.rejects(refused.run(), /403 to upload/)
  assert.ok(!refused.did().includes('publish'))
  const failed = store({ status: [older], ...ok, upload: { uploadState: 'FAILED' } })
  await assert.rejects(failed.run(), /ended as FAILED/)
  assert.ok(!failed.did().includes('publish'))
  // The version before was rejected and this one fixes it: it goes.
  assert.equal(await store({ status: [{ ...older, submittedItemRevisionStatus: rev('REJECTED', '0.19.0') }], ...ok }).run(), 'submitted')
})

test('versions compare as numbers', () => {
  assert.ok(compareVersions('0.20.0', '0.9.9') > 0)
  assert.equal(compareVersions('1.0', '1.0.0'), 0)
})
