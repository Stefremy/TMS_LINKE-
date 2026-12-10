"use server"

import { revalidatePath } from "next/cache"
import { requireAdmin } from "@/lib/auth/context"
import { createAdminClient } from "@/lib/supabase/server"
import { linkoApiKey } from "@/lib/assistant/config"
import {
  LINKO_CAPABILITIES, LINKO_MODELS, linkoCostUsd, linkoMonthStart, readLinkoAnswers, readLinkoSettings, saveLinkoSettings, type LinkoSettings,
} from "@/lib/assistant/settings"

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const lisbonDay = (iso: string) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Lisbon" }).format(new Date(iso))

export type LinkoAdminData = Awaited<ReturnType<typeof getLinkoAdminAction>>

/** Everything the Ops › Configurações › Linko page shows. Admins only: conversations contain client data. */
export async function getLinkoAdminAction() {
  const ctx = await requireAdmin()
  const db = createAdminClient(), tenant = ctx.tenant_id
  const now = new Date(), monthStart = linkoMonthStart(now)
  const previousStart = linkoMonthStart(new Date(new Date(monthStart).getTime() - 24 * 60 * 60 * 1000))
  const settings = await readLinkoSettings(db, tenant)

  const [clientsResult, month, previous, sinceCredit, handoffs, negatives] = await Promise.all([
    db.from("clients").select("id, name").eq("tenant_id", tenant).order("name").limit(5000),
    readLinkoAnswers(db, tenant, monthStart),
    readLinkoAnswers(db, tenant, previousStart, monthStart),
    settings.credit ? readLinkoAnswers(db, tenant, settings.credit.setAt) : Promise.resolve([]),
    db.from("assistant_conversations").select("id, client_id, handed_off_at").eq("tenant_id", tenant).not("handed_off_at", "is", null)
      .order("handed_off_at", { ascending: false }).limit(20),
    db.from("assistant_messages").select("id, conversation_id, client_id, body, created_at").eq("tenant_id", tenant).eq("role", "assistant").eq("rating", -1)
      .order("created_at", { ascending: false }).limit(20),
  ])
  if (clientsResult.error || handoffs.error || negatives.error) throw new Error("Não foi possível carregar os dados do Linko.")
  const clients = (clientsResult.data || []) as { id: string; name: string | null }[]
  const nameOf = new Map(clients.map(c => [c.id, c.name || "Cliente"]))
  const cost = (rows: typeof month) => rows.reduce((sum, row) => sum + linkoCostUsd(row), 0)

  const days = new Map<string, { questions: number; cost: number }>()
  const byClient = new Map<string, { questions: number; cost: number }>()
  for (const row of month) {
    const c = linkoCostUsd(row), day = lisbonDay(row.created_at)
    const d = days.get(day) || { questions: 0, cost: 0 }; d.questions++; d.cost += c; days.set(day, d)
    const k = byClient.get(row.client_id) || { questions: 0, cost: 0 }; k.questions++; k.cost += c; byClient.set(row.client_id, k)
  }
  const { count: monthHandoffs } = await db.from("assistant_conversations").select("id", { count: "exact", head: true })
    .eq("tenant_id", tenant).gte("handed_off_at", monthStart)

  return {
    settings,
    models: LINKO_MODELS.map(m => ({ id: m.id, label: m.label })),
    capabilities: LINKO_CAPABILITIES.map(c => ({ id: c.id, label: c.label })),
    clients: clients.map(c => ({ id: c.id, name: c.name || "Cliente" })),
    apiKeyConfigured: Boolean(linkoApiKey()),
    usage: {
      monthStart, month: { answers: month.length, users: new Set(month.map(r => r.user_id)).size, clients: byClient.size, costUsd: cost(month),
        up: month.filter(r => r.rating === 1).length, down: month.filter(r => r.rating === -1).length, handoffs: monthHandoffs || 0 },
      previousMonthCostUsd: cost(previous),
      creditRemainingUsd: settings.credit ? settings.credit.balanceUsd - cost(sinceCredit) : null,
      byDay: [...days].map(([day, v]) => ({ day, ...v })).sort((a, b) => b.day.localeCompare(a.day)),
      topClients: [...byClient].map(([id, v]) => ({ id, name: nameOf.get(id) || "Cliente", ...v })).sort((a, b) => b.cost - a.cost).slice(0, 10),
    },
    review: {
      negatives: (negatives.data || []).map(m => ({ conversationId: m.conversation_id as string, client: nameOf.get(m.client_id as string) || "Cliente", at: m.created_at as string, answer: String(m.body).slice(0, 300) })),
      handoffs: (handoffs.data || []).map(c => ({ conversationId: c.id as string, client: nameOf.get(c.client_id as string) || "Cliente", at: c.handed_off_at as string })),
    },
  }
}

export async function saveLinkoSettingsAction(input: LinkoSettings) {
  const ctx = await requireAdmin()
  try {
    const settings = await saveLinkoSettings(createAdminClient(), ctx.tenant_id, input, ctx.user.id)
    revalidatePath("/ops/configuracao/linko")
    return { success: true as const, settings }
  } catch (error) { return { success: false as const, error: error instanceof Error ? error.message : "Não foi possível guardar." } }
}

export async function getLinkoConversationAction(conversationId: string) {
  const ctx = await requireAdmin()
  if (!UUID.test(conversationId)) throw new Error("Conversa inválida.")
  const { data, error } = await createAdminClient().from("assistant_messages").select("role, body, created_at, rating")
    .eq("tenant_id", ctx.tenant_id).eq("conversation_id", conversationId).order("created_at").limit(200)
  if (error) throw new Error("Não foi possível abrir a conversa.")
  return (data || []) as { role: "user" | "assistant"; body: string; created_at: string; rating: number | null }[]
}
