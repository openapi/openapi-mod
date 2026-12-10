// End-to-end test of the bridge against a fake Chat API, so no credit is spent.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";

let fake, bridge, base, lastBody, nextAnswer, lastUrl;

before(async () => {
  fake = createServer(async (req, res) => {
    let raw = "";
    for await (const c of req) raw += c;
    if (req.method === "DELETE") return res.end("{}");
    lastBody = JSON.parse(raw);
    lastUrl = req.url;
    res.writeHead(200, { "content-type": "text/event-stream" });
    const answer = nextAnswer;
    for (let i = 0; i < answer.length; i += 7) res.write(`event: delta\ndata: ${JSON.stringify({ text: answer.slice(i, i + 7) })}\n\n`);
    res.end(`event: done\ndata: ${JSON.stringify({ session: "s1", model: lastBody.model, answer, truncated: false, usage: { inputTokens: 100, cachedInputTokens: 40, outputTokens: 20 }, cost: { total: 0.01 } })}\n\n`);
  });
  await new Promise((r) => fake.listen(0, "127.0.0.1", r));

  // Point the Chat client at the fake server.
  const { ChatClient } = await import("../src/openapi.mjs");
  const port = fake.address().port;
  Object.defineProperty(ChatClient.prototype, "base", { get: () => `http://127.0.0.1:${port}`, set() {}, configurable: true });

  const { createBridge } = await import("../src/bridge.mjs");
  bridge = createBridge({ token: "t", env: "sandbox", model: "claude-sonnet-5-5", smallModel: "claude-haiku-5-5", maxCredit: 1, localToken: "local" });
  await new Promise((r) => bridge.server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${bridge.server.address().port}`;
});

after(() => {
  bridge.server.close();
  fake.close();
});

const tools = [{ name: "Bash", description: "run", input_schema: { type: "object", properties: { command: { type: "string" } } } }];
const post = (body, token = "local") =>
  fetch(`${base}/v1/messages`, { method: "POST", headers: { "content-type": "application/json", "x-api-key": token }, body: JSON.stringify(body) });

function events(text) {
  return text.split("\n\n").filter(Boolean).map((chunk) => JSON.parse(chunk.split("\n").find((l) => l.startsWith("data: ")).slice(6)));
}

test("rejects a wrong local token", async () => {
  const res = await post({ messages: [] }, "nope");
  assert.equal(res.status, 401);
});

test("non-streaming answer with a tool call", async () => {
  nextAnswer = 'Checking.\n<tool_call>\n{"name":"Bash","input":{"command":"ls"}}\n</tool_call>';
  const res = await post({ model: "claude-sonnet-5-5", tools, messages: [{ role: "user", content: "ls" }] });
  const json = await res.json();
  assert.equal(json.stop_reason, "tool_use");
  assert.deepEqual(json.content[0], { type: "text", text: "Checking." });
  assert.equal(json.content[1].type, "tool_use");
  assert.deepEqual(json.content[1].input, { command: "ls" });
  assert.deepEqual(json.usage, { input_tokens: 60, cache_read_input_tokens: 40, cache_creation_input_tokens: 0, output_tokens: 20 });
  assert.equal(lastBody.maxCredit, 1);
  assert.match(lastBody.message, /<tool_call>/);
});

test("streaming answer: text deltas never leak the tool markup", async () => {
  nextAnswer = 'I will run it now.\n\n<tool_call>\n{"name":"Bash","input":{"command":"pwd"}}\n</tool_call>\n';
  const res = await post({ model: "claude-haiku-5-5", stream: true, tools, messages: [{ role: "user", content: "pwd" }] });
  const evs = events(await res.text());
  const text = evs.filter((e) => e.type === "content_block_delta" && e.delta.type === "text_delta").map((e) => e.delta.text).join("");
  assert.equal(text, "I will run it now.");
  const toolStart = evs.find((e) => e.type === "content_block_start" && e.content_block.type === "tool_use");
  assert.equal(toolStart.content_block.name, "Bash");
  const json = evs.find((e) => e.delta?.type === "input_json_delta").delta.partial_json;
  assert.deepEqual(JSON.parse(json), { command: "pwd" });
  assert.equal(evs.find((e) => e.type === "message_delta").delta.stop_reason, "tool_use");
  assert.equal(evs.at(-1).type, "message_stop");
  assert.equal(lastBody.model, "claude-haiku-5-5");
});

test("streaming plain text ends the turn", async () => {
  nextAnswer = "Just text, with a < sign and <b>html</b>.";
  const res = await post({ stream: true, messages: [{ role: "user", content: "hi" }] });
  const evs = events(await res.text());
  const text = evs.filter((e) => e.delta?.type === "text_delta").map((e) => e.delta.text).join("");
  assert.equal(text, nextAnswer);
  assert.equal(evs.find((e) => e.type === "message_delta").delta.stop_reason, "end_turn");
});

test("usage endpoint sums the requests", async () => {
  const res = await fetch(`${base}/openapi/usage`, { headers: { authorization: "Bearer local" } });
  const u = await res.json();
  assert.equal(u.requests, 3);
  assert.equal(u.toolCalls, 2);
  assert.equal(u.cost, 0.03);
});

test("included calls count down before euros", async () => {
  const { createBridge } = await import("../src/bridge.mjs");
  const b = createBridge({ token: "t", env: "sandbox", localToken: "l2", freeCalls: { available: 3, total: 10 } });
  await new Promise((r) => b.server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${b.server.address().port}`;
  nextAnswer = "ok";
  // The fake Chat API charges 0.01 per call: a paid one.
  await fetch(`${url}/v1/messages`, { method: "POST", headers: { "x-api-key": "l2" }, body: JSON.stringify({ messages: [{ role: "user", content: "hi" }] }) });
  const u = await (await fetch(`${url}/openapi/usage`, { headers: { "x-api-key": "l2" } })).json();
  assert.deepEqual(u.freeCalls, { available: 3, total: 10, used: 0 });
  assert.equal(u.paidRequests, 1);
  assert.equal(u.history.length, 1);
  assert.equal(u.history[0].included, false);
  b.server.close();
});

test("a growing conversation reuses the Openapi session and sends only the new turns", async () => {
  const post = (messages) =>
    fetch(`${base}/v1/messages`, { method: "POST", headers: { "x-api-key": "local" }, body: JSON.stringify({ system: "SYS", messages }) }).then((r) => r.json());
  const first = [{ role: "user", content: "first question here" }];
  nextAnswer = "first answer";
  await post(first);
  assert.equal(lastUrl, "/chat");
  assert.match(lastBody.message, /SYS/);
  nextAnswer = "second answer";
  await post([...first, { role: "assistant", content: "first answer" }, { role: "user", content: "follow up" }]);
  assert.equal(lastUrl, "/chat/s1");
  assert.doesNotMatch(lastBody.message, /SYS|first question/);
  assert.match(lastBody.message, /follow up/);
  // An edited history starts over.
  await post([{ role: "user", content: "first question here" }, { role: "assistant", content: "changed" }, { role: "user", content: "x" }]);
  assert.equal(lastUrl, "/chat");
});
