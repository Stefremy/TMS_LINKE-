/**
 * Minimal Claude Messages API client (fetch + SSE), so the TMS needs no extra dependency.
 * https://platform.claude.com/docs/en/api/messages
 */

export type LinkoTurn = { role: "user" | "assistant"; content: string }

export type LinkoUsage = {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
}

export type LinkoStreamEvent =
  | { type: "text"; text: string }
  | { type: "done"; usage: LinkoUsage; stopReason: string | null }

export class LinkoUpstreamError extends Error {
  constructor(message: string, public status: number) { super(message) }
}

export function buildLinkoRequest(input: {
  model: string
  maxTokens: number
  persona: string
  knowledge: string
  clientName: string
  now: Date
  history: LinkoTurn[]
  question: string
}) {
  // The API needs turns that alternate and start with the user; drop anything that breaks that.
  const turns: LinkoTurn[] = []
  for (const turn of input.history) {
    const content = turn.content.trim()
    if (!content) continue
    if (!turns.length && turn.role !== "user") continue
    if (turns.length && turns[turns.length - 1].role === turn.role) turns[turns.length - 1] = { role: turn.role, content }
    else turns.push({ role: turn.role, content })
  }
  if (turns.length && turns[turns.length - 1].role === "user") turns.pop()
  const today = new Intl.DateTimeFormat("pt-PT", { dateStyle: "full", timeZone: "Europe/Lisbon" }).format(input.now)

  return {
    model: input.model,
    max_tokens: input.maxTokens,
    stream: true,
    system: [
      { type: "text", text: input.persona },
      // Persona + knowledge are identical for every client: one cache entry serves all of them.
      { type: "text", text: `CONHECIMENTO (a única fonte de verdade sobre o TMS):\n\n${input.knowledge}`, cache_control: { type: "ephemeral", ttl: "1h" } },
      { type: "text", text: `Contexto: está a falar com a conta "${input.clientName.replace(/["\n\r]/g, " ").slice(0, 120)}". Hoje é ${today}.` },
    ],
    messages: [...turns, { role: "user" as const, content: input.question }],
  }
}

/** Streams text from Claude. Throws LinkoUpstreamError before the first token if the API refuses. */
export async function* streamLinko(apiKey: string, body: unknown, fetchImpl: typeof fetch = fetch, signal?: AbortSignal): AsyncGenerator<LinkoStreamEvent> {
  const res = await fetchImpl("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": apiKey, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify(body),
    signal,
  })
  if (!res.ok || !res.body) {
    const detail = await res.text().catch(() => "")
    throw new LinkoUpstreamError(detail.slice(0, 300) || `HTTP ${res.status}`, res.status)
  }

  const usage: LinkoUsage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }
  let stopReason: string | null = null
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ""

  for (;;) {
    const { value, done } = await reader.read()
    buffer += decoder.decode(value, { stream: !done })
    let boundary: number
    while ((boundary = buffer.indexOf("\n\n")) !== -1) {
      const raw = buffer.slice(0, boundary)
      buffer = buffer.slice(boundary + 2)
      const data = raw.split("\n").filter(line => line.startsWith("data:")).map(line => line.slice(5).trim()).join("")
      if (!data) continue
      let event: Record<string, unknown>
      try { event = JSON.parse(data) } catch { continue }
      const kind = event.type
      if (kind === "content_block_delta") {
        const delta = event.delta as { type?: string; text?: string } | undefined
        if (delta?.type === "text_delta" && delta.text) yield { type: "text", text: delta.text }
      } else if (kind === "message_start") {
        const u = (event.message as { usage?: Record<string, number> } | undefined)?.usage || {}
        usage.inputTokens = u.input_tokens || 0
        usage.cacheReadTokens = u.cache_read_input_tokens || 0
        usage.cacheWriteTokens = u.cache_creation_input_tokens || 0
        usage.outputTokens = u.output_tokens || 0
      } else if (kind === "message_delta") {
        const u = event.usage as Record<string, number> | undefined
        if (u?.output_tokens) usage.outputTokens = u.output_tokens
        stopReason = (event.delta as { stop_reason?: string } | undefined)?.stop_reason ?? stopReason
      } else if (kind === "error") {
        const err = event.error as { message?: string } | undefined
        throw new LinkoUpstreamError(err?.message || "stream error", 500)
      }
    }
    if (done) break
  }
  yield { type: "done", usage, stopReason }
}
