/**
 * What a project is called and where it lives: `<owner>/<name>`, the way a repository is.
 *
 * An owner has a name of its own, unique on this server and part of every address below it,
 * so it cannot be a word the server already answers at. A project's name is unique among its
 * owner's projects and nobody else's. Pure: the database half is in db/repo.ts and db/accounts.ts.
 */
export const slugify = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/-+$/, '')

/** First words of addresses the server uses, or may reasonably want to. */
export const RESERVED = [
  'account', 'admin', 'api', 'apk', 'app', 'app-icon', 'favicon', 'icon', 'app-upload', 'apps', 'asset', 'assets', 'auth', 'claude-hook', 'docs', 'events', 'extension',
  'forgot', 'health', 'help', 'hook', 'invite', 'join', 'login', 'logout', 'mcp', 'new', 'privacy', 'project', 'project-import',
  'projects', 'reset', 'settings', 'setup', 'signin', 'signout', 'signup', 'static', 'terms', 'tickets', 'upload', 'verify', 'welcome',
]

/** An owner's name, from the person's own: the first of ada, ada-2, ada-3 that is free. */
export function ownerName(person: string, taken: (name: string) => boolean): string {
  const base = slugify(person).slice(0, 34).replace(/-+$/, '') || 'user'
  const free = (n: string) => !RESERVED.includes(n) && !taken(n)
  if (free(base)) return base
  for (let i = 2; ; i++) if (free(`${base}-${i}`)) return `${base}-${i}`
}

/** `/<owner>/<project>`, and no address that is something else's. The dashboard is given this same pattern. */
export const PROJECT_PATH = new RegExp(`^/(?!(?:${RESERVED.join('|')})/)([a-z0-9-]+)/([a-z0-9-]+)/?$`)

export const projectPath = (p: { owner: string | null; slug: string }): string => (p.owner ? `/${p.owner}/${p.slug}` : '/')

/** Said in lists and to agents. A project from before there were accounts has no owner to say. */
export const fullName = (p: { owner?: string | null; slug: string }): string => (p.owner ? `${p.owner}/${p.slug}` : p.slug)

/** The one project a person means by an id, `owner/name`, a slug or a name. A bare name that two of them have is nobody's. */
export function pickProject<T extends { id: string; slug: string; name: string; owner?: string | null }>(from: T[], asked: string): T | null {
  const exact = from.find((p) => p.id === asked || fullName(p) === asked)
  if (exact) return exact
  const named = from.filter((p) => p.slug === asked)
  const loose = named.length ? named : from.filter((p) => p.name === asked)
  return loose.length === 1 ? loose[0]! : null
}
