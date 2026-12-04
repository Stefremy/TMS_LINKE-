import { Banknote } from "lucide-react"
import { codCents } from "@/lib/services/reembolsos/client-cod"

/** Marks a cash-on-delivery shipment (same rule as the shipment detail); others show nothing. */
export function CodIcon({ shipment }: { shipment: { cod_value?: unknown; cod_amount?: unknown; is_cod?: boolean; cod_enabled?: boolean } }) {
  const cents = codCents(shipment.cod_value ?? shipment.cod_amount)
  if (!shipment.is_cod && !shipment.cod_enabled && !(cents !== null && cents > 0)) return null
  const amount = cents ? (cents / 100).toLocaleString("pt-PT", { style: "currency", currency: "EUR" }) : null
  const label = amount ? `À cobrança · ${amount}` : "À cobrança"
  return (
    <span role="img" aria-label={label} title={label}
      className="inline-flex h-5 shrink-0 items-center gap-1 rounded-md border border-[rgba(18,138,71,0.25)] bg-[var(--accent-soft)] px-1.5 font-sans text-[11px] font-semibold tabular-nums text-[var(--accent)]">
      <Banknote aria-hidden className="size-3" strokeWidth={2} />
      {amount}
    </span>
  )
}
