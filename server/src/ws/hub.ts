/**
 * Tracks connected extensions, one per browser profile, and routes messages.
 *
 * A profile can only have one live connection; a second one from the same
 * profile replaces the first, because that is what a browser restart looks like
 * and reconnect storms are not worth modelling.
 */
import type { WebSocket } from 'ws'
import type { ClientMsg, ServerMsg } from './protocol.ts'
import { randomUUID } from 'node:crypto'
import * as repo from '../db/repo.ts'

/** What the browser said went wrong, with a machine-readable code beside the words. */
export class RemoteError extends Error {
  readonly code: string
  constructor(message: string, code = 'failed') {
    super(message)
    this.name = 'RemoteError'
    this.code = code
  }
}

export interface Client {
  socket: WebSocket
  profileId: string
  label: string
  browser: string
  /** The extension's version, when it said. Older builds do not. */
  version: string | null
  connectedAt: number
  /** Whether this browser has allowed exploring. */
  explore: boolean
  /** Whose browser this is, once accounts exist. Null before then. */
  accountId: string | null
  /** The sign-in it presented, so it is sent away when that ends. */
  sessionId: string | null
}

type Handler = (msg: ClientMsg, client: Client) => void

export class Hub {
  private byProfile = new Map<string, Client>()
  private handlers: Handler[] = []
  private pending = new Map<string, { client: Client; resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>()

  onMessage(h: Handler): void {
    this.handlers.push(h)
  }

  register(socket: WebSocket, hello: Extract<ClientMsg, { t: 'hello' }>): Client {
    const existing = this.byProfile.get(hello.profileId)
    if (existing && existing.socket !== socket) {
      try {
        existing.socket.close(4000, 'replaced by a newer connection')
      } catch {
        /* already gone */
      }
    }

    const client: Client = {
      socket,
      profileId: hello.profileId,
      label: hello.label,
      browser: hello.browser,
      version: typeof hello.version === 'string' ? hello.version : null,
      connectedAt: Date.now(),
      explore: hello.explore === true,
      accountId: null,
      sessionId: null,
    }
    this.byProfile.set(hello.profileId, client)
    repo.upsertProfile(hello.profileId, hello.label)
    return client
  }

  drop(socket: WebSocket): void {
    for (const [id, c] of this.byProfile) {
      if (c.socket === socket) this.byProfile.delete(id)
    }
    for (const [id, p] of this.pending) {
      if (p.client.socket === socket) {
        clearTimeout(p.timer)
        this.pending.delete(id)
        p.reject(new RemoteError('the browser disconnected before it answered', 'disconnected'))
      }
    }
  }

  /**
   * Ask a browser to do one thing and wait for its answer.
   *
   * Everything an exploring agent does is one of these, so the failure modes are
   * handled once: a browser that never answers, one that goes away mid-command,
   * and one that answers with an error.
   */
  request<T = unknown>(client: Client, op: string, args: Record<string, unknown>, timeoutMs = 45_000): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      if (client.socket.readyState !== client.socket.OPEN) {
        return reject(new RemoteError('the browser is not connected', 'disconnected'))
      }
      const id = randomUUID()
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new RemoteError(`the browser did not answer ${op} within ${Math.round(timeoutMs / 1000)}s`, 'timeout'))
      }, timeoutMs)
      this.pending.set(id, { client, resolve: resolve as (v: unknown) => void, reject, timer })
      this.send(client, { t: 'explore.cmd', id, op, args })
    })
  }

  dispatch(msg: ClientMsg, client: Client): void {
    if (msg.t === 'explore.state') {
      client.explore = msg.enabled === true
      return
    }
    if (msg.t === 'explore.result') {
      const p = this.pending.get(msg.id)
      // Only the browser that was asked may answer, and only once.
      if (!p || p.client !== client) return
      clearTimeout(p.timer)
      this.pending.delete(msg.id)
      if (msg.ok) p.resolve(msg.data)
      else p.reject(new RemoteError(msg.error ?? 'the browser could not do that', msg.code ?? 'failed'))
      return
    }
    for (const h of this.handlers) h(msg, client)
  }

  /** The connection for a workflow's profile, or any connection if the workflow
   *  never recorded one (hand-written workflows, and the M1 skeleton). */
  clientFor(profileId: string | null, keep: (c: Client) => boolean = () => true): Client | undefined {
    if (profileId) {
      const c = this.byProfile.get(profileId)
      return c && keep(c) ? c : undefined
    }
    return [...this.byProfile.values()].find(keep)
  }

  send(client: Client, msg: ServerMsg): void {
    if (client.socket.readyState === client.socket.OPEN) {
      client.socket.send(JSON.stringify(msg))
    }
  }

  broadcast(msg: ServerMsg): void {
    for (const c of this.byProfile.values()) this.send(c, msg)
  }

  connected(): Client[] {
    return [...this.byProfile.values()]
  }

  /**
   * A view of this hub that can see only some of its browsers. Everything else is
   * shared, so a request to one of them is answered through the same connection.
   * Used so an agent in one project cannot drive the browser of a person who is
   * not in it.
   */
  scoped(keep: (c: Client) => boolean): Hub {
    const view = Object.create(this) as Hub
    view.connected = () => this.connected().filter(keep)
    return view
  }
}
