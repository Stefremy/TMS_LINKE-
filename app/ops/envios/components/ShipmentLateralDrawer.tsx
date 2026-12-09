"use client"
import { notify } from "@/lib/notify"
import type { ShipmentDrawerRecord, ShipmentTimelineEvent } from "@/lib/services/shipments/types"
import { errorMessage } from "@/lib/errors"


import * as React from "react"
import { 
  X, 
  ExternalLink, 
  Truck, 
  Copy, 
  Check, 
  FileText, 
  AlertTriangle, 
  MoreHorizontal, 
  Download, 
  Printer, 
  CheckCircle2, 
  Clock, 
  MapPin, 
  ArrowUpRight, 
  RotateCcw,
  Loader2,
  Package,
  Calendar,
  Layers,
  ChevronRight,
  Banknote
} from "lucide-react"
import { RefreshIcon } from "@/components/ui/refresh-icon"
import { getCarrierLogo } from "@/lib/carrier-logos"
import { getShipmentStatusConfig } from "@/lib/status-helpers"
import { getShipmentTrackingTimelineAction, getShipmentLabelAction } from "@/app/actions/shipments"
import { syncCttTrackingAction, convertZplToPdfAction } from "@/app/actions/ctt"
import { printCttLabel, downloadCttLabel } from "@/lib/label-utils"
import { fetchOfficialShipmentLabel } from "@/lib/official-shipment-label"
import { DELIVERED_LABEL_MESSAGE } from "@/lib/shipments/label-access"
import { Button } from "@/components/ui/button"
import { CarrierMeasurementsPanel } from '@/components/shipments/CarrierMeasurementsPanel'
import { ShipmentChargeBreakdown } from "@/components/shipments/ShipmentChargeBreakdown"
import { ShipmentPriceEditor } from "./ShipmentPriceEditor"
import { codCents } from "@/lib/services/reembolsos/client-cod"
import { withLabelPrint } from "@/components/shipments/LabelPrintIcon"
import { useOptionalClientScope } from "@/app/app/components/ClientScope"

interface ShipmentLateralDrawerProps {
  shipment: ShipmentDrawerRecord | null
  isOpen: boolean
  onClose: () => void
  onOpenFullModal: (shipment: ShipmentDrawerRecord) => void
  onOpenIncidencia?: (shipment: ShipmentDrawerRecord) => void
  onUpdateShipment?: (updated: ShipmentDrawerRecord) => void
}

function PhoneLine({ phone }: { phone?: string | null }) {
  const number = phone?.trim()
  return number
    ? <a href={`tel:${number.replace(/[^\d+]/g, "")}`} className="block break-words font-mono text-[11px] font-semibold text-[var(--text-primary)] hover:text-[var(--accent)] hover:underline"><span className="sr-only">Telefone: </span>{number}</a>
    : <span className="block text-[10px] text-[var(--text-tertiary)]">Sem telefone</span>
}

export function ShipmentLateralDrawer({
  shipment,
  isOpen,
  onClose,
  onOpenFullModal,
  onOpenIncidencia,
  onUpdateShipment
}: ShipmentLateralDrawerProps) {
  // This drawer is shared: inside a client scope it is the portal, otherwise Ops.
  const inPortal = Boolean(useOptionalClientScope())
  const [copiedKey, setCopiedKey] = React.useState<string | null>(null)
  const [timelineEvents, setTimelineEvents] = React.useState<ShipmentTimelineEvent[]>([])
  const [isLoadingTimeline, setIsLoadingTimeline] = React.useState(Boolean(shipment))
  const [isSyncing, setIsSyncing] = React.useState(false)
  const [isPrinting, setIsPrinting] = React.useState(false)


  const [timelineShipment, setTimelineShipment] = React.useState(shipment)
  if (timelineShipment !== shipment) { setTimelineShipment(shipment); setIsLoadingTimeline(true) }

  // Fetch real timeline when shipment changes
  React.useEffect(() => {
    if (!shipment) return

    let isMounted = true
    const shipmentId = shipment.rawId || shipment.id

    if (shipmentId) {
      getShipmentTrackingTimelineAction(shipmentId)
        .then((res) => {
          if (isMounted && Array.isArray(res)) {
            setTimelineEvents(res)

          }
        })
        .catch((err) => {
          console.warn("Could not load timeline for lateral drawer:", err)
        })
        .finally(() => {
          if (isMounted) setIsLoadingTimeline(false)
        })
    }

    return () => {
      isMounted = false
    }
  }, [shipment])

  // Escape key handler to close drawer
  React.useEffect(() => {
    if (!isOpen) return
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose()
    }
    window.addEventListener("keydown", handleKeyDown)
    return () => window.removeEventListener("keydown", handleKeyDown)
  }, [isOpen, onClose])

  if (!isOpen || !shipment) return null

  // Normalizar campos
  const codAmountCents = codCents(shipment.cod_value ?? shipment.cod_amount)
  const codLabel = codAmountCents ? (codAmountCents / 100).toLocaleString("pt-PT", { style: "currency", currency: "EUR" })
    : shipment.is_cod || (shipment as { cod_enabled?: boolean }).cod_enabled ? "Sim" : null
  const isCorreos = shipment.carrier_code === "correos" || 
                    shipment.carrier_code === "correos_express" ||
                    (typeof shipment.service_type === "string" && shipment.service_type.toLowerCase().includes("correos")) ||
                    (typeof shipment.serviceName === "string" && shipment.serviceName.toLowerCase().includes("correos")) ||
                    /^\d{16}$/.test(shipment.carrier_tracking_number || "")

  const isRealCarrierTracking = (val?: string | null) => val && (
    /^(EQ|DD|DB|DA|EG|EA)/i.test(val.trim()) ||
    /^\d{16}$/.test(val.trim())
  )

  const carrierCode = isCorreos
    ? (shipment.carrier_tracking_number || shipment.carrier_object_id || shipment.trk?.id || shipment.tracking_number || "N/A")
    : isRealCarrierTracking(shipment.carrier_tracking_number)
    ? shipment.carrier_tracking_number
    : isRealCarrierTracking(shipment.tracking_number)
    ? shipment.tracking_number
    : isRealCarrierTracking(shipment.ctt_object_id)
    ? shipment.ctt_object_id
    : shipment.carrier_tracking_number || shipment.tracking_number || shipment.ctt_object_id || shipment.trk?.id || "N/A"

  const internalRef = (shipment.reference?.startsWith("LTK") ? shipment.reference : null)
    || (shipment.tracking_number?.startsWith("LTK") ? shipment.tracking_number : null)
    || (shipment.ctt_label_base64?.match(/Ref:\s*(LTK\d+)/i)?.[1])
    || shipment.reference
    || shipment.trk?.ref
    || carrierCode

  const rawStatus = typeof shipment.status === "string" 
    ? shipment.status 
    : (shipment.status?.raw || shipment.rawShipment?.status || "pendente")
  const statusCfg = getShipmentStatusConfig(rawStatus, shipment.ops_substatus ?? shipment.rawShipment?.ops_substatus ?? (typeof shipment.status === "object" ? shipment.status?.subCode : undefined)) || { label: "Pendente", color: "bg-slate-100 text-slate-700" }
  const carrierName = isCorreos ? "Correos Express" : (shipment.carrier_name || shipment.trk?.carrierName || "CTT Expresso Portugal")

  // Safe Date Formatter
  let formattedCreated = "Data não disponível"
  try {
    const rawDate = shipment.created_at || shipment.rawShipment?.created_at
    if (rawDate) {
      const d = new Date(rawDate)
      if (!isNaN(d.getTime())) {
        formattedCreated = d.toLocaleDateString("pt-PT", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })
      }
    } else if (shipment.trk?.date) {
      formattedCreated = shipment.trk.date
    }
  } catch {
    formattedCreated = shipment.trk?.date || "Hoje"
  }

  // Declared weight and carrier measurements are loaded separately on demand.
  const volumesCount = shipment.package_count || shipment.volumes_count || shipment.package?.count || 1

  const handleCopy = (text: string, key: string) => {
    navigator.clipboard.writeText(text)
    setCopiedKey(key)
    setTimeout(() => setCopiedKey(null), 2000)
  }

  const handleDownloadLabel = async () => {
    if (["anulado", "cancelado"].includes(String(rawStatus).toLowerCase())) { notify.warning("Envio anulado: a etiqueta já não pode ser impressa nem descarregada."); return }
    if (String(rawStatus).toLowerCase() === "entregue") { notify.warning(DELIVERED_LABEL_MESSAGE); return }
    setIsPrinting(true)
    try {
      let labelToDownload = await fetchOfficialShipmentLabel(shipment, id => getShipmentLabelAction(id, inPortal), [
        carrierCode !== "N/A" ? carrierCode : null,
        internalRef,
      ])

      if (!labelToDownload) {
        notify.warning("A etiqueta oficial da transportadora ainda não está disponível para este envio.")
        return
      }

      if (labelToDownload && labelToDownload.trimStart().startsWith("^XA")) {
        const res = await convertZplToPdfAction(labelToDownload)
        if (res.success && res.base64) {
          labelToDownload = res.base64
        } else {
          notify.error(`Falha ao converter etiqueta ZPL para PDF: ${res.error || "Erro desconhecido"}`)
          return
        }
      }

      if (await downloadCttLabel(labelToDownload, `etiqueta_${carrierCode}.pdf`)) onUpdateShipment?.(withLabelPrint(shipment, true))
    } catch (err) {
      notify.error("Erro ao descarregar etiqueta: " + errorMessage(err))
    } finally {
      setIsPrinting(false)
    }
  }

  const handleSyncTracking = async () => {
    setIsSyncing(true)
    try {
      const idToSync = shipment.rawId || shipment.id
      const res = await syncCttTrackingAction("", idToSync)
      if (res?.success) {
        // Refresh timeline
        const refreshed = await getShipmentTrackingTimelineAction(idToSync)
        if (Array.isArray(refreshed)) {
          setTimelineEvents(refreshed)

        }
        if (onUpdateShipment) onUpdateShipment(shipment)
      }
    } catch (err) {
      console.warn("Sync error:", err)
    } finally {
      setIsSyncing(false)
    }
  }

  // Eventos de timeline padrão se a BD não tiver eventos gravados ainda
  const effectiveTimeline: (Partial<ShipmentTimelineEvent> & { description: string; timestamp: string; isCompleted?: boolean })[] = timelineEvents.length > 0 ? timelineEvents : [
    {
      title: "Informação Recebida",
      description: `O envio foi registado. A aguardar atualização da transportadora. (Ref ${internalRef})`,
      timestamp: formattedCreated,
      isCompleted: true
    }
  ]

  return (
    <>
      {/* Backdrop overlay for mobile / clicking outside */}
      <div 
        className="fixed inset-0 z-30 bg-black/15 transition-opacity backdrop-blur-2xs cursor-pointer lg:hidden"
        onClick={onClose} 
      />

      <aside 
        className="fixed inset-y-0 right-0 z-40 w-full max-w-[450px] bg-[var(--surface-bg)] shadow-[-4px_0_24px_rgba(0,0,0,0.1)] border-l border-[var(--border-subtle)] flex flex-col h-full animate-in slide-in-from-right duration-200"
        onClick={(e) => e.stopPropagation()}
      >
      {/* 1. Top Header */}
      <div className="px-5 py-4 border-b border-[var(--border-subtle)] bg-[var(--surface-bg)] shrink-0 flex items-start justify-between">
        <div className="flex items-start gap-3 min-w-0">
          <div className="w-8 h-8 rounded-lg bg-[var(--status-success-soft)] text-[var(--status-success)] border border-[rgba(18,138,71,0.2)] flex items-center justify-center shrink-0 mt-0.5">
            <Truck className="w-4.5 h-4.5" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="font-mono text-sm font-bold text-[var(--text-primary)] tracking-tight">
                {carrierCode}
              </span>
              <span className={`px-2 py-0.5 rounded text-[11px] font-bold ${statusCfg.color}`}>
                {statusCfg.label}
              </span>
            </div>
            <p className="text-[11px] text-[var(--text-tertiary)] mt-0.5 truncate">
              Criado a {formattedCreated}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0 ml-2">
          <button
            type="button"
            onClick={() => onOpenFullModal(shipment)}
            title="Abrir em ecrã completo"
            className="w-7 h-7 rounded flex items-center justify-center text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[var(--surface-muted)] transition-colors"
          >
            <ExternalLink className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={onClose}
            title="Fechar barra lateral"
            className="w-7 h-7 rounded flex items-center justify-center text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[var(--surface-muted)] transition-colors"
          >
            <X className="w-4.5 h-4.5" />
          </button>
        </div>
      </div>

      {/* 2. Quick Action Toolbar */}
      <div className="px-5 py-2.5 border-b border-[var(--border-subtle)] bg-[var(--canvas-bg)] shrink-0 flex items-center gap-1.5 overflow-x-auto text-xs font-semibold">
        <Button
          variant="outline"
          size="sm"
          onClick={handleDownloadLabel}
          disabled={isPrinting || ["anulado", "cancelado"].includes(String(rawStatus).toLowerCase())}
          className="h-7 px-2.5 text-xs font-semibold bg-[var(--surface-bg)] text-[var(--text-primary)] border-[var(--border-strong)] hover:bg-[var(--surface-muted)] shadow-2xs shrink-0"
        >
          {isPrinting ? <Loader2 className="w-3 h-3 animate-spin mr-1" /> : <Download className="w-3 h-3 mr-1" />}
          Descarregar Etiqueta Oficial
        </Button>

        <Button
          variant="outline"
          size="sm"
          onClick={() => handleCopy(carrierCode || "N/A", "awb")}
          className="h-7 px-2.5 text-xs font-semibold bg-[var(--surface-bg)] text-[var(--text-primary)] border-[var(--border-strong)] hover:bg-[var(--surface-muted)] shadow-2xs shrink-0"
        >
          {copiedKey === "awb" ? <Check className="w-3 h-3 text-[var(--status-success)] mr-1" /> : <Copy className="w-3 h-3 mr-1" />}
          Copiar Tracking
        </Button>

        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            if (onOpenIncidencia) onOpenIncidencia(shipment)
            else onOpenFullModal(shipment)
          }}
          className="h-7 px-2.5 text-xs font-semibold bg-[var(--surface-bg)] text-[var(--status-critical)] border-[var(--border-strong)] hover:bg-[var(--status-critical-soft)] shadow-2xs shrink-0"
        >
          <AlertTriangle className="w-3 h-3 mr-1 text-[var(--status-critical)]" />
          Incidência
        </Button>

        <Button
          variant="outline"
          size="icon"
          onClick={handleSyncTracking}
          disabled={isSyncing}
          aria-label="Sincronizar rastreio"
          title="Sincronizar Rastreio"
          className="h-8 w-8 bg-[var(--surface-bg)] border-[var(--border-strong)] hover:bg-[var(--surface-muted)] shadow-2xs shrink-0 ml-auto"
        >
          <RefreshIcon className={`w-4 h-4 ${isSyncing ? "animate-spin text-[var(--accent)]" : "text-[var(--text-secondary)]"}`} />
        </Button>
      </div>

      {/* 3. Drawer Scrollable Body */}
      <div className="flex-1 overflow-y-auto p-5 space-y-5 text-xs">
        
        {/* Carrier Info Card */}
        <div className="p-3.5 bg-[var(--surface-bg)] rounded-xl border border-[var(--border-subtle)] shadow-2xs flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <div className="w-7 h-7 rounded bg-white border border-[var(--border-subtle)] flex items-center justify-center p-1 shrink-0">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img 
                  src={getCarrierLogo(isCorreos ? "correos" : "ctt") || (isCorreos ? "/logo_transportadoras/correos_express.png" : "/logo_transportadoras/ctt_expresso.png")} 
                  alt={isCorreos ? "Correos Express" : "CTT"} 
                  className="max-w-full max-h-full object-contain"
                />
              </div>
              <span className="font-bold text-xs text-[var(--text-primary)]">
                {carrierName}
              </span>
            </div>

          </div>

          <div className="flex items-center justify-between pt-1 border-t border-[var(--border-subtle)] text-[11px] font-mono text-[var(--text-secondary)]">
            <span>Código de Barras Master:</span>
            <span className="font-semibold text-[var(--text-primary)]">{carrierCode}</span>
          </div>
          {codLabel && (
            <div className="flex items-center justify-between pt-1 border-t border-[var(--border-subtle)] text-[11px] text-[var(--text-secondary)]">
              <span className="flex items-center gap-1.5"><Banknote aria-hidden className="w-3.5 h-3.5 text-[var(--accent)]" />Cobrança (COD):</span>
              <span className="font-mono font-bold text-[var(--accent)]">{codLabel}</span>
            </div>
          )}
        </div>

        {/* Histórico de Rastreio (Timeline) */}
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-bold text-[var(--text-tertiary)] uppercase tracking-wider">
              Histórico de Rastreio
            </span>
            <span className="text-[10px] font-semibold text-[var(--accent)] flex items-center gap-1.5">
              <span className="w-1.5 h-1.5 rounded-full bg-[var(--accent)] animate-pulse"></span>
              {rawStatus === "entregue" ? "Entrega Efetuada" : "Ativo no Hub Linke"}
            </span>
          </div>

          {/* Timeline Nodes */}
          <div className="relative pl-5 space-y-4 border-l-2 border-[var(--border-subtle)] ml-2 pt-1">
            {isLoadingTimeline ? (
              <div className="py-4 text-center text-[var(--text-tertiary)] flex items-center justify-center gap-2">
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>A carregar eventos de rastreio...</span>
              </div>
            ) : (
              effectiveTimeline.map((evt, i: number) => {
                const isFirst = i === 0
                return (
                  <div key={i} className="relative group">
                    {/* Bullet */}
                    <div className={`absolute -left-[27px] top-0.5 w-3 h-3 rounded-full border-2 bg-white ${
                      isFirst 
                        ? "border-[var(--accent)] bg-[var(--accent)] ring-4 ring-[var(--accent-soft)]" 
                        : "border-[var(--border-strong)]"
                    }`} />

                    <div className="flex flex-col">
                      <span className={`text-xs font-bold ${isFirst ? "text-[var(--text-primary)]" : "text-[var(--text-secondary)]"}`}>
                        {evt.title || evt.description || "Evento de transporte"}
                      </span>
                      {evt.description && evt.description !== evt.title && (
                        <p className="text-[11px] text-[var(--text-secondary)] mt-0.5 line-clamp-2">
                          {evt.description}
                        </p>
                      )}
                      <span className="text-[10px] font-mono text-[var(--text-tertiary)] mt-1">
                        {evt.timestamp || evt.date || formattedCreated}
                      </span>
                    </div>
                  </div>
                )
              })
            )}
          </div>
        </div>

        {/* Entidades & Localizações */}
        <div className="space-y-2">
          <span className="text-[10px] font-bold text-[var(--text-tertiary)] uppercase tracking-wider block">
            Entidades &amp; Localizações
          </span>

          <div className="grid grid-cols-2 gap-2.5 bg-[var(--surface-muted)] p-3.5 rounded-xl border border-[var(--border-subtle)]">
            {/* Expedidor */}
            <div className="space-y-1">
              <span className="text-[10px] font-bold text-[var(--text-tertiary)] uppercase tracking-wide flex items-center gap-1">
                <span className="text-[var(--accent)]">↑</span> Expedidor
              </span>
              <p className="font-bold text-xs text-[var(--text-primary)] truncate">
                {shipment.sender_name || shipment.sender?.name || "Armazém Linke Maia"}
              </p>
              <p className="text-[11px] text-[var(--text-secondary)] line-clamp-2">
                {shipment.sender_address || shipment.sender?.city || "Porto, PT"}
              </p>
              <span className="text-[10px] font-mono text-[var(--text-tertiary)] block">
                {(shipment.sender_zip4 && shipment.sender_zip3) ? `${shipment.sender_zip4}-${shipment.sender_zip3}` : (shipment.sender?.zip || "4470-001 Maia, PT")}
              </span>
              <PhoneLine phone={shipment.sender_phone || shipment.rawShipment?.sender_phone} />
            </div>

            {/* Destinatário */}
            <div className="space-y-1 border-l border-[var(--border-subtle)] pl-2.5">
              <span className="text-[10px] font-bold text-[var(--text-tertiary)] uppercase tracking-wide flex items-center gap-1">
                <MapPin className="w-2.5 h-2.5 text-[var(--status-info)]" /> Destinatário
              </span>
              <p className="font-bold text-xs text-[var(--text-primary)] truncate">
                {shipment.recipient_name || shipment.recipient?.name || "Destinatário"}
              </p>
              <p className="text-[11px] text-[var(--text-secondary)] line-clamp-2">
                {shipment.recipient_address || shipment.recipient?.city || "Morada indicada"}
              </p>
              <span className="text-[10px] font-mono text-[var(--text-tertiary)] block">
                {(shipment.recipient_zip4 && shipment.recipient_zip3) ? `${shipment.recipient_zip4}-${shipment.recipient_zip3}` : (shipment.recipient?.zip || "1990-012 Lisboa, PT")}
              </span>
              <PhoneLine phone={shipment.recipient_phone || shipment.rawShipment?.recipient_phone} />
            </div>
          </div>
        </div>

        <CarrierMeasurementsPanel shipmentId={shipment.rawId || shipment.id} syncing={isSyncing}
          previous={shipment.parcel_summary || shipment.rawShipment?.parcel_summary}
          onUpdated={(summary, price) => onUpdateShipment?.({ ...shipment, parcel_summary: summary, ...(price !== undefined ? { sell_price: price } : {}) })} />

        {/* Carga & Métricas Faturação */}
        <div className="space-y-2">
          <span className="text-[10px] font-bold text-[var(--text-tertiary)] uppercase tracking-wider block">
            Carga &amp; Métricas Faturação
          </span>

          <div className="bg-[var(--surface-bg)] p-3.5 rounded-xl border border-[var(--border-subtle)] space-y-2.5">
            <div className="flex items-center justify-between text-[11px]">
              <span className="text-[var(--text-secondary)]">Volumes:</span>
              <span className="font-semibold text-[var(--text-primary)] font-mono">{volumesCount} caixa(s)</span>
            </div>

            <div className="border-t border-[var(--border-subtle)] pt-2">
              <ShipmentChargeBreakdown shipmentId={String(shipment.rawId || shipment.id)} sellPrice={shipment.sell_price ?? shipment.rawShipment?.sell_price} />
            </div>
            <ShipmentPriceEditor shipmentId={String(shipment.rawId || shipment.id)} sellPrice={shipment.sell_price ?? shipment.rawShipment?.sell_price}
              onAdjusted={price => onUpdateShipment?.({ ...shipment, sell_price: price })} />
          </div>
        </div>

      </div>

      {/* 4. Persistent Console Footer Strip */}
      <div className="p-4 border-t border-[var(--border-subtle)] bg-[var(--surface-muted)] shrink-0 flex items-center justify-between gap-3">
        <span className="text-[10px] font-mono text-[var(--text-tertiary)] truncate">
          ID Interno: {shipment.rawId?.substring(0, 10) || shipment.id?.substring(0, 10) || "exp_849201"}
        </span>

        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => onOpenFullModal(shipment)}
            className="h-8 px-3 text-xs font-semibold bg-white border-[var(--border-strong)] text-[var(--text-primary)] hover:bg-[var(--surface-muted)]"
          >
            Ver Completo
          </Button>
        </div>
      </div>
    </aside>
    </>
  )
}
