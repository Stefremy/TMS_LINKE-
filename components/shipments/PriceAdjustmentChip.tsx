import type { PriceAdjustmentTotal } from "@/lib/services/shipments/price-adjustment-totals"

/** Net price change after creation; a neutral 0,00 € when the price never moved.
 * clientView: a lower price is good news for the client, so it shows green (Ops sees revenue: up is green). */
export function PriceAdjustmentChip({ adjustment, price, hideWhenNone = false, clientView = false, className = "" }: { adjustment?: PriceAdjustmentTotal | null; price?: number | string | null; hideWhenNone?: boolean; clientView?: boolean; className?: string }) {
  if ((!adjustment || !adjustment.difference) && hideWhenNone) return null
  if (!adjustment || !adjustment.difference) return (
    <span title="Sem ajustes de preço" aria-label="Sem ajustes de preço"
      className={`${className} px-1 py-0.5 rounded text-[10px] font-bold border leading-none tracking-wide tabular-nums text-[var(--text-secondary)] bg-[var(--surface-muted)] border-[var(--border-subtle)]`}>
      0,00 €
    </span>
  )
  const up = adjustment.difference > 0
  const amount = `${up ? "+" : "−"}${Math.abs(adjustment.difference).toLocaleString("pt-PT", { style: "currency", currency: "EUR" })}`
  const kinds = [adjustment.weight && "peso CTT", adjustment.manual && "ajuste manual"].filter(Boolean).join(" + ")
  const now = Number(price), money = (v: number) => v.toLocaleString("pt-PT", { style: "currency", currency: "EUR" })
  // With the current price, the tooltip shows both: the original and the adjusted one.
  const both = Number.isFinite(now) && now > 0 ? `Original ${money(Math.round((now - adjustment.difference) * 100) / 100)} → ajustado ${money(now)} · ` : ""
  const label = `${both}Preço ajustado ${amount} (${kinds}${adjustment.count > 1 ? ` · ${adjustment.count} ajustes` : ""})`
  return (
    <span title={label} aria-label={label}
      className={`${className} px-1 py-0.5 rounded text-[10px] font-bold border leading-none tracking-wide tabular-nums ${up !== clientView
        ? "text-[var(--status-success)] bg-[var(--status-success-soft)] border-[rgba(18,138,71,0.2)]"
        : "text-[var(--status-critical)] bg-[var(--status-critical-soft)] border-[rgba(239,68,68,0.2)]"}`}>
      {amount}
    </span>
  )
}
