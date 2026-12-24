/**
 * An agent's words to the person who filed a ticket, on their way to that person.
 *
 * Sending is `tickets.notify`, an agent's route. What is here is the person's half: their
 * list, which travels in the frame every page already follows, and saying it was read. That
 * one is an account route, refused to any project token, so an agent cannot mark its own
 * message as read.
 */
import * as repo from '../db/repo.ts'
import * as store from '../db/notifications.ts'
import { displayTitle } from '../core/tickets.ts'
import { changed } from './apps.ts'
import type { Caller } from './accounts.ts'

export function noticesFor(accountId: string, opts: { unread?: boolean } = {}) {
  return store.notificationsFor(accountId, opts).map((n) => {
    const p = repo.getProject(n.projectId)
    return {
      id: n.id, projectId: n.projectId, project: p?.name ?? '', path: p?.owner ? `${p.owner}/${p.slug}` : '',
      ticketId: n.ticketId, ref: `T-${n.number}`, title: displayTitle(n).text,
      message: n.message, by: n.by, createdAt: n.createdAt, read: n.read, reply: n.reply,
    }
  })
}

export const noticeCards = (caller: Caller) => (caller.kind === 'account' ? noticesFor(caller.account.id) : [])

export const notificationRoutes: Record<string, (body: any, deps: any, caller?: Caller) => unknown> = {
  /** `id` for one, `ticketId` for everything about a ticket, neither for all of them. */
  '/api/notifications.seen': (b, _d, caller) => {
    if (caller?.kind !== 'account') throw new Error('sign in first')
    const seen = store.markRead(caller.account.id, {
      ...(b?.id !== undefined ? { id: String(b.id) } : {}), ...(b?.ticketId !== undefined ? { ticketId: String(b.ticketId) } : {}),
    })
    // The phone takes its own notice of it down.
    if (seen) changed()
    return { seen }
  },
}
