/**
 * The app store: versions published to a project, the phones signed in, and what
 * was asked to be installed on them.
 *
 * An agent publishes by uploading the file to an address this hands out, because an
 * APK is far too large to travel inside a tool call and the daemon cannot read the
 * agent's disk. A phone keeps one request open (`devices.sync`) which answers as
 * soon as something changes, and that is how a new version reaches it.
 */
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import * as repo from '../db/repo.ts'
import * as accounts from '../db/accounts.ts'
import * as store from '../db/apps.ts'
import { APPS_DIR, appFile } from '../paths.ts'
import { nowIso } from '../db/index.ts'
import { readApk } from '../core/apk.ts'
import { isTeam } from '../core/auth.ts'
import { noticesFor } from './notifications.ts'
import type { Caller, Ctx } from './accounts.ts'

export const MAX_APK = 512 * 1024 * 1024
const TICKET_MINUTES = 15
/** A phone that has not asked for this long is shown as offline. */
const ONLINE_MS = 90_000
const MAX_WAIT = 50

const missing = (name: string) => {
  throw new Error(`${name} is required`)
}

/* -------------------------------------------------------------- changes */

let seq = Date.now()
const waiting = new Set<() => void>()
/** Wakes every phone that is waiting, whatever it was that changed. */
export function changed(): void {
  seq++
  for (const wake of [...waiting]) wake()
}
function nextChange(since: number, seconds: number): Promise<void> {
  if (since !== seq || seconds <= 0) return Promise.resolve()
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer)
      waiting.delete(done)
      resolve()
    }
    const timer = setTimeout(done, seconds * 1000)
    timer.unref()
    waiting.add(done)
  })
}

/* ---------------------------------------------------------------- views */

const iconUrl = (a: store.App) => (a.iconSha ? `/app-icon/${a.id}?v=${a.iconSha.slice(0, 8)}` : null)
const releaseView = (r: store.Release) => ({
  releaseId: r.id, versionCode: r.versionCode, versionName: r.versionName, notes: r.notes, bytes: r.bytes,
  minSdk: r.minSdk, publishedBy: r.publishedBy, createdAt: r.createdAt,
})
const deviceView = (d: store.Device) => ({
  id: d.id, name: d.name, model: d.model, sdk: d.sdk, lastSeen: d.lastSeen,
  online: Date.now() - Date.parse(d.lastSeen) < ONLINE_MS,
})

function appView(a: store.App, devices: store.Device[]) {
  const latest = store.latestOf(a.id)
  return {
    id: a.id, package: a.package, name: a.name, description: a.description, icon: iconUrl(a), updatedAt: a.updatedAt,
    latest: latest ? releaseView(latest) : null,
    devices: devices.map((d) => {
      const installed = d.installed[a.package] ?? null
      const install = store.installsOn(d.id).find((i) => i.appId === a.id) ?? null
      return {
        deviceId: d.id,
        installed,
        update: Boolean(installed && latest && latest.versionCode > installed.versionCode),
        install: install ? { id: install.id, status: install.status, error: install.error, versionCode: install.versionCode } : null,
      }
    }),
  }
}

/* ------------------------------------------------------------ who may see */

/** The phones this caller may put apps on: their own, an agent's owner's, or for a
 *  shared project token those of the people in the project. */
function devicesFor(caller: Caller | undefined): store.Device[] {
  if (caller?.kind === 'account') return store.devicesOf(caller.account.id)
  if (caller?.kind !== 'agent') return []
  if (caller.accountId) return store.devicesOf(caller.accountId)
  return accounts.membersOf(caller.projectId).filter((m) => isTeam(m.role)).flatMap((m) => store.devicesOf(m.id))
}

function whoName(caller: Caller | undefined): string {
  if (caller?.kind === 'account') return caller.account.name
  if (caller?.kind !== 'agent') return 'Someone'
  const owner = caller.accountId ? accounts.getAccount(caller.accountId) : null
  return owner ? `${owner.name}'s agent` : 'An agent'
}

function appIn(projectId: string, key: unknown): store.App {
  const app = store.findApp(projectId, String(key || missing('app')))
  if (!app) throw new Error(`no such app: ${String(key)}`)
  return app
}

/* ------------------------------------------------------------ publishing */

interface Ticket { projectId: string; by: string; name: string; notes: string; description: string; expires: number }
const tickets = new Map<string, Ticket>()

export const ticketFor = (secret: string): Ticket | null => {
  const t = tickets.get(secret)
  return t && t.expires > Date.now() ? t : null
}

function keep(data: Buffer): string {
  const sha = createHash('sha256').update(data).digest('hex')
  const path = appFile(sha)
  if (!existsSync(path)) {
    mkdirSync(APPS_DIR, { recursive: true })
    writeFileSync(`${path}.part`, data)
    renameSync(`${path}.part`, path)
  }
  return sha
}
function forget(shas: Array<string | null>): void {
  for (const sha of shas) if (sha && !store.fileInUse(sha) && existsSync(appFile(sha))) unlinkSync(appFile(sha))
}

/** Take an uploaded APK as a new app, or a new version of one. Refuses what a phone would. */
export function publish(secret: string, data: Buffer) {
  const ticket = ticketFor(secret)
  if (!ticket) throw new Error('this upload address has expired or been used; ask for a new one')
  const apk = readApk(data)
  const existing = store.findApp(ticket.projectId, apk.package)
  const app = existing && existing.package === apk.package ? existing : null
  if (app) {
    if (app.signer !== apk.signer) {
      throw new Error(`this APK is signed with a different key from the earlier versions of ${apk.package}, so phones would refuse the update. Build every version with the same keystore`)
    }
    const latest = store.latestOf(app.id)
    if (latest && apk.versionCode <= latest.versionCode) {
      throw new Error(`versionCode ${apk.versionCode} is not newer than the published ${latest.versionCode}. Raise versionCode and build again`)
    }
  }
  const sha = keep(data)
  const icon = apk.icon ? { sha: keep(apk.icon.data), mime: apk.icon.mime } : null
  const oldIcon = app?.iconSha ?? null
  const saved = app ?? store.addApp({
    projectId: ticket.projectId, package: apk.package, name: ticket.name || apk.label || apk.package,
    description: ticket.description, iconSha: icon?.sha ?? null, iconMime: icon?.mime ?? null, signer: apk.signer,
  })
  if (app) {
    store.saveApp({
      ...app, name: ticket.name || app.name, description: ticket.description || app.description,
      iconSha: icon?.sha ?? app.iconSha, iconMime: icon?.mime ?? app.iconMime, updatedAt: nowIso(),
    })
  }
  const release = store.addRelease({
    appId: saved.id, versionCode: apk.versionCode, versionName: apk.versionName, notes: ticket.notes, sha256: sha,
    bytes: data.byteLength, minSdk: apk.minSdk, targetSdk: apk.targetSdk, publishedBy: ticket.by,
  })
  tickets.delete(secret)
  if (oldIcon !== icon?.sha) forget([oldIcon])
  changed()
  return { app: store.getApp(saved.id)!.name, package: apk.package, versionCode: release.versionCode, versionName: release.versionName }
}

/* --------------------------------------------------------------- routes */

export const appRoutes: Record<string, (body: any, deps: any, caller?: Caller) => unknown> = {
  '/api/apps.list': (_b, _d, caller) => {
    const devices = devicesFor(caller)
    return { apps: store.appsOf(repo.activeProject().id).map((a) => appView(a, devices)), devices: devices.map(deviceView) }
  },

  '/api/apps.get': (b, _d, caller) => {
    const app = appIn(repo.activeProject().id, b?.app ?? b?.id)
    const devices = devicesFor(caller)
    return { ...appView(app, devices), releases: store.releasesOf(app.id).map(releaseView), allDevices: devices.map(deviceView) }
  },

  /** A one-time address to send the APK to. */
  '/api/apps.upload': (b, _d, caller) => {
    for (const [k, t] of tickets) if (t.expires <= Date.now()) tickets.delete(k)
    const secret = randomBytes(24).toString('base64url')
    tickets.set(secret, {
      projectId: repo.activeProject().id, by: whoName(caller),
      name: String(b?.name ?? '').trim().slice(0, 80), notes: String(b?.notes ?? '').trim().slice(0, 4000),
      description: String(b?.description ?? '').trim().slice(0, 4000), expires: Date.now() + TICKET_MINUTES * 60_000,
    })
    return { path: `/app-upload/${secret}`, expiresInMinutes: TICKET_MINUTES }
  },

  '/api/apps.delete': (b) => {
    const app = appIn(repo.activeProject().id, b?.app ?? b?.id)
    const files = [app.iconSha, ...store.releasesOf(app.id).map((r) => r.sha256)]
    store.removeApp(app.id)
    forget(files)
    changed()
    return { deleted: app.name }
  },

  '/api/devices.list': (_b, _d, caller) => ({ devices: devicesFor(caller).map(deviceView) }),

  '/api/devices.remove': (b, _d, caller) => {
    const device = devicesFor(caller).find((d) => d.id === b?.id)
    if (!device) throw new Error('no such device')
    store.removeDevice(device.id)
    changed()
    return { removed: device.name }
  },

  '/api/installs.create': (b, _d, caller) => {
    const app = appIn(repo.activeProject().id, b?.app)
    const releases = store.releasesOf(app.id)
    const release = b?.version === undefined || b.version === ''
      ? releases[0]
      : releases.find((r) => r.id === b.version || String(r.versionCode) === String(b.version) || r.versionName === String(b.version))
    if (!release) throw new Error(`${app.name} has no version ${String(b?.version ?? '')}`)
    const devices = devicesFor(caller)
    if (!devices.length) throw new Error('no device is signed in yet. Sign in to the mobile app on the phone first')
    const key = String(b?.device ?? '').toLowerCase()
    const hit = key ? devices.filter((d) => d.id === b.device || d.name.toLowerCase() === key) : devices
    if (hit.length !== 1) throw new Error(`${hit.length ? 'which device' : 'no such device'}? ${devices.map((d) => `${d.name} (${d.id})`).join(', ')}`)
    const device = hit[0]!
    if (device.sdk && device.sdk < release.minSdk) throw new Error(`${device.name} runs an Android version older than this app supports`)
    const installed = device.installed[app.package]
    if (installed && installed.versionCode > release.versionCode) {
      throw new Error(`${device.name} has a newer version (${installed.versionName}); uninstall it there first`)
    }
    const install = store.request(device.id, app.id, release.id, whoName(caller))
    changed()
    return { install: { id: install.id, app: app.name, versionName: release.versionName, device: device.name, status: install.status, online: deviceView(device).online } }
  },

  '/api/installs.list': (_b, _d, caller) => {
    const project = repo.activeProject().id
    return {
      installs: devicesFor(caller).flatMap((d) => store.installsOn(d.id)
        .filter((i) => store.getApp(i.appId)?.projectId === project)
        .map((i) => ({ id: i.id, app: i.appName, package: i.package, versionName: i.versionName, device: d.name, status: i.status, error: i.error, updatedAt: i.updatedAt }))),
    }
  },

  '/api/installs.cancel': (b, _d, caller) => {
    const install = store.getInstall(String(b?.id ?? missing('id')))
    if (!install || !devicesFor(caller).some((d) => d.id === install.deviceId)) throw new Error('no such install')
    if (!(store.ACTIVE as readonly string[]).includes(install.status)) return { cancelled: false, status: install.status }
    store.setInstall(install.id, 'cancelled')
    changed()
    return { cancelled: true }
  },
}

/** Every app in every project this person is on the team of. */
function shelf(accountId: string) {
  return accounts.projectsOf(accountId)
    .filter(({ role }) => isTeam(role))
    .flatMap(({ project }) => store.appsOf(project.id).map((app) => ({ app, project: project.name, projectId: project.id })))
}

/**
 * The phone's one call: here is what I have and how my installs went; tell me what
 * there is. With `wait`, it is answered only when something has changed since
 * `since`, or after that many seconds.
 */
export async function deviceSync(b: any, _deps: unknown, ctx: Ctx) {
  if (ctx.caller.kind !== 'account') throw new Error('this is for the mobile app')
  const accountId = ctx.caller.account.id
  const id = String(b?.device?.id ?? missing('device.id')).slice(0, 80)

  const installed = b?.installed && typeof b.installed === 'object' ? (b.installed as store.Device['installed']) : undefined
  const about = {
    id, accountId, name: String(b.device.name ?? '').slice(0, 80) || 'Phone',
    model: String(b.device.model ?? '').slice(0, 80), sdk: Number(b.device.sdk) || 0,
  }
  const before = store.getDevice(id)
  const device = store.seen({ ...about, ...(installed ? { installed } : {}) })

  let moved = !before || JSON.stringify(before.installed) !== JSON.stringify(device.installed)
  for (const r of Array.isArray(b?.results) ? b.results : []) {
    const install = store.getInstall(String(r?.id))
    if (!install || install.deviceId !== id || install.status === 'cancelled') continue
    if (!(store.STATUSES as readonly string[]).includes(r.status)) continue
    store.setInstall(install.id, r.status, String(r.error ?? ''))
    moved = true
  }
  // What the phone says is installed settles a request, however it got there.
  for (const i of store.installsOn(id)) {
    const have = device.installed[i.package]
    if ((store.ACTIVE as readonly string[]).includes(i.status) && have && have.versionCode >= i.versionCode) {
      store.setInstall(i.id, 'installed')
      moved = true
    }
  }
  // An app whose package carries only vector icons gets the picture the phone drew.
  for (const icon of Array.isArray(b?.icons) ? b.icons.slice(0, 20) : []) {
    const data = Buffer.from(String(icon?.base64 ?? ''), 'base64')
    if (!data.length || data.length > 512 * 1024 || data.subarray(1, 4).toString() !== 'PNG') continue
    for (const { app } of shelf(accountId)) {
      if (app.package !== icon.package || app.iconSha) continue
      store.saveApp({ ...app, iconSha: keep(data), iconMime: 'image/png' })
      moved = true
    }
  }
  if (moved) changed()

  const since = typeof b?.since === 'number' ? b.since : 0
  await nextChange(since, Math.min(MAX_WAIT, Number(b?.wait) || 0))

  // Read again after the wait: the person may have left a project or the phone been removed.
  const now = store.getDevice(id)
  if (!now || now.accountId !== accountId) return { seq, removed: true, apps: [], installs: [], notifications: [] }
  store.seen({ ...about })
  return {
    seq,
    apps: shelf(accountId).flatMap(({ app, project, projectId }) => {
      const releases = store.releasesOf(app.id)
      if (!releases[0]) return []
      return [{
        id: app.id, package: app.package, name: app.name, description: app.description, project, projectId, icon: iconUrl(app),
        latest: releaseView(releases[0]), versions: releases.slice(0, 10).map(releaseView),
      }]
    }),
    installs: store.installsOn(id).map((i) => ({
      id: i.id, appId: i.appId, package: i.package, releaseId: i.releaseId, versionCode: i.versionCode,
      versionName: i.versionName, status: i.status, error: i.error,
    })),
    notifications: noticesFor(accountId, { unread: true }),
  }
}
