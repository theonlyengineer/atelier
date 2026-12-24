/**
 * The dashboard at the root of the daemon — the answer to "is it working, what
 * can it do, and does anything need me?"
 *
 * Deliberately not the same thing as the extension popup. The popup is the
 * *action* surface: the one or two things that need a human, on the page they
 * are looking at. This is the *observation* surface, and the place where a
 * workflow is opened up, tried, turned off, or thrown away.
 *
 * It is scanned, not read, and three rules follow. **Aggregate, never
 * enumerate** — fifteen rows reading "done · 2d ago" is a log wearing a
 * summary's clothes. **Say a thing once** — an earlier version reported a
 * detached browser in a stat, a banner and a section, which teaches a reader
 * that none of the three is worth reading. And **the overview shows a little of
 * everything**, so the first screen answers the question rather than asking
 * which tab you want.
 *
 * Everything below the header belongs to **one project**. The switcher in the
 * header is the frame the whole page is read inside, which is why it sits up
 * there with the other things that are about the page rather than about the
 * work — and why the sidebar holds nothing but the sections of that one
 * project.
 *
 * One self-contained file: no build step, no framework, no external requests.
 * The charts are hand-drawn SVG for the same reason — a dashboard that cannot
 * render without reaching the network is a dashboard that fails exactly when
 * you need it. It updates over Server-Sent Events, so there is nothing to
 * refresh and no polling.
 *
 * One editing hazard, since this whole page is a TypeScript template literal:
 * a backtick anywhere inside it — including in a comment — closes the string.
 * The build catches it as a syntax error twenty lines later, which is a
 * confusing place to be told. Do not quote identifiers with backticks in here.
 */

import { PROJECT_PATH } from '../core/names.ts'
import { ICON_LINKS } from './icon.ts'

/** The dashboard is one document served at each of its pages. Sign-in, sign-up, setup and an invite
 *  each have an address of their own, so they can be linked, bookmarked and walked with Back. */
export function isPagePath(path: string): boolean {
  return path === '/' || path === '/signin' || path === '/signup' || path === '/setup' || path === '/welcome' ||
    path === '/forgot' || path === '/account' || path === '/account/password' || path === '/account/email' ||
    /^\/(join|reset|verify)\/[A-Za-z0-9_-]+$/.test(path) || PROJECT_PATH.test(path)
}

/** Where a page load belongs, decided from the cookie before anything is sent, or null to serve what was
 *  asked for. The part after # never reaches a server; the browser carries it across a redirect itself. */
export function pageRedirect(url: URL, who: { accounts: boolean; signedIn: boolean; noProject: boolean; home: string }): string | null {
  const path = url.pathname
  // An invite link from before the invite had a page of its own.
  const legacy = path === '/' ? url.searchParams.get('invite') : null
  if (legacy && /^[A-Za-z0-9_-]+$/.test(legacy)) return '/join/' + legacy
  // What a link in a mail or an invite opens is for anybody.
  if (/^\/(join|reset|verify)\//.test(path)) return null
  if (!who.accounts) return path === '/setup' ? null : '/setup'
  const forGuests = path === '/signin' || path === '/signup' || path === '/forgot'
  if (!who.signedIn) return forGuests ? null : path.startsWith('/account') || PROJECT_PATH.test(path) ? '/signin?next=' + encodeURIComponent(path) : '/signin'
  if (forGuests || path === '/setup') {
    const next = url.searchParams.get('next') ?? ''
    if (/^\/join\/[A-Za-z0-9_-]+$/.test(next) || /^\/account(\/(password|email))?$/.test(next)) return next
    if (/^[^\s]+$/.test(next) && PROJECT_PATH.test(next.split('#')[0]!)) return encodeURI(next)
    return '/' + (/^#[^\s]*$/.test(next) ? encodeURI(next) : '')
  }
  if (path === '/' && who.noProject) return '/welcome'
  if (path === '/welcome' && !who.noProject) return who.home
  // The app's address is the project's. An old link's # goes along with it.
  if (path === '/' && who.home !== '/') return who.home
  return null
}

/** What the page would otherwise have to ask for before it could draw the right thing. */
export interface Start { status: unknown; frame: unknown; app: boolean; kind: string; missing?: boolean; path?: string }

const PAGE_TITLES: Record<string, string> = {
  signin: 'Sign in', signup: 'Create an account', setup: 'Set up', forgot: 'Reset your password', welcome: 'Welcome',
  account: 'Account', join: 'Join a project', reset: 'New password', verify: 'Confirm your email',
}

/** The title before any script has run, which is also the one a link preview shows. The page then names its own section. */
function firstTitle(start: Start): string {
  const project = start.app ? (start.frame as { activeProject?: { name?: string } } | null)?.activeProject?.name : undefined
  const name = start.missing ? 'Project not found' : (project ?? PAGE_TITLES[(start.path ?? '').split('/')[1] ?? ''])
  return (name ? name + ' · ' : '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`) + 'Atelier'
}

export const dashboardHtml = (version: string, start: Start) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${firstTitle(start)}</title>
${ICON_LINKS}
<!-- Nothing is painted until the script at the end has drawn the page it belongs to. -->
<link rel="expect" href="#drawn" blocking="render">
<script>
  /* Before first paint, or a remembered light choice flashes dark on every
     reload. Same for the drawer: a sidebar that expands and then snaps shut on
     load is worse than one that was never animated. Wrapped because storage
     throws outright in some privacy modes, and a dashboard that will not render
     is worse than one in the wrong colours. */
  try {
    var t = localStorage.getItem('atelier:theme')
    if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t
    if (localStorage.getItem('atelier:drawer') === 'closed') document.documentElement.dataset.drawer = 'closed'
  } catch (e) {}
</script>
<style>
  /*
   * The house palette: warm paper, hard rules, vermilion. Dark is the default,
   * light is a switch in the header, and the choice is remembered.
   *
   * Both are the same paper. The house ground is a warm off-white, so the dark
   * ground is a warm near-black rather than a blue-grey, and every accent is the
   * same hue lifted until it holds its contrast against it. A dark mode built
   * from a different palette stops being the same product with the lights off.
   *
   * Plus one addition the site does not need and a dashboard does. Running on
   * the accent alone meant success had no colour of its own, and "92% of runs
   * succeeded" was drawn in the shade reserved for things going wrong — which
   * is worse than off-palette, it is the opposite of what it says.
   */
  :root{
    --page:#14120F;
    --panel:#1C1916;
    --sunk:#211D19;
    --ink:#F7F2EA;
    --dim:rgb(247 242 234/72%);
    --faint:rgb(247 242 234/46%);
    --line:rgb(247 242 234/16%);
    --line-2:rgb(247 242 234/9%);
    --accent:#FF6552;
    --accent-soft:#3B1B16;
    --ok:#6BC992;
    --ok-soft:#17301F;
    --warn:#E0A64C;
    --warn-soft:#332616;
    --bad:#FF6552;
    --bad-soft:#3B1B16;
    --k1:#211D19;
    --k1-ink:#F7F2EA;
    --k2:#17301F;
    --k2-ink:#8FDDB0;
    --k3:#2E2822;          /* lifted, not inverted: three tones of one dark
                              paper. Inverting the light theme's black tile
                              would put a white slab on a dark page. */
    --k3-ink:#F7F2EA;
    --on-tile-soft:rgb(255 255 255/11%);
    --on-tile-cta:rgb(255 255 255/10%);
    --r:10px; --r-sm:7px;
    --side:236px;
    /* Slight, and not linear. A drawer that eases out of the way reads as one
       movement; a linear one reads as a value changing. */
    --ease:cubic-bezier(.22,.61,.36,1);
    --sans:ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;
    --serif:ui-serif,Georgia,"Times New Roman",serif;
    --mono:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;
  }
  :root[data-theme="light"]{
    --page:#FFFBF5;
    --panel:#FFFFFF;
    --sunk:#F8F4EC;
    --ink:#000000;
    --dim:rgb(0 0 0/68%);
    --faint:rgb(0 0 0/46%);
    --line:rgb(0 0 0/14%);
    --line-2:rgb(0 0 0/8%);
    --accent:#FE402E;
    --accent-soft:#FFEBE7;
    --ok:#256E45;
    --ok-soft:#E6F1E9;
    --warn:#9A6410;
    --warn-soft:#FBF0DE;
    --bad:#FE402E;
    --bad-soft:#FFEBE7;
    --k1:#F8F4EC;
    --k1-ink:#1A1A1A;
    --k2:#E6F1E9;
    --k2-ink:#1C5A38;
    --k3:#111111;
    --k3-ink:#FFFBF5;
    --on-tile-soft:rgb(0 0 0/8%);
    --on-tile-cta:rgb(255 255 255/80%);
  }
  :root[data-drawer="closed"]{--side:63px}

  /* color-scheme follows the attribute so form controls, scrollbars and the
     caret come from the right set without any of them being restyled by hand. */
  :root{color-scheme:dark}
  :root[data-theme="light"]{color-scheme:light}
  /* Every scroller on every page gets the thin kind, not the wide classic bar. It is set on * rather
     than on a few regions, because the scrollers worth missing are the ones nobody listed: a menu, a
     drawer, a column, a code block. The colour reads on the dark and the light theme alike. */
  *{box-sizing:border-box;scrollbar-width:thin;scrollbar-color:rgb(128 128 128/50%) transparent}
  [hidden]{display:none!important}
  html,body{height:100%}
  /* Room for the scrollbar is always reserved, so a page that grows past the
     window does not shove everything left by the width of one. */
  html{scrollbar-gutter:stable}
  body{margin:0;background:var(--page);color:var(--ink);
    font:14px/1.55 var(--sans);-webkit-font-smoothing:antialiased}
  h1,h2,h3,.kpi .big,.brand b{font-family:var(--serif)}
  button{font:inherit}
  ::selection{background:var(--accent-soft)}
  .mono{font-family:var(--mono)}
  code{font-family:var(--mono);font-size:.86em;background:var(--sunk);padding:.12em .38em;border-radius:5px}
  :focus-visible{outline:2px solid var(--accent);outline-offset:2px;border-radius:6px}

  /* ---------------------------------------------------------- shell --- */
  .app{display:grid;grid-template-columns:var(--side) 1fr;min-height:100vh;
    transition:grid-template-columns .26s var(--ease)}

  /* ----------------------------------------------------------- side --- */
  /*
   * Only the sections of the project on screen. The project switcher used to
   * sit at the top of this column; it is in the header now, because it is the
   * frame everything here is read inside rather than one more thing to
   * navigate to.
   */
  .side{background:var(--panel);border-right:1px solid var(--line);
    display:flex;flex-direction:column;gap:18px;position:sticky;top:0;height:100vh;
    padding:18px 12px 14px;overflow:hidden}
  .brand{display:flex;align-items:center;gap:10px;padding:0 5px;height:30px;flex:none}
  .brand .glyph{width:28px;height:28px;border-radius:8px;background:var(--accent);color:#fff;
    display:grid;place-items:center;font-weight:800;font-size:14px;flex:none;
    font-family:var(--serif)}
  .brand b{font-size:16px;letter-spacing:-.01em;white-space:nowrap}

  .nav{display:flex;flex-direction:column;gap:2px}
  .nav button{all:unset;cursor:pointer;display:flex;align-items:center;gap:12px;padding:9px 10px;
    border-radius:10px;color:var(--dim);font-size:13.5px;white-space:nowrap}
  .nav button:hover{background:var(--sunk);color:var(--ink)}
  .nav button[aria-selected="true"]{background:var(--ink);color:var(--page);font-weight:600}
  .nav svg{width:18px;height:18px;flex:none;stroke:currentColor;fill:none;stroke-width:1.7;
    stroke-linecap:round;stroke-linejoin:round}
  .nav .badge{margin-left:auto;font-size:10px;font-weight:700;padding:1px 6px;border-radius:8px;
    background:var(--bad-soft);color:var(--bad);font-variant-numeric:tabular-nums}
  .nav button[aria-selected="true"] .badge{background:var(--panel);color:var(--ink)}

  /* Collapsing moves one thing: the panel's edge. Icons and words stay where they are and the edge
     passes over the words, so nothing here may change with data-drawer. A row clips its own words,
     which keeps its highlight rounded at every width, and the closed width (--side) is exactly the
     icon with the same room on both sides. */
  .nav button,.brand{overflow:hidden}
  .nav .label-text{flex:0 0 125px}
  .nav .badge{flex:none}

  /* The version, at the foot of the column. It used to sit next to the
     wordmark, where it read as part of the name. */
  .side-version{margin-top:auto;font-family:var(--mono);font-size:10px;
    color:var(--faint);flex:none;white-space:nowrap}

  /* ---------------------------------------------------------- head --- */
  /*
   * The header starts where the sidebar ends and runs to the far edge. The
   * drawer handle is its leftmost thing, so the control that moves the boundary
   * sits on the boundary.
   */
  .wrap{min-width:0;display:flex;flex-direction:column}
  .head{position:sticky;top:0;z-index:30;display:flex;align-items:center;gap:12px;
    padding:12px 22px;background:var(--panel);border-bottom:1px solid var(--line)}
  .head h1{margin:0;font-size:17px;font-weight:700;letter-spacing:-.01em;line-height:1.2;
    white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .head .sub{color:var(--faint);font-size:12px;white-space:nowrap;overflow:hidden;
    text-overflow:ellipsis;min-width:0}
  .head-right{margin-left:auto;display:flex;align-items:center;gap:8px}

  .hbtn{all:unset;cursor:pointer;display:grid;place-items:center;width:34px;height:34px;
    border-radius:9px;color:var(--dim);flex:none}
  .hbtn:hover,.hbtn[aria-selected="true"]{background:var(--sunk);color:var(--ink)}
  .hbtn:focus-visible{outline:2px solid var(--accent);outline-offset:1px}
  .bell{position:relative}
  .bell .badge{position:absolute;top:1px;right:0;min-width:16px;height:16px;box-sizing:border-box;padding:0 4px;border-radius:8px;
    background:var(--accent);color:#fff;font-size:10px;font-weight:700;line-height:16px;text-align:center}
  .sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
  .nt-bar{display:flex;justify-content:flex-end;margin:0 0 10px;max-width:760px}
  .nts{list-style:none;margin:0;padding:0;max-width:760px;border:1px solid var(--line);border-radius:14px;overflow:hidden;background:var(--panel)}
  .nts li + li{border-top:1px solid var(--line)}
  .nt-foot{padding:0 16px 14px 36px}
  .nt-foot .mine{margin:0;padding:8px 12px;border-left:2px solid var(--line);color:var(--dim);font-size:13px;white-space:pre-wrap;overflow-wrap:anywhere}
  .nt-foot .acts{display:flex;gap:8px}
  .nt{all:unset;box-sizing:border-box;cursor:pointer;display:grid;grid-template-columns:8px 1fr auto;gap:4px 12px;width:100%;padding:14px 16px}
  .nt:hover{background:var(--sunk)}
  .nt:focus-visible{outline:2px solid var(--accent);outline-offset:-2px;border-radius:14px}
  .nt i{width:8px;height:8px;border-radius:50%;margin-top:6px}
  .nt.unread i{background:var(--accent)}
  .nt b{font-size:14px;font-weight:600;overflow-wrap:anywhere}
  .nt:not(.unread) b{font-weight:500;color:var(--dim)}
  .nt time{color:var(--faint);font-size:12px;white-space:nowrap}
  .nt p{grid-column:2/4;margin:0;font-size:13.5px;line-height:1.55;white-space:pre-wrap;overflow-wrap:anywhere;
    display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:4;overflow:hidden}
  .nt small{grid-column:2/4;color:var(--faint);font-size:12px}
  .hbtn svg{width:18px;height:18px;stroke:currentColor;fill:none;stroke-width:1.7;
    stroke-linecap:round;stroke-linejoin:round}
  /* One button, two icons, and the one you can see is the one you would get.
     A switch labelled with the state it is already in is the oldest confusing
     control there is. */
  #theme .sun{display:none}
  :root[data-theme="light"] #theme .sun{display:block}
  :root[data-theme="light"] #theme .moon{display:none}

  .hlink{all:unset;cursor:pointer;display:flex;align-items:center;gap:7px;padding:7px 12px;
    border-radius:9px;color:var(--dim);font-size:13px;white-space:nowrap}
  .hlink:hover{background:var(--sunk);color:var(--ink)}
  .hlink[aria-selected="true"]{background:var(--sunk);color:var(--ink);font-weight:600}
  .hlink svg{width:16px;height:16px;stroke:currentColor;fill:none;stroke-width:1.7;
    stroke-linecap:round;stroke-linejoin:round}

  /* ---- project switcher, in the header -------------------------------- */
  .switcher{position:relative;flex:none}
  .switcher > button{all:unset;cursor:pointer;display:flex;align-items:center;gap:9px;
    padding:7px 12px;border-radius:9px;border:1px solid var(--line);background:var(--sunk);
    font-size:13px;font-weight:600;max-width:220px}
  .switcher > button:hover{border-color:var(--faint)}
  .proj-dot{width:7px;height:7px;border-radius:2px;background:var(--accent);flex:none}
  .proj-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .proj-caret{color:var(--faint);font-size:10px;margin-left:auto}
  .proj-menu{position:absolute;right:0;top:calc(100% + 6px);z-index:40;margin:0;padding:5px;
    list-style:none;background:var(--panel);border:1px solid var(--line);border-radius:11px;
    min-width:240px;max-height:340px;overflow:auto;box-shadow:0 16px 40px rgb(0 0 0/22%)}
  .proj-menu li button{all:unset;cursor:pointer;display:block;width:100%;box-sizing:border-box;
    padding:8px 10px;border-radius:8px;font-size:13px}
  .proj-menu li button:hover{background:var(--sunk)}
  .proj-menu li button[aria-selected="true"]{background:var(--ink);color:var(--page);font-weight:600}
  .proj-menu .meta{display:block;font-size:10.5px;color:var(--faint);font-family:var(--mono);
    margin-top:2px}
  .proj-menu li button[aria-selected="true"] .meta{color:var(--page);opacity:.7}

  @media (max-width:760px){
    .app{grid-template-columns:var(--side)}
    .head .sub{display:none}
    .hlink span{display:none}
  }

  /* ----------------------------------------------------------- main --- */
  .main{padding:22px 22px 64px;min-width:0}
  @media (max-width:560px){ .main{padding:16px 14px 48px} }

  section{margin-bottom:22px}
  .sec-head{display:flex;align-items:center;gap:10px;margin-bottom:11px}
  .sec-head h2{margin:0;font-size:12px;font-weight:700;text-transform:uppercase;
    letter-spacing:.2em;font-family:var(--sans);color:var(--faint)}
  .sec-head .more{margin-left:auto}

  /* A surface is drawn with a rule, not a shadow — the house way. */
  .card{background:var(--panel);border:1px solid var(--line);border-radius:var(--r)}
  .pad{padding:18px 20px}

  .subtabs{display:inline-flex;gap:2px;padding:3px;margin:0 0 16px;background:var(--sunk);
    border:1px solid var(--line-2);border-radius:11px}
  .subtabs button{all:unset;cursor:pointer;padding:6px 18px;border-radius:8px;font-size:13px;
    font-weight:550;color:var(--dim)}
  .subtabs button:hover{color:var(--ink)}
  .subtabs button[aria-selected="true"]{background:var(--panel);color:var(--ink);
    box-shadow:0 0 0 1px var(--line)}
  .subtabs button:focus-visible{outline:2px solid var(--accent);outline-offset:1px}
  .connect{padding:22px 24px;max-width:640px}
  .connect[hidden]{display:none}
  .connect p{margin:0 0 14px;font-size:13px;line-height:1.55;color:var(--dim)}
  .connect pre{background:var(--sunk);border:1px solid var(--line);border-radius:10px;
    padding:13px 15px;font-size:11.5px;line-height:1.6;overflow:auto;margin:0;
    font-family:var(--mono)}
  .connect-actions{display:flex;align-items:center;gap:10px;margin:10px 0 0;flex-wrap:wrap}
  .connect-actions #mcp-said{font-size:11.5px;color:var(--ok)}
  .connect-actions #ext-said,.connect-actions #ext-version{font-size:11.5px;color:var(--faint)}
  .ext-steps{margin:0;padding:0;list-style:none;counter-reset:s;font-size:13.5px;color:var(--ink)}
  .ext-steps li{counter-increment:s;position:relative;padding:0 0 20px 38px;min-height:30px}
  .ext-steps li:last-child{padding-bottom:0}
  .ext-steps li::before{content:counter(s);position:absolute;left:0;top:-1px;width:26px;height:26px;
    border-radius:50%;display:grid;place-items:center;background:var(--sunk);color:var(--dim);
    font-size:12px;font-weight:600}
  .ext-steps li > span{display:block;padding-top:2px;line-height:1.5}
  .ext-steps code{font-size:12px}
  #ext-status{margin:0 0 22px;padding-bottom:18px;border-bottom:1px solid var(--line-2)}
  #ext-status .tag{margin-right:8px}
  .connect-warn{margin:14px 0 0!important;font-size:12.5px!important;color:var(--faint)!important}

  /* ------------------------------------------------------------ kpi --- */
  .kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(232px,1fr));gap:14px}
  .kpi{border-radius:var(--r);padding:18px 20px 16px;display:flex;flex-direction:column;gap:2px;
    position:relative;overflow:hidden}
  .kpi.k1{background:var(--k1);color:var(--k1-ink)}
  .kpi.k2{background:var(--k2);color:var(--k2-ink)}
  .kpi.k3{background:var(--k3);color:var(--k3-ink)}
  .kpi .top{display:flex;align-items:center;gap:9px;font-weight:650;font-size:13px}
  .kpi .top svg{width:16px;height:16px;stroke:currentColor;fill:none;stroke-width:1.8;
    stroke-linecap:round;stroke-linejoin:round}
  .kpi .big{font-size:38px;font-weight:700;letter-spacing:-.03em;line-height:1.1;margin-top:10px;
    font-variant-numeric:tabular-nums;display:flex;align-items:center;gap:9px}
  .kpi .chip{font-size:11px;font-weight:700;padding:3px 9px;border-radius:99px;
    background:var(--on-tile-soft);font-family:var(--sans)}
  :root[data-theme="light"] .kpi.k3 .chip{background:rgb(255 255 255/14%)}
  .kpi .sub{font-size:12px;opacity:.78;margin-top:2px}
  .kpi .go{all:unset;cursor:pointer;margin-top:14px;align-self:flex-start;font-size:12px;
    font-weight:600;background:var(--on-tile-cta);padding:7px 14px;border-radius:99px;
    display:flex;align-items:center;gap:6px;color:inherit}
  :root[data-theme="light"] .kpi.k3 .go{background:rgb(255 255 255/13%)}
  .kpi .go:hover{filter:brightness(1.05)}

  /* ---------------------------------------------------------- charts --- */
  .split{display:grid;grid-template-columns:minmax(0,1.55fr) minmax(0,1fr);gap:14px}
  @media (max-width:900px){ .split{grid-template-columns:1fr} }
  .chart-legend{display:flex;gap:14px;font-size:11.5px;color:var(--faint);margin-left:auto}
  .chart-legend span{display:flex;align-items:center;gap:6px}
  .chart-legend i{width:8px;height:8px;border-radius:3px}

  /* ------------------------------------------------------- workflows --- */
  .wf{position:relative;background:var(--panel);border:1px solid var(--line);border-radius:var(--r);
    padding:17px 20px 17px 22px;margin-bottom:12px;overflow:hidden}
  /* State in form as well as colour, so it survives greyscale and colour-blindness. */
  .wf::before{content:"";position:absolute;left:0;top:0;bottom:0;width:3px;background:var(--line)}
  .wf.ok::before{background:var(--ok)} .wf.degraded::before{background:var(--warn)}
  .wf.fragile::before{background:var(--bad)} .wf.pending::before{background:var(--accent)}
  .wf.off{opacity:.62}
  .wf-top{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
  .wf-name{all:unset;cursor:pointer;font-family:var(--mono);font-size:14px;font-weight:600}
  .wf-name:hover{text-decoration:underline}
  .tag{font-size:10px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;
    padding:3px 8px;border-radius:7px;background:var(--sunk);color:var(--faint)}
  .tag.ok{background:var(--ok-soft);color:var(--ok)} .tag.warn{background:var(--warn-soft);color:var(--warn)}
  .tag.bad{background:var(--bad-soft);color:var(--bad)} .tag.go{background:var(--accent-soft);color:var(--accent)}
  .wf-actions{margin-left:auto;display:flex;gap:7px;flex-wrap:wrap}
  .wf-desc{color:var(--dim);font-size:13px;margin:7px 0 0}
  /* An absent description reads as absent. A generated sentence in the same
     voice as a written one is how a library ends up looking documented. */
  .wf-desc.none{color:var(--faint);font-style:italic}
  .wf-meta{color:var(--faint);font-size:11.5px;font-family:var(--mono);margin-top:10px;
    display:flex;gap:9px;flex-wrap:wrap;align-items:center}
  .wf-meta > * + *::before{content:"\\00B7";margin-right:9px;color:var(--line);font-weight:700}
  .runs{display:flex;gap:2px;align-items:center}
  /* Successes are the baseline and read quietly; a failure is what you are
     scanning for, so it keeps full strength and a little more room. */
  .runs i{width:4px;height:13px;border-radius:2px;background:var(--ok);opacity:.38}
  .runs i.bad{background:var(--bad);opacity:1;width:5px}
  .note{margin-top:11px;padding:10px 12px;border-radius:10px;font-size:12.5px;line-height:1.55}
  .note.warn{background:var(--warn-soft);color:var(--warn)}
  .note.bad{background:var(--bad-soft);color:var(--bad)}
  .note.info{background:var(--sunk);color:var(--dim)}

  /* ----------------------------------------------- workflow list ----- */
  /*
   * One surface of rows rather than a card per workflow. Colour is spent on
   * state only: a dot says whether each one holds up, and the right-hand cell
   * speaks only when something needs you. Healthy workflows stay quiet, so the
   * ones that are not are the ones you see.
   */
  .wl-bar{display:flex;align-items:center;gap:10px;margin:0 0 16px}
  .st-bar{display:flex;gap:10px;align-items:center;margin-bottom:18px}
  .st-bar[hidden]{display:none}
  .st-bar input[type=search]{width:min(360px,100%)}
  .st-h{font-size:15px;margin:26px 0 10px}
  .st-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(128px,1fr));gap:8px}
  .st-tile{display:flex;flex-direction:column;gap:3px;padding:12px;border-radius:16px;text-decoration:none;color:inherit;min-width:0}
  .st-tile:hover{background:var(--sunk)}
  .st-tile b{margin-top:8px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .st-tile small,.st-row small,.st-head small,.st-stats small{color:var(--dim);font-size:12.5px;display:block}
  .st-icon{border-radius:22%;object-fit:cover;flex:none;background:var(--sunk)}
  .st-icon.sm{width:44px;height:44px}
  .st-icon.lg{width:104px;height:104px}
  .st-icon.xl{width:96px;height:96px}
  .st-letter{display:grid;place-items:center;font-family:var(--serif);font-weight:700;background:var(--sunk);border:1px solid var(--line)}
  .st-letter.sm{font-size:20px}.st-letter.lg,.st-letter.xl{font-size:42px}
  .st-rows{max-width:720px}
  .st-row{display:flex;align-items:center;justify-content:space-between;gap:14px;padding:12px 0;border-bottom:1px solid var(--line)}
  .st-row > a:first-child,.st-phone{display:flex;align-items:center;gap:12px;color:inherit;text-decoration:none;min-width:0}
  .st-row small.bad{color:var(--bad)}
  .st-row .btn{min-width:92px;text-align:center;border-radius:999px;text-decoration:none}
  .st-done{color:var(--dim);min-width:92px;text-align:center}
  .st-dot{width:9px;height:9px;border-radius:50%;background:var(--line);flex:none}
  .st-dot.on{background:var(--ok)}
  .st-back{display:inline-block;font-size:22px;color:var(--dim);text-decoration:none;margin-bottom:10px;padding-right:12px}
  .st-head{display:flex;gap:20px;align-items:center}
  .st-head h2{font-size:28px;margin:0 0 4px}
  .st-stats{display:flex;margin:22px 0 10px;max-width:720px}
  .st-stats > div{flex:1;text-align:center;border-left:1px solid var(--line);padding:2px 8px}
  .st-stats > div:first-child{border-left:0}
  .st-text{max-width:720px;white-space:pre-wrap;margin:0}
  .tk-bar{display:flex;align-items:center;gap:10px;margin:0 0 16px;flex-wrap:wrap}
  .tk-bar input[type=search]{min-width:220px}
  .tk-bar select,.tk-bar input[type=search],.st-bar input[type=search]{background:var(--sunk);color:var(--text);
    border:1px solid var(--line);border-radius:8px;padding:7px 10px;font:inherit}
  .tk-views{display:inline-flex;padding:3px;border-radius:9px;background:var(--sunk);border:1px solid var(--line)}
  .tk-views button{all:unset;cursor:pointer;padding:5px 12px;border-radius:6px;font-size:13px;color:var(--dim)}
  .tk-views button[aria-pressed=true]{background:var(--panel);color:var(--ink);font-weight:600}
  .tk-views button:focus-visible{outline:2px solid var(--accent)}
  .tk-views span{margin-left:6px;color:var(--dim);font-weight:400}
  .tk-list{display:flex;flex-direction:column;gap:8px}
  .tk-mine{display:flex;align-items:center;gap:6px;font-size:13px;color:var(--dim)}
  .tk-board{min-width:0}
  .tk-cols{display:flex;gap:14px;align-items:flex-start;overflow-x:auto;padding-bottom:14px}
  .tk-col{flex:0 0 280px;background:var(--sunk);border:1px solid var(--line);border-radius:var(--r);display:flex;flex-direction:column;
    max-height:calc(100vh - 220px)}
  .tk-colhead{position:relative;display:flex;align-items:center;gap:8px;padding:11px 12px;font-weight:700}
  .tk-colhead[draggable=true]{cursor:grab}
  .tk-n{font-size:12px;color:var(--dim);font-weight:600;font-variant-numeric:tabular-nums}
  .tk-menu-btn{all:unset;margin-left:auto;cursor:pointer;padding:0 8px;border-radius:6px;color:var(--dim);font-size:18px;line-height:24px}
  .tk-menu-btn:hover,.tk-menu-btn[aria-expanded=true]{background:var(--panel);color:var(--text)}
  .tk-menu-btn:focus-visible{outline:2px solid var(--accent)}
  .tk-menu{position:absolute;right:8px;top:calc(100% - 4px);z-index:5;min-width:190px;display:flex;flex-direction:column;padding:4px;
    background:var(--panel);border:1px solid var(--line);border-radius:10px;box-shadow:0 10px 30px rgba(0,0,0,.35);font-weight:500}
  .tk-menu button{all:unset;box-sizing:border-box;cursor:pointer;padding:8px 10px;border-radius:7px;font-size:13px}
  .tk-menu button:hover:not([disabled]),.tk-menu button:focus-visible{background:var(--sunk)}
  .tk-menu button[disabled]{opacity:.4;cursor:default}
  .tk-cards{display:flex;flex-direction:column;gap:8px;padding:0 10px 10px;overflow-y:auto;min-height:56px}
  .tk-col.before{box-shadow:-3px 0 0 var(--accent)} .tk-col.after{box-shadow:3px 0 0 var(--accent)}
  .tk-row.dragging,.tk-colhead.dragging{opacity:.4}
  .tk-scrim{position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:40}
  .tk-drawer{position:fixed;top:0;right:0;bottom:0;width:min(580px,100vw);box-sizing:border-box;background:var(--panel);
    border-left:1px solid var(--line);z-index:41;overflow-y:auto;padding:24px 26px 32px;box-shadow:-14px 0 40px rgba(0,0,0,.3);outline:none}
  .tk-close{all:unset;position:absolute;top:12px;right:14px;cursor:pointer;font-size:26px;line-height:30px;padding:0 9px;border-radius:8px;color:var(--dim)}
  .tk-close:hover{background:var(--sunk);color:var(--text)} .tk-close:focus-visible{outline:2px solid var(--accent)}
  .tk-row{all:unset;box-sizing:border-box;display:block;cursor:pointer;padding:11px 13px;border-radius:var(--r);
    background:var(--panel);border:1px solid var(--line)}
  .tk-row:hover{border-color:var(--dim)} .tk-row[aria-current=true]{border-color:var(--accent)}
  .tk-row:focus-visible{outline:2px solid var(--accent)}
  .tk-row .t{font-weight:600;margin:5px 0 3px}
  .tk-row .m{display:flex;gap:10px;flex-wrap:wrap;font-size:12px;color:var(--dim)}
  .tk-ref{font-variant-numeric:tabular-nums;font-weight:700;color:var(--dim);margin-right:6px}
  .tk-detail{line-height:1.5}
  .tkd-top{display:flex;align-items:center;gap:8px;margin-bottom:10px;padding-right:44px}
  .tkd-title{font-size:23px;line-height:1.25;margin:0 0 14px;font-weight:700}
  .tkd-chips{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:14px}
  .chip{display:inline-flex;align-items:center;padding:3px 11px;border-radius:99px;font-size:12.5px;font-weight:600;background:var(--sunk);border:1px solid var(--line);color:var(--dim)}
  .chip.status{background:var(--accent);border-color:transparent;color:var(--on-accent,#1b1210)}
  .chip.p-high,.chip.p-urgent{color:var(--warn);border-color:currentColor;background:transparent}
  .tkd-meta{margin:0 0 6px;color:var(--dim);font-size:13.5px;overflow-wrap:anywhere}
  .tkd-sec{margin-top:26px}
  .tkd-sec h3,.tkd-more h4{font-size:11.5px;text-transform:uppercase;letter-spacing:.08em;color:var(--dim);margin:0 0 9px;font-weight:700}
  .tkd-more h4{margin-top:18px}
  .tkd-one + .tkd-one{margin-top:12px}
  .tkd-n{display:inline-grid;place-items:center;min-width:18px;height:18px;padding:0 5px;border-radius:9px;background:var(--accent);color:var(--on-accent,#1b1210);font-size:11px;font-weight:700}
  .tk-say{display:block;width:100%;box-sizing:border-box;margin-bottom:8px;padding:10px 12px;resize:vertical;font:inherit;color:var(--text);background:var(--sunk);border:1px solid var(--line);border-radius:10px}
  .tk-detail .desc{white-space:pre-wrap;font-size:15px;line-height:1.6;background:var(--sunk);border-radius:12px;padding:14px 16px}
  .tk-shots{display:grid;gap:12px}
  .tkfs{display:grid;grid-template-columns:minmax(0,1fr);gap:8px}
  .tkf{box-sizing:border-box;display:flex;align-items:center;gap:12px;padding:8px 12px 8px 8px;border:1px solid var(--line);border-radius:12px;color:inherit;text-decoration:none}
  .tkf:hover,.tkf:focus-visible{background:var(--sunk)}
  .tkf-pic{flex:none;width:44px;height:44px;border-radius:8px;overflow:hidden;display:grid;place-items:center;background:var(--sunk);color:var(--dim)}
  .tkf-pic img{width:100%;height:100%;object-fit:cover;display:block}
  .tkf-pic svg{width:20px;height:20px;fill:none;stroke:currentColor;stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round}
  .tkf-name{flex:1;min-width:0}
  .tkf-name b{display:block;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .tkf-name small{color:var(--dim);font-size:12px}
  .tkf-note{display:block;margin-top:3px;font-size:13px;overflow-wrap:anywhere;white-space:pre-wrap}
  .tkf-go{flex:none;color:var(--dim);font-size:12px}
  .tk-shots a{display:block;text-decoration:none;color:var(--dim);font-size:12px}
  .tk-shots img{width:100%;max-height:320px;object-fit:contain;object-position:left top;background:var(--sunk);border-radius:12px;border:1px solid var(--line);display:block;margin-bottom:4px}
  .tkd-el{margin:0 0 8px}
  .tkd-sel,.tk-sel code{background:var(--sunk);padding:3px 8px;border-radius:6px;font-size:12.5px;overflow-wrap:anywhere}
  .tkd-sel{display:inline-block}
  .tk-sel{display:flex;gap:10px;align-items:center;margin:5px 0;font-size:12.5px}
  .tkd-feed{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:16px;position:relative}
  .tkd-feed li{display:flex;gap:12px;align-items:flex-start;font-size:14px}
  .tkd-feed .dot{flex:none;width:9px;height:9px;border-radius:50%;background:var(--dim);margin-top:7px;opacity:.6}
  .tkd-feed .dot.agent{background:var(--accent);opacity:1}
  .tkd-feed .at{color:var(--dim);font-size:12.5px;margin-left:6px}
  .tkd-feed .say{white-space:pre-wrap;margin-top:6px;padding:10px 13px;background:var(--sunk);border-radius:10px;font-size:14px}
  .tkd-more{margin-top:28px;border-top:1px solid var(--line);padding-top:16px}
  .tkd-more summary{cursor:pointer;color:var(--dim);font-size:13.5px;font-weight:600}
  .tkd-more pre{background:var(--sunk);border-radius:10px;padding:12px;overflow:auto;max-height:240px;font-size:12px;margin:0}
  .tkd-errs{margin:0;padding:0;list-style:none;display:flex;flex-direction:column;gap:6px;font-size:12.5px}
  .tkd-kv{display:grid;grid-template-columns:max-content 1fr;gap:5px 16px;margin:0;font-size:12.5px}
  .tkd-kv dt{color:var(--dim)} .tkd-kv dd{margin:0;overflow-wrap:anywhere}
  .tk-p{color:var(--faint);font-size:12px;margin-left:6px}
  .tk-err{color:var(--bad)} .p-high,.p-urgent{color:var(--warn);font-weight:700;font-size:12px}
  body[data-reporter] #nav button:not(#tab-tickets),body[data-reporter] #tab-projects{display:none}
  .wl-bar .grow{flex:1}
  #wf-filter{font:inherit;font-size:13px;padding:7px 12px;border-radius:9px;width:210px;
    border:1px solid var(--line);background:var(--sunk);color:var(--ink)}
  #wf-filter:focus{outline:2px solid var(--accent);outline-offset:-1px}
  .menu-wrap{position:relative}
  .menu{position:absolute;right:0;top:calc(100% + 6px);z-index:30;min-width:236px;padding:6px;
    background:var(--panel);border:1px solid var(--line);border-radius:var(--r);
    box-shadow:0 12px 32px rgb(0 0 0/32%)}
  .menu[hidden]{display:none}
  .menu button,.menu label{all:unset;box-sizing:border-box;display:flex;width:100%;
    align-items:center;gap:9px;padding:8px 10px;border-radius:7px;font-size:13px;
    color:var(--ink);cursor:pointer;line-height:1.35}
  .menu button:hover,.menu label:hover{background:var(--sunk)}
  .menu button:focus-visible{outline:2px solid var(--accent);outline-offset:-2px}
  .menu .danger{color:var(--bad)}
  .menu .sub{padding-left:35px;margin-top:-4px;font-size:12px;color:var(--faint)}
  .menu hr{border:0;border-top:1px solid var(--line-2);margin:6px 4px}
  .wl-group + .wl-group{margin-top:30px}
  .wl-head{display:flex;align-items:baseline;gap:8px;margin:0 2px 12px;font-size:13px;
    font-weight:600;color:var(--dim)}
  .wl-head span{font-weight:400;color:var(--faint);font-variant-numeric:tabular-nums}
  .wl{display:grid;grid-template-columns:minmax(0,1fr);gap:16px}
  @media (min-width:1180px){ .wl{grid-template-columns:repeat(2,minmax(0,1fr))} }

  /* A card is a monogram tile that carries the state, a name, what it is for
     in at most two lines, and a footer of facts. The tile's tint is the only
     colour on a healthy card; an exception adds a pill and nothing else. */
  .wl-row{position:relative;display:flex;flex-direction:column;gap:14px;padding:20px 20px 16px;
    background:var(--panel);border:1px solid var(--line);border-radius:16px;cursor:pointer;
    transition:border-color .15s,transform .15s var(--ease),box-shadow .15s}
  .wl-row:hover{border-color:var(--faint);transform:translateY(-2px);
    box-shadow:0 10px 26px rgb(0 0 0/16%)}
  .wl-row:focus-visible{outline:2px solid var(--accent);outline-offset:2px;border-radius:16px}
  @media (prefers-reduced-motion:reduce){ .wl-row,.wl-row:hover{transition:none;transform:none} }
  .wl-top{display:flex;align-items:center;gap:14px}
  .mono-tile{flex:none;width:44px;height:44px;border-radius:13px;display:grid;place-items:center;
    font-family:var(--serif);font-size:22px;font-weight:600;background:var(--sunk);color:var(--dim)}
  .mono-tile.ok{background:var(--ok-soft);color:var(--ok)}
  .mono-tile.degraded{background:var(--warn-soft);color:var(--warn)}
  .mono-tile.fragile{background:var(--bad-soft);color:var(--bad)}
  .mono-tile.pending{background:var(--accent-soft);color:var(--accent)}
  .mono-tile.lg{width:56px;height:56px;border-radius:16px;font-size:28px}
  .wl-main{min-width:0;flex:1}
  .wl-name{display:block;font-size:16px;font-weight:600;letter-spacing:-.005em;overflow:hidden;
    text-overflow:ellipsis;white-space:nowrap}
  .wl-site{display:block;margin-top:1px;font-size:12px;color:var(--faint);overflow:hidden;
    text-overflow:ellipsis;white-space:nowrap}
  .wl-row.off .wl-name{color:var(--dim);font-weight:500}
  .wl-row.off .mono-tile{opacity:.7}
  .pill{flex:none;font-size:11.5px;font-weight:600;padding:3px 10px;border-radius:99px;
    background:var(--sunk);color:var(--dim)}
  .pill.go{background:var(--accent-soft);color:var(--accent)}
  .pill.warn{background:var(--warn-soft);color:var(--warn)}
  .pill.bad{background:var(--bad-soft);color:var(--bad)}
  .wl-desc{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;
    min-height:2.9em;margin:0;font-size:13px;line-height:1.45;color:var(--dim)}
  /* An absent description reads as absent. A generated sentence in the same
     voice as a written one is how a library ends up looking documented. */
  .wl-desc.none{color:var(--faint);font-style:italic}
  .wl-foot{display:flex;align-items:center;gap:8px;margin-top:auto;padding-top:13px;
    border-top:1px solid var(--line-2);font-size:12px;color:var(--faint)}
  .wl-foot .chip{padding:2px 8px;border-radius:6px;background:var(--sunk);color:var(--dim);
    white-space:nowrap}
  .wl-foot .when{margin-left:auto;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .wl-dot{width:9px;height:9px;border-radius:50%;background:var(--faint);flex:none;display:inline-block}
  .wl-dot.ok{background:var(--ok)} .wl-dot.degraded{background:var(--warn)}
  .wl-dot.fragile{background:var(--bad)}
  /* Hollow for the two states where it is not running at all, so they differ
     from "healthy" in shape as well as colour. */
  .wl-dot.pending{background:transparent;box-shadow:inset 0 0 0 2px var(--accent)}
  .wl-dot.off{background:transparent;box-shadow:inset 0 0 0 2px var(--faint)}

  /* ------------------------------------------------- one workflow ----- */
  /*
   * Read top to bottom: what it is, whether it holds up, the few facts that
   * decide whether to call it, then the script. The script is the one place
   * colour carries weight, and only on a step that is not fine: a step that
   * matches on what it was recorded with has nothing to say.
   */
  .wd{max-width:1180px}
  /* The facts panel sits beside the hero and runs down the page with it, so
     the title, the actions and what the workflow is for are one block. Narrow
     screens put it under the hero, before the script. */
  .wd-grid{display:grid;grid-template-columns:minmax(0,1fr);gap:26px;
    grid-template-areas:"hero" "aside" "body"}
  .wd-hero{grid-area:hero;min-width:0}
  .wd-body{grid-area:body;min-width:0}
  .wd-aside{grid-area:aside}
  @media (min-width:1040px){
    .wd-grid{grid-template-columns:minmax(0,1fr) 300px;column-gap:36px;row-gap:0;
      grid-template-areas:"hero aside" "body aside"}
    .wd-aside{align-self:start;position:sticky;top:84px}
  }
  .wd-aside{display:flex;flex-direction:column;gap:18px;padding:22px;background:var(--panel);
    border:1px solid var(--line);border-radius:16px}
  .back{all:unset;cursor:pointer;color:var(--faint);font-size:12.5px;margin-bottom:18px;
    display:inline-flex;align-items:center;gap:6px}
  .back:hover{color:var(--ink)}
  .back:focus-visible{outline:2px solid var(--accent);outline-offset:3px;border-radius:4px}
  .wd-title{display:flex;align-items:center;gap:16px;flex:1 1 0;min-width:0}
  .wd-top{display:flex;align-items:center;justify-content:space-between;gap:14px 20px}
  .wd-actions{flex:none}
  @media (max-width:640px){ .wd-top{flex-wrap:wrap} .wd-title{flex-basis:100%} }
  .wd-name{min-width:0;margin:0;font-family:var(--serif);font-size:31px;
    font-weight:600;line-height:1.15;letter-spacing:-.012em;overflow-wrap:anywhere}
  .wd-actions{display:flex;align-items:center;gap:8px}
  .btn.lg{display:inline-flex;align-items:center;gap:8px;height:38px;box-sizing:border-box;
    padding:0 16px;font-size:13px}
  .btn svg{width:16px;height:16px;flex:none;stroke:currentColor;fill:none;stroke-width:1.8;
    stroke-linecap:round;stroke-linejoin:round}
  .btn.lg.icon{position:relative;justify-content:center;width:38px;padding:0}
  .btn.lg.icon svg{width:17px;height:17px}
  .btn.icon.danger{border-color:var(--line)}
  .btn.icon.danger:hover{border-color:var(--bad)}
  /* A name for an icon, on hover and on keyboard focus. */
  .btn[data-tip]::after{content:attr(data-tip);position:absolute;top:calc(100% + 8px);left:50%;
    transform:translateX(-50%);padding:4px 9px;border-radius:7px;background:var(--ink);color:var(--page);
    font-size:11.5px;font-weight:500;white-space:nowrap;pointer-events:none;opacity:0;
    transition:opacity .12s;z-index:20}
  .btn[data-tip]:hover::after,.btn[data-tip]:focus-visible::after{opacity:1}
  .wd-state{display:flex;align-items:baseline;gap:9px;margin:5px 0 0;font-size:13.5px;color:var(--dim)}
  .wd-state .wl-dot{transform:translateY(-1px)}
  .wd-state b{color:var(--ink);font-weight:600;margin-right:7px}
  .wd-runs{display:flex;gap:8px;align-items:center;margin:7px 0 0;font-size:12.5px;color:var(--faint)}
  .wd-lede{margin:0;max-width:68ch;font-size:15.5px;line-height:1.7}
  .wd-lede.none{color:var(--faint)}
  .linkbtn{all:unset;cursor:pointer;color:var(--faint);font-size:12.5px;
    text-decoration:underline;text-underline-offset:3px}
  .linkbtn:hover{color:var(--ink)}
  .linkbtn:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
  .wd-facts{display:flex;flex-direction:column;gap:18px;margin:0}
  .wd-facts dt{margin:0 0 5px;font-size:12px;color:var(--faint)}
  .wd-facts > div + div{padding-top:18px;border-top:1px solid var(--line-2)}
  .wd-facts dd{margin:0;font-size:13.5px;overflow-wrap:anywhere}
  .wd-facts code{font-family:var(--mono);font-size:12.5px;padding:2px 6px;border-radius:6px;background:var(--sunk)}
  .delay{display:flex;align-items:center;gap:8px}
  .delay input{width:62px;font:inherit;font-size:13px;padding:5px 8px;border-radius:8px;
    border:1px solid var(--line);background:var(--sunk);color:var(--ink)}
  .delay input:focus{outline:2px solid var(--accent);outline-offset:-1px}
  .wd-steps-head{display:flex;align-items:baseline;gap:8px;margin:30px 0 12px;font-size:15px;font-weight:600}
  .steps-card{padding:14px 22px 14px 20px;background:var(--panel);border:1px solid var(--line);border-radius:16px}
  .wd-steps-head span{font-weight:400;font-size:13px;color:var(--faint)}

  .steps{list-style:none;margin:0;padding:0;position:relative}
  .steps::before{content:"";position:absolute;left:14px;top:26px;bottom:26px;width:2px;
    background:var(--line-2);border-radius:2px}
  .steps li{position:relative;padding:9px 0 9px 48px}
  .st-node{position:absolute;left:0;top:7px;width:30px;height:30px;border-radius:50%;
    display:grid;place-items:center;background:var(--sunk);color:var(--dim);
    box-shadow:0 0 0 3px var(--panel)}
  .st-node svg{width:15px;height:15px;stroke:currentColor;fill:none;stroke-width:1.8;
    stroke-linecap:round;stroke-linejoin:round}
  .steps li.warn .st-node{background:var(--warn-soft);color:var(--warn)}
  .steps li.bad .st-node{background:var(--bad-soft);color:var(--bad)}
  .st-line{display:flex;flex-wrap:wrap;align-items:baseline;gap:2px 8px;min-height:30px;padding-top:4px}
  .st-verb{flex:none;font-size:13.5px;font-weight:600}
  .st-target{flex:1 1 12ch;min-width:0;font-size:13.5px;color:var(--dim);overflow-wrap:anywhere}
  .st-target i{font-style:normal;color:var(--faint)}
  .st-note{margin:3px 0 0;font-size:12px;color:var(--dim);line-height:1.5;max-width:64ch}
  /* Quiet until wanted: it is the one control on this page that cannot be
     undone, and it sits beside steps that are perfectly fine. Always there for
     keyboard focus and for a screen that cannot hover. */
  .btn.step-drop{margin-left:auto;opacity:0;transition:opacity .15s;flex:none;padding:2px 8px;
    font-size:12px;font-weight:500;border-color:transparent;background:transparent}
  .steps li:hover .btn.step-drop,.steps li:focus-within .btn.step-drop,.btn.step-drop:focus-visible{opacity:1}
  @media (hover:none){ .btn.step-drop{opacity:1} }
  .step-val{margin:7px 0 0;padding:8px 11px;border-radius:8px;background:var(--sunk);
    font-family:var(--mono);font-size:12px;line-height:1.55;color:var(--ink);
    white-space:pre-wrap;overflow-wrap:anywhere;max-height:8em;overflow:auto}
  .step-val.dyn{font-family:var(--sans);font-size:12.5px;color:var(--dim)}
  .step-val.dyn code{font-family:var(--mono);font-size:12px;color:var(--warn)}
  .step-val.none{color:var(--faint);font-family:var(--sans);font-style:italic}
  .step-sample{margin:5px 0 0;font-size:12px;color:var(--faint)}
  .st-edit-link{margin-top:6px;display:inline-block}
  .step-edit{margin-top:10px;display:flex;flex-direction:column;gap:10px}
  .step-edit .field label{text-transform:none;letter-spacing:0;font-size:12.5px;font-weight:500;
    color:var(--dim);margin-bottom:5px}
  .seg{display:flex;border:1px solid var(--line);border-radius:9px;overflow:hidden;align-self:flex-start}
  .seg button{all:unset;cursor:pointer;padding:6px 13px;font-size:12px;color:var(--dim)}
  .seg button:hover{background:var(--sunk)}
  .seg button:focus-visible{outline:2px solid var(--accent);outline-offset:-2px}
  .seg button[aria-pressed="true"]{background:var(--ink);color:var(--page);font-weight:600}

  /* ---------------------------------------------------------- bits ---- */
  .btn{all:unset;cursor:pointer;font-size:12px;font-weight:550;padding:6px 13px;border-radius:9px;
    border:1px solid var(--line);color:var(--dim);background:var(--panel)}
  .btn:hover{color:var(--ink);border-color:var(--faint)}
  .btn.primary{background:var(--accent);color:#fff;border-color:var(--accent)}
  .btn.primary:hover{filter:brightness(1.2)}
  .btn:disabled{opacity:.45;cursor:default}
  .btn.danger{color:var(--bad);border-color:transparent}
  .btn.danger:hover{border-color:var(--bad);background:var(--bad-soft)}
  .row{display:flex;align-items:center;gap:12px;padding:11px 0;border-bottom:1px solid var(--line-2);
    font-size:13px}
  .row:last-child{border-bottom:0}
  .row .k{font-family:var(--mono);font-size:12.5px;overflow:hidden;text-overflow:ellipsis;
    white-space:nowrap;flex:1 1 auto;min-width:7ch}
  .row .when{margin-left:auto;color:var(--faint);font-size:12px;font-variant-numeric:tabular-nums;
    white-space:nowrap;flex:none}
  .dot{width:8px;height:8px;border-radius:50%;flex:none;background:var(--faint)}
  .dot.ok{background:var(--ok)} .dot.warn{background:var(--warn)} .dot.bad{background:var(--bad)}
  .dot.go{background:var(--ink)}
  .bar{height:4px;background:var(--line);border-radius:3px;overflow:hidden;margin-top:10px}
  .bar i{display:block;height:100%;background:var(--accent)}
  .empty{border:1px dashed var(--line);border-radius:var(--r);padding:26px;color:var(--faint);
    font-size:13px;text-align:center;line-height:1.65;background:var(--panel)}
  .empty b{display:block;color:var(--dim);font-size:13.5px;margin-bottom:5px}
  .field label{display:block;font-size:10.5px;font-weight:700;letter-spacing:.11em;
    text-transform:uppercase;color:var(--faint);margin-bottom:6px}
  .field textarea,.field input{width:100%;font:inherit;font-size:13px;padding:10px 12px;
    border-radius:10px;border:1px solid var(--line);background:var(--sunk);
    color:var(--ink);line-height:1.55}
  .field textarea{min-height:88px;resize:vertical}
  .field textarea:focus,.field input:focus{outline:2px solid var(--accent);outline-offset:-1px}
  .newproj{display:flex;gap:8px;flex-wrap:wrap}
  .newproj input{flex:1;min-width:180px;font:inherit;font-size:13px;padding:8px 12px;
    border-radius:9px;border:1px solid var(--line);background:var(--sunk);color:var(--ink)}
  .hint{font-size:12px;color:var(--faint);margin:10px 0 0;line-height:1.55}
  .wl-foot .btn.sm{margin-left:auto;height:28px;padding:0 12px;font-size:12px}
  .wd-facts.rows > div{display:flex;justify-content:space-between;align-items:baseline;gap:14px}
  .wd-facts.rows dt{margin:0}
  .wd-facts.rows dd{margin:0;font-variant-numeric:tabular-nums;text-align:right}
  .wd-facts.rows > div + div{padding-top:13px}
  .wd-facts.rows{gap:13px}
  .btn.lg.icon:disabled{opacity:.4;cursor:not-allowed}
  /* The export card: what to take, one line each. A row with nothing behind it is
     present but cannot be chosen, so the list is the same for every project. */
  .xp{max-width:560px;padding:6px 20px 20px;background:var(--panel);border:1px solid var(--line);border-radius:16px}
  .xp-row{display:grid;grid-template-columns:20px 1fr auto;column-gap:12px;align-items:baseline;
    padding:15px 0;border-bottom:1px solid var(--line-2);cursor:pointer;font-size:14px}
  .xp-row input{margin:0;accent-color:var(--accent);width:16px;height:16px;transform:translateY(3px)}
  .xp-row .xp-n{font-size:12.5px;color:var(--faint);font-variant-numeric:tabular-nums}
  .xp-row.off{cursor:default;color:var(--faint)}
  .xp-row.sub{grid-template-columns:20px 1fr;padding:11px 0 11px 32px;font-size:13px;color:var(--dim)}
  .xp-warn{grid-column:2/-1;margin:3px 0 0;font-size:12px;color:var(--faint)}
  .xp-foot{display:flex;align-items:center;gap:14px;padding-top:20px}
  .xp-foot .btn.lg svg{width:16px;height:16px}
  #imp{width:min(460px,100%);max-width:min(460px,94vw);padding:0;background:transparent}
  #imp::backdrop{background:rgb(0 0 0/56%)}
  .imp-file{display:flex;justify-content:space-between;gap:12px;font-size:12.5px;color:var(--dim)}
  .imp-file span:last-child{color:var(--faint);font-variant-numeric:tabular-nums}
  .imp-list{display:flex;flex-direction:column;margin:2px 0}
  .imp-list .xp-row{padding:12px 0}
  .imp-list .xp-row:last-child{border-bottom:0}
  .imp-note{margin:0;font-size:12px;color:var(--faint)}

  /* --------------------------------------------------------- assets --- */
  .grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(146px,1fr));gap:13px}
  .tile{position:relative}
  .asset{all:unset;cursor:zoom-in;border-radius:var(--r-sm);overflow:hidden;background:var(--panel);
    border:1px solid var(--line);display:flex;flex-direction:column;width:100%;box-sizing:border-box}
  .asset:hover{border-color:var(--accent)}
  .asset .thumb{aspect-ratio:4/3;background:var(--sunk);display:block;width:100%;object-fit:cover}
  /*
   * What a thing is, for everything that is not a picture. A grid of identical
   * blank squares is the same as no grid: audio, a PDF and a text file have to
   * be told apart before they can be chosen between, and none of them has a
   * thumbnail to do it with.
   */
  .thumb.glyph{display:grid;place-items:center;gap:6px;color:var(--faint);aspect-ratio:4/3}
  .thumb.glyph svg{width:30px;height:30px;stroke:currentColor;fill:none;stroke-width:1.5;
    stroke-linecap:round;stroke-linejoin:round}
  .thumb.glyph span{font-family:var(--mono);font-size:10px;letter-spacing:.06em;text-transform:uppercase}
  .tile .pick{position:absolute;top:8px;left:8px;z-index:2;width:20px;height:20px;cursor:pointer;
    accent-color:var(--accent);margin:0}
  .tile.on .asset{border-color:var(--accent);box-shadow:0 0 0 2px var(--accent-soft)}

  /* Filters and grouping. A button says what it narrows by and how much. */
  .ab{display:flex;align-items:center;flex-wrap:wrap;gap:8px;margin:0 0 16px}
  .ab .grow{flex:1}
  .fbtn{all:unset;box-sizing:border-box;cursor:pointer;display:inline-flex;align-items:center;gap:7px;
    height:34px;padding:0 13px;border-radius:10px;border:1px solid var(--line);background:var(--panel);
    color:var(--dim);font-size:13px;font-weight:550}
  .fbtn::after{content:"";width:6px;height:6px;border-right:1.6px solid currentColor;
    border-bottom:1.6px solid currentColor;transform:translateY(-2px) rotate(45deg);opacity:.6}
  .fbtn:hover{color:var(--ink);border-color:var(--faint)}
  .fbtn.on{color:var(--accent);border-color:var(--accent);background:var(--accent-soft)}
  .fbtn:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
  .af-count{font-size:12.5px;color:var(--faint);font-variant-numeric:tabular-nums}
  .fmenu{left:0;right:auto;min-width:220px;max-height:340px;overflow:auto}
  .fmenu.right{left:auto;right:0}
  .fmenu .opt{all:unset;box-sizing:border-box;display:flex;align-items:center;gap:10px;width:100%;
    padding:8px 10px;border-radius:7px;font-size:13px;color:var(--ink);cursor:pointer}
  .fmenu .opt:hover{background:var(--sunk)}
  .fmenu .opt:focus-visible{outline:2px solid var(--accent);outline-offset:-2px}
  .fmenu .opt .n{margin-left:auto;font-size:12px;color:var(--faint);font-variant-numeric:tabular-nums}
  .fmenu .ck,.fmenu .rd{flex:none;width:16px;height:16px;border:1.5px solid var(--line);
    display:grid;place-items:center}
  .fmenu .ck{border-radius:5px} .fmenu .rd{border-radius:50%}
  .fmenu .on .ck,.fmenu .on .rd{border-color:var(--accent);background:var(--accent)}
  .fmenu .on .ck::after{content:"";width:8px;height:4px;border-left:2px solid #fff;
    border-bottom:2px solid #fff;transform:translateY(-1px) rotate(-45deg)}
  .fmenu .on .rd::after{content:"";width:6px;height:6px;border-radius:50%;background:#fff}
  .fmenu .frow{display:flex;align-items:center}
  .fmenu .frow .opt{flex:1;min-width:0}
  .fmenu .frow .x{all:unset;cursor:pointer;flex:none;width:24px;height:24px;border-radius:6px;
    display:grid;place-items:center;color:var(--faint);opacity:0;font-size:15px;line-height:1}
  .fmenu .frow:hover .x,.fmenu .frow .x:focus-visible{opacity:1}
  .fmenu .frow .x:hover{color:var(--bad);background:var(--bad-soft)}
  .fmenu .none{padding:8px 10px;font-size:13px;color:var(--faint)}
  .fmenu hr{border:0;border-top:1px solid var(--line-2);margin:6px 4px}
  .ag + .ag{margin-top:28px}
  .ag-head{display:flex;align-items:baseline;gap:8px;margin:0 2px 12px;font-size:13px;
    font-weight:600;color:var(--dim)}
  .ag-head span{font-weight:400;color:var(--faint);font-variant-numeric:tabular-nums}
  .tg{display:inline-flex;align-items:center;gap:4px;height:24px;padding:0 9px;border-radius:99px;
    background:var(--sunk);color:var(--dim);font-size:12px;white-space:nowrap;max-width:100%}
  .tg button{all:unset;cursor:pointer;margin-right:-4px;width:16px;height:16px;border-radius:50%;
    display:grid;place-items:center;font-size:13px;line-height:1;color:var(--faint)}
  .tg button:hover{background:var(--bad-soft);color:var(--bad)}
  .asset .cap .tgs{display:flex;gap:4px;flex-wrap:wrap;margin-top:4px;font-family:var(--sans)}
  .asset .cap .tgs .tg{height:20px;padding:0 8px;font-size:11px;font-family:var(--sans)}
  .tagbox{display:flex;flex-wrap:wrap;align-items:center;gap:6px;padding:6px 8px;min-height:38px;
    border:1px solid var(--line);border-radius:9px;background:var(--sunk)}
  .tagbox:focus-within{outline:2px solid var(--accent);outline-offset:-1px}
  #v-tags{display:contents}
  .tag-in{all:unset;box-sizing:border-box;flex:1;min-width:90px;font-size:13px;color:var(--ink);padding:3px 2px}
  .tag-in::placeholder{color:var(--faint)}
  .tagbox .tag-in{border:0;background:transparent;box-shadow:none;outline:none;border-radius:0}
  .tag-sug{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}
  .tag-sug:empty{display:none}
  .tag-sug button{all:unset;cursor:pointer;height:24px;padding:0 10px;border-radius:99px;box-sizing:border-box;
    border:1px dashed var(--line);font-size:12px;color:var(--dim);display:inline-flex;align-items:center}
  .tag-sug button:hover,.tag-sug button.sel{border-color:var(--accent);color:var(--accent)}
  .tagpop{left:0;right:auto;min-width:270px;padding:10px}
  .tagpop .tag-in{display:block;width:100%;padding:8px 10px;border:1px solid var(--line);
    border-radius:8px;background:var(--sunk)}
  .tagpop .tag-in:focus{outline:2px solid var(--accent);outline-offset:-1px}
  /* The bar that only exists while something is selected. */
  .bulk{display:flex;align-items:center;gap:10px;margin-bottom:13px;padding:10px 14px;
    border-radius:var(--r);background:var(--sunk);border:1px solid var(--line);font-size:13px}
  .bulk b{font-variant-numeric:tabular-nums}
  .bulk .spacer{margin-left:auto}
  .asset .cap{padding:9px 11px 11px;display:flex;flex-direction:column;gap:3px}
  .asset .cap b{font-size:12px;font-weight:550;line-height:1.4;color:var(--ink);
    display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
  .asset .cap b.none{color:var(--faint);font-style:italic;font-weight:400}
  .asset .cap span{font-size:10.5px;color:var(--faint);font-family:var(--mono)}
  .strip{display:flex;gap:9px;overflow-x:auto;padding-bottom:4px}
  .strip button{all:unset;cursor:zoom-in;flex:none;width:76px}
  .strip img{width:76px;height:57px;object-fit:cover;border-radius:9px;border:1px solid var(--line);
    display:block}
  .strip button:hover img,.strip button:hover video,.strip button:hover .gl{border-color:var(--faint)}
  .strip video,.strip .gl{display:block;width:76px;height:57px;object-fit:cover;border-radius:9px;
    border:1px solid var(--line);background:var(--sunk)}
  .strip .gl{display:grid;place-content:center;justify-items:center;gap:3px;color:var(--dim)}
  .strip .gl svg{width:20px;height:20px;stroke:currentColor;fill:none;stroke-width:1.5}
  .strip .gl span{font-family:var(--mono);font-size:9.5px;color:var(--faint);text-transform:uppercase}

  /* --------------------------------------------------------- viewer --- */
  dialog{border:0;padding:0;background:transparent;max-width:min(1080px,94vw);width:100%;
    max-height:92vh}
  dialog::backdrop{background:rgb(8 10 14/72%);backdrop-filter:blur(3px)}
  /*
   * minmax(0, …) and min-height:0 are both load-bearing, for the same reason.
   * A grid item defaults to min-height:auto, so it refuses to shrink below its
   * content — which means overflow:auto on the metadata column never engages
   * and the parent's max-height just clips it. On a short window that put the
   * bottom of the image below the bottom of the dialog and made the Save button
   * unreachable, with nothing to scroll.
   */
  .viewer{background:var(--panel);border-radius:var(--r);overflow:hidden;display:grid;
    grid-template-columns:minmax(0,1.5fr) minmax(0,1fr);grid-template-rows:minmax(0,1fr);
    max-height:88vh;min-height:min(360px,70vh)}
  .viewer .stage{background:var(--sunk);position:relative;padding:18px;min-height:0;
    overflow:hidden}
  /*
   * Absolutely positioned and letterboxed, rather than max-height:100%. A
   * percentage max-height resolves against the grid area, which is itself
   * auto-sized from the content — circular, so the browser drops it and a tall
   * image renders at full height inside a short box. object-fit:contain on a
   * definitely-sized element has no such circularity.
   */
  .viewer .stage img,.viewer .stage video,.viewer .stage iframe{position:absolute;inset:18px;
    width:calc(100% - 36px);height:calc(100% - 36px);object-fit:contain;border-radius:8px;border:0}
  /* Audio has no picture, so it gets the middle of the stage rather than being
     stretched across it, and a line saying what it is. */
  .viewer .stage .middle{position:absolute;inset:18px;display:flex;flex-direction:column;
    align-items:center;justify-content:center;gap:14px;color:var(--faint);text-align:center}
  .viewer .stage .middle audio{width:min(100%,420px)}
  .viewer .stage .middle svg{width:44px;height:44px;stroke:currentColor;fill:none;stroke-width:1.4;
    stroke-linecap:round;stroke-linejoin:round}
  .viewer .stage pre{position:absolute;inset:18px;margin:0;overflow:auto;padding:14px 16px;
    background:var(--panel);border:1px solid var(--line);border-radius:8px;font-family:var(--mono);
    font-size:12px;line-height:1.6;white-space:pre-wrap;word-break:break-word;color:var(--dim)}
  .viewer .meta{padding:20px;display:flex;flex-direction:column;gap:14px;min-height:0;overflow:auto}
  /* Stacked, the whole panel scrolls as one rather than two nested scrollers. */
  @media (max-width:760px){
    .viewer{grid-template-columns:1fr;grid-template-rows:auto auto;max-height:92vh;overflow:auto}
    .viewer .stage{min-height:180px;display:grid;place-items:center}
    .viewer .stage img,.viewer .stage video,.viewer .stage iframe{position:static;inset:auto;
      width:auto;height:auto;max-width:100%;max-height:46vh}
    .viewer .stage .middle,.viewer .stage pre{position:static;inset:auto;max-height:46vh}
    .viewer .meta{overflow:visible}
  }
  .viewer h3{margin:0;font-size:15px}
  .field p{margin:0;font-size:12.5px;color:var(--dim);line-height:1.6;white-space:pre-wrap;
    word-break:break-word}
  /*
   * A prompt can be four hundred words of style guide. Left to run, it makes the
   * metadata column the tallest thing in the dialog, the stage grows to match,
   * and a wide image ends up marooned in the middle of a very tall box — which
   * is what "the image is at the bottom" actually was. It gets its own scroller
   * so the panel stays a sensible height and the whole text is still there.
   */
  #v-prompt{max-height:8.5rem;overflow:auto;padding-right:6px}
  .field p.none{color:var(--faint);font-style:italic}
  .kv{display:grid;grid-template-columns:auto 1fr;gap:5px 14px;font-size:12px;font-family:var(--mono);
    color:var(--dim)}
  .kv b{color:var(--faint);font-weight:500}
  .viewer .foot{display:flex;gap:8px;align-items:center;margin-top:auto;padding:12px 0 0;
    position:sticky;bottom:-20px;background:var(--panel);flex-wrap:wrap}
  .viewer .foot .danger{margin-left:auto}
  .saved{font-size:12px;color:var(--ok);opacity:0;transition:opacity .2s}
  .saved.on{opacity:1}

  /* ----------------------------------------------------------- ask ---- */
  /*
   * The dashboard's own confirm. The browser's cannot be styled, blocks the
   * event loop that the live stream runs on, and reads as though the *page* is
   * asking at the moment the question is about what you just pressed.
   *
   * It is a real dialog, opened with showModal, and that is load-bearing rather
   * than tidy. The asset viewer is a modal dialog, so everything outside it is
   * inert and in a layer beneath it — a plain positioned div asking "delete
   * this?" rendered perfectly, sat under the viewer's backdrop, and swallowed
   * every click aimed at it. Only the top layer is above the top layer.
   */
  #ask{width:min(440px,100%);max-width:min(440px,94vw);padding:0;background:transparent}
  #ask::backdrop{background:rgb(0 0 0/56%)}
  .ask-card{width:100%;padding:22px;border-radius:14px;background:var(--panel);
    border:1px solid var(--line);box-shadow:0 24px 70px rgb(0 0 0/45%);
    display:flex;flex-direction:column;gap:12px}
  .who{font-size:12.5px;color:var(--dim);white-space:nowrap}
  .who.unconfirmed::after{content:'';width:7px;height:7px;border-radius:50%;background:var(--bad,#e5484d)}
  .ask-detail{margin:10px 0 0;padding:10px 12px;background:var(--sunk);border:1px solid var(--line);border-radius:8px;
    font-size:12.5px;white-space:pre-wrap;word-break:break-word;max-height:160px;overflow:auto}
  .ask-actions{display:flex;flex-wrap:wrap;gap:8px;margin-top:12px;align-items:center}
  .ask-input{flex:1 1 180px;min-width:0;padding:8px 10px;border-radius:8px;border:1px solid var(--line);
    background:var(--panel);color:inherit;font:inherit}
  .ask-err{color:var(--bad,#e5484d);font-size:12.5px;margin:8px 0 0}
  /* Sign-in and sign-up are pages, not a layer over the app: while one is up the
     app is not drawn at all, so nothing about a project shows to a person who is
     not in it, and there is nothing behind it to reach. */
  html:has(body.authing){scrollbar-gutter:auto}
  #auth{display:none;min-height:100vh;grid-template-columns:minmax(0,1fr) minmax(0,1.1fr)}
  body.authing #auth{display:grid}
  body.authing .app{display:none}
  .auth-side{display:flex;flex-direction:column;min-height:100vh;padding:28px clamp(20px,4vw,48px)}
  .auth-brand{display:inline-flex;align-items:center;gap:10px;align-self:flex-start;color:inherit;text-decoration:none}
  .auth-brand .glyph{width:32px;height:32px;border-radius:9px;background:var(--accent);color:#fff;display:grid;place-items:center;font-family:var(--serif);font-weight:700;font-size:16px}
  .auth-brand b{font-family:var(--serif);font-size:20px;letter-spacing:-.01em}
  .auth-card{width:min(380px,100%);margin:auto;padding:36px 0;display:flex;flex-direction:column;gap:18px;font-size:15px}
  .auth-card h1{margin:0;font-family:var(--sans);font-size:32px;line-height:1.12;font-weight:700;letter-spacing:-.025em;text-wrap:balance;overflow-wrap:anywhere}
  .auth-card p{margin:0;color:var(--dim);overflow-wrap:anywhere}
  .auth-card h1 + p{margin-top:-8px}
  .auth-card h1 + .btn,.auth-card h1 + .field{margin-top:8px}
  .auth-card a:not(.btn){color:var(--ink);font-weight:600;text-decoration:underline;text-decoration-color:var(--line);text-underline-offset:3px}
  .auth-card a:not(.btn):hover{text-decoration-color:currentColor}
  .auth-card .field{position:relative;display:flex;flex-direction:column;gap:7px;margin:0}
  .auth-card .field label{margin:0;font:600 14px/1.4 var(--sans);letter-spacing:0;text-transform:none;color:var(--ink)}
  .auth-card .field input{width:100%;height:48px;padding:0 14px;border-radius:10px;border:1px solid var(--line);background:var(--sunk);color:var(--ink);font:16px var(--sans)}
  .auth-card .field input:hover{border-color:var(--faint)}
  .auth-card .field input:focus{outline:none;border-color:var(--accent);box-shadow:0 0 0 3px var(--accent-soft)}
  /* A filled-in password must not turn the box the browser's blue. */
  .auth-card .field input:-webkit-autofill{-webkit-text-fill-color:var(--ink);box-shadow:inset 0 0 0 60px var(--sunk);caret-color:var(--ink)}
  .auth-card .field input:-webkit-autofill:focus{box-shadow:inset 0 0 0 60px var(--sunk),0 0 0 3px var(--accent-soft)}
  .auth-card .has-peek input{padding-right:70px}
  .peek{all:unset;position:absolute;right:4px;bottom:4px;height:40px;padding:0 12px;border-radius:8px;cursor:pointer;font-size:13px;font-weight:600;color:var(--dim)}
  .peek:hover{color:var(--ink)}
  .peek:focus-visible{outline:2px solid var(--accent)}
  /* After the box in the document, so Tab goes from the email to the password; beside its label to the eye. */
  .auth-card .field .beside{position:absolute;right:0;top:0;font-size:13.5px;line-height:20px;font-weight:500;color:var(--dim)}
  .auth-card .actions{display:flex;flex-direction:column;gap:10px;margin:2px 0 0}
  .auth-card .btn{display:flex;align-items:center;justify-content:center;gap:10px;box-sizing:border-box;width:100%;height:48px;padding:0 16px;border-radius:10px;border:1px solid var(--line);background:transparent;color:var(--ink);font:600 15px var(--sans);text-decoration:none;cursor:pointer}
  .auth-card .btn:hover{background:var(--sunk)}
  .auth-card .btn.primary{background:var(--ink);border-color:var(--ink);color:var(--page)}
  .auth-card .btn.primary:hover{opacity:.88}
  .auth-card .btn:disabled{opacity:.5;cursor:default}
  .g-btn svg{width:18px;height:18px;flex:none}
  .or{display:flex;align-items:center;gap:14px;color:var(--dim);font-size:13px}
  .or::before,.or::after{content:'';flex:1;height:1px;background:var(--line)}
  .gate-err{padding:11px 14px;border-radius:10px;background:var(--bad-soft);color:var(--ink)!important;font-size:14px}
  .gate-err::first-letter{text-transform:uppercase}
  .gate-err.good{background:var(--ok-soft)}
  .gate-err:empty{display:none}
  .gate-alt{font-size:14.5px}
  .set{border-top:1px solid var(--line)}
  .set>div{display:flex;align-items:center;gap:14px;min-height:64px;padding:10px 0;border-bottom:1px solid var(--line)}
  .set span{flex:1;min-width:0;overflow-wrap:anywhere;color:var(--dim);font-size:14px}
  .set b{display:block;color:var(--ink);font-size:15px}
  .auth-card .set .btn{width:auto;height:40px;flex:none;font-size:14px}
  .auth-art{position:sticky;top:0;height:100vh;display:grid;place-items:center;overflow:hidden;
    background:radial-gradient(circle at 82% 12%,#FF8A6B 0 24%,transparent 24.2%),radial-gradient(circle at 8% 104%,#D93A28 0 40%,transparent 40.2%),#F5523E}
  .auth-art>svg{width:min(88%,660px);height:auto;max-height:86vh}
  #auth[data-kind="account"],#auth[data-kind="down"]{grid-template-columns:minmax(0,1fr)}
  #auth[data-kind="account"] .auth-art,#auth[data-kind="down"] .auth-art{display:none}
  @media(max-width:900px){
    #auth{grid-template-columns:minmax(0,1fr)}
    .auth-art{display:none}
    .auth-side{padding:20px}
    .auth-card{margin:clamp(0px,9vh - 48px,64px) auto auto;padding:24px 0 8px}
    .auth-card h1{font-size:29px}
  }
  .ask-card .field{display:flex;flex-direction:column;gap:5px}
  .pp-email{flex:1 1 200px;min-width:0;padding:8px 10px;border-radius:8px;border:1px solid var(--line);background:var(--panel);color:inherit;font:inherit}
  .pp{display:flex;flex-direction:column;gap:2px;margin-top:6px}
  .pp-row{display:flex;align-items:center;gap:12px;padding:10px 0;border-top:1px solid var(--line,rgba(127,127,127,.2))}
  .pp-row:first-child{border-top:0}
  .pp-who{flex:1;min-width:0;display:flex;flex-direction:column}
  .pp-who span{font-size:12px;color:var(--dim);overflow:hidden;text-overflow:ellipsis}
  .pp-role{font:inherit;font-size:13px;padding:6px 8px;border-radius:8px;border:1px solid var(--line,rgba(127,127,127,.3));background:var(--panel);color:var(--ink)}
  .pp-new{display:flex;gap:8px;align-items:center;margin-top:14px;flex-wrap:wrap}
  .pp-link{margin-top:12px;padding:12px;border-radius:10px;border:1px dashed var(--line,rgba(127,127,127,.4));display:flex;flex-direction:column;gap:8px}
  .pp-link code{font-size:12px;word-break:break-all}
  .ask-card h3{margin:0;font-size:16px}
  .ask-card p{margin:0;font-size:12.5px;line-height:1.6;color:var(--dim)}
  .ask-card .actions{display:flex;gap:8px;align-items:center}
  .ask-card input{width:100%;font:inherit;font-size:13px;padding:9px 12px;border-radius:9px;
    border:1px solid var(--line);background:var(--sunk);color:var(--ink)}

  @media (prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}
</style>
</head>
<body class="${start.app ? '' : 'authing'}">
<div class="app">
  <aside class="side">
    <div class="brand">
      <span class="glyph">A</span>
      <b>Atelier</b>
    </div>

    <nav class="nav" id="nav" role="tablist" aria-label="Sections">
      <button role="tab" id="tab-overview" data-tab="overview" aria-controls="panel-overview">
        <svg viewBox="0 0 24 24"><rect x="3" y="3" width="7" height="9" rx="2"/><rect x="14" y="3" width="7" height="5" rx="2"/><rect x="14" y="12" width="7" height="9" rx="2"/><rect x="3" y="16" width="7" height="5" rx="2"/></svg>
        <span class="label-text">Overview</span>
      </button>
      <button role="tab" id="tab-workflows" data-tab="workflows" aria-controls="panel-workflows">
        <svg viewBox="0 0 24 24"><path d="M5 6h14M5 12h9M5 18h5"/><circle cx="19" cy="16" r="3"/></svg>
        <span class="label-text">Workflows</span><span class="badge" id="badge-workflows" hidden></span>
      </button>
      <button role="tab" id="tab-runs" data-tab="runs" aria-controls="panel-runs">
        <svg viewBox="0 0 24 24"><path d="M4 18V9M9.5 18V5M15 18v-6M20.5 18v-9"/></svg>
        <span class="label-text">Runs</span><span class="badge" id="badge-runs" hidden></span>
      </button>
      <button role="tab" id="tab-assets" data-tab="assets" aria-controls="panel-assets">
        <svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="8.5" cy="9.5" r="1.6"/><path d="m4 17 4.5-4.5 3.5 3.5 3-3L20 18"/></svg>
        <span class="label-text">Assets</span>
      </button>
      <button role="tab" id="tab-apps" data-tab="apps" aria-controls="panel-apps">
        <svg viewBox="0 0 24 24"><rect x="4" y="4" width="7" height="7" rx="1.8"/><rect x="13" y="4" width="7" height="7" rx="1.8"/><rect x="4" y="13" width="7" height="7" rx="1.8"/><path d="M16.5 13v7M13 16.5h7"/></svg>
        <span class="label-text">Apps</span><span class="badge" id="badge-apps" hidden></span>
      </button>
      <button role="tab" id="tab-tickets" data-tab="tickets" aria-controls="panel-tickets">
        <svg viewBox="0 0 24 24"><path d="M4 8a2 2 0 0 0 0 8v2a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-2a2 2 0 0 1 0-8V6a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1z"/><path d="M13 5v14" stroke-dasharray="2 3"/></svg>
        <span class="label-text">Tickets</span><span class="badge" id="badge-tickets" hidden></span>
      </button>
      <button role="tab" id="tab-warnings" data-tab="warnings" aria-controls="panel-warnings">
        <svg viewBox="0 0 24 24"><path d="M12 4 2.8 19.5a1 1 0 0 0 .9 1.5h16.6a1 1 0 0 0 .9-1.5z"/><path d="M12 10v4.5M12 17.6v.01"/></svg>
        <span class="label-text">Warnings</span><span class="badge" id="badge-warnings" hidden></span>
      </button>
      <button role="tab" id="tab-connect" data-tab="connect" aria-controls="panel-connect">
        <svg viewBox="0 0 24 24"><path d="M9 17H7a5 5 0 0 1 0-10h2M15 7h2a5 5 0 0 1 0 10h-2M8 12h8"/></svg>
        <span class="label-text">Connect</span>
      </button>
    </nav>

    <p class="side-version">v${version}</p>
  </aside>

  <div class="wrap">
    <header class="head">
      <button class="hbtn" id="drawer" type="button" aria-label="Show or hide the menu">
        <svg viewBox="0 0 24 24"><path d="M4 6h16M4 12h16M4 18h16"/></svg>
      </button>
      <div style="min-width:0">
        <h1 id="page-title">Overview</h1>
        <div class="sub" id="page-sub">A little of everything</div>
      </div>

      <div class="head-right">
        <a class="hlink who" id="who" href="/account" data-page hidden></a>
        <button class="hlink" id="signout" type="button" hidden><span>Sign out</span></button>
        <button class="hbtn bell" id="tab-notifications" data-tab="notifications" type="button" aria-label="Notifications">
          <svg viewBox="0 0 24 24"><path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 2h-15z"/><path d="M10 21h4"/></svg>
          <span class="badge" id="badge-notifications" hidden></span>
        </button>
        <button class="hbtn" id="theme" type="button" aria-label="Switch between light and dark">
          <svg class="moon" viewBox="0 0 24 24"><path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5z"/></svg>
          <svg class="sun" viewBox="0 0 24 24"><circle cx="12" cy="12" r="4.2"/><path d="M12 2v2.4M12 19.6V22M4.2 4.2l1.7 1.7M18.1 18.1l1.7 1.7M2 12h2.4M19.6 12H22M4.2 19.8l1.7-1.7M18.1 5.9l1.7-1.7"/></svg>
        </button>
        <button class="hlink" id="tab-projects" data-tab="projects" type="button">
          <svg viewBox="0 0 24 24"><path d="M3 7.5A2.5 2.5 0 0 1 5.5 5h3.2l1.8 2.2h8A2.5 2.5 0 0 1 21 9.7v7.8A2.5 2.5 0 0 1 18.5 20h-13A2.5 2.5 0 0 1 3 17.5z"/></svg>
          <span>Projects</span>
        </button>
        <div class="switcher">
          <button id="proj-btn" aria-haspopup="listbox" aria-expanded="false">
            <span class="proj-dot"></span>
            <span class="proj-name" id="proj-name">…</span>
            <span class="proj-caret">&#9662;</span>
          </button>
          <ul class="proj-menu" id="proj-menu" role="listbox" hidden></ul>
        </div>
      </div>
    </header>

    <main class="main">
      <div role="tabpanel" id="panel-overview" aria-labelledby="tab-overview">
        <section class="kpis" id="kpis"></section>

        <section class="split" style="grid-template-columns:1fr">
          <div class="card pad">
            <div class="sec-head">
              <h2>Runs</h2>
              <span class="chart-legend">
                <span><i style="background:var(--ok)"></i>succeeded</span>
                <span><i style="background:var(--bad)"></i>failed</span>
              </span>
            </div>
            <div id="chart-runs"></div>
          </div>
        </section>

        <section class="split" style="grid-template-columns:minmax(0,1fr) minmax(0,1.15fr)">
          <div style="min-width:0">
            <div class="sec-head"><h2>Workflows</h2>
              <button class="btn more" data-goto="workflows">See all</button></div>
            <div class="card pad" id="ov-workflows"></div>
          </div>
          <div>
            <div class="sec-head"><h2>Latest assets</h2>
              <button class="btn more" data-goto="assets">See all</button></div>
            <div class="card pad" id="ov-assets"></div>
          </div>
        </section>
      </div>

      <div role="tabpanel" id="panel-workflows" aria-labelledby="tab-workflows" hidden>
        <!-- Static on purpose: #workflows is redrawn on every state push, and a
             menu, a checkbox or a file picker rebuilt under the pointer loses the click. -->
        <div class="wl-bar" id="wf-tools">
          <input type="search" id="wf-filter" placeholder="Filter" aria-label="Filter workflows" hidden>
          <span class="grow"></span>
          <div class="menu-wrap">
            <button class="btn" id="wf-more" aria-haspopup="true" aria-expanded="false">Export or import</button>
            <div class="menu" id="wf-menu" hidden>
              <button id="wf-export">Export all</button>
              <label><input type="checkbox" id="wf-export-values">Include typed text</label>
              <div class="sub">Passwords and keys typed while recording go into the file.</div>
              <hr>
              <button id="wf-import">Import from file&hellip;</button>
            </div>
          </div>
          <input type="file" id="wf-import-file" accept=".json,application/json" hidden>
        </div>
        <div id="workflows"></div>
      </div>

      <!-- One workflow, in full. Reached from any name on the page, and from
           the extension popup, which links straight here. -->
      <div role="tabpanel" id="panel-workflow" hidden>
        <div id="workflow-one"></div>
      </div>

      <div role="tabpanel" id="panel-runs" aria-labelledby="tab-runs" hidden>
        <section class="card pad">
          <div class="sec-head"><h2>Last 14 days</h2></div>
          <div id="chart-runs-2"></div>
        </section>
        <section id="active-sec" hidden>
          <div class="sec-head"><h2>In flight</h2></div>
          <div id="active"></div>
        </section>
        <section>
          <div class="sec-head"><h2>By workflow</h2></div>
          <div class="card pad" id="recent"></div>
        </section>
      </div>

      <div role="tabpanel" id="panel-assets" aria-labelledby="tab-assets" hidden>
        <!-- Only on screen while something is selected. A toolbar that is always
             there, mostly disabled, is a toolbar people stop reading. -->
        <div class="ab" id="ab" hidden>
          <div class="menu-wrap"><button class="fbtn" data-fm="type" aria-haspopup="true" aria-expanded="false">Type</button>
            <div class="menu fmenu" id="fm-type" hidden></div></div>
          <div class="menu-wrap"><button class="fbtn" data-fm="workflow" aria-haspopup="true" aria-expanded="false">Workflow</button>
            <div class="menu fmenu" id="fm-workflow" hidden></div></div>
          <div class="menu-wrap"><button class="fbtn" data-fm="date" aria-haspopup="true" aria-expanded="false">Date</button>
            <div class="menu fmenu" id="fm-date" hidden></div></div>
          <div class="menu-wrap"><button class="fbtn" data-fm="tags" aria-haspopup="true" aria-expanded="false">Tags</button>
            <div class="menu fmenu" id="fm-tags" hidden></div></div>
          <button class="linkbtn" id="af-clear" hidden>Clear</button>
          <span class="grow"></span>
          <span class="af-count" id="af-count"></span>
          <div class="menu-wrap"><button class="fbtn" data-fm="group" aria-haspopup="true" aria-expanded="false">Group</button>
            <div class="menu fmenu right" id="fm-group" hidden></div></div>
        </div>
        <div class="bulk" id="bulk" hidden>
          <b id="bulk-count">0 selected</b>
          <span class="spacer"></span>
          <div class="menu-wrap"><button class="btn" id="bulk-tag" aria-haspopup="true">Tag</button>
            <div class="menu tagpop" id="bulk-tag-pop" hidden>
              <input class="tag-in" id="bulk-tag-in" placeholder="Add a tag" autocomplete="off" aria-label="Add a tag to the selection">
              <div class="tag-sug" id="bulk-tag-sug"></div>
            </div></div>
          <button class="btn" id="bulk-all">Select all</button>
          <button class="btn" id="bulk-none">Clear</button>
          <button class="btn danger" id="bulk-delete">Delete selected</button>
        </div>
        <div id="assets"></div>
        <div id="assets-empty"></div>
      </div>

      <div role="tabpanel" id="panel-warnings" aria-labelledby="tab-warnings" hidden>
        <!-- Parked jobs, a detached browser, and anything an agent is waiting on you for. -->
        <div id="attention"></div>
        <div class="empty" id="warnings-empty" hidden><b>Nothing needs you</b>Questions from your agent, paused runs and a missing browser show up here.</div>
      </div>

      <div role="tabpanel" id="panel-notifications" aria-labelledby="tab-notifications" hidden>
        <div class="nt-bar" id="nt-bar" hidden><button class="btn" id="nt-all" type="button">Mark all as read</button></div>
        <div id="notices"></div>
      </div>

      <div role="tabpanel" id="panel-apps" aria-labelledby="tab-apps" hidden>
        <div class="st-bar" id="st-bar">
          <input id="st-search" type="search" placeholder="Search apps" aria-label="Search apps" autocomplete="off">
          <span class="grow"></span>
          <button class="btn" id="st-upload" type="button">Upload APK</button>
          <input id="st-file" type="file" accept=".apk,application/vnd.android.package-archive" hidden>
        </div>
        <div id="store"></div>
      </div>

      <div role="tabpanel" id="panel-tickets" aria-labelledby="tab-tickets" hidden>
        <div class="tk-bar">
          <div class="tk-views" role="group" aria-label="Show"><button type="button" data-tkview="board">Board</button><button type="button" data-tkview="archive">Archive<span id="tk-archived"></span></button></div>
          <input id="tk-search" type="search" placeholder="Search tickets" aria-label="Search tickets" autocomplete="off">
          <select id="tk-kind" aria-label="Kind"></select>
          <select id="tk-host" aria-label="Site" hidden></select>
          <label class="tk-mine" id="tk-mine-wrap" hidden><input type="checkbox" id="tk-mine"> Mine</label>
          <span class="grow"></span>
          <span class="muted" id="tk-count"></span>
          <button class="btn" id="tk-add" type="button" hidden>Add column</button>
        </div>
        <div id="tk-board" class="tk-board"></div>
        <div id="tk-scrim" class="tk-scrim" hidden></div>
        <aside id="tk-detail" class="tk-detail tk-drawer" aria-label="Ticket" tabindex="-1" hidden></aside>
      </div>

      <div role="tabpanel" id="panel-projects" aria-labelledby="tab-projects" hidden>
        <div class="wl-bar" id="proj-tools">
          <span class="grow"></span>
          <button class="btn" id="proj-import">Import</button>
          <button class="btn primary" id="proj-new">New project</button>
          <input type="file" id="proj-file" accept=".zip,application/zip" hidden>
        </div>
        <div id="projects"></div>
      </div>

      <div role="tabpanel" id="panel-project" aria-labelledby="tab-projects" hidden>
        <div id="project-one"></div>
      </div>

      <div role="tabpanel" id="panel-connect" aria-labelledby="tab-connect" hidden>
        <div class="subtabs" role="tablist" aria-label="Connect">
          <button role="tab" id="ctab-agent" aria-selected="true" aria-controls="cpanel-agent" data-ctab="agent">Agent</button>
          <button role="tab" id="ctab-browser" aria-selected="false" aria-controls="cpanel-browser" data-ctab="browser" tabindex="-1">Browser</button>
        </div>

        <section class="card connect" id="cpanel-agent" role="tabpanel" aria-labelledby="ctab-agent">
          <p>Save as <code>.mcp.json</code> in your repo. It works on <b id="mcp-project">this project</b>.</p>
          <pre id="mcp-json">…</pre>
          <div class="connect-actions">
            <button class="btn" id="mcp-copy">Copy</button>
            <a class="btn" id="mcp-download" href="/mcp.json" download=".mcp.json">Download</a>
            <button class="btn danger" id="mcp-rotate">New token</button>
            <span id="mcp-said"></span>
          </div>
          <p class="connect-warn">The token is a password. Keep it out of git.</p>
          <p>This file carries <b>your own</b> token, so anything your agent asks you lands in this dashboard, addressed to you.</p>
          <p>To approve Claude Code's permission prompts from here too, merge this into <code>.claude/settings.json</code> (or <code>~/.claude/settings.json</code>). A prompt nobody answers within about 100 seconds falls back to the terminal as normal.</p>
          <div class="connect-actions">
            <a class="btn" id="hook-download" href="/claude-hook.json" download="claude-hook.json">Download the hook settings</a>
          </div>
        </section>

        <section class="card connect" id="cpanel-browser" role="tabpanel" aria-labelledby="ctab-browser" hidden>
          <div id="ext-card">
            <p id="ext-status"></p>
            <ol class="ext-steps">
              <li>
                <span>Download and unzip it</span>
                <div class="connect-actions">
                  <a class="btn primary" id="ext-download" href="/extension.zip" download>Download</a>
                  <span id="ext-version"></span>
                </div>
              </li>
              <li>
                <span>Open <code>chrome://extensions</code></span>
                <div class="connect-actions">
                  <button class="btn" id="ext-copy">Copy address</button>
                  <span id="ext-said"></span>
                </div>
              </li>
              <li>
                <span>Turn on <b>Developer mode</b>, choose <b>Load unpacked</b>, pick the <code>atelier-extension</code> folder</span>
              </li>
            </ol>
          </div>
        </section>
      </div>
    </main>
  </div>
</div>

<dialog id="viewer">
  <div class="viewer">
    <div class="stage" id="v-stage"></div>
    <div class="meta">
      <h3 id="v-title">Asset</h3>
      <div class="field">
        <label for="v-desc">Description</label>
        <textarea id="v-desc" placeholder="What does this actually show? One or two sentences."></textarea>
      </div>
      <div class="field">
        <label for="v-tag-in">Tags</label>
        <div class="tagbox"><span id="v-tags"></span>
          <input class="tag-in" id="v-tag-in" placeholder="Add a tag" autocomplete="off"></div>
        <div class="tag-sug" id="v-tag-sug"></div>
      </div>
      <div class="field">
        <label>Prompt</label>
        <p id="v-prompt"></p>
      </div>
      <div class="field">
        <label>Details</label>
        <div class="kv" id="v-kv"></div>
      </div>
      <div class="foot">
        <button class="btn primary" id="v-save">Save description</button>
        <button class="btn" id="v-open">Open original</button>
        <button class="btn" id="v-close">Close</button>
        <span class="saved" id="v-saved">Saved</span>
        <!-- Pushed to the far end and drawn as a danger, because it is the one
             control here that cannot be undone. -->
        <button class="btn danger" id="v-delete">Delete</button>
      </div>
    </div>
  </div>
</dialog>

<dialog id="ask"><div class="ask-card" id="ask-card"></div></dialog>
<dialog id="imp"><div class="ask-card" id="imp-card"></div></dialog>
<!-- Sign in, sign up, accept an invite, and the empty state of a person who belongs to no project. Full pages that take the place of the app (body.authing hides it), not a layer over it. -->
<main id="auth" data-kind="${start.kind}"><div class="auth-side"><a class="auth-brand" href="/" aria-label="Atelier"><span class="glyph">A</span><b>Atelier</b></a><form class="auth-card" id="gate-card" novalidate></form></div><div class="auth-art" aria-hidden="true"><svg viewBox="0 0 640 560" font-family="ui-sans-serif,system-ui,sans-serif">
<rect x="66" y="58" width="500" height="352" rx="18" fill="#C93423"/>
<rect x="50" y="42" width="500" height="352" rx="18" fill="#FFF7EC"/>
<path d="M50 60a18 18 0 0 1 18-18h464a18 18 0 0 1 18 18v28H50z" fill="#1B1512"/>
<circle cx="74" cy="65" r="5.5" fill="#F5523E"/><circle cx="93" cy="65" r="5.5" fill="#F2B45A"/><circle cx="112" cy="65" r="5.5" fill="#6BC992"/>
<rect x="138" y="54" width="250" height="22" rx="11" fill="#3A302A"/><rect x="152" y="62" width="112" height="6" rx="3" fill="#A6968A"/>
<clipPath id="aa"><rect x="78" y="116" width="270" height="192" rx="12"/></clipPath>
<g clip-path="url(#aa)"><rect x="78" y="116" width="270" height="192" fill="#FFD3A1"/><circle cx="270" cy="180" r="34" fill="#F5523E"/>
<path d="M60 262c50-62 94-58 134-18s88 28 170-22v100H60z" fill="#D98A5B"/><path d="M60 292c70-46 120-26 168-6s80 12 140-18v60H60z" fill="#8C4A35"/><path d="M194 244c-14 22-6 40-30 64h70c-14-20-12-44-40-64z" fill="#7A3D2C"/></g>
<rect x="376" y="122" width="132" height="14" rx="7" fill="#1B1512"/><rect x="376" y="150" width="146" height="8" rx="4" fill="#DCCFBE"/><rect x="376" y="168" width="118" height="8" rx="4" fill="#DCCFBE"/><rect x="376" y="186" width="134" height="8" rx="4" fill="#DCCFBE"/>
<rect x="376" y="226" width="146" height="46" rx="10" fill="#F5523E"/><rect x="416" y="245" width="66" height="8" rx="4" fill="#FFF7EC"/>
<rect x="367" y="217" width="164" height="64" rx="15" fill="none" stroke="#1B1512" stroke-width="3" stroke-dasharray="8 7"/>
<rect x="78" y="330" width="126" height="8" rx="4" fill="#DCCFBE"/><rect x="78" y="350" width="206" height="8" rx="4" fill="#EADFCF"/>
<path transform="translate(-14 2)" d="M492 256l10 58 15-17 22 27 13-11-22-27 21-8z" fill="#1B1512" stroke="#FFF7EC" stroke-width="4" stroke-linejoin="round"/>
<rect x="34" y="342" width="330" height="184" rx="18" fill="#C93423"/><rect x="20" y="328" width="330" height="184" rx="18" fill="#1B1512"/>
<path d="M54 366v108" stroke="#4A3D35" stroke-width="3"/>
<g fill="#6BC992"><circle cx="54" cy="366" r="13"/><circle cx="54" cy="420" r="13"/></g><circle cx="54" cy="474" r="13" fill="#F5523E"/>
<path d="M48 366l4.500 5 8-9.500M48 420l4.500 5 8-9.500" fill="none" stroke="#1B1512" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/><path d="M50.500 468l8 6-8 6z" fill="#FFF7EC"/>
<g fill="#FFF7EC" font-size="17" font-weight="600"><text x="84" y="372">Open the page</text><text x="84" y="426">Type the search</text><text x="84" y="480">Save the picture</text></g>
<g fill="#A6968A" font-size="14" text-anchor="end"><text x="328" y="371">0.8 s</text><text x="328" y="425">1.2 s</text></g>
<g transform="rotate(5 500 440)"><rect x="428" y="372" width="164" height="150" rx="12" fill="#C93423"/><rect x="418" y="362" width="164" height="150" rx="12" fill="#FFF7EC"/>
<svg x="428" y="372" width="144" height="100" viewBox="428 372 144 100"><rect x="428" y="372" width="144" height="100" fill="#FFD3A1"/><circle cx="532" cy="404" r="17" fill="#F5523E"/><path d="M420 446c28-32 50-30 72-9s46 14 90-11v60H420z" fill="#D98A5B"/><path d="M420 462c36-24 64-14 90-3s42 6 74-9v40H420z" fill="#8C4A35"/></svg>
<rect x="430" y="486" width="78" height="8" rx="4" fill="#1B1512"/></g></svg></div></main>

<script type="application/json" id="start">${JSON.stringify({ status: start.status, frame: start.frame, missing: start.missing === true }).replace(/</g, '\\u003c')}</script>
<script>
const $ = (id) => document.getElementById(id)
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]))
const plural = (n, one, many) => n + ' ' + (n === 1 ? one : (many || one + 's'))
const ago = (iso) => {
  if (!iso) return 'never'
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000)
  if (s < 60) return Math.round(s) + 's ago'
  if (s < 3600) return Math.round(s / 60) + 'm ago'
  if (s < 86400) return Math.round(s / 3600) + 'h ago'
  return Math.round(s / 86400) + 'd ago'
}
const kb = (n) => n > 1048576 ? (n / 1048576).toFixed(1) + 'MB' : Math.round(n / 1024) + 'kB'

/* --------------------------------------------------------------- ask --- */

/**
 * The page's own confirm and prompt.
 *
 * The browser's block the event loop the live stream runs on, cannot be
 * styled, and read as though the site is asking — at the exact moment the
 * question is about the button just pressed.
 */
function ask(opts) {
  const card = $('ask-card')
  card.innerHTML = '<h3>' + esc(opts.title) + '</h3>' +
    (opts.body ? '<p>' + esc(opts.body) + '</p>' : '') +
    (opts.field ? '<input id="ask-input" value="' + esc(opts.field.value || '') + '" ' +
      'placeholder="' + esc(opts.field.placeholder || '') + '">' : '') +
    '<div class="actions"><button class="btn ' + (opts.danger ? 'danger' : 'primary') + '" id="ask-go">' +
    esc(opts.confirm) + '</button>' +
    (opts.quiet ? '' : '<button class="btn" id="ask-stop">Cancel</button>') + '</div>'
  $('ask').showModal()
  const input = $('ask-input')
  if (input) { input.focus(); input.select() }
  const go = () => { $('ask').close(); opts.onConfirm && opts.onConfirm(input ? input.value : undefined) }
  $('ask-go').onclick = go
  if (input) input.onkeydown = (e) => { if (e.key === 'Enter') go() }
  if ($('ask-stop')) $('ask-stop').onclick = () => $('ask').close()
}
const tell = (title, body) => ask({ title, body, confirm: 'OK', quiet: true })

/* -------------------------------------------------------------- tabs --- */

const TABS = ['overview', 'workflows', 'runs', 'assets', 'apps', 'tickets', 'warnings', 'notifications', 'projects', 'connect', 'workflow', 'project']
const TITLES = {
  overview: ['Overview', 'A little of everything, so the first screen answers the question'],
  workflows: ['Workflows', 'What this project can do, and whether it still can'],
  runs: ['Runs', 'What has run, and how it went'],
  assets: ['Assets', 'What the workflows produced'],
  apps: ['Apps', 'Builds you can put on your phone'],
  tickets: ['Tickets', 'What people found on the sites you test, for the agents to work'],
  warnings: ['Warnings', 'What is waiting on you, and what is stuck'],
  notifications: ['Notifications', 'What agents have told you about tickets you filed'],
  projects: ['Projects', 'Each keeps its own workflows, runs and assets'],
  project: ['Projects', 'What it holds, and how to take it with you'],
  connect: ['Connect', 'A browser to run in, and an agent to call it'],
  workflow: ['Workflows', 'Every step, in the order replay runs them'],
}

/* Held outside render(), which runs on every state frame and every 25s
   regardless. Deriving the visible tab from the data would snap the page back
   under the reader mid-sentence. */
let currentTab = 'overview'
/* Which sign-in or account page is up instead of the app, if one is. */
let gateKind = null
/* Which workflow the workflow tab is showing, by name — in the URL, so the
   extension popup can link straight to one. */
let openWorkflow = null
/* Likewise the project page, by owner and name. */
let openProject = null
/* The app whose page is open on the Apps tab, by package name, also in the URL. */
let openApp = null
/* The ticket the Tickets tab is showing, by its T-number, also in the URL. */
let openTicket = null
// Came to answer it: the last thing said and the box to answer in are what to show.
let toAnswer = false
/* Whether that tab is on the archive rather than the board. A ticket opened from either closes back to it. */
let inArchive = false
let latest = null

/* What the browser tab says: how many questions wait, the thing on screen, its project, Atelier. The first words
   are all a narrow tab shows, so what tells two tabs apart comes first. A sign-in or account page names itself. */
function setTitle() {
  if (gateKind) return
  const here = latest && latest.activeProject
  const said = latest ? (latest.asks || []).filter(a => a.status === 'open').length + unreadNotices().length : 0
  let page = TITLES[currentTab][0]
  if (currentTab === 'workflow' && openWorkflow) page = openWorkflow
  if (currentTab === 'tickets' && inArchive) page = 'Ticket archive'
  if (currentTab === 'tickets' && openTicket) {
    const t = tk.detail && tk.detail.ref === openTicket ? tk.detail : null
    page = openTicket + (t ? ' ' + t.title : '')
  }
  if (currentTab === 'apps' && openApp) {
    const a = ((st.list && st.list.apps) || []).filter(x => x.package === openApp)[0]
    page = a ? a.name : openApp
  }
  // The pages about projects are not inside the one on screen.
  let scope = currentTab === 'projects' || currentTab === 'notifications' ? '' : here ? here.name : ''
  if (currentTab === 'project') {
    const p = shownProject()
    scope = p ? p.name : ''
    page = 'Project settings'
  }
  document.title = (said ? '(' + said + ') ' : '') + [page, scope, 'Atelier'].filter(Boolean).join(' · ')
}

/* The .mcp.json is fetched rather than rendered into the page, so no token sits
   in the HTML of every tab the dashboard is left open in. Declared up here with
   the other page state because applyTab() reads it. */
let mcpText = null
let mcpFor = null

function readHash() {
  const raw = decodeURIComponent(location.hash.slice(1))
  if (raw.indexOf('workflow/') === 0) {
    openWorkflow = raw.slice('workflow/'.length)
    return 'workflow'
  }
  if (raw.indexOf('project/') === 0) {
    openProject = raw.slice('project/'.length)
    openWorkflow = null
    return 'project'
  }
  if (raw === 'apps' || raw.indexOf('apps/') === 0) {
    openApp = raw.slice('apps/'.length) || null
    openWorkflow = null
    openProject = null
    return 'apps'
  }
  if (raw === 'tickets' || raw.indexOf('tickets/') === 0) {
    openTicket = raw.slice('tickets/'.length) || null
    if (openTicket && openTicket.slice(-6) === '/reply') { openTicket = openTicket.slice(0, -6); toAnswer = true }
    if (openTicket === 'archive') { openTicket = null; inArchive = true }
    else if (!openTicket) inArchive = false
    openWorkflow = null
    openProject = null
    return 'tickets'
  }
  openWorkflow = null
  openProject = null
  return TABS.indexOf(raw) >= 0 && raw !== 'workflow' && raw !== 'project' ? raw : 'overview'
}

function applyTab() {
  // Only when the reader asks for it: the config carries a credential and there
  // is no reason to fetch one to render a tab nobody opened.
  if (currentTab === 'connect') loadMcpConfig()

  for (const t of TABS) {
    const tab = $('tab-' + t), panel = $('panel-' + t)
    if (panel) panel.hidden = t !== currentTab
    if (!tab) continue
    // The page for one project belongs to the Projects link, which has no page of its own to be on.
    const on = t === currentTab || (t === 'projects' && currentTab === 'project')
    tab.setAttribute('aria-selected', on ? 'true' : 'false')
    // Arrow keys walk the sidebar; what is in the header is reached by Tab.
    if ($('nav').contains(tab)) tab.tabIndex = on ? 0 : -1
  }
  $('page-title').textContent = TITLES[currentTab][0]
  $('page-sub').textContent = TITLES[currentTab][1]
  if (currentTab === 'workflow' && latest) renderWorkflowPage()
  if (currentTab === 'project' && latest) renderProjectPage()
  if (currentTab === 'tickets') openTicketsTab()
  else stopTickets()
  if (currentTab === 'apps') openAppsTab()
  else stopApps()
  setTitle()
}

function goTab(t, opts) {
  if (TABS.indexOf(t) < 0) return
  currentTab = t
  if (t !== 'workflow') openWorkflow = null
  if (t !== 'project') openProject = null
  if (t !== 'tickets') { openTicket = null; inArchive = false }
  if (t !== 'apps') openApp = null
  const want = t === 'workflow' ? 'workflow/' + encodeURIComponent(openWorkflow)
    : t === 'project' ? 'project/' + openProject
    : t === 'tickets' && openTicket ? 'tickets/' + encodeURIComponent(openTicket)
    : t === 'tickets' && inArchive ? 'tickets/archive'
    : t === 'apps' && openApp ? 'apps/' + encodeURIComponent(openApp) : t
  if (decodeURIComponent(location.hash.slice(1)) !== want) history.replaceState(null, '', '#' + want)
  applyTab()
  if (opts && opts.focus && $('tab-' + t)) $('tab-' + t).focus()
}

/* A project is owner/name: two people can each have a website. One from before there were accounts has no owner. */
const fullName = (p) => p.owner ? p.owner + '/' + p.slug : p.slug
const PROJECT_PATH = ${PROJECT_PATH}
const homePath = () => { const p = latest && latest.activeProject; return p && p.owner ? '/' + fullName(p) : '/' }
/* The address is the project on screen, whoever is looking and however they got here. */
function syncAddress() {
  if (location.pathname !== homePath()) history.replaceState(null, '', homePath() + location.hash)
}

/* The project whose settings are open. A link from before projects had owners names only the project: fine while one has that name. */
function shownProject() {
  const all = (latest && latest.projects) || []
  const named = all.filter(x => x.slug === openProject)
  return all.filter(x => fullName(x) === openProject)[0] || (named.length === 1 ? named[0] : null)
}

function goProject(p) {
  openProject = typeof p === 'string' ? p : fullName(p)
  goTab('project')
}

function goWorkflow(name) {
  openWorkflow = name
  goTab('workflow')
}

function setBadge(tab, n, tone) {
  const el = $('badge-' + tab)
  if (!el) return
  el.hidden = !n
  el.textContent = String(n)
  el.className = 'badge' + (tone ? ' ' + tone : '')
}

document.addEventListener('click', (e) => {
  const t = e.target.closest('[data-tab]')
  if (t) goTab(t.dataset.tab)
})

/* The sidebar is a tablist, so the arrow keys walk it. The Projects link lives
   in the header and is reached the ordinary way, by tabbing to it. */
const NAV = ['overview', 'workflows', 'runs', 'assets', 'tickets', 'warnings', 'connect']
$('nav').addEventListener('keydown', (e) => {
  const i = NAV.indexOf(currentTab)
  if (e.key === 'ArrowDown' || e.key === 'ArrowRight') goTab(NAV[(i + 1) % NAV.length], { focus: true })
  else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') goTab(NAV[(i - 1 + NAV.length) % NAV.length], { focus: true })
  else if (e.key === 'Home') goTab(NAV[0], { focus: true })
  else if (e.key === 'End') goTab(NAV[NAV.length - 1], { focus: true })
  else return
  e.preventDefault()
})

window.addEventListener('hashchange', () => { currentTab = readHash(); editingNote = false; applyTab() })
document.addEventListener('change', (e) => {
  const x = e.target.closest && e.target.closest('[data-xsel]')
  if (!x) return
  PSEL[x.dataset.xsel] = x.checked
  renderProjectPage()
})

/* ----------------------------------------------------------- tickets --- */

/* Tickets filed from supported sites, for agents to work. They are laid out as a board: one column
   per status, and the statuses are labels the team makes, so the columns, their order and their
   names come from the daemon and are never listed here. The board and the open ticket's drawer are
   read on opening, on a filter, and every few seconds while the tab is on screen. Both regions go
   through paint(), so a redraw for another reason does not swallow a click or a half-typed comment,
   and nothing is redrawn while something is being dragged. */
const TK_KIND = { bug: 'Bug', improvement: 'Improvement', task: 'Task', question: 'Question' }
const tk = { kept: {}, of: false, kind: '', host: '', text: '', mine: false, list: null, detail: null, error: '', timer: null, menu: null, drag: null, focused: null }
const isTeamRole = () => latest && (latest.role === 'admin' || latest.role === 'user')

/* ----------------------------------------------------------- apps --- */

const st = { list: null, one: null, timer: null, text: '', error: '', busy: false }

function openAppsTab() {
  if (!latest) return
  if (!st.timer) st.timer = setInterval(() => { if (!document.hidden) refreshApps() }, 5000)
  renderApps()
  refreshApps()
}
function stopApps() {
  if (st.timer) { clearInterval(st.timer); st.timer = null }
}

async function refreshApps() {
  const want = openApp
  try {
    st.list = await post('/api/apps.list')
    st.one = want ? await post('/api/apps.get', { app: want }).catch(() => null) : null
    st.error = ''
  } catch (e) {
    st.error = e.message
  }
  if (want === openApp) renderApps()
}

const stSize = (n) => n >= 1048576 ? (n / 1048576).toFixed(n >= 10485760 ? 0 : 1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB'
const stAndroid = (sdk) => ({ 24: '7.0', 25: '7.1', 26: '8.0', 27: '8.1', 28: '9', 29: '10', 30: '11', 31: '12', 32: '12L', 33: '13', 34: '14', 35: '15', 36: '16' })[sdk] || 'API ' + sdk
const stIcon = (a, cls) => a.icon
  ? '<img class="st-icon ' + cls + '" src="' + esc(a.icon) + '" alt="">'
  : '<span class="st-icon st-letter ' + cls + '">' + esc((a.name || '?').charAt(0).toUpperCase()) + '</span>'
const ST_WAIT = { queued: 'Waiting for the phone', downloading: 'Downloading', confirm: 'Tap Install on the phone' }

/* The one thing a device row can do with an app, and the words beside it. */
function stState(app, d, row) {
  const install = row && row.install
  if (install && ST_WAIT[install.status]) {
    return { note: ST_WAIT[install.status], button: '<button type="button" class="btn" data-stcancel="' + esc(install.id) + '">Cancel</button>' }
  }
  const go = (label) => '<button type="button" class="btn primary" data-stinstall="' + esc(d.id) + '">' + label + '</button>'
  const failed = install && install.status === 'failed' ? install.error || 'The install failed' : ''
  if (row && row.installed) {
    if (row.update) return { note: failed || row.installed.versionName + ' installed', button: go('Update'), bad: !!failed }
    return { note: row.installed.versionName + ' installed', button: '<span class="st-done">Installed</span>' }
  }
  return { note: failed, button: go(failed ? 'Retry' : 'Install'), bad: !!failed }
}

function stList() {
  const apps = st.list.apps.filter(a => (a.name + ' ' + a.package).toLowerCase().indexOf(st.text.toLowerCase()) >= 0)
  if (!st.list.apps.length) return '<div class="empty"><b>No apps yet</b>Ask your agent to publish a build, or upload an APK.</div>'
  const names = {}
  st.list.devices.forEach(d => { names[d.id] = d })
  const updates = []
  st.list.apps.forEach(a => a.devices.forEach(row => { if (row.update && names[row.deviceId]) updates.push([a, row, names[row.deviceId]]) }))
  return (updates.length && !st.text ? '<h2 class="st-h">Updates available</h2><div class="st-rows">' + updates.map(u => {
      const a = u[0], state = stState(a, u[2], u[1])
      return '<div class="st-row"><a href="#apps/' + encodeURIComponent(a.package) + '">' + stIcon(a, 'sm') + '<span><b>' + esc(a.name) + '</b><small>' +
        esc(u[2].name + ' · ' + u[1].installed.versionName + ' → ' + a.latest.versionName) + '</small></span></a>' +
        state.button.replace('data-st', 'data-stapp="' + esc(a.package) + '" data-st') + '</div>'
    }).join('') + '</div><h2 class="st-h">All apps</h2>' : '') +
    '<div class="st-grid">' + apps.map(a => '<a class="st-tile" href="#apps/' + encodeURIComponent(a.package) + '">' + stIcon(a, 'lg') +
      '<b>' + esc(a.name) + '</b><small>' + (a.latest ? esc(a.latest.versionName) + ' · ' + stSize(a.latest.bytes) : '') + '</small></a>').join('') + '</div>'
}

function stDetail() {
  const a = st.one
  const back = '<a class="st-back" href="#apps" aria-label="All apps">&larr;</a>'
  if (!a || a.package !== openApp) return back
  const rows = {}
  a.devices.forEach(r => { rows[r.deviceId] = r })
  const v = a.latest
  const stat = (big, small) => '<div><b>' + esc(big) + '</b><small>' + small + '</small></div>'
  return back +
    '<div class="st-head">' + stIcon(a, 'xl') + '<div><h2>' + esc(a.name) + '</h2><small>' + esc(a.package) + '</small></div></div>' +
    (v ? '<div class="st-stats">' + stat(v.versionName, 'Version') + stat(stSize(v.bytes), 'Size') + stat(ago(v.createdAt), 'Updated') + stat(stAndroid(v.minSdk) + '+', 'Android') + '</div>' : '') +
    '<div class="st-rows">' + (a.allDevices.length ? a.allDevices.map(d => {
      const state = stState(a, d, rows[d.id])
      return '<div class="st-row"><span class="st-phone"><i class="st-dot' + (d.online ? ' on' : '') + '" title="' + (d.online ? 'Connected' : 'Not connected') + '"></i><span><b>' + esc(d.name) + '</b>' +
        (state.note ? '<small class="' + (state.bad ? 'bad' : '') + '">' + esc(state.note) + '</small>' : '') + '</span></span>' + state.button + '</div>'
    }).join('') : '<div class="st-row"><span>Sign in to the mobile app on a phone to install.</span></div>') + '</div>' +
    (v && v.notes ? '<h2 class="st-h">What&rsquo;s new</h2><p class="st-text">' + esc(v.notes) + '</p>' : '') +
    (a.description ? '<h2 class="st-h">About</h2><p class="st-text">' + esc(a.description) + '</p>' : '') +
    '<h2 class="st-h">Versions</h2><div class="st-rows">' + a.releases.map(r => '<div class="st-row"><span><b>' + esc(r.versionName) + '</b><small>' +
      esc(ago(r.createdAt) + ' · ' + r.publishedBy) + '</small></span><a class="btn" href="/apk/' + esc(r.releaseId) + '" download>APK</a></div>').join('') + '</div>' +
    '<p><button type="button" class="btn danger" id="st-delete">Delete app</button></p>'
}

function renderApps() {
  const l = st.list
  setBadge('apps', l ? l.apps.reduce((n, a) => n + (a.devices.some(d => d.update) ? 1 : 0), 0) : 0, 'warn')
  $('st-bar').hidden = !!openApp
  if (st.error) return paint($('store'), '<div class="empty"><b>Could not load the apps</b>' + esc(st.error) + '</div>')
  if (!l) return
  paint($('store'), openApp ? stDetail() : stList())
  setTitle()
}

async function stAct(path, body) {
  try { await post(path, body) } catch (e) { $('store')._painted = null; tell('That did not work', e.message) }
  refreshApps()
}

$('store').addEventListener('click', (e) => {
  const go = e.target.closest('[data-stinstall]')
  if (go) { go.disabled = true; return stAct('/api/installs.create', { app: go.dataset.stapp || openApp, device: go.dataset.stinstall }) }
  const cancel = e.target.closest('[data-stcancel]')
  if (cancel) return stAct('/api/installs.cancel', { id: cancel.dataset.stcancel })
  if (e.target.closest('#st-delete')) ask({ title: 'Delete ' + st.one.name + '?', body: 'Every version is removed from the store. Installed copies stay on phones.', confirm: 'Delete', danger: true,
    onConfirm: async () => { const app = openApp; openApp = null; history.replaceState(null, '', '#apps'); await stAct('/api/apps.delete', { app }) } })
})
$('st-search').addEventListener('input', () => { st.text = $('st-search').value.trim(); renderApps() })
$('st-upload').addEventListener('click', () => $('st-file').click())
$('st-file').addEventListener('change', () => {
  const file = $('st-file').files[0]
  $('st-file').value = ''
  if (!file) return
  ask({ title: 'Publish ' + file.name, field: { placeholder: 'What is new (optional)' }, confirm: 'Publish', onConfirm: async (notes) => {
    const button = $('st-upload')
    button.disabled = true
    button.textContent = 'Uploading…'
    try {
      const ticket = await post('/api/apps.upload', { notes })
      const res = await request(ticket.path, { method: 'POST', body: file })
      const out = await res.json()
      if (!out.ok) throw new Error(out.error)
    } catch (e) {
      tell('Not published', e.message)
    }
    button.disabled = false
    button.textContent = 'Upload APK'
    refreshApps()
  } })
})

function openTicketsTab() {
  if (!latest) return // not signed in yet; the first state frame opens it
  if (!tk.timer) tk.timer = setInterval(() => { if (!document.hidden && !tk.drag) refreshTickets() }, 7000)
  refreshTickets()
}
function stopTickets() {
  if (tk.timer) { clearInterval(tk.timer); tk.timer = null }
}

/* Which project's, and which of its two views. */
const tkView = () => (latest && latest.activeProject ? latest.activeProject.id : '') + (inArchive ? '/archive' : '/board')

async function refreshTickets() {
  if (tk.drag) return
  const archived = inArchive, asked = tkView()
  try {
    const l = await post('/api/tickets.list', {
      archived: archived || undefined,
      kind: tk.kind || undefined, host: tk.host || undefined, text: tk.text || undefined,
      mine: tk.mine || undefined, limit: 200,
    })
    // Switched while it was on its way: this answer is the other view's.
    if (asked !== tkView()) return
    tk.list = l; tk.of = archived
    tk.kept[tkView()] = l
    if (openTicket) {
      try { tk.detail = await post('/api/tickets.get', { id: openTicket }) } catch (e) { tk.detail = null; openTicket = null }
    } else tk.detail = null
  } catch (e) {
    tk.error = e.message
  }
  renderTickets()
  sawTicket()
}

function tkOptions(el, rows, current) {
  const want = rows.map(r => r[0] + ':' + r[1]).join('|')
  if (el._opts !== want) {
    el._opts = want
    el.innerHTML = rows.map(r => '<option value="' + esc(r[0]) + '">' + esc(r[1]) + '</option>').join('')
  }
  el.value = current
}

const TK_PRIORITY = { urgent: 'Urgent', high: 'High', normal: 'Normal', low: 'Low' }

function tkCard(t) {
  return '<button type="button" class="tk-row" data-tk="' + esc(t.ref) + '" aria-current="' + (openTicket === t.ref) + '">' +
    '<div><span class="tk-ref">' + esc(t.ref) + '</span><span class="tag">' + esc(TK_KIND[t.kind]) + '</span>' +
    '<span class="tk-p p-' + esc(t.priority) + '">' + esc(TK_PRIORITY[t.priority]) + '</span></div>' +
    '<div class="t">' + esc(t.title) + '</div>' +
    '<div class="m"><span>' + esc(t.host) + '</span><span>' + esc(t.reporter || 'someone') + '</span>' +
    (t.assignee ? '<span>&rarr; ' + esc(t.assignee) + '</span>' : '') +
    (t.archivedAt ? '<span>' + esc(t.status) + '</span><span>archived ' + ago(t.archivedAt) + '</span>' : '<span>' + ago(t.updatedAt) + '</span>') + '</div></button>'
}

function tkMenu(c, i, n) {
  const b = (act, label, off) => '<button type="button" role="menuitem" data-colact="' + act + '" data-col="' + esc(c.name) + '"' + (off ? ' disabled' : '') + '>' + label + '</button>'
  return '<div class="tk-menu" role="menu">' + b('rename', 'Rename') + b('left', 'Move left', i === 0) + b('right', 'Move right', i === n - 1) +
    b('finish', c.finished ? 'Count as open work' : 'Count as finished') + b('delete', 'Delete column', n === 1) + '</div>'
}

function renderTickets() {
  setTitle()
  const l = tk.list
  const cols = (l && l.statuses) || []
  const counts = (l && l.counts) || {}
  const team = isTeamRole()
  const openN = cols.reduce((n, c) => n + (c.finished ? 0 : (counts[c.name] || 0)), 0)
  tkOptions($('tk-kind'), [['', 'Any kind']].concat(Object.keys(TK_KIND).map(k => [k, TK_KIND[k]])), tk.kind)
  // Every site a ticket came from, whatever else is filtered, so the filter can always be undone.
  const hosts = Array.from(new Set(((l && l.hosts) || []).concat(tk.host ? [tk.host] : []))).sort()
  $('tk-host').hidden = hosts.length < 2
  tkOptions($('tk-host'), [['', 'All sites']].concat(hosts.map(h => [h, h])), tk.host)
  $('tk-mine-wrap').hidden = !team
  $('tk-add').hidden = !team || inArchive
  document.querySelectorAll('[data-tkview]').forEach(b => b.setAttribute('aria-pressed', String((b.dataset.tkview === 'archive') === inArchive)))
  $('tk-archived').textContent = l && l.archived ? String(l.archived) : ''
  if (l) setBadge('tickets', openN, 'warn')
  if (l) $('tk-count').textContent = l.total ? (l.tickets.length === l.total ? l.total : l.tickets.length + ' of ' + l.total) + ' ticket' + (l.total === 1 ? '' : 's') : ''
  if (inArchive) return renderArchive()
  const by = {}
  ;(l && !tk.of ? l.tickets : []).forEach(t => { (by[t.status] = by[t.status] || []).push(t) })
  const board = cols.map((c, i) =>
    '<section class="tk-col" data-col="' + esc(c.name) + '">' +
      '<header class="tk-colhead"' + (team ? ' draggable="true" data-colhead="' + esc(c.name) + '"' : '') + '>' +
        '<span class="tk-colname">' + esc(c.name) + '</span><span class="tk-n">' + (by[c.name] || []).length + '</span>' +
        (c.finished ? '<span class="tag" title="Counts as finished work, so Open leaves it out">finished</span>' : '') +
        (team ? '<button type="button" class="tk-menu-btn" data-colmenu="' + esc(c.name) + '" aria-haspopup="menu" aria-expanded="' + (tk.menu === c.name) + '" aria-label="Options for ' + esc(c.name) + '">&#8943;</button>' : '') +
        (tk.menu === c.name ? tkMenu(c, i, cols.length) : '') +
      '</header>' +
      '<div class="tk-cards" data-drop="' + esc(c.name) + '">' + (by[c.name] || []).map(tkCard).join('') + '</div>' +
    '</section>').join('')
  const filtered = tk.text || tk.kind || tk.host || tk.mine
  const none = l && !l.total && !filtered
    ? '<p class="muted">' + (latest && latest.role === 'reporter'
      ? 'You have not filed anything yet. Install the Atelier extension (<a href="/extension.zip" download>download</a>) and use the round button on a supported page.'
      : 'Nothing filed yet. Tickets appear here as people file them from the sites listed under the project settings.') + '</p>'
    : l && !l.total ? '<p class="muted">No tickets match.</p>' : ''
  paint($('tk-board'), (tk.error ? '<p class="tk-err" role="alert">' + esc(tk.error) + '</p>' : '') + none + '<div class="tk-cols">' + board + '</div>')
  renderTicketDetail()
}

/* What was finished and has left the board: a list, newest first, read like any other ticket. */
function renderArchive() {
  const l = tk.of ? tk.list : null
  const days = l ? l.archiveDays : 0
  const filtered = tk.text || tk.kind || tk.host || tk.mine
  const body = !l ? '<p class="muted">Loading&hellip;</p>'
    : l.tickets.length ? '<div class="tk-list">' + l.tickets.map(tkCard).join('') + '</div>'
    : '<p class="muted">' + (filtered ? 'No tickets match.' : days
      ? 'Nothing archived yet. Tickets come here ' + days + ' day' + (days === 1 ? '' : 's') + ' after they are finished.'
      : 'Nothing archived. Automatic archiving is off for this project.') + '</p>'
  paint($('tk-board'), (tk.error ? '<p class="tk-err" role="alert">' + esc(tk.error) + '</p>' : '') + body)
  renderTicketDetail()
}

function tkWhen(iso) {
  try { return new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) } catch (e) { return iso }
}

/* One ticket, read and not edited: Atelier carries tickets from the people who file them to the agents
   who work them, so this is where a person reads one. What the reporter said and showed comes first, the
   history of it next, and what only an agent or a developer needs is folded away. */
function renderTicketDetail() {
  const el = $('tk-detail')
  const t = tk.detail
  const open = !!openTicket
  el.hidden = !open
  $('tk-scrim').hidden = !open
  if (!open) { tk.focused = null; return paint(el, '') }
  const close = '<button class="tk-close" id="tk-close" type="button" aria-label="Close">&times;</button>'
  if (!t) return paint(el, close + '<p class="muted">Loading&hellip;</p>')
  const els = t.elements || [], many = els.length > 1
  const pageOf = (u) => { try { const x = new URL(u); return x.pathname + (/^#!?\\//.test(x.hash) ? x.hash.split('?')[0] : '') } catch (e) { return '' } }
  const pages = els.map(e => e.url || t.url).filter((u, i, all) => all.indexOf(u) === i)
  const rows = (o) => Object.keys(o || {}).filter(k => o[k] !== null && o[k] !== '' && o[k] !== undefined).map(k =>
    '<dt>' + esc(k) + '</dt><dd>' + esc(typeof o[k] === 'object' ? JSON.stringify(o[k]) : String(o[k])) + '</dd>').join('')
  const errs = (t.errors || []).map(e => '<li><code>' + esc(typeof e === 'string' ? e : ((e.kind || '') + ' ' + (e.message || JSON.stringify(e))).trim()) + '</code></li>').join('')
  const shots = (t.screenshots || []).map(x =>
    { const says = x.path || (many && els[x.element] ? (x.element + 1) + '. ' + (els[x.element].name || els[x.element].tag) : x.role)
      return '<a href="/asset/' + esc(x.assetId) + '" target="_blank" rel="noopener"><img alt="' + esc(says) + ' screenshot" src="/asset/' + esc(x.assetId) + '"><span>' + esc(says) + '</span></a>' }).join('')
  // A picture or a document opens; anything else is saved, under the name it was given.
  const files = (t.files || []).map(f => {
    const kind = kindOf(f.mime), src = '/asset/' + esc(f.assetId), opens = kind !== 'file' && kind !== 'text'
    return '<a class="tkf" href="' + src + '" ' + (opens ? 'target="_blank" rel="noopener"' : 'download="' + esc(f.name) + '"') + '>' +
      '<span class="tkf-pic">' + (/^image\\/(png|jpeg|webp|gif|avif)$/.test(f.mime) ? '<img alt="" loading="lazy" src="' + src + '">' : (ICONS[kind] || ICONS.file)) + '</span>' +
      '<span class="tkf-name"><b title="' + esc(f.name) + '">' + esc(f.name) + '</b><small>' + stSize(f.bytes) + '</small>' + (f.note ? '<span class="tkf-note">' + esc(f.note) + '</span>' : '') + '</span>' +
      '<span class="tkf-go">' + (opens ? 'Open' : 'Download') + '</span></a>'
  }).join('')
  const activity = (t.events || []).map(e =>
    '<li><span class="dot' + (e.byKind === 'agent' ? ' agent' : '') + '"></span><div><div><b>' + esc(e.by) + '</b>' +
    (e.to ? ' moved it to <b>' + esc(e.to) + '</b>' : e.body ? ' commented' : '') + ' <span class="at" title="' + esc(tkWhen(e.at)) + '">' + ago(e.at) + '</span></div>' +
    (e.body ? '<div class="say">' + esc(e.body) + '</div>' : '') + '</div></li>').join('')
  let where = t.url
  try { const u = new URL(t.url); where = u.host + (u.pathname === '/' ? '' : u.pathname) } catch (e) {}
  // The last word is an agent's: what is written here answers it.
  const last = (t.events || []).filter(e => e.body).pop(), asked = !!last && last.byKind === 'agent'
  const say = asked ? 'Reply to ' + esc(last.by) : 'Add a comment'
  // The box survives a redraw: a new comment or a minute passing must not eat what is being typed.
  const box = $('tk-say')
  if (box) tk.say = { ref: box.dataset.ref, text: box.value, from: box.selectionStart, to: box.selectionEnd, on: document.activeElement === box }
  paint(el, close +
    '<div class="tkd-top"><span class="tk-ref">' + esc(t.ref) + '</span><span class="tag">' + esc(TK_KIND[t.kind]) + '</span></div>' +
    '<h1 class="tkd-title">' + esc(t.title) + '</h1>' +
    '<div class="tkd-chips"><span class="chip status">' + esc(t.status) + '</span>' +
      (t.archivedAt ? '<span class="chip" title="' + esc(tkWhen(t.archivedAt)) + '">Archived</span>' : '') +
      '<span class="chip p-' + esc(t.priority) + '">' + esc(TK_PRIORITY[t.priority]) + ' priority</span>' +
      (t.assignee ? '<span class="chip">&rarr; ' + esc(t.assignee) + '</span>' : '') + '</div>' +
    '<p class="tkd-meta">Filed by <b>' + esc(t.reporter || 'someone') + '</b> <span title="' + esc(tkWhen(t.createdAt)) + '">' + ago(t.createdAt) + '</span><br>' +
      '<a href="' + esc(t.url) + '" target="_blank" rel="noopener">' + esc(where) + '</a></p>' +
    (t.description ? '<section class="tkd-sec"><h3>What they wrote</h3><div class="desc">' + esc(t.description) + '</div></section>' : '') +
    (shots ? '<section class="tkd-sec"><h3>Screenshots</h3><div class="tk-shots">' + shots + '</div></section>' : '') +
    (files ? '<section class="tkd-sec"><h3>Files</h3><div class="tkfs">' + files + '</div></section>' : '') +
    (els.length ? '<section class="tkd-sec"><h3>What they pointed at</h3>' + els.map((e, i) => {
      const first = e.selectors && e.selectors[0]
      return '<div class="tkd-one"><p class="tkd-el">' + (many ? '<span class="tkd-n">' + (i + 1) + '</span> ' : '') + '<b>' + esc(e.name || e.tag) + '</b> <span class="muted">&lt;' + esc(e.tag) + '&gt;</span>' +
        (pages.length > 1 ? ' <a href="' + esc(e.url || t.url) + '" target="_blank" rel="noopener">' + esc(pageOf(e.url || t.url)) + '</a>' : '') + '</p>' +
        (first ? '<code class="tkd-sel">' + esc(first.css) + '</code>' : '') + '</div>'
    }).join('') + '</section>' : '') +
    '<section class="tkd-sec"><h3>Activity</h3><ul class="tkd-feed">' +
      '<li><span class="dot"></span><div><div><b>' + esc(t.reporter || 'someone') + '</b> filed it <span class="at">' + ago(t.createdAt) + '</span></div></div></li>' + activity + '</ul>' +
      (t.canComment ? '<form id="tk-comment" style="margin-top:14px"><textarea id="tk-say" class="tk-say" data-ref="' + esc(t.ref) + '" rows="3" maxlength="20000" placeholder="' + say + '" aria-label="' + say + '"></textarea>' +
        '<button type="submit" class="btn primary">' + (asked ? 'Reply' : 'Comment') + '</button></form>' : '') + '</section>' +
    '<details class="tkd-more"><summary>Technical details</summary>' +
      (errs ? '<h4>Errors the page logged</h4><ul class="tkd-errs">' + errs + '</ul>' : '') +
      els.map((sel, i) => (many ? '<h4>' + (i + 1) + '. ' + esc(sel.name || sel.tag) + '</h4>' : '') + (sel.selectors && sel.selectors.length ? '<h4>Selectors</h4>' + sel.selectors.map(x => '<div class="tk-sel"><code>' + esc(x.css) + '</code><span class="muted">' + x.matches + ' match' + (x.matches === 1 ? '' : 'es') + '</span></div>').join('') : '') +
      (sel.rect ? '<h4>Size and place</h4><p class="muted">' + sel.rect.w + '&times;' + sel.rect.h + ' at ' + sel.rect.x + ',' + sel.rect.y + '</p>' : '') +
      (sel.component ? '<h4>Component</h4><p class="muted">' + esc(JSON.stringify(sel.component)) + '</p>' : '') +
      (sel.html ? '<h4>Markup</h4><pre>' + esc(sel.html) + '</pre>' : '') +
      (sel.styles ? '<h4>Styles</h4><pre>' + esc(JSON.stringify(sel.styles, null, 2)) + '</pre>' : '')).join('') +
      '<h4>Where it was filed from</h4><dl class="tkd-kv">' + rows(Object.assign({ page: t.pageTitle }, t.env)) + '</dl>' +
    '</details>' +
    (t.canDelete ? '<p style="margin-top:20px"><button type="button" class="btn danger" id="tk-delete">Delete ticket</button></p>' : ''))
  const now = $('tk-say')
  if (now && now !== box && tk.say && tk.say.ref === t.ref) {
    now.value = tk.say.text
    if (tk.say.on) { now.focus(); now.setSelectionRange(tk.say.from, tk.say.to) }
  }
  // Opening the drawer puts the reader in it, once, so Escape and Tab work from there.
  if (tk.focused !== openTicket) { tk.focused = openTicket; el.focus() }
  if (toAnswer) {
    toAnswer = false
    history.replaceState(null, '', '#tickets/' + encodeURIComponent(openTicket))
    if (now) { now.scrollIntoView({ block: 'end' }); now.focus({ preventScroll: true }) }
  }
}

document.addEventListener('submit', async (e) => {
  if (e.target.id !== 'tk-comment') return
  e.preventDefault()
  const box = $('tk-say'), button = e.target.querySelector('button'), text = box.value.trim(), ref = box.dataset.ref
  if (!text) return box.focus()
  button.disabled = true
  try {
    await post('/api/tickets.comment', { id: ref, body: text })
    const still = $('tk-say')
    if (still && still.dataset.ref === ref) still.value = ''
    if (tk.say && tk.say.ref === ref) tk.say = null
    await refreshTickets()
  } catch (err) { tell('Could not add the comment', err.message) }
  button.disabled = false
})

function goTicket(ref, answer) {
  toAnswer = !!answer
  openTicket = ref; tk.detail = null
  goTab('tickets')
  renderTickets()
}

function closeTicket() {
  openTicket = null; tk.detail = null
  history.replaceState(null, '', inArchive ? '#tickets/archive' : '#tickets')
  renderTickets()
}

async function boardOp(path, body, local) {
  tk.error = ''
  if (local && tk.list) { local(tk.list.statuses); renderTickets() }
  try { await post(path, body) } catch (e) { tk.error = e.message }
  await refreshTickets()
}

function moveColumn(name, to) {
  const names = tk.list.statuses.map(c => c.name)
  const i = names.indexOf(name)
  if (i < 0 || to < 0 || to >= names.length || to === i) return
  const next = names.slice(); next.splice(i, 1); next.splice(to, 0, name)
  boardOp('/api/tickets.statuses.reorder', { order: next }, (cols) => cols.sort((a, b) => next.indexOf(a.name) - next.indexOf(b.name)))
}

function columnAction(act, name) {
  const cols = tk.list.statuses
  const c = cols.find(x => x.name === name)
  tk.menu = null
  if (!c) return renderTickets()
  if (act === 'left') return moveColumn(name, cols.indexOf(c) - 1)
  if (act === 'right') return moveColumn(name, cols.indexOf(c) + 1)
  if (act === 'finish') return boardOp('/api/tickets.statuses.update', { name, finished: !c.finished }, () => { c.finished = !c.finished })
  if (act === 'rename') {
    renderTickets()
    return ask({ title: 'Rename "' + name + '"', field: { value: name }, confirm: 'Rename',
      onConfirm: (to) => { if (to && to.trim() && to.trim() !== name) boardOp('/api/tickets.statuses.update', { name, to: to.trim() }) } })
  }
  if (act === 'delete') {
    renderTickets()
    const n = tk.list.tickets.filter(t => t.status === name).length
    const other = cols.filter(x => x.name !== name)
    if (!n) return ask({ title: 'Delete "' + name + '"?', body: 'It has no tickets in it.', confirm: 'Delete column', danger: true,
      onConfirm: () => boardOp('/api/tickets.statuses.remove', { name }) })
    const idx = cols.indexOf(c)
    return ask({ title: 'Delete "' + name + '"?', body: n + ' ticket' + (n === 1 ? '' : 's') + ' will move to the column named below.',
      field: { value: (other[Math.min(idx, other.length - 1)] || {}).name || '' }, confirm: 'Delete column', danger: true,
      onConfirm: (into) => boardOp('/api/tickets.statuses.remove', { name, into: (into || '').trim() }) })
  }
}

document.addEventListener('click', (e) => {
  const menuBtn = e.target.closest('[data-colmenu]')
  const act = e.target.closest('[data-colact]')
  if (act) return columnAction(act.dataset.colact, act.dataset.col)
  if (menuBtn) { tk.menu = tk.menu === menuBtn.dataset.colmenu ? null : menuBtn.dataset.colmenu; return renderTickets() }
  if (tk.menu) { tk.menu = null; renderTickets() }
  const view = e.target.closest('[data-tkview]')
  if (view) {
    inArchive = view.dataset.tkview === 'archive'
    // What it showed last, at once, while the new answer is on its way.
    tk.list = tk.kept[tkView()] || null; tk.of = inArchive
    history.replaceState(null, '', inArchive ? '#tickets/archive' : '#tickets')
    renderTickets()
    return refreshTickets()
  }
  const row = e.target.closest('[data-tk]')
  if (row) { openTicket = row.dataset.tk; tk.detail = null; history.replaceState(null, '', '#tickets/' + encodeURIComponent(openTicket)); renderTickets(); refreshTickets() }
  else if (e.target.closest('#tk-close') || e.target.closest('#tk-scrim')) closeTicket()
  else if (e.target.closest('#tk-delete') && tk.detail) {
    const t = tk.detail
    ask({ title: 'Delete ' + t.ref + '?', body: 'The ticket, its screenshots and its files are removed for everyone. This cannot be undone.', confirm: 'Delete ticket', danger: true,
      onConfirm: async () => {
        // Somebody may have started on it since the drawer was drawn: say so, and show it as it is now.
        try { await post('/api/tickets.delete', { id: t.id }) } catch (err) { await refreshTickets(); return tell('Could not delete it', err.message) }
        if (openTicket === t.ref) closeTicket()
        refreshTickets()
      } })
  }
  else if (e.target.closest('#tk-add')) ask({ title: 'New column', body: 'A status tickets can be moved into. It goes at the end of the board.', field: { placeholder: 'In review' }, confirm: 'Add column',
    onConfirm: (name) => { if (name && name.trim()) boardOp('/api/tickets.statuses.add', { name: name.trim() }) } })
})
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && openTicket && currentTab === 'tickets' && !$('ask').open) closeTicket()
  else if (e.key === 'Escape' && tk.menu) { tk.menu = null; renderTickets() }
})
document.addEventListener('change', (e) => {
  const id = e.target.id
  if (id === 'tk-kind') { tk.kind = e.target.value; refreshTickets() }
  else if (id === 'tk-host') { tk.host = e.target.value; refreshTickets() }
  else if (id === 'tk-mine') { tk.mine = e.target.checked; refreshTickets() }
})

/* Dragging: a column header to another place. Tickets are not dragged: they are the reporters' and the
   agents', and Atelier only shows them. */
document.addEventListener('dragstart', (e) => {
  const head = e.target.closest && e.target.closest('[data-colhead]')
  if (!head) return
  tk.drag = { col: head.dataset.colhead }
  e.dataTransfer.effectAllowed = 'move'
  e.dataTransfer.setData('text/plain', head.dataset.colhead)
  e.target.classList.add('dragging')
})
function clearDrag() {
  document.querySelectorAll('.tk-col.before,.tk-col.after,.dragging').forEach(x => x.classList.remove('before', 'after', 'dragging'))
}
document.addEventListener('dragover', (e) => {
  if (!tk.drag) return
  const col = e.target.closest && e.target.closest('.tk-col')
  if (!col) return
  e.preventDefault()
  document.querySelectorAll('.tk-col.before,.tk-col.after').forEach(x => x.classList.remove('before', 'after'))
  const r = col.getBoundingClientRect()
  tk.drag.over = col.dataset.col
  tk.drag.after = e.clientX > r.left + r.width / 2
  col.classList.add(tk.drag.after ? 'after' : 'before')
})
document.addEventListener('drop', (e) => {
  const d = tk.drag
  const col = e.target.closest && e.target.closest('.tk-col')
  if (!d || !col) return
  e.preventDefault()
  clearDrag(); tk.drag = null
  const names = tk.list.statuses.map(c => c.name).filter(n => n !== d.col)
  let at = names.indexOf(col.dataset.col)
  if (at < 0) return
  if (d.after) at++
  const from = tk.list.statuses.findIndex(c => c.name === d.col)
  if (from !== at) moveColumn(d.col, at)
})
document.addEventListener('dragend', () => { clearDrag(); if (tk.drag) { tk.drag = null; refreshTickets() } })

let tkTyping = null
$('tk-search').addEventListener('input', () => {
  clearTimeout(tkTyping)
  tkTyping = setTimeout(() => { tk.text = $('tk-search').value.trim(); refreshTickets() }, 250)
})

currentTab = readHash()
applyTab()

/* ------------------------------------------------------------ drawer --- */

/* The attribute is already set by the head script when a choice was remembered;
   absent means open, which is the default rather than a stored value. */
$('drawer').onclick = () => {
  const closed = document.documentElement.dataset.drawer === 'closed'
  if (closed) delete document.documentElement.dataset.drawer
  else document.documentElement.dataset.drawer = 'closed'
  try { localStorage.setItem('atelier:drawer', closed ? 'open' : 'closed') } catch (e) {}
}

/* ------------------------------------------------------------ charts --- */

/** Stacked bars, hand-drawn. A chart that needs the network is a chart that
 *  fails exactly when you have opened the dashboard to find out why. */
function barChart(series) {
  const W = 100, H = 40, gap = 1.4
  const max = Math.max(1, ...series.map(d => d.ok + d.failed))
  const bw = (W - gap * (series.length - 1)) / series.length
  let svg = '<svg viewBox="0 0 ' + W + ' ' + (H + 8) + '" width="100%" height="150" role="img" ' +
    'aria-label="Runs per day for the last ' + series.length + ' days" preserveAspectRatio="none">'
  series.forEach((d, i) => {
    const x = i * (bw + gap)
    const total = d.ok + d.failed
    if (!total) {
      svg += '<rect x="' + x + '" y="' + (H - 1) + '" width="' + bw + '" height="1" rx=".5" fill="currentColor" opacity=".12"/>'
    } else {
      const h = (total / max) * H
      const okH = (d.ok / total) * h
      const failH = h - okH
      if (failH > 0) svg += '<rect x="' + x + '" y="' + (H - h) + '" width="' + bw + '" height="' + failH + '" rx=".8" fill="var(--bad)"/>'
      svg += '<rect x="' + x + '" y="' + (H - okH) + '" width="' + bw + '" height="' + okH + '" rx=".8" fill="var(--ok)" opacity=".85"/>'
    }
    svg += '<title>' + d.day + ': ' + d.ok + ' ok, ' + d.failed + ' failed</title>'
  })
  svg += '</svg>'
  const first = series[0], last = series[series.length - 1]
  return svg + '<div class="wf-meta" style="justify-content:space-between;margin-top:6px">' +
    '<span>' + (first ? first.day.slice(5) : '') + '</span><span>' + (last ? last.day.slice(5) : '') + '</span></div>'
}

/* ------------------------------------------------------------- cards --- */

function runStrip(runs) {
  if (!runs || !runs.total) return '<span>never run</span>'
  const marks = (runs.recent || []).map(s =>
    '<i class="' + (s === 'done' ? '' : s === 'failed' || s === 'cancelled' ? 'bad' : '') + '"></i>').join('')
  const summary = runs.failed === 0
    ? plural(runs.total, 'run') + ', all fine'
    : plural(runs.total, 'run') + ', ' + runs.failed + ' failed'
  return '<span class="runs" title="' + esc(summary) + '">' + marks + '</span>' +
    '<span>' + summary + '</span><span>' + ago(runs.lastAt) + '</span>'
}

function stateTagFor(w) {
  const health = w.health || { state: 'unknown' }
  if (w.status === 'draft') return '<span class="tag go">awaiting you</span>'
  if (w.status === 'disabled') return '<span class="tag">disabled</span>'
  if (health.state === 'fragile') return '<span class="tag bad">fragile</span>'
  if (health.state === 'degraded') return '<span class="tag warn">degrading</span>'
  if (health.state === 'ok') return '<span class="tag ok">healthy</span>'
  return '<span class="tag">not run yet</span>'
}

function toneFor(w) {
  if (w.status === 'disabled') return 'off'
  if (w.status === 'draft') return 'pending'
  const state = (w.health && w.health.state) || 'unknown'
  return state === 'unknown' ? '' : state
}

/* Repaint a region only when what would be drawn has changed. The live stream
   redraws these regions on every frame and every 25 seconds, and rebuilding a
   region that looks the same swallows a click in flight, closes an open menu and
   throws away text somebody is halfway through typing. Focus on a row is put
   back when a real change does repaint. */
function paint(el, html) {
  if (el._painted === html) return
  el._painted = html
  const had = document.activeElement && el.contains(document.activeElement)
    ? document.activeElement.getAttribute('data-open') : null
  el.innerHTML = html
  if (had) {
    const again = el.querySelector('[data-open="' + had.replace(/"/g, '') + '"]')
    if (again) again.focus()
  }
}

const hostOf = (origin) => { try { return new URL(origin).host } catch (e) { return origin } }

/* Which group a workflow sits in, and what its right-hand cell says. Only an
   exception speaks: a healthy workflow has nothing to tell you. */
function wlGroup(w) {
  if (w.status === 'disabled') return 'off'
  if (w.status === 'draft') return 'needs'
  const st = w.health && w.health.state
  return st === 'fragile' || st === 'degraded' ? 'needs' : 'active'
}

function wlState(w) {
  const st = (w.health && w.health.state) || 'unknown'
  if (w.status === 'draft') return { tone: 'go', label: 'Review' }
  if (w.status === 'disabled') return { tone: 'quiet', label: 'Off' }
  if (st === 'fragile') return { tone: 'bad', label: 'Fragile' }
  if (st === 'degraded') return { tone: 'warn', label: 'Degrading' }
  return null
}

function wlRunLine(runs) {
  if (!runs || !runs.total) return { head: 'Never run', tail: '' }
  const head = runs.failed === 0 ? 'Runs fine' : runs.failed + ' of ' + runs.total + ' failed'
  return { head: head, tail: 'ran ' + ago(runs.lastAt) }
}

function monoOf(w) {
  const o = (w.origins || [])[0]
  return String((o ? hostOf(o).replace(/^www[.]/, '') : w.name).charAt(0) || '?').toUpperCase()
}

function wlRow(w) {
  const dot = toneFor(w) || (((w.health && w.health.state) === 'ok') ? 'ok' : '')
  const state = wlState(w)
  const run = wlRunLine(w.runs)
  const origins = w.origins || []
  const site = origins.length ? hostOf(origins[0]) + (origins.length > 1 ? ' +' + (origins.length - 1) : '') : ''
  return '<div class="wl-row ' + (w.status === 'disabled' ? 'off' : '') + '" role="link" tabindex="0" data-open="' +
    esc(w.name) + '">' +
    '<div class="wl-top"><span class="mono-tile ' + dot + '" aria-hidden="true">' + esc(monoOf(w)) + '</span>' +
    '<div class="wl-main"><span class="wl-name">' + esc(w.name) + '</span>' +
    (site ? '<span class="wl-site">' + esc(site) + '</span>' : '') + '</div>' +
    (state ? '<span class="pill ' + state.tone + '">' + state.label + '</span>' : '') + '</div>' +
    (w.description
      ? '<p class="wl-desc">' + esc(w.description) + '</p>'
      : '<p class="wl-desc none">Not described yet</p>') +
    '<div class="wl-foot"><span class="chip">' + plural(w.steps, 'step') + '</span>' +
    (w.produces && w.produces !== 'none' ? '<span class="chip">' + esc(w.produces) + '</span>' : '') +
    '<span class="when">' + (run.tail ? run.head + ' &middot; ' + run.tail : run.head) + '</span></div></div>'
}

let wfFilter = ''

function renderWorkflowList(wfs) {
  const host = $('workflows')
  const filter = $('wf-filter')
  filter.hidden = wfs.length <= 6
  if (filter.hidden) wfFilter = ''

  if (!wfs.length) {
    return paint(host, '<div class="empty"><b>Nothing recorded yet</b>' +
      'Open the site you want to automate, click the Atelier icon, and choose Record.</div>')
  }
  const q = wfFilter.trim().toLowerCase()
  const shown = q
    ? wfs.filter(w => (w.name + ' ' + (w.description || '')).toLowerCase().indexOf(q) >= 0)
    : wfs
  if (!shown.length) return paint(host, '<div class="empty"><b>No workflow matches</b></div>')

  const groups = [['needs', 'Needs you'], ['active', 'Active'], ['off', 'Off']]
    .map(g => ({ title: g[1], rows: shown.filter(w => wlGroup(w) === g[0]) }))
    .filter(g => g.rows.length)
  // A heading over the only group is just a label for the page.
  paint(host, groups.map(g =>
    '<section class="wl-group">' +
    (groups.length > 1 ? '<h3 class="wl-head">' + g.title + '<span>' + g.rows.length + '</span></h3>' : '') +
    '<div class="wl">' + g.rows.map(wlRow).join('') + '</div></section>').join(''))
}

/*
 * What an asset *is*, decided once and used everywhere.
 *
 * Only images were ever given a shape here; everything else got a blank square,
 * which is the same as no grid at all — audio, a PDF and a text file cannot be
 * chosen between until they can be told apart. The mime has always travelled
 * with the asset, so nothing new had to be stored to know this.
 */
const ICONS = {
  audio: '<svg viewBox="0 0 24 24"><path d="M9 18V6l10-2v12"/><circle cx="6.5" cy="18" r="2.6"/><circle cx="16.5" cy="16" r="2.6"/></svg>',
  video: '<svg viewBox="0 0 24 24"><rect x="2.5" y="5" width="14" height="14" rx="3"/><path d="m16.5 10 5-3v10l-5-3z"/></svg>',
  pdf:   '<svg viewBox="0 0 24 24"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h4"/></svg>',
  text:  '<svg viewBox="0 0 24 24"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h6"/></svg>',
  file:  '<svg viewBox="0 0 24 24"><path d="M20.5 13.5 12 22a5.5 5.5 0 0 1-7.8-7.8l8.5-8.5a3.7 3.7 0 0 1 5.2 5.2l-8.5 8.5a1.8 1.8 0 0 1-2.6-2.6l7.8-7.8"/></svg>',
}

function kindOf(mime) {
  const m = String(mime || '')
  if (m.indexOf('image/') === 0) return 'image'
  if (m.indexOf('audio/') === 0) return 'audio'
  if (m.indexOf('video/') === 0) return 'video'
  if (m === 'application/pdf') return 'pdf'
  if (m.indexOf('text/') === 0 || m === 'application/json') return 'text'
  return 'file'
}

/** The short word under the icon: "mp3", "pdf", "json" — what a person would
 *  call it, taken from the mime rather than from a filename we do not have. */
function label(mime) {
  const tail = String(mime || '').split('/')[1] || 'file'
  return tail.replace(/^x-/, '').replace(/[+;].*$/, '').slice(0, 8)
}

function thumbFor(a) {
  const kind = kindOf(a.mime)
  if (kind === 'image') return '<img class="thumb" loading="lazy" src="/asset/' + a.id + '" alt="">'
  // A video really can show itself; everything else gets its symbol and its type.
  if (kind === 'video') return '<video class="thumb" muted preload="metadata" src="/asset/' + a.id + '"></video>'
  return '<span class="thumb glyph">' + (ICONS[kind] || ICONS.file) +
    '<span>' + esc(label(a.mime)) + '</span></span>'
}

/* The small version of thumbFor, for the Overview strip. What a file is decides
   how it is drawn: only an image is an image. */
function stripThumb(a) {
  const kind = kindOf(a.mime)
  if (kind === 'image') return '<img loading="lazy" src="/asset/' + a.id + '" alt="">'
  if (kind === 'video') return '<video muted preload="metadata" src="/asset/' + a.id + '"></video>'
  return '<span class="gl">' + (ICONS[kind] || ICONS.file) + '<span>' + esc(label(a.mime)) + '</span></span>'
}

function cardTags(a) {
  const t = a.tags || []
  if (!t.length) return ''
  return '<span class="tgs">' + t.slice(0, 2).map(x => '<span class="tg">' + esc(x) + '</span>').join('') +
    (t.length > 2 ? '<span class="tg">+' + (t.length - 2) + '</span>' : '') + '</span>'
}

function assetCard(a) {
  const what = a.description
    ? '<b>' + esc(a.description) + '</b>'
    : '<b class="none">No description yet</b>'
  const on = picked.has(a.id)
  return '<div class="tile' + (on ? ' on' : '') + '">' +
    '<input class="pick" type="checkbox" data-pick="' + esc(a.id) + '"' + (on ? ' checked' : '') +
    ' aria-label="Select this asset">' +
    '<button class="asset" data-asset="' + esc(a.id) + '">' + thumbFor(a) +
    '<span class="cap">' + what +
    '<span>' + (a.width ? a.width + '×' + a.height : kb(a.bytes)) + ' · ' + ago(a.createdAt) + '</span>' +
    cardTags(a) + '</span></button></div>'
}

/* ------------------------------------------------------ one workflow --- */

const ACTION_WORDS = {
  navigate: 'Open the page',
  click: 'Click it',
  type: 'Type text into it',
  select: 'Choose an option',
  check: 'Tick it',
  uncheck: 'Untick it',
  key: 'Press a key',
  scroll: 'Scroll to it',
  manual: 'Stop and hand over the keyboard',
}

function actionWords(step) {
  if (step.kind === 'capture') {
    if (step.capture && step.capture.from === 'placeholder') return 'Capture its placeholder'
    return (step.capture && step.capture.as) === 'text' ? 'Capture its text' : 'Capture the image or file it holds'
  }
  if (step.kind === 'wait') return step.note && step.note.indexOf('to go') > 0 ? 'Wait until it goes away' : 'Wait until it appears'
  if (step.kind === 'type' && step.valueMode === 'static' && step.sampleValue === '') return 'Clear it'
  return ACTION_WORDS[step.kind] || step.kind
}

/** Which step's value is open for editing, by id. */
let editingStep = null
/** Whether the description on the open workflow page is being edited. */
let editingDesc = false
/** Whether the page's overflow menu is open. Held here because the page is
 *  redrawn underneath it. */
/* Line icons, one per kind of step and one per page action. */
const SI = {
  navigate: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>',
  click: '<path d="m5 3 14 7-6 2-2 6z"/>',
  type: '<path d="M5 7V5h14v2M12 5v14M9 19h6"/>',
  select: '<rect x="3.5" y="5" width="17" height="14" rx="3"/><path d="m8.5 11 3.5 3.5 3.5-3.5"/>',
  check: '<rect x="4" y="4" width="16" height="16" rx="4"/><path d="m8.5 12.2 2.4 2.4 4.6-5"/>',
  uncheck: '<rect x="4" y="4" width="16" height="16" rx="4"/><path d="M8.5 12h7"/>',
  upload: '<path d="M12 16V4m0 0L8 8m4-4 4 4M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3"/>',
  key: '<rect x="3" y="6" width="18" height="12" rx="3"/><path d="M7 10h.01M11 10h.01M15 10h.01M8 14h8"/>',
  scroll: '<path d="M12 3v18m0-18L8.5 6.5M12 3l3.5 3.5M12 21l-3.5-3.5M12 21l3.5-3.5"/>',
  wait: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  capture: '<path d="M12 4v11m0 0-4-4m4 4 4-4M4 19h16"/>',
  manual: '<path d="M8 12V6.5a1.5 1.5 0 0 1 3 0V11m0-.5V5a1.5 1.5 0 0 1 3 0v6m0-3a1.5 1.5 0 0 1 3 0v5.5a6.5 6.5 0 0 1-6.5 6.5h-.8a6 6 0 0 1-5-2.7l-2.4-3.7a1.5 1.5 0 0 1 2.5-1.6L8 14"/>',
  play: '<path d="M7 4.5v15l12-7.5z"/>',
  power: '<path d="M12 3v8M6.3 6.7a8 8 0 1 0 11.4 0"/>',
  edit: '<path d="M4 20h4L19 9a2.1 2.1 0 0 0-3-3L5 17z"/><path d="m14 7 3 3"/>',
  trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/>'
}
const svg = (k) => '<svg viewBox="0 0 24 24" aria-hidden="true">' + (SI[k] || SI.click) + '</svg>'

/* A step as the sentence it is: what it does, then what it does it to. */
const STEP_VERBS = {
  navigate: 'Open', click: 'Click', type: 'Type into', select: 'Choose in', check: 'Tick',
  uncheck: 'Untick', upload: 'Upload to', key: 'Press', scroll: 'Scroll to', wait: 'Wait for',
  capture: 'Capture', manual: 'Hand over'
}

function stepSentence(step) {
  let verb = STEP_VERBS[step.kind] || step.kind
  let target = step.target || (step.kind === 'navigate' ? 'the page' : '')
  let tail = ''
  if (step.kind === 'type' && step.valueMode === 'static' && step.sampleValue === '') verb = 'Clear'
  if (step.kind === 'wait') {
    verb = step.note && step.note.indexOf('to go') > 0 ? 'Wait until it goes away' : 'Wait until it appears'
  }
  if (step.kind === 'capture') {
    const as = step.capture && step.capture.as
    const from = step.capture && step.capture.from
    tail = from === 'placeholder' ? 'its placeholder' : as === 'text' ? 'its text' : 'image or file'
  }
  return '<span class="st-verb">' + esc(verb) + '</span>' +
    '<span class="st-target">' + esc(target) + (tail ? ' <i>(' + tail + ')</i>' : '') + '</span>'
}

function renderWorkflowPage() {
  const host = $('workflow-one')
  const w = (latest.workflows || []).filter(x => x.name === openWorkflow)[0]
  if (!w) {
    return paint(host, '<div class="empty"><b>No workflow called ' + esc(openWorkflow || '') + '</b>' +
      'It may belong to another project, or it may have been deleted.</div>')
  }

  const health = w.health || { steps: [], summary: '', state: 'unknown' }
  const byStep = {}
  for (const s of health.steps || []) byStep[s.stepId] = s
  const list = w.stepList || []

  const steps = list.map((step, i) => {
    const h = byStep[step.id]
    const tone = h && (h.state === 'fragile' ? 'bad' : h.state === 'degraded' ? 'warn' : '')
    let value = ''
    if (step.kind === 'type' || step.kind === 'select') {
      value = editingStep === step.id ? stepEditor(w, step) : stepValue(step)
    }
    // Offered only while there is more than one: a workflow with no steps is
    // not a workflow, and a control that always refuses teaches people to stop
    // reading controls.
    const drop = list.length > 1
      ? '<button class="btn danger step-drop" data-drop-step="' + esc(step.id) + '" ' +
        'data-drop-name="' + esc(w.name) + '" data-drop-what="' + esc(actionWords(step)) +
        (step.target ? ' - ' + esc(step.target) : '') + '" aria-label="Remove step ' + (i + 1) + '">Remove</button>'
      : ''
    // Said only when there is something to say. A step that matches on what it
    // was recorded with is the normal case and does not announce itself.
    const note = tone
      ? '<p class="st-note ' + tone + '">' + esc(String(h.detail).split('. ')[0].split(' ').join(' ').replace(/[.]$/, '')) + '. Repoint it from the popup.</p>'
      : ''
    return '<li class="' + tone + '"><span class="st-node" aria-hidden="true">' + svg(step.kind) + '</span>' +
      '<div class="st-line">' + stepSentence(step) + drop + '</div>' + value + note + '</li>'
  }).join('')

  // What the page says about its own state, in one line.
  const st = health.state
  let dot = '', lead = '', rest = ''
  if (w.status === 'draft') { dot = 'pending'; lead = 'Draft'; rest = 'Not available to agents until you activate it.' }
  else if (w.status === 'disabled') { dot = 'off'; lead = 'Off'; rest = 'Hidden from agents and will not run.' }
  else if (st === 'fragile') { dot = 'fragile'; lead = 'Fragile'; rest = health.summary }
  else if (st === 'degraded') { dot = 'degraded'; lead = 'Degrading'; rest = health.summary }
  else if (st === 'ok') { dot = 'ok'; lead = 'Healthy' }
  else { lead = 'Not run yet' }

  const name = esc(w.name)
  const actions =
    (w.status === 'draft' ? '<button class="btn primary lg" data-activate="' + name + '">Activate</button>' : '') +
    (w.status === 'disabled' ? '<button class="btn primary lg" data-status="active" data-name="' + name + '">Enable</button>' : '') +
    (w.status !== 'disabled'
      ? '<button class="btn lg' + (w.status === 'active' ? ' primary' : '') + '" data-test="' + name + '">' + svg('play') + 'Test run</button>'
      : '') +
    (w.status === 'active'
      ? '<button class="btn lg icon" data-status="disabled" data-name="' + name + '" data-tip="Disable" aria-label="Disable">' + svg('power') + '</button>'
      : '') +
    '<button class="btn lg icon danger" data-delete="' + name + '" data-tip="Delete" aria-label="Delete workflow">' + svg('trash') + '</button>'

  const passes = (w.inputs || []).length
    ? (w.inputs || []).map(i => '<code>' + esc(i.name) + '</code>').join(' ')
    : '<span style="color:var(--faint)">Nothing</span>'

  const lede = editingDesc
    ? '<div class="field" style="margin-top:18px"><textarea id="wf-desc" placeholder="Generates one illustration from a full prompt">' +
      esc(w.description) + '</textarea></div>' +
      '<p class="hint">Your agent reads this to decide when to use it.</p>' +
      '<div class="actions" style="display:flex;gap:8px;margin-top:10px">' +
      '<button class="btn primary" data-save-desc="' + esc(w.name) + '">Save</button>' +
      '<button class="btn" data-cancel-desc="1">Cancel</button></div>'
    : (w.description
        ? '<p class="wd-lede wf-desc">' + esc(w.description) + '</p>'
        : '<p class="wd-lede wf-desc none">Not described yet.</p>') +
      '<button class="linkbtn" style="margin-top:8px" data-edit-desc="1">' +
      (w.description ? 'Edit description' : 'Add a description') + '</button>'

  const tone = dot === 'ok' || dot === 'degraded' || dot === 'fragile' || dot === 'pending' ? dot : ''
  paint(host,
    '<div class="wd">' +
    '<button class="back" data-goto="workflows">&larr; Workflows</button>' +
    '<div class="wd-grid"><div class="wd-hero">' +
    '<div class="wd-top"><div class="wd-title"><span class="mono-tile lg ' + tone + '" aria-hidden="true">' +
    esc(monoOf(w)) + '</span><div style="min-width:0"><h2 class="wd-name">' + esc(w.name) + '</h2>' +
    '<p class="wd-state">' + (dot ? '<span class="wl-dot ' + dot + '"></span>' : '') +
    '<span><b>' + lead + '</b>' + (rest ? ' ' + esc(rest) : '') + '</span></p>' +
    (w.runs && w.runs.total ? '<p class="wd-runs">' + runStrip(w.runs) + '</p>' : '') + '</div></div>' +
    '<div class="wd-actions">' + actions + '</div></div>' +
    '<div style="margin-top:26px">' + lede + '</div></div>' +
    '<aside class="wd-aside"><dl class="wd-facts">' +
    '<div><dt>Runs on</dt><dd>' + esc((w.origins || []).join(', ')) + '</dd></div>' +
    '<div><dt>The agent passes</dt><dd>' + passes + '</dd></div>' +
    '<div><dt>Produces</dt><dd>' + esc(w.produces === 'none' ? 'Nothing' : w.produces) + '</dd></div>' +
    // A property of how the whole workflow runs, not of any one step in it.
    '<div><dt>Pause between steps</dt><dd><span class="delay"><input id="wf-delay" type="number" min="1" step="0.5" value="' +
    ((w.stepDelayMs || 1000) / 1000) + '" aria-label="Seconds to pause between steps"><span>s</span>' +
    '<button class="btn" data-save-delay="' + esc(w.name) + '">Save</button></span></dd></div>' +
    '</dl></aside>' +
    '<div class="wd-body"><h3 class="wd-steps-head">Steps <span>' + list.length + '</span></h3>' +
    (steps ? '<div class="steps-card"><ol class="steps">' + steps + '</ol></div>' : '<div class="empty">This workflow has no steps.</div>') +
    '</div></div></div>')
}

/* ------------------------------------------------------- projects --- */

function projChips(c) {
  const parts = []
  if (c.workflows) parts.push(plural(c.workflows, 'workflow'))
  if (c.assets) parts.push(plural(c.assets, 'asset'))
  if (c.jobs) parts.push(plural(c.jobs, 'run'))
  return parts.length
    ? parts.map(x => '<span class="chip">' + x + '</span>').join('')
    : '<span class="chip">Empty</span>'
}

function projCard(p, here) {
  const isHere = here && p.id === here.id
  // Settings are an admin's: a user's card is a place to switch to, not a door to them.
  const admin = p.role === 'admin'
  return '<div class="wl-row"' + (admin ? ' role="link" tabindex="0" data-open-project="' + esc(fullName(p)) + '"' : '') + '>' +
    '<div class="wl-top"><span class="mono-tile ' + (isHere ? 'pending' : '') + '" aria-hidden="true">' +
    esc(String(p.name.charAt(0) || '?').toUpperCase()) + '</span>' +
    '<div class="wl-main"><span class="wl-name">' + esc(p.name) + '</span>' +
    '<span class="wl-site">' + esc(fullName(p)) + '</span></div>' +
    (isHere ? '<span class="pill go">Showing</span>' : '') + '<span class="chip">' + (admin ? 'Admin' : 'User') + '</span></div>' +
    (p.note ? '<p class="wl-desc">' + esc(p.note) + '</p>' : '<p class="wl-desc none">No note</p>') +
    '<div class="wl-foot">' + projChips(p.contents) +
    (isHere ? '' : '<button class="btn sm" data-switch="' + esc(p.id) + '">Switch to</button>') +
    '</div></div>'
}

/** What is ticked on the export card. Held here because the page is redrawn
 *  under it on every state frame. */
const PSEL = { workflows: true, assets: true, stats: true, values: false }
let exportingProject = null
let editingNote = false

function exportChoice(p) {
  const c = p.contents
  return {
    workflows: PSEL.workflows && c.workflows > 0,
    assets: PSEL.assets && c.assets > 0,
    stats: PSEL.stats && c.finishedRuns > 0,
  }
}

function renderProjectPage() {
  const host = $('project-one')
  const p = shownProject()
  if (!p) {
    return paint(host, '<div class="empty"><b>No project called ' + esc(openProject || '') + '</b>' +
      'It may have been deleted or renamed.</div>')
  }
  // Project settings are for admins. The daemon refuses every route behind this
  // page as well; this only stops a user being shown a page of refusals.
  if (p.role !== 'admin') {
    return paint(host, '<div class="empty"><b>Project settings are for admins</b>' +
      'You can use everything else in ' + esc(p.name) + '. Ask one of its admins if something here needs changing.</div>')
  }
  if (peopleFor !== p.id) { peopleFor = p.id; people = null; pendingInv = null; newInvite = null; loadPeople(p.id) }
  const here = latest.activeProject
  const isHere = here && here.id === p.id
  const c = p.contents
  const empty = c.workflows + c.jobs + c.assets + c.drafts === 0
  const canDelete = !isHere && empty && latest.projects.length > 1
  const id = esc(p.id)
  const sel = exportChoice(p)
  const any = sel.workflows || sel.assets || sel.stats

  const why = isHere ? 'Switch to another project to delete this one'
    : !empty ? 'Only an empty project can be deleted' : 'Delete project'
  const actions =
    (isHere ? '' : '<button class="btn primary lg" data-switch="' + id + '">Switch to</button>') +
    '<button class="btn lg icon" data-rename="' + id + '" data-tip="Rename" aria-label="Rename project">' + svg('edit') + '</button>' +
    '<button class="btn lg icon danger" ' + (canDelete ? 'data-delproj="' + id + '"' : 'disabled aria-disabled="true"') +
    ' data-tip="' + why + '" aria-label="Delete project">' + svg('trash') + '</button>'

  const lede = editingNote
    ? '<div class="field"><textarea id="proj-note" maxlength="500" placeholder="What this project is for">' + esc(p.note || '') + '</textarea></div>' +
      '<div class="actions" style="display:flex;gap:8px;margin-top:10px">' +
      '<button class="btn primary" data-save-note="' + id + '">Save</button>' +
      '<button class="btn" data-cancel-note="1">Cancel</button></div>'
    : (p.note ? '<p class="wd-lede wf-desc">' + esc(p.note) + '</p>' : '<p class="wd-lede wf-desc none">No note.</p>') +
      '<button class="linkbtn" style="margin-top:8px" data-edit-note="1">' + (p.note ? 'Edit note' : 'Add a note') + '</button>'

  const row = (key, label, n, detail) => {
    const off = !n
    return '<label class="xp-row' + (off ? ' off' : '') + '"><input type="checkbox" data-xsel="' + key + '"' +
      (PSEL[key] && !off ? ' checked' : '') + (off ? ' disabled' : '') + '>' +
      '<span>' + label + '</span><span class="xp-n">' + (off ? 'None' : detail) + '</span></label>'
  }
  const values = sel.workflows
    ? '<label class="xp-row sub"><input type="checkbox" data-xsel="values"' + (PSEL.values ? ' checked' : '') + '>' +
      '<span>Include typed text</span>' +
      (PSEL.values ? '<span class="xp-warn">Passwords and keys typed while recording go into the file.</span>' : '') + '</label>'
    : ''

  const facts = [
    ['Created', new Date(p.createdAt).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })],
    ['Workflows', c.workflows],
    ['Runs', c.jobs],
    ['Assets', c.assets + (c.assetBytes ? ' &middot; ' + kb(c.assetBytes) : '')],
  ]
  if (c.drafts) facts.push(['Recordings', c.drafts])

  paint(host,
    '<div class="wd">' +
    '<button class="back" data-goto="projects">&larr; Projects</button>' +
    '<div class="wd-grid"><div class="wd-hero">' +
    '<div class="wd-top"><div class="wd-title"><span class="mono-tile lg ' + (isHere ? 'pending' : '') + '" aria-hidden="true">' +
    esc(String(p.name.charAt(0) || '?').toUpperCase()) + '</span><div style="min-width:0"><h2 class="wd-name">' + esc(p.name) + '</h2>' +
    '<p class="wd-state">' + (isHere ? '<span class="wl-dot pending"></span><span><b>Showing</b> The dashboard and the extension are on this project.</span>'
      : '<span>' + esc(fullName(p)) + '</span>') + '</p></div></div>' +
    '<div class="wd-actions">' + actions + '</div></div>' +
    '<div style="margin-top:26px">' + lede + '</div></div>' +
    '<aside class="wd-aside"><dl class="wd-facts rows">' +
    facts.map(f => '<div><dt>' + f[0] + '</dt><dd>' + f[1] + '</dd></div>').join('') + '</dl></aside>' +
    '<div class="wd-body"><h3 class="wd-steps-head">Export</h3>' +
    (c.workflows + c.assets + (c.finishedRuns || 0) === 0
      ? '<p class="wd-lede wf-desc none">Nothing to export yet.</p>'
      : '<div class="xp">' +
    row('workflows', 'Workflows', c.workflows, c.workflows) + values +
    row('assets', 'Assets', c.assets, c.assets + ' &middot; ' + kb(c.assetBytes || 0)) +
    row('stats', 'Run history', c.finishedRuns, plural(c.finishedRuns || 0, 'run')) +
    '<div class="xp-foot"><button class="btn primary lg" data-export="' + id + '"' +
    (any && exportingProject !== p.id ? '' : ' disabled') + '>' + svg('capture') +
    (exportingProject === p.id ? 'Preparing' : 'Download') + '</button></div>' +
    '</div>') +
    peopleHtml(p) + archiveHtml(p) +
    '</div></div></div>')
}

/* ---------------------------------------------------------- people --- */

/* Held between renders: the page is redrawn under an open invite on every frame. */
let peopleFor = null
let people = null
let pendingInv = null
let newInvite = null
let inviteRole = 'user'
let qaSites = null
let qaSitesErr = ''

async function loadPeople(pid) {
  try {
    const m = await post('/api/members.list', { projectId: pid })
    const i = await post('/api/invites.list', { projectId: pid })
    if (peopleFor !== pid) return
    people = m.members
    pendingInv = i.invites
    qaSites = (await post('/api/qa.domains.get', { projectId: pid })).sites
  } catch (err) {
    people = null
    pendingInv = null
    qaSites = null
  }
  if (currentTab === 'project') renderProjectPage()
}

document.addEventListener('change', async (e) => {
  if (e.target.id === 'invite-role') { inviteRole = e.target.value; return }
  const sel = e.target.closest ? e.target.closest('[data-member-role]') : null
  if (!sel) return
  try {
    await post('/api/members.setRole', { projectId: sel.dataset.project, accountId: sel.dataset.memberRole, role: sel.value })
    said('Role changed')
  } catch (err) { tell('Could not change it', err.message) }
  // Whatever happened, show what is true now: a refused change must not leave the old choice looking made.
  await loadPeople(sel.dataset.project)
})

/* Kept across a redraw, like the role. */
let inviteEmail = ''
document.addEventListener('input', (e) => { if (e.target.id === 'invite-email') inviteEmail = e.target.value })

function roleOptions(current) {
  const label = { admin: 'Admin', user: 'User', reporter: 'Reporter' }
  return ['admin', 'user', 'reporter'].map(r =>
    '<option value="' + r + '"' + (r === current ? ' selected' : '') + '>' + label[r] + '</option>').join('')
}

function peopleHtml(p) {
  const head = '<h3 class="wd-steps-head" style="margin-top:34px">People <span>' + (people ? people.length : '') + '</span></h3>' +
    '<p class="wd-lede wf-desc">Admins can open this page. Users can use everything else in the project. Reporters can only file tickets from the sites below and follow their own, which is what to give a customer or a tester.</p>'
  if (!people) return head + '<p class="wd-lede wf-desc none">Loading</p>'
  const me = latest.me ? latest.me.id : null
  const rows = people.map(m =>
    '<div class="pp-row"><div class="pp-who"><b>' + esc(m.name) + (m.id === me ? ' (you)' : '') + '</b><span>' + esc(m.email) + '</span></div>' +
    (m.owner ? '<span class="chip">Owner</span></div>' : '<select class="pp-role" data-member-role="' + esc(m.id) + '" data-project="' + esc(p.id) + '" aria-label="Role of ' + esc(m.name) + '">' + roleOptions(m.role) + '</select>' +
    '<button class="btn sm danger" data-member-remove="' + esc(m.id) + '" data-member-name="' + esc(m.name) + '" data-project="' + esc(p.id) + '">Remove</button></div>')).join('')
  const pending = (pendingInv || []).map(i =>
    '<div class="pp-row"><div class="pp-who"><b>Invite link for ' + (i.role === 'admin' ? 'an admin' : i.role === 'reporter' ? 'a reporter' : 'a user') + '</b>' +
    '<span>Expires ' + new Date(i.expiresAt).toLocaleDateString() + (i.email ? ' &middot; ' + esc(i.email) : '') + (i.createdBy ? ' &middot; made by ' + esc(i.createdBy) : '') + '</span></div>' +
    '<button class="btn sm" data-invite-revoke="' + esc(i.id) + '" data-project="' + esc(p.id) + '">Revoke</button></div>').join('')
  const fresh = newInvite && newInvite.project === p.id
    ? '<div class="pp-link"><span>Send this link. It works once, and it is not shown again.</span><code>' + esc(newInvite.url) + '</code>' +
      '<div><button class="btn sm primary" data-invite-copy="1">Copy link</button> <button class="btn sm" data-invite-done="1">Done</button></div></div>'
    : ''
  return head + '<div class="pp">' + rows + '</div>' +
    (pending ? '<h4 class="wd-steps-head" style="margin-top:22px;font-size:13px">Invites waiting</h4><div class="pp">' + pending + '</div>' : '') +
    '<div class="pp-new"><select class="pp-role" id="invite-role" aria-label="Role for the invite">' + roleOptions(inviteRole) + '</select>' +
    (mailOn ? '<input class="pp-email" id="invite-email" type="email" placeholder="Email" aria-label="Email to invite" value="' + esc(inviteEmail) + '">' +
      '<button class="btn primary" data-invite-mail="' + esc(p.id) + '">Send invite</button>' : '') +
    '<button class="btn" data-invite-new="' + esc(p.id) + '">Create invite link</button></div>' + fresh + qaSitesHtml(p)
}

/* The sites a team tests. On these, anyone with the extension who is in the project sees the round
   ticket button. It is a list and nothing else: the person allows each one in their own browser. */
function qaSitesHtml(p) {
  const head = '<h3 class="wd-steps-head" style="margin-top:34px">Sites for tickets <span>' + (qaSites ? qaSites.length : '') + '</span></h3>' +
    '<p class="wd-lede wf-desc">On these sites the extension shows a round button for filing a ticket about the page. ' +
    'A host such as app.example.com, *.example.com for every subdomain, or localhost:3000. Each person allows the site once, from the extension.</p>' +
    '<p class="wd-lede wf-desc">Several projects can share a site. Add the part that is this one, such as example.com/admin, and tickets from there start on this project.</p>'
  if (!qaSites) return head
  const rows = qaSites.map(d =>
    '<div class="pp-row"><div class="pp-who"><b>' + esc(d) + '</b></div>' +
    '<button class="btn sm" data-qa-remove="' + esc(d) + '" data-project="' + esc(p.id) + '" aria-label="Remove ' + esc(d) + '">Remove</button></div>').join('')
  return head + '<div class="pp">' + (rows || '<p class="wd-lede wf-desc none">None yet.</p>') + '</div>' +
    '<div class="pp-new"><input class="pp-role" id="qa-site" type="text" placeholder="app.example.com" autocomplete="off" aria-label="A site to add">' +
    '<button class="btn" data-qa-add="' + esc(p.id) + '">Add site</button></div>' +
    (qaSitesErr ? '<p class="wd-lede wf-desc" role="alert" style="color:var(--bad,#dc2626)">' + esc(qaSitesErr) + '</p>' : '')
}

/* Finished tickets leave the board by themselves. Whether, and after how long, is the project's. */
function archiveHtml(p) {
  const on = p.archiveDays > 0
  return '<h3 class="wd-steps-head" style="margin-top:34px">Ticket archive</h3>' +
    '<p class="wd-lede wf-desc">Tickets in a finished column, such as Done or Closed, move off the board into the archive.</p>' +
    '<div class="pp-new"><label style="display:flex;gap:8px;align-items:center"><input type="checkbox" id="arch-on" data-project="' + esc(p.id) + '"' + (on ? ' checked' : '') + '> Archive finished tickets</label>' +
    (on ? '<label style="display:flex;gap:8px;align-items:center">after <input class="pp-role" id="arch-days" data-project="' + esc(p.id) + '" type="number" min="1" max="365" step="1" style="width:76px" value="' + p.archiveDays + '"> days</label>' : '') + '</div>'
}

document.addEventListener('change', async (e) => {
  const id = e.target.id
  if (id !== 'arch-on' && id !== 'arch-days') return
  const p = latest.projects.filter(x => x.id === e.target.dataset.project)[0]
  try {
    const days = id === 'arch-on' ? (e.target.checked ? 7 : 0) : Number(e.target.value)
    if (id === 'arch-days' && !days) throw new Error('Give a number of days from 1 to 365, or untick the box to stop archiving.')
    const saved = (await post('/api/projects.setArchive', { id: p.id, days })).project
    const now = latest.projects.filter(x => x.id === p.id)[0]
    if (now) now.archiveDays = saved.archiveDays
  } catch (err) {
    // What is on screen is what is saved, so a refused number goes back.
    $('project-one')._painted = null
    tell('Not changed', err.message)
  }
  renderProjectPage()
})

async function saveQaSites(pid, next) {
  qaSitesErr = ''
  try { qaSites = (await post('/api/qa.domains.set', { projectId: pid, sites: next })).sites }
  catch (err) { qaSitesErr = err.message }
  renderProjectPage()
}

async function downloadProject(id) {
  const p = (latest.projects || []).filter(x => x.id === id)[0]
  if (!p) return
  const sel = exportChoice(p)
  const q = new URLSearchParams({
    project: p.id, workflows: sel.workflows ? '1' : '0', assets: sel.assets ? '1' : '0',
    stats: sel.stats ? '1' : '0', values: sel.workflows && PSEL.values ? '1' : '0',
  })
  exportingProject = id
  renderProjectPage()
  try {
    const res = await request('/project.zip?' + q)
    if (!res.ok) {
      let m = res.statusText
      try { m = (await res.json()).error } catch (e) {}
      return tell('Could not export', m)
    }
    const name = (/filename="([^"]+)"/.exec(res.headers.get('content-disposition') || '') || [])[1] || 'atelier-project.zip'
    const url = URL.createObjectURL(await res.blob())
    const a = document.createElement('a')
    a.href = url
    a.download = name
    document.body.appendChild(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 4000)
  } catch (err) {
    tell('Could not export', err.message)
  } finally {
    exportingProject = null
    renderProjectPage()
  }
}

/* The import dialog: read the file first, say what is in it, then ask. */
async function sendPack(file, mode, extra) {
  const q = new URLSearchParams(Object.assign({ mode: mode }, extra || {}))
  const res = await request('/project-import?' + q, { method: 'POST', body: file })
  const out = await res.json()
  if (!res.ok) throw new Error(out.error || res.statusText)
  return out
}

async function openImport(file) {
  let info
  try { info = (await sendPack(file, 'inspect')).pack }
  catch (err) { return tell('Could not read that file', err.message) }

  const inc = info.includes, n = info.counts
  const row = (key, label, have, detail) =>
    '<label class="xp-row' + (have ? '' : ' off') + '"><input type="checkbox" data-isel="' + key + '"' +
    (have ? ' checked' : ' disabled') + '><span>' + label + '</span><span class="xp-n">' + (have ? detail : 'Not in this file') + '</span></label>'
  $('imp-card').innerHTML = '<h3>Import project</h3>' +
    '<div class="imp-file"><span>' + esc(file.name) + '</span><span>' + kb(file.size) + '</span></div>' +
    '<input id="imp-name" value="' + esc(info.suggestedName) + '" aria-label="Project name">' +
    '<div class="imp-list">' +
    row('workflows', 'Workflows', inc.workflows && n.workflows > 0, n.workflows) +
    row('assets', 'Assets', inc.assets && n.assets > 0, n.assets + ' &middot; ' + kb(info.assetBytes)) +
    row('stats', 'Run history', inc.stats && n.runs > 0, plural(n.runs, 'run')) + '</div>' +
    (inc.workflows ? '<p class="imp-note">Workflows arrive as drafts' +
      (info.includesRecordedValues ? ', with the text typed while recording.' : ', without the text typed while recording.') + '</p>' : '') +
    (info.notes || []).map(x => '<p class="imp-note">' + esc(x) + '</p>').join('') +
    '<div class="actions"><button class="btn primary" id="imp-go">Import</button>' +
    '<button class="btn" id="imp-stop">Cancel</button></div>'
  const checked = (k) => { const el = document.querySelector('[data-isel="' + k + '"]'); return !!el && el.checked && !el.disabled }
  // Run history is a run of a workflow: without the workflows it has nowhere to go.
  const sync = () => {
    const st = document.querySelector('[data-isel="stats"]')
    if (!st) return
    const ok = inc.stats && n.runs > 0 && checked('workflows')
    st.disabled = !ok
    if (!ok) st.checked = false
    st.closest('.xp-row').classList.toggle('off', !ok)
  }
  $('imp-card').onchange = sync
  sync()
  $('imp-stop').onclick = () => $('imp').close()
  $('imp-go').onclick = async () => {
    const w = checked('workflows'), a = checked('assets'), s = checked('stats')
    if (!w && !a) return tell('Nothing to import', 'Choose workflows or assets.')
    $('imp-go').disabled = true
    $('imp-go').textContent = 'Importing'
    try {
      const r = await sendPack(file, 'import', {
        workflows: w ? '1' : '0', assets: a ? '1' : '0', stats: s ? '1' : '0', name: $('imp-name').value.trim(),
      })
      $('imp').close()
      goProject(r.project)
      const said = (r.needValues || []).map(v => v.workflow + ' needs a value for: ' + v.steps.join(', ') + '.').concat(r.notes || [])
      if (said.length) tell('Imported', (w ? 'Workflows are drafts. Read each one, then activate it. ' : '') + said.join(' '))
    } catch (err) {
      $('imp-go').disabled = false
      $('imp-go').textContent = 'Import'
      tell('Could not import', err.message)
    }
  }
  $('imp').showModal()
}

function stepValue(step) {
  const edit = '<button class="linkbtn st-edit-link" data-edit="' + esc(step.id) + '">Edit value</button>'
  if (step.valueMode === 'dynamic') {
    return '<div class="step-val dyn"><code>{{' + esc(step.inputName || '') + '}}</code> is filled in by the agent</div>' +
      (step.sampleValue ? '<p class="step-sample">Test runs type: ' + esc(step.sampleValue) + '</p>' : '') + edit
  }
  const body = step.sampleValue === undefined || step.sampleValue === null
    ? '<div class="step-val none">No value yet</div>'
    : step.sampleValue === ''
    ? '<div class="step-val none">Empties the field</div>'
    : '<div class="step-val">' + esc(step.sampleValue || '') + '</div>'
  return body + edit
}

/* Held between renders, because the live stream redraws this page underneath
   whatever is being typed into it. */
let editMode = null

function stepEditor(w, step) {
  const mode = editMode || step.valueMode || 'static'
  return '<div class="step-edit">' +
    '<div class="seg">' +
    '<button data-mode="static" aria-pressed="' + (mode === 'static') + '">Always this</button>' +
    '<button data-mode="dynamic" aria-pressed="' + (mode === 'dynamic') + '">The agent supplies it</button>' +
    '</div>' +
    '<div class="field"><label for="sv">' +
    (mode === 'dynamic' ? 'What a test run types' : 'Text to type') + '</label>' +
    '<textarea id="sv">' + esc(step.sampleValue || '') + '</textarea></div>' +
    (mode === 'dynamic'
      ? '<div class="field"><label for="iv">The agent passes it as</label>' +
        '<input id="iv" value="' + esc(step.inputName || '') + '"></div>'
      : '<p class="hint">Never shown to the agent, and not one of the inputs.</p>') +
    '<div class="actions" style="display:flex;gap:8px">' +
    '<button class="btn primary" data-save-step="' + esc(step.id) + '" data-wf="' + esc(w.name) + '">Save</button>' +
    '<button class="btn" data-cancel-step="1">Cancel</button></div></div>'
}

/* ------------------------------------------------------------- asks --- */

/* What is typed into an answer box, kept here so the redraw the live stream causes
   writes it back rather than emptying the box. */
const askDrafts = {}
const askErrors = {}

function askCard(a) {
  const options = (a.options || []).map(o =>
    '<button class="btn primary" data-ask="' + esc(a.id) + '" data-answer="' + esc(o) + '">' + esc(o) + '</button>').join('')
  return '<div class="wf" style="margin-bottom:14px;border-color:var(--accent)"><div class="wf-top">' +
    '<span class="wf-name" style="cursor:default">' + esc(a.title) + '</span>' +
    '<span class="tag warn">' + (a.kind === 'permission' ? 'permission' : 'asks you') + '</span></div>' +
    '<p class="wf-desc">' + esc(a.project) + ' &middot; ' + esc(ago(a.createdAt)) + '</p>' +
    (a.detail ? '<pre class="ask-detail">' + esc(a.detail) + '</pre>' : '') +
    '<div class="ask-actions">' + options +
    '<input class="ask-input" data-ask-input="' + esc(a.id) + '" placeholder="Or write an answer" value="' + esc(askDrafts[a.id] || '') + '">' +
    '<button class="btn" data-ask="' + esc(a.id) + '" data-send="1">Send</button></div>' +
    (askErrors[a.id] ? '<p class="ask-err">' + esc(askErrors[a.id]) + '</p>' : '') + '</div>'
}

$('attention').addEventListener('input', (e) => {
  const id = e.target.getAttribute && e.target.getAttribute('data-ask-input')
  if (id) askDrafts[id] = e.target.value
})
$('attention').addEventListener('keydown', (e) => {
  const id = e.target.getAttribute && e.target.getAttribute('data-ask-input')
  if (id && e.key === 'Enter') answerAsk(id, e.target.value)
})
$('attention').addEventListener('click', (e) => {
  const b = e.target.closest && e.target.closest('[data-ask]')
  if (!b) return
  const id = b.getAttribute('data-ask')
  answerAsk(id, b.hasAttribute('data-send') ? (askDrafts[id] || '') : b.getAttribute('data-answer'))
})

async function answerAsk(id, answer) {
  if (!String(answer || '').trim()) return
  try {
    await post('/api/asks.answer', { id, answer })
    delete askDrafts[id]; delete askErrors[id]
  } catch (err) {
    askErrors[id] = err.message
    if (latest) render(latest)
  }
}

/* ----------------------------------------------------- notifications --- */

/* What agents told this person about tickets they filed, in any of their projects: so it is in the
   header, with the other things that are not one project's. Opening one opens its ticket, and a
   ticket on screen is what marks them read, however it was reached. */
const unreadNotices = () => ((latest && latest.notifications) || []).filter(n => !n.read)

function renderNotices() {
  const all = latest.notifications || [], n = unreadNotices().length
  setBadge('notifications', n, '')
  $('tab-notifications').setAttribute('aria-label', n ? 'Notifications, ' + n + ' unread' : 'Notifications')
  $('nt-bar').hidden = !n
  // What is being written survives a redraw, as in a ticket's own box.
  const box = $('nt-say')
  if (box && answering) Object.assign(answering, { text: box.value, from: box.selectionStart, to: box.selectionEnd, on: document.activeElement === box })
  const foot = (x) => answering && answering.id === x.id
    ? '<form id="nt-answer"><textarea id="nt-say" class="tk-say" rows="3" maxlength="20000" placeholder="Reply to ' + esc(x.by) + '" aria-label="Reply to ' + esc(x.by) + '"></textarea>' +
        '<div class="acts"><button type="submit" class="btn primary">Send</button><button type="button" class="btn" id="nt-cancel">Cancel</button></div></form>'
    : (x.reply ? '<p class="mine"><b>You:</b> ' + esc(x.reply) + '</p>' : '<button type="button" class="btn" data-answer="' + esc(x.id) + '" aria-label="Reply about ' + esc(x.title) + '">Reply</button>')
  paint($('notices'), all.length
    ? '<ul class="nts">' + all.map(x => '<li><button type="button" class="nt' + (x.read ? '' : ' unread') + '" data-notice="' + esc(x.id) + '"><i></i>' +
        '<b>' + esc(x.title) + '</b><time title="' + esc(tkWhen(x.createdAt)) + '">' + ago(x.createdAt) + '</time>' +
        '<p>' + esc(x.message) + '</p><small>' + esc([x.ref, x.project, x.by].join(' · ')) + (x.read ? '' : '<span class="sr"> Unread</span>') + '</small></button>' +
        '<div class="nt-foot">' + foot(x) + '</div></li>').join('') + '</ul>'
    : '<div class="empty"><b>No notifications</b>When an agent has a question or news about a ticket you filed, it shows up here, and you can reply to it.</div>')
  const now = $('nt-say')
  if (now && now !== box) {
    now.value = answering.text
    if (answering.on) { now.focus(); now.setSelectionRange(answering.from, answering.to) }
  }
  sawTicket()
}

/** The message being answered here, and what has been written so far. */
let answering = null
const noticeOf = (id) => (latest.notifications || []).filter(x => x.id === id)[0]

$('notices').addEventListener('click', (e) => {
  const on = e.target.closest('[data-answer]')
  if (on || e.target.closest('#nt-cancel')) {
    const was = answering && answering.id
    answering = null
    renderNotices()
    if (on) { answering = { id: on.dataset.answer, text: '', from: 0, to: 0, on: true }; renderNotices() }
    else { const back = document.querySelector('[data-answer="' + was + '"]'); if (back) back.focus() }
    return
  }
  const b = e.target.closest('[data-notice]')
  const n = b && noticeOf(b.dataset.notice)
  if (!n) return
  // Another project's ticket is at that project's own address.
  if (!latest.activeProject || latest.activeProject.id !== n.projectId) return location.assign((n.path ? '/' + n.path : '/') + '#tickets/' + n.ref + '/reply')
  goTicket(n.ref, true)
})
document.addEventListener('submit', async (e) => {
  if (e.target.id !== 'nt-answer') return
  e.preventDefault()
  const box = $('nt-say'), n = noticeOf(answering.id), button = e.target.querySelector('[type=submit]')
  const text = box.value.trim()
  if (!text || !n) return box.focus()
  button.disabled = true
  try {
    await post('/api/tickets.comment', { projectId: n.projectId, id: n.ticketId, body: text })
    // Shown as said at once; the next frame says the same.
    n.reply = text
    for (const x of latest.notifications) if (x.ticketId === n.ticketId) x.read = true
    if (answering && answering.id === n.id) { box.value = ''; answering = null }
    renderNotices()
  } catch (err) { button.disabled = false; tell('Could not send it', err.message) }
})
$('nt-all').onclick = async () => {
  try { await post('/api/notifications.seen', {}) } catch (err) { tell('Could not mark them as read', err.message) }
}

let sawing = false
async function sawTicket() {
  const t = tk.detail
  if (sawing || document.hidden || !t || currentTab !== 'tickets' || openTicket !== t.ref) return
  const said = unreadNotices().filter(n => n.ticketId === t.id)
  // Not until what was said is on screen: a message can arrive while an older copy of the ticket is.
  if (!said.length || !said.every(n => (t.events || []).some(e => e.body === n.message))) return
  sawing = true
  const last = $('tk-detail').querySelector('.tkd-feed li:last-child')
  if (last && document.activeElement !== $('tk-say')) last.scrollIntoView({ block: 'center' })
  try { await post('/api/notifications.seen', { ticketId: t.id }) } catch (err) { /* asked again with the next frame */ }
  sawing = false
}
document.addEventListener('visibilitychange', () => { if (latest) sawTicket() })

/* ------------------------------------------------------------ render --- */

function render(d) {
  latest = d
  $('who').textContent = d.me ? d.me.name + (d.role ? ' · ' + d.role : '') : ''
  $('who').hidden = !d.me
  $('who').classList.toggle('unconfirmed', !!(d.me && d.me.verified === false))
  $('who').title = d.me && d.me.verified === false ? 'Your email is not confirmed' : 'Your account'
  $('signout').hidden = !d.me
  // A person who belongs to no project sees nothing of anyone's: only the way to make one.
  if (d.noProject) {
    const want = d.me && d.me.verified === false ? 'confirm' : 'noproject'
    if (gateKind !== want && !ownPage()) want === 'confirm' ? showConfirm(d.me) : showNoProject()
    return
  }
  // The first frame is when there is an app to show: until then the page before it stays.
  if (document.body.classList.contains('authing') && !ownPage()) closeGate()
  // Any other address is a page that is being opened: it was asked for, and this frame was not.
  else if (!gateKind && (location.pathname === '/' || PROJECT_PATH.test(location.pathname))) syncAddress()
  /* -- projects ---------------------------------------------------------- */
  const projects = d.projects || []
  // Not named active: that is already the list of running jobs in this function.
  const here = d.activeProject
  $('proj-name').textContent = here ? here.name : '—'

  paint($('proj-menu'), projects.map(p =>
    '<li><button role="option" data-switch="' + esc(p.id) + '"' +
    (here && p.id === here.id ? ' aria-selected="true"' : '') + '>' +
    esc(p.name) +
    '<span class="meta">' + (p.owner ? esc(fullName(p)) : p.contents.workflows + ' workflows · ' + p.contents.assets + ' assets') + '</span>' +
    '</button></li>').join(''))

  renderNotices()
  // A reporter follows their tickets here and nothing else: the rest of the page is the team's.
  if (d.role === 'reporter') {
    document.body.dataset.reporter = ''
    setTitle()
    if (currentTab === 'notifications') return
    if (currentTab !== 'tickets') goTab('tickets')
    else if (!tk.timer) openTicketsTab()
    return
  }
  delete document.body.dataset.reporter
  if (currentTab === 'tickets' && !tk.timer) openTicketsTab()
  if (currentTab === 'apps' && !st.timer) openAppsTab()
  // The credential and its revocation are the project's admins'; a user still copies and downloads the file.
  $('mcp-rotate').hidden = d.role !== 'admin'
  const blocked = d.jobs.filter(j => j.status === 'blocked')
  const active = d.jobs.filter(j => j.status === 'running' || j.status === 'queued')
  const attached = d.browsers.length > 0
  const decaying = (d.unhealthy || []).length
  const toActivate = (d.pendingActivation || []).length

  /* -- warnings: only what is true, and never twice ------------------- */
  const cards = []
  for (const j of blocked) {
    cards.push('<div class="wf fragile" style="margin-bottom:14px"><div class="wf-top">' +
      '<span class="wf-name" style="cursor:default">' + esc(j.workflowName) + '</span>' +
      '<span class="tag bad">paused</span></div>' +
      '<p class="wf-desc">' + esc(j.blockedReason || 'Paused.') + '</p>' +
      '<div class="row-actions" style="display:flex;gap:8px;margin-top:10px"><button class="btn primary" data-job="resume" data-id="' + esc(j.id) + '">Resume</button>' +
      '<button class="btn" data-job="cancel" data-id="' + esc(j.id) + '">Cancel</button></div></div>')
  }
  if (!attached) {
    cards.push('<div class="wf" style="margin-bottom:14px;border-color:var(--warn)"><div class="wf-top">' +
      '<span class="wf-name" style="cursor:default">No browser attached</span><span class="tag warn">connect</span></div>' +
      '<p class="wf-desc">Workflows cannot run until the extension is loaded in a browser. ' +
      '<button class="btn more" data-goto="connect" data-ctab="browser">Set it up</button></p></div>')
  }
  // What an agent is waiting on a person for comes first, and is never behind a tab.
  const asked = (d.asks || []).filter(a => a.status === 'open')
  for (const a of asked.slice().reverse()) cards.unshift(askCard(a))
  setTitle()
  paint($('attention'), cards.join(''))
  $('warnings-empty').hidden = cards.length > 0
  setBadge('warnings', cards.length, '')
  renderExtension(d)

  setBadge('workflows', decaying + toActivate, '')
  setBadge('runs', active.length, '')

  /* -- KPIs: three numbers that are actually the questions -------------- */
  const wfs = d.workflows
  // A workflow that has not run yet is unverified, not unhealthy — counting it
  // as a failure made a library with nothing wrong with it read "0/2".
  const activeWfs = wfs.filter(w => w.status === 'active')
  const holding = activeWfs.filter(w => {
    const st = w.health && w.health.state
    return st !== 'degraded' && st !== 'fragile'
  }).length
  const totalRuns = wfs.reduce((n, w) => n + ((w.runs && w.runs.total) || 0), 0)
  const okRuns = wfs.reduce((n, w) => n + ((w.runs && w.runs.ok) || 0), 0)
  const rate = totalRuns ? Math.round((okRuns / totalRuns) * 100) : 0
  const described = d.assets.filter(a => a.description).length

  $('kpis').innerHTML =
    kpi('k1', iconCheck, 'Workflow health',
      decaying ? plural(decaying, 'decaying', 'decaying') : activeWfs.length ? 'all holding' : 'none yet',
      activeWfs.length ? holding + '/' + activeWfs.length : '—',
      decaying
        ? plural(decaying, 'workflow') + ' matching on weaker selectors than recorded'
        : activeWfs.length ? 'every step matching as recorded' : 'record one to get started',
      'workflows') +
    kpi('k2', iconPulse, 'Run success', totalRuns ? plural(totalRuns, 'run') : 'no runs',
      totalRuns ? rate + '%' : '—',
      totalRuns ? okRuns + ' of ' + totalRuns + ' finished' : 'nothing has run yet',
      'runs') +
    kpi('k3', iconImage, 'Assets', described + ' described',
      String(d.counts.assets),
      described === d.counts.assets && described
        ? 'every one has a description'
        : (d.counts.assets - described) + ' still need a description',
      'assets')

  /* -- charts ---------------------------------------------------------- */
  const series = d.runsByDay || []
  $('chart-runs').innerHTML = barChart(series)
  $('chart-runs-2').innerHTML = barChart(series)

  /* -- overview lists --------------------------------------------------- */
  $('ov-workflows').innerHTML = wfs.length
    ? wfs.slice(0, 5).map(w => {
        const st = w.status === 'draft' ? 'go' : (w.health && w.health.state) === 'ok' ? 'ok'
          : (w.health && w.health.state) === 'fragile' ? 'bad'
          : (w.health && w.health.state) === 'degraded' ? 'warn' : ''
        return '<div class="row"><i class="dot ' + st + '"></i>' +
          '<button class="k" style="all:unset;cursor:pointer;flex:1 1 auto;min-width:7ch;font-family:var(--mono);font-size:12.5px" data-open="' + esc(w.name) + '">' + esc(w.name) + '</button>' +
          '<span class="when">' + ((w.runs && w.runs.total) ? plural(w.runs.total, 'run') + ' · ' + ago(w.runs.lastAt) : 'never run') + '</span></div>'
      }).join('')
    : '<div style="color:var(--faint);font-size:13px">Nothing recorded yet.</div>'

  $('ov-assets').innerHTML = d.assets.length
    ? '<div class="strip">' + d.assets.slice(0, 10).map((a) =>
        '<button data-asset="' + esc(a.id) + '" title="' + esc(a.description || a.prompt || '') + '">' +
        stripThumb(a) + '</button>').join('') + '</div>'
    : '<div style="color:var(--faint);font-size:13px">Nothing produced yet.</div>'

  /* -- workflows -------------------------------------------------------- */
  renderWorkflowList(wfs)

  /* -- runs -------------------------------------------------------------- */
  $('active-sec').hidden = !active.length
  $('active').innerHTML = active.map(j =>
    '<article class="wf"><div class="wf-top"><span class="wf-name" style="cursor:default">' + esc(j.workflowName) + '</span>' +
    (j.isTest ? '<span class="tag">test run</span>' : '') +
    '<span class="tag">step ' + (j.stepIndex + 1) + ' of ' + j.stepCount + '</span></div>' +
    '<div class="bar"><i style="width:' + (j.stepCount ? (j.stepIndex / j.stepCount) * 100 : 0) + '%"></i></div></article>').join('')

  const ran = wfs.filter(w => w.runs && w.runs.total)
  $('recent').innerHTML = ran.length
    ? ran.map(w =>
        '<div class="row"><span class="k">' + esc(w.name) + '</span>' +
        '<span class="tag ' + (w.runs.failed ? 'bad' : 'ok') + '">' +
        (w.runs.failed ? w.runs.failed + ' failed' : 'all fine') + '</span>' +
        '<span class="runs">' + (w.runs.recent || []).map(s =>
          '<i class="' + (s === 'done' ? '' : 'bad') + '"></i>').join('') + '</span>' +
        '<span class="when">' + plural(w.runs.total, 'run') + ' · ' + ago(w.runs.lastAt) + '</span></div>').join('')
    : '<div style="color:var(--faint);font-size:13px">Nothing has run yet.</div>'

  /* -- assets ------------------------------------------------------------ */
  // A selection cannot outlive the things in it — an asset deleted from
  // somewhere else must not stay ticked and come back on the next Delete.
  const alive = new Set(d.assets.map((a) => a.id))
  for (const id of [...picked]) if (!alive.has(id)) picked.delete(id)
  renderAssetsView(d)
  renderBulk()

  paint($('projects'), '<div class="wl">' + projects.map(p => projCard(p, here)).join('') + '</div>')
  if (currentTab === 'project') renderProjectPage()

  if ($('mcp-project')) $('mcp-project').textContent = here ? here.name : 'this project'
  // The config belongs to whichever project is on screen, so switching project
  // has to throw the fetched one away rather than show the wrong token.
  if (here && mcpFor && mcpFor !== here.id) { mcpText = null; mcpFor = null; if (currentTab === 'connect') loadMcpConfig() }

  if (currentTab === 'workflow') renderWorkflowPage()

  // A viewer left open must follow the data, or it shows a stale description
  // the moment anything else edits one.
  if ($('viewer').open && openAsset != null) {
    const fresh = d.assets.filter(a => a.id === openAsset)[0]
    // Deleted from somewhere else — another tab, or an agent. Do not sit there
    // showing an asset that no longer exists.
    if (fresh) fillViewer(fresh)
    else $('viewer').close()
  }
}

const iconCheck = '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="m8 12.3 2.6 2.6L16 9.5"/></svg>'
const iconPulse = '<svg viewBox="0 0 24 24"><path d="M3 12h4l2.5-6 4 12L16 12h5"/></svg>'
const iconImage = '<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="8.5" cy="9.5" r="1.6"/><path d="m4 17 4.5-4.5 3.5 3.5 3-3L20 18"/></svg>'

function kpi(tone, icon, title, chip, big, sub, goto) {
  return '<div class="kpi ' + tone + '"><div class="top">' + icon + title + '</div>' +
    '<div class="big">' + big + '<span class="chip">' + esc(chip) + '</span></div>' +
    '<div class="sub">' + esc(sub) + '</div>' +
    '<button class="go" data-goto="' + goto + '">See details →</button></div>'
}

/* ------------------------------------------- assets: filter, group, tags --- */

/* What the Assets page is showing. Kept in the browser, so it is the same page
   when you come back to it. The same rules are in core/assetquery.ts, for an
   agent asking over MCP; a test holds the two to the same answers. */
const VIEW_KEY = 'atelier:assets-view'
const UNTAGGED = '__untagged__'
let view = { types: [], workflows: [], date: 'any', tags: [], group: 'none' }
try {
  const saved = JSON.parse(localStorage.getItem(VIEW_KEY) || 'null')
  if (saved && typeof saved === 'object') view = Object.assign(view, saved)
} catch (e) { /* a view that cannot be read is a view that starts empty */ }
const saveView = () => { try { localStorage.setItem(VIEW_KEY, JSON.stringify(view)) } catch (e) {} }

const KIND_LABEL = { image: 'Images', video: 'Video', audio: 'Audio', pdf: 'PDFs', text: 'Text', file: 'Other' }
const KIND_ORDER = ['image', 'video', 'audio', 'pdf', 'text', 'file']
const DATE_OPTS = [['any', 'Any time'], ['today', 'Today'], ['week', 'Last 7 days'], ['month', 'Last 30 days'], ['older', 'Older']]
const GROUP_OPTS = [['none', 'No grouping'], ['type', 'Type'], ['workflow', 'Workflow'], ['date', 'Date'], ['tag', 'Tag']]
const DAY = 86400000

const dayStart = (t) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime() }
const hasTag = (a, name) => (a.tags || []).some(x => x.toLowerCase() === String(name).toLowerCase())

function inDate(a, mode) {
  const t = new Date(a.createdAt).getTime()
  const today = dayStart(Date.now())
  if (mode === 'today') return t >= today
  if (mode === 'week') return t >= today - 6 * DAY
  if (mode === 'month') return t >= today - 29 * DAY
  if (mode === 'older') return t < today - 29 * DAY
  return true
}

function matchesView(a) {
  if (view.types.length && view.types.indexOf(kindOf(a.mime)) < 0) return false
  if (view.workflows.length && view.workflows.indexOf(a.workflowName || '') < 0) return false
  if (!inDate(a, view.date)) return false
  if (view.tags.length) {
    if (view.tags[0] === UNTAGGED) return !(a.tags || []).length
    for (const t of view.tags) if (!hasTag(a, t)) return false
  }
  return true
}

function dateGroup(a) {
  const t = new Date(a.createdAt).getTime()
  const today = dayStart(Date.now())
  if (t >= today) return 'Today'
  if (t >= today - DAY) return 'Yesterday'
  if (t >= today - 6 * DAY) return 'Last 7 days'
  if (t >= today - 29 * DAY) return 'Last 30 days'
  return new Date(t).toLocaleString(undefined, { month: 'long', year: 'numeric' })
}

/* Newest first inside every group; the groups themselves are ordered by what a
   person would look for first, with "none of the above" always last. */
function groupAssets(list) {
  if (view.group === 'none') return [{ label: '', assets: list }]
  const map = new Map()
  const put = (key, label, a) => {
    if (!map.has(key)) map.set(key, { key: key, label: label, assets: [] })
    map.get(key).assets.push(a)
  }
  for (const a of list) {
    if (view.group === 'type') { const k = kindOf(a.mime); put(k, KIND_LABEL[k], a) }
    else if (view.group === 'workflow') put(a.workflowName || '', a.workflowName || 'No workflow', a)
    else if (view.group === 'date') { const l = dateGroup(a); put(l, l, a) }
    else if ((a.tags || []).length) for (const t of a.tags) put(t.toLowerCase(), t, a)
    else put('', 'Untagged', a)
  }
  const groups = [...map.values()]
  if (view.group === 'type') groups.sort((x, y) => KIND_ORDER.indexOf(x.key) - KIND_ORDER.indexOf(y.key))
  else if (view.group !== 'date') {
    groups.sort((x, y) => (x.key === '') - (y.key === '') || y.assets.length - x.assets.length || x.label.localeCompare(y.label))
  }
  return groups
}

let viewShown = []
let openFilter = null

const activeFilters = () =>
  view.types.length + view.workflows.length + (view.date !== 'any' ? 1 : 0) + view.tags.length

function countBy(list, key) {
  const m = new Map()
  for (const a of list) { const k = key(a); m.set(k, (m.get(k) || 0) + 1) }
  return m
}

function optRow(group, value, label, n, on, radio) {
  return '<button class="opt' + (on ? ' on' : '') + '" role="menuitemcheckbox" aria-checked="' + on +
    '" data-f="' + group + '" data-v="' + esc(value) + '"><span class="' + (radio ? 'rd' : 'ck') + '"></span>' +
    '<span>' + esc(label) + '</span>' + (n == null ? '' : '<span class="n">' + n + '</span>') + '</button>'
}

function filterMenuHtml(which, all) {
  if (which === 'type') {
    const m = countBy(all, a => kindOf(a.mime))
    return KIND_ORDER.filter(k => m.has(k)).map(k => optRow('type', k, KIND_LABEL[k], m.get(k), view.types.indexOf(k) >= 0)).join('')
  }
  if (which === 'workflow') {
    const m = countBy(all, a => a.workflowName || '')
    return [...m.keys()].sort((x, y) => (x === '') - (y === '') || m.get(y) - m.get(x) || x.localeCompare(y))
      .map(k => optRow('workflow', k, k || 'No workflow', m.get(k), view.workflows.indexOf(k) >= 0)).join('')
  }
  if (which === 'date') {
    return DATE_OPTS.map(o => optRow('date', o[0], o[1], null, view.date === o[0], true)).join('')
  }
  if (which === 'group') {
    return GROUP_OPTS.map(o => optRow('group', o[0], o[1], null, view.group === o[0], true)).join('')
  }
  const tags = (latest && latest.tags) || []
  const untagged = all.filter(a => !(a.tags || []).length).length
  if (!tags.length) return '<div class="none">No tags yet. Open an asset to add one.</div>'
  return tags.map(t =>
    '<div class="frow">' + optRow('tags', t.name, t.name, t.count, view.tags.some(x => x.toLowerCase() === t.name.toLowerCase())) +
    '<button class="x" data-deltag="' + esc(t.name) + '" aria-label="Delete tag ' + esc(t.name) + '">&times;</button></div>').join('') +
    (untagged ? '<hr>' + optRow('tags', UNTAGGED, 'Untagged', untagged, view.tags[0] === UNTAGGED) : '')
}

function filterLabel(which) {
  if (which === 'type') return ['Type', view.types.length]
  if (which === 'workflow') return ['Workflow', view.workflows.length]
  if (which === 'date') return [view.date === 'any' ? 'Date' : DATE_OPTS.filter(o => o[0] === view.date)[0][1], 0]
  if (which === 'tags') return ['Tags', view.tags[0] === UNTAGGED ? 1 : view.tags.length]
  return [view.group === 'none' ? 'Group' : 'Group: ' + GROUP_OPTS.filter(o => o[0] === view.group)[0][1], 0]
}

function renderAssetsView(d) {
  const all = d.assets || []
  // A choice that points at something that is gone would hide everything and
  // say nothing about why.
  const names = new Set(all.map(a => a.workflowName || ''))
  view.workflows = view.workflows.filter(w => names.has(w))
  const known = new Set(((d.tags) || []).map(t => t.name.toLowerCase()))
  view.tags = view.tags.filter(t => t === UNTAGGED || known.has(t.toLowerCase()))

  $('ab').hidden = all.length === 0
  for (const which of ['type', 'workflow', 'date', 'tags', 'group']) {
    const btn = document.querySelector('[data-fm="' + which + '"]')
    const lab = filterLabel(which)
    const on = which === 'group' ? view.group !== 'none' : which === 'date' ? view.date !== 'any' : lab[1] > 0
    btn.textContent = lab[0] + (lab[1] > 0 ? ' \u00b7 ' + lab[1] : '')
    btn.classList.toggle('on', on)
    btn.setAttribute('aria-expanded', String(openFilter === which))
    const menu = $('fm-' + which)
    menu.hidden = openFilter !== which
    if (openFilter === which) paint(menu, filterMenuHtml(which, all))
  }

  viewShown = all.filter(matchesView)
  const filtered = activeFilters() > 0
  $('af-clear').hidden = !filtered
  $('af-count').textContent = filtered ? viewShown.length + ' of ' + all.length : ''

  if (!all.length) {
    paint($('assets'), '')
    $('assets-empty').innerHTML = '<div class="empty"><b>Nothing produced yet</b>Assets a workflow captures land here, with the prompt that made them.</div>'
    return
  }
  if (!viewShown.length) {
    paint($('assets'), '')
    $('assets-empty').innerHTML = '<div class="empty"><b>No assets match</b><button class="btn" data-clear-filters="1">Clear filters</button></div>'
    return
  }
  $('assets-empty').innerHTML = ''
  const groups = groupAssets(viewShown)
  paint($('assets'), groups.map(g =>
    '<section class="ag">' +
    (view.group === 'none' ? '' : '<h3 class="ag-head">' + esc(g.label) + '<span>' + g.assets.length + '</span></h3>') +
    '<div class="grid">' + g.assets.map(assetCard).join('') + '</div></section>').join(''))
}

function closeFilterMenu() {
  if (openFilter === null) return
  openFilter = null
  if (latest) renderAssetsView(latest)
}

function setFilter(group, value) {
  if (group === 'type' || group === 'workflow') {
    const list = group === 'type' ? view.types : view.workflows
    const i = list.indexOf(value)
    if (i >= 0) list.splice(i, 1); else list.push(value)
  } else if (group === 'tags') {
    if (value === UNTAGGED) view.tags = view.tags[0] === UNTAGGED ? [] : [UNTAGGED]
    else {
      view.tags = view.tags.filter(t => t !== UNTAGGED)
      const i = view.tags.findIndex(t => t.toLowerCase() === value.toLowerCase())
      if (i >= 0) view.tags.splice(i, 1); else view.tags.push(value)
    }
  } else if (group === 'date') { view.date = value; openFilter = null }
  else if (group === 'group') { view.group = value; openFilter = null }
  saveView()
  if (latest) renderAssetsView(latest)
}

$('af-clear').onclick = () => {
  view.types = []; view.workflows = []; view.date = 'any'; view.tags = []
  saveView()
  if (latest) renderAssetsView(latest)
}

/* A tag box: type, Enter or comma to add; what already exists is offered, what
   does not is made. "have" is what is already on, "apply" takes the names. */
function wireTagInput(input, sug, have, apply) {
  let sel = -1
  const options = () => {
    const q = input.value.trim().toLowerCase()
    const mine = (have() || []).map(x => x.toLowerCase())
    const all = (latest && latest.tags) || []
    const list = all.filter(t => mine.indexOf(t.name.toLowerCase()) < 0 && (!q || t.name.toLowerCase().indexOf(q) >= 0))
      .slice(0, 8).map(t => ({ name: t.name, make: false }))
    if (q && !all.some(t => t.name.toLowerCase() === q) && mine.indexOf(q) < 0) list.push({ name: input.value.trim(), make: true })
    return list
  }
  const draw = () => {
    const o = options()
    if (sel >= o.length) sel = o.length - 1
    sug.innerHTML = document.activeElement === input
      ? o.map((x, i) => '<button type="button" data-sug="' + esc(x.name) + '" class="' + (i === sel ? 'sel' : '') + '">' +
          (x.make ? 'Create \u201c' + esc(x.name) + '\u201d' : esc(x.name)) + '</button>').join('')
      : ''
  }
  const commit = (names) => {
    const clean = names.map(n => n.trim()).filter(Boolean)
    input.value = ''
    sel = -1
    if (clean.length) apply(clean)
    draw()
  }
  input.addEventListener('input', () => {
    if (input.value.indexOf(',') >= 0) {
      const parts = input.value.split(',')
      input.value = parts.pop()
      commit(parts)
    }
    sel = -1
    draw()
  })
  input.addEventListener('focus', draw)
  input.addEventListener('blur', () => setTimeout(draw, 120))
  input.addEventListener('keydown', (e) => {
    const o = options()
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      sel = o.length ? (sel + (e.key === 'ArrowDown' ? 1 : -1) + o.length) % o.length : -1
      draw()
    } else if (e.key === 'Enter') {
      e.preventDefault()
      if (sel >= 0 && o[sel]) commit([o[sel].name]); else commit([input.value])
    } else if (e.key === 'Escape' && (input.value || sug.innerHTML)) {
      e.stopPropagation()
      input.value = ''; sel = -1; draw()
    }
  })
  sug.addEventListener('mousedown', (e) => {
    const b = e.target.closest('[data-sug]')
    if (!b) return
    e.preventDefault()
    commit([b.dataset.sug])
  })
  return draw
}

const tagFail = (e) => tell('Could not tag', e.message)
wireTagInput($('v-tag-in'), $('v-tag-sug'),
  () => { const a = latest && latest.assets.filter(x => x.id === openAsset)[0]; return a ? a.tags : [] },
  (names) => { if (openAsset) post('/api/assets.tag', { ids: [openAsset], add: names }).catch(tagFail) })

wireTagInput($('bulk-tag-in'), $('bulk-tag-sug'), () => [],
  (names) => { if (picked.size) post('/api/assets.tag', { ids: [...picked], add: names }).catch(tagFail) })
$('bulk-tag').onclick = () => {
  const pop = $('bulk-tag-pop')
  pop.hidden = !pop.hidden
  if (!pop.hidden) $('bulk-tag-in').focus()
}

/* ---------------------------------------------------------- selection --- */

/* Which assets are ticked. By id rather than by position, for the same reason
   the viewer is: the grid is rebuilt on every state frame, so an index captured
   at render time can point at a different asset by the time it is used — and
   one of these buttons deletes. */
const picked = new Set()

function renderBulk() {
  const n = picked.size
  $('bulk').hidden = n === 0
  $('bulk-count').textContent = n + (n === 1 ? ' selected' : ' selected')
}

$('bulk-all').onclick = () => {
  for (const a of viewShown) picked.add(a.id)
  if (latest) render(latest)
}
$('bulk-none').onclick = () => { picked.clear(); if (latest) render(latest) }

$('bulk-delete').onclick = () => {
  const ids = [...picked]
  if (!ids.length) return
  ask({
    title: 'Delete ' + plural(ids.length, 'asset') + '?',
    body: 'The files are removed and cannot be recovered. The runs that produced them are kept.',
    confirm: 'Delete them',
    danger: true,
    onConfirm: async () => {
      try {
        const res = await post('/api/assets.delete', { ids })
        picked.clear()
        if (res.missing && res.missing.length) {
          tell('Some were already gone', plural(res.deleted.length, 'asset') + ' deleted; ' +
            res.missing.length + ' had already been removed.')
        }
      } catch (e) { tell('Could not delete', e.message) }
    },
  })
}

/* ------------------------------------------------------------ viewer --- */

let openAsset = null

/*
 * Show the asset, whatever it is.
 *
 * The stage held one <img> and nothing else, so an audio clip, a video, a PDF
 * or a captured block of text all opened as a broken picture. Each kind gets
 * the element that can actually play or render it, and text is fetched and set
 * as text rather than framed — a text/plain iframe is a scrollbar around a
 * paragraph.
 */
function stageFor(a) {
  const url = '/asset/' + a.id
  switch (kindOf(a.mime)) {
    case 'image': return '<img id="v-img" src="' + url + '" alt="">'
    case 'video': return '<video controls preload="metadata" src="' + url + '"></video>'
    case 'audio': return '<div class="middle">' + ICONS.audio +
      '<audio controls preload="metadata" src="' + url + '"></audio>' +
      '<span>' + esc(a.mime) + ' · ' + kb(a.bytes) + '</span></div>'
    case 'pdf':   return '<iframe title="PDF" src="' + url + '"></iframe>'
    case 'text':  return '<pre id="v-text">Loading…</pre>'
    default:      return '<div class="middle">' + ICONS.file +
      '<span>' + esc(a.mime) + ' · ' + kb(a.bytes) + '</span>' +
      '<button class="btn" data-download="' + esc(a.id) + '">Open it</button></div>'
  }
}

function fillViewer(a) {
  openAsset = a.id
  /*
   * The stage says which asset it is showing, and that is what decides whether
   * to rebuild it — rather than any variable kept alongside. It has to be
   * rebuilt rarely (redrawing on every state frame would restart a video
   * halfway through watching it) and it has to be right, and a guard kept in a
   * second place drifts from the close handler that resets it: it did, and the
   * stage came up empty for everything opened after the first.
   */
  const stage = $('v-stage')
  if (stage.dataset.showing !== a.id) {
    stage.dataset.showing = a.id
    stage.innerHTML = stageFor(a)
    if (kindOf(a.mime) === 'text') {
      request('/asset/' + a.id)
        .then((r) => r.text())
        .then((t) => { if (stage.dataset.showing === a.id && $('v-text')) $('v-text').textContent = t })
        .catch(() => { if ($('v-text')) $('v-text').textContent = 'Could not read this one.' })
    }
  }
  $('v-title').textContent = a.workflowName ? a.workflowName : 'Asset'
  if (document.activeElement !== $('v-desc')) $('v-desc').value = a.description || ''
  paint($('v-tags'), (a.tags || []).map(t =>
    '<span class="tg">' + esc(t) + '<button type="button" data-untag="' + esc(t) + '" aria-label="Remove tag ' + esc(t) + '">&times;</button></span>').join(''))
  $('v-prompt').textContent = a.prompt || 'No prompt recorded.'
  $('v-prompt').className = a.prompt ? '' : 'none'
  $('v-kv').innerHTML =
    '<b>id</b><span>' + esc(a.id) + '</span>' +
    '<b>type</b><span>' + esc(a.mime) + '</span>' +
    (a.width ? '<b>size</b><span>' + a.width + '×' + a.height + '</span>' : '') +
    '<b>bytes</b><span>' + kb(a.bytes) + '</span>' +
    '<b>made</b><span>' + a.createdAt.slice(0, 16).replace('T', ' ') + '</span>'
}

function openViewer(a) {
  fillViewer(a)
  $('v-saved').className = 'saved'
  $('viewer').showModal()
}

$('v-close').onclick = () => $('viewer').close()
$('v-delete').onclick = () => {
  if (!openAsset) return
  const a = latest && latest.assets.filter(x => x.id === openAsset)[0]
  const what = a && a.description ? '\\u201c' + a.description.slice(0, 60) + '\\u201d' : 'this asset'
  // The bytes are gone for good, and saying so is the honest way to ask.
  ask({
    title: 'Delete ' + what + '?',
    body: 'The file is removed and cannot be recovered.',
    confirm: 'Delete it',
    danger: true,
    onConfirm: async () => {
      try {
        await post('/api/assets.delete', { ids: [openAsset] })
        $('viewer').close()
      } catch (e) { tell('Could not delete', e.message) }
    },
  })
}
$('v-open').onclick = () => { if (openAsset) window.open('/asset/' + openAsset, '_blank') }
$('v-save').onclick = async () => {
  if (!openAsset) return
  $('v-save').disabled = true
  try {
    await post('/api/assets.describe', { id: openAsset, description: $('v-desc').value })
    $('v-saved').className = 'saved on'
    setTimeout(() => { $('v-saved').className = 'saved' }, 1800)
  } catch (e) {
    tell('Could not save', e.message)
  } finally {
    $('v-save').disabled = false
  }
}
// Clicking the backdrop closes, which is what everyone expects of a lightbox.
$('viewer').addEventListener('click', (e) => { if (e.target === $('viewer')) $('viewer').close() })
/*
 * Closing stops whatever was playing, and changes nothing else.
 *
 * It used to empty the stage, which raced with opening the next asset: the
 * close event is dispatched as a task, so a stage rebuilt for the new asset in
 * the meantime was wiped by the close belonging to the old one, and the viewer
 * came up blank. Pausing cannot race with anything, and the showing dataset
 * attribute already makes the next open rebuild when it is a different asset.
 */
$('viewer').addEventListener('close', () => {
  openAsset = null
  for (const playing of $('v-stage').querySelectorAll('audio, video')) playing.pause()
})

/* ------------------------------------------------------------- theme --- */

/* The attribute is already set by the head script when a choice was remembered;
   absent means dark, which is the default rather than a stored value. The
   button shows the theme you would get, not the one you are in. */
$('theme').onclick = () => {
  const dark = document.documentElement.dataset.theme !== 'light'
  document.documentElement.dataset.theme = dark ? 'light' : 'dark'
  try { localStorage.setItem('atelier:theme', dark ? 'light' : 'dark') } catch (e) {}
}

/* ----------------------------------------------------------- connect --- */

async function loadMcpConfig() {
  const here = latest && latest.activeProject
  if (mcpText !== null && (!here || mcpFor === here.id)) return
  try {
    const res = await request('/mcp.json' + (here ? '?project=' + encodeURIComponent(here.id) : ''))
    mcpText = JSON.stringify(await res.json(), null, 2)
    mcpFor = here ? here.id : null
  } catch (e) {
    mcpText = 'Could not read the config — is the daemon still running?'
  }
  $('mcp-json').textContent = mcpText
  $('mcp-download').href = '/mcp.json' + (here ? '?project=' + encodeURIComponent(here.id) : '')
  $('hook-download').href = '/claude-hook.json' + (here ? '?project=' + encodeURIComponent(here.id) : '')
}

$('mcp-copy').onclick = async () => {
  await loadMcpConfig()
  try {
    await navigator.clipboard.writeText(mcpText)
    said('Copied')
  } catch (e) {
    /* A denied clipboard is not an error worth a dialog: the text is on screen
       and Download is right there. */
    said('Select the text above, or use Download')
  }
}

$('mcp-rotate').onclick = () => {
  const here = latest && latest.activeProject
  if (!here) return
  ask({
    title: 'Issue a new token for ' + here.name + '?',
    body: 'Every .mcp.json carrying the old one stops working immediately, and every agent using it ' +
      'loses access until it is given the new file. This is the only way to revoke one.',
    confirm: 'Issue a new token',
    danger: true,
    onConfirm: async () => {
      try {
        await post('/api/projects.rotateToken', { id: here.id })
        mcpText = null; mcpFor = null
        await loadMcpConfig()
        said('New token issued')
      } catch (e) { tell('Could not issue one', e.message) }
    },
  })
}

/* ------------------------------------------------------ extension --- */

/* The one thing a web page can know about the install is whether it worked, so
   that is what the card reports: the extension says hello over the socket, and
   this line changes the moment it does. */
function renderExtension(d) {
  const bundled = d.extension && d.extension.version
  const browsers = d.browsers || []
  $('ext-download').hidden = !bundled
  $('ext-version').textContent = bundled ? 'version ' + bundled : ''

  let line
  if (!bundled) {
    line = '<span class="tag warn">not bundled</span> This daemon has no extension to hand out.'
  } else if (!browsers.length) {
    line = '<span class="tag warn">not connected</span> No browser yet.'
  } else {
    const stale = browsers.filter(b => b.version !== bundled)
    line = '<span class="tag ok">connected</span> ' +
      browsers.map(b => esc(b.label || 'a browser') + (b.version ? ' (v' + esc(b.version) + ')' : '')).join(', ') + '.'
    if (stale.length) {
      line += ' <span class="tag warn">out of date</span> v' + esc(bundled) + ' is available. Download it, replace the folder, reload it.'
    }
    // Exploring is the person's to allow, in the popup. The dashboard only says
    // which way it is, so an agent that is told it is off is not a mystery.
    const open = d.exploring ? d.exploring.tabs : 0
    line += browsers.some(b => b.explore)
      ? ' <span class="tag ok">exploring on</span>' + (open ? ' ' + open + (open === 1 ? ' tab' : ' tabs') + ' open.' : '')
      : ' <span class="tag warn">exploring off</span> Turn on Web exploring in the extension settings to let an agent browse.'
  }
  $('ext-status').innerHTML = line
}

$('ext-copy').onclick = async () => {
  try {
    await navigator.clipboard.writeText('chrome://extensions')
    $('ext-said').textContent = 'Copied'
  } catch (e) {
    $('ext-said').textContent = 'Type chrome://extensions into the address bar'
  }
  setTimeout(() => { $('ext-said').textContent = '' }, 2500)
}

function said(message) {
  $('mcp-said').textContent = message
  setTimeout(() => { $('mcp-said').textContent = '' }, 2500)
}

/* ---------------------------------------------------------- projects --- */

const closeMenu = () => {
  $('proj-menu').hidden = true
  $('proj-btn').setAttribute('aria-expanded', 'false')
}
$('proj-btn').onclick = (e) => {
  e.stopPropagation()
  const willOpen = $('proj-menu').hidden
  $('proj-menu').hidden = !willOpen
  $('proj-btn').setAttribute('aria-expanded', String(willOpen))
}
document.addEventListener('click', () => closeMenu())
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMenu() })

$('proj-new').onclick = () => ask({
  title: 'New project',
  field: { placeholder: 'Acme redesign' },
  confirm: 'Create',
  onConfirm: async (name) => {
    if (!name || !name.trim()) return
    try { goProject((await post('/api/projects.create', { name: name.trim() })).project) }
    catch (err) { tell('Could not create it', err.message) }
  },
})
$('proj-import').onclick = () => $('proj-file').click()
$('proj-file').onchange = () => {
  const f = $('proj-file').files[0]
  $('proj-file').value = ''
  if (f) openImport(f)
}

/* ----------------------------------------------------------- actions --- */

/* Every request this page makes goes through here, so there is one place that decides what a
   status means. Only a 401 is being signed out: the login replaces the page and nothing more is
   asked until somebody signs in. A server that is down or restarting signs nobody out. */
async function request(path, init) {
  const opts = Object.assign({}, init)
  // x-atelier-ui is what a page on another origin cannot send: it is how the
  // daemon knows a write that carries the session cookie came from here.
  if (opts.method === 'POST') opts.headers = Object.assign({ 'x-atelier-ui': '1' }, opts.headers)
  const res = await fetch(path, opts)
  if (res.status === 401) { signedOutHere(); throw new Error('You are signed out') }
  return res
}

/* Several requests can be refused at once, and one login is enough. */
let leaving = false
function signedOutHere() {
  if (leaving) return
  leaving = true
  stopAll()
  setTimeout(() => boot().finally(() => { leaving = false }), 0)
}

function stopAll() {
  if (source) { source.close(); source = null }
  latest = null
  stopTickets()
  stopApps()
}

async function post(path, body) {
  const res = await request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) })
  const payload = await res.json()
  if (payload.ok === false) throw new Error(payload.error)
  return payload.result
}

function download(filename, content) {
  const url = URL.createObjectURL(new Blob([content], { type: 'application/json' }))
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

async function exportWorkflows() {
  const withValues = $('wf-export-values').checked
  try {
    const { bundle } = await post('/api/workflows.export', { includeValues: withValues })
    const day = new Date().toISOString().slice(0, 10)
    download('atelier-workflows-' + day + (withValues ? '-with-values' : '') + '.json',
      JSON.stringify(bundle, null, 2))
  } catch (err) { tell('Could not export', err.message) }
}

async function importWorkflows(file) {
  let bundle
  try { bundle = JSON.parse(await file.text()) }
  catch { return tell('Could not import', file.name + ' is not valid JSON.') }
  try {
    const r = await post('/api/workflows.import', { bundle, onConflict: 'rename' })
    const parts = [plural(r.imported.length, 'workflow') + ' imported as drafts. Read each one, then activate it.']
    const renamed = r.imported.filter(i => i.name !== i.savedAs)
    if (renamed.length) parts.push('Name already in use, saved as: ' + renamed.map(i => i.savedAs).join(', ') + '.')
    for (const n of r.needValues) parts.push(n.workflow + ' needs a value for: ' + n.steps.join(', ') + '.')
    tell('Imported', parts.join(' '))
  } catch (err) { tell('Could not import', err.message) }
}

function closeExportMenu() {
  $('wf-menu').hidden = true
  $('wf-more').setAttribute('aria-expanded', 'false')
}
$('wf-more').addEventListener('click', () => {
  const open = $('wf-menu').hidden
  $('wf-menu').hidden = !open
  $('wf-more').setAttribute('aria-expanded', String(open))
})
$('wf-filter').addEventListener('input', (e) => {
  wfFilter = e.target.value
  if (latest) renderWorkflowList(latest.workflows)
})
$('wf-export').addEventListener('click', () => { closeExportMenu(); exportWorkflows() })
$('wf-import').addEventListener('click', () => { closeExportMenu(); $('wf-import-file').click() })
$('wf-import-file').addEventListener('change', (e) => {
  const file = e.target.files[0]
  e.target.value = ''
  if (file) importWorkflows(file)
})

/* Connect's two tabs. Static markup, so nothing redraws them; the choice is a
   variable only so a reload of the page does not matter. */
function showConnectTab(which) {
  for (const t of ['browser', 'agent']) {
    $('cpanel-' + t).hidden = t !== which
    const b = $('ctab-' + t)
    b.setAttribute('aria-selected', String(t === which))
    b.tabIndex = t === which ? 0 : -1
  }
}
document.addEventListener('click', (e) => {
  const t = e.target.closest('[data-ctab]')
  if (t) showConnectTab(t.dataset.ctab)
})
document.addEventListener('keydown', (e) => {
  if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && e.target.closest && e.target.closest('[role="tab"][data-ctab]')) {
    const next = e.target.dataset.ctab === 'browser' ? 'agent' : 'browser'
    showConnectTab(next)
    $('ctab-' + next).focus()
  }
})

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    closeExportMenu()
    closeFilterMenu()
    $('bulk-tag-pop').hidden = true
  }
  // A row is a link in everything but the element it is drawn with.
  const row = e.target.closest && e.target.closest('.wl-row')
  if (row && e.target === row && (e.key === 'Enter' || e.key === ' ')) {
    e.preventDefault()
    goWorkflow(row.dataset.open)
  }
})

document.addEventListener('click', async (e) => {
  // The export menu closes on any click that lands outside it.
  if (!e.target.closest('.menu-wrap')) { closeExportMenu(); closeFilterMenu(); $('bulk-tag-pop').hidden = true }

  const fm = e.target.closest('[data-fm]')
  if (fm) {
    openFilter = openFilter === fm.dataset.fm ? null : fm.dataset.fm
    if (latest) renderAssetsView(latest)
    return
  }
  const opt = e.target.closest('[data-f]')
  if (opt) return setFilter(opt.dataset.f, opt.dataset.v)
  const untag = e.target.closest('[data-untag]')
  if (untag && openAsset) {
    post('/api/assets.tag', { ids: [openAsset], remove: [untag.dataset.untag] }).catch(tagFail)
    return
  }
  const deltag = e.target.closest('[data-deltag]')
  if (deltag) {
    const name = deltag.dataset.deltag
    ask({
      title: 'Delete the tag \u201c' + name + '\u201d?',
      body: 'It comes off every asset that has it. The assets stay.',
      confirm: 'Delete tag',
      danger: true,
      onConfirm: async () => {
        view.tags = view.tags.filter(t => t.toLowerCase() !== name.toLowerCase())
        saveView()
        try { await post('/api/tags.delete', { name }) } catch (err) { tell('Could not delete', err.message) }
      },
    })
    return
  }
  if (e.target.closest('[data-clear-filters]')) return $('af-clear').click()

  const open = e.target.closest('[data-open]')
  if (open) return goWorkflow(open.dataset.open)

  const qa = e.target.closest('[data-qa-add]')
  if (qa) {
    const v = ($('qa-site').value || '').trim()
    if (v) await saveQaSites(qa.dataset.qaAdd, (qaSites || []).concat([v]))
    return
  }
  const qr = e.target.closest('[data-qa-remove]')
  if (qr) return saveQaSites(qr.dataset.project, (qaSites || []).filter(d => d !== qr.dataset.qaRemove))

  const ml = e.target.closest('[data-invite-mail]')
  if (ml) {
    ml.disabled = true
    try {
      const r = await post('/api/invites.create', { projectId: ml.dataset.inviteMail, role: $('invite-role').value, email: $('invite-email').value || ' ' })
      inviteEmail = ''
      said('Invite sent to ' + r.sentTo)
      await loadPeople(ml.dataset.inviteMail)
    } catch (err) { tell('Could not send the invite', err.message) }
    ml.disabled = false
    return
  }
  const mk = e.target.closest('[data-invite-new]')
  if (mk) {
    const pid = mk.dataset.inviteNew
    try {
      const made = await post('/api/invites.create', { projectId: pid, role: $('invite-role').value })
      newInvite = { project: pid, url: location.origin + '/join/' + made.token }
      await loadPeople(pid)
    } catch (err) { tell('Could not make an invite', err.message) }
    return
  }
  if (e.target.closest('[data-invite-copy]')) {
    try { await navigator.clipboard.writeText(newInvite.url); said('Copied') }
    catch (err) { said('Select the link and copy it') }
    return
  }
  if (e.target.closest('[data-invite-done]')) { newInvite = null; return renderProjectPage() }
  const rv = e.target.closest('[data-invite-revoke]')
  if (rv) {
    try { await post('/api/invites.revoke', { projectId: rv.dataset.project, id: rv.dataset.inviteRevoke }); await loadPeople(rv.dataset.project) }
    catch (err) { tell('Could not revoke it', err.message) }
    return
  }
  const rm = e.target.closest('[data-member-remove]')
  if (rm) {
    return ask({
      title: 'Remove ' + rm.dataset.memberName + ' from this project?',
      body: 'They lose access to its workflows, runs and assets straight away. Their account stays, and they can be invited again.',
      confirm: 'Remove',
      danger: true,
      onConfirm: async () => {
        try { await post('/api/members.remove', { projectId: rm.dataset.project, accountId: rm.dataset.memberRemove }); await loadPeople(rm.dataset.project) }
        catch (err) { tell('Could not remove them', err.message) }
      },
    })
  }

  const sw = e.target.closest('[data-switch]')
  if (sw) {
    closeMenu()
    // Switching is the whole frame changing, so it is worth being explicit that
    // this moves the page and not any agent session already working elsewhere.
    try { await post('/api/projects.activate', { id: sw.dataset.switch }) }
    catch (err) { tell('Could not switch', err.message) }
    return
  }

  const rn = e.target.closest('[data-rename]')
  if (rn) {
    const current = (latest.projects.filter(p => p.id === rn.dataset.rename)[0] || {}).name || ''
    return ask({
      title: 'Rename this project',
      field: { value: current },
      confirm: 'Rename',
      onConfirm: async (name) => {
        if (!name || name === current) return
        try {
          const r = await post('/api/projects.rename', { id: rn.dataset.rename, name })
          // The page is addressed by slug, and a rename changes it.
          if (currentTab === 'project') goProject(r.project)
        } catch (err) { tell('Could not rename it', err.message) }
      },
    })
  }

  const dp = e.target.closest('[data-delproj]')
  if (dp) {
    const p = latest.projects.filter(x => x.id === dp.dataset.delproj)[0]
    return ask({
      title: 'Delete ' + (p ? p.name : 'this project') + '?',
      body: 'It is empty, so nothing is lost. Its token stops working.',
      confirm: 'Delete it',
      danger: true,
      onConfirm: async () => {
        try {
          await post('/api/projects.delete', { id: dp.dataset.delproj })
          if (currentTab === 'project') goTab('projects')
        } catch (err) { tell('Could not delete it', err.message) }
      },
    })
  }

  // A blocked run: it is retried from the step it stopped on, or given up. The stream takes the card away.
  const jb = e.target.closest('[data-job]')
  if (jb) {
    jb.disabled = true
    try { await post('/api/jobs.' + jb.dataset.job, { id: jb.dataset.id }) } catch (err) { tell('That did not work', err.message) }
    jb.disabled = false
    return
  }

  if (e.target.closest('[data-edit-note]')) { editingNote = true; return renderProjectPage() }
  if (e.target.closest('[data-cancel-note]')) { editingNote = false; return renderProjectPage() }
  const sn = e.target.closest('[data-save-note]')
  if (sn) {
    try { await post('/api/projects.setNote', { id: sn.dataset.saveNote, note: $('proj-note').value }) }
    catch (err) { return tell('Could not save the note', err.message) }
    editingNote = false
    return renderProjectPage()
  }
  const ex = e.target.closest('[data-export]')
  if (ex) return downloadProject(ex.dataset.export)

  const goto = e.target.closest('[data-goto]')
  if (goto) return goTab(goto.dataset.goto)

  // Last of the project handlers: a card holds buttons of its own, and they win.
  const op = e.target.closest('[data-open-project]')
  if (op) return goProject(op.dataset.openProject)

  const pick = e.target.closest('[data-pick]')
  if (pick) {
    const id = pick.dataset.pick
    if (pick.checked) picked.add(id)
    else picked.delete(id)
    pick.closest('.tile').classList.toggle('on', pick.checked)
    renderBulk()
    return
  }

  const download = e.target.closest('[data-download]')
  if (download) return window.open('/asset/' + download.dataset.download, '_blank')

  const asset = e.target.closest('[data-asset]')
  if (asset && latest) {
    // By id, never by position. The grid is rebuilt on every state frame, so an
    // index captured at render time can point at a different asset by the time
    // it is clicked — which was survivable when the only thing you could do was
    // look, and is not now that one of the buttons deletes.
    const found = latest.assets.filter(a => a.id === asset.dataset.asset)[0]
    if (found) openViewer(found)
    return
  }

  /* -- one workflow ----------------------------------------------------- */

  const mode = e.target.closest('[data-mode]')
  if (mode) { editMode = mode.dataset.mode; return renderWorkflowPage() }

  if (e.target.closest('[data-edit-desc]')) { editingDesc = true; return renderWorkflowPage() }
  if (e.target.closest('[data-cancel-desc]')) { editingDesc = false; return renderWorkflowPage() }

  const saveDesc = e.target.closest('[data-save-desc]')
  if (saveDesc) {
    try {
      await post('/api/workflows.setDescription', {
        name: saveDesc.dataset.saveDesc,
        description: $('wf-desc') ? $('wf-desc').value : '',
      })
      editingDesc = false
      /* Redrawn here rather than left to the live stream. The write pushes a
         state frame, and that frame arrives *during* the await above — so the
         page re-renders while the editor is still open, and then nothing ever
         renders again to close it. The editor sat there looking unsaved over a
         value that had been saved. */
      renderWorkflowPage()
    } catch (err) { tell('Could not save it', err.message) }
    return
  }

  const edit = e.target.closest('[data-edit]')
  if (edit) { editingStep = edit.dataset.edit; editMode = null; return renderWorkflowPage() }

  if (e.target.closest('[data-cancel-step]')) {
    editingStep = null; editMode = null
    return renderWorkflowPage()
  }

  const saveStep = e.target.closest('[data-save-step]')
  if (saveStep) {
    const body = {
      name: saveStep.dataset.wf,
      stepId: saveStep.dataset.saveStep,
      valueMode: editMode || undefined,
      sampleValue: $('sv') ? $('sv').value : undefined,
      inputName: $('iv') ? $('iv').value : undefined,
    }
    try {
      await post('/api/workflows.setStepValue', body)
      editingStep = null; editMode = null
      /* Same reason as the description above: the state frame this write causes
         lands before these flags are cleared, so the close has to be drawn. */
      renderWorkflowPage()
    } catch (err) { tell('Could not save the value', err.message) }
    return
  }

  const saveDelay = e.target.closest('[data-save-delay]')
  if (saveDelay) {
    const seconds = Number($('wf-delay') ? $('wf-delay').value : 1)
    try {
      await post('/api/workflows.setStepDelay', {
        name: saveDelay.dataset.saveDelay,
        stepDelayMs: Math.round((seconds > 0 ? seconds : 1) * 1000),
      })
      renderWorkflowPage()
    } catch (err) { tell('Could not save it', err.message) }
    return
  }

  const dropStep = e.target.closest('[data-drop-step]')
  if (dropStep) {
    const d = dropStep.dataset
    return ask({
      title: 'Remove this step?',
      body: d.dropWhat + '. The steps around it keep their order, and anything this one asked ' +
        'the agent for stops being asked. It cannot be undone \u2014 the recording it came from ' +
        'is not changed, so the only way back is to record the workflow again.',
      confirm: 'Remove it',
      danger: true,
      onConfirm: async () => {
        try {
          await post('/api/workflows.removeStep', { name: d.dropName, stepId: d.dropStep })
        } catch (err) { tell('Could not remove it', err.message) }
      },
    })
  }

  const test = e.target.closest('[data-test]')
  if (test) {
    test.disabled = true
    try { await post('/api/workflows.test', { name: test.dataset.test }) }
    catch (err) { tell('Could not start the test', err.message) }
    finally { test.disabled = false }
    return
  }

  const status = e.target.closest('[data-status]')
  if (status) {
    try { await post('/api/workflows.setStatus', { name: status.dataset.name, status: status.dataset.status }) }
    catch (err) { tell('Could not change it', err.message) }
    return
  }

  const activate = e.target.closest('[data-activate]')
  if (activate) {
    activate.disabled = true
    try { await post('/api/workflows.activate', { name: activate.dataset.activate }) }
    catch (err) { tell('Could not activate it', err.message); activate.disabled = false }
    return
  }

  const del = e.target.closest('[data-delete]')
  if (del) {
    const name = del.dataset.delete
    return ask({
      title: 'Delete ' + name + '?',
      body: 'It was recorded by hand and cannot be regenerated. Assets it produced are kept. ' +
        'To stop it running without losing it, disable it instead.',
      confirm: 'Delete it',
      danger: true,
      onConfirm: async () => {
        try {
          await post('/api/workflows.delete', { name })
          goTab('workflows')
        } catch (err) { tell('Could not delete it', err.message) }
      },
    })
  }
})

/* ---------------------------------------------------------- accounts --- */

let source = null
let inviteToken = ''
let mailOn = false
let googleOn = false

/* Each of these screens is a page with an address (/signin, /signup, /setup, /join/<token>, /welcome),
   served by the daemon, so it can be linked, bookmarked and walked with Back and Forward.
   The app itself lives at / with its own hash routes. Moving between the auth pages is a pushState, so
   Back works; a redirect the page makes for you is a replaceState, so Back does not trap you in it. */
function openGate(kind, html, title) {
  gateKind = kind
  $('auth').dataset.kind = kind
  $('gate-card').innerHTML = html
  document.title = (title || 'Atelier') + ' · Atelier'
  document.body.classList.add('authing')
  const first = $('gate-card').querySelector('input')
  if (first) first.focus()
}
function closeGate() {
  gateKind = null
  document.body.classList.remove('authing')
  setTitle()
  // Back at the app: its address is the project's, and its hash, not whichever page we were on.
  syncAddress()
}

/* Where somebody was going when they were sent to sign in, so signing in takes them there. Only an
   address inside this app is accepted: a hash route, or an invite. Anything else is ignored. */
function nextOf() {
  const n = new URLSearchParams(location.search).get('next') || ''
  return /^#[^\\s]*$/.test(n) || /^\\/join\\/[A-Za-z0-9_-]+$/.test(n) || /^\\/account(\\/(password|email))?$/.test(n) || inProject(n) ? n : ''
}
/* A project's address, with or without a # of its own. */
const inProject = (n) => /^[^\\s]+$/.test(n) && PROJECT_PATH.test(n.split('#')[0])
const withNext = (path, next) => path + (next ? '?next=' + encodeURIComponent(next) : '')
function goPath(path, replace) {
  if (location.pathname + location.search === path) return
  history[replace ? 'replaceState' : 'pushState'](null, '', path)
}
/* A link between the auth pages is a real link; this only makes following it not reload the app. */
document.addEventListener('click', (e) => {
  const a = e.target.closest && e.target.closest('a[data-page]')
  if (!a || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return
  e.preventDefault()
  goPath(a.getAttribute('href'))
  boot()
})
window.addEventListener('popstate', () => { if (document.body.classList.contains('authing') || gateKind) boot() })

const field = (id, label, type, extra, beside) =>
  '<div class="field' + (type === 'password' ? ' has-peek' : '') + '"><label for="' + id + '">' + label + '</label><input id="' + id + '" type="' + (type || 'text') + '" ' + (extra || '') + '>' +
  (type === 'password' ? '<button class="peek" type="button" data-peek="' + id + '" aria-label="Show password">Show</button>' : '') + (beside || '') + '</div>'
$('gate-card').addEventListener('click', (e) => {
  const b = e.target.closest('[data-peek]')
  if (!b) return
  const box = $(b.dataset.peek), show = box.type === 'password'
  box.type = show ? 'text' : 'password'
  b.textContent = show ? 'Hide' : 'Show'
  b.setAttribute('aria-label', (show ? 'Hide' : 'Show') + ' password')
  box.focus()
})
/* The one line for what went wrong, or, with good, what went right. */
function gateSay(text, good) { $('gate-err').className = 'gate-err' + (good ? ' good' : ''); $('gate-err').textContent = text }

/* One form, one submit, one place an error shows. */
function gateForm(run) {
  const go = $('gate-go')
  const form = $('gate-card')
  let busy = false
  form.onsubmit = async (e) => {
    e.preventDefault()
    if (busy) return
    busy = true
    gateSay('')
    go.disabled = true
    try { await run() } catch (err) { gateSay(err.message); go.disabled = false }
    busy = false
  }
  // The primary button submits the form; the others (sign out, continue) are buttons of their own.
  go.type = 'submit'
}

function showSetup() {
  openGate('setup', '<h1>Create your account</h1>' +
    '<p>This is the first account on this Atelier. It becomes admin of every project already here.</p>' +
    field('g-name', 'Your name', 'text', 'autocomplete="name" required') +
    field('g-email', 'Email', 'email', 'autocomplete="username" required') +
    field('g-pass', 'Password', 'password', 'autocomplete="new-password" required') +
    errLine + go('Create account'), 'Set up')
  gateForm(async () => {
    await post('/api/auth.setup', { name: $('g-name').value, email: $('g-email').value, password: $('g-pass').value })
    afterSignIn()
  })
}

function showLogin(note) {
  const next = nextOf()
  openGate('login', '<h1>Sign in</h1>' + (note ? '<p>' + esc(note) + '</p>' : '') + googleButton(next) +
    field('g-email', 'Email', 'email', 'autocomplete="username" required') +
    field('g-pass', 'Password', 'password', 'autocomplete="current-password" required',
      mailOn ? '<a class="beside" href="/forgot" data-page>Forgot your password?</a>' : '') +
    errLine + go('Sign in') +
    '<p class="gate-alt">New here? <a href="' + esc(withNext('/signup', next)) + '" data-page>Create an account</a></p>', 'Sign in')
  gateSay(problem())
  gateForm(async () => {
    await post('/api/auth.login', { email: $('g-email').value, password: $('g-pass').value })
    afterSignIn()
  })
}

function showSignup() {
  const next = nextOf()
  openGate('signup', '<h1>Create an account</h1>' + googleButton(next) +
    field('g-name', 'Your name', 'text', 'autocomplete="name" required') +
    field('g-email', 'Email', 'email', 'autocomplete="username" required') +
    field('g-pass', 'Password', 'password', 'autocomplete="new-password" required') +
    errLine + go('Create account') +
    '<p class="gate-alt">Already have one? <a href="' + esc(withNext('/signin', next)) + '" data-page>Sign in</a></p>', 'Create an account')
  gateForm(async () => {
    await post('/api/auth.signup', { name: $('g-name').value, email: $('g-email').value, password: $('g-pass').value })
    afterSignIn()
  })
}

/* Signed in: go where they were headed (an app page or an invite), else to the app. */
function afterSignIn() {
  const next = nextOf()
  // Which project an address shows is the daemon's to decide, so it is loaded and not drawn from here.
  if (inProject(next)) return location.replace(next)
  history.replaceState(null, '', next && next[0] === '/' ? next : '/' + next)
  boot()
}

async function showInvite(status) {
  const token = inviteToken
  let info
  try { info = await post('/api/auth.inviteInfo', { token }) }
  catch (err) {
    openGate('invite', '<h1>This invite is not valid</h1><p>' + esc(err.message) + '</p>' +
      '<div class="actions"><button class="btn primary" type="button" id="gate-go">Continue</button></div>', 'This invite is not valid')
    $('gate-go').type = 'button'
    $('gate-go').onclick = () => { inviteToken = ''; history.replaceState(null, '', '/'); boot() }
    return
  }
  const role = info.role === 'admin' ? 'an admin' : info.role === 'reporter' ? 'a reporter' : 'a user'
  const done = () => { inviteToken = ''; history.replaceState(null, '', '/'); boot() }
  if (status.signedIn) {
    openGate('invite', '<h1>Join ' + esc(info.project) + '</h1><p>You will be ' + role + ' of this project, as ' + esc(status.signedIn.email) + '.</p>' +
      errLine + go('Join'), 'Join ' + info.project)
    return gateForm(async () => { await post('/api/auth.acceptInvite', { token }); done() })
  }
  openGate('invite', '<h1>Join ' + esc(info.project) + '</h1><p>You are invited as ' + role + '. Make an account to join.</p>' + googleButton('/join/' + token) +
    field('g-name', 'Your name', 'text', 'autocomplete="name" required') + field('g-email', 'Email', 'email', 'autocomplete="username" required') +
    field('g-pass', 'Password', 'password', 'autocomplete="new-password" required') +
    errLine + go('Create account and join') +
    '<p class="gate-alt">Already have an account? <a href="' + esc(withNext('/signin', '/join/' + token)) + '" data-page>Sign in to join</a></p>', 'Join ' + info.project)
  gateForm(async () => {
    await post('/api/auth.acceptInvite', { token, name: $('g-name').value, email: $('g-email').value, password: $('g-pass').value })
    done()
  })
}

/* Pages a signed-in person opens over the app; a frame arriving must not replace one. */
const ownPage = () => gateKind === 'account' || gateKind === 'mailed' || gateKind === 'invite'
const errLine = '<p class="gate-err" id="gate-err" role="alert"></p>'
const go = (label) => '<div class="actions"><button class="btn primary" id="gate-go">' + label + '</button></div>'

/* Why Google brought somebody back without signing them in. The address carries only the key. */
const PROBLEMS = {
  google_off: 'Google sign-in is not set up here.',
  google_cancelled: 'Google sign-in was cancelled.',
  google_failed: 'Google sign-in did not work. Try again.',
  google_link: 'That email already has an account. Sign in with your password, then connect Google from your account page.',
  google_taken: 'That Google account is already connected to another account.',
}
const problem = () => PROBLEMS[new URLSearchParams(location.search).get('problem')] || ''
const G_MARK = '<svg viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.500c3.540 0 6.710 1.220 9.210 3.600l6.850-6.850C35.900 2.380 30.470 0 24 0 14.620 0 6.510 5.380 2.560 13.220l7.980 6.190C12.430 13.720 17.740 9.500 24 9.500z"/><path fill="#4285F4" d="M46.980 24.550c0-1.570-.150-3.090-.380-4.550H24v9.020h12.940c-.580 2.960-2.260 5.480-4.780 7.180l7.730 6c4.510-4.180 7.090-10.360 7.090-17.650z"/><path fill="#FBBC05" d="M10.530 28.590c-.480-1.450-.760-2.990-.760-4.590s.270-3.140.760-4.590l-7.980-6.190C.920 16.460 0 20.120 0 24c0 3.880.920 7.540 2.560 10.780l7.970-6.190z"/><path fill="#34A853" d="M24 48c6.480 0 11.930-2.130 15.890-5.810l-7.730-6c-2.150 1.450-4.920 2.300-8.160 2.300-6.260 0-11.570-4.220-13.470-9.910l-7.980 6.190C6.510 42.620 14.620 48 24 48z"/></svg>'
const googleButton = (next) => googleOn
  ? '<a class="btn g-btn" href="/auth/google/start' + (next ? '?next=' + encodeURIComponent(next) : '') + '">' + G_MARK + 'Continue with Google</a><div class="or">or</div>' : ''

function showForgot() {
  openGate('forgot', '<h1>Reset your password</h1><p>We will email you a link to choose a new one.</p>' +
    field('g-email', 'Email', 'email', 'autocomplete="username" required') + errLine + go('Email me a link') +
    '<p class="gate-alt"><a href="/signin" data-page>Back to sign in</a></p>', 'Reset your password')
  gateForm(async () => {
    const email = $('g-email').value
    await post('/api/auth.forgot', { email })
    openGate('forgot', '<h1>Check your email</h1><p>If ' + esc(email) + ' has an account, a link is on its way. It works for an hour.</p>' +
      '<p class="gate-alt"><a href="/signin" data-page>Back to sign in</a></p>', 'Check your email')
  })
}

/* What a link in an email opens. Opening it changes nothing: mail scanners open links too, so the
   person presses the button. */
async function showMailed(page, token) {
  let info
  try {
    info = await post('/api/auth.linkInfo', { token })
    if ((info.kind === 'reset') !== (page === 'reset')) throw new Error('this link is not valid any more')
  } catch (err) {
    openGate('mailed', '<h1>This link does not work</h1><p>It was already used, or it is too old.</p>' +
      '<p class="gate-alt"><a href="' + (page === 'reset' ? '/forgot' : '/account') + '" data-page>Get a new one</a></p>', 'This link does not work')
    return
  }
  if (page === 'reset') {
    openGate('mailed', '<h1>Choose a new password</h1><p>For ' + esc(info.email) + '. Every other device is signed out.</p>' +
      '<input type="hidden" autocomplete="username" value="' + esc(info.email) + '">' +
      field('g-pass', 'New password', 'password', 'autocomplete="new-password" required') + errLine + go('Change password'), 'Choose a new password')
    $('g-pass').focus()
    return gateForm(async () => {
      await post('/api/auth.reset', { token, password: $('g-pass').value })
      history.replaceState(null, '', '/'); gateKind = null; boot()
    })
  }
  openGate('mailed', '<h1>Confirm your email</h1><p>' + esc(info.email) + '</p>' + errLine + go('Confirm'), 'Confirm your email')
  gateForm(async () => {
    await post('/api/auth.verify', { token })
    openGate('mailed', '<h1>Email confirmed</h1><p>' + esc(info.email) + '</p><p class="gate-alt"><a href="/" data-page>Continue</a></p>', 'Email confirmed')
  })
}

async function resend(button) {
  button.disabled = true
  try { await post('/api/auth.sendVerification'); gateSay(''); button.textContent = 'Sent' }
  catch (err) { gateSay(err.message); button.disabled = false }
}

/* A new account with no project: the address is confirmed before it can make one. */
function showConfirm(me) {
  goPath('/welcome', true)
  openGate('confirm', '<h1>Confirm your email</h1><p>We sent a link to ' + esc(me.email) + '. Open it to continue.</p>' + errLine +
    '<div class="actions"><button class="btn primary" type="button" id="gate-resend">Send it again</button>' +
    '<button class="btn" type="button" id="gate-out">Sign out</button></div>' +
    '<p class="gate-alt">Wrong address? <a href="/account/email" data-page>Change it</a></p>', 'Confirm your email')
  $('gate-resend').onclick = () => resend($('gate-resend'))
  $('gate-out').onclick = signOut
}

function showAccount(me, path) {
  const back = '<p class="gate-alt"><a href="/account" data-page>Back</a></p>'
  if (path === '/account/password') {
    openGate('account', '<h1>Change password</h1>' +
      field('g-now', 'Current password', 'password', 'autocomplete="current-password" required') +
      field('g-pass', 'New password', 'password', 'autocomplete="new-password" required') + errLine + go('Change password') + back, 'Change password')
    return gateForm(async () => {
      await post('/api/auth.changePassword', { current: $('g-now').value, password: $('g-pass').value })
      openGate('account', '<h1>Password changed</h1><p>Every other device was signed out.</p>' + back, 'Password changed')
    })
  }
  if (path === '/account/email' && mailOn) {
    openGate('account', '<h1>Change email</h1><p>It changes when you open the link we send to the new address.</p>' +
      field('g-email', 'New email', 'email', 'autocomplete="email" required') +
      field('g-pass', 'Password', 'password', 'autocomplete="current-password" required') + errLine + go('Send the link') + back, 'Change email')
    return gateForm(async () => {
      const r = await post('/api/auth.changeEmail', { email: $('g-email').value, password: $('g-pass').value })
      openGate('account', '<h1>Check your email</h1><p>Open the link we sent to ' + esc(r.sentTo) + '.</p>' + back, 'Check your email')
    })
  }
  const row = (name, value, action) => '<div><span><b>' + name + '</b>' + value + '</span>' + action + '</div>'
  openGate('account', '<h1>' + esc(me.name) + '</h1>' + errLine +
    '<div class="set">' +
    row('Email', esc(me.email) + (me.verified ? '' : ' (not confirmed)'),
      !me.verified ? '<button class="btn" type="button" id="gate-resend">Send the link</button>'
        : mailOn && me.password ? '<a class="btn" href="/account/email" data-page>Change</a>' : '') +
    (me.password ? row('Password', 'Set', '<a class="btn" href="/account/password" data-page>Change</a>')
      : mailOn ? row('Password', 'Not set', '<a class="btn" href="/forgot" id="set-pass">Set a password</a>') : '') +
    (me.google ? row('Google', esc(me.google), me.password ? '<button class="btn" type="button" id="g-off">Disconnect</button>' : '')
      : googleOn ? row('Google', 'Not connected', '<a class="btn" href="/auth/google/start?link=1">Connect Google</a>') : '') +
    '</div>' +
    (!me.verified && mailOn && me.password ? '<p class="gate-alt">Wrong address? <a href="/account/email" data-page>Change it</a></p>' : '') +
    '<p class="gate-alt"><a href="/" data-page>Back to Atelier</a></p>', 'Account')
  gateSay(problem())
  if ($('gate-resend')) $('gate-resend').onclick = () => resend($('gate-resend'))
  if ($('g-off')) $('g-off').onclick = async () => {
    try { await post('/api/auth.disconnectGoogle'); boot() } catch (err) { gateSay(err.message) }
  }
  // No password yet: the link that resets one also sets the first.
  if ($('set-pass')) $('set-pass').onclick = async (e) => {
    e.preventDefault()
    try { await post('/api/auth.forgot', { email: me.email }); gateSay('We sent a link to ' + me.email + '.', true) }
    catch (err) { gateSay(err.message) }
  }
}

function showNoProject() {
  goPath('/welcome', true)
  openGate('noproject', '<h1>You are not in a project</h1>' +
    '<p>Make one, or open an invite link an admin sent you.</p>' +
    field('g-name', 'Project name') +
    errLine +
    '<div class="actions"><button class="btn primary" id="gate-go">Create project</button>' +
    '<button class="btn" type="button" id="gate-out">Sign out</button></div>', 'Welcome')
  $('gate-out').onclick = signOut
  gateForm(async () => {
    const made = await post('/api/projects.create', { name: $('g-name').value })
    await post('/api/projects.activate', { id: made.project.id })
  })
}

/* Somebody else's project and one that is not there look the same, so an address says nothing about whose exist. */
function showMissing() {
  openGate('missing', '<h1>Project not found</h1><p>It may have been renamed or deleted, or you may not be in it. Ask one of its admins for an invite.</p>' + errLine +
    go('Go to your project'), 'Project not found')
  gateForm(async () => { location.assign('/') })
}

/* Where a page load, a sign-in and a lost session all end up: ask the daemon who
   this is, and show whichever screen the answer calls for. */
async function boot(known) {
  let status = known && known.status
  try { if (!status) status = await post('/api/auth.status') }
  catch (err) {
    openGate('down', '<h1>Cannot reach Atelier</h1><p>' + esc(err.message) + '</p>', 'Offline')
    return setTimeout(boot, 3000)
  }
  mailOn = !!status.mail
  googleOn = !!status.google
  // Sent here from an address with a # of its own, which only the browser knew.
  if (!status.signedIn && location.pathname === '/signin' && location.hash) goPath(withNext('/signin', (inProject(nextOf()) ? nextOf().split('#')[0] : '') + location.hash), true)
  const path = location.pathname
  const mailed = /^\\/(reset|verify)\\/([A-Za-z0-9_-]+)$/.exec(path)
  if (mailed) return showMailed(mailed[1], mailed[2])
  const joining = /^\\/join\\/([A-Za-z0-9_-]+)$/.exec(path)
  // An invite link from before the invite had a page of its own.
  const legacy = new URLSearchParams(location.search).get('invite')
  if (legacy) { history.replaceState(null, '', '/join/' + encodeURIComponent(legacy)); return boot() }
  if (joining) { inviteToken = joining[1]; return showInvite(status) }
  if (!status.accounts) { goPath('/setup', true); return showSetup() }
  if (!status.signedIn) {
    stopAll()
    if (path === '/signup') return showSignup()
    if (path === '/signin') return showLogin()
    if (path === '/forgot') return showForgot()
    // Anywhere else needs a person: send them to sign in, remembering where they were going.
    goPath(withNext('/signin', location.hash && location.pathname === '/' ? location.hash : path.indexOf('/account') === 0 ? path : PROJECT_PATH.test(path) ? path + location.hash : ''), true)
    return showLogin()
  }
  // Signed in, these pages have nothing for them.
  if (path === '/signin' || path === '/signup' || path === '/setup' || path === '/forgot') {
    const next = nextOf()
    if (inProject(next)) return location.replace(next)
    history.replaceState(null, '', next && next[0] === '/' ? next : '/' + next)
    return boot()
  }
  if (path.indexOf('/account') === 0) return showAccount(status.signedIn, path)
  if (known && known.missing) return showMissing()
  if (gateKind !== 'noproject' && gateKind !== 'confirm') {
    if (latest && !latest.noProject) closeGate()
    else gateKind = null
  }
  if (known && known.frame) render(known.frame)
  if (source) source.close()
  source = new EventSource('/events')
  source.onmessage = (e) => { render(JSON.parse(e.data)) }
  // A refused stream does not retry on its own. Ask again who we are: still
  // signed in, it reconnects; signed out, the sign-in screen appears.
  source.onerror = () => { if (source && source.readyState === 2) setTimeout(boot, 2000) }
}

async function signOut() {
  try { await post('/api/auth.logout') } catch (e) { /* already signed out */ }
  stopAll()
  gateKind = null
  history.replaceState(null, '', '/signin')
  boot()
}
$('signout').onclick = signOut

// The daemon knew who this is from the cookie and sent the answer with the page, so nothing is asked and
// nothing is drawn that then turns out to be wrong. Later calls, after signing in or out, ask.
boot(JSON.parse($('start').textContent))
</script>
<i id="drawn" hidden></i>
</body>
</html>`
