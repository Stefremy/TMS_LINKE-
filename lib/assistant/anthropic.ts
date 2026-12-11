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
  | { type: "tool_use"; id: string; name: string; input: unknown }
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
  tools?: unknown[]
  /** Capabilities the Linke team switched off: Linko says where to do it in the TMS instead. */
  disabled?: string[]
  /** Replaces «está a falar com a conta …» (Linko Ops talks to the team, not to a client account). */
  context?: string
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
      { type: "text", text: `${input.context ? input.context.slice(0, 300) : `Contexto: está a falar com a conta "${input.clientName.replace(/["\n\r]/g, " ").slice(0, 120)}".`} Hoje é ${today}.${input.disabled?.length ? ` Funções desligadas pela Linke neste momento (não as ofereças; indica onde fazer no TMS): ${input.disabled.join("; ")}.` : ""}` },
    ],
    ...(input.tools?.length ? { tools: input.tools } : {}),
    messages: [...turns, { role: "user" as const, content: input.question }] as { role: "user" | "assistant"; content: unknown }[],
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
  // Tool calls arrive as a block start (id, name) followed by partial JSON for the input.
  const tools = new Map<number, { id: string; name: string; json: string }>()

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
        const delta = event.delta as { type?: string; text?: string; partial_json?: string } | undefined
        if (delta?.type === "text_delta" && delta.text) yield { type: "text", text: delta.text }
        else if (delta?.type === "input_json_delta") { const t = tools.get(Number(event.index)); if (t) t.json += delta.partial_json || "" }
      } else if (kind === "content_block_start") {
        const block = event.content_block as { type?: string; id?: string; name?: string } | undefined
        if (block?.type === "tool_use") tools.set(Number(event.index), { id: String(block.id), name: String(block.name), json: "" })
      } else if (kind === "content_block_stop") {
        const t = tools.get(Number(event.index))
        if (t) {
          tools.delete(Number(event.index))
          let input: unknown = {}
          try { input = t.json ? JSON.parse(t.json) : {} } catch { input = {} }
          yield { type: "tool_use", id: t.id, name: t.name, input }
        }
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

/** Tool rounds allowed per question; the last round must answer in text. */
export const LINKO_MAX_TOOL_ROUNDS = 3

/**
 * Streams Linko's answer, running his tool calls in between: text goes out as it arrives, each
 * tool call is answered with `runTool` and the conversation continues. Usage is summed over rounds.
 */
export async function* runLinko(apiKey: string, body: { messages: { role: "user" | "assistant"; content: unknown }[] } & Record<string, unknown>,
  runTool: (name: string, input: unknown) => Promise<string>, fetchImpl: typeof fetch = fetch, signal?: AbortSignal): AsyncGenerator<LinkoStreamEvent> {
  const total: LinkoUsage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }
  let messages = body.messages
  for (let round = 0; ; round++) {
    const last = round >= LINKO_MAX_TOOL_ROUNDS
    const content: Record<string, unknown>[] = []
    let text = "", wrote = false, stop: string | null = null
    for await (const event of streamLinko(apiKey, { ...body, messages, ...(last && body.tools ? { tool_choice: { type: "none" } } : {}) }, fetchImpl, signal)) {
      if (event.type === "text") { text += event.text; wrote = true; yield event }
      else if (event.type === "tool_use") {
        if (text) { content.push({ type: "text", text }); text = "" }
        content.push({ type: "tool_use", id: event.id, name: event.name, input: event.input })
      } else {
        total.inputTokens += event.usage.inputTokens; total.outputTokens += event.usage.outputTokens
        total.cacheReadTokens += event.usage.cacheReadTokens; total.cacheWriteTokens += event.usage.cacheWriteTokens
        stop = event.stopReason
      }
    }
    if (text) content.push({ type: "text", text })
    const calls = content.filter(c => c.type === "tool_use")
    if (stop !== "tool_use" || !calls.length || last) { yield { type: "done", usage: total, stopReason: stop }; return }
    const results = await Promise.all(calls.map(async call => ({
      type: "tool_result", tool_use_id: call.id,
      content: await runTool(String(call.name), call.input).catch(() => JSON.stringify({ erro: "Não foi possível consultar agora." })),
    })))
    if (wrote) yield { type: "text", text: "\n\n" }
    messages = [...messages, { role: "assistant", content }, { role: "user", content: results }]
  }
}
