"use server"
import { createAdminClient } from "@/lib/supabase/server"
import { requireEmployee } from "@/lib/auth/context"
import { revalidatePath } from "next/cache"
import { errorMessage } from "@/lib/errors"

export type SaftSentRecord = { period: string; sentAt: string; sentBy: string; email: string }

const PERMISSION = "Faturação & Contas Correntes"
const ACTION = "saft_sent"

/** One record per "Já enviei": which month, who, when and to which accountant email. */
export async function getSaftHistoryAction(): Promise<SaftSentRecord[]> {
  const ctx = await requireEmployee(PERMISSION)
  const { data, error } = await createAdminClient().from("audit_log").select("details, created_at")
    .eq("tenant_id", ctx.tenant_id).eq("action", ACTION).order("created_at", { ascending: false }).limit(60)
  if (error) throw error
  return (data || []).map(row => {
    const d = (row.details || {}) as Partial<SaftSentRecord>
    return { period: String(d.period || ""), sentAt: row.created_at, sentBy: String(d.sentBy || "—"), email: String(d.email || "") }
  })
}

export async function markSaftSentAction(period: string, email: string): Promise<{ success: boolean; error?: string }> {
  const ctx = await requireEmployee(PERMISSION)
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) return { success: false, error: "Mês inválido." }
  const sentBy = String(ctx.user.user_metadata?.full_name || ctx.user.user_metadata?.name || ctx.user.email || "—")
  const { error } = await createAdminClient().from("audit_log").insert({
    tenant_id: ctx.tenant_id, user_id: ctx.user.id, action: ACTION,
    details: { period, sentBy, email: email.trim().toLowerCase().slice(0, 254) },
  })
  if (error) return { success: false, error: errorMessage(error) || "Não foi possível registar o envio." }
  revalidatePath("/ops/faturacao/contas-corrente")
  return { success: true }
}
