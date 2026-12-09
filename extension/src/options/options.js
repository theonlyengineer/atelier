/**
 * The one setting: which daemon this browser works for.
 *
 * Saving does three things in an order that matters. It asks for permission to
 * reach the address FIRST, because chrome.permissions.request needs the click's
 * user gesture and anything awaited before it loses that. It then forgets the
 * session, since a session belongs to the daemon that issued it and must never
 * be sent to a different one. Only then does it store the address, which is what
 * the background worker watches for to reconnect.
 */
import { getBackend, parseBackend, permissionFor, probe } from '../backend.js'

const $ = (id) => document.getElementById(id)
const input = $('backend')

function said(text, bad = false) {
  $('said').textContent = text
  $('said').className = bad ? 'said bad' : 'said'
  $('said').hidden = false
}

async function apply(origin) {
  const current = await getBackend()
  if (origin === current) return said('Already using that.')
  await chrome.storage.local.remove('session')
  await chrome.storage.local.set({ backend: origin })
  said(origin ? `Now using ${origin}. Sign in from the toolbar popup if it asks.` : 'Now using the Atelier on this computer.')
}

$('save').onclick = async () => {
  const parsed = parseBackend(input.value)
  if (parsed.error) return said(parsed.error, true)
  const pattern = permissionFor(parsed.origin)
  if (pattern) {
    // First await in the handler: it has to be, or the gesture is gone.
    const granted = await chrome.permissions.request({ origins: [pattern] })
    if (!granted) return said('The browser was not given access to that address, so nothing changed.', true)
  }
  input.value = parsed.origin
  await apply(parsed.origin)
}

$('reset').onclick = async () => {
  input.value = ''
  await apply('')
}

getBackend().then((b) => { input.value = b })

/** Reaches the address typed above from this page, and reports the real reason when it cannot. */
$('test').onclick = async () => {
  const parsed = parseBackend(input.value)
  if (parsed.error) return said(parsed.error, true)
  const origin = parsed.origin || 'http://127.0.0.1:7717'
  const found = await probe(origin)
  if (found.ok) said(`Reached ${origin}${found.version ? ` (Atelier ${found.version})` : ''}.`)
  else said(found.error, true)
}
