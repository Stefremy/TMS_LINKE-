import type { PriceAdjustmentTotal } from "@/lib/services/shipments/price-adjustment-totals"

/** Net price change after creation; a neutral 0,00 € when the price never moved. */
export function PriceAdjustmentChip({ adjustment }: { adjustment?: PriceAdjustmentTotal | null }) {
  if (!adjustment || !adjustment.difference) return (
    <span title="Sem ajustes de preço" aria-label="Sem ajustes de preço"
      className="px-1 py-0.5 rounded text-[10px] font-bold border leading-none tracking-wide tabular-nums text-[var(--text-secondary)] bg-[var(--surface-muted)] border-[var(--border-subtle)]">
      0,00 €
    </span>
  )
  const up = adjustment.difference > 0
  const amount = `${up ? "+" : "−"}${Math.abs(adjustment.difference).toLocaleString("pt-PT", { style: "currency", currency: "EUR" })}`
  const kinds = [adjustment.weight && "peso CTT", adjustment.manual && "ajuste manual"].filter(Boolean).join(" + ")
  const label = `Preço ajustado ${amount} (${kinds}${adjustment.count > 1 ? ` · ${adjustment.count} ajustes` : ""})`
  return (
    <span title={label} aria-label={label}
      className={`px-1 py-0.5 rounded text-[10px] font-bold border leading-none tracking-wide tabular-nums ${up
        ? "text-[var(--status-success)] bg-[var(--status-success-soft)] border-[rgba(18,138,71,0.2)]"
        : "text-[var(--status-critical)] bg-[var(--status-critical-soft)] border-[rgba(239,68,68,0.2)]"}`}>
      {amount}
    </span>
  )
}
