/**
 * The ticket form. An extension page, shown in a frame over the page being reported,
 * because a text field in the reported page's own document would hand every keystroke
 * to that site's shortcut handlers (a mail client archives on "e"). Here the keys are
 * ours, the microphone belongs to the extension, and the page's security policy has
 * no say in any of it.
 *
 * It is told what to show by the page script over postMessage, accepting only a message
 * from its parent carrying the nonce that is in its own address; the page script keeps
 * its frame in a closed shadow root, so the site cannot read that address or learn the
 * nonce, and so cannot slip in a ticket of its own.
 */
import { KIND_LABEL } from './shared.js'

const $ = (id) => document.getElementById(id)
const nonce = location.hash.slice(1)
let init = null
let shotNow = 0

const tell = (t, extra = {}) => parent.postMessage({ nonce, t, ...extra }, '*')

window.addEventListener('message', (e) => {
  if (e.source !== parent || e.data?.nonce !== nonce) return
  if (e.data.t === 'init' && !init) start(e.data.payload)
  else if (e.data.t === 'voice') onVoiceWindow(e.data)
})
tell('ready')

/* ---------------------------------------------------------------- filling */

const dataUrl = (s) => `data:${s.mime};base64,${s.base64}`

function start(p) {
  init = p
  $('where').textContent = p.host
  if (p.projects.length > 1) {
    $('project-row').hidden = false
    for (const pr of p.projects) $('project').append(new Option(pr.name, pr.id))
  }
  if (!p.accounts) {
    $('name-row').hidden = false
    chrome.storage.local.get('qaReporterName').then((g) => { $('name').value = g.qaReporterName ?? '' })
  }
  const sel = p.selection
  $('heading').textContent = 'New ticket'
  $('picked').textContent = sel ? sel.name : 'Whole page'
  // Which picture: the element alone, or the page with it outlined. Offered once it is opened.
  const tabs = $('shot-tabs')
  p.shots.forEach((s, i) => {
    const b = document.createElement('button')
    b.type = 'button'
    b.setAttribute('role', 'tab')
    b.textContent = s.role === 'element' ? 'Element' : 'Page'
    b.onclick = () => show(i)
    tabs.append(b)
  })
  if (p.shots.length) show(0)
  else {
    $('thumb').hidden = true
    $('shot-note').hidden = false
    $('shot-note').textContent = p.noShots === 'permission'
      ? 'No screenshot. Allow it in Atelier under Sites.'
      : 'No screenshot could be taken.'
  }
  $('inc-errors-text').textContent = `Include ${p.errors.length} page error${p.errors.length === 1 ? '' : 's'}`
  $('errors-row').hidden = !p.errors.length
  $('html-row').hidden = !sel?.html
  setTimeout(() => $('desc').focus(), 50)
}

function show(i) {
  shotNow = i
  $('shot').src = dataUrl(init.shots[i])
  ;[...$('shot-tabs').children].forEach((b, j) => b.setAttribute('aria-selected', String(i === j)))
}

$('thumb').onclick = () => {
  const open = !$('preview').classList.toggle('open')
  $('thumb').setAttribute('aria-expanded', String(!open))
  $('shot-tabs').hidden = open || (init?.shots.length ?? 0) < 2
}

// The frame is as tall as the form, so there is no empty space and nothing to hunt for.
new ResizeObserver(() => { if (init) tell('size', { height: $('form').offsetHeight }) }).observe($('form'))

/* ----------------------------------------------------------------- voice */

const SR = window.SpeechRecognition || window.webkitSpeechRecognition
let rec = null
let listening = false

const WORDS = {
  network: 'Voice typing needs an internet connection (the browser sends the audio to its speech service). Type it instead, or try again.',
  'audio-capture': 'No microphone was found.',
  'language-not-supported': 'Voice typing does not support this language.',
}

function note(text, bad = false) {
  $('voice-note').textContent = text
  $('voice-note').className = bad ? 'note bad' : 'note'
  $('voice-note').hidden = !text
}

/** Text at the caret, with a space where one is wanted, and the caret after it. */
function insert(text) {
  const el = $('desc')
  const at = el.selectionEnd ?? el.value.length
  const before = el.value.slice(0, at)
  const lead = before && !/\s$/.test(before) ? ' ' : ''
  el.value = before + lead + text + el.value.slice(at)
  el.selectionStart = el.selectionEnd = at + lead.length + text.length
  el.dispatchEvent(new Event('input'))
}

function setListening(on) {
  listening = on
  $('mic').setAttribute('aria-pressed', String(on))
  $('mic').title = on ? 'Stop dictating' : 'Dictate'
  if (!on) $('interim').hidden = true
}

function startVoice() {
  if (!SR) {
    note('This browser has no voice typing. Type it instead.', true)
    return
  }
  note('')
  rec = new SR()
  rec.lang = navigator.language || 'en-US'
  rec.continuous = true
  rec.interimResults = true
  rec.onstart = () => setListening(true)
  rec.onresult = (e) => {
    let interim = ''
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i]
      if (r.isFinal) insert(r[0].transcript.trim())
      else interim += r[0].transcript
    }
    $('interim').textContent = interim
    $('interim').hidden = !interim
  }
  rec.onerror = (e) => {
    if (e.error === 'no-speech' || e.error === 'aborted') return
    // This frame may not use the microphone, so listen from the extension's own window instead.
    if (e.error === 'not-allowed' || e.error === 'service-not-allowed') return listenInWindow()
    note(WORDS[e.error] || `Voice typing stopped (${e.error}).`, true)
  }
  rec.onend = () => setListening(false)
  try {
    rec.start()
  } catch (e) {
    note('Could not start voice typing: ' + (e?.message || e), true)
  }
}

$('mic').onclick = () => {
  if (listening) rec?.stop()
  else startVoice()
}

// The reported site decides whether a frame on it may hear anything. When it says no, a small
// window of the extension does the listening and sends the words back by way of the page script.
async function listenInWindow() {
  const res = await chrome.runtime.sendMessage({ t: 'qa.voice.open', to: nonce })
  if (res?.error) note('Voice typing is not available here.', true)
}
function onVoiceWindow(m) {
  if (m.state === 'error') return note(m.text, true)
  if (m.state === 'listening') return note('Listening in the voice window…')
  if (m.final && m.text) insert(m.text)
  $('interim').textContent = m.final ? '' : m.text
  $('interim').hidden = m.final || !m.text
}

/* ---------------------------------------------------------------- sending */

function fail(text) {
  $('error').textContent = text
  $('error').hidden = !text
}

$('form').onsubmit = async (e) => {
  e.preventDefault()
  if (!init) return
  fail('')
  const title = $('title').value.trim()
  const description = $('desc').value.trim()
  if (!title && !description && !init.selection) return fail('Say something about it, or press the microphone.')
  const sel = init.selection ? { ...init.selection } : null
  if (sel && !$('inc-html').checked) delete sel.html
  const reporterName = $('name-row').hidden ? undefined : $('name').value.trim()
  if (reporterName !== undefined) chrome.storage.local.set({ qaReporterName: reporterName })
  $('submit').disabled = true
  $('submit').textContent = 'Filing…'
  rec?.stop()
  const res = await chrome.runtime.sendMessage({
    t: 'qa.submit',
    projectId: $('project-row').hidden ? init.projects[0].id : $('project').value,
    ticket: {
      kind: new FormData($('form')).get('kind'), priority: $('priority').value, title, description,
      url: init.env.url, pageTitle: init.env.title, selection: sel, env: init.env,
      errors: $('inc-errors').checked ? init.errors : [], screenshots: init.shots,
      ...(reporterName ? { reporterName } : {}),
    },
  })
  $('submit').disabled = false
  $('submit').textContent = 'File ticket'
  if (res?.ok) return tell('done', { ref: res.ticket.ref })
  fail(res?.signIn ? 'You are signed out. Sign in from the Atelier icon in the toolbar, then file it again.' : res?.error || 'The ticket was not filed.')
}

$('close').onclick = () => tell('close')
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') tell('close')
  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) $('form').requestSubmit()
})
void KIND_LABEL
