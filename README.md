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

[![Status](https://img.shields.io/badge/status-coming%20soon-orange.svg)](CAVEAT.md)
[![License](https://img.shields.io/github/license/openapi/openapi-mod)](LICENSE)
[![Claude Code](https://img.shields.io/badge/Claude%20Code-mod-D97757.svg)](https://claude.com/claude-code)
<br>
[![Linux Foundation Member](https://img.shields.io/badge/Linux%20Foundation-Silver%20Member-003778?logo=linux-foundation&logoColor=white)](https://www.linuxfoundation.org/about/members)
</div>

> [!IMPORTANT]
> **🚧 Coming soon.** This repository describes the idea and the plan. There is no code to install yet.
> Read [CAVEAT.md](CAVEAT.md) to see why it cannot be built yet, and what has to change first.

---

## The idea

We think [Claude Code](https://claude.com/claude-code) is the best **agent harness** around. It reads code, edits files, runs commands and plans multi-step work, all from the terminal.

**Openapi® AI** now offers a [Chat API](https://console.openapi.com/oas/it/ai.openapi.json) (`POST /chat`, `POST /chat/{session}`) that serves frontier models such as `claude-sonnet-5-5`. It bills per token against your Openapi® wallet and caps spending per request with `maxCredit`.

**openapi-mod** joins the two. With the mod you could:

- 🔐 **Sign in with Openapi®.** The mod walks you through creating an access token, so you never handle `curl` or Basic auth yourself.
- 🧠 **Run Claude Code on Openapi® credit.** Each model request is billed to your Openapi® wallet, not to a separate Anthropic account.
- 💶 **See what you spend.** The status line shows the cost of each turn and your remaining wallet credit.
- 🧪 **Use sandbox or production.** One switch moves between `test.ai.openapi.com` and `ai.openapi.com`.

## How it would work

```text
┌──────────────┐  Anthropic Messages API  ┌──────────────────┐  POST /chat   ┌────────────────────┐
│  Claude Code │ ───────────────────────▶ │  openapi-mod     │ ────────────▶ │  ai.openapi.com    │
│  (harness)   │ ◀─────────────────────── │  local bridge    │ ◀──────────── │  Chat API          │
└──────────────┘    tool_use / text       └──────────────────┘   SSE / JSON  └────────────────────┘
        ▲                                          ▲
        │ /openapi login, status line              │ Bearer token
        └──────────── Claude Code mod ─────────────┘  (oauth.openapi.com)
```

1. **Mod.** This is a Claude Code plugin. It adds `/openapi login`, `/openapi status` and `/openapi logout`, plus a status line entry.
2. **Guided authentication.** The mod asks for your Openapi® email and API key. It then calls the OAuth v2 API once:

   ```http
   POST https://oauth.openapi.com/tokens
   Authorization: Basic base64(email:apikey)

   { "name": "claude-code", "scopes": ["POST:ai.openapi.com/chat"], "ttl": 2592000 }
   ```

   It keeps only the resulting Bearer token. The API key is never stored. Environment variables follow the [Openapi naming conventions](https://github.com/openapi/openapi-naming) (`OPENAPI_USERNAME`, `OPENAPI_KEY`, `OPENAPI_TOKEN`, `OPENAPI_SANDBOX_TOKEN`).
3. **Local bridge.** A small local server presents itself to Claude Code as an Anthropic-compatible endpoint (`ANTHROPIC_BASE_URL`). It translates each request into a call to the Openapi® Chat API.

## Status

| Piece | Status |
| --- | --- |
| Guided token creation (OAuth v2) | 📝 designed |
| Status line with cost and wallet credit | 📝 designed |
| Bridge from the Anthropic Messages API to the Openapi® Chat API | ⛔ blocked, see [CAVEAT.md](CAVEAT.md) |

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
