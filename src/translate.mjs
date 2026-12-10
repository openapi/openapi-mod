// Translation between the Anthropic Messages API (what Claude Code speaks)
// and the Openapi AI Chat API (one text message in, one text answer out).
//
// Tools are emulated in the text: the tool list and a small protocol go into
// the message, and <tool_call> blocks in the answer are turned back into
// tool_use blocks. Pure functions only, so they can be tested offline.

import { randomBytes } from "node:crypto";

export const CALL_OPEN = "<tool_call>";
export const CALL_CLOSE = "</tool_call>";
const RESULT_OPEN = "<tool_result";

// Markers that end the visible text of an answer: a tool call, or the model
// starting to invent a tool result (which it must never do).
const STOP_MARKERS = [CALL_OPEN, RESULT_OPEN];

export const OPENAPI_MODELS = [
  "claude-opus-5-5",
  "claude-sonnet-5-5",
  "claude-haiku-5-5",
  "gpt-6.1-sol",
  "gpt-6-luna",
  "gemini-3.6-flash",
  "gemini-3.5-flash-lite",
];

export const DEFAULT_MODEL = "claude-sonnet-5-5";

const PROTOCOL = `# Tool use in this environment

This conversation runs through a text-only bridge, so native tool calls are not available. To use a tool, write a tool call block in your reply, exactly in this form:

${CALL_OPEN}
{"name": "TOOL_NAME", "input": {"param": "value"}}
${CALL_CLOSE}

Rules:
- The block holds one valid JSON object with "name" and "input". "input" must match the tool's input_schema. Escape JSON strings properly: newlines as \\n, quotes as \\", backslashes as \\\\.
- You may write a short sentence before your tool calls. To run independent tools in parallel, write several ${CALL_OPEN} blocks one after another.
- After your last ${CALL_CLOSE}, stop writing at once. Never guess or invent a result: it is sent back to you in the next message, inside <tool_result> blocks.
- Never write the tags ${CALL_OPEN}, ${CALL_CLOSE} or <tool_result> for any other purpose, not even to quote or explain them.
- When you need no tool, answer in plain text.`;

/** Map whatever model id Claude Code sends to one the Chat API allows. */
export function mapModel(requested, fallback = DEFAULT_MODEL) {
  if (!requested) return fallback;
  const id = String(requested).replace(/\[.*?\]$/, "").trim();
  if (OPENAPI_MODELS.includes(id)) return id;
  if (/opus/i.test(id)) return "claude-opus-5-5";
  if (/sonnet/i.test(id)) return "claude-sonnet-5-5";
  if (/haiku/i.test(id)) return "claude-haiku-5-5";
  return OPENAPI_MODELS.includes(fallback) ? fallback : DEFAULT_MODEL;
}

export function newToolUseId() {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  const bytes = randomBytes(24);
  let id = "toolu_";
  for (const b of bytes) id += alphabet[b % alphabet.length];
  return id;
}

function systemText(system) {
  if (!system) return "";
  if (typeof system === "string") return system;
  return system.filter((b) => b && b.type === "text").map((b) => b.text).join("\n\n");
}

function blockText(content) {
  if (content == null) return "";
  if (typeof content === "string") return content;
  return content
    .map((b) => {
      if (!b) return "";
      if (b.type === "text") return b.text;
      if (b.type === "image") return "[image omitted: the bridge cannot send images]";
      if (b.type === "document") return "[document omitted: the bridge cannot send documents]";
      return "";
    })
    .filter(Boolean)
    .join("\n");
}

function renderToolCall(name, input) {
  return `${CALL_OPEN}\n${JSON.stringify({ name, input: input ?? {} })}\n${CALL_CLOSE}`;
}

function describeTools(tools, { mcpDescriptionMax = 400 } = {}) {
  return tools
    .filter((t) => t && t.name && !t.type?.startsWith?.("web_search")) // server tools cannot run here
    .map((t) => {
      let description = t.description || "";
      if (t.name.startsWith("mcp__") && mcpDescriptionMax > 0 && description.length > mcpDescriptionMax) {
        description = description.slice(0, mcpDescriptionMax).trimEnd() + " …";
      }
      return JSON.stringify({ name: t.name, description, input_schema: t.input_schema ?? {} });
    })
    .join("\n");
}

/**
 * Build the single Chat API message from an Anthropic Messages request.
 * The order (system, tools, conversation) keeps the long, stable part first,
 * so the provider's prompt cache can serve it on the next request.
 */
export function buildMessage(req, opts = {}) {
  const parts = [];
  const sys = systemText(req.system);
  if (sys) parts.push(`<system>\n${sys}\n</system>`);

  const tools = Array.isArray(req.tools) ? req.tools : [];
  if (tools.length) {
    parts.push(`<tools>\n${PROTOCOL}\n\n## Available tools (one JSON object per line)\n\n${describeTools(tools, opts)}\n</tools>`);
  }

  const names = new Map(); // tool_use id -> tool name, to label results
  const turns = [];
  for (const msg of req.messages || []) {
    const content = typeof msg.content === "string" ? [{ type: "text", text: msg.content }] : msg.content || [];
    const out = [];
    for (const b of content) {
      if (!b) continue;
      if (b.type === "text") out.push(b.text);
      else if (b.type === "tool_use") {
        names.set(b.id, b.name);
        out.push(renderToolCall(b.name, b.input));
      } else if (b.type === "tool_result") {
        const name = names.get(b.tool_use_id) || "unknown";
        const err = b.is_error ? ' is_error="true"' : "";
        out.push(`<tool_result name="${name}"${err}>\n${blockText(b.content)}\n</tool_result>`);
      } else if (b.type === "image" || b.type === "document") out.push(blockText([b]));
      // thinking and redacted_thinking blocks are not replayed
    }
    const body = out.join("\n\n").trim();
    if (!body) continue;
    const role = msg.role === "assistant" ? "assistant" : "user";
    turns.push(`<${role}>\n${body}\n</${role}>`);
  }
  parts.push(`<conversation>\n${turns.join("\n\n")}\n</conversation>`);

  parts.push(
    tools.length
      ? "Write the next assistant reply now: only its content, without the <assistant> tag. Use the tool protocol above when you need a tool."
      : "Write the next assistant reply now: only its content, without the <assistant> tag.",
  );
  return parts.join("\n\n");
}

/** Index of the first stop marker in text, or -1. */
export function firstMarker(text) {
  let best = -1;
  for (const m of STOP_MARKERS) {
    const i = text.indexOf(m);
    if (i !== -1 && (best === -1 || i < best)) best = i;
  }
  return best;
}

/**
 * How many trailing characters of text could be the start of a stop marker:
 * they are held back while streaming, until the next piece decides.
 */
export function heldBackLength(text) {
  let hold = 0;
  for (const m of STOP_MARKERS) {
    for (let n = Math.min(m.length - 1, text.length); n > 0; n--) {
      if (text.endsWith(m.slice(0, n))) {
        hold = Math.max(hold, n);
        break;
      }
    }
  }
  return hold;
}

/** Escape raw control characters that appear inside JSON strings. */
function repairJson(s) {
  let out = "";
  let inString = false;
  let escaped = false;
  for (const ch of s) {
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      else if (ch === "\n") { out += "\\n"; continue; }
      else if (ch === "\r") { out += "\\r"; continue; }
      else if (ch === "\t") { out += "\\t"; continue; }
    } else if (ch === '"') inString = true;
    out += ch;
  }
  return out;
}

function parseCallBody(raw) {
  let body = raw.trim();
  const fence = body.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/);
  if (fence) body = fence[1].trim();
  const start = body.indexOf("{");
  const end = body.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  body = body.slice(start, end + 1);
  for (const candidate of [body, repairJson(body)]) {
    try {
      const obj = JSON.parse(candidate);
      if (!obj || typeof obj !== "object") continue;
      const name = obj.name ?? obj.tool ?? obj.tool_name;
      let input = obj.input ?? obj.arguments ?? obj.parameters ?? obj.args ?? {};
      if (typeof input === "string") {
        try { input = JSON.parse(input); } catch { input = {}; }
      }
      if (typeof name !== "string" || !name) continue;
      return { name, input: input && typeof input === "object" ? input : {} };
    } catch {
      // try the next candidate
    }
  }
  return null;
}

/**
 * Split a full answer into the visible text and the tool calls it asks for.
 * Unknown tool names and bad JSON are still handed to Claude Code as calls
 * where a name can be read, so its validation error reaches the model and
 * the model corrects itself on the next turn.
 */
export function parseAnswer(answer, tools = []) {
  const known = new Set((tools || []).map((t) => t.name));
  const cut = firstMarker(answer);
  const text = (cut === -1 ? answer : answer.slice(0, cut)).trimEnd();
  const calls = [];
  let failures = 0;
  if (cut !== -1) {
    let rest = answer.slice(cut);
    // Ignore everything from an invented <tool_result> onwards.
    const fake = rest.indexOf(RESULT_OPEN);
    if (fake !== -1) rest = rest.slice(0, fake);
    let pos = 0;
    while (true) {
      const open = rest.indexOf(CALL_OPEN, pos);
      if (open === -1) break;
      const close = rest.indexOf(CALL_CLOSE, open + CALL_OPEN.length);
      const raw = rest.slice(open + CALL_OPEN.length, close === -1 ? undefined : close);
      const call = parseCallBody(raw);
      if (call) calls.push({ id: newToolUseId(), ...call, isKnown: known.size === 0 || known.has(call.name) });
      else failures++;
      if (close === -1) break;
      pos = close + CALL_CLOSE.length;
    }
  }
  return { text, calls, failures };
}

/** Rough token estimate for /v1/messages/count_tokens. */
export function estimateTokens(req) {
  return Math.ceil(buildMessage(req).length / 3.5);
}
