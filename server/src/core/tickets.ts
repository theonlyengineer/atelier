/**
 * What a ticket is, and the few rules about it that are not about storage. Pure.
 *
 * A ticket is something a person found on a page and wants a coding agent to
 * deal with. It carries what the person said, where they were, what they
 * pointed at and what the page was doing — and nothing a person did not put
 * there: a title that nobody wrote is composed when shown, and says so, rather
 * than stored as though somebody had written it.
 *
 * The extension mirrors KINDS and the domain rules (`extension/src/qa/
 * shared.js`), the way the wire protocol is mirrored, and a test compares them.
 */

export const KINDS = ['bug', 'improvement', 'task', 'question'] as const
export type Kind = (typeof KINDS)[number]

/** A status is a label the team makes, so it is a name and not a fixed list. A project starts with
 *  these, in this order, and changes them as it likes. `finished` ones are what "open" leaves out. */
export const DEFAULT_STATUSES: ReadonlyArray<{ name: string; finished: boolean }> = [
  { name: 'New', finished: false },
  { name: 'In Progress', finished: false },
  { name: 'Testing', finished: false },
  { name: 'Done', finished: true },
  { name: 'Closed', finished: true },
]

/** How long a finished ticket stays on the board before it goes to the archive, unless the project says
 *  otherwise. 0 is never. */
export const ARCHIVE_DAYS = 7

/** The days somebody asked for, or why not. */
export function cleanArchiveDays(input: unknown): { days: number } | { error: string } {
  const days = typeof input === 'number' ? input : NaN
  return Number.isInteger(days) && days >= 0 && days <= 365 ? { days } : { error: 'give a whole number of days from 1 to 365, or 0 to never archive' }
}
export type Status = string

/** Two names are the same status when they differ only in case, spacing or punctuation, so an agent
 *  that says `in_progress` reaches "In Progress". */
export const statusKey = (name: unknown): string => String(name ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '')

/** What a status is called, or why it cannot be. */
export function cleanStatusName(input: unknown): { name: string } | { error: string } {
  const name = String(input ?? '').replace(/\s+/g, ' ').trim()
  if (!name) return { error: 'a status needs a name' }
  if (name.length > 40) return { error: 'a status name is at most 40 characters' }
  if (!statusKey(name)) return { error: 'a status name needs letters or numbers in it' }
  return { name }
}

export const PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const
export type Priority = (typeof PRIORITIES)[number]

export const isKind = (v: unknown): v is Kind => (KINDS as readonly unknown[]).includes(v)
export const isPriority = (v: unknown): v is Priority => (PRIORITIES as readonly unknown[]).includes(v)

/** The words for a ticket's title: the one written, or a line composed from what is known, and which it is. */
export function displayTitle(t: {
  title: string
  description: string
  kind: string
  pageTitle: string
  url: string
  selection: { name?: string; tag?: string } | null
}): { text: string; standingIn: boolean } {
  const written = t.title.trim()
  if (written) return { text: written, standingIn: false }
  const firstLine = t.description.trim().split('\n')[0]?.trim() ?? ''
  if (firstLine) return { text: firstLine.length > 90 ? firstLine.slice(0, 87).replace(/\s+\S*$/, '') + '…' : firstLine, standingIn: true }
  const what = t.selection?.name || t.selection?.tag
  const where = t.pageTitle.trim() || hostOf(t.url)
  const kind = t.kind === 'improvement' ? 'Improvement' : t.kind === 'task' ? 'Task' : t.kind === 'question' ? 'Question' : 'Issue'
  return { text: `${kind}${what ? ` about ${what}` : ''}${where ? ` on ${where}` : ''}`, standingIn: true }
}

export function hostOf(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return ''
  }
}

/* ------------------------------------------------------------- QA domains */

/**
 * What a person typed as a QA site, as the pattern stored; or why it is not one.
 * `example.com`, `https://example.com/app`, `*.example.com` and `localhost:3000`
 * are all accepted; a path, a scheme and a trailing dot are dropped. A pattern is a
 * host and, when it matters, a port — and `*.` in front means any subdomain of it.
 */
export function normalisePattern(input: unknown): { pattern: string } | { error: string } {
  let text = String(input ?? '').trim().toLowerCase()
  if (!text) return { error: 'a site is needed' }
  text = text.replace(/^[a-z][a-z0-9+.-]*:\/\//, '').split(/[/?#]/)[0]!.replace(/\.$/, '')
  const m = /^(\*\.)?([a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*|\[[0-9a-f:]+\])(:\d{1,5})?$/.exec(text)
  if (!m) return { error: `"${String(input).trim()}" is not a site. Try example.com, *.example.com or localhost:3000.` }
  return { pattern: text }
}

/** The same, keeping the part of the site after the host, when there is one: `shop.example.com/admin`.
 *  Several projects can share a site, and the part says whose a page most likely is. */
export function normaliseSite(input: unknown): { pattern: string } | { error: string } {
  const host = normalisePattern(input)
  if ('error' in host) return host
  const path = String(input).trim().replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').replace(/[?#].*$/s, '').replace(/^[^/]*/, '').replace(/\/+$/, '')
  if (!path) return host
  if (path.length > 200 || /\s|\*|\/\//.test(path)) return { error: `"${String(input).trim()}" is not a site. A part of one looks like example.com/admin.` }
  return { pattern: host.pattern + path }
}

/** A site without its part: what a browser is asked about, and what decides where the button appears. */
export const siteHost = (site: string): string => site.split('/')[0]!

/** Does this `location.host` belong to one of the patterns? A pattern with a port means that port only. */
export function hostMatches(host: string, patterns: readonly string[]): boolean {
  const h = host.toLowerCase()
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

/** The browser's own spelling of a site, for asking permission and registering a script.
 *  Ports are not part of a match pattern: the page itself checks the port. */
export function toMatchPattern(pattern: string): string {
  return `*://${pattern.replace(/:\d+$/, '')}/*`
}

/** What every picture and file of a ticket is tagged with: the domain it was filed on, when it has one, and "Ticket". */
export function ticketTags(url: string): string[] {
  let host = ''
  try {
    host = new URL(url).hostname
  } catch { /* a ticket without an address still has pictures */ }
  const number = /^[\d.]+$/.test(host) || host.startsWith('[')
  return [...(host && !number ? [host] : []), 'Ticket']
}

/** What a page is called on a ticket with several: its path, with the part after "#/" when that is what says where it is. */
export function pagePath(url: string): string {
  try {
    const u = new URL(url)
    return u.pathname + (/^#!?\//.test(u.hash) ? u.hash.split('?')[0] : '')
  } catch {
    return ''
  }
}
