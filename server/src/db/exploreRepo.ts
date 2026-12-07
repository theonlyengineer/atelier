/**
 * The record of what an agent has open in a browser.
 *
 * The browser holds the tabs; this holds what the agent needs to find them
 * again — a name it chose, the group, the last address, and a note to itself.
 * A tab id is only good while the tab lives, so the name is the key and the id
 * is a detail that is updated as the browser reports it.
 */
import { randomUUID } from 'node:crypto'
import { open, nowIso } from './index.ts'

export interface ExploreTab {
  id: string
  projectId: string
  handle: string
  profileId: string
  tabId: number | null
  groupName: string | null
  url: string
  title: string
  status: 'open' | 'closed'
  note: string | null
  createdAt: string
  updatedAt: string
}

export interface ExploreGroup {
  id: string
  projectId: string
  name: string
  color: string
  collapsed: boolean
  profileId: string | null
  groupId: number | null
  createdAt: string
}

const toTab = (r: Record<string, unknown>): ExploreTab => ({
  id: String(r.id),
  projectId: String(r.project_id),
  handle: String(r.handle),
  profileId: String(r.profile_id),
  tabId: r.tab_id == null ? null : Number(r.tab_id),
  groupName: r.group_name ? String(r.group_name) : null,
  url: String(r.url ?? ''),
  title: String(r.title ?? ''),
  status: r.status === 'closed' ? 'closed' : 'open',
  note: r.note ? String(r.note) : null,
  createdAt: String(r.created_at),
  updatedAt: String(r.updated_at),
})

const toGroup = (r: Record<string, unknown>): ExploreGroup => ({
  id: String(r.id),
  projectId: String(r.project_id),
  name: String(r.name),
  color: String(r.color),
  collapsed: Number(r.collapsed) === 1,
  profileId: r.profile_id ? String(r.profile_id) : null,
  groupId: r.group_id == null ? null : Number(r.group_id),
  createdAt: String(r.created_at),
})

export function listTabs(projectId: string, includeClosed = true): ExploreTab[] {
  const rows = open()
    .prepare(`SELECT * FROM explore_tab WHERE project_id = ? ${includeClosed ? '' : `AND status = 'open'`} ORDER BY created_at`)
    .all(projectId) as Array<Record<string, unknown>>
  return rows.map(toTab)
}

export function getTab(projectId: string, handle: string): ExploreTab | null {
  const r = open().prepare(`SELECT * FROM explore_tab WHERE project_id = ? AND handle = ?`).get(projectId, handle)
  return r ? toTab(r as Record<string, unknown>) : null
}

export function saveTab(t: Partial<ExploreTab> & { projectId: string; handle: string; profileId: string }): ExploreTab {
  const db = open()
  const at = nowIso()
  const had = getTab(t.projectId, t.handle)
  if (!had) {
    db.prepare(
      `INSERT INTO explore_tab (id, project_id, handle, profile_id, tab_id, group_name, url, title, status, note, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(randomUUID(), t.projectId, t.handle, t.profileId, t.tabId ?? null, t.groupName ?? null, t.url ?? '', t.title ?? '',
      t.status ?? 'open', t.note ?? null, at, at)
  } else {
    db.prepare(
      `UPDATE explore_tab SET profile_id = ?, tab_id = ?, group_name = ?, url = ?, title = ?, status = ?, note = ?, updated_at = ?
        WHERE id = ?`,
    ).run(
      t.profileId, 'tabId' in t ? (t.tabId ?? null) : had.tabId, 'groupName' in t ? (t.groupName ?? null) : had.groupName,
      t.url ?? had.url, t.title ?? had.title, t.status ?? had.status, 'note' in t ? (t.note ?? null) : had.note, at, had.id,
    )
  }
  return getTab(t.projectId, t.handle)!
}

/** The record for a browser's tab, whichever project it belongs to. */
export function tabByBrowserId(profileId: string, tabId: number): ExploreTab | null {
  const r = open()
    .prepare(`SELECT * FROM explore_tab WHERE profile_id = ? AND tab_id = ? AND status = 'open'`)
    .get(profileId, tabId)
  return r ? toTab(r as Record<string, unknown>) : null
}

export function openTabCount(projectId: string): number {
  return Number((open().prepare(`SELECT COUNT(*) AS n FROM explore_tab WHERE project_id = ? AND status = 'open'`).get(projectId) as { n: number }).n)
}

export function listGroups(projectId: string): ExploreGroup[] {
  return (open().prepare(`SELECT * FROM explore_group WHERE project_id = ? ORDER BY created_at`).all(projectId) as Array<Record<string, unknown>>).map(toGroup)
}

export function getGroup(projectId: string, name: string): ExploreGroup | null {
  const r = open().prepare(`SELECT * FROM explore_group WHERE project_id = ? AND name = ? COLLATE NOCASE`).get(projectId, name)
  return r ? toGroup(r as Record<string, unknown>) : null
}

export function saveGroup(g: Partial<ExploreGroup> & { projectId: string; name: string }): ExploreGroup {
  const db = open()
  const had = getGroup(g.projectId, g.name)
  if (!had) {
    db.prepare(
      `INSERT INTO explore_group (id, project_id, name, color, collapsed, profile_id, group_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(randomUUID(), g.projectId, g.name, g.color ?? 'blue', g.collapsed ? 1 : 0, g.profileId ?? null, g.groupId ?? null, nowIso())
  } else {
    db.prepare(`UPDATE explore_group SET name = ?, color = ?, collapsed = ?, profile_id = ?, group_id = ? WHERE id = ?`).run(
      g.name, g.color ?? had.color, (g.collapsed ?? had.collapsed) ? 1 : 0,
      'profileId' in g ? (g.profileId ?? null) : had.profileId, 'groupId' in g ? (g.groupId ?? null) : had.groupId, had.id,
    )
  }
  return getGroup(g.projectId, g.name)!
}

export function renameGroup(projectId: string, from: string, to: string): void {
  const db = open()
  db.prepare(`UPDATE explore_group SET name = ? WHERE project_id = ? AND name = ? COLLATE NOCASE`).run(to, projectId, from)
  db.prepare(`UPDATE explore_tab SET group_name = ? WHERE project_id = ? AND group_name = ? COLLATE NOCASE`).run(to, projectId, from)
}
