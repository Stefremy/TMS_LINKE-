import { randomUUID } from "node:crypto"
import { getAuthContext } from "@/lib/auth/context"
import { createAdminClient } from "@/lib/supabase/server"
import { ClientMessageError } from "@/lib/client-messages/types"
import { authorizeMessageClient } from "@/lib/client-messages/server"
import { LINKO_PERSONA } from "@/lib/assistant/persona"
import { loadLinkoKnowledge } from "@/lib/assistant/knowledge"
import { buildLinkoRequest, runLinko, LinkoUpstreamError, type LinkoStreamEvent, type LinkoUsage } from "@/lib/assistant/anthropic"
import { LINKO_TOOLS, runLinkoTool, type LinkoCard } from "@/lib/assistant/tools"
import { finishLinkoTurn, startLinkoTurn, updateLinkoFeedback } from "@/lib/assistant/server"
import { LINKO_MAX_OUTPUT_TOKENS, linkoApiKey } from "@/lib/assistant/config"
import { LINKO_CAPABILITIES, linkoBlockedReason, linkoToolAllowed, readLinkoSettings } from "@/lib/assistant/settings"
import { loadLinkoExtras } from "@/lib/assistant/extras"

export const dynamic = "force-dynamic"
export const maxDuration = 60

const headers = { "Cache-Control": "private, no-store", Vary: "Cookie, Authorization" }
const reply = (body: unknown, status = 200) => Response.json(body, { status, headers })
const LINKO_CARD_SEPARATOR = "\u001e"
const UNAVAILABLE = "O Linko está indisponível de momento. Tente mais tarde ou fale com a equipa Linke."

async function readBody(request: Request): Promise<Record<string, unknown> | Response> {
  if (request.headers.get("origin") !== new URL(request.url).origin) return reply({ error: "Origem não autorizada." }, 403)
  const raw = await request.text()
  if (raw.length > 8000) return reply({ error: "Mensagem demasiado longa." }, 400)
  try {
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error()
    return parsed
  } catch { return reply({ error: "Pedido inválido." }, 400) }
}

function failure(error: unknown) {
  if (error instanceof ClientMessageError) return reply({ error: error.message }, error.status)
  console.error("[linko]", error)
  return reply({ error: UNAVAILABLE }, 503)
}

/** Ask Linko. Answers as a plain-text stream; headers carry the conversation and answer ids. */
export async function POST(request: Request) {
  const body = await readBody(request)
  if (body instanceof Response) return body
  const apiKey = linkoApiKey()
  if (!apiKey) return reply({ error: UNAVAILABLE }, 503)

  try {
    const ctx = await getAuthContext()
    if (!ctx) return reply({ error: "Inicie sessão para usar o Linko." }, 401)
    const db = createAdminClient()
    const settings = await readLinkoSettings(db, ctx.tenant_id)
    // Settings, access and the monthly budget are checked before the question is stored or counted.
    const turn = await startLinkoTurn(db, ctx, body, async scope => {
      const blocked = await linkoBlockedReason(db, scope.tenant, scope.client, settings)
      if (blocked) throw new ClientMessageError(blocked, 503)
      return settings.clientLimits[scope.client] ?? settings.dailyLimit
    })
    const model = settings.model
    const tools = LINKO_TOOLS.filter(tool => linkoToolAllowed(settings, tool.name))
    const payload = buildLinkoRequest({
      model, maxTokens: LINKO_MAX_OUTPUT_TOKENS, persona: LINKO_PERSONA, knowledge: loadLinkoKnowledge(),
      clientName: String((await db.from("clients").select("name").eq("id", turn.scope.client).eq("tenant_id", turn.scope.tenant).maybeSingle()).data?.name || "Cliente"),
      now: new Date(), history: turn.history, question: turn.question, tools,
      disabled: LINKO_CAPABILITIES.filter(c => !settings.capabilities[c.id]).map(c => c.label),
    })

    // Tools only ever see the client authorized for this turn.
    let card: LinkoCard | null = null
    const events = runLinko(apiKey, payload, (name, input) => (linkoToolAllowed(settings, name) ? runLinkoTool(db, turn.scope, name, input, next => { card = next }, { christmasLastDay: settings.christmasLastDay }) : Promise.resolve('{"erro":"Função desligada pela Linke."}')), fetch, request.signal)
    // Wait for the first event so an upstream refusal becomes a normal JSON error, not a broken stream.
    let first: IteratorResult<LinkoStreamEvent, void>
    try { first = await events.next() } catch (error) {
      if (error instanceof LinkoUpstreamError) {
        console.error("[linko] upstream", error.status, error.message)
        const busy = error.status === 429 || error.status === 529
        return reply({ error: busy ? "O Linko está com muitos pedidos. Tente daqui a um minuto." : UNAVAILABLE }, 503)
      }
      throw error
    }

    const messageId = randomUUID()
    const encoder = new TextEncoder()
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        let answer = ""
        let usage: LinkoUsage | null = null
        const handle = (event: LinkoStreamEvent) => {
          if (event.type === "text") { const t = event.text.replaceAll(LINKO_CARD_SEPARATOR, ""); answer += t; controller.enqueue(encoder.encode(t)) }
          else if (event.type === "done") usage = event.usage
        }
        try {
          if (!first.done) handle(first.value)
          for await (const event of events) handle(event)
        } catch (error) {
          console.error("[linko] stream", error)
          const note = "\n\n(A resposta foi interrompida. Tente novamente.)"
          controller.enqueue(encoder.encode(note))
        } finally {
          // A card (draft shipment / price simulation) follows the text after a record separator; the widget splits it off.
          if (card) controller.enqueue(encoder.encode(`${LINKO_CARD_SEPARATOR}${JSON.stringify(card)}`))
          await finishLinkoTurn(db, turn, messageId, answer, usage, model).catch(error => console.error("[linko] save", error))
          controller.close()
        }
      },
    })
    return new Response(stream, {
      headers: {
        ...headers,
        "Content-Type": "text/plain; charset=utf-8",
        "X-Linko-Conversation": turn.conversationId,
        "X-Linko-Message": messageId,
      },
    })
  } catch (error) { return failure(error) }
}

/** Whether Linko answers for this client now (settings, access, budget); the widget opens the team chat instead when not. */
export async function GET(request: Request) {
  try {
    const ctx = await getAuthContext()
    if (!ctx?.tenant_id) return reply({ available: false })
    const db = createAdminClient()
    const scope = await authorizeMessageClient(db, ctx, new URL(request.url).searchParams.get("clientId") || "")
    const settings = linkoApiKey() ? await readLinkoSettings(db, scope.tenant) : null
    const blocked = settings ? await linkoBlockedReason(db, scope.tenant, scope.client, settings) : UNAVAILABLE
    // Enabled capabilities: the widget only offers shortcuts to what is switched on.
    const capabilities = blocked || !settings ? [] : Object.keys(settings.capabilities).filter(id => settings.capabilities[id as keyof typeof settings.capabilities])
    // Season, milestone, dream and notices: plain reads, no AI. A failure here never hides Linko.
    const extras = !blocked && settings ? await loadLinkoExtras(db, scope, settings).catch(error => { console.error("[linko] extras", error); return undefined }) : undefined
    return reply({ available: !blocked, reason: blocked || undefined, capabilities, extras })
  } catch { return reply({ available: false }) }
}

/** Rate an answer ({ messageId, rating: 1 | -1 | 0 }) or record a hand-off ({ action: "handoff", conversationId }). */
export async function PATCH(request: Request) {
  const body = await readBody(request)
  if (body instanceof Response) return body
  try {
    const ctx = await getAuthContext()
    await updateLinkoFeedback(createAdminClient(), ctx, body)
    return reply({ ok: true })
  } catch (error) { return failure(error) }
}
