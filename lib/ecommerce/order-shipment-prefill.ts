/**
 * Imported web-store order → "Novo Envio" prefill. Shared by Integrações and Encomendas Web,
 * and read back by the client's new-shipment page, so both ends agree on every field.
 */

export type ImportedOrderForShipment = {
  order_number: string
  customer_name: string
  customer_company?: string
  customer_email?: string
  customer_phone?: string
  shipping_address: string
  shipping_city: string
  shipping_postal: string
  shipping_country?: string
  customer_note?: string
  total_weight_kg?: number
  is_cod?: boolean
  cod_amount?: number
  line_items?: { name: string; quantity: number }[]
  carrier_note?: string
}

export type ShipmentPrefill = {
  recipientName: string
  recipientAddress: string
  recipientPostal: string
  recipientCity: string
  recipientCountry: string
  recipientPhone: string
  recipientEmail: string
  codValue: number
  selectedSpecialServices: string[]
  observations: string
  reference?: string
  weightKg?: number
}

const OBSERVATIONS_MAX = 500
const NAME_MAX = 200

/** Portuguese customers often type "3800189" or "3800 189"; carriers expect "3800-189". */
export const normalizeOrderPostal = (postal: string | undefined, country = "PT") =>
  country.toUpperCase() === "PT" ? (postal || "").trim().replace(/^(\d{4})\s*-?\s*(\d{3})$/, "$1-$2") : (postal || "").trim()

export const orderReference = (orderNumber: string) => orderNumber.trim().replace(/^#/, "")

/** Recipient line: company and person together, as carriers print a single name. */
export function recipientDisplayName(name: string, company?: string) {
  const person = name.trim(), firm = (company || "").trim()
  const value = !firm || fold(person).includes(fold(firm)) ? person || firm : person && person !== "Cliente" ? `${firm} (${person})` : firm
  return value.slice(0, NAME_MAX)
}

/** "2xCasacodesportivo-Preto,M;Calça" — compact, since labels print ~40 characters: no spaces at all and no "1x". */
export function orderItemsSummary(items: { name: string; quantity: number }[] = []) {
  return items.map(item => {
    const name = item.name.replace(/\s+/g, "")
    return (item.quantity || 1) > 1 ? `${item.quantity}x${name}` : name
  }).join(";")
}

/**
 * Label notes: the articles (or the store's short code) first, since labels print only ~40 characters,
 * then the customer's note. The order number lives in the reference ("#7838"), not here.
 */
export function orderObservations(items?: string, note?: string) {
  const parts = [items, note].map(part => (part || "").replace(/\s+/g, " ").trim()).filter(Boolean)
  return parts.join(" · ").slice(0, OBSERVATIONS_MAX)
}

/** "#7838": the "#" marks a reference that links the shipment back to a store order. */
export const storeOrderReference = (orderNumber: string) => `#${orderReference(orderNumber)}`.slice(0, 100)

/**
 * Which store order an emitted shipment completes. Imported orders carry "#<n>" in the reference; older
 * shipments and typed notes used "#<n>" / "Encomenda <n>" in the observations. A plain reference (no "#")
 * never links, so a manual reference can't complete someone's store order by coincidence.
 */
export function linkedStoreOrder(values: { reference?: string; observations?: string }) {
  return values.reference?.trim().match(/^#\s*([\w-]+)$/)?.[1] || values.observations?.match(/(?:encomenda\s*#?|#)([\w-]+)/i)?.[1]
}

export function orderToShipmentParams(order: ImportedOrderForShipment): URLSearchParams {
  const params = new URLSearchParams()
  const set = (key: string, value: unknown) => {
    const text = value === undefined || value === null ? "" : String(value).trim()
    if (text) params.set(key, text)
  }
  set("dest_name", order.customer_name)
  set("dest_company", order.customer_company)
  set("dest_address", order.shipping_address)
  set("dest_postal", normalizeOrderPostal(order.shipping_postal, order.shipping_country || "PT"))
  set("dest_city", order.shipping_city)
  set("dest_country", (order.shipping_country || "PT").toUpperCase())
  set("dest_phone", order.customer_phone)
  set("dest_email", order.customer_email)
  set("dest_ref", orderReference(order.order_number))
  if (order.is_cod && Number(order.cod_amount) > 0) set("dest_cod", Number(order.cod_amount).toFixed(2))
  if (Number(order.total_weight_kg) > 0) set("dest_weight", Number(order.total_weight_kg))
  set("dest_note", order.customer_note)
  // The store's own short label code beats the long article names (labels print ~40 characters).
  set("dest_items", order.carrier_note?.trim() || orderItemsSummary(order.line_items))
  return params
}

/** Reads the query string of the new-shipment page; supports the older short parameter names too. */
export function shipmentPrefillFromParams(params: Pick<URLSearchParams, "get">): ShipmentPrefill | undefined {
  const get = (...keys: string[]) => keys.map(key => params.get(key)).find(value => value && value.trim())?.trim() || ""
  const name = get("dest_name", "name"), address = get("dest_address", "address"), phone = get("dest_phone", "phone"), ref = get("dest_ref", "ref")
  if (!name && !address && !phone && !ref) return undefined
  const cod = Number.parseFloat(get("dest_cod", "cod"))
  const weight = Number.parseFloat(get("dest_weight", "weight"))
  const note = get("dest_note", "note")
  return {
    recipientName: recipientDisplayName(name, get("dest_company", "company")),
    recipientAddress: address,
    recipientPostal: get("dest_postal", "postal"),
    recipientCity: get("dest_city", "city"),
    recipientCountry: (get("dest_country", "country") || "PT").toUpperCase(),
    recipientPhone: phone,
    recipientEmail: get("dest_email", "email"),
    codValue: Number.isFinite(cod) && cod > 0 ? cod : 0,
    selectedSpecialServices: Number.isFinite(cod) && cod > 0 ? ["cod"] : [],
    observations: ref ? orderObservations(get("dest_items"), note) : (get("obs") || note).slice(0, OBSERVATIONS_MAX),
    ...(ref ? { reference: storeOrderReference(ref) } : {}),
    ...(Number.isFinite(weight) && weight > 0 ? { weightKg: Math.min(weight, 2000) } : {}),
  }
}

/** Reads the international air quotation link (Linko's card): destination, weight, volumes and box size. PT/ES are not international. */
export function quotationPrefillFromParams(params: Pick<URLSearchParams, "get">) {
  const get = (key: string) => params.get(key)?.trim() || ""
  const num = (key: string, max: number) => { const n = Number.parseFloat(get(key)); return Number.isFinite(n) && n > 0 ? Math.min(n, max) : undefined }
  const country = get("dest_country").toUpperCase(), volumes = num("dest_volumes", 1000)
  const values = {
    ...(/^[A-Z]{2}$/.test(country) && country !== "PT" && country !== "ES" ? { recipientCountry: country } : {}),
    ...(get("dest_postal") ? { recipientPostal: get("dest_postal").slice(0, 20) } : {}), ...(get("dest_city") ? { recipientCity: get("dest_city").slice(0, 100) } : {}),
    ...(num("dest_weight", 2000) ? { weightKg: num("dest_weight", 2000) } : {}), ...(volumes ? { volumesCount: Math.floor(volumes) || 1 } : {}),
    ...(num("dest_length", 500) ? { lengthCm: num("dest_length", 500) } : {}), ...(num("dest_width", 300) ? { widthCm: num("dest_width", 300) } : {}),
    ...(num("dest_height", 300) ? { heightCm: num("dest_height", 300) } : {}),
  }
  return Object.keys(values).length ? values : undefined
}

function fold(value: string) {
  return value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()
}
