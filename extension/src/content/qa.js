/**
 * The QA button: a circle on the page that files a ticket about the page it is on.
 *
 * It exists only on sites a project lists, in a browser that has been allowed to touch
 * them (see qa/worker.js), and only for somebody signed in to that project. Click it,
 * and either point at one element (or drag a box) or report the page as a whole; what
 * was pointed at, a picture of it, the address and what the page was doing go into a
 * ticket for a coding agent.
 *
 * Drawn the way the explore pointer is: with the DOM and the CSSOM only. A site that
 * enforces Trusted Types refuses innerHTML and one without 'unsafe-inline' refuses a
 * style element, and either would leave a button that silently never appears. The
 * stylesheet is constructed, which a page's policy does not govern, and the root is a
 * closed shadow root, so neither the site's CSS nor its scripts reach the button, the
 * picker or the composer. Anything with a text field is not here at all but in an
 * extension page in a frame (qa/composer.html): a field in this document would hand
 * every keystroke to the site's own shortcut handlers.
 *
 * Every chrome.runtime call goes through send(), for the reason the recorder's does:
 * reloading the extension kills this script's context and leaves the script running.
 */
;(() => {
  if (window.__atelierQa) return
  window.__atelierQa = true

  const HOST_ID = 'atelier-qa-root'
  const PX = (n) => Math.round(n) + 'px'
  const clamp = (n, lo, hi) => Math.min(Math.max(n, lo), hi)

  let host = null
  let root = null
  let info = null
  let dead = false
  let sheetOk = true

  /* ------------------------------------------------------------- messaging */

  function send(msg) {
    return new Promise((resolve) => {
      if (dead) return resolve({ error: 'gone' })
      try {
        if (!chrome.runtime?.id) throw new Error('context invalidated')
        chrome.runtime.sendMessage(msg, (res) => {
          void chrome.runtime.lastError
          resolve(res ?? { error: 'no answer' })
        })
      } catch {
        teardown()
        resolve({ error: 'gone' })
      }
    })
  }

  function teardown() {
    dead = true
    stopPick()
    closeComposer()
    host?.remove()
    host = root = null
    window.__atelierQa = false
    removeEventListener('resize', onResize)
  }

  try {
    chrome.runtime.onMessage.addListener((msg) => {
      if (msg?.t === 'qa.hide') teardown()
      if (msg?.t === 'qa.moved') { stopPick(); closeComposer() }
      if (msg?.t === 'qa.voice' && composer?.origin) composer.frame.contentWindow?.postMessage({ ...msg, nonce: composer.nonce, t: 'voice' }, composer.origin)
    })
  } catch {
    /* no runtime: nothing to listen to */
  }

  /* --------------------------------------------------------------- building */

  const SVG = 'http://www.w3.org/2000/svg'
  function h(tag, props = {}, ...kids) {
    const el = document.createElement(tag)
    for (const [k, v] of Object.entries(props)) {
      if (v == null || v === false) continue
      if (k === 'class') el.className = v
      else if (k === 'text') el.textContent = v
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v)
      else el.setAttribute(k, v === true ? '' : v)
    }
    for (const kid of kids.flat()) if (kid != null) el.append(kid)
    return el
  }
  function icon(path, size = 22) {
    const s = document.createElementNS(SVG, 'svg')
    s.setAttribute('viewBox', '0 0 24 24')
    s.setAttribute('width', size)
    s.setAttribute('height', size)
    s.setAttribute('fill', 'none')
    s.setAttribute('stroke', 'currentColor')
    s.setAttribute('stroke-width', '1.9')
    s.setAttribute('stroke-linecap', 'round')
    s.setAttribute('stroke-linejoin', 'round')
    const p = document.createElementNS(SVG, 'path')
    p.setAttribute('d', path)
    s.appendChild(p)
    return s
  }
  const ICONS = {
    // Drawn around the middle of the box, so it sits in the middle of the circle.
    flag: 'M6.5 20.5v-17h11L16 7.5l1.5 4h-11',
    pick: 'M4 4l7 17 2.5-7.5L21 11 4 4z',
    page: 'M6 3h9l4 4v14H6zM14 3v5h5',
    list: 'M8 6h12M8 12h12M8 18h12M3.5 6h.01M3.5 12h.01M3.5 18h.01',
    user: 'M12 12a4 4 0 100-8 4 4 0 000 8zM4 21a8 8 0 0116 0',
    close: 'M6 6l12 12M18 6L6 18',
  }

  const SHEET_CSS = `
    :host { all: initial }
    * { box-sizing: border-box; font-family: system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif }
    [hidden] { display: none !important }
    .bubble { position: fixed; width: 52px; height: 52px; border-radius: 50%; border: 0; padding: 0; cursor: grab; pointer-events: auto;
      display: grid; place-items: center; color: #fff; background: linear-gradient(145deg, #e8896a, #c4562f);
      box-shadow: 0 6px 18px rgba(0,0,0,.35), 0 0 0 3px rgba(255,255,255,.9); touch-action: none; user-select: none }
    .bubble:active { cursor: grabbing }
    .bubble:focus-visible { outline: 3px solid #1d4ed8; outline-offset: 3px }
    .dot { position: absolute; top: 2px; right: 2px; min-width: 16px; height: 16px; border-radius: 8px; background: #e5484d; color: #fff;
      font: 700 10px/16px system-ui; text-align: center; padding: 0 4px; border: 2px solid #fff }
    .menu { position: fixed; width: 244px; background: #17171a; color: #f4f4f5; border-radius: 14px; padding: 6px; pointer-events: auto;
      box-shadow: 0 14px 40px rgba(0,0,0,.45), 0 0 0 1px rgba(255,255,255,.08) }
    .menu h4 { margin: 8px 10px 4px; font: 600 11px system-ui; letter-spacing: .06em; text-transform: uppercase; color: #a1a1aa }
    .item { display: flex; gap: 10px; align-items: center; width: 100%; border: 0; background: none; color: inherit; text-align: left;
      padding: 10px; border-radius: 9px; font: 500 14px system-ui; cursor: pointer }
    .item:hover, .item:focus-visible { background: #27272a; outline: none }
    .item small { display: block; color: #a1a1aa; font: 400 12px system-ui; margin-top: 1px }
    .item svg { flex: none; color: #e8896a }
    .sep { height: 1px; background: #2e2e33; margin: 4px 6px }
    .who { padding: 8px 10px; font: 400 12px system-ui; color: #a1a1aa }
    .pick { position: fixed; inset: 0; cursor: crosshair; pointer-events: auto; background: rgba(0,0,0,.001) }
    .box { position: fixed; pointer-events: none; border: 2px solid #e8896a; background: rgba(232,137,106,.16); border-radius: 3px }
    .tag { position: fixed; pointer-events: none; background: #17171a; color: #fff; font: 600 11px system-ui; padding: 3px 7px; border-radius: 5px; white-space: nowrap; max-width: 60vw; overflow: hidden; text-overflow: ellipsis }
    .hint { position: fixed; left: 50%; top: 14px; transform: translateX(-50%); background: #17171a; color: #f4f4f5; font: 500 13px system-ui;
      padding: 8px 14px; border-radius: 10px; pointer-events: none; box-shadow: 0 6px 20px rgba(0,0,0,.4) }
    .panel { position: fixed; border-radius: 14px; pointer-events: auto; background: #fff; box-shadow: 0 18px 60px rgba(0,0,0,.5), 0 0 0 1px rgba(0,0,0,.15) }
    .frame { display: block; width: 100%; height: 100%; border: 0; border-radius: 14px }
    .grip { position: absolute; top: 0; left: 0; right: 52px; height: 48px; padding: 0; border: 0; background: none; border-radius: 14px 0 0 0; cursor: grab; touch-action: none; user-select: none }
    .grip:active { cursor: grabbing }
    .grip:focus-visible { outline: 2px solid #1d4ed8; outline-offset: -3px }
    .toast { position: fixed; left: 50%; bottom: 28px; transform: translateX(-50%); background: #17171a; color: #fff; font: 500 14px system-ui;
      padding: 11px 16px; border-radius: 11px; pointer-events: auto; box-shadow: 0 10px 30px rgba(0,0,0,.45); display: flex; gap: 14px; align-items: center }
    .toast button { border: 0; background: none; color: #e8896a; font: 600 14px system-ui; cursor: pointer; padding: 0 }
  `

  function build() {
    host = document.createElement('div')
    host.id = HOST_ID
    host.setAttribute('popover', 'manual')
    const css = (k, v) => host.style.setProperty(k, v, 'important')
    for (const [k, v] of Object.entries({ all: 'initial', position: 'fixed', inset: '0', width: '100vw', height: '100vh', margin: '0', padding: '0', border: '0', background: 'none', overflow: 'visible', 'pointer-events': 'none', display: 'block' })) css(k, v)
    root = host.attachShadow({ mode: 'closed' })
    try {
      const sheet = new CSSStyleSheet()
      sheet.replaceSync(SHEET_CSS)
      root.adoptedStyleSheets = [sheet]
    } catch {
      sheetOk = false // a browser without constructable sheets: the button still works, bare
    }
    document.documentElement.appendChild(host)
    keepOnTop()
  }

  /** In the top layer, and inside the site's own modal dialog when one is open, since nothing else is reachable then. */
  function keepOnTop() {
    if (!host) return
    try {
      const modal = document.querySelector('dialog:modal')
      const want = modal || document.documentElement
      if (host.parentNode !== want) {
        try { host.hidePopover() } catch { /* not shown yet */ }
        want.appendChild(host)
      }
      if (!host.matches(':popover-open')) host.showPopover()
    } catch {
      /* a page that will not take a popover is drawn over normally */
    }
  }
  setInterval(() => { if (host && !pickState && !composer) keepOnTop() }, 500)

  /* ----------------------------------------------------------------- bubble */

  const POS_KEY = 'atelier-qa-pos'
  const FORM_KEY = 'atelier-qa-form-pos'
  const store = {
    get(key = POS_KEY) {
      try { return JSON.parse(localStorage.getItem(key) || 'null') } catch { return null }
    },
    set(v, key = POS_KEY) {
      try { localStorage.setItem(key, JSON.stringify(v)) } catch { /* an opaque origin throws on any access */ }
    },
  }
  let bubble = null
  let badge = null
  let menu = null
  let pos = { x: 0, y: 0 }

  function placeBubble() {
    const size = 52
    pos.x = clamp(pos.x, 6, innerWidth - size - 6)
    pos.y = clamp(pos.y, 6, innerHeight - size - 6)
    bubble.style.setProperty('left', PX(pos.x), 'important')
    bubble.style.setProperty('top', PX(pos.y), 'important')
    if (!sheetOk) bubble.style.setProperty('position', 'fixed')
  }
  function onResize() {
    composer?.place()
    if (!bubble) return
    placeBubble()
    if (menu) openMenu()
  }
  addEventListener('resize', onResize)

  function makeBubble() {
    const saved = store.get()
    pos = saved && Number.isFinite(saved.x) ? saved : { x: innerWidth - 52 - 22, y: innerHeight - 52 - 90 }
    badge = h('span', { class: 'dot', hidden: true })
    bubble = h('button', { class: 'bubble', type: 'button', 'aria-label': 'Atelier QA: report something on this page', title: 'Report something on this page' }, icon(ICONS.flag, 24), badge)
    root.appendChild(bubble)
    placeBubble()
    setBadge(info.unseen)

    // A click is a press and a release in nearly the same place; anything further is a drag.
    let drag = null
    bubble.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return
      drag = { sx: e.clientX, sy: e.clientY, ox: pos.x, oy: pos.y, moved: false }
      bubble.setPointerCapture(e.pointerId)
    })
    bubble.addEventListener('pointermove', (e) => {
      if (!drag) return
      const dx = e.clientX - drag.sx, dy = e.clientY - drag.sy
      if (!drag.moved && Math.hypot(dx, dy) < 5) return
      drag.moved = true
      closeMenu()
      pos = { x: drag.ox + dx, y: drag.oy + dy }
      placeBubble()
    })
    const end = (e) => {
      if (!drag) return
      const was = drag
      drag = null
      try { bubble.releasePointerCapture(e.pointerId) } catch { /* already released */ }
      if (was.moved) store.set(pos)
      else toggleMenu()
    }
    bubble.addEventListener('pointerup', end)
    bubble.addEventListener('pointercancel', () => { drag = null })
    bubble.addEventListener('keydown', (e) => {
      e.stopPropagation()
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleMenu() }
      if (e.key === 'Escape') closeMenu()
    })
  }

  function setBadge(n) {
    if (!badge) return
    badge.hidden = !n
    badge.textContent = n > 9 ? '9+' : String(n || '')
    bubble.title = n ? `${n} of your tickets changed` : 'Report something on this page'
  }

  /* ------------------------------------------------------------------- menu */

  const toggleMenu = async () => {
    // A reloaded extension leaves this script running with nothing behind it: say nothing, go.
    if (!chrome.runtime?.id) return teardown()
    if (menu) return closeMenu()
    // A ticket being written in another tab can go on here.
    elsewhere = !composer && !info.signedOut && !!(await send({ t: 'qa.elsewhere' })).found
    if (host && !menu) openMenu()
  }
  let elsewhere = false
  function closeMenu() {
    menu?.remove()
    menu = null
  }
  function openMenu() {
    menu?.remove()
    const item = (ic, title, sub, on) => h('button', { class: 'item', type: 'button', onclick: () => { closeMenu(); on() } }, icon(ICONS[ic], 20), h('span', {}, title, sub ? h('small', { text: sub }) : null))
    const signedOut = info.signedOut
    const kids = signedOut
      ? [
          h('div', { class: 'who', text: 'Sign in to Atelier to report something on this page.' }),
          item('user', 'Sign in', 'Opens the Atelier popup', async () => {
            const r = await send({ t: 'qa.signin' })
            if (r.error) toast(r.error)
          }),
        ]
      : [
          h('h4', { text: 'Report' }),
          ...(composer
            ? [item('pick', 'Add an element', 'To the ticket you are writing', pickMore), item('page', 'Add this page', 'The whole page as it is now', () => beginTicket(null))]
            : [item('pick', 'Select an element', 'Point at it, or drag a box', startPick), item('page', 'Report this page', 'The whole page as it is now', () => beginTicket(null))]),
          elsewhere ? item('flag', 'Continue your ticket here', 'You are writing one in another tab', takeOver) : null,
          h('div', { class: 'sep' }),
          item('list', 'Tickets', info.unseen ? `${info.unseen} changed since you looked` : 'See what you filed and where it stands', async () => { await send({ t: 'qa.open' }) }),
        ]
    menu = h('div', { class: 'menu', role: 'menu' }, kids)
    root.appendChild(menu)
    // Opens toward the middle of the screen so it never leaves the window.
    const w = 244
    const left = pos.x + 26 > innerWidth / 2 ? pos.x + 52 - w : pos.x
    const mh = menu.offsetHeight || 190
    const top = pos.y + 26 > innerHeight / 2 ? pos.y - mh - 10 : pos.y + 52 + 10
    menu.style.setProperty('left', PX(clamp(left, 8, innerWidth - w - 8)), 'important')
    menu.style.setProperty('top', PX(clamp(top, 8, innerHeight - mh - 8)), 'important')
    menu.querySelector('.item')?.focus()
    menu.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Escape') { closeMenu(); bubble.focus() } })
  }
  addEventListener('pointerdown', (e) => {
    // A press anywhere else closes the menu. Our own root is one node as far as the page can tell.
    if (menu && e.composedPath()[0] !== host && !e.composedPath().includes(host)) closeMenu()
  }, true)

  let toastEl = null
  function toast(text, action) {
    toastEl?.remove()
    toastEl = h('div', { class: 'toast', role: 'status' }, h('span', { text }), action ? h('button', { type: 'button', text: action.label, onclick: () => { toastEl?.remove(); action.run() } }) : null)
    root.appendChild(toastEl)
    const mine = toastEl
    setTimeout(() => { if (toastEl === mine) { mine.remove(); toastEl = null } }, action ? 9000 : 4500)
  }

  /* ----------------------------------------------------------------- picker */

  let pickState = null

  /** The element under a point that is the page's: our root is not a candidate. */
  function targetAt(x, y) {
    for (const el of document.elementsFromPoint(x, y)) {
      if (el === host || host?.contains(el)) continue
      if (el === document.documentElement || el === document.body) continue
      return el
    }
    return document.body
  }

  const tagOf = (el) => {
    const r = el.getBoundingClientRect()
    const cls = [...el.classList].slice(0, 2).map((c) => '.' + c).join('')
    return `${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}${cls}  ${Math.round(r.width)}×${Math.round(r.height)}`
  }

  function startPick() {
    closeMenu()
    stopPick()
    const shield = h('div', { class: 'pick' })
    const box = h('div', { class: 'box', hidden: true })
    const tag = h('div', { class: 'tag', hidden: true })
    const hint = h('div', { class: 'hint', text: 'Click an element  ·  drag a box  ·  ↑ parent  ·  ↓ child  ·  Esc to cancel' })
    root.append(shield, box, tag, hint)
    pickState = { shield, box, tag, hint, el: null, chain: [], drag: null }

    const show = (el) => {
      const r = el.getBoundingClientRect()
      for (const [k, v] of Object.entries({ left: r.left, top: r.top, width: r.width, height: r.height })) box.style.setProperty(k, PX(v), 'important')
      box.hidden = false
      tag.textContent = tagOf(el)
      tag.style.setProperty('left', PX(clamp(r.left, 4, innerWidth - 200)), 'important')
      tag.style.setProperty('top', PX(r.top > 28 ? r.top - 26 : r.bottom + 4), 'important')
      tag.hidden = false
    }
    const setEl = (el) => { pickState.el = el; show(el) }

    shield.addEventListener('pointermove', (e) => {
      const s = pickState
      if (!s) return
      if (s.drag) {
        const d = s.drag
        d.x1 = e.clientX; d.y1 = e.clientY
        if (Math.hypot(d.x1 - d.x0, d.y1 - d.y0) > 8) d.on = true
        if (d.on) {
          const r = { left: Math.min(d.x0, d.x1), top: Math.min(d.y0, d.y1), width: Math.abs(d.x1 - d.x0), height: Math.abs(d.y1 - d.y0) }
          for (const [k, v] of Object.entries(r)) box.style.setProperty(k, PX(v), 'important')
          box.hidden = false
          tag.hidden = true
        }
        return
      }
      s.chain = []
      setEl(targetAt(e.clientX, e.clientY))
    })
    shield.addEventListener('pointerdown', (e) => {
      e.preventDefault()
      e.stopPropagation()
      shield.setPointerCapture(e.pointerId)
      pickState.drag = { x0: e.clientX, y0: e.clientY, x1: e.clientX, y1: e.clientY, on: false }
    })
    shield.addEventListener('pointerup', (e) => {
      e.preventDefault()
      e.stopPropagation()
      const s = pickState
      if (!s?.drag) return
      const d = s.drag
      if (d.on) {
        const rect = { x: Math.min(d.x0, d.x1), y: Math.min(d.y0, d.y1), w: Math.abs(d.x1 - d.x0), h: Math.abs(d.y1 - d.y0) }
        const anchor = targetAt(rect.x + rect.w / 2, rect.y + rect.h / 2)
        stopPick()
        beginTicket({ el: anchor, rect, area: true })
      } else {
        const el = s.el || targetAt(e.clientX, e.clientY)
        stopPick()
        beginTicket({ el })
      }
    })
    // The page must not see a press, a release or a click on what is being pointed at.
    for (const t of ['click', 'mousedown', 'mouseup', 'contextmenu', 'dblclick']) shield.addEventListener(t, (e) => { e.preventDefault(); e.stopPropagation() })
    // The wheel scrolls the page underneath, so a long page can be reached; it moves the box on the next move.
    shield.addEventListener('wheel', () => { pickState && (pickState.el = null) }, { passive: true })

    const onKey = (e) => {
      const s = pickState
      if (!s) return
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); stopPick(); showForm() }
      else if (e.key === 'ArrowUp' && s.el?.parentElement && s.el.parentElement !== document.documentElement) {
        e.preventDefault(); e.stopPropagation(); s.chain.push(s.el); setEl(s.el.parentElement)
      } else if (e.key === 'ArrowDown' && s.chain.length) {
        e.preventDefault(); e.stopPropagation(); setEl(s.chain.pop())
      }
    }
    addEventListener('keydown', onKey, true)
    pickState.off = () => removeEventListener('keydown', onKey, true)
  }

  function stopPick() {
    if (!pickState) return
    pickState.off?.()
    for (const k of ['shield', 'box', 'tag', 'hint']) pickState[k].remove()
    pickState = null
  }

  /* --------------------------------------------------------------- describing */

  const clip = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n)

  function nameOf(el) {
    const aria = el.getAttribute('aria-label')
    if (aria) return clip(aria, 80)
    const by = el.getAttribute('aria-labelledby')
    if (by) {
      const t = by.split(/\s+/).map((id) => document.getElementById(id)?.textContent ?? '').join(' ')
      if (clip(t, 80)) return clip(t, 80)
    }
    if (el.labels?.length) return clip(el.labels[0].textContent, 80)
    for (const a of ['alt', 'title', 'placeholder']) if (el.getAttribute(a)) return clip(el.getAttribute(a), 80)
    // innerText, first line: a block boundary is a newline, textContent has none.
    return clip(String(el.innerText ?? '').split('\n').find((l) => l.trim()) ?? '', 80)
  }

  const isSecret = (el) => el.matches?.('input[type=password], input[autocomplete*="cc-"], input[autocomplete="one-time-code"], input[name*="otp" i], input[name*="card" i], input[name*="cvv" i]')

  function selectorsFor(el) {
    const out = []
    const add = (kind, css) => {
      let n = 0
      try { n = document.querySelectorAll(css).length } catch { return }
      if (n && !out.some((o) => o.css === css)) out.push({ kind, css, matches: n })
    }
    const esc = (v) => String(v).replace(/"/g, '\\"')
    for (const a of ['data-testid', 'data-test', 'data-qa', 'data-cy']) if (el.getAttribute(a)) add(a, `[${a}="${esc(el.getAttribute(a))}"]`)
    if (el.id && !/\d{4,}|^:r|^react-|^radix-/.test(el.id)) add('id', '#' + CSS.escape(el.id))
    if (el.getAttribute('aria-label')) add('aria-label', `${el.tagName.toLowerCase()}[aria-label="${esc(el.getAttribute('aria-label'))}"]`)
    if (el.getAttribute('name')) add('name', `${el.tagName.toLowerCase()}[name="${esc(el.getAttribute('name'))}"]`)
    // A path, as the last resort: from the nearest ancestor with an id, by position among siblings of its kind.
    const path = []
    for (let n = el, i = 0; n && n.nodeType === 1 && n !== document.documentElement && i < 6; n = n.parentElement, i++) {
      if (n.id && !/\d{4,}/.test(n.id)) { path.unshift('#' + CSS.escape(n.id)); break }
      const same = n.parentElement ? [...n.parentElement.children].filter((c) => c.tagName === n.tagName) : [n]
      path.unshift(n.tagName.toLowerCase() + (same.length > 1 ? `:nth-of-type(${same.indexOf(n) + 1})` : ''))
    }
    add('path', path.join(' > '))
    return out
  }

  /** A trimmed copy of the element's markup with nothing a person typed in it. */
  function markupOf(el) {
    if (isSecret(el)) return ''
    const copy = el.cloneNode(true)
    const walk = (n, depth) => {
      for (const c of [...n.childNodes]) {
        if (c.nodeType === 8) c.remove()
        else if (c.nodeType === 1) {
          if (/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(c.tagName)) c.remove()
          else if (/^(IFRAME|CANVAS|VIDEO|AUDIO)$/.test(c.tagName)) c.replaceChildren()
          else if (depth >= 4) c.replaceChildren()
          else walk(c, depth + 1)
        }
      }
    }
    for (const x of [copy, ...copy.querySelectorAll('input, textarea, select, option')]) {
      if (x.matches?.('input, textarea')) { x.removeAttribute('value'); if (x.tagName === 'TEXTAREA') x.textContent = '' }
      if (x.tagName === 'OPTION') x.removeAttribute('selected')
    }
    for (const x of [...copy.querySelectorAll('svg')]) x.replaceChildren()
    walk(copy, 0)
    return copy.outerHTML.slice(0, 2500)
  }

  const STYLES = ['display', 'position', 'zIndex', 'color', 'backgroundColor', 'fontFamily', 'fontSize', 'fontWeight', 'width', 'height', 'margin', 'padding', 'overflow', 'opacity', 'visibility']
  function describe(el, rect, area) {
    const r = el.getBoundingClientRect()
    const cs = getComputedStyle(el)
    const secret = isSecret(el)
    const anc = []
    for (let n = el.parentElement; n && n !== document.documentElement && anc.length < 5; n = n.parentElement) anc.push(n.tagName.toLowerCase() + (n.id ? '#' + n.id : '') + [...n.classList].slice(0, 2).map((c) => '.' + c).join(''))
    return {
      kind: area ? 'area' : 'element',
      name: nameOf(el) || el.tagName.toLowerCase(),
      tag: el.tagName.toLowerCase(),
      role: el.getAttribute('role') || '',
      id: el.id || '',
      classes: [...el.classList].slice(0, 8),
      text: secret ? '' : clip(el.innerText, 240),
      secret,
      rect: { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) },
      ...(area ? { box: { x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(rect.w), h: Math.round(rect.h) } } : {}),
      pagePosition: { x: Math.round(r.left + scrollX), y: Math.round(r.top + scrollY) },
      selectors: selectorsFor(el),
      ancestors: anc,
      html: markupOf(el),
      styles: Object.fromEntries(STYLES.map((k) => [k, cs[k]])),
    }
  }

  const envNow = () => ({
    url: location.href, title: document.title, referrer: document.referrer ? new URL(document.referrer).origin : '',
    viewport: { w: innerWidth, h: innerHeight }, dpr: devicePixelRatio, scroll: { x: Math.round(scrollX), y: Math.round(scrollY) },
    page: { w: document.documentElement.scrollWidth, h: document.documentElement.scrollHeight },
    userAgent: navigator.userAgent, language: navigator.language, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    colorScheme: matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light', online: navigator.onLine,
    filedAt: new Date().toISOString(), extension: chrome.runtime.getManifest?.().version ?? '',
  })

  /** What the page's own world knows: recent errors, and which component drew the element. Asked by event, answered by event. */
  function askPage(el) {
    return new Promise((resolve) => {
      const done = (v) => { document.removeEventListener('atelier-qa-answer', on); el?.removeAttribute('data-atelier-qa-pick'); clearTimeout(t); resolve(v) }
      const on = (e) => { try { done(JSON.parse(e.detail)) } catch { done({ errors: [], component: {} }) } }
      const t = setTimeout(() => done({ errors: [], component: {} }), 600)
      document.addEventListener('atelier-qa-answer', on)
      el?.setAttribute('data-atelier-qa-pick', '1')
      document.dispatchEvent(new CustomEvent('atelier-qa-ask'))
    })
  }

  /* ---------------------------------------------------------------- composing */

  let composer = null
  const nonce = () => crypto.getRandomValues(new Uint32Array(4)).join('-')

  /** What has been pointed at on this page as it stands, to tell whether the next view of it is of the same thing. */
  let placed = null
  const pageNow = () => location.origin + location.pathname + location.search + (/^#!?\//.test(location.hash) ? location.hash : '')
  const onPage = (el) => { const r = el.getBoundingClientRect(); return { x: r.left + scrollX, y: r.top + scrollY } }
  /** Nothing pointed at before has moved or gone: one picture can show them where they are. */
  const joins = () => !!placed && placed.page === pageNow() && placed.list.every(({ el, x, y }) => {
    const now = onPage(el)
    return el.isConnected && Math.abs(now.x - x) < 2 && Math.abs(now.y - y) < 2
  })

  const showForm = () => composer?.panel.style.removeProperty('visibility')
  /** Point at another thing for the ticket being written. The form is put out of sight, not taken away. */
  function pickMore() {
    if (!composer) return
    composer.panel.style.setProperty('visibility', 'hidden', 'important')
    startPick()
  }

  /** Point at something, or at the page as a whole: the start of a ticket, or more of the one being written. */
  async function beginTicket(target) {
    closeMenu()
    if (!host) return
    const start = !composer
    // Out of the way for the instant of the picture, so it shows the page and not us.
    host.style.setProperty('visibility', 'hidden', 'important')
    composer?.panel.style.setProperty('visibility', 'hidden', 'important')
    const el = target?.el
    if (!target?.area) el?.scrollIntoView?.({ block: 'nearest', inline: 'nearest', behavior: 'instant' })
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
    const page = await askPage(el)
    const r = el ? (target.rect ?? (() => { const b = el.getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height } })()) : null
    const x = r && clamp(r.x, 0, innerWidth), y = r && clamp(r.y, 0, innerHeight)
    const visible = r ? { x, y, w: Math.min(r.x + r.w, innerWidth) - x, h: Math.min(r.y + r.h, innerHeight) - y } : null
    const selection = el ? describe(el, target.rect, !!target.area) : null
    if (selection && page.component && Object.keys(page.component).length) selection.component = page.component
    const same = !start && joins()
    if (!same) placed = { page: pageNow(), list: [] }
    if (el) placed.list.push({ el, ...onPage(el) })
    const res = await send({
      t: 'qa.pick', start, joins: same, viewport: { w: innerWidth, h: innerHeight }, scroll: { x: scrollX, y: scrollY },
      rect: visible, selection, env: envNow(), errors: page.errors ?? [],
    })
    host?.style.removeProperty('visibility')
    showForm()
    if (res.error) return toast(res.error === 'gone' ? 'Reload this page and try again.' : res.error)
    if (start) openForm()
    else composer?.tell('picked')
  }

  const openForm = () => openComposer({ projects: info.projects, accounts: !!info.accounts, host: location.host, url: location.href })

  async function takeOver() {
    const res = await send({ t: 'qa.take' })
    if (res.error) return toast(res.error)
    placed = null
    openForm()
  }

  function openComposer(payload) {
    closeComposer()
    const n = nonce()
    const src = chrome.runtime.getURL('src/qa/composer.html') + '#' + n
    const w = Math.min(360, innerWidth - 24)
    // A first guess: the form says how tall it is once it has drawn itself.
    let hgt = 440
    const frame = h('iframe', { class: 'frame', src, allow: 'microphone', title: 'New ticket' })
    // The handle is ours, laid over the form's heading, and not the form's: a frame that moves under
    // the pointer reports positions measured from wherever it has got to.
    const grip = h('button', { class: 'grip', type: 'button', 'aria-label': 'Move the form. Drag it, or use the arrow keys', title: 'Drag to move' })
    const panel = h('div', { class: 'panel' }, frame, grip)
    // Where the person put it, or nothing until they do: then it sits in the bottom right corner. It is
    // kept as asked and drawn inside the window, so a form that grows and shrinks again comes back.
    const saved = store.get(FORM_KEY)
    let at = saved && Number.isFinite(saved.x) && Number.isFinite(saved.y) ? { x: saved.x, y: saved.y } : null
    const place = () => {
      const width = Math.min(w, innerWidth - 24), height = clamp(hgt, 200, innerHeight - 24)
      const now = {
        x: clamp(at ? at.x : innerWidth, 8, Math.max(8, innerWidth - width - (at ? 8 : 16))),
        y: clamp(at ? at.y : innerHeight, 8, Math.max(8, innerHeight - height - (at ? 8 : 16))),
      }
      for (const [k, v] of Object.entries({ left: now.x, top: now.y, width, height })) panel.style.setProperty(k, PX(v), 'important')
      return now
    }
    place()
    let drag = null
    // A press on the handle must not take the cursor out of the description.
    grip.addEventListener('mousedown', (e) => e.preventDefault())
    grip.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return
      const p = place()
      drag = { dx: e.clientX - p.x, dy: e.clientY - p.y }
      grip.setPointerCapture(e.pointerId)
    })
    grip.addEventListener('pointermove', (e) => {
      if (!drag) return
      at = { x: e.clientX - drag.dx, y: e.clientY - drag.dy }
      place()
    })
    const drop = () => {
      if (!drag) return
      drag = null
      if (at) store.set(at = place(), FORM_KEY)
    }
    for (const t of ['pointerup', 'pointercancel', 'lostpointercapture']) grip.addEventListener(t, drop)
    grip.addEventListener('keydown', (e) => {
      e.stopPropagation()
      if (e.key === 'Escape') return discard()
      const by = { ArrowLeft: [-24, 0], ArrowRight: [24, 0], ArrowUp: [0, -24], ArrowDown: [0, 24] }[e.key]
      if (!by) return
      e.preventDefault()
      const p = place()
      at = { x: p.x + by[0], y: p.y + by[1] }
      store.set(at = place(), FORM_KEY)
    })
    root.appendChild(panel)
    // The address the page was given is a dynamic one; the frame's real origin is what it announces
    // itself from, and is what a message to it must name. The nonce and the source vouch for it.
    composer = { frame, panel, place, nonce: n, origin: null, tell: (t) => composer?.origin && frame.contentWindow?.postMessage({ nonce: n, t }, composer.origin) }
    const onMessage = (e) => {
      if (e.source !== frame.contentWindow || e.data?.nonce !== n) return
      const m = e.data
      if (m.t === 'ready' && e.origin.startsWith('chrome-extension://')) {
        composer.origin = e.origin
        frame.contentWindow.postMessage({ nonce: n, t: 'init', payload }, e.origin)
      }
      else if (m.t === 'size') { hgt = Number(m.height) || 0; place() }
      else if (m.t === 'close') discard()
      else if (m.t === 'pick') pickMore()
      else if (m.t === 'done') {
        closeComposer()
        send({ t: 'qa.seen' })
        toast(m.project ? `${m.ref} filed in ${m.project}` : `${m.ref} filed`, { label: 'View', run: () => send({ t: 'qa.open', ref: m.ref, projectId: m.projectId }) })
      }
    }
    addEventListener('message', onMessage)
    composer.off = () => removeEventListener('message', onMessage)
    frame.addEventListener('load', () => frame.focus())
  }

  /** Closed by the person: the ticket goes with the form. Losing the page is not that. */
  function discard() {
    send({ t: 'qa.draft.drop' })
    closeComposer()
  }

  function closeComposer() {
    if (!composer) return
    composer.off?.()
    composer.panel.remove()
    composer = null
  }

  /* -------------------------------------------------------------------- start */

  async function start() {
    if (document.getElementById('atelier-root')) return // a recording is on this page: one panel at a time
    const res = await send({ t: 'qa.hello', host: location.host })
    if (!res?.show || dead) return
    info = res
    build()
    makeBubble()
    // Begun on another page, or before this one was loaded again.
    if (res.draft) openForm()
  }
  start()
})()
