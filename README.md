<p align="center">
  <a href="https://github.com/orgs/openapi/discussions">
    <picture>
      <source media="(prefers-color-scheme: dark)"
              srcset="https://raw.githubusercontent.com/openapi/pulse/main/public/ticker-dark.svg">
      <source media="(prefers-color-scheme: light)"
              srcset="https://raw.githubusercontent.com/openapi/pulse/main/public/ticker.svg">
      <img alt="OpenAPI Pulse — this week in the OpenAPI community"
           src="https://raw.githubusercontent.com/openapi/pulse/main/public/ticker.svg">
    </picture>
  </a>
</p>

---

<div align="center">
  <a href="https://openapi.com/">
    <img alt="Openapi Mod for Claude Code" src=".github/assets/images/repo-header-a4.png">
  </a>

  <h1>🧩 Openapi® Mod for Claude Code</h1>
  <h4>Run the <a href="https://claude.com/claude-code">Claude Code</a> harness on top of the <a href="https://openapi.com/">Openapi®</a> AI Chat API</h4>

[![Status](https://img.shields.io/badge/status-preview-yellow.svg)](CAVEAT.md)
[![License](https://img.shields.io/github/license/openapi/openapi-mod)](LICENSE)
[![Claude Code](https://img.shields.io/badge/Claude%20Code-mod-D97757.svg)](https://claude.com/claude-code)
<br>
[![Linux Foundation Member](https://img.shields.io/badge/Linux%20Foundation-Silver%20Member-003778?logo=linux-foundation&logoColor=white)](https://www.linuxfoundation.org/about/members)
</div>

> [!WARNING]
> **🧪 Preview.** The code works end to end: login, bridge, tool emulation and the Claude Code mod.
> Today Openapi's firewall still rejects most Claude Code prompts, so real sessions fail. Read [CAVEAT.md](CAVEAT.md) for what blocks it and what the Openapi® AI team can do.

---

## The idea

We think [Claude Code](https://claude.com/claude-code) is the best **agent harness** around. It reads code, edits files, runs commands and plans multi-step work, all from the terminal.

**Openapi® AI** offers a [Chat API](https://console.openapi.com/oas/it/ai.openapi.json) (`POST /chat`) that serves frontier models: `claude-opus-5-5`, `claude-sonnet-5-5`, `claude-haiku-5-5`, `gpt-6.1-sol`, `gpt-6-luna`, `gemini-3.6-flash` and `gemini-3.5-flash-lite`. It bills per token against your Openapi® wallet and caps spending per request with `maxCredit`.

**openapi-mod** joins the two:

- 🔐 **Sign in from the browser.** Approve access on console.openapi.com and the token comes back to Claude Code by itself (OAuth 2.0 + PKCE, loopback redirect). No token to copy, no API key to paste.
- 🧠 **Claude Code on Openapi® credit.** Every model request goes through the Openapi® Chat API and is billed to your wallet. You can even pick a GPT or Gemini model as the agent's brain.
- 🛠️ **Tools work, even without native tool calling.** The bridge describes Claude Code's tools inside the message and turns the model's `<tool_call>` blocks back into real tool calls.
- 💶 **Spending in sight.** The status line shows what the session has spent, and `/openapi` gives the details.
- 💶 **Real costs and included calls.** The status line shows what Openapi actually charged (the `cost` of each answer, the same figures as the console statistics) and, if your account has an AI Chat subscription, how many included calls are left before the wallet pays.

## How it feels

You start Claude Code as always, on Anthropic. In the bottom-right corner, beside the prompt, sits a small purple badge:

```text
                                                                            (>_)
 ╭──────────────────────────────────────────────────────────────────────────────╮
 │ >                                                                            │
 ╰──────────────────────────────────────────────────────────────────────────────╯
```

Click it (or type `/openapi`) and a menu opens:

| When | Menu |
| --- | --- |
| First time | **Sign in to Openapi** · Cancel |
| Signed in, Openapi off | **Use Openapi as provider** · Change model · Account and environment · Cancel |
| Openapi on | **Back to Anthropic** · Change model · Session cost · Account and environment |

- **Sign-in** opens your browser on console.openapi.com's consent page, with the link also shown in a pane in case the browser does not open. Click **Allow**: the token, limited to the AI Chat API, comes back to Claude Code by itself, the tab closes, and nothing of it enters the conversation. See [docs/browser-login.md](docs/browser-login.md).
- **Use Openapi** switches the provider mid-session: from the next message, Claude Code's model requests go to the Openapi® AI Chat API and are billed to your wallet. The badge turns to `(>_) Openapi`, and the status line shows the included calls left and what Openapi charged. **Session cost** lists each request with its tokens and price.
- **Back to Anthropic** switches back. The conversation stays the same.

The badge floats just above the prompt's right corner, so it takes no room from Claude Code's layout. It needs the fullscreen layout (`/tui fullscreen`, or `CLAUDE_CODE_NO_FLICKER=1`), which takes mouse clicks. In the classic layout the hint line ends with `(>_) /openapi`, and `/openapi` opens the menu.

## How it works

```text
┌──────────────────────┐  model requests   ┌──────────────────┐  POST /chat   ┌────────────────────┐
│  Claude Code         │ ── (when on) ───▶ │  openapi-mod     │ ────────────▶ │  ai.openapi.com    │
│  + the mod (>_)      │ ◀──────────────── │  local bridge    │ ◀──────────── │  Chat API          │
└──────────────────────┘  text / tool_use  └──────────────────┘   SSE deltas  └────────────────────┘
          │ when off: straight to Anthropic, as usual
```

1. **The mod** draws the badge and the menu, runs the sign-in (OAuth v2 `POST /tokens`), and hooks Claude Code's own model requests (`http.fetch`). While Openapi is on, it sends them to the bridge instead of Anthropic.
2. **The bridge** (`cli/openapi-claude.mjs bridge`, started by the mod on `127.0.0.1` with a random local token) translates each request. The system prompt, the tool list with a short tool protocol, and the conversation become one Chat API message, with the stable part first for the provider's prompt cache. The streamed answer flows back as Anthropic events, and `<tool_call>` blocks become real `tool_use` blocks.

## Try it

```bash
git clone https://github.com/openapi/openapi-mod && cd openapi-mod
make test-ux
```

`make test-ux` starts Claude Code with the mod in `fixtures/rust-hello`, a tiny Rust project to experiment on, as on a first install: it uses a fresh token store in `.ux/` and hides your `OPENAPI_*` variables from Claude Code. Since console.openapi.com has no consent page yet, it also starts `dev/mock-console.mjs`, a local stand-in that issues real tokens with the keys in your shell (`make test-ux CONSOLE=real` skips it). `make test-ux FRESH=0` keeps the token from the last run, and `make test-ux-classic` uses the classic layout.

Requirements: Node.js 18.17 or newer (for the bridge), and [Claude Code](https://claude.com/claude-code).

### Install for everyday use

```bash
claude --plugin-dir /path/to/openapi-mod        # Claude Code with the (>_) badge
```

### All-Openapi launcher

If you want Openapi from the first message, without the badge:

```bash
npm install -g github:openapi/openapi-mod
openapi-claude login            # approve in the browser (or --with-key on servers)
openapi-claude                  # Claude Code on Openapi from the start
```

### `openapi-claude` reference

```text
openapi-claude login [--ttl DAYS]                              sign in in the browser
openapi-claude login --with-key [--budget EUR]                 sign in with email + API key
openapi-claude status                                          show saved tokens
openapi-claude logout                                         forget (and revoke) the token
openapi-claude models                                          list models
openapi-claude [--model ID] [--max-credit EUR] [claude args…]
openapi-claude bridge [--port N]                               only the bridge, for your own setup
```

| Setting | Flag | Variable | Default |
| --- | --- | --- | --- |
| Main model | `--model` | `OPENAPI_MODEL` | `claude-sonnet-5-5` |
| Model for small tasks | `--small-model` | `OPENAPI_SMALL_MODEL` | `claude-haiku-5-5` |
| Spending cap per request | `--max-credit` | `OPENAPI_MAX_CREDIT` | `2` EUR |
| Total budget of the token | `login --budget` | | none |
| Save every prompt and answer | `--debug` | `OPENAPI_MOD_DEBUG=1` | off |

The token comes from `openapi-claude login`, which saves it in `~/.config/openapi-mod/credentials.json` with mode `0600`. Without a saved token, the bridge falls back to the ecosystem's standard variables `OPENAPI_TOKEN` and `OPENAPI_SANDBOX_TOKEN` (see [openapi-naming](https://github.com/openapi/openapi-naming)). The token needs the scopes `POST:ai.openapi.com/chat` and `DELETE:ai.openapi.com/chat`. The bridge logs one line per request to `~/.local/state/openapi-mod/bridge.log`, and never logs prompts unless `--debug` is on.

## Status

| Piece | Status |
| --- | --- |
| Browser sign-in (PKCE + loopback), in the mod and in the CLI | ✅ works against the local mock console; ⏳ needs the console's consent page |
| Sign-in with email + API key (`--with-key`) | ✅ works, tested in sandbox |
| Bridge: Anthropic Messages API ↔ Chat API, streaming included | ✅ works, tested in sandbox |
| Tool emulation in the message (`<tool_call>` / `<tool_result>`) | ✅ works, covered by offline tests; needs real-model tuning |
| Mod: (>_) badge, menu, sign-in pane, provider switch | ✅ switch tested headless (on → Openapi, off → Anthropic) |
| Real Claude Code sessions | ⛔ blocked by Openapi's firewall, see [CAVEAT.md](CAVEAT.md) |
| Native tool calling | ⏳ to request from the Openapi® AI team |

## Development

```bash
make check                        # offline tests + mod validation
make test-ux                      # try it by hand, as a first-time user (production)
make test-ux SANDBOX=1            # also offer the sandbox in the menu
```

The mod works on production only. The sandbox (`test.ai.openapi.com`, which always answers with the same sample text) is kept for developing the mod and stays hidden unless `OPENAPI_MOD_SANDBOX=1`: then the menu offers it, and the CLI accepts `--sandbox` or `OPENAPI_MOD_ENV=sandbox`.

**Keeping the cost down.** Each prompt costs one request per tool round, and Claude Code's instructions and tools are large. The bridge therefore:

- **leaves out MCP tools** and the context Claude Code attaches about them, and tools that make no sense behind it (Workflow, Cron, …); it shortens tool descriptions and the skills list (`OPENAPI_MOD_LEAN=0` sends everything, `OPENAPI_MOD_MCP_TOOLS=1` keeps MCP tools). Measured on `fixtures/rust-hello`: the first request goes from 61k to 30k characters;
- **reuses the Openapi chat session** of a conversation and sends only the new turns (`OPENAPI_MOD_SESSIONS=0` turns it off); an edited or compacted history starts a new session.

The status line shows the cost of the last prompt and of the session, as Openapi returns it for each answer.

| Path | Contents |
| --- | --- |
| `cli/openapi-claude.mjs` | The command: login, status, logout, bridge, launcher |
| `src/translate.mjs` | Message building and `<tool_call>` parsing (pure functions) |
| `src/bridge.mjs` | The local Anthropic-compatible server |
| `src/openapi.mjs` | OAuth v2 and Chat API clients |
| `src/config.mjs` | Token storage, hosts and scopes |
| `src/browser-login.mjs` | Browser sign-in: PKCE, loopback callback, code exchange |
| `dev/mock-console.mjs` | Local stand-in for console.openapi.com's consent page |
| `docs/browser-login.md` | The endpoints we propose for console.openapi.com |
| `.claude-plugin/`, `hooks/register.tsx`, `hooks/badge.tsx`, `types/` | The Claude Code mod |
| `fixtures/rust-hello/` | Rust project for `make test-ux` |
| `Makefile` | `make test`, `make validate`, `make test-ux` |

## Related projects

- [openapi-pi](https://github.com/openapi/openapi-pi): the same idea as a Pi package
- [openapi-cli](https://github.com/openapi/openapi-cli): CLI and token manager for Openapi®
- [get-started-with-oauth-v2](https://github.com/openapi/get-started-with-oauth-v2): cURL examples for every OAuth v2 endpoint
- [mcp-server](https://github.com/openapi/mcp-server): Openapi® APIs as MCP tools
- [openapi-naming](https://github.com/openapi/openapi-naming): naming conventions, environment variables included

## Contributing

Ideas and feedback are welcome in [GitHub Discussions](https://github.com/orgs/openapi/discussions). If you work on the Openapi® AI platform and can help remove one of the [caveats](CAVEAT.md), please open an issue.

## Our Commitments

We believe in open source and we act on that belief. We became Silver Members
of the Linux Foundation because we wanted to formally support the ecosystem
we build on every day. Open standards, open collaboration, and open governance
are part of how we work and how we think about software.

## License

This project is licensed under the [MIT License](LICENSE).

*Claude and Claude Code are trademarks of Anthropic, PBC. This is a community project and is not affiliated with or endorsed by Anthropic.*
