/**
 * SQLite access. Uses node:sqlite (Node 22+), so there is no native module to
 * build and nothing to install — which matters for a tool meant to be cloned
 * and run rather than deployed.
 */
import { DatabaseSync } from 'node:sqlite'
import { randomBytes, randomUUID } from 'node:crypto'
import { chmodSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DB_PATH, ensureDirs } from '../paths.ts'
import { ownerName } from '../core/names.ts'
import { ticketTags } from '../core/tickets.ts'

const SCHEMA_VERSION = 11

/**
 * A project's bearer token.
 *
 * Long enough that guessing is not a strategy, short enough to paste, and
 * generated here rather than asked for — the whole point of the thing is that
 * connecting an agent to a project is a copy, not a decision.
 */
export const newToken = (): string => randomBytes(24).toString('base64url')

let db: DatabaseSync | null = null

export function open(path = DB_PATH): DatabaseSync {
  if (db) return db
  ensureDirs()
  db = new DatabaseSync(path)

  const here = dirname(fileURLToPath(import.meta.url))
  // Resolves in both dist/ (schema copied alongside) and src/ under --experimental-strip-types.
  const schema = readFileSync(join(here, 'schema.sql'), 'utf-8')
  db.exec(schema)

  // The database holds every project's MCP token, so it is the credential file
  // now. Other users on a shared machine are exactly who this mode is for.
  try {
    chmodSync(path, 0o600)
  } catch {
    /* a filesystem that has no modes is not a reason to refuse to start */
  }

  // schema.sql is all CREATE TABLE IF NOT EXISTS, so it brings a fresh database
  // fully up to date. A database that already exists needs the difference
  // applied by hand — this is that list, smallest thing that works.
  migrate(db)

  const row = db.prepare(`SELECT value FROM meta WHERE key = 'schema_version'`).get() as
    | { value: string }
    | undefined
  if (!row) {
    db.prepare(`INSERT INTO meta (key, value) VALUES ('schema_version', ?)`).run(
      String(SCHEMA_VERSION),
    )
  } else if (Number(row.value) < SCHEMA_VERSION) {
    db.prepare(`UPDATE meta SET value = ? WHERE key = 'schema_version'`).run(String(SCHEMA_VERSION))
  } else if (Number(row.value) > SCHEMA_VERSION) {
    throw new Error(
      `atelier.db is schema v${row.value}, this build understands v${SCHEMA_VERSION}. Upgrade the server.`,
    )
  }

  return db
}

/**
 * Columns added after v1. Checked against the table rather than the recorded
 * version, so it is safe to run every open and safe on a database whose version
 * row is wrong — which is the failure mode a hand-written migration usually has.
 */
function migrate(db: DatabaseSync): void {
  const columns = (table: string) =>
    (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((c) => c.name)

  /* ---- v10: the reporter role --------------------------------------- */

  // The role CHECK on membership and invite is part of the table, so a database made
  // before reporters existed has to be rebuilt to accept one. Rows are copied as they are.
  for (const table of ['membership', 'invite']) {
    const row = db.prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?`).get(table) as { sql: string } | undefined
    if (row && !row.sql.includes('reporter')) {
      const fixed = row.sql.replace(/\('admin',\s*'user'\)/, `('admin', 'user', 'reporter')`).replace(`CREATE TABLE ${table}`, `CREATE TABLE ${table}_v10`).replace(`CREATE TABLE "${table}"`, `CREATE TABLE ${table}_v10`)
      db.exec(`PRAGMA foreign_keys = OFF`)
      db.exec(`BEGIN; ${fixed}; INSERT INTO ${table}_v10 SELECT * FROM ${table}; DROP TABLE ${table}; ALTER TABLE ${table}_v10 RENAME TO ${table}; COMMIT;`)
      db.exec(`PRAGMA foreign_keys = ON`)
    }
  }

  /* ---- account mail ------------------------------------------------- */

  // People who had an account before addresses were confirmed keep working: they are marked
  // confirmed here, once, in the branch that adds the column. Anyone later confirms.
  if (!columns('account').includes('email_verified_at')) {
    db.exec(`ALTER TABLE account ADD COLUMN email_verified_at TEXT`)
    db.exec(`UPDATE account SET email_verified_at = created_at`)
  }
  if (!columns('invite').includes('email')) db.exec(`ALTER TABLE invite ADD COLUMN email TEXT`)
  if (columns('ticket').length && !columns('ticket').includes('files')) db.exec(`ALTER TABLE ticket ADD COLUMN files TEXT NOT NULL DEFAULT '[]'`)
  if (columns('ticket').length && !columns('ticket').includes('elements')) db.exec(`ALTER TABLE ticket ADD COLUMN elements TEXT NOT NULL DEFAULT '[]'`)

  if (!columns('asset').includes('description')) {
    db.exec(`ALTER TABLE asset ADD COLUMN description TEXT`)
  }

  /* ---- v3: everything belongs to a project ---------------------------- */

  // schema.sql already created the project table. A database that predates it
  // has rows with nowhere to live, so they all move into one Default project —
  // which is also what a fresh install gets, so both paths converge.
  if (!columns('project').includes('token')) {
    db.exec(`ALTER TABLE project ADD COLUMN token TEXT NOT NULL DEFAULT ''`)
  }
  if (!columns('job').includes('is_test')) {
    db.exec(`ALTER TABLE job ADD COLUMN is_test INTEGER NOT NULL DEFAULT 0`)
  }

  const projects = db.prepare(`SELECT COUNT(*) AS n FROM project`).get() as { n: number }
  let defaultId: string | null = null
  if (projects.n === 0) {
    defaultId = randomUUID()
    db.prepare(
      `INSERT INTO project (id, name, slug, token, created_at) VALUES (?, 'Default', 'default', ?, ?)`,
    ).run(defaultId, newToken(), new Date().toISOString())
  } else {
    const first = db.prepare(`SELECT id FROM project ORDER BY created_at LIMIT 1`).get() as { id: string }
    defaultId = first.id
  }

  for (const table of ['job', 'asset', 'draft']) {
    if (!columns(table).includes('project_id')) {
      // No NOT NULL on the added column: SQLite cannot add a NOT NULL column
      // without a default, and a constant default here would be a lie the day
      // somebody deletes that project. The backfill immediately after is what
      // makes it non-null in practice.
      db.exec(`ALTER TABLE ${table} ADD COLUMN project_id TEXT REFERENCES project(id)`)
    }
    db.prepare(`UPDATE ${table} SET project_id = ? WHERE project_id IS NULL`).run(defaultId)
  }

  // workflow needs a rebuild rather than an ALTER: its UNIQUE moves from (name)
  // to (project_id, name), and SQLite cannot alter a constraint in place. Ids
  // are preserved, so every foreign key pointing at a workflow stays valid.
  if (!columns('workflow').includes('project_id')) {
    db.exec(`PRAGMA foreign_keys = OFF`)
    db.exec(`
      BEGIN;
      CREATE TABLE workflow_v3 (
        id          TEXT PRIMARY KEY,
        project_id  TEXT NOT NULL REFERENCES project(id),
        name        TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        status      TEXT NOT NULL DEFAULT 'draft',
        origins     TEXT NOT NULL DEFAULT '[]',
        profile_id  TEXT REFERENCES profile(id),
        inputs      TEXT NOT NULL DEFAULT '[]',
        steps       TEXT NOT NULL DEFAULT '[]',
        produces    TEXT NOT NULL DEFAULT 'none',
        created_at  TEXT NOT NULL,
        updated_at  TEXT NOT NULL,
        UNIQUE (project_id, name)
      );
      INSERT INTO workflow_v3
        SELECT id, '${defaultId}', name, description, status, origins, profile_id,
               inputs, steps, produces, created_at, updated_at
          FROM workflow;
      DROP TABLE workflow;
      ALTER TABLE workflow_v3 RENAME TO workflow;
      COMMIT;
    `)
    db.exec(`PRAGMA foreign_keys = ON`)
    db.exec(`CREATE INDEX IF NOT EXISTS workflow_project_idx ON workflow(project_id)`)
  }

  // After the rebuild above, never before it: that rebuild names the columns it
  // copies, so a column added to the old table first is simply dropped on the
  // way through and the check here would already have passed.
  if (!columns('workflow').includes('step_delay_ms')) {
    // Existing workflows get the same second everything else does. They ran
    // without one, so this is a change in their behaviour — a deliberate one:
    // the pages they drive have the same tick between a click and being ready
    // for the next, whether or not anyone noticed it failing.
    db.exec(`ALTER TABLE workflow ADD COLUMN step_delay_ms INTEGER NOT NULL DEFAULT 1000`)
  }

  // A project that predates per-project tokens has an empty one. Filled before
  // the unique index below, which an empty string in two rows would fail.
  for (const row of db.prepare(`SELECT id FROM project WHERE token = ''`).all() as Array<{
    id: string
  }>) {
    db.prepare(`UPDATE project SET token = ? WHERE id = ?`).run(newToken(), row.id)
  }

  backfillStepValues(db)
  backfillTags(db)

  /* ---- v11: a project belongs to somebody ----------------------------- */

  if (!columns('account').includes('handle')) db.exec(`ALTER TABLE account ADD COLUMN handle TEXT`)
  for (const a of db.prepare(`SELECT id, name FROM account WHERE handle IS NULL ORDER BY created_at, id`).all() as Array<{ id: string; name: string }>) {
    const taken = (n: string) => !!db.prepare(`SELECT 1 FROM account WHERE handle = ?`).get(n)
    db.prepare(`UPDATE account SET handle = ? WHERE id = ?`).run(ownerName(a.name, taken), a.id)
  }
  // The old rule, a slug unique on the whole server, is part of the table, so the table is rebuilt.
  // Nobody wrote down who made a project; its first admin is who did.
  if (!columns('project').includes('owner_id')) {
    db.exec(`PRAGMA foreign_keys = OFF`)
    db.exec(`
      BEGIN;
      CREATE TABLE project_v11 (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, slug TEXT NOT NULL, note TEXT, token TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL, owner_id TEXT REFERENCES account(id)
      );
      INSERT INTO project_v11 (id, name, slug, note, token, created_at, owner_id)
        SELECT p.id, p.name, p.slug, p.note, p.token, p.created_at,
          (SELECT m.account_id FROM membership m WHERE m.project_id = p.id AND m.role = 'admin' ORDER BY m.created_at, m.rowid LIMIT 1)
        FROM project p;
      DROP TABLE project;
      ALTER TABLE project_v11 RENAME TO project;
      COMMIT;
    `)
    db.exec(`PRAGMA foreign_keys = ON`)
  }

  /* ---- the ticket archive ------------------------------------------- */

  if (!columns('project').includes('archive_days')) db.exec(`ALTER TABLE project ADD COLUMN archive_days INTEGER NOT NULL DEFAULT 7`)
  if (!columns('ticket').includes('archived_at')) {
    db.exec(`BEGIN`)
    if (!columns('ticket').includes('status_at')) db.exec(`ALTER TABLE ticket ADD COLUMN status_at TEXT`)
    db.exec(`ALTER TABLE ticket ADD COLUMN archived_at TEXT`)
    db.exec(`UPDATE ticket SET status_at = COALESCE((SELECT MAX(created_at) FROM ticket_event WHERE ticket_id = ticket.id AND to_status IS NOT NULL), created_at)`)
    // A board nobody has arranged follows the new default columns. One that was arranged, or that has a
    // ticket in a column that is going, is left as it is.
    const old = 'New:0,In progress:0,Blocked:0,Done:1,Closed:1,Archived:1'
    const boards = db.prepare(`SELECT project_id AS id, group_concat(name || ':' || finished, ',') AS board FROM (SELECT * FROM ticket_status ORDER BY project_id, position) GROUP BY project_id`).all() as Array<{ id: string; board: string }>
    for (const b of boards) {
      if (b.board !== old) continue
      if (db.prepare(`SELECT 1 FROM ticket WHERE project_id = ? AND status IN ('Blocked', 'Archived') LIMIT 1`).get(b.id)) continue
      db.prepare(`DELETE FROM ticket_status WHERE project_id = ? AND name = 'Archived'`).run(b.id)
      db.prepare(`UPDATE ticket_status SET name = 'Testing' WHERE project_id = ? AND name = 'Blocked'`).run(b.id)
      db.prepare(`UPDATE ticket_status SET name = 'In Progress' WHERE project_id = ? AND name = 'In progress'`).run(b.id)
      db.prepare(`UPDATE ticket SET status = 'In Progress' WHERE project_id = ? AND status = 'In progress'`).run(b.id)
      for (const col of ['from_status', 'to_status']) {
        db.prepare(`UPDATE ticket_event SET ${col} = 'In Progress' WHERE ${col} = 'In progress' AND ticket_id IN (SELECT id FROM ticket WHERE project_id = ?)`).run(b.id)
      }
    }
    db.exec(`COMMIT`)
  }

  tagTicketAssets(db)

  // Indexes last, once every column they name is guaranteed to exist.
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS project_token_idx ON project(token);
    CREATE UNIQUE INDEX IF NOT EXISTS project_owner_slug_idx ON project(COALESCE(owner_id, ''), slug);
    CREATE UNIQUE INDEX IF NOT EXISTS account_handle_idx ON account(handle);
    CREATE INDEX IF NOT EXISTS workflow_project_idx ON workflow(project_id);
    CREATE INDEX IF NOT EXISTS job_project_idx ON job(project_id);
    CREATE INDEX IF NOT EXISTS asset_project_idx ON asset(project_id);
    CREATE INDEX IF NOT EXISTS draft_project_idx ON draft(project_id);
  `)

  // Whatever happens, there is an active project. A daemon with none would have
  // no answer to "where does this go", which is not a state worth supporting.
  const active = db.prepare(`SELECT value FROM meta WHERE key = 'active_project'`).get() as
    | { value: string }
    | undefined
  const stillExists =
    active && db.prepare(`SELECT 1 FROM project WHERE id = ?`).get(active.value)
  if (!stillExists) {
    db.prepare(
      `INSERT INTO meta (key, value) VALUES ('active_project', ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    ).run(defaultId)
  }
}

/**
 * Teach a workflow recorded by the old recorder to say what it already meant.
 *
 * A step used to carry a value and nothing else; whether the caller supplied it
 * was expressed only by the value happening to be a {{placeholder}}, and a
 * workflow's inputs were a separate list written once at proposal time.
 *
 * Both are now derived from the steps, which is what keeps a signature from
 * drifting from what the steps actually do. Without this backfill the first
 * edit to any value on an old workflow would rebuild its inputs from steps that
 * never said they were dynamic — and quietly drop every input it declared,
 * breaking the workflow for the agent that has been calling it for weeks.
 *
 * `sampleValue` on a migrated dynamic step is empty, because the text that was
 * typed was never stored. That is honest: the workflow's page says a test run
 * would type nothing, which is an invitation to fill it in rather than a lie.
 */
function backfillStepValues(db: DatabaseSync): void {
  const rows = db.prepare(`SELECT id, steps FROM workflow`).all() as Array<{
    id: string
    steps: string
  }>

  for (const row of rows) {
    let steps: Array<Record<string, unknown>>
    try {
      steps = JSON.parse(row.steps)
    } catch {
      continue
    }
    if (!Array.isArray(steps)) continue

    let touched = false
    for (const step of steps) {
      if (step.kind !== 'type' && step.kind !== 'select') continue
      if (step.valueMode) continue
      const value = typeof step.value === 'string' ? step.value : ''
      const placeholder = /^\{\{\s*([\w.-]+)\s*\}\}$/.exec(value)
      if (placeholder) {
        step.valueMode = 'dynamic'
        step.inputName = placeholder[1]
        step.sampleValue = ''
      } else {
        step.valueMode = 'static'
        step.sampleValue = value
      }
      touched = true
    }
    if (touched) {
      db.prepare(`UPDATE workflow SET steps = ? WHERE id = ?`).run(JSON.stringify(steps), row.id)
    }
  }
}

/**
 * Tags became something a person chooses. Until then every asset was tagged with
 * the name of the workflow that made it, which the workflow filter says better
 * and which would have filled the tag list with something nobody typed. Those
 * are dropped once, and what remains is entered in the project's tag list.
 */
function backfillTags(db: DatabaseSync): void {
  if (db.prepare(`SELECT 1 FROM meta WHERE key = 'tags_v6'`).get()) return
  const rows = db.prepare(`SELECT id, project_id, workflow_name, tags FROM asset`).all() as Array<{
    id: string
    project_id: string
    workflow_name: string | null
    tags: string
  }>
  for (const r of rows) {
    let tags: unknown
    try {
      tags = JSON.parse(r.tags)
    } catch {
      continue
    }
    if (!Array.isArray(tags)) continue
    const kept = tags.filter(
      (t): t is string => typeof t === 'string' && t.trim() !== '' &&
        t.toLowerCase() !== (r.workflow_name ?? '').toLowerCase(),
    )
    if (kept.length !== tags.length) {
      db.prepare(`UPDATE asset SET tags = ? WHERE id = ?`).run(JSON.stringify(kept), r.id)
    }
    for (const name of kept) {
      db.prepare(
        `INSERT OR IGNORE INTO tag (id, project_id, name, created_at) VALUES (?, ?, ?, ?)`,
      ).run(randomUUID(), r.project_id, name, new Date().toISOString())
    }
  }
  db.prepare(`INSERT INTO meta (key, value) VALUES ('tags_v6', '1')`).run()
}

export function close(): void {
  db?.close()
  db = null
}

export function nowIso(): string {
  return new Date().toISOString()
}

/** The pictures and files of tickets filed before they were tagged. Once: a tag somebody takes off stays off. */
function tagTicketAssets(db: DatabaseSync): void {
  if (db.prepare(`SELECT 1 FROM meta WHERE key = 'ticket_tags'`).get()) return
  db.exec(`BEGIN`)
  for (const t of db.prepare(`SELECT project_id, url, screenshots, files FROM ticket`).all() as Array<Record<'project_id' | 'url' | 'screenshots' | 'files', string>>) {
    const held = [...JSON.parse(t.screenshots), ...JSON.parse(t.files)] as Array<{ assetId: string }>
    for (const { assetId } of held) {
      const a = db.prepare(`SELECT tags FROM asset WHERE id = ? AND project_id = ?`).get(assetId, t.project_id) as { tags: string } | undefined
      if (!a) continue
      const tags = JSON.parse(a.tags) as string[]
      for (const name of ticketTags(t.url)) {
        db.prepare(`INSERT OR IGNORE INTO tag (id, project_id, name, created_at) VALUES (?, ?, ?, ?)`).run(randomUUID(), t.project_id, name, new Date().toISOString())
        // The casing the project already uses, if it has the tag.
        const known = (db.prepare(`SELECT name FROM tag WHERE project_id = ? AND name = ?`).get(t.project_id, name) as { name: string }).name
        if (!tags.some((x) => x.toLowerCase() === known.toLowerCase())) tags.push(known)
      }
      db.prepare(`UPDATE asset SET tags = ? WHERE id = ?`).run(JSON.stringify(tags), assetId)
    }
  }
  db.prepare(`INSERT INTO meta (key, value) VALUES ('ticket_tags', '1')`).run()
  db.exec(`COMMIT`)
}
