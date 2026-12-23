/**
 * A small window of the extension that listens, for the one case the ticket form cannot:
 * the reported page's policy keeps its frame from the microphone, or the browser has not
 * yet been asked. Asking here is an ordinary permission prompt for the extension, which
 * is remembered. What it hears goes to the tab that asked, which passes it to the form.
 */
const q = new URLSearchParams(location.search)
const tab = q.get('tab')
const $ = (id) => document.getElementById(id)
const SR = window.SpeechRecognition || window.webkitSpeechRecognition

const out = (m) => chrome.runtime.sendMessage({ t: 'qa.voice.text', tab, ...m }).catch(() => {})
const say = (text) => { $('state').textContent = text }

if (!SR) {
  say('This browser has no voice typing.')
  out({ state: 'error', text: 'This browser has no voice typing.' })
} else {
  const rec = new SR()
  rec.lang = navigator.language || 'en-US'
  rec.continuous = true
  rec.interimResults = true
  rec.onstart = () => { say('Listening — speak now.'); out({ state: 'listening' }) }
  rec.onresult = (e) => {
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i]
      const text = r[0].transcript.trim()
      if (r.isFinal) $('said').textContent += (text ? text + ' ' : '')
      out({ text, final: r.isFinal })
    }
  }
  rec.onerror = (e) => {
    if (e.error === 'no-speech' || e.error === 'aborted') return
    const text = e.error === 'not-allowed'
      ? 'The microphone is blocked. Allow it for Atelier in the address bar of this window, then try again.'
      : e.error === 'network' ? 'Voice typing needs an internet connection.' : `Voice typing stopped (${e.error}).`
    say(text)
    out({ state: 'error', text })
  }
  rec.onend = () => say('Stopped.')
  rec.start()
  $('stop').onclick = () => { try { rec.stop() } catch { /* already stopped */ } window.close() }
}
