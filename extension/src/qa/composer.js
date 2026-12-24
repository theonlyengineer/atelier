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
import { KIND_LABEL, MAX_ELEMENTS, MAX_FILES, MAX_FILES_BYTES, MAX_NOTE, LAST_PROJECT, hostMatches, pickProject, projectLabel, siteHost } from './shared.js'

const $ = (id) => document.getElementById(id)
const nonce = location.hash.slice(1)
let init = null
/** What the worker has of this ticket: the things pointed at, their pictures, and the pages they are on. */
let draft = { picks: [], pages: [], errors: [], noShots: '' }

const tell = (t, extra = {}) => parent.postMessage({ nonce, t, ...extra }, '*')

window.addEventListener('message', (e) => {
  if (e.source !== parent || e.data?.nonce !== nonce) return
  if (e.data.t === 'init' && !init) start(e.data.payload)
  else if (e.data.t === 'voice') onVoiceWindow(e.data)
  else if (e.data.t === 'picked') refreshPicks().then(() => $('desc').focus())
})
tell('ready')

/* ---------------------------------------------------------------- filling */

const dataUrl = (s) => `data:${s.mime};base64,${s.base64}`

const ask = (t, more = {}) => chrome.runtime.sendMessage({ t, ...more }).catch((err) => ({ error: String(err?.message || err) }))

async function start(p) {
  init = p
  const had = (await ask('qa.draft', { files: true }))?.draft
  if (had) draft = had
  // Begun on another site, it can only go to a project that has every site it is about.
  const hosts = draft.picks.map((x) => new URL(x.url).host)
  p.projects = p.projects.filter((pr) => hosts.every((h) => hostMatches(h, (pr.sites ?? [h]).map(siteHost))))
  // Always said, chosen or not: one site can be several projects.
  $('where').textContent = p.projects.length === 1 ? `${p.projects[0].name} · ${p.host}` : p.host
  const form = had?.form ?? {}
  if (p.projects.length > 1) {
    $('project-row').hidden = false
    const none = new Option('Choose a project', '', true, true)
    none.disabled = none.hidden = true
    $('project').append(none, ...p.projects.map((pr) => new Option(projectLabel(pr, p.projects), pr.id)))
    if (p.projects.some((pr) => pr.id === form.projectId)) $('project').value = form.projectId
    else {
      chrome.storage.local.get(LAST_PROJECT).then((g) => {
        if (!$('project').value) $('project').value = pickProject(draft.picks[0]?.url ?? p.url, p.projects, g[LAST_PROJECT]?.[p.host])
      })
    }
  }
  if (!p.accounts) {
    $('name-row').hidden = false
    chrome.storage.local.get('qaReporterName').then((g) => { $('name').value = g.qaReporterName ?? '' })
  }
  if (form.kind) document.querySelector(`[name=kind][value="${form.kind}"]`).checked = true
  if (form.priority) $('priority').value = form.priority
  if (form.description) $('desc').value = form.description
  if (form.height) setBox(form.height)
  if (form.html === false) $('inc-html').checked = false
  if (form.errors === false) $('inc-errors').checked = false
  files = (had?.files ?? []).map(({ id, name, mime, base64, at, note }) => {
    const file = new File([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], name, { type: mime, lastModified: at })
    return { id: id.slice('file/'.length), file, preview: previewOf(file), note: note ?? '' }
  })
  drawFiles()
  drawPicks()
  setTimeout(() => $('desc').focus(), 50)
}

/* ------------------------------------------------- what was pointed at */

/** The one whose picture is open, and which of its two pictures: itself, or its page. */
let opened = null
let side = 'element'

async function refreshPicks() {
  const got = (await ask('qa.draft'))?.draft
  if (got) draft = got
  drawPicks()
  $('pick-list').lastElementChild?.scrollIntoView({ block: 'nearest' })
}

function drawPicks() {
  const { picks, pages } = draft
  $('pick-list').replaceChildren(...picks.map((p) => {
    const li = node('li')
    const row = node('div', 'pick-row')
    const name = p.selection ? p.selection.name : 'Whole page'
    const page = pages[p.page]
    const small = p.shot ?? page?.shot
    const thumb = node('button', 'thumb')
    thumb.type = 'button'
    thumb.disabled = !small
    if (small) {
      thumb.title = 'Show the screenshot'
      thumb.setAttribute('aria-expanded', String(opened === p.id))
    }
    thumb.append(small ? Object.assign(node('img'), { alt: '', src: dataUrl(small) }) : node('i'))
    if (p.no) thumb.append(node('em', '', String(p.no)))
    const says = node('span')
    says.append(node('b', 'pick-name', name))
    if (pages.length > 1) says.append(node('small', '', page.path))
    thumb.append(says)
    thumb.onclick = () => { opened = opened === p.id ? null : p.id; side = p.shot ? 'element' : 'page'; drawPicks(); $('pick-list').children[picks.indexOf(p)]?.querySelector('.thumb').focus() }
    const del = node('button', 'fdel', '✕')
    del.type = 'button'
    del.title = 'Remove'
    del.setAttribute('aria-label', `Remove ${name}`)
    del.disabled = filing
    del.onclick = async () => {
      const at = picks.indexOf(p)
      for (const b of $('pick-list').querySelectorAll('.fdel')) b.disabled = true
      await ask('qa.draft.remove', { part: p.id })
      await refreshPicks()
      ;($('pick-list').querySelectorAll('.fdel')[Math.min(at, draft.picks.length - 1)] ?? $('pick')).focus()
    }
    row.append(thumb, del)
    li.append(row)
    if (opened === p.id && small) {
      const both = p.shot && page?.shot
      li.append(Object.assign(node('img', 'big'), { alt: `Screenshot of ${side === 'element' ? name : 'the page'}`, src: dataUrl(side === 'page' && page?.shot ? page.shot : small) }))
      if (both) {
        const tabs = node('div', 'tabs')
        tabs.setAttribute('role', 'tablist')
        for (const [is, label] of [['element', 'Element'], ['page', 'Page']]) {
          const b = node('button', '', label)
          b.type = 'button'
          b.setAttribute('role', 'tab')
          b.setAttribute('aria-selected', String(side === is))
          b.onclick = () => { side = is; drawPicks() }
          tabs.append(b)
        }
        li.append(tabs)
      }
    }
    return li
  }))
  $('pick-list').hidden = !picks.length
  $('pick').disabled = filing || picks.length >= MAX_ELEMENTS
  $('pick-text').textContent = picks.length ? 'Select another element' : 'Select an element'
  $('pick-sub').textContent = picks.length >= MAX_ELEMENTS ? `${MAX_ELEMENTS} is the most` : 'on any page'
  $('shot-note').hidden = !draft.noShots
  $('shot-note').textContent = draft.noShots === 'permission' ? 'No screenshot. Allow it in Atelier under Sites.' : 'No screenshot could be taken.'
  const n = draft.errors.length
  $('inc-errors-text').textContent = `Include ${n} page error${n === 1 ? '' : 's'}`
  $('errors-row').hidden = !n
  $('html-row').hidden = !picks.some((p) => p.selection?.html)
}

$('pick').onclick = async () => { await save(); tell('pick') }

/* ---------------------------------------------------- kept as it is written */

const formNow = () => ({
  kind: new FormData($('form')).get('kind'), priority: $('priority').value, description: $('desc').value, height: $('desc').offsetHeight,
  projectId: $('project').value, html: $('inc-html').checked, errors: $('inc-errors').checked,
})
let saving = 0
/** The page under this can be left at any moment, and the form goes with it. */
const save = () => { clearTimeout(saving); return ask('qa.draft.save', { form: formNow() }) }
for (const t of ['input', 'change']) $('form').addEventListener(t, () => { if (init && !filing) { clearTimeout(saving); saving = setTimeout(save, 250) } })
addEventListener('pagehide', () => { if (init && !filing) save() })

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
const previewOf = (file) => (/^image\/(png|jpeg|webp|gif|avif)$/.test(file.type) ? URL.createObjectURL(file) : '')
/** One of them, kept with the ticket. Not being able to is no reason to refuse it: it is still on the form. */
const keepFile = async (f) => {
  const r = await read(f.file).catch(() => null)
  if (r && files.includes(f)) await ask('qa.draft.file', { id: f.id, file: { ...r, at: f.file.lastModified, note: f.note } })
}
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
    else {
      const f = { id: `${Date.now()}-${crypto.randomUUID()}`, file, preview: previewOf(file), note: '' }
      files.push(f)
      keepFile(f)
    }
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
    say.onchange = () => keepFile(f)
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
      ask('qa.draft.remove', { part: `file/${f.id}` })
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
  if (!description && !draft.picks.some((p) => p.selection) && !files.length) return fail('Say something about it, or press the microphone.')
  const reporterName = $('name-row').hidden ? undefined : $('name').value.trim()
  if (reporterName !== undefined) chrome.storage.local.set({ qaReporterName: reporterName })
  const busy = (on) => {
    filing = on
    $('submit').disabled = on
    $('submit').textContent = !on ? 'File ticket' : files.length ? 'Uploading…' : 'Filing…'
    drawFiles()
    drawPicks()
  }
  clearTimeout(saving)
  busy(true)
  rec?.stop()
  let sent
  try {
    sent = await Promise.all(files.map(async (f) => ({ ...(await read(f.file)), note: f.note.trim() })))
  } catch (err) {
    busy(false)
    return fail(err.message)
  }
  // The pictures, the elements and the addresses are the worker's own: it adds them.
  const res = await ask('qa.submit', {
    projectId,
    ticket: {
      kind: new FormData($('form')).get('kind'), priority: $('priority').value, description,
      html: $('inc-html').checked, errors: $('inc-errors').checked, files: sent, ...(reporterName ? { reporterName } : {}),
    },
  })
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
