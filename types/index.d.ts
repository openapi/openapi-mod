// State contract of the openapi-mod Claude Code mod.

export type OpenapiEnv = 'production' | 'sandbox'

/** Whether Openapi is the provider right now, and how. */
export type Mode = {
  isActive: boolean
  env: OpenapiEnv
  model: string
  /** Set while the bridge is starting or a menu action runs. */
  busy: string | null
}

/** The sign-in pane's progress (browser sign-in). */
export type LoginState = {
  step: 'starting' | 'waiting' | 'done' | 'error'
  env: OpenapiEnv
  /** The consent page on console.openapi.com, once ready. */
  url: string | null
  /** Whether a browser was opened on it. */
  opened: boolean
  expireAt: number | string | null
  error: string | null
  /** Who signed in, as the console reports it (masked email). */
  account: string | null
  /** Whether the consent page was the local test console. */
  isLocalConsole: boolean
  /** Included AI Chat calls left at sign-in, or null when there are none. */
  freeCalls: { available: number; total: number } | null
}

/** What the bridge reports at /openapi/usage. */
export type Usage = {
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
  /** Included calls, counted down from sign-in; null when the account has none. */
  freeCalls: { available: number; total: number; used: number } | null
  paidRequests: number
  /** Cost of the current prompt: the person's message and its tool rounds. */
  promptCost: number
  promptRequests: number
  largestInput: number
  history: { at: string; model: string; inputTokens: number; cachedInputTokens: number; outputTokens: number; cost: number; included: boolean; sentChars: number; reused: boolean }[]
}

declare module 'claude-code' {
  interface PluginState {
    'openapi-mod': {
      mode: Shaped<Mode>
      login: Shaped<LoginState>
      usage: Shaped<Usage | null>
    }
  }
}
