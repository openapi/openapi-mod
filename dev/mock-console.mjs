#!/usr/bin/env node
// A stand-in for console.openapi.com's consent page, for development only,
// until the real console has one (see docs/browser-login.md).
//
// It plays "the user, signed in to the console in their browser": the consent
// page shows the client and the scopes; Allow creates a REAL Openapi token
// through OAuth v2 with the email and API key in this process's environment
// (OPENAPI_USERNAME + OPENAPI_SANDBOX_KEY / OPENAPI_KEY), so the bridge can use
// it. Without them it hands out a fake token, enough to try the flow.
//
//   node dev/mock-console.mjs [--port 8765]
//   OPENAPI_MOD_AUTHORIZE_URL=http://127.0.0.1:8765/oauth/authorize
//   OPENAPI_MOD_TOKEN_URL=http://127.0.0.1:8765/oauth/token

import { createServer } from "node:http";
import { createHash, randomBytes } from "node:crypto";

const port = Number(process.argv[process.argv.indexOf("--port") + 1]) || 8765;
const codes = new Map(); // code -> { challenge, redirectUri, scopes, ttl, name, clientId, at }

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const b64url = (buf) => buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

function isLoopback(uri) {
  try {
    const u = new URL(uri);
    return u.protocol === "http:" && (u.hostname === "127.0.0.1" || u.hostname === "localhost" || u.hostname === "[::1]");
  } catch {
    return false;
  }
}

function consentPage(q) {
  const scopes = (q.get("scope") || "").split(" ").filter(Boolean);
  const sandbox = scopes.some((s) => s.includes("test."));
  const hidden = [...q.entries()].map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`).join("");
  return `<!doctype html><html><head><meta charset="utf-8"><title>Openapi® · Authorize ${esc(q.get("client_id"))}</title>
<style>body{font-family:system-ui,sans-serif;background:#0f0a1e;color:#fff;display:grid;place-items:center;min-height:100vh;margin:0}
.card{background:#1c1433;border-radius:16px;padding:36px 44px;max-width:520px;box-shadow:0 10px 40px #0008}
.badge{display:inline-block;background:#6D28D9;font:700 20px ui-monospace,monospace;padding:6px 12px;border-radius:8px}
.mock{float:right;font-size:12px;background:#f59e0b;color:#000;padding:3px 8px;border-radius:6px}
h1{font-size:21px;margin:18px 0 6px}p,li{color:#c4b5fd;line-height:1.5}code{color:#fff}
.row{display:flex;gap:12px;margin-top:24px}button{flex:1;padding:12px;border-radius:10px;border:0;font-size:15px;cursor:pointer}
.allow{background:#7C3AED;color:#fff}.deny{background:#2e2550;color:#ddd}</style></head><body><div class="card">
<span class="badge">(&gt;_)</span><span class="mock">LOCAL MOCK of console.openapi.com</span>
<h1><b>Claude Code</b> (${esc(q.get("client_id"))}) wants to use your Openapi® account</h1>
<p>It will get a token named <code>${esc(q.get("token_name") || "claude-code")}</code>, valid for ${Math.round(Number(q.get("ttl") || 2592000) / 86400)} days${sandbox ? ", in the <b>sandbox</b>" : ""}, that can only:</p>
<ul>${scopes.map((s) => `<li><code>${esc(s)}</code></li>`).join("")}</ul>
<p>Every request is billed to your wallet. You can revoke the token at any time.</p>
<form method="post" action="/oauth/decide">${hidden}<div class="row">
<button class="deny" name="decision" value="deny">Deny</button>
<button class="allow" name="decision" value="allow" autofocus>Allow</button></div></form></div></body></html>`;
}

async function readForm(req) {
  let raw = "";
  for await (const c of req) raw += c;
  return new URLSearchParams(raw);
}

async function createRealToken(entry) {
  const sandbox = entry.scopes.some((s) => s.includes("test."));
  const email = process.env.OPENAPI_USERNAME || process.env.OPENAPI_EMAIL;
  const key = sandbox ? process.env.OPENAPI_SANDBOX_KEY : process.env.OPENAPI_KEY;
  if (!email || !key) return { token: `mock-${b64url(randomBytes(12))}`, expireAt: Math.floor(Date.now() / 1000) + entry.ttl, fake: true };
  const res = await fetch(`https://${sandbox ? "test." : ""}oauth.openapi.com/tokens`, {
    method: "POST",
    headers: { authorization: "Basic " + Buffer.from(`${email}:${key}`).toString("base64"), "content-type": "application/json" },
    body: JSON.stringify({ name: entry.name, scopes: entry.scopes, ttl: entry.ttl }),
  });
  const json = await res.json();
  if (!res.ok || !json.success) throw new Error(json.message || `OAuth v2 HTTP ${res.status}`);
  return { token: json.data.token, expireAt: json.data.expireAt };
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${port}`);
  try {
    if (req.method === "GET" && url.pathname === "/oauth/authorize") {
      const q = url.searchParams;
      if (q.get("response_type") !== "code" || q.get("code_challenge_method") !== "S256" || !q.get("code_challenge") || !isLoopback(q.get("redirect_uri"))) {
        res.writeHead(400, { "content-type": "text/plain" }).end("invalid authorization request");
        return;
      }
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(consentPage(q));
      return;
    }
    if (req.method === "POST" && url.pathname === "/oauth/decide") {
      const f = await readForm(req);
      const back = new URL(f.get("redirect_uri"));
      if (!isLoopback(back.href)) throw new Error("redirect_uri must be a loopback address");
      back.searchParams.set("state", f.get("state") || "");
      if (f.get("decision") !== "allow") back.searchParams.set("error", "access_denied");
      else {
        const code = b64url(randomBytes(24));
        codes.set(code, {
          challenge: f.get("code_challenge"),
          redirectUri: f.get("redirect_uri"),
          clientId: f.get("client_id"),
          scopes: (f.get("scope") || "").split(" ").filter(Boolean),
          ttl: Number(f.get("ttl") || 2592000),
          name: f.get("token_name") || "claude-code",
          at: Date.now(),
        });
        back.searchParams.set("code", code);
      }
      res.writeHead(302, { location: back.href }).end();
      return;
    }
    if (req.method === "POST" && url.pathname === "/oauth/token") {
      const f = await readForm(req);
      const entry = codes.get(f.get("code"));
      codes.delete(f.get("code")); // one use only
      const fail = (error, description) => res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error, error_description: description }));
      if (!entry || Date.now() - entry.at > 600_000) return fail("invalid_grant", "unknown or expired code");
      if (f.get("redirect_uri") !== entry.redirectUri || f.get("client_id") !== entry.clientId) return fail("invalid_grant", "redirect_uri or client_id mismatch");
      const verifierHash = b64url(createHash("sha256").update(f.get("code_verifier") || "").digest());
      if (verifierHash !== entry.challenge) return fail("invalid_grant", "PKCE verification failed");
      const t = await createRealToken(entry);
      console.log(`issued ${t.fake ? "FAKE" : "real"} token for ${entry.scopes.join(", ")}`);
      res.writeHead(200, { "content-type": "application/json" }).end(
        JSON.stringify({ access_token: t.token, token_type: "Bearer", expires_in: entry.ttl, scope: entry.scopes.join(" "), expireAt: t.expireAt }),
      );
      return;
    }
    res.writeHead(404).end();
  } catch (err) {
    console.error(err);
    res.writeHead(500, { "content-type": "text/plain" }).end(String(err.message));
  }
});

server.listen(port, "127.0.0.1", () => {
  console.log(`mock console.openapi.com on http://127.0.0.1:${port}`);
  console.log(`  OPENAPI_MOD_AUTHORIZE_URL=http://127.0.0.1:${port}/oauth/authorize`);
  console.log(`  OPENAPI_MOD_TOKEN_URL=http://127.0.0.1:${port}/oauth/token`);
});
