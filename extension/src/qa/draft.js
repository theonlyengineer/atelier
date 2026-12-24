/**
 * The ticket being written, one per tab, kept by the worker.
 *
 * Loading another page destroys the button, the form and everything typed in it, and a
 * ticket may point at things on several pages, so none of it can live there. Nor in this
 * worker's variables, which go when it is stopped. It is in the extension's own database,
 * because pictures and attached files are more than chrome.storage takes, and only until
 * the ticket is filed or closed or its tab is.
 *
 * A draft is several records, `<tab>/form`, `<tab>/pick/…` and `<tab>/file/…`, so that
 * two things happening at once each write their own.
 */
const STORE = 'draft'
let opening = null

function database() {
  opening ??= new Promise((resolve, reject) => {
    const q = indexedDB.open('atelier-qa', 1)
    q.onupgradeneeded = () => q.result.createObjectStore(STORE)
    q.onsuccess = () => resolve(q.result)
    q.onerror = () => { opening = null; reject(q.error) }
  })
  return opening
}

/** One transaction: `work` is given the store and a way to have a request's result; it settles when all of it is written. */
async function run(mode, work) {
  const db = await database()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode)
    const out = { value: undefined }
    const got = (request, then) => { request.onsuccess = () => then(request.result) }
    work(tx.objectStore(STORE), got, out)
    tx.oncomplete = () => resolve(out.value)
    tx.onerror = tx.onabort = () => reject(tx.error)
  })
}

const all = (tab) => IDBKeyRange.bound(`${tab}/`, `${tab}/\uffff`)

export const beginDraft = (tab) => run('readwrite', (s) => { s.delete(all(tab)); s.put({}, `${tab}/form`) })
export const dropDraft = (tab) => run('readwrite', (s) => s.delete(all(tab)))
export const dropPart = (tab, part) => run('readwrite', (s) => s.delete(`${tab}/${part}`))
export const dropAll = () => run('readwrite', (s) => s.clear())

/** Written only into a draft that is there: something typed as the ticket is filed must not start another. */
export const putPart = (tab, part, value) => run('readwrite', (s, got, out) => {
  got(s.getKey(`${tab}/form`), (there) => { if (there) { s.put(value, `${tab}/${part}`); out.value = true } })
})

/** What there is, in the order it was added; null when there is none. */
export const getDraft = (tab) => run('readonly', (s, got, out) => {
  out.value = null
  const found = { form: null, picks: [], files: [] }
  got(s.openCursor(all(tab)), (c) => {
    if (!c) return void (out.value = found.form ? found : null)
    const part = c.key.slice(`${tab}/`.length)
    if (part === 'form') found.form = c.value
    else (part.startsWith('pick/') ? found.picks : found.files).push({ id: part, ...c.value })
    c.continue()
  })
})

/** Carry on with it in another tab. */
export const moveDraft = (from, to) => run('readwrite', (s, got) => {
  s.delete(all(to))
  got(s.openCursor(all(from)), (c) => {
    if (!c) return
    s.put(c.value, `${to}/${c.key.slice(`${from}/`.length)}`)
    c.delete()
    c.continue()
  })
})

/** The tabs that have one. */
export const draftTabs = () => run('readonly', (s, got, out) => {
  got(s.getAllKeys(), (keys) => { out.value = keys.filter((k) => k.endsWith('/form')).map((k) => Number(k.split('/')[0])) })
})

let last = 0
/** A name that sorts after every one given before it. */
export const partName = (kind) => `${kind}/${String((last = Math.max(last + 1, Date.now()))).padStart(15, '0')}`
