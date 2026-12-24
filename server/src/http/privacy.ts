/**
 * What this server keeps about a person, at /privacy. Google asks for the address of such a page
 * before it lets everybody sign in. It says only what the code does: change it when that changes.
 */
import { ICON_LINKS } from './icon.ts'

const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

export function privacyHtml(): string {
  const contact = (process.env.ATELIER_CONTACT ?? '').trim()
  const reach = contact ? `<a href="mailto:${esc(contact)}">${esc(contact)}</a>` : 'an admin of your project'
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Privacy · Atelier</title>${ICON_LINKS}
<style>body{font:16px/1.6 system-ui,sans-serif;max-width:640px;margin:0 auto;padding:40px 20px;color:#1f1d1a;background:#f6f4f0}h1{font-size:26px}h2{font-size:17px;margin:26px 0 4px}p{margin:6px 0}a{color:inherit}@media(prefers-color-scheme:dark){body{color:#ece8e1;background:#171512}}</style></head><body>
<h1>Privacy</h1>
<p>Atelier records browser workflows, runs them for a team's coding agents, and carries that team's tickets and apps. This page is about what this server keeps.</p>
<h2>Your account</h2>
<p>Your name, your email address, and a scrambled form of your password that cannot be turned back into it. When you are signed in, a record of that sign-in.</p>
<h2>If you sign in with Google</h2>
<p>Google tells us your name, your email address and an id for your Google account. We keep them only to sign you in. We do not ask for, or receive, anything else in your Google account, and Google is not told what you do here.</p>
<h2>What you and your team put in</h2>
<p>Workflows and the text typed while recording them, except in password and one-time-code fields, which are never recorded; what those workflows capture; and tickets, with the address of the page, a picture of it, any files you attach, technical details that help to reproduce the problem, and what you, your team and its agents say about it. If you use the phone app: the phone's name and model, its Android version, and which of your team's apps are installed on it. The people in your project can see its workflows, files and tickets.</p>
<h2>The browser extension</h2>
<p>The Atelier extension works in your browser for you and for the coding agents you connect. It says what it does and asks you to agree before you can sign in, and it sends what it handles to this server only.</p>
<p><b>Pages your agent uses.</b> While web exploring is on, an agent connected to your account can open any page, use any open tab and act in it, including sites you are signed in to. What it asks for is sent here and passed to it: the page's address, text and structure, pictures, console messages and network activity. Pages you open yourself are not collected unless an agent uses them.</p>
<p><b>Workflows and tickets.</b> The steps and captures of workflows you record or run, on the sites you allow, and what a ticket contains when you file one.</p>
<p><b>Kept in your browser.</b> Your sign-in, a random id for the browser, your settings, a recording in progress, and a ticket you have not filed yet with its pictures and files, until you file it, close it or close its tab. Removing the extension deletes them. You can turn web exploring off in its Settings, and take back any site in its Sites tab.</p>
<p>The use of information received from Google APIs will adhere to the Chrome Web Store User Data Policy, including the Limited Use requirements. It is used only for what is described here, is not sold, is not used for advertising or credit decisions, and is not read by people except your own team, or with your agreement, for security, or when the law requires it.</p>
<h2>Who else handles it</h2>
<p>Account emails are sent through Brevo, which receives your address and the message. Traffic may pass through a network provider that protects the server. Nothing is sold, used for advertising or used to train anything by us, and these pages have no analytics or trackers. A coding agent your team connects can read what is in the project; what it does with it is up to your team and the agent's provider.</p>
<h2>Cookies</h2>
<p>One that keeps you signed in, and one that lasts a few minutes while you sign in with Google.</p>
<h2>How long, and how to have it removed</h2>
<p>It is kept until it is deleted. A sign-in ends sixty days after you last used it. To have your account removed, or to ask what is kept about you, write to ${reach}. Backups may hold a copy for a while afterwards.</p>
</body></html>`
}
