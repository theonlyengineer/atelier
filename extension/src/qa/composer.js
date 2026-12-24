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
import { KIND_LABEL, MAX_FILES, MAX_FILES_BYTES, MAX_NOTE, LAST_PROJECT, pickProject, projectLabel } from './shared.js'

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
  // Always said, chosen or not: one site can be several projects.
  $('where').textContent = p.projects.length === 1 ? `${p.projects[0].name} · ${p.host}` : p.host
  if (p.projects.length > 1) {
    $('project-row').hidden = false
    const ask = new Option('Choose a project', '', true, true)
    ask.disabled = ask.hidden = true
    $('project').append(ask, ...p.projects.map((pr) => new Option(projectLabel(pr, p.projects), pr.id)))
    chrome.storage.local.get(LAST_PROJECT).then((g) => {
      if (!$('project').value) $('project').value = pickProject(p.env?.url, p.projects, g[LAST_PROJECT]?.[p.host])
    })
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

/* ------------------------------------------------------- the box's height */

const BOX_MIN = 108
const BOX_MAX = 480
function setBox(h) {
  const now = Math.round(Math.min(BOX_MAX, Math.max(BOX_MIN, h)))
  $('desc').style.height = `${now}px`
  for (const [k, v] of [['min', BOX_MIN], ['max', BOX_MAX], ['now', now]]) $('stretch').setAttribute(`aria-value${k}`, String(v))
}
setBox(BOX_MIN)
// Measured on the screen: the frame moves up as the form grows, so the pointer's place in it
// changes by itself, and the browser's own handle would run away from the hand holding it.
$('stretch').onpointerdown = (e) => {
  if (e.button) return
  e.preventDefault()
  const from = e.screenY
  const was = $('desc').offsetHeight
  $('stretch').setPointerCapture(e.pointerId)
  $('stretch').classList.add('on')
  $('stretch').onpointermove = (m) => setBox(was + m.screenY - from)
  $('stretch').onlostpointercapture = () => { $('stretch').onpointermove = null; $('stretch').classList.remove('on') }
}
$('stretch').onkeydown = (e) => {
  const by = { ArrowDown: 24, ArrowUp: -24 }[e.key]
  if (!by) return
  e.preventDefault()
  setBox($('desc').offsetHeight + by)
}

/* ----------------------------------------------------------------- files */

/** What will be sent: { file, preview, note } in the order they were added. Read only when the ticket is filed. */
let files = []
let filing = false
const total = () => files.reduce((n, f) => n + f.file.size, 0)
const size = (n) => (n >= 1048576 ? (n / 1048576).toFixed(1).replace('.0', '') + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB')
const extOf = (name) => (/[^.]\.([a-z0-9]{1,8})$/i.exec(name)?.[1] ?? '')

function fileNote(text) {
  $('file-note').textContent = text
  $('file-note').hidden = !text
}

function addFiles(list) {
  if (filing) return
  const said = []
  let full = false
  for (const file of list) {
    if (files.some((f) => f.file.name === file.name && f.file.size === file.size && f.file.lastModified === file.lastModified)) continue
    if (!file.size) said.push(`${file.name} is empty.`)
    else if (files.length >= MAX_FILES) full = true
    else if (total() + file.size > MAX_FILES_BYTES) said.push(`${file.name} (${size(file.size)}) does not fit. The limit is ${size(MAX_FILES_BYTES)} in total.`)
    else files.push({ file, preview: /^image\/(png|jpeg|webp|gif|avif)$/.test(file.type) ? URL.createObjectURL(file) : '', note: '' })
  }
  if (full) said.push(`A ticket takes up to ${MAX_FILES} files.`)
  drawFiles()
  $('file-list').lastElementChild?.scrollIntoView({ block: 'nearest' })
  fileNote(said.join(' '))
}

const node = (tag, cls, text) => Object.assign(document.createElement(tag), { className: cls ?? '', textContent: text ?? '' })

function drawFiles() {
  $('file-list').replaceChildren(...files.map((f) => {
    const li = node('li')
    const pic = node('span', 'ficon', f.preview ? '' : (extOf(f.file.name) || 'file').slice(0, 4).toUpperCase())
    if (f.preview) {
      const img = node('img')
      img.alt = ''
      // Called a picture and not one: show what it is called instead.
      img.onerror = () => { pic.textContent = extOf(f.file.name).slice(0, 4).toUpperCase() || 'FILE' }
      img.src = f.preview
      pic.append(img)
    }
    // The end of a name says what it is, so a long one loses its middle.
    const cut = Math.max(0, f.file.name.length - 8)
    const name = node('span', 'fname')
    const b = node('b')
    b.title = f.file.name
    b.append(node('span', '', f.file.name.slice(0, cut)), node('span', '', f.file.name.slice(cut)))
    const say = Object.assign(node('input'), { type: 'text', maxLength: MAX_NOTE, placeholder: 'Add a comment (optional)', value: f.note, disabled: filing })
    say.setAttribute('aria-label', `Comment on ${f.file.name}`)
    say.oninput = () => { f.note = say.value }
    // Enter here is the end of a comment, not of the ticket.
    say.onkeydown = (e) => { if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey) e.preventDefault() }
    name.append(b, node('small', '', size(f.file.size)), say)
    const del = node('button', 'fdel', '✕')
    del.type = 'button'
    del.title = 'Remove'
    del.setAttribute('aria-label', `Remove ${f.file.name}`)
    del.disabled = filing
    del.onclick = () => {
      const at = files.indexOf(f)
      if (f.preview) URL.revokeObjectURL(f.preview)
      files = files.filter((x) => x !== f)
      drawFiles()
      fileNote('')
      ;($('file-list').querySelectorAll('.fdel')[Math.min(at, files.length - 1)] ?? $('attach')).focus()
    }
    li.append(pic, name, del)
    return li
  }))
  $('file-list').hidden = !files.length
  $('attach').disabled = filing || files.length >= MAX_FILES
  $('attach-text').textContent = files.length ? 'Add more' : 'Attach files'
  $('attach-sub').textContent = files.length ? `${files.length} file${files.length === 1 ? '' : 's'} · ${size(total())}` : 'or drop them here'
}

$('attach').onclick = () => $('file-input').click()
$('file-input').onchange = (e) => {
  addFiles([...e.target.files])
  e.target.value = '' // so the same file can be chosen again after it is removed
}

// Anywhere on the form, so there is no small target to hit, and so a file that misses never
// replaces the form with itself.
const carriesFiles = (e) => [...(e.dataTransfer?.types ?? [])].includes('Files')
let over = 0
addEventListener('dragenter', (e) => { if (carriesFiles(e)) { e.preventDefault(); over++; $('drop').hidden = filing } })
addEventListener('dragleave', (e) => { if (carriesFiles(e) && --over <= 0) { over = 0; $('drop').hidden = true } })
addEventListener('dragover', (e) => { if (carriesFiles(e)) { e.preventDefault(); e.dataTransfer.dropEffect = filing ? 'none' : 'copy' } })
addEventListener('drop', (e) => {
  if (!carriesFiles(e)) return
  e.preventDefault()
  over = 0
  $('drop').hidden = true
  const folder = [...e.dataTransfer.items].some((i) => i.webkitGetAsEntry?.()?.isDirectory)
  addFiles([...e.dataTransfer.items].filter((i) => i.kind === 'file' && !i.webkitGetAsEntry?.()?.isDirectory).map((i) => i.getAsFile()).filter(Boolean))
  if (folder) fileNote('A folder cannot be attached. Zip it first.')
})
addEventListener('paste', (e) => {
  const got = [...(e.clipboardData?.files ?? [])]
  // Text copied from an office program comes with a picture of itself: that is a paste of text.
  if (!got.length || e.clipboardData.types.includes('text/plain')) return
  e.preventDefault()
  addFiles(got)
})

const read = (file) => new Promise((resolve, reject) => {
  const r = new FileReader()
  r.onload = () => resolve({ name: file.name, mime: file.type || 'application/octet-stream', base64: String(r.result).split(',')[1] ?? '' })
  r.onerror = () => reject(new Error(`${file.name} could not be read. It may have been moved or changed; remove it and attach it again.`))
  r.readAsDataURL(file)
})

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
  if (!init || filing) return
  fail('')
  const projectId = init.projects.length > 1 ? $('project').value : init.projects[0].id
  if (!projectId) { $('project').focus(); return fail('Choose the project this is for.') }
  const description = $('desc').value.trim()
  if (!description && !init.selection && !files.length) return fail('Say something about it, or press the microphone.')
  const sel = init.selection ? { ...init.selection } : null
  if (sel && !$('inc-html').checked) delete sel.html
  const reporterName = $('name-row').hidden ? undefined : $('name').value.trim()
  if (reporterName !== undefined) chrome.storage.local.set({ qaReporterName: reporterName })
  const busy = (on) => {
    filing = on
    $('submit').disabled = on
    $('submit').textContent = !on ? 'File ticket' : files.length ? 'Uploading…' : 'Filing…'
    drawFiles()
  }
  busy(true)
  rec?.stop()
  let sent
  try {
    sent = await Promise.all(files.map(async (f) => ({ ...(await read(f.file)), note: f.note.trim() })))
  } catch (err) {
    busy(false)
    return fail(err.message)
  }
  const res = await chrome.runtime.sendMessage({
    t: 'qa.submit',
    projectId,
    ticket: {
      kind: new FormData($('form')).get('kind'), priority: $('priority').value, description,
      url: init.env.url, pageTitle: init.env.title, selection: sel, env: init.env,
      errors: $('inc-errors').checked ? init.errors : [], screenshots: init.shots, files: sent,
      ...(reporterName ? { reporterName } : {}),
    },
  }).catch((err) => ({ error: String(err?.message || err) }))
  busy(false)
  if (res?.ok) return tell('done', { ref: res.ticket.ref, projectId, project: init.projects.find((p) => p.id === projectId)?.name })
  fail(res?.signIn ? 'You are signed out. Sign in from the Atelier icon in the toolbar, then file it again.' : res?.error || 'The ticket was not filed.')
}

$('close').onclick = () => tell('close')
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') tell('close')
  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) $('form').requestSubmit()
})
void KIND_LABEL
