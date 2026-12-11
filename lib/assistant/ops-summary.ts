import "server-only"
import { randomUUID } from "node:crypto"
import type { SupabaseClient } from "@supabase/supabase-js"
import type { Cliente } from "@/app/ops/entidades/clientes/types"
import { loadBillingStatisticsForTenant } from "@/lib/billing/statistics-data"
import { runOpsTool, type OpsToolDeps } from "./ops-tools"
import { normalizeLinkoOpsSettings } from "./ops-settings"

/** What to ask Linko Ops next: it prepares the cards, a person confirms. */
function suggestions(o: { faturas?: number }, p: { parados?: { total: number } }, r: { total?: number }) {
  const asks = [r.total ? "«Prepara as recolhas»" : "", o.faturas ? "«Prepara o email de cobrança»" : "", p.parados?.total ? "«Prepara as incidências»" : ""].filter(Boolean)
  return asks.length ? [`Ações sugeridas, peça ao Linko Ops no /ops: ${asks.join(", ")}.`] : ["Nada urgente hoje. 👍"]
}

/** The 9:00 summary text from the same read-only tools Linko Ops uses. Pure over the tool outputs. */
export function opsSummaryText(day: string, o: { faturas?: number; total_em_divida_sem_iva?: string }, p: { incidencias_e_devolucoes_30_dias?: { total: number }; parados?: { total: number } },
  r: { total?: number; dia_ja_passou?: unknown[] }, s: { lojas?: unknown[] }) {
  return [
    `☀️ Bom dia! Resumo do Linko Ops, ${day}:`,
    `• Faturas em atraso: ${o.faturas ?? 0}${o.faturas ? ` (${o.total_em_divida_sem_iva} sem IVA)` : ""}`,
    `• Incidências e devoluções (30 dias): ${p.incidencias_e_devolucoes_30_dias?.total ?? 0}`,
    `• Envios parados há mais de 4 dias: ${p.parados?.total ?? 0}`,
    `• Recolhas pendentes: ${r.total ?? 0}${r.dia_ja_passou?.length ? ` (${r.dia_ja_passou.length} com o dia já passado)` : ""}`,
    `• Lojas online com erro na importação: ${s.lojas?.length ?? 0}`,
    ...suggestions(o, p, r),
  ].join("\n")
}

/**
 * Clients without a session (cron): the clients table only has id and name; the profile (names, emails, phones,
 * active flag) lives in audit_log client_data, newest first, like app/actions/clientes.ts. Deleted clients are left out.
 */
export async function loadOpsClients(db: SupabaseClient, tenant: string): Promise<Cliente[]> {
  const registry: { id: string; name: string | null }[] = [], profiles: { action: string; details: Record<string, unknown> }[] = []
  for (let o = 0; ; o += 1000) {
    const { data, error } = await db.from("clients").select("id, name").eq("tenant_id", tenant).order("id").range(o, o + 999)
    if (error) throw new Error("clients lookup failed")
    registry.push(...(data || [])); if (!data || data.length < 1000) break
  }
  for (let o = 0; ; o += 1000) {
    const { data, error } = await db.from("audit_log").select("action, details").eq("tenant_id", tenant).in("action", ["client_data", "deleted_client"])
      .order("created_at", { ascending: false }).order("id").range(o, o + 999)
    if (error) throw new Error("client profiles lookup failed")
    profiles.push(...((data || []) as typeof profiles)); if (!data || data.length < 1000) break
  }
  const deleted = new Set(profiles.filter(p => p.action === "deleted_client").map(p => String(p.details?.id)))
  const latest = new Map<string, Record<string, unknown>>()
  for (const p of profiles) { const id = String(p.details?.id || ""); if (p.action === "client_data" && id && !latest.has(id)) latest.set(id, p.details) }
  return registry.filter(r => !deleted.has(r.id)).map(r => {
    const d = latest.get(r.id) || {}
    return { ...d, id: r.id, short_name: r.name || String(d.short_name || "Cliente"), legal_name: String(d.legal_name || r.name || "") } as Cliente
  })
}

/** Posts the summary in the team chat «geral» for every company that turned it on. Never emails. */
export async function postOpsDailySummaries(db: SupabaseClient, now = new Date()) {
  const { data, error } = await db.from("audit_log").select("tenant_id, details").eq("action", "linko_ops_settings")
  if (error) throw new Error("settings lookup failed")
  const day = new Intl.DateTimeFormat("pt-PT", { dateStyle: "full", timeZone: "Europe/Lisbon" }).format(now)
  let posted = 0
  for (const row of data || []) {
    const settings = normalizeLinkoOpsSettings(row.details)
    const sender = settings.dailySummary.senderId
    if (!settings.enabled || !settings.dailySummary.enabled || settings.dailySummary.channel !== "chat" || !sender) continue
    const tenant = row.tenant_id as string
    const clients = () => loadOpsClients(db, tenant)
    const deps: OpsToolDeps = { clients, billing: () => loadBillingStatisticsForTenant(tenant, clients), now }
    const scope = { tenant, user: sender }
    const run = async (tool: string) => JSON.parse(await runOpsTool(db, scope, tool, {}, deps).catch(() => "{}"))
    const [o, p, r, s] = await Promise.all(["faturas_em_atraso", "envios_com_problemas", "recolhas_pendentes", "lojas_sem_sincronizar"].map(run))
    const { error: insertError } = await db.from("team_chat_messages").insert({
      tenant_id: tenant, sender_id: sender, recipient_id: null, sender_name: "Linko", sender_avatar_url: "/linko/linko-acordado.jpg",
      body: opsSummaryText(day, o, p, r, s), client_message_id: randomUUID(),
    })
    if (insertError) throw new Error("team chat insert failed")
    posted++
  }
  return { posted }
}
