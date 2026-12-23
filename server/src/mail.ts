/**
 * Sending mail about accounts: confirming an address, a forgotten password, an invite, and a
 * notice when a sign-in detail changed. One provider call and nothing else.
 *
 * Configured by ATELIER_MAIL_KEY and ATELIER_MAIL_FROM ("Name <address>"). Without both, mail is
 * off: nothing asks for a confirmed address, and the pages do not offer what cannot be sent.
 * What a mail says and the links in it are never logged: a link in a log is a way in.
 */
const ENDPOINT = 'https://api.brevo.com/v3/smtp/email'
const TIMEOUT_MS = 15_000
const DAY = 86_400_000

export type MailKind = 'verify' | 'reset' | 'email' | 'invite' | 'notice'
export interface Mail { kind: MailKind; to: string; subject: string; text: string; html: string }
export type Transport = (mail: Mail) => Promise<void>

let transport: Transport | null = null
let say: (line: string) => void = () => {}
/** Tests send through this, so no test can reach the provider. */
export const setTransport = (t: Transport | null): void => { transport = t; sent = [] }
export const setMailLog = (fn: (line: string) => void): void => { say = fn }

function sender(): { name: string; email: string } | null {
  const raw = (process.env.ATELIER_MAIL_FROM ?? '').trim()
  const m = /^(?:"?([^"<]*?)"?\s*<)?([^\s<>@]+@[^\s<>@]+)>?$/.exec(raw)
  return m ? { name: m[1]?.trim() || 'Atelier', email: m[2]! } : null
}

export const mailOn = (): boolean => transport !== null || Boolean(process.env.ATELIER_MAIL_KEY && sender())

async function provider(mail: Mail): Promise<void> {
  const res = await fetch(ENDPOINT, {
    method: 'POST',
    headers: { 'api-key': process.env.ATELIER_MAIL_KEY!, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ sender: sender(), to: [{ email: mail.to }], subject: mail.subject, textContent: mail.text, htmlContent: mail.html, tags: [mail.kind] }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  if (res.ok) return
  const why = (await res.json().catch(() => null)) as { code?: string } | null
  throw new Error(`the mail provider answered ${res.status}${why?.code ? ` ${why.code}` : ''}`)
}

/* Signing up is open, so anyone can cause a mail. Two limits, neither by network address (behind a
   proxy everybody has the same one): per recipient, and per day over everything. The day's last
   part is kept for password resets, so a flood of sign-ups cannot lock people out of theirs. */
const DAILY = 280
const DAILY_BEFORE_RESETS = 200
const PER_ADDRESS = 6
const GAP_MS = 60_000
let sent: Array<{ at: number; key: string }> = []

/** Why this mail may not go out now, or null. */
export function mailHeld(kind: MailKind, to: string, now = Date.now()): string | null {
  sent = sent.filter((s) => now - s.at < DAY)
  if (sent.length >= (kind === 'reset' || kind === 'notice' ? DAILY : DAILY_BEFORE_RESETS)) return 'too many emails were sent today — try again tomorrow'
  if (kind === 'notice') return null
  const same = sent.filter((s) => s.key === `${kind}|${to}`)
  if (same.some((s) => now - s.at < GAP_MS)) return 'an email was sent a moment ago — wait a minute before asking for another'
  return same.length >= PER_ADDRESS ? 'that address has had several emails today — try again tomorrow' : null
}

/** Send, or throw with a reason fit to show a person. */
export async function sendMail(mail: Mail): Promise<void> {
  if (!mailOn()) throw new Error('this Atelier is not set up to send email')
  const held = mailHeld(mail.kind, mail.to)
  if (held) throw new Error(held)
  sent.push({ at: Date.now(), key: `${mail.kind}|${mail.to}` })
  try {
    await (transport ?? provider)(mail)
    say(`mail ${mail.kind} sent`)
  } catch (e) {
    say(`mail ${mail.kind} failed: ${(e as Error).message}`)
    throw new Error('the email could not be sent — try again in a few minutes')
  }
}

/** Send without making the caller wait, or learn how it went. The failure is in the log. */
export const postMail = (mail: Mail): void => { sendMail(mail).catch(() => {}) }

/* ---------------------------------------------------------------- wording */

const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
/** A name somebody typed, made fit for a mail to a stranger: one short line, no address in it. */
const plainName = (s: string): string => s.replace(/[\s\u0000-\u001f]+/g, ' ').replace(/https?:|www\.|[/\\@]/gi, ' ').trim().slice(0, 60)

function compose(kind: MailKind, to: string, subject: string, lines: string[], action?: { label: string; url: string }, after: string[] = []): Mail {
  const p = (s: string) => `<p style="margin:0 0 14px;line-height:1.55">${esc(s)}</p>`
  const button = action
    ? `<p style="margin:22px 0"><a href="${esc(action.url)}" style="background:#1f1d1a;color:#ffffff;text-decoration:none;padding:11px 18px;border-radius:8px;display:inline-block">${esc(action.label)}</a></p>` +
      `<p style="margin:0 0 14px;font-size:12px;color:#6b665e;word-break:break-all">${esc(action.url)}</p>`
    : ''
  return {
    kind, to, subject,
    text: [...lines, ...(action ? [`${action.label}: ${action.url}`] : []), ...after].join('\n\n') + '\n',
    html: `<!doctype html><html><body style="margin:0;padding:28px 16px;background:#f6f4f0;font-family:-apple-system,Segoe UI,Roboto,sans-serif;font-size:15px;color:#1f1d1a">` +
      `<div style="max-width:460px;margin:0 auto;background:#ffffff;border-radius:12px;padding:26px"><h1 style="margin:0 0 16px;font-size:19px">${esc(subject)}</h1>` +
      `${lines.map(p).join('')}${button}${after.map(p).join('')}</div></body></html>`,
  }
}

export const verifyMail = (to: string, url: string): Mail =>
  compose('verify', to, 'Confirm your email', ['Confirm that this address is yours to finish setting up your Atelier account.'],
    { label: 'Confirm email', url }, ['The link works for 24 hours. If you did not make an account, ignore this email.'])

export const resetMail = (to: string, url: string): Mail =>
  compose('reset', to, 'Reset your password', ['Somebody asked to reset the password of your Atelier account.'],
    { label: 'Choose a new password', url }, ['The link works once, for an hour. If it was not you, ignore this email: your password stays as it is.'])

export const changeEmailMail = (to: string, url: string): Mail =>
  compose('email', to, 'Confirm your new email', ['Confirm this address to use it for your Atelier account.'],
    { label: 'Use this address', url }, ['The link works for 24 hours. If you did not ask for this, ignore this email.'])

export const inviteMail = (to: string, url: string, project: string, by: string): Mail =>
  compose('invite', to, 'You are invited to a project on Atelier', [`${plainName(by) || 'An admin'} invited you to the project "${plainName(project)}".`],
    { label: 'Open the invite', url }, ['The link works once, for seven days. If you were not expecting it, ignore this email.'])

export const passwordNotice = (to: string, url: string): Mail =>
  compose('notice', to, 'Your password was changed', ['The password of your Atelier account was just changed, and every other device was signed out.'],
    { label: 'It was not me', url }, ['If it was you, there is nothing to do.'])

export const emailNotice = (to: string): Mail =>
  compose('notice', to, 'Your account email was changed', ['Your Atelier account now uses a different email address, and this one no longer signs in to it.',
    'If it was not you, ask an admin of your project to remove the account.'])
