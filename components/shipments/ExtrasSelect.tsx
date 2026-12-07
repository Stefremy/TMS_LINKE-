"use client"

import { ChevronDown } from "lucide-react"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"

export type ExtraOption = { value: string; label: string }

/** Multiple choice of extra services, used by the client portal and Ops lists. */
export function ExtrasSelect({ selected, options, onChange, className = "" }: { selected: string[]; options: ExtraOption[]; onChange: (selected: string[]) => void; className?: string }) {
  const toggle = (value: string) => onChange(selected.includes(value) ? selected.filter(v => v !== value) : [...selected, value])
  const summary = !selected.length ? "Todos" : selected.length === 1 ? options.find(o => o.value === selected[0])?.label || selected[0] : `${selected.length} selecionados`
  return (
    <Popover>
      <PopoverTrigger aria-label={`Serviços extra: ${summary}`} className={`${className} flex items-center justify-between gap-2 text-left`}>
        <span className="truncate">{summary}</span><ChevronDown aria-hidden className="w-3.5 h-3.5 shrink-0" />
      </PopoverTrigger>
      <PopoverContent align="start" collisionPadding={12} className="max-h-80 overflow-y-auto">
        <p className="px-2 pb-2 text-xs text-[var(--text-tertiary)]">Mostra os envios que têm todos os escolhidos.</p>
        {options.map(option => (
          <label key={option.value} className="flex min-h-9 cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-xs font-semibold hover:bg-[var(--surface-muted)]">
            <input type="checkbox" checked={selected.includes(option.value)} onChange={() => toggle(option.value)} className="size-4 shrink-0 accent-[var(--accent)]" />
            {option.label}
          </label>
        ))}
      </PopoverContent>
    </Popover>
  )
}
