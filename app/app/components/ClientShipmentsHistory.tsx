"use client"
import { clientCanPrintLabel, CLIENT_LABEL_LOCKED_MESSAGE } from "@/lib/shipments/label-access"
import { toast } from "sonner"
import type { ShipmentRecord, ShipmentTimelineEvent } from "@/lib/services/shipments/types"
import { errorMessage } from "@/lib/errors"

import { ShipmentParcelWeight } from '@/components/shipments/ShipmentParcelWeight'
import { getClientServiceName } from '@/lib/services/client-service-label'

import * as React from "react"
import Link from "next/link"
import { Package, PlusCircle, Building2, MoreVertical, Printer, Download, MapPin as MapPinIcon, Undo2, Trash2, ChevronLeft, ChevronRight, LifeBuoy } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { getClientPortalStatsAction, getShipmentLabelAction, createReturnShipmentAction, deleteShipmentAction } from "@/app/actions/shipments"
import { convertZplToPdfAction } from "@/app/actions/ctt"
import { ClientShipmentDetailModal } from "@/app/app/components/ClientShipmentDetailModal"
import { ShipmentLateralDrawer } from "@/app/ops/envios/components/ShipmentLateralDrawer"
import { ShipmentPriceHover } from "@/components/shipments/ShipmentPriceHover"
import { printCttLabel, downloadCttLabel, downloadCertificateOnMobile } from "@/lib/label-utils"
import { fetchOfficialShipmentLabel } from "@/lib/official-shipment-label"
import { getShipmentCarrierLogo } from "@/lib/carrier-logos"
import { getShipmentStatusConfig } from "@/lib/status-helpers"
import { useClientScope } from "./ClientScope"
import { OnlineOrderIcon } from "@/components/shipments/OnlineOrderIcon"
import { ObservationsIcon } from "@/components/shipments/ObservationsIcon"
import { DeliveryDate, IssueDate, PickupDate } from "@/components/shipments/ShipmentDates"
import { CodIcon } from "@/components/shipments/CodIcon"
import { HandlingIcons } from "@/components/shipments/HandlingIcons"
import { LabelPrintIcon, withLabelPrint } from "@/components/shipments/LabelPrintIcon"
import { PriceAdjustmentChip } from "@/components/shipments/PriceAdjustmentChip"
import { useOnlineOrderBadges } from "./useOnlineOrderBadges"
import { ClientSupportRequestDialog, shipmentSupportPrefill } from "./ClientSupportRequest"
import { useTrackingPolling } from "@/lib/hooks/useTrackingPolling"
import { generateCttAcceptanceCertificateAction, downloadCttAcceptanceCertificateAction } from "@/app/actions/shipment-manifests"
import { ManifestDocuments } from "@/components/manifest-documents"
import type { CTTDocumentData } from "@/lib/services/ctt/ctt-types"
import { useCttCertificateSelection, CttCertificateToolbar, CttCertificateCheckbox, CttCertificateStatus } from "@/components/shipments/CttCertificateControls"
import { useBulkLabels } from "@/components/shipments/useBulkLabels"
import { matchesCttCertificateFilter } from "@/lib/services/ctt/certificate-status"
import { PageSizeSelect } from "./PageSizeSelect"
import { getLegacyShipmentsAction } from "@/app/actions/legacy-shipments"
import { isLegacy, LegacyCard, LegacyTableRow, type LegacyRow } from "./ClientLegacyShipments"
import { ShipmentHistoryFilters } from "./ShipmentHistoryFilters"
import { clientExtraServices, shipmentExtras } from "@/lib/services/shipments/shipment-extras"
import { EMPTY_HISTORY_FILTERS, foreignCountries, hasHistoryFilters, legacyEntry, matchesHistoryFilters, recipientPlace, recipientStreet, shipmentEntry } from "@/lib/client-portal/shipment-history-filters"

export function ClientShipmentsHistory() {
  const { client: currentClient, basePath } = useClientScope()
  const [shipments, setShipments] = React.useState<ShipmentRecord[]>([])
  const [legacyRows, setLegacyRows] = React.useState<LegacyRow[]>([])
  const [filters, setFilters] = React.useState(EMPTY_HISTORY_FILTERS)
  const [olderHidden, setOlderHidden] = React.useState(false)
  const [loading, setLoading] = React.useState(true)
  const [loadError, setLoadError] = React.useState(false)
  const [generatingManifest, setGeneratingManifest] = React.useState(false)
  const [manifestData, setManifestData] = React.useState<{ fileName: string, base64: string, documents?: CTTDocumentData[] } | null>(null)
  const certificateSelection = useCttCertificateSelection(shipments, currentClient.id)
  const bulkLabels = useBulkLabels()
  // The printer icon turns green straight away; the server already recorded the print.
  const markPrinted = (ids: string[]) => { const set = new Set(ids); setShipments(prev => prev.map(s => set.has(s.id) ? withLabelPrint(s, true) : s)) }
  const certificateScope = React.useRef<string | null>(currentClient.id)
  React.useEffect(() => {
    certificateScope.current = currentClient.id
    return () => { certificateScope.current = null }
  }, [currentClient.id])
  const [openDropdownId, setOpenDropdownId] = React.useState<string | null>(null)
  const [selectedShipment, setSelectedShipment] = React.useState<ShipmentRecord | null>(null)
  const [drawerShipment, setDrawerShipment] = React.useState<ShipmentRecord | null>(null)
  const [supportShipment, setSupportShipment] = React.useState<ShipmentRecord | null>(null)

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

  const printLabel = async (envioItem: ShipmentRecord) => {
    if (["anulado", "cancelado"].includes(envioItem.status || "")) { toast.error("Este envio foi anulado. Já não é possível imprimir a etiqueta."); return }
    if (!clientCanPrintLabel(envioItem.status)) { toast.error(CLIENT_LABEL_LOCKED_MESSAGE); return }
    const label = await fetchLabelForShipment(envioItem)
    if (label) {
      if (await printCttLabel(label)) markPrinted([envioItem.id])
    } else {
      toast.error("A etiqueta oficial da transportadora ainda não está disponível para este envio.")
    }
  }

  const downloadLabel = async (envioItem: ShipmentRecord, ref: string) => {
    if (["anulado", "cancelado"].includes(envioItem.status || "")) { toast.error("Este envio foi anulado. Já não é possível imprimir a etiqueta."); return }
    if (!clientCanPrintLabel(envioItem.status)) { toast.error(CLIENT_LABEL_LOCKED_MESSAGE); return }
    const label = await fetchLabelForShipment(envioItem, ref)
    if (label) {
      const carrier = (envioItem?.transportadora || envioItem?.servico || "").toLowerCase().includes("correos") ? "Correos" : "CTT"
      if (await downloadCttLabel(label, `${ref || "envio"}_Etiqueta_${carrier}.pdf`)) markPrinted([envioItem.id])
    } else {
      toast.error("A etiqueta oficial da transportadora ainda não está disponível para este envio.")
    }
  }

  const [statsClientKey, setStatsClientKey] = React.useState([currentClient.id, currentClient.short_name])
  if (statsClientKey[0] !== currentClient.id || statsClientKey[1] !== currentClient.short_name) {
    setStatsClientKey([currentClient.id, currentClient.short_name])
    setLoading(true)
    setLoadError(false)
    setGeneratingManifest(false)
    setManifestData(null)
  }

  // Shipments created from imported web-store orders get a cart icon.
  const onlineOrderFor = useOnlineOrderBadges(currentClient.id)

  React.useEffect(() => {
    let active = true
    getClientPortalStatsAction(currentClient.id, currentClient.short_name).then(res => {
      if (!active) return
      
      const list = res?.allShipments || res?.recentShipments || []
      setShipments(list)
      setOlderHidden((res?.totalCount || 0) > list.length)
      
      if (!res) setLoadError(true)
      setLoading(false)
    }).catch(() => { if (active) { setLoadError(true); setLoading(false) } })
    getLegacyShipmentsAction(currentClient.id).then(rows => {
      if (active) setLegacyRows(rows.map(r => ({ ...r, legacy: true as const })))
    }).catch(() => { if (active) toast.error("Não foi possível carregar os envios do sistema antigo.") })
    return () => { active = false }
  }, [currentClient.id, currentClient.short_name])


  const activeIds = React.useMemo(() => shipments
    .filter(s => !["entregue", "devolvido", "cancelado", "anulado"].includes(s.status))
    .map(s => s.id).filter(Boolean) as string[], [shipments])
  useTrackingPolling(activeIds, async signal => {
    const fresh = await getClientPortalStatsAction(currentClient.id, currentClient.short_name)
    if (fresh && !signal.aborted) setShipments(fresh.allShipments || fresh.recentShipments || [])
  })

  const extraServices = React.useMemo(() => clientExtraServices(currentClient), [currentClient])
  // Old-platform rows join the list by date; they never take part in CTT certificate filters.
  const allRows = React.useMemo(() => {
    const time = (row: ShipmentRecord | LegacyRow) => Date.parse((isLegacy(row) ? row.shipped_at : row.created_at) || "") || 0
    return [...shipments, ...legacyRows].sort((a, b) => time(b) - time(a)).map(row => ({ row, entry: isLegacy(row) ? legacyEntry(row) : shipmentEntry(row, extraServices.keyOf) }))
  }, [shipments, legacyRows, extraServices])
  const services = React.useMemo(() => [...new Set(allRows.map(({ entry }) => entry.service).filter(Boolean))].sort((a, b) => a.localeCompare(b, "pt")), [allRows])
  const countries = React.useMemo(() => foreignCountries(allRows.map(({ entry }) => entry)), [allRows])
  const filteredRows = React.useMemo(() => allRows.filter(({ row, entry }) => matchesHistoryFilters(entry, filters) &&
    (isLegacy(row) ? !certificateSelection.filter || certificateSelection.filter === "all" : matchesCttCertificateFilter(row, certificateSelection.filter)))
    .map(({ row }) => row), [allRows, filters, certificateSelection.filter])
  const hasFilters = hasHistoryFilters(filters)

  const [pageSize, setPageSize] = React.useState(15)
  const [currentPage, setCurrentPage] = React.useState(1)

  // Reiniciar página quando os filtros ou pesquisa mudam
  const [observedInputs1, setObservedInputs1] = React.useState<readonly unknown[] | null>(null)
  if (observedInputs1 === null || !Object.is(observedInputs1[0], filters) || !Object.is(observedInputs1[1], certificateSelection.filter)) {
    setObservedInputs1([filters, certificateSelection.filter])

    setCurrentPage(1)
  
  }

  const totalPages = Math.ceil(filteredRows.length / pageSize) || 1
  const paginatedRows = React.useMemo(() => {
    const startIndex = (currentPage - 1) * pageSize
    return filteredRows.slice(startIndex, startIndex + pageSize)
  }, [filteredRows, currentPage, pageSize])
  const paginatedShipments = React.useMemo(() => paginatedRows.filter((row): row is ShipmentRecord => !isLegacy(row)), [paginatedRows])

  const handleGenerateManifest = async () => {
    const manifestIds = [...certificateSelection.certificateIds]
    if (!manifestIds.length || generatingManifest) return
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


  // Handle click outside to close dropdown
  React.useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (!(e.target as Element).closest('.action-dropdown')) {
        setOpenDropdownId(null)
      }
    }
    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [])

  if (loading || loadError) return (
    <div className="p-8 text-sm text-[var(--text-secondary)]" role="status">
      <h1 className="text-lg font-semibold text-[var(--text-primary)]">{currentClient.legal_name || currentClient.short_name}</h1>
      <p>{loadError ? "Não foi possível carregar os envios desta conta." : "A carregar os envios desta conta..."}</p>
    </div>
  )

  return (
    <div className="flex flex-col gap-6 max-w-7xl mx-auto font-sans relative">
      
      {/* Detalhes do Envio Modal */}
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
      
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-tertiary)] mb-1">
            <Link href={basePath} className="hover:text-[var(--accent-hover)]">Painel Principal</Link>
            <span>&gt;</span>
            <span className="text-[var(--accent)] font-bold">Histórico & Envios</span>
          </div>
          <h1 className="text-xl sm:text-2xl font-black text-[var(--text-primary)] tracking-tight">Histórico de Envios</h1>
          <p className="text-xs text-[var(--text-tertiary)] mt-0.5">
            Acompanhe o estado de entrega e comprovativos de receção de todas as guias emitidas.
          </p>
        </div>

        <div className="flex gap-2">

          <Link
            href={`${basePath}/criar-guia`}
            className="px-4 py-2.5 bg-[var(--accent)] hover:bg-[var(--accent-hover)] active:scale-[0.99] text-white rounded-xl text-xs font-bold shadow-xs transition-all flex items-center gap-2"
          >
            <PlusCircle className="w-4 h-4" />
            <span>Novo Envio</span>
          </Link>
        </div>
      </div>

      {manifestData && (
        <div className="bg-[var(--accent-soft)] border-2 border-[var(--accent)] rounded-2xl p-5 flex flex-wrap items-center justify-between gap-4 animate-in fade-in shadow-xs">
          <div className="flex items-center gap-3.5">
            <div>
              <div className="text-sm font-bold text-[var(--accent-hover)] flex items-center gap-2">
                <span>Certificado de Aceitação CTT</span>
              </div>
              <p className="text-xs text-[var(--accent)] mt-0.5">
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
              className="bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white px-3.5 py-2.5 rounded-xl text-xs font-bold shadow-xs flex items-center gap-1.5 transition-all"
            >
              Descarregar certificado CTT
            </button>
            <ManifestDocuments documents={manifestData.documents} />
            <button
              type="button"
              onClick={() => setManifestData(null)}
              className="text-[var(--accent)] hover:text-[var(--accent-hover)] text-xs font-bold px-2.5 py-2 rounded-xl transition-colors cursor-pointer"
            >
              Fechar
            </button>
          </div>
        </div>
      )}

      <ShipmentHistoryFilters filters={filters} onChange={setFilters} services={services} extras={extraServices.options} countries={countries} count={filteredRows.length} />
      {olderHidden && <p className="text-xs text-[var(--text-tertiary)]">A lista e os filtros abrangem os {shipments.length} envios mais recentes.</p>}

      {/* Shipments List Table / Clean State */}
      <div className="bg-[var(--surface-bg)] rounded-2xl sm:rounded-3xl shadow-sm border border-[var(--border-strong)] p-3.5 sm:p-6">
        <div className="mb-4 border-b border-[var(--border-subtle)] pb-3"><CttCertificateToolbar selection={certificateSelection} page={paginatedShipments} busy={generatingManifest} onGenerate={handleGenerateManifest} labelsBusy={bulkLabels.busy} onLabels={mode => void bulkLabels.run(certificateSelection.labelIds, mode).then(markPrinted)} /></div>
        {filteredRows.length === 0 && hasFilters ? (
          <p className="py-12 px-4 text-center text-sm font-bold text-[var(--text-secondary)] bg-[var(--surface-muted)] rounded-2xl border border-dashed border-[var(--border-strong)]">Nenhum envio corresponde aos filtros</p>
        ) : filteredRows.length === 0 ? (
          <div className="py-12 px-4 text-center bg-[var(--surface-muted)] rounded-2xl border border-dashed border-[var(--border-strong)]">
            <Package className="w-10 h-10 text-[var(--text-tertiary)] mx-auto mb-3" />
            <p className="text-sm font-bold text-[var(--text-secondary)]">Nenhum envio a apresentar</p>
            <p className="text-xs text-[var(--text-tertiary)] mt-1 max-w-sm mx-auto">
              Assim que criar novos envios na plataforma, eles ficarão disponíveis aqui com rastreamento detalhado em tempo real.
            </p>
            <Link 
              href={`${basePath}/criar-guia`}
              className="mt-4 inline-flex items-center gap-1.5 bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white px-5 py-2.5 rounded-xl text-xs font-bold shadow-xs transition-colors"
            >
              <PlusCircle className="w-4 h-4" />
              <span>Novo Envio</span>
            </Link>
          </div>
        ) : (
          <div>
            {/* ─── MOBILE CARDS VIEW (md:hidden) ─── */}
            <div className="tms-compact-list divide-y divide-[var(--border-subtle)]">
              {paginatedRows.map((envio) => {
                if (isLegacy(envio)) return <LegacyCard key={envio.id} r={envio} />
                const linkeRef =
                  (envio.reference?.startsWith("LTK") ? envio.reference : null) ||
                  (envio.tracking_number?.startsWith("LTK") ? envio.tracking_number : null) ||
                  (envio.ctt_label_base64?.match(/Ref:\s*(LTK\d+)/i)?.[1]) ||
                  envio.reference ||
                  null

                const isCorreos = envio.carrier_code === "correos" ||
                  envio.carrier_code === "correos_express" ||
                  (typeof envio.service_type === "string" && envio.service_type.toLowerCase().includes("correos")) ||
                  /^\d{16}$/.test(envio.carrier_tracking_number || "")

                const carrierRef =
                  envio.carrier_tracking_number ||
                  (!isCorreos ? envio.ctt_object_id : null) ||
                  (!envio.tracking_number?.startsWith("LTK") ? envio.tracking_number : null)

                const primaryDisplay = linkeRef || carrierRef || envio.id
                const secondaryDisplay = (linkeRef && carrierRef && carrierRef !== linkeRef) ? carrierRef : null
                const statusCfg = getShipmentStatusConfig(envio.status)
                const carrierLogo = getShipmentCarrierLogo(envio)
                const tracking = envio.tracking_number || envio.id

                return (
                  <div key={envio.id} className={`p-3.5 space-y-2.5 hover:bg-[var(--surface-muted)] transition-colors ${["anulado", "cancelado"].includes(envio.status || "") ? "opacity-50 grayscale" : ""}`}>
                    {/* Top Row: Ref/Tracking + Status */}
                    <div className="flex items-start justify-between gap-2">
                      <CttCertificateCheckbox shipment={envio} selection={certificateSelection} busy={generatingManifest} />
                      <div className="min-w-0">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setDrawerShipment(envio)}
                            className="min-w-0 font-mono font-bold text-xs text-[var(--accent)] hover:underline truncate text-left flex items-center gap-1.5"
                          >
                            <span className="truncate">{primaryDisplay}</span>
                            <OnlineOrderIcon order={onlineOrderFor(envio)} />
                            <CodIcon shipment={envio} />
                            <HandlingIcons extras={shipmentExtras(envio, extraServices.keyOf)} />
                            <LabelPrintIcon shipment={envio} />
                          </button>
                          <ObservationsIcon observations={envio.observations} />
                        </div>
                        <IssueDate value={envio.created_at} />
                        {secondaryDisplay && (
                          <div className="font-mono text-xs text-[var(--text-tertiary)] truncate">
                            {isCorreos ? "CORREOS: " : "CTT: "}
                            <span className="font-semibold text-[var(--text-primary)]">{secondaryDisplay}</span>
                          </div>
                        )}
                      </div>
                      <Badge variant={statusCfg.badgeVariant} className="shrink-0 text-xs">
                        {statusCfg.label}
                      </Badge>
                    </div>

                    {/* Middle Row: Recipient & Carrier */}
                    <div className="flex items-center justify-between text-xs gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="font-bold text-[var(--text-primary)] truncate">
                          {envio.recipient_name || "Sem nome"}
                        </div>
                        <div className="text-xs text-[var(--text-tertiary)] truncate">
                          {envio.recipient_city || envio.recipient_postal || envio.recipient_address || "Portugal"}
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        {carrierLogo ? (
                          <div className="w-5 h-5 rounded bg-[var(--surface-bg)] border border-[var(--border-strong)] p-0.5 flex items-center justify-center overflow-hidden shadow-2xs">
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img src={carrierLogo} alt="Carrier" className="max-w-full max-h-full object-contain" />
                          </div>
                        ) : null}
                        <span className="text-xs font-semibold text-[var(--text-secondary)]">
                          {getClientServiceName(envio.service_type || "CTT Expresso")}
                        </span>
                      </div>
                    </div>

                    <CttCertificateStatus shipment={envio} busy={generatingManifest} onDownload={downloadSavedCertificate} />
                    <div><ShipmentParcelWeight summary={envio.parcel_summary} /><PickupDate value={envio.picked_up_at} /><DeliveryDate value={envio.delivered_at} /></div>

                    {/* Bottom Row: Value & Action Buttons */}
                    <div className="flex items-center justify-between pt-1 border-t border-[var(--border-subtle)] text-xs">
                      <div className="font-bold font-mono text-[var(--text-primary)]">
                        {envio.ops_substatus === "aguarda_emissao_parceiro" ? "Aguarda guia" : envio.sell_price ? <ShipmentPriceHover shipmentId={String(envio.id)} sellPrice={envio.sell_price}>{`${Number(envio.sell_price).toFixed(2)}€`}</ShipmentPriceHover> : "0.00€"}
                        <PriceAdjustmentChip adjustment={envio.price_adjustment} price={envio.sell_price} hideWhenNone clientView className="ml-1.5 align-middle" />
                        {envio.payment_status === "paid" && <span className="ml-1.5 px-1.5 py-0.5 rounded bg-[var(--accent-soft)] text-[var(--accent)] border border-[var(--accent)]/25 text-xs font-sans font-bold">Pago</span>}
                      </div>

                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => setSelectedShipment(envio)}
                          className="min-h-11 px-3.5 py-1 text-xs font-bold text-[var(--text-secondary)] bg-[var(--surface-dim)] hover:bg-[var(--border-strong)] rounded-lg transition-colors cursor-pointer"
                        >
                          Ver
                        </button>
                        <button
                          type="button"
                          onClick={() => printLabel(envio)}
                          disabled={!clientCanPrintLabel(envio.status)}
                          aria-label={`Imprimir etiqueta do envio ${tracking}`}
                          className="disabled:opacity-40 disabled:cursor-not-allowed disabled:pointer-events-none inline-flex items-center justify-center min-w-11 min-h-11 text-[var(--accent)] hover:bg-[var(--accent-soft)] rounded-lg border border-[var(--border-strong)] transition-colors cursor-pointer"
                          title="Imprimir Etiqueta"
                        >
                          <Printer className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => downloadLabel(envio, tracking)}
                          disabled={!clientCanPrintLabel(envio.status)}
                          aria-label={`Descarregar etiqueta PDF do envio ${tracking}`}
                          className="disabled:opacity-40 disabled:cursor-not-allowed disabled:pointer-events-none inline-flex items-center justify-center min-w-11 min-h-11 text-[var(--text-secondary)] hover:bg-[var(--surface-dim)] rounded-lg border border-[var(--border-strong)] transition-colors cursor-pointer"
                          title="Descarregar PDF"
                        >
                          <Download className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>

            {/* ─── DESKTOP TABLE VIEW (hidden md:block) ─── */}
            <div className="tms-wide-list overflow-x-auto">
              <table className="w-full text-left text-xs whitespace-nowrap [&_:is(th,td)]:px-3">
              <thead>
                <tr className="border-b border-[var(--border-strong)] text-[var(--text-secondary)] font-bold">
                  <th className="w-10 px-2"><span className="sr-only">Selecionar para certificado CTT</span></th>
                  <th className="pb-3">Guia</th>
                  <th className="pb-3">Destinatário</th>
                  <th className="pb-3">Serviço</th>
                  <th className="pb-3">Remessa</th>
                  <th className="pb-3">Estado</th>
                  <th className="pb-3 text-right">Valor</th>
                  <th className="pb-3 text-center">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {paginatedRows.map((envio) => isLegacy(envio) ? <LegacyTableRow key={envio.id} r={envio} /> : (
                  <tr key={envio.id} className={`hover:bg-[var(--surface-muted)] ${["anulado", "cancelado"].includes(envio.status || "") ? "[&>td:not(:last-child)]:opacity-50 [&>td:not(:last-child)]:grayscale" : ""}`}>
                      <td className="px-2"><CttCertificateCheckbox shipment={envio} selection={certificateSelection} busy={generatingManifest} /></td>
                    <td className="py-3">
                      {(() => {
                        const linkeRef =
                          (envio.reference?.startsWith("LTK") ? envio.reference : null) ||
                          (envio.tracking_number?.startsWith("LTK") ? envio.tracking_number : null) ||
                          (envio.ctt_label_base64?.match(/Ref:\s*(LTK\d+)/i)?.[1]) ||
                          envio.reference ||
                          null

                        const isCorreos = envio.carrier_code === "correos" ||
                          envio.carrier_code === "correos_express" ||
                          (typeof envio.service_type === "string" && envio.service_type.toLowerCase().includes("correos")) ||
                          /^\d{16}$/.test(envio.carrier_tracking_number || "")

                        const carrierRef =
                          envio.carrier_tracking_number ||
                          (!isCorreos ? envio.ctt_object_id : null) ||
                          (!envio.tracking_number?.startsWith("LTK") ? envio.tracking_number : null)

                        const primaryDisplay = linkeRef || carrierRef || envio.id
                        const secondaryDisplay = (linkeRef && carrierRef && carrierRef !== linkeRef) ? carrierRef : null

                        return (
                          <div className="flex flex-col gap-0.5">
                            <div className="flex min-w-0 items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => setDrawerShipment(envio)}
                                className="min-w-0 font-mono font-bold text-[var(--accent)] hover:text-[var(--accent-hover)] hover:underline cursor-pointer text-left transition-colors text-xs flex items-center gap-1.5"
                                title="Clique para ver os detalhes do envio e rastreio interno"
                              >
                                <span>{primaryDisplay}</span>
                                <OnlineOrderIcon order={onlineOrderFor(envio)} />
                                <CodIcon shipment={envio} />
                            <HandlingIcons extras={shipmentExtras(envio, extraServices.keyOf)} />
                                <LabelPrintIcon shipment={envio} />
                              </button>
                              <ObservationsIcon observations={envio.observations} />
                            </div>
                            <IssueDate value={envio.created_at} />
                            {secondaryDisplay && (
                              <div className="flex items-center gap-1 font-mono text-xs font-semibold text-[var(--text-secondary)] mt-0.5" title={isCorreos ? "Expedición / Rastreio Correos Express" : "Objeto / Guia CTT Expresso"}>
                                <span className="text-[var(--text-tertiary)] font-sans text-xs uppercase font-bold">{isCorreos ? "CORREOS:" : "CTT:"}</span>
                                <span className="font-bold text-[var(--text-primary)]">{secondaryDisplay}</span>
                              </div>
                            )}
                          </div>
                        )
                      })()}
                    <CttCertificateStatus shipment={envio} busy={generatingManifest} onDownload={downloadSavedCertificate} />
                      </td>
                    <td className="max-w-[260px] py-3 text-[11px] text-[var(--text-tertiary)]">
                      <div className="truncate text-xs font-semibold text-[var(--text-primary)]" title={envio.recipient_name}>{envio.recipient_name}</div>
                      <div className="mt-0.5 truncate" title={envio.recipient_address}>{recipientStreet(envio)}</div>
                      <div className="truncate" title={recipientPlace(envio)}>{recipientPlace(envio)}</div>
                    </td>
                    <td className="py-3">
                      <div className="flex items-center gap-2">
                        {getShipmentCarrierLogo(envio) ? (
                          <div className="w-5 h-5 rounded bg-[var(--surface-bg)] border border-[var(--border-strong)] p-0.5 flex items-center justify-center shrink-0 overflow-hidden shadow-2xs">
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img 
                              src={getShipmentCarrierLogo(envio)} 
                              alt={getClientServiceName(envio.service_type || "Transportadora")}
                              className="max-w-full max-h-full object-contain" 
                            />
                          </div>
                        ) : null}
                        <span className="text-xs font-semibold text-[var(--text-secondary)]">{getClientServiceName(envio.service_type || "CTT Expresso")}</span>
                      </div>
                    </td>
                    <td className="py-3">
                      <ShipmentParcelWeight summary={envio.parcel_summary} />
                      <PickupDate value={envio.picked_up_at} /><DeliveryDate value={envio.delivered_at} />
                    </td>
                    <td className="py-3">
                      {(() => {
                        const cfg = getShipmentStatusConfig(envio.status)
                        return (
                          <Badge variant={cfg.badgeVariant}>
                            {cfg.label}
                          </Badge>
                        )
                      })()}
                    </td>
                    <td className="py-3 text-right font-mono font-bold text-[var(--text-primary)]">
                      {envio.ops_substatus === "aguarda_emissao_parceiro" ? "Aguarda guia" : envio.sell_price ? <ShipmentPriceHover shipmentId={String(envio.id)} sellPrice={envio.sell_price}>{`${Number(envio.sell_price).toFixed(2)}€`}</ShipmentPriceHover> : "0.00€"}
                      {envio.payment_status === "paid" && <span className="ml-1.5 px-1.5 py-0.5 rounded bg-[var(--accent-soft)] text-[var(--accent)] border border-[var(--accent)]/25 text-xs font-sans font-bold">Pago</span>}
                      <PriceAdjustmentChip adjustment={envio.price_adjustment} price={envio.sell_price} hideWhenNone clientView className="mt-1 ml-auto block w-fit" />
                    </td>
                    <td className="py-3 text-center relative action-dropdown">
                      <button 
                        onClick={(e) => {
                          e.stopPropagation();
                          setOpenDropdownId(openDropdownId === envio.id ? null : envio.id);
                        }}
                        type="button"
                        aria-label={`Ações do envio ${envio.tracking_number || envio.id}`}
                        aria-haspopup="menu"
                        aria-expanded={openDropdownId === envio.id}
                        disabled={["anulado", "cancelado"].includes(envio.status || "")}
                        title={["anulado", "cancelado"].includes(envio.status || "") ? "Envio anulado — sem ações disponíveis" : undefined}
                        className="p-1.5 rounded-lg hover:bg-[var(--border-strong)] text-[var(--text-tertiary)] transition-colors disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-transparent"
                      >
                        <MoreVertical className="w-4 h-4" />
                      </button>
                      
                      {openDropdownId === envio.id && !["anulado", "cancelado"].includes(envio.status || "") && (
                        <div className="absolute right-0 top-full mt-1 w-48 bg-[var(--surface-bg)] rounded-xl shadow-lg border border-[var(--border-strong)] py-1.5 z-10 text-left">
                          <button 
                            onClick={() => {
                              setSelectedShipment(envio);
                              setOpenDropdownId(null);
                            }}
                            className="w-full px-3 py-2 text-xs font-bold text-[var(--text-secondary)] hover:bg-[var(--surface-muted)] flex items-center gap-2 transition-colors"
                          >
                            <Package className="w-3.5 h-3.5 text-[var(--text-tertiary)]" />
                            Ver Detalhes
                          </button>
                          
                          <button 
                            onClick={() => {
                              setOpenDropdownId(null);
                              printLabel(envio);
                            }}
                            disabled={!clientCanPrintLabel(envio.status)}
                            className="disabled:opacity-40 disabled:cursor-not-allowed disabled:pointer-events-none w-full px-3 py-2 text-xs font-bold text-[var(--text-secondary)] hover:bg-[var(--surface-muted)] flex items-center gap-2 transition-colors cursor-pointer"
                          >
                            <Printer className="w-3.5 h-3.5 text-[var(--accent)]" />
                            <span>Imprimir Etiqueta CTT</span>
                          </button>
                          <button 
                            onClick={() => {
                              setOpenDropdownId(null);
                              downloadLabel(envio, envio.tracking_number || envio.id);
                            }}
                            disabled={!clientCanPrintLabel(envio.status)}
                            className="disabled:opacity-40 disabled:cursor-not-allowed disabled:pointer-events-none w-full px-3 py-2 text-xs font-bold text-[var(--text-secondary)] hover:bg-[var(--surface-muted)] flex items-center gap-2 transition-colors cursor-pointer"
                          >
                            <Download className="w-3.5 h-3.5 text-[var(--accent)]" />
                            <span>Descarregar PDF</span>
                          </button>
                          <button 
                            onClick={() => {
                              setSelectedShipment(envio);
                              setOpenDropdownId(null);
                            }}
                            className="w-full px-3 py-2 text-xs font-bold text-[var(--text-secondary)] hover:bg-[var(--surface-muted)] flex items-center gap-2 transition-colors cursor-pointer"
                          >
                            <MapPinIcon className="w-3.5 h-3.5 text-[var(--accent)]" />
                            Rastreio em Tempo Real
                          </button>
                          <button 
                            onClick={() => {
                              setSupportShipment(envio);
                              setOpenDropdownId(null);
                            }}
                            className="w-full px-3 py-2 text-xs font-bold text-[var(--text-secondary)] hover:bg-[var(--surface-muted)] flex items-center gap-2 transition-colors cursor-pointer"
                          >
                            <LifeBuoy className="w-3.5 h-3.5 text-[var(--text-tertiary)]" />
                            Pedir apoio
                          </button>

                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {filteredRows.length > 0 && (
            <div className="p-4 border-t border-[var(--border-subtle)] bg-[var(--surface-muted)] flex flex-wrap items-center justify-between gap-4 text-xs text-[var(--text-secondary)]">
              <div>
                A mostrar <strong className="text-[var(--text-primary)]">{Math.min((currentPage - 1) * pageSize + 1, filteredRows.length)}</strong> a <strong className="text-[var(--text-primary)]">{Math.min(currentPage * pageSize, filteredRows.length)}</strong> de <strong className="text-[var(--text-primary)]">{filteredRows.length}</strong> envios
              </div>

              <div className="flex items-center gap-2">
                <PageSizeSelect value={pageSize} onChange={size => { setPageSize(size); setCurrentPage(1) }} />
                <button
                  type="button"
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
                  type="button"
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
      )}
      </div>

    </div>
  )
}
