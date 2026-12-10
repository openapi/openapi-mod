// HTML pages shown in the browser during sign-in, in the layout of the
// signed-in console.openapi.com (AdminLTE 3): a collapsed light sidebar with
// the round purple logo, a white top navbar with the wallet ("Ricarica") and
// the account, a page title with breadcrumbs, a hero card, a callout, cards
// with a coloured top border and a footer with the buttons, the page footer.

export const BRAND = {
  purple: "#6E3E91",
  navy: "#064173",
  link: "#007bff",
  success: "#28a745",
  info: "#17a2b8",
  danger: "#dc3545",
  warning: "#ffc107",
  bg: "#f4f6f9",
  muted: "#6c757d",
  logo: "https://console.openapi.com/assets/img/logo.webp",
};

export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Mask an email for display: f*******o@gmail.com */
export function maskEmail(email) {
  const [user, domain] = String(email || "").split("@");
  if (!domain) return "";
  return `${user[0]}${"*".repeat(Math.max(1, user.length - 2))}${user.length > 1 ? user.at(-1) : ""}@${domain}`;
}

// Small inline icons in the console's grey line style.
const ICON = {
  info: `<svg viewBox="0 0 16 16" width="16" height="16"><circle cx="8" cy="8" r="8" fill="currentColor"/><rect x="7.1" y="7" width="1.8" height="5" fill="#fff"/><circle cx="8" cy="4.6" r="1.1" fill="#fff"/></svg>`,
  warn: `<svg viewBox="0 0 16 16" width="16" height="16"><path d="M8 1l7.5 13.5H.5z" fill="currentColor"/><rect x="7.1" y="5.5" width="1.8" height="5" fill="#fff"/><circle cx="8" cy="12.3" r="1" fill="#fff"/></svg>`,
  wallet: `<svg viewBox="0 0 16 16" width="15" height="15"><rect x="1" y="3" width="14" height="11" rx="1.5" fill="#6c757d"/><rect x="10" y="7" width="5" height="3" fill="#fff"/></svg>`,
  user: `<svg viewBox="0 0 16 16" width="13" height="13"><circle cx="8" cy="5" r="3.2" fill="#6c757d"/><path d="M1.5 15c.6-3.6 3.3-5.5 6.5-5.5s5.9 1.9 6.5 5.5z" fill="#6c757d"/></svg>`,
  dot: `<span style="display:inline-block;width:6px;height:6px;border-radius:50%;background:#adb5bd"></span>`,
};

/**
 * A full console page.
 * @param {object} o
 * @param {string} o.title       page title (h1) and <title>
 * @param {string[]} [o.crumbs]  breadcrumbs after Home
 * @param {string} [o.hero]      HTML of the hero card's text
 * @param {{tone?:'info'|'warning', title:string, body:string}} [o.callout]
 * @param {string} [o.body]      HTML of the main area (cards)
 * @param {string|null} [o.account]  shown at the top right
 * @param {number|null} [o.credit]   wallet credit in the "Ricarica" badge
 * @param {boolean} [o.autoClose]
 */
export function page({ title, crumbs = [], hero = "", callout = null, body = "", account = null, credit = null, autoClose = false }) {
  const tone = callout?.tone === "warning" ? BRAND.warning : BRAND.info;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} | Openapi®</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css?family=Source+Sans+Pro:300,400,600,700&display=swap" rel="stylesheet">
<style>
*{box-sizing:border-box}
html,body{margin:0;min-height:100%}
body{font-family:"Source Sans Pro",-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;font-size:1rem;font-weight:400;line-height:1.5;color:#212529;background:${BRAND.bg}}
a{color:${BRAND.link};text-decoration:none}
.sidebar{position:fixed;top:0;left:0;bottom:0;width:60px;background:#fff;border-right:1px solid #dee2e6;display:flex;flex-direction:column;align-items:center;padding-top:7px;gap:15px;z-index:2}
.sidebar img{width:33px;height:33px;border-radius:50%;margin-bottom:12px}
.sidebar i{display:block;width:12px;height:12px;border-radius:50%;border:2px solid #6c757d;opacity:.6}
.main{margin-left:60px;min-height:100vh;display:flex;flex-direction:column}
.navbar{height:46px;background:#fff;display:flex;align-items:center;padding:0 1rem;gap:1.2rem;color:#6c757d;font-size:.95rem}
.navbar .burger{font-size:1.15rem;color:#6c757d}
.navbar .wallet{display:flex;align-items:center;gap:.3rem}
.badge-ok{background:${BRAND.success};color:#fff;font-size:.72rem;font-weight:700;border-radius:.25rem;padding:.1rem .3rem}
.navbar .right{margin-left:auto;display:flex;align-items:center;gap:.35rem}
.content{flex:1;padding:.9rem 1rem 1rem}
.content-header{display:flex;align-items:center;justify-content:space-between;padding:.4rem .5rem 1.2rem}
.content-header h1{font-size:1.8rem;font-weight:400;margin:0;color:#212529}
.breadcrumb{font-size:1rem;color:#6c757d}.breadcrumb a{color:${BRAND.link}}.breadcrumb span.sep{padding:0 .5rem;color:#6c757d}
.card{background:#fff;border-radius:.25rem;box-shadow:0 0 1px rgba(0,0,0,.125),0 1px 3px rgba(0,0,0,.2);margin-bottom:1rem;display:flex;flex-direction:column}
.card.outline-success{border-top:3px solid ${BRAND.success}}
.card.outline-info{border-top:3px solid ${BRAND.info}}
.card.outline-danger{border-top:3px solid ${BRAND.danger}}
.card-header{padding:.75rem 1.25rem;border-bottom:1px solid rgba(0,0,0,.125);font-size:1.1rem;font-weight:400}
.card-body{padding:1.25rem;flex:1}
.card-footer{padding:.75rem 1.25rem;background:rgba(0,0,0,.03);display:flex;justify-content:flex-end;gap:.5rem}
.card.hero{flex-direction:row;gap:1.5rem;align-items:center;padding:1.25rem 1.5rem}
.hero .mark{flex:none;width:80px;height:80px;border-radius:50%;background:${BRAND.purple};color:#fff;display:flex;align-items:center;justify-content:center;font:700 1.9rem ui-monospace,SFMono-Regular,Menlo,monospace}
.hero h2{font-size:1.15rem;font-weight:400;margin:0 0 .2rem}
.hero p{font-size:.9rem;margin:0 0 .5rem}
.status{display:inline-flex;align-items:center;gap:.35rem;font-size:.95rem}
.status b{width:22px;height:22px;border-radius:50%;background:${BRAND.success};color:#fff;display:inline-flex;align-items:center;justify-content:center;font-size:.75rem}
.status.wait b{background:${BRAND.warning};color:#212529}.status.ko b{background:${BRAND.danger}}
.tabs-card{padding:1rem}
.callout{background:#fff;border-left:5px solid ${tone};border-radius:.25rem;box-shadow:0 1px 3px rgba(0,0,0,.12),0 1px 2px rgba(0,0,0,.24);padding:1rem;margin-bottom:1.2rem}
.callout h5{display:flex;align-items:center;gap:.45rem;font-size:1.25rem;font-weight:500;margin:0 0 .5rem}
.callout h5 span{color:#212529;display:inline-flex}
.callout p{margin:0;font-size:.9rem}
.row{display:grid;grid-template-columns:1fr 1fr;gap:1rem}
@media(max-width:800px){.row{grid-template-columns:1fr}.content-header{flex-direction:column;align-items:flex-start;gap:.3rem}}
.card-body h6{font-size:1rem;font-weight:400;margin:0 0 .15rem}
.card-body p{font-size:.9rem;margin:0 0 .8rem}
dl{display:grid;grid-template-columns:max-content 1fr;gap:.35rem 1rem;margin:0;font-size:.9rem}
dt{color:${BRAND.muted}}dd{margin:0}
.scope{display:flex;align-items:center;gap:.4rem;margin:.3rem 0;font-size:.95rem}
.method{font-size:.68rem;font-weight:700;color:#fff;border-radius:.2rem;padding:.1rem .3rem}
.m-post{background:${BRAND.success}}.m-delete{background:${BRAND.danger}}.m-get{background:${BRAND.link}}
.btn{font:inherit;font-size:.875rem;line-height:1.5;border-radius:.2rem;padding:.25rem .6rem;cursor:pointer;border:1px solid transparent;color:#fff}
.btn-success{background:${BRAND.success};border-color:${BRAND.success}}.btn-success:hover{background:#218838}
.btn-secondary{background:#6c757d;border-color:#6c757d}.btn-secondary:hover{background:#5a6268}
.revision{font-size:.75rem;padding:.75rem 1.25rem;background:rgba(0,0,0,.03);border-radius:0 0 .25rem .25rem;margin:-1rem -1rem -1rem;margin-top:1rem}
.footer{padding:1rem 1.1rem;border-top:1px solid #dee2e6;background:#fff;color:#869099;font-size:.9rem}
.footer b{color:#6c757d}.footer a{color:${BRAND.link};font-weight:700}
</style></head>
<body>
<aside class="sidebar"><img src="${BRAND.logo}" alt="Openapi">${"<i></i>".repeat(10)}</aside>
<div class="main">
<nav class="navbar"><span class="burger">☰</span>
${credit != null ? `<span class="wallet">${ICON.wallet} Ricarica <span class="badge-ok">${esc(Number(credit).toFixed(3))}</span></span>` : ""}
<span class="right">${account ? `${ICON.user} ${esc(account)}` : ""}</span></nav>
<section class="content">
<div class="content-header"><h1>${esc(title)}</h1>
<div class="breadcrumb"><a>Home</a>${crumbs.map((c, i) => `<span class="sep">/</span>${i < crumbs.length - 1 ? `<a>${esc(c)}</a>` : esc(c)}`).join("")}</div></div>
${hero ? `<div class="card hero"><div class="mark">&gt;_</div><div>${hero}</div></div>` : ""}
<div class="card tabs-card">
${callout ? `<div class="callout"><h5><span>${callout.tone === "warning" ? ICON.warn : ICON.info}</span>${esc(callout.title)}</h5><p>${callout.body}</p></div>` : ""}
${body}
<div class="revision">openapi-mod · Claude Code</div>
</div>
</section>
<footer class="footer"><b>Copyright © ${new Date().getFullYear()} <a>Openapi.com</a></b> - All rights reserved</footer>
</div>
${autoClose ? "<script>setTimeout(()=>window.close(),3000)</script>" : ""}
</body></html>`;
}

export function scopeRow(scope) {
  const [method, rest] = String(scope).split(":");
  const path = rest ? rest.replace(/^[^/]+/, "") : scope;
  const host = rest ? rest.replace(/\/.*$/, "") : "";
  return `<div class="scope"><span class="method m-${method.toLowerCase()}">${esc(method)}</span><b>${esc(path)}</b><span style="color:${BRAND.muted};font-size:.85rem">${esc(host)}</span></div>`;
}

/** The page the loopback callback shows once sign-in ends. */
export function resultPage({ ok, title, lines = [], details = null, account = null }) {
  const dl = details
    ? `<dl>${Object.entries(details)
        .filter(([, v]) => v)
        .map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`)
        .join("")}</dl>`
    : "";
  return page({
    title: "Claude Code",
    crumbs: ["Token", "Claude Code"],
    account,
    autoClose: ok,
    hero: `<h2>${esc(title)}</h2><p>${lines.join(" ")}</p>
<span class="status ${ok ? "" : "ko"}"><b>${ok ? "✓" : "✗"}</b> ${ok ? "Connected" : "Not connected"}</span>`,
    body: dl ? `<div class="card outline-${ok ? "success" : "danger"}"><div class="card-header">Token</div><div class="card-body">${dl}</div></div>` : "",
  });
}
