# AGENTS.md — Atelier

## Instruction files (hard rule for every agent)

`AGENTS.md` is the **only** place rules, guidelines and project knowledge for agents live, in every repository of
this workspace, and it is written **agent-agnostic**: it must read correctly for any coding agent (Claude Code,
Codex, Antigravity, OpenCode, a person). Do not name one agent's tools, models, files or commands in a rule; anything
specific to a particular agent goes in the workspace wiki's agent-specific-instructions page, and `AGENTS.md`
refers to it. Do not write agent-specific rule files (`CLAUDE.md`, `GEMINI.md`, `.cursorrules` and the like) and do
not keep a rule only in one agent's private memory: it is invisible to the other agents. No per-agent file is needed:
every supported agent reads `AGENTS.md` (details and how each agent loads it: the wiki page above), and a leftover
per-agent file can even stop an agent loading `AGENTS.md`. When Nizar gives a rule, write it into the
relevant `AGENTS.md` (the workspace root `AGENTS.md` for rules that span repositories), and commit it like any other
change.

Local asset pipeline: a daemon serving MCP, and a Chrome extension that builds
and replays browser workflows to produce assets. Read `README.md` for what it
does and `docs/architecture.md` for why it is shaped this way.

## Layout

```
server/         TypeScript, Node 22+, no native deps
  src/
    daemon.ts       the long-lived process: HTTP + WebSocket + SQLite + MCP
    http/google.ts  signing in with Google: there, back, and the one-time code
    mail.ts         account mail: the provider call, the limits, the wording
    paths.ts        every path, in one place (ATELIER_HOME overrides)
    types.ts        the shared vocabulary; the extension mirrors these shapes
    db/             schema.sql + typed repo. All SQL lives here.
    db/accounts.ts  accounts, memberships, sessions, invites
    db/tickets.ts   tickets, their history, a project's QA sites
    core/tickets.ts kinds, the default statuses, the site-pattern rules. Pure.
    http/tickets.ts the ticket and QA-site routes
    http/notifications.ts  what an agent told a ticket's reporter, and that it was read
    core/names.ts   owner/name: slugs, reserved words, a project's address. Pure.
    core/auth.ts    roles, the route classification, passwords. Pure.
    http/accounts.ts  who is calling, what they may do, and the account routes
    core/runner.ts  the job state machine
    core/propose.ts a recording → a workflow. Pure, deterministic, heavily tested.
    core/inputs.ts  a workflow's signature, derived from its steps. Pure.
    core/health.ts  what each step is matching on now vs. as recorded
    core/portable.ts  the export/import bundle: what travels, what is refused. Pure.
    core/assets.ts  content-addressed blob storage
    ws/             protocol + connection hub
    http/api.ts     the control API the MCP surface and the extension call
    http/dashboard.ts  the whole dashboard, one template literal
    http/extension.ts  the extension as a zip, served at /extension.zip. No deps
    mcp/tools.ts    the tool surface an agent sees, built per session
    mcp/session.ts  one agent session: its project binding and how it calls
    mcp/bin.ts      stdio entry — a process per session
    mcp/http.ts     Streamable HTTP entry — a session per Mcp-Session-Id
    mcp/client.ts   reaching the daemon from a spawned process (and starting it)
    mcp/direct.ts   reaching the daemon from inside the daemon
extension/      Chrome MV3, plain JS, no build step
  src/background.js        service worker: one WebSocket, dispatches steps to tabs
  src/content/replay.js    the step executor — used by replay AND by recording
  src/content/recorder.js  the in-page control panel: pick, name, act, add
  src/backend.js           the daemon's address, fixed, and this browser's session
  src/panel/               the popup behind the toolbar icon: Workflows, Tickets, Notifications, Sites, Settings
  src/content/qa.js        the round ticket button and the element picker, on supported sites
  src/content/qa-hook.js   the page-world half: recent errors, failed requests, the component
  src/qa/                  worker side of tickets (worker.js), the form (composer.*), dictation (voice.*)
android/        Kotlin, Jetpack Compose: the dashboard as a phone app (see the Android rules below)
```

## Working here

- **`npm run build`** compiles the server. The extension needs no build — reload
  it in `chrome://extensions` after editing.
- **`npm run build` is the only thing that typechecks.** `npm test` runs the
  suite under `--experimental-strip-types`, which strips types without checking
  them — a green suite says nothing about `tsc`. Run the build before declaring
  a change done; `exactOptionalPropertyTypes` in particular catches things the
  tests cannot.
- **`npm test`** runs `check:generic` and then the tests with
  `node --experimental-strip-types` against `src/`, so **no TypeScript parameter
  properties, enums, or namespaces** — strip-only mode rejects them. Write
  `constructor(deps: X) { this.deps = deps }`.
- **`server/test/browser.test.ts` drives the content scripts in real Chrome**
  via puppeteer-core, with a stub `chrome.runtime` that holds the recording.
  `dashboard.test.ts` drives the dashboard against a real daemon. Both skip
  themselves when no Chrome is installed. The control panel and the replay
  engine are not testable any other way, and both of the worst bugs in this
  project's history lived in them.
- **Mind the machine's memory.** The suites that start Chrome (`browser`, `dashboard`, `*.chrome`) and an Android build
  are each heavy, and other work shares the machine: look at free memory first, run at most two of them at a time and
  never beside an Android build, and finish a build with `./gradlew --stop`, whose background process otherwise stays.
  Run suites under a hard limit, so that one that runs away is stopped and not the machine:
  `systemd-run --user --scope -q -p MemoryMax=2G -p MemorySwapMax=0 node … --test test/x.test.ts`.
  Never compare files or pictures with `assert.deepEqual`: when they differ it writes the difference out byte by byte, and an
  8 KB file took 10 GB that way (2026-12-24). Use `assert.ok(a.equals(b))`.
- Source uses `.ts` import specifiers; `rewriteRelativeImportExtensions` emits `.js`.
- **Finished work is merged into `main` (Nizar's rule, 2026-12-23).** Develop on a branch, run the build and every suite on
  what will be merged, check the change in the running product, then push, open a pull request and merge it. Do not leave
  finished work on a branch, and do not merge anything with a failing or unrun check: say what is missing instead.
- **Merging to `main` publishes the extension** (Nizar's request, 2026-12-26). `.github/workflows/ci.yml` runs every suite, then
  `scripts/store.mjs` uploads `extension/` to the Chrome Web Store and submits it for review, unless the store has that version
  or is reviewing another; a timer sends what had to wait. So a change to the extension raises the version in its manifest, and a
  pull request that does not is refused. The listing, the reasons for permissions and the data answers cannot be sent this way: a
  change that adds a permission needs a person in the store's dashboard first. No key is stored; Google trusts that one workflow
  file on `main`, so renaming it means changing the trust too (the wiki's page on registered services). Never give the job's
  permission to a workflow that runs on somebody else's pull request.
- `ATELIER_HOME` and `ATELIER_PORT` isolate a test instance. Use them rather than
  touching `~/.atelier`.

## Rules that are not style preferences

**The wire protocol is duplicated.** `server/src/ws/protocol.ts` and
`extension/src/protocol.js` describe the same messages. Change both, or the
daemon log fills with silently ignored frames.

**Nothing is inferred from a recording.** The person building a workflow states
what each step acts on, what it does, and who supplies its value. The old
recorder watched them work and guessed all three from a trace, which cannot
contain intent — it got the common case exactly backwards often enough that
every recording had to be corrected afterwards. Do not add a heuristic back. If
something is not known, ask for it at the moment the answer is obvious, which is
while the person is looking at the thing.

**Recording and replaying are the same code.** `content/replay.js` performs a
step whether it is being recorded or replayed, and the panel calls it for every
Add step. That is what makes a step that cannot be performed get refused while
somebody is still looking at the page. Never grow a second executor for
recording; there would be nothing to keep the two in agreement.

**What a step *does* is never editable. Where it looks, what it types, and
whether it is there at all are — but only on the dashboard.**

The two halves are not the same rule and the distinction is the point. During a
recording each step is performed against the page the previous one left behind,
so a list you can edit in the middle stops describing anything that was actually
done: the panel therefore offers no per-step delete and no way back to the
action, and Start over is the only way back. A *saved* workflow is not that. It
is an artifact being maintained, and the alternative to dropping one stray click
from it is re-recording the other nineteen — exactly the cost `repair_step`
exists to avoid. So `removeStep` is offered on the workflow's page and as
`remove_step`, and nothing anywhere re-actions a step, because a step nobody
performed is a step nobody checked.

Removal takes three things with it, and leaving any one is a bug that surfaces
later and somewhere else: the step's health, because what it matched on says
nothing about anything now; a `waitAfter` on another step whose selectors are
exactly the removed step's, or it sits out its whole timeout waiting for
something nobody will take; and the workflow's signature, which is derived from
the steps, so a removed dynamic step stops the agent being asked for a value
nothing types.

**A workflow settles between steps, and a second is the floor.** Different from
waiting for an element, which replay already does by retrying a selector until
the step's timeout — anything that can be waited *for* is handled. This is for
what cannot be: a framework re-rendering, a handler on the next tick, an
animation finishing so a click lands where it looks like it will. None of those
announce themselves, so the only honest answer is a pause. `stepDelay()` clamps
in one place so every road in — the dashboard, `set_step_delay`, a hand-written
workflow, a row written before the column existed — arrives at the same answer,
and the runner takes it *between* steps only, never before the first or after
the last.

**Waiting is a poll, and adding an observer would be a regression.** Replay
retries the selector list until the step's timeout. A MutationObserver has to be
registered and torn down on every path including the failing ones, and answers a
question nobody asked: a step whose element is not there yet and one whose
element is about to appear are the same situation. The only knob is patience,
set per step in `propose.ts`.

**Every workflow needs a non-empty `origins`.** The API rejects a save without
one. This is the guardrail that stops a mis-edited workflow acting on whatever
tab is focused — do not relax it for convenience.

**Never record a secret.** A password or OTP field offers exactly one action —
the one that parks the job — and `actionsFor()` short-circuits to it rather than
filtering. That is deliberate: "capture its text" and "capture its placeholder"
both applied on the way through, and either would have written the secret into
an asset. If you add an input type, decide explicitly which side of that line it
is on.

**A description is the only thing on a workflow that is neither recorded nor
derived, and it is never invented.** The steps, the inputs and what it produces
all say what a workflow *does*, and an agent reads every one of them; none of
them says whether it is the right thing to call. So the panel asks at Save, the
workflow's page lets it be written later, and `describe_workflow` lets an agent
write down what it worked out. When there is none, `summarise()` composes a
mechanical line **at display time** and says it is standing in — a generated
sentence *stored* as the description is how a library ends up looking documented
when nothing has been documented, and nothing can then report that a workflow
has never been explained. Do not put one back in `propose.ts`.

**A static value is never shown to the agent.** It is absent from the workflow's
inputs and no tool reports it. That is the point of marking one, and it is what
makes it safe to type an API key into a settings field while recording.

**A bundle never carries the text typed while recording unless a person asked
for it on the dashboard, and nothing imported arrives active.** `core/portable.ts`
decides what travels. Ids, project, browser profile, status, health and history
are local to one install and stay behind. A static value is where an API key
typed into a settings field ends up, so `workflows.export` only includes values
when `includeValues` is passed — the dashboard's checkbox does, and the
`export_workflows` tool deliberately has no such switch, because an agent that
could ask for one would be shown what this tool exists to keep from it. Import
checks the whole file before saving anything (all or nothing), holds the same
non-empty `origins` rule as save and normalises each to a real http(s) origin,
derives inputs from the steps instead of believing the file, saves every
workflow as a draft, and never overwrites: a taken name is skipped, or saved
beside the original under `rename`. Do not add an overwrite option to import;
replacing a workflow somebody relies on is a decision, not a file's.

**The daemon carries its own copy of the extension, and the dashboard says
whether it worked.** `GET /extension.zip` is built from `extension/` on every
request (so it cannot disagree with the folder), and the Dockerfile copies
`extension/` into the image — do not put it back in `.dockerignore`. Connected
is only ever read from the extension's own `hello`, which now carries its
manifest `version`; the dashboard compares that with the bundled one and says
*out of date*. Nothing can install the extension for the person — Chrome allows
only Load unpacked — so do not build a flow that pretends to.

**`blocked` is not a failure.** A job that hits a login wall or a captcha parks
and resumes on the same step. Do not add automatic retries around it — the only
sensible retry is a human looking at the screen.

**The action is a popup, not a side panel.** It closes the moment it loses focus,
so nothing that has to survive the person interacting with the page may live
there — that is what the in-page control panel is for. The popup's job on
Record is to start the recording and `window.close()`; the name is asked for in
the page, where the person is already looking.

**The extension says what it does and is agreed to before anybody can sign in** (the store's rule: the disclosure is in the
product, not only in a policy). The popup shows it in place of the sign-in form, and until then neither the popup nor the
worker contacts the daemon (`hasAgreed` in `backend.js`). It, `/privacy` and the store listing say the same things: when what
is collected or sent changes, change all three and raise `CONSENT`, so people are asked again. The wiki's store page holds
the listing's text and the reason for every permission.

**The popup is about the site in front of you.** Five tabs: *Workflows* (this site's, each with a
page of its own for test run, activate and repointing), *Tickets* (this site's, or a way to enable
reporting on it), *Notifications* (what agents said about this person's tickets, on any site), *Sites* (what this browser may use) and *Settings*. Everything else is one click
away on the dashboard, including blocked and running jobs: the toolbar badge counts what is blocked and
the dashboard's Warnings page is where it is resumed or cancelled. Signed out, the sign-in is the
whole popup.

**Never rebuild a list that has a button in it unless it would look different.**
A click is a mousedown and a mouseup on the *same* element; destroy it in
between and the browser fires `click` on the nearest common ancestor, so the
handler never runs — silently, with nothing to see. The popup re-rendered on a
poll, on every state push, and on `window.focus`, which fires the moment you
click into a popup that did not have focus, so **every** dynamically drawn
button was swapped out from under the click meant for it. Record and Retry
always worked because they are written in the HTML. `render()` compares a
signature and returns early, holds any frame that arrives while a pointer is
down, and there is no focus listener.

**Every popup action reports what happened.** Two of them once had
`try { … } finally { refresh() }` and no `catch`, so a failure was silent. `act()` runs
them all and `said()` shows the outcome — the real error, or what it did — as a message on the
page under the popup (`#atelier-toast`), or in the popup's `#said` when the tab cannot be drawn on.
The toast is outside `#atelier-root`, so the step executor skips it by name.

**Do not add a permission without checking the browser has it.** A permission
Chrome does not recognise is not ignored quietly: it puts a warning on the
extensions page for as long as the extension is installed, and buys nothing.
`localNetworkAccess` was added on the strength of the string appearing in
Chrome's binary; it is a policy and a feature flag, not something an extension
may ask for. A test now holds the permission list to names that have been
checked.

**A name is what a thing is called, not everything inside it.** `textContent`
concatenates every descendant regardless of layout, so a list row with a title
and a description came back as one run-on string, chopped mid-word at the
length cap, and was used as the step's name *and* as a selector.
`readableName()` takes the first line of `innerText` — a block boundary is a
newline — and cuts at a word.

**The panel reads from the daemon directly, and through the worker only when it
cannot.** `panel.js` fetches `/api/overview` over HTTP itself, because routing
panel state through the worker meant a sleeping or wedged worker made the popup
claim the daemon was down — and an MV3 listener that returns `true` without
calling `sendResponse` hangs the caller forever with nothing logged anywhere.
The worker is needed to *drive* a browser (tabs, scripting, recording); it is
not needed to *describe* one.

The fallback is there because a document's own request can be refused where the
worker's is not (a browser policy, a filtering extension), and then every button in
the popup quietly does nothing. **Only a transport failure falls back** — an error the daemon
returned is an answer, and asking again down a different road would hide it.

**Every `chrome.runtime` call from a content script goes through `send()` in
`recorder.js`.** Reloading the extension destroys the context an injected script
belongs to while the script keeps running in the page, listeners attached and
panel on screen — so every call after that throws "Extension context
invalidated", once per click, forever. `send()` checks `chrome.runtime.id`,
catches the synchronous throw, reads `lastError` so Chrome does not log an
unchecked one, and tears the panel down. A dead context is an expected state,
not an exception. The test stub therefore carries a `runtime.id`, because real
Chrome always does and the guard is meaningless without it.

**Every message the worker accepts must be answered.** `route()` is wrapped so
that a throw still replies, and an unhandled `msg.t` still replies. Returning
`true` from `onMessage` and then not responding is the single worst failure mode
in this codebase: it is silent, it is invisible in DevTools, and it presents as
a frozen button.

**A worker broadcast does not reach a content script.**
`chrome.runtime.sendMessage` from the service worker goes to extension pages
only. The panel therefore re-reads the recording with `record.state` after every
change rather than waiting to be told — which is also why the worker is the only
thing that holds it.

**A selector lands on an element; a step acts on a control, and they are often
not the same one.** Web components very commonly mirror their attributes onto
the host and keep the real control inside, so `[placeholder="…"]` matches the
wrapper — first in document order — and the textarea is a child of it. Both
sides resolve through to the control: `replay.js` before acting, `recorder.js`
before deciding what the action list may offer, so what the panel promises is
what the step does. **One control inside a wrapper is that control; more than
one is ambiguous and the step refuses**, because typing into whichever came
first is not a mistake anyone notices quickly.

**Never hand a native setter a receiver it does not belong to.** The value
setter is taken off `HTMLInputElement.prototype` because a framework's own
property descriptor sits on top of it — and calling it on anything that is not
exactly that type throws `Illegal invocation`, which is a browser internals
message shown to somebody who was typing into a box. `setValue` picks the
prototype from what the element *is*, and falls back to a plain assignment for
anything else rather than throwing.

**Everything Atelier draws lives under `#atelier-root`, and that root is in the
top layer.** A site's own sheet — `showModal()`, or the popover API — paints in
the top layer, which is above *every* z-index; 2147483647 is the largest number
CSS takes and it loses every time. Chrome's rules, measured rather than assumed:
popovers order among themselves by when each entered, and re-entering moves you
to the front; a modal dialog is painted above every popover whatever the order;
and a popover under a modal is not inert but is not hit-testable either, because
hit testing routes everything to the modal. So there are two moves and
`keepOnTop()` picks between them by looking: be a popover, and *when a modal
dialog is on top, move inside it* — a top-layer element paints its whole
subtree, so a child of the site's own dialog is above the dialog and reachable.
Do not replace this with a bigger number.

**`#atelier-root` is the viewport and the containing block for everything in
it.** Both halves matter once we may be living inside a site's dialog: a
`position: fixed` child is positioned against the nearest ancestor with a
transform or a filter, not against the viewport, so inside such a host the panel
would arrive offset by wherever that host sits. The root declares its own
transform so it is always that ancestor, and `pinOrigin()` measures where the
root landed and slides it back onto the viewport's origin. Measuring rather than
keeping a list of the properties that establish a containing block: that list
grows, and a missing entry is a bug visible only on the one site that used it.

**`#atelier-root > * { pointer-events: auto }` must stay the last rule in
`overlay.css`.** The root is window-sized and takes no clicks, so its children
take their own back — but every control starts with `all: unset`, which resets
`pointer-events` to the inherited `none`. Both selectors are one id, so they tie
and the later one wins. Declared earlier, the launcher became unclickable *and*
invisible to `elementFromPoint`, which is how the panel decides whether it has
been buried — so it concluded it was under a site overlay while sitting on top
of one.

**Two dynamic steps cannot ask for the same name, compared on what the name
becomes.** `"Same text"`, `"SAME Text"` and `"same_text"` all serialise to
`same_text`; the caller passes one value per name, so two fields sharing one
would both receive it — silently not what anybody who drew two boxes meant.
`core/inputs.ts` owns the rule (`inputKey`, `askedName`, `nameClash`) and
`extension/src/background.js` mirrors it, the way the wire protocol is mirrored.
It is checked in the composer *before the action is performed*, because
performing it would move the page on for a step that is then refused; in the
worker, because a stale panel must not slip one past it; and in
`repo.setStepValue`, which is where the dashboard and `set_step_value` both
arrive.

**Everything Atelier draws lives under `#atelier-root`, and the executor skips
it.** The control panel is in the document while a step is being performed
through `replay.js`, so a text selector looking for "Save" would find the
panel's own Save button. The skip happens *inside* `resolveOne` rather than
after it: a selector that matches our panel first and the real control second
would otherwise resolve to the panel, be rejected, and take the whole candidate
down with it.

**`[hidden] { display: none !important }` in both stylesheets is load-bearing.**
The `hidden` attribute is implemented by the UA rule `[hidden] { display: none }`,
which any author rule setting `display` outranks — `.banner { display: flex }`
kept the offline banner permanently on screen no matter what the JS set, and
cost most of a debugging session. Both surfaces toggle visibility with `hidden`,
so do not remove that rule.

**Recording state lives in `chrome.storage.session`, never in a module
variable.** MV3 terminates the service worker after ~30s without events, and
building a workflow is time spent interacting with the *page*. A module variable
is gone by the time the person presses Save, and every step goes with it,
silently. The same applies to anything else that must outlive a single burst of
activity.

**The launcher is draggable and clamped, and the clamp is the load-bearing
half.** It is `position: fixed`, so one dragged past an edge is not scrolled
back into view by anything — it is gone for the rest of the recording, and Save
with it. `clampLauncher()` runs on every move, on window resize, and when a
navigation rebuilds the panel into a window that may be a different size.
Position is inline `!important` because the stylesheet's placement is
`!important` too, and is remembered in `sessionStorage` — wrapped, since an
opaque origin throws SecurityError on every access to it.

**A stub that always succeeds cannot fail.** The popup's tests replaced `fetch`
with something that always returned data, so a popup whose every request was
being refused looked exactly like one that worked — and the bug shipped. Any
test that stubs a transport needs a sibling that stubs it *refusing*.

**No settings page.** Anything the daemon or the extension can work out — the
port, the profile, the timeouts — is worked out. A new user-facing option needs
a reason that survives "could this be inferred?". The one page called settings
is a project's own — its name, token, export, deletion and people — and it is
the admin's; it is not a place for options.

**The backend is `https://at.nh66.org`, fixed, and no surface offers to change it** (Nizar's
decision, 2026-12-23). It is written once per part: `extension/src/backend.js` (and the same host in
the manifest's `host_permissions`), `PUBLIC_ORIGIN` in `server/src/paths.ts`, and `BACKEND` in
`android/app/build.gradle.kts`. Do not add an address field, a port probe or a fallback to
localhost. It is the one site the core may name. Files the daemon hands out carry a token, so
`originFor()` puts the https address in them whatever host was asked; the exception is a daemon
reached over loopback, which names itself so that a local or test daemon's token never goes to the
public one. A session is stored with the address that issued it and never sent to another.
`ATELIER_HOME`, `ATELIER_PORT` and `ATELIER_BIND` configure where a daemon runs, not where clients
look, and stay. **A test of the extension must use `extensionFor(port)`** (`server/test/extcopy.ts`):
it edits a copy and throws if the edit did not take, because a test that silently kept the real
address would sign in and file tickets on the live server.

**There are three roles, per project. Between admin and user the line is one page;
the third is a customer.** An *admin* can open a project's settings page; a *user* can do
everything else in the project — record, run, activate, read assets, copy the
connection file. `core/auth.ts` classifies every route: `ADMIN_ROUTES` (rename,
note, rotate the token, delete, members, invites), `ACCOUNT_ROUTES` (about the
person, not a project: list, create, switch), `PUBLIC_ROUTES` (sign in, set up,
accept an invite), and everything else is a member route. A test walks every
`projects.`, `members.`, `invites.` and `auth.` route and fails on one that is
not classified, so a new one has to say which it is. Enforcement is on the
server (`authorize()` before any handler runs, plus the HTTP paths for export,
the connection file, assets and upload); hiding the page is courtesy, not the
rule. A project always keeps at least one admin — demoting or removing the last
is refused, inside one transaction.

**A *reporter* is the third role, for a customer or a tester, and is an allow-list,
not a member with parts taken away.** The member default is far too much for someone
who only reports a problem: workflows, runs, assets, the connection file. So
`REPORTER_ROUTES` in `core/auth.ts` names what a reporter may call (the QA
configuration and the ticket routes) and `mayCall` refuses everything else; a new route
is closed to reporters until someone adds it there. They get no connection file, no
upload, only the assets of their own tickets, a minimal overview, and an agent never
drives their browser (`isTeam`). A reporter sees only their own tickets and may comment, close and reopen them, and delete one nobody has started on; the team sees all of them and sets every status.

**Tickets are filed by a person, from a page, for an agent to work.** Where a ticket says it came from is
taken by the worker from the tab, never from the form, which any page can frame.
`/api/tickets.create` and `/api/qa.config` refuse an agent's token, and the QA-site
routes are admin routes, so none of the three has an MCP tool — the same exception as
`auth.`, `members.` and `invites.`. The agent half is `list_tickets` (open ones by
default), `get_ticket` (with the screenshots as images and a hint for reproducing) and
`update_ticket`, whose `expect` is the status the agent believes the ticket has, so two
agents cannot both take the same one. A ticket's `description` is what the reporter wrote
and nothing else; an empty title is composed **at display time** and never
stored (an agent is told; the dashboard does not mark it, since the form asks for no title), for the reason a workflow's description is never invented. **A status is a label the
team makes, never a fixed list.** A project starts with New, In Progress, Testing, Done and
Closed (Nizar's list, 2026-12-24; made on the first read, which also moves tickets filed under the old `in_progress`-style keys
onto the label that means the same) and adds, renames, reorders and removes them freely
(`ticket_status`, `tickets.statuses.*`). The first is where a new ticket lands; one marked *finished* is
what "open" leaves out, which is what `list_tickets` shows by default. `ticket.status` holds the name, a
rename carries the tickets and their history with it, and a name is matched without regard to case or
punctuation so an agent's `in_progress` reaches "In Progress". A reporter may only reopen (the first
column) or shut (the one called Closed, else the first finished) their own ticket. Arranging the board is
a person's call: the column routes refuse a reporter and an agent, and there is deliberately no tool for
it; `update_ticket` names a status and, if it is not one, answers with the ones there are. The extension
mirrors the kinds and site-pattern rules in `extension/src/qa/shared.js`, and a test holds the two
together.

**Tickets are read on the dashboard, never edited there and only listed in the extension. Atelier carries them; it does not work them.** Reporters file them and agents move, assign and comment on them (`update_ticket`); the dashboard has no status, priority, assignee or comment control and a card cannot be dragged, so a person reads the board and the drawer and nothing on either changes a ticket.
**The exception is the person who filed it (Nizar's decision, 2026-12-23).** While the ticket has never been
moved from the first column they can delete it (`tickets.delete`), in the drawer or in the popup's Tickets tab; once
it has been moved, or an agent has written to them, they can comment on it, in the drawer or the phone app's notification. The daemon says which (`canDelete`, `canComment`). Nobody else can delete it, an admin or that person's own agent included, and once it has been moved it stays, even if it is moved back. A comment is not a move. Its screenshots go
with it and its number is never used again (`ticket_last_number`). What the board does let the team arrange is its columns. The Tickets page is a tab of
the dashboard (`#tickets`, `#tickets/T-3`): a board with one column per status, which the team
rearranges by dragging a header or from its menu (the order is kept on the daemon), filters, and one ticket in a
drawer over the board with what the reporter said and showed, its activity, and the technical details folded
away. A reporter gets the same board with their own tickets and no column controls. The extension has no page of its own for a ticket: the popup's Tickets tab names the ones filed on the
site in front (title, ref, status), and a row, the button's menu and the "filed" toast all open the
dashboard's page (`openTickets` in `extension/src/qa/worker.js`, in the dashboard's tab if there is one). A reporter's dashboard is that one page
with their notifications and the project switcher, and nothing else (`body[data-reporter]`); the rest of the nav is the team's. Do not grow the popup's
list into a second tickets view: no filters, no detail, no comments; deleting one's own untouched ticket is the only change made there.

**Priority is always shown and decides the order** (Nizar's request, 2026-12-24): urgent, high, normal, low, then the latest
change, in each column and in what agents are given, by the one `ORDER BY` in `listTickets`; never sorted again by the client. The archive is by date.

**Finished tickets leave the board for the archive** (Nizar's request, 2026-12-24): seven days after they came to a finished column,
or as many as the project's admin says, or never (`project.archive_days`, `projects.setArchive`). It is a date on the ticket
(`archived_at`) and not a column, so it keeps the status it ended with. `archiveDue` runs when tickets are read; there is no
timer. The days count from the move (`status_at`), not from the last comment. Any change of status brings a ticket back and starts the
days again. Every list, count and search is of the board unless it asks for `archived`. The first column is never archived from.

**An agent can write to the person who filed a ticket, about anything it judges worth saying** (Nizar's request, 2026-12-24).
`notify_reporter` puts the message on the ticket as a comment and in `notification`, both or neither, and it reaches that person's
dashboard (the bell in the header), popup (its *Notifications* tab, the toolbar badge, a system notification) and phone (the
bell, a system notification). Do not add reasons, categories, a limit on how often or on which status: what to say is the agent's
call. The rules that hold:
- It goes to the reporter alone, across all of their projects, and only while they are in the ticket's project. When nobody can be
  reached the agent is told so and nothing is sent. `ask_human` is the other thing: it asks whoever the agent works for.
- Only the reader says it was read: `notifications.seen` is an account route, refused to a project token, and has no tool.
  Showing the ticket on the dashboard or the phone, or answering it, marks it; one read anywhere is taken down everywhere.
- It is answered by a comment, on the dashboard or the phone, also while the ticket is still in the first column. The popup
  lists them with a *Reply* that opens the ticket on the dashboard with the box ready; there is no reply box in it. The
  dashboard's list has one under each message, and shows what was answered.
- What was already shown is kept in storage (`toldNotices`, `Store.told`), never in a variable: the worker is stopped all day,
  and each would be shown again.
- What an agent changes through a tool is pushed to open pages like a person's change (`announce` in `mcp/direct.ts`).

**The ticket button lives in its own closed shadow root, and nothing typed goes
near the page.** `content/qa.js` draws under `#atelier-qa-root` (a popover in the top
layer, moving inside a site's modal dialog, with a constructable stylesheet and DOM
only, so a strict policy or Trusted Types cannot stop it). It is not `#atelier-root`:
that one belongs to recording, and the script stands down when it is there. Text fields
exist only in the form, an extension page in a frame, because a field in the page's own
document would give every keystroke to the site's shortcut handlers; the page script and
the form talk by `postMessage` with a nonce that is in the form's address, accepted only
from that frame. Pictures are made in the worker (`qa/pictures.js`) from `captureVisibleTab`, since a page's
policy can block reading pixels in a content script. What is collected is what identifies
the problem — address, window, the element and its selectors, trimmed markup **without
any typed value**, recent errors, failed requests with the query string cut — and never a
password, card or one-time-code field, cookies or storage. The person can attach
files (`#attach`, dropped anywhere on the form, or pasted): ten, 25 MB together, sent in the one request that files the ticket, so
a ticket is never filed with half of them. The limits are written twice, `qa/shared.js` and `http/tickets.ts`, and a test holds them
together. A file is an asset, served sandboxed when it could carry script, reached by a reporter only on their own ticket, given to an
agent by id (a picture as an image), and deleted with the ticket. The form is moved by its heading: the handle is the page
script's, laid over the frame, because a frame that moves under the pointer cannot measure the drag. Where it was put is remembered per site.
The form asks for no title and folds nothing away: what is on it is in sight, and the page errors and the
element's code can each be left out (Nizar's decision, 2026-12-24). Each file takes an optional comment (`note`), shown beside it on the
dashboard and to an agent. The text box is made taller by a handle of our own that measures on the screen, because the frame
moves up as the form grows and the browser's handle would run away from the pointer. Voice typing is the browser's speech recognition in the form; where that is
refused it falls back to a small window of the extension that is asked once.

**A ticket can point at several things, on several pages** (Nizar's request, 2026-12-24): up to ten (`MAX_ELEMENTS`, written twice).
- The ticket being written is the worker's (`qa/draft.js`), one per tab, in the extension's own database: loading a page destroys the
  form. It goes when it is filed, closed, or its tab is; when a page loads, the form opens again with it. A form in another tab
  can be continued in this one, and there is never one in two tabs.
- Where each thing was is what the browser said its tab was on when it was pointed at. The ticket's address is the first one's.
- **One picture per page**, with everything selected on it outlined and, when there are several, numbered. The browser gives only
  what is in the window, so views are kept without outlines and joined by their place on the page; the stretch nobody showed is
  left out and marked. When something pointed at before has moved or gone (`joins` in `content/qa.js`), the views go one under
  the other instead, because an outline at the old place would be round the wrong thing.
- With several pages, a page's picture has its path as its description, without the query, which can carry a token.
- `ticket.elements` has them all and `ticket.selection` the first: an extension from before sends and reads only that.
  Every page's site is checked against the project before anything is stored.

**A picture of a tab needs the browser's *all sites* permission, and the button on the
page cannot get it.** `captureVisibleTab` is allowed only with `<all_urls>` (measured:
`http://*/*` plus `https://*/*` is not enough) or `activeTab`, and `activeTab` is granted by
a click on the toolbar icon, a shortcut or the context menu, never by a click inside the
page. So the popup's Sites tab has a *Screenshots* row that asks for
`<all_urls>`; the worker checks before it captures; and without it the ticket is still filed,
with the form saying why there is no picture and what to press. Do not reach for the
debugger to take the picture instead: it puts a "debugging this browser" bar on a
customer's tab and moves the page by the height of the bar in the very picture.

**The form is addressed by the origin it announces, and the worker names where a ticket
came from.** `getURL` returns a dynamic address because the form is exposed with
`use_dynamic_url`, but the frame's real origin is different, and a `postMessage` aimed
at the first is dropped without a word. The page script therefore waits for the form's
`ready` (right frame, right nonce, an extension origin) and answers to the origin that
message came from. The worker takes addresses, titles, elements and pictures from
what it kept itself, not from the form, which any page can frame.

**One site can be several projects, so the form always says which one, and never guesses** (Nizar's point, 2026-12-24). A site
in the list may carry a part, `example.com/admin`. The part only decides which project a ticket *starts* on (`pickProject` in
`qa/shared.js`): the closest part, then the host by name, then a wildcard; a tie goes to the project last filed to from that site in
this browser, and with none the person must choose. Every project on the host stays selectable on every page of it, since a problem
seen in one is often another's, so the button, the permission and the daemon's check look at the host alone. The daemon therefore
sends both: `sites` as written and `domains`, their hosts, which is all an older extension knows; when one of those saves
`domains`, the parts already there are kept.

**A site is supported by the project's list, and permission to touch it is a click.**
An admin keeps the list (the dashboard, or *Enable reporting on this site* in the popup); each
person's browser must be *allowed* it, which only a click inside the extension can do, so the Sites
tab has *Allow* and *Deny* for each and the request is the first call in the handler. The browser does
not remember a no, so the extension does (`deniedSites`): a denied site is not asked about again, and
its permission, with `<all_urls>` that would still reach it, is given back. Chrome match
patterns have no ports, so a `localhost:3000` entry is matched on the host in the pattern
and the exact port by the script. The worker registers the scripts only for granted sites.

**Nothing about accounts exists until the first account is made, and then
everything is gated.** Before it the daemon is open exactly as it was. The
first account is created on the dashboard with a name, email and password. There is
deliberately no setup code yet (hardening comes later), so whoever reaches the
port first owns every project on it; claim it promptly. It becomes admin of every
existing project, once, in a transaction; creating it closes the sockets of
browsers that connected while the daemon was open. After that: a page signs in
with an HttpOnly cookie and must send `x-atelier-ui` on a write (the header is
not in the CORS allow-list, so another origin cannot — the cookie alone is not
enough); the extension and the phone app send an
access token as `x-atelier-session`, and in the WebSocket `hello` because a socket carries no headers; a project's token opens `/mcp` and `/api` only, as a plain
user of that one project, never an admin. Only hashes of sessions and invites
are stored. Passwords are scrypt. Failed sign-ins are throttled.

**A sign-in lasts sixty days from its last use, and only the daemon ending it logs anyone out (Nizar's decision,
2026-12-23).** The `session` row is the refresh token; the extension and the app keep it, send it only to
`auth.refresh`, and get an access token that lasts an hour (`access` table). Use of any kind moves the sixty days
(`keepSession`, written at most once a day). The refresh token is not replaced on use: the popup and the worker, or
the app and its service, renew at the same moment, and replacing it would log out whichever came second. A page's
cookie is the session itself, because pictures, downloads and the live stream cannot renew and retry. A dead access
token is answered 401 on public routes too, or a client would read "nobody is signed in" as an answer.

**Every client has one request handler, and nothing calls the daemon around it.** `callDaemon` in
`extension/src/backend.js` (popup and worker), `request` in `http/dashboard.ts`, `Api.call` with `Session` in the app.
On a 401 it renews once and asks again. It logs out only when `auth.refresh` answers 401 with `ended: true`; a dead
network, a 5xx, a proxy's error page or its own 401 keep the sign-in. Logged out, the login page is shown and nothing
is sent until somebody signs in: no polling, no socket, no health check. An answer that arrives after a new sign-in is
about the old one and must not undo it. A test holds the extension and the dashboard to one `fetch` each.

**Signing in with Google is one web client and one flow, on the server** (`server/src/http/google.ts`, Nizar's request,
2026-12-23). On when `ATELIER_GOOGLE_ID` and `ATELIER_GOOGLE_SECRET` are set; tests answer for Google with `setGoogle`.
What is registered with Google, and with the mail provider, is recorded in the workspace wiki's page on Atelier's
registered services: change that page in the same change.
- An account is found by Google's id for the person, never by address. An address opens an *existing* account only when
  Google speaks for it (its own mailboxes, a Workspace); for any other its owner signs in and connects Google from `/account`.
- If the existing account never confirmed the address, everything its maker set up is removed before Google is
  connected: password, sign-ins, mailed links, connector tokens. Check the stored date, not `confirmed()`.
- The extension and the app get a one-time code at their own address, traded at `auth.exchange` with a verifier that
  never left them. The addresses are matched exactly. Never add a route that answers "has it finished yet": whoever
  sent the link would receive the sign-in.
- The extension runs it in the worker, since the popup closes when the window opens. The app uses the browser, never a
  web view, and comes back on a scheme that is its own application id.
- Google wants a public privacy page: `/privacy` (`http/privacy.ts`). It states what the code does and nothing more, so a
  change to what is stored, or to who receives it, changes that page too.
- The first account is made with a password. A person with no password sets one by the reset link.

**A project is `owner/name`, like a repository, and that is its address** (Nizar's decision, 2026-12-24). `core/names.ts` holds
the rules. A name is unique among its owner's projects and nobody else's, so never look a project up by its bare name
across the server: `pickProject` takes the list the caller may see and refuses a name two of them have.
- The owner is the account that made or imported it (`project.owner_id`), not a role. Other admins can do everything an admin
  can, but cannot remove or demote the owner, because the address carries their name.
- An owner's name in addresses (`account.handle`) is made from their name when the account is made and does not change.
  It cannot be a word the server answers at: a new first segment of an address goes in `RESERVED`, and a test checks.
- `/<owner>/<project>` is the same for everybody in the project, with the sections after it as a hash (`#tickets/T-3`).
  Opening it makes it that person's project on screen, before the first frame. `/` sends a person to theirs, and the
  browser carries the hash along, so links from before this work. Not being in it and it not existing get the same page.
- Whoever is signed out comes back to the exact address after signing in, with Google too.

**What a person looks at belongs to the person.** `account.active_project`,
not `meta.active_project`: several people use one daemon, and one global answer
to "which project is on screen" would show one person another's work. The
overview is built per watcher and per connected browser from that person's own
project and filtered to their memberships. An id that names another project's
job, recording or asset is refused even to a member of this one (`ownerOf` in
`http/accounts.ts`). An agent exploring can drive only the browsers of people
who are in its project (`Hub.scoped`). A person who belongs to no project sees
only a way to create one.

**Sign-in, sign-up, setup, an invite and the no-project state are pages with addresses** — `/signin`, `/signup`,
`/setup`, `/join/<token>`, `/welcome`, and `/forgot`, `/reset/<token>`, `/verify/<token>`, `/account` — served by the daemon as the same document as `/`
(`isPagePath`), real forms (Enter submits, password managers work), each with its own title. The app is at `/` with
its hash routes. Moving between auth pages is a `pushState` so Back works; a redirect the page makes for you is a
`replaceState` so Back is not trapped; asking for the app signed out goes to `/signin?next=<hash>` and signing in
returns there (only a hash or a `/join/` address is accepted as `next`). A regex in the dashboard's template literal needs its
backslashes doubled.
**The daemon decides which page a load is, before sending anything** (`pageRedirect`; Nizar's rule, 2026-12-23: the login
page is never drawn for somebody signed in). The cookie is HttpOnly, so only the server can know: it redirects, and it puts
who is asking and the first frame inside the document (`#start`), from which the page draws itself before the first paint.
Never serve a page that shows one thing and asks later whether it was right, and never hide that with a delay or a
spinner. After signing in the form stays until the first frame is there. The document is personal: `no-store`, no CORS header.
**They are designed as one set, and built from shared pieces** (`field`, `errLine`, `go`, `googleButton`, `gateSay`): the form
beside a picture of the product, which is dropped below 900px and on `/account`. Every button is the full width and the same
height, labels are in sentence case, and the picture is inline SVG with nothing fetched. A new page uses the same pieces;
look at it in both themes and at 360px before calling it done.

**Anyone who can reach the daemon may sign up** (`auth.signup`, the sign-in page's *Create an account*). That account belongs to no project and grants nothing: its owner makes a project or opens an invite. Do not gate signup; an invite is how someone gets *into* a project, and its role.

**Invites are a link, once.** An admin creates one for a role; the secret is
shown once, built into a link from the address the dashboard was opened at, and
spent in the same transaction that adds the member. It expires in seven days
and can be revoked. An invite can instead be *mailed*: then its link goes to that mailbox and is not in
the answer to the admin, because joining with it as that address also confirms the address.

**Account mail goes through `server/src/mail.ts` and nowhere else** (Brevo, Nizar's decision, 2026-12-23): confirming an
address, a forgotten password, a changed address, an invite, and a notice that a password or address changed. It is on when
`ATELIER_MAIL_KEY` and `ATELIER_MAIL_FROM` are set (`.env`, never committed) and off otherwise; off, nobody is asked
to confirm and nothing that needs mail is offered. Tests use `setTransport` and never reach the provider; test the
one that refuses too. The rules that must hold:
- A link's secret is stored as a hash, has one purpose and one address, runs out (reset 1 hour, the rest 24) and works once.
  Opening the link spends nothing, since mail scanners open links: the page has a button.
- `auth.forgot` answers the same whether or not the account exists, and does not wait for the mail.
- A reset or a changed password ends every other sign-in, live streams included. It leaves a person's connector tokens
  alone, since forgetting a password must not stop their agents; rotating the project token is what ends those.
- An unconfirmed address holds back making or importing a project and inviting by mail, nothing else. Signing up
  stays open, joining by invite works, and accounts from before this existed count as confirmed.
- Limits are per recipient and per day overall, never by network address (behind the proxy everybody has one), and the
  day's last part is kept for resets.
- A stranger's typed name is not put in a mail to a stranger, except an inviter's and a project's, made plain by `plainName`.
- No secret, link or recipient in the log.

**An agent can ask a person, and only a person can answer.** `ask_human` and
`wait_for_answer` (`http/asks.ts`, `db/asks.ts`) put a question to whoever the
connector belongs to: once accounts exist `.mcp.json` carries the downloader's own
token (`connector` table, one per person per project, same token each download), so
an agent's token says whose it is. A personal token is checked against membership on
every request, so leaving a project ends it in that moment, and rotating the project
token deletes every personal one too. The shared project token still works and
belongs to nobody; its questions go to the project's admins. The answer route and the
inbox route are account routes, which `authorize()` refuses to any project token: if
they were member routes an agent could approve its own permission prompt. `wait_for_answer`
holds at most 50 seconds and the agent calls again, because an MCP call cannot be
held for an hour. Claude Code's permission prompts arrive through a `PermissionRequest`
hook of type http (`/claude-hook.json` is its settings, `/hook/permission` the
endpoint): allow, deny, or — when nobody answers in time — `{}`, which is no decision
and leaves Claude Code asking in the terminal; the ask is expired at that moment so
the app never offers a button that does nothing. There is deliberately no rate limit
on asking. The dashboard keeps open asks, parked jobs and a detached browser on one page,
*Warnings*, counted in the sidebar and in the tab title, and on no other page; OS notifications need a secure context (HTTPS) and are
not built yet.

**There are two MCP entry points and one tool surface.** `tools.ts` is built per
session by `buildServer(session)`; `bin.ts` connects it to stdio and `http.ts`
connects one to each Streamable HTTP session. Add a tool in `tools.ts` and both
get it. An `McpServer` connects to exactly one transport, which is why this is a
factory rather than a module-scope singleton.

**A session's project binding must never be process-wide again.** It used to be
a module variable in `client.ts`, correct while one MCP process was one agent
session. The daemon now serves MCP over HTTP to many sessions at once, so
it lives in the object `createSession()` returns and the caller decides the
lifetime. A module variable here would mean two agents silently sharing a
project, which is the exact failure projects were introduced to prevent.

**A token belongs to one project, and that is how a session knows where it is.**
`/mcp` resolves the presented token to a project and binds the session to it
before the first tool call. There is no fallback to the daemon's active project
for an unrecognised token — an unknown credential resolving to *some* project is
how one client's work ends up in another's. The daemon-wide active project
exists only for an install that has no accounts yet; once it has them every
person has their own. A spawned stdio process presents its project's token as
`ATELIER_TOKEN`, which is how it gets through the same gate.

**`/mcp.json` must never carry `access-control-allow-origin`.** Every other
response does, for the extension. On the one response that contains a token that
wildcard would let any page the human visits read the credential and drive their
browser through it. `authorization` is likewise kept out of
`access-control-allow-headers`, so no page can even preflight a token-bearing
request. Neither omission is an oversight to tidy up.

**Every daemon capability needs an MCP tool.** The API routes exist so the MCP
surface can call them, not so a human can curl them — if a capability is only
reachable over HTTP, an agent cannot use it consistently and will improvise.
When you add a route to `http/api.ts`, add the matching tool in `mcp/tools.ts`
in the same change. The deliberate exceptions are `projects.rotateToken` — an
agent revoking its own credential mid-session would cut itself off, and the
decision is the human's — and every `auth.`, `members.` and `invites.` route, and the person's half of an ask (`asks.list`, `asks.answer`), `notifications.seen`, and the person's half of a ticket (`tickets.create`, `tickets.delete`, `qa.config`, `qa.domains.get`, `qa.domains.set`),
and the other admin routes (`rename`, `setNote`, `setArchive`, `delete`): a token is a string
in a config file, and a string must not be able to grant a role, make an
account or change who is in a project. `authorize()` refuses a project token on
all of them, and `projects.create` for the same reason: a project nobody is
admin of is a project nobody can open.

**A tool that only reads is marked so, in one table.** `mcp/annotations.ts` lists the
read-only tools (`readOnlyHint`) and the destructive ones (`destructiveHint`); a client
reads them from `tools/list` to decide whether a call may run without a person
confirming it. Marking is a promise that the call changes no browser, project or asset,
so anything that stores a file, runs script, moves the page or changes what the person
sees stays unmarked, and so does every tool added later until someone decides. A test
holds both lists.

**The core stays generic, and `npm run check:generic` enforces it.** No named
sites, no downstream paths, no one project's conventions — in code, comments,
docs or MCP tool descriptions. This is not tidiness. `run_workflow`'s input
description once instructed every session to prepend a style guide from a path
that existed in a single downstream project, so every other user of Atelier was
pointed at a file that was not there. The logic was generic; the words around it
had drifted, which is how this always happens. Describe the class of thing, not
the product.

**A recording becomes a workflow in `core/propose.ts`, not in a conversation.**
What it decides is small now — rank the selectors, put the confirmed name on
top, derive the inputs, write the notes, set the timeouts, prepend the starting
page — but it is fixed, so it belongs in code where it is deterministic and
tested. Never move a proposal decision back into a prompt.

**A proposal is saved `status: 'draft'` and only a human activates it.** Nothing
else in the system sets a workflow to `active`. A recording that could run the
moment it stopped is a recording nobody checked.

**Replay reports which selector candidate resolved, and it must keep doing so.**
The fallback list is what makes a workflow survive a redeploy and also what
hides one. That one field on `step.ok` is the entire early-warning system; a
refactor that drops it removes the only signal that a workflow is dying.

**Never build a selector from an element's current value.** It changes between
runs, so the selector is wrong by construction — and on a password field it
writes the secret into the workflow. See `docs/security.md`.

**A dashboard control that writes must redraw, not wait for the stream.** The
write pushes a state frame, and that frame arrives *during* the `await` — so the
page re-renders while the editor is still open, and then nothing renders again
to close it. The editor sat there looking unsaved over a value that had been
saved. Both `setStepValue` and `setDescription` call `renderWorkflowPage()`
after clearing their flag, and a test asserting only the database would not have
caught it.

**A region that is redrawn on every state frame goes through `paint()`, which
skips the write when the markup has not changed.** `#workflows` and
`#workflow-one` are rebuilt on every frame and every 25 seconds. Assigning the
same HTML again still destroys the nodes: it swallows a click in flight, closes
an open menu, drops keyboard focus and discards text somebody is halfway
through typing. State that has to survive a redraw lives in a module variable
(`menuOpen`, `editingStep`, `editingDesc`) and is written into the markup, so a
change in it repaints and nothing else does. Controls that must not be redrawn
at all (the export menu, the filter) are static HTML outside the region.

**The workflow list says what needs you, and only that.** Rows are grouped
*Needs you* (drafts, decaying), *Active*, *Off*; a group heading appears only
when more than one group has members. A healthy workflow's right-hand cell
stays quiet and an exception speaks. A draft row says *Review* and opens the
page: Activate is on the workflow's own page, after its steps and origins
have been read, and no list row offers it. An undescribed workflow still reads
as undescribed in the row and on the page, in words that say the sentence is
standing in. On the workflow page a step is silent unless it is not fine: its
rail node is coloured and its note is shown, otherwise it is one line. Disable
and Delete are icon buttons beside the primary action, each with an `aria-label` and a tooltip; Remove
step is revealed on hover and on focus, and always shown where nothing hovers.

**Assets are filtered and grouped by one set of rules in two places.** The Assets page
applies them in the browser and `core/assetquery.ts` applies them for the API and the
MCP tools; `test/dashboard.test.ts` compares the two on the same data, so a change to
one that is not made to the other fails. Tags are chosen by a person or an agent and
never derived: nothing tags an asset with its workflow or its type, because the page
already filters on both. The one exception is a ticket's pictures and files (Nizar's request, 2026-12-24), tagged when it is
filed with the domain it was filed on and "Ticket" (`ticketTags`); they are ordinary tags after that, and can be taken off. A tag is made the first time it is used and reused after,
matched without regard to case, and it stays in the project's list when nothing wears
it. Every asset action in the dashboard has an MCP tool (`list_assets`, `tag_asset`,
`list_tags`, `delete_tag`, `describe_asset`, `delete_asset`), so an agent can manage
what a person can.

**A project leaves as a zip and comes back as a new project, never over an old one.**
`core/projectpack.ts` writes and reads the file; `core/zipread.ts` reads zips without a
dependency and never touches the filesystem. The file holds workflows, assets and run
statistics as chosen, a manifest with a hash of every file, and nothing else: not the
project's MCP token, not the browser profile a workflow was recorded in, not what was
typed into a run, and not text typed while recording unless it was asked for. An import
checks the whole file before it writes, does the database half in one transaction, never
switches the active project, and brings workflows in as drafts. Run history attaches to
workflows, so it only comes with them. The download is secret and the import is a write,
so `/project.zip` sends no CORS header and `/project-import` needs `x-atelier-ui`, which
the CORS allow-list does not offer to a page. Files served from `/asset/` are `nosniff`,
and anything that can carry script is sandboxed, because an imported file is not trusted.

**Exploring is unrestricted for the agent, and the agent's own judgment is the guardrail (Nizar's
decision, 2026-12-18; it replaces "off until the person allows it" and "only tabs it opened or was
handed").** Nothing in the tooling decides what an agent may do in the browser: it can open any
address, list every tab in the browser (`explore_browser_tabs`), take any of them up by name
(`explore_attach`), and act on it. Do not add an allow-list, a per-site prompt, a redaction of what
the agent reads, a size cap that is not a technical limit, or a refusal "to be safe"; those decisions
belong to the agent and its model. What stays is not a limit on the agent:
the person's own switch (exploring is on by default; *Web exploring* in the popup's Settings turns it off, and
nothing acts while it is off); the browser's "debugging this browser" bar, which an extension cannot
remove; the pages Chrome itself refuses to debug (its own pages, the extensions store), which are
reported in Chrome's words; and the protections against *other* parties, below.

**The agent works in front of the person.** `tab.open` opens active, an acting tool (click, hover,
type, key, fill, scroll, drag, upload) brings its tab and window forward, and a cursor
(`CURSOR_FN` in `extension/src/explore.js`) travels to the target, ripples on a click and rings the page
while it is busy. `focus: false` on open keeps a tab out of sight. The cursor is drawn in the page in
the top layer with `pointer-events: none` and is hidden for the instant of a screenshot or a GIF
frame, so the agent never sees its own pointer. It is the one thing Atelier draws outside
`#atelier-root`: an exploring tab has no content script, so it is injected over the debugger as its
own host element, built with the DOM and styled through the CSSOM only (no `innerHTML`, no style
element), because a site with Trusted Types or a strict `style-src` refuses both and the pointer
would silently never appear. Acting brings the *tab* forward, never the *window*: only opening a page
and `explore_focus` take window focus, since moving the person's keyboard focus on every click would
put their typing into whatever the agent just raised. Which tabs are out of sight is kept in
`chrome.storage.session`, not a module variable.

**An agent that belongs to a person drives that person's browser unless it names another.** Exploring
is on by default, so "the first browser that allows it" would be whichever teammate's connected first.
`runExplore` takes the token owner (`caller.accountId`) and `clientFor` defaults to that person's own
browsers; `browser:` names any other in the project. A shared project token belongs to nobody and
keeps the old first-browser behaviour. Explore tools exist only on the HTTP MCP entry: the stdio
process reaches the daemon over `/api`, which a web page can also reach, so it does not carry them.

**What does not change, because it protects against other parties and not the agent:** the explore
route stays in `agentRoutes`, not `routes` (the HTTP API answers any web page on the machine, and a
page that could call it would drive a browser that holds the person's sessions); only a project's
token reaches it; `Hub.scoped` keeps one project's agent off another person's browser; `/mcp.json`,
`/project.zip` and the other secret downloads send no CORS header. An agent is trusted with the
browser; a web page is not trusted with the agent.

A tab is the agent's in three ways, recorded in `exploreOwned` with its kind: opened by exploring;
a popup an owned page opened (`webNavigation.onCreatedNavigationTarget`, not `tabs.onCreated`, whose
opener is the tab in front rather than the page that opened it); or **taken up** (`tab.attach`, by the
agent, or by the person's click in the popup). Ownership no longer gates anything; it decides only
what closing means. A tab the agent opened is closed by `explore_close`; one it took up is released
and left open unless `shut` is given. Screenshots and scrolls avoid input events a background tab never
acknowledges, and pointer events are sent with a bounded wait (a hidden tab acknowledges a
`mouseMoved` only when the next event arrives, so an awaited drag deadlocked; a hover is
two moves). `Emulation` resize is per tab and does not touch the person's window; after a
reset a hidden tab keeps an override at its original size, because clearing it there
re-applies the old emulated size. `debugger` and `tabGroups` are declared outright because Chrome
does not allow `debugger` as an optional permission; `explore.default.chrome.test.ts` loads the
manifest as shipped, so a test that edits the manifest around a permission prompt cannot hide one.

Frames: `Target.setAutoAttach` (flat) attaches cross-site iframes as sessions, same-site
frames are asked for by frame id, and a ref remembers its session. Input to a cross-site
frame goes to that session in the frame's own pixels, because a hidden tab has no
compositor hit-test data to route a click through the page. This needs Chrome 125. A tab
recording (`explore_gif`) takes a picture after each action in the extension and draws
the overlays there (the daemon has no fonts or canvas); `core/gif.ts` decodes the PNGs,
quantizes and writes the GIF with no dependencies, and `test/gifkit.ts` is an independent
reader that checks it against the format. Captions name the element, never typed text.
A workflow is built from names, not positions: `explore_selectors` returns Atelier's own
candidates for an element (the recorder's strategies and scores, checked against the live
page for how many elements each matches), so an agent writing a workflow does not guess
selectors. `SELECTORS_FN` in `extension/src/explore.js` repeats the recorder's
`selectorsFor` and the replay's `resolveOne` because content scripts cannot be imported;
change one, change the others. A part-of-page `explore_read` keeps existing refs.

**An imported workflow carries its sites and not the permission to use them.** A browser
grants site access only to a click inside the extension, so the popup's Sites tab lists every site
a non-disabled workflow acts on that this browser lacks, each with its own *Allow*. The request must be the first call in the
click handler; anything awaited before it loses the gesture. The dashboard cannot do
this and must not pretend to.

**A confirm raised from inside a modal `<dialog>` must itself be a `<dialog>`.**
`showModal()` puts the asset viewer in the top layer and makes everything else
inert. The dashboard's own confirm, drawn as a positioned div, rendered
perfectly on top of it and swallowed every click aimed at it — only the top
layer is above the top layer.

**Neither surface uses `window.prompt`, `confirm` or `alert`.** They are modal
to the whole tab, cannot be styled, block the event loop the live stream runs
on, and read as though the *site* is asking at the exact moment the question is
about Atelier. Both the panel and the dashboard have their own, and a test
greps for the banned ones.

**An asset is whatever a workflow captured, and that was never only pictures.**
`kindOf()` decides from the mime, which has always travelled with the asset, and
the grid and the viewer both branch on it: an image, a video that plays, audio
with a transport, a PDF in a frame, text fetched and set as text. Everything
else gets its symbol and its type rather than a blank square, because a grid of
identical blank squares is the same as no grid.

**The asset viewer's stage says which asset it is showing.** `dataset.showing`
is what decides whether to rebuild, rather than a variable kept alongside —
those drift from the close handler that resets them, and did: the stage came up
empty for everything opened after the first. Closing pauses whatever was
playing and changes nothing else, because the close event is dispatched as a
task and emptying the stage there races with the next open.

**`http/dashboard.ts` is one big template literal, so no backticks inside it.**
A backtick in a comment closes the string and the build reports a syntax error
somewhere further down, which is a confusing place to start looking. Quote
identifiers with plain words.

**The dashboard is dark by default, light by a switch in the header, remembered
in localStorage.** Same for the drawer. Both attributes are set by a script in
`<head>` so a remembered choice does not flash the wrong state on every load.
Anything drawn *on* a KPI tile uses `--on-tile-soft` / `--on-tile-cta` rather
than a hardcoded black or white tint — those assumed a light tile and either
vanished or glared once the tile was dark.

**Every page has its own title and the icon** (Nizar's request, 2026-12-24). `setTitle()` in the dashboard is the one place the
app's title is made: the thing on screen first, then its project, then Atelier, with the number of waiting questions in front. A
sign-in or account page names itself through `openGate`, and the server sends a title that is right before any script runs
(`firstTitle`). A new section goes in `TITLES`, a new page in `PAGE_TITLES`, and any page the server answers with carries `ICON_LINKS`.

**The sidebar holds the sections of one project and nothing else.** The project
switcher, the Projects link, the notifications and the theme switch are in the header, because they
are the frame everything below is read inside rather than places inside it. The
sidebar's status block was removed: every part of it was invariant,
uninteresting, or already said louder as an attention card.

## The Android app

`android/` is a client of the same daemon API as the dashboard, not a second product: it adds no route
the dashboard lacks, and a capability the dashboard has should exist there too. Build and install with
`./gradlew :app:installDebug` from `android/`.

- **The server address is built in** (`BuildConfig.BACKEND`) and there is no screen for it; a server that does
  not answer gets *Not connected* and Retry. A test build names its own daemon with
  `-PatelierBackend=http://127.0.0.1:<port>`, which is also the only build that may use plain http.
- **It signs in with a token, not a cookie.** A request carrying `x-atelier-client: app` (like the
  extension's `extension`) is handed an access token and a refresh token in the sign-in body and no cookie; `Session` keeps and renews them. A write that goes through `/project-import` also sends `x-atelier-ui`.
- **A write closes its editor only on success.** `Vm.act(..., ok)` runs `ok` after the daemon said yes;
  an editor, dialog or screen that leaves before that hides a refusal (the delete-the-active-project
  bug). Show the daemon's own error.
- **The keyboard must never cover what is being typed.** Fields take focus with the cursor at the end,
  Done submits, and the bottom bar hides while the keyboard is up.
- **Files come in through Open with / Share as well as the picker.** A project zip becomes a new
  project and a workflow bundle becomes drafts, both after the same inspect-and-confirm step.
- To exercise it, run a daemon with `ATELIER_HOME` and `ATELIER_PORT` set, build with `-PatelierBackend`, and
  `adb reverse` that port to the device. Clean up the test daemon, its home and the reverse afterwards.
- **The phone connected over USB is dedicated to testing.** Do whatever a test needs on it without asking,
  including the installer's and Play Protect's prompts; do not hand a tap to the person. To keep the
  signed-in app as it is, build a copy with another `applicationId` and test that.

## Testing browser behaviour

The control panel, the popup and the dashboard all have coverage in real Chrome
now — `browser.test.ts` and `dashboard.test.ts`. That coverage is what makes a
change to `recorder.js` or `replay.js` safe to make, so add to it rather than
declaring a behaviour untestable. If you do change one of those files in a way
the suite does not reach, say so explicitly rather than implying it did.

A dashboard page holds an SSE connection for as long as it is open, and six of
them is Chrome's per-origin cap on HTTP/1.1. `dashboard.test.ts` therefore
tracks every page it opens and closes them in `after()` — without that, one
genuine failure presents as six, with the five downstream ones pointing nowhere
useful.
