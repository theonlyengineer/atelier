/**
 * Puts extension/ on the Chrome Web Store: uploads it and submits it for review.
 *
 *   node scripts/store.mjs FILE.zip      with STORE_TOKEN, STORE_PUBLISHER and STORE_ITEM set
 *
 * Safe to run again at any time: it does nothing when the store already has this version, and
 * nothing while another is being reviewed, since replacing that one would send it to the back
 * of the queue. The workflow runs it again on a timer, which is when a version that had to
 * wait goes.
 */
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const HOST = 'https://chromewebstore.googleapis.com'

export function compareVersions(a, b) {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number))
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0)
  return 0
}

const versionOf = (revision) => revision?.distributionChannels?.[0]?.crxVersion ?? null

/** Resolves to what happened: `current`, `waiting` or `submitted`. Throws when a person is needed. */
export async function publish({ version, zip, token, publisher, item, fetch = globalThis.fetch, pause = 5000, say = console.log }) {
  const name = `publishers/${publisher}/items/${item}`
  const call = async (method, path, body, type) => {
    const res = await fetch(HOST + path, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(type ? { 'content-type': type } : {}) },
      ...(body === undefined ? {} : { body }),
    })
    const text = await res.text()
    if (!res.ok) throw new Error(`The store answered ${res.status} to ${path.split(':').pop()}: ${text.slice(0, 1500)}`)
    return text ? JSON.parse(text) : {}
  }
  const status = () => call('GET', `/v2/${name}:fetchStatus`)

  const now = await status()
  const live = versionOf(now.publishedItemRevisionStatus)
  const sent = now.submittedItemRevisionStatus
  const sentVersion = versionOf(sent)
  say(`Store: ${live ?? 'nothing'} published${sent ? `, ${sentVersion} ${sent.state}` : ''}. Here: ${version}.`)
  if (now.takenDown) throw new Error('The store has taken the extension down. See the developer dashboard.')
  if (live === version) return 'current'
  if (live && compareVersions(version, live) < 0) throw new Error(`${version} is older than the published ${live}.`)
  if (sent?.state === 'PENDING_REVIEW' || sent?.state === 'STAGED') {
    if (sentVersion === version) return 'current'
    return 'waiting'
  }
  if (sent?.state === 'REJECTED' && sentVersion === version) {
    throw new Error(`${version} was rejected. The reason is in the developer dashboard; fix it and raise the version.`)
  }

  let state = (await call('POST', `/upload/v2/${name}:upload`, zip, 'application/zip')).uploadState
  for (let i = 0; state === 'IN_PROGRESS' && i < 60; i++) {
    await new Promise((r) => setTimeout(r, pause))
    state = (await status()).lastAsyncUploadState
  }
  if (state !== 'SUCCEEDED') throw new Error(`The upload ended as ${state}.`)

  const out = await call('POST', `/v2/${name}:publish`, '{}', 'application/json')
  for (const w of out.warningInfo?.warnings ?? []) say(`Warning from the store: ${w.reason}: ${w.description}`)
  if (!['PENDING_REVIEW', 'PUBLISHED', 'PUBLISHED_TO_TESTERS'].includes(out.state)) throw new Error(`Submitting ended as ${out.state}.`)
  say(`${version} is ${out.state}.`)
  return 'submitted'
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const { STORE_TOKEN: token, STORE_PUBLISHER: publisher, STORE_ITEM: item } = process.env
  if (!token || !publisher || !item || !process.argv[2]) throw new Error('Needs a zip, STORE_TOKEN, STORE_PUBLISHER and STORE_ITEM.')
  const { version } = JSON.parse(readFileSync(new URL('../extension/manifest.json', import.meta.url), 'utf8'))
  try {
    const did = await publish({ version, zip: readFileSync(process.argv[2]), token, publisher, item })
    if (did === 'waiting') console.log('::notice::Another version is being reviewed. This one goes on a later run.')
  } catch (e) {
    console.log(`::error::${e.message.replace(/\s+/g, ' ')}`)
    process.exitCode = 1
  }
}
