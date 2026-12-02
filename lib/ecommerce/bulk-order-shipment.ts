import type { Cliente } from "@/app/ops/entidades/clientes/types"
import type { ServicoLinke } from "@/app/ops/configuracao/servicos/types"
import { getShipmentQuote } from "@/components/shipments/form/useShipmentQuote"
import { shipmentDefaults, shipmentFormSchema, type ShipmentFormValues } from "@/components/shipments/form/schema"
import { isMainlandPortugalDestination } from "@/lib/services/shipments/parcel-dimensions"
import { normalizeOrderPostal, orderToShipmentParams, shipmentPrefillFromParams, type ImportedOrderForShipment } from "./order-shipment-prefill"

type BulkOrder = ImportedOrderForShipment & { tracking_number?: string }

/** Only mainland Portugal goes in bulk: islands and abroad need real parcel dimensions, which web stores don't provide. */
export function canBulkShip(order: BulkOrder) {
  return !order.tracking_number && isMainlandPortugalDestination(order.shipping_country || "PT", normalizeOrderPostal(order.shipping_postal, order.shipping_country || "PT"))
}

/**
 * One imported order → the exact payload the single "Novo envio" form would submit, or why it can't go in bulk.
 * Cash on delivery is never dropped silently: an order that can't carry it is sent back to the single form.
 */
export function bulkOrderShipment(order: BulkOrder, { client, services, serviceId, weightKg }: {
  client: Cliente; services: ServicoLinke[]; serviceId: string; weightKg: number
}): { values: ShipmentFormValues; price: number } | { error: string } {
  if (!canBulkShip(order)) return { error: "Destino com dimensões obrigatórias (ilhas, Espanha ou estrangeiro): crie esta guia individualmente." }
  const prefill = shipmentPrefillFromParams(orderToShipmentParams(order))
  const values = shipmentDefaults(client, { ...prefill, serviceId, weightKg: prefill?.weightKg || weightKg,
    selectedSpecialServices: prefill?.codValue ? ["cod", "correos_cod"] : [] })
  const quote = getShipmentQuote({ client, services, values, role: "client" })
  if (quote.requiresQuotation) return { error: "Este serviço exige cotação: crie esta guia individualmente." }
  if (quote.isBlocked) return { error: quote.blockedReason || "Não foi possível calcular o preço." }
  const cod = quote.activeSpecialServices.some(code => code === "cod" || code === "correos_cod")
  if (values.codValue > 0 && !cod) return { error: "A cobrança não está disponível neste serviço: crie esta guia individualmente." }
  const payload = { ...values, selectedSpecialServices: quote.activeSpecialServices, codValue: cod ? values.codValue : 0 }
  // Same validation as the server: a missing phone/email or an over-long field is reported before anything is emitted.
  const checked = shipmentFormSchema.safeParse(payload)
  if (!checked.success) return { error: `${checked.error.issues[0]?.message || "Dados incompletos."} Corrija na loja ou crie esta guia individualmente.` }
  return { values: payload, price: quote.quote?.totalPrice ?? 0 }
}
