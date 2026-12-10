// Browser sign-in: OAuth 2.0 authorization code with PKCE and a loopback
// redirect (RFC 7636, RFC 8252), the way `gh auth login` and `gcloud` work.
//
//   1. listen on http://127.0.0.1:<random>/callback
//   2. open the browser on the console's consent page
//   3. the user approves; the console redirects back with ?code=…
//   4. exchange the code (+ PKCE verifier) for an access token
//
// Nobody copies anything. The endpoints are a proposal for
// console.openapi.com (docs/browser-login.md) and can be pointed elsewhere
// with OPENAPI_MOD_AUTHORIZE_URL and OPENAPI_MOD_TOKEN_URL.

import { createServer } from "node:http";
import { createHash, randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { hostname, platform } from "node:os";
import { chatScopes, hosts } from "./config.mjs";

export const CLIENT_ID = "openapi-mod";

export function endpoints(env) {
  return {
    authorize: process.env.OPENAPI_MOD_AUTHORIZE_URL || "https://console.openapi.com/oauth/authorize",
    token: process.env.OPENAPI_MOD_TOKEN_URL || `${hosts(env).oauth}/oauth/token`,
  };
}

const b64url = (buf) => buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export function pkcePair() {
  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  return { verifier, challenge };
}

/** Open a URL in the default browser; false when no opener worked. */
export function openBrowser(url) {
  const os = platform();
  const [cmd, args] =
    os === "darwin" ? ["open", [url]] : os === "win32" ? ["cmd", ["/c", "start", "", url]] : ["xdg-open", [url]];
  return new Promise((resolve) => {
    try {
      const child = spawn(cmd, args, { stdio: "ignore", detached: true });
      child.on("error", () => resolve(false));
      child.on("spawn", () => {
        child.unref();
        resolve(true);
      });
    } catch {
      resolve(false);
    }
  });
}

const PAGE = (title, body, ok) => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title>
<style>body{font-family:system-ui,sans-serif;background:#0f0a1e;color:#fff;display:grid;place-items:center;height:100vh;margin:0}
.card{background:#1c1433;border-radius:16px;padding:40px 48px;max-width:460px;text-align:center;box-shadow:0 10px 40px #0008}
.badge{display:inline-block;background:#6D28D9;color:#fff;font:700 20px ui-monospace,monospace;padding:6px 12px;border-radius:8px}
h1{font-size:22px;margin:20px 0 8px}p{color:#c4b5fd;line-height:1.5}.st{font-size:40px}</style></head>
<body><div class="card"><span class="badge">(&gt;_)</span><div class="st">${ok ? "✅" : "⚠️"}</div><h1>${title}</h1><p>${body}</p></div>
${ok ? "<script>setTimeout(()=>window.close(),1500)</script>" : ""}</body></html>`;

/**
 * Run the whole browser sign-in. `onUrl(url, opened)` is called once the
 * consent URL is ready. Resolves to { token, expireAt, scopes }.
 */
export async function browserLogin({ env = "production", ttlDays = 30, onUrl = () => {}, open = true, timeoutMs = 300_000, signal } = {}) {
  const { authorize, token: tokenUrl } = endpoints(env);
  const { verifier, challenge } = pkcePair();
  const state = b64url(randomBytes(16));
  const scopes = chatScopes(env);

  let settle;
  const result = new Promise((resolve, reject) => (settle = { resolve, reject }));

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    if (url.pathname !== "/callback") {
      res.writeHead(404).end();
      return;
    }
    const finish = (status, title, body, ok) => {
      res.writeHead(status, { "content-type": "text/html; charset=utf-8" });
      res.end(PAGE(title, body, ok));
    };
    if (url.searchParams.get("state") !== state) {
      finish(400, "Sign-in link expired", "Start the sign-in again from Claude Code.", false);
      return;
    }
    const error = url.searchParams.get("error");
    if (error) {
      finish(200, "Access not granted", "You can close this tab. Nothing was shared with Claude Code.", false);
      settle.reject(new Error(error === "access_denied" ? "access was denied in the browser" : `the console answered: ${error}`));
      return;
    }
    const code = url.searchParams.get("code");
    try {
      const res2 = await fetch(tokenUrl, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code,
          redirect_uri: redirectUri,
          client_id: CLIENT_ID,
          code_verifier: verifier,
        }),
      });
      const json = await res2.json().catch(() => ({}));
      const data = json.data && typeof json.data === "object" ? json.data : json;
      const token = data.access_token || data.token;
      if (!res2.ok || !token) throw new Error(json.error_description || json.message || `token exchange failed (HTTP ${res2.status})`);
      const expireAt = data.expireAt ?? (data.expires_in ? Math.floor(Date.now() / 1000) + Number(data.expires_in) : null);
      const granted = typeof data.scope === "string" ? data.scope.split(" ").filter(Boolean) : data.scopes || scopes;
      finish(200, "Signed in to Openapi®", "You can close this tab and go back to Claude Code.", true);
      settle.resolve({ token, expireAt, scopes: granted });
    } catch (err) {
      finish(200, "Sign-in failed", String(err.message), false);
      settle.reject(err);
    }
  });

  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const redirectUri = `http://127.0.0.1:${server.address().port}/callback`;
  const consent = new URL(authorize);
  for (const [k, v] of Object.entries({
    response_type: "code",
    client_id: CLIENT_ID,
    redirect_uri: redirectUri,
    scope: scopes.join(" "),
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
    token_name: `claude-code@${hostname()}`,
    ttl: String(Math.round(ttlDays * 86400)),
  })) consent.searchParams.set(k, v);

  const opened = open ? await openBrowser(consent.href) : false;
  onUrl(consent.href, opened);

  const timer = setTimeout(() => settle.reject(new Error("no answer from the browser within 5 minutes")), timeoutMs);
  const onAbort = () => settle.reject(new Error("sign-in cancelled"));
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    return await result;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
    server.close();
  }
}
