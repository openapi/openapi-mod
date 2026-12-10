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
  { step: 'email', env: 'production', email: '', lines: [], error: null } as LoginState,
  { shape: 'login-1' },
)
const usage = atom({ plugin: 'openapi-mod', key: 'usage' } as const, null as Usage | null, { shape: 'usage-1' })

// Module variables: they start over on a reload, and so does the bridge.
type ChildToken = Awaited<ReturnType<EngineInterface['process']['open']>>['token']
let bridge: { url: string; token: string; child: ChildToken; env: OpenapiEnv } | undefined
let chosenModel = 'claude-sonnet-5-5'
let timer: Timer | undefined

// ------------------------------------------------------------------ helpers

const host = (env: OpenapiEnv, service: 'oauth' | 'ai') => `${env === 'sandbox' ? 'test.' : ''}${service}.openapi.com`
const euro = (n: number) => `€ ${n.toFixed(n > 0 && n < 0.1 ? 4 : 2)}`
const tokens = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(n))
const envLabel = (env: OpenapiEnv) => (env === 'sandbox' ? 'sandbox' : 'produzione')

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
function base64(text: string): string {
  const bin = unescape(encodeURIComponent(text)) // UTF-8 bytes as chars
  let out = ''
  for (let i = 0; i < bin.length; i += 3) {
    const [a, b, c] = [bin.charCodeAt(i), bin.charCodeAt(i + 1), bin.charCodeAt(i + 2)]
    const n = (a << 16) | ((b || 0) << 8) | (c || 0)
    out += B64.charAt((n >> 18) & 63) + B64.charAt((n >> 12) & 63)
    out += i + 1 < bin.length ? B64.charAt((n >> 6) & 63) : '='
    out += i + 2 < bin.length ? B64.charAt(n & 63) : '='
  }
  return out
}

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

async function saveCredentials($: EngineInterface, env: OpenapiEnv, entry: Record<string, unknown>) {
  const dir = await configDir($)
  const file = `${dir}/credentials.json`
  const all = (await readCredentials($)) as Record<string, unknown>
  all[env] = entry
  await $.process.run(['mkdir', '-p', '-m', '700', dir])
  await $.fs.write(file, JSON.stringify(all, null, 2) + '\n')
  await $.process.run(['chmod', '600', file])
}

async function removeCredentials($: EngineInterface, env: OpenapiEnv) {
  const all = (await readCredentials($)) as Record<string, unknown>
  delete all[env]
  await $.fs.write(`${await configDir($)}/credentials.json`, JSON.stringify(all, null, 2) + '\n')
}

async function oauthCall($: EngineInterface, env: OpenapiEnv, auth: string, method: string, path: string, body?: unknown) {
  const res = await $.http.fetch(`https://${host(env, 'oauth')}${path}`, {
    method,
    headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    timeoutMs: 30_000,
  })
  let json: { success?: boolean; message?: string; error?: unknown; data?: unknown } = {}
  try {
    json = JSON.parse(res.text)
  } catch {
    json = { success: false, message: `HTTP ${res.status}` }
  }
  if (!res.ok || json.success === false) {
    const why = res.status === 401 ? 'email o API key non accettate' : json.message || `HTTP ${res.status}`
    throw new Error(why)
  }
  return json.data
}

async function setLogin($: EngineInterface, patch: Partial<LoginState> | ((l: LoginState) => Partial<LoginState>)) {
  await update($, login, l => ({ ...l, ...(typeof patch === 'function' ? patch(l) : patch) }))
}

async function setMode($: EngineInterface, patch: Partial<Mode>) {
  await update($, mode, m => ({ ...m, ...patch }))
}

// ------------------------------------------------------------------- login

async function openLogin($: EngineInterface, env: OpenapiEnv) {
  const email = (await $.env.get('OPENAPI_USERNAME')) ?? (await $.env.get('OPENAPI_EMAIL')) ?? ''
  await setLogin($, { step: 'email', env, email, lines: [], error: null })
  await $.ui.open({ id: LOGIN_PANE, title: `Openapi® · accesso (${envLabel(env)})`, focus: true, closeOnEscape: true })
}

async function runLogin($: EngineInterface, env: OpenapiEnv, email: string, apiKey: string) {
  const say = (line: string) => setLogin($, l => ({ lines: [...l.lines, line] }))
  await setLogin($, { step: 'working', lines: [], error: null })
  try {
    const auth = base64(`${email}:${apiKey}`)
    const wallet = (await oauthCall($, env, auth, 'GET', '/wallet')) as { credit?: number } | null
    await say(`✓ Account verificato · wallet ${euro(wallet?.credit ?? 0)}`)

    const wanted = [`POST:${host(env, 'ai')}/chat`, `DELETE:${host(env, 'ai')}/chat`]
    try {
      const list = ((await oauthCall($, env, auth, 'GET', '/scopes?limit=5000')) ?? []) as Array<string | { scope?: string }>
      const names = list.map(s => (typeof s === 'string' ? s : s.scope ?? ''))
      if (!wanted.some(w => names.includes(w))) {
        throw new Error(`il tuo account non ha ancora accesso a ${host(env, 'ai')}/chat: attiva il servizio AI su console.openapi.com`)
      }
      await say('✓ Servizio AI Chat attivo')
    } catch (err) {
      if (String((err as Error).message).includes('servizio AI')) throw err
      await say('… elenco delle scope non disponibile, provo comunque')
    }

    const created = (await oauthCall($, env, auth, 'POST', '/tokens', {
      name: 'claude-code (openapi-mod)',
      scopes: wanted,
      ttl: 30 * 86400,
    })) as { token: string; expireAt?: number | string; scopes?: string[] }
    await saveCredentials($, env, {
      token: created.token,
      email,
      name: 'claude-code (openapi-mod)',
      scopes: created.scopes ?? wanted,
      expireAt: created.expireAt,
      createdAt: new Date().toISOString(),
    })
    await say(`✓ Token creato (${created.token.slice(0, 4)}…${created.token.slice(-4)}), valido 30 giorni`)
    await setLogin($, { step: 'done' })
  } catch (err) {
    await setLogin($, { step: 'error', error: (err as Error).message })
  }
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
    if ('exit' in piece) throw new Error(err.trim().split('\n').pop() || 'il bridge si è chiuso subito')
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
  throw new Error('il bridge non è partito in tempo')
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
    const warn = u.lastError ? ' · ⚠ ultima richiesta fallita' : ''
    $.ui.status(`Openapi · ${bridge.env === 'sandbox' ? 'sandbox' : chosenModel} · ${euro(u.cost)} stimati${warn}`)
  } catch {
    $.ui.status('Openapi · bridge non raggiungibile')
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
        ? 'Openapi attivo (sandbox): le risposte sono sempre lo stesso testo di prova.'
        : `Openapi attivo: ${m.model}, addebitato sul tuo wallet.`,
    )
  } catch (err) {
    await setMode($, { isActive: false, busy: null })
    $.ui.toast(`Openapi non si è avviato: ${(err as Error).message}`)
  }
}

async function deactivate($: EngineInterface) {
  timer?.cancel()
  timer = undefined
  await stopBridge($)
  await setMode($, { isActive: false, busy: null })
  $.ui.status(undefined)
  $.ui.toast('Di nuovo su Anthropic.')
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
  const picked = await ask($, 'Quale modello Openapi vuoi usare? (Altro: scrivi uno tra ' + MODELS.slice(4).join(', ') + ')', MODELS.slice(0, 4))
  if (!picked) return
  const model = MODELS.find(m => m === picked.trim())
  if (!model) {
    $.ui.toast(`Modello sconosciuto: ${picked}`)
    return
  }
  chosenModel = model
  await setMode($, { model })
  $.ui.toast(`Modello Openapi: ${model}`)
  await refreshUsage($)
}

async function showCost($: EngineInterface) {
  await refreshUsage($)
  const u = await read($, usage)
  if (!u) {
    $.ui.toast('Nessuna richiesta a Openapi in questa sessione.')
    return
  }
  const lines = [
    `Openapi® · ${envLabel(u.env as OpenapiEnv)} · ${chosenModel}`,
    `spesa stimata ${euro(u.cost)} · ${u.requests} richieste${u.failedRequests ? ` (${u.failedRequests} fallite)` : ''}`,
    `token ${tokens(u.inputTokens)} in (${tokens(u.cachedInputTokens)} in cache) · ${tokens(u.outputTokens)} out`,
    `chiamate a tool ${u.toolCalls}${u.toolParseFailures ? ` · ${u.toolParseFailures} illeggibili` : ''}`,
  ]
  if (u.lastError) lines.push(`ultimo errore: ${u.lastError}`)
  $.ui.log(lines.join('\n'))
}

async function accountMenu($: EngineInterface) {
  const m = await read($, mode)
  const other: OpenapiEnv = m.env === 'sandbox' ? 'production' : 'sandbox'
  const choice = await ask($, `Account Openapi (${envLabel(m.env)}): cosa vuoi fare?`, [
    `Passa a ${envLabel(other)}`,
    'Accedi di nuovo',
    'Esci (dimentica il token)',
    'Annulla',
  ])
  if (!choice || choice === 'Annulla') return
  if (choice.startsWith('Passa a')) {
    const wasActive = m.isActive
    if (wasActive) await deactivate($)
    await setMode($, { env: other })
    $.ui.toast(`Ambiente Openapi: ${envLabel(other)}`)
    if (wasActive) await activate($)
  } else if (choice === 'Accedi di nuovo') await openLogin($, m.env)
  else if (choice.startsWith('Esci')) {
    if (m.isActive) await deactivate($)
    await removeCredentials($, m.env)
    $.ui.toast(`Token ${envLabel(m.env)} dimenticato. Puoi revocarlo da console.openapi.com.`)
  }
}

async function openMenu($: EngineInterface) {
  const m = await read($, mode)
  if (m.busy) return
  if (!(await hasToken($, m.env))) {
    const choice = await ask($, 'Usa Openapi® come provider di Claude Code: prima accedi con il tuo account.', [
      'Accedi a Openapi',
      'Accedi alla sandbox (gratis, risposte di prova)',
      'Annulla',
    ])
    if (choice === 'Accedi a Openapi') await openLogin($, 'production')
    else if (choice?.startsWith('Accedi alla sandbox')) {
      await setMode($, { env: 'sandbox' })
      await openLogin($, 'sandbox')
    }
    return
  }
  const options = m.isActive
    ? ['Torna ad Anthropic', `Cambia modello (${m.model})`, 'Costi della sessione', 'Account e ambiente']
    : ['Usa Openapi come provider', `Cambia modello (${m.model})`, 'Account e ambiente', 'Annulla']
  const status = m.isActive ? `attivo su ${envLabel(m.env)}` : `spento, sei su Anthropic`
  const choice = await ask($, `Openapi® è ${status}. Cosa vuoi fare?`, options)
  if (!choice || choice === 'Annulla') return
  if (choice === 'Usa Openapi come provider') await activate($)
  else if (choice === 'Torna ad Anthropic') await deactivate($)
  else if (choice.startsWith('Cambia modello')) await chooseModel($)
  else if (choice === 'Costi della sessione') await showCost($)
  else if (choice === 'Account e ambiente') await accountMenu($)
}

// ---------------------------------------------------------------- register

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'openapi',
      description: 'Openapi® AI: apre il menu (accesso, attiva/disattiva, modello, costi). Anche: on | off | login | status',
    })
    // A reload loses the bridge: start again from Anthropic.
    const m = await read($, mode)
    const startEnv: OpenapiEnv = (await $.env.get('OPENAPI_MOD_ENV')) === 'sandbox' ? 'sandbox' : m.env
    chosenModel = m.model
    await setMode($, { env: startEnv, isActive: false, busy: null })
    if (!(await hasToken($, startEnv))) {
      $.ui.toast('Novità: clicca (>_) in basso a destra, o scrivi /openapi, per usare Openapi® come provider.', { timeoutMs: 8000 })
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

  // The badge, beside the prompt (terminal fullscreen layout, desktop).
  on('ui.render', { component: 'BesidePrompt' }, async ($, e, next) => {
    if (e.surface !== 'terminal' && e.surface !== 'desktop') return next(e)
    const { Client } = $.ui.resolve(e)
    const m = await read($, mode)
    const label = m.busy ? ' (>_) … ' : m.isActive ? (m.env === 'sandbox' ? ' (>_) sandbox ' : ' (>_) Openapi ') : ' (>_) '
    if (e.props.maxColumns < label.length) return next(e)
    return <Client key="openapi-badge" module="./badge.tsx" props={{ isActive: m.isActive, label }} />
  })

  // Without the fullscreen layout there is no cell beside the prompt: show
  // the badge at the right end of the status line instead (/openapi opens the menu).
  on('ui.render', { component: 'StatusLine' }, async ($, e, next) => {
    if (e.viewport?.isFullscreen) return next(e)
    const { Box, Text } = $.ui.resolve(e)
    const m = await read($, mode)
    const label = m.isActive ? (m.env === 'sandbox' ? ' (>_) sandbox ' : ' (>_) Openapi ') : ' (>_) '
    const engine = await next(e)
    return (
      <Box flexDirection="row" width="100%">
        <Box flexGrow={1}>{engine}</Box>
        <Text dimColor>/openapi </Text>
        <Box backgroundColor={PURPLE}>
          <Text color="#FFFFFF" bold>
            {label}
          </Text>
        </Box>
      </Box>
    )
  })

  on('ui.message', ($, e, next) => {
    const data = e.data as { action?: string } | null
    if (e.module.endsWith('badge.tsx') && data?.action === 'menu') {
      void openMenu($)
      return {}
    }
    return next(e)
  })

  // The sign-in pane.
  on('ui.render', { component: 'Pane', requestId: LOGIN_PANE }, async ($, e) => {
    const { Box, Text, Input, Button } = $.ui.resolve(e)
    const s = await read($, login)
    const where = envLabel(s.env)
    const intro = (
      <Box flexDirection="column" marginBottom={1}>
        <Text bold color={PURPLE}>
          (&gt;_) Accedi a Openapi® ({where})
        </Text>
        <Text dimColor>La API key serve una volta sola, per creare un token valido solo per la chat AI.</Text>
        <Text dimColor>Viene salvato solo il token, mai la chiave, e niente di questo entra nella conversazione.</Text>
        <Text dimColor>Email e API key{s.env === 'sandbox' ? ' di sandbox' : ''}: console.openapi.com → API keys</Text>
      </Box>
    )
    if (s.step === 'email') {
      return (
        <Box flexDirection="column">
          {intro}
          <Input
            key="openapi-email"
            label="Email"
            placeholder="la tua email Openapi"
            value={s.email}
            autoFocus
            onSubmit={value => void setLogin($, { email: value.trim(), step: value.trim() ? 'key' : 'email' })}
          />
        </Box>
      )
    }
    if (s.step === 'key') {
      return (
        <Box flexDirection="column">
          {intro}
          <Text>Email: {s.email}</Text>
          <Input
            key="openapi-apikey"
            label={s.env === 'sandbox' ? 'API key di sandbox' : 'API key'}
            placeholder="incolla la chiave e premi Invio"
            autoFocus
            onSubmit={value => void (value.trim() && runLogin($, s.env, s.email, value.trim()))}
          />
          <Button key="openapi-back" label="Indietro" onPress={() => void setLogin($, { step: 'email' })} />
        </Box>
      )
    }
    const lines = (
      <Box flexDirection="column">
        {s.lines.map(line => (
          <Text>{line}</Text>
        ))}
      </Box>
    )
    if (s.step === 'working') {
      return (
        <Box flexDirection="column">
          {intro}
          {lines}
          <Text dimColor>…</Text>
        </Box>
      )
    }
    if (s.step === 'error') {
      return (
        <Box flexDirection="column">
          {intro}
          {lines}
          <Text color="red">✗ {s.error}</Text>
          <Button key="openapi-retry" label="Riprova" onPress={() => void setLogin($, { step: 'key', lines: [], error: null })} />
          <Button key="openapi-close" label="Chiudi" onPress={() => void $.ui.close({ id: LOGIN_PANE })} />
        </Box>
      )
    }
    return (
      <Box flexDirection="column">
        {intro}
        {lines}
        <Text color="green" bold>
          Accesso completato.
        </Text>
        <Button
          key="openapi-activate"
          label="Usa Openapi adesso"
          onPress={() =>
            void (async () => {
              await $.ui.close({ id: LOGIN_PANE })
              await setMode($, { env: s.env })
              await activate($)
            })()
          }
        />
        <Button key="openapi-done" label="Più tardi" onPress={() => void $.ui.close({ id: LOGIN_PANE })} />
      </Box>
    )
  })

  on('command.run', { command: 'openapi' }, async ($, e) => {
    const sub = e.args.trim().split(/\s+/)[0] ?? ''
    const m = await read($, mode)
    if (sub === 'on') {
      await activate($)
      return { text: m.isActive ? 'Openapi era già attivo.' : 'Attivazione di Openapi…' }
    }
    if (sub === 'off') {
      if (m.isActive) await deactivate($)
      return { text: 'Claude Code usa di nuovo Anthropic.' }
    }
    if (sub === 'login') {
      await openLogin($, e.args.includes('sandbox') ? 'sandbox' : m.env)
      return { text: 'Accesso a Openapi: compila il pannello.' }
    }
    if (sub === 'status') {
      await showCost($)
      return { text: m.isActive ? `Openapi attivo (${envLabel(m.env)}, ${m.model}).` : 'Openapi spento: sei su Anthropic.' }
    }
    void openMenu($)
    return { text: 'Menu Openapi®.' }
  })
}
