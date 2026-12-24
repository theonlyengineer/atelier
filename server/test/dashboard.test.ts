/**
 * The dashboard, in a real browser, against a real daemon.
 *
 * Splitting a page into tabs is only an improvement if it never hides the thing
 * you opened the page to find, and never moves under the reader while they are
 * reading. Both are easy to get wrong and neither is visible in a screenshot,
 * so both are pinned here.
 */
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.ATELIER_HOME = mkdtempSync(join(tmpdir(), 'atelier-dash-'))
const PORT = 7798

const CHROME = [
  process.env.CHROME_PATH,
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find((p) => p && existsSync(p))

const { startDaemon } = await import('../src/daemon.ts')
const repo = await import('../src/db/repo.ts')
const accounts = await import('../src/db/accounts.ts')

let stop: (() => void) | null = null
let browser: any = null
/** The signed-in admin's session, so the page and the direct requests below act as a person. */
let SESSION = ''
const contexts: any[] = []
const AUTH = () => ({ cookie: 'atelier_session=' + SESSION, 'x-atelier-ui': '1' })
const ADMIN = { email: 'admin@example.com', password: 'a long enough password' }

/** The project the signed-in admin is looking at: each person has their own. */
const adminActive = () => accounts.activeFor(accounts.accountForLogin(ADMIN.email)!.id)!
/** Look at a project, as the switcher would, keeping the daemon's own default in step. */
function showProject(id: string) {
  accounts.setActiveFor(accounts.accountForLogin(ADMIN.email)!.id, id)
  repo.setActiveProject(id)
}

/** A project the signed-in admin belongs to, as one they made would be. */
function ownProject(name: string, note?: string) {
  return accounts.createProjectFor(accounts.accountForLogin(ADMIN.email)!.id, name, note)
}

async function setupAccount() {
  const res = await fetch(`http://127.0.0.1:${PORT}/api/auth.setup`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Admin', ...ADMIN }),
  })
  SESSION = /atelier_session=([^;]+)/.exec(res.headers.get('set-cookie') ?? '')![1]!
}

before(async () => {
  const d = await startDaemon(PORT)
  stop = d.close

  // One workflow that has decayed, one waiting to be activated: the two states
  // the tabs and badges exist to surface.
  const decayed = repo.saveWorkflow({
    name: 'decayed-workflow',
    description: 'test',
    status: 'active',
    origins: ['https://a.test'],
    profileId: null,
    inputs: [],
    produces: 'none',
    steps: [
      {
        id: 'd1',
        kind: 'click',
        note: 'Click Export',
        timeoutMs: 15000,
        selectors: [
          { strategy: 'testid', value: '[data-testid="x"]', score: 98 },
          { strategy: 'xpath', value: '/html/body/button', score: 30 },
        ],
      },
    ],
  } as never)
  repo.recordStepMatch(decayed.id, 'd1', 'xpath', 30)

  repo.saveWorkflow({
    name: 'pending-workflow',
    description: 'test',
    status: 'draft',
    origins: ['https://b.test'],
    profileId: null,
    inputs: [],
    produces: 'image',
    steps: [
      { id: 'p1', kind: 'click', note: 'Click Go', timeoutMs: 15000, selectors: [{ strategy: 'id', value: '#g', score: 92 }] },
    ],
  } as never)

  await setupAccount()

  if (!CHROME) return
  const puppeteer = (await import('puppeteer-core')).default
  browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu'],
  })
  // Every page this file opens is the admin's, as if they had signed in.
  const newPage = browser.newPage.bind(browser)
  browser.newPage = async () => {
    const page = await newPage()
    await page.setCookie({ name: 'atelier_session', value: SESSION, url: `http://127.0.0.1:${PORT}/` })
    return page
  }
})

/**
 * Every page this suite opens, so a failing test cannot take the rest with it.
 *
 * A dashboard page holds an SSE connection for as long as it is open, and a
 * test that fails throws before its own page.close(). Six leaked pages is
 * Chrome's per-origin connection cap on HTTP/1.1, at which point the next
 * page load hangs for thirty seconds and fails — so one real failure presented
 * as six, with the five downstream ones pointing nowhere useful.
 */
const opened: any[] = []

after(async () => {
  for (const page of opened) {
    try {
      if (!page.isClosed()) await page.close()
    } catch {
      /* already gone */
    }
  }
  for (const c of contexts) { try { await c.close() } catch { /* gone */ } }
  await browser?.close()
  stop?.()
})

const skip = { skip: CHROME ? false : 'no Chrome on this machine' }

async function open() {
  const page = await browser.newPage()
  opened.push(page)
  await page.setViewport({ width: 1000, height: 900 })
  // networkidle would never fire: the dashboard holds an SSE connection open.
  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'domcontentloaded' })
  await page.waitForFunction(`document.querySelectorAll('.kpi').length > 0`, { timeout: 8000 })
  return page
}

const selected = (page: any) =>
  page.evaluate(`document.querySelector('[role="tab"][aria-selected="true"]')?.dataset.tab`)

test('the dashboard opens on the overview, which shows a little of everything', skip, async () => {
  const page = await open()
  assert.equal(await selected(page), 'overview')
  // The point of an overview is that the first screen answers the question
  // rather than asking which section you wanted.
  assert.equal(await page.evaluate(`document.querySelectorAll('.kpi').length`), 3)
  assert.ok(await page.evaluate(`!!document.querySelector('#chart-runs svg')`), 'a runs chart')
  // Scrollbars are the thin kind everywhere, including inside a drawer or a column.
  for (const sel of ['body', '.main', '#tk-board', '#tk-detail', '.nav']) {
    assert.equal(await page.evaluate(`getComputedStyle(document.querySelector(${JSON.stringify(sel)})).scrollbarWidth`), 'thin', sel)
  }
  assert.equal(await page.evaluate(`!!document.querySelector('#chart-donut')`), false, 'the outcomes chart only repeated the runs chart')
  assert.ok(await page.evaluate(`document.querySelectorAll('#ov-workflows .row').length > 0`), 'a workflow summary')
  assert.equal(
    await page.evaluate(`[...document.querySelectorAll('.main > [role="tabpanel"]')].filter(p => !p.hidden).length`),
    1,
  )
  await page.close()
})

test('what needs a human has its own Warnings page, with a count, and no other page carries it', skip, async () => {
  // The cards used to sit above every tab, so a page about tickets opened with an
  // agent's question and a parked job on top of it. They live on one tab now and
  // the sidebar says how many are waiting.
  const page = await open()
  for (const tab of ['overview', 'workflows', 'runs', 'assets', 'tickets']) {
    await page.evaluate(`location.hash = '#${tab}'`)
    await new Promise((r) => setTimeout(r, 100))
    const shown = await page.evaluate(
      `(() => { const el = document.querySelector('#attention > *'); return !!el && el.offsetHeight > 0 })()`,
    )
    assert.equal(shown, false, `the cards must not show on #${tab}`)
  }
  await page.evaluate(`location.hash = '#warnings'`)
  await new Promise((r) => setTimeout(r, 100))
  assert.equal(
    await page.evaluate(`(() => { const el = document.querySelector('#attention > *'); return !!el && el.offsetHeight > 0 })()`),
    true,
    'the cards show on the Warnings page',
  )
  assert.ok(Number(await page.evaluate(`document.getElementById('badge-warnings').textContent`)) >= 1, 'the tab counts them')
  await page.close()
})

test('a state is stated once, with the fix in one place', skip, async () => {
  // The old page reported a detached browser in a stat card, a banner and a
  // section — three sightings, no extra information, which teaches a reader
  // that none of the three is worth reading. The pill summarises; the band
  // carries the way to fix it; nothing else repeats either. The instructions
  // themselves live once, on Connect, where they can be followed step by step —
  // the band on the overview points there rather than restating them.
  const page = await open()
  await page.evaluate(`location.hash = '#warnings'`)
  const instructions = await page.evaluate(
    `document.body.innerText.split('chrome://extensions').length - 1`,
  )
  assert.equal(instructions, 0, 'the overview does not restate the install steps')
  assert.equal(
    await page.evaluate(`document.querySelectorAll('#attention [data-goto="connect"]').length`),
    1,
    'the band links to the one place the steps are',
  )
  assert.equal(
    await page.evaluate(`document.querySelectorAll('#attention > *').length`),
    1,
    'one attention card for one problem',
  )
  await page.close()
})

test('the sidebar carries the sections of one project and nothing else', skip, async () => {
  // It used to end in a status block reading ":7717 - up 33m - this browser".
  // Every part of that was either invariant, uninteresting, or already said
  // louder somewhere else: a detached browser is an attention card, which the
  // test above pins. What is left at the foot of the column is the version,
  // which is the one thing you genuinely cannot work out by looking.
  const page = await open()
  assert.equal(await page.evaluate(`!!document.querySelector('#sidestat')`), false)

  const tabs = (await page.evaluate(
    `[...document.querySelectorAll('.nav [data-tab]')].map(b => b.dataset.tab)`,
  )) as string[]
  assert.deepEqual(tabs, ['overview', 'workflows', 'runs', 'assets', 'apps', 'tickets', 'warnings', 'connect'])
  // Projects is the frame, not a section of one project, so it lives up in the
  // header beside the switcher.
  assert.equal(await page.evaluate(`!!document.querySelector('.head [data-tab="projects"]')`), true)
  assert.equal(await page.evaluate(`!!document.querySelector('.head .switcher')`), true)

  const version = await page.evaluate(`document.querySelector('.side-version').textContent`)
  assert.match(version as string, /^v\d/)
  // And not next to the wordmark, where it read as part of the name.
  assert.equal(
    await page.evaluate(`document.querySelector('.brand').textContent.replace(/\\s+/g, ' ').trim()`),
    'A Atelier',
  )
  await page.close()
})

test('the drawer collapses to icons, and remembers that it did', skip, async () => {
  const page = await open()
  const width = () => page.evaluate(`document.querySelector('.side').getBoundingClientRect().width`)
  const open0 = (await width()) as number

  await page.click('#drawer')
  await new Promise((r) => setTimeout(r, 400))
  const closed = (await width()) as number
  assert.ok(closed < open0 / 2, 'collapsed to a strip of icons')
  // The icon sits in the middle of the strip, and its words are cut off by its own row.
  const strip = await page.evaluate(`(() => {
    const row = document.querySelector('#tab-overview').getBoundingClientRect(), icon = document.querySelector('#tab-overview svg').getBoundingClientRect()
    const label = document.querySelector('#tab-overview .label-text').getBoundingClientRect()
    return { off: Math.abs((icon.left + icon.right) / 2 - (row.left + row.right) / 2), hidden: label.left >= row.right && getComputedStyle(document.querySelector('.brand')).overflowX === 'hidden' && document.querySelector('.brand b').getBoundingClientRect().left >= document.querySelector('.brand').getBoundingClientRect().right, sideways: document.querySelector('.side').scrollLeft }
  })()`) as { off: number; hidden: boolean; sideways: number }
  assert.ok(strip.off < 1, 'icon is centred, off by ' + strip.off)
  assert.ok(strip.hidden, 'no part of a word shows')
  assert.equal(strip.sideways, 0)

  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForFunction(`document.querySelectorAll('.kpi').length > 0`, { timeout: 8000 })
  assert.equal(await page.evaluate(`document.documentElement.dataset.drawer`), 'closed')
  await page.evaluate(`localStorage.removeItem('atelier:drawer')`)
  await page.close()
})

test('while the menu collapses and opens, only its edge moves: icons and words stay put', skip, async () => {
  const page = await open()
  const run = () => page.evaluate(`new Promise((done) => {
    const at = () => [...document.querySelectorAll('.brand .glyph, .brand b, .nav svg, .nav .label-text, .side-version')].map((e) => { const r = e.getBoundingClientRect(); return Math.round(r.left) + ',' + Math.round(r.top) + ',' + (getComputedStyle(e).display !== 'none') }).join(' ')
    const seen = new Set([at()]), widths = new Set()
    document.getElementById('drawer').click()
    const end = performance.now() + 450
    const tick = () => { seen.add(at()); widths.add(Math.round(document.querySelector('.side').getBoundingClientRect().width)); performance.now() < end ? requestAnimationFrame(tick) : done({ places: [...seen], widths: widths.size }) }
    tick()
  })`) as Promise<{ places: string[]; widths: number }>
  for (const way of ['collapsing', 'opening']) {
    const r = await run()
    assert.ok(r.widths > 2, way + ' is animated')
    assert.equal(r.places.length, 1, way + ' moved something: ' + r.places.slice(0, 2).join(' | '))
  }
  await page.evaluate(`localStorage.removeItem('atelier:drawer')`)
  await page.close()
})

test('run history is aggregated, not enumerated', skip, async () => {
  // Eight rows reading "generate-image · done · 2d ago" is a log wearing a
  // summary's clothes. Twelve runs must render as one row, not twelve.
  const decayed = repo.getWorkflowByName('decayed-workflow')!
  for (let i = 0; i < 12; i++) {
    const job = repo.createJob(decayed.id, {}, 1)
    repo.updateJob(job.id, { status: i === 5 ? 'failed' : 'done' })
  }

  const page = await open()
  await page.evaluate(`location.hash = '#runs'`)
  await page.waitForFunction(`document.querySelectorAll('#recent .row').length > 0`, { timeout: 8000 })

  const rows = await page.evaluate(`document.querySelectorAll('#recent .row').length`)
  assert.equal(rows, 1, '12 runs of one workflow is one row')
  const text = await page.evaluate(`document.querySelector('#recent').innerText`)
  assert.match(text, /12 runs/)
  // The pill is uppercased in CSS, and innerText reports the transformed text.
  assert.match(text, /1 failed/i)
  await page.close()
})

test('a live state frame does not snap the tab back under the reader', skip, async () => {
  // render() runs on every change and every 25 seconds regardless. Deriving the
  // visible tab from that data is the classic way a live page becomes unusable.
  const page = await open()
  await page.evaluate(`location.hash = '#assets'`)
  await new Promise((r) => setTimeout(r, 100))

  // Provoke a state push by mutating through the API.
  await page.evaluate(
    `fetch('/api/workflows.activate', {method:'POST',headers:{'content-type':'application/json','x-atelier-ui':'1'},body:JSON.stringify({name:'pending-workflow'})})`,
  )
  await new Promise((r) => setTimeout(r, 1000))

  assert.equal(await selected(page), 'assets')
  await page.close()
})

test('there is no log section, and the daemon does not stream its log to the page', skip, async () => {
  // It was a file tailed into a tab. Nobody reading a dashboard wants a log
  // they cannot search, and the payload carried forty lines of it to every
  // open tab on every state change. The file is still on disk, which is where
  // a log belongs.
  const page = await open()
  assert.equal(await page.evaluate(`!!document.querySelector('[data-tab="log"]')`), false)
  assert.equal(await page.evaluate(`!!document.getElementById('panel-log')`), false)
  await page.close()

  const res = await fetch(`http://127.0.0.1:${PORT}/api/overview`, { method: 'POST', headers: AUTH() })
  const payload = (await res.json()) as { result: Record<string, unknown> }
  assert.equal('log' in payload.result, false)
})

test('the tab in the URL is the tab you get back on reload', skip, async () => {
  const page = await open()
  await page.evaluate(`document.querySelector('[data-tab="assets"]').click()`)
  await new Promise((r) => setTimeout(r, 100))
  assert.equal(await page.evaluate('location.hash'), '#assets')

  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForFunction(`document.querySelectorAll('.nav button').length > 0`, { timeout: 8000 })
  assert.equal(await selected(page), 'assets')
  await page.close()
})

test('a tab carries a count, so nothing has to be opened to be noticed', skip, async () => {
  // The only thing that makes hiding a section acceptable.
  const page = await open()
  const badge = await page.evaluate(
    `(() => { const b = document.querySelector('#badge-workflows'); return { hidden: b.hidden, text: b.textContent } })()`,
  )
  assert.equal(badge.hidden, false)
  // One decayed workflow plus however many are still awaiting activation.
  assert.ok(Number(badge.text) >= 1, 'the workflows badge should count what needs attention')
  await page.close()
})

test('the tablist is keyboard navigable', skip, async () => {
  const page = await open()
  await page.focus('#tab-overview')
  await page.keyboard.press('ArrowDown')
  await new Promise((r) => setTimeout(r, 80))
  assert.equal(await selected(page), 'workflows')
  await page.keyboard.press('ArrowUp')
  await new Promise((r) => setTimeout(r, 80))
  assert.equal(await selected(page), 'overview')
  await page.close()
})

test('an unknown hash falls back rather than showing nothing', skip, async () => {
  const page = await browser.newPage()
  opened.push(page)
  await page.goto(`http://127.0.0.1:${PORT}/#nonsense`, { waitUntil: 'domcontentloaded' })
  await page.waitForFunction(`document.querySelectorAll('.kpi').length > 0`, { timeout: 8000 })
  assert.equal(await selected(page), 'overview')
  assert.equal(
    await page.evaluate(`[...document.querySelectorAll('.main > [role="tabpanel"]')].filter(p => !p.hidden).length`),
    1,
  )
  await page.close()
})

/* ------------------------------------------------------------- assets */

test('an asset opens full size, and its description can be written from the page', skip, async () => {
  // A description is what anything choosing between assets later has to go on —
  // an agent picking one to reuse, or a person scanning a grid of nine
  // near-identical thumbnails. It has to be editable where you are looking at
  // the thing.
  const assets = await import('../src/core/assets.ts')
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAFklEQVR4nGP8//8/AzGAiShVowaOGggATgcEAWyfHBcAAAAASUVORK5CYII=',
    'base64',
  )
  const stored = assets.store(png, { mime: 'image/png', prompt: 'a test pattern' })

  const page = await open()
  await page.evaluate(`location.hash = '#assets'`)
  await page.waitForFunction(`document.querySelectorAll('#assets [data-asset]').length > 0`, { timeout: 8000 })

  // Until it has one, the card says so rather than showing a blank line.
  assert.match(await page.evaluate(`document.querySelector('#assets').innerText`), /No description yet/)

  await page.evaluate(`document.querySelectorAll('#assets [data-asset]')[0].click()`)
  await page.waitForFunction(`document.querySelector('#viewer').open`, { timeout: 4000 })

  // The full-size image, not the thumbnail.
  assert.match(await page.evaluate(`document.querySelector('#v-img').src`), /\/asset\//)
  assert.match(await page.evaluate(`document.querySelector('#v-prompt').innerText`), /test pattern/)

  await page.type('#v-desc', 'A small black and white test pattern.')
  await page.click('#v-save')
  await new Promise((r) => setTimeout(r, 600))

  const saved = repo.getAsset(stored.id)!
  assert.equal(saved.description, 'A small black and white test pattern.')
  await page.close()
})

test('a description survives the round trip and reaches anything listing assets', skip, async () => {
  // The reason this field exists: an agent reads the list, not the pixels.
  const listed = repo.listAssets(50).filter((a) => a.description)
  assert.ok(listed.length > 0, 'at least one asset should carry a description')
  assert.ok(
    listed.every((a) => typeof a.description === 'string' && a.description.length > 0),
    'a stored description must come back as text, not an empty string',
  )
})

test('clearing a description empties it rather than storing whitespace', skip, async () => {
  const assets = await import('../src/core/assets.ts')
  const a = assets.store(Buffer.from('bytes-for-clearing'), { mime: 'image/png' })
  repo.setAssetDescription(a.id, 'something')
  assert.equal(repo.getAsset(a.id)!.description, 'something')
  repo.setAssetDescription(a.id, '   ')
  assert.equal(repo.getAsset(a.id)!.description, null)
})

test('a workflow name is readable in the overview, not squeezed to one letter', skip, async () => {
  // A grid column is minmax(auto, …) by default, so a child that refuses to
  // shrink — the horizontally-scrolling asset strip next door — eats the row and
  // collapses its neighbour. `generate-image` rendered as "g".
  const page = await open()
  const names = await page.evaluate(
    `[...document.querySelectorAll('#ov-workflows .row .k')].map(e => ({
       text: e.textContent, width: Math.round(e.getBoundingClientRect().width) }))`,
  )
  assert.ok(names.length > 0, 'the overview should list workflows')
  for (const n of names) {
    assert.ok(n.width > 60, `"${n.text}" got ${n.width}px, which cannot show a name`)
  }
  await page.close()
})

test('the dashboard is dark by default, whatever the operating system says', skip, async () => {
  // Dark is the default because this page sits open beside an editor all day.
  // It is not "follow the OS": an unset preference is a preference for dark, and
  // a light OS must not drag the page back.
  for (const os of ['dark', 'light'] as const) {
    const page = await browser.newPage()
    opened.push(page)
    await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: os }])
    await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'domcontentloaded' })
    await page.waitForFunction(`document.querySelectorAll('.kpi').length > 0`, { timeout: 8000 })
    assert.equal(
      await page.evaluate(`getComputedStyle(document.body).backgroundColor`),
      'rgb(20, 18, 15)',
      `the dark paper, with the OS set to ${os}`,
    )
    await page.close()
  }
})

test('the switch changes the theme, and shows the one you would get', skip, async () => {
  // A switch labelled with the state it is already in is the oldest confusing
  // control there is, and an icon has the same failure mode as a word. In the
  // dark it offers a sun.
  const page = await open()
  const showing = () =>
    page.evaluate(`(() => {
      const el = document.getElementById('theme')
      const on = [...el.querySelectorAll('svg')].filter(s => getComputedStyle(s).display !== 'none')
      return on.length === 1 ? on[0].getAttribute('class') : 'both or neither: ' + on.length
    })()`)

  assert.equal(await showing(), 'moon')

  await page.evaluate(`document.getElementById('theme').click()`)
  assert.equal(
    await page.evaluate(`getComputedStyle(document.body).backgroundColor`),
    'rgb(255, 251, 245)',
    'the house paper is still there, one click away',
  )
  assert.equal(await showing(), 'sun')

  await page.evaluate(`document.getElementById('theme').click()`)
  assert.equal(await page.evaluate(`getComputedStyle(document.body).backgroundColor`), 'rgb(20, 18, 15)')
  assert.equal(await showing(), 'moon')
  await page.evaluate(`localStorage.removeItem('atelier:theme')`)
  await page.close()
})

test('the header runs from the sidebar to the far edge, with the drawer handle on the boundary', skip, async () => {
  const page = await open()
  const geometry = (await page.evaluate(`(() => {
    const side = document.querySelector('.side').getBoundingClientRect()
    const head = document.querySelector('.head').getBoundingClientRect()
    const handle = document.querySelector('#drawer').getBoundingClientRect()
    const right = document.querySelector('.head-right').getBoundingClientRect()
    return { sideRight: side.right, headLeft: head.left, headRight: head.right,
             handleLeft: handle.left, w: window.innerWidth, rightEnd: right.right }
  })()`)) as Record<string, number>

  assert.ok(Math.abs(geometry.headLeft! - geometry.sideRight!) < 2, 'it starts where the menu ends')
  // The scrollbar's room is reserved (scrollbar-gutter), so the far edge is one gutter in.
  assert.ok(geometry.w! - geometry.headRight! <= 20, 'and runs to the edge')
  assert.ok(geometry.handleLeft! - geometry.headLeft! < 40, 'the handle is its leftmost thing')
  assert.ok(geometry.headRight! - geometry.rightEnd! < 40, 'and the frame controls are at the other end')
  await page.close()
})

test('the header controls read notifications, theme, then Projects, then the project itself', skip, async () => {
  // Left to right: the thing about the page, the list of frames, and the frame
  // you are in. The switcher is last because it is the one everything below is
  // being read inside.
  const page = await open()
  const order = (await page.evaluate(
    `[...document.querySelectorAll('.head-right > *')].map(el => el.id || el.className)`,
  )) as string[]
  assert.deepEqual(order, ['who', 'signout', 'tab-notifications', 'theme', 'tab-projects', 'switcher'])
  await page.close()
})

test('no live chip: a connection you do not have to think about is not worth a pixel', skip, async () => {
  const page = await open()
  assert.equal(await page.evaluate(`!!document.getElementById('live')`), false)
  await page.close()
})

test('the choice is remembered, and applied before the page paints', skip, async () => {
  // Reading it after first paint means every reload flashes the wrong theme,
  // which is the whole reason the head script exists.
  const page = await open()
  await page.evaluate(`document.getElementById('theme').click()`)
  await page.reload({ waitUntil: 'domcontentloaded' })
  assert.equal(
    await page.evaluate(`document.documentElement.dataset.theme`),
    'light',
    'the attribute is set by the head script, before any stylesheet applies',
  )
  await page.waitForFunction(`document.querySelectorAll('.kpi').length > 0`, { timeout: 8000 })
  assert.equal(await page.evaluate(`getComputedStyle(document.body).backgroundColor`), 'rgb(255, 251, 245)')
  // Put it back: pages in this suite share an origin, so a remembered choice is
  // shared state that would quietly decide the theme for every test after this
  // one — which is exactly what it did.
  await page.evaluate(`localStorage.removeItem('atelier:theme')`)
  await page.close()
})

test('no tile inverts into a white slab in the dark theme', skip, async () => {
  // The third KPI tile is a deliberate inverted tile in the light theme. Carried
  // over literally it became a near-white card on a near-black page, which reads
  // as a rendering fault rather than as emphasis.
  const page = await open()
  const tiles = (await page.evaluate(`
    document.documentElement.dataset.theme = 'dark'
    ;[...document.querySelectorAll('.kpi')].map((el) => getComputedStyle(el).backgroundColor)
  `)) as string[]
  for (const bg of tiles) {
    const [r, g, b] = bg.match(/\d+/g)!.map(Number)
    assert.ok(r! + g! + b! < 300, `a tile is ${bg} in the dark theme`)
  }
  await page.close()
})

test('both themes keep readable contrast on the text that carries the status', skip, async () => {
  const luminance = (rgb: string) => {
    const [r, g, b] = rgb.match(/\d+/g)!.map((n) => {
      const c = Number(n) / 255
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
  }
  const page = await open()
  for (const theme of ['dark', 'light']) {
    await page.evaluate(`document.documentElement.dataset.theme = '${theme}'`)
    // An IIFE, because page.evaluate runs each string in the same global scope
    // and a bare `const` on the second pass through this loop is a redeclaration.
    const [fg, bg] = (await page.evaluate(`
      (() => {
        const el = document.getElementById('page-sub')
        return [getComputedStyle(el).color, getComputedStyle(document.body).backgroundColor]
      })()
    `)) as [string, string]
    const [a, b] = [luminance(fg), luminance(bg)].sort((x, y) => y - x)
    const ratio = (a! + 0.05) / (b! + 0.05)
    assert.ok(ratio > 3, `${theme}: the header subtitle is ${ratio.toFixed(1)}:1 against the page`)
  }
  await page.evaluate(`document.documentElement.removeAttribute('data-theme')`)
  await page.close()
})

test('no dark-mode block survives anywhere in the page', skip, async () => {
  // Belt and braces: a component-level override would reintroduce the same bug
  // one card at a time, and the computed-style check above would not catch it.
  const res = await fetch(`http://127.0.0.1:${PORT}/`)
  const html = await res.text()
  assert.equal(
    html.includes('prefers-color-scheme'),
    false,
    'the house style is light only — a dark block here means the dashboard stops matching it',
  )
})

test('the asset viewer fits and stays reachable at any window size', skip, async () => {
  // Two bugs lived here, both from the same root: a grid item defaults to
  // min-height:auto, so it will not shrink below its content. The metadata
  // column therefore never scrolled — its overflow:auto had nothing to act on —
  // and the parent's max-height simply clipped it, putting Save out of reach.
  // The image, meanwhile, was bounded by the viewport rather than by its own
  // stage, so a tall one hung out of the bottom of the dialog.
  const assets = await import('../src/core/assets.ts')

  // A deliberately tall image and a long description: the shapes that break it.
  // A genuine 180x900 PNG. A malformed one decodes to zero and then renders at
  // zero in the stacked layout, which looks exactly like the collapse this test
  // is here to catch — a fixture that fakes the bug is worse than no fixture.
  const tall = assets.store(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAALQAAAOECAIAAACHPYxVAAAINUlEQVR4nO3doRWAMBAFQUIX6b85JAafBlidiJkKTuz79sac84I/9+4DOJc4SOIgiYMkDpI4SOIgiYMkDpI4SOIgiYMkDpI4SOIgiYMkDpI4SOIgiYMkDpI4SOIgiYMkDpI4SOIgiYMkDtL43mf3DRzKcpDEQRIHSRwkcZDEQRIHSRwkcZDEQRIHSRwkcZDEQRIHSRwkcZDEQRIHSRwkcZDEQRIHSRwkcZDEQRIHSRwkcZCGX/YUy0ESB0kcJHGQxEESB0kcJHGQxEESB0kcJHGQxEESB0kcJHGQxEESB0kcJHGQxEESB0kcJHGQxEESB0kcJHGQxEHyy55kOUjiIImDJA6SOEjiIImDJA6SOEjiIImDJA6SOEjiIImDJA6SOEjiIImDJA6SOEjiIImDJA6SOEjiIImDJA6SOEh+2ZMsB0kcJHGQxEESB0kcJHGQxEESB0kcJHGQxEESB0kcJHGQxEESB0kcJHGQxEESB0kcJHGQxEESB0kcJHGQxEESB8kve5LlIImDJA6SOEjiIImDJA6SOEjiIImDJA6SOEjiIImDJA6SOEjiIImDJA6SOEjiIImDJA6SOEjiIImDJA6SOEjiIPllT7IcJHGQxEESB0kcJHGQxEESB0kcJHGQxEESB0kcJHGQxEESB0kcJHGQxEESB0kcJHGQxEESB0kcJHGQxEESB0kcJL/sSZaDJA6SOEjiIImDJA6SOEjiIImDJA6SOEjiIImDJA6SOEjiIImDJA6SOEjiIImDJA6SOEjiIImDJA6SOEjiIImD5Jc9yXKQxEESB0kcJHGQxEESB0kcJHGQxEESB0kcJHGQxEESB0kcJHGQxEESB0kcJHGQxEESB0kcJHGQxEESB0kcJHGQ/LInWQ6SOEjiIImDJA6SOEjiIImDJA6SOEjiIImDJA6SOEjiIImDJA6SOEjiIImDJA6SOEjiIImDJA6SOEjiIImDJA6SX/Yky0ESB0kcJHGQxEESB0kcJHGQxEESB0kcJHGQxEESB0kcJHGQxEESB0kcJHGQxEESB0kcJHGQxEESB0kcJHGQxEHyy55kOUjiIImDJA6SOEjiIImDJA6SOEjiIImDJA6SOEjiIImDJA6SOEjiIImDJA6SOEjiIImDJA6SOEjiIImDJA6SOEh+2ZMsB0kcJHGQxEESB0kcJHGQxEESB0kcJHGQxEESB0kcJHGQxEESB0kcJHGQxEESB0kcJHGQxEESB0kcJHGQxEESB8kve5LlIImDJA6SOEjiIImDJA6SOEjiIImDJA6SOEjiIImDJA6SOEjiIImDJA6SOEjiIImDJA6SOEjiIImDJA6SOEjiIPllT7IcJHGQxEESB0kcJHGQxEESB0kcJHGQxEESB0kcJHGQxEESB0kcJHGQxEESB0kcJHGQxEESB0kcJHGQxEESB0kcJL/sSZaDJA6SOEjiIImDJA6SOEjiIImDJA6SOEjiIImDJA6SOEjiIImDJA6SOEjiIImDJA6SOEjiIImDJA6SOEjiIImD5Jc9yXKQxEESB0kcJHGQxEESB0kcJHGQxEESB0kcJHGQxEESB0kcJHGQxEESB0kcJHGQxEESB0kcJHGQxEESB0kcJHGQ/LInWQ6SOEjiIImDJA6SOEjiIImDJA6SOEjiIImDJA6SOEjiIImDJA6SOEjiIImDJA6SOEjiIImDJA6SOEjiIImDJA6SX/Yky0ESB0kcJHGQxEESB0kcJHGQxEESB0kcJHGQxEESB0kcJHGQxEESB0kcJHGQxEESB0kcJHGQxEESB0kcJHGQxEHyy55kOUjiIImDJA6SOEjiIImDJA6SOEjiIImDJA6SOEjiIImDJA6SOEjiIImDJA6SOEjiIImDJA6SOEjiIImDJA6SOEh+2ZMsB0kcJHGQxEESB0kcJHGQxEESB0kcJHGQxEESB0kcJHGQxEESB0kcJHGQxEESB0kcJHGQxEESB0kcJHGQxEESB8kve5LlIImDJA6SOEjiIImDJA6SOEjiIImDJA6SOEjiIImDJA6SOEjiIImDJA6SOEjiIImDJA6SOEjiIImDJA6SOEjiIPllT7IcJHGQxEESB0kcJHGQxEESB0kcJHGQxEESB0kcJHGQxEESB0kcJHGQxEESB0kcJHGQxEESB0kcJHGQxEESB0kcJL/sSZaDJA6SOEjiIImDJA6SOEjiIImDJA6SOEjiIImDJA6SOEjiIImDJA6SOEjiIImDJA6SOEjiIImDJA6SOEjiIImD5Jc9yXKQxEESB0kcJHGQxEESB0kcJHGQxEESB0kcJHGQxEESB0kcJHGQxEESB0kcJHGQxEESB0kcJHGQxEESB0kcJHGQ/LInWQ6SOEjiIImDJA6SOEjiIImDJA6SOEjiIImDJA6SOEjiIImDJA6SOEjiIImDJA6SOEjiIImDJA6SOEjiIImDJA6SX/Yky0ESB0kcJHGQxEESB0kcJHGQxEESB0kcJHGQxEESB0kcJHGQxEESB0kcJHGQxEESB0kcJHGQxEESB0kcJHGQxEHyy55kOUjiIImDJA6SOEjiIImDJA6SOEjiIImDJA6SOEjiIImDJA6SOEjiIImDJA6SOEjiIImDJA6SOEjiIImDJA6SOEh+2ZMsB0kcJHGQxEESB0kcJHGQxEESB0kcJHGQxEESB0kcJHGQxEESB0kcJHGQxEESB0kcJHGQxEESB0kcJHGQxEESB8kve5LlIImDJA6SOEjiIImDJA6SOEjiIImDJA6SOEjiIImDJA6SOEjiIImDJA6SOEjiIImDJA6SOEjiIImDJA6SOEjiIC1u5DVT2aXRAQAAAABJRU5ErkJggg==', 'base64'), {
    mime: 'image/png',
    prompt: 'a very tall test pattern',
  })
  repo.setAssetDescription(
    tall.id,
    'A tall test pattern. This description is long on purpose so the metadata column has to scroll. '.repeat(8),
  )

  for (const [w, h] of [
    [1360, 900], // roomy
    [1280, 420], // short — where the clipping showed
    [700, 800], // narrow — where the layout stacks
  ]) {
    const page = await browser.newPage()
    await page.setViewport({ width: w, height: h })
    await page.goto(`http://127.0.0.1:${PORT}/#assets`, { waitUntil: 'domcontentloaded' })
    await page.waitForFunction(`document.querySelectorAll('#assets [data-asset]').length > 0`, { timeout: 8000 })
    await page.evaluate(`document.querySelectorAll('#assets [data-asset]')[0].click()`)
    await page.waitForFunction(`document.querySelector('#viewer').open`, { timeout: 4000 })
    await new Promise((r) => setTimeout(r, 500))

    const m = (await page.evaluate(`(() => {
      const v = document.querySelector('.viewer')
      const st = document.querySelector('.stage')
      const img = document.querySelector('#v-img')
      const meta = document.querySelector('.meta')
      const save = document.querySelector('#v-save')
      const R = e => e.getBoundingClientRect()
      return {
        imgOverflows: R(img).bottom > R(st).bottom + 1 || R(img).right > R(st).right + 1,
        // Non-zero, not "large": in the stacked layout the element is the image
        // itself at its natural size, and the fixture is deliberately tiny. In
        // the two-column layout the element is inset to the stage and the
        // picture is letterboxed inside it by object-fit, so its box is the
        // stage's — which is exactly the property being guarded.
        imgHasSize: R(img).height > 0 && R(img).width > 0,
        overflowing: R(meta).bottom > R(v).bottom + 2,
        metaScrolls: meta.scrollHeight > meta.clientHeight + 1,
        viewerScrolls: v.scrollHeight > v.clientHeight + 1,
        saveInDialog: R(save).bottom <= R(v).bottom + 2 || v.scrollHeight > v.clientHeight + 1,
      }
    })()`)) as Record<string, boolean>

    const at = `${w}x${h}`
    assert.equal(m.imgOverflows, false, `${at}: the image must stay inside its stage`)
    assert.equal(m.imgHasSize, true, `${at}: the image must not collapse to nothing`)
    // If anything hangs past the bottom, something has to be able to scroll to it.
    if (m.overflowing) {
      assert.ok(m.metaScrolls || m.viewerScrolls, `${at}: content overflows with nothing to scroll`)
    }
    assert.equal(m.saveInDialog, true, `${at}: Save must be reachable`)
    await page.close()
  }
})

test('success is not drawn in the colour reserved for failure', skip, async () => {
  // The run-success card was rendered in the vermilion tint, so "92% of runs
  // succeeded" was set in the shade that means something is wrong — worse than
  // off-palette, it says the opposite of the number next to it.
  const page = await open()

  const c = (await page.evaluate(`(() => {
    const root = getComputedStyle(document.documentElement)
    const v = n => root.getPropertyValue(n).trim()
    const card = document.querySelector('.kpi.k2')
    const legend = [...document.querySelectorAll('.chart-legend i')].map(
      i => getComputedStyle(i).backgroundColor)
    return {
      ok: v('--ok'), bad: v('--bad'), ink: v('--ink'),
      k2bg: getComputedStyle(card).backgroundColor,
      badSoft: v('--bad-soft'),
      cardLabel: card.innerText,
      legend,
    }
  })()`)) as Record<string, string | string[]>

  assert.match(String(c.cardLabel), /Run success/, 'the k2 card is the run-success card')
  assert.notEqual(c.ok, c.bad, 'success and failure must be distinguishable')
  assert.notEqual(c.ok, c.ink, 'success has a colour of its own, not the body ink')

  // The card must not be tinted with the failure colour.
  const bad = String(c.badSoft).replace(/\s/g, '').toLowerCase()
  assert.notEqual(String(c.k2bg).replace(/\s/g, '').toLowerCase(), bad)

  // And the two chart swatches have to differ, or the chart says nothing.
  const [succeeded, failed] = c.legend as string[]
  assert.notEqual(succeeded, failed, 'succeeded and failed need different swatches')
  await page.close()
})

test('an asset can be deleted from the viewer, and the grid follows', skip, async () => {
  const assets = await import('../src/core/assets.ts')
  const doomed = assets.store(Buffer.from('bytes-for-the-delete-test-' + Date.now()), {
    mime: 'image/png',
    prompt: 'about to be deleted',
  })
  repo.setAssetDescription(doomed.id, 'ZZZ delete me')

  const page = await open()
  // The dashboard asks in its own dialog now. The browser's blocks the event
  // loop the live stream runs on, cannot be styled, and reads as though the
  // page is asking at the moment the question is about the button just pressed.
  page.on('dialog', () => assert.fail('the dashboard must not raise a browser dialog'))

  await page.evaluate(`location.hash = '#assets'`)
  await page.waitForFunction(`document.querySelectorAll('#assets [data-asset]').length > 0`, { timeout: 8000 })

  const before = (await page.evaluate(`document.querySelectorAll('#assets [data-asset]').length`)) as number

  // Newest first, so the one just stored is at index 0.
  await page.evaluate(`document.querySelectorAll('#assets [data-asset]')[0].click()`)
  await page.waitForFunction(`document.querySelector('#viewer').open`, { timeout: 4000 })
  await page.click('#v-delete')
  // The viewer is a modal dialog, so everything outside it is inert. A confirm
  // drawn as an ordinary overlay rendered fine and swallowed every click aimed
  // at it, which is why this one is a dialog too.
  await page.waitForSelector('#ask[open]', { timeout: 4000 })
  await page.click('#ask-go')
  await new Promise((r) => setTimeout(r, 900))

  assert.equal(repo.getAsset(doomed.id), null, 'the asset is gone from the database')
  assert.equal(await page.evaluate(`document.querySelector('#viewer').open`), false, 'the viewer closes')
  const after = (await page.evaluate(`document.querySelectorAll('#assets [data-asset]').length`)) as number
  assert.equal(after, before - 1, 'and the grid refreshes without it')
  await page.close()
})

test('deleting cannot be triggered without confirming', skip, async () => {
  const assets = await import('../src/core/assets.ts')
  const spared = assets.store(Buffer.from('bytes-that-should-survive-' + Date.now()), {
    mime: 'image/png',
    prompt: 'should survive',
  })

  const page = await open()

  await page.evaluate(`location.hash = '#assets'`)
  await page.waitForFunction(`document.querySelectorAll('#assets [data-asset]').length > 0`, { timeout: 8000 })
  await page.evaluate(`document.querySelectorAll('#assets [data-asset]')[0].click()`)
  await page.waitForFunction(`document.querySelector('#viewer').open`, { timeout: 4000 })
  await page.click('#v-delete')
  await page.waitForSelector('#ask[open]', { timeout: 4000 })
  await page.click('#ask-stop')
  await new Promise((r) => setTimeout(r, 700))

  assert.ok(repo.getAsset(spared.id), 'declining the prompt must leave the asset alone')
  await page.close()
})

test('an asset is addressed by id, so a reordering grid cannot delete the wrong one', skip, async () => {
  // The grid was keyed on array position. It is rebuilt on every state frame,
  // so an index captured at render time can point somewhere else by the time it
  // is clicked — survivable when the only thing a click did was open a viewer,
  // not once one of the buttons deletes.
  const assets = await import('../src/core/assets.ts')
  const keep = assets.store(Buffer.from('must-survive-' + Date.now()), { mime: 'image/png' })
  repo.setAssetDescription(keep.id, 'the one that must survive')

  const page = await open()
  await page.evaluate(`location.hash = '#assets'`)
  await page.waitForFunction(`document.querySelectorAll('#assets [data-asset]').length > 0`, { timeout: 8000 })

  // Every handle is an id, not a number.
  const handles = (await page.evaluate(
    `[...document.querySelectorAll('#assets [data-asset]')].map(e => e.dataset.asset)`,
  )) as string[]
  assert.ok(handles.length > 0)
  for (const h of handles) {
    assert.match(h, /^[0-9a-f-]{36}$/, `expected an asset id, got ${JSON.stringify(h)}`)
  }

  // Opening by id gets that asset, whatever the grid has done since.
  await page.evaluate(`document.querySelector('[data-asset="${keep.id}"]').click()`)
  await page.waitForFunction(`document.querySelector('#viewer').open`, { timeout: 4000 })
  const shown = await page.evaluate(`document.querySelector('#v-desc').value`)
  assert.equal(shown, 'the one that must survive')
  await page.close()
})

/* ------------------------------------------------------------ projects */

test('the switcher names the project everything below is being read inside', skip, async () => {
  const other = ownProject('Second Project')
  const page = await open()

  const shown = await page.evaluate(`document.querySelector('#proj-name').textContent`)
  assert.equal(shown, adminActive().name)

  // The menu offers every project, marking where you are.
  await page.click('#proj-btn')
  await new Promise((r) => setTimeout(r, 150))
  const options = (await page.evaluate(
    `[...document.querySelectorAll('#proj-menu [data-switch]')].map(b => b.dataset.switch)`,
  )) as string[]
  assert.ok(options.includes(other.id), 'every project is switchable to')
  assert.ok(options.includes(adminActive().id))
  await page.close()
})

test('switching changes what the whole page is showing', skip, async () => {
  const a = ownProject('Switch Source')
  const b = ownProject('Switch Target')

  showProject(a.id)
  repo.saveWorkflow({
    name: 'only-in-source',
    description: 'test',
    status: 'active',
    origins: ['https://x.test'],
    profileId: null,
    inputs: [],
    produces: 'none',
    steps: [{ id: 's', kind: 'click', selectors: [{ strategy: 'id', value: '#a', score: 92 }], timeoutMs: 1000 }],
  } as never)

  const page = await open()
  await page.evaluate(`location.hash = '#workflows'`)
  await page.waitForFunction(`document.querySelector('#workflows').innerText.includes('only-in-source')`, { timeout: 8000 })

  await page.evaluate(`document.querySelector('[data-switch="${b.id}"]').click()`)
  await page.waitForFunction(
    `!document.querySelector('#workflows').innerText.includes('only-in-source')`,
    { timeout: 8000 },
  )
  assert.equal(adminActive().id, b.id, 'and the daemon agrees')
  await page.close()
})

test('a project holding work offers no delete button at all', skip, async () => {
  // A control that always refuses teaches people to ignore controls.
  const full = ownProject('Holds Work')
  showProject(full.id)
  repo.saveWorkflow({
    name: 'makes-it-non-empty',
    description: 'test',
    status: 'active',
    origins: ['https://x.test'],
    profileId: null,
    inputs: [],
    produces: 'none',
    steps: [{ id: 's', kind: 'click', selectors: [{ strategy: 'id', value: '#a', score: 92 }], timeoutMs: 1000 }],
  } as never)
  const empty = ownProject('Holds Nothing')
  showProject(empty.id)

  const page = await open()
  await page.evaluate(`location.hash = '#project/${full.slug}'`)
  await page.waitForSelector('#project-one .wd-name', { timeout: 8000 })

  assert.equal(
    await page.evaluate(`!!document.querySelector('[data-delproj]')`),
    false,
    'the one holding work cannot be deleted, so it is not offered',
  )
  assert.equal(await page.evaluate(`document.querySelector('.btn.danger.icon').disabled`), true)
  assert.equal(await page.evaluate(`document.querySelector('.btn.danger.icon').dataset.tip`), 'Only an empty project can be deleted')

  // Nor the one you are standing in, and the reason is on the button.
  await page.evaluate(`location.hash = '#project/${empty.slug}'`)
  await page.waitForFunction(`document.querySelector('#project-one .wd-name').textContent === 'Holds Nothing'`, { timeout: 8000 })
  assert.equal(await page.evaluate(`!!document.querySelector('[data-delproj]')`), false)
  assert.match(await page.evaluate(`document.querySelector('.btn.danger.icon').dataset.tip`) as string, /Switch to another/)
  await page.close()
})

test('a project can be created from the page', skip, async () => {
  const page = await open()
  await page.evaluate(`location.hash = '#projects'`)
  await page.waitForSelector('#proj-new', { visible: true, timeout: 8000 })

  const name = 'Made From The Page ' + Date.now()
  await page.click('#proj-new')
  await page.waitForSelector('#ask-input')
  await page.type('#ask-input', name)
  await page.click('#ask-go')
  await page.waitForFunction(`location.hash.indexOf('#project/') === 0`, { timeout: 8000 })

  assert.ok(repo.listProjects().some((p) => p.name === name), 'it exists')
  assert.notEqual(adminActive().name, name, 'and creating did not silently move you into it')
  await page.waitForFunction(`document.querySelector('#project-one .wd-name') && document.querySelector('#project-one .wd-name').textContent === ${JSON.stringify(name)}`, { timeout: 6000 })
  await page.close()
})

/* -------------------------------------------------------------- connect */

test('the Connect tab shows a config an agent can actually be pointed at', skip, async () => {
  const page = await open()
  await page.evaluate(`document.querySelector('[data-tab="connect"]').click()`)
  await page.waitForFunction(`document.getElementById('mcp-json').textContent.includes('mcpServers')`, {
    timeout: 8000,
  })
  const shown = JSON.parse(await page.evaluate(`document.getElementById('mcp-json').textContent`))
  assert.equal(shown.mcpServers.atelier.type, 'http')
  assert.match(shown.mcpServers.atelier.url, new RegExp(`127\\.0\\.0\\.1:${PORT}/mcp$`))
  assert.match(shown.mcpServers.atelier.headers.Authorization, /^Bearer \S+/)
  await page.close()
})

test('the Connect tab hands out the token of the project on screen', skip, async () => {
  // One daemon, one config file per project. The token is how an agent knows
  // where it is working, so the file you download while looking at a project is
  // the file that puts an agent in that project.
  const here = adminActive()
  const page = await open()
  await page.evaluate(`document.querySelector('[data-tab="connect"]').click()`)
  await page.waitForFunction(`document.getElementById('mcp-json').textContent.includes('mcpServers')`, {
    timeout: 8000,
  })
  const shown = JSON.parse(await page.evaluate(`document.getElementById('mcp-json').textContent`))
  // The person's own connector, so what their agents ask comes back to them.
  const mine = (await import('../src/db/asks.ts')).connectorToken(accounts.accountForLogin(ADMIN.email)!.id, here.id)
  assert.equal(shown.mcpServers.atelier.headers.Authorization, `Bearer ${mine}`)
  assert.match(
    await page.evaluate(`document.getElementById('mcp-download').getAttribute('href')`),
    new RegExp(`project=${here.id}`),
  )
  await page.close()
})

test('issuing a new token retires the old one, and asks before it does', skip, async () => {
  const before = adminActive().token
  const page = await open()
  await page.evaluate(`document.querySelector('[data-tab="connect"]').click()`)
  await page.waitForFunction(`document.getElementById('mcp-json').textContent.includes('mcpServers')`, {
    timeout: 8000,
  })
  await page.click('#mcp-rotate')
  await page.waitForSelector('#ask[open]', { timeout: 4000 })
  await page.click('#ask-go')
  await page.waitForFunction(
    `!document.getElementById('mcp-json').textContent.includes(${JSON.stringify(before)})`,
    { timeout: 8000 },
  )
  assert.notEqual(adminActive().token, before)
  assert.equal(repo.projectByToken(before), null, 'the old one opens nothing')
  await page.close()
})

/* --------------------------------------------------------- one workflow */

test('a workflow has a page of its own, reachable by name from anywhere', skip, async () => {
  const project = ownProject('Workflow Page')
  showProject(project.id)
  repo.saveWorkflow({
    name: 'has-a-page',
    description: '',
    status: 'active',
    origins: ['https://x.test'],
    profileId: null,
    inputs: [{ name: 'prompt', description: 'x', required: true }],
    produces: 'image',
    steps: [
      {
        id: 'w1',
        kind: 'type',
        target: 'Describe the image',
        valueMode: 'dynamic',
        inputName: 'prompt',
        sampleValue: 'a rope bridge',
        value: '{{prompt}}',
        timeoutMs: 30000,
        note: 'Type the prompt into Describe the image',
        selectors: [{ strategy: 'id', value: '#p', score: 92 }],
      },
      {
        id: 'w2',
        kind: 'click',
        target: 'Generate',
        timeoutMs: 30000,
        note: 'Click Generate',
        selectors: [{ strategy: 'text', value: 'Generate', score: 96 }],
      },
    ],
  } as never)

  const page = await open()
  // The address the extension popup links to.
  await page.evaluate(`location.hash = '#workflow/has-a-page'`)
  await page.waitForFunction(`document.querySelectorAll('#workflow-one .steps li').length === 2`, {
    timeout: 8000,
  })

  const rows = (await page.evaluate(
    `[...document.querySelectorAll('#workflow-one .steps li')].map(li =>
      [li.querySelector('.st-verb').textContent, li.querySelector('.st-target').textContent])`,
  )) as string[][]
  // Read top to bottom here, unlike the recorder's panel: this is the order
  // replay runs them in, and a page you arrive at cold should read forwards.
  assert.deepEqual(rows, [
    ['Type into', 'Describe the image'],
    ['Click', 'Generate'],
  ])

  // What the agent has to pass, which is the question anyone opening this page
  // to call the thing actually has.
  const text = (await page.evaluate(`document.querySelector('#workflow-one').innerText`)) as string
  assert.match(text, /\{\{prompt\}\}/)
  assert.match(text, /a rope bridge/, 'and what a test run would type')
  await page.close()
})

test('a value can be changed from the page; an action cannot', skip, async () => {
  const page = await open()
  await page.evaluate(`location.hash = '#workflow/has-a-page'`)
  await page.waitForFunction(`document.querySelectorAll('#workflow-one .steps li').length === 2`, {
    timeout: 8000,
  })

  // Nothing anywhere offers to change what a step does.
  assert.equal(
    await page.evaluate(`document.querySelectorAll('#workflow-one [data-action], #workflow-one select').length`),
    0,
  )

  await page.click('#workflow-one [data-edit="w1"]')
  await page.waitForSelector('#workflow-one .step-edit', { timeout: 4000 })
  await page.click('#workflow-one [data-mode="static"]')
  await page.waitForFunction(
    `document.querySelector('#workflow-one [data-mode="static"]').getAttribute('aria-pressed') === 'true'`,
    { timeout: 4000 },
  )
  await page.evaluate(`document.getElementById('sv').value = 'a fixed prompt'`)
  await page.click('#workflow-one [data-save-step]')
  await new Promise((r) => setTimeout(r, 900))

  const saved = repo.getWorkflowByName('has-a-page')!
  const step = saved.steps.find((x) => x.id === 'w1')!
  assert.equal(step.valueMode, 'static')
  assert.equal(step.value, 'a fixed prompt')
  // A static value is setup, so it stops being part of the signature the agent
  // sees — which is the whole reason to mark one.
  assert.deepEqual(saved.inputs, [])
  await page.close()
})

test('a clashing input name is refused, and the page says so', skip, async () => {
  // The rule lives in the repo, so both write paths get it — but a rule nobody
  // is told about presents as a Save button that does nothing.
  const project = adminActive()
  repo.saveWorkflow({
    projectId: project.id,
    name: 'two-fields',
    description: 'test',
    status: 'active',
    origins: ['https://x.test'],
    profileId: null,
    inputs: [],
    produces: 'none',
    steps: [
      {
        id: 'f1',
        kind: 'type',
        target: 'Same text',
        valueMode: 'dynamic',
        inputName: 'same_text',
        sampleValue: 'a',
        value: '{{same_text}}',
        timeoutMs: 30000,
        selectors: [{ strategy: 'id', value: '#a', score: 92 }],
      },
      {
        id: 'f2',
        kind: 'type',
        target: 'Other',
        valueMode: 'static',
        sampleValue: 'b',
        value: 'b',
        timeoutMs: 30000,
        selectors: [{ strategy: 'id', value: '#b', score: 92 }],
      },
    ],
  } as never)

  const page = await open()
  await page.evaluate(`location.hash = '#workflow/two-fields'`)
  await page.waitForSelector('#workflow-one [data-edit="f2"]', { timeout: 8000 })
  await page.click('#workflow-one [data-edit="f2"]')
  await page.waitForSelector('#workflow-one [data-mode="dynamic"]', { timeout: 4000 })
  await page.click('#workflow-one [data-mode="dynamic"]')
  await page.waitForSelector('#iv', { timeout: 4000 })
  // A different spelling of a name that is already taken.
  await page.evaluate(`document.getElementById('iv').value = 'SAME Text'`)
  await page.click('#workflow-one [data-save-step]')

  await page.waitForSelector('#ask[open]', { timeout: 4000 })
  const said = await page.evaluate(`document.querySelector('#ask-card p').textContent`)
  assert.match(said as string, /already asks the agent for/i)

  assert.equal(repo.getWorkflowByName('two-fields')!.steps[1]!.valueMode, 'static', 'unchanged')
  await page.close()
})

test('an undescribed workflow says so, and can be described from its page', skip, async () => {
  // The fallback is composed at render time rather than stored, so "nobody has
  // explained this" stays a fact the page can report. A generated sentence in
  // the same voice as a written one is how a library ends up looking
  // documented when nothing has been documented.
  repo.saveWorkflow({
    projectId: adminActive().id,
    name: 'needs-describing',
    description: '',
    status: 'active',
    origins: ['https://x.test'],
    profileId: null,
    inputs: [],
    produces: 'image',
    steps: [
      {
        id: 'n1',
        kind: 'click',
        target: 'Generate',
        timeoutMs: 30000,
        note: 'Click Generate',
        selectors: [{ strategy: 'id', value: '#g', score: 92 }],
      },
    ],
  } as never)

  const page = await open()
  await page.evaluate(`location.hash = '#workflow/needs-describing'`)
  await page.waitForSelector('#workflow-one [data-edit-desc]', { timeout: 8000 })

  const before = (await page.evaluate(
    `document.querySelector('#workflow-one .wf-desc').textContent`,
  )) as string
  assert.match(before, /not described yet/i)

  await page.click('#workflow-one [data-edit-desc]')
  await page.waitForSelector('#wf-desc', { timeout: 4000 })
  await page.evaluate(
    `document.getElementById('wf-desc').value = 'Generates one illustration from a full prompt'`,
  )
  await page.click('#workflow-one [data-save-desc]')
  // Null-safe: the page redraws twice around this write — once from the state
  // frame the write itself causes, once to close the editor — and a predicate
  // that dereferences the element fails on whichever poll lands between them.
  await page.waitForFunction(
    `(document.querySelector('#workflow-one .wf-desc')?.textContent || '').includes('one illustration')`,
    { timeout: 8000 },
  )
  assert.equal(
    repo.getWorkflowByName('needs-describing')!.description,
    'Generates one illustration from a full prompt',
  )
  await page.close()
})

test('the listing says which workflows nobody has explained', skip, async () => {
  const page = await open()
  await page.evaluate(`location.hash = '#workflows'`)
  await page.waitForFunction(
    `document.querySelector('#workflows').innerText.includes('needs-describing')`,
    { timeout: 8000 },
  )
  // Described by the test above, so this one is about the *other* fixture —
  // the point being that an absent description reads as absent rather than as
  // a sentence somebody wrote.
  const undescribed = await page.evaluate(
    `[...document.querySelectorAll('#workflows .wl-row')].some(el =>
       el.querySelector('.wl-desc.none') && /not described yet/i.test(el.innerText))`,
  )
  assert.equal(undescribed, true)
  await page.close()
})

test('a workflow can be turned off without being lost, and back on', skip, async () => {
  const page = await open()
  await page.evaluate(`location.hash = '#workflow/has-a-page'`)
  await page.waitForSelector('#workflow-one [data-status="disabled"]', { timeout: 8000 })
  // An icon, so it has to carry a name of its own.
  assert.equal(
    await page.evaluate(`document.querySelector('#workflow-one [data-status="disabled"]').getAttribute('aria-label')`),
    'Disable',
  )
  await page.click('#workflow-one [data-status="disabled"]')
  await page.waitForFunction(`!!document.querySelector('#workflow-one [data-status="active"]')`, {
    timeout: 8000,
  })

  const off = repo.getWorkflowByName('has-a-page')!
  assert.equal(off.status, 'disabled')
  assert.equal(off.steps.length, 2, 'it keeps everything it had')

  // Enabling is the page's one primary action while it is off, so it is out in the open.
  await page.click('#workflow-one [data-status="active"]')
  await page.waitForFunction(`!document.querySelector('#workflow-one [data-status="active"]')`, {
    timeout: 8000,
  })
  assert.equal(repo.getWorkflowByName('has-a-page')!.status, 'active')
  await page.close()
})

test('deleting a workflow asks first, and says what disabling would do instead', skip, async () => {
  const page = await open()
  await page.evaluate(`location.hash = '#workflow/has-a-page'`)
  await page.waitForSelector('#workflow-one [data-delete]', { timeout: 8000 })
  assert.equal(
    await page.evaluate(`document.querySelector('#workflow-one [data-delete]').getAttribute('aria-label')`),
    'Delete workflow',
  )
  await page.click('#workflow-one [data-delete]')
  await page.waitForSelector('#ask[open]', { timeout: 4000 })
  const body = (await page.evaluate(`document.querySelector('#ask-card p').textContent`)) as string
  assert.match(body, /disable it instead/i)
  await page.click('#ask-stop')
  assert.ok(repo.getWorkflowByName('has-a-page'), 'declining leaves it alone')
  await page.close()
})

test('the token is not in the page source, only in what Connect fetches', skip, async () => {
  // A dashboard left open in a tab should not have the credential sitting in
  // its HTML, where anything that can read the document can read it.
  const page = await open()
  const html = await page.evaluate(`document.documentElement.outerHTML`)
  assert.equal(String(html).includes('Bearer '), false)
  await page.close()
})

test('Download hands over a file rather than navigating the dashboard away', skip, async () => {
  const page = await open()
  await page.evaluate(`document.querySelector('[data-tab="connect"]').click()`)
  const attr = await page.evaluate(
    `document.getElementById('mcp-download').getAttribute('download')`,
  )
  assert.equal(attr, '.mcp.json')
  await page.close()
})

/* ------------------------------------------------- assets that are not images */

/**
 * An asset is whatever a workflow captured, and that was never only pictures.
 *
 * The grid drew an `<img>` for `image/*` and a blank square for everything
 * else, and the viewer held one `<img>` full stop — so an audio clip, a video,
 * a PDF and a captured block of text all opened as a broken picture. The mime
 * has travelled with every asset since the beginning; nothing new had to be
 * stored to tell them apart.
 */

/** A tiny but genuine file of each kind, so nothing renders from a lie. */
async function seedKinds() {
  const assets = await import('../src/core/assets.ts')
  const png = Buffer.from(
    '89504e470d0a1a0a0000000d49484452000000040000000408060000' + '00'.repeat(20),
    'hex',
  )
  const made: Record<string, string> = {}
  const kinds: Array<[string, string, Buffer]> = [
    ['image', 'image/png', png],
    ['audio', 'audio/mpeg', Buffer.from('ID3' + 'x'.repeat(40))],
    ['video', 'video/webm', Buffer.from('\u001aEß£' + 'x'.repeat(40))],
    ['pdf', 'application/pdf', Buffer.from('%PDF-1.4\n' + 'x'.repeat(40))],
    ['text', 'text/plain', Buffer.from('the captured answer, in full')],
    ['other', 'application/zip', Buffer.from('PK\u0003\u0004' + 'x'.repeat(40))],
  ]
  for (const [name, mime, bytes] of kinds) {
    made[name] = assets.store(bytes, { mime, prompt: 'seed ' + name }).id
  }
  return made
}

test('every kind of asset is drawn as the thing it is, not as a blank square', skip, async () => {
  const project = ownProject('Assets By Kind')
  showProject(project.id)
  const made = await seedKinds()

  const page = await open()
  await page.evaluate(`location.hash = '#assets'`)
  await page.waitForFunction(`document.querySelectorAll('#assets .tile').length >= 6`, { timeout: 8000 })

  // Scoped to the grid on purpose: the overview's strip of recent assets
  // carries data-asset as well and comes first in the document, so an unscoped
  // selector reads the wrong element and reports on a thumbnail that is not
  // the one under test.
  const shape = async (id: string) =>
    page.evaluate(`(() => {
      const tile = document.querySelector('#assets [data-asset="${id}"]')
      const thumb = tile.querySelector('.thumb')
      return { tag: thumb.tagName.toLowerCase(), label: thumb.textContent.trim() }
    })()`)

  assert.equal(((await shape(made.image!)) as any).tag, 'img')
  // A video really can show itself; the rest say what they are in words.
  assert.equal(((await shape(made.video!)) as any).tag, 'video')
  assert.deepEqual(await shape(made.audio!), { tag: 'span', label: 'mpeg' })
  assert.deepEqual(await shape(made.pdf!), { tag: 'span', label: 'pdf' })
  assert.deepEqual(await shape(made.text!), { tag: 'span', label: 'plain' })
  assert.deepEqual(await shape(made.other!), { tag: 'span', label: 'zip' })
  await page.close()
})

test('opening one gives you something that can actually play or render it', skip, async () => {
  const made = await seedKinds()
  const page = await open()
  await page.evaluate(`location.hash = '#assets'`)
  await page.waitForFunction(`document.querySelectorAll('#assets .tile').length > 0`, { timeout: 8000 })

  const stageOf = async (id: string) => {
    await page.evaluate(`document.querySelector('#assets [data-asset="${id}"]').click()`)
    await page.waitForFunction(`document.querySelector('#viewer').open`, { timeout: 4000 })
    const tag = await page.evaluate(
      `document.querySelector('#v-stage img, #v-stage video, #v-stage audio, #v-stage iframe, #v-stage pre')?.tagName.toLowerCase()`,
    )

    await page.evaluate(`document.querySelector('#viewer').close()`)
    return tag
  }

  assert.equal(await stageOf(made.image!), 'img')
  assert.equal(await stageOf(made.audio!), 'audio')
  assert.equal(await stageOf(made.video!), 'video')
  assert.equal(await stageOf(made.pdf!), 'iframe')
  assert.equal(await stageOf(made.text!), 'pre')
  await page.close()
})

test('a captured block of text is read, not framed', skip, async () => {
  const made = await seedKinds()
  const page = await open()
  await page.evaluate(`location.hash = '#assets'`)
  await page.waitForFunction(`document.querySelectorAll('#assets .tile').length > 0`, { timeout: 8000 })
  await page.evaluate(`document.querySelector('#assets [data-asset="${made.text}"]').click()`)
  await page.waitForFunction(
    `(document.querySelector('#v-text')?.textContent || '').includes('captured answer')`,
    { timeout: 6000 },
  )
  await page.evaluate(`document.querySelector('#viewer').close()`)
  await page.close()
})

/* ------------------------------------------------------------ bulk delete */

test('nothing selected means no toolbar at all', skip, async () => {
  // A bar that is always there, mostly disabled, is a bar people stop reading.
  const page = await open()
  await page.evaluate(`location.hash = '#assets'`)
  await page.waitForFunction(`document.querySelectorAll('#assets .tile').length > 0`, { timeout: 8000 })
  assert.equal(await page.evaluate(`document.getElementById('bulk').hidden`), true)
  await page.close()
})

test('a selection can be deleted in one decision', skip, async () => {
  const project = ownProject('Bulk Delete')
  showProject(project.id)
  const made = await seedKinds()
  const doomed = [made.audio!, made.pdf!, made.other!]

  const page = await open()
  await page.evaluate(`location.hash = '#assets'`)
  await page.waitForFunction(`document.querySelectorAll('#assets .tile').length >= 6`, { timeout: 8000 })

  for (const id of doomed) await page.click(`[data-pick="${id}"]`)
  await page.waitForFunction(`!document.getElementById('bulk').hidden`, { timeout: 4000 })
  assert.equal(await page.evaluate(`document.getElementById('bulk-count').textContent`), '3 selected')

  await page.click('#bulk-delete')
  await page.waitForSelector('#ask[open]', { timeout: 4000 })
  await page.click('#ask-go')
  await page.waitForFunction(`document.querySelectorAll('#assets .tile').length === 3`, { timeout: 8000 })

  for (const id of doomed) assert.equal(repo.getAsset(id), null, 'gone from the database')
  assert.ok(repo.getAsset(made.image!), 'and nothing else went with them')
  assert.equal(await page.evaluate(`document.getElementById('bulk').hidden`), true, 'the bar stands down')
  await page.close()
})

test('deleting a selection asks first, and declining keeps every one', skip, async () => {
  const made = await seedKinds()
  const page = await open()
  await page.evaluate(`location.hash = '#assets'`)
  await page.waitForFunction(`document.querySelectorAll('#assets .tile').length > 0`, { timeout: 8000 })
  await page.click(`[data-pick="${made.text}"]`)
  await page.click('#bulk-delete')
  await page.waitForSelector('#ask[open]', { timeout: 4000 })
  await page.click('#ask-stop')
  await new Promise((r) => setTimeout(r, 500))
  assert.ok(repo.getAsset(made.text!), 'declining leaves it alone')
  await page.close()
})

test('a selection cannot outlive what is in it', skip, async () => {
  // An asset deleted from somewhere else must not stay ticked and come back on
  // the next Delete, taking an id that now belongs to nothing.
  const project = ownProject('Stale Selection')
  showProject(project.id)
  const made = await seedKinds()

  const page = await open()
  await page.evaluate(`location.hash = '#assets'`)
  await page.waitForFunction(`document.querySelectorAll('#assets .tile').length >= 6`, { timeout: 8000 })
  await page.click(`[data-pick="${made.pdf}"]`)
  await page.waitForFunction(`document.getElementById('bulk-count').textContent === '1 selected'`)

  // Removed behind the page's back, the way an agent would — through the API,
  // so the daemon announces it. A direct repo call changes the database and
  // tells nobody, which is not how anything else removes an asset.
  await fetch(`http://127.0.0.1:${PORT}/api/assets.delete`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...AUTH() },
    body: JSON.stringify({ ids: [made.pdf] }),
  })
  await page.waitForFunction(`document.getElementById('bulk').hidden === true`, { timeout: 8000 })
  await page.close()
})

/* ----------------------------------------- editing a workflow after the fact */

/** A workflow with three steps, one of which should not be there. */
function strayStep(name: string) {
  const step = (id: string, target: string, over: Record<string, unknown> = {}) => ({
    id,
    kind: 'click',
    target,
    timeoutMs: 30000,
    note: 'Click ' + target,
    selectors: [{ strategy: 'id', value: '#' + id, score: 92 }],
    ...over,
  })
  return repo.saveWorkflow({
    projectId: adminActive().id,
    name,
    description: '',
    status: 'active',
    origins: ['https://x.test'],
    profileId: null,
    inputs: [],
    produces: 'none',
    steps: [
      step('one', 'Prompt', {
        kind: 'type',
        valueMode: 'dynamic',
        inputName: 'prompt',
        sampleValue: 'a rope bridge',
        value: '{{prompt}}',
      }),
      step('stray', 'Somewhere else'),
      step('three', 'Generate'),
    ],
  } as never)
}

test('a step in the middle can be removed from its page', skip, async () => {
  // Not offered while recording, and the difference is the argument: a
  // recording has to keep describing what was actually performed, whereas a
  // saved workflow is an artifact being maintained — and the alternative to
  // dropping one stray click is re-recording the other nineteen.
  const project = ownProject('Remove A Step')
  showProject(project.id)
  strayStep('has-a-stray')

  const page = await open()
  await page.evaluate(`location.hash = '#workflow/has-a-stray'`)
  await page.waitForFunction(`document.querySelectorAll('#workflow-one .steps li').length === 3`, {
    timeout: 8000,
  })

  await page.click('#workflow-one [data-drop-step="stray"]')
  await page.waitForSelector('#ask[open]', { timeout: 4000 })
  // It says what it is removing and that it cannot be undone.
  const asked = (await page.evaluate(`document.querySelector('#ask-card p').textContent`)) as string
  assert.match(asked, /Somewhere else/)
  assert.match(asked, /cannot be undone/i)
  await page.click('#ask-go')

  await page.waitForFunction(`document.querySelectorAll('#workflow-one .steps li').length === 2`, {
    timeout: 8000,
  })
  const left = repo.getWorkflowByName('has-a-stray')!
  assert.deepEqual(left.steps.map((s) => s.id), ['one', 'three'])
  await page.close()
})

test('declining leaves the step exactly where it was', skip, async () => {
  strayStep('keep-the-stray')
  const page = await open()
  await page.evaluate(`location.hash = '#workflow/keep-the-stray'`)
  await page.waitForSelector('#workflow-one [data-drop-step="stray"]', { timeout: 8000 })
  await page.click('#workflow-one [data-drop-step="stray"]')
  await page.waitForSelector('#ask[open]', { timeout: 4000 })
  await page.click('#ask-stop')
  await new Promise((r) => setTimeout(r, 400))
  assert.equal(repo.getWorkflowByName('keep-the-stray')!.steps.length, 3)
  await page.close()
})

test('the last step offers no Remove at all', skip, async () => {
  repo.saveWorkflow({
    projectId: adminActive().id,
    name: 'only-one-step',
    description: '',
    status: 'active',
    origins: ['https://x.test'],
    profileId: null,
    inputs: [],
    produces: 'none',
    steps: [
      { id: 'solo', kind: 'click', target: 'Go', timeoutMs: 30000, note: 'Click Go',
        selectors: [{ strategy: 'id', value: '#g', score: 92 }] },
    ],
  } as never)
  const page = await open()
  await page.evaluate(`location.hash = '#workflow/only-one-step'`)
  await page.waitForFunction(`document.querySelectorAll('#workflow-one .steps li').length === 1`, {
    timeout: 8000,
  })
  assert.equal(
    await page.evaluate(`document.querySelectorAll('#workflow-one [data-drop-step]').length`),
    0,
    'a control that always refuses teaches people to ignore controls',
  )
  await page.close()
})

test('the pause between steps is shown in seconds and can be changed', skip, async () => {
  strayStep('has-a-pause')
  const page = await open()
  await page.evaluate(`location.hash = '#workflow/has-a-pause'`)
  await page.waitForSelector('#wf-delay', { timeout: 8000 })
  assert.equal(await page.evaluate(`document.getElementById('wf-delay').value`), '1')

  await page.evaluate(`document.getElementById('wf-delay').value = '2.5'`)
  await page.click('#workflow-one [data-save-delay]')
  await page.waitForFunction(`document.getElementById('wf-delay').value === '2.5'`, { timeout: 8000 })
  assert.equal(repo.getWorkflowByName('has-a-pause')!.stepDelayMs, 2500)
  await page.close()
})

test('a pause below a second is refused by the floor, not by the form', skip, async () => {
  // The input says min=1, but the clamp lives in one place on the server so
  // every road in arrives at the same answer.
  strayStep('pause-floor')
  const page = await open()
  await page.evaluate(`location.hash = '#workflow/pause-floor'`)
  await page.waitForSelector('#wf-delay', { timeout: 8000 })
  assert.equal(await page.evaluate(`document.getElementById('wf-delay').getAttribute('min')`), '1')

  await page.evaluate(`
    fetch('/api/workflows.setStepDelay', { method: 'POST',
      headers: { 'content-type': 'application/json', 'x-atelier-ui': '1' },
      body: JSON.stringify({ name: 'pause-floor', stepDelayMs: 50 }) })
  `)
  await new Promise((r) => setTimeout(r, 600))
  assert.equal(repo.getWorkflowByName('pause-floor')!.stepDelayMs, 1000)
  await page.close()
})

/* ------------------------------------------------- export and import --- */

const withStaticSecret = (name: string) =>
  repo.saveWorkflow({
    projectId: adminActive().id,
    name,
    description: '',
    status: 'active',
    origins: ['https://c.test'],
    profileId: null,
    inputs: [],
    produces: 'none',
    steps: [
      {
        id: 'k', kind: 'type', target: 'API key', timeoutMs: 5000, valueMode: 'static',
        value: 'sk-dash-secret', sampleValue: 'sk-dash-secret',
        selectors: [{ strategy: 'id', value: '#k', score: 92 }],
      },
    ],
  } as never)

test('the export and import controls are not inside the list that is redrawn on every state push', skip, async () => {
  // A checkbox or a file picker rebuilt under the pointer loses the click.
  const page = await open()
  await page.evaluate(`location.hash = '#workflows'`)
  await page.waitForSelector('#wf-export', { timeout: 8000 })
  assert.equal(
    await page.evaluate(`!!document.querySelector('#workflows #wf-export, #workflows #wf-import, #workflows #wf-export-values')`),
    false,
  )
  await page.close()
})

test('Export downloads a file without typed text, and with it only when the box is ticked', skip, async () => {
  withStaticSecret('dash-secret')
  const page = await open()
  await page.evaluate(`location.hash = '#workflows'`)
  await page.waitForSelector('#wf-export', { timeout: 8000 })
  // Capture what would have been downloaded instead of fighting the browser's
  // download shelf: the page's own function is a global and can be swapped.
  await page.evaluate(`window.__dl = []; window.download = (n, c) => window.__dl.push({ n, c })`)

  // Clicked from the page, not by coordinates: puppeteer scrolls the target to
  // the top of the viewport, where the sticky header sits on top of it.
  await page.evaluate(`document.getElementById('wf-export').click()`)
  await page.waitForFunction(`window.__dl.length === 1`, { timeout: 8000 })
  const plain = await page.evaluate(`window.__dl[0]`)
  assert.match(plain.n, /^atelier-workflows-\d{4}-\d{2}-\d{2}\.json$/)
  const plainBundle = JSON.parse(plain.c)
  assert.equal(plainBundle.format, 'atelier.workflows')
  assert.equal(plainBundle.includesRecordedValues, false)
  assert.ok(!plain.c.includes('sk-dash-secret'), 'the secret must not be in a default export')
  assert.ok(plainBundle.workflows.some((w: any) => w.name === 'dash-secret'))

  await page.evaluate(`document.getElementById('wf-export-values').click()`)
  await page.evaluate(`document.getElementById('wf-export').click()`)
  await page.waitForFunction(`window.__dl.length === 2`, { timeout: 8000 })
  const withValues = await page.evaluate(`window.__dl[1]`)
  assert.match(withValues.n, /-with-values\.json$/, 'a file that holds secrets says so in its name')
  assert.ok(withValues.c.includes('sk-dash-secret'))
  assert.equal(JSON.parse(withValues.c).includesRecordedValues, true)
  await page.close()
})

test('Import takes a file in as drafts and says what a person still has to do', skip, async () => {
  withStaticSecret('dash-source')
  const page = await open()
  await page.evaluate(`location.hash = '#workflows'`)
  await page.waitForSelector('#wf-import', { timeout: 8000 })

  const bundle = await page.evaluate(`
    fetch('/api/workflows.export', { method: 'POST', headers: { 'content-type': 'application/json', 'x-atelier-ui': '1' },
      body: JSON.stringify({ names: ['dash-source'] }) }).then(r => r.json()).then(p => p.result.bundle)
  `)
  // Same name as one that exists, so the rename path is the one exercised.
  await page.evaluate(
    `window.importWorkflows({ name: 'bundle.json', text: async () => ${JSON.stringify(JSON.stringify(bundle))} })`,
  )
  await page.waitForSelector('#ask-card', { timeout: 8000 })
  await page.waitForFunction(`/imported as drafts/.test(document.getElementById('ask-card').textContent)`, { timeout: 8000 })
  const said = await page.evaluate(`document.getElementById('ask-card').textContent`)
  assert.match(said, /dash-source \(imported\)/)
  assert.match(said, /needs a value for: API key/)

  const made = repo.getWorkflowByName('dash-source (imported)')!
  assert.equal(made.status, 'draft')
  assert.equal(made.steps[0]!.value, undefined)
  assert.equal(repo.getWorkflowByName('dash-source')!.status, 'active', 'the original is untouched')
  await page.close()
})

test('Import refuses a file that is not JSON, and one that is not a bundle, and saves nothing', skip, async () => {
  const before = repo.listWorkflows().length
  const page = await open()
  await page.evaluate(`location.hash = '#workflows'`)
  await page.waitForSelector('#wf-import', { timeout: 8000 })

  await page.evaluate(`window.importWorkflows({ name: 'x.json', text: async () => '{nope' })`)
  await page.waitForFunction(`/not valid JSON/.test(document.getElementById('ask-card').textContent)`, { timeout: 8000 })
  await page.evaluate(`document.getElementById('ask-go').click()`)

  await page.evaluate(`window.importWorkflows({ name: 'y.json', text: async () => '{"hello": 1}' })`)
  await page.waitForFunction(`/not an Atelier workflow bundle/.test(document.getElementById('ask-card').textContent)`, { timeout: 8000 })
  assert.equal(repo.listWorkflows().length, before)
  await page.close()
})

/* ------------------------------------------ extension setup, on Connect --- */

test('Connect walks through installing the extension, and the download is offered', skip, async () => {
  const page = await open()
  await page.evaluate(`location.hash = '#connect'`)
  await page.waitForSelector('#ext-card', { timeout: 8000 })
  assert.equal(await page.evaluate(`document.getElementById('ext-download').getAttribute('href')`), '/extension.zip')
  assert.equal(await page.evaluate(`document.getElementById('ext-download').hidden`), false)
  assert.match(await page.evaluate(`document.getElementById('ext-card').textContent`), /Developer mode/)
  assert.match(await page.evaluate(`document.getElementById('ext-version').textContent`), /^version \d+\.\d+\.\d+/)
  await page.close()
})

test('Connect has two tabs, Agent first and open, and only the chosen one is shown', skip, async () => {
  const page = await open()
  await page.evaluate(`location.hash = '#connect'`)
  await page.waitForSelector('#ctab-agent', { timeout: 8000 })
  const shown = () => page.evaluate(
    `['browser','agent'].filter(t => !document.getElementById('cpanel-' + t).hidden)`,
  )
  assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('.subtabs [role="tab"]')].map(b => b.dataset.ctab)`), ['agent', 'browser'])
  assert.deepEqual(await shown(), ['agent'])
  assert.ok(String(await page.evaluate(`document.getElementById('mcp-json').textContent`)).includes('mcpServers'))
  await page.click('#ctab-browser')
  assert.deepEqual(await shown(), ['browser'])
  assert.equal(await page.evaluate(`document.getElementById('ctab-browser').getAttribute('aria-selected')`), 'true')
  await page.focus('#ctab-browser')
  await page.keyboard.press('ArrowLeft')
  assert.deepEqual(await shown(), ['agent'])
  await page.close()
})

test('the card says not connected until a browser says hello, then says connected without a reload', skip, async () => {
  const { WebSocket } = await import('ws')
  const page = await open()
  await page.evaluate(`location.hash = '#connect'`)
  await page.waitForSelector('#ext-status', { timeout: 8000 })
  assert.match(await page.evaluate(`document.getElementById('ext-status').textContent`), /not connected/)

  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`)
  await new Promise<void>((resolve) => ws.on('open', () => {
    ws.send(JSON.stringify({ t: 'hello', profileId: 'dash-ext', label: 'Dash Chrome', browser: 'chrome', version: '0.0.1', session: accounts.openAccess(accounts.sessionFor(SESSION)!.sessionId).token }))
    resolve()
  }))
  await page.waitForFunction(`/connected/.test(document.getElementById('ext-status').textContent) && !/not connected/.test(document.getElementById('ext-status').textContent)`, { timeout: 8000 })
  const said = await page.evaluate(`document.getElementById('ext-status').textContent`)
  assert.match(said, /Dash Chrome \(v0\.0\.1\)/)
  assert.match(said, /out of date/, 'a copy older than the bundled one is called out')

  ws.close()
  await page.waitForFunction(`/not connected/.test(document.getElementById('ext-status').textContent)`, { timeout: 8000 })
  await page.close()
})

/* -------------------------------------- the workflow list and its page --- */

/** Own fixtures, so these do not depend on what an earlier test left behind. */
function listFixture(name: string, status: 'draft' | 'active', origin: string, decayed = false) {
  const w = repo.saveWorkflow({
    projectId: adminActive().id,
    name,
    description: 'Fixture for the list tests.',
    status,
    origins: [origin],
    profileId: null,
    inputs: [],
    produces: 'text',
    steps: [
      { id: 'a', kind: 'navigate', selectors: [], value: origin, timeoutMs: 5000 },
      {
        id: 'b', kind: 'click', target: 'Export', timeoutMs: 5000,
        selectors: [
          { strategy: 'testid', value: '[data-testid="x"]', score: 98 },
          { strategy: 'xpath', value: '/html/body/button', score: 30 },
        ],
      },
    ],
  } as never)
  repo.recordStepMatch(w.id, 'b', decayed ? 'xpath' : 'testid', decayed ? 30 : 98)
  return w
}
/** Fresh for every test: earlier tests in this file delete workflows in bulk. */
function listFixtures() {
  for (const name of ['zz-draft', 'zz-decayed', 'zz-fine']) {
    const old = repo.getWorkflowByName(name)
    if (old) repo.deleteWorkflow(old.id)
  }
  listFixture('zz-draft', 'draft', 'https://b.test')
  listFixture('zz-decayed', 'active', 'https://c.test', true)
  listFixture('zz-fine', 'active', 'https://d.test')
}


test('the list puts what needs you first, and a draft only offers review, never Activate', skip, async () => {
  listFixtures()
  const page = await open()
  await page.evaluate(`location.hash = '#workflows'`)
  await page.waitForSelector('#workflows .wl-row', { timeout: 8000 })

  const groups = (await page.evaluate(
    `[...document.querySelectorAll('#workflows .wl-group')].map(g => ({
       head: g.querySelector('.wl-head')?.firstChild?.textContent,
       names: [...g.querySelectorAll('.wl-name')].map(n => n.textContent)
     }))`,
  )) as Array<{ head: string; names: string[] }>
  const needs = groups.find((g) => g.head === 'Needs you')
  assert.ok(needs, 'a group for what needs attention')
  assert.ok(needs!.names.includes('zz-draft'), 'a draft is waiting on you')
  assert.ok(needs!.names.includes('zz-decayed'), 'so is one that is decaying')
  assert.equal(groups[0]!.head, 'Needs you', 'and it comes first')

  // Activating is a decision made after reading the steps and origins on the
  // workflow's own page, so no row offers it.
  assert.equal(await page.evaluate(`document.querySelectorAll('#workflows [data-activate]').length`), 0)
  const draftSays = await page.evaluate(
    `[...document.querySelectorAll('#workflows .wl-row')].find(r => r.dataset.open === 'zz-draft').innerText`,
  )
  assert.match(draftSays as string, /Review/)
  await page.close()
})

test('a row opens its workflow by click and by keyboard', skip, async () => {
  listFixtures()
  const page = await open()
  await page.evaluate(`location.hash = '#workflows'`)
  await page.waitForSelector('#workflows .wl-row[data-open="zz-fine"]', { timeout: 8000 })
  assert.equal(
    await page.evaluate(`document.querySelector('#workflows .wl-row').getAttribute('role')`),
    'link',
  )
  await page.evaluate(`document.querySelector('#workflows .wl-row[data-open="zz-fine"]').focus()`)
  await page.keyboard.press('Enter')
  await page.waitForFunction(`location.hash === '#workflow/zz-fine'`, { timeout: 4000 })
  await page.close()
})

test('a state frame that changes nothing visible does not rebuild the list or close the menu', skip, async () => {
  listFixtures()
  const page = await open()
  await page.evaluate(`location.hash = '#workflows'`)
  await page.waitForSelector('#workflows .wl-row', { timeout: 8000 })
  // Mark a row, then redraw with the same data, which is what every frame does.
  await page.evaluate(`document.querySelector('#workflows .wl-row').dataset.mark = 'same'`)
  await page.evaluate(`render(latest)`)
  assert.equal(
    await page.evaluate(`document.querySelector('#workflows .wl-row').dataset.mark`),
    'same',
    'an unchanged list is left alone, so a click in flight is not swallowed',
  )

  await page.evaluate(`location.hash = '#workflow/zz-fine'`)
  await page.waitForSelector('#workflow-one #wf-delay', { timeout: 8000 })
  // Half-typed text survives one too.
  await page.evaluate(`document.getElementById('wf-delay').value = '3.5'`)
  await page.evaluate(`render(latest)`)
  assert.equal(await page.evaluate(`document.getElementById('wf-delay').value`), '3.5')
  await page.close()
})

test('the facts panel sits beside the hero, and every step carries an icon', skip, async () => {
  listFixtures()
  const page = await open()
  await page.setViewport({ width: 1440, height: 900 })
  await page.evaluate(`location.hash = '#workflow/zz-fine'`)
  await page.waitForSelector('#workflow-one .wd-aside', { timeout: 8000 })
  const box = (await page.evaluate(`(() => {
    const r = (q) => document.querySelector('#workflow-one ' + q).getBoundingClientRect()
    const a = r('.wd-aside'), t = r('.wd-title'), x = r('.wd-actions')
    return { asideLeft: a.left, asideTop: a.top, titleRight: t.right, titleTop: t.top,
             actionsRight: x.right, actionsTop: x.top, asideLeftEdge: a.left }
  })()`)) as Record<string, number>
  assert.ok(box.asideLeft > box.actionsRight, 'the panel is to the right of the actions, not under them')
  assert.ok(Math.abs(box.asideTop - box.titleTop) < 24, 'and starts level with the hero')
  assert.ok(box.actionsTop - box.titleTop < 40, 'the actions are on the title row')

  const missing = await page.evaluate(
    `[...document.querySelectorAll('#workflow-one .steps li')].filter(li => !li.querySelector('.st-node svg path, .st-node svg circle, .st-node svg rect')).length`,
  )
  assert.equal(missing, 0, 'no step is without an icon')
  assert.equal(await page.evaluate(`!!document.querySelector('#workflow-one [data-menu]')`), false, 'no overflow menu')
  await page.close()
})

test('a draft is activated from its own page, and only a step that is not fine says anything', skip, async () => {
  listFixtures()
  const page = await open()
  await page.evaluate(`location.hash = '#workflow/zz-draft'`)
  await page.waitForSelector('#workflow-one [data-activate]', { timeout: 8000 })
  assert.match(
    await page.evaluate(`document.querySelector('#workflow-one .wd-state').innerText`) as string,
    /Draft/,
  )
  // The origins it will act on are on the page it is activated from.
  assert.match(await page.evaluate(`document.querySelector('#workflow-one .wd-facts').innerText`) as string, /https:\/\/b\.test/)

  await page.evaluate(`location.hash = '#workflow/zz-decayed'`)
  await page.waitForSelector('#workflow-one .steps li', { timeout: 8000 })
  assert.equal(await page.evaluate(`!!document.querySelector('#workflow-one [data-activate]')`), false)
  assert.equal(
    await page.evaluate(`document.querySelectorAll('#workflow-one .steps li.bad, #workflow-one .steps li.warn').length`),
    1,
    'the one step matching on position is marked on the rail',
  )
  assert.match(
    await page.evaluate(`document.querySelector('#workflow-one .st-note').innerText`) as string,
    /Repoint it from the popup/,
  )

  await page.evaluate(`location.hash = '#workflow/zz-fine'`)
  await page.waitForSelector('#workflow-one .steps li', { timeout: 8000 })
  assert.equal(
    await page.evaluate(`document.querySelectorAll('#workflow-one .st-note').length`),
    0,
    'a step that matches on what it was recorded with has nothing to say',
  )
  await page.close()
})

test('the filter appears only for a long list, and narrows it', skip, async () => {
  listFixtures()
  const page = await open()
  await page.evaluate(`location.hash = '#workflows'`)
  await page.waitForSelector('#workflows .wl-row', { timeout: 8000 })
  const count = (await page.evaluate(`latest.workflows.length`)) as number
  assert.equal(await page.evaluate(`document.getElementById('wf-filter').hidden`), count <= 6)
  if (count > 6) {
    await page.type('#wf-filter', 'decayed')
    await page.waitForFunction(`document.querySelectorAll('#workflows .wl-row').length === 1`, { timeout: 4000 })
    await page.evaluate(`document.getElementById('wf-filter').value = ''`)
    await page.type('#wf-filter', 'zzz-nothing-like-this')
    await page.waitForFunction(`/No workflow matches/.test(document.getElementById('workflows').innerText)`, { timeout: 4000 })
  }
  await page.close()
})

/* ----------------------------------------- assets: filter, group and tags --- */

/** Assets of several kinds, workflows, ages and tags, in this project. */
async function seedView() {
  const { open: dbOpen } = await import('../src/db/index.ts')
  const assets = await import('../src/core/assets.ts')
  const day = 86_400_000
  const specs: Array<[string, string, string | null, number, string[]]> = [
    ['v-a', 'image/png', 'view-wf-one', 0.1, ['alpha', 'beta']],
    ['v-b', 'image/png', 'view-wf-one', 2, ['alpha']],
    ['v-c', 'audio/mpeg', 'view-wf-two', 5, []],
    ['v-d', 'application/pdf', 'view-wf-two', 12, ['beta']],
    ['v-e', 'text/plain', null, 60, ['alpha', 'beta']],
  ]
  const out: string[] = []
  for (const [seed, mime, wf, days, tags] of specs) {
    const a = assets.store(Buffer.from(seed + Math.random()), { mime, workflowName: wf, description: seed })
    dbOpen().prepare('UPDATE asset SET created_at = ? WHERE id = ?').run(new Date(Date.now() - days * day).toISOString(), a.id)
    if (tags.length) repo.tagAssets([a.id], { add: tags })
    out.push(a.id)
  }
  return out
}

test('the Assets page filters and groups exactly as an agent asking for the same thing does', skip, async () => {
  await seedView()
  const q = await import('../src/core/assetquery.ts')
  const page = await open()
  await page.evaluate(`location.hash = '#assets'`)
  await page.waitForFunction(`document.querySelectorAll('#assets [data-asset]').length > 0`, { timeout: 8000 })

  const cases: Array<[string, object, object]> = [
    ['everything', {}, {}],
    ['one type', { types: ['image'] }, { types: ['image'] }],
    ['two workflows', { workflows: ['view-wf-one', 'view-wf-two'] }, { workflows: ['view-wf-one', 'view-wf-two'] }],
    ['no workflow', { workflows: [''] }, { workflows: [''] }],
    ['this week', { date: 'week' }, { date: 'week' }],
    ['older', { date: 'older' }, { date: 'older' }],
    ['every tag', { tags: ['alpha', 'beta'] }, { tags: ['alpha', 'beta'] }],
    ['untagged', { tags: ['__untagged__'] }, { untagged: true }],
    ['combined', { types: ['image'], date: 'week', tags: ['alpha'] }, { types: ['image'], date: 'week', tags: ['alpha'] }],
  ]
  for (const [name, view, query] of cases) {
    await page.evaluate(`view = Object.assign({ types: [], workflows: [], date: 'any', tags: [], group: 'none' }, ${JSON.stringify(view)}); renderAssetsView(latest)`)
    const got = (await page.evaluate(`[...document.querySelectorAll('#assets [data-asset]')].map(e => e.dataset.asset)`)) as string[]
    const want = q.queryAssets(repo.listAssets(1000), query).assets.map((a: { id: string }) => a.id)
    assert.deepEqual(got, want, name)
  }

  for (const by of ['type', 'workflow', 'date', 'tag']) {
    await page.evaluate(`view = { types: [], workflows: [], date: 'any', tags: [], group: '${by}' }; renderAssetsView(latest)`)
    const got = (await page.evaluate(
      `[...document.querySelectorAll('#assets .ag')].map(s => [s.querySelector('.ag-head').firstChild.textContent, s.querySelectorAll('[data-asset]').length])`,
    )) as Array<[string, number]>
    const want = q.queryAssets(repo.listAssets(1000), { group: by }).groups.map((g: any) => [g.label, g.assets.length])
    assert.deepEqual(got, want, 'grouped by ' + by)
  }
  await page.evaluate(`view = { types: [], workflows: [], date: 'any', tags: [], group: 'none' }; saveView()`)
  await page.close()
})

test('filter menus open one at a time, close on Escape, and the choice survives a reload', skip, async () => {
  await seedView()
  const page = await open()
  await page.evaluate(`localStorage.removeItem('atelier:assets-view'); location.hash = '#assets'`)
  await page.waitForSelector('[data-fm="type"]', { timeout: 8000 })
  await page.waitForFunction(`!document.getElementById('ab').hidden`, { timeout: 8000 })

  await page.click('[data-fm="type"]')
  assert.equal(await page.evaluate(`document.getElementById('fm-type').hidden`), false)
  await page.click('[data-fm="tags"]')
  assert.equal(await page.evaluate(`document.getElementById('fm-type').hidden`), true, 'one at a time')
  assert.equal(await page.evaluate(`document.getElementById('fm-tags').hidden`), false)
  await page.keyboard.press('Escape')
  assert.equal(await page.evaluate(`document.getElementById('fm-tags').hidden`), true)

  await page.click('[data-fm="type"]')
  await page.click('#fm-type [data-v="image"]')
  assert.equal(await page.evaluate(`document.getElementById('fm-type').hidden`), false, 'a multiple choice stays open')
  assert.match(await page.evaluate(`document.querySelector('[data-fm="type"]').textContent`) as string, /Type · 1/)
  assert.equal(await page.evaluate(`document.querySelectorAll('#assets [data-asset]').length === latest.assets.filter(a => a.mime.indexOf('image/') === 0).length`), true)
  assert.match(await page.evaluate(`document.getElementById('af-count').textContent`) as string, /\d+ of \d+/)

  await page.click('[data-fm="group"]')
  await page.click('#fm-group [data-v="tag"]')
  assert.equal(await page.evaluate(`document.getElementById('fm-group').hidden`), true, 'a single choice closes')

  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForFunction(`document.querySelectorAll('#assets .ag').length > 0`, { timeout: 8000 })
  assert.deepEqual(await page.evaluate(`[view.types, view.group]`), [['image'], 'tag'])

  await page.click('#af-clear')
  assert.equal(await page.evaluate(`view.types.length`), 0)
  await page.evaluate(`view.group = 'none'; saveView()`)
  await page.close()
})

test('a tag is added by typing, reused whatever the case, and taken off with its cross', skip, async () => {
  const [a, b] = await seedView()
  const page = await open()
  await page.evaluate(`localStorage.removeItem('atelier:assets-view'); location.hash = '#assets'`)
  await page.waitForSelector(`#assets [data-asset="${a}"]`, { timeout: 8000 })
  await page.evaluate(`document.querySelector('#assets [data-asset="${a}"]').click()`)
  await page.waitForSelector('#viewer[open] #v-tag-in', { timeout: 4000 })

  await page.type('#v-tag-in', 'Fresh idea')
  assert.match(await page.evaluate(`document.getElementById('v-tag-sug').textContent`) as string, /Create “Fresh idea”/)
  await page.keyboard.press('Enter')
  await page.waitForFunction(`[...document.querySelectorAll('#v-tags .tg')].some(t => t.textContent.indexOf('Fresh idea') === 0)`, { timeout: 8000 })
  assert.ok(repo.getAsset(a!)!.tags.includes('Fresh idea'))

  await page.close()

  const page2 = await open()
  await page2.evaluate(`location.hash = '#assets'`)
  await page2.waitForSelector(`#assets [data-asset="${b}"]`, { timeout: 8000 })
  await page2.evaluate(`document.querySelector('#assets [data-asset="${b}"]').click()`)
  await page2.waitForSelector('#viewer[open] #v-tag-in', { timeout: 4000 })
  // What exists is offered, even typed in another case, and committing it reuses it.
  await page2.type('#v-tag-in', 'FRESH')
  assert.match(await page2.evaluate(`document.getElementById('v-tag-sug').textContent`) as string, /Fresh idea/)
  await page2.evaluate(`document.getElementById('v-tag-in').value = ''`)
  await page2.type('#v-tag-in', 'fresh IDEA,')
  await page2.waitForFunction(`document.querySelector('#v-tags') && document.querySelector('#v-tags').textContent.indexOf('Fresh idea') >= 0`, { timeout: 8000 })
  assert.deepEqual(repo.listTags().filter((t) => t.name.toLowerCase() === 'fresh idea').map((t) => t.name), ['Fresh idea'], 'one tag, not two')

  const before = repo.getAsset(b!)!.tags.length
  await page2.click('#v-tags [data-untag="Fresh idea"]')
  await page2.waitForFunction(`document.querySelectorAll('#v-tags .tg').length === ${before - 1}`, { timeout: 8000 })
  assert.equal(repo.getAsset(b!)!.tags.some((t) => t === 'Fresh idea'), false)
  assert.ok(repo.listTags().some((t) => t.name === 'Fresh idea'), 'and the tag is still there to reuse')
  await page2.close()
})

test('a selection can be tagged in one go', skip, async () => {
  const [a, b] = await seedView()
  const page = await open()
  await page.evaluate(`localStorage.removeItem('atelier:assets-view'); location.hash = '#assets'`)
  await page.waitForSelector(`#assets [data-pick="${a}"]`, { timeout: 8000 })
  // Evaluated rather than clicked: with this many tiles the checkbox can be
  // scrolled under the sticky header, and a real click would land on that.
  await page.evaluate(`document.querySelector('#assets [data-pick="${a}"]').click()`)
  await page.evaluate(`document.querySelector('#assets [data-pick="${b}"]').click()`)
  await page.click('#bulk-tag')
  await page.type('#bulk-tag-in', 'batch-tag')
  await page.keyboard.press('Enter')
  await page.waitForFunction(
    `latest.assets.filter(x => [${JSON.stringify(a)}, ${JSON.stringify(b)}].indexOf(x.id) >= 0 && x.tags.indexOf('batch-tag') >= 0).length === 2`,
    { timeout: 8000 },
  )
  await page.close()
})

/* ------------------------------------------------- projects: pages, export, import --- */

test('the Projects page lists projects as cards and opens one on its own page', skip, async () => {
  const mine = ownProject('Cards test', 'a note for the card')
  const page = await open()
  await page.evaluate(`location.hash = '#projects'`)
  await page.waitForSelector(`[data-open-project$="/${mine.slug}"]`, { timeout: 8000 })
  const card = (await page.evaluate(`document.querySelector('[data-open-project$="/${mine.slug}"]').innerText`)) as string
  assert.match(card, /Cards test/)
  assert.match(card, /a note for the card/)
  assert.match(card, /Empty/)
  assert.match(card, /Switch to/)
  assert.equal(await page.evaluate(`document.querySelectorAll('#projects .wl-row .pill.go').length`), 1, 'one project is showing')
  assert.equal(await page.evaluate(`!!document.getElementById('proj-form')`), false, 'the old form and its hint are gone')

  // A card's own button does what it says and does not also open the card.
  await page.click(`[data-open-project$="/${mine.slug}"]`)
  await page.waitForFunction(`/^#project\\/[a-z0-9-]+\\/${mine.slug}$/.test(location.hash)`, { timeout: 4000 })
  await page.waitForSelector('#project-one .wd-name', { timeout: 4000 })
  assert.equal(await page.evaluate(`document.querySelector('#project-one .wd-name').textContent`), 'Cards test')
  assert.equal(await page.evaluate(`document.getElementById('tab-projects').getAttribute('aria-selected')`), 'true')
  // Empty: nothing to choose between, so no card of disabled boxes.
  assert.match((await page.evaluate(`document.getElementById('project-one').innerText`)) as string, /Nothing to export yet/)
  assert.equal(await page.evaluate(`document.querySelector('[data-delproj]') !== null`), true, 'an empty project that is not showing can be deleted')

  await page.click('[data-goto="projects"]')
  await page.waitForSelector('#projects .wl-row')
  await page.close()
})

test('the project page names why it cannot be deleted, and a note is edited in place', skip, async () => {
  const [a] = await seedView()
  const page = await open()
  const here = adminActive()
  await page.evaluate(`location.hash = '#project/${here.slug}'`)
  await page.waitForSelector('#project-one .wd-name', { timeout: 8000 })
  assert.equal(await page.evaluate(`document.querySelector('[data-tip^="Switch to another"]') !== null`), true)
  assert.equal(await page.evaluate(`document.querySelector('[data-delproj]') === null`), true)

  await page.click('[data-edit-note]')
  await page.waitForSelector('#proj-note')
  await page.evaluate(`document.getElementById('proj-note').value = 'Written on the page'`)
  await page.click('[data-save-note]')
  await page.waitForFunction(`document.querySelector('#project-one .wd-lede') && document.querySelector('#project-one .wd-lede').textContent === 'Written on the page'`, { timeout: 8000 })
  assert.equal(repo.getProject(here.id)!.note, 'Written on the page')
  void a
  await page.close()
})

test('Download gives a zip of exactly what is ticked', skip, async () => {
  await seedView()
  const here = adminActive()
  const page = await open()
  await page.evaluate(`location.hash = '#project/${here.slug}'`)
  await page.waitForSelector('[data-xsel="assets"]', { timeout: 8000 })
  // Catch the file the page offers instead of letting the browser save it.
  await page.evaluate(`
    window.__got = null
    const click = HTMLAnchorElement.prototype.click
    HTMLAnchorElement.prototype.click = function () {
      if (this.download) {
        const name = this.download
        fetch(this.href).then(r => r.arrayBuffer()).then(b => { window.__got = { name, bytes: Array.from(new Uint8Array(b.slice(0, 4))), size: b.byteLength } })
        return
      }
      return click.call(this)
    }
  `)
  await page.click('[data-xsel="workflows"]')   // untick workflows
  await page.waitForFunction(`!document.querySelector('[data-xsel="values"]')`, { timeout: 4000 })
  await page.click('[data-xsel="stats"]')       // untick run history
  await page.click('[data-export]')
  await page.waitForFunction(`window.__got`, { timeout: 15000 })
  const got = (await page.evaluate(`window.__got`)) as { name: string; bytes: number[]; size: number }
  assert.match(got.name, /^atelier-.*\.zip$/)
  assert.deepEqual(got.bytes, [0x50, 0x4b, 0x03, 0x04], 'not a zip')

  // And what it holds is what was ticked: assets, no workflows, no stats.
  const res = await fetch(`http://127.0.0.1:${PORT}/project.zip?project=${here.id}&assets=1`, { headers: AUTH() })
  const { readZip } = await import('../src/core/zipread.ts')
  const names = [...readZip(Buffer.from(await res.arrayBuffer())).keys()]
  assert.ok(names.some((n) => n.startsWith('assets/')) && !names.some((n) => n.startsWith('workflows/') || n.startsWith('stats/')))
  await page.evaluate(`PSEL.workflows = true; PSEL.stats = true; PSEL.values = false`)
  await page.close()
})

test('Import reads the file, says what is in it, and lands on the new project', skip, async () => {
  const [a] = await seedView()
  const here = adminActive()
  const pack = await import('../src/core/projectpack.ts')
  const { body } = pack.exportProject(here.id, { workflows: true, assets: true, stats: true, values: false }, { version: 'test' })
  const { mkdtempSync: mk, writeFileSync: wr } = await import('node:fs')
  const { tmpdir: td } = await import('node:os')
  const { join: j } = await import('node:path')
  const file = j(mk(j(td(), 'atelier-imp-')), 'project.zip')
  wr(file, body)

  const before = repo.listProjects().length
  const page = await open()
  await page.evaluate(`location.hash = '#projects'`)
  await page.waitForSelector('#proj-file', { hidden: false } as any).catch(() => {})
  const input = await page.$('#proj-file')
  await input!.uploadFile(file)
  await page.waitForSelector('#imp[open] #imp-go', { timeout: 8000 })

  const dialog = (await page.evaluate(`document.getElementById('imp-card').innerText`)) as string
  assert.match(dialog, /Import project/)
  assert.match(dialog, /Workflows/)
  assert.match(dialog, /Assets/)
  assert.match(dialog, /without the text typed while recording/)
  assert.equal(repo.listProjects().length, before, 'looking at a file must not write')
  const suggested = (await page.evaluate(`document.getElementById('imp-name').value`)) as string
  assert.match(suggested, /\(imported/, 'a taken name is suffixed, not refused')

  // Run history follows the workflows: unticking them takes it off the list.
  await page.evaluate(`document.querySelector('[data-isel="workflows"]').click()`)
  assert.equal(await page.evaluate(`document.querySelector('[data-isel="stats"]').disabled`), true)
  await page.evaluate(`document.querySelector('[data-isel="workflows"]').click()`)

  await page.click('#imp-go')
  await page.waitForFunction(`location.hash.indexOf('#project/') === 0 && location.hash !== '#project/${here.slug}'`, { timeout: 10000 })
  assert.equal(repo.listProjects().length, before + 1)
  assert.equal(adminActive().id, here.id, 'importing must not switch projects')
  await page.waitForSelector('#project-one .wd-name', { timeout: 6000 })
  const made = repo.listProjects().find((p) => p.id !== here.id && p.name === suggested)!
  assert.ok(made, 'the project was made with the name in the box')
  assert.equal(repo.listAssets(1000, undefined, made.id).length >= 1, true)
  void a

  // A file that is not one of ours is explained and nothing is made.
  const bad = j(mk(j(td(), 'atelier-imp-')), 'nope.zip')
  wr(bad, 'not a zip at all')
  await page.evaluate(`location.hash = '#projects'`)
  await (await page.$('#proj-file'))!.uploadFile(bad)
  await page.waitForFunction(`document.getElementById('ask').open && /not a zip/.test(document.getElementById('ask-card').innerText)`, { timeout: 6000 })
  assert.equal(repo.listProjects().length, before + 1)
  await page.close()
})


/* ------------------------------------------------- accounts and roles --- */

/** A page signed in as somebody else, or as nobody. */
async function openAsSession(secret: string | null, path = '/') {
  // A context of its own: cookies are shared by every page in one, so the
  // admin's would otherwise be on a page meant to belong to nobody.
  const context = await (browser.createBrowserContext ? browser.createBrowserContext() : browser.createIncognitoBrowserContext())
  const page = await context.newPage()
  opened.push(page)
  contexts.push(context)
  await page.setViewport({ width: 1000, height: 900 })
  if (secret) await page.setCookie({ name: 'atelier_session', value: secret, url: `http://127.0.0.1:${PORT}/` })
  await page.goto(`http://127.0.0.1:${PORT}${path}`, { waitUntil: 'domcontentloaded' })
  return page
}

/** A second person, a plain user of one project, with a session of their own. */
function makeUser(projectId: string, email: string) {
  const a = accounts.createAccount(email, 'Plain User', 'not-a-real-hash')
  accounts.grant(a.id, projectId, 'user')
  return { account: a, secret: accounts.openSession(a.id).secret }
}

test('a signed-out visitor is asked to sign in and sees nothing of any project', skip, async () => {
  const page = await openAsSession(null)
  await page.waitForFunction(`document.body.classList.contains('authing')`, { timeout: 8000 })
  assert.match(await page.evaluate(`document.getElementById('gate-card').textContent`), /Sign in/)
  // A page that takes the place of the app, not a layer over it.
  assert.equal(await page.evaluate(`getComputedStyle(document.querySelector('.app')).display`), 'none')
  assert.notEqual(await page.evaluate(`getComputedStyle(document.getElementById('auth')).display`), 'none')
  assert.equal(await page.evaluate(`document.querySelectorAll('dialog[open]').length`), 0)
  assert.equal(await page.evaluate(`document.querySelectorAll('.kpi').length`), 0, 'no project data was drawn')
  await page.close()
})

test('a wrong password is said plainly, and the right one opens the dashboard', skip, async () => {
  const page = await openAsSession(null)
  await page.waitForSelector('#g-email', { timeout: 8000 })
  await page.type('#g-email', ADMIN.email)
  await page.type('#g-pass', 'definitely not it')
  await page.click('#gate-go')
  await page.waitForFunction(`document.getElementById('gate-err').textContent.length > 0`, { timeout: 8000 })
  assert.match(await page.evaluate(`document.getElementById('gate-err').textContent`), /not right/)
  await page.$eval('#g-pass', (el: any) => { el.value = '' })
  await page.type('#g-pass', ADMIN.password)
  await page.click('#gate-go')
  await page.waitForFunction(`document.querySelectorAll('.kpi').length > 0 && !document.body.classList.contains('authing')`, { timeout: 8000 })
  await page.close()
})

test('an admin can open project settings and sees the people in it; a user cannot', skip, async () => {
  const project = ownProject('Roles Page')
  const user = makeUser(project.id, 'plain@example.com')
  showProject(project.id)

  const admin = await open()
  await admin.evaluate(`location.hash = '#projects'`)
  await admin.waitForSelector('[data-open-project$="/roles-page"]', { timeout: 8000 })
  await admin.evaluate(`location.hash = '#project/roles-page'`)
  await admin.waitForSelector('.pp-row', { timeout: 8000 })
  const people = await admin.evaluate(`[...document.querySelectorAll('.pp-row .pp-who')].map(e => e.textContent)`)
  assert.ok(people.some((t: string) => /Plain User/.test(t)), 'the user is listed')
  await admin.close()

  const page = await openAsSession(user.secret, '/#projects')
  await page.waitForFunction(`document.querySelectorAll('.kpi').length > 0`, { timeout: 8000 })
  await page.waitForSelector('#projects .wl-row', { timeout: 8000 })
  assert.equal(await page.evaluate(`document.querySelectorAll('[data-open-project]').length`), 0, 'no card links to settings')
  // The address bar is not a way round it.
  await page.evaluate(`location.hash = '#project/roles-page'`)
  await page.waitForFunction(`/for admins/.test(document.getElementById('project-one').textContent)`, { timeout: 8000 })
  assert.equal(await page.evaluate(`document.querySelectorAll('[data-rename], [data-export], [data-invite-new]').length`), 0)
  // Everything else is theirs to use.
  await page.evaluate(`location.hash = '#workflows'`)
  await page.waitForFunction(`!document.getElementById('panel-workflows').hidden`, { timeout: 8000 })
  await page.evaluate(`location.hash = '#connect'`)
  await page.waitForFunction(`document.getElementById('mcp-json').textContent.includes('mcpServers')`, { timeout: 8000 })
  assert.equal(await page.evaluate(`document.getElementById('mcp-rotate').hidden`), true, 'a user cannot revoke the token')
  await page.close()
})

test('an admin makes an invite link from the page, and the person it is for can join with it', skip, async () => {
  const project = ownProject('Invite Page')
  showProject(project.id)
  const admin = await open()
  await admin.evaluate(`location.hash = '#project/invite-page'`)
  await admin.waitForSelector('[data-invite-new]', { timeout: 8000 })
  await admin.click('[data-invite-new]')
  await admin.waitForSelector('.pp-link code', { timeout: 8000 })
  const link = (await admin.evaluate(`document.querySelector('.pp-link code').textContent`)) as string
  assert.match(link, new RegExp('^http://127\\.0\\.0\\.1:' + PORT + '/join/'), 'the link is built from the address the page was opened at')
  await admin.close()

  const guest = await openAsSession(null, new URL(link).pathname)
  await guest.waitForSelector('#g-name', { timeout: 8000 }).catch(async (e: Error) => { throw new Error(e.message + ' | gate: ' + (await guest.evaluate(`document.getElementById('gate-card').textContent`)) + ' | link ' + link) })
  assert.match(await guest.evaluate(`document.getElementById('gate-card').textContent`), /Join Invite Page/)
  await guest.type('#g-name', 'Guest Gina')
  await guest.type('#g-email', 'gina@example.com')
  await guest.type('#g-pass', 'a perfectly fine password')
  await guest.click('#gate-go')
  await guest.waitForFunction(`document.querySelectorAll('.kpi').length > 0 && !document.body.classList.contains('authing')`, { timeout: 8000 })
  assert.match(await guest.evaluate(`document.getElementById('who').textContent`), /Guest Gina · user/)
  await guest.close()

  // Used once: the same link now says so.
  const again = await openAsSession(null, new URL(link).pathname)
  await again.waitForFunction(`/not valid/.test(document.getElementById('gate-card').textContent)`, { timeout: 8000 })
  await again.close()
})

test('sign in and sign up are pages with addresses of their own, and Back walks them', skip, async () => {
  const page = await openAsSession(null, '/#workflows')
  // Asking for the app signed out lands on the sign-in page, remembering where you were going.
  await page.waitForFunction(`location.pathname === '/signin' && !!document.getElementById('g-email')`, { timeout: 8000 })
  assert.match(await page.evaluate(`location.search`), /next=%23workflows/)
  assert.match(await page.title(), /^Sign in/)
  assert.equal(await page.evaluate(`document.querySelector('#gate-card').tagName`), 'FORM')
  assert.match(await page.evaluate(`document.querySelector('#gate-card h1').textContent`), /Sign in/)
  // The link to the other page is a link, and following it is a step in history.
  await page.click('#gate-card a[data-page]')
  await page.waitForFunction(`location.pathname === '/signup' && !!document.getElementById('g-name')`, { timeout: 8000 })
  assert.match(await page.title(), /^Create an account/)
  await page.goBack()
  await page.waitForFunction(`location.pathname === '/signin' && !!document.getElementById('g-email') && !document.getElementById('g-name')`, { timeout: 8000 })
  // A page that was asked for directly is that page.
  await page.goto(`http://127.0.0.1:${PORT}/signup`)
  await page.waitForFunction(`!!document.getElementById('g-name')`, { timeout: 8000 })
  await page.close()
})

/** Every different thing on screen from the moment the document exists, frame by frame, with the API slow. */
async function watched(secret: string | null, path: string) {
  const page = await openAsSession(secret, '/privacy')
  await page.setRequestInterception(true)
  const asked: string[] = []
  page.on('request', (r: any) => {
    const p = new URL(r.url()).pathname
    if (p.startsWith('/api/') || p === '/events') { asked.push(p); setTimeout(() => r.continue().catch(() => {}), 400) } else r.continue()
  })
  await page.evaluateOnNewDocument(`(() => {
    window.__seen = []
    const look = () => {
      const auth = document.getElementById('auth'), app = document.querySelector('.app')
      if (auth && app) {
        const now = (auth.getClientRects().length ? 'page:' + (document.querySelector('#gate-card h1')?.textContent || 'blank') : '') + (app.getClientRects().length ? 'app:' + (document.querySelector('.kpi') ? 'filled' : 'empty') : '')
        if (window.__seen[window.__seen.length - 1] !== now) window.__seen.push(now)
      }
      requestAnimationFrame(look)
    }
    requestAnimationFrame(look)
  })()`)
  await page.goto(`http://127.0.0.1:${PORT}${path}`, { waitUntil: 'domcontentloaded' })
  await new Promise((r) => setTimeout(r, 1000))
  return { page, asked, seen: (await page.evaluate(`window.__seen`)) as string[], at: (await page.evaluate(`location.pathname + location.hash`)) as string }
}

test('a page load shows the right page from its first frame, and never another one', skip, async () => {
  const user = makeUser(repo.createProject('First frame').id, 'first-frame@example.com')
  const nobody = accounts.createAccount('no-project-frame@example.com', 'Nobody Yet', 'not-a-real-hash')
  const alone = accounts.openSession(nobody.id).secret
  const cases: [string, string | null, string, string, string][] = [
    ['signed in, the app', user.secret, '/', '/', 'app:filled'],
    ['signed in, a section', user.secret, '/#assets', '/#assets', 'app:filled'],
    ['signed in, the sign-in address', user.secret, '/signin', '/', 'app:filled'],
    ['signed in, the account page', user.secret, '/account', '/account', 'page:Plain User'],
    ['signed out, the app', null, '/', '/signin', 'page:Sign in'],
    ['signed out, sign up', null, '/signup', '/signup', 'page:Create an account'],
    ['in no project', alone, '/', '/welcome', 'page:You are not in a project'],
  ]
  for (const [name, secret, path, at, only] of cases) {
    const r = await watched(secret, path)
    assert.deepEqual(r.seen, [only], name)
    assert.equal(r.at, at, name)
    assert.ok(!r.asked.includes('/api/auth.status'), name + ': the page already knows who this is')
    await r.page.close()
  }
})

test('signing in goes from the form to the filled app, with nothing in between', skip, async () => {
  const project = repo.createProject('Between')
  const { hashPassword } = await import('../src/core/auth.ts')
  const a = accounts.createAccount('between@example.com', 'Be Tween', await hashPassword('a fine password'))
  accounts.grant(a.id, project.id, 'user')
  const { page } = await watched(null, '/signin')
  await page.type('#g-email', 'between@example.com')
  await page.type('#g-pass', 'a fine password')
  await page.click('#gate-go')
  await page.waitForFunction(`location.pathname === '/' && !document.body.classList.contains('authing')`, { timeout: 8000 })
  assert.deepEqual(await page.evaluate(`window.__seen`), ['page:Sign in', 'app:filled'])
  await page.close()
})

test('the address is the project on screen: it follows a switch, keeps old links, and says when there is none', skip, async () => {
  const mine = accounts.createAccount('owner-page@example.com', 'Olu Page', 'not-a-real-hash')
  const theirs = accounts.createAccount('other-page@example.com', 'Una Other', 'not-a-real-hash')
  const a = accounts.createProjectFor(mine.id, 'Website')
  const b = accounts.createProjectFor(theirs.id, 'Website')
  accounts.grant(mine.id, b.id, 'user')
  accounts.setActiveFor(mine.id, a.id)
  const secret = accounts.openSession(mine.id).secret
  // An old link, with the part after # that only the browser knows.
  const { page, seen, at } = await watched(secret, '/#assets')
  assert.deepEqual([seen, at], [['app:filled'], '/olu-page/website#assets'])
  // Two called the same are told apart where they are listed.
  assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('#proj-menu .meta')].map((e) => e.textContent.split(' ')[0]).sort()`), ['olu-page/website', 'una-other/website'])
  await page.evaluate(`document.querySelector('#proj-menu [data-switch="${b.id}"]').click()`)
  await page.waitForFunction(`location.pathname + location.hash === '/una-other/website#assets'`, { timeout: 8000 })
  await page.reload()
  await page.waitForFunction(`location.pathname === '/una-other/website' && latest.activeProject.id === '${b.id}'`, { timeout: 8000 })
  await page.evaluate(`goProject(latest.projects.find((p) => p.id === '${a.id}'))`)
  assert.equal(await page.evaluate(`location.hash`), '#project/olu-page/website')
  await page.waitForFunction(`/Website/.test(document.getElementById('project-one').textContent) && /olu-page\\/website/.test(document.getElementById('project-one').textContent)`, { timeout: 8000 })
  await page.waitForFunction(`/>Owner</.test(document.getElementById('project-one').innerHTML)`, { timeout: 8000 })
  await page.close()
  const none = await watched(secret, '/una-other/secret')
  assert.deepEqual([none.seen, none.at], [['page:Project not found'], '/una-other/secret'])
  await none.page.click('#gate-go')
  await none.page.waitForFunction(`location.pathname === '/una-other/website'`, { timeout: 8000 })
  await none.page.close()
})

test('signing in goes back to the project and the page that was asked for', skip, async () => {
  const { hashPassword } = await import('../src/core/auth.ts')
  const a = accounts.createAccount('deep@example.com', 'Dee Plink', await hashPassword('a fine password'))
  accounts.createProjectFor(a.id, 'First')
  accounts.createProjectFor(a.id, 'Second')
  const page = await openAsSession(null, '/dee-plink/second#assets')
  await page.waitForSelector('#g-pass')
  await page.type('#g-email', 'deep@example.com')
  await page.type('#g-pass', 'a fine password')
  await page.click('#gate-go')
  await page.waitForFunction(`location.pathname + location.hash === '/dee-plink/second#assets' && !document.body.classList.contains('authing')`, { timeout: 8000 })
  assert.equal(await page.evaluate(`latest.activeProject.name`), 'Second')
  await page.close()
})

test('the server sends each person to their page, and the page is theirs alone', async () => {
  const user = makeUser(repo.createProject('Sent there').id, 'sent-there@example.com')
  const get = (path: string, secret?: string) => fetch(`http://127.0.0.1:${PORT}${path}`, { redirect: 'manual', headers: secret ? { cookie: 'atelier_session=' + secret } : {} })
  const to = async (path: string, secret?: string) => (await get(path, secret)).headers.get('location')
  assert.equal(await to('/'), '/signin')
  assert.equal(await to('/account/email'), '/signin?next=%2Faccount%2Femail')
  assert.equal(await to('/', 'a-session-that-ended'), '/signin')
  assert.equal(await to('/signin?next=%23runs', user.secret), '/#runs')
  assert.equal(await to('/signin?next=%2Faccount', user.secret), '/account')
  for (const next of ['https://example.com', '//example.com', '/join/../x', 'javascript:1']) {
    assert.equal(await to('/signin?next=' + encodeURIComponent(next), user.secret), '/', next)
  }
  assert.equal(await to('/?invite=abc'), '/join/abc')
  const own = await get('/', user.secret)
  assert.equal(own.status, 200)
  assert.equal(own.headers.get('access-control-allow-origin'), null)
  assert.match(own.headers.get('cache-control') ?? '', /no-store/)
  assert.match(await own.text(), /sent-there@example\.com/)
  assert.doesNotMatch(await (await get('/signin')).text(), /@example\.com/)
})

test('the sign-in pages fit a small phone, line up, and can show what was typed as a password', skip, async () => {
  const page = await openAsSession(null, '/signin')
  await page.waitForSelector('#g-pass')
  await page.type('#g-pass', 'typed')
  const box = () => page.evaluate(`(() => { const i = document.getElementById('g-pass'); return i.type + ' ' + i.value })()`)
  assert.equal(await box(), 'password typed')
  await page.click('.peek')
  assert.equal(await box(), 'text typed')
  await page.click('.peek')
  assert.equal(await box(), 'password typed')
  // The picture is beside the form on a wide window and gone on a narrow one.
  const art = () => page.evaluate(`document.querySelector('.auth-art').getBoundingClientRect().width`)
  assert.ok((await art()) > 300)
  for (const path of ['/signin', '/signup']) {
    await page.setViewport({ width: 360, height: 640 })
    await page.goto(`http://127.0.0.1:${PORT}${path}`)
    await page.waitForSelector('#g-pass')
    assert.equal(await art(), 0)
    assert.ok(await page.evaluate(`document.documentElement.scrollWidth <= innerWidth`), path + ' scrolls sideways')
    const widths = await page.evaluate(`[...document.querySelectorAll('#gate-card input, #gate-card .btn')].map((e) => Math.round(e.getBoundingClientRect().width))`) as number[]
    assert.equal(new Set(widths).size, 1, path + ' has boxes and buttons of different widths: ' + widths)
  }
  await page.close()
})

test('signing up from the page makes an account and lands in the app, on the page that was asked for', skip, async () => {
  const page = await openAsSession(null, '/#runs')
  await page.waitForFunction(`location.pathname === '/signin'`, { timeout: 8000 })
  await page.click('#gate-card a[data-page]')
  await page.waitForFunction(`location.pathname === '/signup'`, { timeout: 8000 })
  await page.waitForSelector('#g-name')
  await page.type('#g-name', 'Walk In')
  await page.type('#g-email', 'walkin-page@example.com')
  await page.type('#g-pass', 'a perfectly fine password')
  // Enter in a field submits the form, as a person (and a password manager) expects.
  await page.keyboard.press('Enter')
  // No project yet: the welcome page, with its own address.
  await page.waitForFunction(`location.pathname === '/welcome' && /not in a project/.test(document.getElementById('gate-card').textContent)`, { timeout: 8000 })
  assert.match(await page.title(), /^Welcome/)
  await page.close()
})

test('a signed-in person who opens the sign-in page is sent to the app', skip, async () => {
  const user = makeUser(adminActive().id, 'already@example.com')
  const page = await openAsSession(user.secret, '/signin')
  await page.waitForFunction(`/^\\/[a-z0-9-]+\\/[a-z0-9-]+$/.test(location.pathname) && document.querySelectorAll('.kpi').length > 0`, { timeout: 8000 })
  await page.close()
})

test('a reporter gets the dashboard with only the Tickets page, and the admin sees the same page', skip, async () => {
  const project = ownProject('Reporter Page')
  const a = accounts.createAccount('rep-page@example.com', 'Rae Porter', 'not-a-real-hash')
  accounts.grant(a.id, project.id, 'reporter')
  accounts.setActiveFor(a.id, project.id)
  const secret = accounts.openSession(a.id).secret

  const page = await openAsSession(secret)
  await page.waitForFunction(`location.hash === '#tickets' && document.getElementById('tk-board')`, { timeout: 8000 })
  assert.equal(await page.evaluate(`document.body.hasAttribute('data-reporter')`), true)
  const shown = await page.evaluate(`[...document.querySelectorAll('.nav [data-tab]')].filter(b => getComputedStyle(b).display !== 'none').map(b => b.dataset.tab)`)
  assert.deepEqual(shown, ['tickets'])
  await page.waitForFunction(`document.getElementById('tk-board').textContent.includes('have not filed anything')`, { timeout: 8000 })
  assert.equal(await page.evaluate(`!document.body.classList.contains('authing')`), true)
  await page.close()

  // The team's own view of the same page: no filter hidden away, the Mine switch offered.
  const admin = await open()
  await admin.evaluate(`location.hash = '#tickets'`)
  await admin.waitForFunction(`document.getElementById('panel-tickets') && !document.getElementById('panel-tickets').hidden && !document.getElementById('tk-mine-wrap').hidden`, { timeout: 8000 })
  await admin.close()
})

test('tickets are a board of columns the team arranges; one ticket opens in a drawer; the arrangement is kept', skip, async () => {
  const store = await import('../src/db/tickets.ts')
  const project = ownProject('Board')
  const user = makeUser(project.id, 'board@example.com')
  accounts.setActiveFor(user.account.id, project.id)
  const file = (title: string) => store.createTicket({
    projectId: project.id, kind: 'bug', title, description: 'It is broken', url: 'https://shop.test/x', pageTitle: '', selection: null,
    env: {}, errors: [], screenshots: [], reporterId: null, reporter: 'Rae',
  })
  file('First one'); file('Second one')
  const page = await openAsSession(user.secret, '/#tickets')
  await page.waitForSelector('.tk-col', { timeout: 8000 })
  const names = () => page.evaluate(`[...document.querySelectorAll('.tk-col')].map(c => c.dataset.col)`)
  const inCol = (c: string) => page.evaluate(`[...document.querySelectorAll('.tk-col[data-col="${c}"] .tk-row .t')].map(e => e.textContent)`)
  assert.deepEqual(await names(), ['New', 'In Progress', 'Testing', 'Done', 'Closed'])
  assert.deepEqual((await inCol('New')).sort(), ['First one', 'Second one'])

  // No list beside the board: a ticket opens in a drawer over it, and closes again.
  assert.equal(await page.evaluate(`document.getElementById('tk-detail').hidden`), true)
  await page.click('.tk-row[data-tk="T-1"]')
  await page.waitForFunction(`!document.getElementById('tk-detail').hidden && document.querySelector('#tk-detail h1')?.textContent.includes('First one')`, { timeout: 8000 })
  assert.equal(await page.evaluate(`getComputedStyle(document.getElementById('tk-detail')).position`), 'fixed')
  assert.equal(await page.evaluate(`location.hash`), '#tickets/T-1')
  await page.keyboard.press('Escape')
  await page.waitForFunction(`document.getElementById('tk-detail').hidden && location.hash === '#tickets'`, { timeout: 8000 })

  // Atelier only shows tickets: nothing on the board or in the drawer edits one.
  assert.equal(await page.evaluate(`document.querySelectorAll('.tk-row[draggable]').length`), 0, 'cards are not draggable')
  await page.click('.tk-row[data-tk="T-1"]')
  await page.waitForFunction(`!document.getElementById('tk-detail').hidden && document.querySelector('#tk-detail h1')`, { timeout: 8000 })
  assert.equal(await page.evaluate(`document.querySelectorAll('#tk-detail select, #tk-detail textarea, #tk-detail input, #tk-send').length`), 0, 'the drawer has no controls that change a ticket')
  assert.match(await page.evaluate(`document.querySelector('#tk-detail .chip.status').textContent`), /New/)
  await page.keyboard.press('Escape')
  // An agent moves it; the board shows where it went.
  store.updateTicket(store.findTicket(project.id, 'T-2')!.id, { status: 'In Progress' }, { kind: 'agent', id: null, name: 'an agent' })
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForFunction(`document.querySelector('.tk-col[data-col="In Progress"] .tk-row')`, { timeout: 8000 })

  const drag = (what: string, over: string, x: number) => page.evaluate(`(() => {
    const dt = new DataTransfer()
    const el = document.querySelector(${JSON.stringify(what)})
    el.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: dt }))
    const target = document.querySelector(${JSON.stringify(over)})
    const r = target.closest('.tk-col').getBoundingClientRect()
    target.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: r.left + ${x} }))
    target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: r.left + ${x} }))
    el.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt }))
  })()`)
  // Dragging a column header moves the column, and it is still there after a reload.
  await drag('[data-colhead="Testing"]', '.tk-col[data-col="New"] .tk-colhead', 2)
  await page.waitForFunction(`document.querySelector('.tk-col').dataset.col === 'Testing'`, { timeout: 8000 })
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.tk-col', { timeout: 8000 })
  assert.deepEqual((await names()).slice(0, 3), ['Testing', 'New', 'In Progress'])
  assert.deepEqual(store.statuses(project.id).map((x) => x.name).slice(0, 2), ['Testing', 'New'])

  // A new column is a new status, with its own place on the board.
  await page.click('#tk-add')
  await page.waitForSelector('#ask-input')
  await page.type('#ask-input', 'In review')
  await page.click('#ask-go')
  await page.waitForFunction(`[...document.querySelectorAll('.tk-col')].some(c => c.dataset.col === 'In review')`, { timeout: 8000 })
  assert.ok(store.statuses(project.id).some((x) => x.name === 'In review'))
  await page.close()
})

test('signing out returns to the sign-in screen', skip, async () => {
  const user = makeUser(adminActive().id, 'leaver@example.com')
  const page = await openAsSession(user.secret)
  await page.waitForFunction(`document.querySelectorAll('.kpi').length > 0`, { timeout: 8000 })
  await page.click('#signout')
  await page.waitForFunction(`document.body.classList.contains('authing') && /Sign in/.test(document.getElementById('gate-card').textContent)`, { timeout: 8000 })
  await page.close()
})

test('a question from an agent is on the dashboard for its owner, answered with one tap, and gone', skip, async () => {
  const asks = await import('../src/db/asks.ts')
  const me = accounts.accountForLogin(ADMIN.email)!
  const project = adminActive()
  const page = await openAsSession(SESSION)
  await page.waitForSelector('.kpi', { timeout: 8000 })
  await page.evaluate(`location.hash = '#warnings'`)
  const made = asks.createAsk({ projectId: project.id, accountId: me.id, kind: 'question', title: 'Ship it?', detail: 'Tests are green.', options: ['Yes', 'No'] })
  // It appears on its own, ahead of everything else, and the tab says so.
  await page.waitForSelector('#attention [data-ask-input]', { timeout: 8000 }).catch(() => {})
  // The stream pushes on a change the daemon makes; nothing pushed for a write made behind its back.
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForSelector('#attention [data-ask-input]', { timeout: 8000 })
  assert.match(await page.evaluate(`document.getElementById('attention').textContent`), /Ship it\?[\s\S]*Tests are green/)
  assert.match(await page.title(), /^\(1\)/)

  // Half an answer survives the page being redrawn underneath it.
  await page.type('[data-ask-input]', 'mayb')
  await page.evaluate(`render(latest)`)
  assert.equal(await page.$eval('[data-ask-input]', (el: any) => el.value), 'mayb')

  await page.click('[data-answer="Yes"]')
  await page.waitForFunction(`!document.querySelector('#attention [data-ask-input]')`, { timeout: 8000 })
  assert.equal(asks.getAsk(made.id)!.answer, 'Yes')
  assert.doesNotMatch(await page.title(), /^\(/)

  // Somebody else sees none of it.
  const other = makeUser(project.id, 'someone-else@example.com')
  const second = asks.createAsk({ projectId: project.id, accountId: me.id, kind: 'question', title: 'Private to the owner', options: [] })
  const theirs = await openAsSession(other.secret)
  await theirs.waitForSelector('.kpi', { timeout: 8000 })
  assert.doesNotMatch(await theirs.evaluate(`document.getElementById('attention').textContent`), /Private to the owner/)
  asks.expireAsk(second.id)
})

test('a blocked run is resumed or cancelled on the Warnings page', skip, async () => {
  // The only place a person can: the extension's popup counts blocked runs and no longer lists them.
  const w = repo.saveWorkflow({
    name: 'gets-blocked', description: 'test', status: 'active', origins: ['https://a.test'], profileId: null, inputs: [], produces: 'none',
    steps: [{ id: 'b1', kind: 'click', note: 'Click Go', timeoutMs: 15000, selectors: [{ strategy: 'id', value: '#g', score: 92 }] }],
  } as never)
  const job = repo.createJob(w.id, {}, 3)
  repo.updateJob(job.id, { status: 'blocked', blockedReason: 'Sign in first' })
  const page = await open()
  await page.evaluate(`location.hash = '#warnings'`)
  const button = (what: string) => `[data-job=${what}][data-id="${job.id}"]`
  await page.waitForSelector(button('resume'))
  const asked: string[] = []
  page.on('request', (r: any) => { if (/jobs\./.test(r.url())) asked.push(new URL(r.url()).pathname) })
  await page.click(button('resume'))
  for (let i = 0; i < 40 && !asked.length; i++) await new Promise((r) => setTimeout(r, 50))
  assert.deepEqual(asked, ['/api/jobs.resume'])
  repo.updateJob(job.id, { status: 'blocked', blockedReason: 'Still not signed in' })
  await page.reload()
  await page.waitForSelector(button('cancel'))
  await page.click(button('cancel'))
  await page.waitForFunction(`!document.querySelector('${button('cancel')}')`, { timeout: 5000 })
  assert.equal(repo.getJob(job.id)!.status, 'cancelled')
  await page.close()
})

test('the drawer offers Delete to the person who filed the ticket, while it is new', skip, async () => {
  const store = await import('../src/db/tickets.ts')
  const project = ownProject('Withdraw')
  const user = makeUser(project.id, 'withdraw@example.com')
  accounts.setActiveFor(user.account.id, project.id)
  const file = (title: string, reporterId: string | null) => store.createTicket({
    projectId: project.id, kind: 'bug', title, description: '', url: 'https://shop.test/x', pageTitle: '', selection: null,
    env: {}, errors: [], screenshots: [], reporterId, reporter: 'Rae',
  })
  file('Mine', user.account.id); file('Not mine', null); const moved = file('Mine, started', user.account.id)
  store.updateTicket(moved.id, { status: 'In Progress' }, { kind: 'agent', id: null, name: 'an agent' })
  const page = await openAsSession(user.secret, '/#tickets')
  const show = async (ref: string, title: string) => {
    await page.waitForSelector(`.tk-row[data-tk="${ref}"]`, { timeout: 8000 })
    await page.click(`.tk-row[data-tk="${ref}"]`)
    await page.waitForFunction(`document.querySelector('#tk-detail h1')?.textContent === ${JSON.stringify(title)}`, { timeout: 8000 })
  }
  for (const [ref, title] of [['T-2', 'Not mine'], ['T-3', 'Mine, started']] as const) {
    await show(ref, title)
    assert.equal(await page.$('#tk-delete'), null, title)
    assert.equal(!!(await page.$('#tk-say')), ref === 'T-3', 'only its owner comments, and only once it is moved')
    if (ref === 'T-3') {
      await page.type('#tk-say', 'Still happ')
      // An agent speaks while they are typing: the drawer redraws and the words stay.
      store.updateTicket(moved.id, {}, { kind: 'agent', id: null, name: 'an agent' }, { comment: 'Which browser?' })
      await page.evaluate(`refreshTickets()`)
      await page.waitForFunction(`document.getElementById('tk-detail').textContent.includes('Which browser?')`)
      await page.keyboard.type('ening')
      assert.equal(await page.$eval('#tk-say', (e: any) => e.value), 'Still happening')
      await page.click('#tk-comment button')
      await page.waitForFunction(`document.querySelector('.tkd-feed').textContent.includes('Still happening') && document.getElementById('tk-say').value === ''`, { timeout: 8000 })
      assert.equal(store.events(moved.id).at(-1)!.body, 'Still happening')
    }
    await page.keyboard.press('Escape')
  }
  await show('T-1', 'Mine')
  await page.click('#tk-delete')
  await page.waitForFunction(`document.getElementById('ask').open`)
  assert.ok(store.findTicket(project.id, 'T-1'), 'nothing goes until it is confirmed')
  await page.evaluate(`[...document.querySelectorAll('#ask button')].find((b) => b.textContent === 'Delete ticket').click()`)
  await page.waitForFunction(`document.getElementById('tk-detail').hidden && !document.querySelector('.tk-row[data-tk="T-1"]')`, { timeout: 8000 })
  assert.equal(store.findTicket(project.id, 'T-1'), null)
  await page.close()
})

test('a page whose sign-in ends shows the login and asks for nothing more; a failing server does not', skip, async () => {
  const { open } = await import('../src/db/index.ts')
  const project = ownProject('Expiry')
  const user = makeUser(project.id, 'expiry@example.com')
  accounts.setActiveFor(user.account.id, project.id)
  const page = await openAsSession(user.secret, '/#tickets')
  await page.waitForSelector('.tk-col', { timeout: 8000 })
  // The server is in trouble: that signs nobody out.
  await page.evaluate(`window.__real = window.fetch; window.fetch = async () => new Response('<html>bad gateway', { status: 502 })`)
  await page.evaluate(`refreshTickets()`)
  assert.equal(await page.evaluate(`document.body.classList.contains('authing')`), false)
  await page.evaluate(`window.fetch = window.__real`)
  open().prepare(`DELETE FROM session WHERE account_id = ?`).run(user.account.id)
  await page.evaluate(`Promise.all([refreshTickets(), refreshTickets()])`)
  await page.waitForFunction(`location.pathname === '/signin' && document.getElementById('g-email')`, { timeout: 8000 })
  const seen: string[] = []
  page.on('request', (r: any) => seen.push(r.url()))
  await new Promise((r) => setTimeout(r, 8000)) // longer than the board's own poll
  assert.deepEqual(seen, [])
  await page.close()
})

test('every page has a title that says what it is and where, and the icon', skip, async () => {
  const a = accounts.createAccount('titles@example.com', 'Tia Tull', 'not-a-real-hash')
  const p = accounts.createProjectFor(a.id, 'Web <Shop>')
  accounts.setActiveFor(a.id, p.id)
  const secret = accounts.openSession(a.id).secret
  const B = `http://127.0.0.1:${PORT}`
  const page = await openAsSession(secret, '/')
  await page.waitForSelector('.kpi')
  const title = (want: string) => page.waitForFunction(`document.title === ${JSON.stringify(want)}`, { timeout: 5000 })
    .catch(async () => assert.equal(await page.title(), want))
  await title('Overview · Web <Shop> · Atelier')
  for (const t of ['Workflows', 'Runs', 'Assets', 'Apps', 'Tickets', 'Warnings', 'Connect']) {
    await page.evaluate(`document.getElementById('tab-${t.toLowerCase()}').click()`)
    await title(`${t} · Web <Shop> · Atelier`)
  }
  await page.evaluate(`document.getElementById('tab-projects').click()`)
  await title('Projects · Atelier')
  await page.evaluate(`goProject(latest.projects[0])`)
  await title('Project settings · Web <Shop> · Atelier')
  const { createTicket } = await import('../src/db/tickets.ts')
  const t = createTicket({ projectId: p.id, kind: 'bug', priority: 'normal', title: '', description: 'Pay does nothing', url: 'https://x.test/', pageTitle: '', selection: null, env: {}, errors: [], screenshots: [], reporterId: a.id, reporter: 'Tia' } as any)
  await page.evaluate(`location.hash = '#tickets/T-${t.number}'`)
  await title(`T-${t.number} Pay does nothing · Web <Shop> · Atelier`)
  await page.click('#tk-close')
  await title('Tickets · Web <Shop> · Atelier')
  // The account page keeps its own while the live stream goes on behind it.
  await page.goto(`${B}/account`)
  await title('Account · Atelier')
  await new Promise((r) => setTimeout(r, 1200))
  assert.equal(await page.title(), 'Account · Atelier')
  await page.close()

  // Before any script: what a link preview reads, and what the tab says while the page loads.
  const sent = async (path: string, who?: string) => /<title>(.*?)<\/title>/.exec(await (await fetch(B + path, { headers: who ? { cookie: 'atelier_session=' + who } : {} })).text())![1]
  assert.equal(await sent('/signin'), 'Sign in · Atelier')
  assert.equal(await sent('/signup'), 'Create an account · Atelier')
  assert.equal(await sent('/privacy'), 'Privacy · Atelier')
  assert.equal(await sent('/tia-tull/web-shop', secret), 'Web &#60;Shop&#62; · Atelier')
  assert.equal(await sent('/tia-tull/nothing', secret), 'Project not found · Atelier')

  for (const path of ['/signin', '/privacy']) assert.match(await (await fetch(B + path)).text(), /rel="icon" href="\/favicon\.svg"/)
  for (const [path, type] of [['/favicon.svg', 'image/svg+xml'], ['/favicon.ico', 'image/x-icon'], ['/icon.png', 'image/png']] as const) {
    const r = await fetch(B + path)
    assert.deepEqual([r.status, r.headers.get('content-type')], [200, type], path + ' without signing in')
    const drawn = await openAsSession(null, '/privacy')
    assert.ok(await drawn.evaluate(`new Promise((done) => { const i = new Image(); i.onload = () => done(i.naturalWidth > 0); i.onerror = () => done(false); i.src = '${path}' })`), path + ' is a picture')
    await drawn.close()
  }
})

test('the archive is beside the board, and the project says when tickets go there', skip, async () => {
  const store = await import('../src/db/tickets.ts')
  const { open } = await import('../src/db/index.ts')
  const a = accounts.createAccount('archive@example.com', 'Ari Chive', 'not-a-real-hash')
  const p = accounts.createProjectFor(a.id, 'Papers')
  accounts.setActiveFor(a.id, p.id)
  const file = (description: string) => store.createTicket({ projectId: p.id, kind: 'bug', title: '', description, url: 'https://x.test/', pageTitle: '', selection: null, env: {}, errors: [], screenshots: [], reporterId: a.id, reporter: 'Ari' })
  const gone = file('Fixed last month'), here = file('Still broken')
  store.updateTicket(gone.id, { status: 'Done' }, { kind: 'agent', id: null, name: 'an agent' })
  open().prepare(`UPDATE ticket SET status_at = '2026-01-01T00:00:00.000Z' WHERE id = ?`).run(gone.id)
  const page = await openAsSession(accounts.openSession(a.id).secret, '/#tickets')
  await page.setViewport({ width: 1280, height: 800 })
  await page.waitForSelector('.tk-row')
  const rows = () => page.evaluate(`[...document.querySelectorAll('.tk-row .t')].map(e => e.textContent)`)
  assert.deepEqual(await rows(), ['Still broken'])
  assert.equal(await page.$eval('#tk-archived', (e: any) => e.textContent), '1')
  if (process.env.SHOTS) await page.screenshot({ path: join(process.env.SHOTS, 'board.png') })

  await page.click('[data-tkview="archive"]')
  await page.waitForFunction(`document.querySelector('.tk-list .t')?.textContent === 'Fixed last month' && document.title.startsWith('Ticket archive')`)
  assert.equal(await page.evaluate(`location.hash`), '#tickets/archive')
  assert.equal(await page.evaluate(`document.querySelectorAll('.tk-col').length`), 0)
  if (process.env.SHOTS) await page.screenshot({ path: join(process.env.SHOTS, 'archive.png') })
  // One opened from the archive closes back to it, and its address opens the archive itself.
  await page.click('.tk-row')
  await page.waitForFunction(`document.querySelector('#tk-detail h1') && /Archived/.test(document.querySelector('.tkd-chips').textContent)`)
  await page.keyboard.press('Escape')
  await page.waitForFunction(`location.hash === '#tickets/archive' && document.querySelectorAll('.tk-list .tk-row').length === 1`)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForFunction(`document.querySelector('.tk-list .t')?.textContent === 'Fixed last month'`)
  await page.click('[data-tkview="board"]')
  await page.waitForFunction(`document.querySelectorAll('.tk-col').length === 5 && location.hash === '#tickets'`)
  assert.deepEqual(await rows(), ['Still broken'])

  // The project's own setting.
  const days = () => open().prepare(`SELECT archive_days AS n FROM project WHERE id = ?`).get(p.id) as { n: number }
  const until = async (n: number) => { for (let i = 0; i < 40 && days().n !== n; i++) await new Promise((r) => setTimeout(r, 100)); assert.equal(days().n, n) }
  await page.evaluate(`goProject(latest.projects[0])`)
  await page.waitForSelector('#arch-days')
  assert.equal(await page.$eval('#arch-days', (e: any) => e.value), '7')
  const type = async (v: string) => { await page.$eval('#arch-days', (e: any, v: string) => { e.value = v; e.dispatchEvent(new Event('change', { bubbles: true })) }, v) }
  await type('14')
  await until(14)
  await page.waitForFunction(`document.getElementById('arch-days')?.getAttribute('value') === '14'`)
  if (process.env.SHOTS) { await page.$eval('#arch-on', (e: any) => e.scrollIntoView({ block: 'center' })); await page.screenshot({ path: join(process.env.SHOTS, 'setting.png') }) }
  await page.evaluate(`document.getElementById('arch-on').click()`)
  await until(0)
  await page.waitForFunction(`!document.getElementById('arch-days') && !document.getElementById('arch-on').checked`)
  await page.evaluate(`document.getElementById('arch-on').click()`)
  await until(7)
  await page.waitForSelector('#arch-days')
  await type('999')
  await page.waitForFunction(`/1 to 365/.test(document.body.innerText) && document.getElementById('arch-days').value === '7'`)
  assert.equal(days().n, 7)
  await page.close()
  assert.ok(here)
})

test('a live update that arrives while the account page is opening does not cancel it', skip, async () => {
  const a = accounts.createAccount('opening@example.com', 'Opal Ning', 'not-a-real-hash')
  accounts.setActiveFor(a.id, accounts.createProjectFor(a.id, 'Doors').id)
  const page = await openAsSession(accounts.openSession(a.id).secret, '/')
  await page.waitForSelector('.kpi')
  // The answer to "who is this" is on its way when the frame comes.
  await page.evaluate(`(() => { const real = window.fetch; window.fetch = async (u, o) => {
    if (String(u).includes('auth.status')) { await new Promise((r) => setTimeout(r, 300)); render(JSON.parse(JSON.stringify(latest))) }
    return real(u, o)
  } })()`)
  await page.click('#who')
  await page.waitForFunction(`document.body.classList.contains('authing') && location.pathname === '/account'`, { timeout: 4000 })
  await page.close()
})

test('what an agent says about a ticket reaches its reporter from any project, and is answered on the ticket', skip, async () => {
  const store = await import('../src/db/tickets.ts')
  const notices = await import('../src/db/notifications.ts')
  const B = `http://127.0.0.1:${PORT}`
  const owner = accounts.createAccount('notices-owner@example.com', 'Ola Ner', 'not-a-real-hash')
  const a = accounts.createAccount('notices@example.com', 'Nia Tell', 'not-a-real-hash')
  const shop = accounts.createProjectFor(owner.id, 'Shop front'), pay = accounts.createProjectFor(owner.id, 'Payments')
  for (const p of [shop, pay]) accounts.grant(a.id, p.id, 'reporter')
  accounts.setActiveFor(a.id, shop.id)
  const file = (p: { id: string }, title: string) => store.createTicket({ projectId: p.id, kind: 'bug', title, description: '', url: 'https://x.test/', pageTitle: '', selection: null, env: {}, errors: [], screenshots: [], reporterId: a.id, reporter: 'Nia' })
  const button = file(shop, 'The button does nothing'), card = file(pay, 'Card is refused')
  const notify = async (p: { token: string }, id: string, message: string) => {
    const r = await fetch(`${B}/api/tickets.notify`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${p.token}` }, body: JSON.stringify({ id, message }) })
    assert.equal(r.status, 200, await r.text())
  }
  const shot = async (page: any, name: string) => { if (process.env.SHOTS) await page.screenshot({ path: join(process.env.SHOTS, name + '.png') }) }

  const page = await openAsSession(accounts.openSession(a.id).secret, '/#tickets')
  await page.setViewport({ width: 1280, height: 800 })
  await page.waitForSelector('.tk-row')
  assert.equal(await page.$eval('#badge-notifications', (e: any) => e.hidden), true)
  await page.click('#tab-notifications')
  await page.waitForFunction(`document.getElementById('notices').textContent.includes('No notifications')`)

  await notify(shop, button.id, 'Which button do you mean?\nThere are <two> on that page.')
  await notify(pay, card.id, 'Fixed. Please try the same card again.')
  await page.waitForFunction(`document.getElementById('badge-notifications').textContent === '2'`, { timeout: 5000 })
  assert.match(await page.title(), /^\(2\) Notifications · Atelier$/)
  assert.deepEqual(await page.$$eval('.nt b', (e: any[]) => e.map((x) => x.textContent)), ['Card is refused', 'The button does nothing'])
  assert.match(await page.$eval('.nt.unread:nth-of-type(1) small', (e: any) => e.textContent), /T-1 · Payments/)
  await shot(page, 'notices')
  await page.evaluate(`document.documentElement.dataset.theme = 'light'`)
  // Which project is on screen, and the others to go to, are a reporter's to see too.
  assert.equal(await page.$eval('#proj-name', (e: any) => e.textContent), 'Shop front')
  assert.equal(await page.$$eval('#proj-menu [data-switch]', (e: any[]) => e.length), 2)

  // Answered where it is listed, whichever project it is in; what is half written outlives a redraw.
  await page.click('[data-answer][aria-label="Reply about Card is refused"]')
  await page.waitForFunction(`document.activeElement?.id === 'nt-say'`)
  await page.click('#nt-cancel')
  await page.waitForFunction(`!document.getElementById('nt-say') && document.activeElement?.dataset.answer`)
  await page.click('[data-answer][aria-label="Reply about Card is refused"]')
  await page.waitForFunction(`document.activeElement?.id === 'nt-say'`)
  await page.type('#nt-say', 'It works')
  await notify(shop, button.id, 'One more thing: which browser?')
  await page.waitForFunction(`document.querySelectorAll('.nt').length === 3`, { timeout: 5000 })
  assert.equal(await page.$eval('#nt-say', (e: any) => e.value), 'It works')
  assert.equal(await page.evaluate(`document.activeElement.id`), 'nt-say')
  await page.type('#nt-say', ' now')
  await shot(page, 'notice-reply')
  await page.click('#nt-answer [type=submit]')
  await page.waitForFunction(`document.querySelector('.nt-foot .mine')?.textContent === 'You: It works now'`)
  assert.equal(store.events(card.id).at(-1)!.body, 'It works now')
  await page.waitForFunction(`document.getElementById('badge-notifications').textContent === '2'`, { timeout: 5000 })
  await notify(pay, card.id, 'Glad to hear it.')
  await page.waitForFunction(`document.getElementById('badge-notifications').textContent === '3'`, { timeout: 5000 })

  // One in this project opens here; its ticket has not been moved, and can be answered all the same.
  await page.evaluate(`[...document.querySelectorAll('.nt')].find((e) => e.textContent.includes('button')).click()`)
  await page.waitForFunction(`document.querySelector('#tk-detail .say')?.textContent.includes('<two>')`, { timeout: 8000 })
  await page.waitForFunction(`document.getElementById('badge-notifications').textContent === '1'`, { timeout: 5000 })
  // It opens where it can be answered, and says that is what the box is for.
  await page.waitForFunction(`document.activeElement?.id === 'tk-say'`)
  assert.match(await page.$eval('#tk-say', (e: any) => e.placeholder), /^Reply to /)
  assert.match(await page.$eval('.tkd-chips', (e: any) => e.textContent), /Normal priority/, 'said even when nobody chose one')
  assert.equal(await page.$eval('.tk-row .tk-p', (e: any) => e.textContent), 'Normal')
  assert.equal(await page.$eval('#tk-comment button', (e: any) => e.textContent), 'Reply')
  assert.equal(await page.evaluate(`(() => { const r = document.getElementById('tk-say').getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight })()`), true)
  assert.equal(await page.evaluate(`location.hash`), '#tickets/T-1')
  await shot(page, 'notice-ticket')
  await page.type('#tk-say', 'The red one')
  await page.click('#tk-comment button')
  await page.waitForFunction(`document.querySelector('.tkd-feed').textContent.includes('The red one')`)
  assert.equal(store.events(button.id).at(-1)!.body, 'The red one')

  // One said while the ticket is open is read there, without being opened from the list.
  await notify(shop, button.id, 'Thank you, found it.')
  await page.waitForFunction(`document.querySelector('.tkd-feed').textContent.includes('found it')`, { timeout: 12000 })
  await page.waitForFunction(`document.getElementById('badge-notifications').textContent === '1'`, { timeout: 5000 })
  assert.equal(notices.notificationsFor(a.id, { unread: true }).length, 1)

  // One in another project is opened at that project's address.
  await page.click('#tk-close')
  await page.click('#tab-notifications')
  await page.waitForSelector('.nt.unread')
  await page.evaluate(`document.querySelector('.nt.unread').click()`)
  await page.waitForFunction(`location.pathname === '/ola-ner/payments' && location.hash === '#tickets/T-1' && document.querySelector('#tk-detail .say')?.textContent.includes('same card')`, { timeout: 10000 })
  await page.waitForFunction(`document.activeElement?.id === 'tk-say'`)
  await page.waitForFunction(`document.getElementById('badge-notifications').hidden`, { timeout: 5000 })
  await page.close()
})
