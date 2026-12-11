import "server-only"
import { createHash } from "node:crypto"
import type { SupabaseClient } from "@supabase/supabase-js"
import { PERMISSIONS } from "@/lib/auth/permissions"
import { LINKO_MODELS, linkoCostUsd, linkoMonthStart, type LinkoModelId, type LinkoUsageRow } from "./settings"

/**
 * Linko Ops settings (Ops › Configurações › Linko › Linko Ops). One audit_log row per company,
 * separate from the client Linko: own switch, model, limits, budget and tools.
 */
export const LINKO_OPS_TOOLS = [
  { id: "faturas_em_atraso", label: "Faturas em atraso", permission: PERMISSIONS.finance },
  { id: "procurar_envio", label: "Procurar envio", permission: PERMISSIONS.shipments },
  { id: "envios_com_problemas", label: "Envios com problemas (incidências e parados)", permission: PERMISSIONS.shipments },
  { id: "recolhas_pendentes", label: "Recolhas pendentes", permission: PERMISSIONS.pickups },
  { id: "lojas_sem_sincronizar", label: "Lojas online com erros", permission: PERMISSIONS.integrations },
  { id: "resumo_cliente", label: "Resumo de um cliente", permission: PERMISSIONS.clients },
  { id: "analise_clientes", label: "Análise de clientes (melhores, crescimento, devoluções, margem)", permission: PERMISSIONS.reports },
  { id: "calendario", label: "Calendário da equipa (eventos e feriados)", permission: null },
  { id: "saude_clientes", label: "Saúde dos clientes (semáforo, quem ligar)", permission: PERMISSIONS.reports },
  { id: "margem_transportadoras", label: "Margem por transportadora e zona", permission: PERMISSIONS.reports },
  { id: "controlo_custos", label: "Controlo de custos (abaixo do custo, sem custo, fora da tabela)", permission: PERMISSIONS.reports },
  { id: "preparar_email_cobranca", label: "Preparar email de cobrança (a equipa revê e envia)", permission: PERMISSIONS.finance },
  { id: "preparar_recolha", label: "Preparar agendamento de recolhas (abre o formulário preenchido)", permission: PERMISSIONS.pickups },
  { id: "preparar_incidencia", label: "Preparar marcação de envios parados como Incidência (a equipa confirma)", permission: PERMISSIONS.shipments },
  { id: "consultar_dados", label: "Consultar dados (tabelas aprovadas, só leitura)", permission: PERMISSIONS.all },
] as const
export type LinkoOpsToolId = (typeof LINKO_OPS_TOOLS)[number]["id"]

export type LinkoOpsSettings = {
  enabled: boolean
  model: LinkoModelId
  dailyLimit: number
  monthlyBudgetUsd: number | null
  /** "admins": only administrators (this version). "staff": staff too, each tool needing its Ops permission. */
  access: "admins" | "staff"
  tools: Record<LinkoOpsToolId, boolean>
  overdueNotice: boolean
  /** Daily summary at 9:00 in the team chat. Email is not sent until the team approves it. */
  dailySummary: { enabled: boolean; channel: "chat" | "email"; senderId: string | null; /** Monday 9:00 weekly summary for management, same channel. */ weekly: boolean }
  updatedAt?: string
  updatedBy?: string
}

const ACTION = "linko_ops_settings"
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const settingsId = (tenant: string) => {
  const h = createHash("sha256").update(`linko-ops-settings:${tenant}`).digest("hex").slice(0, 32)
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}
const limit = (value: unknown, fallback: number) => { const n = Number(value); return Number.isInteger(n) && n >= 1 && n <= 1000 ? n : fallback }
const money = (value: unknown) => { const n = Number(value); return value !== null && value !== undefined && value !== "" && Number.isFinite(n) && n >= 0 && n <= 1_000_000 ? Math.round(n * 100) / 100 : null }

export function normalizeLinkoOpsSettings(input: unknown): LinkoOpsSettings {
  const raw = (input && typeof input === "object" ? input : {}) as Record<string, unknown>
  const tools = (raw.tools && typeof raw.tools === "object" ? raw.tools : {}) as Record<string, unknown>
  const summary = (raw.dailySummary && typeof raw.dailySummary === "object" ? raw.dailySummary : {}) as Record<string, unknown>
  return {
    enabled: raw.enabled === undefined ? true : raw.enabled === true,
    model: LINKO_MODELS.find(m => m.id === raw.model)?.id ?? "claude-haiku-5-5",
    dailyLimit: limit(raw.dailyLimit, 100),
    monthlyBudgetUsd: money(raw.monthlyBudgetUsd),
    access: raw.access === "staff" ? "staff" : "admins",
    tools: Object.fromEntries(LINKO_OPS_TOOLS.map(t => [t.id, tools[t.id] === undefined ? true : tools[t.id] === true])) as Record<LinkoOpsToolId, boolean>,
    overdueNotice: raw.overdueNotice === undefined ? true : raw.overdueNotice === true,
    dailySummary: {
      enabled: summary.enabled === true,
      channel: summary.channel === "email" ? "email" : "chat",
      senderId: typeof summary.senderId === "string" && UUID.test(summary.senderId) ? summary.senderId : null,
      weekly: summary.weekly === true,
    },
    ...(typeof raw.updatedAt === "string" ? { updatedAt: raw.updatedAt } : {}),
    ...(typeof raw.updatedBy === "string" ? { updatedBy: raw.updatedBy } : {}),
  }
}

export async function readLinkoOpsSettings(db: SupabaseClient, tenant: string): Promise<LinkoOpsSettings> {
  const { data, error } = await db.from("audit_log").select("details").eq("tenant_id", tenant).eq("action", ACTION).eq("id", settingsId(tenant)).maybeSingle()
  if (error) throw new Error("Não foi possível ler as definições do Linko Ops.")
  return normalizeLinkoOpsSettings(data?.details)
}

export async function saveLinkoOpsSettings(db: SupabaseClient, tenant: string, input: unknown, userId: string): Promise<LinkoOpsSettings> {
  const next = normalizeLinkoOpsSettings(input)
  // Whoever switches the daily summary on is the sender shown in the team chat.
  if ((next.dailySummary.enabled || next.dailySummary.weekly) && !next.dailySummary.senderId) next.dailySummary.senderId = userId
  const settings = { ...next, updatedAt: new Date().toISOString(), updatedBy: userId }
  const { error } = await db.from("audit_log").upsert({ id: settingsId(tenant), tenant_id: tenant, action: ACTION, details: settings }, { onConflict: "id" })
  if (error) throw new Error("Não foi possível guardar as definições do Linko Ops.")
  return settings
}

type Who = { role: string | null; permissions?: readonly string[] | null }
// null permission: every staff member may use it (like the Calendário page, open to all staff).
const has = (who: Who, permission: string | null) => permission === null || who.role === "admin" || Boolean(who.permissions?.includes(PERMISSIONS.all) || who.permissions?.includes(permission))

/** Who may talk to Linko Ops: never clients; admins always; other staff only when opened to staff. */
export function linkoOpsUserAllowed(settings: LinkoOpsSettings, who: Who | null | undefined) {
  if (!who || !settings.enabled) return false
  if (who.role === "admin") return true
  return settings.access === "staff" && who.role === "employee"
}

/** A tool runs when it is switched on and the user has its Ops permission (admins have all). */
export function linkoOpsToolAllowed(settings: LinkoOpsSettings, who: Who, tool: string) {
  if (tool === "descrever_dados") return linkoOpsToolAllowed(settings, who, "consultar_dados")
  const rule = LINKO_OPS_TOOLS.find(t => t.id === tool)
  return Boolean(rule && settings.tools[rule.id] && has(who, rule.permission))
}

export type LinkoOpsAnswerRow = LinkoUsageRow & { user_id: string; created_at: string; rating: number | null }
export async function readLinkoOpsAnswers(db: SupabaseClient, tenant: string, since: string, until?: string): Promise<LinkoOpsAnswerRow[]> {
  const rows: LinkoOpsAnswerRow[] = []
  for (let offset = 0; ; offset += 1000) {
    let q = db.from("ops_assistant_messages").select("model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, user_id, created_at, rating")
      .eq("tenant_id", tenant).eq("role", "assistant").gte("created_at", since)
    if (until) q = q.lt("created_at", until)
    const { data, error } = await q.order("created_at").range(offset, offset + 999)
    if (error) throw new Error("Não foi possível ler o uso do Linko Ops.")
    rows.push(...(data || []) as LinkoOpsAnswerRow[])
    if (!data || data.length < 1000) return rows
  }
}

/** Why Linko Ops does not answer this user now, or null. */
export async function linkoOpsBlockedReason(db: SupabaseClient, tenant: string, who: Who, settings: LinkoOpsSettings, now = new Date()) {
  if (!settings.enabled) return "O Linko Ops está desligado em Configurações › Linko."
  if (!linkoOpsUserAllowed(settings, who)) return "O Linko Ops está disponível só para administradores."
  if (settings.monthlyBudgetUsd !== null) {
    const spent = (await readLinkoOpsAnswers(db, tenant, linkoMonthStart(now))).reduce((sum, row) => sum + linkoCostUsd(row), 0)
    if (spent >= settings.monthlyBudgetUsd) return "O Linko Ops atingiu o orçamento deste mês."
  }
  return null
}
