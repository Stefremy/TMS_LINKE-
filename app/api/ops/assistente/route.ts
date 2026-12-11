import { randomUUID } from "node:crypto"
import { getAuthContext, type AuthContext } from "@/lib/auth/context"
import { createAdminClient } from "@/lib/supabase/server"
import { ClientMessageError } from "@/lib/client-messages/types"
import { getClientesAction } from "@/app/actions/clientes"
import { loadBillingStatistics } from "@/lib/billing/statistics-data"
import { LINKO_OPS_PERSONA } from "@/lib/assistant/ops-persona"
import { loadLinkoOpsKnowledge } from "@/lib/assistant/knowledge"
import { buildLinkoRequest, runLinko, LinkoUpstreamError, type LinkoStreamEvent, type LinkoUsage } from "@/lib/assistant/anthropic"
import { OPS_TOOLS, overdueInvoices, runOpsTool, type OpsCard, type OpsToolDeps } from "@/lib/assistant/ops-tools"
import { finishOpsTurn, logOpsToolCall, opsScope, rateOpsAnswer, startOpsTurn } from "@/lib/assistant/ops-server"
import { linkoOpsApiKey, LINKO_OPS_MAX_OUTPUT_TOKENS } from "@/lib/assistant/config"
import { linkoOpsBlockedReason, linkoOpsToolAllowed, linkoOpsUserAllowed, readLinkoOpsSettings, LINKO_OPS_TOOLS } from "@/lib/assistant/ops-settings"
import { lisbonDay } from "@/lib/assistant/calendar"

export const dynamic = "force-dynamic"
export const maxDuration = 60

const headers = { "Cache-Control": "private, no-store", Vary: "Cookie, Authorization" }
const reply = (body: unknown, status = 200) => Response.json(body, { status, headers })
const CARD_SEPARATOR = "\u001e"
const UNAVAILABLE = "O Linko Ops está indisponível de momento."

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
  console.error("[linko-ops]", error)
  return reply({ error: UNAVAILABLE }, 503)
}

/** Staff the settings allow (admins only in this version); clients and other staff get 403 before anything is read. */
async function authorize(): Promise<{ ctx: AuthContext; scope: ReturnType<typeof opsScope> } | Response> {
  const ctx = await getAuthContext()
  if (!ctx) return reply({ error: "Inicie sessão para usar o Linko." }, 401)
  if (ctx.role !== "admin" && ctx.role !== "employee") return reply({ error: "Sem acesso ao Linko Ops." }, 403)
  const settings = await readLinkoOpsSettings(createAdminClient(), ctx.tenant_id)
  if (!linkoOpsUserAllowed({ ...settings, enabled: true }, ctx)) return reply({ error: "Sem acesso ao Linko Ops." }, 403)
  return { ctx, scope: opsScope(ctx) }
}

const deps = (): OpsToolDeps => ({ billing: () => loadBillingStatistics(), clients: () => getClientesAction() })

/** Ask Linko Ops. Answers as a plain-text stream; headers carry the conversation and answer ids. */
export async function POST(request: Request) {
  const body = await readBody(request)
  if (body instanceof Response) return body
  const apiKey = linkoOpsApiKey()
  if (!apiKey) return reply({ error: UNAVAILABLE }, 503)
  try {
    const auth = await authorize()
    if (auth instanceof Response) return auth
    const { ctx, scope } = auth
    const db = createAdminClient()
    const settings = await readLinkoOpsSettings(db, scope.tenant)
    const blocked = await linkoOpsBlockedReason(db, scope.tenant, ctx, settings)
    if (blocked) return reply({ error: blocked }, 503)
    const turn = await startOpsTurn(db, scope, body, settings.dailyLimit)
    const tools = OPS_TOOLS.filter(tool => linkoOpsToolAllowed(settings, ctx, tool.name))
    const payload = buildLinkoRequest({
      model: settings.model, maxTokens: LINKO_OPS_MAX_OUTPUT_TOKENS, persona: LINKO_OPS_PERSONA, knowledge: loadLinkoOpsKnowledge(),
      clientName: "", context: `Contexto: está a falar com um membro da equipa Linke (${ctx.role === "admin" ? "administrador" : "equipa"}) no painel Ops.`,
      now: new Date(), history: turn.history, question: turn.question, tools,
      disabled: LINKO_OPS_TOOLS.filter(t => !linkoOpsToolAllowed(settings, ctx, t.id)).map(t => t.label),
    })
    // Draft action cards (preparar_*): sent after the text, after a record separator, like the client Linko.
    const cards: OpsCard[] = []
    const toolDeps = { ...deps(), onCard: (card: OpsCard) => { if (cards.length < 8) cards.push(card) } }
    // Every tool runs with the caller's tenant only, and is logged (who, which tool, filters) before it runs.
    const runTool = async (name: string, input: unknown) => {
      if (!linkoOpsToolAllowed(settings, ctx, name)) return '{"erro":"Ferramenta desligada ou sem permissão."}'
      await logOpsToolCall(db, scope, turn.conversationId, name, input)
      return runOpsTool(db, { tenant: scope.tenant, user: scope.user }, name, input, toolDeps)
    }
    const events = runLinko(apiKey, payload, runTool, fetch, request.signal)
    let first: IteratorResult<LinkoStreamEvent, void>
    try { first = await events.next() } catch (error) {
      if (error instanceof LinkoUpstreamError) {
        console.error("[linko-ops] upstream", error.status, error.message)
        return reply({ error: error.status === 429 || error.status === 529 ? "O Linko Ops está com muitos pedidos. Tente daqui a um minuto." : UNAVAILABLE }, 503)
      }
      throw error
    }
    const messageId = randomUUID(), encoder = new TextEncoder()
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        let answer = "", usage: LinkoUsage | null = null
        const handle = (event: LinkoStreamEvent) => {
          if (event.type === "text") { const t = event.text.replaceAll(CARD_SEPARATOR, ""); answer += t; controller.enqueue(encoder.encode(t)) }
          else if (event.type === "done") usage = event.usage
        }
        try {
          if (!first.done) handle(first.value)
          for await (const event of events) handle(event)
        } catch (error) {
          console.error("[linko-ops] stream", error)
          controller.enqueue(encoder.encode("\n\n(A resposta foi interrompida. Tente novamente.)"))
        } finally {
          if (cards.length) controller.enqueue(encoder.encode(`${CARD_SEPARATOR}${JSON.stringify(cards)}`))
          await finishOpsTurn(db, turn, messageId, answer, usage, settings.model).catch(error => console.error("[linko-ops] save", error))
          controller.close()
        }
      },
    })
    return new Response(stream, { headers: { ...headers, "Content-Type": "text/plain; charset=utf-8", "X-Linko-Conversation": turn.conversationId, "X-Linko-Message": messageId } })
  } catch (error) { return failure(error) }
}

/** Availability and the overdue-invoices notice (plain reads, no AI). */
export async function GET() {
  try {
    const auth = await authorize()
    if (auth instanceof Response) return reply({ available: false })
    const { ctx, scope } = auth
    const db = createAdminClient()
    const settings = await readLinkoOpsSettings(db, scope.tenant)
    const blocked = linkoOpsApiKey() ? await linkoOpsBlockedReason(db, scope.tenant, ctx, settings) : UNAVAILABLE
    if (blocked) return reply({ available: false, reason: blocked })
    const notices = await opsNotices(db, scope, ctx, settings)
    return reply({ available: true, notices })
  } catch { return reply({ available: false }) }
}

type Notice = { id: string; text: string; ask: string }
/**
 * Linko Ops speaks first: what needs the team today, most urgent first. Each notice's id carries the day and the
 * count, so the widget shows it once, and again only when something changes. Clicking asks Linko to prepare the cards.
 */
async function opsNotices(db: ReturnType<typeof createAdminClient>, scope: ReturnType<typeof opsScope>, ctx: AuthContext, settings: Awaited<ReturnType<typeof readLinkoOpsSettings>>): Promise<Notice[]> {
  if (!settings.overdueNotice) return []
  const d = deps(), day = lisbonDay(), allowed = (tool: string) => linkoOpsToolAllowed(settings, ctx, tool)
  const run = (tool: string) => runOpsTool(db, scope, tool, {}, d).then(JSON.parse).catch(error => { console.error("[linko-ops] notice", tool, error); return {} })
  const [overdue, pickups, problems] = await Promise.all([
    allowed("faturas_em_atraso") ? Promise.all([d.billing(), d.clients()]).then(([b, c]) => overdueInvoices(b, c)).catch(() => null) : null,
    allowed("recolhas_pendentes") ? run("recolhas_pendentes") : null,
    allowed("envios_com_problemas") ? run("envios_com_problemas") : null,
  ])
  const notices: Notice[] = []
  const late = pickups?.dia_ja_passou?.length || 0, waiting = (pickups?.total || 0) - (pickups?.em_tratamento || 0)
  if (waiting > 0) notices.push({ id: `recolhas:${day}:${waiting}:${late}`, ask: "Prepara os cartões para agendar as recolhas pendentes.",
    text: `${waiting} ${waiting === 1 ? "pedido de recolha por agendar" : "pedidos de recolha por agendar"}${late ? ` (${late} já ${late === 1 ? "passou" : "passaram"} do dia pedido)` : ""}. Preparo o agendamento?` })
  if (overdue?.faturas) notices.push({ id: `faturas:${day}:${overdue.faturas}`, ask: "Mostra as faturas em atraso e prepara o email de cobrança do cliente mais atrasado.",
    text: `${overdue.faturas} ${overdue.faturas === 1 ? "fatura em atraso" : "faturas em atraso"}, ${overdue.total_em_divida_sem_iva} sem IVA.${overdue.mais_antiga ? ` A mais antiga: ${overdue.mais_antiga.cliente}, há ${overdue.mais_antiga.dias_de_atraso} dias.` : ""} Preparo o email de cobrança?` })
  const stuck = problems?.parados?.total || 0
  if (stuck > 0) notices.push({ id: `parados:${day}:${stuck}`, ask: "Que envios estão parados? Prepara os cartões de incidência para os mais antigos.",
    text: `${stuck} ${stuck === 1 ? "envio parado" : "envios parados"} há mais de 4 dias sem atualização. Quer que prepare as incidências?` })
  // Pickups whose day has passed come first; otherwise invoices lead.
  return late ? notices : notices.sort((a, b) => (a.id.startsWith("faturas") ? -1 : 0) - (b.id.startsWith("faturas") ? -1 : 0))
}

/** Rate an answer: { messageId, rating: 1 | -1 | 0 }. */
export async function PATCH(request: Request) {
  const body = await readBody(request)
  if (body instanceof Response) return body
  try {
    const auth = await authorize()
    if (auth instanceof Response) return auth
    await rateOpsAnswer(createAdminClient(), auth.scope, body)
    return reply({ ok: true })
  } catch (error) { return failure(error) }
}
