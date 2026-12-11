import type { Cliente } from "@/app/ops/entidades/clientes/types"
import "server-only"
import { requireEmployee } from "@/lib/auth/context"
import { createAdminClient } from "@/lib/supabase/server"
import { getClientesAction } from "@/app/actions/clientes"
import { normalizeBillingStatistics, type BillingLog, type BillingStatsClient, type BillingStatsCycle } from "./statistics"

export async function loadBillingStatistics(preloadedClients?: Cliente[]) {
  const ctx = await requireEmployee()
  if (!ctx.tenant_id) throw new Error("Conta sem empresa associada.")
  return loadBillingStatisticsForTenant(ctx.tenant_id, () => preloadedClients ? Promise.resolve(preloadedClients) : getClientesAction())
}

/** No session: for crons (Linko Ops daily summary). The caller must pass a tenant it trusts. */
export async function loadBillingStatisticsForTenant(tenant: string, loadClients: () => Promise<BillingStatsClient[]>) {
  const ctx = { tenant_id: tenant }
  const db = createAdminClient()
  const readLogs = async () => {
    const logs: BillingLog[] = []
    for (let offset = 0; ; offset += 1000) {
      const { data, error } = await db.from("audit_log").select("id, action, created_at, details")
        .eq("tenant_id", ctx.tenant_id).in("action", ["billing_statement", "custom_invoice", "credit_note"])
        .order("created_at", { ascending: false }).order("id").range(offset, offset + 999)
      if (error || !data) throw new Error("Não foi possível carregar os documentos de faturação.")
      logs.push(...data as BillingLog[])
      if (data.length < 1000) return logs
    }
  }
  const readCycles = async () => {
    const cycles: BillingStatsCycle[] = []
    for (let offset = 0; ; offset += 1000) {
      const { data, error } = await db.from("recurring_statement_cycles").select("invoice_document_id, invoice_payload")
        .eq("tenant_id", ctx.tenant_id).order("id").range(offset, offset + 999)
      if (error || !data) return { cycles: [] as BillingStatsCycle[], unavailable: true }
      cycles.push(...data as BillingStatsCycle[])
      if (data.length < 1000) return { cycles, unavailable: false }
    }
  }
  const [logs, clients, cycleData] = await Promise.all([
    readLogs(),
    loadClients(),
    readCycles()
  ])
  return { ...normalizeBillingStatistics(logs, clients, cycleData.cycles), cyclesUnavailable: cycleData.unavailable }
}
