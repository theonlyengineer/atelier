/** The app store's tables: apps, their versions, devices, and what was asked to be installed where. */
import { randomUUID } from 'node:crypto'
import { open, nowIso } from './index.ts'

export interface App {
  id: string; projectId: string; package: string; name: string; description: string
  iconSha: string | null; iconMime: string | null; signer: string; createdAt: string; updatedAt: string
}
export interface Release {
  id: string; appId: string; versionCode: number; versionName: string; notes: string; sha256: string
  bytes: number; minSdk: number; targetSdk: number; publishedBy: string; createdAt: string
}
export interface Device {
  id: string; accountId: string; name: string; model: string; sdk: number
  installed: Record<string, { versionCode: number; versionName: string }>; createdAt: string; lastSeen: string
}
export const ACTIVE = ['queued', 'downloading', 'confirm'] as const
export const STATUSES = [...ACTIVE, 'installed', 'failed', 'cancelled'] as const
export interface Install {
  id: string; deviceId: string; appId: string; releaseId: string; status: string; error: string
  requestedBy: string; createdAt: string; updatedAt: string; versionCode: number; versionName: string
  package: string; appName: string
}

const toApp = (r: any): App => ({
  id: r.id, projectId: r.project_id, package: r.package, name: r.name, description: r.description,
  iconSha: r.icon_sha, iconMime: r.icon_mime, signer: r.signer, createdAt: r.created_at, updatedAt: r.updated_at,
})
const toRelease = (r: any): Release => ({
  id: r.id, appId: r.app_id, versionCode: Number(r.version_code), versionName: r.version_name, notes: r.notes,
  sha256: r.sha256, bytes: Number(r.bytes), minSdk: Number(r.min_sdk), targetSdk: Number(r.target_sdk),
  publishedBy: r.published_by, createdAt: r.created_at,
})
const toDevice = (r: any): Device => ({
  id: r.id, accountId: r.account_id, name: r.name, model: r.model, sdk: Number(r.sdk),
  installed: JSON.parse(r.installed), createdAt: r.created_at, lastSeen: r.last_seen,
})
const toInstall = (r: any): Install => ({
  id: r.id, deviceId: r.device_id, appId: r.app_id, releaseId: r.release_id, status: r.status, error: r.error,
  requestedBy: r.requested_by, createdAt: r.created_at, updatedAt: r.updated_at,
  versionCode: Number(r.version_code), versionName: r.version_name, package: r.package, appName: r.name,
})

export const appsOf = (projectId: string): App[] =>
  open().prepare(`SELECT * FROM app WHERE project_id = ? ORDER BY updated_at DESC, name`).all(projectId).map(toApp)
export const getApp = (id: string): App | null => {
  const r = open().prepare(`SELECT * FROM app WHERE id = ?`).get(id)
  return r ? toApp(r) : null
}
/** By id, package or name, within a project: whichever a person or an agent has to hand. */
export function findApp(projectId: string, key: string): App | null {
  const apps = appsOf(projectId)
  const k = key.trim().toLowerCase()
  return apps.find((a) => a.id === key) ?? apps.find((a) => a.package.toLowerCase() === k) ?? apps.find((a) => a.name.toLowerCase() === k) ?? null
}
export const releasesOf = (appId: string): Release[] =>
  open().prepare(`SELECT * FROM app_release WHERE app_id = ? ORDER BY version_code DESC`).all(appId).map(toRelease)
export const latestOf = (appId: string): Release | null => releasesOf(appId)[0] ?? null
export const getRelease = (id: string): Release | null => {
  const r = open().prepare(`SELECT * FROM app_release WHERE id = ?`).get(id)
  return r ? toRelease(r) : null
}

export function addApp(a: Omit<App, 'id' | 'createdAt' | 'updatedAt'>): App {
  const id = randomUUID()
  const at = nowIso()
  open().prepare(`INSERT INTO app (id, project_id, package, name, description, icon_sha, icon_mime, signer, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, a.projectId, a.package, a.name, a.description, a.iconSha, a.iconMime, a.signer, at, at)
  return getApp(id)!
}
export function saveApp(a: App): void {
  open().prepare(`UPDATE app SET name = ?, description = ?, icon_sha = ?, icon_mime = ?, updated_at = ? WHERE id = ?`)
    .run(a.name, a.description, a.iconSha, a.iconMime, a.updatedAt, a.id)
}
export function addRelease(r: Omit<Release, 'id' | 'createdAt'>): Release {
  const id = randomUUID()
  open().prepare(`INSERT INTO app_release (id, app_id, version_code, version_name, notes, sha256, bytes, min_sdk, target_sdk, published_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, r.appId, r.versionCode, r.versionName, r.notes, r.sha256, r.bytes, r.minSdk, r.targetSdk, r.publishedBy, nowIso())
  return getRelease(id)!
}
export const removeApp = (id: string): void => void open().prepare(`DELETE FROM app WHERE id = ?`).run(id)
/** Whether any version anywhere still uses a stored file, as its package or its icon. */
export const fileInUse = (sha: string): boolean =>
  Boolean(open().prepare(`SELECT 1 FROM app_release WHERE sha256 = ? UNION SELECT 1 FROM app WHERE icon_sha = ?`).get(sha, sha))
export const filesOfProject = (projectId: string): string[] =>
  (open().prepare(`SELECT r.sha256 AS s FROM app_release r JOIN app a ON a.id = r.app_id WHERE a.project_id = ? UNION SELECT icon_sha FROM app WHERE project_id = ? AND icon_sha IS NOT NULL`).all(projectId, projectId) as Array<{ s: string }>).map((r) => r.s)

export const getDevice = (id: string): Device | null => {
  const r = open().prepare(`SELECT * FROM device WHERE id = ?`).get(id)
  return r ? toDevice(r) : null
}
export const devicesOf = (accountId: string): Device[] =>
  open().prepare(`SELECT * FROM device WHERE account_id = ? ORDER BY last_seen DESC`).all(accountId).map(toDevice)

/** A phone reporting in. One that another person has signed into moves to them, and forgets what was queued. */
export function seen(d: Omit<Device, 'createdAt' | 'lastSeen' | 'installed'> & { installed?: Device['installed'] }): Device {
  const at = nowIso()
  const was = getDevice(d.id)
  if (was && was.accountId !== d.accountId) removeDevice(d.id)
  const installed = JSON.stringify(d.installed ?? was?.installed ?? {})
  open().prepare(`INSERT INTO device (id, account_id, name, model, sdk, installed, created_at, last_seen) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (id) DO UPDATE SET name = excluded.name, model = excluded.model, sdk = excluded.sdk, installed = excluded.installed, last_seen = excluded.last_seen`)
    .run(d.id, d.accountId, d.name, d.model, d.sdk, installed, at, at)
  return getDevice(d.id)!
}
export const removeDevice = (id: string): void => void open().prepare(`DELETE FROM device WHERE id = ?`).run(id)

const INSTALLS = `SELECT i.*, r.version_code, r.version_name, a.package, a.name FROM app_install i JOIN app_release r ON r.id = i.release_id JOIN app a ON a.id = i.app_id`

/** The latest request for each app on a device. */
export function installsOn(deviceId: string): Install[] {
  return open().prepare(`${INSTALLS} WHERE i.device_id = ? ORDER BY i.updated_at DESC`).all(deviceId).map(toInstall)
}
export const getInstall = (id: string): Install | null => {
  const r = open().prepare(`${INSTALLS} WHERE i.id = ?`).get(id)
  return r ? toInstall(r) : null
}
/** One request per app per device: asking again replaces what was there. */
export function request(deviceId: string, appId: string, releaseId: string, by: string): Install {
  open().prepare(`DELETE FROM app_install WHERE device_id = ? AND app_id = ?`).run(deviceId, appId)
  const id = randomUUID()
  const at = nowIso()
  open().prepare(`INSERT INTO app_install (id, device_id, app_id, release_id, status, requested_by, created_at, updated_at) VALUES (?, ?, ?, ?, 'queued', ?, ?, ?)`)
    .run(id, deviceId, appId, releaseId, by, at, at)
  return getInstall(id)!
}
export function setInstall(id: string, status: string, error = ''): void {
  open().prepare(`UPDATE app_install SET status = ?, error = ?, updated_at = ? WHERE id = ?`).run(status, error.slice(0, 500), nowIso(), id)
}
