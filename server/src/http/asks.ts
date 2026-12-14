/**
 * What an agent asks a person, and the person's answer coming back.
 *
 * `create` and `wait` are the agent's half and are ordinary member routes. `list`
 * and `answer` are the person's half and are account routes, which `authorize()`
 * refuses to any project token — otherwise an agent could answer its own question,
 * or approve its own permission prompt.
 */
import * as repo from '../db/repo.ts'
import * as asks from '../db/asks.ts'
import type { Caller } from './accounts.ts'

const missing = (name: string) => {
  throw new Error(`${name} is required`)
}

/** The longest one call holds. Longer than a client waits is a call that dies; the agent calls again. */
export const MAX_WAIT_S = 50

const view = (a: asks.Ask) => {
  const project = repo.getProject(a.projectId)
  return {
    id: a.id, projectId: a.projectId, project: project?.name ?? '', kind: a.kind, title: a.title, detail: a.detail,
    options: a.options, status: a.status, answer: a.answer, createdAt: a.createdAt, expiresAt: a.expiresAt,
  }
}

/** What is waiting on this person, for the dashboard's inbox. */
export function askCards(caller: Caller) {
  if (caller.kind === 'account') return asks.asksFor(caller.account.id).map(view)
  return []
}

/** The one rule for reaching an ask by id: it is in the project the call is scoped to,
 *  and an agent only reaches its own owner's. */
function reach(id: string, caller?: Caller): asks.Ask {
  const ask = asks.getAsk(id)
  if (!ask || ask.projectId !== repo.activeProject().id) throw new Error('no such request')
  if (caller?.kind === 'agent' && ask.accountId !== caller.accountId) throw new Error('no such request')
  return ask
}

export const askRoutes: Record<string, (body: any, deps: any, caller?: Caller) => unknown> = {
  '/api/asks.create': (b, _d, caller) => {
    const project = repo.activeProject()
    const accountId = caller?.kind === 'agent' ? caller.accountId : caller?.kind === 'account' ? caller.account.id : null
    const ask = asks.createAsk({
      projectId: project.id,
      accountId,
      kind: b?.kind === 'permission' ? 'permission' : 'question',
      title: String(b?.title ?? missing('title')).trim() || missing('title'),
      detail: typeof b?.detail === 'string' ? b.detail : '',
      options: Array.isArray(b?.options) ? b.options : [],
      ...(typeof b?.ttlSeconds === 'number' ? { ttlSeconds: b.ttlSeconds } : {}),
    })
    return { id: ask.id, status: ask.status, expiresAt: ask.expiresAt }
  },

  '/api/asks.wait': async (b, _d, caller) => {
    const ask = reach(String(b?.id ?? missing('id')), caller)
    const seconds = Math.min(Math.max(Number(b?.seconds) || MAX_WAIT_S, 1), MAX_WAIT_S)
    const done = await asks.waitForAnswer(ask.id, seconds * 1000)
    return { status: done?.status ?? 'expired', answer: done?.answer ?? null }
  },

  '/api/asks.get': (b, _d, caller) => {
    const ask = reach(String(b?.id ?? missing('id')), caller)
    return { status: ask.status, answer: ask.answer }
  },

  '/api/asks.list': (_b, _d, caller) => ({ asks: caller ? askCards(caller) : [] }),

  '/api/asks.answer': (b, _d, caller) => {
    const ask = asks.getAsk(String(b?.id ?? missing('id')))
    if (!ask) throw new Error('no such request')
    if (caller?.kind !== 'account' || !asks.mayAnswer(ask, caller.account.id)) throw new Error('that request is not yours to answer')
    const answer = String(b?.answer ?? missing('answer')).trim() || missing('answer')
    const done = asks.answerAsk(ask.id, caller.account.id, answer)
    if (!done) throw new Error('that request is no longer open')
    return { status: done.status }
  },
}
