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
import { resultPage } from "./pages.mjs";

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

/** True when the consent page is the local stand-in, not console.openapi.com. */
export function isLocalConsole(env) {
  try {
    return ["127.0.0.1", "localhost", "[::1]"].includes(new URL(endpoints(env).authorize).hostname);
  } catch {
    return false;
  }
}

const fmtExpiry = (v) => {
  if (v == null) return "";
  const d = typeof v === "number" ? new Date(v < 1e12 ? v * 1000 : v) : new Date(v);
  return isNaN(d) ? String(v) : d.toISOString().slice(0, 10);
};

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
    const finish = (status, title, body, ok, details) => {
      res.writeHead(status, { "content-type": "text/html; charset=utf-8" });
      res.end(resultPage({ ok, title, lines: [body], details }));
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
      const info = {
        token,
        expireAt,
        scopes: granted,
        account: data.account || null,
        subscriptions: Array.isArray(data.subscriptions) ? data.subscriptions : null,
        tokenName: data.token_name || consent.searchParams.get("token_name"),
      };
      finish(
        200,
        "Claude Code is signed in to Openapi®",
        "Claude Code received the token by itself. You can close this tab and go back to the terminal.",
        true,
        {
          Account: info.account,
          Environment: env === "sandbox" ? "Sandbox" : "Production",
          Token: `${info.tokenName} (${token.slice(0, 4)}…${token.slice(-4)})`,
          "Can only": granted.join(", "),
          "Valid until": fmtExpiry(expireAt),
        },
      );
      settle.resolve(info);
    } catch (err) {
      finish(200, "Sign-in failed", String(err.message), false);
      settle.reject(err);
    }
  });

  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const redirectUri = `http://127.0.0.1:${server.address().port}/callback`;
  var consent = new URL(authorize);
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
