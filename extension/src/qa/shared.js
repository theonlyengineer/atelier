/**
 * What the worker, the popup and the tickets page agree about tickets and QA
 * sites. It repeats `server/src/core/tickets.ts`, the way the wire protocol is
 * repeated, and `tickets.test.ts` compares the two — change one, change the other.
 *
 * `content/qa.js` is a classic script and cannot import this, so it carries its own
 * `hostMatches`; the same test runs both over the same cases.
 */

export const KINDS = ['bug', 'improvement', 'task', 'question']
export const PRIORITIES = ['low', 'normal', 'high', 'urgent']

export const KIND_LABEL = { bug: 'Bug', improvement: 'Improvement', task: 'Task', question: 'Question' }

/** A person's site, as the pattern stored; or why it is not one. */
export function normalisePattern(input) {
  let text = String(input ?? '').trim().toLowerCase()
  if (!text) return { error: 'a site is needed' }
  text = text.replace(/^[a-z][a-z0-9+.-]*:\/\//, '').split(/[/?#]/)[0].replace(/\.$/, '')
  const m = /^(\*\.)?([a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*|\[[0-9a-f:]+\])(:\d{1,5})?$/.exec(text)
  if (!m) return { error: `"${String(input).trim()}" is not a site. Try example.com, *.example.com or localhost:3000.` }
  return { pattern: text }
}

/** Does this `location.host` belong to one of the patterns? A port in a pattern means that port only. */
export function hostMatches(host, patterns) {
  const h = String(host).toLowerCase()
  const bare = h.replace(/:\d+$/, '')
  return patterns.some((p) => {
    const port = /:(\d+)$/.exec(p)?.[1]
    if (port && !h.endsWith(':' + port)) return false
    const name = p.replace(/:\d+$/, '')
    if (name.startsWith('*.')) {
      const root = name.slice(2)
      return bare === root || bare.endsWith('.' + root)
    }
    return bare === name
  })
}

/** The browser's spelling of a site, for asking permission and registering a script. Match patterns have no ports. */
export const toMatchPattern = (pattern) => `*://${pattern.replace(/:\d+$/, '')}/*`

/** What one ticket may carry. The daemon refuses more (server/src/http/tickets.ts). */
export const MAX_FILES = 10
/** How many things it may point at. */
export const MAX_ELEMENTS = 10
/** A comment on one file. */
export const MAX_NOTE = 500
export const MAX_FILES_BYTES = 25 * 1024 * 1024

/** A project's name, with its owner's when two in the list are called the same. */
export const projectLabel = (p, all) => (p.owner && all.some((x) => x.id !== p.id && x.name === p.name) ? `${p.owner}/${p.name}` : p.name)

/** What a page is called on a ticket with several, as the daemon calls it. */
export function pagePath(url) {
  try {
    const u = new URL(url)
    return u.pathname + (/^#!?\//.test(u.hash) ? u.hash.split('?')[0] : '')
  } catch {
    return ''
  }
}

/** A site without the part after its host. */
export const siteHost = (site) => site.split('/')[0]

/** How well a page fits one site of a project: its part of the site first, the longest winning; then the
 *  host by name; then any subdomain; and last a project whose part of the site this is not. */
function fit(url, site) {
  const host = siteHost(site)
  if (!hostMatches(url.host, [host])) return -1
  const path = site.slice(host.length)
  if (path) return url.pathname === path || url.pathname.startsWith(path + '/') ? 1000 + path.length : 0
  return host.startsWith('*.') ? 1 : 2
}

/**
 * Which of the projects on this site a ticket from this page starts on. The address decides when it can;
 * among those it cannot tell apart, the one last filed to from this site; otherwise '' and the person is
 * asked, because a wrong guess is a ticket nobody finds.
 */
export function pickProject(address, projects, last) {
  if (projects.length < 2) return projects[0]?.id ?? ''
  let url
  try {
    url = new URL(address)
  } catch {
    return ''
  }
  const scored = projects.map((p) => ({ id: p.id, score: Math.max(-1, ...(p.sites ?? p.domains ?? []).map((s) => fit(url, s))) }))
  const top = Math.max(...scored.map((s) => s.score))
  const best = scored.filter((s) => s.score === top)
  if (best.length === 1) return best[0].id
  return best.find((s) => s.id === last)?.id ?? ''
}

/** Where the project last filed to is remembered, by site, in this browser. */
export const LAST_PROJECT = 'qaLastProject'
