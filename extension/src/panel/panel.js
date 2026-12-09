/**
 * The popup behind the toolbar icon.
 *
 * Its whole job is the one or two things that need a person *right now*, on the
 * page they are looking at. A popup closes the moment it loses focus, so it is
 * not where a recording is driven from and not where anything is read at
 * length: the control panel over the page carries the recording, and the
 * dashboard carries everything else.
 *
 * Which is why this lists only the workflows recorded on the current site, and
 * says how many live elsewhere rather than showing them. A list you have to
 * scan past to find the two entries that apply to where you are standing is a
 * list that costs more than it gives.
 */

import { candidates, getBackend, probe } from '../backend.js'

const $ = (id) => document.getElementById(id)

const els = {
  offline: $('offline'),
  offlineWhy: $('offline-why'),
  retry: $('retry'),
  accessSection: $('access-section'),
  access: $('access'),
  accessAllow: $('access-allow'),
  blockedSection: $('blocked-section'),
  blocked: $('blocked'),
  runningSection: $('running-section'),
  running: $('running'),
  hereLabel: $('here-label'),
  here: $('here'),
  hereEmpty: $('here-empty'),
  record: $('record'),
  recordLabel: $('record-label'),
  recordLive: $('record-live'),
  elsewhere: $('elsewhere'),
  dashboardLink: $('dashboard-link'),
  modal: $('modal'),
  modalTitle: $('modal-title'),
  modalBody: $('modal-body'),
  modalGo: $('modal-go'),
  modalStop: $('modal-stop'),
  said: $('said'),
}

let recording = null
/** Origins some workflow acts on that this browser has not been given. */
let ungranted = []
/** The origin of the tab the popup was opened over. The filter this whole
 *  screen is built around. */
let here = null
/** The port the daemon last reported being on, for when we could not probe. */
let lastPort = null
/** The server address set on the options page, or '' for this machine. */
let backendNow = ''

/* --------------------------------------------------------------- dialog */

/**
 * Atelier's own confirm.
 *
 * `window.confirm` blocks the extension's event loop, cannot be styled, and
 * — worst of all here — is raised by a document that is about to be destroyed,
 * because a popup closes when it loses focus. Its own element has none of those
 * problems.
 */
function ask({ title, body, confirm, onConfirm }) {
  els.modalTitle.textContent = title
  els.modalBody.textContent = body ?? ''
  els.modalBody.hidden = !body
  els.modalGo.textContent = confirm
  els.modal.hidden = false
  els.modalGo.onclick = async () => {
    els.modal.hidden = true
    await onConfirm()
  }
  els.modalStop.onclick = () => {
    els.modal.hidden = true
  }
}

/** A message that is not a question. Where `alert` used to be. */
function tell(title, body) {
  ask({ title, body, confirm: 'OK', onConfirm: async () => {} })
  els.modalStop.hidden = true
  els.modalGo.onclick = () => {
    els.modal.hidden = true
    els.modalStop.hidden = false
  }
}

/* --------------------------------------------------------------- doing */

let saidTimer = null

/**
 * What just happened.
 *
 * Every button in here used to do its work behind a `finally { refresh() }` and
 * report nothing at all — so a request that failed, for any reason, was
 * indistinguishable from a button that was not wired up. "Nothing happens" was
 * the *only* thing the popup could say, and it said it whether the daemon had
 * refused, the browser had, or the job had simply gone back to being blocked.
 */
function said(message, bad = false) {
  clearTimeout(saidTimer)
  els.said.textContent = message
  els.said.className = bad ? 'said bad' : 'said'
  els.said.hidden = false
  // A failure stays until something else happens; a success gets out of the way.
  if (!bad) saidTimer = setTimeout(() => { els.said.hidden = true }, 4000)
}

/**
 * Run one action, and account for it.
 *
 * `done` is the words for the success case, because "it worked" is worth saying
 * when the visible result of resuming a job is often that it goes straight back
 * to being blocked — which looks exactly like nothing.
 */
async function act(button, done, path, body) {
  button.disabled = true
  try {
    await daemon(path, body)
    said(done)
  } catch (e) {
    said(e.message, true)
  } finally {
    button.disabled = false
    await refresh()
  }
}

/* --------------------------------------------------------------- render */

function jobCard(job, { alert = false } = {}) {
  const li = document.createElement('li')
  li.className = `card${alert ? ' alert' : ''}`

  const title = document.createElement('div')
  title.className = 'card-title'
  title.textContent = job.workflowName + (job.isTest ? ' · test run' : '')
  li.append(title)

  const sub = document.createElement('div')
  sub.className = 'card-sub'
  sub.textContent = alert
    ? job.blockedReason || 'Paused.'
    : `Step ${job.stepIndex + 1} of ${job.stepCount}`
  li.append(sub)

  if (alert) {
    const actions = document.createElement('div')
    actions.className = 'actions'

    const resume = document.createElement('button')
    resume.className = 'primary'
    resume.textContent = 'Resume'
    // Retries the step it stopped on, so "I fixed it" is the whole interaction —
    // and says so, because a job that resumes into the same obstacle parks
    // again, which on screen is indistinguishable from a button doing nothing.
    resume.onclick = () =>
      act(resume, `Resumed ${job.workflowName} at step ${job.stepIndex + 1}.`, '/api/jobs.resume', {
        id: job.id,
      })

    const cancel = document.createElement('button')
    cancel.className = 'ghost'
    cancel.textContent = 'Cancel'
    cancel.onclick = () =>
      act(cancel, `Cancelled ${job.workflowName}.`, '/api/jobs.cancel', { id: job.id })

    actions.append(resume, cancel)
    li.append(actions)
  } else {
    const bar = document.createElement('div')
    bar.className = 'bar'
    const fill = document.createElement('i')
    fill.style.width = `${job.stepCount ? (job.stepIndex / job.stepCount) * 100 : 0}%`
    bar.append(fill)
    li.append(bar)
  }
  return li
}

/** One workflow recorded on this site. The row opens its page on the dashboard;
 *  the two buttons are the things worth doing without leaving the browser. */
function workflowRow(w) {
  const li = document.createElement('li')
  li.className = `wf status-${w.status}`

  const head = document.createElement('button')
  head.className = 'wf-head'
  head.title = 'Open this workflow on the dashboard'
  head.onclick = () => openDashboard(`#workflow/${encodeURIComponent(w.name)}`)

  const name = document.createElement('span')
  name.className = 'wf-name'
  name.textContent = w.name
  head.append(name)

  // One chip, and only when it is not the ordinary case. A row of badges saying
  // "active · healthy · 12 runs" is a row nobody reads.
  const chip = chipFor(w)
  if (chip) head.append(chip)
  li.append(head)

  const meta = document.createElement('div')
  meta.className = 'wf-meta'
  meta.textContent = `${w.steps} steps · produces ${w.produces}`
  li.append(meta)

  const actions = document.createElement('div')
  actions.className = 'actions'

  if (w.status === 'draft') {
    const go = document.createElement('button')
    go.className = 'primary'
    go.textContent = 'Activate'
    go.onclick = () => act(go, `"${w.name}" is active — your agent can call it now.`,
      '/api/workflows.activate', { name: w.name })
    actions.append(go)
  }

  if (w.status !== 'disabled') {
    const test = document.createElement('button')
    test.className = 'ghost'
    test.textContent = 'Test run'
    test.title = 'Run it with the values it was recorded with'
    test.onclick = () => act(test, `Test run of "${w.name}" started — watch it above.`,
      '/api/workflows.test', { name: w.name })
    actions.append(test)
  }

  li.append(actions)

  // Repointing has to happen here and nowhere else: it needs the page open, and
  // the page is open. Only the steps that are actually decaying get a control —
  // listing twenty healthy ones to reach the two that moved is not help.
  for (const step of w.health?.degraded ?? []) {
    li.append(repointRow(w, step))
  }
  return li
}

/** One decaying step, and the one thing worth doing about it. */
function repointRow(workflow, step) {
  const row = document.createElement('div')
  row.className = 'step-row'

  const label = document.createElement('span')
  label.className = 'step-note'
  label.textContent = step.note
  label.title = step.detail

  const fix = document.createElement('button')
  fix.className = 'ghost tiny'
  fix.textContent = 'Repoint'
  fix.title = 'Point this one step at the element it should use now. Nothing else changes.'
  fix.onclick = async () => {
    fix.disabled = true
    const res = await worker({
      t: 'panel.step.repoint',
      workflowName: workflow.name,
      stepId: step.stepId,
      stepNote: step.note,
    })
    fix.disabled = false
    if (res?.error) return tell('Could not start', res.error)
    // The panel over the page takes it from here, and this window is about to
    // lose focus anyway.
    window.close()
  }

  row.append(label, fix)
  return row
}

function chipFor(w) {
  const chip = document.createElement('span')
  chip.className = 'chip'
  if (w.status === 'draft') {
    chip.classList.add('chip-go')
    chip.textContent = 'not active yet'
    return chip
  }
  if (w.status === 'disabled') {
    chip.classList.add('chip-off')
    chip.textContent = 'disabled'
    return chip
  }
  const health = w.health?.state
  if (health === 'fragile' || health === 'degraded') {
    chip.classList.add(`chip-${health}`)
    chip.textContent = health === 'fragile' ? 'about to break' : 'decaying'
    return chip
  }
  return null
}

/**
 * What the last render drew, so an identical one can be skipped.
 *
 * This is the whole of the "buttons do nothing" bug. A click is a mousedown and
 * a mouseup on the *same* element; destroy that element in between and the
 * browser fires `click` on the nearest common ancestor instead, so a handler on
 * the button never runs — silently, with no error to see. render() ran on a
 * 2-second poll, on every state push, and on window focus, which fires the
 * moment you click into a popup that did not have focus. Every button it draws
 * was being swapped out from under the click meant for it. Record and Retry
 * always worked because they are written in the HTML and never replaced.
 *
 * So: only touch the DOM when it would look different.
 */
let drawn = null

/**
 * And never rebuild while a button is being pressed.
 *
 * The signature above stops the *needless* redraws, which is the common case.
 * This covers the rest: a state that genuinely changed — a running job
 * advancing a step — would otherwise still be entitled to redraw in the middle
 * of a press, and lose that click the same way. So a frame that arrives during
 * one is held, and drawn once the click has been dispatched.
 */
let pressing = false
let held = null

document.addEventListener('pointerdown', () => {
  pressing = true
})

document.addEventListener('pointerup', () => {
  pressing = false
  // After the click, not before. pointerup, mouseup and click are one sequence,
  // so redrawing anywhere inside it costs the click regardless.
  setTimeout(() => {
    const next = held
    held = null
    if (next) render(...next)
  }, 0)
})

function render(state, daemonUp, browsers = []) {
  if (pressing) {
    held = [state, daemonUp, browsers]
    return
  }
  // Two different failures, two different fixes. Conflating them is what made
  // the old banner give the wrong instruction most of the time.
  const attached = browsers.length > 0

  const signature = JSON.stringify([
    daemonUp,
    attached,
    here,
    ungranted,
    (state.jobs ?? []).map((j) => [j.id, j.status, j.stepIndex, j.stepCount, j.blockedReason, j.isTest]),
    (state.workflows ?? []).map((w) => [
      w.name, w.status, w.steps, w.produces, w.origins,
      w.health?.state, (w.health?.degraded ?? []).map((d) => d.stepId),
    ]),
  ])
  if (signature === drawn) return
  drawn = signature
  els.offline.hidden = daemonUp && attached
  if (!daemonUp) {
    els.offlineWhy.textContent = backendNow
      ? `${whyNot || `No daemon at ${backendNow}.`} Check the address in Server settings. (extension ${chrome.runtime.getManifest?.().version ?? '?'})`
      : 'No daemon on 127.0.0.1. Start it, and this will reconnect.'
  } else if (!attached) {
    els.offlineWhy.textContent =
      'The daemon is running, but this browser has not attached. Reload Atelier at chrome://extensions.'
  }

  els.accessSection.hidden = ungranted.length === 0
  els.access.replaceChildren(
    ...ungranted.map((o) => {
      const li = document.createElement('li')
      li.textContent = hostOf(o)
      return li
    }),
  )
  els.accessAllow.textContent = ungranted.length === 1 ? 'Allow this site' : `Allow ${ungranted.length} sites`

  const blocked = state.jobs.filter((j) => j.status === 'blocked')
  const running = state.jobs.filter((j) => j.status === 'running' || j.status === 'queued')

  els.blockedSection.hidden = blocked.length === 0
  els.blocked.replaceChildren(...blocked.map((j) => jobCard(j, { alert: true })))

  els.runningSection.hidden = running.length === 0
  els.running.replaceChildren(...running.map((j) => jobCard(j)))

  const all = state.workflows ?? []
  const mine = here ? all.filter((w) => (w.origins ?? []).includes(here)) : []
  const others = all.length - mine.length

  els.hereLabel.textContent = here ? `On ${hostOf(here)}` : 'On this page'
  els.here.replaceChildren(...mine.map(workflowRow))
  els.hereEmpty.hidden = mine.length > 0
  els.hereEmpty.textContent = here
    ? 'Nothing recorded on this site yet.'
    : 'Open the site you want to automate, then record.'

  // A count, not a list. Managing what is not in front of you is the
  // dashboard's job, and saying how much there is keeps the filter honest.
  els.elsewhere.textContent = others
    ? `${others} more workflow${others === 1 ? '' : 's'} elsewhere in this project`
    : ''
}

const hostOf = (origin) => {
  try {
    return new URL(origin).host
  } catch {
    return origin
  }
}

function renderRecording() {
  const on = !!recording
  els.record.classList.toggle('recording', on)
  els.record.disabled = on
  els.recordLabel.textContent = on
    ? `Recording ${recording.name ? `“${recording.name}”` : '— name it in the page'}`
    : 'Record a workflow'
  els.recordLive.hidden = !on
  if (on) {
    const n = recording.steps?.length ?? 0
    els.recordLive.textContent =
      `${n} step${n === 1 ? '' : 's'} so far. The control panel is over the page — ` +
      'the orange A in the corner opens it.'
  }
}

/* --------------------------------------------------------------- events */

/**
 * Start recording, and get out of the way.
 *
 * The popup closes immediately and the workflow is named in the page, because
 * a popup dies the moment it loses focus and the very next thing anybody does
 * after pressing this is look at the page. Asking for a name here meant the
 * question and the thing it is about were never on screen together.
 *
 * The site permission is requested from here, though: `permissions.request`
 * needs a user gesture, and this click is the last one Atelier gets.
 */
els.record.onclick = async () => {
  if (recording) return
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
  const origin = originOf(tab?.url)
  if (!origin) {
    return tell(
      'Nothing to record here',
      'Open the site you want to automate in this tab, then press Record again.',
    )
  }

  const pattern = `${origin}/*`
  const granted =
    (await chrome.permissions.contains({ origins: [pattern] })) ||
    (await chrome.permissions.request({ origins: [pattern] }))
  if (!granted) {
    return tell(
      'Atelier needs this site',
      `Recording on ${hostOf(origin)} means being allowed to act on it later. Nothing else is requested.`,
    )
  }

  const res = await worker({ t: 'panel.record.start' })
  if (res?.error) return tell('Could not start recording', res.error)
  window.close()
}

const originOf = (url) => {
  try {
    const o = new URL(url).origin
    return o.startsWith('http') ? o : null
  } catch {
    return null
  }
}

els.retry.onclick = async () => {
  els.offlineWhy.textContent = 'Checking…'
  daemonPort = null
  await refresh()
}

function openDashboard(hash) {
  // Whatever the overview last said, when the popup could not find the port
  // itself. A link that silently does nothing is worse than a wrong port.
  const origin = daemonPort ?? lastPort
  if (!origin) return
  chrome.tabs.create({ url: `${origin}/${hash ?? ''}` })
}

/* ----------------------------------------------------------- the daemon */

/**
 * The popup asks the daemon directly, and asks the worker when it cannot.
 *
 * Directly first, because that is the honest way round: the popup is an
 * extension page with host permissions for 127.0.0.1, and routing its reads
 * through the service worker used to mean a sleeping or wedged worker made the
 * popup claim the daemon was down — an MV3 listener that returns `true`
 * without calling sendResponse hangs the caller forever, with no error
 * anywhere. The worker is needed to *drive* a browser; it is not needed to
 * *describe* one.
 *
 * The fallback exists because the worker has one thing this page does not: a
 * connection it is already holding. Where a document's request to loopback is
 * refused — by a browser policy, an enterprise rule, an extension that filters
 * requests — the worker's is usually not, so the popup has somewhere to go
 * rather than going quiet. It costs one message hop on a path that was already
 * failing.
 *
 * Only a *transport* failure falls back. An error the daemon itself returned is
 * an answer, and asking a second time down a different road would not change it.
 */
/** An origin, like the worker's: `http://127.0.0.1:7717`, or the configured backend. */
let daemonPort = null
/** Set once the direct road is known not to work, for this popup's lifetime. */
let throughWorker = false

/** The last reason a probe gave, shown when the daemon cannot be found. */
let whyNot = ''

async function findDaemon() {
  const backend = await getBackend()
  const all = candidates(backend)
  const list = daemonPort && all.includes(daemonPort) ? [daemonPort, ...all] : all
  for (const port of list) {
    const found = await probe(port)
    if (found.ok) return port
    whyNot = found.error
  }
  return null
}

async function direct(path, body) {
  if (!daemonPort) daemonPort = await findDaemon()
  if (!daemonPort) throw new Error('no daemon')
  const token = (await chrome.storage.local.get('session')).session
  const res = await fetch(`${daemonPort}${path}`, {
    method: 'POST',
    credentials: 'omit', // never the dashboard's cookie: see background.js

    headers: { 'content-type': 'application/json', ...(token ? { 'x-atelier-session': token } : {}) },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(4000),
  })
  const payload = await res.json()
  if (payload.ok === false) {
    // The daemon answered, and the answer was no. Marked so the caller knows
    // not to go looking for a second opinion. A 401 is such an answer too: it
    // means sign in, and asking the worker would only be refused the same way.
    const said = new Error(payload.error || 'daemon error')
    said.fromDaemon = true
    said.signIn = res.status === 401
    throw said
  }
  return payload.result
}

async function throughTheWorker(path, body) {
  const res = await worker({ t: 'panel.daemon', path, body }, 6000)
  if (!res || res.error) {
    const said = new Error(res?.error || 'the extension background did not answer')
    said.signIn = res?.signIn === true
    throw said
  }
  return res.result
}

async function daemon(path, body = {}) {
  if (throughWorker) return throughTheWorker(path, body)
  try {
    return await direct(path, body)
  } catch (e) {
    if (e?.fromDaemon) throw e
    // Could not get a request out at all. Once is enough to stop trying.
    throughWorker = true
    daemonPort = null
    return throughTheWorker(path, body)
  }
}

/* ------------------------------------------------ the service worker */

/**
 * Recording needs tabs and scripting, so it has to go through the worker. Every
 * call is bounded: a worker that accepts a message and never answers must not
 * be able to freeze a button.
 */
async function worker(msg, timeoutMs = 3000) {
  return Promise.race([
    chrome.runtime.sendMessage(msg).catch((e) => ({ error: String(e) })),
    new Promise((r) => setTimeout(() => r({ error: 'the extension background did not respond' }), timeoutMs)),
  ])
}

/* ------------------------------------------------------------ polling */

let timer = null

/**
 * The sites the project's workflows act on that this browser cannot reach yet.
 * A workflow that came in through an import carries its sites and not the
 * permission to use them, and a run would stop on its first step.
 */
async function missingAccess(workflows) {
  const wanted = new Set()
  for (const w of workflows) {
    if (w.status === 'disabled') continue
    for (const o of w.origins ?? []) {
      const origin = originOf(o)
      if (origin) wanted.add(origin)
    }
  }
  const missing = []
  for (const origin of wanted) {
    if (!(await chrome.permissions.contains({ origins: [`${origin}/*`] }))) missing.push(origin)
  }
  return missing.sort()
}

/**
 * One request for every missing site, so there is one browser prompt rather
 * than one per workflow. It is made before anything is awaited: a permission
 * request needs the click that is still in progress.
 */
els.accessAllow.onclick = () => {
  const origins = ungranted.map((o) => `${o}/*`)
  chrome.permissions
    .request({ origins })
    .then((ok) => {
      if (!ok) tell('Not allowed', 'Workflows on those sites will stop at their first step until they are.')
    })
    .finally(refresh)
}

/*
 * Exploring. Chrome will not make the debugger permission optional, so the
 * consent is a setting the extension keeps, off until this click.
 */
let activeTab = null
async function renderExplore() {
  const sum = await worker({ t: 'panel.explore.status', tabId: activeTab?.id })
  const on = sum?.allowed === true
  const tabs = sum?.tabs ?? 0
  $('explore-text').textContent = on
    ? tabs ? `Exploring: ${tabs} ${tabs === 1 ? 'tab' : 'tabs'} open` : 'Exploring is on'
    : 'Let your agent explore the web'
  $('explore-allow').hidden = on
  $('explore-off').hidden = !on
  $('explore-close').hidden = !on || tabs === 0
  // The tab you are looking at: hand it over, or take it back. One at a time, here.
  const web = /^https?:/i.test(activeTab?.url || '')
  const cur = sum?.current
  $('explore-this').hidden = !(on && web && cur)
  $('explore-adopt').hidden = !(cur && !cur.owned)
  $('explore-release').hidden = !(cur && cur.adopted)
  $('explore-this-text').textContent = cur?.adopted ? 'The agent is using this tab' : cur?.owned ? 'The agent opened this tab' : ''
}
$('explore-adopt').onclick = async () => {
  const r = await worker({ t: 'panel.explore.adopt', tabId: activeTab.id })
  if (r && r.ok === false) tell('Could not hand it over', r.error)
  renderExplore()
}
$('explore-release').onclick = async () => {
  await worker({ t: 'panel.explore.release', tabId: activeTab.id })
  renderExplore()
}
$('explore-allow').onclick = async () => {
  await worker({ t: 'panel.explore.set', on: true })
  renderExplore()
}
$('explore-close').onclick = async () => {
  await worker({ t: 'panel.explore.closeAll' })
  renderExplore()
}
$('explore-off').onclick = async () => {
  await worker({ t: 'panel.explore.set', on: false })
  renderExplore()
}

/**
 * Once the daemon has accounts, this browser is somebody's. Until it is signed
 * in the popup shows the form and nothing else: there is no project to describe.
 * Drawn from the HTML, not rebuilt, so a click and a half-typed password survive
 * the two-second poll.
 */
function showSignIn(on) {
  document.body.classList.toggle('signedout', on)
  $('signin-section').hidden = !on
  if (on) $('offline').hidden = true
}

// Signed out is a state with one button in it, not a form that is already open:
// the form is shown by the button, and stays shown while the poll goes round.
$('signin-show').onclick = () => {
  $('signin-prompt').hidden = true
  $('signin-form').hidden = false
  $('signin-email').focus()
}

/** Who this browser is signed in as, in the footer, with the way out. Hidden when
 *  the daemon has no accounts at all, because then there is nothing to sign out of. */
function showAccount(who) {
  $('account').hidden = !who
  $('account-name').textContent = who ? who.name || who.email : ''
}

$('signout').onclick = async (e) => {
  e.preventDefault()
  const res = await worker({ t: 'panel.logout' }, 6000)
  if (res?.error) return said(res.error, true)
  // Back to the single button, and nothing of the last person's typing left.
  $('signin-form').hidden = true
  $('signin-prompt').hidden = false
  $('signin-pass').value = ''
  throughWorker = false
  await refresh()
}

$('signin-go').onclick = async () => {
  $('signin-err').textContent = ''
  $('signin-go').disabled = true
  const res = await worker({ t: 'panel.login', email: $('signin-email').value, password: $('signin-pass').value }, 9000)
  $('signin-go').disabled = false
  if (res?.ok) {
    $('signin-pass').value = ''
    throughWorker = false
    return refresh()
  }
  $('signin-err').textContent = res?.error || 'Could not sign in'
}
$('signin-pass').onkeydown = (e) => { if (e.key === 'Enter') $('signin-go').click() }

async function refresh() {
  backendNow = await getBackend()
  renderExplore()
  try {
    // Who this is, asked first and of a route that answers without a session, so
    // being signed out is something the popup knows rather than something it
    // infers from a refusal.
    let status = null
    try { status = await daemon('/api/auth.status') } catch (e) { if (e?.signIn) status = { accounts: true, signedIn: null } }
    showAccount(status?.signedIn ?? null)
    if (status?.accounts && !status.signedIn) return showSignIn(true)
    const o = await daemon('/api/overview')
    lastPort = daemonPort ?? (o.port ? `http://127.0.0.1:${o.port}` : lastPort)
    ungranted = await missingAccess(o.workflows ?? [])
    render({ jobs: o.jobs, workflows: o.workflows }, true, o.browsers)
    // The port is discovered, so the link cannot be a static href — and when
    // the popup could not probe for it, the overview says which one answered.
    els.dashboardLink.href = `${daemonPort ?? lastPort}/`
    showSignIn(false)
  } catch (e) {
    // The daemon is there and wants a person. That is not "not connected".
    if (e?.signIn) return showSignIn(true)
    daemonPort = null
    render({ jobs: [], workflows: [] }, false, [])
  }
}

function startPolling() {
  clearInterval(timer)
  // Localhost, a few hundred bytes. Cheap enough that push would be a
  // complication rather than an optimisation.
  timer = setInterval(refresh, 2000)
}

/*
 * Refresh the moment the document becomes visible rather than waiting for the
 * next tick. A popup is destroyed when it closes, so this now mostly matters on
 * the first paint — but Chrome throttles timers hard in any document that is not
 * visible, and this is what stopped the popup looking frozen on changes made
 * while it was in the background.
 *
 * There was a `focus` listener here too, and it was the reliable half of the
 * lost-click bug: clicking into a popup that does not have focus fires `focus`
 * first, so every first click refreshed the list and then landed on a button
 * that no longer existed. It said nothing the poll does not already say two
 * seconds later.
 */
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') refresh()
})

// Keep listening for worker pushes — they arrive sooner than the next poll —
// but never depend on them.
chrome.runtime.onMessage.addListener((msg) => {
  if (msg.t === 'panel.state' || msg.t === 'panel.connection') refresh()
  if (msg.t === 'panel.recording') {
    recording = msg.recording
    renderRecording()
  }
})

;(async () => {
  // The tab in front, unless the page was opened for a particular one (?tab=<id>), which
  // is how it is looked at outside the toolbar, and how it is tested.
  const named = Number(new URLSearchParams(location.search).get('tab'))
  const [tab] = named ? [await chrome.tabs.get(named).catch(() => null)] : await chrome.tabs.query({ active: true, currentWindow: true })
  activeTab = tab ?? null
  here = originOf(tab?.url)
  const boot = await worker({ t: 'panel.hello' })
  recording = boot?.recording ?? null
  renderRecording()
  await refresh()
  startPolling()
})()

$('settings-link').onclick = (e) => { e.preventDefault(); chrome.runtime.openOptionsPage() }
