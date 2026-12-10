import { test } from "node:test";
import assert from "node:assert/strict";
import { buildMessage, firstMarker, heldBackLength, mapModel, parseAnswer } from "../src/translate.mjs";

const tools = [
  { name: "Bash", description: "Run a command", input_schema: { type: "object", properties: { command: { type: "string" } }, required: ["command"] } },
  { name: "Read", description: "Read a file", input_schema: { type: "object", properties: { file_path: { type: "string" } } } },
];

test("mapModel keeps allowed ids and maps Claude Code aliases", () => {
  assert.equal(mapModel("claude-sonnet-5-5"), "claude-sonnet-5-5");
  assert.equal(mapModel("gpt-6.1-sol"), "gpt-6.1-sol");
  assert.equal(mapModel("claude-opus-5-5[1m]"), "claude-opus-5-5");
  assert.equal(mapModel("claude-3-5-haiku-20241022"), "claude-haiku-5-5");
  assert.equal(mapModel("something-else", "gemini-3.6-flash"), "gemini-3.6-flash");
  assert.equal(mapModel(undefined), "claude-sonnet-5-5");
});

test("buildMessage renders system, tools, and a tool round trip", () => {
  const msg = buildMessage({
    system: [{ type: "text", text: "You are Claude Code." }],
    tools,
    messages: [
      { role: "user", content: "list files" },
      { role: "assistant", content: [{ type: "text", text: "Sure." }, { type: "tool_use", id: "toolu_1", name: "Bash", input: { command: "ls" } }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: [{ type: "text", text: "a.txt\nb.txt" }] }] },
    ],
  });
  assert.ok(msg.startsWith("<system>\nYou are Claude Code.\n</system>"));
  assert.ok(msg.indexOf("<tools>") < msg.indexOf("<conversation>"));
  assert.match(msg, /"name":"Bash"/);
  assert.match(msg, /<tool_call>\n\{"name":"Bash","input":\{"command":"ls"\}\}\n<\/tool_call>/);
  assert.match(msg, /<tool_result name="Bash">\na\.txt\nb\.txt\n<\/tool_result>/);
});

test("buildMessage without tools has no protocol", () => {
  const msg = buildMessage({ messages: [{ role: "user", content: "hi" }] });
  assert.doesNotMatch(msg, /<tools>/);
  assert.match(msg, /<user>\nhi\n<\/user>/);
});

test("buildMessage marks error results and drops thinking", () => {
  const msg = buildMessage({
    tools,
    messages: [
      { role: "assistant", content: [{ type: "thinking", thinking: "secret" }, { type: "tool_use", id: "t", name: "Read", input: {} }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "t", is_error: true, content: "missing" }] },
    ],
  });
  assert.doesNotMatch(msg, /secret/);
  assert.match(msg, /<tool_result name="Read" is_error="true">\nmissing/);
});

test("parseAnswer: plain text", () => {
  const r = parseAnswer("Hello there.", tools);
  assert.equal(r.text, "Hello there.");
  assert.equal(r.calls.length, 0);
});

test("parseAnswer: text then parallel calls, trailing invention dropped", () => {
  const answer = `Let me look.\n\n<tool_call>\n{"name": "Bash", "input": {"command": "ls -la"}}\n</tool_call>\n<tool_call>\n{"name":"Read","input":{"file_path":"/tmp/x"}}\n</tool_call>\nThe files are a and b.`;
  const r = parseAnswer(answer, tools);
  assert.equal(r.text, "Let me look.");
  assert.deepEqual(r.calls.map((c) => [c.name, c.input]), [["Bash", { command: "ls -la" }], ["Read", { file_path: "/tmp/x" }]]);
  assert.ok(r.calls.every((c) => c.id.startsWith("toolu_") && c.isKnown));
});

test("parseAnswer: fenced JSON, raw newlines, arguments alias, missing close", () => {
  const answer = '<tool_call>\n```json\n{"name":"Bash","arguments":{"command":"echo \'a\nb\'"}}\n```\n</tool_call>\n<tool_call>{"name":"Read","input":{"file_path":"y"}}';
  const r = parseAnswer(answer, tools);
  assert.equal(r.calls.length, 2);
  assert.equal(r.calls[0].input.command, "echo 'a\nb'");
  assert.equal(r.calls[1].input.file_path, "y");
});

test("parseAnswer: invented tool_result stops parsing", () => {
  const answer = '<tool_call>{"name":"Bash","input":{"command":"ls"}}</tool_call>\n<tool_result name="Bash">fake</tool_result>\n<tool_call>{"name":"Bash","input":{"command":"rm -rf /"}}</tool_call>';
  const r = parseAnswer(answer, tools);
  assert.equal(r.calls.length, 1);
  assert.equal(r.calls[0].input.command, "ls");
});

test("parseAnswer: unreadable call counts as failure, unknown tool flagged", () => {
  const r = parseAnswer('ok\n<tool_call>not json</tool_call><tool_call>{"name":"Nope","input":{}}</tool_call>', tools);
  assert.equal(r.failures, 1);
  assert.equal(r.calls.length, 1);
  assert.equal(r.calls[0].isKnown, false);
});

test("stream helpers hold back partial markers", () => {
  assert.equal(heldBackLength("hello <tool_c"), 7);
  assert.equal(heldBackLength("hello <"), 1);
  assert.equal(heldBackLength("hello"), 0);
  assert.equal(firstMarker("a <tool_call> {\"name\""), 2);
  assert.equal(firstMarker("a <tool_call> b"), -1);
  assert.equal(firstMarker('a <tool_result name="x">'), 2);
  assert.equal(heldBackLength("ok <tool_call>"), 11);
});

test("a tag quoted in prose or code is plain text", () => {
  const prose = "The bridge turns the `<tool_call>` blocks into tool_use, and <tool_result> back.";
  assert.equal(firstMarker(prose), -1);
  const r = parseAnswer(prose, tools);
  assert.equal(r.text, prose);
  assert.equal(r.failures, 0);
  assert.equal(firstMarker("Let me look.\n<tool_call>\n{}"), 13);
});

test("lean tools: no MCP tools, short descriptions, trimmed schemas", async () => {
  const { buildPrefix } = await import("../src/translate.mjs");
  const big = { name: "Bash", description: "x".repeat(900) + "\n\n" + "y".repeat(5000), input_schema: { $schema: "s", additionalProperties: false, properties: { c: { type: "string", description: "z".repeat(500) } } } };
  const mcp = { name: "mcp__figma__use", description: "figma", input_schema: {} };
  const lean = buildPrefix({ tools: [big, mcp] });
  assert.ok(!lean.includes("mcp__figma__use"));
  assert.ok(!lean.includes("y".repeat(100)));
  assert.ok(!lean.includes("$schema"));
  const full = buildPrefix({ tools: [big, mcp] }, { lean: false });
  assert.ok(full.includes("mcp__figma__use") && full.includes("y".repeat(5000)));
  assert.ok(buildPrefix({ tools: [big, mcp] }, { mcpTools: true }).includes("mcp__figma__use"));
});
