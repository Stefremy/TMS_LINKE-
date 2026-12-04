"use client"
import { clientCanPrintLabel, CLIENT_LABEL_LOCKED_MESSAGE } from "@/lib/shipments/label-access"
import { toast } from "sonner"
import { confirmAction } from "@/components/ui/confirm-dialog"
import { useDialogA11y } from "@/components/ui/use-dialog-a11y"
import type { ShipmentRecord, ShipmentTimelineEvent } from "@/lib/services/shipments/types"
import { errorMessage } from "@/lib/errors"


import * as React from "react"
import { codCents } from "@/lib/services/reembolsos/client-cod"
import { getClientServiceName } from "@/lib/services/client-service-label"
import { partnerTrackingUrl } from "@/lib/shipments/quotations/tracking"
import { ShipmentChargeBreakdown } from "@/components/shipments/ShipmentChargeBreakdown"
import { 
  MapPin, 
  Truck, 
  Printer, 
  Download,
  Loader2, 
  X, 
  Phone, 
  Mail, 
  CheckCircle2,
  Clock,
  Layers,
  History,
  Check,
  AlertTriangle,
  Copy,
  MessageCircle,
  Share2,
  ExternalLink
} from "lucide-react"
import { RefreshIcon } from "@/components/ui/refresh-icon"
import Link from "next/link"
import { useOptionalClientScope } from "./ClientScope"
import { 
  getShipmentTrackingTimelineAction,
  getShipmentLabelAction,
  deleteShipmentAction,
  createReturnShipmentAction
} from "@/app/actions/shipments"
import { convertZplToPdfAction, syncCttTrackingAction, injectTrackingEventAction } from "@/app/actions/ctt"
import { printCttLabel, downloadCttLabel } from "@/lib/label-utils"
import { ShipmentNotesSection } from "./ShipmentNotesSection"
import { fetchOfficialShipmentLabel } from "@/lib/official-shipment-label"
import { getShipmentCarrierLogo } from "@/lib/carrier-logos"
import { getShipmentStatusConfig } from "@/lib/status-helpers"
import { CTT_TRACKING_EVENTS, CTT_NON_DELIVERY_REASONS, CTT_SITUATIONS } from "@/lib/services/ctt/ctt-types"
import { CarrierMeasurementsPanel } from '@/components/shipments/CarrierMeasurementsPanel'
import { CodIcon } from "@/components/shipments/CodIcon"
import { getShipmentDetailsAction, type ShipmentDetails } from "@/app/actions/shipment-details"
import { countryNamePt } from "@/lib/i18n/countries"

interface ClientShipmentDetailModalProps {
  shipment: ShipmentRecord | null
  onClose: () => void
  onUpdateShipment?: (updated: ShipmentRecord) => void
  /** Client portal: printing is locked after the first status update. Ops keeps printing until delivery. */
  clientView?: boolean
}

export function ClientShipmentDetailModal({ 
  shipment, 
  onClose, 
  onUpdateShipment,
  clientView = false
}: ClientShipmentDetailModalProps) {
  // Outside the client portal (Ops) there is no store scope: fall back to the Ops tracking page.
  const basePath = useOptionalClientScope()?.basePath ?? "/ops"
  // ALL hooks must be called unconditionally before any early return (Rules of Hooks)
  const [currentShipment, setCurrentShipment] = React.useState(shipment)
  const [activeTab, setActiveTab] = React.useState<"dados" | "tracking">("tracking")
  const [isRegenerating, setIsRegenerating] = React.useState(false)
  const [isSyncing, setIsSyncing] = React.useState(false)
  const [isDeleting, setIsDeleting] = React.useState(false)
  const [isCreatingReturn, setIsCreatingReturn] = React.useState(false)
  const [timelineEvents, setTimelineEvents] = React.useState<ShipmentTimelineEvent[]>([])
  const [loadingTimeline, setLoadingTimeline] = React.useState(true)
  const [isInjectingEvent, setIsInjectingEvent] = React.useState(false)
  const [selectedEvent, setSelectedEvent] = React.useState("EMH")
  const [selectedReason, setSelectedReason] = React.useState("11")
  const [selectedSituation, setSelectedSituation] = React.useState("D")

  const internalRef =
    (currentShipment?.reference?.startsWith("LTK") || currentShipment?.reference?.startsWith("LKT") ? currentShipment.reference : null) ||
    (currentShipment?.tracking_number?.startsWith("LTK") || currentShipment?.tracking_number?.startsWith("LKT") ? currentShipment.tracking_number : null) ||
    (currentShipment?.ctt_label_base64?.match(/Ref:\s*(LTK\d+)/i)?.[1]) ||
    currentShipment?.reference ||
    `LTK${(currentShipment?.id || "00000000").substring(0, 8).toUpperCase()}`

  const isCorreos = currentShipment?.carrier_code === "correos" ||
    currentShipment?.carrier_code === "correos_express" ||
    (typeof currentShipment?.service_type === "string" && currentShipment.service_type.toLowerCase().includes("correos")) ||
    (typeof currentShipment?.serviceName === "string" && currentShipment.serviceName.toLowerCase().includes("correos")) ||
    /^\d{16}$/.test(currentShipment?.carrier_tracking_number || "")

  const carrierTracking =
    currentShipment?.carrier_tracking_number ||
    (!isCorreos ? currentShipment?.ctt_object_id : null) ||
    (currentShipment?.tracking_number !== internalRef ? currentShipment?.tracking_number : null)
  const tracking = internalRef
  const externalTrackingUrl = partnerTrackingUrl(currentShipment)
  const currentStatus = currentShipment?.status || "pendente"

  // Load timeline events
  const loadTimeline = React.useCallback(async (shipmentId: string, trkNumber?: string | null) => {
    console.log("Loading timeline for:", shipmentId, trkNumber)
return getShipmentTrackingTimelineAction(shipmentId, trkNumber).then(async (data) => {
console.log("Timeline data loaded:", data?.length, "events")
setTimelineEvents(data || [])
}).catch((e) => {
      console.error("Error loading tracking timeline:", e)
    }).finally(() => {
      setLoadingTimeline(false)
    })
  }, [])

  const [timelineShipment, setTimelineShipment] = React.useState(shipment)
  if (timelineShipment !== shipment) {
    setTimelineShipment(shipment)
    setCurrentShipment(shipment)
    setLoadingTimeline(true)
  }

  React.useEffect(() => {
    if (shipment) {
      const carrierTrk = shipment.carrier_tracking_number || shipment.ctt_object_id || (!shipment.tracking_number?.startsWith("LTK") ? shipment.tracking_number : null)
      loadTimeline(shipment.id, carrierTrk || shipment.tracking_number)

      // Removed automatic on-mount API sync to drastically speed up modal loading.
      // Background polling (every 5 mins) handles updates automatically now.
    }
  }, [shipment, loadTimeline])

  const [copiedLink, setCopiedLink] = React.useState(false)
  const [copiedTracking, setCopiedTracking] = React.useState(false)
  // Full declaration (weights, dimensions, country, services): undefined while loading, null when unavailable.
  const [detailsState, setDetailsState] = React.useState<{ id: string; value: ShipmentDetails | null } | null>(null)
  const detailsId = shipment?.rawId || shipment?.id
  React.useEffect(() => {
    if (!detailsId) return
    let active = true
    getShipmentDetailsAction(String(detailsId))
      .then(value => { if (active) setDetailsState({ id: String(detailsId), value }) })
      .catch(() => { if (active) setDetailsState({ id: String(detailsId), value: null }) })
    return () => { active = false }
  }, [detailsId])
  const details = detailsState?.id === String(detailsId) ? detailsState.value : undefined
  const dialogRef = React.useRef<HTMLDivElement>(null)
  useDialogA11y(dialogRef, onClose, Boolean(shipment && currentShipment))

  // Null guard AFTER all hooks
  if (!shipment || !currentShipment) return null

  const dateFormatted = currentShipment.created_at
    ? new Date(currentShipment.created_at).toLocaleDateString("pt-PT", {
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit"
      })
    : "Recentemente"

  // Resolve a etiqueta: se for ZPL cru, converte server-side via Labelary
  const resolveLabel = async (rawLabel: string | null | undefined): Promise<string | null> => {
    if (!rawLabel) return null
    if (rawLabel.trimStart().startsWith("^XA")) {
      const res = await convertZplToPdfAction(rawLabel)
      if (res.success && res.base64) return res.base64
      toast.error(`Falha ao converter etiqueta ZPL para PDF: ${res.error || "Erro desconhecido"}`)
      return null
    }
    return rawLabel
  }

  const labelLock = currentShipment?.status === "entregue" ? "Envio entregue: a etiqueta foi eliminada."
    : clientView && !clientCanPrintLabel(currentShipment?.status) ? CLIENT_LABEL_LOCKED_MESSAGE : ""

  const fetchLabelForShipment = async (): Promise<string | null> => {
    const rawLabel = await fetchOfficialShipmentLabel(currentShipment, getShipmentLabelAction, [carrierTracking, tracking])
    return resolveLabel(rawLabel)
  }

  // 1. Imprimir Etiqueta
  const printLabel = async () => {
    if (["anulado", "cancelado"].includes(currentShipment?.status || "")) { toast.error("Este envio foi anulado. Já não é possível imprimir a etiqueta."); return }
    if (labelLock) { toast.error(labelLock); return }
    const label = await fetchLabelForShipment()
    if (label) {
      printCttLabel(label)
    } else {
      toast.error("A etiqueta oficial da transportadora ainda não está disponível para este envio.")
    }
  }

  // 2. Descarregar Etiqueta PDF
  const downloadLabel = async () => {
    if (["anulado", "cancelado"].includes(currentShipment?.status || "")) { toast.error("Este envio foi anulado. Já não é possível imprimir a etiqueta."); return }
    if (labelLock) { toast.error(labelLock); return }
    const label = await fetchLabelForShipment()
    if (label) {
      const carrier = (currentShipment?.carrier_code || currentShipment?.service_type || currentShipment?.servico || "").toLowerCase().includes("correos")
        ? "Correos"
        : "CTT"
      await downloadCttLabel(label, `${tracking || "envio"}_Etiqueta_${carrier}.pdf`)
    } else {
      toast.error("A etiqueta oficial da transportadora ainda não está disponível para este envio.")
    }
  }

  // Sincronizar com CTT Track & Trace API
  const handleSyncTracking = async () => {
    setIsSyncing(true)
    try {
      const res = await syncCttTrackingAction(carrierTracking || tracking, currentShipment.id)
      if (res.success) {
        const updated = { ...currentShipment, status: res.latestStatus || currentShipment.status }
        setCurrentShipment(updated)
        if (onUpdateShipment) onUpdateShipment(updated)
        setLoadingTimeline(true)
        await loadTimeline(currentShipment.id, tracking)
      } else {
        toast.warning(res.error || "Não foi possível obter pickagens para este envio.")
      }
    } catch (e) {
      toast.error("Erro ao sincronizar com CTT: " + errorMessage(e))
    } finally {
      setIsSyncing(false)
    }
  }

  const handleInjectEvent = async () => {
    setIsInjectingEvent(true)
    try {
      const res = await injectTrackingEventAction(currentShipment.id, tracking, selectedEvent, selectedReason, selectedSituation)
      if (res.success) {
        toast.success(`Evento ${selectedEvent} injetado com sucesso.`)
        // Re-sincroniza
        setLoadingTimeline(true)
        await loadTimeline(currentShipment.id, tracking)
        // Obtém estado atualizado
        const newStatus = CTT_TRACKING_EVENTS[selectedEvent]?.tms_status || currentShipment.status
        const updated = { ...currentShipment, status: newStatus }
        setCurrentShipment(updated)
        if (onUpdateShipment) onUpdateShipment(updated)
      } else {
        toast.error("Erro ao injetar evento: " + res.error)
      }
    } catch (e) {
      toast.error("Erro ao injetar evento: " + errorMessage(e))
    } finally {
      setIsInjectingEvent(false)
    }
  }


  const handleCopyTrackingLink = () => {
    if (typeof window === "undefined") return
    const url = externalTrackingUrl || `${window.location.origin}/tracking?trk=${encodeURIComponent(tracking)}`
    navigator.clipboard.writeText(url)
    setCopiedLink(true)
    setTimeout(() => setCopiedLink(false), 2500)
  }

  const handleShareTrackingWhatsApp = () => {
    if (typeof window === "undefined") return
    const url = externalTrackingUrl || `${window.location.origin}/tracking?trk=${encodeURIComponent(tracking)}`
    const text = `📦 Siga o rastreio da sua encomenda (${tracking}):\n${url}`
    window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, "_blank")
  }

  const handleCreateReturn = async () => {
    if (["anulado", "cancelado"].includes(currentShipment?.status || "")) { toast.error("Envio anulado: não é possível criar devolução."); return }
    if (!currentShipment?.id) return
    const confirmed = await confirmAction({
      title: `Criar guia de devolução para ${tracking}?`,
      description: "O remetente e o destinatário são trocados automaticamente.",
      confirmLabel: "Criar devolução",
    })
    if (!confirmed) return

    setIsCreatingReturn(true)
    try {
      const res = await createReturnShipmentAction(currentShipment.id)
      if (res.success) {
        toast.success(`Guia de devolução criada. Novo tracking: ${res.newTrackingNumber}`)
        const updated = { ...currentShipment, status: "devolvido" }
        setCurrentShipment(updated)
        if (onUpdateShipment) onUpdateShipment(updated)
        onClose()
      } else {
        toast.error("Erro ao criar devolução: " + (res.error || "Erro desconhecido"))
      }
    } catch (e) {
      toast.error("Erro ao criar devolução: " + errorMessage(e))
    } finally {
      setIsCreatingReturn(false)
    }
  }

  const handleDelete = async () => {
    if (!currentShipment?.id) return
    const confirmed = await confirmAction({
      title: `Anular o envio ${tracking}?`,
      description: "O envio passa a Anulado e deixa de poder imprimir etiquetas. Continua visível no histórico.",
      confirmLabel: "Anular envio",
      tone: "danger",
    })
    if (!confirmed) return

    setIsDeleting(true)
    try {
      const res = await deleteShipmentAction(currentShipment.id)
      if (res.success) {
        toast.success(`Envio ${tracking} anulado.`)
        onClose()
        window.location.reload()
      } else {
        toast.error("Erro ao eliminar envio: " + (res.error || "Erro desconhecido"))
      }
    } catch (e) {
      toast.error("Erro ao eliminar envio: " + errorMessage(e))
    } finally {
      setIsDeleting(false)
    }
  }

  // Extract fields with fallbacks
  const recipientName = currentShipment.recipient_name || ""
  const recipientAddress = currentShipment.recipient_address || ""
  const recipientZip = (currentShipment.recipient_zip4 && currentShipment.recipient_zip3)
    ? `${currentShipment.recipient_zip4}-${currentShipment.recipient_zip3}`
    : currentShipment.recipient_zip4 || currentShipment.recipient_zip3 || ""
  const recipientCity = currentShipment.recipient_city || ""
  const recipientPhone = currentShipment.recipient_phone || "Não especificado"
  const recipientEmail = currentShipment.recipient_email || "Não especificado"
  const volumes = currentShipment.volumes_count || currentShipment.volumes || 1
  const serviceType = currentShipment.service_type || "CTT Expresso 24H"

  // Special services status
  const codAmountCents = codCents(currentShipment.cod_value ?? currentShipment.cod_amount ?? details?.codValue)
  const isCOD = Boolean(currentShipment.is_cod || (codAmountCents !== null && codAmountCents > 0))
  const codAmount = codAmountCents !== null && codAmountCents > 0 ? (codAmountCents / 100).toLocaleString('pt-PT', { style: 'currency', currency: 'EUR' }) : "—"
  const statusCfg = getShipmentStatusConfig(currentStatus)
  const labelDisabled = Boolean(labelLock) || ["anulado", "cancelado"].includes(currentShipment?.status || "")
  const toolbarButton = "h-7 px-2.5 shrink-0 inline-flex items-center gap-1 rounded-md border border-[var(--border-strong)] bg-[var(--surface-bg)] text-[var(--text-primary)] hover:bg-[var(--surface-muted)] shadow-2xs text-xs font-semibold disabled:opacity-40 disabled:pointer-events-none"
  const toolbarPrimary = "h-7 px-2.5 shrink-0 inline-flex items-center gap-1 rounded-md bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white shadow-2xs text-xs font-semibold disabled:opacity-40 disabled:pointer-events-none"
  const sectionLabel = "text-[10px] font-bold text-[var(--text-tertiary)] uppercase tracking-wider block"
  const statCard = "p-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-bg)] shadow-2xs flex flex-col gap-1.5 min-w-0"
  const kg = (v: number | null | undefined) => v ? `${v.toLocaleString("pt-PT", { maximumFractionDigits: 3 })} kg` : "—"
  const detailRow = (label: string, value: string, valueClass = "text-[var(--text-primary)]") => (
    <div key={label} className="flex items-start justify-between gap-4 py-2 first:pt-0 last:pb-0 text-[11px]">
      <span className="text-[var(--text-secondary)] shrink-0">{label}</span>
      <span className={`font-semibold text-right break-words ${valueClass}`}>{value}</span>
    </div>
  )

  const hasLabel = Boolean(currentShipment.has_label || currentShipment.ctt_label_base64)

  // Stepper calculations
  const steps = isCorreos
    ? [
        { key: "pendente", label: "Registo / Receção", eventCode: "01" },
        { key: "em_transito", label: "Em Trânsito", eventCode: "02" },
        { key: "em_distribuicao", label: "Em Distribuição", eventCode: "03" },
        { key: "entregue", label: "Entregue", eventCode: "04" },
      ]
    : [
        { key: "pendente", label: "Aceitação / Registo", eventCode: "EMA" },
        { key: "em_transito", label: "Em Trânsito", eventCode: "EMF" },
        { key: "em_distribuicao", label: "Em Distribuição", eventCode: "EMZ" },
        { key: "entregue", label: "Entregue", eventCode: "EMI" },
      ]

  const getStepStatus = (stepKey: string) => {
    if (currentStatus === "incidencia" && stepKey === "entregue") return "failed"
    if (currentStatus === "devolvido" && stepKey === "entregue") return "returned"
    
    const normalized = currentStatus === "entrada_rede" ? "em_transito" : currentStatus
    const order = ["pendente", "em_transito", "em_distribuicao", "entregue"]
    const currentIndex = order.indexOf(normalized === "incidencia" ? "em_distribuicao" : normalized)
    const stepIndex = order.indexOf(stepKey)

    if (stepIndex < currentIndex) return "completed"
    if (stepIndex === currentIndex) return "current"
    return "upcoming"
  }

  return (
    <div className="tms-modal-overlay fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm animate-in fade-in duration-200">
      <div 
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="client-shipment-detail-title"
        tabIndex={-1}
        className="tms-modal-fit outline-none bg-[var(--surface-bg)] rounded-xl w-full max-w-4xl shadow-2xl border border-[var(--border-strong)] overflow-hidden flex flex-col max-h-[92dvh] animate-in zoom-in-95 duration-200"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header: same anatomy as the lateral drawer */}
        <div className="px-5 py-4 border-b border-[var(--border-subtle)] bg-[var(--surface-bg)] shrink-0 flex items-start justify-between gap-3">
          <div className="flex items-start gap-3 min-w-0">
            <div className="w-9 h-9 rounded-lg bg-[var(--status-success-soft)] text-[var(--status-success)] border border-[rgba(18,138,71,0.2)] flex items-center justify-center shrink-0 mt-0.5">
              <Truck className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h3 id="client-shipment-detail-title" className="font-mono text-base font-bold text-[var(--text-primary)] tracking-tight">{internalRef}</h3>
                <span className={`px-2 py-0.5 rounded text-[11px] font-bold ${statusCfg.color}`}>{statusCfg.label}</span>
                <CodIcon shipment={{ cod_value: codAmountCents ? codAmountCents / 100 : 0, is_cod: isCOD }} />
              </div>
              <p className="text-[11px] text-[var(--text-tertiary)] mt-0.5">
                Detalhes do envio · Criado a {dateFormatted}
                {carrierTracking && <> · {externalTrackingUrl ? "FedEx" : isCorreos ? "Correos" : "CTT"} <span className="font-mono font-semibold text-[var(--text-secondary)]">{carrierTracking}</span></>}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar detalhes do envio"
            className="w-11 h-11 sm:w-8 sm:h-8 rounded flex items-center justify-center text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[var(--surface-muted)] transition-colors shrink-0"
          >
            <X className="w-4.5 h-4.5" />
          </button>
        </div>

        {/* Quick action toolbar */}
        <div className="px-5 py-2.5 border-b border-[var(--border-subtle)] bg-[var(--canvas-bg)] shrink-0 flex items-center gap-1.5 overflow-x-auto text-xs font-semibold">
          <button type="button" onClick={printLabel} disabled={labelDisabled} title="Imprimir etiqueta em nova janela" className={toolbarPrimary}>
            <Printer className="w-3 h-3" />Imprimir Etiqueta
          </button>
          <button type="button" onClick={downloadLabel} disabled={labelDisabled} title="Descarregar etiqueta em PDF" className={toolbarButton}>
            <Download className="w-3 h-3" />Descarregar PDF
          </button>
          <Link
            href={externalTrackingUrl || `${basePath}/tracking?search=${encodeURIComponent(carrierTracking || internalRef || currentShipment.id)}`}
            target={externalTrackingUrl ? "_blank" : undefined}
            rel={externalTrackingUrl ? "noopener noreferrer" : undefined}
            onClick={onClose}
            className={toolbarButton}
          >
            <MapPin className="w-3 h-3" />{externalTrackingUrl ? "Tracking FedEx" : "Ver no Mapa"}
          </Link>
          <button type="button" onClick={() => { navigator.clipboard.writeText(carrierTracking || internalRef); setCopiedTracking(true); setTimeout(() => setCopiedTracking(false), 2000) }} className={toolbarButton}>
            {copiedTracking ? <Check className="w-3 h-3 text-[var(--status-success)]" /> : <Copy className="w-3 h-3" />}Copiar Tracking
          </button>
          {!externalTrackingUrl && (
            <button
              type="button"
              onClick={handleSyncTracking}
              disabled={isSyncing}
              aria-label="Sincronizar rastreio"
              title={isCorreos ? "Consultar a Correos Express para obter novas leituras" : "Consultar os CTT para obter novas leituras"}
              className="ml-auto h-8 w-8 shrink-0 rounded-md border border-[var(--border-strong)] bg-[var(--surface-bg)] hover:bg-[var(--surface-muted)] shadow-2xs flex items-center justify-center disabled:opacity-50"
            >
              <RefreshIcon className={`w-4 h-4 ${isSyncing ? "animate-spin text-[var(--accent)]" : "text-[var(--text-secondary)]"}`} />
            </button>
          )}
        </div>

        {/* Tab Navigation */}
        <div className="flex border-b border-[var(--border-subtle)] px-6 bg-[var(--surface-muted)] shrink-0">
          <button
            type="button"
            onClick={() => setActiveTab("tracking")}
            className={`py-2.5 px-3 text-xs font-bold border-b-2 flex items-center gap-1.5 transition-colors cursor-pointer ${
              activeTab === "tracking"
                ? "border-[var(--accent)] text-[var(--accent)]"
                : "border-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:border-[var(--border-strong)]"
            }`}
          >
            <History className="w-3.5 h-3.5" />
            <span>Rastreio & Histórico ({timelineEvents.length})</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab("dados")}
            className={`py-2.5 px-3 text-xs font-bold border-b-2 flex items-center gap-1.5 transition-colors cursor-pointer ${
              activeTab === "dados"
                ? "border-[var(--accent)] text-[var(--accent)]"
                : "border-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:border-[var(--border-strong)]"
            }`}
          >
            <Layers className="w-3.5 h-3.5" />
            <span>Ficha & Moradas</span>
          </button>
        </div>

        {/* Modal Body */}
        <div className="p-6 overflow-y-auto flex-1 space-y-6 bg-[var(--surface-bg)]">
          
          {/* TAB 1: RASTREIO E TIMELINE */}
          {activeTab === "tracking" && externalTrackingUrl && (
            <div className="space-y-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-bg)] p-5">
              <h4 className="flex items-center gap-2 text-sm font-semibold"><Truck className="h-4 w-4" />Tracking FedEx</h4>
              <p className="text-sm text-[var(--text-secondary)]">Número registado pela equipa Linke: <strong className="select-text font-mono">{carrierTracking}</strong></p>
              <p className="text-sm text-[var(--text-secondary)]">Consulte o estado e os movimentos da entrega diretamente no site da FedEx.</p>
              <div className="flex flex-wrap gap-2">
                <a href={externalTrackingUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-2 rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-white"><ExternalLink className="h-4 w-4" />Acompanhar na FedEx</a>
                <button type="button" onClick={handleCopyTrackingLink} className="rounded-lg border border-[var(--border-subtle)] px-4 py-2 text-sm">{copiedLink ? "Copiado!" : "Copiar link"}</button>
              </div>
            </div>
          )}
          {activeTab === "tracking" && !externalTrackingUrl && (
            <div className="space-y-6">
              
              {/* Stepper Visual */}
              <div className="bg-[var(--surface-bg)] p-5 rounded-xl border border-[var(--border-subtle)] shadow-2xs">
                <h4 className="text-xs font-bold text-[var(--text-primary)] mb-4 flex items-center gap-2">
                  <Truck className="w-4 h-4 text-[var(--accent)]" />
                  <span>Progresso do Envio na Rede {isCorreos ? "Correos Express" : "CTT"}</span>
                </h4>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 relative">
                  {steps.map((step, idx) => {
                    const status = getStepStatus(step.key)
                    const isCompleted = status === "completed"
                    const isCurrent = status === "current"
                    const isFailed = status === "failed"

                    return (
                      <div 
                        key={step.key}
                        className={`p-3.5 rounded-xl border flex flex-col justify-between transition-all ${
                          isFailed ? "bg-[var(--status-critical-soft)] border-[rgba(220,38,38,0.2)] text-[var(--status-critical)]" :
                          isCurrent ? "bg-[var(--accent-soft)] border-[var(--accent)] ring-2 ring-[rgba(18,138,71,0.2)]" :
                          isCompleted ? "bg-[var(--status-success-soft)] border-[rgba(18,138,71,0.2)] text-[var(--status-success)]" :
                          "bg-[var(--surface-muted)] border-[var(--border-subtle)] opacity-60 text-[var(--text-tertiary)]"
                        }`}
                      >
                        <div className="flex items-center justify-between mb-2">
                          <span className="font-mono text-xs font-bold uppercase tracking-wider">
                            Etapa {idx + 1}
                          </span>
                          <span className="w-5 h-5 rounded-full flex items-center justify-center font-bold text-xs shadow-2xs">
                            {isCompleted ? (
                              <CheckCircle2 className="w-5 h-5 text-[var(--status-success)]" />
                            ) : isCurrent ? (
                              <span className="w-3 h-3 rounded-full bg-[var(--accent)] animate-ping" />
                            ) : isFailed ? (
                              <AlertTriangle className="w-4 h-4 text-[var(--status-critical)]" />
                            ) : (
                              <span className="w-2 h-2 rounded-full bg-[var(--border-strong)]" />
                            )}
                          </span>
                        </div>
                        <div className="text-xs font-bold text-[var(--text-primary)]">
                          {step.label}
                        </div>
                        <div className="text-xs text-[var(--text-tertiary)] font-mono mt-0.5">
                          Pickagem: {step.eventCode}
                        </div>
                      </div>
                    )
                  })}
                </div>
              </div>

              {/* Partilhar Rastreio com o Cliente Final */}
              <div className="bg-[var(--accent-soft)] border border-[rgba(18,138,71,0.2)] rounded-xl p-4 flex flex-wrap items-center justify-between gap-3 shadow-2xs">
                <div className="flex items-center gap-3">
                  <div className="w-8 h-8 rounded-lg bg-[var(--surface-bg)] text-[var(--accent)] border border-[rgba(18,138,71,0.1)] flex items-center justify-center font-bold">
                    <Share2 className="w-4 h-4" />
                  </div>
                  <div>
                    <h5 className="text-xs font-bold text-[var(--text-primary)]">Partilhar Rastreio com o Cliente</h5>
                    <p className="text-xs text-[var(--text-secondary)]">Link público direto para o destinatário acompanhar a entrega</p>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleCopyTrackingLink}
                    className="px-3 py-1.5 bg-[var(--surface-bg)] hover:bg-[var(--surface-muted)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] border border-[var(--border-strong)] text-xs font-bold rounded-md shadow-2xs flex items-center gap-1.5 transition-all cursor-pointer"
                  >
                    {copiedLink ? <Check className="w-3.5 h-3.5 text-[var(--status-success)]" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copiedLink ? "Copiado!" : "Copiar"}</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleShareTrackingWhatsApp}
                    className="px-3 py-1.5 bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-xs font-bold rounded-md shadow-2xs flex items-center gap-1.5 transition-all cursor-pointer"
                  >
                    <MessageCircle className="w-3.5 h-3.5" />
                    <span>WhatsApp</span>
                  </button>
                  <a
                    href={externalTrackingUrl || `/tracking?trk=${encodeURIComponent(tracking)}`}
                    target="_blank"
                    rel="noreferrer"
                    className="p-1.5 bg-[var(--surface-dim)] hover:bg-[var(--surface-muted)] border border-[var(--border-subtle)] text-[var(--text-secondary)] rounded-md text-xs font-semibold flex items-center gap-1 transition-all"
                    title="Abrir portal de rastreio em novo separador"
                    aria-label="Abrir portal de rastreio em novo separador"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                </div>
              </div>

              {/* Incidência Banner (Se aplicável) */}
              {(currentStatus === "incidencia" || timelineEvents.some((e) => e.eventCode === "EMH" || e.eventCode === "EMN" || e.eventCode === "EDF")) && (
                <div className="bg-[var(--status-critical-soft)] border border-[rgba(220,38,38,0.2)] rounded-xl p-4 text-xs text-[var(--status-critical)] flex items-start gap-3 shadow-2xs">
                  <AlertTriangle className="w-5 h-5 text-[var(--status-critical)] shrink-0 mt-0.5" />
                  <div className="space-y-1 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <strong className="text-sm font-bold text-[var(--status-critical)]">Alerta de Incidência ({isCorreos ? "Correos Express" : "CTT Expresso"})</strong>
                      <span className="font-mono text-xs font-bold bg-[rgba(220,38,38,0.15)] text-[var(--status-critical)] px-2 py-0.5 rounded">
                        Entrega Não Conseguida
                      </span>
                    </div>
                    <p className="text-xs text-[var(--status-critical)] opacity-90">
                      {timelineEvents.slice().reverse().find((e) => e.isIncidencia || e.eventCode === "EMH")?.description ||
                       "O estafeta registou uma tentativa de entrega não conseguida na morada do destinatário."}
                    </p>
                    <div className="pt-1.5 flex items-center gap-2">
                      <button
                        type="button"
                        onClick={handleSyncTracking}
                        disabled={isSyncing}
                        className="px-3 py-1 bg-[var(--status-critical)] hover:opacity-90 disabled:opacity-50 text-white rounded-md font-bold text-xs transition-colors cursor-pointer flex items-center gap-1.5"
                      >
                        <RefreshIcon className={`w-4 h-4 ${isSyncing ? "animate-spin" : ""}`} />
                        <span>Verificar Atualização</span>
                      </button>
                    </div>
                  </div>
                </div>
              )}


              {/* Linha Temporal Cronológica de Pickagens */}
              <div className="bg-[var(--surface-bg)] p-5 rounded-xl border border-[var(--border-subtle)] shadow-2xs space-y-4">
                <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-3">
                  <h4 className="text-xs font-bold text-[var(--text-primary)] flex items-center gap-2">
                    <Clock className="w-4 h-4 text-[var(--accent)]" />
                    <span>Histórico de Pickagens</span>
                  </h4>
                  <span className="text-xs text-[var(--text-tertiary)] uppercase tracking-wider font-semibold">
                    {timelineEvents.length} evento(s)
                  </span>
                </div>

                {loadingTimeline ? (
                  <div className="p-8 text-center text-[var(--text-secondary)] text-xs font-semibold">
                    <Loader2 className="w-5 h-5 animate-spin mx-auto mb-2 text-[var(--accent)]" />
                    <span>A carregar histórico de tracking...</span>
                  </div>
                ) : timelineEvents.length === 0 ? (
                  <div className="p-8 text-center bg-[var(--surface-dim)] rounded-xl border border-dashed border-[var(--border-strong)] my-2">
                    <div className="w-10 h-10 rounded-full bg-[var(--surface-muted)] border border-[var(--border-strong)] text-[var(--text-tertiary)] flex items-center justify-center mx-auto mb-2.5">
                      <Clock className="w-5 h-5" />
                    </div>
                    <p className="text-xs font-bold text-[var(--text-secondary)] mb-1 uppercase tracking-wider">Aguardar Pickagens</p>
                    <p className="text-xs text-[var(--text-tertiary)] max-w-sm mx-auto">
                      Ainda não existem leituras óticas registadas para este envio. O histórico será preenchido automaticamente.
                    </p>
                  </div>
                ) : (
                  <div className="relative pl-6 space-y-6 before:absolute before:left-2.5 before:top-3 before:bottom-3 before:w-px before:bg-[var(--border-strong)]">
                    {timelineEvents.map((ev, idx) => {
                      const isLatest = idx === timelineEvents.length - 1
                      const dateStr = ev.timestamp
                        ? new Date(ev.timestamp).toLocaleDateString("pt-PT", {
                            day: "2-digit",
                            month: "2-digit",
                            year: "numeric",
                            hour: "2-digit",
                            minute: "2-digit",
                          })
                        : "—"

                      const isIncidencia = ev.isIncidencia || ev.eventCode === "EMH" || ev.eventCode === "EMN" || ev.eventCode === "EDF"
                      const isEntregue = ev.eventCode === "EMI"
                      const isDistribuicao = ev.eventCode === "EMZ"
                      const isDevolvido = ev.eventCode === "EMV"

                      return (
                        <div key={ev.id || idx} className="relative group">
                          {/* Dot */}
                          <div className={`absolute -left-6 top-1.5 w-3.5 h-3.5 rounded-full border-2 border-[var(--surface-bg)] shadow-2xs ${
                            isIncidencia
                              ? "bg-[var(--status-critical)] ring-4 ring-[rgba(220,38,38,0.1)]"
                              : isEntregue
                              ? "bg-[var(--status-success)] ring-4 ring-[rgba(18,138,71,0.1)]"
                              : isLatest
                              ? "bg-[var(--accent)] ring-4 ring-[rgba(18,138,71,0.1)]"
                              : "bg-[var(--text-tertiary)]"
                          }`} />

                          <div className={`transition-colors p-3.5 rounded-xl border ${
                            isIncidencia
                              ? "bg-[var(--status-critical-soft)] border-[rgba(220,38,38,0.2)] text-[var(--status-critical)] shadow-2xs"
                              : isEntregue
                              ? "bg-[var(--status-success-soft)] border-[rgba(18,138,71,0.2)] text-[var(--status-success)]"
                              : isDistribuicao
                              ? "bg-[var(--status-info-soft)] border-[rgba(37,99,235,0.2)] text-[var(--status-info)]"
                              : isDevolvido
                              ? "bg-[var(--status-warning-soft)] border-[rgba(217,119,6,0.2)] text-[var(--status-warning)]"
                              : "bg-[var(--surface-muted)] hover:bg-[var(--surface-dim)] border-[var(--border-subtle)]"
                          }`}>
                            <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
                              <div className="flex items-center gap-2">
                                <span className={`font-mono text-xs font-bold uppercase tracking-wider px-1.5 py-0.5 rounded ${
                                  isIncidencia
                                    ? "bg-[var(--status-critical)] text-white"
                                    : isEntregue
                                    ? "bg-[var(--status-success)] text-white"
                                    : isDistribuicao
                                    ? "bg-[var(--status-info)] text-white"
                                    : "bg-[var(--surface-dim)] border border-[var(--border-strong)] text-[var(--text-primary)]"
                                }`}>
                                  {ev.eventCode}
                                </span>
                                <span className={`text-xs font-bold ${
                                  isIncidencia ? "text-[var(--status-critical)]" : isEntregue ? "text-[var(--status-success)]" : "text-[var(--text-primary)]"
                                }`}>
                                  {ev.eventName}
                                </span>
                                {isIncidencia && (
                                  <span className="inline-flex items-center gap-1 text-xs font-bold uppercase tracking-wider bg-[rgba(220,38,38,0.15)] text-[var(--status-critical)] px-2 py-0.5 rounded-full">
                                    <AlertTriangle className="w-3 h-3" />
                                    <span>Incidência</span>
                                  </span>
                                )}
                              </div>
                              <span className="text-xs font-mono text-[var(--text-tertiary)] font-semibold">
                                {dateStr}
                              </span>
                            </div>

                            <p className={`text-xs mt-1 ${
                              isIncidencia ? "font-medium" : "text-[var(--text-secondary)]"
                            }`}>
                              {ev.description}
                            </p>

                            <div className="flex items-center gap-1.5 text-xs text-[var(--text-tertiary)] mt-2 font-medium uppercase tracking-wider text-xs">
                              <MapPin className="w-3 h-3 text-[var(--text-tertiary)]" />
                              <span>{ev.location || (isCorreos ? "Rede Correos Express" : "Rede CTT Expresso")}</span>
                            </div>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>

            </div>
          )}

          {/* TAB 2: FICHA DO ENVIO — drawer-style cards with every detail on record */}
          {activeTab === "dados" && (
            <div className="space-y-5 text-xs">
              {/* Resumo */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                <div className={statCard}>
                  <span className={sectionLabel}>Serviço</span>
                  <div className="flex items-center gap-2 min-w-0">
                    {getShipmentCarrierLogo(currentShipment) && (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={getShipmentCarrierLogo(currentShipment)} alt="" className="w-5 h-5 object-contain shrink-0" />
                    )}
                    <span className="font-bold text-[var(--text-primary)] truncate">{getClientServiceName(serviceType)}</span>
                  </div>
                </div>
                <div className={statCard}>
                  <span className={sectionLabel}>Volumes</span>
                  <span className="font-mono font-bold text-sm text-[var(--text-primary)]">{details?.packageCount ?? volumes}</span>
                </div>
                <div className={statCard}>
                  <span className={sectionLabel}>Peso faturado</span>
                  <span className="font-mono font-bold text-sm text-[var(--text-primary)]">{kg(details?.billingWeightKg ?? details?.weightKg)}</span>
                </div>
                <div className={`${statCard} ${isCOD ? "border-[rgba(18,138,71,0.3)] bg-[var(--accent-soft)]" : ""}`}>
                  <span className={sectionLabel}>Cobrança</span>
                  <span className={`font-mono font-bold text-sm ${isCOD ? "text-[var(--accent)]" : "text-[var(--text-tertiary)]"}`}>{isCOD ? codAmount : "Não"}</span>
                </div>
              </div>

              {/* Entidades & Localizações */}
              <div className="space-y-2">
                <span className={sectionLabel}>Entidades &amp; Localizações</span>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 bg-[var(--surface-muted)] p-3.5 rounded-xl border border-[var(--border-subtle)]">
                  <div className="space-y-1 min-w-0">
                    <span className="text-[10px] font-bold text-[var(--text-tertiary)] uppercase tracking-wide flex items-center gap-1">
                      <span className="text-[var(--accent)]">↑</span> Expedidor
                    </span>
                    <p className="font-bold text-xs text-[var(--text-primary)] break-words">{currentShipment.sender_name || "—"}</p>
                    <p className="text-[11px] text-[var(--text-secondary)] break-words">{currentShipment.sender_address || "—"}</p>
                    <p className="text-[10px] font-mono text-[var(--text-tertiary)]">{currentShipment.sender_zip4 ? `${currentShipment.sender_zip4}${currentShipment.sender_zip3 ? `-${currentShipment.sender_zip3}` : ""}` : "—"}</p>
                    {(details?.senderPhone || currentShipment.sender_phone) && (
                      <p className="text-[11px] text-[var(--text-secondary)] flex items-center gap-1.5"><Phone className="w-3 h-3 text-[var(--text-tertiary)]" />{details?.senderPhone || currentShipment.sender_phone}</p>
                    )}
                  </div>
                  <div className="space-y-1 min-w-0 sm:border-l sm:border-[var(--border-subtle)] sm:pl-2.5 border-t sm:border-t-0 border-[var(--border-subtle)] pt-2.5 sm:pt-0">
                    <span className="text-[10px] font-bold text-[var(--text-tertiary)] uppercase tracking-wide flex items-center gap-1">
                      <MapPin className="w-2.5 h-2.5 text-[var(--status-info)]" /> Destinatário
                    </span>
                    <p className="font-bold text-xs text-[var(--text-primary)] break-words">{recipientName || "—"}</p>
                    <p className="text-[11px] text-[var(--text-secondary)] break-words">{recipientAddress || "—"}</p>
                    <p className="text-[10px] font-mono text-[var(--text-tertiary)]">
                      {[recipientZip, details?.recipientCity || recipientCity, details?.recipientCountry ? countryNamePt(details.recipientCountry) : null].filter(Boolean).join(" · ") || "—"}
                    </p>
                    {currentShipment.recipient_phone && (
                      <p className="text-[11px] text-[var(--text-secondary)] flex items-center gap-1.5"><Phone className="w-3 h-3 text-[var(--text-tertiary)]" />{currentShipment.recipient_phone}</p>
                    )}
                    {currentShipment.recipient_email && (
                      <p className="text-[11px] text-[var(--text-secondary)] flex items-center gap-1.5 break-all"><Mail className="w-3 h-3 text-[var(--text-tertiary)] shrink-0" />{currentShipment.recipient_email}</p>
                    )}
                  </div>
                </div>
              </div>

              {/* Carga & Medidas */}
              <div className="space-y-2">
                <span className={sectionLabel}>Carga &amp; Medidas declaradas</span>
                <div className="bg-[var(--surface-bg)] p-3.5 rounded-xl border border-[var(--border-subtle)] divide-y divide-[var(--border-subtle)]">
                  {detailRow("Volumes", `${details?.packageCount ?? volumes} volume(s)`)}
                  {detailRow("Peso declarado", kg(details?.weightKg))}
                  {details?.parcelWeightsKg && details.parcelWeightsKg.length > 1 && detailRow("Peso por volume", details.parcelWeightsKg.map(w => kg(w)).join(" · "))}
                  {details?.dimensionsCm && detailRow("Dimensões (C × L × A)", `${details.dimensionsCm.length} × ${details.dimensionsCm.width} × ${details.dimensionsCm.height} cm`)}
                  {details?.volumetricWeightKg ? detailRow("Peso volumétrico", kg(details.volumetricWeightKg)) : null}
                  {detailRow("Peso faturado", kg(details?.billingWeightKg ?? details?.weightKg))}
                  {details?.islandTransportMode && detailRow("Transporte para ilhas", details.islandTransportMode === "air" ? "Aéreo" : details.islandTransportMode === "sea" ? "Marítimo" : "Outro")}
                  {details === undefined && <p className="pt-2 text-[11px] text-[var(--text-tertiary)] flex items-center gap-1.5"><Loader2 className="w-3 h-3 animate-spin" />A carregar detalhes…</p>}
                </div>
              </div>

              <CarrierMeasurementsPanel shipmentId={currentShipment.rawId || currentShipment.id} syncing={isSyncing}
                previous={currentShipment.parcel_summary}
                onUpdated={(summary, price) => {
                  const updated = { ...currentShipment, parcel_summary: summary, ...(price !== undefined ? { sell_price: price } : {}) }
                  setCurrentShipment(updated)
                  onUpdateShipment?.(updated)
                }} />

              {/* Serviços adicionais */}
              <div className="space-y-2">
                <span className={sectionLabel}>Serviços adicionais</span>
                <div className="bg-[var(--surface-bg)] p-3.5 rounded-xl border border-[var(--border-subtle)] divide-y divide-[var(--border-subtle)]">
                  {detailRow("Cobrança (COD)", isCOD ? codAmount : "Não", isCOD ? "text-[var(--accent)]" : undefined)}
                  {details?.specialFeesDescription && detailRow("Serviços especiais", details.specialFeesDescription)}
                  {details?.isReturn && detailRow("Tipo", "Guia de devolução")}
                  {details?.weightAdjustedAt && detailRow("Ajuste de peso", `Ajustado ao peso medido pela transportadora a ${new Date(details.weightAdjustedAt).toLocaleDateString("pt-PT")}`)}
                  {details?.priceAdjustedAt && detailRow("Ajuste de preço", `Preço revisto pela Linke a ${new Date(details.priceAdjustedAt).toLocaleDateString("pt-PT")}`)}
                </div>
              </div>

              <ShipmentNotesSection shipmentId={currentShipment.id} />

              {/* Preço do envio: same breakdown as the checkout */}
              <div className="space-y-2">
                <span className={sectionLabel}>Preço do envio</span>
                <div className="bg-[var(--surface-bg)] p-3.5 rounded-xl border border-[var(--border-subtle)]">
                  <ShipmentChargeBreakdown shipmentId={String(currentShipment.rawId || currentShipment.id)} sellPrice={currentShipment.sell_price} />
                </div>
              </div>
            </div>
          )}

        </div>

        {/* Modal Footer */}
        <div className="p-4 border-t border-[var(--border-subtle)] bg-[var(--surface-muted)] flex flex-wrap items-center justify-between gap-3">
          <div className="text-xs text-[var(--text-secondary)] font-bold uppercase tracking-wider">
            {currentShipment.payment_status === "paid" ? "Total Pago" : "Total Faturado"} <span className="normal-case font-medium">(s/ IVA)</span>: <strong className="text-[var(--text-primary)] font-mono text-sm ml-1">{currentShipment.sell_price ? `${Number(currentShipment.sell_price).toFixed(2)}€` : "0.00€"}</strong>
            {currentShipment.payment_status === "paid" && (
              <span className="ml-2 px-1.5 py-0.5 rounded bg-[var(--accent-soft)] text-[var(--accent)] border border-[var(--accent)]/25 text-xs font-bold normal-case tracking-normal">Pago</span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={printLabel}
              disabled={Boolean(labelLock) || ["anulado", "cancelado"].includes(currentShipment?.status || "")}
              className="disabled:opacity-40 disabled:cursor-not-allowed disabled:pointer-events-none px-4 py-2 bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white rounded-md text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer shadow-xs"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>Imprimir Etiqueta</span>
            </button>

            <button
              type="button"
              onClick={downloadLabel}
              disabled={Boolean(labelLock) || ["anulado", "cancelado"].includes(currentShipment?.status || "")}
              className="disabled:opacity-40 disabled:cursor-not-allowed disabled:pointer-events-none px-4 py-2 bg-[var(--surface-bg)] border border-[var(--border-strong)] hover:bg-[var(--surface-muted)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] rounded-md text-xs font-bold transition-colors flex items-center gap-1.5 cursor-pointer shadow-2xs"
            >
              <Download className="w-3.5 h-3.5 text-[var(--accent)]" />
              <span>Descarregar PDF</span>
            </button>

            <button
              type="button"
              onClick={onClose}
              className="px-5 py-2 bg-[var(--surface-dim)] hover:bg-[var(--surface-muted)] border border-[var(--border-strong)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] rounded-md text-xs font-bold transition-colors cursor-pointer shadow-2xs"
            >
              Fechar
            </button>
          </div>
        </div>

      </div>
    </div>
  )
}
