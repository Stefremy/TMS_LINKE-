import { Package, Truck } from "lucide-react"
import { pickupDateDisplay } from "@/lib/services/shipments/shipment-pickup-dates"

/** Issue date and time, shown between the Linke and the carrier references. */
export function IssueDate({ value }: { value?: string | null }) {
  const at = pickupDateDisplay(value)
  return <div className="text-[11px] text-[var(--text-tertiary)]" title="Data de emissão">{at ? `${at.date}, ${at.time}` : "—"}</div>
}

const line = "mt-0.5 flex items-center gap-1 whitespace-nowrap text-[11px] text-[var(--text-secondary)]"
const icon = "h-3.5 w-3.5 shrink-0 text-[var(--text-tertiary)]"

function DateTime({ value, empty, dateOnly }: { value?: string | null; empty: string; dateOnly?: boolean }) {
  const at = pickupDateDisplay(value)
  if (!at) return <span className="text-[var(--text-tertiary)]">{empty}</span>
  return <span className="font-semibold text-[var(--text-primary)]">{at.date}{!dateOnly && <> <span className="font-mono font-normal text-[var(--text-secondary)]">{at.time}</span></>}</span>
}

export function PickupDate({ value }: { value?: string | null }) {
  return <div className={line} title={value ? "Data de recolha confirmada pelo rastreio" : "Ainda não existe confirmação de recolha no rastreio"}><Package aria-hidden="true" className={icon} />Recolha: <DateTime value={value} empty="Por confirmar" /></div>
}

export function DeliveryDate({ value, dateOnly }: { value?: string | null; dateOnly?: boolean }) {
  return <div className={line}><Truck aria-hidden="true" className={icon} />Entrega: <DateTime value={value} empty="—" dateOnly={dateOnly} /></div>
}
