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

type Out = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any -- tool JSON, read defensively below
const names = (list: Out[] | undefined, fmt: (c: Out) => string) => (list || []).map(fmt).join("; ") || "—"

/** The Monday summary for management, from the same read-only tools (last week vs the week before). Pure over the tool outputs. */
export function opsWeeklySummaryText(a: Out, m: Out, h: Out, k: Out) {
  const t = a.total || {}, p = a.periodo_anterior || {}
  return [
    `📊 Resumo semanal do Linko Ops, ${a.periodo ?? "semana passada"}:`,
    `• Faturado: ${t.faturado_sem_iva ?? "0,00 €"} sem IVA, ${t.envios ?? 0} envios, ${t.clientes_ativos ?? 0} clientes (semana anterior: ${p.faturado_sem_iva ?? "0,00 €"}, ${p.envios ?? 0} envios${p.variacao_faturado ? `, ${p.variacao_faturado}` : ""})`,
    `• Margem: ${t.margem_sem_iva ?? "0,00 €"} (${t.margem_pct ?? "0 %"})`,
    `• Por transportadora: ${names(m.por_transportadora, c => `${c.nome} ${c.margem_sem_iva} (${c.margem_pct}, ${c.envios} envios)`)}`,
    `• Top 5 clientes: ${names((a.mais_envios || []).slice(0, 5), c => `${c.cliente} (${c.envios} envios, ${c.faturado_sem_iva})`)}`,
    `• Caíram: ${names(a.cairam, c => `${c.cliente} (${c.periodo_anterior} → ${c.envios})`)}`,
    `• No vermelho (${h.totais?.vermelho ?? 0}): ${names((h.vermelho || []).slice(0, 5), c => `${c.cliente}: ${(c.motivos || []).join(", ")}`)}`,
    `• Controlo de custos: ${k.abaixo_do_custo?.total ?? 0} abaixo do custo${k.abaixo_do_custo?.total ? ` (perda ${k.abaixo_do_custo.perda_sem_iva})` : ""}, ${k.sem_custo_registado?.total ?? 0} sem custo, ${k.preco_alterado_a_mao?.total ?? 0} com preço alterado à mão, ${k.fora_da_tabela?.total ?? 0} fora da tabela`,
    "Detalhes: pergunte ao Linko Ops no /ops (ex.: «controlo de custos da semana passada»).",
  ].join("\n")
}

/** Runs `post` for every company with the summary on, posting its text in the team chat «geral». Never emails. */
async function postSummaries(db: SupabaseClient, now: Date, wanted: (s: ReturnType<typeof normalizeLinkoOpsSettings>) => boolean,
  build: (run: (tool: string, input?: object) => Promise<Out>) => Promise<string>) {
  const { data, error } = await db.from("audit_log").select("tenant_id, details").eq("action", "linko_ops_settings")
  if (error) throw new Error("settings lookup failed")
  let posted = 0
  for (const row of data || []) {
    const settings = normalizeLinkoOpsSettings(row.details)
    const sender = settings.dailySummary.senderId
    if (!settings.enabled || !wanted(settings) || settings.dailySummary.channel !== "chat" || !sender) continue
    const tenant = row.tenant_id as string
    let cached: Promise<Cliente[]> | undefined
    const clients = () => (cached ??= loadOpsClients(db, tenant))
    const deps: OpsToolDeps = { clients, billing: () => loadBillingStatisticsForTenant(tenant, clients), now }
    const scope = { tenant, user: sender }
    const run = async (tool: string, input: object = {}) => JSON.parse(await runOpsTool(db, scope, tool, input, deps).catch(() => "{}"))
    const { error: insertError } = await db.from("team_chat_messages").insert({
      tenant_id: tenant, sender_id: sender, recipient_id: null, sender_name: "Linko", sender_avatar_url: "/linko/linko-acordado.jpg",
      body: await build(run), client_message_id: randomUUID(),
    })
    if (insertError) throw new Error("team chat insert failed")
    posted++
  }
  return { posted }
}

export function postOpsDailySummaries(db: SupabaseClient, now = new Date()) {
  const day = new Intl.DateTimeFormat("pt-PT", { dateStyle: "full", timeZone: "Europe/Lisbon" }).format(now)
  return postSummaries(db, now, s => s.dailySummary.enabled, async run => {
    const [o, p, r, s] = await Promise.all(["faturas_em_atraso", "envios_com_problemas", "recolhas_pendentes", "lojas_sem_sincronizar"].map(t => run(t)))
    return opsSummaryText(day, o, p, r, s)
  })
}

export function postOpsWeeklySummaries(db: SupabaseClient, now = new Date()) {
  const week = { periodo: "semana_passada" }
  return postSummaries(db, now, s => s.dailySummary.weekly, async run => {
    const [a, m, h, k] = await Promise.all([run("analise_clientes", week), run("margem_transportadoras", week), run("saude_clientes"), run("controlo_custos", week)])
    return opsWeeklySummaryText(a, m, h, k)
  })
}
