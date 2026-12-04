import { Printer } from "lucide-react"
import type { LabelPrint } from "@/lib/services/shipments/label-prints"

const OPEN = ["pendente", "rascunho"]

/** Coloured printer: label already printed or downloaded. Grey: not yet (only while the label is still in use). */
export function LabelPrintIcon({ shipment, staffView = false }: { shipment?: { status?: string | null; label_print?: LabelPrint | null } | null; staffView?: boolean }) {
  const print = shipment?.label_print
  if (!print && !OPEN.includes(shipment?.status || "")) return null
  const when = print ? new Date(print.at).toLocaleString("pt-PT", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : ""
  const label = print ? `Etiqueta impressa a ${when}${staffView && print.byClient ? " pelo cliente" : ""}` : "Etiqueta ainda não impressa"
  return (
    <span role="img" aria-label={label} title={label}
      className={`inline-flex size-5 shrink-0 items-center justify-center rounded-md border ${print
        ? "border-[rgba(18,138,71,0.25)] bg-[var(--accent-soft)] text-[var(--accent)]"
        : "border-[var(--border-subtle)] bg-[var(--surface-muted)] text-[var(--text-tertiary)] opacity-70"}`}>
      <Printer aria-hidden className="size-3" strokeWidth={2} />
    </span>
  )
}
