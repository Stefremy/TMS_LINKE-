import type { ShipmentRecord } from "../shipments/types"

import { errorMessage } from "@/lib/errors"
import { createAdminClient } from "@/lib/supabase/server"
import { isCorreosShipment } from "../shipments/shipment-utils"
import { fetchCorreosTrackingEvents } from "./correos-tracking-sync"
import { fetchCttTrackingEvents, fetchCttTrackingEventsBatch } from "./ctt-tracking-sync"
import { recordTrackingEvents } from "./tracking-recorder"
import { NormalizedTrackingEvent, TrackingSyncResult } from "./types"

export interface SyncOptions {
  skipAuth?: boolean
  userRole?: string | null
  clientId?: string | null
  tenantId?: string | null
}

/**
 * Dispatcher central de sincronização de tracking.
 * Identifica a transportadora (Correos Express vs CTT Expresso),
 * consulta o leitor adequado e grava os dados normalizados através do gravador comum.
 */
export async function syncShipmentTracking(
  identifier: { trackingNumber?: string; shipmentId?: string; shipment?: Partial<ShipmentRecord> },
  options: SyncOptions = {}
): Promise<TrackingSyncResult> {
  const isClient = options.userRole === "client"
  const denied: TrackingSyncResult = {
    success: false,
    carrier: "ctt",
    count: 0,
    error: "Não autorizado a sincronizar este envio.",
  }
  if (isClient && (!options.clientId || !options.tenantId)) return denied

  const supabase = createAdminClient()
  const { trackingNumber, shipmentId, shipment } = identifier

  // Client requests always reload ownership; supplied snapshots and skipAuth cannot bypass it.
  let targetShipment: Partial<ShipmentRecord> | null = isClient ? null : shipment || null
  const lookupId = shipmentId || (isClient ? shipment?.id : undefined)

  const TRACKING_SELECT_COLS = "id, tenant_id, client_id, tracking_number, carrier_tracking_number, carrier_code, service_type, status, ops_substatus, recipient_phone, recipient_email, recipient_name, updated_at, created_at"

  async function findShipment(column: "id" | "tracking_number" | "carrier_tracking_number", value: string) {
    let query = supabase.from("shipments").select(TRACKING_SELECT_COLS).eq(column, value)
    if (isClient) {
      query = query.eq("tenant_id", options.tenantId!).eq("client_id", options.clientId!)
    }
    const { data, error } = await query.maybeSingle()
    if (error) throw new Error("Shipment lookup failed")
    return data
  }

  if (!targetShipment) {
    try {
      if (lookupId) {
        targetShipment = await findShipment("id", lookupId)
      } else if (trackingNumber) {
        const cleanTrk = trackingNumber.trim()
        targetShipment = await findShipment("tracking_number", cleanTrk)
        if (!targetShipment) {
          targetShipment = await findShipment("carrier_tracking_number", cleanTrk)
        }
      }
    } catch {
      return {
        success: false,
        carrier: "ctt",
        count: 0,
        error: "Não foi possível confirmar o acesso a este envio. Tente novamente.",
      }
    }
  }

  // An error, missing record or missing ownership proof must stop before carrier calls or writes.
  if (isClient && (
    !targetShipment?.id ||
    targetShipment.client_id !== options.clientId ||
    targetShipment.tenant_id !== options.tenantId
  )) return denied

  if (targetShipment?.ops_substatus === "tracking_fedex_externo") {
    return { success: false, carrier: "fedex", count: 0, error: "Este envio usa tracking FedEx externo. Consulte o link FedEx associado ao envio." }
  }

  const effectiveTrackingNumber = isClient
    ? targetShipment?.carrier_tracking_number || targetShipment?.carrier_object_id ||
      targetShipment?.ctt_object_id || targetShipment?.tracking_number
    : trackingNumber || undefined

  const effectiveId = targetShipment?.id || shipmentId
  if (!effectiveId && !trackingNumber) {
    return {
      success: false,
      carrier: "ctt",
      count: 0,
      error: "Identificador de envio ou número de tracking em falta.",
    }
  }

  // 3. Determinar transportadora: Correos Express vs CTT Expresso
  const isCorreos =
    isCorreosShipment(targetShipment) ||
    Boolean(effectiveTrackingNumber && /^\d{16}$/.test(effectiveTrackingNumber.trim()))

  if (isCorreos) {
    // ── CORREOS EXPRESS ──────────────────────────────────────────────────────────
    const correosTracking =
      targetShipment?.carrier_tracking_number ||
      targetShipment?.carrier_object_id ||
      targetShipment?.tracking_number ||
      effectiveTrackingNumber

    if (!correosTracking) {
      return {
        success: false,
        carrier: "correos",
        count: 0,
        error: "Número de envio Correos Express em falta.",
      }
    }

    const correosResult = await fetchCorreosTrackingEvents(correosTracking)
    if (!correosResult.success || correosResult.events.length === 0) {
      return {
        success: false,
        carrier: "correos",
        count: 0,
        error: correosResult.error || "A Correos Express não devolveu eventos para este envio.",
      }
    }

    if (effectiveId) {
      return recordTrackingEvents(supabase, effectiveId, targetShipment, correosResult.events)
    }

    const last = correosResult.events[correosResult.events.length - 1]
    return {
      success: true,
      carrier: "correos",
      count: correosResult.events.length,
      latestStatus: last.displayStatus,
      event: last,
    }
  } else {
    // ── CTT EXPRESSO ─────────────────────────────────────────────────────────────
    let cttTracking =
      targetShipment?.carrier_tracking_number ||
      targetShipment?.ctt_object_id ||
      targetShipment?.tracking_number ||
      effectiveTrackingNumber

    // Se começa por LTK e temos carrier_tracking_number real, usar o real
    if (cttTracking && (cttTracking.startsWith("LTK") || cttTracking.startsWith("LKT"))) {
      if (targetShipment?.carrier_tracking_number && !targetShipment.carrier_tracking_number.startsWith("LTK")) {
        cttTracking = targetShipment.carrier_tracking_number
      } else if (targetShipment?.ctt_object_id && !targetShipment.ctt_object_id.startsWith("LTK")) {
        cttTracking = targetShipment.ctt_object_id
      }
    }

    if (!cttTracking) {
      return {
        success: false,
        carrier: "ctt",
        count: 0,
        error: "Número de objeto CTT em falta.",
      }
    }

    const cttResult = await fetchCttTrackingEvents(cttTracking)
    if (!cttResult.success || cttResult.events.length === 0) {
      return {
        success: false,
        carrier: "ctt",
        count: 0,
        error: cttResult.error || "A CTT não devolveu eventos para este envio.",
      }
    }

    if (effectiveId) {
      return recordTrackingEvents(supabase, effectiveId, targetShipment, cttResult.events)
    }

    const last = cttResult.events[cttResult.events.length - 1]
    return {
      success: true,
      carrier: "ctt",
      count: cttResult.events.length,
      latestStatus: last.displayStatus,
      event: last,
    }
  }
}

/**
 * Sincroniza em lote todos os envios ativos da base de dados.
 * Seguro para ser executado tanto por crons da Vercel (sem sessão de utilizador)
 * como por colaboradores na plataforma.
 */
export async function syncAllActiveShipmentsTracking(
  options: { skipAuth?: boolean } = {}
): Promise<{ success: boolean; count: number; errors: string[] }> {
  const startedAt = Date.now()
  const pastDeadline = () => Date.now() - startedAt > SYNC_ALL_DEADLINE_MS
  const supabase = createAdminClient()
  const errors: string[] = []

  // 1. Obter todos os envios não terminados diretamente via admin client
  const { data: activeShipments, error: fetchErr } = await supabase
    .from("shipments")
    .select(SYNC_ALL_SELECT_COLS)
    .not("status", "in", '("entregue","cancelado","devolvido")')

  if (fetchErr) {
    console.error("[Sync All Tracking] Erro ao pesquisar envios ativos:", fetchErr.message)
    return { success: false, count: 0, errors: [fetchErr.message] }
  }

  let syncedCount = 0
  const label = (s: Partial<ShipmentRecord>) => s.tracking_number || s.id
  const correos: Partial<ShipmentRecord>[] = []
  const cttByNumber = new Map<string, Partial<ShipmentRecord>[]>()
  for (const s of (activeShipments || []) as Partial<ShipmentRecord>[]) {
    if (s.ops_substatus === "tracking_fedex_externo") continue
    const trk = (s.carrier_tracking_number || s.tracking_number || "").trim()
    if (isCorreosShipment(s) || /^\d{16}$/.test(trk)) { correos.push(s); continue }
    // Números LTK internos ainda não têm objeto CTT: a CTT não os conhece.
    if (!trk || /^(LTK|LKT)/.test(trk)) continue
    cttByNumber.set(trk, [...(cttByNumber.get(trk) || []), s])
  }

  // 2. CTT: um pedido por cada 100 objetos em vez de um pedido por envio.
  let cttEvents = new Map<string, NormalizedTrackingEvent[]>()
  try {
    cttEvents = await fetchCttTrackingEventsBatch([...cttByNumber.keys()], { timeoutMs: CTT_BATCH_TIMEOUT_MS })
  } catch (err) {
    errors.push(`CTT: ${errorMessage(err) || "Falha na comunicação com a CTT Expresso"}`)
  }
  const withoutEvents = [...cttByNumber.keys()].filter(n => !cttEvents.has(n)).length
  if (cttEvents.size > 0 && withoutEvents > 0) errors.push(`${withoutEvents} envio(s) CTT ainda sem eventos.`)

  const cttWork = [...cttEvents].flatMap(([number, events]) => (cttByNumber.get(number) || []).map(s => ({ s, events })))
  await runWithConcurrency(cttWork, RECORD_CONCURRENCY, async ({ s, events }) => {
    if (pastDeadline()) return
    try {
      const res = await recordTrackingEvents(supabase, s.id!, s, events)
      if (res.success) syncedCount++
      else if (res.error) errors.push(`Envio ${label(s)}: ${res.error}`)
    } catch (err) {
      errors.push(`Envio ${label(s)}: ${errorMessage(err) || "Erro desconhecido"}`)
    }
  })

  // 3. Correos Express: sem pedido em lote, mantém a sincronização por envio.
  await runWithConcurrency(correos, RECORD_CONCURRENCY, async (s) => {
    if (pastDeadline()) return
    try {
      const res = await syncShipmentTracking({ shipmentId: s.id, trackingNumber: s.carrier_tracking_number || s.tracking_number || undefined, shipment: s }, { skipAuth: true })
      if (res.success) syncedCount++
      else if (res.error) errors.push(`Envio ${label(s)}: ${res.error}`)
    } catch (err) {
      errors.push(`Envio ${label(s)}: ${errorMessage(err) || "Erro desconhecido"}`)
    }
  })

  if (pastDeadline()) errors.push("Tempo limite atingido: os restantes envios ficam para a próxima execução.")

  return {
    success: true,
    count: syncedCount,
    errors,
  }
}

const SYNC_ALL_SELECT_COLS = "id, tenant_id, client_id, tracking_number, carrier_tracking_number, carrier_code, service_type, status, ops_substatus, recipient_phone, recipient_email, recipient_name, updated_at, created_at"
// The cron route allows 60s: stop starting new work well before Vercel kills the run.
const SYNC_ALL_DEADLINE_MS = 45_000
const CTT_BATCH_TIMEOUT_MS = 20_000
const RECORD_CONCURRENCY = 10

/** Runs fn over items with at most `limit` in flight. */
export async function runWithConcurrency<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0
  const worker = async () => { while (next < items.length) await fn(items[next++]) }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
}
