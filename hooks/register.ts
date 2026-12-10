// openapi-mod: the Claude Code side.
//
// `openapi-claude` starts a local bridge and launches Claude Code with this
// mod loaded and OPENAPI_MOD_BRIDGE_* set. The mod then shows what the
// session spends on Openapi in the status line and adds /openapi.
// Loaded without the bridge, it only explains how to start one.

import type { EngineInterface, Register, Timer } from 'claude-code'

type Usage = {
  env: string
  model: string | null
  requests: number
  failedRequests: number
  inputTokens: number
  cachedInputTokens: number
  outputTokens: number
  cost: number
  lastCost: number
  toolCalls: number
  toolParseFailures: number
  lastError: string | null
}

const MODELS = [
  'claude-opus-5-5',
  'claude-sonnet-5-5',
  'claude-haiku-5-5',
  'gpt-6.1-sol',
  'gpt-6-luna',
  'gemini-3.6-flash',
  'gemini-3.5-flash-lite',
]

let bridgeUrl: string | undefined
let bridgeToken: string | undefined
let env = 'production'
let timer: Timer | undefined

const euro = (n: number) => `€ ${n.toFixed(n > 0 && n < 0.1 ? 4 : 2)}`
const tokens = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(n))
const login = () => `openapi-claude login${env === 'sandbox' ? ' --sandbox' : ''}`

async function usage($: EngineInterface): Promise<Usage | undefined> {
  if (!bridgeUrl) return undefined
  try {
    const res = await $.http.fetch(`${bridgeUrl}/openapi/usage`, {
      headers: { authorization: `Bearer ${bridgeToken ?? ''}` },
    })
    return res.ok ? (JSON.parse(res.text) as Usage) : undefined
  } catch {
    return undefined
  }
}

async function refresh($: EngineInterface) {
  const u = await usage($)
  if (!u) {
    $.ui.status(bridgeUrl ? 'Openapi · bridge not answering' : undefined)
    return
  }
  const where = u.env === 'sandbox' ? 'sandbox' : u.model ?? 'Openapi'
  const warn = u.lastError ? ' · ⚠ last request failed' : ''
  $.ui.status(`Openapi · ${where} · ${euro(u.cost)} est.${warn}`)
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    bridgeUrl = await $.env.get('OPENAPI_MOD_BRIDGE_URL')
    bridgeToken = await $.env.get('OPENAPI_MOD_BRIDGE_TOKEN')
    env = (await $.env.get('OPENAPI_MOD_ENV')) === 'sandbox' ? 'sandbox' : 'production'

    await $.command.register({
      name: 'openapi',
      description: 'Openapi® AI: spending, models and sign-in (status | models | login | help)',
    })

    if (bridgeUrl) {
      timer?.cancel()
      timer = $.clock.every(15_000, () => void refresh($))
      await refresh($)
      if (env === 'sandbox') $.ui.toast('Openapi sandbox: answers are always the same sample text.')
    }
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    if (bridgeUrl) await refresh($)
    return result
  })

  on('command.run', { command: 'openapi' }, async ($, e) => {
    const sub = e.args.trim().split(/\s+/)[0] || 'status'

    if (sub === 'login') {
      return {
        text: [
          'Sign-in runs in a terminal, so your API key never enters this conversation:',
          '',
          `    ${login()}`,
          '',
          'It asks for your Openapi email and API key, creates an access token limited to the AI Chat API, and saves only that token.',
          'Add `--budget 20` to cap what the token can ever spend (EUR). Then restart with `openapi-claude`.',
        ].join('\n'),
      }
    }

    if (sub === 'models') {
      return {
        text: [
          'Models served by the Openapi® AI Chat API:',
          ...MODELS.map(m => `  • ${m}`),
          '',
          'Switch with `/model <id>`, or start with `openapi-claude --model <id>`.',
        ].join('\n'),
      }
    }

    if (sub === 'help') {
      return {
        text: [
          '/openapi status   spending and requests of this session (default)',
          '/openapi models   models you can use',
          '/openapi login    how to sign in or renew the token',
        ].join('\n'),
      }
    }

    if (!bridgeUrl) {
      return {
        text: [
          'This session talks to Anthropic directly, not through Openapi.',
          'To run Claude Code on the Openapi® AI Chat API, quit and start it with:',
          '',
          '    openapi-claude login     # once',
          '    openapi-claude',
        ].join('\n'),
      }
    }

    const u = await usage($)
    if (!u) return { text: `The openapi-mod bridge at ${bridgeUrl} is not answering. Restart with openapi-claude.` }
    const lines = [
      `Openapi® AI · ${u.env}${u.model ? ` · ${u.model}` : ''}`,
      `  spent        ${euro(u.cost)} (estimate; your Openapi wallet is the authority)`,
      `  requests     ${u.requests}${u.failedRequests ? ` (${u.failedRequests} failed)` : ''} · last ${euro(u.lastCost)}`,
      `  tokens       ${tokens(u.inputTokens)} in (${tokens(u.cachedInputTokens)} cached) · ${tokens(u.outputTokens)} out`,
      `  tool calls   ${u.toolCalls}${u.toolParseFailures ? ` · ${u.toolParseFailures} unreadable` : ''}`,
    ]
    if (u.lastError) lines.push(`  last error   ${u.lastError}`)
    if (u.env === 'sandbox') lines.push('', 'Sandbox: the model is not called and every answer is the same sample text.')
    return { text: lines.join('\n') }
  })
}
