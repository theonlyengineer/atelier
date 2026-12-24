/**
 * The transport used when the MCP surface is served by the daemon itself.
 *
 * A spawned MCP process reaches the daemon over loopback HTTP. Inside the
 * daemon there is nothing to reach: the same route table the HTTP API dispatches
 * to is right there, so the session calls it directly rather than making the
 * process talk to itself over a socket. One implementation of the API either
 * way — the routes are the contract, and this only changes how they are reached.
 *
 * It goes through the same `authorize()` the HTTP path does. A token belongs to
 * one project and acts there as a plain user: it cannot reach another project,
 * and it cannot do what only a person on the dashboard may.
 */
import * as repo from '../db/repo.ts'
import { accountsExist } from '../db/accounts.ts'
import { agentRoutes, mutates, routes, type ApiDeps } from '../http/api.ts'
import { accountRoutes, authorize, type Caller, type Ctx } from '../http/accounts.ts'
import { accessFor } from '../core/auth.ts'
import { PUBLIC_ORIGIN } from '../paths.ts'
import type { RawCall } from './session.ts'

export function directCall(deps: () => ApiDeps, projectId: string, accountId: string | null = null): RawCall {
  return async (path, body) => {
    const on = accountsExist()
    const caller: Caller = on ? { kind: 'agent', projectId, accountId } : { kind: 'open' }
    const { scope } = authorize(path, body, caller)
    // Only the person-facing handlers differ with accounts; the work routes are one table.
    const accountRoute = on || accessFor(path) === 'public' ? accountRoutes[path] : undefined
    const route = accountRoute ? undefined : (routes[path] ?? agentRoutes[path])
    if (!accountRoute && !route) throw new Error(`no such endpoint: ${path}`)
    const done = await repo.withProject(scope, () => {
      if (route) return route(body, deps(), caller)
      const ctx: Ctx = {
        caller, remote: 'mcp', sessionId: null, wantsToken: false, origin: PUBLIC_ORIGIN,
        startSession: () => {}, endSession: () => {},
      }
      return accountRoute!(body, deps(), ctx)
    })
    // An agent's change is on screen as soon as a person's would be. Driving a browser is not one.
    if (!agentRoutes[path] && mutates(path)) deps().announce?.()
    return done
  }
}
