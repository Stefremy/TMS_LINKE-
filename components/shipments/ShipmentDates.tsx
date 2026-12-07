const format = (value: string | null | undefined, options: Intl.DateTimeFormatOptions) =>
  value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString("pt-PT", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "Europe/Lisbon", ...options }) : "—"

/** Issue date and time, shown between the Linke and the carrier references. */
export function IssueDate({ value }: { value?: string | null }) {
  return <div className="text-[11px] text-[var(--text-tertiary)]" title="Data de emissão">{format(value, { hour: "2-digit", minute: "2-digit" })}</div>
}

export function DeliveryDate({ value }: { value?: string | null }) {
  return <div className="mt-0.5 whitespace-nowrap text-[11px] text-[var(--text-tertiary)]">Entrega: <span className={value ? "font-semibold text-[var(--text-primary)]" : ""}>{format(value, {})}</span></div>
}
