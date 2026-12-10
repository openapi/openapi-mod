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
- Put ${CALL_OPEN} at the start of its own line. The block holds one valid JSON object with "name" and "input". "input" must match the tool's input_schema. Escape JSON strings properly: newlines as \\n, quotes as \\", backslashes as \\\\.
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

// Keep a tool description short: its first paragraphs, up to max characters.
function shortDescription(text, max) {
  if (!max || text.length <= max) return text;
  const cut = text.lastIndexOf("\n\n", max);
  return (cut > max / 3 ? text.slice(0, cut) : text.slice(0, max)).trimEnd() + " …";
}

// Drop what a model does not need from a JSON schema: long property
// descriptions are cut, $schema and additionalProperties go.
function leanSchema(schema, max = 160) {
  if (Array.isArray(schema)) return schema.map((s) => leanSchema(s, max));
  if (!schema || typeof schema !== "object") return schema;
  const out = {};
  for (const [k, v] of Object.entries(schema)) {
    if (k === "$schema" || k === "additionalProperties") continue;
    if (k === "description" && typeof v === "string") out[k] = v.length > max ? v.slice(0, max).trimEnd() + " …" : v;
    else out[k] = leanSchema(v, max);
  }
  return out;
}

/**
 * The tools that go into the message. With lean (the default) MCP tools are
 * left out unless mcpTools, descriptions are shortened and schemas trimmed:
 * Claude Code's full list is tens of thousands of tokens, paid on every
 * request.
 */
// Tools that make no sense behind the bridge (orchestration, schedules,
// review reports): left out in lean mode.
const LEAN_SKIP = new Set([
  "Workflow", "ScheduleWakeup", "ReportFindings", "ListAgents", "CronCreate", "CronDelete", "CronList",
  "RemoteTrigger", "PushNotification", "Monitor", "EnterWorktree", "ExitWorktree", "DeferredToolPlaceholder",
]);

export function selectTools(tools, { lean = true, mcpTools = false } = {}) {
  return (tools || []).filter(
    (t) =>
      t && t.name && !t.type?.startsWith?.("web_search") &&
      (!lean || !LEAN_SKIP.has(t.name)) &&
      (mcpTools || !lean || !t.name.startsWith("mcp__")),
  );
}

/**
 * Lean mode trims the context Claude Code attaches to the person's messages:
 * MCP server instructions and mcp__ entries go when MCP tools are left out,
 * and each skill in the skills list keeps a one-line description.
 */
export function leanText(text, { lean = true, mcpTools = false } = {}) {
  if (!lean || typeof text !== "string" || text.length < 2000) return text;
  let t = text;
  if (!mcpTools) {
    t = t.replace(/# MCP Server Instructions\n[\s\S]*?(?=\n(?:# |The following skills)|$)/, "");
    t = t.replace(/^mcp__\S*.*\n?/gm, "");
  }
  t = t.replace(/(The following skills are available[^\n]*\n)([\s\S]*?)(?=\n\n[^-\s]|$)/, (_, head, list) =>
    head + list.replace(/^(- [^:\n]+: )(.{0,140})[^\n]*$/gm, (m, name, desc) => (m.length > name.length + 140 ? `${name}${desc.trimEnd()} …` : m)),
  );
  return t;
}

function describeTools(tools, { lean = true, descriptionMax = 1200, mcpDescriptionMax = 400 } = {}) {
  return tools
    .map((t) => {
      let description = t.description || "";
      if (t.name.startsWith("mcp__")) description = shortDescription(description, mcpDescriptionMax);
      else if (lean) description = shortDescription(description, descriptionMax);
      const input_schema = lean ? leanSchema(t.input_schema ?? {}) : t.input_schema ?? {};
      return JSON.stringify({ name: t.name, description, input_schema });
    })
    .join("\n");
}

function renderTurn(msg, names, opts) {
  const content = typeof msg.content === "string" ? [{ type: "text", text: msg.content }] : msg.content || [];
  const out = [];
  for (const b of content) {
    if (!b) continue;
    if (b.type === "text") out.push(msg.role === "assistant" ? b.text : leanText(b.text, opts));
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
  if (!body) return "";
  const role = msg.role === "assistant" ? "assistant" : "user";
  return `<${role}>\n${body}\n</${role}>`;
}

/** Each message of the request rendered as text ("" for an empty one). */
export function renderTurns(req, opts = {}) {
  const names = new Map(); // tool_use id -> tool name, to label results
  return (req.messages || []).map((m) => renderTurn(m, names, opts));
}

/** The stable head of the message: system prompt, protocol and tools. */
export function buildPrefix(req, opts = {}) {
  const parts = [];
  const sys = systemText(req.system);
  if (sys) parts.push(`<system>\n${sys}\n</system>`);
  const tools = selectTools(req.tools, opts);
  if (tools.length) {
    parts.push(`<tools>\n${PROTOCOL}\n\n## Available tools (one JSON object per line)\n\n${describeTools(tools, opts)}\n</tools>`);
  }
  return parts.join("\n\n");
}

function closing(hasTools) {
  return hasTools
    ? "Write the next assistant reply now: only its content, without the <assistant> tag. Use the tool protocol above when you need a tool."
    : "Write the next assistant reply now: only its content, without the <assistant> tag.";
}

/**
 * Build the single Chat API message from an Anthropic Messages request.
 * The order (system, tools, conversation) keeps the long, stable part first,
 * so the provider's prompt cache can serve it on the next request.
 */
export function buildMessage(req, opts = {}) {
  const prefix = buildPrefix(req, opts);
  const turns = renderTurns(req, opts).filter(Boolean);
  const hasTools = selectTools(req.tools, opts).length > 0;
  return [prefix, `<conversation>\n${turns.join("\n\n")}\n</conversation>`, closing(hasTools)].filter(Boolean).join("\n\n");
}

/**
 * The message that continues an Openapi chat session which already holds the
 * prefix and the turns before `from`: only the new turns are sent.
 */
export function buildContinuation(req, from, opts = {}) {
  const turns = renderTurns(req, opts).slice(from).filter(Boolean);
  const hasTools = selectTools(req.tools, opts).length > 0;
  return [`<conversation continues>\n${turns.join("\n\n")}\n</conversation continues>`, closing(hasTools)].join("\n\n");
}

// Is the marker at index i a real one? It is when it starts a line, or when
// what follows it is the call itself (a JSON object, or a result's name=).
// A tag quoted in a sentence or in `code` is plain text.
function isRealMarker(text, i, m) {
  const lineStart = text.lastIndexOf("\n", i - 1) + 1;
  if (/^[ \t]*$/.test(text.slice(lineStart, i))) return true;
  const after = text.slice(i + m.length);
  return m === CALL_OPEN ? /^\s*\{/.test(after) : /^ name="/.test(after);
}

/** Index of the first real stop marker in text, or -1. */
export function firstMarker(text) {
  let best = -1;
  for (const m of STOP_MARKERS) {
    for (let i = text.indexOf(m); i !== -1; i = text.indexOf(m, i + 1)) {
      if (isRealMarker(text, i, m)) {
        if (best === -1 || i < best) best = i;
        break;
      }
    }
  }
  return best;
}

/**
 * How many trailing characters must wait for the next piece while streaming:
 * the start of a possible marker, or a whole marker whose next character has
 * not arrived yet.
 */
export function heldBackLength(text) {
  let hold = 0;
  for (const m of STOP_MARKERS) {
    const whole = text.match(new RegExp(`${m.replace(/[<>/]/g, "\\$&")}\\s*$`));
    if (whole) hold = Math.max(hold, whole[0].length);
    for (let n = Math.min(m.length - 1, text.length); n > 0; n--) {
      if (text.endsWith(m.slice(0, n))) {
        hold = Math.max(hold, n);
        break;
      }
    }
  }
  return hold;
}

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
    let fake = -1;
    for (let i = rest.indexOf(RESULT_OPEN); i !== -1; i = rest.indexOf(RESULT_OPEN, i + 1)) {
      if (isRealMarker(rest, i, RESULT_OPEN)) {
        fake = i;
        break;
      }
    }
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
