/**
 * Which assets, and in what groups.
 *
 * The same rules the dashboard's Assets page applies in the browser, written
 * once here for an agent that asks over MCP. A person and an agent looking at
 * "the images from last week, grouped by tag" must be looking at the same list,
 * so test/assets-view.test.ts holds the two to the same answers.
 */
import type { Asset } from '../types.ts'

export type AssetKind = 'image' | 'video' | 'audio' | 'pdf' | 'text' | 'file'
export type DateWindow = 'today' | 'week' | 'month' | 'older'
export type GroupBy = 'none' | 'type' | 'workflow' | 'date' | 'tag'

export const KINDS: AssetKind[] = ['image', 'video', 'audio', 'pdf', 'text', 'file']
export const KIND_LABEL: Record<AssetKind, string> = {
  image: 'Images', video: 'Video', audio: 'Audio', pdf: 'PDFs', text: 'Text', file: 'Other',
}

export interface AssetQuery {
  types?: string[]
  /** Workflow names. An empty string means "made by no workflow". */
  workflows?: string[]
  date?: DateWindow
  /** Only assets made at or after / before this instant (ISO). */
  after?: string
  before?: string
  /** Every one of these. */
  tags?: string[]
  untagged?: boolean
  group?: GroupBy
  limit?: number
}

export interface AssetGroup {
  label: string
  assets: Asset[]
}

export function kindOf(mime: string): AssetKind {
  const m = String(mime || '')
  if (m.startsWith('image/')) return 'image'
  if (m.startsWith('audio/')) return 'audio'
  if (m.startsWith('video/')) return 'video'
  if (m === 'application/pdf') return 'pdf'
  if (m.startsWith('text/') || m === 'application/json') return 'text'
  return 'file'
}

const DAY = 86_400_000
const dayStart = (t: number) => {
  const d = new Date(t)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}
const hasTag = (a: Asset, name: string) => a.tags.some((t) => t.toLowerCase() === name.toLowerCase())

function inWindow(t: number, w: DateWindow, now: number): boolean {
  const today = dayStart(now)
  if (w === 'today') return t >= today
  if (w === 'week') return t >= today - 6 * DAY
  if (w === 'month') return t >= today - 29 * DAY
  return t < today - 29 * DAY
}

export function matches(a: Asset, q: AssetQuery, now = Date.now()): boolean {
  const t = new Date(a.createdAt).getTime()
  if (q.types?.length && !q.types.includes(kindOf(a.mime))) return false
  if (q.workflows?.length && !q.workflows.includes(a.workflowName ?? '')) return false
  if (q.date && !inWindow(t, q.date, now)) return false
  if (q.after && t < new Date(q.after).getTime()) return false
  if (q.before && t >= new Date(q.before).getTime()) return false
  if (q.untagged) return a.tags.length === 0
  if (q.tags?.length && !q.tags.every((tag) => hasTag(a, tag))) return false
  return true
}

function dateLabel(a: Asset, now: number): string {
  const t = new Date(a.createdAt).getTime()
  const today = dayStart(now)
  if (t >= today) return 'Today'
  if (t >= today - DAY) return 'Yesterday'
  if (t >= today - 6 * DAY) return 'Last 7 days'
  if (t >= today - 29 * DAY) return 'Last 30 days'
  return new Date(t).toLocaleString('en', { month: 'long', year: 'numeric' })
}

/** Newest first inside a group; groups ordered by what is looked for first,
 *  with "none of the above" always last. */
export function groupAssets(list: Asset[], by: GroupBy = 'none', now = Date.now()): AssetGroup[] {
  if (by === 'none') return [{ label: '', assets: list }]
  const map = new Map<string, { key: string; label: string; assets: Asset[] }>()
  const put = (key: string, label: string, a: Asset) => {
    if (!map.has(key)) map.set(key, { key, label, assets: [] })
    map.get(key)!.assets.push(a)
  }
  for (const a of list) {
    if (by === 'type') { const k = kindOf(a.mime); put(k, KIND_LABEL[k], a) }
    else if (by === 'workflow') put(a.workflowName ?? '', a.workflowName ?? 'No workflow', a)
    else if (by === 'date') { const l = dateLabel(a, now); put(l, l, a) }
    else if (a.tags.length) for (const t of a.tags) put(t.toLowerCase(), t, a)
    else put('', 'Untagged', a)
  }
  const groups = [...map.values()]
  if (by === 'type') groups.sort((x, y) => KINDS.indexOf(x.key as AssetKind) - KINDS.indexOf(y.key as AssetKind))
  else if (by !== 'date') {
    groups.sort(
      (x, y) =>
        Number(x.key === '') - Number(y.key === '') ||
        y.assets.length - x.assets.length ||
        x.label.localeCompare(y.label),
    )
  }
  return groups.map(({ label, assets }) => ({ label, assets }))
}

export function queryAssets(all: Asset[], q: AssetQuery = {}, now = Date.now()) {
  const matched = all.filter((a) => matches(a, q, now))
  const shown = q.limit ? matched.slice(0, q.limit) : matched
  return {
    total: all.length,
    matched: matched.length,
    groups: groupAssets(shown, q.group ?? 'none', now),
    assets: shown,
  }
}
