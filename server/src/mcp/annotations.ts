/**
 * What each tool says about itself to a client that decides, from the tool list,
 * whether a call needs a person to confirm it first.
 *
 * One table rather than a field on each of the ninety-odd registrations, so the
 * whole policy reads in one place and a tool added later is unmarked, which a
 * client must treat as "may change things". Marking is a promise: read-only means
 * the call changes no browser, project or asset. Anything that stores a file,
 * moves the page, runs script, or changes what the person sees stays unmarked.
 */
const READ_ONLY = new Set([
  'atelier_status', 'explore_browser_tabs', 'explore_browsers', 'explore_console', 'explore_find', 'explore_network',
  'explore_read', 'explore_screenshot', 'explore_selectors', 'explore_tabs', 'explore_text',
  'explore_wait', 'export_workflows', 'get_draft', 'get_ticket', 'get_workflow', 'job_status', 'list_assets',
  'list_drafts', 'list_jobs', 'list_projects', 'list_tags', 'list_tickets', 'list_workflows', 'read_asset_chunk',
  'workflow_health', 'wait_for_answer', 'list_apps', 'get_app', 'list_devices', 'list_installs',
])

const DESTRUCTIVE = new Set(['delete_app', 'remove_device', 'delete_asset', 'delete_draft', 'delete_tag', 'delete_workflow', 'remove_step', 'cancel_job'])

export function annotationsFor(name: string): { readOnlyHint: boolean; destructiveHint?: boolean } | undefined {
  if (READ_ONLY.has(name)) return { readOnlyHint: true }
  if (DESTRUCTIVE.has(name)) return { readOnlyHint: false, destructiveHint: true }
  return undefined
}
