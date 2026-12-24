/**
 * Atelier's mark, for browser tabs, bookmarks and a phone's home screen: the same white A on red as the
 * extension's icon. Drawn as a path, since a font on the person's machine is not something to count on.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { extensionDir } from './extension.ts'

export const ICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="16 16 96 96"><rect x="16" y="16" width="96" height="96" rx="24" fill="#f5523e"/>' +
  '<path fill="#fff" fill-rule="evenodd" d="M54.5 36h18.8L93.5 92H78.3l-3.9-11.8H53.2L49.3 92H34.2zM63.8 47.5l-7.3 24h14.6z"/></svg>'

/** For the head of every page this server answers with. */
export const ICON_LINKS = '<link rel="icon" href="/favicon.svg" type="image/svg+xml"><link rel="icon" href="/favicon.ico" sizes="32x32"><link rel="apple-touch-icon" href="/icon.png">'

/** The three addresses, or null for any other. The pictures are the extension's own files. */
export function iconFile(path: string): { type: string; body: Buffer } | null {
  if (path === '/favicon.svg') return { type: 'image/svg+xml', body: Buffer.from(ICON_SVG) }
  if (path !== '/favicon.ico' && path !== '/icon.png') return null
  const dir = extensionDir()
  if (!dir) return null
  const png = readFileSync(join(dir, 'src', 'icons', path === '/icon.png' ? 'icon128.png' : 'icon32.png'))
  if (path === '/icon.png') return { type: 'image/png', body: png }
  // An .ico is a list of pictures, and one of them may be a PNG as it is.
  const head = Buffer.alloc(22)
  head.writeUInt16LE(1, 2); head.writeUInt16LE(1, 4)
  head[6] = 32; head[7] = 32
  head.writeUInt16LE(1, 10); head.writeUInt16LE(32, 12)
  head.writeUInt32LE(png.length, 14); head.writeUInt32LE(22, 18)
  return { type: 'image/x-icon', body: Buffer.concat([head, png]) }
}
