#!/usr/bin/env node
// openapi-claude: run Claude Code on the Openapi AI Chat API.
//
//   openapi-claude login [--ttl DAYS] | login --with-key [--budget EUR]
//   openapi-claude status
//   openapi-claude logout
//   openapi-claude models
//   openapi-claude bridge [--port N] [--sandbox]          bridge only
//   openapi-claude [--model ID] [--max-credit EUR] [-- claude args]
//   (--sandbox, for developing the mod, needs OPENAPI_MOD_SANDBOX=1)

import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { hostname } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";
import { createBridge, fileLogger } from "../src/bridge.mjs";
import { browserLogin, endpoints, isLocalConsole } from "../src/browser-login.mjs";
import { OAuthClient, OpenapiError } from "../src/openapi.mjs";
import { chatScopes, credentialsPath, hosts, mask, removeCredentials, resolveToken, saveCredentials, storedCredentials } from "../src/config.mjs";
import { DEFAULT_MODEL, OPENAPI_MODELS } from "../src/translate.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const tty = process.stdout.isTTY;
const c = (code) => (s) => (tty ? `\x1b[${code}m${s}\x1b[0m` : String(s));
const bold = c(1), dim = c(2), green = c(32), red = c(31), yellow = c(33), cyan = c(36);

const COMMANDS = ["login", "logout", "status", "models", "bridge", "help"];

function parseArgs(argv) {
  const opts = { _: [], passthrough: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") { opts.passthrough = argv.slice(i + 1); break; }
    if (a === "--sandbox") opts.sandbox = true;
    else if (a === "--debug") opts.debug = true;
    else if (a === "--json") opts.json = true;
    else if (a === "--with-key") opts.withKey = true;
    else if (a === "--no-browser") opts.noBrowser = true;
    else if (a === "--help" || a === "-h") opts.help = true;
    else if (["--model", "--small-model", "--max-credit", "--port", "--budget", "--ttl", "--email"].includes(a)) opts[a.slice(2).replace(/-(\w)/g, (_, x) => x.toUpperCase())] = argv[++i];
    else if (opts._.length === 0 && COMMANDS.includes(a)) opts._.push(a);
    else { opts.passthrough = argv.slice(i); break; } // the rest is for claude, verbatim
  }
  return opts;
}

// The sandbox answers with sample text: it is only for developing the mod, and
// stays off unless OPENAPI_MOD_SANDBOX=1. Everything else talks to production.
const sandboxEnabled = () => process.env.OPENAPI_MOD_SANDBOX === "1";
const envName = (opts) => {
  const wants = opts.sandbox || process.env.OPENAPI_MOD_ENV === "sandbox";
  if (wants && !sandboxEnabled()) throw new Error("The sandbox is for developing the mod: set OPENAPI_MOD_SANDBOX=1 to use it.");
  return wants ? "sandbox" : "production";
};

function ask(question, { secret = false, fallback = "" } = {}) {
  return new Promise((done) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (secret) {
      rl._writeToOutput = function (s) {
        if (s.includes(question)) process.stdout.write(s);
        else if (!s.includes("\n")) process.stdout.write("•".repeat(s.length));
      };
    }
    const label = fallback && !secret ? `${question} ${dim(`[${fallback}]`)} ` : `${question} `;
    rl.question(label, (answer) => {
      rl.close();
      if (secret) process.stdout.write("\n");
      done(answer.trim() || fallback);
    });
  });
}

/** The included (subscription) calls for POST /chat, summed. */
function freeCalls(subscriptions) {
  const chat = (subscriptions || []).filter((x) => /^POST:(test\.)?ai\.openapi\.com\/chat$/.test(x.scope));
  if (!chat.length) return null;
  return {
    available: chat.reduce((n, x) => n + (Number(x.availableRequests) || 0), 0),
    total: chat.reduce((n, x) => n + (Number(x.totalRequests) || 0), 0),
  };
}

function money(n) {
  return `€ ${Number(n || 0).toFixed(n && n < 0.1 ? 4 : 2)}`;
}

function explain(err) {
  if (!(err instanceof OpenapiError)) return err.message;
  if (err.status === 401) return "email or API key not accepted (401)";
  return `${err.message}${err.code ? ` (code ${err.code})` : ""}`;
}

// ------------------------------------------------------------------ login

async function login(opts) {
  if (opts.withKey) return loginWithKey(opts);
  const env = envName(opts);
  const emit = (event) => opts.json && process.stdout.write(JSON.stringify(event) + "\n");
  if (!opts.json) {
    console.log(`\n${bold("🔐 Openapi® sign-in for Claude Code")}  ${env === "sandbox" ? yellow("sandbox") : green("production")}\n`);
    console.log(dim("Approve access on console.openapi.com: the token comes back here by itself."));
    console.log(dim(`It only works for the AI Chat API, and is saved in ${credentialsPath()} (readable by you only).\n`));
  }
  try {
    const result = await browserLogin({
      env,
      ttlDays: Number(opts.ttl || 30),
      open: !opts.noBrowser,
      onUrl: (url, opened) => {
        emit({ event: "url", url, opened });
        if (!opts.json) {
          console.log(opened ? "Your browser is opening. If it does not, open this link:" : "Open this link in your browser:");
          console.log(`\n  ${cyan(url)}\n`);
          console.log(dim("Waiting for approval… (Ctrl+C to cancel)"));
        }
      },
    });
    const free = freeCalls(result.subscriptions);
    saveCredentials(env, {
      token: result.token,
      scopes: result.scopes,
      expireAt: result.expireAt,
      account: result.account,
      name: result.tokenName,
      subscriptions: result.subscriptions,
      via: isLocalConsole(env) ? "browser (local test console)" : "browser",
      createdAt: new Date().toISOString(),
    });
    emit({
      event: "done", env, expireAt: result.expireAt, token: mask(result.token), account: result.account,
      tokenName: result.tokenName, isLocalConsole: isLocalConsole(env), freeCalls: free,
    });
    if (!opts.json) {
      console.log(`\n${green("Signed in")}${result.account ? ` as ${bold(result.account)}` : ""}. Token ${mask(result.token)} valid until ${bold(fmtDate(result.expireAt))}.`);
      if (free) console.log(`Included AI Chat calls left: ${bold(free.available)}${free.total ? ` of ${free.total}` : ""}. After that, calls are paid from the wallet.`);
      console.log(`\nStart Claude Code on Openapi with:  ${cyan(`openapi-claude${env === "sandbox" ? " --sandbox" : ""}`)}\n`);
    }
  } catch (err) {
    emit({ event: "error", message: err.message });
    if (opts.json) process.exit(1);
    throw new Error(`sign-in failed: ${err.message}\n  Console endpoint: ${endpoints(env).authorize}\n  Without a browser: openapi-claude login --with-key`);
  }
}

async function loginWithKey(opts) {
  const env = envName(opts);
  const h = hosts(env);
  console.log(`\n${bold("🔐 Openapi® sign-in for Claude Code")}  ${env === "sandbox" ? yellow("sandbox") : green("production")}\n`);
  console.log(dim("Your API key is used once, to create an access token limited to the AI Chat API."));
  console.log(dim(`Only that token is saved, in ${credentialsPath()} (readable by you only).`));
  console.log(dim("Find email and API key at https://console.openapi.com → API keys.\n"));

  const email = opts.email || (await ask("Openapi email:", { fallback: process.env.OPENAPI_USERNAME || process.env.OPENAPI_EMAIL || "" }));
  if (!email) throw new Error("an email is needed");
  const envKey = env === "sandbox" ? process.env.OPENAPI_SANDBOX_KEY : process.env.OPENAPI_KEY;
  const envKeyName = env === "sandbox" ? "OPENAPI_SANDBOX_KEY" : "OPENAPI_KEY";
  let apiKey = "";
  if (envKey) {
    const use = await ask(`Use the API key from ${envKeyName}? [Y/n]`);
    if (!/^n/i.test(use)) apiKey = envKey;
  }
  if (!apiKey) apiKey = await ask(`${env === "sandbox" ? "Sandbox API key" : "API key"}:`, { secret: true });
  if (!apiKey) throw new Error("an API key is needed");

  const oauth = new OAuthClient({ email, apiKey, env });

  process.stdout.write(`\n${dim("1/3")} Checking your account… `);
  let wallet;
  try {
    wallet = await oauth.wallet();
  } catch (err) {
    console.log(red("✗"));
    throw new Error(`sign-in failed: ${explain(err)}`);
  }
  console.log(green("✓"), dim(`wallet ${money(wallet?.credit)}`));

  process.stdout.write(`${dim("2/3")} Checking the AI Chat API is enabled… `);
  const wanted = chatScopes(env);
  try {
    const available = await oauth.scopes();
    const missing = wanted.filter((s) => !available.includes(s));
    if (missing.length === wanted.length) {
      console.log(red("✗"));
      throw new Error(`your account has no access to ${h.aiHost}/chat yet. Enable the AI service at https://console.openapi.com and try again.`);
    }
    console.log(green("✓"));
  } catch (err) {
    if (!(err instanceof OpenapiError)) throw err;
    console.log(yellow("?"), dim(`could not list scopes (${explain(err)}), trying anyway`));
  }

  process.stdout.write(`${dim("3/3")} Creating the access token… `);
  const days = Number(opts.ttl || 30);
  const budget = opts.budget ? Number(opts.budget) : undefined;
  let created;
  try {
    created = await oauth.createToken({
      name: `claude-code@${hostname()}`,
      scopes: wanted,
      ttl: Math.round(days * 86400),
      walletAmount: budget,
    });
  } catch (err) {
    console.log(red("✗"));
    throw new Error(`token creation failed: ${explain(err)}`);
  }
  console.log(green("✓"), dim(mask(created.token)));

  let subscriptions = null;
  try {
    const list = await oauth.subscriptions();
    subscriptions = list
      .filter((x) => x.active !== false && wanted.includes(x.scope))
      .map((x) => ({ scope: x.scope, availableRequests: Number(x.availableRequests), totalRequests: Number(x.totalRequests ?? x.availableRequests), expiresAt: x.expiresAt }));
  } catch {
    // no subscription info
  }
  const free = freeCalls(subscriptions);
  if (free) console.log(dim(`Included AI Chat calls left: ${free.available}`));

  saveCredentials(env, {
    token: created.token,
    email,
    account: email,
    subscriptions,
    name: created.name,
    scopes: created.scopes,
    expireAt: created.expireAt,
    budget: budget ?? null,
    createdAt: new Date().toISOString(),
  });

  console.log(`\n${green("Signed in.")} Token valid until ${bold(fmtDate(created.expireAt))}${budget ? `, spending capped at ${bold(money(budget))}` : ""}.`);
  if (env === "sandbox") console.log(yellow("Sandbox answers are always the same sample text: use it to test the setup, not to work."));
  console.log(`\nStart Claude Code on Openapi with:  ${cyan(`openapi-claude${env === "sandbox" ? " --sandbox" : ""}`)}\n`);
}

function fmtDate(v) {
  if (!v) return "?";
  const d = typeof v === "number" ? new Date(v * (v < 1e12 ? 1000 : 1)) : new Date(v);
  return isNaN(d) ? String(v) : d.toLocaleString();
}

// ------------------------------------------------------------- status etc.

async function status(opts) {
  for (const env of opts.sandbox ? [envName(opts)] : sandboxEnabled() ? ["production", "sandbox"] : ["production"]) {
    const t = resolveToken(env);
    const label = env === "sandbox" ? yellow("sandbox   ") : green("production");
    if (!t) {
      console.log(`${label}  ${dim("not signed in")}  → openapi-claude login${env === "sandbox" ? " --sandbox" : ""}`);
      continue;
    }
    const e = t.entry;
    const extra = e ? `expires ${fmtDate(e.expireAt)}${e.budget ? `, budget ${money(e.budget)}` : ""}` : `from $${t.source}`;
    console.log(`${label}  ${mask(t.token)}  ${dim(extra)}`);
  }
}

async function logout(opts) {
  const env = envName(opts);
  const stored = storedCredentials(env);
  if (!stored) return console.log(dim(`No saved token for ${env}.`));
  const key = env === "sandbox" ? process.env.OPENAPI_SANDBOX_KEY : process.env.OPENAPI_KEY;
  const email = stored.email || process.env.OPENAPI_USERNAME || process.env.OPENAPI_EMAIL;
  if (key && email) {
    try {
      await new OAuthClient({ email, apiKey: key, env }).deleteToken(stored.token);
      console.log(green("Token revoked on Openapi."));
    } catch (err) {
      console.log(yellow(`Could not revoke the token remotely (${explain(err)}). Revoke it from https://console.openapi.com.`));
    }
  } else {
    console.log(dim("No API key in the environment: the token stays valid until it expires. Revoke it from https://console.openapi.com if needed."));
  }
  removeCredentials(env);
  console.log(`Signed out of ${env}.`);
}

function models() {
  console.log(bold("Models available through the Openapi® AI Chat API:\n"));
  for (const m of OPENAPI_MODELS) console.log(`  ${m}${m === DEFAULT_MODEL ? dim("  (default)") : ""}`);
  console.log(dim("\nPick one with: openapi-claude --model <id>"));
}

// ----------------------------------------------------------------- bridge

function requireToken(env) {
  const t = resolveToken(env);
  if (!t) {
    console.error(`${red("Not signed in to Openapi")} (${env}). Run: ${cyan(`openapi-claude login${env === "sandbox" ? " --sandbox" : ""}`)}`);
    process.exit(1);
  }
  return t;
}

function startBridge(opts, { port = 0, localToken }) {
  const env = envName(opts);
  const t = requireToken(env);
  const log = fileLogger();
  const maxCredit = opts.maxCredit ? Number(opts.maxCredit) : Number(process.env.OPENAPI_MAX_CREDIT || 2);
  const model = opts.model || process.env.OPENAPI_MODEL || DEFAULT_MODEL;
  const smallModel = opts.smallModel || process.env.OPENAPI_SMALL_MODEL || "claude-haiku-5-5";
  const free = freeCalls(t.entry?.subscriptions);
  const { server } = createBridge({
    token: t.token, env, model, smallModel, maxCredit, localToken, freeCalls: free,
    debug: opts.debug || process.env.OPENAPI_MOD_DEBUG === "1", log,
  });
  return new Promise((done, fail) => {
    server.once("error", fail);
    server.listen(port, "127.0.0.1", () => {
      const url = `http://127.0.0.1:${server.address().port}`;
      log(`bridge listening on ${url} env=${env} model=${model} token=${t.source}`);
      done({ server, url, env, model, smallModel, maxCredit, logFile: log.file });
    });
  });
}

async function bridgeOnly(opts) {
  const localToken = process.env.OPENAPI_MOD_BRIDGE_TOKEN || randomBytes(16).toString("hex");
  const b = await startBridge(opts, { port: Number(opts.port ?? 8787), localToken });
  // On stop, close the server so the bridge deletes its Openapi chat sessions.
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    process.on(sig, () => {
      b.server.close();
      b.server.closeAllConnections?.();
      setTimeout(() => process.exit(0), 1500).unref();
    });
  }
  if (opts.json) {
    // Machine-readable start line, read by the Claude Code mod.
    process.stdout.write(JSON.stringify({ url: b.url, env: b.env, model: b.model }) + "\n");
    return;
  }
  console.log(`${green("openapi-mod bridge")} on ${b.url} (${b.env}, ${b.model})`);
  console.log(dim(`log: ${b.logFile}\n`));
  console.log("Point Claude Code at it:");
  console.log(cyan(`  ANTHROPIC_BASE_URL=${b.url} ANTHROPIC_AUTH_TOKEN=${localToken} ANTHROPIC_MODEL=${b.model} claude`));
}

async function run(opts) {
  const localToken = randomBytes(16).toString("hex");
  const b = await startBridge(opts, { localToken });
  const env = { ...process.env };
  delete env.ANTHROPIC_API_KEY;
  Object.assign(env, {
    ANTHROPIC_BASE_URL: b.url,
    ANTHROPIC_AUTH_TOKEN: localToken,
    ANTHROPIC_MODEL: b.model,
    ANTHROPIC_DEFAULT_OPUS_MODEL: "claude-opus-5-5",
    ANTHROPIC_DEFAULT_SONNET_MODEL: "claude-sonnet-5-5",
    ANTHROPIC_DEFAULT_HAIKU_MODEL: b.smallModel,
    ANTHROPIC_SMALL_FAST_MODEL: b.smallModel,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    OPENAPI_MOD_BRIDGE_URL: b.url,
    OPENAPI_MOD_BRIDGE_TOKEN: localToken,
    OPENAPI_MOD_ENV: b.env,
  });
  const claude = process.env.OPENAPI_MOD_CLAUDE_BIN || "claude";
  const args = ["--plugin-dir", ROOT, ...opts.passthrough];
  const child = spawn(claude, args, { stdio: "inherit", env });
  child.on("error", (err) => {
    console.error(red(`Cannot start ${claude}: ${err.message}. Install Claude Code: https://claude.com/claude-code`));
    process.exit(1);
  });
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => {}); // claude handles them
  child.on("exit", (code, signal) => {
    b.server.close();
    process.exit(signal ? 1 : code ?? 0);
  });
}

function help() {
  console.log(`${bold("openapi-claude")} — Claude Code on the Openapi® AI Chat API

  openapi-claude login [--ttl DAYS]                              sign in in the browser (console.openapi.com)
  openapi-claude login --with-key [--budget EUR]                 sign in with email + API key (CI, servers)
  openapi-claude status                                          show saved tokens
  openapi-claude logout                                         forget (and revoke) the token
  openapi-claude models                                          list models
  openapi-claude [--model ID] [--max-credit EUR] [-- claude args]
                                                                 start Claude Code on Openapi
  openapi-claude bridge [--port N]                               run only the local bridge

  --budget EUR      total spending limit of the token (OAuth limits.walletAmount)
  --max-credit EUR  spending limit of each request (default 2, env OPENAPI_MAX_CREDIT)
  --model ID        main model (default ${DEFAULT_MODEL}, env OPENAPI_MODEL)
  --debug           save each request and answer under ~/.local/state/openapi-mod/debug${sandboxEnabled() ? `
  --sandbox         (dev) use test.ai.openapi.com, which answers with sample text` : ""}`);
}

const opts = parseArgs(process.argv.slice(2));
const cmd = opts._[0];
const commands = { login, status, logout, models, bridge: bridgeOnly, help };
try {
  if (opts.help && !cmd) help();
  else if (commands[cmd]) await commands[cmd](opts);
  else await run(opts);
} catch (err) {
  console.error(`\n${red("✗")} ${err.message}`);
  process.exit(1);
}
