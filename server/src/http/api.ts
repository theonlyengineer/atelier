/**
 * The daemon's control API. Consumed only by the MCP process, over loopback.
 *
 * This is deliberately HTTP rather than a unix socket: same port as the
 * extension's WebSocket, one thing to discover, and it works identically on
 * every OS.
 */
import type { Runner } from '../core/runner.ts'
import type { Hub } from '../ws/hub.ts'
import * as repo from '../db/repo.ts'
import * as accounts from '../db/accounts.ts'
import * as assets from '../core/assets.ts'
import { queryAssets } from '../core/assetquery.ts'
import { assessWorkflow } from '../core/health.ts'
import { proposeWorkflow, sampleInputs } from '../core/propose.ts'
import { BundleError, exportBundle, missingValues, parseBundle, toWorkflow } from '../core/portable.ts'
import { runExplore, ExploreError } from '../core/explore.ts'
import type { Workflow, WorkflowStatus } from '../types.ts'
import { visibleBrowsers, type Caller } from './accounts.ts'
import { askRoutes } from './asks.ts'
import { ticketRoutes } from './tickets.ts'
import { notificationRoutes } from './notifications.ts'
import { appRoutes } from './apps.ts'
import { isTeam } from '../core/auth.ts'

export interface ApiDeps {
  hub: Hub
  runner: Runner
  version: string
  /** The dashboard/panel snapshot. Injected because the daemon owns uptime and
   *  the log tail, which do not belong in the repo layer. */
  overview: (caller?: Caller) => unknown
  /** Something changed that people are looking at: tell every open page, popup and browser. */
  announce?: () => void
}

type Handler = (body: any, deps: ApiDeps, caller?: Caller) => unknown

/**
 * Verbs that only read. Everything else changes something, and the dashboard
 * and popup have to be told.
 *
 * Framed this way round on purpose: a new route that mutates and forgets to
 * announce it is a control that silently does nothing, which is precisely what
 * happened — Delete and Activate both worked and neither refreshed, so the
 * dashboard sat on stale data until the 25-second heartbeat came round.
 * Read-only is the exception you have to opt into.
 */
const READ_ONLY = new Set(['list', 'get', 'read', 'status', 'health', 'export', 'me', 'inviteInfo', 'linkInfo', 'forgot', 'wait', 'config'])

export function mutates(path: string): boolean {
  const verb = path.split('.').pop() ?? ''
  return !READ_ONLY.has(verb)
}

const missing = (name: string) => {
  throw new Error(`${name} is required`)
}

export const routes: Record<string, Handler> = {
  ...askRoutes,
  ...ticketRoutes,
  ...notificationRoutes,
  ...appRoutes,

  /* ------------------------------------------------------------ projects */

  '/api/projects.list': () => ({
    projects: repo.listProjects().map((p) => ({ ...p, contents: repo.projectContents(p.id) })),
    active: repo.activeProject(),
  }),

  '/api/projects.create': (b) => ({ project: repo.createProject(b?.name ?? missing('name'), b?.note) }),

  /** Issue a new token for a project, invalidating every config file that
   *  carries the old one. The only way to revoke access, so it is a button
   *  somebody presses rather than anything automatic. */
  '/api/projects.rotateToken': (b) => ({
    project: repo.rotateProjectToken(b?.id ?? missing('id')),
  }),

  '/api/projects.rename': (b) => ({
    project: repo.renameProject(b?.id ?? missing('id'), b?.name ?? missing('name')),
  }),

  '/api/projects.setNote': (b) => ({
    project: repo.setProjectNote(b?.id ?? missing('id'), String(b?.note ?? '')),
  }),

  /** How long finished tickets stay on the board: { id, days }, where 0 is until somebody turns it on. */
  '/api/projects.setArchive': (b) => ({ project: repo.setArchiveDays(b?.id ?? missing('id'), b?.days) }),

  /** The switch. Everything the dashboard and the extension show follows this. */
  '/api/projects.activate': (b) => ({ project: repo.setActiveProject(b?.id ?? missing('id')) }),

  '/api/projects.delete': (b) => {
    const id = b?.id ?? missing('id')
    if (!repo.deleteProject(id)) throw new Error(`no project ${id}`)
    return { deleted: id }
  },

  '/api/health': (_b, d, caller) => ({
    ok: true,
    version: d.version,
    browsers: (caller ? visibleBrowsers(d.hub.connected(), caller) : d.hub.connected()).map((c) => ({ profileId: c.profileId, label: c.label })),
  }),

  /** Everything a client needs to render: status, jobs, workflows, assets.
   *  The dashboard streams this over SSE; the popup polls it. */
  '/api/overview': (_b, d, caller) => d.overview(caller),

  '/api/jobs.resume': (b, d) => ({ job: d.runner.resume(b?.id ?? missing('id')) }),

  '/api/workflows.list': (b) => {
    const all = repo.listWorkflows(b?.status)
    return {
      workflows: all.map((w) => {
        const health = assessWorkflow(w, repo.stepMatches(w.id))
        return {
          name: w.name,
          description: w.description,
          status: w.status,
          produces: w.produces,
          inputs: w.inputs,
          origins: w.origins,
          steps: w.steps.length,
          health: { state: health.state, summary: health.summary, degraded: health.degraded.length },
        }
      }),
    }
  },

  '/api/workflows.get': (b) => {
    const w = repo.getWorkflowByName(b?.name ?? missing('name'))
    if (!w) throw new Error(`no workflow named ${b.name}`)
    return { workflow: w, health: assessWorkflow(w, repo.stepMatches(w.id)) }
  },

  /** Full health detail, step by step. Separate from workflows.get because the
   *  common question is "is anything rotting", not "show me every step". */
  '/api/workflows.health': (b) => {
    if (b?.name) {
      const w = repo.getWorkflowByName(b.name)
      if (!w) throw new Error(`no workflow named ${b.name}`)
      return { workflows: [{ name: w.name, ...assessWorkflow(w, repo.stepMatches(w.id)) }] }
    }
    return {
      workflows: repo.listWorkflows().map((w) => ({
        name: w.name,
        ...assessWorkflow(w, repo.stepMatches(w.id)),
      })),
    }
  },

  /** Activate a proposed workflow. This is the human confirmation that a
   *  recording is allowed to run — nothing else flips a workflow to active. */
  '/api/workflows.activate': (b) => {
    const name = b?.name ?? missing('name')
    const w = repo.getWorkflowByName(name)
    if (!w) throw new Error(`no workflow named ${name}`)
    return { workflow: repo.setWorkflowStatus(w.id, 'active') }
  },

  /** Say what a workflow is for. The one thing about it that cannot be derived
   *  from the recording, and the only thing that tells an agent when to reach
   *  for it rather than what it will do once it has. */
  '/api/workflows.setDescription': (b) => {
    const name = b?.name ?? missing('name')
    const w = repo.getWorkflowByName(name)
    if (!w) throw new Error(`no workflow named ${name}`)
    return { workflow: repo.setWorkflowDescription(w.id, b?.description ?? null) }
  },

  /**
   * Turn a workflow off without deleting it.
   *
   * A disabled workflow is invisible to the agent and to the popup and refuses
   * to run, but keeps its steps, its history and its health. It is the honest
   * middle between "this is fine" and "this is gone" — a site changed, the
   * workflow is broken for now, and nobody wants to re-record it from scratch
   * to find that out.
   */
  '/api/workflows.setStatus': (b) => {
    const name = b?.name ?? missing('name')
    const status = (b?.status ?? missing('status')) as WorkflowStatus
    if (!['draft', 'active', 'disabled'].includes(status)) {
      throw new Error(`"${status}" is not a workflow status`)
    }
    const w = repo.getWorkflowByName(name)
    if (!w) throw new Error(`no workflow named ${name}`)
    return { workflow: repo.setWorkflowStatus(w.id, status) }
  },

  /**
   * Change one step's value: static or dynamic, and what a test run types.
   *
   * The only edit a recorded workflow accepts. The action a step performs is
   * what the person demonstrated and is not re-openable — a workflow whose
   * steps can be rewritten into something nobody ever performed is a workflow
   * nobody checked.
   */
  '/api/workflows.setStepValue': (b) => {
    const name = b?.name ?? missing('name')
    const stepId = b?.stepId ?? missing('stepId')
    const w = repo.getWorkflowByName(name)
    if (!w) throw new Error(`no workflow named ${name}`)
    return {
      workflow: repo.setStepValue(w.id, stepId, {
        ...(b?.valueMode ? { valueMode: b.valueMode } : {}),
        ...(typeof b?.sampleValue === 'string' ? { sampleValue: b.sampleValue } : {}),
        ...(b?.inputName ? { inputName: b.inputName } : {}),
      }),
    }
  },

  /** How long a workflow settles between steps. Clamped to a second, which is
   *  the floor as well as the default. */
  '/api/workflows.setStepDelay': (b) => {
    const name = b?.name ?? missing('name')
    const w = repo.getWorkflowByName(name)
    if (!w) throw new Error(`no workflow named ${name}`)
    return { workflow: repo.setStepDelay(w.id, b?.stepDelayMs) }
  },

  /**
   * Take one step out of a saved workflow.
   *
   * Not offered while recording — there, each step was performed against the
   * page the last one left, so the list has to keep describing what happened.
   * A saved workflow is an artifact being maintained, and re-recording twenty
   * steps to drop one stray click is the cost this avoids.
   */
  '/api/workflows.removeStep': (b) => {
    const name = b?.name ?? missing('name')
    const stepId = b?.stepId ?? missing('stepId')
    const w = repo.getWorkflowByName(name)
    if (!w) throw new Error(`no workflow named ${name}`)
    return { workflow: repo.removeStep(w.id, stepId) }
  },

  /** Edit one step in place. The repair path for a workflow whose page moved:
   *  the other nineteen steps were reviewed once and are still fine. */
  '/api/workflows.replaceStep': (b) => {
    const name = b?.name ?? missing('name')
    const stepId = b?.stepId ?? missing('stepId')
    const w = repo.getWorkflowByName(name)
    if (!w) throw new Error(`no workflow named ${name}`)
    return { workflow: repo.replaceStep(w.id, stepId, b?.step ?? {}) }
  },

  /** Re-propose from the original recording. Useful when the proposal rules
   *  improved after a workflow was made. */
  '/api/drafts.repropose': (b) => {
    const d = repo.getDraft(b?.id ?? missing('id'))
    if (!d) throw new Error(`no draft ${b.id}`)
    const proposed = proposeWorkflow({ name: d.name, origins: d.origins, raw: d.raw })
    const existing = repo.getWorkflowByName(proposed.name)
    return {
      workflow: repo.saveWorkflow({
        ...proposed,
        ...(existing ? { id: existing.id } : {}),
        profileId: d.profileId,
      }),
    }
  },

  '/api/workflows.save': (b) => {
    const w = b?.workflow as Workflow | undefined
    if (!w?.name) missing('workflow.name')
    if (!Array.isArray(w!.origins) || w!.origins.length === 0) {
      // Not a nicety: without an origin allowlist a workflow can act on whatever
      // tab happens to be focused.
      throw new Error('workflow.origins must list at least one origin')
    }
    const existing = repo.getWorkflowByName(w!.name)
    const saved = repo.saveWorkflow({ ...w!, ...(existing ? { id: existing.id } : {}) })
    return { workflow: saved }
  },

  /**
   * Make a file of workflows that another install can take in.
   *
   * `includeValues` is the one switch that puts the text typed while recording
   * into the file, and it is a human's to throw: the dashboard offers it, and
   * the MCP tool does not pass it, so an agent can never be handed the static
   * values it is deliberately not shown.
   */
  '/api/workflows.export': (b) => {
    const all = repo.listWorkflows()
    const wanted: string[] | null = Array.isArray(b?.names) && b.names.length ? b.names : null
    const chosen = wanted
      ? wanted.map((name) => {
          const w = all.find((x) => x.name === name)
          if (!w) throw new Error(`no workflow named ${name}`)
          return w
        })
      : all
    if (chosen.length === 0) throw new Error('this project has no workflows to export')
    return {
      bundle: exportBundle(chosen, { includeValues: b?.includeValues === true, now: new Date().toISOString() }),
    }
  },

  /**
   * Take workflows in from a file made by `workflows.export`.
   *
   * The whole file is checked before anything is saved, every workflow lands as
   * a draft, and an existing workflow is never overwritten: a name already in
   * use is skipped, or — with `onConflict: 'rename'` — the newcomer is saved
   * under a free name beside it. Replacing a workflow somebody relies on is a
   * decision, and a file is not the place to make it.
   */
  '/api/workflows.import': (b) => {
    let bundle = b?.bundle ?? missing('bundle')
    if (typeof bundle === 'string') {
      try {
        bundle = JSON.parse(bundle)
      } catch {
        throw new Error('the bundle is not valid JSON')
      }
    }
    const onConflict: 'skip' | 'rename' = b?.onConflict === 'rename' ? 'rename' : 'skip'
    let incoming
    try {
      incoming = parseBundle(bundle)
    } catch (e) {
      if (e instanceof BundleError) throw new Error(`nothing was imported — ${e.message}`)
      throw e
    }

    const taken = new Set(repo.listWorkflows().map((w) => w.name))
    const imported: Array<{ name: string; savedAs: string }> = []
    const skipped: string[] = []
    const needValues: Array<{ workflow: string; steps: string[] }> = []
    for (const p of incoming) {
      let name = p.name
      if (taken.has(name)) {
        if (onConflict === 'skip') {
          skipped.push(name)
          continue
        }
        let n = 1
        name = `${p.name} (imported)`
        while (taken.has(name)) name = `${p.name} (imported ${++n})`
      }
      taken.add(name)
      const saved = repo.saveWorkflow({ ...toWorkflow(p), name, projectId: '' })
      imported.push({ name: p.name, savedAs: saved.name })
      const missingSteps = missingValues(p)
      if (missingSteps.length) needValues.push({ workflow: saved.name, steps: missingSteps })
    }
    return { imported, skipped, needValues }
  },

  '/api/workflows.delete': (b) => {
    const name = b?.name ?? missing('name')
    const w = repo.getWorkflowByName(name)
    if (!w) throw new Error(`no workflow named ${name}`)
    repo.deleteWorkflow(w.id)
    return { deleted: name }
  },

  '/api/drafts.delete': (b) => {
    const id = b?.id ?? missing('id')
    if (!repo.deleteDraft(id)) throw new Error(`no draft ${id}`)
    return { deleted: id }
  },

  '/api/workflows.run': (b, d) => {
    const name = b?.name ?? missing('name')
    const w = repo.getWorkflowByName(name)
    if (!w) throw new Error(`no workflow named ${name}`)
    if (w.status !== 'active') {
      throw new Error(`workflow "${name}" is ${w.status}; only active workflows can run`)
    }
    const inputs: Record<string, string> = b?.inputs ?? {}
    for (const spec of w.inputs) {
      if (spec.required && !inputs[spec.name]) throw new Error(`input "${spec.name}" is required`)
    }
    return { job: d.runner.start(w, inputs) }
  },

  /**
   * Run a workflow with the values it was recorded with.
   *
   * The point of keeping a sample value on a dynamic step: checking that a
   * workflow still works should not require inventing a plausible-looking
   * prompt, and a test that types something the person never typed is testing a
   * different workflow. Allowed on a draft as well as an active one — trying it
   * before allowing it to run is the whole reason to try it.
   */
  '/api/workflows.test': (b, d) => {
    const name = b?.name ?? missing('name')
    const w = repo.getWorkflowByName(name)
    if (!w) throw new Error(`no workflow named ${name}`)
    if (w.status === 'disabled') throw new Error(`workflow "${name}" is disabled — enable it first`)
    return { job: d.runner.start(w, sampleInputs(w), true) }
  },

  '/api/jobs.status': (b) => {
    const job = repo.getJob(b?.id ?? missing('id'))
    if (!job) throw new Error(`no job ${b.id}`)
    return { job, events: repo.jobEvents(job.id) }
  },

  '/api/jobs.list': (b) => ({ jobs: repo.listJobs(b?.statuses, b?.limit ?? 20) }),

  '/api/jobs.cancel': (b, d) => ({ job: d.runner.cancel(b?.id ?? missing('id')) }),

  /*
   * Without a filter this is the newest `limit` assets. With any of types,
   * workflows, date, after, before, tags, untagged or group it is the same
   * query the Assets page runs, over everything in the project.
   */
  '/api/assets.list': (b) => {
    const wants =
      b?.types || b?.workflows || b?.date || b?.after || b?.before || b?.tags || b?.tag || b?.untagged || b?.group
    if (!wants) return { assets: repo.listAssets(b?.limit ?? 20) }
    const tags = [...(b?.tags ?? []), ...(b?.tag ? [b.tag] : [])]
    const r = queryAssets(repo.listAssets(100000), { ...b, tags, limit: b?.limit ?? 100 })
    return { assets: r.assets, groups: r.groups, matched: r.matched, total: r.total }
  },

  /*
   * Tag some assets. `add` and `remove` change what is there; `set` replaces
   * it. A tag that does not exist is made, one that does is reused.
   */
  '/api/assets.tag': (b) => {
    const ids: string[] = Array.isArray(b?.ids) ? b.ids : b?.id ? [b.id] : []
    if (!ids.length) throw new Error('no assets named')
    const assets = repo.tagAssets(ids, { add: b?.add, remove: b?.remove, set: b?.set })
    if (!assets.length) throw new Error('none of those assets are in this project')
    return { assets, tags: repo.listTags() }
  },

  '/api/tags.list': () => ({ tags: repo.listTags() }),

  '/api/tags.delete': (b) => {
    if (!repo.deleteTag(b?.name ?? missing('name'))) throw new Error(`no tag ${b.name}`)
    return { tags: repo.listTags() }
  },

  '/api/assets.get': (b) => {
    const a = repo.getProjectAsset(b?.id ?? missing('id'))
    if (!a) throw new Error(`no asset ${b.id}`)
    return { asset: a }
  },

  '/api/assets.read': (b) => {
    const asset = repo.getProjectAsset(b?.id ?? missing('id'))
    if (!asset) throw new Error(`no asset ${b.id}`)
    return { asset, ...assets.readChunk(asset, b?.offset ?? 0, b?.length ?? 32768) }
  },

  '/api/assets.describe': (b) => {
    const id = b?.id ?? missing('id')
    const asset = repo.setAssetDescription(id, b?.description ?? null)
    if (!asset) throw new Error(`no asset ${id}`)
    return { asset }
  },

  /**
   * Delete one asset or a selection of them.
   *
   * Takes `ids` as well as `id` because clearing out a batch is one decision a
   * person makes once, and sending it as twenty requests would be twenty state
   * pushes and twenty chances to half-finish. Missing ids are reported rather
   * than thrown on: a selection where one row has already gone should still
   * remove the other nineteen.
   */
  '/api/assets.delete': (b) => {
    const ids: string[] = Array.isArray(b?.ids) ? b.ids : [b?.id ?? missing('id')]
    if (!ids.length) throw new Error('no assets named')
    const deleted: string[] = []
    const missed: string[] = []
    for (const id of ids) (assets.remove(id) ? deleted : missed).push(id)
    if (!deleted.length) throw new Error(`no asset ${missed.join(', ')}`)
    return { deleted, missing: missed }
  },

  '/api/assets.attach': (b) => {
    const a = repo.getProjectAsset(b?.id ?? missing('id'))
    if (!a) throw new Error(`no asset ${b.id}`)
    const dest = b?.path ?? missing('path')
    assets.attach(a, dest)
    return { asset: a, path: dest }
  },

  '/api/drafts.list': () => ({ drafts: repo.listDrafts(true) }),

  '/api/drafts.get': (b) => {
    const d = repo.getDraft(b?.id ?? missing('id'))
    if (!d) throw new Error(`no draft ${b.id}`)
    return { draft: d }
  },

  '/api/drafts.promote': (b) => {
    const draft = repo.getDraft(b?.draftId ?? missing('draftId'))
    if (!draft) throw new Error(`no draft ${b.draftId}`)
    const w = b?.workflow as Workflow | undefined
    if (!w?.name) missing('workflow')
    if (!Array.isArray(w!.origins) || w!.origins.length === 0) {
      throw new Error('workflow.origins must list at least one origin')
    }
    const saved = repo.saveWorkflow({
      ...w!,
      profileId: draft.profileId,
      status: w!.status ?? 'active',
    })
    repo.markDraftReviewed(draft.id)
    return { workflow: saved }
  },
}

/**
 * Routes that are reachable only from inside the daemon, by an MCP session that
 * presented a project's token — never over the HTTP API.
 *
 * The HTTP API answers any web page that can reach loopback (it has to: the
 * extension is a chrome-extension:// origin, and a text/plain POST is not even
 * preflighted). Exploring drives tabs that carry the person's own sessions, so it
 * must not be one of those routes. The token on /mcp is the gate, and it is
 * withheld from CORS on purpose.
 */
export const agentRoutes: Record<string, Handler> = {
  /**
   * One door for everything an agent does with a browser it is exploring. The
   * project is read here, before the first await, because the scope a request
   * runs in ends when this returns its promise.
   */
  '/api/explore.run': (b, d, caller) => {
    const projectId = repo.activeProject().id
    const { op, projectId: _scope, ...args } = b ?? {}
    if (!op) throw new ExploreError('op is required')
    // With accounts, a browser is a person's, and an agent in this project may
    // drive only the browsers of people who are in it.
    const hub = accounts.accountsExist()
      ? d.hub.scoped((c) => c.accountId !== null && isTeam(accounts.roleIn(c.accountId, projectId)))
      : d.hub
    return runExplore(hub, projectId, String(op), args, caller?.kind === 'agent' ? caller.accountId : null)
  },
}
