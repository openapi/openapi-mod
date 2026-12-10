# ⚠️ Caveats

openapi-mod runs Claude Code on the **Openapi® AI Chat API**. The code works end to end: guided login, the local bridge, streaming, tool emulation and the Claude Code mod. This file lists what still stands in the way of real use, most serious first, and what the Openapi® AI team can do about each item.

> [!NOTE]
> The tests were run on 10 December 2026 against the sandbox (`test.ai.openapi.com`), RAG Management API 1.4.1. In the sandbox the model is not called: every answer is the same sample text.

---

## 1. ⛔ The firewall rejects Claude Code's prompts

A web application firewall (Google Cloud Armor, OWASP rules) sits in front of `ai.openapi.com`. Before the request reaches the Chat API, it answers **`403 Forbidden` with an HTML page** whenever the message *looks like* an attack:

| Text in the message | Result |
| --- | --- |
| 400 KB of plain prose | ✅ 200 |
| `<system>`, `<script>` tags | ✅ 200 |
| `run: cat /etc/passwd` | ⛔ 403 |
| `SELECT * FROM users WHERE id = 1 OR 1=1` | ⛔ 403 |
| `git commit -m "$(cat <<EOF` | ⛔ 403 |

A coding agent's prompt is full of exactly this: shell commands, file paths, SQL and code. Claude Code's own system prompt already includes `$(cat <<EOF`, so **every Claude Code request is blocked** before the model sees it. The bridge recognises the HTML 403 and tells Claude Code to stop, so it does not retry.

**What would fix it:** an exception for `POST /chat` and `POST /chat/{session}` in the OWASP rules (LFI, RCE, SQLi). The endpoint already requires a Bearer token, and its content is meant to be arbitrary text sent to a language model. Any chat client that sends code hits the same wall, not only openapi-mod.

We chose **not** to work around the firewall from the client, for example by encoding the message. It is a security control of Openapi's own infrastructure, so the Openapi® team should decide on it rather than a client bypassing it.

## 2. 🟠 The console has no consent page yet

openapi-mod signs users in from the browser: Claude Code opens console.openapi.com, the user clicks **Allow**, and the token comes back by itself (OAuth 2.0 with PKCE and a loopback redirect, as `gh` and `gcloud` do). The client side is done and tested, but console.openapi.com has no `/oauth/authorize` page and OAuth v2 has no `/oauth/token` exchange yet. Until it does, `make test-ux` uses `dev/mock-console.mjs`, a local stand-in, and `openapi-claude login --with-key` signs in with email and API key.

**What would fix it:** the two endpoints described in [docs/browser-login.md](docs/browser-login.md).

## 3. 🟠 Tools are emulated in the text

Claude Code is an agent: it asks for tools (read a file, run a command, edit code) as structured `tool_use` blocks, and gets `tool_result` blocks back. The Chat API accepts one `message` string and returns one `answer` string, with no fields for tools.

openapi-mod emulates tools in the text:

- The message carries the tool list (name, description, JSON schema) and a short protocol: *write `<tool_call>{"name": …, "input": …}</tool_call>` and stop*.
- The bridge finds those blocks in the answer and turns them into real `tool_use` blocks for Claude Code. Results go back to the model as `<tool_result>` blocks in the next message.
- The parser is tolerant. It accepts code fences, raw newlines inside JSON strings, and `arguments` in place of `input`. It ignores any result the model invents after a call. When a call names an unknown tool, Claude Code's own error reaches the model, which can correct itself.

This works, but it is less reliable than native tool calling. The model may get the format wrong, nothing checks the arguments against the schema before Claude Code does, and every turn pays for the tool list in input tokens. The models behind the Chat API (`claude-*`, `gpt-*`, `gemini-*`) all support native tool calling: the endpoint just does not expose it.

**What would fix it:** pass `tools`, `tool_use` and `tool_result` through `/chat`. Better still, offer an Anthropic-compatible `POST /v1/messages` or an OpenAI-compatible `POST /v1/chat/completions` endpoint. The bridge would then shrink to almost nothing, or disappear.

## 4. 🟠 One stateless request at a time

Claude Code sends the whole conversation on every request, and edits it freely (compaction, rewind, subagents). Server-side sessions cannot follow those edits, so the bridge opens a **new session for each request**, sends the full context, and deletes the session afterwards. As a result:

- The long, fixed part of the prompt (system prompt and tools) goes first, so the provider's cache can serve it (`cachedInputTokens`), but the bridge has no control over cache breakpoints.
- Very long contexts hit `454` (the message exceeds the model's `maxInputTokens`). The bridge reports it as *prompt is too long*, and `/compact` helps.
- There are no `system` field and no message roles: everything travels as tagged text inside one user message.

**What would fix it:** a stateless mode with `system` and a `messages[]` array (point 3 would bring it).

## 5. 🟡 120 seconds per request

A request lasts at most 120 seconds. After that the answer comes back with `truncated: true`, which the bridge reports as `max_tokens`. A tool call cut off half-way cannot be run, so very long single answers may need a retry.

## 6. 🟡 Things the bridge cannot carry

- **Images and documents** in the conversation are replaced by a placeholder, because the Chat API takes text only.
- **Extended thinking** is not available, because the Chat API returns only the final answer.
- **Claude Code's server-side tools** (web search, web fetch on Anthropic's side) are left out.
- **Cost figures** in the status line are estimates added up from each `cost.total`. Your Openapi® wallet is the authority.

---

## What we ask the Openapi® AI team

1. **Exempt `/chat` from the firewall's OWASP rules.** This unblocks openapi-mod today, with tools emulated.
2. **Add the browser consent page and code exchange** ([docs/browser-login.md](docs/browser-login.md)), so nobody copies tokens.
3. **Pass native tool calling through `/chat`** (`tools`, `tool_use`, `tool_result`), or add a `/v1/messages` endpoint compatible with Anthropic.
4. **Add a stateless mode** with `system` and `messages[]`.

With item 1, openapi-mod becomes usable. With item 3, it becomes as reliable as Claude Code on Anthropic's own API, billed to the Openapi® wallet.
