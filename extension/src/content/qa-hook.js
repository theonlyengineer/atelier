/**
 * The page's own side of a ticket, in the page's own world.
 *
 * A content script cannot see what the page's scripts did: their console output, their
 * uncaught errors, the framework objects hung on their elements. This runs at document
 * start in the main world, remembers the last few errors, and answers two questions from
 * the QA script, which can only ask in events and attributes (the one thing both worlds
 * can read): what has gone wrong lately, and which component drew this element.
 *
 * It records nothing it is not asked for and sends nothing anywhere; a ticket carries
 * only what a person chose to file. Query strings are cut from every address kept, since
 * a customer's page puts tokens there.
 */
;(() => {
  if (window.__atelierQaHook) return
  window.__atelierQaHook = true
  const MAX = 30
  const errors = []
  const keep = (e) => {
    errors.push({ ...e, at: new Date().toISOString() })
    if (errors.length > MAX) errors.shift()
  }
  const clip = (v, n = 500) => String(v ?? '').slice(0, n)
  const bare = (u) => {
    try {
      const x = new URL(u, location.href)
      return x.origin + x.pathname
    } catch {
      return clip(u, 200)
    }
  }
  const show = (a) => {
    try {
      if (a instanceof Error) return a.stack ? clip(a.stack) : clip(a.message)
      if (typeof a === 'object') return clip(JSON.stringify(a))
      return clip(a)
    } catch {
      return '[unprintable]'
    }
  }

  for (const level of ['error', 'warn']) {
    const was = console[level]
    console[level] = function (...args) {
      keep({ kind: 'console.' + level, message: args.map(show).join(' ') })
      return was.apply(this, args)
    }
  }
  addEventListener('error', (e) => {
    if (e.target && e.target !== window && (e.target.src || e.target.href)) {
      keep({ kind: 'resource', message: 'failed to load ' + bare(e.target.src || e.target.href) })
    } else {
      keep({ kind: 'error', message: clip(e.message), where: `${bare(e.filename)}:${e.lineno}:${e.colno}`, stack: e.error?.stack ? clip(e.error.stack, 800) : undefined })
    }
  }, true)
  addEventListener('unhandledrejection', (e) => keep({ kind: 'unhandledrejection', message: show(e.reason) }))

  const realFetch = window.fetch
  if (realFetch) {
    window.fetch = function (input, init) {
      const method = String(init?.method ?? input?.method ?? 'GET').toUpperCase()
      const url = bare(input?.url ?? input)
      return realFetch.apply(this, arguments).then(
        (res) => {
          if (res.status >= 400) keep({ kind: 'request', message: `${method} ${url} → ${res.status}` })
          return res
        },
        (err) => {
          keep({ kind: 'request', message: `${method} ${url} failed: ${clip(err?.message, 120)}` })
          throw err
        },
      )
    }
  }
  const open = XMLHttpRequest.prototype.open
  XMLHttpRequest.prototype.open = function (method, url) {
    this.addEventListener('loadend', () => {
      if (this.status >= 400 || this.status === 0) keep({ kind: 'request', message: `${String(method).toUpperCase()} ${bare(url)} → ${this.status || 'failed'}` })
    })
    return open.apply(this, arguments)
  }

  /** Which component drew an element, as far as a development build says. Best effort and often empty. */
  const component = (el) => {
    const out = {}
    try {
      const fk = Object.keys(el).find((k) => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'))
      if (fk) {
        const names = []
        let src = null
        for (let f = el[fk], i = 0; f && i < 40 && names.length < 6; f = f.return, i++) {
          const t = f.type
          if (t && typeof t !== 'string') names.push(t.displayName || t.name || 'Anonymous')
          if (!src && f._debugSource) src = `${f._debugSource.fileName}:${f._debugSource.lineNumber}`
        }
        out.react = { components: names, ...(src ? { source: src } : {}) }
      }
      const vue = el.__vueParentComponent
      if (vue) out.vue = { component: vue.type?.name || vue.type?.__name, ...(vue.type?.__file ? { source: vue.type.__file } : {}) }
      const svelte = el.__svelte_meta
      if (svelte?.loc) out.svelte = { source: `${svelte.loc.file}:${svelte.loc.line}` }
    } catch {
      /* a page whose objects will not be read */
    }
    return out
  }

  document.addEventListener('atelier-qa-ask', () => {
    const el = document.querySelector('[data-atelier-qa-pick]')
    document.dispatchEvent(new CustomEvent('atelier-qa-answer', { detail: JSON.stringify({ errors: errors.slice(), component: el ? component(el) : {} }) }))
  })
})()
