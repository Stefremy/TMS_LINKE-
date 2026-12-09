import type { ShipmentRecord } from "./types"
import { createAdminClient } from "@/lib/supabase/server"
import { requireUser } from "@/lib/auth/context"
import { SHIPMENT_LIST_COLUMNS } from "./shipment-fetcher"
import { isCorreosShipment, formatOrGenerateCttObjectId } from "./shipment-utils"
import { loadShipmentPickupDates } from "./shipment-pickup-dates"
import { loadShipmentParcelSummaries } from "./shipment-parcel-summaries"
import { clientExtraServices, shipmentExtras } from "./shipment-extras"
import { buildShipmentFilterFacets, EMPTY_SHIPMENT_FILTERS, matchesShipmentListFilters, shipmentFiltersError, type FilterableShipment, type ShipmentFilterFacets, type ShipmentListFilters } from "./shipment-list-filters"

type ListRow = ShipmentRecord & { tenant_id: string }
type Metadata = Pick<FilterableShipment, "recipient_country" | "recipient_postal" | "is_return" | "isReturn" | "driver_id" | "driver_name">
type MetadataRow = Metadata & { shipment_id: string }
type DetailsRow = MetadataRow & Pick<ShipmentRecord, "client_id" | "observations" | "client_reference" | "special_fees_description" | "cod_value" | "cod_amount" | "is_cod">
const { keyOf } = clientExtraServices({})

/** Filter before pagination; read native scalar columns and projected metadata, never label blobs. */
export async function loadFilteredShipmentPage(options: { page?: number; pageSize?: number; filters?: ShipmentListFilters; search?: string; status?: string } = {}) {
  const ctx = await requireUser()
  if (!ctx.tenant_id || (ctx.role === "client" && !ctx.client_id)) throw new Error("Conta não identificada.")
  const db = createAdminClient()
  const filters = options.filters || EMPTY_SHIPMENT_FILTERS
  const pageSize = Number.isSafeInteger(options.pageSize) && options.pageSize! > 0 ? Math.min(200, options.pageSize!) : 50
  const requestedPage = Number.isSafeInteger(options.page) && options.page! > 0 ? options.page! : 1
  const pickupDates = new Map<string, string>()
  const needsPickupDates = filters.dateField === "pickup" && !!(filters.dateFrom || filters.dateTo)
  let selected: ListRow[], total: number, page: number, facets: ShipmentFilterFacets
  const isDefaultView = !options.search?.trim() &&
    (Object.keys(EMPTY_SHIPMENT_FILTERS) as (keyof ShipmentListFilters)[]).every(key => filters[key] === EMPTY_SHIPMENT_FILTERS[key])
  if (isDefaultView && ctx.role !== "client") {
    // No search or filters (a status tab at most): pick the page from light columns, then read only that page in full.
    // The status tab uses the same matcher as the full scan, so grouped statuses (e.g. "recolhido" in Em Trânsito) stay identical.
    const light = await loadLightRows(db, ctx.tenant_id)
    facets = await loadFacets(db, ctx.tenant_id, light)
    const matching = light.filter(row => matchesShipmentListFilters(row, EMPTY_SHIPMENT_FILTERS, "", options.status))
    total = matching.length
    page = Math.min(requestedPage, Math.max(1, Math.ceil(total / pageSize)))
    const ids = matching.slice((page - 1) * pageSize, page * pageSize).map(row => row.id)
    const { data, error } = ids.length
      ? await db.from("shipments").select(SHIPMENT_LIST_COLUMNS).eq("tenant_id", ctx.tenant_id).in("id", ids)
      : { data: [], error: null }
    if (error) throw new Error("Não foi possível carregar os envios para aplicar os filtros.")
    const byId = new Map(((data || []) as ListRow[]).map(row => [row.id, row]))
    selected = ids.map(id => byId.get(id)).filter((row): row is ListRow => !!row)
    await attachMetadata(db, ctx.tenant_id, selected)
  } else {
    const rows: ListRow[] = []
    for (let offset = 0; ; offset += 1000) {
      let query = db.from("shipments").select(SHIPMENT_LIST_COLUMNS).eq("tenant_id", ctx.tenant_id)
      if (ctx.role === "client") query = query.eq("client_id", ctx.client_id)
      const { data, error } = await query.order("created_at", { ascending: false }).order("id").range(offset, offset + 999)
      if (error) throw new Error("Não foi possível carregar os envios para aplicar os filtros.")
      rows.push(...(data || []) as ListRow[])
      if (!data || data.length < 1000) break
    }
    if (!options.search?.trim() && !filters.extras) await attachMetadata(db, ctx.tenant_id, rows)
    else await attachDetails(db, ctx.tenant_id, rows, Boolean(filters.extras))
    facets = buildShipmentFilterFacets(rows)
    let candidates = rows.filter(row => matchesShipmentListFilters(row, { ...filters, dateFrom: "", dateTo: "" }, options.search, options.status))
    if (needsPickupDates) {
      for (let start = 0; start < candidates.length; start += 200) {
        const dates = await loadShipmentPickupDates(db, ctx.tenant_id, candidates.slice(start, start + 200).map(row => row.id))
        for (const [id, timestamp] of dates) pickupDates.set(id, timestamp)
      }
      candidates = candidates.map(row => ({ ...row, picked_up_at: pickupDates.get(row.id) || null }))
    }
    const filtered = candidates.filter(row => matchesShipmentListFilters(row, filters, options.search, options.status))
    total = filtered.length
    page = Math.min(requestedPage, Math.max(1, Math.ceil(total / pageSize)))
    selected = filtered.slice((page - 1) * pageSize, page * pageSize)
  }
  // The Frágil/Back icons need the extras of the shown page; the light paths skip them.
  if (selected.some(row => row.extra_services === undefined)) await attachDetails(db, ctx.tenant_id, selected, false)
  const totalPages = Math.ceil(total / pageSize)
  const [pickup, parcels] = await Promise.allSettled([
    needsPickupDates ? Promise.resolve(pickupDates) : loadShipmentPickupDates(db, ctx.tenant_id, selected.map(row => row.id)),
    loadShipmentParcelSummaries(db, ctx.tenant_id, selected),
  ])
  const data = selected.map(s => {
    const correos = isCorreosShipment(s)
    return { ...s, picked_up_at: pickup.status === "fulfilled" ? pickup.value.get(s.id) || null : null,
      parcel_summary: parcels.status === "fulfilled" ? parcels.value.get(s.id) || null : null,
      status: ["entrada_rede", "recolhido"].includes(s.status || "") ? "em_transito" : s.status,
      reference: s.tracking_number?.startsWith("LTK") ? s.tracking_number : s.reference || null,
      carrier_code: correos ? "correos" : s.carrier_code || "ctt", carrier_name: correos ? "Correos Express" : s.carrier_name || "CTT Expresso",
      carrier_tracking_number: s.carrier_tracking_number || (correos ? s.carrier_object_id : null),
      ctt_object_id: correos ? null : formatOrGenerateCttObjectId(s), has_label: true }
  })
  return { data, total, page, pageSize, totalPages, facets, filterError: shipmentFiltersError(filters) }
}

type DbClient = ReturnType<typeof createAdminClient>

/** Latest authorized snapshot per shipment; the database function returns only these fields (no PDFs/ZPL or credentials). */
async function attachMetadata(db: DbClient, tenantId: string, rows: ListRow[]) {
  for (let start = 0; start < rows.length; start += 200) {
    const batch = rows.slice(start, start + 200)
    const { data, error } = await db.rpc("shipment_list_metadata", { p_tenant: tenantId, p_ids: batch.map(row => row.id) })
    if (error) throw new Error("Não foi possível carregar os dados de destino e tipo dos envios.")
    const snapshots = new Map(((data || []) as MetadataRow[]).map(item => [item.shipment_id, item]))
    for (const row of batch) {
      Object.assign(row, Object.fromEntries(Object.entries(snapshots.get(row.id) || {})
        .filter(([key, value]) => key !== "shipment_id" && value !== undefined && value !== null)))
    }
  }
}

/** attachMetadata plus what only the search and the extras filter need, in the same single read per shipment. */
async function attachDetails(db: DbClient, tenantId: string, rows: ListRow[], extrasRequired: boolean) {
  for (let start = 0; start < rows.length; start += 200) {
    const batch = rows.slice(start, start + 200)
    const { data, error } = await db.rpc("shipment_list_details", { p_tenant: tenantId, p_ids: batch.map(row => row.id) })
    if (error) {
      // Without the extras the filter would give a wrong list; a plain search still works without observações.
      if (extrasRequired) throw new Error("Não foi possível carregar os serviços extra dos envios.")
      console.warn("shipment_list_details:", error.message)
      return attachMetadata(db, tenantId, rows)
    }
    const snapshots = new Map(((data || []) as DetailsRow[]).map(item => [item.shipment_id, item]))
    for (const row of batch) {
      const snapshot = snapshots.get(row.id)
      // A snapshot of another client must never describe this shipment.
      if (!snapshot || (snapshot.client_id && snapshot.client_id !== row.client_id)) continue
      const { recipient_country, recipient_postal, is_return, isReturn, driver_id, driver_name, observations, client_reference } = snapshot
      Object.assign(row, Object.fromEntries(Object.entries({ recipient_country, recipient_postal, is_return, isReturn, driver_id, driver_name, observations, client_reference })
        .filter(([, value]) => value !== undefined && value !== null)), { extra_services: shipmentExtras(snapshot, keyOf) })
    }
  }
}

/** Every shipment of the tenant, newest first, with only the columns the status tab and the filter options need. */
async function loadLightRows(db: DbClient, tenantId: string) {
  const rows: (FilterableShipment & { id: string })[] = []
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await db.from("shipments").select("id, status, ops_substatus, service_type, carrier_code, tracking_number, carrier_tracking_number")
      .eq("tenant_id", tenantId).order("created_at", { ascending: false }).order("id").range(offset, offset + 999)
    if (error) throw new Error("Não foi possível carregar os envios para aplicar os filtros.")
    rows.push(...(data || []))
    if (!data || data.length < 1000) break
  }
  return rows
}

/** Filter options over every shipment: same result as building them from the full rows. */
async function loadFacets(db: DbClient, tenantId: string, light: (FilterableShipment & { id: string })[]): Promise<ShipmentFilterFacets> {
  const rows = new Map(light.map(row => [row.id, { ...row }]))
  // Drivers come from each shipment's latest snapshot, exactly like shipment_list_metadata.
  const seen = new Set<string>()
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await db.from("audit_log").select("details->>id, details->>driver_id, details->>driver_name")
      .eq("tenant_id", tenantId).eq("action", "shipment_data").order("created_at", { ascending: false }).order("id").range(offset, offset + 999)
    if (error) throw new Error("Não foi possível carregar os dados de destino e tipo dos envios.")
    for (const snap of (data || []) as { id?: string | null; driver_id?: string | null; driver_name?: string | null }[]) {
      if (!snap.id || seen.has(snap.id)) continue
      seen.add(snap.id)
      const row = rows.get(snap.id)
      if (row) Object.assign(row, { driver_id: snap.driver_id || undefined, driver_name: snap.driver_name || undefined })
    }
    if (!data || data.length < 1000) break
  }
  return buildShipmentFilterFacets([...rows.values()])
}
