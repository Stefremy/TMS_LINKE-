"use server"

import { revalidatePath } from "next/cache"
import { requireAdmin } from "@/lib/auth/context"
import { createAdminClient } from "@/lib/supabase/server"
import { linkoOpsApiKey } from "@/lib/assistant/config"
import { LINKO_MODELS, linkoCostUsd, linkoMonthStart } from "@/lib/assistant/settings"
import { LINKO_OPS_TOOLS, readLinkoOpsAnswers, readLinkoOpsSettings, saveLinkoOpsSettings, type LinkoOpsSettings } from "@/lib/assistant/ops-settings"

export type LinkoOpsAdminData = Awaited<ReturnType<typeof getLinkoOpsAdminAction>>

/** The «Linko Ops» section of Ops › Configurações › Linko. Admins only. Usage and cost are Linko Ops' own. */
export async function getLinkoOpsAdminAction() {
  const ctx = await requireAdmin()
  const db = createAdminClient(), tenant = ctx.tenant_id
  const monthStart = linkoMonthStart()
  const previousStart = linkoMonthStart(new Date(new Date(monthStart).getTime() - 24 * 60 * 60 * 1000))
  const [settings, month, previous] = await Promise.all([
    readLinkoOpsSettings(db, tenant),
    readLinkoOpsAnswers(db, tenant, monthStart).catch(() => []),
    readLinkoOpsAnswers(db, tenant, previousStart, monthStart).catch(() => []),
  ])
  const cost = (rows: typeof month) => rows.reduce((sum, row) => sum + linkoCostUsd(row), 0)
  return {
    settings,
    models: LINKO_MODELS.map(m => ({ id: m.id, label: m.label })),
    tools: LINKO_OPS_TOOLS.map(t => ({ id: t.id, label: t.label })),
    apiKeyConfigured: Boolean(linkoOpsApiKey()),
    usage: { answers: month.length, users: new Set(month.map(r => r.user_id)).size, costUsd: cost(month), previousMonthCostUsd: cost(previous),
      up: month.filter(r => r.rating === 1).length, down: month.filter(r => r.rating === -1).length },
  }
}

export async function saveLinkoOpsSettingsAction(input: LinkoOpsSettings) {
  const ctx = await requireAdmin()
  try {
    const settings = await saveLinkoOpsSettings(createAdminClient(), ctx.tenant_id, input, ctx.user.id)
    revalidatePath("/ops/configuracao/linko")
    return { success: true as const, settings }
  } catch (error) { return { success: false as const, error: error instanceof Error ? error.message : "Não foi possível guardar." } }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const PAGE = 30
/** Linko Ops conversations, newest first, with who asked, the first question and the ratings. Admins only. */
export async function listLinkoOpsConversationsAction(input: { page?: number } = {}) {
  const ctx = await requireAdmin()
  const page = Number.isInteger(input.page) && input.page! >= 0 && input.page! <= 10000 ? input.page! : 0
  const db = createAdminClient()
  const { data, count, error } = await db.from("ops_assistant_conversations").select("id, user_id, updated_at", { count: "exact" })
    .eq("tenant_id", ctx.tenant_id).order("updated_at", { ascending: false }).range(page * PAGE, (page + 1) * PAGE - 1)
  if (error) throw new Error("Não foi possível carregar as conversas.")
  const rows = (data || []) as { id: string; user_id: string; updated_at: string }[]
  if (!rows.length) return { conversations: [], total: count || 0, page, pageSize: PAGE }
  const [messages, members] = await Promise.all([
    db.from("ops_assistant_messages").select("conversation_id, role, body, rating").eq("tenant_id", ctx.tenant_id).in("conversation_id", rows.map(r => r.id)).order("created_at").limit(5000),
    db.from("team_chat_members").select("user_id, name").eq("tenant_id", ctx.tenant_id).in("user_id", [...new Set(rows.map(r => r.user_id))]),
  ])
  if (messages.error) throw new Error("Não foi possível carregar as conversas.")
  const names = new Map(((members.data || []) as { user_id: string; name: string | null }[]).map(m => [m.user_id, m.name || "Equipa"]))
  const list = (messages.data || []) as { conversation_id: string; role: string; body: string; rating: number | null }[]
  return {
    conversations: rows.map(r => {
      const mine = list.filter(m => m.conversation_id === r.id)
      return { id: r.id, user: names.get(r.user_id) || "Equipa", at: r.updated_at, questions: mine.filter(m => m.role === "user").length,
        up: mine.filter(m => m.rating === 1).length, down: mine.filter(m => m.rating === -1).length, preview: String(mine.find(m => m.role === "user")?.body || "").slice(0, 160) }
    }),
    total: count || 0, page, pageSize: PAGE,
  }
}

export async function getLinkoOpsConversationAction(conversationId: string) {
  const ctx = await requireAdmin()
  if (!UUID.test(conversationId)) throw new Error("Conversa inválida.")
  const { data, error } = await createAdminClient().from("ops_assistant_messages").select("role, body, created_at, rating")
    .eq("tenant_id", ctx.tenant_id).eq("conversation_id", conversationId).order("created_at").limit(200)
  if (error) throw new Error("Não foi possível abrir a conversa.")
  return (data || []) as { role: "user" | "assistant"; body: string; created_at: string; rating: number | null }[]
}
