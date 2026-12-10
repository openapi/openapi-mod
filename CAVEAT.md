# ⚠️ Caveats: why this is not built yet

The goal is to run **Claude Code** as the harness, with every model request served and billed by the **Openapi® AI Chat API**. We studied both sides, and today the gap between them is too wide for a bridge that works reliably. This file explains why, and what would unblock it.

---

## 1. The Chat API has no tool calling

Claude Code is an agent. On almost every turn the model asks to *use a tool*: read a file, run a command or edit some code. The harness runs the tool and sends the result back. This happens through structured `tool_use` and `tool_result` blocks in the [Anthropic Messages API](https://docs.claude.com/en/api/messages).

The Openapi® Chat API takes one plain `message` string and returns one `answer` string. There is no field for tool definitions, tool calls or tool results.

**A workaround exists, and we do not want it.** The bridge could describe the tools in the prompt as text, ask the model to answer in an invented format such as `<tool name="Bash">…</tool>`, and parse that format back out. Doing so would:

- make every tool call depend on the model obeying a format it was never trained on;
- break as soon as the answer contains code that looks like that format;
- lose parallel tool calls, image results and the guarantees of structured outputs.

That would be a toy, not "the best harness".

## 2. Sessions live on the server, and Claude Code resends the history

`POST /chat/{session}` keeps the conversation on Openapi's side. Claude Code instead sends the **whole conversation on every request**: system prompt, tool schemas and all messages, often tens of thousands of tokens. The harness edits that history freely, by compacting it, rewinding it or forking subagents from it.

The bridge has two choices, and neither is good:

- **A new session on every request.** It then sends the full context as a single message every time. That costs the most, and `454` rejects a message bigger than the model's `maxInputTokens`.
- **Reuse a session.** It then has to keep the server's history in step with the one Claude Code holds. The two drift apart after any compaction or rewind.

## 3. No system prompt and no message roles

Claude Code relies on a long **system prompt** and on separate `user` and `assistant` turns. The Chat API has neither a `system` field nor roles. Everything would have to be folded into one user message, so the model would follow the harness's instructions less reliably.

## 4. A hard limit of 120 seconds per request

One request lasts at most 120 seconds. After that the answer comes back with `truncated: true`. Agentic turns with extended thinking, long edits or large files often take longer. A truncated tool call cannot be run, so the turn fails half-way.

## 5. The streaming format is not Anthropic's

The Chat API streams Server-Sent Events in its own shape. Claude Code expects Anthropic streaming events: `message_start`, `content_block_delta`, `message_stop`. The bridge can translate text deltas, but there is nothing to translate tool-use or thinking deltas from (see point 1).

## 6. Only coarse control over caching and models

Claude Code relies on **prompt caching**, `cache_control` breakpoints on the system prompt and tools, to keep long sessions cheap and fast. The Chat API reports `cachedInputTokens` but offers no control over cache breakpoints. Claude Code also sends small side requests to a fast model, for titles, summaries and classifiers. The bridge would have to map each of those onto an allowed Openapi® model, and `451` rejects a model that is not allowed.

## 7. A mod cannot replace the model on its own

Claude Code mods (plugins) can add commands, tools, panes and status lines, and they can make their own model calls. They **cannot** change the endpoint that the main agent loop talks to. A separate local process set through `ANTHROPIC_BASE_URL` would always be needed. So the "mod" alone could not deliver the experience. It could only guide authentication and launch the bridge.

---

## What would unblock it

Any one of these would let us build the bridge properly, in order of preference:

1. **An Anthropic-compatible endpoint** on `ai.openapi.com`, for example `POST /v1/messages`, authenticated with the Openapi® Bearer token. Claude Code could then point at it with `ANTHROPIC_BASE_URL` and `ANTHROPIC_AUTH_TOKEN`, and **no bridge would be needed**. The mod would only handle login and show cost.
2. **A stateless chat mode with structure:** `system`, a `messages[]` array with roles, `tools[]`, and `tool_use` and `tool_result` content blocks.
3. **A request limit longer than 120 seconds,** or streaming that can be resumed, for long agentic turns.

## What we can already do

The authentication half is ready to build today:

- guided token creation through `POST https://oauth.openapi.com/tokens` with the scope `POST:ai.openapi.com/chat`;
- sandbox and production switching (`test.` prefix);
- wallet credit and per-request cost (`cost.total`) in the Claude Code status line.

When the Chat API gains one of the features above, this repository will move from **coming soon** to a working mod.

*Last reviewed: December 2026, against RAG Management API 1.4.1 (OAS 3.0).*
