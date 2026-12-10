import type { ShipmentRecord } from "../shipments/types"
import type { SupabaseClient } from "@supabase/supabase-js"

import { errorMessage } from "@/lib/errors"
import { NormalizedTrackingEvent, TrackingSyncResult } from "./types"
import { getTenantId } from "@/lib/auth/context"
import { saveCarrierMeasurements } from './carrier-measurements-store'

/**
 * Grava eventos de tracking normalizados na base de dados (tracking_events, shipments, audit_log).
 * Garante:
 * 1. Deduplicação fiável por (shipment_id + event_code + timestamp).
 * 2. Atualização do status em 'shipments' respeitando o enum PostgreSQL ('entrada_rede' em vez de 'em_transito').
 * 3. Atualização do espelho em 'audit_log'.
 */
export async function recordTrackingEvents(
  supabase: SupabaseClient,
  shipmentId: string,
  targetShipment: Partial<ShipmentRecord> | null,
  events: NormalizedTrackingEvent[]
): Promise<TrackingSyncResult> {
  if (!events || events.length === 0) {
    return {
      success: true,
      carrier: targetShipment?.carrier_code === "correos" ? "correos" : "ctt",
      count: 0,
      latestStatus: targetShipment?.status === "entrada_rede" ? "em_transito" : targetShipment?.status as TrackingSyncResult["latestStatus"],
    }
  }

  // Ordenar cronologicamente
  const sortedEvents = [...events].sort(
    (a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime()
  )
  const lastEvent = sortedEvents[sortedEvents.length - 1]
  const carrier = lastEvent.carrierCode || (targetShipment?.carrier_code === "correos" ? "correos" : "ctt")

  // 1. Atualizar tabela shipments
  const opsSubstatus = (lastEvent.eventCode || "").toLowerCase().substring(0, 50)
  const statusChanged = targetShipment?.status !== lastEvent.status || targetShipment?.ops_substatus !== opsSubstatus

  if (statusChanged) {
    try {
      const { error: updateErr } = await supabase
        .from("shipments")
        .update({
          status: lastEvent.status, // Válido no enum Postgres ('entrada_rede', etc.)
          ops_substatus: opsSubstatus,
          updated_at: new Date().toISOString(),
        })
        .eq("id", shipmentId)

      if (updateErr) {
        console.warn("[Tracking Recorder] Aviso ao atualizar estado em shipments:", updateErr.message)
      }
    } catch (err) {
      console.warn("[Tracking Recorder] Falha no update shipments:", errorMessage(err))
    }
  }

  // 2. Inserir novos eventos em tracking_events com deduplicação
  let insertedCount = 0
  let insertedPudoArrival = false
  let measurementsUpdated = false
  try {
    const { data: shipmentExists } = await supabase
      .from("shipments")
      .select("id,tenant_id")
      .eq("id", shipmentId)
      .maybeSingle()

    if (shipmentExists) {
      try {
        measurementsUpdated = await saveCarrierMeasurements(supabase, shipmentExists, sortedEvents)
        if (process.env.CARRIER_WEIGHT_REPRICING_ENABLED === 'true' && sortedEvents.some(event => event.measurements)) {
          const { reconcileCarrierWeight } = await import('@/lib/billing/reconcile-carrier-weight')
          const adjustment = await reconcileCarrierWeight(supabase, shipmentExists.tenant_id, shipmentId)
          measurementsUpdated ||= adjustment.status === 'adjusted'
        }
      } catch (error) {
        console.warn('[Tracking Recorder] Medições não guardadas:', error instanceof Error ? error.message : 'Erro de gravação')
      }
      const { data: existingEvents } = await supabase
        .from("tracking_events")
        .select("event_code, timestamp, description")
        .eq("shipment_id", shipmentId)

    const tenantId = targetShipment?.tenant_id || (await getTenantId().catch(() => "11111111-1111-1111-1111-111111111111"))

    for (const evt of sortedEvents) {
      const tEvt = new Date(evt.timestamp).getTime()

      const isDuplicate = existingEvents?.some((ex) => {
        if (ex.event_code !== evt.eventCode) return false
        const tEx = new Date(ex.timestamp).getTime()
        if (!isNaN(tEvt) && !isNaN(tEx)) {
          // Se tiver o mesmo código e a diferença for inferior a 2 minutos, é duplicado
          return Math.abs(tEvt - tEx) < 120000
        }
        return ex.timestamp === evt.timestamp
      })

      if (!isDuplicate) {
        const { error: insErr } = await supabase.from("tracking_events").insert({
          tenant_id: tenantId,
          shipment_id: shipmentId,
          event_code: evt.eventCode,
          description: `${evt.description} (${evt.location})`,
          timestamp: evt.timestamp,
          created_at: new Date().toISOString(),
        })

        if (!insErr) {
          insertedCount++
          if (/^emw$/i.test(evt.eventCode || "")) insertedPudoArrival = true
        } else {
          console.warn("[Tracking Recorder] Aviso ao inserir tracking_event:", insErr.message)
        }
      }
    }
    }
  } catch (err) {
    console.warn("[Tracking Recorder] Falha ao gravar tracking_events:", errorMessage(err))
  }

  // 3. Atualizar espelho em audit_log foi removido para melhorar performance.
  // Os envios migraram para a tabela nativa shipments.

  // 3b. Chegada a um Ponto CTT (EMW): avisar já por WhatsApp, depois de gravar o evento (traz o nome do ponto).
  // Também uma nova chegada sem mudança de estado (EMW → EMW noutro ponto).
  if ((statusChanged || insertedPudoArrival) && (opsSubstatus === "emw" || /dep.sito/.test(opsSubstatus))) {
    try {
      const { notifyPudoArrivalNow } = await import("@/lib/services/communications/auto-notifier")
      const result = await notifyPudoArrivalNow(shipmentId)
      if ("errors" in result && result.errors.length) console.warn("[Tracking Recorder] Aviso PUDO não enviado:", result.errors.join("; "))
    } catch (err) {
      console.warn("[Tracking Recorder] Falha no aviso PUDO imediato:", errorMessage(err))
    }
  }

  // 4. Disparo automático de notificações por email ao destinatário (CTT e Correos Express)
  try {
    const isIncident = Boolean(lastEvent.isIncidencia || lastEvent.status === "incidencia" || lastEvent.displayStatus === "incidencia")
    const isInTransit = Boolean(
      lastEvent.status === "em_distribuicao" ||
      lastEvent.status === "entrada_rede" ||
      lastEvent.displayStatus === "em_distribuicao" ||
      lastEvent.displayStatus === "em_transito"
    )

    if (isIncident) {
      import("@/lib/email/tracking-notifications").then(({ sendTrackingEmailNotification }) => {
        sendTrackingEmailNotification(shipmentId, "incident", {
          reason: lastEvent.description || "Ocorreu uma anomalia durante a tentativa de entrega.",
          eventCode: lastEvent.eventCode,
          shipment: targetShipment,
        }).catch(err => console.warn("[Tracking Recorder] Falha ao enviar email de incidência:", err?.message))
      })
    } else if (isInTransit) {
      import("@/lib/email/tracking-notifications").then(({ sendTrackingEmailNotification }) => {
        sendTrackingEmailNotification(shipmentId, "in_transit", {
          eventCode: lastEvent.eventCode,
          shipment: targetShipment,
        }).catch(err => console.warn("[Tracking Recorder] Falha ao enviar email de trânsito:", err?.message))
      })
    }
  } catch (err) {
    console.warn("[Tracking Recorder] Erro ao disparar notificação por email:", errorMessage(err))
  }

  return {
    success: true,
    carrier,
    count: insertedCount,
    measurementsUpdated,
    latestStatus: lastEvent.displayStatus,
    event: lastEvent,
  }
}
