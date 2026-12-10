// Local bridge: an Anthropic-compatible endpoint for Claude Code that
// forwards every request to the Openapi AI Chat API.
//
//   POST /v1/messages               streamed or not, tools emulated in text
//   POST /v1/messages/count_tokens  estimate
//   GET  /v1/models                 the Openapi models
//   GET  /openapi/usage             spending so far (read by the mod)
//
// Each request opens a fresh chat session (Claude Code always sends the
// whole history), and the session is deleted once the answer is in.

import { createServer } from "node:http";
import { brotliDecompressSync, gunzipSync, inflateSync } from "node:zlib";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { ChatClient, OpenapiError } from "./openapi.mjs";
import { stateDir } from "./config.mjs";
import {
  OPENAPI_MODELS,
  buildMessage,
  estimateTokens,
  firstMarker,
  heldBackLength,
  mapModel,
  parseAnswer,
} from "./translate.mjs";

const LOG_ERROR_TYPES = {
  400: "invalid_request_error",
  401: "authentication_error",
  403: "permission_error",
  404: "not_found_error",
  429: "rate_limit_error",
  500: "api_error",
  502: "api_error",
  529: "overloaded_error",
};

/** Map an Openapi failure to an Anthropic-style HTTP status and message. */
export function mapError(err, env) {
  const code = Number(err.code);
  const login = env === "sandbox" ? "openapi-claude login --sandbox" : "openapi-claude login";
  // A 403 with an HTML page (no Openapi JSON) comes from the web application
  // firewall in front of the API: it rejects text that looks like an attack
  // (shell commands, file paths, SQL), which agent prompts are full of.
  if (err.status === 403 && err.body && err.body.error == null && /<html|<!doctype|403 Forbidden/i.test(err.message))
    return {
      status: 400,
      message:
        "Openapi's firewall blocked this request: it treats code, shell commands and file paths in the prompt as an attack. " +
        "The AI Chat API needs an exception for /chat before Claude Code can work through it (see CAVEAT.md).",
    };
  // Status 400, not 401: Claude Code would treat a 401 as its own login problem.
  if (err.status === 401 || err.status === 403)
    return { status: 400, message: `Openapi token rejected (${err.message}). Run: ${login}` };
  if (code === 454) return { status: 400, message: `prompt is too long for the Openapi model (454: ${err.message}). Run /compact.` };
  if ([457, 458, 459, 460].includes(code))
    return { status: 400, message: `Openapi credit: ${err.message} (${code}). Top up the wallet or raise --max-credit.` };
  if (code === 610 || code === 611) return { status: 400, message: `Openapi wallet: ${err.message} (${code}).` };
  if (code === 451 || code === 450) return { status: 400, message: `Openapi model: ${err.message} (${code}).` };
  if (err.code === "aborted") return { status: 499, message: err.message };
  if (err.code === "timeout" || err.code === "network" || err.status >= 500 || err.code === 461 || code === 461)
    return { status: 529, message: `Openapi Chat API unavailable: ${err.message}` };
  return { status: err.status && err.status < 500 ? 400 : 500, message: `Openapi: ${err.message}${err.code ? ` (${err.code})` : ""}` };
}

function anthropicError(status, message) {
  return { type: "error", error: { type: LOG_ERROR_TYPES[status] || "api_error", message } };
}

function msgId() {
  return "msg_" + randomBytes(12).toString("hex");
}

async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  let buf = Buffer.concat(chunks);
  const encoding = String(req.headers["content-encoding"] || "").toLowerCase();
  if (encoding === "gzip") buf = gunzipSync(buf);
  else if (encoding === "deflate") buf = inflateSync(buf);
  else if (encoding === "br") buf = brotliDecompressSync(buf);
  else if (encoding && encoding !== "identity") throw new BadRequest(`unsupported content-encoding ${encoding}`);
  return buf.toString("utf8");
}

class BadRequest extends Error {}

async function readJsonBody(req) {
  const text = await readBody(req);
  try {
    return JSON.parse(text || "{}");
  } catch {
    throw new BadRequest("request body is not JSON");
  }
}

function sendJson(res, status, obj) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(obj));
}

export function createBridge({ token, env = "production", model, smallModel, maxCredit, localToken, freeCalls = null, debug = false, log = () => {} }) {
  const chat = new ChatClient({ token, env });
  const usage = {
    env,
    model: model || null,
    requests: 0,
    failedRequests: 0,
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
    cost: 0,
    lastCost: 0,
    toolCalls: 0,
    toolParseFailures: 0,
    lastError: null,
    startedAt: new Date().toISOString(),
    // Included calls (AI Chat subscription), counted down locally from the
    // number known at sign-in: a call that costs nothing is an included one.
    freeCalls: freeCalls ? { available: freeCalls.available, total: freeCalls.total, used: 0 } : null,
    paidRequests: 0,
    largestInput: 0,
    history: [], // last 50: { at, model, inputTokens, cachedInputTokens, outputTokens, cost, included }
  };
  const debugDir = join(stateDir(), "debug");
  if (debug) mkdirSync(debugDir, { recursive: true });

  function authorized(req) {
    if (!localToken) return true;
    const h = req.headers;
    const bearer = (h.authorization || "").replace(/^Bearer\s+/i, "");
    return bearer === localToken || h["x-api-key"] === localToken;
  }

  function pickModel(requested, chosen) {
    // Claude Code's small, fast requests (titles, summaries) name a haiku model.
    if (smallModel && /haiku/i.test(requested || "")) return mapModel(smallModel);
    // The mod sends the model picked in its menu as x-openapi-model.
    if (chosen) return mapModel(chosen, model);
    return mapModel(requested, model);
  }

  async function handleMessages(req, res, body) {
    const started = Date.now();
    const tools = Array.isArray(body.tools) ? body.tools : [];
    const chosen = req.headers["x-openapi-model"];
    const openapiModel = pickModel(body.model, typeof chosen === "string" ? chosen : undefined);
    const message = buildMessage(body);
    const chatBody = { model: openapiModel, message, answerFormat: "markdown" };
    if (maxCredit) chatBody.maxCredit = maxCredit;
    const id = msgId();
    const stream = body.stream === true;
    const abort = new AbortController();
    res.on("close", () => { if (!res.writableFinished) abort.abort(new Error("client closed")); });

    let sse = false;
    const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify({ type: event, ...data })}\n\n`);
    const startStream = () => {
      if (sse) return;
      sse = true;
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
      send("message_start", {
        message: {
          id, type: "message", role: "assistant", model: body.model || openapiModel, content: [],
          stop_reason: null, stop_sequence: null,
          usage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
        },
      });
      send("ping", {});
    };

    // Streamed text: forward pieces until a tool call starts.
    let raw = "";
    let emitted = 0;
    let textOpen = false;
    let stopped = false;
    const emitText = (text) => {
      if (!text) return;
      if (!textOpen) {
        send("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
        textOpen = true;
      }
      send("content_block_delta", { index: 0, delta: { type: "text_delta", text } });
    };
    const onDelta = (piece) => {
      raw += piece;
      if (!stream || stopped) return;
      startStream();
      const cut = firstMarker(raw);
      if (cut !== -1) {
        stopped = true;
        emitText(raw.slice(emitted, cut).trimEnd());
        emitted = cut;
        return;
      }
      // Hold back a possible marker start and trailing whitespace, which
      // may turn out to precede a tool call.
      const safe = raw.slice(0, raw.length - heldBackLength(raw)).trimEnd().length;
      if (safe > emitted) {
        emitText(raw.slice(emitted, safe));
        emitted = safe;
      }
    };

    let done;
    try {
      done = await chat.chatStream(chatBody, { onDelta, signal: abort.signal });
    } catch (err) {
      usage.requests++;
      usage.failedRequests++;
      const mapped = mapError(err instanceof OpenapiError ? err : new OpenapiError(err.message), env);
      usage.lastError = mapped.message;
      log(`error model=${openapiModel} ${mapped.status} ${mapped.message}`);
      if (mapped.status === 499) return res.destroy();
      if (sse) {
        send("error", anthropicError(mapped.status, mapped.message));
        return res.end();
      }
      return sendJson(res, mapped.status, anthropicError(mapped.status, mapped.message));
    }
    if (done.session) chat.deleteSession(done.session);

    const answer = typeof done.answer === "string" && done.answer.length >= raw.length ? done.answer : raw;
    const parsed = parseAnswer(answer, tools);
    const u = done.usage || {};
    const cached = u.cachedInputTokens || 0;
    const usageOut = {
      input_tokens: Math.max(0, (u.inputTokens || 0) - cached),
      cache_read_input_tokens: cached,
      cache_creation_input_tokens: 0,
      output_tokens: u.outputTokens || 0,
    };
    const stopReason = parsed.calls.length ? "tool_use" : done.truncated ? "max_tokens" : "end_turn";

    usage.requests++;
    usage.model = openapiModel;
    usage.inputTokens += u.inputTokens || 0;
    usage.cachedInputTokens += cached;
    usage.outputTokens += u.outputTokens || 0;
    usage.lastCost = done.cost?.total || 0;
    usage.cost = Math.round((usage.cost + usage.lastCost) * 1e6) / 1e6;
    const included = (done.cost?.total ?? 0) === 0 && done.cost != null;
    if (included && usage.freeCalls) {
      usage.freeCalls.used++;
      usage.freeCalls.available = Math.max(0, usage.freeCalls.available - 1);
    } else if (!included) usage.paidRequests++;
    usage.largestInput = Math.max(usage.largestInput, u.inputTokens || 0);
    usage.history.push({
      at: new Date().toISOString(), model: openapiModel, inputTokens: u.inputTokens || 0,
      cachedInputTokens: cached, outputTokens: u.outputTokens || 0, cost: done.cost?.total ?? 0, included,
    });
    if (usage.history.length > 50) usage.history.shift();
    usage.toolCalls += parsed.calls.length;
    usage.toolParseFailures += parsed.failures;
    usage.lastError = null;

    let text = parsed.text;
    if (!parsed.calls.length && parsed.failures) {
      text += (text ? "\n\n" : "") + "[openapi-mod: the model wrote a tool call the bridge could not read. Ask it to try again.]";
    }

    log(
      `ok model=${openapiModel} in=${u.inputTokens || 0} cached=${cached} out=${u.outputTokens || 0} ` +
        `cost=${usage.lastCost} tools=${parsed.calls.map((c) => c.name).join(",") || "-"} ` +
        `fail=${parsed.failures} stop=${stopReason} ${Date.now() - started}ms`,
    );
    if (debug) {
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      writeFileSync(join(debugDir, `${stamp}-${id}.json`), JSON.stringify({ model: openapiModel, message, answer, parsed, done: { ...done, answer: undefined } }, null, 2));
    }

    const toolBlocks = parsed.calls.map((c) => ({ type: "tool_use", id: c.id, name: c.name, input: c.input }));

    if (!stream) {
      const content = [];
      if (text) content.push({ type: "text", text });
      content.push(...toolBlocks);
      return sendJson(res, 200, {
        id, type: "message", role: "assistant", model: body.model || openapiModel, content,
        stop_reason: stopReason, stop_sequence: null, usage: usageOut,
      });
    }

    startStream();
    // Whatever was held back (or the whole text, if no delta came) goes now.
    if (emitted < parsed.text.length) emitText(parsed.text.slice(emitted));
    if (text.length > parsed.text.length) emitText(text.slice(parsed.text.length));
    let index = 0;
    if (textOpen) {
      send("content_block_stop", { index: 0 });
      index = 1;
    }
    for (const b of toolBlocks) {
      send("content_block_start", { index, content_block: { type: "tool_use", id: b.id, name: b.name, input: {} } });
      send("content_block_delta", { index, delta: { type: "input_json_delta", partial_json: JSON.stringify(b.input) } });
      send("content_block_stop", { index });
      index++;
    }
    send("message_delta", { delta: { stop_reason: stopReason, stop_sequence: null }, usage: usageOut });
    send("message_stop", {});
    res.end();
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    const path = url.pathname.replace(/\/+$/, "") || "/";
    try {
      if (req.method === "GET" && (path === "/" || path === "/health")) return sendJson(res, 200, { ok: true, name: "openapi-mod bridge", env });
      if (!authorized(req)) return sendJson(res, 401, anthropicError(401, "openapi-mod bridge: wrong local token"));
      if (req.method === "GET" && path === "/openapi/usage") return sendJson(res, 200, usage);
      if (req.method === "GET" && path === "/v1/models") {
        const data = OPENAPI_MODELS.map((m) => ({ type: "model", id: m, display_name: `${m} (Openapi)`, created_at: "2026-01-01T00:00:00Z" }));
        return sendJson(res, 200, { data, has_more: false, first_id: data[0].id, last_id: data.at(-1).id });
      }
      if (req.method === "POST" && path === "/v1/messages/count_tokens") {
        const body = await readJsonBody(req);
        return sendJson(res, 200, { input_tokens: estimateTokens(body) });
      }
      if (req.method === "POST" && path === "/v1/messages") {
        const body = await readJsonBody(req);
        return await handleMessages(req, res, body);
      }
      return sendJson(res, 404, anthropicError(404, `openapi-mod bridge: ${req.method} ${path} is not supported`));
    } catch (err) {
      if (err instanceof BadRequest) {
        log(`bad request ${err.message}`);
        return sendJson(res, 400, anthropicError(400, `openapi-mod bridge: ${err.message}`));
      }
      log(`internal error ${err.stack || err.message}`);
      if (!res.headersSent) sendJson(res, 500, anthropicError(500, `openapi-mod bridge: ${err.message}`));
      else res.end();
    }
  });

  return { server, usage };
}

/** A logger that appends to the bridge log file. */
export function fileLogger() {
  const dir = stateDir();
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "bridge.log");
  const logFn = (line) => {
    try {
      appendFileSync(file, `${new Date().toISOString()} ${line}\n`);
    } catch {
      // logging must never break a request
    }
  };
  logFn.file = file;
  return logFn;
}
