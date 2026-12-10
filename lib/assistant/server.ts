import "server-only"
import type { SupabaseClient } from "@supabase/supabase-js"
import type { AuthContext } from "@/lib/auth/context"
import { authorizeMessageClient } from "@/lib/client-messages/server"
import { ClientMessageError } from "@/lib/client-messages/types"
import { LINKO_HISTORY_MESSAGES, LINKO_MAX_QUESTION_CHARS } from "./config"
import type { LinkoTurn, LinkoUsage } from "./anthropic"

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const DAY_MS = 24 * 60 * 60 * 1000

export type LinkoScope = { tenant: string; client: string; user: string }
export type LinkoTurnStart = { scope: LinkoScope; conversationId: string; history: LinkoTurn[]; question: string }

export function linkoQuestion(value: unknown): string {
  const question = typeof value === "string" ? value.replace(/\s+\n/g, "\n").trim() : ""
  if (!question) throw new ClientMessageError("Escreva uma pergunta.", 400)
  if (question.length > LINKO_MAX_QUESTION_CHARS) throw new ClientMessageError(`A pergunta é demasiado longa (máximo ${LINKO_MAX_QUESTION_CHARS} caracteres).`, 400)
  return question
}

/** Authorizes, applies the daily limit, finds or opens the conversation and stores the question. */
/** `dailyLimit` may be a function of the scope: it runs before anything is stored and can refuse the turn (settings, budget). */
export async function startLinkoTurn(db: SupabaseClient, ctx: AuthContext | null, input: Record<string, unknown>, limitFor: number | ((scope: LinkoScope) => Promise<number>), now = new Date()): Promise<LinkoTurnStart> {
  const scope = await authorizeMessageClient(db, ctx, String(input.clientId || ""))
  const question = linkoQuestion(input.message)
  const dailyLimit = typeof limitFor === "number" ? limitFor : await limitFor(scope)

  const since = new Date(now.getTime() - DAY_MS).toISOString()
  const { count, error: countError } = await db.from("assistant_messages").select("id", { count: "exact", head: true })
    .eq("tenant_id", scope.tenant).eq("user_id", scope.user).eq("role", "user").gte("created_at", since)
  if (countError) throw new ClientMessageError("O Linko está indisponível de momento.", 503)
  if ((count ?? 0) >= dailyLimit) {
    throw new ClientMessageError("Atingiu o limite de perguntas ao Linko nas últimas 24 horas. Para mais ajuda, fale com a equipa Linke.", 429)
  }

  let conversationId = typeof input.conversationId === "string" && UUID.test(input.conversationId) ? input.conversationId : ""
  let history: LinkoTurn[] = []
  if (conversationId) {
    const { data: conversation } = await db.from("assistant_conversations").select("id")
      .eq("id", conversationId).eq("tenant_id", scope.tenant).eq("client_id", scope.client).eq("user_id", scope.user).maybeSingle()
    if (!conversation) conversationId = ""
  }
  if (conversationId) {
    const { data } = await db.from("assistant_messages").select("role, body")
      .eq("conversation_id", conversationId).order("created_at", { ascending: false }).limit(LINKO_HISTORY_MESSAGES)
    history = ((data ?? []) as { role: "user" | "assistant"; body: string }[]).reverse().map(row => ({ role: row.role, content: row.body }))
  } else {
    const { data, error } = await db.from("assistant_conversations")
      .insert({ tenant_id: scope.tenant, client_id: scope.client, user_id: scope.user }).select("id").single()
    if (error || !data) throw new ClientMessageError("O Linko está indisponível de momento.", 503)
    conversationId = String((data as { id: string }).id)
  }

  const { error } = await db.from("assistant_messages").insert({
    tenant_id: scope.tenant, conversation_id: conversationId, client_id: scope.client, user_id: scope.user, role: "user", body: question,
  })
  if (error) throw new ClientMessageError("O Linko está indisponível de momento.", 503)
  return { scope, conversationId, history, question }
}

export async function finishLinkoTurn(db: SupabaseClient, turn: LinkoTurnStart, messageId: string, answer: string, usage: LinkoUsage | null, model: string) {
  const body = answer.trim().slice(0, 8000)
  if (!body) return
  await db.from("assistant_messages").insert({
    id: messageId, tenant_id: turn.scope.tenant, conversation_id: turn.conversationId, client_id: turn.scope.client, user_id: turn.scope.user,
    role: "assistant", body, model,
    input_tokens: usage?.inputTokens ?? null, output_tokens: usage?.outputTokens ?? null,
    cache_read_tokens: usage?.cacheReadTokens ?? null, cache_write_tokens: usage?.cacheWriteTokens ?? null,
  })
  await db.from("assistant_conversations").update({ updated_at: new Date().toISOString() }).eq("id", turn.conversationId)
}

/** 👍 (1), 👎 (-1) or undo (0) on one of the user's own Linko answers; or marks a hand-off to the team. */
export async function updateLinkoFeedback(db: SupabaseClient, ctx: AuthContext | null, input: Record<string, unknown>) {
  if (!ctx?.user?.id || !ctx.tenant_id) throw new ClientMessageError("Inicie sessão para usar o Linko.", 401)
  const user = String(ctx.user.id)
  if (input.action === "handoff") {
    const id = String(input.conversationId || "")
    if (!UUID.test(id)) return
    await db.from("assistant_conversations").update({ handed_off_at: new Date().toISOString() })
      .eq("id", id).eq("tenant_id", ctx.tenant_id).eq("user_id", user).is("handed_off_at", null)
    return
  }
  const id = String(input.messageId || "")
  const rating = Number(input.rating)
  if (!UUID.test(id) || ![-1, 0, 1].includes(rating)) throw new ClientMessageError("Pedido inválido.", 400)
  const { error } = await db.from("assistant_messages").update({ rating: rating || null })
    .eq("id", id).eq("tenant_id", ctx.tenant_id).eq("user_id", user).eq("role", "assistant")
  if (error) throw new ClientMessageError("Não foi possível guardar a avaliação.", 503)
}

/** Linko conversations hold personal data (names, addresses, tracking codes): kept 12 months, then deleted. */
export const LINKO_RETENTION_MONTHS = 12
export function linkoRetentionCutoff(now = new Date()) {
  const cutoff = new Date(now)
  cutoff.setUTCMonth(cutoff.getUTCMonth() - LINKO_RETENTION_MONTHS)
  return cutoff.toISOString()
}
/** Deletes messages older than the cutoff, then conversations with no activity since (their messages go by cascade). */
export async function purgeOldLinkoConversations(db: SupabaseClient, now = new Date()) {
  const cutoff = linkoRetentionCutoff(now)
  const messages = await db.from("assistant_messages").delete({ count: "exact" }).lt("created_at", cutoff)
  if (messages.error) throw new Error("Não foi possível apagar mensagens antigas do Linko.")
  const conversations = await db.from("assistant_conversations").delete({ count: "exact" }).lt("updated_at", cutoff)
  if (conversations.error) throw new Error("Não foi possível apagar conversas antigas do Linko.")
  return { cutoff, messages: messages.count || 0, conversations: conversations.count || 0 }
}
