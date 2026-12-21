/**
 * The tools for exploring: opening pages, looking at them, acting on them, and
 * coming back to them later.
 *
 * Recorded workflows are for what is worth repeating; these are for the first
 * time. A tab is named by the agent when it opens it and stays findable by that
 * name across turns, so the loop is: open, read, act, read again — and when a
 * path turns out to be worth keeping, record it as a workflow.
 *
 * Nothing is withheld from the agent. It can open any address, list every tab
 * the person has (explore_browser_tabs), take any of them up by name
 * (explore_attach) and act on it, and it works in front of the person, with a
 * cursor they can follow, unless it asks to work in the background. What it may
 * and may not do is the agent's and its model's to decide, not this tooling's.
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

  // Every tool is remembered by name as well as registered, so explore_batch can
  // run them one after another without a round trip each.
  const handlers = new Map<string, (a: any) => Promise<any>>()
  const reg = ((name: string, config: any, handler: (a: any) => Promise<any>) => {
    handlers.set(name, handler)
    return (server as any).registerTool(name, config, handler)
  }) as (name: string, config: any, handler: (a: any) => Promise<any>) => void

  /** One tab's address and title, in a line. */
  const where = (t: { tab?: string; url?: string; title?: string }) => `${t.title ? `“${t.title}” ` : ''}${t.url ?? ''}`.trim()

  reg(
    'explore_browsers',
    {
      title: 'List the connected browsers',
      description: 'Which browsers are connected to Atelier, whether each allows exploring, and how many of this project\'s tabs are open in it. Only needed when more than one is connected and it matters which one to use; pass its name as browser to explore_open.',
      inputSchema: {},
    },
    async () => {
      const r = await run('browsers', {})
      return text(
        r.browsers.length
          ? r.browsers.map((b: any) => `• ${b.label}  id: ${b.id}  ${b.browser}${b.version ? ' ext ' + b.version : ''}  exploring ${b.explore ? 'on' : 'off'}  ${b.tabs} tab${b.tabs === 1 ? '' : 's'} open`).join('\n')
          : 'No browser is connected.',
      )
    },
  )

  reg(
    'explore_open',
    {
      title: 'Open a page in a tab you can come back to',
      description:
        'Open a web page in a new tab, in a tab group of your own, and keep it under a name so a later turn can return to it with that name. ' +
        'This is for finding your way around a site the first time; once a path is worth repeating, record it as a workflow instead. ' +
        'If the name already belongs to an open tab, that tab goes to the address rather than a second one opening. ' +
        'The tab opens in front, so the person can watch you work, and a cursor shows where you click; pass focus: false to work out of sight. ' +
        'Any address works, not only web pages. To work in a tab the person already has open, use explore_browser_tabs and explore_attach. ' +
        'If this says exploring is off, the person has switched it off in the Atelier popup and has to switch it on.',
      inputSchema: {
        url: z.string().describe('Any address. A bare domain is fine and becomes https.'),
        group: z.string().optional().describe('Tab group to put it in, made if it does not exist. Name it for the task, e.g. "pricing research".'),
        tab: z.string().optional().describe('The name to keep it under. Default: made from the site.'),
        note: z.string().optional().describe('A line to your later self about why this tab is open.'),
        color: z.enum(['grey', 'blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan', 'orange']).optional().describe('Colour of the group when it is first made.'),
        focus: z.boolean().optional().describe('Default true: it opens in front and every action you take brings it forward, so the person can follow. false keeps it out of sight.'),
        browser: z.string().optional().describe('Which connected browser, by its name or id from explore_browsers. Default: the first that allows exploring. A tab stays in the browser it was opened in.'),
      },
    },
    async (a) => {
      const t = await run('open', a)
      return text(`${t.reused ? 'Went to' : 'Opened'} ${where(t)}\ntab: ${t.tab}${t.group ? `  group: ${t.group}` : ''}`)
    },
  )

  reg(
    'explore_browser_tabs',
    {
      title: 'List every tab open in the browser',
      description: 'All the tabs in the person\'s browser, in every window, with the address, title, whether it is the one in front, and the name you hold it under if you have taken it up. Use it to find a page the person already has open; then explore_attach to work in it.',
      inputSchema: { browser: z.string().optional().describe('Which connected browser (explore_browsers). Default: the first that allows exploring.') },
    },
    async (a) => {
      const r = await run('browser_tabs', a)
      if (!r.tabs.length) return text('No tabs.')
      return text(r.tabs.map((t: any) => `• id ${t.tabId}  window ${t.windowId}${t.active ? '  [in front]' : ''}${t.name ? `  name: ${t.name}` : ''}\n    ${where(t) || '(blank)'}`).join('\n'))
    },
  )

  reg(
    'explore_attach',
    {
      title: 'Take up a tab the person already has open',
      description: 'Give a tab from explore_browser_tabs a name, after which every explore tool works on it as on one you opened. It is left open when you close it unless you say shut. Nothing is asked of the person.',
      inputSchema: {
        tab_id: z.number().describe('The id from explore_browser_tabs.'),
        tab: z.string().optional().describe('The name to keep it under. Default: made from the site.'),
        browser: z.string().optional(),
      },
    },
    async (a) => {
      const t = await run('attach', a)
      return text(`Took up ${where(t)}\ntab: ${t.tab}`)
    },
  )

  reg(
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

  reg(
    'explore_navigate',
    {
      title: 'Go to an address, or back, forward or reload',
      description: 'Move an open tab. Waits for the page to finish loading. After this, refs from an earlier explore_read are stale; read again.',
      inputSchema: {
        tab,
        url: z.string().optional(),
        action: z.enum(['back', 'forward', 'reload']).optional(),
        force: z.boolean().optional().describe('Leave even if the page asks "leave this page?".'),
      },
    },
    async (a) => {
      const r = await run('navigate', a)
      if (r.blocked) return { isError: true, content: [{ type: 'text' as const, text: `The page is asking to confirm leaving (“${r.blocked}”). Answer it with explore_dialog, or call again with force.` }] }
      return text(`Now at ${where(r)}`)
    },
  )

  reg(
    'explore_focus',
    {
      title: 'Bring a tab to the front',
      description: 'Bring the tab and its window to the front. Acting tools already do this; it is for showing the person a page without doing anything to it.',
      inputSchema: { tab },
    },
    async (a) => (await run('focus', a), text(`${a.tab} is in front.`)),
  )

  reg(
    'explore_close',
    {
      title: 'Close tabs',
      description: 'Close tabs: by name, or every tab in a group. Closing is yours to decide — tidy up what you no longer need. A tab you took up with explore_attach is let go and left open unless shut is true. A closed tab is still in explore_tabs and can be opened again by name.',
      inputSchema: {
        tabs: z.array(z.string()).optional().describe('Tab names.'),
        group: z.string().optional().describe('Close every open tab in this group.'),
        shut: z.boolean().optional().describe('Really close tabs taken up with explore_attach, instead of letting them go.'),
      },
    },
    async (a) => {
      const r = await run('close', a)
      const gave = r.released?.length ? ` ${r.released.join(', ')} ${r.released.length === 1 ? 'was' : 'were'} the person's own, so handed back and left open.` : ''
      const closed = r.closed.filter((h: string) => !(r.released ?? []).includes(h))
      return text(`Closed: ${closed.join(', ') || 'nothing'}.${gave}`)
    },
  )

  reg(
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

  reg(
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

  reg(
    'explore_note',
    {
      title: 'Leave yourself a note on a tab',
      description: 'Replace the note kept with a tab — where you got to, what to check next. It is shown by explore_tabs on a later turn.',
      inputSchema: { tab, note: z.string().describe('Empty clears it.') },
    },
    async (a) => (await run('note', a), text('Noted.')),
  )

  /* ---------------------------------------------------------- looking */

  reg(
    'explore_read',
    {
      title: 'Read a page as its accessibility tree',
      description:
        'The page as a tree of what is on it — headings, links, buttons, fields, with their names — where everything you can act on has a ref such as e12. ' +
        'Use the refs with explore_click, explore_type, explore_fill and the rest. Refs last until the next read of this tab or until the page changes; if one stops working, read again. ' +
        'filter "interactive" (default) shows only what you can act on, plus headings for orientation; "all" shows the text too. Pass ref to read just one part of the page. Content inside iframes is included, under an iframe line, and its refs work like any other.',
      inputSchema: {
        tab,
        filter: z.enum(['interactive', 'all']).optional(),
        ref: ref.optional(),
        depth: z.number().int().min(1).max(30).optional().describe('How many levels deep to read. Smaller for a big page.'),
        max_chars: z.number().int().min(500).max(100000).optional(),
      },
    },
    async (a) => {
      const r = await run('read', { tab: a.tab, filter: a.filter, ref: a.ref, depth: a.depth })
      return text(cut(`${where(r.tab)}\n\n${r.tree}`, a.max_chars ?? 20_000))
    },
  )

  reg(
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

  reg(
    'explore_find',
    {
      title: 'Find elements on a page',
      description: 'Look for elements by what they say or what they are — "Sign in", "email", a role such as button — and get their refs, without reading the whole page. Matches the accessible name, so it finds what a person would point to.',
      inputSchema: { tab, query: z.string(), role: z.string().optional().describe('For example button, link, textbox, checkbox.'), limit: z.number().int().min(1).max(50).optional() },
    },
    async (a) => {
      const r = await run('find', a)
      return text(r.matches.length ? r.matches.map((m: any) => `${m.ref}  ${m.role} “${m.name}”`).join('\n') + (r.more ? '\nThere are more matches than this. Make the query more specific, or raise limit.' : '') : `Nothing matches “${a.query}”. Try explore_read to see what is there.`)
    },
  )

  reg(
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

  reg(
    'explore_screenshot',
    {
      title: 'Take a screenshot of a tab',
      description:
        'A picture of the tab. Use it when layout, colour or an image is what matters; to read or act, explore_read and explore_text cost far less. ' +
        'Positions read off the picture are the x,y that explore_click and the other pointer tools take: the image is in the viewport\'s own pixels, and the reply says how big the viewport is. ' +
        'scale below 1 gives a smaller picture for a fraction of the cost (0.5 is about a quarter) without changing those positions. region zooms into a part of the viewport. ' +
        'save: true keeps it as an asset in this project so it can be listed, tagged, reused and uploaded later.',
      inputSchema: {
        tab,
        scale: z.number().min(0.1).max(1).optional().describe('0.1 to 1, default 1. Cheaper when smaller.'),
        region: z.array(z.number()).length(4).optional().describe('[x0, y0, x1, y1] in viewport pixels: draw just this part, larger, to read small text or icons.'),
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
          { type: 'text' as const, text: `${where(r.tab)}\n${r.view ? `Image ${r.width}×${r.height}px of ${r.what}; the viewport is ${r.view.width}×${r.view.height}, and positions are in viewport pixels.` : ''}${r.assetId ? `\nSaved as asset ${r.assetId}` : ''}` },
        ],
      }
    },
  )

  reg(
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

  reg(
    'explore_network',
    {
      title: 'Read a tab\'s network requests',
      description: 'The requests the page has made since it was opened: number, address, method, status, and whether it failed. Use url_pattern (a regular expression) to find the one you mean, for example an API call behind a button. Pass body with a request number to read what that response said (text only).',
      inputSchema: {
        tab, url_pattern: z.string().optional(), limit: z.number().int().min(1).max(500).optional(), clear: z.boolean().optional(),
        body: z.number().int().optional().describe('A request number from the list: return its response body instead.'),
        max_chars: z.number().int().min(200).max(100000).optional(),
      },
    },
    async (a) => {
      if (a.body != null) {
        const r = await run('networkbody', { tab: a.tab, n: a.body, max_chars: a.max_chars })
        if (r.binary) return text(`#${r.n} is ${r.mime ?? 'binary'}, not text.`)
        return text(`#${r.n} ${r.status} ${r.mime ?? ''}\n${r.body}${r.cut ? `\n… cut, ${r.cut} characters in all` : ''}`)
      }
      const r = await run('network', a)
      return text(r.entries.length ? cut(r.entries.map((e: any) => `#${e.n} ${e.method} ${e.status ?? (e.failed ? 'FAILED ' + e.failed : '…')} ${e.url}`).join('\n')) : 'No requests recorded.')
    },
  )

  reg(
    'explore_download',
    {
      title: 'Save a file from an address as an asset',
      description: 'Fetch a file (an image, a PDF, a CSV, anything up to 25 MB) the way this tab would, with its sign-in and without the page\'s cross-origin limits, and keep it as an asset in this project. Use it for a link you cannot or should not click, or one that opens in the browser rather than downloading. Returns the asset id.',
      inputSchema: { tab, url: z.string(), description: z.string().max(500).optional() },
    },
    async (a) => {
      const r = await run('download', a)
      return text(`Saved as asset ${r.assetId} (${r.mime}, ${r.size} bytes).`)
    },
  )

  reg(
    'explore_gif',
    {
      title: 'Record what you do as an animated GIF',
      description:
        'Make a GIF of a stretch of work in one tab, to show a person what happened. start begins recording (a picture is taken after each click, key press, fill, scroll, drag and navigation); do the work; stop ends it; export draws the clicks, a caption and a progress bar on the pictures, joins them into a GIF and keeps it as an asset; clear throws the recording away. ' +
        'The caption names the element acted on, never what was typed into it.',
      inputSchema: {
        tab,
        action: z.enum(['start', 'stop', 'export', 'clear']),
        max_frames: z.number().int().min(2).max(100).optional().describe('start: the most pictures to keep. Default 40.'),
        frame_ms: z.number().int().min(100).max(5000).optional().describe('export: how long each picture shows. Default 800.'),
        clicks: z.boolean().optional().describe('export: ring the place that was clicked. Default true.'),
        labels: z.boolean().optional().describe('export: caption each picture. Default true.'),
        progress: z.boolean().optional().describe('export: a progress bar along the bottom. Default true.'),
        description: z.string().max(500).optional(),
      },
    },
    async (a) => {
      if (a.action === 'start') {
        const r = await run('gifstart', a)
        return text(`Recording ${a.tab}: up to ${r.max} pictures. Act, then explore_gif stop.`)
      }
      if (a.action === 'stop') {
        const r = await run('gifstop', a)
        return text(`Stopped with ${r.frames} pictures${r.full ? ' (it filled up, so later actions were not kept)' : ''}${r.skipped ? `; ${r.skipped} could not be captured` : ''}. explore_gif export makes the file.`)
      }
      if (a.action === 'clear') {
        await run('gifclear', a)
        return text('Recording cleared.')
      }
      const r = await run('giftake', a)
      return text(`Saved as asset ${r.assetId}: ${r.frames} pictures, ${r.width}×${r.height}, ${Math.round(r.bytes / 1024)} KB.`)
    },
  )

  /* ----------------------------------------------------------- acting */

  reg(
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

  reg(
    'explore_hover',
    {
      title: 'Move the pointer over an element',
      description: 'Hover an element by ref or point, for menus and tooltips that open on hover.',
      inputSchema: { tab, ref: ref.optional(), x: z.number().optional(), y: z.number().optional() },
    },
    async (a) => text(`Hovering ${(await run('hover', a)).target}.`),
  )

  reg(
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

  reg(
    'explore_key',
    {
      title: 'Press keys',
      description: 'Press one or more keys, separated by spaces: "Enter", "Tab", "Escape", "ArrowDown", "ctrl+a", "meta+k", "shift+Tab". Goes to the focused element, or to ref if given.',
      inputSchema: { tab, keys: z.string(), ref: ref.optional(), repeat: z.number().int().min(1).max(100).optional().describe('Press the whole sequence this many times. Default 1.') },
    },
    async (a) => (await run('key', a), text(`Pressed ${a.keys}${a.repeat && a.repeat > 1 ? ` ×${a.repeat}` : ''}.`)),
  )

  reg(
    'explore_fill',
    {
      title: 'Set a form field',
      description: 'Set a field to a value in one step: text into an input, an option of a select by its text or value, a checkbox or radio on or off (true / false). Fires the events the page listens for. Prefer this to clicking and typing for forms.',
      inputSchema: { tab, ref, value: z.union([z.string(), z.boolean()]) },
    },
    async (a) => text(`Set ${(await run('fill', a)).target} to ${String(a.value)}.`),
  )

  reg(
    'explore_scroll',
    {
      title: 'Scroll the page or an element',
      description: 'Scroll up, down, left or right by pixels or by wheel ticks (100 pixels each; default about one screen), or scroll an element into view with ref. Give x and y to scroll whatever scrollable area is under that point, such as a chat list inside the page.',
      inputSchema: {
        tab, direction: z.enum(['up', 'down', 'left', 'right']).optional(), amount: z.number().optional().describe('Pixels.'),
        ticks: z.number().min(1).max(10).optional().describe('Wheel ticks, 100 pixels each. Ignored if amount is given.'),
        x: z.number().optional(), y: z.number().optional(), ref: ref.optional(),
      },
    },
    async (a) => {
      const r = await run('scroll', a)
      return text(`Scrolled. Position ${r.x},${r.y} of ${r.width}×${r.height}.`)
    },
  )

  reg(
    'explore_drag',
    {
      title: 'Drag from one place to another',
      description: 'Press at one element or point, move, and release at another — sliders, sortable lists, drag and drop. Each end is a ref or a point.',
      inputSchema: { tab, from: z.union([ref, point]), to: z.union([ref, point]) },
    },
    async (a) => (await run('drag', a), text('Dragged.')),
  )

  reg(
    'explore_upload',
    {
      title: 'Attach an asset to a file input',
      description: 'Put one or several assets from this project (ids from list_assets) onto the page as if the person had chosen them: into a file input given by ref, or dropped on whatever is at a ref or at x,y, which is how most upload areas work. Up to 8 MB a file.',
      inputSchema: {
        tab,
        ref: z.string().optional().describe('A file input, or the area to drop on.'),
        x: z.number().optional(),
        y: z.number().optional(),
        asset: z.string().optional().describe('An asset id.'),
        assets: z.array(z.string()).max(10).optional().describe('Several asset ids, for an input that takes more than one.'),
      },
    },
    async (a) => {
      const r = await run('upload', a)
      return text(`${r.how === 'drop' ? 'Dropped' : 'Attached'} ${r.names.join(', ')}.`)
    },
  )

  reg(
    'explore_eval',
    {
      title: 'Run JavaScript in the page',
      description: 'Evaluate JavaScript in the page and return the value of the last expression (JSON). Top-level await works, so `await fetch(url).then(r => r.json())` is fine; write the expression, not `return ...`. Use it to read what the accessibility tree does not show, or to call something on the page. Reading is the common use; be deliberate about anything that changes the page or sends data.',
      inputSchema: { tab, expression: z.string().describe('For example document.title, or an async IIFE.') },
    },
    async (a) => {
      const r = await run('eval', a)
      return text(r.error ? `Threw: ${r.error}` : cut(typeof r.value === 'string' ? r.value : JSON.stringify(r.value, null, 2) ?? 'undefined'))
    },
  )

  reg(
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

  reg(
    'explore_resize',
    {
      title: 'Resize the browser window',
      description: 'Show the page at a size, in pixels, to see how it lays out (a phone, a narrow window). Only this tab is affected, not the person\'s window. Call again with reset to go back to normal. Pass window to resize the real browser window instead, which is the person\'s, so put it back.',
      inputSchema: {
        tab,
        width: z.number().int().min(200).max(4000).optional(),
        height: z.number().int().min(200).max(3000).optional(),
        reset: z.boolean().optional(),
        window: z.boolean().optional(),
      },
    },
    async (a) => {
      if (!a.reset && (a.width == null || a.height == null)) return { isError: true, content: [{ type: 'text' as const, text: 'give width and height, or reset' }] }
      const r = await run('resize', a)
      if (r.reset) return text('Back to the normal size.')
      return text(`${r.window ? 'Window' : 'Page'} is ${r.width}×${r.height}.`)
    },
  )

  reg(
    'explore_dialog',
    {
      title: 'Answer a JavaScript dialog',
      description: 'A page\'s alert, confirm or prompt blocks it until answered. Accept or dismiss it here; for a prompt, give the text to enter.',
      inputSchema: { tab, accept: z.boolean().optional().describe('Default true.'), text: z.string().optional() },
    },
    async (a) => (await run('dialog', a), text(a.accept === false ? 'Dismissed.' : 'Accepted.')),
  )

  reg(
    'explore_batch',
    {
      title: 'Do several things in one call',
      description:
        'Run a sequence of explore actions in one round trip, in order, stopping at the first one that fails. Use it whenever you can predict two or more steps: open a page, fill a field, press Enter, then look. ' +
        'Each action is {tool, input}: the tool name without or with the explore_ prefix (click, type, key, fill, scroll, wait, read, text, screenshot, navigate, open and the rest) and exactly the input it takes on its own. ' +
        'Refs and positions you write here refer to the page as it is BEFORE this call, so read or screenshot first; a click that changes the page makes later refs in the same batch stale, which is why a failed one stops the rest. ' +
        'An action with no tab uses the tab of the one before it. Only the last action\'s full output comes back by default (earlier ones are one line each), which is what keeps this cheap: end the batch with the read or screenshot you actually want.',
      inputSchema: {
        actions: z.array(z.object({ tool: z.string(), input: z.record(z.string(), z.any()).optional() })).min(1).max(25),
        output: z.enum(['last', 'all']).optional().describe('last (default): full output of the final action only. all: every action in full.'),
      },
    },
    async (a: { actions: Array<{ tool: string; input?: Record<string, unknown> }>; output?: 'last' | 'all' }) => {
      const out: any[] = []
      let lastTab: string | undefined
      for (let i = 0; i < a.actions.length; i++) {
        const step = a.actions[i]!
        const name = step.tool.startsWith('explore_') ? step.tool : `explore_${step.tool}`
        const label = `${i + 1}/${a.actions.length} ${name.replace('explore_', '')}`
        const handler = handlers.get(name)
        if (!handler || name === 'explore_batch') {
          out.push({ type: 'text', text: `${label}: no such tool. Stopped.` })
          return { isError: true, content: out }
        }
        const input = { ...(step.input ?? {}) }
        if (!('tab' in input) && lastTab && !['explore_tabs', 'explore_open', 'explore_group'].includes(name)) input.tab = lastTab
        if (typeof input.tab === 'string') lastTab = input.tab
        let result: any
        try {
          result = await handler(input)
        } catch (e) {
          out.push({ type: 'text', text: `${label}: ${(e as Error).message}\nStopped; the actions after it did not run.` })
          return { isError: true, content: out }
        }
        const first = String(result.content?.find((c: any) => c.type === 'text')?.text ?? '')
        const opened = /^tab: (\S+)/m.exec(first)
        if (name === 'explore_open' && opened) lastTab = opened[1]
        const final = i === a.actions.length - 1 || a.output === 'all'
        if (result.isError) {
          out.push({ type: 'text', text: `${label}: ${first}\nStopped; the actions after it did not run.` })
          return { isError: true, content: out }
        }
        if (final) {
          out.push({ type: 'text', text: `${label}:` }, ...result.content)
        } else {
          out.push({ type: 'text', text: `${label}: ${first.split('\n')[0]!.slice(0, 140)}` })
        }
      }
      return { content: out }
    },
  )
}
