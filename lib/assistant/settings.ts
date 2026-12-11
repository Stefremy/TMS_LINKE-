import "server-only"
import { createHash } from "node:crypto"
import type { SupabaseClient } from "@supabase/supabase-js"
import { LINKO_DEFAULT_DAILY_LIMIT, linkoDailyLimit, linkoModel } from "./config"

/**
 * Linko settings edited by admins in Ops › Configurações › Linko. One audit_log row per company.
 * Anthropic bills in US dollars, so budget, credit and costs are in USD.
 */
export const LINKO_MODELS = [
  // USD per million tokens. Cache writes use the 1-hour TTL (2× input); reads are cheap. Source: Anthropic pricing.
  { id: "claude-haiku-5-5", label: "Haiku 5.5: rápido e barato", price: { input: 0.10, output: 0.50, cacheRead: 0.01, cacheWrite: 0.20 } },
  { id: "claude-sonnet-5-5", label: "Sonnet 5.5: mais inteligente (cerca de 20× o custo)", price: { input: 2, output: 10, cacheRead: 0.10, cacheWrite: 4 } },
] as const
export type LinkoModelId = (typeof LINKO_MODELS)[number]["id"]

export const LINKO_CAPABILITIES = [
  { id: "envios", label: "Consultar envios e tracking", tools: ["consultar_envio", "listar_envios"] },
  { id: "faturas", label: "Faturas e valor em dívida", tools: ["consultar_faturas"] },
  { id: "reembolsos", label: "Cobranças e reembolsos", tools: ["consultar_reembolsos"] },
  { id: "recolhas", label: "Recolhas pedidas", tools: ["consultar_recolhas"] },
  { id: "anular_envio", label: "Pedir anulação de envios (o cliente confirma e o pedido vai para Pedidos de apoio)", tools: ["pedir_anulacao"] },
  { id: "pedir_recolha", label: "Pedir recolhas pelo chat (o cliente confirma e envia)", tools: ["preparar_recolha"] },
  { id: "simular_preco", label: "Simular preço", tools: ["simular_preco"] },
  { id: "cotacao_internacional", label: "Envios internacionais: abrir o pedido de cotação já preenchido", tools: ["preparar_cotacao_internacional"] },
  { id: "criar_envio", label: "Preparar envios pelo chat (o cliente confirma e emite)", tools: ["preparar_envio"] },
  { id: "analise", label: "Análise da loja: melhores clientes, zonas, ritmo e cobranças", tools: ["analisar_loja"] },
  { id: "gastos", label: "Resumo de gastos: total, por zona, devoluções e incidências", tools: ["resumo_gastos"] },
  { id: "prazos", label: "Prazos: feriados, hora-limite de recolha e época de Natal", tools: ["consultar_prazos"] },
  { id: "moradas", label: "Validar moradas (código postal, localidade e rua)", tools: ["validar_morada"] },
] as const

/** Linko's personality touches and proactive notices (Ops › Configurações › Linko). */
export const LINKO_EXTRAS = [
  { id: "natal", label: "Gorro de Natal e sonhos de Natal (2 de dezembro a 6 de janeiro)" },
  { id: "marcos", label: "Festa nos marcos de envios (1.º, 10.º, 100.º, 1000.º…)" },
  { id: "sonhoEnvio", label: "Sonhar com o último envio do cliente" },
  { id: "avisos", label: "Avisos ao abrir o portal: moradas suspeitas, feriados e prazo de Natal" },
] as const
export type LinkoExtra = (typeof LINKO_EXTRAS)[number]["id"]
export type LinkoCapability = (typeof LINKO_CAPABILITIES)[number]["id"]

export type LinkoAccessMode = "all" | "only" | "except"
export type LinkoSettings = {
  enabled: boolean
  model: LinkoModelId
  dailyLimit: number
  monthlyBudgetUsd: number | null
  /** Balance shown in the Anthropic Console on a given day; remaining = balance − Linko's cost since then. */
  credit: { balanceUsd: number; setAt: string } | null
  capabilities: Record<LinkoCapability, boolean>
  access: { mode: LinkoAccessMode; clientIds: string[] }
  /** Per-client daily limit overrides. */
  clientLimits: Record<string, number>
  extras: Record<LinkoExtra, boolean>
  /** Last day to ship so it arrives before Christmas (YYYY-MM-DD), set by the team each year; null: Linko does not give a date. */
  christmasLastDay: string | null
  updatedAt?: string
  updatedBy?: string
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const ACTION = "linko_settings"
const settingsId = (tenant: string) => {
  const h = createHash("sha256").update(`linko-settings:${tenant}`).digest("hex").slice(0, 32)
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}
const limit = (value: unknown, fallback: number) => { const n = Number(value); return Number.isInteger(n) && n >= 1 && n <= 1000 ? n : fallback }
const money = (value: unknown) => { const n = Number(value); return value !== null && value !== "" && Number.isFinite(n) && n >= 0 && n <= 1_000_000 ? Math.round(n * 100) / 100 : null }

export function linkoDefaults(env: NodeJS.ProcessEnv = process.env): LinkoSettings {
  const model = LINKO_MODELS.find(m => m.id === linkoModel(env))?.id ?? LINKO_MODELS[0].id
  return {
    enabled: true, model, dailyLimit: linkoDailyLimit(env), monthlyBudgetUsd: null, credit: null,
    capabilities: Object.fromEntries(LINKO_CAPABILITIES.map(c => [c.id, true])) as Record<LinkoCapability, boolean>,
    access: { mode: "all", clientIds: [] }, clientLimits: {},
    extras: Object.fromEntries(LINKO_EXTRAS.map(e => [e.id, true])) as Record<LinkoExtra, boolean>, christmasLastDay: null,
  }
}

/** Validates settings from the admin form or the database; anything unknown falls back to the default. */
export function normalizeLinkoSettings(input: unknown, env: NodeJS.ProcessEnv = process.env): LinkoSettings {
  const d = linkoDefaults(env), raw = (input && typeof input === "object" ? input : {}) as Record<string, unknown>
  const caps = (raw.capabilities && typeof raw.capabilities === "object" ? raw.capabilities : {}) as Record<string, unknown>
  const access = (raw.access && typeof raw.access === "object" ? raw.access : {}) as Record<string, unknown>
  const credit = raw.credit && typeof raw.credit === "object" ? raw.credit as Record<string, unknown> : null
  const creditBalance = credit ? money(credit.balanceUsd) : null
  const ids = Array.isArray(access.clientIds) ? [...new Set(access.clientIds.filter((id): id is string => typeof id === "string" && UUID.test(id)))].slice(0, 2000) : []
  const limits = raw.clientLimits && typeof raw.clientLimits === "object" ? raw.clientLimits as Record<string, unknown> : {}
  const extras = (raw.extras && typeof raw.extras === "object" ? raw.extras : {}) as Record<string, unknown>
  return {
    enabled: raw.enabled === undefined ? d.enabled : raw.enabled === true,
    model: LINKO_MODELS.find(m => m.id === raw.model)?.id ?? d.model,
    dailyLimit: limit(raw.dailyLimit, d.dailyLimit || LINKO_DEFAULT_DAILY_LIMIT),
    monthlyBudgetUsd: money(raw.monthlyBudgetUsd),
    credit: creditBalance !== null && typeof credit?.setAt === "string" && Number.isFinite(Date.parse(credit.setAt)) ? { balanceUsd: creditBalance, setAt: new Date(credit.setAt).toISOString() } : null,
    capabilities: Object.fromEntries(LINKO_CAPABILITIES.map(c => [c.id, caps[c.id] === undefined ? true : caps[c.id] === true])) as Record<LinkoCapability, boolean>,
    access: { mode: (["all", "only", "except"] as const).find(m => m === access.mode) ?? "all", clientIds: ids },
    clientLimits: Object.fromEntries(Object.entries(limits).filter(([id]) => UUID.test(id)).map(([id, v]) => [id, limit(v, 0)]).filter(([, v]) => v)),
    extras: Object.fromEntries(LINKO_EXTRAS.map(e => [e.id, extras[e.id] === undefined ? true : extras[e.id] === true])) as Record<LinkoExtra, boolean>,
    christmasLastDay: typeof raw.christmasLastDay === "string" && /^\d{4}-\d{2}-\d{2}$/.test(raw.christmasLastDay)
      && new Date(`${raw.christmasLastDay}T00:00:00Z`).toISOString().slice(0, 10) === raw.christmasLastDay ? raw.christmasLastDay : null,
    ...(typeof raw.updatedAt === "string" ? { updatedAt: raw.updatedAt } : {}),
    ...(typeof raw.updatedBy === "string" ? { updatedBy: raw.updatedBy } : {}),
  }
}

export async function readLinkoSettings(db: SupabaseClient, tenant: string): Promise<LinkoSettings> {
  const { data, error } = await db.from("audit_log").select("details").eq("tenant_id", tenant).eq("action", ACTION).eq("id", settingsId(tenant)).maybeSingle()
  if (error) throw new Error("Não foi possível ler as definições do Linko.")
  return normalizeLinkoSettings(data?.details)
}

export async function saveLinkoSettings(db: SupabaseClient, tenant: string, input: unknown, userId: string): Promise<LinkoSettings> {
  const settings = { ...normalizeLinkoSettings(input), updatedAt: new Date().toISOString(), updatedBy: userId }
  const { error } = await db.from("audit_log").upsert({ id: settingsId(tenant), tenant_id: tenant, action: ACTION, details: settings }, { onConflict: "id" })
  if (error) throw new Error("Não foi possível guardar as definições do Linko.")
  return settings
}

export function linkoClientAllowed(settings: LinkoSettings, clientId: string) {
  if (!settings.enabled) return false
  const listed = settings.access.clientIds.includes(clientId)
  return settings.access.mode === "all" || (settings.access.mode === "only" ? listed : !listed)
}

export const linkoToolAllowed = (settings: LinkoSettings, tool: string) =>
  LINKO_CAPABILITIES.some(c => settings.capabilities[c.id] && (c.tools as readonly string[]).includes(tool))

export type LinkoUsageRow = { model: string | null; input_tokens: number | null; output_tokens: number | null; cache_read_tokens: number | null; cache_write_tokens: number | null }
/** Cost of one answer in USD from its recorded tokens (unknown models priced as the dearest, so the budget is never under-counted). */
export function linkoCostUsd(row: LinkoUsageRow) {
  const p = (LINKO_MODELS.find(m => m.id === row.model) ?? LINKO_MODELS[LINKO_MODELS.length - 1]).price
  return ((row.input_tokens || 0) * p.input + (row.output_tokens || 0) * p.output + (row.cache_read_tokens || 0) * p.cacheRead + (row.cache_write_tokens || 0) * p.cacheWrite) / 1_000_000
}

/** First instant of the current month in Lisbon, as ISO. */
export function linkoMonthStart(now = new Date()) {
  const [y, m] = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Lisbon", year: "numeric", month: "2-digit" }).format(now).split("-")
  // Lisbon is UTC+0 or UTC+1 (summer time never changes on the 1st): local midnight = UTC midnight minus the offset.
  const utc = new Date(`${y}-${m}-01T00:00:00Z`)
  const name = new Intl.DateTimeFormat("en-US", { timeZone: "Europe/Lisbon", timeZoneName: "longOffset" }).formatToParts(utc).find(p => p.type === "timeZoneName")?.value || ""
  const [, sign, hh, mm] = /GMT([+-])(\d{2}):(\d{2})/.exec(name) || []
  const offsetMs = sign ? (sign === "+" ? 1 : -1) * (Number(hh) * 60 + Number(mm)) * 60_000 : 0
  return new Date(utc.getTime() - offsetMs).toISOString()
}

export type LinkoAnswerRow = LinkoUsageRow & { client_id: string; user_id: string; created_at: string; rating: number | null }
export async function readLinkoAnswers(db: SupabaseClient, tenant: string, since: string, until?: string): Promise<LinkoAnswerRow[]> {
  const rows: LinkoAnswerRow[] = []
  for (let offset = 0; ; offset += 1000) {
    let q = db.from("assistant_messages").select("model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, client_id, user_id, created_at, rating")
      .eq("tenant_id", tenant).eq("role", "assistant").gte("created_at", since)
    if (until) q = q.lt("created_at", until)
    const { data, error } = await q.order("created_at").range(offset, offset + 999)
    if (error) throw new Error("Não foi possível ler o uso do Linko.")
    rows.push(...(data || []) as LinkoAnswerRow[])
    if (!data || data.length < 1000) return rows
  }
}

const spendCache = new Map<string, { at: number; usd: number }>()
/** This month's Linko cost; cached for a minute so the budget check does not read every answer on every question. */
export async function linkoMonthSpendUsd(db: SupabaseClient, tenant: string, now = new Date()) {
  const key = `${tenant}:${linkoMonthStart(now)}`, hit = spendCache.get(key)
  if (hit && now.getTime() - hit.at < 60_000) return hit.usd
  const usd = (await readLinkoAnswers(db, tenant, linkoMonthStart(now))).reduce((sum, row) => sum + linkoCostUsd(row), 0)
  spendCache.set(key, { at: now.getTime(), usd })
  return usd
}

/** Why Linko is not available for this client right now, or null when he is. */
export async function linkoBlockedReason(db: SupabaseClient, tenant: string, clientId: string, settings: LinkoSettings) {
  if (!settings.enabled) return "O Linko está em pausa. Para ajuda, fale com a equipa Linke."
  if (!linkoClientAllowed(settings, clientId)) return "O Linko ainda não está disponível para a sua conta. Para ajuda, fale com a equipa Linke."
  if (settings.monthlyBudgetUsd !== null && await linkoMonthSpendUsd(db, tenant) >= settings.monthlyBudgetUsd) return "O Linko está em pausa até ao próximo mês. Para ajuda, fale com a equipa Linke."
  return null
}
