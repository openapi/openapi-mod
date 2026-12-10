// Browser sign-in, end to end and offline: the mock console plays
// console.openapi.com (fake tokens: no Openapi keys in its environment), a
// scripted "browser" clicks Allow or Deny, and the CLI saves the token.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PORT = 18765 + Math.floor(Math.random() * 1000);
const CLEAN = { ...process.env };
for (const k of Object.keys(CLEAN)) if (k.startsWith("OPENAPI_")) delete CLEAN[k];

let mock;
before(async () => {
  mock = spawn("node", [join(ROOT, "dev/mock-console.mjs"), "--port", String(PORT)], { env: CLEAN });
  await new Promise((r) => mock.stdout.once("data", r));
});
after(() => mock.kill());

function startLogin(configDir) {
  const child = spawn("node", [join(ROOT, "cli/openapi-claude.mjs"), "login", "--sandbox", "--json", "--no-browser"], {
    env: {
      ...CLEAN,
      OPENAPI_MOD_SANDBOX: "1",
      OPENAPI_MOD_CONFIG_DIR: configDir,
      OPENAPI_MOD_AUTHORIZE_URL: `http://127.0.0.1:${PORT}/oauth/authorize`,
      OPENAPI_MOD_TOKEN_URL: `http://127.0.0.1:${PORT}/oauth/token`,
    },
  });
  const events = [];
  const waiters = [];
  createInterface({ input: child.stdout }).on("line", (line) => {
    const ev = JSON.parse(line);
    events.push(ev);
    waiters.splice(0).forEach((w) => w());
  });
  const next = (name) =>
    new Promise((resolve) => {
      const check = () => {
        const ev = events.find((e) => e.event === name);
        if (ev) resolve(ev);
        else waiters.push(check);
      };
      check();
    });
  const exit = new Promise((r) => child.on("exit", r));
  return { next, exit };
}

/** What the person does in the browser: open the link, press a button. */
async function browser(url, decision) {
  const page = await fetch(url);
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /wants to use your Openapi/);
  assert.match(html, /Local test page/);
  const form = new URLSearchParams();
  for (const [, k, v] of html.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)) form.set(k, v.replace(/&#(\d+);/g, (_, c) => String.fromCharCode(c)));
  form.set("decision", decision);
  const decide = await fetch(`http://127.0.0.1:${PORT}/oauth/decide`, { method: "POST", body: form, redirect: "manual" });
  assert.equal(decide.status, 302);
  const callback = await fetch(decide.headers.get("location"));
  return callback.text();
}

test("Allow: the token arrives by itself and is saved privately", async () => {
  const dir = mkdtempSync(join(tmpdir(), "openapi-mod-"));
  const run = startLogin(dir);
  const { url } = await run.next("url");
  const consent = new URL(url);
  assert.equal(consent.searchParams.get("code_challenge_method"), "S256");
  assert.match(consent.searchParams.get("redirect_uri"), /^http:\/\/127\.0\.0\.1:\d+\/callback$/);
  assert.equal(consent.searchParams.get("scope"), "POST:test.ai.openapi.com/chat DELETE:test.ai.openapi.com/chat");

  const page = await browser(url, "allow");
  assert.match(page, /signed in to Openapi/);
  assert.match(page, /test account \(fake\)/);
  const done = await run.next("done");
  assert.equal(done.env, "sandbox");
  assert.equal(await run.exit, 0);

  const file = join(dir, "credentials.json");
  const saved = JSON.parse(readFileSync(file, "utf8"));
  assert.match(saved.sandbox.token, /^mock-/);
  assert.equal(saved.sandbox.via, "browser (local test console)");
  assert.equal(saved.sandbox.account, "test account (fake)");
  assert.equal(statSync(file).mode & 0o777, 0o600);
});

test("Deny: nothing is saved and the CLI says why", async () => {
  const dir = mkdtempSync(join(tmpdir(), "openapi-mod-"));
  const run = startLogin(dir);
  const { url } = await run.next("url");
  const page = await browser(url, "deny");
  assert.match(page, /Access not granted/);
  const err = await run.next("error");
  assert.match(err.message, /denied/);
  assert.equal(await run.exit, 1);
  assert.throws(() => readFileSync(join(dir, "credentials.json")));
});
