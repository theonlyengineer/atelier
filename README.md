# Atelier

A local asset pipeline. Claude Code asks for an image; a workflow you built once
in your browser produces it; the file lands in your repo.

Three pieces:

```
Claude Code ──HTTP──► atelierd ──WebSocket──► Chrome extension
              (token)  (one, local)           (builds + replays workflows)
```

`atelierd` **owns everything** — the database, the assets, the browser
connection. The agent reaches it over HTTP with a token that belongs to one
project, which is the whole of the wiring: an agent presenting it is working in
that project and never has to be told where it is.

## Getting started

Three steps, and there is nothing to configure between them.

**1. Start the daemon.**

```sh
docker compose up -d
```

No `.env` you have to write, nothing to generate. State lives on a named
volume, so workflows, assets and tokens survive a rebuild.

*(If you would rather run it on the host: `npm install && npm run build && npm
start`. Same daemon, same everything.)*

**First visit: create the first account.** The dashboard asks for a name, an email and a
password. The account you make becomes admin of every project. Invite others from a project's page
(Projects → open a project → People): each gets a one-time link and is either
an *admin* (can open project settings) or a *user* (can use everything else).
The extension asks you to sign in from its popup.

**Email (optional).** With a Brevo API key Atelier can confirm addresses, reset forgotten passwords and
mail invites. Put two lines in `.env` beside `docker-compose.yaml` and run `docker compose up -d`:

```
ATELIER_MAIL_KEY=<API key, allowed to send transactional email>
ATELIER_MAIL_FROM=Atelier <atelier@your-domain>
```

For *Continue with Google*, make an OAuth **web** client in Google Cloud whose redirect address is
`<your address>/auth/google/callback`, and add `ATELIER_GOOGLE_ID` and `ATELIER_GOOGLE_SECRET` the same way.

The sender has to be verified at Brevo. Without these lines everything works except what needs them.

**2. Load the extension.**

Open **`https://at.nh66.org`** and go to **Connect**. The first card walks you
through it, and its first line turns to *Connected* by itself the moment the
extension reaches the daemon — so you know it worked without looking anywhere
else. The daemon carries its own copy of the extension, so this needs no
checkout, which a container does not have.

1. **Download extension** and unzip it somewhere it can stay
2. Open **`chrome://extensions`** (a page cannot open that address for you, so
   the card has a Copy button)
3. Turn on **Developer mode** (top right)
4. **Load unpacked** → select the unzipped **`atelier-extension`** folder
5. Pin Atelier to the toolbar

Chrome does not allow anything to install an unpacked extension for you; loading
it is you choosing a folder, and that is the floor. If you do have a checkout,
choosing its `extension/` folder is the same thing. After updating Atelier the
card says *out of date* when the browser is running an older copy than the one
the daemon carries — download it again, replace the folder, and press reload on
`chrome://extensions`.

The extension talks to `https://at.nh66.org`. The address is built in, here and in
the phone app: there is nothing to paste and no setting for it.

It asks for **no site access at install time.** Permission is requested for one
origin at a time, at the moment you start recording on it — so the guarantee
that Atelier can only touch the sites you recorded on is enforced by the
browser, not just promised here.

**3. Connect your agent.**

Open **`https://at.nh66.org`**, go to **Connect**, and download the
`.mcp.json`. Drop it beside a repository. Claude Code has the tools.

```json
{
  "mcpServers": {
    "atelier": {
      "type": "http",
      "url": "https://at.nh66.org/mcp",
      "headers": { "Authorization": "Bearer …" }
    }
  }
}
```

That token belongs to one project. Every workflow, run and asset the agent
touches is inside it, from the first call — there is no question to answer and
no project to choose. Treat the file the way you would treat a password; it is
not a repo file.

> There is also a spawned path — `claude mcp add atelier -- node
> /absolute/path/to/atelier/server/dist/mcp/bin.js` — for a machine that already
> has a checkout and a build. It offers exactly the same tools. Without a token
> to say where it is, a session there asks which project to work in when there
> is more than one.

`https://at.nh66.org` reaches the daemon through a proxy that terminates TLS. `docker-compose.yaml` publishes the port to **`127.0.0.1` on the host and
nowhere else**, and that is the security posture rather than a default worth
changing. Inside a container loopback means the container, so the daemon binds
`0.0.0.0` there and its own loopback check stands down; what keeps it private is
the publish binding. Widen it to `7717:7717` and you have put a browser-driving
API on the network.

## Building a workflow

You are not recorded. You **state** each step, and Atelier performs it.

1. Open the site, click the Atelier icon, hit **Record a workflow**. The popup
   closes and an orange **A** appears over the page. Name the workflow there.
2. **Point at an element.** Atelier suggests what to call it — a button's text,
   a field's placeholder — and you confirm or change it. That name is both what
   the step is called and, when it still finds the element, how the step finds
   it.
3. **Choose an action.** The list is the actions *that element* can take: click
   a button, type into a field, tick a checkbox, choose an option, capture an
   image, wait for something to appear or go away.
4. **Add step.** Atelier performs it. The page moves on exactly as it would on a
   real run, and you point at the next thing.

Repeat until you have captured the result. Then **Save workflow** — which asks
one last thing, **what it is for** — and activate it from the popup or the
dashboard.

**Why that question.** Everything else a workflow carries says what it *does*,
and your agent reads all of it: the steps, the inputs, what it produces. None of
it says whether this is the right thing to call. That one line is the only thing
that does, and you are the only one who can write it. It is skippable, and an
undescribed workflow says so rather than pretending — on its dashboard page, and
to the agent, which is told to write one with `describe_workflow` once it works
out what the thing is good for.

**Why Atelier does the clicking.** Add step runs the step through the same
executor that will replay it later. A step that cannot be performed is refused
while you are still looking at the page and can point at something else — rather
than being discovered on the first run a week later.

**The panel can be dragged out of the way** by its launcher, and cannot be
dragged off the screen. Collapsed it is one small square; clicking it opens the
whole panel, which is about nine tenths of the window tall.

**It stays on top of the site's own overlays.** A modal or a sheet opened by the
page paints in the browser's top layer, above every z-index there is, so Atelier
is in the top layer too — and when a site opens a *modal* dialog, which nothing
can be above from outside, the panel moves inside it. Move the mouse and it
comes back to the front on its own.

**Anything you type is kept, and you say who supplies it.** A value is
**always this** — replayed exactly, and never shown to the agent at all — or
**the agent supplies it**, which makes it a named input. Either way the text you
typed is stored, because that is what a **test run** types.

**Two fields cannot ask for the same value.** Names are compared as they will be
written down, so "Same text", "SAME Text" and "same_text" are one name — the
agent passes one value per name, and two fields sharing one would both get it.
Atelier says so when you add the step, while renaming is still free.

**While recording, steps cannot be removed one at a time, and an action can
never be changed.** A step list you can edit in the middle stops describing
anything that was actually performed, and that it describes exactly what was
performed is the whole value of the thing. **Start over** is the escape hatch
and says what it costs.

Once a workflow is *saved*, a step that should not be there **can** be removed
from its page on the dashboard — a stray click, a wait the site no longer needs.
The alternative would be re-recording the other nineteen. What a step does still
cannot be changed anywhere: a step nobody performed is a step nobody checked.

**Passwords are never recorded** — not the value, and not as part of a selector.
A password field offers exactly one action: park the job and hand you the
keyboard.

## What replay does about a page that changes

Every step has a patience budget. Replay tries each selector the step carries,
best first; if none of them resolves, it looks again a fraction of a second
later, until the timeout runs out. That is the whole mechanism — there is no
observer to register and nothing to configure, because a step whose element is
not there yet and one whose element is about to appear are the same situation
and waiting handles both.

Ordinary steps get 30 seconds. A capture gets three minutes, because generating
something is the slow thing this tool exists for.

**And a workflow pauses between steps** — one second by default, and one second
is also the minimum. That is a different thing from waiting for an element:
anything that can be waited *for* is already covered above. The pause is for
what cannot be — a framework re-rendering, a handler running on the next tick,
an animation finishing so a click lands where it looks like it will. Raise it on
a workflow's own page for a site that is visibly slower to settle.

## When a workflow starts to rot

Replay tries every selector it carries, best first, and uses whichever resolves.
That is what carries a workflow through a redeploy — and it is also what hides
one, because a step quietly matching on its position in the page looks exactly
like a step matching on a stable test id, right up until the layout moves too.

So replay reports which candidate won, and Atelier compares it to the one the
step was recorded against. `workflow_health`, the popup and the workflow's own
page say what is decaying and how badly, before it breaks. When something has
moved, **repoint** that one step from the popup — the other nineteen were fine,
and repointing changes only where the step looks, never what it does.

## Where to look

**`https://at.nh66.org`** — the dashboard. It updates live; there is nothing
to refresh.

Everything below the header belongs to **one project**, named in the switcher at
the top right. **Overview** opens with a little of everything — health, run
success and assets as three figures, runs over the last fortnight, outcomes, and
the top of each list. Then **Workflows**, **Runs**, **Assets** and **Connect**
for the detail.

**Every workflow has its own page**: what it is for — editable, because the
answer usually gets better after a few runs — then every step with what it acts
on, what it does and what it types, what each step is currently matching on, and the four
things you can do to it — test it, activate it, disable it, delete it.
Disabling keeps everything and makes it invisible to the agent, which is what
you want when a site has changed and you have not fixed it yet. The Atelier
popup links straight here.

Two things are never behind a section: **a parked job and a detached browser.**
Those are the states where Atelier is stuck waiting on a person. Counts sit on
the nav so nothing has to be opened to be noticed, and the section lives in the
URL so a reload — or a link — puts you back where you were.

**Assets are clickable.** Full size, the prompt that made it, and a
**description** you can write: what the asset actually *shows*, as opposed to
what was asked for. That field is the one anything choosing between assets later
has to go on — including an agent, which reads `list_assets` rather than the
pixels — so `describe_asset` writes it and `list_assets` returns it.

The dashboard and the extension popup are deliberately different things. The
**popup** is about the site you are looking at: its workflows, its tickets, and
which sites this browser may use. Jobs that need you are counted on the toolbar
icon and handled on the dashboard. The **dashboard** is where everything is, with detail.

If the page will not load at all, the daemon is not running — `docker compose up
-d`, or check `~/.atelier/atelierd.log`.

**After updating Atelier, reload the extension** at `chrome://extensions`. A
manifest change — a new permission, for instance — does not take effect until
you do.

## Projects

Everything Atelier owns — workflows, runs, assets, recordings — belongs to
exactly one project. A fresh install has one called **Default** and you can
ignore all of this; the moment you are doing work for two different places,
split them.

**Each project has its own MCP token**, issued when it is created. That is how
an agent knows where it is working: the `.mcp.json` you dropped beside a
repository carries one project's token, so every call is inside that project
from the start. Issue a new token from the Connect tab to revoke every config
file carrying the old one.

The dashboard has one **active project**, the way `kubectl` has one current
context. The switcher in the header changes it, and it is what the browser
extension records into — the popup says which, so a recording cannot be filed
somewhere nobody is looking without the screen having said so. It does **not**
move an agent session: a session halfway through twenty minutes of work should
not change project because somebody clicked a menu in another window.

Workflow names are unique *per project*, so "the export workflow" is a name you
can have once per client rather than once ever.

## Tickets for your coding agents

People who test your product, or use it, can file a ticket straight from the page they are looking at.

1. An admin lists the sites the team tests (**Enable reporting on this site** in the extension's **Tickets** tab, or the project's settings page on the dashboard): `app.example.com`, `*.example.com`, or `localhost:3000`. Several projects can share a site: add the part that is each one's, such as `example.com/admin`, and the form starts on the project the page belongs to. It always says which, and can be changed.
2. Everyone with the extension allows those sites once, in the **Sites** tab. A round button then appears on them, and it can be dragged anywhere.
3. Click it to **select an element** (click, or drag a box; ↑ and ↓ move to the parent and child), **report the whole page**, or open the tickets. **Select another element** in the form adds more to the same ticket, up to ten, on this page or on any other you go to: the ticket you are writing comes along until you file or close it. The ticket carries a picture of each element and one of each page with everything selected on it outlined, the full address, the window size and browser, the element's selectors and trimmed markup (never what was typed into it), and the errors the page logged. Typing is optional: press the microphone and say it.
4. The popup's **Tickets** tab lists the ones filed on the site you are on. Clicking one, or **Open tickets** in the button's menu, takes you to the **Tickets** page of the dashboard: a board with a column per status. The statuses are labels your team makes: add, rename, reorder and remove them. A project starts with New, In Progress, Testing, Done and Closed. Tickets that have been finished for seven days move to the **Archive**; the project's settings change the days or turn that off. Tickets are shown, not edited, on the dashboard: agents move them and comment (`update_ticket`). The person who filed a ticket can delete it until it is moved from **New**, there or in the popup, and can comment on it after that. The most urgent come first in each column, and in the list agents work from. Filter by kind and site, search, and click a ticket to open it in a drawer with what was said and shown, and its activity.
   Its pictures and files are in **Assets** too, tagged with the site's domain and `Ticket`.
5. Agents use `list_tickets`, `get_ticket` (screenshots included) and `update_ticket`.
6. An agent that has something to say to the person who filed it, such as a question about a report that is unclear, uses `notify_reporter`. They are notified on the dashboard (the bell), in the extension (**Notifications**) and on the phone. **Reply** answers it: in the list on the dashboard, on the ticket, or in the phone app; the extension's opens the ticket on the dashboard, ready to type.

Taking the picture needs the browser's "all sites" permission: **Screenshots** in the **Sites** tab. Without it a ticket is still filed, and says it has no screenshot.

Give customers the **reporter** role: they can file tickets and follow their own, and nothing else in the project.

## Moving workflows between installs

A workflow is hours of someone's attention, so it can leave the database it was
recorded in. On the **Workflows** tab, **Export all** downloads one JSON file and
**Import…** takes one in. The same thing is available to an agent as
`export_workflows` and `import_workflows`.

- **What travels** is what a workflow does: its steps, selectors, origins,
  inputs, what it produces and its pause between steps. Ids, project, browser
  profile, status, health and run history stay behind.
- **The text typed while recording stays behind by default.** A static value is
  where an API key typed into a settings field ends up, so the file leaves it
  out and the steps that needed one are listed when you import. Tick *Include
  the text typed while recording* to put it in; the file name then ends
  `-with-values`, and the file is to be treated like a password. An agent
  cannot ask for values.
- **Everything arrives as a draft.** Read each one on its page and activate it
  yourself. The whole file is checked first, so a file with one bad workflow in
  it imports none.
- **Nothing is overwritten.** A name that is already taken is skipped, or — from
  the dashboard, and with `onConflict: "rename"` from the tool — saved beside
  the original as `name (imported)`.
- A workflow is tied to the browser profile it was recorded in, so that link is
  not carried over: the first run on the new install pairs it with whichever
  profile is connected.

## Using it from Claude Code

```
list_projects                 → what projects exist, and where this session is working
use_project   project          → tie this session to one, for the rest of the session
create_project name            → start a new body of work
atelier_status                → where you are, is the daemon up, is anything rotting
list_workflows                → what this project can do
get_workflow  name             → every step, with ids and health
run_workflow  name, inputs     → replay it, wait, return the asset
test_workflow name             → replay it with the values it was recorded with
set_workflow_status name, s    → disable one without losing it, or enable it again
set_step_value name, stepId    → move one value between "always this" and "the agent supplies it"
remove_step   name, stepId     → take one step out of a saved workflow
set_step_delay name, seconds   → how long it settles between steps (one second minimum)
describe_workflow name, text   → say what a workflow is for, once you know
workflow_health [name]         → what each step is matching on now vs. as recorded
repair_step   name, stepId     → fix where one step looks, without touching the rest
list_jobs / job_status         → what ran, what is parked
resume_job / cancel_job        → after the human clears an obstacle
read_asset_chunk id, offset, length → download bounded base64 chunks and SHA-256/provenance
save_asset    id, path         → copy on the daemon host (shared filesystem only)
list_assets                    → reuse instead of regenerate
describe_asset id, description → say what an asset actually shows
list_drafts / get_draft        → the raw recording, for diagnosing a bad workflow
define_workflow / delete_workflow / promote_draft        → hand-write or replace one
```

### Exploring

Recorded workflows are for what is worth repeating. To look around a site the first
time, an agent can open pages itself:

```
explore_open  url, group, tab    → a page in a tab group, kept under a name you choose
explore_tabs / _browsers         → what you have open, with your notes; which browsers are connected
explore_read / explore_text      → the page as a tree of refs (iframes included), or as plain text
explore_find / explore_selectors → locate an element; the selectors a workflow would use for it
explore_click / _type / _key / _fill / _scroll / _drag / _hover / _upload (several files, or a drop)
explore_batch                    → several of the above in one call, stopping at the first failure
explore_screenshot  save, scale, region → a picture, a zoomed region, or a whole page, optionally kept
explore_gif  start / stop / export → record what you do as an animated GIF
explore_console / _network (with response bodies) / _eval / _wait / _dialog / _resize / _download
explore_browser_tabs / _attach  → every tab you have open, taken up by name
explore_navigate / _focus / _move / _group / _note / _close
```

Exploring is on by default and nothing restricts what the agent does with it: it can open any
address, list every tab you have open (`explore_browser_tabs`), take any of them up by name
(`explore_attach`) and drive it. It works in front of you: its tab comes forward when it acts, and
a cursor travels to each click, hover and field so you can follow; `focus: false` on open keeps a
tab out of sight. Your switch is **Web exploring** in the extension's **Settings**, which stops everything and
closes the tabs it opened (yours are let go, not closed).
Cross-site iframes need Chrome 125 or later.
Chrome shows its "debugging this browser" bar on a tab while it is driven. The extension
declares the debugger permission outright, because Chrome will not let it be optional,
so installing 0.6.0 shows a permission warning that earlier versions did not. It is available to an agent connected through `.mcp.json`.

Check `atelier_status` before `run_workflow`: a workflow with no browser attached
parks and waits for a human, which is slower than saying so up front.

A workflow types whatever string it is handed and applies no house style of its
own. Anything long-form — a prompt, a message body, a search query — is composed
by the caller and passed whole, so where that text comes from stays a property
of your project rather than of Atelier.

**Nothing in the core names a site.** `npm run check:generic` fails the build if
it does. A general tool that knows about one particular service is a tool that
only really works for whoever wrote it, and the drift is invisible — the logic
stays correct while the words around it rot.

## When something goes wrong

A job that hits a login wall, a captcha, a changed page, or a closed browser does
not fail — it **parks**. You get one notification, the dashboard's **Warnings** page shows what it needs,
and **Resume** retries the exact step it stopped on. Claude is told to wait
rather than retry.

That is the whole error model. There is no retry configuration, because the only
sensible retry is a human looking at the screen.

## What is deliberately absent

- **No settings page.** The address is built in, profiles are detected, timeouts are
  worked out when a workflow is saved. Nothing that can be derived is asked.
- **No inference about what you meant.** You say what each step acts on, what it
  does, and who supplies its value. Nothing is guessed from a trace, because a
  trace does not contain intent.
- **No review queue.** A recording becomes a workflow the moment it is saved. You
  activate it; you are never asked to go and prompt something else to finish it.
- **No third-party storage.** Workflows, assets and tickets live on the machine the
  daemon runs on, and leave it only when somebody signed in downloads them.
- **No unscoped automation.** Every workflow carries an origin allowlist and
  replay refuses to act outside it.

See `docs/architecture.md` for how it fits together, and `docs/security.md` for
what this can and cannot do.


For remote agents or containerized daemons, use `read_asset_chunk` instead of
`save_asset`. Decode chunks locally, follow `nextOffset` until `totalBytes`, and
verify the assembled bytes against `sha256` before registering them. Each chunk
also has `chunkSha256`; `length: 0` retrieves metadata without image bytes.
Chunks are bounded to 65,536 bytes and remain scoped to the connection's project.
A daemon-side path is not a download destination on another machine.

## Android app

`android/` holds a phone app for the dashboard: sign in, review and run workflows, answer an agent's questions, browse assets, manage a project and its people. Sign in with the same account as the dashboard. Build it with `./gradlew :app:installDebug` from `android/`.
