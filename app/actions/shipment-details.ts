"use server"

import { requireUser } from "@/lib/auth/context"
import { createAdminClient } from "@/lib/supabase/server"

/** What the shipment detail shows beyond the list row: the client's own declaration, never costs or labels. */
export type ShipmentDetails = {
  senderPhone: string | null
  recipientCountry: string | null
  recipientCity: string | null
  isReturn: boolean
  islandTransportMode: string | null
  packageCount: number | null
  weightKg: number | null
  billingWeightKg: number | null
  volumetricWeightKg: number | null
  dimensionsCm: { length: number; width: number; height: number } | null
  parcelWeightsKg: number[]
  codValue: number | null
  specialFees: { name: string; amount: number | null }[]
  specialFeesAmount: number | null
  weightAdjustedAt: string | null
  priceAdjustedAt: string | null
}

const num = (v: unknown) => (typeof v === "number" || (typeof v === "string" && v.trim() !== "")) && Number.isFinite(Number(v)) ? Number(v) : null
/** Stored as JSON `[{ name, amount }]` (older shipments: plain text). "Code (Label)" names show the label. */
function specialFees(v: unknown): ShipmentDetails["specialFees"] {
  if (typeof v !== "string" || !v.trim()) return []
  let items: unknown
  try { items = JSON.parse(v) } catch { return [{ name: v.trim().slice(0, 200), amount: null }] }
  if (!Array.isArray(items)) return []
  return items.flatMap(item => {
    const raw = item && typeof item === "object" && typeof item.name === "string" ? item.name.trim() : ""
    if (!raw) return []
    const name = /^[A-Za-z_]+ \((.+)\)$/.exec(raw)?.[1] ?? raw
    return [{ name: name.slice(0, 200), amount: num(item.amount) }]
  })
}
const str = (v: unknown) => typeof v === "string" && v.trim() ? v.trim().slice(0, 500) : null

export async function getShipmentDetailsAction(shipmentId: string): Promise<ShipmentDetails | null> {
  const ctx = await requireUser()
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(shipmentId || "")) return null
  if (ctx.role !== "client" && ctx.role !== "employee" && ctx.role !== "admin") return null
  const db = createAdminClient()
  let owner = db.from("shipments").select("id, client_id").eq("tenant_id", ctx.tenant_id).eq("id", shipmentId)
  if (ctx.role === "client") owner = owner.eq("client_id", ctx.client_id!)
  const { data: shipment } = await owner.maybeSingle()
  if (!shipment) return null

  const { data, error } = await db.from("audit_log").select("details").eq("tenant_id", ctx.tenant_id).eq("action", "shipment_data")
    .eq("details->>id", shipmentId).order("created_at", { ascending: false }).limit(1).maybeSingle()
  if (error) throw new Error("Não foi possível carregar os detalhes do envio.")
  const d: Record<string, unknown> = data?.details ?? {}
  // A snapshot of another client must never fill this shipment's detail.
  if (str(d.client_id) && d.client_id !== shipment.client_id) return null

  const [length, width, height] = [num(d.length_cm), num(d.width_cm), num(d.height_cm)]
  return {
    senderPhone: str(d.sender_phone),
    recipientCountry: str(d.recipient_country),
    recipientCity: str(d.recipient_city),
    isReturn: d.is_return === true,
    islandTransportMode: str(d.island_transport_mode),
    packageCount: num(d.package_count),
    weightKg: num(d.weight_kg),
    billingWeightKg: num(d.billing_weight_kg),
    volumetricWeightKg: num(d.volumetric_weight_kg),
    dimensionsCm: length && width && height ? { length, width, height } : null,
    parcelWeightsKg: Array.isArray(d.parcel_weights_kg) ? d.parcel_weights_kg.map(num).filter((w): w is number => w !== null && w > 0) : [],
    codValue: d.is_cod === false ? 0 : num(d.cod_value ?? d.cod_amount),
    specialFees: specialFees(d.special_fees_description),
    specialFeesAmount: num(d.special_fees_amount),
    weightAdjustedAt: str(d.weight_adjusted_at),
    priceAdjustedAt: str(d.manual_price_adjusted_at),
  }
}
