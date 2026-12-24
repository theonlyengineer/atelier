/**
 * The pictures a ticket carries, made from the views of the window kept with each thing
 * pointed at. Cut here, in the worker, because a page's own security policy can forbid the
 * content script from reading a picture back. Outlines are drawn on the copy, never on the
 * page, and only now, so that taking an element off the ticket takes its outline too.
 */

const toB64 = async (blob) => {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000))
  return btoa(bin)
}
const encode = async (canvas, type, quality) => {
  const blob = await canvas.convertToBlob({ type, quality })
  return { mime: type, base64: await toB64(blob), bytes: blob.size }
}

const WIDE = 1600
const TALL = 12_000
/** Where a stretch of the page that nobody showed is left out, in the page's own pixels. */
const GAP = 40
const RED = '#e5484d'

const seen = (rect) => rect && rect.w > 1 && rect.h > 1

/** One element alone, as it was when it was pointed at. */
export async function cropOf(pick) {
  if (!pick.view || !seen(pick.rect)) return null
  const bmp = await createImageBitmap(pick.view.blob)
  try {
    const k = bmp.width / pick.view.w
    const x = Math.max(0, Math.round(pick.rect.x * k)), y = Math.max(0, Math.round(pick.rect.y * k))
    const w = Math.min(bmp.width - x, Math.round(pick.rect.w * k)), h = Math.min(bmp.height - y, Math.round(pick.rect.h * k))
    if (w < 2 || h < 2) return null
    const c = new OffscreenCanvas(w, h)
    c.getContext('2d').drawImage(bmp, x, y, w, h, 0, 0, w, h)
    const png = await encode(c, 'image/png')
    return png.bytes > 1_500_000 ? encode(c, 'image/jpeg', 0.9) : png
  } finally {
    bmp.close()
  }
}

/**
 * One picture of a page with everything pointed at on it outlined, and numbered when the
 * ticket has several. The browser gives only what is in the window, so views taken at
 * different places down the page are laid where they belong, and what lies between them that
 * nobody showed is left out, visibly. Views of a page that had changed in between (another
 * dialog open, another list scrolled) do not belong together and go one under the other.
 */
export async function pageOf(picks) {
  const shown = picks.filter((p) => p.view)
  if (!shown.length) return null
  const bitmaps = await Promise.all(shown.map((p) => createImageBitmap(p.view.blob)))
  try {
    // Where each stretch of each state of the page goes, top to bottom.
    const states = [...new Set(shown.map((p) => p.state))].map((state) => shown.filter((p) => p.state === state))
    const place = new Map()
    const breaks = []
    let bottom = 0
    let wide = 0
    for (const group of states) {
      if (bottom) { breaks.push(bottom); bottom += GAP }
      const left = Math.min(...group.map((p) => p.view.x))
      let end = null
      let shift = 0
      for (const p of [...group].sort((a, b) => a.view.y - b.view.y)) {
        if (end === null) shift = bottom - p.view.y
        else if (p.view.y > end + GAP) { breaks.push(end + shift); shift -= p.view.y - end - GAP }
        end = Math.max(end ?? -Infinity, p.view.y + p.view.h)
        place.set(p, { x: p.view.x - left, y: p.view.y + shift })
        wide = Math.max(wide, p.view.x - left + p.view.w)
      }
      bottom = end + shift
    }
    const k = Math.min(WIDE / wide, TALL / bottom, Math.max(...shown.map((p, i) => bitmaps[i].width / p.view.w)))
    const c = new OffscreenCanvas(Math.round(wide * k), Math.round(bottom * k))
    const g = c.getContext('2d')
    g.fillStyle = '#e4e4e7'
    g.fillRect(0, 0, c.width, c.height)
    shown.forEach((p, i) => { const at = place.get(p); g.drawImage(bitmaps[i], at.x * k, at.y * k, p.view.w * k, p.view.h * k) })
    g.strokeStyle = '#a1a1aa'
    g.lineWidth = Math.max(1, 2 * k)
    g.setLineDash([10 * k, 8 * k])
    for (const y of breaks) { g.beginPath(); g.moveTo(0, (y + GAP / 2) * k); g.lineTo(c.width, (y + GAP / 2) * k); g.stroke() }
    g.setLineDash([])
    const boxes = shown.flatMap((p, i) => {
      if (!seen(p.rect)) return []
      const at = place.get(p)
      return [{ p, bmp: bitmaps[i], x: (at.x + p.rect.x) * k, y: (at.y + p.rect.y) * k, w: p.rect.w * k, h: p.rect.h * k }]
    })
    // A later view can have the site's own header over an earlier element: each is shown as it was pointed at.
    for (const { p, bmp, x, y, w, h } of boxes) {
      const s = bmp.width / p.view.w
      g.drawImage(bmp, p.rect.x * s, p.rect.y * s, p.rect.w * s, p.rect.h * s, x, y, w, h)
    }
    g.strokeStyle = RED
    g.lineWidth = Math.max(2, 3 * k)
    for (const b of boxes) g.strokeRect(b.x, b.y, b.w, b.h)
    const r = Math.max(9, 11 * k)
    g.font = `700 ${Math.round(r * 1.2)}px system-ui, sans-serif`
    g.textAlign = 'center'
    g.textBaseline = 'middle'
    for (const b of boxes) {
      if (!b.p.no) continue
      const x = Math.min(c.width - r - 1, Math.max(r + 1, b.x)), y = Math.min(c.height - r - 1, Math.max(r + 1, b.y))
      g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fillStyle = RED; g.fill()
      g.fillStyle = '#fff'; g.fillText(String(b.p.no), x, y + 0.5)
    }
    return await encode(c, 'image/jpeg', 0.85)
  } finally {
    for (const b of bitmaps) b.close()
  }
}
