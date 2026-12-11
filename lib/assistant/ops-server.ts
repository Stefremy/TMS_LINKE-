import "server-only"
import type { SupabaseClient } from "@supabase/supabase-js"
import type { AuthContext } from "@/lib/auth/context"
import { ClientMessageError } from "@/lib/client-messages/types"
import { LINKO_HISTORY_MESSAGES } from "./config"
import { linkoQuestion } from "./server"
import type { LinkoTurn, LinkoUsage } from "./anthropic"

/** Linko Ops conversations: same flow as the client Linko, in their own tables (ops_assistant_*). */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const DAY_MS = 24 * 60 * 60 * 1000

export type OpsScope = { tenant: string; user: string }
export type OpsTurnStart = { scope: OpsScope; conversationId: string; history: LinkoTurn[]; question: string }

/** Staff only (the route checks admin/permissions before); clients never reach this. */
export function opsScope(ctx: AuthContext | null): OpsScope {
  if (!ctx?.user?.id || !ctx.tenant_id) throw new ClientMessageError("Inicie sessão para usar o Linko.", 401)
  if (ctx.role !== "admin" && ctx.role !== "employee") throw new ClientMessageError("Sem acesso ao Linko Ops.", 403)
  return { tenant: ctx.tenant_id, user: String(ctx.user.id) }
}

export async function startOpsTurn(db: SupabaseClient, scope: OpsScope, input: Record<string, unknown>, dailyLimit: number, now = new Date()): Promise<OpsTurnStart> {
  const question = linkoQuestion(input.message)
  const { count, error: countError } = await db.from("ops_assistant_messages").select("id", { count: "exact", head: true })
    .eq("tenant_id", scope.tenant).eq("user_id", scope.user).eq("role", "user").gte("created_at", new Date(now.getTime() - DAY_MS).toISOString())
  if (countError) throw new ClientMessageError("O Linko Ops está indisponível de momento.", 503)
  if ((count ?? 0) >= dailyLimit) throw new ClientMessageError("Atingiu o limite diário de perguntas ao Linko Ops.", 429)

  let conversationId = typeof input.conversationId === "string" && UUID.test(input.conversationId) ? input.conversationId : ""
  let history: LinkoTurn[] = []
  if (conversationId) {
    const { data } = await db.from("ops_assistant_conversations").select("id").eq("id", conversationId).eq("tenant_id", scope.tenant).eq("user_id", scope.user).maybeSingle()
    if (!data) conversationId = ""
  }
  if (conversationId) {
    const { data } = await db.from("ops_assistant_messages").select("role, body").eq("conversation_id", conversationId).order("created_at", { ascending: false }).limit(LINKO_HISTORY_MESSAGES)
    history = ((data ?? []) as { role: "user" | "assistant"; body: string }[]).reverse().map(row => ({ role: row.role, content: row.body }))
  } else {
    const { data, error } = await db.from("ops_assistant_conversations").insert({ tenant_id: scope.tenant, user_id: scope.user }).select("id").single()
    if (error || !data) throw new ClientMessageError("O Linko Ops está indisponível de momento.", 503)
    conversationId = String((data as { id: string }).id)
  }
  const { error } = await db.from("ops_assistant_messages").insert({ tenant_id: scope.tenant, conversation_id: conversationId, user_id: scope.user, role: "user", body: question })
  if (error) throw new ClientMessageError("O Linko Ops está indisponível de momento.", 503)
  return { scope, conversationId, history, question }
}

export async function finishOpsTurn(db: SupabaseClient, turn: OpsTurnStart, messageId: string, answer: string, usage: LinkoUsage | null, model: string) {
  const body = answer.trim().slice(0, 12000)
  if (!body) return
  await db.from("ops_assistant_messages").insert({
    id: messageId, tenant_id: turn.scope.tenant, conversation_id: turn.conversationId, user_id: turn.scope.user, role: "assistant", body, model,
    input_tokens: usage?.inputTokens ?? null, output_tokens: usage?.outputTokens ?? null, cache_read_tokens: usage?.cacheReadTokens ?? null, cache_write_tokens: usage?.cacheWriteTokens ?? null,
  })
  await db.from("ops_assistant_conversations").update({ updated_at: new Date().toISOString() }).eq("id", turn.conversationId).eq("tenant_id", turn.scope.tenant)
}

export async function rateOpsAnswer(db: SupabaseClient, scope: OpsScope, input: Record<string, unknown>) {
  const id = String(input.messageId || ""), rating = Number(input.rating)
  if (!UUID.test(id) || ![-1, 0, 1].includes(rating)) throw new ClientMessageError("Pedido inválido.", 400)
  const { error } = await db.from("ops_assistant_messages").update({ rating: rating || null })
    .eq("id", id).eq("tenant_id", scope.tenant).eq("user_id", scope.user).eq("role", "assistant")
  if (error) throw new ClientMessageError("Não foi possível guardar a avaliação.", 503)
}

/** Every tool call, with who asked and the filters, in the audit log (no results: they may hold personal data). */
export async function logOpsToolCall(db: SupabaseClient, scope: OpsScope, conversationId: string, tool: string, input: unknown) {
  const filters = JSON.stringify(input ?? {}).slice(0, 2000)
  const { error } = await db.from("audit_log").insert({ tenant_id: scope.tenant, user_id: scope.user, action: "ops_linko_tool", details: { user_id: scope.user, conversation_id: conversationId, tool, input: filters } })
  if (error) console.error("[linko-ops] audit", error.message)
}
