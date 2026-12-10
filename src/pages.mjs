// HTML pages shown in the browser during sign-in, in the look of
// console.openapi.com (AdminLTE light: white navbar with the logo, light grey
// content, white cards, primary #064173, Source Sans Pro).

export const BRAND = {
  purple: "#6E3E91",
  primary: "#064173",
  primaryHover: "#14548b",
  muted: "#6c757d",
  bg: "#f4f6f9",
  border: "#dee2e6",
  logo: "https://console.openapi.com/assets/img/logo.webp",
};

export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Mask an email for display: f*******o@gmail.com */
export function maskEmail(email) {
  const [user, domain] = String(email || "").split("@");
  if (!domain) return "";
  return `${user[0]}${"*".repeat(Math.max(1, user.length - 2))}${user.length > 1 ? user.at(-1) : ""}@${domain}`;
}

/**
 * A full page: navbar, optional notice, one card.
 * `notice` is a strip above the card (e.g. the local-mock warning).
 */
export function page({ title, card, notice = "", autoClose = false }) {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} | Openapi®</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css?family=Source+Sans+Pro:300,400,600,700&display=swap" rel="stylesheet">
<style>
*{box-sizing:border-box}
body{margin:0;font-family:"Source Sans Pro",-apple-system,"Segoe UI",Roboto,sans-serif;font-size:1rem;color:#212529;background:${BRAND.bg}}
.navbar{height:57px;background:#fff;border-bottom:1px solid ${BRAND.border};display:flex;align-items:center;padding:0 1.25rem;gap:.6rem}
.navbar img{width:33px;height:33px;border-radius:50%}
.navbar .brand{font-size:1.25rem;font-weight:300;color:#343a40}
.navbar .brand b{font-weight:700}
.navbar .crumb{margin-left:auto;color:${BRAND.muted};font-size:.9rem}
.wrap{max-width:620px;margin:2.5rem auto;padding:0 1rem}
.notice{background:#fff3cd;border:1px solid #ffe69c;color:#664d03;border-radius:.25rem;padding:.75rem 1rem;margin-bottom:1rem;font-size:.92rem;line-height:1.45}
.notice b{color:#523e02}
.card{background:#fff;border-radius:.25rem;box-shadow:0 .125rem .25rem rgba(0,0,0,.075);border:1px solid rgba(0,0,0,.05)}
.card-header{padding:.9rem 1.25rem;border-bottom:1px solid rgba(0,0,0,.125);display:flex;align-items:center;gap:.6rem}
.card-header h1{font-size:1.15rem;font-weight:600;margin:0;color:${BRAND.primary}}
.card-body{padding:1.25rem 1.25rem .5rem}
.card-footer{padding:.9rem 1.25rem;background:rgba(0,0,0,.03);border-top:1px solid rgba(0,0,0,.125);display:flex;gap:.6rem;justify-content:flex-end}
.badge-term{display:inline-flex;align-items:center;justify-content:center;background:${BRAND.purple};color:#fff;font:700 .85rem ui-monospace,SFMono-Regular,Menlo,monospace;padding:.15rem .45rem;border-radius:.25rem}
p{margin:0 0 .9rem;line-height:1.5}
.muted{color:${BRAND.muted}}
dl{display:grid;grid-template-columns:max-content 1fr;gap:.45rem 1rem;margin:0 0 1rem}
dt{color:${BRAND.muted}}dd{margin:0;font-weight:600}
code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:.85rem;background:#f8f9fa;border:1px solid ${BRAND.border};border-radius:.2rem;padding:.05rem .35rem;color:${BRAND.primary}}
ul.scopes{margin:0 0 1rem;padding-left:1.1rem}ul.scopes li{margin:.2rem 0}
.btn{font:inherit;font-weight:600;border-radius:.25rem;padding:.45rem 1.1rem;cursor:pointer;border:1px solid transparent}
.btn-primary{background:${BRAND.primary};color:#fff}.btn-primary:hover{background:${BRAND.primaryHover}}
.btn-default{background:#f8f9fa;border-color:#ddd;color:#444}.btn-default:hover{background:#e9ecef}
.ok{color:#198754}.ko{color:#dc3545}
.big{font-size:2.2rem;line-height:1;margin-right:.2rem}
</style></head>
<body>
<nav class="navbar"><img src="${BRAND.logo}" alt="Openapi"><span class="brand"><b>Openapi</b>®</span><span class="crumb">Claude Code · openapi-mod</span></nav>
<div class="wrap">${notice ? `<div class="notice">${notice}</div>` : ""}<div class="card">${card}</div>
<p class="muted" style="text-align:center;margin-top:1rem;font-size:.85rem">© Openapi® · console.openapi.com</p></div>
${autoClose ? "<script>setTimeout(()=>window.close(),2500)</script>" : ""}
</body></html>`;
}

/** The page the loopback callback shows once sign-in ends. */
export function resultPage({ ok, title, lines = [], details = null }) {
  const dl = details
    ? `<dl>${Object.entries(details)
        .filter(([, v]) => v)
        .map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`)
        .join("")}</dl>`
    : "";
  return page({
    title,
    autoClose: ok,
    card: `<div class="card-header"><span class="badge-term">(&gt;_)</span><h1>${esc(title)}</h1></div>
<div class="card-body"><p><span class="big ${ok ? "ok" : "ko"}">${ok ? "✓" : "✗"}</span></p>${dl}${lines.map((l) => `<p>${l}</p>`).join("")}</div>`,
  });
}
