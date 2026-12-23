/** The app store, as an agent sees it: publish a build, and put it on a phone. */
import { z } from 'zod'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { Session } from './session.ts'

const text = (s: string) => ({ content: [{ type: 'text' as const, text: s }] })

export function registerAppTools(server: McpServer, session: Session, origin?: () => string): void {
  // Refusals are turned into answers by the wrapper the tools are registered through.
  const run = async (path: string, body: unknown, say: (r: any) => string) => text(say(await session.call(path, body)))
  const json = (r: unknown) => JSON.stringify(r, null, 2)
  const app = z.string().describe('The app: its package name, name or id.')

  server.registerTool(
    'publish_app',
    {
      title: 'Publish an Android app version',
      description:
        'Publish an APK to this project’s app store. Returns a one-time command that uploads the file; run it, and phones with the mobile app are notified. The APK must be signed with the same key as earlier versions and have a higher versionCode.',
      inputSchema: {
        notes: z.string().optional().describe('What changed in this version, for the person installing it. Short.'),
        name: z.string().optional().describe('The name shown in the store. Defaults to the app’s own.'),
        description: z.string().optional().describe('What the app is, shown on its store page.'),
      },
    },
    async (args) => run('/api/apps.upload', args, (r) =>
      `Upload the APK within ${r.expiresInMinutes} minutes (one use), from the machine that has it:\n\n` +
      `curl -sS --data-binary @path/to/app.apk -H 'content-type: application/vnd.android.package-archive' ${origin?.() ?? ''}${r.path}\n\n` +
      'It answers with the published version, or why it was refused.'),
  )

  server.registerTool(
    'list_apps',
    { title: 'List apps', description: 'The apps in this project’s store, their latest version, and where each is installed.', inputSchema: {} },
    async () => run('/api/apps.list', {}, json),
  )

  server.registerTool(
    'get_app',
    { title: 'Read one app', description: 'An app with every published version and its state on each device.', inputSchema: { app } },
    async (args) => run('/api/apps.get', args, json),
  )

  server.registerTool(
    'delete_app',
    { title: 'Delete an app', description: 'Remove an app and every version of it from the store. Installed copies stay on phones.', inputSchema: { app } },
    async (args) => run('/api/apps.delete', args, (r) => `Deleted ${r.deleted}.`),
  )

  server.registerTool(
    'list_devices',
    { title: 'List devices', description: 'The phones apps can be installed on, and whether each is reachable now.', inputSchema: {} },
    async () => run('/api/devices.list', {}, json),
  )

  server.registerTool(
    'remove_device',
    { title: 'Remove a device', description: 'Forget a phone. It comes back if the mobile app on it is still signed in.', inputSchema: { id: z.string() } },
    async (args) => run('/api/devices.remove', args, (r) => `Removed ${r.removed}.`),
  )

  server.registerTool(
    'install_app',
    {
      title: 'Install or update an app on a phone',
      description:
        'Ask a phone to install an app from the store, or update it. The person holding it taps to confirm, except for some updates the phone applies on its own. Check list_installs for the outcome.',
      inputSchema: {
        app,
        device: z.string().optional().describe('Device name or id. Needed only when there is more than one.'),
        version: z.string().optional().describe('versionName or versionCode. Defaults to the latest.'),
      },
    },
    async (args) => run('/api/installs.create', args, (r) =>
      `${r.install.app} ${r.install.versionName} is queued for ${r.install.device}.` +
      (r.install.online ? ' The person is asked to confirm on the phone.' : ' The phone is not connected now; it picks this up when it is.')),
  )

  server.registerTool(
    'list_installs',
    { title: 'List installs', description: 'What was asked to be installed on which phone, and how it went.', inputSchema: {} },
    async () => run('/api/installs.list', {}, json),
  )

  server.registerTool(
    'cancel_install',
    { title: 'Cancel an install', description: 'Withdraw a request the phone has not finished.', inputSchema: { id: z.string() } },
    async (args) => run('/api/installs.cancel', args, (r) => (r.cancelled ? 'Cancelled.' : `Too late: it is ${r.status}.`)),
  )
}
