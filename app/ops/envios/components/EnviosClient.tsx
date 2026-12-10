"use client"
import { notify } from "@/lib/notify"
import type { ShipmentListRow, ShipmentRecord, ShipmentDrawerRecord } from "@/lib/services/shipments/types"
import { errorMessage } from "@/lib/errors"

import { ShipmentParcelWeight } from '@/components/shipments/ShipmentParcelWeight'

import * as React from "react"
import { EMPTY_SHIPMENT_FILTERS, SHIPMENT_PAGE_SIZES, DEFAULT_SHIPMENT_PAGE_SIZE, buildShipmentFilterFacets, matchesShipmentListFilters, shipmentFiltersError, shipmentListQuery, type ShipmentListFilters, type ShipmentFilterFacets } from "@/lib/services/shipments/shipment-list-filters"
import { useRouter } from "next/navigation"
import { useTrackingPolling } from "@/lib/hooks/useTrackingPolling"
import { 
  Plus, 
  Package, 
  MapPin, 
  Filter, 
  Search,
  Truck,
  ChevronDown,
  FileText,
  Loader2,
  CheckCircle2,
  Trash2,
  Lock,
  Maximize2,
  Minimize2
} from "lucide-react"
import { RefreshIcon } from "@/components/ui/refresh-icon"

import { ActionMenu } from "./ActionMenu"
import { FerramentasMenu } from "./FerramentasMenu"
import { NovaRecolhaModal } from "./NovaRecolhaModal"
import { ManifestModal } from "./ManifestModal"
import { ShipmentLateralDrawer } from "./ShipmentLateralDrawer"
import { ClientShipmentDetailModal } from "@/app/app/components/ClientShipmentDetailModal"
import { getShipmentCarrierLogo } from "@/lib/carrier-logos"
import { getShipmentStatusConfig } from "@/lib/status-helpers"
import { getMutedShipmentBadgeClass } from "@/lib/shipment-status-colors"
import { closeCttShipmentsAction } from "@/app/actions/ctt"
import { deleteShipmentsBulkAction, syncShipmentTrackingAction } from "@/app/actions/shipments"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { OnlineOrderIcon } from "@/components/shipments/OnlineOrderIcon"
import { CodIcon } from "@/components/shipments/CodIcon"
import { HandlingIcons } from "@/components/shipments/HandlingIcons"
import { LabelPrintIcon } from "@/components/shipments/LabelPrintIcon"
import { PriceAdjustmentChip } from "@/components/shipments/PriceAdjustmentChip"
import { CountryFlag } from "@/components/shipments/CountryFlag"
import { CountrySelect } from "@/components/country-select"
import { ExtrasSelect, type ExtraOption } from "@/components/shipments/ExtrasSelect"
import { ObservationsIcon } from "@/components/shipments/ObservationsIcon"

interface EnviosClientProps {
  envios: ShipmentListRow[]
  recolhas: ShipmentListRow[]
  clients: NonNullable<React.ComponentProps<typeof NovaRecolhaModal>["clients"]>
  pagination?: {
    page: number
    totalPages: number
    total: number
    pageSize?: number
  }
  initialFilters?: ShipmentListFilters
  filterFacets?: ShipmentFilterFacets
  extraOptions?: ExtraOption[]
  filterError?: string | null
  initialSearch?: string
  initialStatus?: string
  canHardDelete?: boolean
}


export function EnviosClient({ envios, recolhas, clients, pagination, initialSearch, initialStatus, initialFilters = EMPTY_SHIPMENT_FILTERS, filterFacets, extraOptions = [], filterError, canHardDelete = false }: EnviosClientProps) {
  const router = useRouter()
  const [searchQuery, setSearchQuery] = React.useState(initialSearch || "")
  const [requestedSearch, setRequestedSearch] = React.useState(initialSearch || "")
  const [searchAutoEnabled, setSearchAutoEnabled] = React.useState(true)
  const [statusFilter, setStatusFilter] = React.useState(initialStatus || "Todos")
  const [filters, setFilters] = React.useState<ShipmentListFilters>(initialFilters)
  const [showFilters, setShowFilters] = React.useState(false)
  const [isExpanded, setIsExpanded] = React.useState(false)
  React.useEffect(() => {
    if (!isExpanded) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setIsExpanded(false)
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [isExpanded])
  const [viewMode, setViewMode] = React.useState<"envios" | "recolhas">("envios")
  const [showRecolhaModal, setShowRecolhaModal] = React.useState(false)
  const [selectedShipment, setSelectedShipment] = React.useState<ShipmentRecord | null>(null)
  const [drawerShipment, setDrawerShipment] = React.useState<ShipmentDrawerRecord | null>(null)
  const [selectedIds, setSelectedIds] = React.useState<string[]>([])
  const [manifestData, setManifestData] = React.useState<Awaited<ReturnType<typeof closeCttShipmentsAction>> | null>(null)
  const [isClosingManifest, setIsClosingManifest] = React.useState(false)
  const [isSyncingSelected, setIsSyncingSelected] = React.useState(false)
  const [isDeletingSelected, setIsDeletingSelected] = React.useState(false)
  const appliedFilterSignature = JSON.stringify(initialFilters)
  const [observedInputs1, setObservedInputs1] = React.useState<readonly unknown[] | null>(null)
  if (observedInputs1 === null || !Object.is(observedInputs1[0], appliedFilterSignature) || !Object.is(observedInputs1[1], initialSearch) || !Object.is(observedInputs1[2], initialStatus) || !Object.is(observedInputs1[3], pagination?.page)) {
    setObservedInputs1([appliedFilterSignature, initialSearch, initialStatus, pagination?.page])

    setFilters(initialFilters)
    setSearchQuery(current => current !== requestedSearch ? current : initialSearch || "")
    setRequestedSearch(initialSearch || "")
    setStatusFilter(initialStatus || "Todos")
    setSearchAutoEnabled(true)
    setSelectedIds([])
  // Compare serialized query values, not the object recreated on each refresh.

  
  }
  // Searches, filters and pages reload on the server: keep a visible loading state until the new list arrives.
  const [isNavigating, startNavigation] = React.useTransition()
  const searchPending = searchAutoEnabled && viewMode === "envios" && searchQuery !== (initialSearch || "")
  const listLoading = isNavigating || searchPending
  const navigateFilters = (nextFilters = filters, search = searchQuery, status = statusFilter) => {
    if (shipmentFiltersError(nextFilters)) return
    setSelectedIds([])
    setSearchAutoEnabled(false)
    setRequestedSearch(search)
    startNavigation(() => router.push(`/ops/envios?${shipmentListQuery(nextFilters, search, status, pagination?.pageSize)}`, { scroll: false }))
  }
  React.useEffect(() => {
    if (!searchAutoEnabled || viewMode !== "envios" || searchQuery === (initialSearch || "")) return
    const timer = setTimeout(() => {
      setRequestedSearch(searchQuery)
      startNavigation(() => router.push(`/ops/envios?${shipmentListQuery(initialFilters, searchQuery, statusFilter, pagination?.pageSize)}`, { scroll: false }))
    }, 400)
    return () => clearTimeout(timer)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchQuery, initialSearch, viewMode, appliedFilterSignature, statusFilter, searchAutoEnabled])
  const statusTabs = ["Todos", "Pendente", "Em Trânsito", "Em Distribuição", "Entregue", "PUDO", "Incidência", "Devolvido", "Cancelado"]

  const activeIds = React.useMemo(() => envios
    .filter(e => !["entregue", "devolvido", "cancelado"].includes(
      (e.rawShipment?.status || e.status?.raw || "").toLowerCase()))
    .map(e => e.rawId || e.rawShipment?.id)
    .filter(Boolean) as string[], [envios])
  useTrackingPolling(activeIds, () => router.refresh())
  const [isRefreshing, startRefresh] = React.useTransition()


  const handleSelectAll = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.checked) {
      const allIds = filteredEnvios.map(e => e.rawId || e.rawShipment?.id || e.trk?.id).filter(Boolean)
      setSelectedIds(allIds)
    } else {
      setSelectedIds([])
    }
  }

  const handleToggleRow = (id: string) => {
    setSelectedIds(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id])
  }

  const handleCloseSelected = async () => {
    if (selectedIds.length === 0) return
    setIsClosingManifest(true)
    try {
      const res = await closeCttShipmentsAction(selectedIds)
      if (res.success) {
        setManifestData(res)
        setSelectedIds([])
        router.refresh()
      } else {
        notify.error(res.error || "Erro ao fechar expedição.")
      }
    } catch (err) {
      notify.error("Erro ao fechar expedição: " + errorMessage(err))
    } finally {
      setIsClosingManifest(false)
    }
  }

  const handleSyncSelected = async () => {
    if (selectedIds.length === 0) return
    setIsSyncingSelected(true)
    try {
      for (const id of selectedIds) {
        await syncShipmentTrackingAction("", id)
      }
      notify.success(`Sincronização concluída com sucesso para ${selectedIds.length} envio(s).`)
      setSelectedIds([])
      router.refresh()
    } catch (err) {
      notify.error("Erro na sincronização: " + errorMessage(err))
    } finally {
      setIsSyncingSelected(false)
    }
  }

  const handleDeleteSelected = async () => {
    if (selectedIds.length === 0) return
    if (!window.confirm(`Tem a certeza que deseja anular ${selectedIds.length} envio(s)? Mantêm-se em Envios com o estado Anulado e o cliente deixa de poder imprimir etiquetas.`)) return
    
    setIsDeletingSelected(true)
    try {
      const res = await deleteShipmentsBulkAction(selectedIds)
      if (res.success) {
        setSelectedIds([])
        router.refresh()
      } else {
        notify.error(res.error || "Erro ao anular envios.")
      }
    } catch (err) {
      notify.error("Erro ao anular envios: " + errorMessage(err))
    } finally {
      setIsDeletingSelected(false)
    }
  }

  const dataSource = viewMode === "envios" ? envios : recolhas

  const facets = viewMode === "envios" ? filterFacets || buildShipmentFilterFacets(envios.map(item => item.rawShipment || {}))
    : buildShipmentFilterFacets(recolhas.map(item => item.rawShipment || {}))
  const filteredEnvios = viewMode === "envios" ? envios : dataSource.filter(item =>
    matchesShipmentListFilters(item.rawShipment || {}, { ...filters, country: "", originPostal: "", destinationPostal: "", extras: "", client: "" }, searchQuery, "Todos"))
  const dateError = shipmentFiltersError(filters)
  const clientOptions = React.useMemo(() => clients.map(c => ({ value: c.id, label: c.name }))
    .sort((a, b) => a.label.localeCompare(b.label, "pt")), [clients])

  return (
    <>
    <div data-expanded={isExpanded} className="tms-shipment-workspace mx-auto flex w-full min-w-0 flex-col gap-3 bg-transparent [--accent:#526B57] [--accent-hover:#435A48] [--accent-active:#3A4F3F] [--accent-soft:#E9EEE8] [--status-success:#526B57] [--status-success-soft:#E9EEE8] [--status-warning:#846C43] [--status-warning-soft:#F2EEE5] [--status-critical:#9A625D] [--status-critical-soft:#F2E8E6] [--status-info:#596F7C] [--status-info-soft:#EBF0F2]">
      
      <h1 className="sr-only">{viewMode === "envios" ? "Envios" : "Recolhas"}</h1>

      {/* Toolbar Area */}
      <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-bg)] px-2.5 py-2 flex flex-row flex-wrap items-center justify-between gap-x-3 gap-y-1.5 shrink-0 text-sm shadow-[0_1px_2px_rgba(0,0,0,0.04)]">
        
        <div className="flex items-center gap-1.5 flex-wrap">
          <Button
            size="sm"
            onClick={(e) => {
              if (viewMode === "recolhas") {
                e.preventDefault()
                setShowRecolhaModal(true)
              } else {
                router.push('/ops/envios/novo')
              }
            }}
            className="h-8 px-3 text-[13px] font-medium shadow-none !bg-[#128A47] hover:!bg-[#0E6C37]"
          >
            <Plus className="w-3.5 h-3.5 mr-1" strokeWidth={3} />
            Novo envio
          </Button>
          
          <Button 
            variant="outline"
            size="sm"
            onClick={() => setViewMode(viewMode === "envios" ? "recolhas" : "envios")}
            className={`h-8 px-3 text-[13px] font-medium shadow-none ${
              viewMode === "recolhas" 
                ? "bg-[var(--surface-dim)] border-[var(--border-strong)] text-[var(--text-primary)]" 
                : ""
            }`}
          >
            <Package className="w-3.5 h-3.5 mr-1.5" />
            {viewMode === "envios" ? "Recolhas" : "Envios"}
          </Button>
          
          <Button variant="outline" size="sm" className="hidden xs:flex h-8 px-3 text-[13px] font-medium shadow-none">
            <MapPin className="w-3.5 h-3.5 mr-1.5" />
            Localizar
          </Button>

          <FerramentasMenu selectedShipmentIds={selectedIds} onManifestClosed={() => { setSelectedIds([]); router.refresh() }} />
          
          <Button 
            variant="outline"
            size="sm"
            onClick={() => setShowFilters(!showFilters)}
            className={`h-8 px-3 text-[13px] font-medium shadow-none ${
              showFilters 
                ? "bg-[var(--surface-dim)] border-[var(--border-strong)] text-[var(--text-primary)]" 
                : ""
            }`}
          >
            <Filter className="w-3.5 h-3.5 mr-1" />
            Filtrar
            <ChevronDown className={`w-3 h-3 ml-0.5 transition-transform ${showFilters ? "rotate-180" : ""}`} />
          </Button>
          <button
            type="button"
            onClick={() => startRefresh(() => router.refresh())}
            disabled={isRefreshing}
            title="Carregar envios novos"
            className="inline-flex h-8 items-center rounded-md bg-[var(--status-info)] px-3 text-[13px] font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-60 focus:outline-none focus:ring-2 focus:ring-[var(--status-info)] focus:ring-offset-1"
          >
            <RefreshIcon className={`w-3.5 h-3.5 mr-1 ${isRefreshing ? "animate-spin" : ""}`} />
            {isRefreshing ? "A atualizar…" : "Atualizar envios"}
          </button>

        </div>

        <div className="flex items-center gap-2 w-full sm:w-auto">
          <div className="w-full sm:w-[320px]">
          <div className="relative flex-1">
            {listLoading
              ? <Loader2 aria-hidden="true" className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-[var(--accent)] animate-spin pointer-events-none" />
              : <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-tertiary)] pointer-events-none" />}
            <input 
              type="text" 
              placeholder="Pesquisar guia, cliente, destino, telefone, referência ou observações"
              value={searchQuery}
              onChange={(e) => { setSearchQuery(e.target.value); setSearchAutoEnabled(true) }}
              onKeyDown={event => { if (event.key === "Enter" && viewMode === "envios") navigateFilters() }}
              aria-label="Pesquisar envios"
              className="h-8 w-full pl-9 pr-3 bg-[var(--surface-bg)] border border-[var(--border-strong)] rounded-lg text-sm text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:border-[var(--accent)] focus:ring-2 focus:ring-[var(--accent)]/20 transition-colors"
            />
          </div>
          </div>
          <button
            type="button"
            aria-pressed={isExpanded}
            onClick={() => setIsExpanded(expanded => !expanded)}
            title={isExpanded ? "Restaurar vista (Esc)" : "Expandir lista de envios"}
            className="tms-desktop-only items-center gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-bg)] h-8 shrink-0 px-3 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--surface-muted)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
          >
            {isExpanded ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
            {isExpanded ? "Restaurar vista" : "Expandir vista"}
          </button>
        </div>

        {viewMode === "envios" && (
          <div role="group" aria-label="Filtrar envios por estado" className="-mx-2.5 flex w-[calc(100%+1.25rem)] max-w-none gap-0.5 overflow-x-auto border-t border-[var(--border-subtle)] px-2.5 pt-1.5">
            {statusTabs.map((status) => (
              <button
                key={status}
                type="button"
                aria-pressed={statusFilter === status}
                onClick={() => { setStatusFilter(status); navigateFilters(initialFilters, searchQuery, status) }}
                className={`shrink-0 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${statusFilter === status ? "bg-[var(--accent-soft)] text-[var(--accent)]" : "text-[var(--text-secondary)] hover:bg-[var(--surface-muted)] hover:text-[var(--text-primary)]"}`}
              >
                {status === "Incidência" ? "Incidências" : status === "Todos" ? "Todos os envios" : status}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Expanded Filters Area */}
      {showFilters && (
        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-bg)] p-4 shrink-0 flex flex-col gap-3 text-xs">
          <div className="flex flex-wrap items-end gap-3">
            <label className="flex w-40 flex-col gap-1 font-semibold text-[var(--text-secondary)]">
              Filtrar Data
              <select aria-label="Filtrar Data" value={filters.dateField} onChange={e => setFilters(prev => ({ ...prev, dateField: e.target.value as ShipmentListFilters["dateField"] }))} className="border border-[var(--border-strong)] rounded-md px-2 py-1.5 focus:outline-none focus:border-[var(--accent)] bg-[var(--surface-bg)] text-[var(--text-primary)]">
                <option value="pickup">{viewMode === "recolhas" ? "Data agendada" : "Data Recolha"}</option>
                <option value="created">Data de criação</option><option value="updated">Última atualização</option>
              </select>
            </label>
            <div className="flex flex-col gap-1">
              <span className="font-semibold text-[var(--text-secondary)]">Data</span>
              <div className="flex items-center gap-1">
                <input aria-label="Data inicial" type="date" value={filters.dateFrom} onChange={e => setFilters(prev => ({ ...prev, dateFrom: e.target.value }))} className="border border-[var(--border-strong)] rounded-md px-2 py-1.5 focus:outline-none focus:border-[var(--accent)] bg-[var(--surface-bg)] text-[var(--text-primary)]" />
                <span className="text-[var(--text-tertiary)]">até</span>
                <input aria-label="Data final" type="date" value={filters.dateTo} onChange={e => setFilters(prev => ({ ...prev, dateTo: e.target.value }))} className="border border-[var(--border-strong)] rounded-md px-2 py-1.5 focus:outline-none focus:border-[var(--accent)] bg-[var(--surface-bg)] text-[var(--text-primary)]" />
              </div>
            </div>
            <label className="flex w-48 flex-col gap-1 font-semibold text-[var(--text-secondary)]">
              Serviço
              <select aria-label="Serviço" value={filters.service} onChange={e => setFilters(prev => ({ ...prev, service: e.target.value }))} className="border border-[var(--border-strong)] rounded-md px-2 py-1.5 focus:outline-none focus:border-[var(--accent)] bg-[var(--surface-bg)] text-[var(--text-primary)]">
                <option value="">Todos</option>{facets.services.map(value => <option key={value} value={value}>{value}</option>)}
              </select>
            </label>
            <div className="flex flex-col gap-1">
              <span className="font-semibold text-[var(--text-secondary)]">Fornecedor</span>
              <div className="flex gap-1">
                <select aria-label="Condição do fornecedor" value={filters.carrierOp} onChange={e => setFilters(prev => ({ ...prev, carrierOp: e.target.value === "neq" ? "neq" : "eq" }))} className="border border-[var(--border-strong)] rounded-md px-2 py-1.5 focus:outline-none focus:border-[var(--accent)] bg-[var(--surface-bg)] text-[var(--text-primary)]">
                  <option value="eq">=</option><option value="neq">≠</option>
                </select>
                <select aria-label="Fornecedor" value={filters.carrier} onChange={e => setFilters(prev => ({ ...prev, carrier: e.target.value }))} className="border border-[var(--border-strong)] rounded-md px-2 py-1.5 focus:outline-none focus:border-[var(--accent)] bg-[var(--surface-bg)] text-[var(--text-primary)]">
                  <option value="">Todos</option>{facets.carriers.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
                </select>
              </div>
            </div>
            <label className="flex w-40 flex-col gap-1 font-semibold text-[var(--text-secondary)]">
              Contexto
              <select aria-label="Contexto" value={filters.context} onChange={e => setFilters(prev => ({ ...prev, context: e.target.value }))} className="border border-[var(--border-strong)] rounded-md px-2 py-1.5 focus:outline-none focus:border-[var(--accent)] bg-[var(--surface-bg)] text-[var(--text-primary)]">
                <option value="">Todos</option><option value="mainland">Continente</option><option value="islands">Ilhas</option><option value="spain">Espanha</option><option value="international">Internacional</option><option value="unknown">Não identificado</option>
              </select>
            </label>
            <label className="flex w-32 flex-col gap-1 font-semibold text-[var(--text-secondary)]">
              Tipo
              <select aria-label="Tipo" value={filters.type} onChange={e => setFilters(prev => ({ ...prev, type: e.target.value }))} className="border border-[var(--border-strong)] rounded-md px-2 py-1.5 focus:outline-none focus:border-[var(--accent)] bg-[var(--surface-bg)] text-[var(--text-primary)]">
                <option value="">Todos</option><option value="shipment">Envio</option><option value="return">Devolução</option>
              </select>
            </label>
            <label className="flex w-44 flex-col gap-1 font-semibold text-[var(--text-secondary)]">
              Motorista
              <select aria-label="Motorista" value={filters.driver} onChange={e => setFilters(prev => ({ ...prev, driver: e.target.value }))} className="border border-[var(--border-strong)] rounded-md px-2 py-1.5 focus:outline-none focus:border-[var(--accent)] bg-[var(--surface-bg)] text-[var(--text-primary)]">
                <option value="">Todos</option><option value="__none__">Sem motorista atribuído</option>{facets.drivers.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
              </select>
            </label>
            {viewMode === "envios" && <>
              <div className="flex w-52 flex-col gap-1 font-semibold text-[var(--text-secondary)]">
                <span>Cliente</span>
                <ExtrasSelect label="Cliente" hint="" searchable selected={filters.client ? filters.client.split(",") : []} options={clientOptions} onChange={ids => setFilters(prev => ({ ...prev, client: ids.join(",") }))} className="border border-[var(--border-strong)] rounded-md px-2 py-1.5 focus:outline-none focus:border-[var(--accent)] bg-[var(--surface-bg)] text-[var(--text-primary)]" />
              </div>
              <label className="flex w-44 flex-col gap-1 font-semibold text-[var(--text-secondary)]">
                País Destino
                <CountrySelect aria-label="País Destino" emptyLabel="Todos" value={filters.country} onValueChange={country => setFilters(prev => ({ ...prev, country }))} className="border border-[var(--border-strong)] rounded-md px-2 py-1.5 focus:outline-none focus:border-[var(--accent)] bg-[var(--surface-bg)] text-[var(--text-primary)]" />
              </label>
              <label className="flex w-28 flex-col gap-1 font-semibold text-[var(--text-secondary)]">
                CP Origem
                <input type="text" aria-label="CP Origem" autoComplete="off" maxLength={12} placeholder="4800-123" value={filters.originPostal} onChange={e => setFilters(prev => ({ ...prev, originPostal: e.target.value }))} className="border border-[var(--border-strong)] rounded-md px-2 py-1.5 focus:outline-none focus:border-[var(--accent)] bg-[var(--surface-bg)] text-[var(--text-primary)]" />
              </label>
              <label className="flex w-28 flex-col gap-1 font-semibold text-[var(--text-secondary)]">
                CP Destino
                <input type="text" aria-label="CP Destino" autoComplete="off" maxLength={12} placeholder="4800-123" value={filters.destinationPostal} onChange={e => setFilters(prev => ({ ...prev, destinationPostal: e.target.value }))} className="border border-[var(--border-strong)] rounded-md px-2 py-1.5 focus:outline-none focus:border-[var(--accent)] bg-[var(--surface-bg)] text-[var(--text-primary)]" />
              </label>
              <div className="flex w-48 flex-col gap-1 font-semibold text-[var(--text-secondary)]">
                <span>Serviços extra</span>
                <ExtrasSelect selected={filters.extras ? filters.extras.split(",") : []} options={extraOptions} onChange={extras => setFilters(prev => ({ ...prev, extras: extras.join(",") }))} className="border border-[var(--border-strong)] rounded-md px-2 py-1.5 focus:outline-none focus:border-[var(--accent)] bg-[var(--surface-bg)] text-[var(--text-primary)]" />
              </div>
            </>}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-subtle)] pt-3">
            <p className="text-[11px] text-[var(--text-secondary)]">{viewMode === "envios" ? "Os filtros abrangem todos os envios, antes da paginação. Data de recolha usa a primeira recolha confirmada." : "Data agendada usa a data prevista do pedido de recolha."}</p>
            <div className="flex gap-2">
              <button type="button" onClick={() => { setFilters(EMPTY_SHIPMENT_FILTERS); setSearchQuery(""); setStatusFilter("Todos"); if (viewMode === "envios") navigateFilters(EMPTY_SHIPMENT_FILTERS, "", "Todos") }} className="rounded-md border border-[var(--border-strong)] px-3 py-2 font-semibold">Limpar filtros</button>
              <button type="button" disabled={!!dateError} onClick={() => { if (viewMode === "envios") navigateFilters() }} className="rounded-md bg-[var(--accent)] px-3 py-2 font-semibold text-white disabled:opacity-50">Aplicar filtros</button>
            </div>
          </div>
          {(dateError || filterError) && <p role="alert" className="text-xs text-[var(--status-critical)]">{dateError || filterError}</p>}
        </div>
      )}

      {/* Bulk Action Bar */}
      {selectedIds.length > 0 && (
        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-bg)] text-[var(--text-primary)] px-4 py-3 flex flex-wrap items-center justify-between gap-3 shadow-[0_1px_2px_rgba(0,0,0,0.04)] shrink-0 transition-colors">
          <div className="flex items-center gap-3">
            <span className="text-xs font-medium bg-[var(--accent-soft)] text-[var(--accent)] px-2.5 py-1 rounded-md flex items-center gap-1.5">
              <CheckCircle2 className="w-4 h-4" strokeWidth={1.75} />
              {selectedIds.length} selecionado(s)
            </span>
            <span className="text-xs text-[var(--text-secondary)] hidden md:inline">
              Operações em lote para expedição e sincronização
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleCloseSelected}
              disabled={isClosingManifest}
              className="bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white px-3 py-2 rounded-lg text-xs font-medium transition-colors flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
            >
              {isClosingManifest ? <Loader2 className="w-3 h-3 animate-spin" /> : <FileText className="w-3 h-3" />}
              <span>Fechar Expedição / Manifesto</span>
            </button>

            <button
              type="button"
              onClick={handleDeleteSelected}
              disabled={isDeletingSelected}
              className="bg-[var(--status-critical)] hover:bg-red-700 text-white px-3 py-2 rounded-lg text-xs font-medium transition-colors flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
            >
              {isDeletingSelected ? <Loader2 className="w-3 h-3 animate-spin" /> : <Trash2 className="w-3 h-3" />}
              <span>Anular</span>
            </button>

            <button
              type="button"
              onClick={handleSyncSelected}
              disabled={isSyncingSelected}
              className="bg-[var(--surface-bg)] hover:bg-[var(--surface-muted)] text-[var(--text-primary)] px-3 py-2 rounded-lg text-xs font-medium border border-[var(--border-strong)] transition-colors flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
            >
              {isSyncingSelected ? <Loader2 className="w-3 h-3 animate-spin" /> : <RefreshIcon className="w-4 h-4" />}
              <span>Sincronizar Tracking</span>
            </button>

            <button
              type="button"
              onClick={() => setSelectedIds([])}
              className="text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] px-2 py-1.5 transition-colors cursor-pointer ml-1"
            >
              Desmarcar
            </button>
          </div>
        </div>
      )}

      {/* Table Area (Desktop Table + Mobile Card View) */}
      <div aria-busy={listLoading} className={`flex-1 overflow-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-bg)] shadow-[0_1px_2px_rgba(0,0,0,0.04)] transition-opacity ${listLoading ? "opacity-60" : ""}`}>
        <span role="status" className="sr-only">{listLoading ? "A pesquisar envios…" : ""}</span>
        {filteredEnvios.length === 0 ? (
          <div className="px-4 py-12 text-center text-[var(--text-secondary)]">
            {listLoading
              ? <span className="inline-flex items-center gap-2"><Loader2 aria-hidden="true" className="w-4 h-4 animate-spin text-[var(--accent)]" />A pesquisar em todos os envios…</span>
              : "Nenhum envio encontrado com a pesquisa atual."}
          </div>
        ) : (
          <>
            {/* ─── MOBILE CARD VIEW (md:hidden) ─────────────────────────────────── */}
            <div className="tms-compact-list divide-y divide-[var(--border-subtle)] bg-[var(--surface-bg)]">
              {filteredEnvios.map((envio, idx) => {
                const rowId = envio.rawId || envio.rawShipment?.id || envio.trk?.id
                const isSelected = selectedIds.includes(rowId)
                const statusVal = envio.rawShipment?.status || envio.status?.raw || envio.status?.label
                const cfg = getShipmentStatusConfig(statusVal, envio.rawShipment?.ops_substatus ?? envio.status?.subCode)
                const isBilled = Boolean(
                  envio.rawShipment?.billing_statement_id || 
                  envio.billing_statement_id || 
                  envio.is_invoiced
                )

                return (
                  <div 
                    key={`mob-${idx}`}
                    className={`p-3.5 space-y-2.5 transition-colors ${
                      isSelected ? "bg-[var(--accent-soft)]/40" : "hover:bg-[var(--surface-muted)]/50"
                    }`}
                  >
                    {/* Top Row: Checkbox + TRK + Status Badge */}
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <input 
                          type="checkbox" 
                          checked={isSelected}
                          onChange={() => handleToggleRow(rowId)}
                          aria-label={`Selecionar envio ${envio.trk?.id || ""}`}
                          className="rounded border-[var(--border-strong)] text-[var(--accent)] focus:ring-[var(--accent-active)] cursor-pointer shrink-0" 
                        />
                        <button 
                          type="button"
                          onClick={() => {
                            const target = { ...envio.rawShipment, ...envio, id: envio.rawId || envio.rawShipment.id };
                            setDrawerShipment(target)
                          }}
                          className="font-mono font-bold text-[#1D4ED8] text-xs truncate text-left"
                        >
                          {envio.trk?.id || "N/A"}
                        </button>
                        <OnlineOrderIcon order={envio.onlineOrder} />
                        <CodIcon shipment={envio.rawShipment} />
                    <HandlingIcons extras={envio.rawShipment?.extra_services} />
                        <ObservationsIcon observations={envio.rawShipment?.observations} />
                        <LabelPrintIcon shipment={envio.rawShipment} staffView />
                        <span className="px-1.5 py-0.2 bg-[var(--accent)] text-white text-[8px] font-bold rounded uppercase">
                          {envio.trk?.tag || "A01"}
                        </span>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <Badge variant={cfg.badgeVariant} className={getMutedShipmentBadgeClass(cfg.badgeVariant)}>
                          {cfg.label}
                        </Badge>
                        {isBilled && (
                          <span className="p-0.5 rounded bg-[#EEF0F1] text-[#626B70] border border-[#D7DCDF]" title="Faturado">
                            <Lock className="w-2.5 h-2.5" />
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Middle: Remetente ➔ Destinatário */}
                    <div className="grid grid-cols-2 gap-2 text-[11px] bg-[var(--surface-muted)]/60 p-2.5 rounded-lg border border-[var(--border-subtle)]">
                      <div className="min-w-0">
                        <span className="text-[9px] font-bold text-[var(--text-tertiary)] uppercase tracking-wider block">De</span>
                        <p className="font-semibold text-[var(--text-primary)] truncate">{envio.sender?.name || "-"}</p>
                        <p className="text-[10px] text-[var(--text-secondary)] truncate">
                          <CountryFlag code={envio.sender?.flag} /> {envio.sender?.city || ""}
                        </p>
                      </div>
                      <div className="min-w-0">
                        <span className="text-[9px] font-bold text-[var(--text-tertiary)] uppercase tracking-wider block">Para</span>
                        <p className="font-semibold text-[var(--text-primary)] truncate">{envio.recipient?.name || "-"}</p>
                        <p className="text-[10px] text-[var(--text-secondary)] truncate">
                          <CountryFlag code={envio.recipient?.flag} /> {envio.recipient?.city || ""}
                        </p>
                      </div>
                    </div>

                    {viewMode === 'envios' && <ShipmentParcelWeight summary={envio.parcel_summary || envio.rawShipment?.parcel_summary} />}

                    {/* Bottom Row: Service + Price + Actions */}
                    <div className="flex items-center justify-between pt-0.5 text-xs">
                      <div className="flex items-center gap-2">
                        {getShipmentCarrierLogo(envio.rawShipment) && (
                          <div className="w-4 h-4 rounded bg-white border border-[var(--border-subtle)] p-0.5 flex items-center justify-center shrink-0">
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img 
                              src={getShipmentCarrierLogo(envio.rawShipment)} 
                              alt="Logo" 
                              className="max-w-full max-h-full object-contain" 
                            />
                          </div>
                        )}
                        <span className="text-[10px] font-medium text-[var(--text-secondary)]">{envio.service?.name || envio.service?.code || "Expresso"}</span>
                        <span className="font-bold text-[var(--text-primary)] font-mono">{envio.value?.amount || "0,00€"}</span>
                      </div>

                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            const target = { ...envio.rawShipment, ...envio, id: envio.rawId || envio.rawShipment.id };
                            setDrawerShipment(target)
                          }}
                          className="px-2.5 py-1 text-[11px] font-semibold bg-[var(--surface-bg)] hover:bg-[var(--surface-muted)] text-[var(--text-primary)] border border-[var(--border-subtle)] rounded-md transition-colors"
                        >
                          Ver
                        </button>
                        <ActionMenu 
                          shipment={envio.rawShipment || envio}
                          shipmentId={envio.rawId} 
                          trackingRef={envio.trk?.ref || envio.trk?.id} 
                          isCtt={envio.service?.code?.includes('CTT')}
                          onOpenDetails={() => setSelectedShipment(envio.rawShipment || envio)}
                          canHardDelete={canHardDelete}
                        />
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>

            {/* ─── DESKTOP TABLE (hidden md:table) ─────────────────────────────── */}
            <table className="tms-wide-table w-full min-w-[1120px] text-left text-[13px] whitespace-nowrap pb-32">
              <thead className="bg-[var(--surface-muted)] sticky top-0 z-10">
                <tr className="border-b border-[var(--border-subtle)] text-[11px] text-[var(--text-secondary)] font-semibold uppercase tracking-wider">
                  <th className="px-4 py-2.5 w-10">
                    <input 
                      type="checkbox" 
                      checked={filteredEnvios.length > 0 && filteredEnvios.every(e => selectedIds.includes(e.rawId || e.rawShipment?.id || e.trk?.id))}
                      onChange={handleSelectAll}
                      className="rounded border-[var(--border-strong)] text-[var(--accent)] focus:ring-[var(--accent-active)] cursor-pointer" 
                      title="Selecionar Todos"
                    />
                  </th>
                  <th className="px-3 py-2.5">TRK</th>
                  <th className="px-3 py-2.5">Remetente</th>
                  <th className="px-3 py-2.5">Destinatário</th>
                  <th className="px-3 py-2.5 w-px">Serviço</th>
                  <th className="px-3 py-2.5">Remessa</th>
                  <th className="px-3 py-2.5">Recolha / Entrega</th>
                  <th className="px-3 py-2.5">Estado</th>
                  <th className="px-3 py-2.5">Valor</th>
                  <th className="px-4 py-2.5 text-right">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)] bg-[var(--surface-bg)] text-[13px]">
                {filteredEnvios.map((envio, idx) => {
                  const rowId = envio.rawId || envio.rawShipment?.id || envio.trk?.id
                  const isSelected = selectedIds.includes(rowId)
              const isDrawerActive = drawerShipment && (
                (drawerShipment.id && (drawerShipment.id === envio.rawId || drawerShipment.id === envio.rawShipment?.id)) ||
                (drawerShipment.tracking_number && (drawerShipment.tracking_number === envio.trk?.id || drawerShipment.tracking_number === envio.trk?.carrierRef)) ||
                (drawerShipment.trk?.id && drawerShipment.trk.id === envio.trk?.id)
              )

              return (
              <tr 
                key={idx} 
                className={`transition-colors group cursor-pointer ${
                  isDrawerActive
                    ? 'bg-[var(--accent-soft)] hover:bg-[rgba(18,138,71,0.15)] ring-1 ring-inset ring-[var(--accent)]/40'
                    : isSelected 
                    ? 'bg-[var(--accent-soft)]/50 hover:bg-[rgba(18,138,71,0.15)]' 
                    : 'hover:bg-[var(--surface-muted)]'
                } ${["cancelado", "anulado"].includes(envio.rawShipment?.status || envio.status?.raw || "") ? '[&>td:not(:last-child)]:opacity-60' : ''}`}
                onClick={(e) => {
                  if ((e.target as HTMLElement).closest('button') || (e.target as HTMLElement).closest('a') || (e.target as HTMLElement).closest('input')) return;
                  const target = { ...envio.rawShipment, ...envio, id: envio.rawId || envio.rawShipment.id };
                  setDrawerShipment(target)
                }}
              >
                <td className="px-4 py-3 align-top" onClick={(e) => e.stopPropagation()}>
                  <input 
                    type="checkbox" 
                    checked={isSelected}
                    onChange={() => handleToggleRow(rowId)}
                    className="rounded border-[var(--border-strong)] text-[var(--accent)] focus:ring-[var(--accent-active)] mt-1 cursor-pointer" 
                  />
                </td>
                
                {/* TRK Column */}
                <td className="px-3 py-3 align-top">
                  <div className="flex flex-col gap-0.5">
                    <div className="flex items-center gap-1.5">
                    <button 
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation()
                        const target = { ...envio.rawShipment, ...envio, id: envio.rawId || envio.rawShipment.id };
                        setDrawerShipment(target)
                      }}
                      className="font-mono font-semibold text-[#1D4ED8] hover:text-[#1E40AF] hover:underline flex items-center gap-1 text-[13px] text-left cursor-pointer transition-colors"
                      title="Clique para ver os detalhes na barra lateral"
                    >
                      {envio.trk?.id || "N/A"}
                    </button>
                    <OnlineOrderIcon order={envio.onlineOrder} />
                    <CodIcon shipment={envio.rawShipment} />
                    <HandlingIcons extras={envio.rawShipment?.extra_services} />
                    <ObservationsIcon observations={envio.rawShipment?.observations} />
                    </div>
                    <span className="text-[var(--text-tertiary)] text-[12px]">{envio.trk?.date}</span>
                    {envio.trk?.ref && envio.trk.ref !== envio.trk.id && (
                      <span className="font-mono text-[12px] font-medium text-[var(--text-secondary)] mt-0.5" title="Referência Interna Linke">
                        Ref: {envio.trk.ref}
                      </span>
                    )}
                    {envio.trk?.carrierRef && envio.trk.carrierRef !== envio.trk.id && (
                      <span className="font-mono text-[12px] font-semibold text-[var(--text-primary)] mt-0.5" title={`Objeto / Rastreio ${envio.trk?.carrierName || "Transportadora"}`}>
                        {envio.trk.carrierRef}
                      </span>
                    )}
                  </div>
                </td>

                {/* Remetente Column */}
                <td className="px-3 py-3 align-top">
                  <div className="flex flex-col gap-0.5 max-w-[240px] whitespace-normal">
                    <span className="text-[12px] font-medium text-[var(--text-primary)] leading-tight mb-1">{envio.sender?.name}</span>
                    <div className="flex text-[var(--text-tertiary)] text-[10px] leading-tight font-medium">
                      <span className="mr-1 mt-0.5 shrink-0 text-[10px]">
                        <CountryFlag code={envio.sender?.flag} />
                      </span>
                      <span className="font-mono" title={[envio.sender?.zip, envio.sender?.city].filter(v => v && v !== "N/A").join(" · ") || undefined}>{envio.sender?.zip || "—"}</span>
                    </div>
                    <span className="inline-block mt-1 px-1.5 py-0.5 bg-[var(--accent)] text-white text-[10px] font-semibold rounded-sm w-fit leading-none uppercase tracking-wide" title="Agência de origem">
                      {envio.trk?.tag || "A01"}
                    </span>
                  </div>
                </td>

                {/* Destinatário Column */}
                <td className="px-3 py-3 align-top">
                  <div className="flex flex-col gap-0.5 max-w-[240px] whitespace-normal">
                    <span className="text-[12px] font-medium text-[var(--text-primary)] leading-tight mb-1">{envio.recipient?.name}</span>
                    <div className="flex text-[var(--text-tertiary)] text-[10px] leading-tight font-medium">
                      <span className="mr-1 mt-0.5 shrink-0 text-[10px]">
                        <CountryFlag code={envio.recipient?.flag} />
                      </span>
                      <span className="font-mono" title={[envio.recipient?.zip, envio.recipient?.city].filter(v => v && v !== "N/A").join(" · ") || undefined}>{envio.recipient?.zip || "—"}</span>
                      {envio.recipient?.phone && <span className="font-mono ml-2">{envio.recipient.phone}</span>}
                    </div>
                  </div>
                </td>

                {/* Serviço Column */}
                <td className="px-3 py-3 align-top">
                  <div className="flex flex-col gap-1.5 items-start">
                    <div className="flex items-center gap-1.5">
                      {getShipmentCarrierLogo(envio.rawShipment) ? (
                        <div className="w-5 h-5 rounded bg-white border border-[var(--border-subtle)] p-0.5 flex items-center justify-center shrink-0 overflow-hidden shadow-2xs">
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img 
                            src={getShipmentCarrierLogo(envio.rawShipment)} 
                            alt={envio.service?.name || "Transportadora"} 
                            className="max-w-full max-h-full object-contain" 
                          />
                        </div>
                      ) : null}
                      <span className="font-semibold text-[var(--text-secondary)] text-[12px]">{envio.service?.code}</span>
                    </div>
                    <span className="px-1.5 py-0.5 rounded-sm text-[10px] font-bold uppercase tracking-wider leading-none bg-[#1D4ED8] text-white">
                      {envio.service?.name}
                    </span>
                  </div>
                </td>

                {/* Remessa Column */}
                <td className="px-3 py-3 align-top">
                  {viewMode === 'envios' ? <ShipmentParcelWeight large summary={envio.parcel_summary || envio.rawShipment?.parcel_summary} /> : <div className="flex flex-col gap-0.5">
                    <span className="font-semibold text-[var(--text-primary)] text-[13px]">{envio.package?.count || "1 Caixa"}</span>
                    <span className="text-[var(--text-tertiary)] text-[12px] font-medium">{envio.package?.weight || "-"}</span>
                  </div>}
                </td>

                {/* Collection and delivery dates */}
                <td className="px-3 py-3 align-top">
                  <div className="flex flex-col gap-0.5">
                    <div className="mb-1 flex items-center gap-1 whitespace-nowrap text-[12px] text-[var(--text-secondary)]" title={envio.pickup ? "Data de recolha confirmada pelo rastreio" : "Ainda não existe confirmação de recolha no rastreio"}>
                      <Package className="h-3.5 w-3.5 shrink-0 text-[var(--text-tertiary)]" />
                      <span>Recolha:</span>
                      {envio.pickup ? (
                        <span className="font-semibold text-[var(--text-primary)]">{envio.pickup.date} <span className="font-mono font-normal text-[var(--text-secondary)]">{envio.pickup.time}</span></span>
                      ) : <span className="text-[var(--text-tertiary)]">Por confirmar</span>}
                    </div>
                    <div className="flex items-center gap-1 font-semibold text-[var(--text-primary)] text-[13px]">
                      <Truck className="w-3.5 h-3.5 text-[var(--text-tertiary)]" />
                      <span>{envio.delivery?.date || "--/--/----"}</span>
                    </div>
                    {envio.delivery?.time && envio.delivery.time !== "--:--" ? (
                      <span className="text-[var(--status-success)] font-mono font-bold text-[12px] ml-4">
                        {envio.delivery.time}
                      </span>
                    ) : (
                      <span className="text-[var(--text-tertiary)] text-[10px] ml-4 font-medium uppercase tracking-wide">
                        {envio.status?.raw === 'entregue' ? '--:--' : 'Aguardar entrega'}
                      </span>
                    )}
                  </div>
                </td>

                {/* Estado Column */}
                <td className="px-3 py-3 align-top">
                  {(() => {
                    const statusVal = envio.rawShipment?.status || envio.status?.raw || envio.status?.label
                    const cfg = getShipmentStatusConfig(statusVal, envio.rawShipment?.ops_substatus ?? envio.status?.subCode)
                    const isBilled = Boolean(
                      envio.rawShipment?.billing_statement_id || 
                      envio.billing_statement_id || 
                      envio.is_invoiced
                    )
                    return (
                      <div className="flex flex-col gap-1 items-start">
                        <div className="flex items-center gap-2.5">
                          {/* Did the client print or download the label in the app? Before the badge, so every row's icon lines up. */}
                          <LabelPrintIcon shipment={envio.rawShipment} staffView />
                          <Badge variant={cfg.badgeVariant} className={getMutedShipmentBadgeClass(cfg.badgeVariant)}>
                            {cfg.label}
                          </Badge>
                        </div>
                        {isBilled && (
                          <span 
                            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-bold bg-[#EEF0F1] text-[#626B70] border border-[#D7DCDF] shadow-2xs"
                            title="🔒 Envio Faturado - Eliminação Bloqueada"
                          >
                            <Lock className="w-2.5 h-2.5 text-[#707A80] shrink-0" />
                            Faturado
                          </span>
                        )}
                        {envio.status?.subCode && (
                          <span className="text-[var(--text-tertiary)] font-semibold text-[10px] tracking-wider ml-1 uppercase">
                            {envio.status?.subCode}
                          </span>
                        )}
                      </div>
                    )
                  })()}
                </td>

                {/* Valor Column */}
                <td className="px-3 py-3 align-top">
                  <div className="flex flex-col gap-1 items-start">
                    <span className="font-semibold text-[var(--text-primary)] text-[13px]">{envio.value?.amount || "0,00€"}</span>
                    <PriceAdjustmentChip adjustment={envio.value?.adjustment} price={envio.rawShipment?.sell_price} />
                  </div>
                </td>

                {/* Ações Column */}
                <td className="px-4 py-3 align-top text-right overflow-visible">
                  <ActionMenu 
                    shipment={envio.rawShipment || envio}
                    shipmentId={envio.rawId} 
                    trackingRef={envio.trk?.ref || envio.trk?.id} 
                    isCtt={envio.service?.code?.includes('CTT')}
                    onOpenDetails={() => setSelectedShipment(envio.rawShipment || envio)}
                    canHardDelete={canHardDelete}
                  />
                </td>
              </tr>
              );
            })}
          </tbody>
        </table>
        </>
        )}
      </div>
      
      {pagination && viewMode === "envios" && (
        <div className="rounded-xl border border-[var(--border-subtle)] px-4 sm:px-5 py-2 flex flex-wrap items-center justify-between gap-3 shrink-0 bg-[var(--surface-bg)]">
          <span className="text-[11px] text-[var(--text-secondary)] font-medium">
            A mostrar {filteredEnvios.length} de {pagination.total} envios (Página {pagination.page} de {Math.max(1, pagination.totalPages)})
          </span>
          <div className="flex items-center gap-2">
            <label className="flex items-center gap-1.5 text-[11px] text-[var(--text-secondary)] font-medium">
              Por página
              <select
                aria-label="Envios por página"
                value={pagination.pageSize || DEFAULT_SHIPMENT_PAGE_SIZE}
                onChange={event => {
                  const params = new URLSearchParams(window.location.search)
                  const size = Number(event.target.value)
                  if (size === DEFAULT_SHIPMENT_PAGE_SIZE) params.delete("pageSize")
                  else params.set("pageSize", String(size))
                  params.delete("page")
                  setSelectedIds([])
                  startNavigation(() => router.push(`?${params.toString()}`, { scroll: false }))
                }}
                className="h-7 rounded-md border border-[var(--border-strong)] bg-[var(--surface-bg)] px-1.5 text-[11px] text-[var(--text-primary)]"
              >
                {SHIPMENT_PAGE_SIZES.map(size => <option key={size} value={size}>{size}</option>)}
              </select>
            </label>
            <Button
              variant="outline"
              size="sm"
              disabled={pagination.page <= 1}
              onClick={() => {
                const params = new URLSearchParams(window.location.search)
                params.set("page", (pagination.page - 1).toString())
                startNavigation(() => router.push(`?${params.toString()}`))
              }}
              className="h-7 text-[11px]"
            >
              Anterior
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={pagination.page >= pagination.totalPages}
              onClick={() => {
                const params = new URLSearchParams(window.location.search)
                params.set("page", (pagination.page + 1).toString())
                startNavigation(() => router.push(`?${params.toString()}`))
              }}
              className="h-7 text-[11px]"
            >
              Próxima
            </Button>
          </div>
        </div>
      )}

      {showRecolhaModal && (
        <NovaRecolhaModal onClose={() => setShowRecolhaModal(false)} clients={clients} />
      )}
      

      {/* Lateral Drawer Panel */}
      <ShipmentLateralDrawer 
        shipment={drawerShipment} 
        isOpen={Boolean(drawerShipment)} 
        onClose={() => setDrawerShipment(null)}
        onOpenFullModal={(s) => {
          setSelectedShipment({ ...s, status: typeof s.status === "string" ? s.status : s.status.raw || "pendente" })
        }}
        onUpdateShipment={() => {
          router.refresh()
        }}
      />

      {manifestData && (
        <ManifestModal 
          isOpen={Boolean(manifestData)} 
          onClose={() => setManifestData(null)}
          manifestReference={manifestData.manifestReference || ""}
          documents={manifestData.documents}
          shipmentsCount={manifestData.count}
          manifestPdfBase64={manifestData.manifestPdfBase64}
          warning={manifestData.warning}
        />
      )}
    </div>

    {/* Outside the sage workspace: the full detail keeps the Linke green of the rest of Ops.
        Wrapped: the page backdrop sets position:relative on <main>'s direct children, which would undo the modal's fixed overlay. */}
    {selectedShipment && (
      <div>
      <ClientShipmentDetailModal 
        shipment={selectedShipment} 
        onClose={() => setSelectedShipment(null)}
        onUpdateShipment={(updated) => {
          setSelectedShipment(updated)
          router.refresh()
        }}
      />
      </div>
    )}
    </>
  )
}
