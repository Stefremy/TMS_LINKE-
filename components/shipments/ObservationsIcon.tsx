"use client"

import * as React from "react"
import * as Tooltip from "@radix-ui/react-tooltip"
import { Info } from "lucide-react"

/** "i" button that shows the shipment's observações on hover, focus or tap; shipments without them show nothing. */
export function ObservationsIcon({ observations }: { observations?: string | null }) {
  const [open, setOpen] = React.useState(false)
  const text = observations?.trim()
  if (!text) return null
  return (
    <Tooltip.Provider delayDuration={150}>
      <Tooltip.Root open={open} onOpenChange={setOpen}>
        <Tooltip.Trigger asChild>
          <button type="button" aria-label="Ver observações"
            onClick={event => { event.stopPropagation(); event.preventDefault(); setOpen(value => !value) }}
            className="inline-flex size-5 shrink-0 cursor-help items-center justify-center rounded-md border border-[var(--border-subtle)] bg-[var(--surface-muted)] text-[var(--text-secondary)]">
            <Info aria-hidden className="size-3" strokeWidth={2} />
          </button>
        </Tooltip.Trigger>
        <Tooltip.Portal>
          <Tooltip.Content sideOffset={6} collisionPadding={12} className="z-[120] max-w-xs rounded-md bg-zinc-900 px-3 py-2.5 text-xs text-white shadow-lg">
            <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-zinc-400">Observações</p>
            <p className="whitespace-pre-line break-words">{text}</p>
            <Tooltip.Arrow className="fill-zinc-900" />
          </Tooltip.Content>
        </Tooltip.Portal>
      </Tooltip.Root>
    </Tooltip.Provider>
  )
}
