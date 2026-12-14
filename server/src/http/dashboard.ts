/**
 * The dashboard at http://127.0.0.1:7717 — the answer to "is it working, what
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

export const dashboardHtml = (version: string) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Atelier</title>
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
  :root[data-drawer="closed"]{--side:68px}

  /* color-scheme follows the attribute so form controls, scrollbars and the
     caret come from the right set without any of them being restyled by hand. */
  :root{color-scheme:dark}
  :root[data-theme="light"]{color-scheme:light}
  *{box-sizing:border-box}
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
  .brand{display:flex;align-items:center;gap:10px;padding:0 6px;height:30px;flex:none}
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

  /* Collapsed, every row is its icon — including the wordmark, which becomes
     the glyph it already starts with. The labels are not merely hidden: they
     are taken out of the layout, or the row stays as wide as its text and the
     column scrolls sideways. */
  :root[data-drawer="closed"] .nav .label-text,
  :root[data-drawer="closed"] .nav .badge,
  :root[data-drawer="closed"] .brand b{display:none}
  :root[data-drawer="closed"] .nav button{justify-content:center;padding:10px 0}
  :root[data-drawer="closed"] .brand{justify-content:center;padding:0}

  /* The version, at the foot of the column. It used to sit next to the
     wordmark, where it read as part of the name. */
  .side-version{margin-top:auto;text-align:center;font-family:var(--mono);font-size:10px;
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
  .hbtn:hover{background:var(--sunk);color:var(--ink)}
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
  .donut-wrap{display:flex;flex-direction:column;align-items:center;gap:12px}
  .donut-legend{display:flex;flex-direction:column;gap:7px;width:100%;font-size:12px}
  .donut-legend div{display:flex;align-items:center;gap:8px;color:var(--dim)}
  .donut-legend i{width:9px;height:9px;border-radius:3px;flex:none}
  .donut-legend b{margin-left:auto;font-variant-numeric:tabular-nums;color:var(--ink)}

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
  #v-prompt::-webkit-scrollbar{width:5px}
  #v-prompt::-webkit-scrollbar-thumb{background:var(--line);border-radius:3px}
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
  .ask-detail{margin:10px 0 0;padding:10px 12px;background:var(--sunk);border:1px solid var(--line);border-radius:8px;
    font-size:12.5px;white-space:pre-wrap;word-break:break-word;max-height:160px;overflow:auto}
  .ask-actions{display:flex;flex-wrap:wrap;gap:8px;margin-top:12px;align-items:center}
  .ask-input{flex:1 1 180px;min-width:0;padding:8px 10px;border-radius:8px;border:1px solid var(--line);
    background:var(--panel);color:inherit;font:inherit}
  .ask-err{color:var(--bad,#e5484d);font-size:12.5px;margin:8px 0 0}
  /* Sign-in and sign-up are pages, not a layer over the app: while one is up the
     app is not drawn at all, so nothing about a project shows to a person who is
     not in it, and there is nothing behind it to reach. */
  #auth{display:none;min-height:100vh;flex-direction:column;align-items:center;justify-content:center;gap:22px;padding:24px;box-sizing:border-box}
  body.authing #auth{display:flex}
  body.authing .app{display:none}
  .auth-brand{display:flex;align-items:center;gap:10px}
  .auth-brand .glyph{width:32px;height:32px;border-radius:9px;background:var(--accent);color:#fff;display:grid;place-items:center;font-family:var(--serif);font-weight:600}
  .auth-brand b{font-family:var(--serif);font-size:20px;letter-spacing:-.01em}
  .auth-card{width:min(400px,100%);padding:26px;border-radius:14px;background:var(--panel);
    border:1px solid var(--line);display:flex;flex-direction:column;gap:12px;box-sizing:border-box}
  .auth-card h3{margin:0;font-size:20px}
  .auth-card p{margin:0;color:var(--dim)}
  .auth-card .field{display:flex;flex-direction:column;gap:5px}
  .gate-err{margin:0;font-size:12.5px;color:var(--bad,#e5484d)}
  .gate-alt{font-size:12.5px;color:var(--dim);margin:0}
  .ask-card .field{display:flex;flex-direction:column;gap:5px}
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
<body class="authing">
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
        <span class="who" id="who" hidden></span>
        <button class="hlink" id="signout" type="button" hidden><span>Sign out</span></button>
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
      <!-- Never behind a tab. A parked job and a detached browser are the states
           where Atelier is stuck waiting on a person. -->
      <div id="attention"></div>

      <div role="tabpanel" id="panel-overview" aria-labelledby="tab-overview">
        <section class="kpis" id="kpis"></section>

        <section class="split">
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
          <div class="card pad">
            <div class="sec-head"><h2>Outcomes</h2></div>
            <div class="donut-wrap"><div id="chart-donut"></div>
              <div class="donut-legend" id="donut-legend"></div></div>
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
<main id="auth"><div class="auth-brand"><span class="glyph">A</span><b>Atelier</b></div><div class="auth-card" id="gate-card"></div></main>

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

const TABS = ['overview', 'workflows', 'runs', 'assets', 'projects', 'connect', 'workflow', 'project']
const TITLES = {
  overview: ['Overview', 'A little of everything, so the first screen answers the question'],
  workflows: ['Workflows', 'What this project can do, and whether it still can'],
  runs: ['Runs', 'What has run, and how it went'],
  assets: ['Assets', 'What the workflows produced'],
  projects: ['Projects', 'Each keeps its own workflows, runs and assets'],
  project: ['Projects', 'What it holds, and how to take it with you'],
  connect: ['Connect', 'A browser to run in, and an agent to call it'],
  workflow: ['Workflows', 'Every step, in the order replay runs them'],
}

/* Held outside render(), which runs on every state frame and every 25s
   regardless. Deriving the visible tab from the data would snap the page back
   under the reader mid-sentence. */
let currentTab = 'overview'
/* Which workflow the workflow tab is showing, by name — in the URL, so the
   extension popup can link straight to one. */
let openWorkflow = null
/* Likewise the project page, by slug. */
let openProject = null
let latest = null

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
    tab.tabIndex = on ? 0 : -1
  }
  $('page-title').textContent = TITLES[currentTab][0]
  $('page-sub').textContent = TITLES[currentTab][1]
  if (currentTab === 'workflow' && latest) renderWorkflowPage()
  if (currentTab === 'project' && latest) renderProjectPage()
}

function goTab(t, opts) {
  if (TABS.indexOf(t) < 0) return
  currentTab = t
  if (t !== 'workflow') openWorkflow = null
  if (t !== 'project') openProject = null
  const want = t === 'workflow' ? 'workflow/' + encodeURIComponent(openWorkflow)
    : t === 'project' ? 'project/' + encodeURIComponent(openProject) : t
  if (decodeURIComponent(location.hash.slice(1)) !== want) history.replaceState(null, '', '#' + want)
  applyTab()
  if (opts && opts.focus && $('tab-' + t)) $('tab-' + t).focus()
}

function goProject(slug) {
  openProject = slug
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
const NAV = ['overview', 'workflows', 'runs', 'assets', 'connect']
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

function donut(parts) {
  const total = parts.reduce((n, p) => n + p.n, 0)
  const R = 46, C = 2 * Math.PI * R
  let offset = 0
  let svg = '<svg viewBox="0 0 120 120" width="164" height="164" role="img" aria-label="Run outcomes">' +
    '<circle cx="60" cy="60" r="' + R + '" fill="none" stroke="var(--line)" stroke-width="15"/>'
  if (total) {
    for (const p of parts) {
      if (!p.n) continue
      const len = (p.n / total) * C
      svg += '<circle cx="60" cy="60" r="' + R + '" fill="none" stroke="' + p.color + '" stroke-width="15" ' +
        'stroke-dasharray="' + len + ' ' + (C - len) + '" stroke-dashoffset="' + (-offset) + '" ' +
        'transform="rotate(-90 60 60)" stroke-linecap="butt"><title>' + p.label + ': ' + p.n + '</title></circle>'
      offset += len
    }
  }
  svg += '<text x="60" y="57" text-anchor="middle" font-size="21" font-weight="700" fill="var(--ink)">' +
    total + '</text>' +
    '<text x="60" y="72" text-anchor="middle" font-size="9" fill="var(--faint)">' +
    (total === 1 ? 'run' : 'runs') + '</text></svg>'
  return svg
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
  return '<div class="wl-row"' + (admin ? ' role="link" tabindex="0" data-open-project="' + esc(p.slug) + '"' : '') + '>' +
    '<div class="wl-top"><span class="mono-tile ' + (isHere ? 'pending' : '') + '" aria-hidden="true">' +
    esc(String(p.name.charAt(0) || '?').toUpperCase()) + '</span>' +
    '<div class="wl-main"><span class="wl-name">' + esc(p.name) + '</span>' +
    '<span class="wl-site">' + esc(p.slug) + '</span></div>' +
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
  const p = (latest.projects || []).filter(x => x.slug === openProject)[0]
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
      : '<span>' + esc(p.slug) + '</span>') + '</p></div></div>' +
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
    peopleHtml(p) +
    '</div></div></div>')
}

/* ---------------------------------------------------------- people --- */

/* Held between renders: the page is redrawn under an open invite on every frame. */
let peopleFor = null
let people = null
let pendingInv = null
let newInvite = null
let inviteRole = 'user'

async function loadPeople(pid) {
  try {
    const m = await post('/api/members.list', { projectId: pid })
    const i = await post('/api/invites.list', { projectId: pid })
    if (peopleFor !== pid) return
    people = m.members
    pendingInv = i.invites
  } catch (err) {
    people = null
    pendingInv = null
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

function roleOptions(current) {
  return ['admin', 'user'].map(r =>
    '<option value="' + r + '"' + (r === current ? ' selected' : '') + '>' + (r === 'admin' ? 'Admin' : 'User') + '</option>').join('')
}

function peopleHtml(p) {
  const head = '<h3 class="wd-steps-head" style="margin-top:34px">People <span>' + (people ? people.length : '') + '</span></h3>' +
    '<p class="wd-lede wf-desc">Admins can open this page. Users can use everything else in the project.</p>'
  if (!people) return head + '<p class="wd-lede wf-desc none">Loading</p>'
  const me = latest.me ? latest.me.id : null
  const rows = people.map(m =>
    '<div class="pp-row"><div class="pp-who"><b>' + esc(m.name) + (m.id === me ? ' (you)' : '') + '</b><span>' + esc(m.email) + '</span></div>' +
    '<select class="pp-role" data-member-role="' + esc(m.id) + '" data-project="' + esc(p.id) + '" aria-label="Role of ' + esc(m.name) + '">' + roleOptions(m.role) + '</select>' +
    '<button class="btn sm danger" data-member-remove="' + esc(m.id) + '" data-member-name="' + esc(m.name) + '" data-project="' + esc(p.id) + '">Remove</button></div>').join('')
  const pending = (pendingInv || []).map(i =>
    '<div class="pp-row"><div class="pp-who"><b>Invite link for ' + (i.role === 'admin' ? 'an admin' : 'a user') + '</b>' +
    '<span>Expires ' + new Date(i.expiresAt).toLocaleDateString() + (i.createdBy ? ' &middot; made by ' + esc(i.createdBy) : '') + '</span></div>' +
    '<button class="btn sm" data-invite-revoke="' + esc(i.id) + '" data-project="' + esc(p.id) + '">Revoke</button></div>').join('')
  const fresh = newInvite && newInvite.project === p.id
    ? '<div class="pp-link"><span>Send this link. It works once, and it is not shown again.</span><code>' + esc(newInvite.url) + '</code>' +
      '<div><button class="btn sm primary" data-invite-copy="1">Copy link</button> <button class="btn sm" data-invite-done="1">Done</button></div></div>'
    : ''
  return head + '<div class="pp">' + rows + '</div>' +
    (pending ? '<h4 class="wd-steps-head" style="margin-top:22px;font-size:13px">Invites waiting</h4><div class="pp">' + pending + '</div>' : '') +
    '<div class="pp-new"><select class="pp-role" id="invite-role" aria-label="Role for the invite">' + roleOptions(inviteRole) + '</select>' +
    '<button class="btn" data-invite-new="' + esc(p.id) + '">Create invite link</button></div>' + fresh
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
    const res = await fetch('/project.zip?' + q)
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
  const res = await fetch('/project-import?' + q, { method: 'POST', body: file, headers: { 'x-atelier-ui': '1' } })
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
      goProject(r.project.slug)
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

/* ------------------------------------------------------------ render --- */

function render(d) {
  latest = d
  $('who').textContent = d.me ? d.me.name + (d.role ? ' · ' + d.role : '') : ''
  $('who').hidden = !d.me
  $('signout').hidden = !d.me
  // A person who belongs to no project sees nothing of anyone's: only the way to make one.
  if (d.noProject) { if (gateKind !== 'noproject') showNoProject(); return }
  if (gateKind === 'noproject') closeGate()
  // The credential and its revocation are the project's admins'; a user still copies and downloads the file.
  $('mcp-rotate').hidden = d.role !== 'admin'
  const blocked = d.jobs.filter(j => j.status === 'blocked')
  const active = d.jobs.filter(j => j.status === 'running' || j.status === 'queued')
  const attached = d.browsers.length > 0
  const decaying = (d.unhealthy || []).length
  const toActivate = (d.pendingActivation || []).length

  /* -- attention: only what is true, and never twice ------------------- */
  const cards = []
  for (const j of blocked) {
    cards.push('<div class="wf fragile" style="margin-bottom:14px"><div class="wf-top">' +
      '<span class="wf-name" style="cursor:default">' + esc(j.workflowName) + '</span>' +
      '<span class="tag bad">paused</span></div>' +
      '<p class="wf-desc">' + esc(j.blockedReason || 'Paused.') + ' Resume it from the Atelier popup.</p></div>')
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
  document.title = (asked.length ? '(' + asked.length + ') ' : '') + 'Atelier'
  paint($('attention'), cards.join(''))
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
  const failedRuns = totalRuns - okRuns
  $('chart-donut').innerHTML = donut([
    { label: 'succeeded', n: okRuns, color: 'var(--ok)' },
    { label: 'failed', n: failedRuns, color: 'var(--bad)' },
  ])
  $('donut-legend').innerHTML = totalRuns
    ? '<div><i style="background:var(--ok)"></i>Succeeded<b>' + okRuns + '</b></div>' +
      '<div><i style="background:var(--bad)"></i>Failed<b>' + failedRuns + '</b></div>'
    : '<div style="color:var(--faint)">Nothing has run yet.</div>'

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

  /* -- projects ---------------------------------------------------------- */
  const projects = d.projects || []
  // Not named active: that is already the list of running jobs in this function.
  const here = d.activeProject
  $('proj-name').textContent = here ? here.name : '—'

  $('proj-menu').innerHTML = projects.map(p =>
    '<li><button role="option" data-switch="' + esc(p.id) + '"' +
    (here && p.id === here.id ? ' aria-selected="true"' : '') + '>' +
    esc(p.name) +
    '<span class="meta">' + p.contents.workflows + ' workflows · ' + p.contents.assets + ' assets</span>' +
    '</button></li>').join('')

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
      fetch('/asset/' + a.id)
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
    const res = await fetch('/mcp.json' + (here ? '?project=' + encodeURIComponent(here.id) : ''))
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
      : ' <span class="tag warn">exploring off</span> Allow it in the extension popup to let an agent browse.'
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
    try { goProject((await post('/api/projects.create', { name: name.trim() })).project.slug) }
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

async function post(path, body) {
  const res = await fetch(path, {
    method: 'POST',
    // x-atelier-ui is what a page on another origin cannot send: it is how the
    // daemon knows a write that carries the session cookie came from here.
    headers: { 'content-type': 'application/json', 'x-atelier-ui': '1' },
    body: JSON.stringify(body || {}),
  })
  // Signed out underneath us (a restart, an expiry): say so and ask again,
  // rather than failing every button with a message about JSON.
  if (res.status === 401) { setTimeout(boot, 0); throw new Error('You are signed out') }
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

  const mk = e.target.closest('[data-invite-new]')
  if (mk) {
    const pid = mk.dataset.inviteNew
    try {
      const made = await post('/api/invites.create', { projectId: pid, role: $('invite-role').value })
      newInvite = { project: pid, url: location.origin + '/?invite=' + made.token }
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
          if (currentTab === 'project') goProject(r.project.slug)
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
let gateKind = null
let inviteToken = new URLSearchParams(location.search).get('invite') || ''

function openGate(kind, html) {
  gateKind = kind
  $('gate-card').innerHTML = html
  document.body.classList.add('authing')
  const first = $('gate-card').querySelector('input')
  if (first) first.focus()
}
function closeGate() { gateKind = null; document.body.classList.remove('authing') }

const field = (id, label, type, extra) =>
  '<div class="field"><label for="' + id + '">' + label + '</label><input id="' + id + '" type="' + (type || 'text') + '" ' + (extra || '') + '></div>'

/* The routes that make a session need no session, and say so by being public. */
async function authPost(path, body) {
  const res = await fetch(path, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-atelier-ui': '1' }, body: JSON.stringify(body || {}),
  })
  const payload = await res.json()
  if (payload.ok === false) throw new Error(payload.error)
  return payload.result
}

/* One form, one submit, one place an error shows. */
function gateForm(run) {
  const go = $('gate-go')
  const submit = async () => {
    $('gate-err').textContent = ''
    go.disabled = true
    try { await run() } catch (err) { $('gate-err').textContent = err.message; go.disabled = false }
  }
  go.onclick = submit
  $('gate-card').onkeydown = (e) => { if (e.key === 'Enter') submit() }
}

function showSetup() {
  openGate('setup', '<h3>Create your account</h3>' +
    '<p>This is the first account on this Atelier. It becomes admin of every project already here.</p>' +
    field('g-name', 'Your name') +
    field('g-email', 'Email', 'email', 'autocomplete="username"') +
    field('g-pass', 'Password (10 characters or more)', 'password', 'autocomplete="new-password"') +
    '<p class="gate-err" id="gate-err" role="alert"></p>' +
    '<div class="actions"><button class="btn primary" id="gate-go">Create account</button></div>')
  gateForm(async () => {
    await authPost('/api/auth.setup', { name: $('g-name').value, email: $('g-email').value, password: $('g-pass').value })
    boot()
  })
}

function showLogin(note) {
  openGate('login', '<h3>Sign in</h3>' + (note ? '<p>' + esc(note) + '</p>' : '') +
    field('g-email', 'Email', 'email', 'autocomplete="username"') +
    field('g-pass', 'Password', 'password', 'autocomplete="current-password"') +
    '<p class="gate-err" id="gate-err" role="alert"></p>' +
    '<div class="actions"><button class="btn primary" id="gate-go">Sign in</button></div>' +
    '<p class="gate-alt">New here? Ask an admin of a project for an invite link.</p>')
  gateForm(async () => {
    await authPost('/api/auth.login', { email: $('g-email').value, password: $('g-pass').value })
    boot()
  })
}

async function showInvite(status) {
  let info
  try { info = await authPost('/api/auth.inviteInfo', { token: inviteToken }) }
  catch (err) {
    openGate('invite', '<h3>This invite is not valid</h3><p>' + esc(err.message) + '</p>' +
      '<div class="actions"><button class="btn primary" id="gate-go">Continue</button></div>')
    $('gate-go').onclick = () => { inviteToken = ''; history.replaceState(null, '', location.pathname + location.hash); boot() }
    return
  }
  const role = info.role === 'admin' ? 'an admin' : 'a user'
  const done = () => { inviteToken = ''; history.replaceState(null, '', location.pathname + location.hash); boot() }
  if (status.signedIn) {
    openGate('invite', '<h3>Join ' + esc(info.project) + '</h3><p>You will be ' + role + ' of this project, as ' + esc(status.signedIn.email) + '.</p>' +
      '<p class="gate-err" id="gate-err" role="alert"></p>' +
      '<div class="actions"><button class="btn primary" id="gate-go">Join</button></div>')
    return gateForm(async () => { await authPost('/api/auth.acceptInvite', { token: inviteToken }); done() })
  }
  openGate('invite', '<h3>Join ' + esc(info.project) + '</h3><p>You are invited as ' + role + '. Make an account to join.</p>' +
    field('g-name', 'Your name') + field('g-email', 'Email', 'email', 'autocomplete="username"') +
    field('g-pass', 'Password (10 characters or more)', 'password', 'autocomplete="new-password"') +
    '<p class="gate-err" id="gate-err" role="alert"></p>' +
    '<div class="actions"><button class="btn primary" id="gate-go">Create account and join</button></div>' +
    '<p class="gate-alt">Already have an account? <button class="linkbtn" id="gate-signin">Sign in first</button></p>')
  $('gate-signin').onclick = () => showLogin('Sign in, then you can join ' + info.project + '.')
  gateForm(async () => {
    await authPost('/api/auth.acceptInvite', { token: inviteToken, name: $('g-name').value, email: $('g-email').value, password: $('g-pass').value })
    done()
  })
}

function showNoProject() {
  openGate('noproject', '<h3>You are not in a project</h3>' +
    '<p>Make one, or open an invite link an admin sent you.</p>' +
    field('g-name', 'Project name') +
    '<p class="gate-err" id="gate-err" role="alert"></p>' +
    '<div class="actions"><button class="btn primary" id="gate-go">Create project</button>' +
    '<button class="btn" id="gate-out">Sign out</button></div>')
  $('gate-out').onclick = signOut
  gateForm(async () => {
    const made = await post('/api/projects.create', { name: $('g-name').value })
    await post('/api/projects.activate', { id: made.project.id })
  })
}

/* Where a page load, a sign-in and a lost session all end up: ask the daemon who
   this is, and show whichever screen the answer calls for. */
async function boot() {
  let status
  try { status = await authPost('/api/auth.status') }
  catch (err) {
    openGate('down', '<h3>Cannot reach Atelier</h3><p>' + esc(err.message) + '</p>')
    return setTimeout(boot, 3000)
  }
  if (inviteToken) return showInvite(status)
  if (!status.accounts) return showSetup()
  if (!status.signedIn) return showLogin()
  if (gateKind !== 'noproject') closeGate()
  if (source) source.close()
  source = new EventSource('/events')
  source.onmessage = (e) => { render(JSON.parse(e.data)) }
  // A refused stream does not retry on its own. Ask again who we are: still
  // signed in, it reconnects; signed out, the sign-in screen appears.
  source.onerror = () => { if (source.readyState === 2) setTimeout(boot, 2000) }
}

async function signOut() {
  try { await post('/api/auth.logout') } catch (e) { /* already signed out */ }
  if (source) { source.close(); source = null }
  latest = null
  boot()
}
$('signout').onclick = signOut

boot()
</script>
</body>
</html>`
