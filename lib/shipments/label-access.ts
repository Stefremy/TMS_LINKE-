/** A client may print only until the shipment's first status update, so a used label cannot be reused. */
export function clientCanPrintLabel(status: string | null | undefined) {
  return ["pendente", "rascunho"].includes(status || "")
}

export const CLIENT_LABEL_LOCKED_MESSAGE = "Este envio já está em processamento pela transportadora. A etiqueta já não pode ser impressa."

/** Labels are deleted once a shipment is delivered (see 20261127130000_delete_delivered_labels.sql). */
export const DELIVERED_LABEL_MESSAGE = "Envio entregue: a etiqueta é eliminada após a entrega e já não pode ser impressa nem descarregada."
