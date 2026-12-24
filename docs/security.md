# Security posture

Atelier replays recorded actions in a browser that is signed into your accounts.
That is the feature and it is also the risk, so the boundaries are worth stating
plainly.

## What is enforced

**One public address, over https.** The daemon itself binds `127.0.0.1` and rejects any
request whose remote address is not loopback. People and agents reach it at
`https://at.nh66.org`, through a proxy that terminates TLS, so what guards it is the
accounts below and not the network. The proxy should redirect plain http to https.

Inside a container loopback means the container, so the daemon binds `0.0.0.0`
there and stands its own address check down — and the supplied compose file puts
the boundary back by publishing the port to the *host's* loopback rather than to
every interface. Widening that publish is the one edit in this project that
turns a local tool into a network service.

**Accounts, and two roles per project.** Until the first account exists the
daemon is open as before. The first is made on the dashboard with a name, an
email and a password, and whoever reaches the port first makes it (there is no
setup code yet; until it exists the install is open anyway, so claim it promptly
on a shared network); it becomes admin of every project already there. From then
on every endpoint but the page shell, `/health`, the extension download and
sign-in itself needs a session. A *user* of a project can do everything but
open its settings; an *admin* can also rename it, rotate its token, delete it,
export it and manage who is in it. Those are refused by the server, not just
hidden, and a project always keeps an admin. Passwords are scrypt-hashed;
sessions and invites are stored only as hashes; failed sign-ins are throttled.
A page's session is an HttpOnly cookie, and a write must also carry a header
that no other origin can attach. The extension and the
phone app hold two tokens instead: an access token, sent as a header and good for an
hour, and a refresh token, sent only to get another. A sign-in ends sixty days after
it was last used, or at once on signing out, and every access token ends with it. An agent's project token opens `/mcp` and the
API only, as a plain user of that one project.

**Signing in with Google.** The daemon trades Google's answer itself and checks it is for this client and this attempt,
which is tied to the browser that began it. A Google address that belongs to an existing account opens it only if
Google controls that address; otherwise the owner connects it while signed in. The extension and the phone app are
handed a code that works once, for two minutes, and only with a secret they kept.

**Links sent by mail.** A reset link works once and for an hour, a confirmation for a day; only hashes are
stored, and a reset signs out every device. Asking for a reset says the same thing whether or not the address has an
account. The mail provider sees the links it carries and, if it tracks clicks, sends people through its own address
first; it should be set not to keep copies of messages. A personal connector token survives a password reset: if
somebody else had the account, issue a new project token as well. The provider's key lives in `.env`.

The daemon itself speaks plain HTTP, so anything that reaches it without the proxy sends
cookies and passwords in the clear. The files it hands out always name the https address. Publishing the port
beyond this machine (`ATELIER_PUBLISH`) is safe on a network you trust, or
behind something that terminates TLS.

**A token per project, and it is the scope as well as the key.** Every project
is issued a token when it is created. `/mcp` resolves the presented token to a
project and binds the session to it before the agent's first call; a token that
matches nothing is refused with no fallback to whatever the dashboard happens to
be showing. So a leaked config file is access to one project, not to the
machine, and revoking is issuing a new token for that project from the Connect
tab.

The token is never in the dashboard's HTML. It is fetched by the Connect tab,
for one project, when somebody opens it — a page left in a tab all day should
not have the credential sitting in a document anything can read.

`/mcp.json` is the one response that never carries
`access-control-allow-origin`. Every other one does, for the extension. On the
response containing a credential, that wildcard would let any page you visit
read it and drive your browser through it. `authorization` is likewise kept out
of `access-control-allow-headers`, so no page can even preflight a token-bearing
request. Neither omission is an oversight to tidy up.

**Site access is granted per origin, by the browser.** The extension ships with
no host permission but its own server. When you start recording on a site, Chrome
asks for that one origin; replay refuses, and the job parks with a readable
reason, if the origin was never granted. This used to be `<all_urls>` in the
manifest — the daemon enforced the allowlist, but the browser had already handed
the extension the whole web, and the permission prompt is the part a careful
person actually reads.

**Origin allowlist per workflow.** Every workflow names the origins it may act
on, and the daemon re-sends that list with every step so a stale extension
cannot widen its own scope. A workflow recorded on an image generator cannot act
on your bank, even if the step list is edited to try.

**Passwords are never recorded.** Point at a password field and Atelier offers
exactly one action: stop and hand you the keyboard. That is not a filter that
happens to come out that way — it is an explicit stop, because "capture its
text" and "capture its placeholder" both applied on the way through and either
would have written the secret into an asset by a route that has nothing to do
with the recorder carefully not storing the value.

That covers the *selectors* too, which it did not always. A selector candidate
is built from an element's accessible name, and for an input that name used to
fall back to `el.value` — so a password field produced the candidate
`textbox:<the password>`. A field's current contents are never part of its
identity now: they change between runs, so a selector built on them is broken by
definition, quite apart from the leak. Covered by a test that types a password
and asserts the string appears nowhere in what was captured.

**A static value is never shown to the agent.** Marking a value "always this"
means it is setup: replayed exactly, absent from the workflow's declared inputs,
and not reported by any MCP tool. An API key typed once into a settings field
stays between you and the site.

**A bundle leaves recorded values behind unless a person asks.** Exporting
workflows removes the text typed while recording — static values, and the sample
typed into dynamic fields — so a file made by default is safe to hand to
someone. The dashboard's *Include the text typed while recording* box puts it
back, and names the file `-with-values`; the MCP `export_workflows` tool has no
such switch, so an agent is never handed a value it is deliberately not shown.

**An imported workflow is somebody else's recording until you read it.** Import
validates the whole file, requires and normalises `origins` exactly as saving
does, saves everything as a draft and never overwrites. The origins in a file
say which sites the workflow may act on, so read them on its page before you
activate it.

**Assets stay local.** Blobs live under `~/.atelier` and only leave when
`save_asset` copies one into a path you asked for.

## What is not defended against

**A workflow you approved.** Nothing reaches `active` without a human pressing
Activate, and the workflow's own page shows every step with what it acts on and
what it types. If you activate without reading it, it runs.

**Anything with local code execution.** A process on your machine can read
`~/.atelier/atelier.db` and with it every project token. This is the same trust
model as the Docker socket: local access is full access. The database is 0600,
which is about other users on a shared machine, not about processes running as
you.

**A compromised extension or browser.** Atelier drives the browser; it does not
sandbox it.

## Practical advice

Keep origin lists to exactly the site involved — one origin, not a wildcard.
Read a workflow's page before activating it, particularly the steps that touch
anything destructive. Mark anything that is a credential as "always this" so it
never becomes an input. And if a workflow ever needs a password, let it park and
type it yourself; that path is deliberately the easy one.
