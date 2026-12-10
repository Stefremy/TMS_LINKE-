"use client"

import * as React from "react"
import { ChevronDown } from "lucide-react"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { normalizeFilterText } from "@/lib/services/shipments/shipment-list-filters"

export type ExtraOption = { value: string; label: string }

/**
 * Multiple choice of extra services (or any option list), used by the client portal and Ops lists.
 * With `single`, it picks exactly one option and closes, like a searchable <select>.
 */
export function ExtrasSelect({ selected, options, onChange, className = "", label = "Serviços extra", hint = "Mostra os envios que têm todos os escolhidos.", searchable = false, single = false, placeholder = "Todos", disabled = false }: {
  selected: string[]; options: ExtraOption[]; onChange: (selected: string[]) => void; className?: string
  label?: string; hint?: string; searchable?: boolean; single?: boolean; placeholder?: string; disabled?: boolean
}) {
  const [query, setQuery] = React.useState("")
  const [open, setOpen] = React.useState(false)
  const toggle = (value: string) => {
    if (single) { onChange([value]); setOpen(false); setQuery(""); return }
    onChange(selected.includes(value) ? selected.filter(v => v !== value) : [...selected, value])
  }
  const summary = !selected.length ? placeholder : selected.length === 1 ? options.find(o => o.value === selected[0])?.label || selected[0] : `${selected.length} selecionados`
  const needle = normalizeFilterText(query)
  // Chosen options stay on top so they can be unticked while searching.
  const visible = options.filter(o => selected.includes(o.value) || !needle || normalizeFilterText(o.label).includes(needle))
    .sort((a, b) => Number(selected.includes(b.value)) - Number(selected.includes(a.value)))
  return (
    <Popover open={open} onOpenChange={next => { setOpen(next); if (!next) setQuery("") }}>
      <PopoverTrigger disabled={disabled} aria-label={`${label}: ${summary}`} className={`${className} flex items-center justify-between gap-2 text-left`}>
        <span className="truncate">{summary}</span><ChevronDown aria-hidden className="w-3.5 h-3.5 shrink-0" />
      </PopoverTrigger>
      <PopoverContent align="start" collisionPadding={12} className="max-h-80 overflow-y-auto" style={single ? { width: "max(18rem, var(--radix-popover-trigger-width))" } : undefined}>
        {searchable && <input type="search" autoFocus aria-label={`Pesquisar ${label.toLowerCase()}`} placeholder="Escreva para pesquisar…" value={query} onChange={e => setQuery(e.target.value)}
          className="mb-2 w-full rounded-md border border-[var(--border-strong)] px-2 py-1.5 text-xs focus:outline-none focus:border-[var(--accent)]" />}
        {hint && <p className="px-2 pb-2 text-xs text-[var(--text-tertiary)]">{hint}</p>}
        {selected.length > 0 && searchable && !single && <button type="button" onClick={() => onChange([])} className="mb-1 px-2 text-xs font-semibold text-[var(--accent)] hover:underline">Limpar seleção</button>}
        {visible.map(option => single ? (
          <button key={option.value} type="button" role="option" aria-selected={selected.includes(option.value)} onClick={() => toggle(option.value)}
            className={`flex min-h-9 w-full items-center rounded-lg px-2 py-1.5 text-left text-xs font-semibold hover:bg-[var(--surface-muted)] ${selected.includes(option.value) ? "bg-[var(--surface-muted)] text-[var(--accent)]" : ""}`}>
            {option.label}
          </button>
        ) : (
          <label key={option.value} className="flex min-h-9 cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-xs font-semibold hover:bg-[var(--surface-muted)]">
            <input type="checkbox" checked={selected.includes(option.value)} onChange={() => toggle(option.value)} className="size-4 shrink-0 accent-[var(--accent)]" />
            {option.label}
          </label>
        ))}
        {visible.length === 0 && <p className="px-2 py-1.5 text-xs text-[var(--text-tertiary)]">Sem resultados.</p>}
      </PopoverContent>
    </Popover>
  )
}
