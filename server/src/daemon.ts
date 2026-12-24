/**
 * The long-lived process. Owns the database, the extension WebSocket, and the
 * control API the MCP processes call.
 *
 * It is separate from the MCP server on purpose: Claude Code spawns one MCP
 * process per session, and if that process owned the WebSocket port then two
 * sessions would fight over it and the extension would flap between them.
 */
import { type IncomingHttpHeaders, createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { WebSocketServer, type WebSocket } from 'ws'
import { writeFileSync, appendFileSync, existsSync, readFileSync, createReadStream, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  DEFAULT_PORT,
  PORT_FILE,
  ensureDirs,
  LOG_FILE,
  HOME,
  blobPath,
  BIND,
  isLoopback,
  originFor,
  boundBeyondLoopback, appFile } from './paths.ts'
import { createMcpEndpoint } from './mcp/http.ts'
import { open } from './db/index.ts'
import * as repo from './db/repo.ts'
import { assessWorkflow } from './core/health.ts'
import * as assets from './core/assets.ts'
import { Hub } from './ws/hub.ts'
import { Runner } from './core/runner.ts'
import { mutates, routes, type ApiDeps } from './http/api.ts'
import { bundledVersion, extensionZip } from './http/extension.ts'
import { watchExplore } from './core/explore.ts'
import { openTabCount } from './db/exploreRepo.ts'
import * as apps from './db/apps.ts'
import { MAX_APK, publish, ticketFor } from './http/apps.ts'
import { PackError, exportProject, importPack, inspectPack, packCounts, MAX_IMPORT_BYTES } from './core/projectpack.ts'
import { dashboardHtml, isPagePath, pageRedirect } from './http/dashboard.ts'
import * as accounts from './db/accounts.ts'
import * as asks from './db/asks.ts'
import { setMailLog } from './mail.ts'
import { privacyHtml } from './http/privacy.ts'
import { appPage, finishGoogle, startGoogle } from './http/google.ts'
import * as tickets from './db/tickets.ts'
import { iconFile } from './http/icon.ts'
import { PROJECT_PATH, projectPath } from './core/names.ts'
import { TICKET_BODY } from './http/tickets.ts'
import { askCards } from './http/asks.ts'
import { noticeCards, noticesFor } from './http/notifications.ts'
import {
  AccessError, accountRoutes, activeProjectFor, namedProject, authorize, mayMakeProjects, projectCards, roleFor, view, visibleBrowsers,
  type Caller, type Ctx,
  statusFor,
} from './http/accounts.ts'
import { SESSION_COOKIE, SESSION_DAYS, SESSION_HEADER, SIGNIN_ROUTES, UI_HEADER, accessFor, isTeam } from './core/auth.ts'
import type { ClientMsg } from './ws/protocol.ts'

export const VERSION = '0.1.0'

/**
 * The `.mcp.json` a person downloads from the dashboard and drops beside a
 * repository on any machine that can reach this daemon.
 *
 * It carries *a project's* token, which is the whole of the wiring: an agent
 * that presents it is working in that project and never has to be told, so the
 * question Atelier used to have to ask — "which project is this?" — is answered
 * by the file being where it is.
 *
 * The URL is the public address, always https, because the file carries a token;
 * see originFor for the one exception, a daemon on this machine.
 */
/** How long a forwarded permission prompt waits for a person before Claude Code asks in the terminal.
 *  Under the 100 seconds a proxy in front allows one request, or the answer never gets back. */
const HOOK_WAIT_S = Number(process.env.ATELIER_HOOK_WAIT_S) || 85

/**
 * Claude Code's settings for sending its permission prompts here. A hook of type
 * http posts the prompt to the daemon and waits for the answer, so nothing has to
 * be installed on the machine running the agent. The timeout is the longest the
 * prompt waits for a person before Claude Code asks in the terminal as it would
 * have; it must stay above HOOK_WAIT_S so the daemon answers first.
 */
export function hookConfig(token: string, from: IncomingHttpHeaders): unknown {
  return {
    hooks: {
      PermissionRequest: [
        { hooks: [{ type: 'http', url: `${originFor(from)}/hook/permission`, headers: { Authorization: `Bearer ${token}` }, timeout: HOOK_WAIT_S + 20 }] },
      ],
    },
  }
}

export function mcpConfig(token: string, from: IncomingHttpHeaders): unknown {
  return {
    mcpServers: {
      atelier: {
        type: 'http',
        url: `${originFor(from)}/mcp`,
        headers: { Authorization: `Bearer ${token}` },
      },
    },
  }
}

const log = (...parts: unknown[]) => {
  const line = `${new Date().toISOString()} ${parts.map(String).join(' ')}\n`
  try {
    appendFileSync(LOG_FILE, line)
  } catch {
    /* logging must never take the daemon down */
  }
  if (process.env.ATELIER_VERBOSE) process.stderr.write(line)
}

function readJson(req: IncomingMessage, limitBytes = 8 * 1024 * 1024): Promise<any> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (c: Buffer) => {
      size += c.length
      if (size > limitBytes) {
        reject(new Error('request body too large'))
        req.destroy()
        return
      }
      chunks.push(c)
    })
    req.on('end', () => {
      if (!chunks.length) return resolve({})
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf-8')))
      } catch (e) {
        reject(e)
      }
    })
    req.on('error', reject)
  })
}

function readBuffer(req: IncomingMessage, limitBytes = 64 * 1024 * 1024): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (c: Buffer) => {
      size += c.length
      if (size > limitBytes) {
        reject(new Error('upload too large'))
        req.destroy()
        return
      }
      chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

function setSessionCookie(res: ServerResponse, secret: string): void {
  res.setHeader('set-cookie', `${SESSION_COOKIE}=${secret}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_DAYS * 86400}`)
}

function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  for (const part of (header ?? '').split(';')) {
    const i = part.indexOf('=')
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim()
  }
  return out
}

const json = (res: ServerResponse, code: number, body: unknown) => {
  const payload = JSON.stringify(body)
  res.writeHead(code, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(payload),
  })
  res.end(payload)
}

export async function startDaemon(port = DEFAULT_PORT): Promise<{ port: number; close: () => void }> {
  ensureDirs()
  open()
  setMailLog(log)

  const hub = new Hub()
  watchExplore(hub)
  let deps: ApiDeps
  const startedAt = Date.now()

  /**
   * Everything the dashboard renders, in one snapshot.
   *
   * Every list in here is already scoped to one project by the repo layer, so
   * the page is a view of a project rather than of the machine. The project
   * list itself is the one exception, because choosing between them is the one
   * thing you cannot do from inside one.
   */
  const overview = (asked: Caller = { kind: 'open' }): unknown => {
    // A stream outlives what was true when it opened: the email may have been confirmed or changed since.
    const now = asked.kind === 'account' ? accounts.getAccount(asked.account.id) : null
    const caller: Caller = now ? { kind: 'account', account: now } : asked
    // What is on screen is the caller's own project, never the daemon's. A person
    // who belongs to none sees an empty frame and a way to make one.
    const active = activeProjectFor(caller)
    if (!active) return emptyFrame(caller)
    // A reporter is told who they are and which projects they are in, and nothing about the work.
    if (roleFor(caller, active.id) === 'reporter') return { ...emptyFrame(caller), noProject: false, role: 'reporter', activeProject: { id: active.id, name: active.name, slug: active.slug, owner: active.owner, note: null } }
    return repo.withProject(active.id, () => frame(caller))
  }

  const me = (caller: Caller) =>
    caller.kind === 'account' ? view(caller.account) : null

  const emptyFrame = (caller: Caller) => ({
    version: VERSION, noProject: true, me: me(caller), role: null, asks: askCards(caller), notifications: noticeCards(caller), accounts: accounts.accountsExist(),
    projects: projectCards(caller), activeProject: null, port, home: HOME,
    uptimeSeconds: Math.round((Date.now() - startedAt) / 1000), browsers: [], extension: { version: bundledVersion() },
    exploring: { tabs: 0 }, jobs: [], recent: [], workflows: [], pendingActivation: [], unhealthy: [], assets: [],
    tags: [], runsByDay: [], drafts: [], counts: { workflows: 0, disabled: 0, drafts: 0, assets: 0, jobs: 0 },
  })

  const frame = (caller: Caller) => ({
    version: VERSION,
    me: me(caller),
    asks: askCards(caller),
    notifications: noticeCards(caller),
    accounts: accounts.accountsExist(),
    role: roleFor(caller, repo.activeProject().id),
    // The token is deliberately not on the project rows: this payload is
    // streamed to every open dashboard tab, and a credential does not belong in
    // something that broad. The Connect tab fetches it for one project, when
    // somebody asks for it.
    projects: projectCards(caller),
    activeProject: (() => {
      const p = repo.activeProject()
      return { id: p.id, name: p.name, slug: p.slug, owner: p.owner, note: p.note }
    })(),
    port,
    home: HOME,
    uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
    browsers: visibleBrowsers(hub.connected(), caller).map((c) => ({
      profileId: c.profileId,
      label: c.label,
      browser: c.browser,
      version: c.version,
      explore: c.explore,
    })),
    // What this daemon can hand out, so the dashboard can offer the download
    // and notice a browser running an older copy.
    extension: { version: bundledVersion() },
    // What an agent has open for exploring, in the project on screen.
    exploring: { tabs: openTabCount(repo.activeProject().id) },
    jobs: repo.listJobs(['queued', 'running', 'blocked'], 20),
    recent: repo.listJobs(['done', 'failed', 'cancelled'], 8),
    workflows: (() => {
      const history = repo.runHistory()
      return repo.listWorkflows().map((w) => {
      const health = assessWorkflow(w, repo.stepMatches(w.id))
      const runs = history.get(w.id) ?? { total: 0, ok: 0, failed: 0, lastAt: null, recent: [] }
      return {
        name: w.name,
        description: w.description,
        status: w.status,
        produces: w.produces,
        origins: w.origins,
        steps: w.steps.length,
        inputs: w.inputs,
        stepDelayMs: w.stepDelayMs,
        // The whole step, not a summary of it. The dashboard's workflow page
        // shows each step's target, action and value and lets the value be
        // edited, and the popup needs enough to offer a repair — one shape that
        // serves both beats two that drift.
        stepList: w.steps.map((step) => ({
          id: step.id,
          kind: step.kind,
          note: step.note ?? step.kind,
          target: step.target ?? null,
          valueMode: step.valueMode ?? null,
          sampleValue: step.sampleValue ?? null,
          inputName: step.inputName ?? null,
          capture: step.capture ?? null,
          matchedOn: (step.selectors[0]?.strategy ?? null) as string | null,
        })),
        // `steps` as well as `degraded`: the workflow's own page shows what
        // every step is matching on, and a page that only names the sick ones
        // cannot say that the rest are fine.
        health: {
          state: health.state,
          summary: health.summary,
          degraded: health.degraded,
          steps: health.steps,
        },
        runs,
      }
    })
    })(),
    /** Recorded, proposed, and waiting for a human to say yes. Surfaced at the
     *  top level so neither the panel nor Claude has to filter for it. */
    pendingActivation: repo
      .listWorkflows('draft')
      .map((w) => w.name),
    /** Still running, but matching on weaker selectors than they were recorded
     *  with. This is the warning that arrives before the breakage. */
    unhealthy: repo
      .listWorkflows()
      .map((w) => ({ name: w.name, ...assessWorkflow(w, repo.stepMatches(w.id)) }))
      .filter((h) => h.state === 'degraded' || h.state === 'fragile')
      .map((h) => ({ name: h.name, state: h.state, summary: h.summary })),
    // Everything, because the page filters and groups on its own: a limit here
    // would make a filter quietly miss whatever fell past it.
    assets: repo.listAssets(1000),
    tags: repo.listTags(),
    runsByDay: repo.runsByDay(14),
    // The full list, not just a count: a recording nobody can see is a
    // recording nobody reviews.
    drafts: repo.listDrafts(true).map((d) => ({
      id: d.id,
      name: d.name,
      origins: JSON.parse(d.origins || '[]') as string[],
      createdAt: d.created_at,
      actions: (() => {
        const full = repo.getDraft(d.id)
        return Array.isArray((full?.raw as any)?.actions) ? (full!.raw as any).actions.length : 0
      })(),
    })),
    counts: {
      workflows: repo.listWorkflows('active').length,
      disabled: repo.listWorkflows('disabled').length,
      drafts: repo.listDrafts(true).length,
      assets: repo.listAssets(1000).length,
      jobs: repo.listJobs(undefined, 1000).length,
    },
  })

  /** Dashboard connections. Separate from the extension hub: these are
   *  read-only observers and must never be sent commands. */
  // Each watcher is shown what its own person may see: the frame is built per
  // watcher, from the project that person is looking at, never once for all.
  const watchers = new Map<ServerResponse, { caller: Caller; sessionId: string | null }>()

  const pushOverview = () => {
    for (const [res, { caller, sessionId }] of watchers) {
      // Its sign-in has ended (a sign-out, a password reset): nothing more is told to it. The page
      // asks again, is refused, and shows the login.
      if (sessionId && !accounts.sessionLives(sessionId)) {
        watchers.delete(res)
        res.end()
        continue
      }
      try {
        res.write(`data: ${JSON.stringify(overview(caller))}\n\n`)
      } catch {
        watchers.delete(res)
      }
    }
  }

  /** The project a connected browser works in: its person's own once accounts
   *  exist, else the daemon's. `'none'` is a person who belongs to no project. */
  const clientScope = (c: { accountId: string | null }): string | undefined | 'none' => {
    if (!accounts.accountsExist()) return undefined
    return (c.accountId ? accounts.activeFor(c.accountId)?.id : undefined) ?? 'none'
  }

  const pushState = () => {
    pushOverview()
    for (const c of hub.connected()) {
      const scope = clientScope(c)
      const notifications = c.accountId ? noticesFor(c.accountId, { unread: true }) : []
      if (scope === 'none') {
        hub.send(c, { t: 'state', jobs: [], drafts: 0, workflows: [], notifications })
        continue
      }
      repo.withProject(scope, () =>
        hub.send(c, {
          t: 'state',
          jobs: repo.listJobs(['queued', 'running', 'blocked'], 20),
          drafts: repo.listDrafts(true).length,
          workflows: repo.listWorkflows('active').map((w) => ({ name: w.name, produces: w.produces })),
          notifications,
        }),
      )
    }
  }

  const runner = new Runner({
    hub,
    onChange: pushState,
    notify: (title, body) => log(`NOTIFY ${title}: ${body}`),
  })
  deps = { hub, runner, version: VERSION, overview, announce: pushState }
  if (!accounts.accountsExist()) log('no accounts yet — open the dashboard and create the first one')

  // `deps` is assigned above but read lazily, because a session opened later
  // must see the same instances the rest of the daemon is using.
  const mcp = createMcpEndpoint(() => deps, log)

  const server = createServer(async (req, res) => {
    // Loopback only, while loopback still means something.
    //
    // It stops meaning anything inside a container, where every request arrives
    // from a bridge gateway however it was published — so the check is skipped
    // exactly when the daemon has been told to bind beyond loopback, and the
    // boundary becomes whatever published the port (the compose file publishes
    // to the host's loopback) plus the token on /mcp. The check is not softened
    // for the ordinary case, which is still the one almost everybody runs.
    const remote = req.socket.remoteAddress ?? ''
    if (!boundBeyondLoopback() && !isLoopback(remote)) {
      return json(res, 403, { error: 'loopback only' })
    }

    const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`)


    // The extension is a chrome-extension:// origin, so CORS has to allow it.
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'access-control-allow-origin': '*',
        'access-control-allow-methods': 'GET,POST,OPTIONS',
        // A browser asks this of a request that crosses into a private network
        // before it sends it. It grants nothing a page did not already have: the
        // headers that carry a secret are still not on the allow-list below.
        'access-control-allow-private-network': 'true',
        // `authorization` is deliberately absent. Only the extension needs CORS,
        // and it never sends the token — so a page in the browser cannot
        // preflight a token-bearing request at the daemon. Adding it here to
        // "be consistent" would hand every visited site the MCP endpoint.
        'access-control-allow-headers': 'content-type,x-atelier-job,x-atelier-mime,x-atelier-prompt',
      })
      return res.end()
    }
    res.setHeader('access-control-allow-origin', '*')

    if (url.pathname === '/health') return json(res, 200, { ok: true, version: VERSION })

    // The MCP surface, for an agent pointed at a URL rather than given a process
    // to spawn. The token is the boundary here: inside a container the remote
    // address check above is off, and this is the one endpoint that can drive a
    // browser.
    //
    // It is also the wiring. A token belongs to exactly one project, so the
    // credential that opens the door also says which room — and the session is
    // bound to it before the agent's first tool call. There is no fallback to
    // the daemon's active project: an unrecognised token resolving to *some*
    // project is how one client's work ends up in another's.
    if (url.pathname === '/mcp') {
      const offered = (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '')
      const found = asks.resolveToken(offered)
      const project = found?.project
      if (!found || !project) {
        return json(res, 401, {
          error: 'bad or missing token — take the .mcp.json from the dashboard Connect tab',
        })
      }
      return mcp.handle(req, res, project, found.accountId)
    }

    /* ------------------------------------------------------------ who is this
     *
     * Until the first account exists the daemon is open, as it always was. From
     * then on every path below is gated, and each says what it needs: a session
     * (a cookie from the dashboard, a header from the extension), or for /api a
     * project's token, which acts as a plain user of that one project.
     */
    const accountsOn = accounts.accountsExist()
    const cookies = parseCookies(req.headers.cookie)
    // The extension and the phone app send an access token and hold the refresh token that makes them;
    // a page's cookie is the session itself, since pictures, downloads and the stream cannot retry.
    const accessToken = String(req.headers[SESSION_HEADER] ?? '')
    const cookieSecret = cookies[SESSION_COOKIE] ?? ''
    const tokenClient = req.headers['x-atelier-client'] === 'extension' || req.headers['x-atelier-client'] === 'app'
    const viaCookie = !accessToken && Boolean(cookieSecret)
    let sessionId: string | null = null
    let caller: Caller | null = { kind: 'open' }
    if (accountsOn) {
      const found = accessToken ? accounts.sessionForAccess(accessToken) : accounts.sessionFor(cookieSecret)
      const account = found?.account
      sessionId = found?.sessionId ?? null
      const bearer = (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '')
      const byToken = !account && bearer ? asks.resolveToken(bearer) : null
      caller = account ? { kind: 'account', account } : byToken ? { kind: 'agent', projectId: byToken.project.id, accountId: byToken.accountId } : null
    }
    const isPublic =
      isPagePath(url.pathname) || url.pathname === '/privacy' || /^\/(favicon\.(svg|ico)|icon\.png)$/.test(url.pathname) || url.pathname.startsWith('/auth/google/') || url.pathname === '/extension.zip' || url.pathname.startsWith('/app-upload/') || accessFor(url.pathname) === 'public'
    const staleAccess = Boolean(accessToken) && !caller && url.pathname.startsWith('/api/') && !SIGNIN_ROUTES.has(url.pathname)
    if (accountsOn && !caller && (!isPublic || staleAccess)) {
      return json(res, 401, {
        ok: false,
        signIn: true,
        error: 'sign in first — an agent over stdio needs ATELIER_TOKEN set to its project token',
      })
    }
    // A request carrying a cookie is one a page can be tricked into sending, so a
    // write must also carry a header that no other origin can attach. The
    // extension sends its session as a header and has no such exposure.
    if (caller?.kind === 'account' && viaCookie && req.method !== 'GET' && req.method !== 'HEAD' && req.headers[UI_HEADER] !== '1') {
      return json(res, 403, { ok: false, error: 'this must come from the dashboard' })
    }
    // In use, so the sixty days start again; a page's cookie has a date of its own to move.
    if (sessionId && (url.pathname.startsWith('/api/') || isPagePath(url.pathname)) && accounts.keepSession(sessionId) && viaCookie) setSessionCookie(res, cookieSecret)
    // A project token is for /api and /mcp. Nothing else a person's browser reaches.
    if (caller?.kind === 'agent' && !url.pathname.startsWith('/api/') && url.pathname !== '/hook/permission') {
      return json(res, 403, { ok: false, error: 'a project token only opens the API and /mcp' })
    }
    const caught = (e: unknown) => {
      const status = e instanceof AccessError ? e.status : 400
      return json(res, status, { ok: false, error: (e as Error).message, ...(status === 401 ? { signIn: true } : {}), ...(e instanceof AccessError && e.ended ? { ended: true } : {}) })
    }

    // The config file the dashboard offers for download. It carries a token,
    // so it is the one response that must not be readable cross-origin: the
    // wildcard set above would otherwise let any page the human visits read the
    // credential and drive their browser through it.
    if ((url.pathname === '/mcp.json' || url.pathname === '/claude-hook.json') && req.method === 'GET') {
      res.removeHeader('access-control-allow-origin')
      // Which project's config. The dashboard always names one; without a name
      // the answer is the project it is showing, which is the only guess that
      // cannot surprise anybody.
      const asked = url.searchParams.get('project')
      const project = asked
        ? (repo.getProject(asked) ?? namedProject(caller as Caller, asked))
        : activeProjectFor(caller as Caller)
      if (!project) return json(res, 404, { error: 'no such project' })
      // The token is the project's credential: it goes to its members, and to no
      // one who merely knows its name.
      const mine = roleFor(caller as Caller, project.id)
      if (mine === null) return json(res, 403, { error: 'you are not in that project' })
      if (mine === 'reporter') return json(res, 403, { error: 'a reporter files and follows tickets; the connection file is for the team' })
      // A person's own connector once accounts exist, so what their agents ask comes
      // back to them; the shared project token before that.
      const token = caller?.kind === 'account' ? asks.connectorToken(caller.account.id, project.id) : project.token
      const hook = url.pathname === '/claude-hook.json'
      const body = JSON.stringify((hook ? hookConfig : mcpConfig)(token, req.headers), null, 2) + '\n'
      res.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        'content-length': Buffer.byteLength(body),
        'content-disposition': `attachment; filename="${hook ? 'claude-hook.json' : '.mcp.json'}"`,
        'cache-control': 'no-store',
      })
      return res.end(body)
    }

    // Claude Code's permission prompt, forwarded by a hook. The agent's token says
    // whose it is; the answer comes from that person in the app. Three outcomes, and
    // the third matters as much as the others: allow, deny, or — when nobody answers
    // in time — an empty answer, which is "no decision" and leaves Claude Code to
    // ask in the terminal as if the hook were not there. The request is marked
    // expired so the app never offers a button that no longer does anything.
    if (url.pathname === '/hook/permission' && req.method === 'POST') {
      res.removeHeader('access-control-allow-origin')
      if (caller?.kind !== 'agent' && caller?.kind !== 'open') return json(res, 403, { error: 'a connector token is needed' })
      let event: any
      try {
        event = await readJson(req, 256 * 1024)
      } catch (e) {
        return json(res, 400, { error: (e as Error).message })
      }
      const projectId = caller.kind === 'agent' ? caller.projectId : repo.activeProject().id
      const owner = caller.kind === 'agent' ? caller.accountId : null
      const input = event?.tool_input ?? {}
      const detail = typeof input.command === 'string' ? input.command : JSON.stringify(input)
      const ask = asks.createAsk({
        projectId, accountId: owner, kind: 'permission', title: `Allow ${String(event?.tool_name ?? 'a tool')}?`,
        detail: `${detail.slice(0, 1500)}${event?.cwd ? `\n\nin ${String(event.cwd)}` : ''}`, options: ['Allow', 'Deny'], ttlSeconds: HOOK_WAIT_S + 5,
      })
      pushState()
      const done = await asks.waitForAnswer(ask.id, HOOK_WAIT_S * 1000)
      if (!done || done.status !== 'answered') {
        asks.expireAsk(ask.id)
        pushState()
        return json(res, 200, {})
      }
      const allowed = /^(allow|yes|ok|approve)/i.test((done.answer ?? '').trim())
      return json(res, 200, {
        hookSpecificOutput: {
          hookEventName: 'PermissionRequest',
          decision: allowed ? { behavior: 'allow' } : { behavior: 'deny', message: `Denied from the Atelier app${done.answer && !/^deny/i.test(done.answer) ? `: ${done.answer}` : '.'}` },
        },
      })
    }

    // The extension itself, so setting it up does not need a checkout — which a
    // container does not have. Not a secret: it is the same files a checkout
    // holds, and the CORS wildcard above is therefore harmless here.
    // A project as a file. Unlike the extension this is secret — assets, and
    // possibly text typed while recording — so it takes the same treatment as the
    // MCP config: no CORS header, and a page in the browser cannot read it.
    if (url.pathname === '/project.zip' && req.method === 'GET') {
      res.removeHeader('access-control-allow-origin')
      const asked = url.searchParams.get('project') ?? ''
      const project = repo.getProject(asked) ?? namedProject(caller as Caller, asked)
      if (!project) return json(res, 404, { error: 'no such project' })
      // The whole project as a file, typed values included on request: the settings
      // page is where it is offered, so it is an admin's.
      if (roleFor(caller as Caller, project.id) !== 'admin') return json(res, 403, { error: 'only a project admin can export a project' })
      const on = (k: string) => url.searchParams.get(k) === '1'
      try {
        const built = exportProject(
          project.id,
          { workflows: on('workflows'), assets: on('assets'), stats: on('stats'), values: on('values') },
          { version: VERSION },
        )
        log(`export ${project.slug} ${built.body.length}b`)
        res.writeHead(200, {
          'content-type': 'application/zip',
          'content-length': built.body.length,
          'content-disposition': `attachment; filename="${built.filename}"`,
          'cache-control': 'no-store',
        })
        return res.end(built.body)
      } catch (e) {
        return json(res, e instanceof PackError ? 400 : 500, { error: (e as Error).message })
      }
    }

    // A project file coming in: the raw zip as the body. `inspect` reads it and
    // says what is inside without writing a thing; `import` makes a new project.
    // The custom header is the guard — it is not in the CORS allow-list above, so
    // a page in the browser cannot get a preflight past it, and only this
    // dashboard can send the request.
    if (url.pathname === '/project-import' && req.method === 'POST') {
      res.removeHeader('access-control-allow-origin')
      if (req.headers['x-atelier-ui'] !== '1') return json(res, 403, { error: 'this must come from the dashboard' })
      try {
        if (caller) mayMakeProjects(caller)
        const data = await readBuffer(req, MAX_IMPORT_BYTES)
        if (url.searchParams.get('mode') === 'inspect') return json(res, 200, { pack: inspectPack(data, caller?.kind === 'account' ? caller.account.id : undefined) })
        const on = (k: string) => url.searchParams.get(k) !== '0'
        const result = importPack(data, {
          workflows: on('workflows'), assets: on('assets'), stats: on('stats'),
          name: url.searchParams.get('name') ?? undefined,
          // Whoever brings a project in is its admin; with no accounts there is nobody to be.
          owner: caller?.kind === 'account' ? caller.account.id : undefined,
        })
        log(`import ${result.project.slug} ${JSON.stringify(result.imported)}`)
        pushState()
        return json(res, 200, {
          project: { id: result.project.id, name: result.project.name, slug: result.project.slug },
          imported: result.imported, needValues: result.needValues, notes: result.notes,
        })
      } catch (e) {
        return json(res, e instanceof PackError ? 400 : 500, { error: (e as Error).message })
      }
    }

    if (url.pathname === '/extension.zip' && req.method === 'GET') {
      const built = extensionZip()
      if (!built) {
        return json(res, 404, { error: 'this daemon has no extension bundled — run it from a checkout, or rebuild the image' })
      }
      res.writeHead(200, {
        'content-type': 'application/zip',
        'content-length': built.body.length,
        'content-disposition': `attachment; filename="atelier-extension-${built.version}.zip"`,
        'cache-control': 'no-store',
      })
      return res.end(built.body)
    }

    const icon = req.method === 'GET' ? iconFile(url.pathname) : null
    if (icon) {
      res.writeHead(200, { 'content-type': icon.type, 'content-length': icon.body.length, 'cache-control': 'public, max-age=86400' })
      return res.end(icon.body)
    }

    if (url.pathname === '/privacy' && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      return res.end(privacyHtml())
    }

    // Signing in with Google: there, and back.
    if ((url.pathname === '/auth/google/start' || url.pathname === '/auth/google/callback') && req.method === 'GET') {
      res.removeHeader('access-control-allow-origin')
      const who = caller?.kind === 'account' ? caller.account.id : null
      const origin = originFor(req.headers)
      const held = /(?:^|;\s*)atelier_google=([A-Za-z0-9_-]+)/.exec(req.headers.cookie ?? '')?.[1] ?? ''
      const step = url.pathname.endsWith('/start')
        ? startGoogle(url.searchParams, origin, who)
        : await finishGoogle(url.searchParams, held, who, log)
      // Lax, because coming back from Google is a navigation from another site.
      const secure = origin.startsWith('https:') ? '; Secure' : ''
      if (step.signIn) setSessionCookie(res, step.signIn)
      res.appendHeader('set-cookie', `atelier_google=${step.state ?? ''}; HttpOnly; SameSite=Lax; Path=/auth/google/; Max-Age=${step.state ? 600 : 0}${secure}`)
      res.setHeader('cache-control', 'no-store')
      res.setHeader('referrer-policy', 'no-referrer')
      if (step.page === 'app') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        return res.end(appPage(step.to))
      }
      res.writeHead(302, { location: step.to })
      return res.end()
    }

    if (isPagePath(url.pathname) && req.method === 'GET') {
      // The document carries this person's own data, so no other origin and no cache may have it.
      res.removeHeader('access-control-allow-origin')
      res.setHeader('cache-control', 'private, no-store')
      const status = statusFor(caller)
      const signedIn = Boolean(status.signedIn)
      // A project's own address: whoever is in it is shown it, and everybody else the same nothing.
      const named = signedIn && caller?.kind === 'account' ? PROJECT_PATH.exec(url.pathname) : null
      const wanted = named ? namedProject(caller as Caller, `${named[1]}/${named[2]}`) : null
      if (wanted && caller?.kind === 'account' && accounts.activeFor(caller.account.id)?.id !== wanted.id) {
        accounts.setActiveFor(caller.account.id, wanted.id)
        pushState()
      }
      const frame = signedIn ? (overview(caller as Caller) as { noProject?: boolean }) : null
      const noProject = Boolean(frame?.noProject)
      const here = signedIn ? activeProjectFor(caller as Caller) : null
      const elsewhere = pageRedirect(url, { accounts: status.accounts, signedIn, noProject, home: here ? projectPath(here) : '/' })
      if (elsewhere) {
        res.writeHead(302, { location: elsewhere })
        return res.end()
      }
      const html = dashboardHtml(VERSION, {
        status, frame,
        app: url.pathname === '/' || Boolean(wanted),
        path: url.pathname,
        missing: Boolean(named && !wanted),
        kind: url.pathname.startsWith('/account') ? 'account' : '',
      })
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'content-length': Buffer.byteLength(html),
      })
      return res.end(html)
    }

    if (url.pathname === '/events' && req.method === 'GET') {
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
      })
      const watching = caller as Caller
      res.write(`data: ${JSON.stringify(overview(watching))}\n\n`)
      watchers.set(res, { caller: watching, sessionId })
      // A comment frame every 25s keeps the connection off any idle timeout and
      // refreshes the uptime reading without a state change.
      const beat = setInterval(() => {
        // Its sign-in has ended: the page asks again, is refused, and shows the login.
        if (sessionId && !accounts.sessionLives(sessionId)) return res.end()
        try {
          res.write(`data: ${JSON.stringify(overview(watching))}\n\n`)
        } catch {
          clearInterval(beat)
        }
      }, 25_000)
      req.on('close', () => {
        clearInterval(beat)
        watchers.delete(res)
      })
      return
    }

    // A published APK arrives here. The address is the credential: one use, a few minutes,
    // for one project, and it was handed to somebody allowed to publish there.
    if (url.pathname.startsWith('/app-upload/') && (req.method === 'POST' || req.method === 'PUT')) {
      res.removeHeader('access-control-allow-origin')
      const secret = url.pathname.slice('/app-upload/'.length)
      if (!ticketFor(secret)) return json(res, 403, { ok: false, error: 'this upload address has expired or been used; ask for a new one' })
      try {
        const published = publish(secret, await readBuffer(req, MAX_APK))
        log(`published ${published.package} ${published.versionName} (${published.versionCode})`)
        pushState()
        return json(res, 200, { ok: true, result: published })
      } catch (e) {
        return json(res, 400, { ok: false, error: (e as Error).message })
      }
    }

    // A published APK or an app's icon, for the people on the app's project team.
    const stored = /^\/(apk|app-icon)\/([A-Za-z0-9-]+)$/.exec(url.pathname)
    if (stored && req.method === 'GET') {
      const release = stored[1] === 'apk' ? apps.getRelease(stored[2]!) : null
      const app = apps.getApp(release ? release.appId : stored[2]!)
      const sha = stored[1] === 'apk' ? release?.sha256 : app?.iconSha
      if (!app || !sha || !existsSync(appFile(sha))) return json(res, 404, { error: 'not found' })
      if (!isTeam(roleFor(caller as Caller, app.projectId))) return json(res, 403, { error: 'you are not on that project\'s team' })
      res.writeHead(200, {
        'content-type': release ? 'application/vnd.android.package-archive' : app.iconMime ?? 'image/png',
        'content-length': statSync(appFile(sha)).size,
        'x-content-type-options': 'nosniff',
        'cache-control': 'private, max-age=31536000, immutable',
        ...(release ? { 'content-disposition': `attachment; filename="${app.package}-${release.versionCode}.apk"` } : {}),
      })
      return createReadStream(appFile(sha)).pipe(res)
    }

    // Blob bytes, so the dashboard can show what was actually captured.
    if (url.pathname.startsWith('/asset/') && req.method === 'GET') {
      const asset = repo.getAsset(url.pathname.slice('/asset/'.length))
      if (!asset) return json(res, 404, { error: 'no such asset' })
      // Looked up by id across every project, so the project's own members are the
      // only people it is for.
      const owner = accounts.projectOf('asset', asset.id)
      const seen = owner ? roleFor(caller as Caller, owner) : null
      if (!owner || seen === null) return json(res, 403, { error: 'you are not in that project' })
      // A reporter reaches the screenshots and files on tickets they filed, and no other asset.
      if (seen === 'reporter' && !(caller?.kind === 'account' && tickets.reporterOwnsAsset(asset.id, caller.account.id))) {
        return json(res, 403, { error: 'you can see the screenshots and files on your own tickets' })
      }
      const path = blobPath(asset.sha256)
      if (!existsSync(path)) return json(res, 404, { error: 'blob missing' })
      const bytes = readFileSync(path)
      // A file that came from somewhere else — an upload, or a project file — is
      // served from the dashboard's own origin, where a page could run script
      // with the dashboard's reach. Sniffing is off, and anything that can carry
      // script is sandboxed, which still lets an image or a PDF display.
      const active = /^(text\/html|application\/xhtml|image\/svg|text\/xml|application\/xml|text\/javascript|application\/javascript)/i
      res.writeHead(200, {
        'content-type': asset.mime,
        'content-length': bytes.byteLength,
        'cache-control': 'public, max-age=31536000, immutable',
        'x-content-type-options': 'nosniff',
        ...(active.test(asset.mime) ? { 'content-security-policy': 'sandbox' } : {}),
      })
      return res.end(bytes)
    }

    // Artifact upload from the extension: raw body, metadata in headers, so
    // there is no multipart parser to maintain.
    if (url.pathname === '/upload' && req.method === 'POST') {
      try {
        const data = await readBuffer(req)
        const jobId = String(req.headers['x-atelier-job'] ?? '') || null
        const mime = String(req.headers['x-atelier-mime'] ?? 'application/octet-stream')
        const prompt = req.headers['x-atelier-prompt']
          ? Buffer.from(String(req.headers['x-atelier-prompt']), 'base64').toString('utf-8')
          : null
        const job = jobId ? repo.getJob(jobId) : null
        // An upload lands in the project of the job it belongs to, else the
        // uploader's own: say which, and check they are in it.
        const into = job?.projectId ?? activeProjectFor(caller as Caller)?.id
        const upRole = into ? roleFor(caller as Caller, into) : null
        if (!into || upRole === null) return json(res, 403, { error: 'you are not in that project' })
        if (upRole === 'reporter') return json(res, 403, { error: 'a reporter cannot upload files; attach a screenshot to a ticket' })
        const asset = repo.withProject(into, () => assets.store(data, {
          mime,
          jobId,
          workflowName: job?.workflowName ?? null,
          // Prefer the actual prompt input over a JSON dump of every input:
          // this string is what the dashboard shows and what makes an asset
          // findable months later.
          prompt:
            prompt ??
            (job ? (job.inputs.prompt ?? job.inputs.subject ?? JSON.stringify(job.inputs)) : null),
          tags: [],
        }))
        if (jobId) repo.addJobEvent(jobId, 'asset', { assetId: asset.id, bytes: asset.bytes })
        log(`upload ${asset.id} ${asset.mime} ${asset.bytes}b`)
        pushState()
        return json(res, 200, { asset })
      } catch (e) {
        return json(res, 400, { error: (e as Error).message })
      }
    }

    // The account routes (sign in, members, invites, a person's own project list)
    // exist only once there are accounts — except the few that create the first.
    const accountRoute = accountRoutes[url.pathname]
    const accountPath = accountRoute && (accountsOn || accessFor(url.pathname) === 'public')
    const route = accountPath ? undefined : routes[url.pathname]
    if ((accountPath || route) && req.method === 'POST') {
      try {
        const body = await readJson(req, url.pathname === '/api/tickets.create' ? TICKET_BODY : undefined)
        const who: Caller = caller ?? { kind: 'open' }
        // Who may do this, and in which project. Refused before the handler runs,
        // so no route has to remember to check.
        const { scope } = authorize(url.pathname, body, who)
        // Awaited: a route may be asynchronous (exploring waits on a browser). Its
        // project is read before its first await, so the scope ending here is fine.
        const result = await repo.withProject(scope, () => {
          if (!accountRoute || !accountPath) return route!(body, deps, who)
          const ctx: Ctx = {
            caller: who,
            remote: req.socket.remoteAddress ?? '',
            sessionId,
            wantsToken: tokenClient,
            origin: originFor(req.headers),
            startSession: (secret) => {
              if (!tokenClient) setSessionCookie(res, secret)
            },
            endSession: () => res.setHeader('set-cookie', `${SESSION_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`),
          }
          return accountRoute(body, deps, ctx)
        })
        // The first account switches the gate on. A browser that connected while
        // the daemon was open has no person behind it, so it is sent away to sign in.
        if (url.pathname === '/api/auth.setup') for (const c of hub.connected()) c.socket.close(4001, 'accounts are on — sign in')
        // Anything that changed state has to reach the dashboard and the side
        // panel now, not on the next heartbeat.
        if (mutates(url.pathname)) pushState()
        return json(res, 200, { ok: true, result })
      } catch (e) {
        log(`api error ${url.pathname}: ${(e as Error).message}`)
        return caught(e)
      }
    }

    return json(res, 404, { error: 'not found' })
  })

  const wss = new WebSocketServer({ server, path: '/ws' })
  wss.on('connection', (socket: WebSocket) => {
    let client: ReturnType<Hub['register']> | null = null

    socket.on('message', (raw) => {
      let msg: ClientMsg
      try {
        msg = JSON.parse(String(raw)) as ClientMsg
      } catch {
        return
      }

      if (msg.t === 'hello') {
        // Once accounts exist a browser is somebody's: it says whose by presenting
        // a session, and is turned away without one. Everything it later saves
        // goes into that person's project.
        let accountId: string | null = null
        let sessionId: string | null = null
        if (accounts.accountsExist()) {
          const found = accounts.sessionForAccess(String(msg.session ?? ''))
          if (!found) {
            log(`extension refused: ${msg.label} is not signed in`)
            socket.close(4001, 'sign in')
            return
          }
          accountId = found.account.id
          sessionId = found.sessionId
        }
        client = hub.register(socket, msg)
        client.accountId = accountId
        client.sessionId = sessionId
        log(`extension connected: ${msg.label} (${msg.profileId.slice(0, 8)})`)
        hub.send(client, { t: 'hello.ok', serverVersion: VERSION })
        runner.onClientConnected()
        pushState()
        return
      }
      if (msg.t === 'ping') {
        // A connection outlives the token it opened with, and not the sign-in behind it.
        if (client?.sessionId) {
          if (accounts.sessionLives(client.sessionId)) accounts.keepSession(client.sessionId)
          else socket.close(4001, 'sign in')
        }
        return
      }
      if (!client) return // everything else requires a hello first
      if (msg.t === 'state.request') {
        pushState()
        return
      }
      const scope = clientScope(client)
      if (scope === 'none') return // belongs to no project, so there is nowhere to put anything
      if (msg.t === 'explore.state') {
        repo.withProject(scope, () => hub.dispatch(msg, client!))
        pushState()
        return
      }
      repo.withProject(scope, () => hub.dispatch(msg, client!))
    })

    socket.on('close', () => {
      hub.drop(socket)
      log('extension disconnected')
      pushState()
    })
    socket.on('error', () => hub.drop(socket))
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, BIND, resolve)
  })

  writeFileSync(PORT_FILE, String(port))
  log(`atelierd ${VERSION} listening on ${BIND}:${port}`)
  log(`mcp endpoint at http://127.0.0.1:${port}/mcp — config at /mcp.json`)

  /**
   * A parked job notifies once. If the browser was shut, or the notification
   * was swiped past, nobody hears about it again and the job waits forever —
   * which reads to the human as Atelier having lost their work. Say it again
   * while it is still waiting.
   */
  const escalations = setInterval(() => {
    try {
      runner.escalateStaleBlocks()
    } catch (e) {
      log('escalation sweep failed', e)
    }
  }, 60_000)
  escalations.unref?.()

  return {
    port,
    close: () => {
      clearInterval(escalations)
      wss.close()
      server.close()
    },
  }
}

// Entry point when run directly (dist/daemon.js).
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  startDaemon().catch((e) => {
    log(`fatal: ${e.message}`)
    process.exit(1)
  })
}
