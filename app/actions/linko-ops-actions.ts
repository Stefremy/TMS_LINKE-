"use server"

import { createHash } from "node:crypto"
import { revalidatePath } from "next/cache"
import { requireEmployee } from "@/lib/auth/context"
import { PERMISSIONS } from "@/lib/auth/permissions"
import { createAdminClient } from "@/lib/supabase/server"
import { sendEmail } from "@/lib/email/resend"
import { getClientesAction } from "./clientes"
import { OPS_REMINDER_ACTION } from "@/lib/assistant/ops-tools"

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const esc = (v: string) => v.replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!)

/**
 * Sends the payment reminder a team member reviewed in a Linko Ops card. The recipient is always the client's own
 * billing email from the TMS (never one typed in the card). Same text on the same day is sent once.
 */
export async function sendOverdueReminderAction(input: { clientId: string; subject: string; body: string }) {
  const ctx = await requireEmployee(PERMISSIONS.finance)
  const subject = String(input?.subject || "").replace(/\s+/g, " ").trim(), body = String(input?.body || "").trim()
  if (!subject || subject.length > 200) return { success: false as const, error: "Indique um assunto (até 200 caracteres)." }
  if (!body || body.length > 5000) return { success: false as const, error: "O texto do email está vazio ou é demasiado longo." }
  const client = (await getClientesAction()).find(c => c.id === input?.clientId)
  if (!client) return { success: false as const, error: "Cliente não encontrado." }
  const to = (client.billing_email || client.email || "").trim()
  if (!EMAIL.test(to)) return { success: false as const, error: "O cliente não tem email de faturação válido. Atualize a ficha do cliente." }
  const day = new Date().toISOString().slice(0, 10)
  const key = createHash("sha256").update(`${ctx.tenant_id}:${client.id}:${day}:${subject}:${body}`).digest("hex").slice(0, 40)
  const sent = await sendEmail({
    to, subject, from: "Linke <geral@linke.pt>", idempotencyKey: `ops-reminder-${key}`,
    html: `<div style="font-family:Arial,sans-serif;font-size:14px;line-height:1.5">${esc(body).replace(/\n/g, "<br>")}</div>`,
  })
  if (!sent.success) return { success: false as const, error: "O email não foi enviado. Tente novamente daqui a pouco." }
  const { error } = await createAdminClient().from("audit_log").insert({ tenant_id: ctx.tenant_id, action: OPS_REMINDER_ACTION,
    details: { client_id: client.id, to, subject, body, sent_by: ctx.user.id, sent_by_email: ctx.user.email || null } })
  if (error) console.error("[linko-ops] reminder log", error.message)
  revalidatePath("/ops/faturacao")
  return { success: true as const, to }
}
