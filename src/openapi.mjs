// Minimal Openapi clients: OAuth v2 (Basic auth, token management) and the
// AI Chat API (Bearer). Node 18+ only, no dependencies.

import { hosts } from "./config.mjs";

export class OpenapiError extends Error {
  constructor(message, { status = 0, code = null, body = null } = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.body = body;
  }
}

async function readJson(res) {
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    return { success: false, message: text.slice(0, 300) };
  }
}

function fail(res, body) {
  return new OpenapiError(body?.message || `HTTP ${res.status}`, { status: res.status, code: body?.error ?? null, body });
}

// ---------------------------------------------------------------- OAuth v2

export class OAuthClient {
  constructor({ email, apiKey, env = "production" }) {
    this.base = hosts(env).oauth;
    this.auth = "Basic " + Buffer.from(`${email}:${apiKey}`).toString("base64");
  }

  async #call(method, path, body) {
    const res = await fetch(this.base + path, {
      method,
      headers: { Authorization: this.auth, "Content-Type": "application/json", Accept: "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    const json = await readJson(res);
    if (!res.ok || json.success === false) throw fail(res, json);
    return json.data;
  }

  wallet() {
    return this.#call("GET", "/wallet");
  }

  async scopes() {
    const data = await this.#call("GET", "/scopes?limit=5000");
    return (data || []).map((s) => (typeof s === "string" ? s : s.scope)).filter(Boolean);
  }

  async subscriptions() {
    return (await this.#call("GET", "/subscriptions")) || [];
  }

  createToken({ name, scopes, ttl, walletAmount }) {
    const body = { name, scopes, ttl };
    if (walletAmount) body.limits = { walletAmount };
    return this.#call("POST", "/tokens", body);
  }

  deleteToken(token) {
    return this.#call("DELETE", `/tokens/${encodeURIComponent(token)}`);
  }
}

// ---------------------------------------------------------------- Chat API

export class ChatClient {
  constructor({ token, env = "production", timeoutMs = 130_000 }) {
    this.base = hosts(env).ai;
    this.token = token;
    this.timeoutMs = timeoutMs;
  }

  #headers(accept) {
    return { Authorization: `Bearer ${this.token}`, "Content-Type": "application/json", Accept: accept };
  }

  /**
   * POST /chat with streaming. Calls onDelta(text) for each piece and
   * resolves to the `done` payload (ChatResponse). Throws OpenapiError.
   */
  async chatStream(body, { onDelta, signal, session } = {}) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(new Error("timeout")), this.timeoutMs);
    const onAbort = () => ctrl.abort(signal.reason);
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      const res = await fetch(this.base + "/chat" + (session ? `/${encodeURIComponent(session)}` : ""), {
        method: "POST",
        headers: this.#headers("text/event-stream"),
        body: JSON.stringify({ ...body, stream: true }),
        signal: ctrl.signal,
      });
      const type = res.headers.get("content-type") || "";
      if (!res.ok || !type.includes("text/event-stream")) {
        const json = await readJson(res);
        if (res.ok && json.success !== false && json.data) return json.data; // server ignored stream
        throw fail(res, json);
      }
      return await readEvents(res.body, onDelta);
    } catch (err) {
      if (err instanceof OpenapiError) throw err;
      if (ctrl.signal.aborted && signal?.aborted) throw new OpenapiError("request aborted by client", { code: "aborted" });
      if (ctrl.signal.aborted) throw new OpenapiError("Openapi Chat API did not answer in time", { code: "timeout" });
      throw new OpenapiError(`cannot reach Openapi Chat API: ${err.message}`, { code: "network" });
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    }
  }

  /** DELETE /chat/{session}: best effort, never throws. */
  async deleteSession(session) {
    try {
      await fetch(`${this.base}/chat/${encodeURIComponent(session)}`, { method: "DELETE", headers: this.#headers("application/json") });
    } catch {
      // sessions expire by themselves after one hour
    }
  }
}

async function readEvents(stream, onDelta) {
  const decoder = new TextDecoder();
  let buf = "";
  let done = null;
  for await (const chunk of stream) {
    buf += decoder.decode(chunk, { stream: true });
    let sep;
    while ((sep = buf.search(/\r?\n\r?\n/)) !== -1) {
      const raw = buf.slice(0, sep);
      buf = buf.slice(sep).replace(/^\r?\n\r?\n/, "");
      let event = "message";
      const data = [];
      for (const line of raw.split(/\r?\n/)) {
        if (line.startsWith("event:")) event = line.slice(6).trim().toLowerCase();
        else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
      }
      if (!data.length) continue;
      let payload;
      try {
        payload = JSON.parse(data.join("\n"));
      } catch {
        continue;
      }
      if (event === "delta") onDelta?.(payload.text ?? "");
      else if (event === "done") done = payload;
      else if (event === "error") {
        const code = payload.error ?? payload.ERROR ?? null;
        throw new OpenapiError(payload.message || `stream error ${code}`, { status: 502, code, body: payload });
      }
    }
  }
  if (!done) throw new OpenapiError("the Chat API stream ended without a result", { status: 502, code: "incomplete" });
  return done;
}
