
import { errorMessage } from "@/lib/errors"
import { CttProvider, toCttTrackingEvents } from "../carriers/ctt-provider"
import { resolveCttCredentials } from "../carriers/credentials"
import type { TrackingResult } from "../carriers/types"
import { CTTTrackingService } from "../ctt/ctt-tracking.service"
import { CTTConnectionCredentials } from "../ctt/ctt-types"
import { NormalizedTrackingEvent, NormalizedTmsStatus, TmsDisplayStatus } from "./types"

/**
 * Consulta a API dos CTT e normaliza todos os eventos no formato comum do TMS LINKE.
 */
export async function fetchCttTrackingEvents(
  trackingNumber: string,
  credentials?: CTTConnectionCredentials
): Promise<{
  success: boolean
  events: NormalizedTrackingEvent[]
  error?: string
}> {
  try {
    const creds = credentials || (await resolveCttCredentials())
    const provider = new CttProvider()
    await provider.initialize(creds)

    const trackResult = await provider.getTracking(trackingNumber)
    if (!trackResult.success || !trackResult.events || trackResult.events.length === 0) {
      return {
        success: false,
        events: [],
        error: trackResult.error || `A CTT não retornou eventos para o tracking: ${trackingNumber}`,
      }
    }

    return {
      success: true,
      events: normalizeCttEvents(trackResult.events),
    }
  } catch (err) {
    console.error("[CTT Tracking Sync] Erro:", errorMessage(err) || err)
    return {
      success: false,
      events: [],
      error: errorMessage(err) || "Falha na comunicação com a CTT Expresso",
    }
  }
}

/**
 * Consulta vários objetos CTT com um pedido por cada 100 números.
 * Números sem eventos ficam fora do mapa; uma falha de rede rejeita a promessa.
 */
export async function fetchCttTrackingEventsBatch(
  trackingNumbers: string[],
  options: { credentials?: CTTConnectionCredentials; timeoutMs?: number } = {}
): Promise<Map<string, NormalizedTrackingEvent[]>> {
  const creds = options.credentials || (await resolveCttCredentials())
  const size = CTTTrackingService.MAX_OBJECTS_PER_REQUEST
  const chunks: string[][] = []
  for (let i = 0; i < trackingNumbers.length; i += size) chunks.push(trackingNumbers.slice(i, i + size))

  const results = await Promise.all(chunks.map(chunk =>
    CTTTrackingService.fetchRealTrackingEventsBatch(chunk, creds, options.timeoutMs)))
  const byNumber = new Map<string, NormalizedTrackingEvent[]>()
  for (const result of results) {
    for (const [number, parsed] of result) {
      if (parsed.length > 0) byNumber.set(number, normalizeCttEvents(toCttTrackingEvents(parsed)))
    }
  }
  return byNumber
}

function normalizeCttEvents(trackEvents: NonNullable<TrackingResult["events"]>): NormalizedTrackingEvent[] {
    const events: NormalizedTrackingEvent[] = trackEvents.map((e) => {
      const rawEvent = e.rawEvent as Partial<import("../ctt/ctt-tracking.service").ParsedTrackingEvent> | undefined
      const rawStatus = (e.status || "em_transito").toLowerCase()
      // Normalizar para o enum PostgreSQL
      const dbStatus: NormalizedTmsStatus =
        rawStatus === "em_transito" ? "entrada_rede" : (rawStatus as NormalizedTmsStatus)

      const displayStatus: TmsDisplayStatus =
        rawStatus === "entrada_rede" ? "em_transito" : (rawStatus as TmsDisplayStatus)

      let description = e.description || "Evento CTT Expresso"
      if (rawEvent?.reasonText) {
        description += ` | Razão: ${rawEvent.reasonText}`
      }
      if (rawEvent?.situationText) {
        description += ` | Situação: ${rawEvent.situationText}`
      }

      return {
        status: dbStatus,
        displayStatus,
        eventCode: e.code || "CTT",
        eventName: rawEvent?.eventName || e.description || "Evento CTT",
        description,
        location: e.location || "Rede CTT Expresso",
        timestamp: e.date || new Date().toISOString(),
        isTerminal: Boolean(e.isFinal),
        isIncidencia: rawStatus === "incidencia" || Boolean(rawEvent?.reasonCode),
        carrierCode: "ctt",
        measurements: rawEvent?.measurements,
        rawEvent: e.rawEvent || e,
      }
    })

    // Ordenar cronologicamente do mais antigo para o mais recente
    events.sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime())
    return events
}
