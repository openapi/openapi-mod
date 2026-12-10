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

- 🔐 **Guided sign-in.** `openapi-claude login` turns your email and API key into an access token limited to the Chat API, with an optional total budget. It never stores the API key.
- 🧠 **Claude Code on Openapi® credit.** Every model request goes through the Openapi® Chat API and is billed to your wallet. You can even pick a GPT or Gemini model as the agent's brain.
- 🛠️ **Tools work, even without native tool calling.** The bridge describes Claude Code's tools inside the message and turns the model's `<tool_call>` blocks back into real tool calls.
- 💶 **Spending in sight.** The status line shows what the session has spent, and `/openapi` gives the details.
- 🧪 **Sandbox or production.** `--sandbox` moves everything to `test.oauth.openapi.com` and `test.ai.openapi.com`.

## How it works

```text
┌──────────────┐  Anthropic Messages API  ┌──────────────────┐  POST /chat   ┌────────────────────┐
│  Claude Code │ ───────────────────────▶ │  openapi-mod     │ ────────────▶ │  ai.openapi.com    │
│  + the mod   │ ◀─────────────────────── │  local bridge    │ ◀──────────── │  Chat API          │
└──────────────┘    text / tool_use       └──────────────────┘   SSE deltas  └────────────────────┘
       ▲                                           ▲
       │ status line, /openapi                     │ Bearer token from `openapi-claude login`
       └────────────── openapi-claude ─────────────┘ (oauth.openapi.com, POST /tokens)
```

`openapi-claude` does three things:

1. **Starts the bridge** on `127.0.0.1`, on a random port, protected by a random local token so other programs cannot spend your credit.
2. **Launches Claude Code** with `ANTHROPIC_BASE_URL` pointing at the bridge, and loads this repository as a plugin (`--plugin-dir`).
3. **Translates each request.** The system prompt, the tool list with a short tool protocol, and the conversation become one Chat API message, with the stable part first so the provider's prompt cache can reuse it. The streamed answer flows back as Anthropic events. `<tool_call>` blocks become `tool_use` blocks, and the results go back as `<tool_result>` in the next message.

## Quick start

Requirements: Node.js 18.17 or newer, and [Claude Code](https://claude.com/claude-code).

```bash
npm install -g github:openapi/openapi-mod

openapi-claude login            # email + API key → access token (add --sandbox to test)
openapi-claude                  # Claude Code, on the Openapi® AI Chat API
```

Inside Claude Code:

| Command | What it does |
| --- | --- |
| `/openapi` | Spending, requests, tokens and tool calls of this session |
| `/openapi models` | Models available through Openapi® |
| `/openapi login` | How to sign in again or renew the token |
| `/model gpt-6.1-sol` | Switch the agent's model |

### `openapi-claude` reference

```text
openapi-claude login [--sandbox] [--budget EUR] [--ttl DAYS]   sign in, create a token
openapi-claude status                                          show saved tokens
openapi-claude logout [--sandbox]                              forget (and revoke) the token
openapi-claude models                                          list models
openapi-claude [--sandbox] [--model ID] [--max-credit EUR] [claude args…]
openapi-claude bridge [--port N] [--sandbox]                   only the bridge, for your own setup
```

| Setting | Flag | Variable | Default |
| --- | --- | --- | --- |
| Environment | `--sandbox` | `OPENAPI_MOD_ENV=sandbox` | production |
| Main model | `--model` | `OPENAPI_MODEL` | `claude-sonnet-5-5` |
| Model for small tasks | `--small-model` | `OPENAPI_SMALL_MODEL` | `claude-haiku-5-5` |
| Spending cap per request | `--max-credit` | `OPENAPI_MAX_CREDIT` | `2` EUR |
| Total budget of the token | `login --budget` | | none |
| Save every prompt and answer | `--debug` | `OPENAPI_MOD_DEBUG=1` | off |

The token comes from `openapi-claude login`, which saves it in `~/.config/openapi-mod/credentials.json` with mode `0600`. Without a saved token, the bridge falls back to the ecosystem's standard variables `OPENAPI_TOKEN` and `OPENAPI_SANDBOX_TOKEN` (see [openapi-naming](https://github.com/openapi/openapi-naming)). The token needs the scopes `POST:ai.openapi.com/chat` and `DELETE:ai.openapi.com/chat`. The bridge logs one line per request to `~/.local/state/openapi-mod/bridge.log`, and never logs prompts unless `--debug` is on.

## Status

| Piece | Status |
| --- | --- |
| Guided token creation (OAuth v2, sandbox and production) | ✅ works, tested in sandbox |
| Bridge: Anthropic Messages API ↔ Chat API, streaming included | ✅ works, tested in sandbox |
| Tool emulation in the message (`<tool_call>` / `<tool_result>`) | ✅ works, covered by offline tests; needs real-model tuning |
| Claude Code mod: status line and `/openapi` | ✅ passes `claude plugin validate` |
| Real Claude Code sessions | ⛔ blocked by Openapi's firewall, see [CAVEAT.md](CAVEAT.md) |
| Native tool calling | ⏳ to request from the Openapi® AI team |

## Development

```bash
npm test                          # offline tests, against a fake Chat API
claude plugin validate .          # check the Claude Code mod
node cli/openapi-claude.mjs --sandbox -p "hello"
```

| Path | Contents |
| --- | --- |
| `cli/openapi-claude.mjs` | The command: login, status, logout, bridge, launcher |
| `src/translate.mjs` | Message building and `<tool_call>` parsing (pure functions) |
| `src/bridge.mjs` | The local Anthropic-compatible server |
| `src/openapi.mjs` | OAuth v2 and Chat API clients |
| `src/config.mjs` | Token storage, hosts and scopes |
| `.claude-plugin/`, `hooks/register.ts` | The Claude Code mod |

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
