#!/usr/bin/env node
// A stand-in for console.openapi.com's consent page, for development only,
// until the real console has one (see docs/browser-login.md).
//
// It plays "the user, signed in to the console in their browser": the consent
// page shows the client, the account and the scopes; Allow creates a REAL Openapi token
// through OAuth v2 with the email and API key in this process's environment
// (OPENAPI_USERNAME + OPENAPI_SANDBOX_KEY / OPENAPI_KEY), so the bridge can use
// it. Without them it hands out a fake token, enough to try the flow.
//
//   node dev/mock-console.mjs [--port 8765] [--exit-with PID]
//
// --exit-with PID: stop when that process is gone (make test-ux passes its
// shell), so a stand-in never outlives the session that started it.
//   OPENAPI_MOD_AUTHORIZE_URL=http://127.0.0.1:8765/oauth/authorize
//   OPENAPI_MOD_TOKEN_URL=http://127.0.0.1:8765/oauth/token

import { createServer } from "node:http";
import { createHash, randomBytes } from "node:crypto";
import { esc, maskEmail, page, scopeRow } from "../src/pages.mjs";

const port = Number(process.argv[process.argv.indexOf("--port") + 1]) || 8765;
const codes = new Map(); // code -> { challenge, redirectUri, scopes, ttl, name, clientId, at }

const b64url = (buf) => buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

function isLoopback(uri) {
  try {
    const u = new URL(uri);
    return u.protocol === "http:" && (u.hostname === "127.0.0.1" || u.hostname === "localhost" || u.hostname === "[::1]");
  } catch {
    return false;
  }
}

function account(sandbox) {
  const email = process.env.OPENAPI_USERNAME || process.env.OPENAPI_EMAIL;
  const key = sandbox ? process.env.OPENAPI_SANDBOX_KEY : process.env.OPENAPI_KEY;
  return { email, key, isReal: Boolean(email && key), keyName: sandbox ? "OPENAPI_SANDBOX_KEY" : "OPENAPI_KEY" };
}

async function walletCredit(sandbox) {
  const who = account(sandbox);
  if (!who.isReal) return null;
  try {
    const r = await fetch(`https://${sandbox ? "test." : ""}oauth.openapi.com/wallet`, {
      headers: { authorization: "Basic " + Buffer.from(`${who.email}:${who.key}`).toString("base64") },
    });
    return (await r.json()).data?.credit ?? null;
  } catch {
    return null;
  }
}

async function consentPage(q) {
  const scopes = (q.get("scope") || "").split(" ").filter(Boolean);
  const sandbox = scopes.some((s) => s.includes("test."));
  const who = account(sandbox);
  const hidden = [...q.entries()].map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`).join("");
  const days = Math.round(Number(q.get("ttl") || 2592000) / 86400);
  const callout = who.isReal
    ? {
        tone: "warning",
        title: "Local test page, not console.openapi.com",
        body:
          `console.openapi.com does not have this page yet, so <code>make test-ux</code> runs this stand-in on your machine. ` +
          `Here “you” are the account of the shell that started it (<b>${esc(maskEmail(who.email))}</b>, from <code>OPENAPI_USERNAME</code> and <code>${who.keyName}</code>). ` +
          `<b>Allow</b> creates a real token on that account.`,
      }
    : {
        tone: "warning",
        title: "Local test page, not console.openapi.com",
        body: "No Openapi credentials were found in the shell, so <b>Allow</b> hands out a <b>fake</b> token: the sign-in works, the chat does not.",
      };
  return page({
    title: "Authorize Claude Code",
    crumbs: ["Token", "Authorize"],
    account: who.isReal ? maskEmail(who.email) : "test account",
    credit: await walletCredit(sandbox),
    hero: `<h2>Claude Code wants to use your Openapi® account.</h2>
<p>openapi-mod asks for a token for the AI Chat API, so Claude Code can run on Openapi models. The token comes back to Claude Code by itself: nothing to copy.</p>
<span class="status wait"><b>?</b> Waiting for your approval</span>`,
    callout,
    body: `<form method="post" action="/oauth/decide">${hidden}<div class="row">
<div class="card outline-success"><div class="card-header">Permissions</div><div class="card-body">
<h6>The token can only call</h6>${scopes.map(scopeRow).join("")}
<p style="margin-top:.8rem">Calls are charged to your wallet as on the AI price list. You can revoke the token at any time from the console.</p>
</div><div class="card-footer"><button class="btn btn-secondary" name="decision" value="deny">Deny</button><button class="btn btn-success" name="decision" value="allow" autofocus>Allow</button></div></div>
<div class="card outline-info"><div class="card-header">Details</div><div class="card-body"><dl>
<dt>Application</dt><dd>Claude Code · openapi-mod (${esc(q.get("client_id"))})</dd>
<dt>Account</dt><dd>${esc(who.isReal ? maskEmail(who.email) : "test account (fake)")}</dd>
<dt>Environment</dt><dd>${sandbox ? "Sandbox (sample answers)" : "Production"}</dd>
<dt>Token name</dt><dd>${esc(q.get("token_name") || "claude-code")}</dd>
<dt>Valid for</dt><dd>${days} days</dd>
<dt>Returns to</dt><dd>${esc(q.get("redirect_uri"))}</dd>
</dl></div></div></div></form>`,
  });
}

async function readForm(req) {
  let raw = "";
  for await (const c of req) raw += c;
  return new URLSearchParams(raw);
}

async function createRealToken(entry) {
  const sandbox = entry.scopes.some((s) => s.includes("test."));
  const who = account(sandbox);
  if (!who.isReal) return { token: `mock-${b64url(randomBytes(12))}`, expireAt: Math.floor(Date.now() / 1000) + entry.ttl, fake: true, account: "test account (fake)", subscriptions: [] };
  const base = `https://${sandbox ? "test." : ""}oauth.openapi.com`;
  const auth = "Basic " + Buffer.from(`${who.email}:${who.key}`).toString("base64");
  const res = await fetch(`${base}/tokens`, {
    method: "POST",
    headers: { authorization: auth, "content-type": "application/json" },
    body: JSON.stringify({ name: entry.name, scopes: entry.scopes, ttl: entry.ttl }),
  });
  const json = await res.json();
  if (!res.ok || !json.success) throw new Error(json.message || `OAuth v2 HTTP ${res.status}`);
  // What the real console could return too: the account's included calls for these scopes.
  let subscriptions = [];
  try {
    const sub = await (await fetch(`${base}/subscriptions`, { headers: { authorization: auth } })).json();
    subscriptions = (sub.data || [])
      .filter((x) => x.active !== false && entry.scopes.includes(x.scope))
      .map((x) => ({ scope: x.scope, availableRequests: Number(x.availableRequests), totalRequests: Number(x.totalRequests ?? x.availableRequests), expiresAt: x.expiresAt }));
  } catch {
    // no subscription info: the chat is paid from the wallet
  }
  return { token: json.data.token, expireAt: json.data.expireAt, account: maskEmail(who.email), subscriptions };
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
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(await consentPage(q));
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
        JSON.stringify({
          access_token: t.token,
          token_type: "Bearer",
          expires_in: entry.ttl,
          scope: entry.scopes.join(" "),
          expireAt: t.expireAt,
          token_name: entry.name,
          account: t.account,
          subscriptions: t.subscriptions,
        }),
      );
      return;
    }
    res.writeHead(404).end();
  } catch (err) {
    console.error(err);
    res.writeHead(500, { "content-type": "text/plain" }).end(String(err.message));
  }
});

const watched = Number(process.argv[process.argv.indexOf("--exit-with") + 1]) || 0;
if (process.argv.includes("--exit-with") && watched) {
  setInterval(() => {
    try {
      process.kill(watched, 0);
    } catch {
      process.exit(0);
    }
  }, 2000).unref();
}

server.on("error", (err) => {
  console.error(err.code === "EADDRINUSE" ? `port ${port} is busy: another mock console is running` : err.message);
  process.exit(1);
});
server.listen(port, "127.0.0.1", () => {
  console.log(`mock console.openapi.com on http://127.0.0.1:${port}`);
  console.log(`  OPENAPI_MOD_AUTHORIZE_URL=http://127.0.0.1:${port}/oauth/authorize`);
  console.log(`  OPENAPI_MOD_TOKEN_URL=http://127.0.0.1:${port}/oauth/token`);
});
