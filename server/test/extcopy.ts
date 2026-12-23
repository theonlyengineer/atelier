/**
 * A copy of the extension that talks to a test daemon.
 *
 * The extension's address is fixed in its source, so a test edits a copy. The edit
 * must be seen to have happened: a pattern that matched nothing would leave the test
 * signing in and filing tickets on the real server.
 */
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const SRC = fileURLToPath(new URL('../../extension', import.meta.url))

/** Agreed to already, unless a test is about being asked: then `ask` leaves it as people get it. */
export function extensionFor(port: number, { ask = false } = {}): string {
  const dir = mkdtempSync(join(tmpdir(), 'atelier-extcopy-'))
  cpSync(SRC, dir, { recursive: true })
  const swap = (rel: string, from: string, to: string) => {
    const file = join(dir, rel)
    const text = readFileSync(file, 'utf-8')
    if (text.split(from).length !== 2) throw new Error(`${rel}: expected exactly one ${from}`)
    const next = text.replace(from, to)
    if (next.includes('at.nh66.org')) throw new Error(`${rel} still names the real server`)
    writeFileSync(file, next)
  }
  swap('src/backend.js', "BACKEND = 'https://at.nh66.org'", `BACKEND = 'http://127.0.0.1:${port}'`)
  if (!ask) swap('src/backend.js', 'const CONSENT = 1', 'const CONSENT = 0')
  swap('manifest.json', '"https://at.nh66.org/*"', '"http://127.0.0.1/*"')
  return dir
}
