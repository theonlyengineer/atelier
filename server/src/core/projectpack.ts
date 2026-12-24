/**
 * A project as a file.
 *
 * A zip with a tree a person can open and a manifest a program can check:
 *
 *   manifest.json            what this is, what is in it, and a hash of every file
 *   workflows/<name>.json    one workflow each, in the same shape workflow export uses
 *   assets/assets.json       the metadata of every asset, and the project's tag list
 *   assets/<kind>/…          the files themselves, named for what they are
 *   stats/runs.json          finished runs, without what was typed into them
 *   stats/step-health.json   how each step last matched, so health survives the trip
 *   stats/summary.json       the same, added up, for whoever just wants to read it
 *
 * What it never holds: the project's MCP token (the credential stays with the
 * install that issued it), the browser profile a workflow was recorded in (that
 * identity belongs to the machine), unfinished recordings, and text typed while
 * recording unless it was asked for — and then the manifest says so.
 *
 * Importing always makes a new project and never touches the one on screen, so
 * it cannot overwrite anything and nothing connected to this daemon is moved.
 * The database half happens in one transaction: the file is checked end to end
 * first, and a failure partway leaves no project behind.
 */
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { blobPath } from '../paths.ts'
import { open } from '../db/index.ts'
import * as repo from '../db/repo.ts'
import * as accounts from '../db/accounts.ts'
import { zip, type Entry } from '../http/extension.ts'
import { readZip, ZipError } from './zipread.ts'
import { kindOf, type AssetKind } from './assetquery.ts'
import {
  FORMAT as WORKFLOWS_FORMAT,
  FORMAT_VERSION as WORKFLOWS_VERSION,
  exportBundle,
  missingValues,
  parseBundle,
  toWorkflow,
  BundleError,
  type PortableWorkflow,
} from './portable.ts'
import type { Project } from '../db/repo.ts'

export const PACK_FORMAT = 'atelier.project'
export const PACK_VERSION = 1

/** A zip this builds sits in memory and has no zip64, so it has a ceiling. */
export const MAX_EXPORT_BYTES = 1024 ** 3
export const MAX_IMPORT_BYTES = 1024 ** 3
const MAX_ASSETS = 20_000
const MAX_RUNS = 50_000

export class PackError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PackError'
  }
}

export interface PackSections {
  workflows: boolean
  assets: boolean
  stats: boolean
}
export interface ExportOptions extends PackSections {
  /** Text typed while recording. Passwords and keys can be in it. */
  values: boolean
}

export interface Manifest {
  format: typeof PACK_FORMAT
  version: number
  atelierVersion: string
  exportedAt: string
  project: { name: string; slug: string; note: string | null }
  includes: PackSections
  includesRecordedValues: boolean
  counts: { workflows: number; assets: number; tags: number; runs: number }
  /** Everything but this file, so a damaged or edited file is noticed. */
  files: Array<{ path: string; bytes: number; sha256: string }>
  /** What was left out although it was asked for, and why. */
  notes: string[]
}

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex')
const json = (v: unknown) => Buffer.from(JSON.stringify(v, null, 2) + '\n', 'utf-8')
const slug = (s: string, fallback: string) =>
  s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || fallback

const FOLDER: Record<AssetKind, string> = {
  image: 'images', video: 'video', audio: 'audio', pdf: 'pdf', text: 'text', file: 'other',
}
const EXT: Record<string, string> = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif', 'image/svg+xml': 'svg',
  'audio/mpeg': 'mp3', 'audio/wav': 'wav', 'audio/ogg': 'ogg', 'video/mp4': 'mp4', 'video/webm': 'webm',
  'application/pdf': 'pdf', 'text/plain': 'txt', 'text/markdown': 'md', 'application/json': 'json', 'text/csv': 'csv',
}
const extOf = (mime: string) =>
  EXT[mime] ?? ((mime.split('/')[1] ?? 'bin').replace(/[^a-z0-9]/gi, '').slice(0, 5).toLowerCase() || 'bin')

/** The statuses a run can end in. A run still going means nothing on another machine. */
const FINISHED = ['done', 'failed', 'cancelled']

/* ------------------------------------------------------------------ what is there */

/** What a project could give, for the export page to show before anyone chooses. */
export function packCounts(projectId: string) {
  const db = open()
  const n = (sql: string) => Number((db.prepare(sql).get(projectId) as { n: number }).n)
  return {
    workflows: n(`SELECT COUNT(*) AS n FROM workflow WHERE project_id = ?`),
    assets: n(`SELECT COUNT(*) AS n FROM asset WHERE project_id = ?`),
    assetBytes: n(`SELECT COALESCE(SUM(bytes), 0) AS n FROM asset WHERE project_id = ?`),
    runs: n(`SELECT COUNT(*) AS n FROM job WHERE project_id = ? AND status IN ('done','failed','cancelled')`),
  }
}

/* ------------------------------------------------------------------------ export */

export function exportProject(
  projectId: string,
  opts: ExportOptions,
  meta: { version: string; now?: Date },
): { body: Buffer; filename: string; manifest: Manifest } {
  const project = repo.getProject(projectId)
  if (!project) throw new PackError('no such project')
  if (!opts.workflows && !opts.assets && !opts.stats) throw new PackError('choose something to export')

  const now = meta.now ?? new Date()
  const entries: Entry[] = []
  const files: Manifest['files'] = []
  const notes: string[] = []
  const add = (path: string, data: Buffer, mtime = now) => {
    entries.push({ name: path, data, mtime })
    files.push({ path, bytes: data.length, sha256: sha(data) })
  }

  const counts = { workflows: 0, assets: 0, tags: 0, runs: 0 }
  const workflows = repo.listWorkflows(undefined, projectId)

  if (opts.workflows) {
    const bundle = exportBundle(workflows, { includeValues: opts.values, now: now.toISOString() })
    const used = new Set<string>()
    for (const w of bundle.workflows) {
      let base = slug(w.name, 'workflow')
      let name = base
      for (let i = 2; used.has(name); i++) name = `${base}-${i}`
      used.add(name)
      add(`workflows/${name}.json`, json(w))
    }
    counts.workflows = bundle.workflows.length
  }

  if (opts.assets) {
    const all = repo.listAssets(MAX_ASSETS + 1, undefined, projectId)
    if (all.length > MAX_ASSETS) throw new PackError(`more than ${MAX_ASSETS} assets — export them in parts`)
    const total = all.reduce((n, a) => n + a.bytes, 0)
    if (total > MAX_EXPORT_BYTES) {
      throw new PackError(`the assets add up to ${Math.round(total / 1024 ** 2)} MB, more than one file can hold (${MAX_EXPORT_BYTES / 1024 ** 2} MB)`)
    }
    const listed: unknown[] = []
    let missing = 0
    for (const a of all) {
      const path = blobPath(a.sha256)
      if (!existsSync(path)) {
        missing++
        continue
      }
      const label = slug(a.description || a.prompt || a.workflowName || '', 'asset')
      const file = `assets/${FOLDER[kindOf(a.mime)]}/${label}-${a.id.slice(0, 8)}.${extOf(a.mime)}`
      add(file, readFileSync(path), new Date(a.createdAt))
      listed.push({
        id: a.id, file, sha256: a.sha256, mime: a.mime, bytes: a.bytes, width: a.width, height: a.height,
        run: a.jobId, workflow: a.workflowName, prompt: a.prompt, description: a.description,
        tags: a.tags, createdAt: a.createdAt,
      })
    }
    if (missing) notes.push(`${missing} asset${missing === 1 ? '' : 's'} had no file on disk and were left out`)
    const tags = repo.listTags(projectId).map((t) => t.name)
    add('assets/assets.json', json({ tags, assets: listed }))
    counts.assets = listed.length
    counts.tags = tags.length
  }

  if (opts.stats) {
    const rows = open()
      .prepare(
        `SELECT job.id, job.status, job.is_test, job.step_index, job.step_count, job.error,
                job.created_at, job.updated_at, workflow.name AS workflow
           FROM job JOIN workflow ON workflow.id = job.workflow_id
          WHERE job.project_id = ? AND job.status IN (${FINISHED.map(() => '?').join(',')})
          ORDER BY job.created_at
          LIMIT ?`,
      )
      .all(projectId, ...FINISHED, MAX_RUNS) as Array<Record<string, unknown>>
    // What was typed into a run is deliberately not here: it is the agent's
    // input, often a prompt or an address, and it is not a statistic.
    const runs = rows.map((r) => ({
      id: String(r.id), workflow: String(r.workflow), status: String(r.status), isTest: Number(r.is_test) === 1,
      stepIndex: Number(r.step_index), stepCount: Number(r.step_count),
      error: r.error ? String(r.error) : null, createdAt: String(r.created_at), updatedAt: String(r.updated_at),
    }))
    add('stats/runs.json', json(runs))
    const health = workflows.flatMap((w) =>
      repo.stepMatches(w.id).map((m) => ({ workflow: w.name, stepId: m.stepId, strategy: m.strategy, score: m.score, at: m.at })),
    )
    add('stats/step-health.json', json(health))
    add('stats/summary.json', json(summarise(runs)))
    counts.runs = runs.length
  }

  const manifest: Manifest = {
    format: PACK_FORMAT,
    version: PACK_VERSION,
    atelierVersion: meta.version,
    exportedAt: now.toISOString(),
    project: { name: project.name, slug: project.slug, note: project.note ?? null },
    includes: { workflows: opts.workflows, assets: opts.assets, stats: opts.stats },
    includesRecordedValues: opts.workflows && opts.values,
    counts,
    files,
    notes,
  }
  entries.unshift({ name: 'manifest.json', data: json(manifest), mtime: now })

  const body = zip(entries.map((e) => ({ ...e, name: e.name })))
  if (body.length > MAX_EXPORT_BYTES) throw new PackError('the export is larger than one file can hold')
  return { body, filename: `atelier-${project.slug}-${now.toISOString().slice(0, 10)}.zip`, manifest }
}

interface Run {
  id: string; workflow: string; status: string; isTest: boolean
  stepIndex: number; stepCount: number; error: string | null; createdAt: string; updatedAt: string
}

function summarise(runs: Run[]) {
  const by = new Map<string, { workflow: string; total: number; done: number; failed: number; lastAt: string }>()
  for (const r of runs) {
    const e = by.get(r.workflow) ?? { workflow: r.workflow, total: 0, done: 0, failed: 0, lastAt: r.updatedAt }
    e.total++
    if (r.status === 'done') e.done++
    else e.failed++
    if (r.updatedAt > e.lastAt) e.lastAt = r.updatedAt
    by.set(r.workflow, e)
  }
  return {
    runs: {
      total: runs.length,
      done: runs.filter((r) => r.status === 'done').length,
      failed: runs.filter((r) => r.status === 'failed').length,
      cancelled: runs.filter((r) => r.status === 'cancelled').length,
      testRuns: runs.filter((r) => r.isTest).length,
    },
    from: runs[0]?.createdAt ?? null,
    to: runs.length ? runs[runs.length - 1]!.updatedAt : null,
    byWorkflow: [...by.values()].sort((a, b) => b.total - a.total),
  }
}

/* ------------------------------------------------------------------------ import */

export interface Pack {
  manifest: Manifest
  workflows: PortableWorkflow[]
  assets: PackAsset[]
  tags: string[]
  runs: Run[]
  stepHealth: Array<{ workflow: string; stepId: string; strategy: string; score: number; at: string }>
  data: Map<string, Buffer>
}
interface PackAsset {
  id: string; file: string; sha256: string; mime: string; bytes: number
  width: number | null; height: number | null; run: string | null; workflow: string | null
  prompt: string | null; description: string | null; tags: string[]; createdAt: string
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown, where: string): string => {
  if (typeof v !== 'string') throw new PackError(`${where} must be text`)
  return v
}
const optStr = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null)
const optInt = (v: unknown): number | null => (Number.isInteger(v) ? (v as number) : null)
const isoDate = (v: unknown, where: string): string => {
  const s = str(v, where)
  if (Number.isNaN(new Date(s).getTime())) throw new PackError(`${where} is not a date`)
  return new Date(s).toISOString()
}

/** Read and check a file completely, without writing anything. */
export function parsePack(buf: Buffer): Pack {
  if (buf.length > MAX_IMPORT_BYTES) throw new PackError('that file is larger than this daemon will take')
  let data: Map<string, Buffer>
  try {
    data = readZip(buf)
  } catch (e) {
    if (e instanceof ZipError) throw new PackError(e.message)
    throw e
  }
  const raw = data.get('manifest.json')
  if (!raw) throw new PackError('there is no manifest.json — this is not an Atelier project file')
  let m: any
  try {
    m = JSON.parse(raw.toString('utf-8'))
  } catch {
    throw new PackError('manifest.json is not valid JSON')
  }
  if (!isObj(m) || m.format !== PACK_FORMAT) throw new PackError(`this is not an Atelier project file (expected format "${PACK_FORMAT}")`)
  if (typeof m.version !== 'number' || m.version > PACK_VERSION) {
    throw new PackError(`this file is version ${String(m.version)}; this Atelier understands up to ${PACK_VERSION} — upgrade it`)
  }
  if (!isObj(m.project) || typeof m.project.name !== 'string' || !m.project.name.trim()) throw new PackError('the manifest names no project')
  if (!Array.isArray(m.files) || !isObj(m.includes)) throw new PackError('the manifest is incomplete')

  // Every file is checked against what was written. An edited or truncated one
  // is refused here, before any of it is believed.
  for (const f of m.files as unknown[]) {
    if (!isObj(f) || typeof f.path !== 'string' || typeof f.sha256 !== 'string') throw new PackError('the manifest lists a file badly')
    const got = data.get(f.path)
    if (!got) throw new PackError(`${f.path} is listed but missing from the zip`)
    if (sha(got) !== f.sha256) throw new PackError(`${f.path} does not match the manifest — the file was changed or damaged`)
  }
  const listed = new Set((m.files as Array<{ path: string }>).map((f) => f.path))
  const manifest: Manifest = {
    format: PACK_FORMAT,
    version: m.version,
    atelierVersion: typeof m.atelierVersion === 'string' ? m.atelierVersion : '',
    exportedAt: typeof m.exportedAt === 'string' ? m.exportedAt : '',
    project: { name: m.project.name.trim(), slug: typeof m.project.slug === 'string' ? m.project.slug : '', note: optStr(m.project.note) },
    includes: { workflows: m.includes.workflows === true, assets: m.includes.assets === true, stats: m.includes.stats === true },
    includesRecordedValues: m.includesRecordedValues === true,
    counts: { workflows: 0, assets: 0, tags: 0, runs: 0 },
    files: m.files as Manifest['files'],
    notes: Array.isArray(m.notes) ? (m.notes as unknown[]).filter((n): n is string => typeof n === 'string') : [],
  }

  const fileJson = (path: string): unknown => {
    if (!listed.has(path)) throw new PackError(`${path} is not in the manifest`)
    try {
      return JSON.parse(data.get(path)!.toString('utf-8'))
    } catch {
      throw new PackError(`${path} is not valid JSON`)
    }
  }

  let workflows: PortableWorkflow[] = []
  if (manifest.includes.workflows) {
    const paths = [...listed].filter((p) => /^workflows\/[^/]+\.json$/.test(p)).sort()
    if (paths.length) {
      try {
        workflows = parseBundle({
          format: WORKFLOWS_FORMAT, version: WORKFLOWS_VERSION, exportedAt: manifest.exportedAt,
          includesRecordedValues: manifest.includesRecordedValues, workflows: paths.map(fileJson),
        })
      } catch (e) {
        if (e instanceof BundleError) throw new PackError(e.message)
        throw e
      }
    }
  }

  let assets: PackAsset[] = []
  let tags: string[] = []
  if (manifest.includes.assets) {
    const a = fileJson('assets/assets.json')
    if (!isObj(a) || !Array.isArray(a.assets) || !Array.isArray(a.tags)) throw new PackError('assets/assets.json is not shaped like an asset list')
    if (a.assets.length > MAX_ASSETS) throw new PackError('too many assets in the file')
    tags = (a.tags as unknown[]).filter((t): t is string => typeof t === 'string')
    assets = (a.assets as unknown[]).map((x, i) => {
      const at = `asset ${i + 1}`
      if (!isObj(x)) throw new PackError(`${at} is not an object`)
      const file = str(x.file, `${at}: file`)
      const blob = data.get(file)
      if (!blob) throw new PackError(`${at}: ${file} is not in the zip`)
      const sum = str(x.sha256, `${at}: sha256`)
      if (sha(blob) !== sum) throw new PackError(`${at}: ${file} does not match its hash`)
      return {
        id: str(x.id, `${at}: id`), file, sha256: sum, mime: str(x.mime, `${at}: mime`).slice(0, 120), bytes: blob.length,
        width: optInt(x.width), height: optInt(x.height), run: optStr(x.run), workflow: optStr(x.workflow),
        prompt: optStr(x.prompt), description: optStr(x.description),
        tags: Array.isArray(x.tags) ? (x.tags as unknown[]).filter((t): t is string => typeof t === 'string') : [],
        createdAt: isoDate(x.createdAt, `${at}: createdAt`),
      }
    })
  }

  let runs: Run[] = []
  let stepHealth: Pack['stepHealth'] = []
  if (manifest.includes.stats) {
    const r = fileJson('stats/runs.json')
    if (!Array.isArray(r)) throw new PackError('stats/runs.json is not a list')
    if (r.length > MAX_RUNS) throw new PackError('too many runs in the file')
    runs = r.map((x, i) => {
      const at = `run ${i + 1}`
      if (!isObj(x)) throw new PackError(`${at} is not an object`)
      const status = str(x.status, `${at}: status`)
      if (!FINISHED.includes(status)) throw new PackError(`${at}: status must be one of ${FINISHED.join(', ')}`)
      return {
        id: str(x.id, `${at}: id`), workflow: str(x.workflow, `${at}: workflow`), status, isTest: x.isTest === true,
        stepIndex: optInt(x.stepIndex) ?? 0, stepCount: optInt(x.stepCount) ?? 0,
        error: optStr(x.error), createdAt: isoDate(x.createdAt, `${at}: createdAt`), updatedAt: isoDate(x.updatedAt, `${at}: updatedAt`),
      }
    })
    if (listed.has('stats/step-health.json')) {
      const h = fileJson('stats/step-health.json')
      if (Array.isArray(h)) {
        stepHealth = h.filter(isObj).map((x) => ({
          workflow: String(x.workflow ?? ''), stepId: String(x.stepId ?? ''), strategy: String(x.strategy ?? ''),
          score: Number.isFinite(x.score) ? Number(x.score) : 0, at: typeof x.at === 'string' ? x.at : new Date().toISOString(),
        }))
      }
    }
  }

  manifest.counts = { workflows: workflows.length, assets: assets.length, tags: tags.length, runs: runs.length }
  return { manifest, workflows, assets, tags, runs, stepHealth, data }
}

/** What a file holds, for the import page to show before anything is written. */
export function inspectPack(buf: Buffer, owner?: string) {
  const p = parsePack(buf)
  return {
    project: p.manifest.project,
    exportedAt: p.manifest.exportedAt,
    atelierVersion: p.manifest.atelierVersion,
    includes: p.manifest.includes,
    includesRecordedValues: p.manifest.includesRecordedValues,
    counts: p.manifest.counts,
    assetBytes: p.assets.reduce((n, a) => n + a.bytes, 0),
    notes: p.manifest.notes,
    suggestedName: freeName(p.manifest.project.name, owner),
  }
}

/** The name a new project can have: the file's own if free, else "(imported)". */
function freeName(name: string, owner?: string): string {
  const taken = new Set(repo.listProjects().filter((p) => p.ownerId === (owner ?? null)).map((p) => p.slug))
  const free = (n: string) => !taken.has(repo.slugify(n))
  if (free(name)) return name
  let candidate = `${name} (imported)`
  for (let i = 2; !free(candidate); i++) candidate = `${name} (imported ${i})`
  return candidate
}

export interface ImportResult {
  project: Project
  imported: { workflows: number; assets: number; tags: number; runs: number }
  /** Workflows that arrive without the text typed while recording. */
  needValues: Array<{ workflow: string; steps: string[] }>
  notes: string[]
}

export function importPack(
  buf: Buffer,
  want: PackSections & { name?: string | undefined; owner?: string | undefined },
): ImportResult {
  const pack = parsePack(buf)
  const use = {
    workflows: want.workflows && pack.manifest.includes.workflows,
    assets: want.assets && pack.manifest.includes.assets,
    // A run is a run *of a workflow*; with no workflows to attach to it is a number
    // with nowhere to go.
    stats: want.stats && pack.manifest.includes.stats && want.workflows && pack.manifest.includes.workflows,
  }
  if (!use.workflows && !use.assets && !use.stats) {
    throw new PackError(
      want.stats && !want.workflows && !want.assets
        ? 'run history belongs to workflows — choose workflows as well'
        : 'nothing selected to import',
    )
  }
  const notes: string[] = []
  if (want.stats && !use.stats && pack.manifest.includes.stats) notes.push('Run history was left out: it attaches to workflows, and none were imported')

  // Blobs first and outside the transaction. They are named by their own hash,
  // so one written for an import that then fails is harmless and is found again
  // by the next attempt.
  if (use.assets) {
    for (const a of pack.assets) {
      const path = blobPath(a.sha256)
      if (!existsSync(path)) {
        mkdirSync(dirname(path), { recursive: true })
        writeFileSync(path, pack.data.get(a.file)!)
      }
    }
  }

  const db = open()
  db.exec('BEGIN IMMEDIATE')
  try {
    const wantName = (want.name ?? '').trim() || pack.manifest.project.name
    const project = repo.createProject(freeName(wantName, want.owner), pack.manifest.project.note ?? undefined, want.owner ?? null)
    // Whoever brought it in is its admin, in the same transaction that made it.
    if (want.owner) accounts.grant(want.owner, project.id, 'admin')
    const out: ImportResult = { project, imported: { workflows: 0, assets: 0, tags: 0, runs: 0 }, needValues: [], notes }

    const workflowIds = new Map<string, string>()
    if (use.workflows) {
      for (const p of pack.workflows) {
        const saved = repo.saveWorkflow({ ...toWorkflow(p), projectId: project.id })
        workflowIds.set(p.name, saved.id)
        const missing = missingValues(p)
        if (missing.length) out.needValues.push({ workflow: saved.name, steps: missing })
      }
      out.imported.workflows = workflowIds.size
    }

    const jobIds = new Map<string, string>()
    if (use.stats) {
      const insert = db.prepare(
        `INSERT INTO job (id, project_id, workflow_id, inputs, status, step_index, step_count, blocked_reason, error, is_test, created_at, updated_at)
         VALUES (?, ?, ?, '{}', ?, ?, ?, NULL, ?, ?, ?, ?)`,
      )
      let skipped = 0
      for (const r of pack.runs) {
        const wf = workflowIds.get(r.workflow)
        if (!wf) { skipped++; continue }
        const id = randomUUID()
        insert.run(id, project.id, wf, r.status, r.stepIndex, r.stepCount, r.error, r.isTest ? 1 : 0, r.createdAt, r.updatedAt)
        jobIds.set(r.id, id)
      }
      out.imported.runs = jobIds.size
      if (skipped) notes.push(`${skipped} run${skipped === 1 ? '' : 's'} belonged to workflows that are not in the file`)
      // Step health only for steps that exist, or it would describe nothing.
      const stepsOf = new Map(pack.workflows.map((p) => [p.name, new Set(p.steps.map((s) => s.id))]))
      for (const h of pack.stepHealth) {
        const wf = workflowIds.get(h.workflow)
        if (wf && stepsOf.get(h.workflow)?.has(h.stepId) && h.strategy) {
          db.prepare(`INSERT OR REPLACE INTO step_health (workflow_id, step_id, strategy, score, at) VALUES (?, ?, ?, ?, ?)`)
            .run(wf, h.stepId, h.strategy, Math.round(h.score), h.at)
        }
      }
    }

    if (use.assets) {
      // The whole list first, so a tag nothing wears still comes across.
      out.imported.tags = repo.getOrCreateTags(pack.tags, project.id).length
      for (const a of pack.assets) {
        repo.createAsset(
          {
            sha256: a.sha256, mime: a.mime, bytes: a.bytes, width: a.width, height: a.height,
            jobId: a.run ? (jobIds.get(a.run) ?? null) : null,
            workflowName: a.workflow, prompt: a.prompt, description: a.description,
            tags: repo.getOrCreateTags(a.tags, project.id),
          },
          { projectId: project.id, createdAt: a.createdAt },
        )
      }
      out.imported.assets = pack.assets.length
    }

    db.exec('COMMIT')
    return out
  } catch (e) {
    try { db.exec('ROLLBACK') } catch { /* nothing was open */ }
    throw e
  }
}
