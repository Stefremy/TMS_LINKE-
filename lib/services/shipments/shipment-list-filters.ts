import { getShipmentStatusConfig } from "@/lib/status-helpers"

export type ShipmentListFilters = {
  dateField: "pickup" | "created" | "updated"
  dateFrom: string
  dateTo: string
  service: string
  carrier: string
  carrierOp: "eq" | "neq"
  context: string
  type: string
  driver: string
  country: string
  originPostal: string
  destinationPostal: string
  /** Option keys separated by commas; the shipment must have every one. */
  extras: string
  /** Client ids separated by commas; the shipment must belong to any one. */
  client: string
}
export const EMPTY_SHIPMENT_FILTERS: ShipmentListFilters = {
  dateField: "pickup", dateFrom: "", dateTo: "", service: "", carrier: "", carrierOp: "eq", context: "", type: "", driver: "",
  country: "", originPostal: "", destinationPostal: "", extras: "", client: "",
}
export type FilterableShipment = {
  id?: string; client_id?: string | null; created_at?: string; updated_at?: string; picked_up_at?: string | null
  service_type?: string; carrier_code?: string; carrier_name?: string; carrier_tracking_number?: string | null | null
  tracking_number?: string | null; reference?: string | null; sender_name?: string; recipient_name?: string
  recipient_address?: string; recipient_country?: string; recipient_postal?: string
  recipient_phone?: string | null; sender_phone?: string | null
  recipient_zip4?: string; recipient_zip3?: string; status?: string; ops_substatus?: string | null; sell_price?: number | string
  is_return?: boolean | string; isReturn?: boolean | string; driver_id?: string; driver_name?: string
  sender_zip4?: string; sender_zip3?: string; observations?: string | null; client_reference?: string | null; extra_services?: string[]
}
export type ShipmentFilterFacets = { services: string[]; carriers: { value: string; label: string }[]; drivers: { value: string; label: string }[] }
export const normalizeFilterText = (value: unknown) => String(value ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim()

export function readShipmentListFilters(params: Record<string, string | string[] | undefined>): ShipmentListFilters {
  const string = (key: string) => typeof params[key] === "string" ? params[key] as string : ""
  return { dateField: ["created", "updated"].includes(string("dateField")) ? string("dateField") as "created" | "updated" : "pickup",
    dateFrom: string("dateFrom"), dateTo: string("dateTo"), service: string("service"), carrier: string("carrier"),
    carrierOp: string("carrierOp") === "neq" ? "neq" : "eq", context: string("context"), type: string("type"), driver: string("driver"),
    country: string("country"), originPostal: string("originPostal"), destinationPostal: string("destinationPostal"), extras: string("extras"), client: string("client") }
}
export function shipmentFiltersError(filters: ShipmentListFilters): string | null {
  for (const date of [filters.dateFrom, filters.dateTo]) if (date && (!/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    !Number.isFinite(Date.parse(`${date}T12:00:00Z`)) || new Date(`${date}T12:00:00Z`).toISOString().slice(0, 10) !== date)) return "Indique datas válidas."
  return filters.dateFrom && filters.dateTo && filters.dateFrom > filters.dateTo ? "A data inicial não pode ser posterior à data final." : null
}
export function lisbonCalendarDate(value?: string | null): string {
  if (!value) return ""
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value
  if (!Number.isFinite(Date.parse(value))) return ""
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Lisbon", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(value))
  return ["year", "month", "day"].map(type => parts.find(p => p.type === type)?.value).join("-")
}
export function shipmentCarrier(row: FilterableShipment): string {
  const code = normalizeFilterText(row.carrier_code)
  return code.includes("correos") || normalizeFilterText(row.service_type).includes("correos") ||
    /^\d{16}$/.test((row.carrier_tracking_number || "").trim()) || /^\d{16}$/.test((row.tracking_number || "").trim()) ? "correos" : code || "ctt"
}
export const shipmentCountry = (row: FilterableShipment): string =>
  row.recipient_country?.trim().toUpperCase() || (/^\d{4}$/.test(row.recipient_zip4 || "") && /^\d{3}$/.test(row.recipient_zip3 || "") ? "PT" : "")
/** "4800-123", "4800 123" and "4800123" are the same code. */
export const postalKey = (value?: string | null) => normalizeFilterText(value).replace(/[^a-z0-9]/g, "")
export function shipmentContext(row: FilterableShipment): string {
  const country = shipmentCountry(row)
  const postal = row.recipient_postal || row.recipient_zip4 || ""
  if (country === "PT") return /^9/.test(postal.trim()) ? "islands" : postal.trim() ? "mainland" : "unknown"
  return country === "ES" ? "spain" : country ? "international" : "unknown"
}
export function matchesShipmentListFilters(row: FilterableShipment, filters: ShipmentListFilters, search = "", status = "Todos"): boolean {
  if (shipmentFiltersError(filters)) return false
  if (filters.service && row.service_type !== filters.service) return false
  if (filters.carrier && ((shipmentCarrier(row) === filters.carrier) !== (filters.carrierOp === "eq"))) return false
  if (filters.context && shipmentContext(row) !== filters.context) return false
  const isReturn = row.is_return === true || row.is_return === "true" || row.isReturn === true || row.isReturn === "true"
  if (filters.type && (isReturn ? "return" : "shipment") !== filters.type) return false
  if (filters.driver && (row.driver_id || row.driver_name || "__none__") !== filters.driver) return false
  if (filters.country && shipmentCountry(row) !== filters.country) return false
  // The start of the code is enough: "48" finds every 48xx.
  if (filters.originPostal && !postalKey(`${row.sender_zip4 || ""}${row.sender_zip3 || ""}`).startsWith(postalKey(filters.originPostal))) return false
  if (filters.destinationPostal && !postalKey(`${row.recipient_zip4 || ""}${row.recipient_zip3 || ""}` || row.recipient_postal).startsWith(postalKey(filters.destinationPostal))) return false
  if (filters.extras && !filters.extras.split(",").every(key => row.extra_services?.includes(key))) return false
  if (filters.client && !filters.client.split(",").includes(row.client_id || "")) return false
  if (filters.dateFrom || filters.dateTo) {
    const date = lisbonCalendarDate(filters.dateField === "pickup" ? row.picked_up_at : filters.dateField === "created" ? row.created_at : row.updated_at)
    if (!date || (filters.dateFrom && date < filters.dateFrom) || (filters.dateTo && date > filters.dateTo)) return false
  }
  const rawStatus = ["entrada_rede", "recolhido"].includes(row.status || "") ? "em_transito" : row.status
  const label = getShipmentStatusConfig(rawStatus, row.ops_substatus).label
  const statusKey = normalizeFilterText(status).replace(/[_-]+/g, " ")
  if (statusKey && statusKey !== "todos") {
    const target = ["pendente", "pendentes"].includes(statusKey) ? "aguarda entrada" : statusKey === "incidencias" ? "incidencia" : ["cancelado", "cancelados"].includes(statusKey) ? "anulado" : statusKey
    const current = rawStatus === "rascunho" ? "aguarda entrada" : normalizeFilterText(label)
    if (current !== target) return false
  }
  const query = normalizeFilterText(search)
  if (query && matchesPhone(query, [row.recipient_phone, row.sender_phone])) return true
  return !query || [row.tracking_number, row.carrier_tracking_number, row.reference, row.sender_name, row.recipient_name, row.recipient_address, row.recipient_postal, row.service_type, label, row.sell_price, row.client_reference, row.observations]
    .some(value => normalizeFilterText(value).includes(query))
}
// Telefones: compara só dígitos e ignora o indicativo +351/00351, para "912 345 678" e "+351912345678" coincidirem.
const phoneDigits = (value: unknown) => String(value ?? "").replace(/\D/g, "").replace(/^(?:00)?351(?=\d{9}$)/, "")
function matchesPhone(query: string, phones: unknown[]): boolean {
  if (/[a-z]/.test(query)) return false
  const digits = phoneDigits(query)
  return digits.length >= 6 && phones.some(phone => phoneDigits(phone).includes(digits))
}
export function buildShipmentFilterFacets(rows: FilterableShipment[]): ShipmentFilterFacets {
  const carriers = new Map<string, string>(), drivers = new Map<string, string>()
  for (const row of rows) {
    const carrier = shipmentCarrier(row)
    carriers.set(carrier, carrier === "ctt" ? "CTT Expresso" : carrier === "correos" ? "Correos Express" : row.carrier_name || carrier)
    if (row.driver_id || row.driver_name) drivers.set(row.driver_id || row.driver_name!, row.driver_name || row.driver_id!)
  }
  return { services: [...new Set(rows.map(row => row.service_type).filter((v): v is string => !!v))].sort((a, b) => a.localeCompare(b, "pt")),
    carriers: [...carriers].map(([value, label]) => ({ value, label })), drivers: [...drivers].map(([value, label]) => ({ value, label })) }
}
/** Envios por página na listagem do OPS; 50 é o valor por omissão. */
export const SHIPMENT_PAGE_SIZES = [50, 100, 150, 200] as const
export const DEFAULT_SHIPMENT_PAGE_SIZE = 50

export function readShipmentPageSize(raw: unknown): number {
  const value = Number(raw)
  return (SHIPMENT_PAGE_SIZES as readonly number[]).includes(value) ? value : DEFAULT_SHIPMENT_PAGE_SIZE
}

export function shipmentListQuery(filters: ShipmentListFilters, search: string, status: string, pageSize: number = DEFAULT_SHIPMENT_PAGE_SIZE): string {
  const params = new URLSearchParams()
  for (const key of Object.keys(EMPTY_SHIPMENT_FILTERS) as (keyof ShipmentListFilters)[]) {
    if (filters[key] && filters[key] !== EMPTY_SHIPMENT_FILTERS[key]) params.set(key, filters[key])
  }
  if (search.trim()) params.set("search", search.trim())
  if (status && status !== "Todos") params.set("status", status)
  if (readShipmentPageSize(pageSize) !== DEFAULT_SHIPMENT_PAGE_SIZE) params.set("pageSize", String(readShipmentPageSize(pageSize)))
  return params.toString()
}
