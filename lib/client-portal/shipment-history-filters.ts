import { codCents } from "@/lib/services/reembolsos/client-cod"
import { getClientServiceName } from "@/lib/services/client-service-label"
import { lisbonCalendarDate, normalizeFilterText, shipmentContext, shipmentFiltersError, EMPTY_SHIPMENT_FILTERS } from "@/lib/services/shipments/shipment-list-filters"
import type { ShipmentRecord } from "@/lib/services/shipments/types"
import { shipmentOptionLabel } from "@/components/shipments/form/presentation"
import { getClientSpecialFees } from "@/lib/pricing/calculate-shipment-quote"
import { DEFAULT_STANDARD_SPECIAL_FEES } from "@/lib/pricing/special-fee-catalogue"
import { compareCountryNames, countryNamePt } from "@/lib/i18n/countries"
import type { Cliente } from "@/app/ops/entidades/clientes/types"
import type { LegacyShipment } from "@/app/actions/legacy-shipments"

export type HistoryFilters = { search: string; status: string; dateFrom: string; dateTo: string; extras: string[]; service: string; destination: string; originPostal: string; destinationPostal: string }
export const EMPTY_HISTORY_FILTERS: HistoryFilters = { search: "", status: "", dateFrom: "", dateTo: "", extras: [], service: "", destination: "", originPostal: "", destinationPostal: "" }
export const hasHistoryFilters = (f: HistoryFilters) => Object.values(f).some(value => value.length > 0)

const COD = "cod"
// CTT and Correos sell the same extra under two codes; the client sees one option.
const extraKey = (code: string) => code.replace(/^correos_/, "")

/** Extras active on the client's account, and how to recognise any extra by the name saved on a shipment. */
export function clientExtraServices(client: Partial<Cliente>) {
  const fees = getClientSpecialFees(client), options = new Map<string, string>(), keys = new Map<string, string>()
  for (const fee of fees) {
    const key = extraKey(fee.special_service_code)
    if (fee.is_enabled && !options.has(key)) options.set(key, shipmentOptionLabel(fee.special_service_name))
  }
  for (const fee of [...DEFAULT_STANDARD_SPECIAL_FEES, ...fees])
    for (const name of [fee.special_service_name, shipmentOptionLabel(fee.special_service_name)]) keys.set(normalizeFilterText(name), extraKey(fee.special_service_code))
  return {
    options: [...options].map(([value, label]) => ({ value, label })),
    keyOf: (name: string) => keys.get(normalizeFilterText(name)),
  }
}

/** Saved as JSON `[{ name, amount }]`; older shipments have plain text. */
function savedExtraNames(value?: string | null): string[] {
  if (!value?.trim()) return []
  try {
    const items: unknown = JSON.parse(value)
    return Array.isArray(items) ? items.flatMap(item => typeof item?.name === "string" ? [item.name] : []) : []
  } catch { return [value] }
}

export const HISTORY_STATUSES = [
  { value: "pendente", label: "Aguarda Entrada" }, { value: "em_transito", label: "Em Trânsito" }, { value: "em_distribuicao", label: "Em Distribuição" },
  { value: "entregue", label: "Entregue" }, { value: "incidencia", label: "Incidência" }, { value: "devolvido", label: "Devolvido" }, { value: "anulado", label: "Anulado" },
]
// Every stored variant of a status, including the old platform's, under the option the client picks.
const STATUS_GROUP: Record<string, string> = {
  aguarda_entrada: "pendente", rascunho: "pendente", entrada_rede: "em_transito", recolhido: "em_transito", em_transito_hub: "em_transito",
  entregue_pudo: "entregue", entregue_em_pudo: "entregue", com_incidencia: "incidencia", cancelado: "anulado",
  delivered: "entregue", returned: "devolvido", picked_up: "em_transito", in_distribution: "em_distribuicao",
}

/** What the filters compare, the same for current and old-platform shipments. extras null: not known.
 *  destinations: every option the shipment belongs to, e.g. ["PT", "islands"] or ["abroad", "ES"]. */
export type HistoryEntry = { status: string; date: string; service: string; destinations: string[]; originPostal: string; destinationPostal: string; extras: string[] | null; text: string }

const statusGroup = (status?: string | null) => { const key = normalizeFilterText(status).replace(/[\s-]+/g, "_"); return STATUS_GROUP[key] || key }
const searchText = (values: unknown[]) => normalizeFilterText(values.filter(Boolean).join(" \n "))
// "4800-123", "4800 123" and "4800123" are the same code.
const postalKey = (value?: string | null) => normalizeFilterText(value).replace(/[^a-z0-9]/g, "")
const recipientPostal = (s: ShipmentRecord) => [s.recipient_zip4, s.recipient_zip3].filter(Boolean).join("-") || s.recipient_postal

function shipmentDestinations(s: ShipmentRecord): string[] {
  const context = shipmentContext(s), country = s.recipient_country?.trim().toUpperCase()
  if (context === "mainland" || context === "islands") return ["PT", context]
  return country === "PT" ? ["PT"] : country ? ["abroad", country] : []
}

export function shipmentEntry(s: ShipmentRecord, keyOf: (name: string) => string | undefined): HistoryEntry {
  const cod = Boolean(s.is_cod || s.cod_enabled || codCents(s.cod_value ?? s.cod_amount))
  const extras = savedExtraNames(s.special_fees_description).map(keyOf).filter((key): key is string => !!key && key !== COD)
  return {
    status: statusGroup(s.status), date: lisbonCalendarDate(s.created_at), service: getClientServiceName(s.service_type),
    destinations: shipmentDestinations(s),
    originPostal: postalKey(`${s.sender_zip4 || ""}${s.sender_zip3 || ""}`), destinationPostal: postalKey(recipientPostal(s)), extras: cod ? [...extras, COD] : extras,
    text: searchText([s.tracking_number, s.id, s.reference, s.carrier_tracking_number, s.ctt_object_id, s.recipient_name, s.recipient_address,
      s.recipient_phone, s.client_reference, s.observations]),
  }
}

export function legacyEntry(r: LegacyShipment): HistoryEntry {
  const zip = (r.recipient_zip || "").trim()
  // shortcut: the old platform has no country, so 4 or 4-3 digits means Portugal; store the country to tell e.g. Belgium apart.
  const portuguese = /^\d{4}(?:[\s-]*\d{3})?$/.test(zip)
  return {
    status: statusGroup(r.status), date: lisbonCalendarDate(r.shipped_at), service: r.service || "",
    destinations: !zip ? [] : !portuguese ? ["abroad"] : ["PT", zip.startsWith("9") ? "islands" : "mainland"],
    // The old platform has no sender postal code.
    originPostal: "", destinationPostal: postalKey(zip), extras: null,
    text: searchText([r.carrier_tracking_number, r.legacy_trk, r.reference, r.recipient_name, r.recipient_zip, r.recipient_city, r.recipient_phone]),
  }
}

/** Foreign countries present in the list, by Portuguese name. */
export function foreignCountries(entries: HistoryEntry[]) {
  return [...new Set(entries.flatMap(({ destinations: [area, country] }) => area === "abroad" && country ? [country] : []))]
    .map(code => ({ code, name: countryNamePt(code) })).sort(compareCountryNames)
}

export const historyFiltersError = (f: HistoryFilters) => shipmentFiltersError({ ...EMPTY_SHIPMENT_FILTERS, dateFrom: f.dateFrom, dateTo: f.dateTo })

export function matchesHistoryFilters(entry: HistoryEntry, f: HistoryFilters): boolean {
  if (historyFiltersError(f)) return false
  if (f.status && entry.status !== f.status) return false
  if (f.service && entry.service !== f.service) return false
  if (f.destination && !entry.destinations.includes(f.destination)) return false
  // The start of the code is enough: "48" finds every 48xx.
  if (!entry.originPostal.startsWith(postalKey(f.originPostal)) || !entry.destinationPostal.startsWith(postalKey(f.destinationPostal))) return false
  // A combination: the shipment must have every chosen extra.
  if (!f.extras.every(key => entry.extras?.includes(key))) return false
  if ((f.dateFrom || f.dateTo) && (!entry.date || (f.dateFrom && entry.date < f.dateFrom) || (f.dateTo && entry.date > f.dateTo))) return false
  return entry.text.includes(normalizeFilterText(f.search))
}

/** The list has no town column: addresses are saved as "street, town", so a last part with digits is not a town. */
function splitAddress(s: ShipmentRecord) {
  const address = (s.recipient_address || "").trim(), comma = address.lastIndexOf(",")
  const last = address.slice(comma + 1).trim()
  return comma > 0 && last && !/\d/.test(last) ? { street: address.slice(0, comma).trim(), town: last } : { street: address, town: s.recipient_city || "" }
}
export const recipientStreet = (s: ShipmentRecord) => splitAddress(s).street
/** "4800-123 Guimarães" */
export const recipientPlace = (s: ShipmentRecord) => [recipientPostal(s), splitAddress(s).town].filter(Boolean).join(" ")
