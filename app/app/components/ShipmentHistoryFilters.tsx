"use client"

import * as React from "react"
import { ChevronDown, Search, X } from "lucide-react"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { EMPTY_HISTORY_FILTERS, HISTORY_STATUSES, hasHistoryFilters, historyFiltersError, type HistoryFilters } from "@/lib/client-portal/shipment-history-filters"

const control = "w-full min-w-0 px-3 py-2 bg-[var(--surface-muted)] border border-[var(--border-strong)] rounded-xl text-xs font-semibold text-[var(--text-secondary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent)]"

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <label className="min-w-0 space-y-1"><span className="block text-xs font-semibold text-[var(--text-tertiary)]">{label}</span>{children}</label>
}

type Option = { value: string; label: string }

function ExtrasFilter({ selected, options, onChange }: { selected: string[]; options: Option[]; onChange: (selected: string[]) => void }) {
  const toggle = (value: string) => onChange(selected.includes(value) ? selected.filter(v => v !== value) : [...selected, value])
  const summary = !selected.length ? "Todos" : selected.length === 1 ? options.find(o => o.value === selected[0])?.label : `${selected.length} selecionados`
  return (
    <div className="min-w-0 space-y-1">
      <span className="block text-xs font-semibold text-[var(--text-tertiary)]">Serviços extra</span>
      <Popover>
        <PopoverTrigger aria-label={`Serviços extra: ${summary}`} className={`${control} flex items-center justify-between gap-2 text-left`}>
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
    </div>
  )
}

export function ShipmentHistoryFilters({ filters, onChange, services, extras, countries, count }: {
  filters: HistoryFilters; onChange: (filters: HistoryFilters) => void; services: string[]; extras: Option[]; countries: { code: string; name: string }[]; count: number
}) {
  const set = (patch: Partial<HistoryFilters>) => onChange({ ...filters, ...patch })
  const active = hasHistoryFilters(filters)
  const error = historyFiltersError(filters)
  return (
    <section aria-label="Filtros de envios" className="bg-[var(--surface-bg)] rounded-2xl p-4 border border-[var(--border-strong)] shadow-2xs space-y-3">
      <div className="relative">
        <Search aria-hidden className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-tertiary)]" />
        <input type="text" aria-label="Pesquisar envios" placeholder="Pesquisar por guia, destinatário, morada, referência ou observações..."
          value={filters.search} onChange={e => set({ search: e.target.value })}
          className="w-full pl-9 pr-3 py-2 bg-[var(--surface-muted)] border border-[var(--border-strong)] rounded-xl text-xs text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent)]" />
      </div>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Field label="Estado"><select value={filters.status} onChange={e => set({ status: e.target.value })} className={control}>
          <option value="">Todos</option>{HISTORY_STATUSES.map(s => <option key={s.value} value={s.value}>{s.label}</option>)}
        </select></Field>
        <Field label="De"><input type="date" value={filters.dateFrom} max={filters.dateTo || undefined} onChange={e => set({ dateFrom: e.target.value })} className={control} /></Field>
        <Field label="Até"><input type="date" value={filters.dateTo} min={filters.dateFrom || undefined} onChange={e => set({ dateTo: e.target.value })} className={control} /></Field>
        <ExtrasFilter selected={filters.extras} options={extras} onChange={selected => set({ extras: selected })} />
        <Field label="Serviço"><select value={filters.service} onChange={e => set({ service: e.target.value })} className={control}>
          <option value="">Todos</option>{services.map(name => <option key={name} value={name}>{name}</option>)}
        </select></Field>
        <Field label="País Destino"><select value={filters.destination} onChange={e => set({ destination: e.target.value })} className={control}>
          <option value="">Todos</option>
          <option value="PT">Portugal (todo)</option><option value="mainland">Portugal Continental</option><option value="islands">Portugal Ilhas</option>
          <option value="abroad">Estrangeiro (todos)</option>{countries.map(c => <option key={c.code} value={c.code}>{c.name}</option>)}
        </select></Field>
        <Field label="CP Origem"><input type="text" autoComplete="off" maxLength={12} placeholder="Ex.: 4800-123" value={filters.originPostal} onChange={e => set({ originPostal: e.target.value })} className={control} /></Field>
        <Field label="CP Destino"><input type="text" autoComplete="off" maxLength={12} placeholder="Ex.: 4800-123" value={filters.destinationPostal} onChange={e => set({ destinationPostal: e.target.value })} className={control} /></Field>
      </div>
      {active && <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <p role="status" className={error ? "font-semibold text-[var(--status-critical)]" : "text-[var(--text-tertiary)]"}>{error || `${count} ${count === 1 ? "envio encontrado" : "envios encontrados"}`}</p>
        <button type="button" onClick={() => onChange(EMPTY_HISTORY_FILTERS)} className="inline-flex items-center gap-1 font-bold text-[var(--accent)] hover:text-[var(--accent-hover)]"><X aria-hidden className="w-3.5 h-3.5" />Limpar filtros</button>
      </div>}
    </section>
  )
}
