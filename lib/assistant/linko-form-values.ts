import type { Cliente } from "@/app/ops/entidades/clientes/types"
import { shipmentDefaults, type ShipmentFormValues } from "@/components/shipments/form/schema"
import type { LinkoDraft } from "./tools"

const COD_CODES = ["cod", "correos_cod"]

/** Linko's draft as new-shipment form values: the card prices and emits exactly these, so they must pass the same rules. */
export function linkoFormValues(client: Partial<Cliente>, draft: LinkoDraft, serviceId: string, island: ShipmentFormValues["islandTransportMode"]): ShipmentFormValues {
  return shipmentDefaults(client, {
    ...draft, recipientName: draft.recipientName || "Simulação", serviceId, islandTransportMode: island,
    selectedSpecialServices: draft.codValue > 0 ? COD_CODES : [],
  })
}
