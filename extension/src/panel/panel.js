/**
 * The popup behind the toolbar icon.
 *
 * Its whole job is the one or two things that need a person *right now*, on the
 * page they are looking at. A popup closes the moment it loses focus, so it is
 * not where a recording is driven from and not where anything is read at
 * length: the control panel over the page carries the recording, and the
 * dashboard carries everything else.
 *
 * Which is why this lists only the workflows recorded on the current site. A list you have to
 * scan past to find the two entries that apply to where you are standing is a
 * list that costs more than it gives.
 */

import { BACKEND, agree, callDaemon, hasAgreed, nobodySignedIn, unreachable } from '../backend.js'
import { hostMatches, projectLabel, toMatchPattern } from '../qa/shared.js'

const $ = (id) => document.getElementById(id)

const els = {
  offline: $('offline'),
  offlineWhy: $('offline-why'),
  retry: $('retry'),
  accessSection: $('access-section'),
  accessTitle: $('access-title'),
  accessAllow: $('access-allow'),
  hereLabel: $('here-label'),
  here: $('here'),
  hereEmpty: $('here-empty'),
  record: $('record'),
  recordLabel: $('record-label'),
  recordLive: $('record-live'),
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
$('said').onclick = () => { $('said').hidden = true }

/**
 * Drawn on the web page, under the popup: a popup cannot draw outside its own
 * window. Runs inside the page, so it may use nothing from this file. It is not
 * under #atelier-root, so the step executor skips #atelier-toast by name.
 */
function pageToast(message, bad) {
  document.getElementById('atelier-toast')?.remove()
  const el = document.createElement('div')
  el.id = 'atelier-toast'
  el.setAttribute('role', bad ? 'alert' : 'status')
  el.textContent = message
  el.style.cssText = 'all:initial;position:fixed;z-index:2147483647;right:12px;top:min(556px,calc(100vh - 60px));' +
    'box-sizing:border-box;width:380px;padding:11px 14px;border-radius:10px;cursor:pointer;text-align:center;' +
    'font:13px/1.4 system-ui,sans-serif;color:#fff;box-shadow:0 8px 24px rgba(0,0,0,.35);background:' + (bad ? '#b93227' : '#191815')
  el.onclick = () => el.remove()
  document.documentElement.append(el)
  setTimeout(() => el.remove(), bad ? 8000 : 4000)
}

/** What just happened. */
async function said(message, bad = false) {
  clearTimeout(saidTimer)
  els.said.hidden = true
  try {
    await chrome.scripting.executeScript({ target: { tabId: activeTab.id }, func: pageToast, args: [message, bad] })
  } catch {
    // A browser settings page, the web store, or no tab: nothing to draw on.
    els.said.textContent = message
    els.said.className = bad ? 'said bad' : 'said'
    els.said.hidden = false
    if (!bad) saidTimer = setTimeout(() => { els.said.hidden = true }, 4000)
  }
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

/** One workflow recorded on this site: its name, a word only when something is
 *  off, and the one button that runs it. Everything else is on its own page. */
function workflowRow(w) {
  const li = document.createElement('li')
  li.className = `wf row status-${w.status}`

  const head = document.createElement('button')
  head.className = 'wf-head'
  head.onclick = () => {
    openWorkflow = w.name
    renderWorkflow()
    setView('wf')
  }
  const name = document.createElement('span')
  name.className = 'wf-name'
  name.textContent = w.name
  head.append(name)
  const chip = chipFor(w)
  if (chip) head.append(chip)
  li.append(head)

  if (w.status !== 'draft' && w.status !== 'disabled') {
    const test = document.createElement('button')
    test.className = 'play'
    test.title = 'Test run'
    test.setAttribute('aria-label', `Test run ${w.name}`)
    test.textContent = '▶'
    test.onclick = () => runWorkflow(test, w)
    li.append(test)
  }
  li.append(Object.assign(document.createElement('span'), { className: 'chev', textContent: '›' }))
  return li
}

function runWorkflow(button, w) {
  return w.status === 'draft'
    ? act(button, `"${w.name}" is active — your agent can call it now.`, '/api/workflows.activate', { name: w.name })
    : act(button, `Test run of "${w.name}" started.`, '/api/workflows.test', { name: w.name })
}

/** The workflow whose page is open, and the list it is looked up in. */
let openWorkflow = null
let workflows = []

function renderWorkflow() {
  const w = workflows.find((x) => x.name === openWorkflow)
  if (!w) return
  TITLES.wf = w.name
  $('wf-info').textContent = `${w.steps} ${w.steps === 1 ? 'step' : 'steps'} ${w.produces && w.produces !== 'none' ? ` · produces ${w.produces}` : ''}`
  const run = $('wf-run')
  run.hidden = w.status === 'disabled'
  run.textContent = w.status === 'draft' ? 'Activate' : 'Test run'
  run.onclick = () => runWorkflow(run, w)
  // Repointing needs the page open, and the page is open.
  const steps = w.health?.degraded ?? []
  $('wf-fix-section').hidden = steps.length === 0
  $('wf-fix').replaceChildren(...steps.map((s) => repointRow(w, s)))
  $('wf-open').onclick = () => openDashboard(`#workflow/${encodeURIComponent(w.name)}`)
}

/** One decaying step, and the one thing worth doing about it. */
function repointRow(workflow, step) {
  const row = document.createElement('li')
  row.className = 'row'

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
    chip.textContent = 'Draft'
    return chip
  }
  if (w.status === 'disabled') {
    chip.classList.add('chip-off')
    chip.textContent = 'Off'
    return chip
  }
  const health = w.health?.state
  if (health === 'fragile' || health === 'degraded') {
    chip.classList.add(`chip-${health}`)
    chip.textContent = health === 'fragile' ? 'About to break' : 'Decaying'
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
    [...denied],
    (state.workflows ?? []).map((w) => [
      w.name, w.status, w.steps, w.produces, w.origins,
      w.health?.state, (w.health?.degraded ?? []).map((d) => d.stepId),
    ]),
  ])
  if (signature === drawn) return
  drawn = signature
  // Only a missing daemon empties the popup. A browser that has not attached can
  // still be read and set up, so it gets a strip above the page.
  offlineNow = !daemonUp
  $('unattached').hidden = !daemonUp || attached
  paint()
  if (!daemonUp) {
    els.offlineWhy.textContent = whyNot || 'The server cannot be reached. This will reconnect on its own.'
  }

  // Only the site in front of you. The others are on the dashboard.
  const all = state.workflows ?? []
  const mine = here ? all.filter((w) => (w.origins ?? []).includes(here)) : []

  workflows = all
  paintAccess()
  renderWorkflow()
  els.hereLabel.textContent = here ? `On ${hostOf(here)}` : 'This site'
  els.here.hidden = mine.length === 0
  els.here.replaceChildren(...mine.map(workflowRow))
  els.hereEmpty.hidden = mine.length > 0
  els.hereEmpty.textContent = here
    ? 'Nothing recorded on this site yet.'
    : 'Open the site you want to automate, then record.'

  renderSites()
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
      `${n} step${n === 1 ? '' : 's'} so far. Open the controls with the orange A on the page.`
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
  throughWorker = false
  await refresh()
}

function openDashboard(hash) {
  chrome.tabs.create({ url: `${BACKEND}/${hash ?? ''}` })
}

/* ----------------------------------------------------------- the daemon */

/**
 * The popup asks the daemon directly, and asks the worker when it cannot.
 *
 * Directly first, because that is the honest way round: the popup is an
 * extension page with host permission for the daemon, and routing its reads
 * through the service worker used to mean a sleeping or wedged worker made the
 * popup claim the daemon was down — an MV3 listener that returns `true`
 * without calling sendResponse hangs the caller forever, with no error
 * anywhere. The worker is needed to *drive* a browser; it is not needed to
 * *describe* one.
 *
 * The fallback exists because the worker has one thing this page does not: a
 * connection it is already holding. Where a document's own request is
 * refused — by a browser policy, an enterprise rule, an extension that filters
 * requests — the worker's is usually not, so the popup has somewhere to go
 * rather than going quiet. It costs one message hop on a path that was already
 * failing.
 *
 * Only a *transport* failure falls back. An error the daemon itself returned is
 * an answer, and asking a second time down a different road would not change it.
 */
/** Set once the direct road is known not to work, for this popup's lifetime. */
let throughWorker = false

/** Why the last direct request got no answer, shown when the daemon cannot be reached. */
let whyNot = ''

async function direct(path, body) {
  const res = await callDaemon(path, { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), timeout: 8000 })
  const payload = await res.json()
  if (payload.ok === false) {
    // The daemon answered, and the answer was no. Marked so the caller knows
    // not to go looking for a second opinion. Being signed out is such an answer
    // too, and callDaemon has already said it.
    const said = new Error(payload.error || 'daemon error')
    said.fromDaemon = true
    throw said
  }
  return payload.result
}

async function throughTheWorker(path, body) {
  const res = await worker({ t: 'panel.daemon', path, body }, 12000)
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
    whyNot = unreachable(e)
    // Could not get a request out at all. Once is enough to stop trying.
    throughWorker = true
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

// Everything this site is used for, in one prompt. Read without awaiting, to keep the click.
els.accessAllow.onclick = () => {
  const host = hostOf(here)
  const site = siteList().find(([h]) => h === host)?.[1]
  allowSite(host, site?.need.length ? site.need : (site?.patterns ?? [`${here}/*`]))
}

/*
 * Exploring. Chrome will not make the debugger permission optional, so the
 * person's say is a setting the extension keeps: on until they turn it off here.
 */
let activeTab = null
async function renderExplore() {
  const sum = await worker({ t: 'panel.explore.status', tabId: activeTab?.id })
  const on = sum?.allowed === true
  const tabs = sum?.tabs ?? 0
  $('explore-text').textContent = on && tabs
    ? `${tabs} ${tabs === 1 ? 'tab' : 'tabs'} open`
    : 'Let your agent open and use any tab'
  $('explore-on').checked = on
  $('explore-close').hidden = !on || tabs === 0
  // The tab you are looking at: hand it over, or take it back. One at a time, here.
  const web = /^https?:/i.test(activeTab?.url || '')
  const cur = sum?.current
  $('explore-this').hidden = !(on && web && cur)
  $('explore-adopt').hidden = !(cur && !cur.owned)
  $('explore-release').hidden = !(cur && cur.adopted)
  $('explore-this-text').textContent = cur?.adopted ? 'The agent is using this tab' : cur?.owned ? 'The agent opened this tab' : 'This tab'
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
$('explore-on').onchange = async () => {
  await worker({ t: 'panel.explore.set', on: $('explore-on').checked })
  renderExplore()
}
$('explore-close').onclick = async () => {
  await worker({ t: 'panel.explore.closeAll' })
  renderExplore()
}
/**
 * Once the daemon has accounts, this browser is somebody's. Until it is signed
 * in the popup shows the form and nothing else: there is no project to describe.
 * Drawn from the HTML, not rebuilt, so a click and a half-typed password survive
 * the two-second poll.
 */
function showSignIn(on) {
  const appeared = on && !(ready && signedOut)
  ready = true
  signedOut = on
  // Signing in again starts at the front, not on whatever page was left open.
  if (on) view = 'home'
  paint()
  if (appeared && !mustAgree) {
    $('signin-email').focus()
    // This popup closes while Google is open, so what went wrong there is waiting to be said.
    chrome.storage.session.get('googleProblem').then(({ googleProblem }) => {
      if (!googleProblem) return
      $('signin-err').textContent = googleProblem
      chrome.storage.session.remove('googleProblem')
    })
  }
}

/** Nothing is asked of the daemon, and nobody can sign in, until this has been read and agreed to. */
let mustAgree = false
$('consent-go').onclick = async () => {
  await agree()
  mustAgree = false
  signedOut = false
  await refresh()
}

$('acct-signout').onclick = async () => {
  const res = await worker({ t: 'panel.logout' }, 6000)
  if (res?.error) return said(res.error, true)
  // Nothing of the last person's typing left.
  $('signin-email').value = ''
  $('signin-pass').value = ''
  throughWorker = false
  await refresh()
}

$('signin-google').onclick = async () => {
  $('signin-err').textContent = ''
  const res = await worker({ t: 'panel.google' }, 10 * 60_000)
  if (res?.ok) { throughWorker = false; return refresh() }
  $('signin-err').textContent = res?.error || 'Could not sign in'
  chrome.storage.session.remove('googleProblem')
}

$('signin-section').onsubmit = async (e) => {
  e.preventDefault()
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

/**
 * Read everything and draw it. One read at a time, and never an old answer: a caller that has
 * just signed in or pressed a button must not be handed a read that began before that, so it
 * gets the one after, and everybody who is waiting shares it.
 */
let refreshing = null
let queued = null
function refresh() {
  if (!refreshing) return (refreshing = readAll().finally(() => { refreshing = null }))
  return (queued ??= refreshing.catch(() => {}).then(() => { queued = null; return refresh() }))
}

async function readAll() {
  if (!(await hasAgreed())) {
    mustAgree = true
    return showSignIn(true)
  }
  renderExplore()
  renderSettings()
  try {
    // Who this is, asked first and of a route that answers without a session, so
    // being signed out is something the popup knows rather than something it
    // infers from a refusal.
    let status = null
    try { status = await daemon('/api/auth.status') } catch (e) { if (e?.signIn) status = { accounts: true, signedIn: null } }
    acctWho = status?.signedIn ?? null
    renderSettings()
    if (status?.accounts && !status.signedIn) {
      // Signed in while this was being asked: the read after this one is the true one.
      return showSignIn(await nobodySignedIn() || signedOut)
    }
    const o = await daemon('/api/overview')
    setReporter(o.role === 'reporter')
    notices = o.notifications ?? []
    renderNotices()
    ungranted = await missingAccess(o.workflows ?? [])
    render({ workflows: o.workflows }, true, o.browsers)
    showSignIn(false)
  } catch (e) {
    // The daemon is there and wants a person. That is not "not connected".
    if (e?.signIn) return showSignIn(true)
    throughWorker = false // ask directly again next time, rather than stay on a road that also failed
    render({ workflows: [] }, false, [])
  }
}

/* ---------------------------------------------------------------- views */

/** The ones in the bottom bar, then the pages opened from them. */
const TABS = ['home', 'qa', 'notices', 'sites', 'settings']
const VIEWS = [...TABS, 'wf']
const TITLES = { home: 'Workflows', wf: '', qa: 'Tickets', notices: 'Notifications', settings: 'Settings', sites: 'Sites' }
let view = 'home'
/** Where the back button on a sub-page goes. */
let from = 'settings'
let acctWho = null
let signedOut = false
/** Whether it is known yet that this browser may show anything. */
let ready = false
let offlineNow = false

/** The one place that decides what is on screen. */
function paint() {
  const sub = !TABS.includes(view)
  // Signed out, the login is the whole popup: no bar above it and none below.
  const gate = mustAgree ? 'consent' : signedOut ? 'signin' : offlineNow && view !== 'settings' ? 'offline' : null
  const open = ready && !signedOut
  for (const v of VIEWS) $(`view-${v}`).hidden = !open || !!gate || v !== view
  $('signin-section').hidden = gate !== 'signin'
  $('consent').hidden = gate !== 'consent'
  els.offline.hidden = gate !== 'offline'
  document.querySelector('.top').hidden = !open
  $('tabs').hidden = !open || sub
  $('back').hidden = !sub
  $('logo').hidden = sub
  $('title').textContent = TITLES[view]
  els.dashboardLink.hidden = sub || offlineNow
  $('record-section').hidden = !open || !!gate || view !== 'home'
  if (signedOut) {
    $('unattached').hidden = true
    $('said').hidden = true
    els.modal.hidden = true
  }
  for (const b of document.querySelectorAll('#tabs [data-view]')) b.setAttribute('aria-selected', String(b.dataset.view === view))
}

function setView(next) {
  if (next === 'account') next = 'settings'
  const to = VIEWS.includes(next) ? next : 'home'
  if (!TABS.includes(to) && TABS.includes(view)) from = view
  view = to
  if (TABS.includes(view)) chrome.storage.local.set({ popupView: view })
  $('content').scrollTop = 0
  paint()
  renderSettings()
  renderQa()
}
for (const b of document.querySelectorAll('#tabs [data-view]')) b.onclick = () => setView(b.dataset.view)
for (const b of document.querySelectorAll('[data-go]')) b.onclick = () => setView(b.dataset.go)
$('back').onclick = () => setView(from)

/** A reporter files and follows tickets and does nothing else, so Home is not theirs. */
function setReporter(on) {
  if (document.body.classList.contains('reporter') === on) return
  document.body.classList.toggle('reporter', on)
  if (on && ['home', 'wf'].includes(view)) setView('qa')
}

/* -------------------------------------------------------- notifications */

/** What agents told this person about tickets they filed, in any project. They answer on the dashboard. */
let notices = []
let noticeSig = ''

const ago = (iso) => {
  const m = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 60000))
  return m < 1 ? 'now' : m < 60 ? `${m}m` : m < 1440 ? `${Math.floor(m / 60)}h` : `${Math.floor(m / 1440)}d`
}

function renderNotices() {
  // Never under a click: the next read, two seconds on, draws it.
  if (pressing) return
  const sig = JSON.stringify(notices.map((n) => [n.id, n.read, n.reply, n.title, ago(n.createdAt)]))
  if (sig === noticeSig) return
  noticeSig = sig
  const unread = notices.filter((n) => !n.read).length
  $('notices-badge').hidden = !unread
  $('notices-badge').textContent = unread > 9 ? '9+' : String(unread)
  $('notices-all').hidden = !unread
  $('notices').hidden = !notices.length
  $('notices-empty').hidden = notices.length > 0
  $('notices').replaceChildren(...notices.map(noticeRow))
}

function noticeRow(n) {
  const make = (tag, textContent, more = {}) => Object.assign(document.createElement(tag), { textContent, ...more })
  const li = document.createElement('li')
  const open = make('button', '', { type: 'button', className: `notice-row${n.read ? '' : ' unread'}` })
  open.append(make('i', ''), make('b', n.title), make('time', ago(n.createdAt), { title: new Date(n.createdAt).toLocaleString() }),
    make('p', n.message), make('small', [n.ref, n.project, n.read ? '' : 'Unread'].filter(Boolean).join(' · ')))
  // Both go to the ticket on the dashboard, with what was said and the box to answer in on screen.
  const reply = make('button', 'Reply', { type: 'button', className: 'notice-reply' })
  reply.setAttribute('aria-label', `Reply about ${n.title}`)
  open.onclick = reply.onclick = async () => {
    open.disabled = reply.disabled = true
    // Read here, since the dashboard may have to ask for a sign-in first. Failing at it must not stop it opening.
    if (!n.read) await daemon('/api/notifications.seen', { id: n.id }).catch(() => {})
    const res = await worker({ t: 'qa.open', ref: n.ref, projectId: n.projectId, answer: true })
    if (res?.error) { open.disabled = reply.disabled = false; return said(res.error, true) }
    window.close()
  }
  li.append(open, n.reply ? make('p', `You: ${n.reply}`, { className: 'notice-mine' }) : reply)
  return li
}

$('notices-all').onclick = async () => {
  $('notices-all').disabled = true
  try { await daemon('/api/notifications.seen'); await refresh() } catch (e) { said(e.message, true) }
  $('notices-all').disabled = false
}

/* ------------------------------------------------------------------- QA */

let qa = null
let qaSig = ''

async function renderQa() {
  await readQa()
  await renderTickets()
}

async function readQa() {
  const s = await worker({ t: 'panel.qa.status' }, 4000)
  if (s?.error) return
  const sig = JSON.stringify(s) + here
  if (sig === qaSig) return
  qaSig = sig
  qa = s
  const projects = s.projects ?? []
  // Following tickets is all a reporter does here; everyone else has the dashboard.
  const reporter = projects.length > 0 && projects.every((p) => p.role === 'reporter')
  const badge = $('qa-badge')
  badge.hidden = !(reporter && s.unseen)
  badge.textContent = s.unseen > 9 ? '9+' : String(s.unseen || '')
  $('qa-on').checked = s.on
  renderSites()
  $('qa-off').hidden = !s.known || s.on
  $('qa-open-group').hidden = !reporter
  $('qa-unseen').hidden = !s.unseen
  $('qa-unseen').textContent = `${s.unseen} changed since you last looked`
}

/* ------------------------------------------------- this site's tickets */

let ticketSig = ''

/** The projects that list the site in front of you. */
const projectsHere = () =>
  here ? (qa?.projects ?? []).filter((p) => hostMatches(hostOf(here), p.domains ?? [])) : []

/** A supported site shows its tickets; any other offers to become one. */
async function renderTickets() {
  if (view !== 'qa' || !qa) return
  const host = here ? hostOf(here) : ''
  const mine = projectsHere()
  let tickets = null
  let failed = ''
  if (mine.length) {
    try {
      const lists = await Promise.all(mine.map((p) => daemon('/api/tickets.list', { projectId: p.id, host, limit: 30 })))
      tickets = lists.flatMap((l, i) => l.tickets.map((t) => ({ ...t, projectId: mine[i].id, project: mine.length > 1 ? projectLabel(mine[i], mine) : '' })))
    } catch (e) {
      failed = e.message
    }
  }
  const admin = (qa.projects ?? []).filter((p) => p.role === 'admin')
  const sig = JSON.stringify([host, qa.known, mine.length, admin.map((p) => p.id), failed, tickets?.map((t) => [t.projectId, t.ref, t.title, t.status, t.canDelete])])
  if (sig === ticketSig) return
  ticketSig = sig

  $('qa-list-section').hidden = !tickets
  $('qa-empty').hidden = !!tickets
  if (tickets) {
    $('qa-list-label').textContent = `On ${host}`
    $('qa-list').hidden = tickets.length === 0
    $('qa-list-empty').hidden = tickets.length > 0
    $('qa-list').replaceChildren(...tickets.map(ticketRow))
    return
  }
  const offer = qa.known && !!host && !mine.length
  $('qa-title').textContent = failed ? 'Tickets did not load'
    : !qa.known ? 'Tickets unavailable'
    : !host ? 'No website open'
    : 'Reporting is not enabled here'
  $('qa-intro').textContent = failed || (offer ? (admin.length ? host : `Ask an admin to add ${host}.`) : '')
  $('qa-add-site').hidden = !(offer && admin.length)
  const select = $('qa-project')
  select.hidden = !(offer && admin.length > 1)
  select.replaceChildren(...admin.map((p) => new Option(projectLabel(p, admin), p.id)))
}

function ticketRow(t) {
  const li = document.createElement('li')
  const open = document.createElement('button')
  open.type = 'button'
  open.className = 'row nav-row'
  const title = Object.assign(document.createElement('span'), { className: 'grow ticket-title', textContent: t.title })
  title.title = t.title
  title.append(Object.assign(document.createElement('small'), { textContent: [t.ref, t.status, t.project].filter(Boolean).join(' · ') }))
  open.append(title, Object.assign(document.createElement('span'), { className: 'chev', textContent: '›' }))
  open.onclick = async () => { await worker({ t: 'qa.open', ref: t.ref, projectId: t.projectId }); window.close() }
  li.append(open)
  // Only on a ticket this person filed and nobody has moved: the daemon says which.
  if (t.canDelete) {
    const drop = Object.assign(document.createElement('button'), { type: 'button', className: 'ghost tiny', textContent: 'Delete' })
    drop.setAttribute('aria-label', `Delete ${t.ref}`)
    drop.onclick = () => ask({
      title: `Delete ${t.ref}?`, body: 'The ticket, its screenshots and its files are removed for everyone.', confirm: 'Delete ticket',
      onConfirm: async () => {
        try {
          await daemon('/api/tickets.delete', { projectId: t.projectId, id: t.id })
          said(`${t.ref} was deleted.`)
        } catch (e) {
          said(e.message, true)
        }
        await renderTickets()
      },
    })
    li.append(drop)
  }
  return li
}

// The browser's permission is asked first, while the click still counts; then the team's list.
$('qa-add-site').onclick = async () => {
  const host = hostOf(here)
  const admin = (qa?.projects ?? []).filter((p) => p.role === 'admin')
  const project = admin.find((p) => p.id === $('qa-project').value) ?? admin[0]
  const button = $('qa-add-site')
  const allowed = await chrome.permissions.request({ origins: [toMatchPattern(host)] })
  button.disabled = true
  try {
    await daemon('/api/qa.domains.set', { projectId: project.id, domains: [...(project.domains ?? []), host] })
    if (allowed && denied.has(host)) await saveDenied(new Set([...denied].filter((d) => d !== host)))
    said(allowed ? `Reporting is enabled on ${host}.` : `${host} was added. Allow it under Sites to report from it.`)
    await afterAccess()
  } catch (e) {
    said(e.message, true)
  } finally {
    button.disabled = false
  }
}

const setQa = async (on) => { await worker({ t: 'panel.qa.set', on }); qaSig = ''; renderQa() }
$('qa-on').onchange = () => setQa($('qa-on').checked)
$('qa-enable').onclick = () => setQa(true)
$('qa-open').onclick = async () => { await worker({ t: 'qa.open' }); window.close() }

/* ---------------------------------------------------------- site access */

let sitesSig = ''
/** Sites this person has said no to. The browser does not remember a no, so the
 *  extension does: they are listed as denied and not asked about again. */
let denied = new Set()

/** Every site Atelier would use in this browser, what it is used for, what has to
 *  be asked for, and every permission pattern it can hold. */
function siteList() {
  const sites = new Map()
  const at = (host) => sites.get(host) ?? sites.set(host, { workflows: [], tickets: false, need: [], patterns: new Set() }).get(host)
  for (const w of workflows) {
    if (w.status === 'disabled') continue
    for (const origin of (w.origins ?? []).map(originOf).filter(Boolean)) {
      const site = at(hostOf(origin))
      site.workflows.push(w.name)
      site.patterns.add(`${origin}/*`)
      if (ungranted.includes(origin) && !site.need.includes(`${origin}/*`)) site.need.push(`${origin}/*`)
    }
  }
  const granted = new Set(qa?.granted ?? [])
  for (const d of (qa?.projects ?? []).flatMap((p) => p.domains ?? [])) {
    const site = at(d)
    site.tickets = true
    site.patterns.add(toMatchPattern(d))
    if (!granted.has(d)) site.need.push(toMatchPattern(d))
  }
  return [...sites].sort(([a], [b]) => a.localeCompare(b)).map(([host, s]) => [host, {
    ...s, patterns: [...s.patterns], state: denied.has(host) ? 'denied' : s.need.length ? 'pending' : 'allowed',
  }])
}

/** The notice on the Workflows page, for the site in front of you only. */
function paintAccess() {
  const host = here ? hostOf(here) : ''
  // Only where there is something to run: a site used for tickets alone is the Sites tab's business.
  const runnable = workflows.some((w) => w.status !== 'disabled' && (w.origins ?? []).includes(here))
  els.accessSection.hidden = !runnable || !(ungranted.includes(here) || denied.has(host))
  els.accessTitle.textContent = denied.has(host) ? 'Site access denied' : 'Site access needed'
}

function siteRow(host, site) {
  const li = document.createElement('li')
  li.className = 'site'
  const name = document.createElement('span')
  name.textContent = host
  const uses = [...site.workflows, ...(site.tickets ? ['ticket reporting'] : [])]
  // What the site is used for is there on hover, not on every row.
  name.title = `Used by ${uses.join(', ')}`
  li.append(name)
  const button = (label, kind, onclick) => {
    const b = Object.assign(document.createElement('button'), { className: `${kind} tiny`, textContent: label })
    b.setAttribute('aria-label', `${label} ${host}`)
    b.onclick = onclick
    li.append(b)
  }
  if (site.state === 'pending') button('Deny', 'ghost', () => denySite(host, site.patterns))
  if (site.state === 'allowed') {
    button('Remove', 'ghost', () => ask({
      title: `Remove access to ${host}?`,
      body: qa?.shots ? 'Screenshots will be turned off too.' : '',
      confirm: 'Remove access',
      onConfirm: () => denySite(host, site.patterns),
    }))
  } else {
    button('Allow', 'primary', () => allowSite(host, site.need.length ? site.need : site.patterns))
  }
  return li
}

function renderSites() {
  const sites = siteList()
  const tickets = sites.some(([, s]) => s.tickets)
  const sig = JSON.stringify([sites, tickets, qa?.shots])
  if (sig === sitesSig) return
  sitesSig = sig
  for (const state of ['pending', 'allowed', 'denied']) {
    const rows = sites.filter(([, s]) => s.state === state)
    $(`sites-${state}-section`).hidden = rows.length === 0
    $(`sites-${state}`).replaceChildren(...rows.map(([host, s]) => siteRow(host, s)))
  }
  const waiting = sites.filter(([, s]) => s.state === 'pending').length
  $('sites-badge').hidden = !waiting
  $('sites-badge').textContent = String(waiting)
  $('qa-none').hidden = sites.length > 0
  $('shots-section').hidden = !tickets
  $('qa-allow2').disabled = !!qa?.shots
  $('qa-allow2').textContent = qa?.shots ? 'Allowed' : 'Allow'
}

async function saveDenied(next) {
  denied = next
  await chrome.storage.local.set({ deniedSites: [...denied] })
}

/** Read the browser again and redraw what depends on it. */
async function afterAccess() {
  await worker({ t: 'panel.qa.sync' }, 8000)
  qaSig = ''
  drawn = null
  sitesSig = ''
  ticketSig = ''
  await refresh()
  await renderQa()
}

async function allowSite(host, origins) {
  // The first thing awaited: the request needs the click that is in progress.
  const ok = await chrome.permissions.request({ origins })
  const next = new Set(denied)
  if (ok) next.delete(host)
  else next.add(host)
  await saveDenied(next)
  said(ok ? `Atelier can now use ${host}.` : `Access to ${host} was denied.`, !ok)
  await afterAccess()
}

async function denySite(host, patterns) {
  await saveDenied(new Set(denied).add(host))
  // "All sites" would still reach a denied one, so it goes as well.
  for (const origin of [...patterns, ...(qa?.shots ? ['<all_urls>'] : [])]) {
    await chrome.permissions.remove({ origins: [origin] }).catch(() => {})
  }
  said(`Access to ${host} is denied.`)
  await afterAccess()
}

$('qa-allow2').onclick = async () => {
  const ok = await chrome.permissions.request({ origins: ['<all_urls>'] })
  said(ok ? 'Screenshots allowed.' : 'Screenshots were not allowed.', !ok)
  await afterAccess()
}

/* ------------------------------------------------------------- settings */

function renderSettings() {
  const name = acctWho ? acctWho.name || acctWho.email : ''
  $('acct-section').hidden = !acctWho
  $('acct-who').textContent = name
  $('acct-email').textContent = acctWho?.name ? acctWho.email ?? '' : ''
  $('acct-avatar').textContent = name.slice(0, 1).toUpperCase()
  $('acct-signout').hidden = !acctWho
  $('version').textContent = `Atelier ${chrome.runtime.getManifest?.().version ?? ''}`
}

function startPolling() {
  clearInterval(timer)
  // A few hundred bytes, only while the popup is open. The next round waits for the last.
  let busy = false
  timer = setInterval(async () => {
    if (busy) return
    busy = true
    try { await Promise.all([refresh(), renderQa()]) } finally { busy = false }
  }, 2000)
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

els.dashboardLink.href = `${BACKEND}/`
$('signin-forgot').href = `${BACKEND}/forgot`
$('consent-privacy').href = `${BACKEND}/privacy`
$('consent-host').textContent = new URL(BACKEND).host

;(async () => {
  // The tab in front, unless the page was opened for a particular one (?tab=<id>), which
  // is how it is looked at outside the toolbar, and how it is tested.
  const named = Number(new URLSearchParams(location.search).get('tab'))
  const [tab] = named ? [await chrome.tabs.get(named).catch(() => null)] : await chrome.tabs.query({ active: true, currentWindow: true })
  activeTab = tab ?? null
  here = originOf(tab?.url)
  denied = new Set((await chrome.storage.local.get('deniedSites')).deniedSites ?? [])
  const boot = await worker({ t: 'panel.hello' })
  recording = boot?.recording ?? null
  renderRecording()
  await refresh()
  const saved = (await chrome.storage.local.get('popupView')).popupView ?? 'home'
  setView(document.body.classList.contains('reporter') && saved === 'home' ? 'qa' : saved)
  startPolling()
})()
