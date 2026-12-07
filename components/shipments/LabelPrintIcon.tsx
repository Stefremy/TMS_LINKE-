import { Printer } from "lucide-react"
import type { LabelPrint } from "@/lib/services/shipments/label-prints"

/** Coloured printer: the label was printed or downloaded in the client area. Grey: never, whatever the status. Ops prints never count; Ops sees whether it was the client or staff. */
export function LabelPrintIcon({ shipment, staffView = false }: { shipment?: { label_print?: LabelPrint | null } | null; staffView?: boolean }) {
  const print = shipment?.label_print
  const when = print ? new Date(print.at).toLocaleString("pt-PT", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : ""
  const label = print ? `Etiqueta impressa${!staffView ? "" : print.byClient ? " pelo cliente" : " pela equipa na área do cliente"} a ${when}` : staffView ? "Etiqueta ainda não impressa nem descarregada na área do cliente" : "Etiqueta ainda não impressa nem descarregada"
  return (
    <span role="img" aria-label={label} title={label}
      className={`inline-flex size-5 shrink-0 items-center justify-center rounded-md border ${print
        ? "border-[rgba(18,138,71,0.25)] bg-[var(--accent-soft)] text-[var(--accent)]"
        : "border-[var(--border-subtle)] bg-[var(--surface-muted)] text-[var(--text-tertiary)] opacity-70"}`}>
      <Printer aria-hidden className="size-3" strokeWidth={2} />
    </span>
  )
}

/** Marks a row as printed right after a print/download, without waiting for a reload. The first print is kept. */
export function withLabelPrint<T extends { label_print?: LabelPrint | null }>(shipment: T, byClient: boolean): T {
  return shipment.label_print ? shipment : { ...shipment, label_print: { at: new Date().toISOString(), byClient, count: 1 } }
}
