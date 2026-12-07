"use client"

import * as React from "react"
import { Search, X } from "lucide-react"
import { DateRangeField } from "@/components/ui/date-range-field"
import { ExtrasSelect, type ExtraOption } from "@/components/shipments/ExtrasSelect"
import { EMPTY_HISTORY_FILTERS, HISTORY_STATUSES, hasHistoryFilters, historyFiltersError, type HistoryFilters } from "@/lib/client-portal/shipment-history-filters"

const control = "w-full min-w-0 px-3 py-2 bg-[var(--surface-muted)] border border-[var(--border-strong)] rounded-xl text-xs font-semibold text-[var(--text-secondary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent)]"

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <label className="min-w-0 space-y-1"><span className="block text-xs font-semibold text-[var(--text-tertiary)]">{label}</span>{children}</label>
}

export function ShipmentHistoryFilters({ filters, onChange, services, extras, countries, count }: {
  filters: HistoryFilters; onChange: (filters: HistoryFilters) => void; services: string[]; extras: ExtraOption[]; countries: { code: string; name: string }[]; count: number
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
      <div className="grid grid-flow-row-dense grid-cols-2 gap-3 md:grid-cols-4">
        <Field label="Estado"><select value={filters.status} onChange={e => set({ status: e.target.value })} className={control}>
          <option value="">Todos</option>{HISTORY_STATUSES.map(s => <option key={s.value} value={s.value}>{s.label}</option>)}
        </select></Field>
        <div className="col-span-2 min-w-0 space-y-1 lg:col-span-1">
          <span className="block text-xs font-semibold text-[var(--text-tertiary)]">Data de emissão</span>
          <DateRangeField label="Data de emissão" value={{ from: filters.dateFrom, to: filters.dateTo }} onChange={({ from, to }) => set({ dateFrom: from, dateTo: to })} className={control} />
        </div>
        <div className="min-w-0 space-y-1">
          <span className="block text-xs font-semibold text-[var(--text-tertiary)]">Serviços extra</span>
          <ExtrasSelect selected={filters.extras} options={extras} onChange={selected => set({ extras: selected })} className={control} />
        </div>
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
        <button type="button" disabled={!active} onClick={() => onChange(EMPTY_HISTORY_FILTERS)}
          className="col-span-2 inline-flex items-center justify-center gap-1.5 self-end rounded-xl border border-[var(--border-strong)] px-3 py-2 text-xs font-bold text-[var(--accent)] transition-colors hover:bg-[var(--accent-soft)] disabled:cursor-not-allowed disabled:text-[var(--text-tertiary)] disabled:opacity-60 disabled:hover:bg-transparent md:col-span-4 lg:col-span-1">
          <X aria-hidden className="w-3.5 h-3.5" />Limpar filtros
        </button>
      </div>
      {active && <p role="status" className={`text-xs ${error ? "font-semibold text-[var(--status-critical)]" : "text-[var(--text-tertiary)]"}`}>{error || `${count} ${count === 1 ? "envio encontrado" : "envios encontrados"}`}</p>}
    </section>
  )
}
