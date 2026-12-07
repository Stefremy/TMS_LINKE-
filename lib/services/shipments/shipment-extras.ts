import { codCents } from "@/lib/services/reembolsos/client-cod"
import { shipmentOptionLabel } from "@/components/shipments/form/presentation"
import { getClientSpecialFees } from "@/lib/pricing/calculate-shipment-quote"
import { DEFAULT_STANDARD_SPECIAL_FEES } from "@/lib/pricing/special-fee-catalogue"
import type { Cliente } from "@/app/ops/entidades/clientes/types"
import { normalizeFilterText } from "./shipment-list-filters"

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

type ShipmentWithExtras = { is_cod?: unknown; cod_enabled?: boolean; cod_value?: unknown; cod_amount?: unknown; special_fees_description?: string | null }

/** Every extra of a shipment, by option key. COD comes from its amount or flag, never from the fee name. */
export function shipmentExtras(s: ShipmentWithExtras, keyOf: (name: string) => string | undefined): string[] {
  const cod = s.is_cod !== false && Boolean(s.is_cod || s.cod_enabled || codCents(s.cod_value ?? s.cod_amount))
  const extras = savedExtraNames(s.special_fees_description).map(keyOf).filter((key): key is string => !!key && key !== COD)
  return cod ? [...extras, COD] : extras
}
