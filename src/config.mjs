// Where openapi-mod keeps its access token, and how it picks hosts.
//
// Only the Bearer token is stored, never the API key. The file lives in
// $XDG_CONFIG_HOME/openapi-mod/credentials.json (mode 0600), with one entry
// per environment so sandbox and production can sit side by side.

import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export function configDir() {
  if (process.env.OPENAPI_MOD_CONFIG_DIR) return process.env.OPENAPI_MOD_CONFIG_DIR;
  const base = process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
  return join(base, "openapi-mod");
}

export function stateDir() {
  if (process.env.OPENAPI_MOD_STATE_DIR) return process.env.OPENAPI_MOD_STATE_DIR;
  const base = process.env.XDG_STATE_HOME || join(homedir(), ".local", "state");
  return join(base, "openapi-mod");
}

export const credentialsPath = () => join(configDir(), "credentials.json");

export function hosts(env) {
  const prefix = env === "sandbox" ? "test." : "";
  return {
    oauth: `https://${prefix}oauth.openapi.com`,
    ai: `https://${prefix}ai.openapi.com`,
    aiHost: `${prefix}ai.openapi.com`,
  };
}

export function chatScopes(env) {
  const { aiHost } = hosts(env);
  return [`POST:${aiHost}/chat`, `DELETE:${aiHost}/chat`];
}

function readAll() {
  try {
    return JSON.parse(readFileSync(credentialsPath(), "utf8"));
  } catch {
    return {};
  }
}

export function saveCredentials(env, entry) {
  const dir = configDir();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const all = readAll();
  all[env] = entry;
  const file = credentialsPath();
  writeFileSync(file, JSON.stringify(all, null, 2) + "\n", { mode: 0o600 });
  chmodSync(file, 0o600);
}

export function removeCredentials(env) {
  const all = readAll();
  const had = Boolean(all[env]);
  delete all[env];
  if (Object.keys(all).length === 0) {
    if (existsSync(credentialsPath())) rmSync(credentialsPath());
  } else {
    writeFileSync(credentialsPath(), JSON.stringify(all, null, 2) + "\n", { mode: 0o600 });
  }
  return had;
}

export function storedCredentials(env) {
  return readAll()[env] || null;
}

/**
 * The token to use: the one `openapi-claude login` stored, else the
 * ecosystem's standard variables (OPENAPI_TOKEN / OPENAPI_SANDBOX_TOKEN).
 */
export function resolveToken(env) {
  const stored = storedCredentials(env);
  if (stored?.token) return { token: stored.token, source: "login", entry: stored };
  const fromEnv = env === "sandbox" ? process.env.OPENAPI_SANDBOX_TOKEN : process.env.OPENAPI_TOKEN;
  if (fromEnv) return { token: fromEnv, source: env === "sandbox" ? "OPENAPI_SANDBOX_TOKEN" : "OPENAPI_TOKEN", entry: null };
  return null;
}

export function mask(token) {
  if (!token) return "";
  return token.length <= 8 ? "****" : `${token.slice(0, 4)}…${token.slice(-4)}`;
}
