/**
 * The tools for exploring: opening pages, looking at them, acting on them, and
 * coming back to them later.
 *
 * Recorded workflows are for what is worth repeating; these are for the first
 * time. A tab is named by the agent when it opens it and stays findable by that
 * name across turns, so the loop is: open, read, act, read again — and when a
 * path turns out to be worth keeping, record it as a workflow.
 *
 * Every tab here was opened by this feature. The browser will not act on one the
 * person opened themselves, and there is no argument that could ask it to.
 */
import { z } from 'zod'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { Session } from './session.ts'

const text = (s: string) => ({ content: [{ type: 'text' as const, text: s }] })
const cut = (s: string, max = 20_000) =>
  s.length > max ? s.slice(0, max) + `\n… cut at ${max} characters of ${s.length}. Ask for less, or for a part.` : s

const tab = z.string().describe('The tab name, from explore_open or explore_tabs.')
const ref = z.string().describe('A ref such as e12, from the latest explore_read or explore_find on this tab.')
const point = z.object({ x: z.number(), y: z.number() })

export function registerExploreTools(server: McpServer, session: Session): void {
  const run = <T = any>(op: string, args: Record<string, unknown> = {}) =>
    session.call<T>('/api/explore.run', { op, ...args })

  /** One tab's address and title, in a line. */
  const where = (t: { tab?: string; url?: string; title?: string }) => `${t.title ? `“${t.title}” ` : ''}${t.url ?? ''}`.trim()

  server.registerTool(
    'explore_open',
    {
      title: 'Open a page in a tab you can come back to',
      description:
        'Open a web page in a new tab, in a tab group of your own, and keep it under a name so a later turn can return to it with that name. ' +
        'This is for finding your way around a site the first time; once a path is worth repeating, record it as a workflow instead. ' +
        'If the name already belongs to an open tab, that tab goes to the address rather than a second one opening. ' +
        'The tab opens in the background and the person\'s own tabs are never touched. ' +
        'If this says exploring is off, the person has to allow it in the Atelier popup; do not try to work around that.',
      inputSchema: {
        url: z.string().describe('http or https address. A bare domain is fine.'),
        group: z.string().optional().describe('Tab group to put it in, made if it does not exist. Name it for the task, e.g. "pricing research".'),
        tab: z.string().optional().describe('The name to keep it under. Default: made from the site.'),
        note: z.string().optional().describe('A line to your later self about why this tab is open.'),
        color: z.enum(['grey', 'blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan', 'orange']).optional().describe('Colour of the group when it is first made.'),
        focus: z.boolean().optional().describe('Bring it to the front. Default false; the person is probably doing something else.'),
      },
    },
    async (a) => {
      const t = await run('open', a)
      return text(`${t.reused ? 'Went to' : 'Opened'} ${where(t)}\ntab: ${t.tab}${t.group ? `  group: ${t.group}` : ''}`)
    },
  )

  server.registerTool(
    'explore_tabs',
    {
      title: 'List the tabs and groups you have open',
      description: 'Every tab you opened in this project, open or closed, with its group, address, title and your note, so you can pick up where you left off. A closed tab can be opened again by name with explore_open.',
      inputSchema: {},
    },
    async () => {
      const r = await run('tabs')
      if (!r.tabs.length) return text('Nothing open. Start with explore_open.')
      const lines = r.tabs.map((t: any) => `• ${t.tab}  [${t.status}]${t.group ? `  group: ${t.group}` : ''}\n    ${where(t) || '(blank)'}${t.note ? `\n    note: ${t.note}` : ''}`)
      const groups = r.groups.length ? '\n\nGroups: ' + r.groups.map((g: any) => `${g.group} (${g.color}${g.collapsed ? ', collapsed' : ''}) — ${g.tabs.join(', ') || 'no open tabs'}`).join('; ') : ''
      return text(lines.join('\n') + groups)
    },
  )

  server.registerTool(
    'explore_navigate',
    {
      title: 'Go to an address, or back, forward or reload',
      description: 'Move an open tab. Waits for the page to finish loading. After this, refs from an earlier explore_read are stale; read again.',
      inputSchema: {
        tab,
        url: z.string().optional(),
        action: z.enum(['back', 'forward', 'reload']).optional(),
      },
    },
    async (a) => text(`Now at ${where(await run('navigate', a))}`),
  )

  server.registerTool(
    'explore_focus',
    {
      title: 'Bring a tab to the front',
      description: 'Show the tab to the person and make it the one in view. Only needed when they should see it; every other tool works on a tab in the background.',
      inputSchema: { tab },
    },
    async (a) => (await run('focus', a), text(`${a.tab} is in front.`)),
  )

  server.registerTool(
    'explore_close',
    {
      title: 'Close tabs',
      description: 'Close tabs you opened: by name, or every tab in a group. Closing is yours to decide — tidy up what you no longer need. A closed tab is still in explore_tabs and can be opened again by name.',
      inputSchema: {
        tabs: z.array(z.string()).optional().describe('Tab names.'),
        group: z.string().optional().describe('Close every open tab in this group.'),
      },
    },
    async (a) => text(`Closed: ${(await run('close', a)).closed.join(', ') || 'nothing'}`),
  )

  server.registerTool(
    'explore_group',
    {
      title: 'Create or change a tab group',
      description: 'Make a tab group, or rename, recolour, collapse or expand one. A group appears in the browser when its first tab opens in it, so creating one with no tab only reserves the name and colour.',
      inputSchema: {
        name: z.string(),
        rename: z.string().optional(),
        color: z.enum(['grey', 'blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan', 'orange']).optional(),
        collapsed: z.boolean().optional(),
      },
    },
    async (a) => {
      const g = await run('group', a)
      return text(`${g.group}: ${g.color}${g.collapsed ? ', collapsed' : ''}${g.shown ? '' : ' (shown once a tab opens in it)'}`)
    },
  )

  server.registerTool(
    'explore_move',
    {
      title: 'Move a tab to another group, or out of its group',
      description: 'Put an open tab in a group (made if needed), or leave group empty to take it out of its group.',
      inputSchema: { tab, group: z.string().optional() },
    },
    async (a) => {
      const t = await run('move', a)
      return text(`${t.tab} is ${t.group ? `in ${t.group}` : 'ungrouped'}.`)
    },
  )

  server.registerTool(
    'explore_note',
    {
      title: 'Leave yourself a note on a tab',
      description: 'Replace the note kept with a tab — where you got to, what to check next. It is shown by explore_tabs on a later turn.',
      inputSchema: { tab, note: z.string().describe('Empty clears it.') },
    },
    async (a) => (await run('note', a), text('Noted.')),
  )

  /* ---------------------------------------------------------- looking */

  server.registerTool(
    'explore_read',
    {
      title: 'Read a page as its accessibility tree',
      description:
        'The page as a tree of what is on it — headings, links, buttons, fields, with their names — where everything you can act on has a ref such as e12. ' +
        'Use the refs with explore_click, explore_type, explore_fill and the rest. Refs last until the next read of this tab or until the page changes; if one stops working, read again. ' +
        'filter "interactive" (default) shows only what you can act on, plus headings for orientation; "all" shows the text too. Pass ref to read just one part of the page.',
      inputSchema: {
        tab,
        filter: z.enum(['interactive', 'all']).optional(),
        ref: ref.optional(),
        max_chars: z.number().int().min(500).max(100000).optional(),
      },
    },
    async (a) => {
      const r = await run('read', { tab: a.tab, filter: a.filter, ref: a.ref })
      return text(cut(`${where(r.tab)}\n\n${r.tree}`, a.max_chars ?? 20_000))
    },
  )

  server.registerTool(
    'explore_text',
    {
      title: 'Get the visible text of a page',
      description: 'The page\'s text as a reader sees it, with its title and address. Cheaper than explore_read when you want to read an article, a result or a message rather than act on the page.',
      inputSchema: { tab, max_chars: z.number().int().min(500).max(100000).optional() },
    },
    async (a) => {
      const r = await run('text', { tab: a.tab })
      return text(cut(`${where(r.tab)}\n\n${r.text}`, a.max_chars ?? 20_000))
    },
  )

  server.registerTool(
    'explore_find',
    {
      title: 'Find elements on a page',
      description: 'Look for elements by what they say or what they are — "Sign in", "email", a role such as button — and get their refs, without reading the whole page. Matches the accessible name, so it finds what a person would point to.',
      inputSchema: { tab, query: z.string(), role: z.string().optional().describe('For example button, link, textbox, checkbox.'), limit: z.number().int().min(1).max(50).optional() },
    },
    async (a) => {
      const r = await run('find', a)
      return text(r.matches.length ? r.matches.map((m: any) => `${m.ref}  ${m.role} “${m.name}”`).join('\n') : `Nothing matches “${a.query}”. Try explore_read to see what is there.`)
    },
  )

  server.registerTool(
    'explore_selectors',
    {
      title: 'How a workflow could find an element again',
      description:
        'For an element you have a ref for, the ways Atelier can name it in a workflow step (test id, id, aria label, role and name, placeholder, text, css), each checked against the live page: how many elements it matches, and whether the first match, which is what a replay picks, is this one. ' +
        'A workflow stores these and never a position on the screen, which is what lets it survive a redesign; use this instead of guessing selectors, and prefer candidates that match exactly one element. ' +
        'The reply ends with a "selectors" array for define_workflow or repair_step, holding only the candidates that resolve to this element.',
      inputSchema: { tab, ref },
    },
    async (a) => {
      const r = await run('selectors', a)
      const mark = (c: any) => (c.first ? (c.matches === 1 ? 'only match' : `first of ${c.matches}`) : c.matches ? `wrong: finds ${c.matches} others` : 'finds nothing')
      const lines = r.candidates.map((c: any) => `${String(c.score).padStart(3)}  ${c.strategy.padEnd(11)} ${c.value}   (${mark(c)})`)
      const usable = r.candidates.filter((c: any) => c.first).map((c: any) => ({ strategy: c.strategy, value: c.value, score: c.score }))
      const sturdy = r.candidates.filter((c: any) => c.first && c.matches === 1 && c.strategy !== 'css' && c.strategy !== 'xpath')
      const warn = sturdy.length ? '' : '\nNothing stable names this element on its own: only its position in the page, or a name other elements share. A workflow built on it will break when the page changes; look for a nearby element with a label or id.'
      return text(`${r.target}\n\n${lines.join('\n')}${warn}\n\ntarget: ${JSON.stringify(r.target)}\nselectors: ${JSON.stringify(usable)}`)
    },
  )

  server.registerTool(
    'explore_screenshot',
    {
      title: 'Take a screenshot of a tab',
      description: 'A picture of the tab. Use it when layout, colour or an image is what matters; for reading use explore_text. save: true keeps it as an asset in this project so it can be listed, tagged and reused later.',
      inputSchema: {
        tab,
        full_page: z.boolean().optional().describe('The whole scrollable page rather than what is in view.'),
        ref: ref.optional().describe('Just this element.'),
        format: z.enum(['png', 'jpeg']).optional(),
        save: z.boolean().optional(),
        description: z.string().optional().describe('With save: what the picture shows.'),
      },
    },
    async (a) => {
      const r = await run('screenshot', a)
      return {
        content: [
          { type: 'image' as const, data: r.base64, mimeType: r.mime },
          { type: 'text' as const, text: `${where(r.tab)}${r.assetId ? `\nSaved as asset ${r.assetId}` : ''}` },
        ],
      }
    },
  )

  server.registerTool(
    'explore_console',
    {
      title: 'Read a tab\'s console messages',
      description: 'What the page has logged since it was opened, including errors and uncaught exceptions. Use pattern to narrow it (a regular expression); the output can be long.',
      inputSchema: { tab, pattern: z.string().optional(), errors_only: z.boolean().optional(), limit: z.number().int().min(1).max(500).optional(), clear: z.boolean().optional() },
    },
    async (a) => {
      const r = await run('console', a)
      return text(r.entries.length ? cut(r.entries.map((e: any) => `[${e.level}] ${e.text}`).join('\n')) : 'No console messages.')
    },
  )

  server.registerTool(
    'explore_network',
    {
      title: 'Read a tab\'s network requests',
      description: 'The requests the page has made since it was opened: address, method, status, and whether it failed. Use url_pattern (a regular expression) to find the one you mean, for example an API call behind a button.',
      inputSchema: { tab, url_pattern: z.string().optional(), limit: z.number().int().min(1).max(500).optional(), clear: z.boolean().optional() },
    },
    async (a) => {
      const r = await run('network', a)
      return text(r.entries.length ? cut(r.entries.map((e: any) => `${e.method} ${e.status ?? (e.failed ? 'FAILED ' + e.failed : '…')} ${e.url}`).join('\n')) : 'No requests recorded.')
    },
  )

  /* ----------------------------------------------------------- acting */

  server.registerTool(
    'explore_click',
    {
      title: 'Click, double-click or right-click',
      description: 'Click an element by ref, or a point in the page by x and y (in pixels from the top left of what is in view). Scrolls the element into view first. Then read the page again to see what changed.',
      inputSchema: {
        tab, ref: ref.optional(), x: z.number().optional(), y: z.number().optional(),
        button: z.enum(['left', 'right', 'middle']).optional(), clicks: z.number().int().min(1).max(3).optional(),
        modifiers: z.array(z.enum(['alt', 'ctrl', 'meta', 'shift'])).optional(),
      },
    },
    async (a) => {
      const r = await run('click', a)
      return text(`Clicked ${r.target}.${r.dialog ? ` A dialog opened: “${r.dialog}”. Use explore_dialog.` : ''}`)
    },
  )

  server.registerTool(
    'explore_hover',
    {
      title: 'Move the pointer over an element',
      description: 'Hover an element by ref or point, for menus and tooltips that open on hover.',
      inputSchema: { tab, ref: ref.optional(), x: z.number().optional(), y: z.number().optional() },
    },
    async (a) => text(`Hovering ${(await run('hover', a)).target}.`),
  )

  server.registerTool(
    'explore_type',
    {
      title: 'Type text',
      description: 'Type into the focused element, or into the one named by ref (it is focused first). clear: true replaces what is there. Does not press Enter; use explore_key for that.',
      inputSchema: { tab, text: z.string(), ref: ref.optional(), clear: z.boolean().optional() },
    },
    async (a) => {
      const r = await run('type', a)
      return text(`Typed ${a.text.length} characters${r.target ? ' into ' + r.target : ''}.`)
    },
  )

  server.registerTool(
    'explore_key',
    {
      title: 'Press keys',
      description: 'Press one or more keys, separated by spaces: "Enter", "Tab", "Escape", "ArrowDown", "ctrl+a", "meta+k", "shift+Tab". Goes to the focused element, or to ref if given.',
      inputSchema: { tab, keys: z.string(), ref: ref.optional() },
    },
    async (a) => (await run('key', a), text(`Pressed ${a.keys}.`)),
  )

  server.registerTool(
    'explore_fill',
    {
      title: 'Set a form field',
      description: 'Set a field to a value in one step: text into an input, an option of a select by its text or value, a checkbox or radio on or off (true / false). Fires the events the page listens for. Prefer this to clicking and typing for forms.',
      inputSchema: { tab, ref, value: z.union([z.string(), z.boolean()]) },
    },
    async (a) => text(`Set ${(await run('fill', a)).target} to ${String(a.value)}.`),
  )

  server.registerTool(
    'explore_scroll',
    {
      title: 'Scroll the page or an element',
      description: 'Scroll up, down, left or right by an amount in pixels (default one screen), or scroll an element into view with ref.',
      inputSchema: { tab, direction: z.enum(['up', 'down', 'left', 'right']).optional(), amount: z.number().optional(), ref: ref.optional() },
    },
    async (a) => {
      const r = await run('scroll', a)
      return text(`Scrolled. Position ${r.x},${r.y} of ${r.width}×${r.height}.`)
    },
  )

  server.registerTool(
    'explore_drag',
    {
      title: 'Drag from one place to another',
      description: 'Press at one element or point, move, and release at another — sliders, sortable lists, drag and drop. Each end is a ref or a point.',
      inputSchema: { tab, from: z.union([ref, point]), to: z.union([ref, point]) },
    },
    async (a) => (await run('drag', a), text('Dragged.')),
  )

  server.registerTool(
    'explore_upload',
    {
      title: 'Attach an asset to a file input',
      description: 'Put an asset from this project (an id from list_assets) into a file input on the page, as if the person had chosen it. Up to 8 MB.',
      inputSchema: { tab, ref, asset: z.string().describe('An asset id.') },
    },
    async (a) => text(`Attached ${(await run('upload', a)).name}.`),
  )

  server.registerTool(
    'explore_eval',
    {
      title: 'Run JavaScript in the page',
      description: 'Evaluate an expression in the page and return its value (JSON). Use it to read what the accessibility tree does not show, or to call something on the page. Reading is the common use; be deliberate about anything that changes the page or sends data.',
      inputSchema: { tab, expression: z.string().describe('For example document.title, or an async IIFE.') },
    },
    async (a) => {
      const r = await run('eval', a)
      return text(r.error ? `Threw: ${r.error}` : cut(typeof r.value === 'string' ? r.value : JSON.stringify(r.value, null, 2) ?? 'undefined'))
    },
  )

  server.registerTool(
    'explore_wait',
    {
      title: 'Wait for something',
      description: 'Wait a number of milliseconds, until some text appears on the page, or until some text is gone. Up to two minutes.',
      inputSchema: {
        tab, ms: z.number().int().min(0).max(120000).optional(),
        text: z.string().optional().describe('Wait until this text is on the page.'),
        gone_text: z.string().optional().describe('Wait until this text is no longer on the page.'),
        timeout: z.number().int().min(1000).max(120000).optional().describe('Default 30 seconds.'),
      },
    },
    async (a) => {
      const r = await run('wait', a)
      return text(r.ok ? `Done${r.waited ? ` after ${r.waited} ms` : ''}.` : `Gave up after ${r.waited} ms: ${r.why}`)
    },
  )

  server.registerTool(
    'explore_resize',
    {
      title: 'Resize the browser window',
      description: 'Set the size of the window the tab is in, in pixels, to see how a page lays out. This changes the person\'s window, so put it back.',
      inputSchema: { tab, width: z.number().int().min(200).max(4000), height: z.number().int().min(200).max(3000) },
    },
    async (a) => {
      const r = await run('resize', a)
      return text(`Window is ${r.width}×${r.height}.`)
    },
  )

  server.registerTool(
    'explore_dialog',
    {
      title: 'Answer a JavaScript dialog',
      description: 'A page\'s alert, confirm or prompt blocks it until answered. Accept or dismiss it here; for a prompt, give the text to enter.',
      inputSchema: { tab, accept: z.boolean().optional().describe('Default true.'), text: z.string().optional() },
    },
    async (a) => (await run('dialog', a), text(a.accept === false ? 'Dismissed.' : 'Accepted.')),
  )
}
