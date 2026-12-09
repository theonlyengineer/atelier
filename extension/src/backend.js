/**
 * Which daemon this extension talks to.
 *
 * The default is the one on this machine, found by trying the ports it may be
 * on. A person may point it at another one on the options page, and that is the
 * only place the choice is made: it is stored as a single origin in
 * chrome.storage.local under `backend`, and empty means the default.
 *
 * The background worker and the popup both read it from here, so they cannot
 * disagree about where the daemon is. This file has no chrome.* calls except
 * the storage read, and `parseBackend` is pure.
 */
import { CANDIDATE_PORTS } from './protocol.js'

export const DEFAULT_HOST = '127.0.0.1'

/**
 * What a person typed, as an origin; or why it is not one.
 *
 * `host`, `host:port`, `http://host`, `https://host:port` are all accepted. A
 * bare host gets the daemon's own port, because that is the one nobody should
 * have to remember; an explicit scheme without a port is taken as written, which
 * is what a reverse proxy on 443 needs. Anything after the origin is dropped.
 * An empty string, or the loopback default spelled out, means the default.
 */
export function parseBackend(input) {
  const text = String(input ?? '').trim()
  if (!text) return { origin: '' }
  const bare = !/^[a-z][a-z0-9+.-]*:\/\//i.test(text)
  let url
  try {
    url = new URL(bare ? `http://${text}` : text)
  } catch {
    return { error: 'That is not an address. Try 192.168.0.100:7717 or https://atelier.example.com.' }
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return { error: 'Only http and https addresses work.' }
  if (!url.hostname) return { error: 'That address has no host.' }
  if (bare && !url.port) url.port = String(CANDIDATE_PORTS[0])
  // The default, spelled out: store nothing, so "default" stays one thing.
  if (url.protocol === 'http:' && url.hostname === DEFAULT_HOST && (!url.port || CANDIDATE_PORTS.includes(Number(url.port)))) {
    return { origin: '' }
  }
  return { origin: url.origin }
}

/** The address a person set, or '' for the default. */
export async function getBackend() {
  return (await chrome.storage.local.get('backend')).backend || ''
}

/** Every origin worth asking, in order: one when a backend is set, otherwise the local ports. */
export function candidates(backend) {
  return backend ? [backend] : CANDIDATE_PORTS.map((p) => `http://${DEFAULT_HOST}:${p}`)
}

/**
 * Ask one origin whether a daemon is there, and say why not when it is not.
 *
 * "Failed to fetch" is all a browser says about a refused connection, a
 * blocked request and a timeout alike, so the reason is worked out here and
 * shown, rather than leaving a person to guess from "no daemon". A remote
 * address gets more patience than the local ports, which answer at once or not
 * at all.
 */
export async function probe(origin, ms) {
  const wait = ms ?? (origin.includes('127.0.0.1') ? 700 : 4000)
  try {
    const res = await fetch(`${origin}/health`, { signal: AbortSignal.timeout(wait) })
    if (!res.ok) return { error: `${origin} answered ${res.status}, which is not an Atelier daemon` }
    return { ok: true, version: (await res.json().catch(() => ({}))).version }
  } catch (e) {
    if (e?.name === 'TimeoutError') return { error: `${origin} did not answer within ${Math.round(wait / 1000)}s` }
    return { error: `${origin} could not be reached (${e?.message || e}). The browser may be blocking it as a local-network address, or the host is not listening for this browser.` }
  }
}

/** `http://h:1` → `ws://h:1/ws`, `https://h` → `wss://h/ws`. */
export function socketUrl(origin) {
  return `${origin.replace(/^http/, 'ws')}/ws`
}

/** The host permission a non-default backend needs, or null when none is needed. */
export function permissionFor(origin) {
  if (!origin) return null
  return `${new URL(origin).origin}/*`
}
