/** Linko settings. Defaults keep cost low; each can be changed in Vercel without a deploy of code. */
export const LINKO_DEFAULT_MODEL = "claude-haiku-5-5"
/** Questions one user may ask in any rolling 24 hours. */
export const LINKO_DEFAULT_DAILY_LIMIT = 50
/** Earlier messages re-sent with each question, so long chats do not keep growing in cost. */
export const LINKO_HISTORY_MESSAGES = 10
export const LINKO_MAX_QUESTION_CHARS = 1500
export const LINKO_MAX_OUTPUT_TOKENS = 700

export function linkoModel(env: NodeJS.ProcessEnv = process.env): string {
  return env.ASSISTANT_MODEL?.trim() || LINKO_DEFAULT_MODEL
}

export function linkoDailyLimit(env: NodeJS.ProcessEnv = process.env): number {
  const value = Number.parseInt(env.ASSISTANT_DAILY_LIMIT || "", 10)
  return Number.isFinite(value) && value > 0 ? Math.min(value, 1000) : LINKO_DEFAULT_DAILY_LIMIT
}

export function linkoApiKey(env: NodeJS.ProcessEnv = process.env): string | null {
  return env.ANTHROPIC_API_KEY?.trim() || null
}

/** Linko Ops answers lists (invoices, shipments): a little more room than the client Linko. */
export const LINKO_OPS_MAX_OUTPUT_TOKENS = 1200

/** Linko Ops key: ANTHROPIC_API_KEY_OPS, else the client Linko key. Never logged. */
export function linkoOpsApiKey(env: NodeJS.ProcessEnv = process.env): string | null {
  return env.ANTHROPIC_API_KEY_OPS?.trim() || env.ANTHROPIC_API_KEY?.trim() || null
}
