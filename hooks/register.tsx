// openapi-mod: Openapi® AI as a provider you switch on and off inside
// Claude Code.
//
// - A purple (>_) badge beside the prompt (fullscreen layout) opens the menu
//   on click; /openapi opens the same menu everywhere.
// - Sign-in runs in a pane: email + API key -> an access token limited to
//   the AI Chat API, saved in the same file `openapi-claude login` uses.
// - "Use Openapi" starts the local bridge (cli/openapi-claude.mjs bridge)
//   and redirects Claude Code's own model requests to it through the
//   http.fetch hook. "Back to Anthropic" stops redirecting.

import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, Timer } from 'claude-code'
import type { LoginState, Mode, OpenapiEnv, Usage } from '../types'

const MODELS = [
  'claude-sonnet-5-5',
  'claude-opus-5-5',
  'claude-haiku-5-5',
  'gpt-6.1-sol',
  'gpt-6-luna',
  'gemini-3.6-flash',
  'gemini-3.5-flash-lite',
]
const LOGIN_PANE = 'openapi-login'
const PURPLE = '#6D28D9'

const mode = atom(
  { plugin: 'openapi-mod', key: 'mode' } as const,
  { isActive: false, env: 'production', model: 'claude-sonnet-5-5', busy: null } as Mode,
  { shape: 'mode-1' },
)
const login = atom(
  { plugin: 'openapi-mod', key: 'login' } as const,
  { step: 'starting', env: 'production', url: null, opened: false, expireAt: null, error: null, account: null, isLocalConsole: false, freeCalls: null } as LoginState,
  { shape: 'login-3' },
)
const usage = atom({ plugin: 'openapi-mod', key: 'usage' } as const, null as Usage | null, { shape: 'usage-3' })

// Module variables: they start over on a reload, and so does the bridge.
type ChildToken = Awaited<ReturnType<EngineInterface['process']['open']>>['token']
let bridge: { url: string; token: string; child: ChildToken; env: OpenapiEnv } | undefined
let chosenModel = 'claude-sonnet-5-5'
let timer: Timer | undefined
// The sandbox is for developing the mod only: hidden unless OPENAPI_MOD_SANDBOX=1.
let sandboxEnabled = false

// ------------------------------------------------------------------ helpers

const host = (env: OpenapiEnv, service: 'oauth' | 'ai') => `${env === 'sandbox' ? 'test.' : ''}${service}.openapi.com`
const euro = (n: number) => `€ ${n.toFixed(n > 0 && n < 0.1 ? 4 : 2)}`
const tokens = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(n))
const envLabel = (env: OpenapiEnv) => (env === 'sandbox' ? 'sandbox' : 'production')

function randomHex(bytes: number): string {
  const buf = new Uint8Array(bytes)
  const c = (globalThis as { crypto?: { getRandomValues?: (a: Uint8Array) => void } }).crypto
  if (c?.getRandomValues) c.getRandomValues(buf)
  else for (let i = 0; i < bytes; i++) buf[i] = Math.floor(Math.random() * 256)
  return Array.from(buf, b => b.toString(16).padStart(2, '0')).join('')
}

type Credentials = Partial<Record<OpenapiEnv, { token: string; expireAt?: number | string; email?: string }>>

async function configDir($: EngineInterface): Promise<string> {
  const own = await $.env.get('OPENAPI_MOD_CONFIG_DIR')
  if (own) return own
  const xdg = await $.env.get('XDG_CONFIG_HOME')
  const home = (await $.env.get('HOME')) ?? ''
  return `${xdg || `${home}/.config`}/openapi-mod`
}

async function readCredentials($: EngineInterface): Promise<Credentials> {
  try {
    return JSON.parse(await $.fs.read(`${await configDir($)}/credentials.json`)) as Credentials
  } catch {
    return {}
  }
}

async function hasToken($: EngineInterface, env: OpenapiEnv): Promise<boolean> {
  const creds = await readCredentials($)
  if (creds[env]?.token) return true
  return Boolean(env === 'sandbox' ? await $.env.get('OPENAPI_SANDBOX_TOKEN') : await $.env.get('OPENAPI_TOKEN'))
}

async function removeCredentials($: EngineInterface, env: OpenapiEnv) {
  const all = (await readCredentials($)) as Record<string, unknown>
  delete all[env]
  await $.fs.write(`${await configDir($)}/credentials.json`, JSON.stringify(all, null, 2) + '\n')
}

async function setLogin($: EngineInterface, patch: Partial<LoginState> | ((l: LoginState) => Partial<LoginState>)) {
  await update($, login, l => ({ ...l, ...(typeof patch === 'function' ? patch(l) : patch) }))
}

async function setMode($: EngineInterface, patch: Partial<Mode>) {
  await update($, mode, m => ({ ...m, ...patch }))
}

// ------------------------------------------------------------------- login

type LoginChild = Awaited<ReturnType<EngineInterface['process']['open']>>['token']
let loginChild: LoginChild | undefined

async function childEnv($: EngineInterface): Promise<Record<string, string>> {
  // hookEnv carries the session's environment, OPENAPI_MOD_* overrides included.
  return { ...(await $.process.hookEnv()) }
}

/**
 * Browser sign-in: runs `openapi-claude login --json`, which listens on a
 * loopback port, opens console.openapi.com's consent page and waits for the
 * redirect with the code. The pane only shows the link and the outcome.
 */
async function openLogin($: EngineInterface, env: OpenapiEnv) {
  await cancelLogin($)
  await setLogin($, { step: 'starting', env, url: null, opened: false, expireAt: null, error: null, account: null, isLocalConsole: false, freeCalls: null })
  await $.ui.open({ id: LOGIN_PANE, title: `Openapi® · sign in (${envLabel(env)})`, focus: true, closeOnEscape: true })
  const argv = ['node', `${$.plugin.root}/cli/openapi-claude.mjs`, 'login', '--json']
  if (env === 'sandbox') argv.push('--sandbox')
  try {
    const { token } = await $.process.open({ argv, env: await childEnv($) })
    loginChild = token
    void watchLogin($, token)
  } catch (error) {
    loginChild = undefined
    await setLogin($, { step: 'error', error: `could not start the sign-in: ${(error as Error).message}` })
  }
}

/** Reads the sign-in process's JSON events into the pane's state. */
async function watchLogin($: EngineInterface, token: LoginChild) {
  try {
    let buffer = ''
    let err = ''
    while (loginChild === token) {
      const piece = await $.process.read({ token, as: 'text' })
      if ('exit' in piece) {
        if (loginChild === token) {
          loginChild = undefined
          const s = await read($, login)
          if (s.step !== 'done' && s.step !== 'error') {
            await setLogin($, { step: 'error', error: err.trim().split('\n').pop() || 'the sign-in stopped' })
          }
        }
        return
      }
      if (!('text' in piece)) continue
      if (piece.stream === 'stderr') {
        err += piece.text
        continue
      }
      buffer += piece.text
      let nl: number
      while ((nl = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, nl)
        buffer = buffer.slice(nl + 1)
        let ev: {
          event?: string; url?: string; opened?: boolean; expireAt?: number | string; message?: string
          account?: string | null; isLocalConsole?: boolean; freeCalls?: { available: number; total: number } | null
        }
        try {
          ev = JSON.parse(line)
        } catch {
          continue
        }
        if (ev.event === 'url') await setLogin($, { step: 'waiting', url: ev.url ?? null, opened: Boolean(ev.opened) })
        else if (ev.event === 'done') {
          await setLogin($, {
            step: 'done', expireAt: ev.expireAt ?? null, account: ev.account ?? null,
            isLocalConsole: Boolean(ev.isLocalConsole), freeCalls: ev.freeCalls ?? null,
          })
          $.ui.toast(`Signed in to Openapi®${ev.account ? ` as ${ev.account}` : ''}.`)
        } else if (ev.event === 'error') await setLogin($, { step: 'error', error: ev.message ?? 'sign-in failed' })
      }
    }
  } catch (error) {
    if (loginChild === token) loginChild = undefined
    await setLogin($, { step: 'error', error: (error as Error).message })
  }
}

async function cancelLogin($: EngineInterface) {
  const child = loginChild
  loginChild = undefined
  if (!child) return
  try {
    await $.process.signal({ token: child, signal: 'SIGTERM', to: 'child' })
  } catch {
    // already gone
  }
}

function formatDate(v: number | string | null): string {
  if (v == null) return 'in 30 days'
  const d = typeof v === 'number' ? new Date(v < 1e12 ? v * 1000 : v) : new Date(v)
  return isNaN(d.getTime()) ? String(v) : d.toISOString().slice(0, 10)
}

// ------------------------------------------------------------------ bridge

async function startBridge($: EngineInterface, env: OpenapiEnv) {
  const token = randomHex(16)
  const extra: Record<string, string> = { OPENAPI_MOD_BRIDGE_TOKEN: token }
  const own = await $.env.get('OPENAPI_MOD_CONFIG_DIR')
  if (own) extra.OPENAPI_MOD_CONFIG_DIR = own
  const ownState = await $.env.get('OPENAPI_MOD_STATE_DIR')
  if (ownState) extra.OPENAPI_MOD_STATE_DIR = ownState
  const argv = ['node', `${$.plugin.root}/cli/openapi-claude.mjs`, 'bridge', '--port', '0', '--json']
  if (env === 'sandbox') argv.push('--sandbox')
  const { token: child } = await $.process.open({ argv, env: { ...(await $.process.hookEnv()), ...extra } })

  let out = ''
  let err = ''
  const deadline = Date.now() + 15_000
  while (Date.now() < deadline) {
    const piece = await $.process.read({ token: child, as: 'text' })
    if ('exit' in piece) throw new Error(err.trim().split('\n').pop() || 'the bridge exited at once')
    if (!('text' in piece)) continue
    if (piece.stream === 'stderr') err += piece.text
    else out += piece.text
    const line = out.split('\n').find(l => l.startsWith('{"url"'))
    if (line) {
      const { url } = JSON.parse(line) as { url: string }
      bridge = { url, token, child, env }
      return
    }
  }
  throw new Error('the bridge did not start in time')
}

async function stopBridge($: EngineInterface) {
  const b = bridge
  bridge = undefined
  if (!b) return
  try {
    await $.process.signal({ token: b.child, signal: 'SIGTERM', to: 'child' })
  } catch {
    // already gone
  }
  try {
    await $.process.close({ token: b.child })
  } catch {
    // already closed
  }
}

async function refreshUsage($: EngineInterface) {
  if (!bridge) {
    $.ui.status(undefined)
    return
  }
  try {
    const res = await $.http.fetch(`${bridge.url}/openapi/usage`, { headers: { authorization: `Bearer ${bridge.token}` } })
    if (!res.ok) return
    const u = JSON.parse(res.text) as Usage
    await update($, usage, () => u)
    const warn = u.lastError ? ' · ⚠ last request failed' : ''
    const free = u.freeCalls ? ` · ${u.freeCalls.available} included calls left` : ''
    const prompt = u.promptRequests ? ` · last prompt ${euro(u.promptCost)} (${u.promptRequests} req)` : ''
    $.ui.status(`Openapi · ${bridge.env === 'sandbox' ? 'sandbox' : chosenModel}${free}${prompt} · session ${euro(u.cost)}${warn}`)
  } catch {
    $.ui.status('Openapi · bridge not answering')
  }
}

async function activate($: EngineInterface) {
  const m = await read($, mode)
  if (!(await hasToken($, m.env))) {
    await openLogin($, m.env)
    return
  }
  await setMode($, { busy: 'avvio' })
  try {
    if (!bridge || bridge.env !== m.env) {
      await stopBridge($)
      await startBridge($, m.env)
    }
    chosenModel = m.model
    await setMode($, { isActive: true, busy: null })
    timer?.cancel()
    timer = $.clock.every(15_000, () => void refreshUsage($))
    await refreshUsage($)
    $.ui.toast(
      m.env === 'sandbox'
        ? 'Openapi on (sandbox): every answer is the same sample text.'
        : `Openapi on: ${m.model}, billed to your wallet.`,
    )
  } catch (err) {
    await setMode($, { isActive: false, busy: null })
    $.ui.toast(`Openapi did not start: ${(err as Error).message}`)
  }
}

async function deactivate($: EngineInterface) {
  timer?.cancel()
  timer = undefined
  await stopBridge($)
  await setMode($, { isActive: false, busy: null })
  $.ui.status(undefined)
  $.ui.toast('Back on Anthropic.')
}

// -------------------------------------------------------------------- menu

async function ask($: EngineInterface, question: string, options: string[]): Promise<string | undefined> {
  try {
    return await $.ui.ask(question, { options, header: 'Openapi' })
  } catch {
    return undefined // dismissed
  }
}

async function chooseModel($: EngineInterface) {
  const picked = await ask($, 'Which Openapi model? (Other: type one of ' + MODELS.slice(4).join(', ') + ')', MODELS.slice(0, 4))
  if (!picked) return
  const model = MODELS.find(m => m === picked.trim())
  if (!model) {
    $.ui.toast(`Unknown model: ${picked}`)
    return
  }
  chosenModel = model
  await setMode($, { model })
  $.ui.toast(`Openapi model: ${model}`)
  await refreshUsage($)
}

async function showCost($: EngineInterface) {
  await refreshUsage($)
  const u = await read($, usage)
  if (!u) {
    $.ui.toast('No Openapi requests in this session yet.')
    return
  }
  const lines = [
    `Openapi® · ${envLabel(u.env as OpenapiEnv)} · ${chosenModel}`,
    u.freeCalls
      ? `included calls: ${u.freeCalls.used} used here, ${u.freeCalls.available} left of ${u.freeCalls.total}; then the wallet pays`
      : 'included calls: none on this account, every call is paid from the wallet',
    `charged by Openapi ${euro(u.cost)} · ${u.requests} requests (${u.paidRequests} paid)${u.failedRequests ? ` · ${u.failedRequests} failed` : ''}`,
    `tokens ${tokens(u.inputTokens)} in (${tokens(u.cachedInputTokens)} cached) · ${tokens(u.outputTokens)} out`,
    `tool calls ${u.toolCalls}${u.toolParseFailures ? ` · ${u.toolParseFailures} unreadable` : ''}`,
    '',
    'last requests (what each one sent and cost):',
    ...u.history.slice(-8).map(
      h => `  ${h.at.slice(11, 19)}  ${h.model.padEnd(18)} ${tokens(h.inputTokens).padStart(6)} in ${tokens(h.outputTokens).padStart(6)} out  ${(h.included ? 'included' : euro(h.cost)).padEnd(9)} ${h.reused ? 'only new turns sent' : 'whole conversation sent'}`,
    ),
    '',
    `largest request so far: ${tokens(u.largestInput)} input tokens. A prompt costs one request per tool round.`,
    'The bridge reuses the Openapi chat session and sends only new turns when it can; MCP tools are left out',
    '(OPENAPI_MOD_MCP_TOOLS=1 keeps them). Input tokens still count the context the session holds.',
    'The amounts are the ones Openapi returns for each request, as in the console statistics.',
  ]
  if (u.lastError) lines.push(`last error: ${u.lastError}`)
  $.ui.log(lines.join('\n'))
}

async function accountMenu($: EngineInterface) {
  const m = await read($, mode)
  const other: OpenapiEnv = m.env === 'sandbox' ? 'production' : 'sandbox'
  const options = ['Sign in again', 'Sign out (forget the token)', 'Cancel']
  if (sandboxEnabled) options.unshift(`Switch to ${envLabel(other)}`)
  const choice = await ask($, sandboxEnabled ? `Openapi account (${envLabel(m.env)}): what do you want to do?` : 'Openapi account: what do you want to do?', options)
  if (!choice || choice === 'Cancel') return
  if (choice.startsWith('Switch to')) {
    const wasActive = m.isActive
    if (wasActive) await deactivate($)
    await setMode($, { env: other })
    $.ui.toast(`Openapi environment: ${envLabel(other)}`)
    if (wasActive) await activate($)
  } else if (choice === 'Sign in again') await openLogin($, m.env)
  else if (choice.startsWith('Sign out')) {
    if (m.isActive) await deactivate($)
    await removeCredentials($, m.env)
    $.ui.toast(`${envLabel(m.env)} token forgotten. You can revoke it at console.openapi.com.`)
  }
}

async function openMenu($: EngineInterface) {
  const m = await read($, mode)
  if (m.busy) return
  if (!(await hasToken($, m.env))) {
    const options = ['Sign in to Openapi', 'Cancel']
    if (sandboxEnabled) options.splice(1, 0, 'Sign in to the sandbox (dev)')
    const choice = await ask($, 'Use Openapi® as the provider for Claude Code: sign in with your account first.', options)
    if (choice === 'Sign in to Openapi') await openLogin($, 'production')
    else if (choice?.startsWith('Sign in to the sandbox')) {
      await setMode($, { env: 'sandbox' })
      await openLogin($, 'sandbox')
    }
    return
  }
  const options = m.isActive
    ? ['Back to Anthropic', `Change model (${m.model})`, 'Session cost', 'Account and environment']
    : ['Use Openapi as provider', `Change model (${m.model})`, 'Account and environment', 'Cancel']
  const status = m.isActive ? (m.env === 'sandbox' ? 'on (sandbox)' : 'on') : 'off: you are on Anthropic'
  const choice = await ask($, `Openapi® is ${status}. What do you want to do?`, options)
  if (!choice || choice === 'Cancel') return
  if (choice === 'Use Openapi as provider') await activate($)
  else if (choice === 'Back to Anthropic') await deactivate($)
  else if (choice.startsWith('Change model')) await chooseModel($)
  else if (choice === 'Session cost') await showCost($)
  else if (choice === 'Account and environment') await accountMenu($)
}

// ---------------------------------------------------------------- register

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'openapi',
      description: 'Openapi® AI: open the menu (sign in, on/off, model, cost). Also: on | off | login | status',
    })
    // A reload loses the bridge: start again from Anthropic.
    const m = await read($, mode)
    sandboxEnabled = (await $.env.get('OPENAPI_MOD_SANDBOX')) === '1'
    const startEnv: OpenapiEnv = sandboxEnabled && ((await $.env.get('OPENAPI_MOD_ENV')) === 'sandbox' || m.env === 'sandbox') ? 'sandbox' : 'production'
    chosenModel = m.model
    await setMode($, { env: startEnv, isActive: false, busy: null })
    if (!(await hasToken($, startEnv))) {
      $.ui.toast('New: click (>_) above the prompt on the right, or type /openapi, to use Openapi® as your provider.', { timeoutMs: 8000 })
    }
    return next(e)
  })

  // Claude Code's own model requests: while Openapi is on, send them to the bridge.
  on('http.fetch', ($, e, next) => {
    if (!bridge || next.origin.plugin !== 'engine') return next(e)
    const m = e.url.match(/^https?:\/\/[^/]+(\/v1\/messages(?:\/count_tokens)?)(\?.*)?$/)
    if (!m) return next(e)
    const headers: Record<string, string> = {}
    for (const [k, v] of Object.entries(e.init?.headers ?? {})) {
      if (!/^(authorization|x-api-key|content-encoding|content-length)$/i.test(k)) headers[k] = v
    }
    headers.authorization = `Bearer ${bridge.token}`
    headers['x-api-key'] = bridge.token
    headers['x-openapi-model'] = chosenModel
    return next({ ...e, url: `${bridge.url}${m[1]}${m[2] ?? ''}`, init: { ...e.init, headers, compress: undefined, auth: undefined } })
  }).catch(($, e, next) => (next.called ? next(e) : next(e)))

  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    if (bridge) await refreshUsage($)
    return result
  })

  // The badge. A zero-width cell beside the prompt takes no columns from the
  // input; the badge floats from it, anchored just above the prompt's right
  // corner, so Claude Code's layout does not move (terminal fullscreen, desktop).
  on('ui.render', { component: 'BesidePrompt' }, async ($, e, next) => {
    if (e.surface !== 'terminal' && e.surface !== 'desktop') return next(e)
    const { Box, Client } = $.ui.resolve(e)
    const m = await read($, mode)
    const label = m.busy ? ' (>_) … ' : m.isActive ? (m.env === 'sandbox' ? ' (>_) sandbox ' : ' (>_) Openapi ') : ' (>_) '
    if (e.props.floatColumns < label.length || e.props.floatRows < 1) return next(e)
    return (
      <Box width={0}>
        <Box position="absolute" anchor="above" right={0}>
          <Client key="openapi-badge" module="./badge.tsx" props={{ isActive: m.isActive, label }} />
        </Box>
      </Box>
    )
  })

  // Classic layout: no cell beside the prompt and no clicks. Add a short
  // hint at the end of the existing hint line instead of a row of our own.
  on('ui.render', { component: 'PromptHint' }, async ($, e, next) => {
    if (e.viewport?.isFullscreen || e.props.isDraft) return next(e)
    const m = await read($, mode)
    const tail = m.isActive ? `(>_) Openapi on · /openapi` : '(>_) /openapi'
    return next({ ...e, props: { ...e.props, tail } })
  })

  on('ui.message', ($, e, next) => {
    const data = e.data as { action?: string } | null
    if (e.module.endsWith('badge.tsx') && data?.action === 'menu') {
      void openMenu($)
      return {}
    }
    return next(e)
  })

  // The sign-in pane: a link, a wait, an outcome. No fields to fill in.
  on('ui.render', { component: 'Pane', requestId: LOGIN_PANE }, async ($, e) => {
    const { Box, Text, Button, Link } = $.ui.resolve(e)
    const s = await read($, login)
    const head = (
      <Box flexDirection="column" marginBottom={1}>
        <Text bold color={PURPLE}>
          (&gt;_) Sign in to Openapi® ({envLabel(s.env)})
        </Text>
        <Text dimColor>Approve access on console.openapi.com: Claude Code receives the token by itself.</Text>
        <Text dimColor>The token only works for the AI Chat API. Nothing of it enters the conversation.</Text>
      </Box>
    )
    if (s.step === 'starting') {
      return (
        <Box flexDirection="column">
          {head}
          <Text dimColor>Preparing the sign-in link…</Text>
        </Box>
      )
    }
    if (s.step === 'waiting') {
      return (
        <Box flexDirection="column">
          {head}
          <Text>{s.opened ? 'Your browser is open on the consent page. If not, open this link:' : 'Open this link in your browser:'}</Text>
          {s.url && <Link href={s.url} label="→ Approve access on console.openapi.com" />}
          <Box marginTop={1}>
            <Text dimColor>Waiting for your approval…</Text>
          </Box>
          <Button
            key="openapi-cancel"
            label="Cancel"
            onPress={() =>
              void (async () => {
                await cancelLogin($)
                await $.ui.close({ id: LOGIN_PANE })
              })()
            }
          />
        </Box>
      )
    }
    if (s.step === 'error') {
      return (
        <Box flexDirection="column">
          {head}
          <Text color="red">✗ {s.error}</Text>
          <Button key="openapi-retry" label="Try again" onPress={() => void openLogin($, s.env)} />
          <Button key="openapi-close" label="Close" onPress={() => void $.ui.close({ id: LOGIN_PANE })} />
        </Box>
      )
    }
    return (
      <Box flexDirection="column">
        {head}
        <Text color="green" bold>
          ✓ Signed in{s.account ? ` as ${s.account}` : ''}. Token valid until {formatDate(s.expireAt)}.
        </Text>
        <Text dimColor>
          {s.isLocalConsole
            ? 'You approved on the local test console (make test-ux), which signed in with the Openapi account of your shell.'
            : 'You approved on console.openapi.com; the token came back to Claude Code by itself.'}
        </Text>
        <Text>
          {s.freeCalls
            ? `Included AI Chat calls left: ${s.freeCalls.available} of ${s.freeCalls.total}. After that, calls are paid from your wallet.`
            : 'No included AI Chat calls on this account: every call is paid from your wallet.'}
        </Text>
        <Button
          key="openapi-activate"
          label="Use Openapi now"
          onPress={() =>
            void (async () => {
              await $.ui.close({ id: LOGIN_PANE })
              await setMode($, { env: s.env })
              await activate($)
            })()
          }
        />
        <Button key="openapi-done" label="Later" onPress={() => void $.ui.close({ id: LOGIN_PANE })} />
      </Box>
    )
  })

  on('command.run', { command: 'openapi' }, async ($, e) => {
    const sub = e.args.trim().split(/\s+/)[0] ?? ''
    const m = await read($, mode)
    if (sub === 'on') {
      await activate($)
      return { text: m.isActive ? 'Openapi was already on.' : 'Turning Openapi on…' }
    }
    if (sub === 'off') {
      if (m.isActive) await deactivate($)
      return { text: 'Claude Code is back on Anthropic.' }
    }
    if (sub === 'login') {
      await openLogin($, sandboxEnabled && e.args.includes('sandbox') ? 'sandbox' : m.env)
      return { text: 'Openapi sign-in: approve access in your browser.' }
    }
    if (sub === 'status') {
      await showCost($)
      return { text: m.isActive ? `Openapi is on (${envLabel(m.env)}, ${m.model}).` : 'Openapi is off: you are on Anthropic.' }
    }
    void openMenu($)
    return { text: 'Openapi® menu.' }
  })
}
