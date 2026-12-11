"use client"
import { clientCanPrintLabel, CLIENT_LABEL_LOCKED_MESSAGE } from "@/lib/shipments/label-access"
import { AnimatedNumber, Skeleton } from "@/components/ui/motion"
import { toast } from "sonner"
import { useLocalStorage } from "@/lib/use-local-storage"
import type { ShipmentRecord, ShipmentTimelineEvent } from "@/lib/services/shipments/types"
import { errorMessage } from "@/lib/errors"

import { ShipmentParcelWeight } from '@/components/shipments/ShipmentParcelWeight'
import { getClientServiceName } from '@/lib/services/client-service-label'

import * as React from "react"
import Link from "next/link"
import { 
  Package, 
  Receipt, 
  Building2, 
  BarChart3, 
  ShieldCheck, 
  MapPin, 
  PlusCircle,
  Percent,
  Search,
  Printer,
  ChevronLeft,
  ChevronRight,
  MoreVertical,
  Eye,
  Download,
  FileCheck2,
  Undo2,
  Trash2,
  X,
  Bell,
  Truck,
  LifeBuoy
} from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { syncCttTrackingAction, convertZplToPdfAction } from "@/app/actions/ctt"
import { printCttLabel, downloadCttLabel, downloadCertificateOnMobile } from "@/lib/label-utils"
import { fetchOfficialShipmentLabel } from "@/lib/official-shipment-label"
import { 
  getClientPortalStatsAction, 
  getShipmentLabelAction,
  createReturnShipmentAction, 
  deleteShipmentAction
} from "@/app/actions/shipments"
import { DEFAULT_CTT_SERVICES_PRICING } from "@/app/ops/entidades/clientes/types"
import { ClientShipmentDetailModal } from "@/app/app/components/ClientShipmentDetailModal"
import { ShipmentLateralDrawer } from "@/app/ops/envios/components/ShipmentLateralDrawer"
import { ShipmentPriceHover } from "@/components/shipments/ShipmentPriceHover"
import { getShipmentCarrierLogo } from "@/lib/carrier-logos"
import { getShipmentStatusConfig } from "@/lib/status-helpers"
import { CreditCard } from "lucide-react"
import { PAY_AS_YOU_GO_OVERDRAFT_LIMIT } from "@/lib/billing/client-balance"
import { ClientTopUpModal } from "@/app/app/components/ClientTopUpModal"
import { useClientScope } from "./ClientScope"
import { useOnlineOrderBadges } from "./useOnlineOrderBadges"
import { OnlineOrderIcon } from "@/components/shipments/OnlineOrderIcon"
import { ObservationsIcon } from "@/components/shipments/ObservationsIcon"
import { DeliveryDate, IssueDate, PickupDate } from "@/components/shipments/ShipmentDates"
import { CodIcon } from "@/components/shipments/CodIcon"
import { LabelPrintIcon, withLabelPrint } from "@/components/shipments/LabelPrintIcon"
import { PriceAdjustmentChip } from "@/components/shipments/PriceAdjustmentChip"
import { ClientSupportRequestDialog, shipmentSupportPrefill } from "./ClientSupportRequest"
import { useClientMessageCounter } from "./ClientMessages"
import { generateCttAcceptanceCertificateAction, downloadCttAcceptanceCertificateAction } from "@/app/actions/shipment-manifests"
import { ManifestDocuments } from "@/components/manifest-documents"
import type { CTTDocumentData } from "@/lib/services/ctt/ctt-types"
import { canSelectCttCertificate, canDownloadCttCertificate, hasCttClosure } from "@/lib/services/ctt/certificate-status"
import { useCttCertificateSelection, CttCertificateCheckbox, BulkLabelButtons } from "@/components/shipments/CttCertificateControls"
import { useBulkLabels } from "@/components/shipments/useBulkLabels"
import type { ClientMessage, MessagePage } from "@/lib/client-messages/types"
import { PageSizeSelect } from "./PageSizeSelect"
import { clientGreeting } from "@/lib/greeting"
import { LocalWeather } from "@/app/ops/components/LocalWeather"
import { HeaderClockDate } from "@/app/ops/components/HeaderClockDate"
import headerWidgetStyles from "@/app/ops/components/HeaderWidgetsRow.module.css"

export function ClientDashboard() {
  const { client: currentClient, basePath } = useClientScope()
  // Shipments created from imported web-store orders get a cart icon.
  const onlineOrderFor = useOnlineOrderBadges(currentClient.id)
  const messageCounter = useClientMessageCounter()
  const [unreadNotices, setUnreadNotices] = React.useState<ClientMessage[]>([])
  const [unreadNoticesTotal, setUnreadNoticesTotal] = React.useState(0)
  const [loadingStats, setLoadingStats] = React.useState(true)
  const [statsError, setStatsError] = React.useState(false)
  const [stats, setStats] = React.useState<{
    monthCount?: number
    monthDeliveredCount?: number
    monthRevenue?: number
    currentPeriodName?: string
    totalCount: number
    totalRevenue: number
    walletBalance?: number
    deliveredCount: number
    deliveryRate: number
    weeklyVolume: Array<{ day: string; count: number; height: string }>
    serviceBreakdown: Array<{ name: string; count: string; rawCount: number; share: number; color: string }>
    destinationRegions: Array<{ region: string; count: string; pct: number }>
    recentShipments: ShipmentRecord[]
    allShipments?: ShipmentRecord[]
    latestInvoice?: {
      id: string
      statement_number?: string
      moloni_document_number?: string
      total_value: number
      status?: string
      created_at?: string
      hasReceipt?: boolean
    } | null
    pendingInvoicesCount?: number
  }>({
    totalCount: 0,
    totalRevenue: 0,
    deliveredCount: 0,
    deliveryRate: 0,
    weeklyVolume: [
      { day: "Seg", count: 0, height: "0%" },
      { day: "Ter", count: 0, height: "0%" },
      { day: "Qua", count: 0, height: "0%" },
      { day: "Qui", count: 0, height: "0%" },
      { day: "Sex", count: 0, height: "0%" },
      { day: "Sáb", count: 0, height: "0%" },
      { day: "Dom", count: 0, height: "0%" },
    ],
    serviceBreakdown: [],
    destinationRegions: [],
    recentShipments: [],
    allShipments: [],
    latestInvoice: null,
    pendingInvoicesCount: 0,
  })

  const [dismissedInvoiceId, setDismissedInvoiceId] = useLocalStorage(`dismissed_inv_${currentClient.id}`)

  const [shipments, setShipments] = React.useState<ShipmentRecord[]>([])
  const [searchTerm, setSearchTerm] = React.useState("")
  const [statusFilter, setStatusFilter] = React.useState("todos")
  const [currentPage, setCurrentPage] = React.useState(1)
  const [openDropdownId, setOpenDropdownId] = React.useState<string | null>(null)
  const [selectedShipment, setSelectedShipment] = React.useState<ShipmentRecord | null>(null)
  const [drawerShipment, setDrawerShipment] = React.useState<ShipmentRecord | null>(null)
  const [generatingManifest, setGeneratingManifest] = React.useState(false)
  const [supportShipment, setSupportShipment] = React.useState<ShipmentRecord | null>(null)
  const [manifestData, setManifestData] = React.useState<{ fileName: string; base64: string; documents?: CTTDocumentData[] } | null>(null)
  const certificateSelection = useCttCertificateSelection(shipments, currentClient.id)
  const bulkLabels = useBulkLabels()
  // The printer icon turns green straight away; the server already recorded the print.
  const markPrinted = (ids: string[]) => { const set = new Set(ids); setShipments(prev => prev.map(s => set.has(s.id) ? withLabelPrint(s, true) : s)) }
  const certificateScope = React.useRef<string | null>(currentClient.id)
  React.useEffect(() => {
    certificateScope.current = currentClient.id
    return () => { certificateScope.current = null }
  }, [currentClient.id])
  const [isTopUpOpen, setIsTopUpOpen] = React.useState(false)

  const [pageSize, setPageSize] = React.useState(15)

  // Use URL params for top-up status feedback
  React.useEffect(() => {
    if (typeof window !== "undefined") {
      const url = new URL(window.location.href)
      const topup = url.searchParams.get("topup")
      if (topup === "success") {
        toast.success("Carregamento concluído. O valor será creditado assim que o pagamento for confirmado.")
        window.history.replaceState({}, '', window.location.pathname + window.location.search.replace(/&?topup=success/, ''))
      } else if (topup === "cancelled") {
        toast("O carregamento foi cancelado.")
        window.history.replaceState({}, '', window.location.pathname + window.location.search.replace(/&?topup=cancelled/, ''))
      }
    }
  }, [])

  const [statsClientKey, setStatsClientKey] = React.useState([currentClient.id, currentClient.short_name])
  if (statsClientKey[0] !== currentClient.id || statsClientKey[1] !== currentClient.short_name) {
    setStatsClientKey([currentClient.id, currentClient.short_name])
    setLoadingStats(true)
    setStatsError(false)
    setGeneratingManifest(false)
    setManifestData(null)
  }

  React.useEffect(() => {
    let active = true
    getClientPortalStatsAction(currentClient.id, currentClient.short_name).then(res => {
      if (!active) return
      if (res) {
        setStats(res)
        const list = res.allShipments || res.recentShipments || []
        setShipments(list)

        // Sincronização automática removida: o tracking é atualizado de forma central pelo Cron
      } else setStatsError(true)
      setLoadingStats(false)
    }).catch(() => {
      if (active) { setStatsError(true); setLoadingStats(false) }
    })
    return () => { active = false }
  }, [currentClient.id, currentClient.short_name])

  // Load unread operational notices sent from /ops/mensagens so they appear right on the Client Dashboard
  React.useEffect(() => {
    const controller = new AbortController()
    fetch(`/api/client-messages?clientId=${encodeURIComponent(currentClient.id)}&unread=1`, {
      cache: 'no-store',
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!res.ok) return
        const data: MessagePage = await res.json()
        if (!controller.signal.aborted) {
          setUnreadNotices(data.messages || [])
          setUnreadNoticesTotal(typeof data.unreadCount === 'number' ? data.unreadCount : (data.messages?.length || 0))
        }
      })
      .catch(() => {})
    return () => controller.abort()
  }, [currentClient.id])

  const handleDismissNotice = async (noticeId: string) => {
    setUnreadNotices((prev) => prev.filter((m) => m.id !== noticeId))
    setUnreadNoticesTotal((prev) => Math.max(0, prev - 1))
    try {
      const res = await fetch('/api/client-messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'read', clientId: currentClient.id, ids: [noticeId] }),
      })
      if (res.ok) {
        void messageCounter?.refresh()
      }
    } catch {}
  }

  // Handle click outside dropdown
  React.useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (!(e.target as Element).closest(".action-dropdown")) {
        setOpenDropdownId(null)
      }
    }
    document.addEventListener("mousedown", handleClickOutside)
    return () => document.removeEventListener("mousedown", handleClickOutside)
  }, [])


  // Filtered shipments
  const filteredShipments = React.useMemo(() => {
    return shipments.filter((item) => {
      const q = searchTerm.toLowerCase().trim()
      const ref = (item.tracking_number || item.id || "").toLowerCase()
      const internalRef = (item.reference || "").toLowerCase()
      const cttRef = (item.carrier_tracking_number || item.ctt_object_id || "").toLowerCase()
      const rec = (item.recipient_name || "").toLowerCase()
      const addr = (item.recipient_address || "").toLowerCase()

      const matchesSearch = !q || ref.includes(q) || internalRef.includes(q) || cttRef.includes(q) || rec.includes(q) || addr.includes(q)
      const matchesStatus = statusFilter === "todos" || item.status === statusFilter

      return matchesSearch && matchesStatus
    })
  }, [shipments, searchTerm, statusFilter])

  // Reset page when search or filter changes
  const [observedInputs1, setObservedInputs1] = React.useState<readonly unknown[] | null>(null)
  if (observedInputs1 === null || !Object.is(observedInputs1[0], searchTerm) || !Object.is(observedInputs1[1], statusFilter)) {
    setObservedInputs1([searchTerm, statusFilter])

    setCurrentPage(1)
  
  }

  // Paginated slice (15 per page)
  const totalPages = Math.ceil(filteredShipments.length / pageSize) || 1
  const paginatedShipments = React.useMemo(() => {
    const startIndex = (currentPage - 1) * pageSize
    return filteredShipments.slice(startIndex, startIndex + pageSize)
  }, [filteredShipments, currentPage, pageSize])

  /** Every selected CTT shipment goes into one CTT batch, so a single certificate covers all of them. */
  const handleGenerateManifest = async (ids: string[]) => {
    const manifestIds = [...new Set(ids)]
    if (!manifestIds.length) return
    if (generatingManifest) return
    const requestedScope = currentClient.id

    setGeneratingManifest(true)
    try {
      const res = await generateCttAcceptanceCertificateAction(manifestIds)
      if (certificateScope.current !== requestedScope) return
      if (res.success) {
        if (res.manifestPdfBase64) setManifestData({
          fileName: "Certificado_Aceitacao_CTT.pdf",
          base64: res.manifestPdfBase64,
          documents: res.documents
        })
        if (res.manifestPdfBase64) downloadCertificateOnMobile(res.manifestPdfBase64)
        const closedIds = new Set(res.shipmentIds || manifestIds)
        setShipments(previous => previous.map(shipment => closedIds.has(shipment.id) ? { ...shipment, ctt_closed_at: new Date().toISOString() } : shipment))
        certificateSelection.clear()
        if (res.warning) toast.warning(res.warning)
      } else {
        toast.error(res.error || "Não foi possível obter o certificado de aceitação CTT.")
      }
    } catch (e) {
      if (certificateScope.current !== requestedScope) return
      toast.error("Erro ao obter certificado CTT: " + errorMessage(e))
    } finally {
      if (certificateScope.current === requestedScope) setGeneratingManifest(false)
    }
  }

  const downloadSavedCertificate = async (id: string) => {
    if (generatingManifest) return
    const requestedScope = currentClient.id
    setGeneratingManifest(true)
    try {
      const res = await downloadCttAcceptanceCertificateAction(id)
      if (certificateScope.current !== requestedScope) return
      if (res.success && res.manifestPdfBase64) {
        setManifestData({ fileName: "Certificado_Aceitacao_CTT.pdf", base64: res.manifestPdfBase64, documents: res.documents })
        downloadCertificateOnMobile(res.manifestPdfBase64)
      } else toast.error(res.error || "O certificado original não está guardado. Contacte a equipa Ops.")
    } catch {
      if (certificateScope.current === requestedScope) toast.error("Não foi possível carregar o certificado guardado.")
    } finally {
      if (certificateScope.current === requestedScope) setGeneratingManifest(false)
    }
  }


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

  const fetchLabelForShipment = async (item: ShipmentRecord, fallbackRef?: string): Promise<string | null> => {
    const rawLabel = await fetchOfficialShipmentLabel(item, id => getShipmentLabelAction(id, true), [fallbackRef])
    return resolveLabel(rawLabel)
  }

  const printLabel = async (shipmentItem: ShipmentRecord) => {
    if (["anulado", "cancelado"].includes(shipmentItem.status || "")) { toast.error("Este envio foi anulado. Já não é possível imprimir a etiqueta."); return }
    if (!clientCanPrintLabel(shipmentItem.status)) { toast.error(CLIENT_LABEL_LOCKED_MESSAGE); return }
    const label = await fetchLabelForShipment(shipmentItem)
    if (label) {
      if (await printCttLabel(label)) markPrinted([shipmentItem.id])
    } else {
      toast.error("A etiqueta oficial da transportadora ainda não está disponível para este envio.")
    }
  }

  const downloadLabel = async (shipmentItem: ShipmentRecord, ref: string) => {
    if (["anulado", "cancelado"].includes(shipmentItem.status || "")) { toast.error("Este envio foi anulado. Já não é possível imprimir a etiqueta."); return }
    if (!clientCanPrintLabel(shipmentItem.status)) { toast.error(CLIENT_LABEL_LOCKED_MESSAGE); return }
    const label = await fetchLabelForShipment(shipmentItem, ref)
    if (label) {
      const carrier = (shipmentItem?.transportadora || shipmentItem?.servico || "").toLowerCase().includes("correos") ? "Correos" : "CTT"
      if (await downloadCttLabel(label, `${ref || "envio"}_Etiqueta_${carrier}.pdf`)) markPrinted([shipmentItem.id])
    } else {
      toast.error("A etiqueta oficial da transportadora ainda não está disponível para este envio.")
    }
  }

  // Contractual and pricing details from real client record
  const discountPct = currentClient?.pricing?.discount_pct ?? 0
  const fuelPct = currentClient?.pricing?.standard_fuel_surcharge_pct ?? currentClient?.pricing?.fuel_surcharge_pct ?? 12.5
  const paymentTerms = currentClient?.payment_terms || "Pronto Pagamento"
  const activeServices = (currentClient?.pricing?.services_pricing || DEFAULT_CTT_SERVICES_PRICING).filter(s => s.is_enabled)

  // Real credit calculation
  // Só pré-pagamento tem saldo. Em conta corrente o cliente vê apenas o que tem por liquidar.
  const availableCredit = stats.walletBalance !== undefined ? stats.walletBalance : (currentClient?.credit_limit ?? 0) - stats.totalRevenue
  const isWalletBlocked = currentClient?.billing_type === 'pay_as_you_go' && availableCredit <= PAY_AS_YOU_GO_OVERDRAFT_LIMIT

  if (statsError) return (
    <div className="p-8 text-sm text-[var(--text-secondary)]" role="status">
      <h1 className="text-lg font-semibold text-[var(--text-primary)]">{currentClient.legal_name || currentClient.short_name}</h1>
      <p>Não foi possível carregar os dados desta conta.</p>
    </div>
  )
  if (loadingStats) return <ClientDashboardSkeleton name={currentClient.legal_name || currentClient.short_name} />

  return (
    <div className="flex flex-col gap-6 max-w-7xl mx-auto font-sans relative">

      {/* Detalhes do Envio Modal (Read-Only Mirror of Creation Form) */}
      <ClientSupportRequestDialog key={supportShipment?.id ?? "none"} open={!!supportShipment} onOpenChange={open => { if (!open) setSupportShipment(null) }} prefill={supportShipment ? shipmentSupportPrefill(supportShipment) : undefined} />
      <ClientShipmentDetailModal 
        clientView
        shipment={selectedShipment} 
        onClose={() => setSelectedShipment(null)} 
        onUpdateShipment={(updated) => {
          setShipments(prev => prev.map(s => s.id === updated.id ? { ...s, ...updated } : s))
        }}
      />
      <ShipmentLateralDrawer
        shipment={drawerShipment}
        isOpen={Boolean(drawerShipment)}
        onClose={() => setDrawerShipment(null)}
        onOpenFullModal={() => { if (drawerShipment) setSelectedShipment(drawerShipment); setDrawerShipment(null) }}
        onOpenIncidencia={() => { if (drawerShipment) setSupportShipment(drawerShipment); setDrawerShipment(null) }}
        onUpdateShipment={(updated) => {
          // Only carrier-confirmed fields change here; keep the row's own status/identity.
          const patch = { parcel_summary: updated.parcel_summary, sell_price: updated.sell_price, ...(updated.label_print ? { label_print: updated.label_print } : {}) }
          setShipments(prev => prev.map(s => s.id === updated.id ? { ...s, ...patch } : s))
          setDrawerShipment(current => current && current.id === updated.id ? { ...current, ...patch } : current)
        }}
      />
      
      {/* Top Welcome & Client Header Banner */}
      <div className="bg-[var(--surface-bg)] rounded-lg border border-[var(--border-subtle)] p-6 flex flex-col xl:flex-row items-stretch xl:items-center justify-between gap-6">

        <div className="space-y-1.5 min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-xs font-bold px-2 py-0.5 rounded-md bg-[var(--surface-muted)] text-[var(--text-primary)] border border-[var(--border-subtle)] flex items-center gap-1.5 shadow-2xs">
              <Building2 className="w-3.5 h-3.5 text-[var(--accent)]" />
              {currentClient?.code || "CLIENTE"}
            </span>
            {currentClient?.city && (
              <span className="text-xs text-[var(--text-tertiary)] flex items-center gap-1 font-medium">
                <MapPin className="w-3.5 h-3.5 text-[var(--text-tertiary)]" />
                Sede: {currentClient.city}
              </span>
            )}
            <span className="text-xs text-[var(--text-tertiary)]">•</span>
            <span className="inline-flex items-center gap-1.5 text-xs text-[var(--accent)] font-semibold">
              <span className="w-1.5 h-1.5 rounded-full bg-[var(--accent)]" />
              Conta Ativa
            </span>
          </div>

          <h1 className="text-xl sm:text-2xl font-semibold tracking-tight text-[var(--text-primary)]">
            {/* Hora de Lisboa no servidor e no browser; um minuto de diferença na fronteira não deve partir a hidratação. */}
            <span suppressHydrationWarning>{clientGreeting()}</span>, {currentClient?.legal_name || currentClient?.short_name || "bem-vindo ao Portal de Envios"}
          </h1>

          <p className="text-xs sm:text-sm text-[var(--text-secondary)] max-w-2xl leading-relaxed">
            Crie envios, acompanhe as entregas e consulte as faturas da sua loja.
          </p>
        </div>

        <div className="flex flex-col md:flex-row md:items-center gap-3 shrink-0">
          {/* Tempo da sede + data/hora. O calendário de Ops não entra aqui: tem eventos internos da equipa. */}
          {/* No telemóvel a temperatura está na barra de topo e o relógio não aparece. */}
          <div className="tms-desktop-only">
          <div className={`${headerWidgetStyles.row} ${headerWidgetStyles.pair} w-full md:w-[440px]`}>
            <LocalWeather defaultCity={currentClient?.city || undefined} storageKey="tms_portal_weather_location" />
            <HeaderClockDate />
          </div>
          </div>

        <div className="flex flex-row md:flex-col items-stretch gap-2 [&>*]:justify-center">
          {currentClient?.billing_type === 'pay_as_you_go' ? (
            <button
              type="button"
              onClick={() => setIsTopUpOpen(true)}
              className="px-4 py-2.5 bg-[var(--surface-bg)] hover:bg-[var(--surface-muted)] border border-[var(--border-strong)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] rounded-lg text-xs font-semibold shadow-2xs flex items-center gap-2 transition-colors cursor-pointer"
            >
              <CreditCard className="w-4 h-4 text-[var(--text-tertiary)]" />
              <span>Carregar Saldo</span>
            </button>
          ) : null /* Conta corrente clients are invoiced; top-ups don't apply, so no dead button. */}
          
          {isWalletBlocked ? (
            <button
              type="button"
              onClick={() => {
                toast.error("Sem saldo disponível. Carregue saldo para voltar a criar envios.")
                setIsTopUpOpen(true)
              }}
              className="px-4 py-2.5 bg-[var(--surface-dim)] text-[var(--text-tertiary)] border border-[var(--border-strong)] rounded-lg text-xs font-semibold flex items-center gap-2 cursor-not-allowed shadow-2xs"
            >
              <PlusCircle className="w-4 h-4 text-[var(--text-tertiary)]" />
              <span>Novo Envio (Bloqueado)</span>
            </button>
          ) : (
            <Link
              href={`${basePath}/criar-guia`}
              className="px-5 py-2.5 bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white rounded-lg text-xs font-semibold shadow-xs flex items-center gap-2 transition-colors cursor-pointer"
            >
              <PlusCircle className="w-4 h-4 text-white" />
              <span>Novo Envio</span>
            </Link>
          )}
        </div>
        </div>
      </div>

      <ClientTopUpModal 
        isOpen={isTopUpOpen} 
        onClose={() => setIsTopUpOpen(false)} 
        clientId={currentClient?.id || ""} 
      />

      {/* Avisos / Mensagens enviadas pela Equipa Linke */}
      {unreadNotices.length > 0 && (
        <div className="bg-[var(--surface-bg)] border border-[var(--border-subtle)] border-l-4 border-l-[var(--accent)] rounded-xl p-4 shadow-2xs flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 animate-in fade-in slide-in-from-top-2">
          <div className="flex items-start gap-3 min-w-0">
            <div className="w-10 h-10 rounded-lg bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center shrink-0 mt-0.5">
              <Bell className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-bold uppercase tracking-wider text-[var(--accent)] bg-[var(--accent-soft)] px-2 py-0.5 rounded">
                  Mensagem da Linke
                </span>
                {unreadNoticesTotal > 1 && (
                  <span className="text-xs font-bold text-[var(--text-secondary)] bg-[var(--surface-bg)] border border-[var(--accent)]/25 px-1.5 py-0.5 rounded">
                    +{unreadNoticesTotal - 1} por ler
                  </span>
                )}
              </div>
              <p className="text-xs sm:text-sm text-[var(--text-primary)] font-semibold mt-1">
                {unreadNotices[0].title}
              </p>
              <p className="text-xs text-[var(--text-secondary)] mt-0.5 whitespace-pre-line break-words line-clamp-3">
                {unreadNotices[0].body}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 self-end sm:self-center shrink-0">
            <Link
              href={`${basePath}/mensagens`}
              className="px-3.5 py-2 bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-xs font-semibold rounded-lg shadow-xs transition-colors flex items-center gap-1.5 cursor-pointer"
            >
              <span>Ver Mensagens</span>
              <ChevronRight className="w-3.5 h-3.5" />
            </Link>
            <button
              type="button"
              onClick={() => void handleDismissNotice(unreadNotices[0].id)}
              className="text-[var(--text-tertiary)] hover:text-[var(--text-primary)] p-1.5 rounded-md hover:bg-[var(--surface-muted)] transition-colors cursor-pointer"
              title="Marcar como lida"
              aria-label="Marcar mensagem como lida"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* Aviso discreto da última fatura */}
      {stats.latestInvoice && dismissedInvoiceId !== stats.latestInvoice.id && (
        <div className="flex flex-col gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-bg)] px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
          <p className="min-w-0 text-sm text-[var(--text-secondary)]">
            <span className="font-medium text-[var(--text-primary)]">Fatura {stats.latestInvoice.moloni_document_number || stats.latestInvoice.statement_number}</span>
            <span className="mx-1.5 text-[var(--text-tertiary)]" aria-hidden>·</span>
            <span className="tabular-nums">{stats.latestInvoice.total_value.toLocaleString("pt-PT", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} € + IVA</span>
            <span className="mx-1.5 text-[var(--text-tertiary)]" aria-hidden>·</span>
            <span className={stats.latestInvoice.hasReceipt ? "" : "text-[var(--status-warning)]"}>
              {stats.latestInvoice.hasReceipt ? "Paga" : "Por pagar"}
            </span>
          </p>
          <div className="flex shrink-0 items-center gap-1 self-end sm:self-auto">
            <Link href={`${basePath}/faturas`} className="rounded-md px-2.5 py-1.5 text-sm font-medium text-[var(--accent)] hover:bg-[var(--surface-muted)] transition-colors">
              Ver fatura
            </Link>
            {stats.latestInvoice.id && (
              <a
                href={`/api/statements/${encodeURIComponent(String(stats.latestInvoice.statement_number || stats.latestInvoice.id))}/moloni-pdf`}
                target="_blank"
                rel="noreferrer"
                download={`Fatura_${String(stats.latestInvoice.moloni_document_number || stats.latestInvoice.statement_number || 'Doc').replace(/[\/\\]/g, '_')}.pdf`}
                className="rounded-md px-2.5 py-1.5 text-sm font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-muted)] hover:text-[var(--text-primary)] transition-colors"
              >
                Descarregar PDF
              </a>
            )}
            <button
              type="button"
              onClick={() => {
                setDismissedInvoiceId(stats.latestInvoice?.id || 'dismissed')
                try {
                  localStorage.setItem(`dismissed_inv_${currentClient.id}`, stats.latestInvoice?.id || '')
                } catch {}
              }}
              className="rounded-md p-1.5 text-[var(--text-tertiary)] hover:bg-[var(--surface-muted)] hover:text-[var(--text-primary)] transition-colors"
              title="Dispensar aviso"
              aria-label="Dispensar aviso da fatura"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}

      {/* Indicadores Principais (Estilo Visão Geral TMS Linke) */}
      <section aria-label="Indicadores principais" className="overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-bg)] shadow-2xs">
        <div className="grid grid-cols-2 xl:grid-cols-4 gap-px bg-[var(--border-subtle)]">
          
          {/* KPI 1: Envios do Mês */}
          <div className="min-w-0 border-t-4 bg-[var(--surface-bg)] p-3 sm:p-5 flex flex-col justify-between" style={{ borderTopColor: "#008A4B" }}>
            <div className="flex min-w-0 items-center gap-2 sm:gap-2.5 text-sm font-medium text-[var(--text-primary)]">
              <span className="flex h-6 w-6 sm:h-8 sm:w-8 shrink-0 items-center justify-center rounded-md text-white bg-[#008A4B] shadow-2xs">
                <Package aria-hidden="true" className="w-3.5 h-3.5 sm:w-4 sm:h-4" strokeWidth={2} />
              </span>
              <span className="truncate text-[10px] sm:text-[12px] font-semibold text-[var(--text-secondary)] uppercase tracking-wide sm:tracking-wider">
                {stats.currentPeriodName ? `Envios de ${stats.currentPeriodName.split(" ")[0]}` : "Volume de Envios"}
              </span>
            </div>
            <div className="mt-2 sm:mt-3.5">
              <div className="text-xl sm:text-[28px] leading-none font-bold tracking-tight text-[var(--text-primary)] font-mono tabular-nums">
                <AnimatedNumber value={stats.monthCount !== undefined ? stats.monthCount : stats.totalCount} />
              </div>
              <p className="mt-1 sm:mt-2 text-[11px] sm:text-xs text-[var(--text-tertiary)] truncate">
                {stats.monthDeliveredCount !== undefined ? `${stats.monthDeliveredCount} entregues este mês` : `${stats.deliveredCount} entregues no destino`}
              </p>
            </div>
          </div>

          {/* KPI 2: Faturação / Consumo do Período */}
          <div className="min-w-0 border-t-4 bg-[var(--surface-bg)] p-3 sm:p-5 flex flex-col justify-between" style={{ borderTopColor: "#155EEF" }}>
            <div className="flex min-w-0 items-center gap-2 sm:gap-2.5 text-sm font-medium text-[var(--text-primary)]">
              <span className="flex h-6 w-6 sm:h-8 sm:w-8 shrink-0 items-center justify-center rounded-md text-white bg-[#155EEF] shadow-2xs">
                <Receipt aria-hidden="true" className="w-3.5 h-3.5 sm:w-4 sm:h-4" strokeWidth={2} />
              </span>
              <span className="truncate text-[10px] sm:text-[12px] font-semibold text-[var(--text-secondary)] uppercase tracking-wide sm:tracking-wider">
                {currentClient?.billing_type === 'pay_as_you_go' ? 'Consumo do Mês' : 'Faturação do Mês'}
              </span>
            </div>
            <div className="mt-2 sm:mt-3.5">
              <div className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 sm:gap-2">
                <span className="text-xl sm:text-[28px] leading-none font-bold tracking-tight text-[var(--text-primary)] font-mono tabular-nums">
                  <AnimatedNumber value={stats.monthRevenue !== undefined ? stats.monthRevenue : stats.totalRevenue} decimals={2} suffix="€" />
                </span>
                <span className="text-xs text-[var(--text-tertiary)] font-medium">+ IVA</span>
              </div>
              <p className="mt-1 sm:mt-2 text-[11px] sm:text-xs text-[var(--text-tertiary)] truncate capitalize">
                {stats.currentPeriodName ? stats.currentPeriodName : `Condições: ${paymentTerms}`}
              </p>
            </div>
          </div>

          {/* KPI 3: Em Distribuição / Trânsito */}
          <div className="min-w-0 border-t-4 bg-[var(--surface-bg)] p-3 sm:p-5 flex flex-col justify-between" style={{ borderTopColor: "#FA8072" }}>
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2 sm:gap-2.5 text-sm font-medium text-[var(--text-primary)]">
                <span className="flex h-6 w-6 sm:h-8 sm:w-8 shrink-0 items-center justify-center rounded-md text-white bg-[#FA8072] shadow-2xs">
                  <Truck aria-hidden="true" className="w-3.5 h-3.5 sm:w-4 sm:h-4" strokeWidth={2} />
                </span>
                <span className="truncate text-[10px] sm:text-[12px] font-semibold text-[var(--text-secondary)] uppercase tracking-wide sm:tracking-wider">
                  Em Distribuição
                </span>
              </div>
            </div>
            <div className="mt-2 sm:mt-3.5">
              <div className="text-xl sm:text-[28px] leading-none font-bold tracking-tight text-[var(--text-primary)] font-mono tabular-nums">
                <AnimatedNumber value={shipments.filter(s => s.status === "em_transito" || s.status === "em_distribuicao").length} />
              </div>
              <p className="mt-1 sm:mt-2 text-[11px] sm:text-xs text-[var(--text-tertiary)] truncate">
                {shipments.filter(s => s.status === "pendente").length} pendentes de recolha • {stats.deliveryRate}% taxa sucesso
              </p>
            </div>
          </div>

          {/* KPI 4: Saldo (pré-pagamento) / Por liquidar (conta corrente). O limite de faturação é interno e nunca é mostrado. */}
          <div className="min-w-0 border-t-4 bg-[var(--surface-bg)] p-3 sm:p-5 flex flex-col justify-between" style={{ borderTopColor: "#007F8B" }}>
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2 sm:gap-2.5 text-sm font-medium text-[var(--text-primary)]">
                <span className="flex h-6 w-6 sm:h-8 sm:w-8 shrink-0 items-center justify-center rounded-md text-white bg-[#007F8B] shadow-2xs">
                  <ShieldCheck aria-hidden="true" className="w-3.5 h-3.5 sm:w-4 sm:h-4" strokeWidth={2} />
                </span>
                <span className="truncate text-[10px] sm:text-[12px] font-semibold text-[var(--text-secondary)] uppercase tracking-wide sm:tracking-wider">
                  {currentClient?.billing_type === 'pay_as_you_go' ? 'Saldo Disponível' : 'Por Liquidar'}
                </span>
              </div>
              {currentClient?.billing_type === 'pay_as_you_go' && (
                <button
                  type="button"
                  onClick={() => setIsTopUpOpen(true)}
                  className="text-xs bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white font-semibold px-2 py-0.5 rounded transition-all flex items-center gap-1 shadow-2xs cursor-pointer"
                >
                  <PlusCircle className="w-3 h-3" />
                  <span>Carregar</span>
                </button>
              )}
            </div>
            <div className="mt-2 sm:mt-3.5">
              <div className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 sm:gap-2">
                <span className={`text-xl sm:text-[28px] leading-none font-bold tracking-tight font-mono tabular-nums ${
                  currentClient?.billing_type === 'pay_as_you_go' && availableCredit < 0 ? "text-[var(--status-warning)]" : "text-[var(--text-primary)]"
                }`}>
                  <AnimatedNumber value={currentClient?.billing_type === 'pay_as_you_go' ? availableCredit : stats.totalRevenue} decimals={2} suffix="€" />
                </span>
                {currentClient?.billing_type !== 'pay_as_you_go' && (
                  <span className="text-xs sm:text-sm font-medium text-[var(--text-tertiary)]">+ IVA</span>
                )}
                {currentClient?.billing_type === 'pay_as_you_go' && availableCredit < 0 && (
                  <span className="text-xs text-[var(--status-warning)] bg-[var(--status-warning-soft)] border border-[var(--status-warning)]/25 px-1.5 py-0.5 rounded font-medium">
                    Descoberto
                  </span>
                )}
              </div>
              <p className="mt-1 sm:mt-2 text-[11px] sm:text-xs text-[var(--text-tertiary)] truncate">
                {currentClient?.billing_type === 'pay_as_you_go'
                  ? (availableCredit <= PAY_AS_YOU_GO_OVERDRAFT_LIMIT ? "Sem saldo: carregue para criar envios" : "Os envios são descontados deste saldo")
                  : "Envios por faturar e faturas por pagar"}
              </p>
            </div>
          </div>
        </div>

        {/* Barra Secundária de Indicadores (Estilo Visão Geral) */}
        <div className="grid grid-cols-2 lg:grid-cols-4 border-t border-[var(--border-subtle)] bg-[var(--surface-muted)]/60 divide-x divide-[var(--border-subtle)]">
          <div className="hidden sm:flex items-center justify-between gap-3 px-3 py-2 sm:px-5 sm:py-3">
            <span className="text-xs text-[var(--text-secondary)]">Taxa de Sucesso</span>
            <span className="text-sm font-semibold text-[var(--text-primary)] tabular-nums font-mono">{stats.deliveryRate}%</span>
          </div>
          <div className="flex items-center justify-between gap-3 px-3 py-2 sm:px-5 sm:py-3">
            <span className="text-xs text-[var(--text-secondary)]">Serviços<span className="hidden sm:inline"> Ativos</span></span>
            <span className="text-sm font-semibold text-[var(--text-primary)] tabular-nums">{activeServices.length}<span className="hidden sm:inline"> autorizados</span></span>
          </div>
          <div className="hidden sm:flex items-center justify-between gap-3 px-3 py-2 sm:px-5 sm:py-3">
            <span className="text-xs text-[var(--text-secondary)]">Operadores</span>
            <span className="text-sm font-semibold text-[var(--text-primary)]">CTT Expresso</span>
          </div>
          <div className="flex items-center justify-between gap-3 px-3 py-2 sm:px-5 sm:py-3">
            <span className="text-xs text-[var(--text-secondary)]"><span className="hidden sm:inline">Estado da </span>Conta</span>
            <span className={`text-xs font-bold px-2 py-0.5 rounded ${isWalletBlocked ? 'bg-[var(--status-critical-soft)] text-[var(--status-critical)]' : 'bg-[var(--accent-soft)] text-[var(--accent)]'}`}>
              {isWalletBlocked ? "Bloqueada" : "Ativa"}<span className="hidden sm:inline">{isWalletBlocked ? " (sem saldo)" : " / Regular"}</span>
            </span>
          </div>
        </div>
      </section>

      {/* Original CTT acceptance certificate */}
      {manifestData && (
        <div className="bg-[var(--status-success-soft)] border border-[var(--status-success)] rounded-xl p-5 flex flex-wrap items-center justify-between gap-4 animate-in fade-in shadow-xs">
          <div className="flex items-center gap-3.5">
            <div>
              <div className="text-sm font-bold text-[var(--status-success)] flex items-center gap-2">
                <span>Certificado de Aceitação CTT</span>
              </div>
              <p className="text-xs text-[var(--status-success)] opacity-90 mt-0.5">
                Documento oficial CTT. Imprima e apresente ao estafeta para assinatura.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => {
                const link = document.createElement("a")
                link.href = `data:application/pdf;base64,${manifestData.base64}`
                link.download = manifestData.fileName
                document.body.appendChild(link)
                link.click()
                document.body.removeChild(link)
              }}
              className="bg-[var(--status-success)] hover:opacity-90 text-white px-3.5 py-2.5 rounded-md text-xs font-bold shadow-xs flex items-center gap-1.5 transition-all cursor-pointer"
            >
              Descarregar certificado CTT
            </button>
            <ManifestDocuments documents={manifestData.documents} />
            <button
              type="button"
              onClick={() => setManifestData(null)}
              className="text-[var(--status-success)] hover:opacity-70 text-xs font-bold px-2.5 py-2 rounded-md transition-colors cursor-pointer"
            >
              Fechar
            </button>
          </div>
        </div>
      )}

      {/* TABELA PRINCIPAL DE ENVIOS (15 POR PÁGINA) */}
      <div className="bg-[var(--surface-bg)] rounded-xl border border-[var(--border-subtle)] shadow-2xs overflow-hidden flex flex-col">
        {/* Table Header & Controls */}
        <div className="p-5 sm:p-6 border-b border-[var(--border-subtle)] flex flex-col md:flex-row flex-wrap md:items-center justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <Package className="w-5 h-5 text-[var(--accent)]" />
              <h2 className="text-lg font-bold text-[var(--text-primary)]">Envios & Guias de Transporte</h2>
              <span className="text-xs font-bold text-[var(--text-secondary)] bg-[var(--surface-dim)] border border-[var(--border-strong)] px-2.5 py-0.5 rounded-md font-mono">
                {filteredShipments.length} {filteredShipments.length === 1 ? "envio" : "envios"}
              </span>
            </div>
            <p className="text-xs text-[var(--text-tertiary)] mt-0.5">
              Lista dos envios emitidos com rastreamento em tempo real e impressão de etiquetas.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">


            {/* Status Filter */}
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              aria-label="Filtrar por estado do envio"
              className="px-3 py-2 bg-[var(--surface-muted)] border border-[var(--border-subtle)] rounded-md text-xs font-medium text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent)]"
            >
              <option value="todos">Todos os Estados</option>
              <option value="pendente">Pendentes</option>
              <option value="em transito">Em Trânsito</option>
              <option value="entregue">Entregues</option>
              <option value="cancelado">Cancelados</option>
            </select>

            {/* Search Box */}
            <div className="relative min-w-[240px]">
              <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-tertiary)]" />
              <input 
                type="text" 
                placeholder="Pesquisar envio, destinatário..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="w-full pl-9 pr-3 py-2 bg-[var(--surface-muted)] border border-[var(--border-subtle)] rounded-md text-xs text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent)]"
              />
            </div>
          </div>
        </div>

        {/* Bulk actions on the selection: labels in one PDF, CTT certificate in one batch */}
        {certificateSelection.selectedIds.length > 0 && (
          <div role="region" aria-label="Envios selecionados" className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--accent-soft)] px-5 py-3 sm:px-6">
            <p className="text-xs text-[var(--text-primary)]">
              <strong>{certificateSelection.selectedIds.length}</strong> {certificateSelection.selectedIds.length === 1 ? "envio selecionado" : "envios selecionados"}
              <span className="text-[var(--text-secondary)]"> · etiquetas num só PDF; os envios CTT fecham juntos num único certificado</span>
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" disabled={generatingManifest || bulkLabels.busy} onClick={certificateSelection.clear} className="px-3 py-2 text-xs font-semibold text-[var(--text-secondary)] hover:underline disabled:opacity-50">Limpar seleção</button>
              <BulkLabelButtons selection={certificateSelection} busy={bulkLabels.busy} onLabels={mode => void bulkLabels.run(certificateSelection.labelIds, mode).then(markPrinted)} />
              <button type="button" disabled={generatingManifest || bulkLabels.busy || !certificateSelection.certificateIds.length} onClick={() => void handleGenerateManifest(certificateSelection.certificateIds)} className="inline-flex items-center gap-1.5 rounded-md border border-[var(--accent)] bg-[var(--surface-bg)] px-3.5 py-2 text-xs font-bold text-[var(--accent)] shadow-xs disabled:cursor-not-allowed disabled:opacity-50">
                <FileCheck2 className="w-3.5 h-3.5" />
                {generatingManifest ? "A obter certificado..." : `Gerar certificado CTT (${certificateSelection.certificateIds.length})`}
              </button>
            </div>
          </div>
        )}

        {/* Table Content */}
        {filteredShipments.length === 0 ? (
          <div className="p-12 text-center flex flex-col items-center justify-center">
            <div className="w-12 h-12 rounded-xl bg-[var(--surface-muted)] flex items-center justify-center text-[var(--text-tertiary)] mb-3 border border-[var(--border-subtle)]">
              <Package className="w-6 h-6" />
            </div>
            <h3 className="text-sm font-bold text-[var(--text-primary)]">Nenhum envio encontrado</h3>
            <p className="text-xs text-[var(--text-secondary)] mt-1 max-w-sm">
              {searchTerm || statusFilter !== "todos" 
                ? "Tente ajustar os filtros ou o termo de pesquisa."
                : "Ainda não existem envios emitidos para esta conta de cliente."}
            </p>
            <Link
              href={`${basePath}/criar-guia`}
              className="mt-4 px-4 py-2 bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white rounded-md text-xs font-bold transition-all shadow-xs"
            >
              Criar Novo Envio
            </Link>
          </div>
        ) : (
          <div>
            {/* ─── MOBILE CARDS VIEW (md:hidden) ─── */}
            <div className="tms-compact-list divide-y divide-[var(--border-subtle)]">
              {paginatedShipments.map((shipment) => {
                const tracking = shipment.tracking_number || shipment.id

                const linkeRef =
                  (shipment.reference?.startsWith("LTK") ? shipment.reference : null) ||
                  (shipment.tracking_number?.startsWith("LTK") ? shipment.tracking_number : null) ||
                  (shipment.ctt_label_base64?.match(/Ref:\s*(LTK\d+)/i)?.[1]) ||
                  shipment.reference ||
                  null

                const isCorreos = shipment.carrier_code === "correos" ||
                  shipment.carrier_code === "correos_express" ||
                  (typeof shipment.service_type === "string" && shipment.service_type.toLowerCase().includes("correos")) ||
                  /^\d{16}$/.test(shipment.carrier_tracking_number || "")

                const carrierRef =
                  shipment.carrier_tracking_number ||
                  (!isCorreos ? shipment.ctt_object_id : null) ||
                  (!shipment.tracking_number?.startsWith("LTK") ? shipment.tracking_number : null)

                const primaryDisplay = linkeRef || carrierRef || shipment.id
                const secondaryDisplay = (linkeRef && carrierRef && carrierRef !== linkeRef) ? carrierRef : null
                const statusCfg = getShipmentStatusConfig(shipment.status)
                const carrierLogo = getShipmentCarrierLogo(shipment)

                return (
                  <div key={shipment.id} className="p-3.5 space-y-2.5 hover:bg-[var(--surface-muted)] transition-colors">
                    {/* Top Row: Ref/Tracking + Status */}
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex min-w-0 items-start gap-1">
                      <div className="-ml-2 -mt-2.5 shrink-0"><CttCertificateCheckbox shipment={shipment} selection={certificateSelection} busy={generatingManifest} /></div>
                      <div className="min-w-0">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setDrawerShipment(shipment)}
                            className="min-w-0 font-mono font-bold text-xs text-[var(--accent)] hover:underline truncate text-left flex items-center gap-1.5"
                          >
                            <span className="truncate">{primaryDisplay}</span>
                            <OnlineOrderIcon order={onlineOrderFor(shipment)} />
                            <CodIcon shipment={shipment} />
                            <LabelPrintIcon shipment={shipment} />
                          </button>
                          <ObservationsIcon observations={shipment.observations} />
                        </div>
                        <IssueDate value={shipment.created_at} />
                        {secondaryDisplay && (
                          <div className="font-mono text-xs text-[var(--text-tertiary)] truncate">
                            {isCorreos ? "CORREOS: " : "CTT: "}
                            <span className="font-semibold text-[var(--text-secondary)]">{secondaryDisplay}</span>
                          </div>
                        )}
                      </div>
                      </div>
                      <Badge variant={statusCfg.badgeVariant} className="shrink-0 text-xs">
                        {statusCfg.label}
                      </Badge>
                    </div>

                    {/* Middle Row: Recipient & Carrier */}
                    <div className="flex items-center justify-between text-xs gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="font-bold text-[var(--text-primary)] truncate">
                          {shipment.recipient_name || "Sem nome"}
                        </div>
                        <div className="text-xs text-[var(--text-tertiary)] truncate">
                          {shipment.recipient_city || shipment.recipient_postal || shipment.recipient_address || "Portugal"}
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        {carrierLogo ? (
                          <div className="w-5 h-5 rounded bg-[var(--surface-bg)] border border-[var(--border-subtle)] p-0.5 flex items-center justify-center overflow-hidden shadow-2xs">
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img src={carrierLogo} alt="Carrier" className="max-w-full max-h-full object-contain" />
                          </div>
                        ) : null}
                        <span className="text-xs font-semibold text-[var(--text-secondary)]">
                          {getClientServiceName(shipment.service_type || "CTT Expresso")}
                        </span>
                      </div>
                    </div>

                    {hasCttClosure(shipment) && <span className="mt-1 inline-flex w-fit items-center gap-1 rounded border border-[var(--accent)] bg-[var(--accent-soft)] px-2 py-0.5 text-[11px] font-semibold text-[var(--accent)]"><FileCheck2 className="w-3 h-3" />Certificado Gerado</span>}
                    <div><ShipmentParcelWeight summary={shipment.parcel_summary} /><PickupDate value={shipment.picked_up_at} /><DeliveryDate value={shipment.delivered_at} /></div>

                    {/* Bottom Row: Date, Price & Quick Actions */}
                    <div className="flex items-center justify-between pt-1 border-t border-[var(--border-subtle)]/60 text-xs">
                      <div className="flex items-baseline gap-2">
                        <span className="font-bold font-mono text-[var(--text-primary)]">
                          {shipment.sell_price ? <ShipmentPriceHover shipmentId={String(shipment.id)} sellPrice={shipment.sell_price}>{`${Number(shipment.sell_price).toFixed(2)}€`}</ShipmentPriceHover> : "0.00€"}
                          <PriceAdjustmentChip adjustment={shipment.price_adjustment} price={shipment.sell_price} hideWhenNone clientView className="ml-1.5 align-middle" />
                        </span>
                      </div>

                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => setSelectedShipment(shipment)}
                          className="min-h-11 px-3.5 py-1 text-xs font-bold text-[var(--text-primary)] bg-[var(--surface-muted)] hover:bg-[var(--border-subtle)] rounded-md transition-colors"
                        >
                          Ver
                        </button>
                        <Link
                          href={`${basePath}/tracking?search=${encodeURIComponent(shipment.tracking_number || shipment.id)}`}
                          className="inline-flex items-center justify-center min-w-11 min-h-11 text-[var(--accent)] hover:bg-[var(--accent-soft)] rounded-md border border-[var(--border-subtle)] transition-colors"
                          title="Ver no Mapa"
                          aria-label={`Ver o envio ${shipment.tracking_number || shipment.id} no mapa`}
                        >
                          <MapPin className="w-3.5 h-3.5" />
                        </Link>
                        <button
                          type="button"
                          onClick={() => printLabel(shipment)}
                          disabled={!clientCanPrintLabel(shipment.status)}
                          aria-label={`Imprimir etiqueta do envio ${tracking}`}
                          className="disabled:opacity-40 disabled:cursor-not-allowed disabled:pointer-events-none inline-flex items-center justify-center min-w-11 min-h-11 text-[var(--accent)] hover:bg-[var(--accent-soft)] rounded-md border border-[var(--border-subtle)] transition-colors"
                          title="Imprimir Etiqueta"
                        >
                          <Printer className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => downloadLabel(shipment, tracking)}
                          disabled={!clientCanPrintLabel(shipment.status)}
                          aria-label={`Descarregar etiqueta PDF do envio ${tracking}`}
                          className="disabled:opacity-40 disabled:cursor-not-allowed disabled:pointer-events-none inline-flex items-center justify-center min-w-11 min-h-11 text-[var(--text-secondary)] hover:bg-[var(--surface-muted)] rounded-md border border-[var(--border-subtle)] transition-colors"
                          title="Descarregar PDF"
                        >
                          <Download className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setSupportShipment(shipment)}
                          aria-label={`Pedir apoio para o envio ${tracking}`}
                          className="inline-flex items-center justify-center min-w-11 min-h-11 text-[var(--text-secondary)] hover:bg-[var(--surface-muted)] rounded-md border border-[var(--border-subtle)] transition-colors"
                          title="Pedir apoio"
                        >
                          <LifeBuoy className="w-3.5 h-3.5" />
                        </button>
                        {(canSelectCttCertificate(shipment) || canDownloadCttCertificate(shipment)) && (
                          <button
                            type="button"
                            disabled={generatingManifest}
                            onClick={() => hasCttClosure(shipment) ? void downloadSavedCertificate(shipment.id) : void handleGenerateManifest([shipment.id])}
                            aria-label={`${hasCttClosure(shipment) ? "Descarregar" : "Gerar"} certificado de aceitação do envio ${tracking}`}
                            className="inline-flex items-center justify-center min-w-11 min-h-11 text-[var(--accent)] hover:bg-[var(--accent-soft)] rounded-md border border-[var(--border-subtle)] transition-colors disabled:opacity-50"
                            title={hasCttClosure(shipment) ? "Descarregar certificado de aceitação" : "Gerar certificado de aceitação"}
                          >
                            <FileCheck2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>

            {/* ─── DESKTOP TABLE VIEW (hidden md:block) ─── */}
            <div className="tms-wide-list overflow-x-auto">
              <table className="w-full text-left text-xs text-[var(--text-secondary)]">
              <thead className="bg-[var(--surface-muted)] text-[var(--text-tertiary)] font-bold uppercase tracking-wider text-xs border-b border-[var(--border-subtle)]">
                <tr>
                  <th className="w-10 py-3.5 pl-3 pr-0">
                    {(() => {
                      const selectable = paginatedShipments.filter(item => canSelectCttCertificate(item) || clientCanPrintLabel(item.status))
                      if (!selectable.length) return <span className="sr-only">Selecionar envios</span>
                      const allSelected = selectable.every(item => certificateSelection.selectedIds.includes(item.id))
                      return (
                        <label className="inline-flex min-h-9 min-w-9 items-center justify-center" title="Selecionar os envios desta página (etiquetas ou certificado)">
                          <input type="checkbox" checked={allSelected} disabled={generatingManifest || bulkLabels.busy} onChange={() => certificateSelection.togglePage(paginatedShipments)} aria-label="Selecionar os envios desta página" className="h-4 w-4 accent-[var(--accent)]" />
                        </label>
                      )
                    })()}
                  </th>
                  <th className="py-3.5 px-5">Guia / Rastreio</th>
                  <th className="py-3.5 px-5">Serviço / Operador</th>
                  <th className="py-3.5 px-5">Destinatário & Destino</th>
                  <th className="py-3.5 px-5">Remessa</th>
                  <th className="py-3.5 px-5">Valor <span className="normal-case font-medium text-[10px]">s/ IVA</span></th>
                  <th className="py-3.5 px-5">Estado</th>
                  <th className="py-3.5 px-5 text-right">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {paginatedShipments.map((shipment) => {
                  const tracking = shipment.tracking_number || shipment.id

                  return (
                    <tr key={shipment.id} className={`hover:bg-[var(--surface-muted)] transition-colors ${["anulado", "cancelado"].includes(shipment.status || "") ? "[&>td:not(:last-child)]:opacity-50 [&>td:not(:last-child)]:grayscale" : ""}`}>
                      <td className="w-10 py-4 pl-3 pr-0 align-middle">
                        <CttCertificateCheckbox shipment={shipment} selection={certificateSelection} busy={generatingManifest} />
                      </td>
                      {/* Tracking / Guia */}
                      <td className="py-4 px-5">
                        {(() => {
                          const linkeRef =
                            (shipment.reference?.startsWith("LTK") ? shipment.reference : null) ||
                            (shipment.tracking_number?.startsWith("LTK") ? shipment.tracking_number : null) ||
                            (shipment.ctt_label_base64?.match(/Ref:\s*(LTK\d+)/i)?.[1]) ||
                            shipment.reference ||
                            null

                          const isCorreos = shipment.carrier_code === "correos" ||
                            shipment.carrier_code === "correos_express" ||
                            (typeof shipment.service_type === "string" && shipment.service_type.toLowerCase().includes("correos")) ||
                            /^\d{16}$/.test(shipment.carrier_tracking_number || "")

                          const carrierRef =
                            shipment.carrier_tracking_number ||
                            (!isCorreos ? shipment.ctt_object_id : null) ||
                            (!shipment.tracking_number?.startsWith("LTK") ? shipment.tracking_number : null)

                          const primaryDisplay = linkeRef || carrierRef || shipment.id
                          const secondaryDisplay = (linkeRef && carrierRef && carrierRef !== linkeRef) ? carrierRef : null

                          return (
                            <div className="flex flex-col gap-0.5">
                              <div className="flex min-w-0 items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => setDrawerShipment(shipment)}
                                  className="min-w-0 font-mono font-bold text-[var(--accent)] hover:text-[var(--accent-hover)] hover:underline text-xs flex items-center gap-1.5 cursor-pointer text-left transition-colors"
                                  title="Clique para ver os detalhes do envio e rastreio interno"
                                >
                                  <span>{primaryDisplay}</span>
                                  <OnlineOrderIcon order={onlineOrderFor(shipment)} />
                                  <CodIcon shipment={shipment} />
                                  <LabelPrintIcon shipment={shipment} />
                                </button>
                                <ObservationsIcon observations={shipment.observations} />
                              </div>
                              <IssueDate value={shipment.created_at} />
                              {secondaryDisplay && (
                                <div className="flex items-center gap-1 font-mono text-xs font-semibold text-[var(--text-secondary)] mt-0.5" title={isCorreos ? "Expedición / Rastreio Correos Express" : "Objeto / Guia CTT Expresso"}>
                                  <span className="text-[var(--text-tertiary)] font-sans text-xs uppercase font-bold tracking-wide">{isCorreos ? "CORREOS:" : "CTT:"}</span>
                                  <span className="font-bold text-[var(--text-primary)]">{secondaryDisplay}</span>
                                </div>
                              )}
                            </div>
                          )
                        })()}
                      {hasCttClosure(shipment) && <span className="mt-1 inline-flex w-fit items-center gap-1 rounded border border-[var(--accent)] bg-[var(--accent-soft)] px-2 py-0.5 text-[11px] font-semibold text-[var(--accent)]"><FileCheck2 className="w-3 h-3" />Certificado Gerado</span>}
                      </td>

                      {/* Service Type */}
                      <td className="py-4 px-5">
                        <div className="flex items-center gap-2">
                          {getShipmentCarrierLogo(shipment) ? (
                            <div className="w-5 h-5 rounded bg-[var(--surface-bg)] border border-[var(--border-subtle)] p-0.5 flex items-center justify-center shrink-0 overflow-hidden shadow-2xs">
                              {/* eslint-disable-next-line @next/next/no-img-element */}
                              <img 
                                src={getShipmentCarrierLogo(shipment)} 
                                alt={getClientServiceName(shipment.service_type || "Transportadora")}
                                className="max-w-full max-h-full object-contain" 
                              />
                            </div>
                          ) : null}
                          <span className="font-semibold text-[var(--text-secondary)] text-xs">
                            {getClientServiceName(shipment.service_type || "CTT Expresso")}
                          </span>
                        </div>
                      </td>

                      {/* Destinatário */}
                      <td className="py-4 px-5 max-w-[260px]">
                        <div className="font-bold text-[var(--text-primary)] truncate">{shipment.recipient_name}</div>
                        <div className="text-xs text-[var(--text-tertiary)] truncate flex items-center gap-1 mt-0.5">
                          <MapPin className="w-3 h-3 shrink-0 text-[var(--text-tertiary)]" />
                          <span>{shipment.recipient_address || "Portugal"}</span>
                        </div>
                      </td>

                      {/* Remessa: volumes, peso, recolha e entrega */}
                      <td className="py-4 px-5">
                        <ShipmentParcelWeight summary={shipment.parcel_summary} />
                        <PickupDate value={shipment.picked_up_at} /><DeliveryDate value={shipment.delivered_at} />
                      </td>

                      {/* Valor */}
                      <td className="py-4 px-5 font-mono font-bold text-[var(--text-primary)]">
                        {shipment.sell_price ? <ShipmentPriceHover shipmentId={String(shipment.id)} sellPrice={shipment.sell_price}>{`${Number(shipment.sell_price).toFixed(2)}€`}</ShipmentPriceHover> : "—"}
                        <PriceAdjustmentChip adjustment={shipment.price_adjustment} price={shipment.sell_price} hideWhenNone clientView className="mt-1 block w-fit" />
                      </td>

                      {/* Estado */}
                      <td className="py-4 px-5">
                        {(() => {
                          const cfg = getShipmentStatusConfig(shipment.status)
                          return (
                            <Badge variant={cfg.badgeVariant}>
                              {cfg.label}
                            </Badge>
                          )
                        })()}
                      </td>

                      {/* Ações */}
                      <td className="py-4 px-5 text-right">
                        <div className="relative inline-block text-left action-dropdown">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation()
                              setOpenDropdownId(openDropdownId === shipment.id ? null : shipment.id)
                            }}
                            aria-label={`Ações do envio ${shipment.tracking_number || shipment.id}`}
                            aria-haspopup="menu"
                            aria-expanded={openDropdownId === shipment.id}
                            disabled={["anulado", "cancelado"].includes(shipment.status || "")}
                            title={["anulado", "cancelado"].includes(shipment.status || "") ? "Envio anulado — sem ações disponíveis" : undefined}
                            className="p-1.5 rounded-md border border-[var(--border-strong)] hover:bg-[var(--surface-muted)] text-[var(--text-secondary)] transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-transparent"
                          >
                            <MoreVertical className="w-4 h-4" />
                          </button>

                          {openDropdownId === shipment.id && !["anulado", "cancelado"].includes(shipment.status || "") && (
                            <div className="absolute right-0 mt-1 w-64 bg-[var(--surface-bg)] rounded-md shadow-lg border border-[var(--border-subtle)] py-1.5 z-30 animate-in fade-in-50 zoom-in-95 text-left">
                              <button
                                type="button"
                                onClick={() => {
                                  setOpenDropdownId(null)
                                  printLabel(shipment)
                                }}
                                disabled={!clientCanPrintLabel(shipment.status)}
                                className="disabled:opacity-40 disabled:cursor-not-allowed disabled:pointer-events-none w-full px-3 py-2 text-xs font-semibold text-[var(--text-secondary)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent)] flex items-center gap-2 transition-colors cursor-pointer"
                              >
                                <Printer className="w-3.5 h-3.5 text-[var(--accent)]" />
                                <span>Imprimir Etiqueta</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setOpenDropdownId(null)
                                  downloadLabel(shipment, tracking)
                                }}
                                disabled={!clientCanPrintLabel(shipment.status)}
                                className="disabled:opacity-40 disabled:cursor-not-allowed disabled:pointer-events-none w-full px-3 py-2 text-xs font-semibold text-[var(--text-secondary)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent)] flex items-center gap-2 transition-colors cursor-pointer"
                              >
                                <Download className="w-3.5 h-3.5 text-[var(--accent)]" />
                                <span>Descarregar PDF</span>
                              </button>
                              {(canSelectCttCertificate(shipment) || canDownloadCttCertificate(shipment)) && (
                                <button
                                  type="button"
                                  disabled={generatingManifest}
                                  onClick={() => {
                                    setOpenDropdownId(null)
                                    if (hasCttClosure(shipment)) void downloadSavedCertificate(shipment.id)
                                    else void handleGenerateManifest([shipment.id])
                                  }}
                                  className="w-full px-3 py-2 text-xs font-semibold text-[var(--text-secondary)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent)] flex items-center gap-2 transition-colors cursor-pointer disabled:opacity-50"
                                >
                                  <FileCheck2 className="w-3.5 h-3.5 text-[var(--accent)]" />
                                  <span>{hasCttClosure(shipment) ? "Descarregar certificado de aceitação" : "Gerar certificado de aceitação"}</span>
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => {
                                  setOpenDropdownId(null)
                                  setSelectedShipment(shipment)
                                }}
                                className="w-full px-3 py-2 text-xs font-semibold text-[var(--text-secondary)] hover:bg-[var(--surface-muted)] flex items-center gap-2 transition-colors cursor-pointer"
                              >
                                <Eye className="w-3.5 h-3.5 text-[var(--text-tertiary)]" />
                                <span>Ver Detalhes</span>
                              </button>
                              <Link
                                href={`${basePath}/tracking?search=${encodeURIComponent(shipment.tracking_number || shipment.id)}`}
                                onClick={() => setOpenDropdownId(null)}
                                className="w-full px-3 py-2 text-xs font-semibold text-[var(--text-secondary)] hover:bg-[var(--surface-muted)] flex items-center gap-2 transition-colors cursor-pointer"
                              >
                                <MapPin className="w-3.5 h-3.5 text-[var(--accent)]" />
                                <span>Ver no Mapa</span>
                              </Link>
                              <button
                                type="button"
                                onClick={() => {
                                  setOpenDropdownId(null)
                                  setSupportShipment(shipment)
                                }}
                                className="w-full px-3 py-2 text-xs font-semibold text-[var(--text-secondary)] hover:bg-[var(--surface-muted)] flex items-center gap-2 transition-colors cursor-pointer"
                              >
                                <LifeBuoy className="w-3.5 h-3.5 text-[var(--text-tertiary)]" />
                                <span>Pedir apoio</span>
                              </button>

                            </div>
                          )}
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

        {filteredShipments.length > 0 && (
          <div className="p-4 border-t border-[var(--border-subtle)] bg-[var(--surface-muted)] flex flex-wrap items-center justify-between gap-4 text-xs text-[var(--text-secondary)]">
            <div>
              A mostrar <strong className="text-[var(--text-primary)]">{Math.min((currentPage - 1) * pageSize + 1, filteredShipments.length)}</strong> a <strong className="text-[var(--text-primary)]">{Math.min(currentPage * pageSize, filteredShipments.length)}</strong> de <strong className="text-[var(--text-primary)]">{filteredShipments.length}</strong> envios
            </div>

            <div className="flex items-center gap-2">
              <PageSizeSelect value={pageSize} onChange={size => { setPageSize(size); setCurrentPage(1) }} />
              <button
                onClick={() => setCurrentPage(p => Math.max(p - 1, 1))}
                disabled={currentPage === 1}
                className="px-3 py-1.5 bg-[var(--surface-bg)] border border-[var(--border-strong)] hover:bg-[var(--surface-muted)] disabled:opacity-40 disabled:cursor-not-allowed rounded-md font-bold text-[var(--text-primary)] flex items-center gap-1 transition-colors cursor-pointer shadow-2xs"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
                <span>Anterior</span>
              </button>

              <span className="px-2 font-bold text-[var(--text-primary)] font-mono">
                {currentPage} / {totalPages}
              </span>

              <button
                onClick={() => setCurrentPage(p => Math.min(p + 1, totalPages))}
                disabled={currentPage >= totalPages}
                className="px-3 py-1.5 bg-[var(--surface-bg)] border border-[var(--border-strong)] hover:bg-[var(--surface-muted)] disabled:opacity-40 disabled:cursor-not-allowed rounded-md font-bold text-[var(--text-primary)] flex items-center gap-1 transition-colors cursor-pointer shadow-2xs"
              >
                <span>Próxima</span>
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* GRAPHS & ANALYTICS SECTION */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        
        {/* Graph 1: Volume Diário Real de Envios */}
        <div className="lg:col-span-3 bg-[var(--surface-bg)] rounded-xl p-6 border border-[var(--border-subtle)] shadow-2xs flex flex-col justify-between">
          <div className="flex flex-wrap items-center justify-between gap-3 mb-6">
            <div>
              <div className="flex items-center gap-2">
                <BarChart3 className="w-5 h-5 text-[var(--accent)]" />
                <h3 className="text-base font-bold text-[var(--text-primary)]">Volume de Envios por Dia</h3>
              </div>
              <p className="text-xs text-[var(--text-tertiary)] mt-0.5">Distribuição diária de emissão de guias de transporte</p>
            </div>

            <div className="flex items-center gap-2">
              <span className="text-xs font-bold text-[var(--accent)] bg-[var(--accent-soft)] px-3 py-1 rounded-md">
                {stats.totalCount} {stats.totalCount === 1 ? "Envio Registado" : "Envios Registados"}
              </span>
            </div>
          </div>

          {/* Visual Bar Graph with REAL data */}
          {stats.totalCount === 0 ? (
            <div className="h-64 flex flex-col items-center justify-center text-center p-6 bg-[var(--surface-muted)] rounded-xl border border-dashed border-[var(--border-strong)]">
              <Package className="w-8 h-8 text-[var(--text-tertiary)] mb-2" />
              <p className="text-xs font-bold text-[var(--text-secondary)]">Sem envios registados</p>
              <p className="text-xs text-[var(--text-tertiary)] mt-0.5">
                Os gráficos de barras serão preenchidos em tempo real à medida que emitir novas guias.
              </p>
            </div>
          ) : (
            <div className="h-64 flex items-end justify-between gap-3 sm:gap-6 pt-8 pb-2 px-2 border-b border-[var(--border-subtle)]">
              {stats.weeklyVolume.map((item, idx) => (
                <div key={idx} className="flex-1 flex flex-col items-center gap-2 h-full justify-end group">
                  <div className="text-xs font-mono font-bold text-[var(--text-secondary)] opacity-0 group-hover:opacity-100 transition-opacity">
                    {item.count}
                  </div>
                  <div className="w-full max-w-[48px] bg-[var(--surface-muted)] rounded-t-md overflow-hidden flex items-end h-full border border-[var(--border-subtle)] border-b-0">
                    <div 
                      className="w-full bg-[var(--accent)] rounded-t-md transition-all duration-500"
                      style={{ height: item.height }}
                    />
                  </div>
                  <div className="text-center mt-1">
                    <span className="block text-xs font-bold text-[var(--text-primary)]">{item.day}</span>
                    <span className="block text-xs text-[var(--text-tertiary)] font-mono font-bold">{item.count}</span>
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-4 pt-4 text-xs text-[var(--text-secondary)]">
            <div className="flex items-center gap-1.5">
              <div className="w-3 h-3 rounded-sm bg-[var(--accent)]" />
              <span>Envios Registados</span>
            </div>
            <span className="font-semibold text-[var(--text-secondary)]">
              Total Acumulado: <strong className="text-[var(--text-primary)]">{stats.totalCount} guias</strong>
            </span>
          </div>
        </div>

      </div>

      {/* LOWER SECTION: REAL DESTINATIONS */}
      <div className="bg-[var(--surface-bg)] rounded-xl p-6 border border-[var(--border-subtle)] shadow-2xs">
        <div className="flex items-center justify-between mb-4">
          <div>
            <div className="flex items-center gap-2">
              <MapPin className="w-5 h-5 text-[var(--status-info)]" />
              <h3 className="text-base font-bold text-[var(--text-primary)]">Destinos dos Envios</h3>
            </div>
            <p className="text-xs text-[var(--text-tertiary)] mt-0.5">Destinos mais frequentes da mercadoria desta conta</p>
          </div>
        </div>

        {stats.destinationRegions.length === 0 ? (
          <div className="py-8 text-center bg-[var(--surface-muted)] rounded-xl border border-dashed border-[var(--border-strong)]">
            <MapPin className="w-6 h-6 text-[var(--text-tertiary)] mx-auto mb-1.5" />
            <p className="text-xs font-bold text-[var(--text-secondary)]">Sem destinos registados</p>
            <p className="text-xs text-[var(--text-tertiary)] mt-0.5">As localidades de destino aparecerão aqui após emissão.</p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-x-8 gap-y-4 pt-2">
            {stats.destinationRegions.map((dest, idx) => (
              <div key={idx} className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-[var(--text-primary)]">{dest.region}</span>
                  <div className="flex items-center gap-2 font-mono">
                    <span className="text-[var(--text-tertiary)] text-xs">{dest.count}</span>
                    <span className="font-bold text-[var(--text-primary)]">{dest.pct}%</span>
                  </div>
                </div>
                <div className="w-full bg-[var(--surface-muted)] rounded-full h-2 overflow-hidden border border-[var(--border-subtle)]">
                  <div 
                    className="bg-[var(--status-info)] h-2 rounded-full transition-all duration-500"
                    style={{ width: `${dest.pct}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

    </div>
  )
}

/** Esqueleto com a mesma forma do painel (cabeçalho, 4 KPIs, gráfico e lista) enquanto os dados carregam. */
function ClientDashboardSkeleton({ name }: { name?: string }) {
  return (
    <div className="flex flex-col gap-5" role="status" aria-busy="true">
      <span className="sr-only">A carregar os dados de {name || "esta conta"}…</span>
      <div className="flex items-center justify-between gap-4">
        <div className="space-y-2"><Skeleton className="h-7 w-56" /><Skeleton className="h-4 w-40" /></div>
        <Skeleton className="h-9 w-32" />
      </div>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-px overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[var(--border-subtle)]">
        {Array.from({ length: 4 }, (_, i) => (
          <div key={i} className="space-y-3 bg-[var(--surface-bg)] p-4 sm:p-5">
            <div className="flex items-center gap-2.5"><Skeleton className="h-8 w-8 rounded-md" /><Skeleton className="h-4 w-24" /></div>
            <Skeleton className="h-7 w-28" />
            <Skeleton className="h-3 w-32" />
          </div>
        ))}
      </div>
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
        <Skeleton className="h-72 xl:col-span-2" />
        <div className="space-y-2.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-bg)] p-4">
          {Array.from({ length: 5 }, (_, i) => <Skeleton key={i} className="h-10" />)}
        </div>
      </div>
    </div>
  )
}
