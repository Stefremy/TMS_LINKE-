import { Undo2, Wine } from "lucide-react"

const HANDLING = [
  { key: "fragil", label: "Frágil", Icon: Wine },
  { key: "back", label: "Devolução ao Remetente (Back)", Icon: Undo2 },
] as const

/** Frágil and Back next to the tracking: extras keys come from shipmentExtras / extra_services. */
export function HandlingIcons({ extras }: { extras?: string[] | null }) {
  const shown = HANDLING.filter(item => extras?.includes(item.key))
  if (!shown.length) return null
  return (
    <>
      {shown.map(({ key, label, Icon }) => (
        <span key={key} role="img" aria-label={label} title={label}
          className="inline-flex size-5 shrink-0 items-center justify-center rounded-md border border-[var(--border-subtle)] bg-[var(--surface-muted)] text-[var(--text-secondary)]">
          <Icon aria-hidden className="size-3" strokeWidth={2} />
        </span>
      ))}
    </>
  )
}
