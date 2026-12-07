/**
 * Moving workflows between installs.
 *
 * A recording is hours of somebody's attention, and until now it lived in one
 * SQLite file on one machine. This is the file format that lets it travel, and
 * the rules for what is allowed to come back in.
 *
 * Pure — no database, no clock, no randomness beyond the timestamp the caller
 * passes. The repo and the API do the saving; this decides what a bundle *is*.
 *
 * Three decisions carry the weight, and each is a guard rather than a feature:
 *
 *  - **What travels is what a workflow says, not where it lived.** Ids, the
 *    project, the browser profile, status, timestamps, health and run history
 *    are all local facts about one install and are left behind.
 *  - **The text typed while recording stays behind unless a person asks for it.**
 *    A static value is setup the agent is never shown — it is where an API key
 *    typed into a settings field ends up — so a bundle that carries it is a file
 *    to be handled like a password, and one a person chooses to make.
 *  - **Nothing arrives active.** A file is somebody else's recording, or an old
 *    one; only a human reading it on the dashboard turns it on.
 */
import type {
  CaptureFrom,
  SelectorCandidate,
  SelectorStrategy,
  Step,
  StepKind,
  Workflow,
  WaitCondition,
  WorkflowInput,
} from '../types.ts'
import { inputsFrom } from './inputs.ts'

export const FORMAT = 'atelier.workflows'
export const FORMAT_VERSION = 1

/** Generous for a person, small enough that a mistake cannot hang the daemon. */
export const MAX_WORKFLOWS = 200
export const MAX_STEPS = 500

/** What leaves an install. */
export interface PortableWorkflow {
  name: string
  description: string
  origins: string[]
  produces: Workflow['produces']
  stepDelayMs: number
  inputs: WorkflowInput[]
  steps: Step[]
}

export interface Bundle {
  format: typeof FORMAT
  version: number
  exportedAt: string
  /** True when the text typed while recording is in the file. Said in the file
   *  itself so whoever opens it knows what they are holding. */
  includesRecordedValues: boolean
  workflows: PortableWorkflow[]
}

const STRATEGIES: SelectorStrategy[] = [
  'testid', 'id', 'aria', 'role', 'name', 'placeholder', 'text', 'css', 'xpath',
]
const KINDS: StepKind[] = [
  'navigate', 'click', 'type', 'select', 'check', 'uncheck', 'upload', 'key',
  'scroll', 'wait', 'capture', 'manual',
]
const PRODUCES: Array<Workflow['produces']> = ['image', 'text', 'file', 'none']
const CAPTURE_AS = ['image', 'text', 'download']
const CAPTURE_FROM: CaptureFrom[] = ['auto', 'text', 'value', 'placeholder']

/** A step whose typed text is the workflow's own setup: nobody supplies it later. */
const isStaticTyped = (s: Step): boolean =>
  (s.kind === 'type' || s.kind === 'select') && s.valueMode !== 'dynamic'

/* ------------------------------------------------------------------ export */

/**
 * Build a bundle from saved workflows.
 *
 * Without `includeValues`, the text typed while recording is removed from every
 * step: a static step loses its value and its sample, a dynamic step keeps its
 * `{{placeholder}}` — which is the workflow's signature, not typed text — and
 * loses its sample. Everything that says what the step *does* is untouched.
 */
export function exportBundle(
  workflows: Workflow[],
  opts: { includeValues: boolean; now: string },
): Bundle {
  return {
    format: FORMAT,
    version: FORMAT_VERSION,
    exportedAt: opts.now,
    includesRecordedValues: opts.includeValues,
    workflows: workflows.map((w) => ({
      name: w.name,
      description: w.description,
      origins: [...w.origins],
      produces: w.produces,
      stepDelayMs: w.stepDelayMs,
      inputs: w.inputs.map((i) => ({ ...i })),
      steps: w.steps.map((s) => (opts.includeValues ? structuredClone(s) : withoutValues(s))),
    })),
  }
}

function withoutValues(step: Step): Step {
  const copy = structuredClone(step)
  delete copy.sampleValue
  if (isStaticTyped(copy)) delete copy.value
  return copy
}

/* ------------------------------------------------------------------ import */

export class BundleError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'BundleError'
  }
}

function fail(where: string, what: string): never {
  throw new BundleError(`${where}: ${what}`)
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/**
 * Check a parsed file and return the workflows in it, or throw.
 *
 * All or nothing: the caller saves only after this returns, so a file with one
 * bad workflow in it imports none, and the error says which. A half-imported
 * library is harder to reason about than a refused one.
 */
export function parseBundle(input: unknown): PortableWorkflow[] {
  if (!isObject(input) || input.format !== FORMAT) {
    fail('file', `not an Atelier workflow bundle (expected format "${FORMAT}")`)
  }
  const b = input as Record<string, unknown>
  if (typeof b.version !== 'number' || b.version > FORMAT_VERSION) {
    fail('file', `bundle version ${String(b.version)} is newer than this build understands (${FORMAT_VERSION}) — upgrade Atelier`)
  }
  if (!Array.isArray(b.workflows) || b.workflows.length === 0) fail('file', 'it contains no workflows')
  const list = b.workflows as unknown[]
  if (list.length > MAX_WORKFLOWS) fail('file', `more than ${MAX_WORKFLOWS} workflows`)

  const names = new Set<string>()
  return list.map((raw, i) => {
    const w = parseWorkflow(raw, `workflow ${i + 1}`)
    if (names.has(w.name)) fail(`workflow "${w.name}"`, 'the file contains this name twice')
    names.add(w.name)
    return w
  })
}

function parseWorkflow(raw: unknown, where: string): PortableWorkflow {
  if (!isObject(raw)) return fail(where, 'not an object')
  if (typeof raw.name !== 'string' || !raw.name.trim()) fail(where, 'it has no name')
  const name = (raw.name as string).trim()
  const at = `workflow "${name}"`

  if (!Array.isArray(raw.origins) || raw.origins.length === 0) {
    // The same guard the API holds on save. A workflow that may act on whatever
    // tab is focused is not something a file gets to create.
    fail(at, 'origins must list at least one origin')
  }
  const origins = [...new Set((raw.origins as unknown[]).map((o) => originOf(o, at)))]

  const produces = (raw.produces ?? 'none') as Workflow['produces']
  if (!PRODUCES.includes(produces)) fail(at, `produces must be one of ${PRODUCES.join(', ')}`)

  if (!Array.isArray(raw.steps) || raw.steps.length === 0) fail(at, 'it has no steps')
  const rawSteps = raw.steps as unknown[]
  if (rawSteps.length > MAX_STEPS) fail(at, `more than ${MAX_STEPS} steps`)

  const ids = new Set<string>()
  const steps = rawSteps.map((s, i) => {
    const step = parseStep(s, `${at}, step ${i + 1}`)
    if (ids.has(step.id)) fail(`${at}, step ${i + 1}`, `step id "${step.id}" is used twice`)
    ids.add(step.id)
    return step
  })

  return {
    name,
    description: typeof raw.description === 'string' ? raw.description : '',
    origins,
    produces,
    stepDelayMs: typeof raw.stepDelayMs === 'number' ? raw.stepDelayMs : 0,
    inputs: Array.isArray(raw.inputs) ? (raw.inputs as unknown[]).filter(isObject).map(inputOf) : [],
    steps,
  }
}

/** An origin is scheme, host and port and nothing else — what the browser
 *  itself calls one — so what is stored is what replay will compare against. */
function originOf(value: unknown, where: string): string {
  if (typeof value !== 'string') return fail(where, 'an origin is not text')
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return fail(where, `"${value}" is not an origin (expected something like https://example.com)`)
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    fail(where, `"${value}" is not an http or https origin`)
  }
  return url.origin
}

const inputOf = (i: Record<string, unknown>): WorkflowInput => ({
  name: String(i.name ?? ''),
  description: String(i.description ?? ''),
  required: i.required !== false,
})

function parseSelectors(raw: unknown, where: string): SelectorCandidate[] {
  if (!Array.isArray(raw)) return fail(where, 'selectors must be a list')
  return (raw as unknown[]).map((c) => {
    if (!isObject(c)) return fail(where, 'a selector is not an object')
    if (!STRATEGIES.includes(c.strategy as SelectorStrategy)) {
      fail(where, `unknown selector strategy "${String(c.strategy)}"`)
    }
    if (typeof c.value !== 'string' || !c.value) fail(where, 'a selector has no value')
    const score = typeof c.score === 'number' && Number.isFinite(c.score) ? c.score : 0
    return { strategy: c.strategy as SelectorStrategy, value: c.value as string, score }
  })
}

function parseWait(raw: unknown, where: string): WaitCondition {
  if (!isObject(raw)) return fail(where, 'a wait is not an object')
  switch (raw.kind) {
    case 'visible':
    case 'hidden':
      return { kind: raw.kind, selectors: parseSelectors(raw.selectors, where) }
    case 'urlMatches':
      if (typeof raw.pattern !== 'string') fail(where, 'a urlMatches wait has no pattern')
      return { kind: 'urlMatches', pattern: raw.pattern as string }
    case 'networkIdle':
      return { kind: 'networkIdle', idleMs: Number(raw.idleMs) || 0 }
    case 'delay':
      return { kind: 'delay', ms: Number(raw.ms) || 0 }
    default:
      return fail(where, `unknown wait "${String(raw.kind)}"`)
  }
}

function parseStep(raw: unknown, where: string): Step {
  if (!isObject(raw)) return fail(where, 'not an object')
  if (typeof raw.id !== 'string' || !raw.id) fail(where, 'it has no id')
  if (!KINDS.includes(raw.kind as StepKind)) fail(where, `unknown step kind "${String(raw.kind)}"`)
  if (typeof raw.timeoutMs !== 'number' || !(raw.timeoutMs > 0)) fail(where, 'timeoutMs must be a positive number')

  const step: Step = {
    id: raw.id as string,
    kind: raw.kind as StepKind,
    selectors: raw.selectors === undefined ? [] : parseSelectors(raw.selectors, where),
    timeoutMs: raw.timeoutMs as number,
  }
  if (typeof raw.target === 'string') step.target = raw.target
  if (typeof raw.value === 'string') step.value = raw.value
  if (typeof raw.note === 'string') step.note = raw.note
  if (typeof raw.sampleValue === 'string') step.sampleValue = raw.sampleValue
  if (typeof raw.inputName === 'string') step.inputName = raw.inputName
  if (raw.valueMode === 'static' || raw.valueMode === 'dynamic') step.valueMode = raw.valueMode
  else if (raw.valueMode !== undefined) fail(where, `unknown valueMode "${String(raw.valueMode)}"`)

  if (raw.capture !== undefined) {
    const c = raw.capture
    if (!isObject(c) || !CAPTURE_AS.includes(c.as as string)) fail(where, 'capture needs as: image, text or download')
    const cap = c as Record<string, unknown>
    step.capture = { as: cap.as as 'image' | 'text' | 'download' }
    if (typeof cap.attribute === 'string') step.capture.attribute = cap.attribute
    if (cap.from !== undefined) {
      if (!CAPTURE_FROM.includes(cap.from as CaptureFrom)) fail(where, `unknown capture source "${String(cap.from)}"`)
      step.capture.from = cap.from as CaptureFrom
    }
  }
  if (raw.waitBefore !== undefined) step.waitBefore = parseWait(raw.waitBefore, where)
  if (raw.waitAfter !== undefined) step.waitAfter = parseWait(raw.waitAfter, where)
  return step
}

/**
 * What an incoming workflow becomes.
 *
 * Always a draft, never tied to a browser profile (that identity belongs to the
 * install that recorded it), and with its inputs derived from its steps again
 * rather than believed — the file's list is only consulted for the words that
 * describe each input, so a hand-edited file cannot advertise an input nothing
 * types.
 */
export function toWorkflow(p: PortableWorkflow): Omit<Workflow, 'id' | 'projectId' | 'createdAt' | 'updatedAt'> {
  const described = new Map(p.inputs.map((i) => [i.name, i]))
  const inputs = inputsFrom(p.steps).map((derived) => {
    const said = described.get(derived.name)
    return said && said.description ? { ...derived, description: said.description, required: said.required } : derived
  })
  return {
    name: p.name,
    description: p.description,
    status: 'draft',
    origins: p.origins,
    profileId: null,
    inputs,
    steps: p.steps,
    produces: p.produces,
    stepDelayMs: p.stepDelayMs,
  }
}

/**
 * The steps a person has to give a value to before the workflow can run: static
 * text steps that arrived empty, which is every one of them unless the bundle
 * was made with its recorded values. A workflow that types nothing into a field
 * it was recorded typing into does not fail loudly — it submits an empty form.
 */
export function missingValues(p: PortableWorkflow): string[] {
  return p.steps
    .filter((s) => isStaticTyped(s) && !s.value)
    .map((s) => s.target || s.id)
}
