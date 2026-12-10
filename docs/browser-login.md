# Browser sign-in for console.openapi.com: proposal

openapi-mod signs users in from Claude Code without ever asking them to copy a token or paste an API key. It uses the standard flow for native apps: **OAuth 2.0 authorization code with PKCE and a loopback redirect** ([RFC 6749](https://www.rfc-editor.org/rfc/rfc6749), [RFC 7636](https://www.rfc-editor.org/rfc/rfc7636), [RFC 8252](https://www.rfc-editor.org/rfc/rfc8252)). `gh auth login`, `gcloud auth login` and Claude Code's own `/login` work this way.

The client side is done and tested (`src/browser-login.mjs`). What is missing is **two endpoints on Openapi's side**. Until they exist, `dev/mock-console.mjs` plays them locally, and `make test-ux` uses it.

## The flow

```text
Claude Code / openapi-claude          browser                    console.openapi.com        oauth.openapi.com
        │ listen on 127.0.0.1:PORT          │                               │                         │
        │── open /oauth/authorize?… ───────▶│── GET (user signed in) ──────▶│                         │
        │                                   │◀── consent page ──────────────│                         │
        │                                   │── Allow ─────────────────────▶│ create code             │
        │◀── 302 http://127.0.0.1:PORT/callback?code=…&state=… ─────────────│                         │
        │── POST /oauth/token (code + code_verifier) ─────────────────────────────────────────────────▶│
        │◀── { access_token, expires_in, scope } ───────────────────────────────────────────────────── │
        │ save token, close the tab: done                                                              │
```

## 1. `GET https://console.openapi.com/oauth/authorize`

The consent page. It is shown to a user signed in to the console (if they are not, sign in first, then come back).

| Parameter | Value |
| --- | --- |
| `response_type` | `code` |
| `client_id` | `openapi-mod` (a public client: no secret) |
| `redirect_uri` | `http://127.0.0.1:<port>/callback`. **Any port** on a loopback address must be accepted (RFC 8252 §7.3). Nothing else is. |
| `scope` | Space-separated Openapi scopes, e.g. `POST:ai.openapi.com/chat DELETE:ai.openapi.com/chat`. A `test.` host means the sandbox. |
| `state` | Opaque, returned unchanged. |
| `code_challenge` | `BASE64URL(SHA256(code_verifier))` |
| `code_challenge_method` | `S256` (the only one to accept) |
| `token_name` | Suggested name for the token, e.g. `claude-code@laptop` (optional). |
| `ttl` | Suggested lifetime in seconds, e.g. `2592000` (optional; the console may cap it). |

The page should show who is asking (Claude Code via openapi-mod), the scopes in plain words, the environment (production or sandbox), the lifetime, that requests are billed to the wallet, and **Allow** / **Deny**. It may also offer a spending limit (`limits.walletAmount` of OAuth v2).

- **Allow**: `302` to `redirect_uri?code=<one-time code>&state=<state>`. The code lasts ten minutes at most and works once.
- **Deny**: `302` to `redirect_uri?error=access_denied&state=<state>`.

`dev/mock-console.mjs` shows a working example of the page.

## 2. `POST https://oauth.openapi.com/oauth/token`

The exchange (sandbox: `https://test.oauth.openapi.com/oauth/token`), `application/x-www-form-urlencoded`:

| Field | Value |
| --- | --- |
| `grant_type` | `authorization_code` |
| `code` | from the redirect |
| `redirect_uri` | the same as in step 1 |
| `client_id` | `openapi-mod` |
| `code_verifier` | the PKCE secret |

Checks: the code exists, is unused and unexpired, and matches `client_id` and `redirect_uri`. `BASE64URL(SHA256(code_verifier))` equals the stored `code_challenge`.

Response `200`:

```json
{ "access_token": "656d1e2f8b3c2a001f7e4a12", "token_type": "Bearer", "expires_in": 2592000, "scope": "POST:ai.openapi.com/chat DELETE:ai.openapi.com/chat" }
```

The token is a normal OAuth v2 token, the same as `POST /tokens` creates. It is listed in the console, and can be revoked there. Errors use the standard shape, for example `400 { "error": "invalid_grant", "error_description": "…" }`. The client also accepts Openapi's usual `{ "data": { "token": …, "expireAt": … } }` envelope.

## Why this shape

- **Nothing to copy:** the token travels from the console to the client over the loopback redirect and a back-channel exchange.
- **No API key on the user's machine:** a token limited to the scopes it needs, nothing more.
- **Safe for public clients:** PKCE means an intercepted code is useless without the verifier, which never leaves the machine.
- **Reusable:** the same endpoints serve openapi-cli, the SDKs, the Pi package and any other Openapi tool.

## Trying it before the console has it

```bash
make test-ux                     # starts dev/mock-console.mjs on :8765
OPENAPI_MOD_AUTHORIZE_URL=…  OPENAPI_MOD_TOKEN_URL=…   # point the client anywhere
make test-ux CONSOLE=real        # the real endpoints, once they exist
```

The mock issues real Openapi tokens through OAuth v2 (`POST /tokens`) using the email and API key in its own environment, or fake ones without them.
