"use client"

import * as React from "react"
import { CalendarDays, ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from "lucide-react"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { monthCells, pickRangeDay, shiftMonth, type DateRange } from "@/lib/date-range"
import { lisbonCalendarDate } from "@/lib/services/shipments/shipment-list-filters"

const WEEKDAYS = ["Seg", "Ter", "Qua", "Qui", "Sex", "Sáb", "Dom"]
const short = (day: string) => day.split("-").reverse().join("/")
const named = (day: string, options: Intl.DateTimeFormatOptions) => new Date(`${day}T12:00:00Z`).toLocaleDateString("pt-PT", { timeZone: "UTC", ...options })

/** One box for a period: pick the start, then the end, in the same calendar. */
export function DateRangeField({ label, value, onChange, className = "" }: { label: string; value: DateRange; onChange: (value: DateRange) => void; className?: string }) {
  const [open, setOpen] = React.useState(false)
  const [month, setMonth] = React.useState("")
  const today = open ? lisbonCalendarDate(new Date().toISOString()) : ""
  const { from, to } = value
  const summary = from && to ? (from === to ? short(from) : `${short(from)} até ${short(to)}`) : from ? `Desde ${short(from)}` : to ? `Até ${short(to)}` : "Todas"

  const toggle = (next: boolean) => {
    if (next) setMonth((from || to || lisbonCalendarDate(new Date().toISOString())).slice(0, 7))
    setOpen(next)
  }
  const pick = (day: string) => {
    const next = pickRangeDay(value, day)
    onChange(next)
    if (next.to) setOpen(false)
  }
  const move = (by: number, name: string, Icon: typeof ChevronLeft) => (
    <button type="button" aria-label={name} onClick={() => setMonth(current => shiftMonth(current, by))}
      className="inline-flex size-8 items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-[var(--surface-muted)]"><Icon aria-hidden className="size-4" /></button>
  )

  return (
    <Popover open={open} onOpenChange={toggle}>
      <PopoverTrigger aria-label={`${label}: ${summary}`} className={`${className} flex items-center justify-between gap-2 text-left`}>
        <span className="truncate">{summary}</span><CalendarDays aria-hidden className="size-3.5 shrink-0" />
      </PopoverTrigger>
      <PopoverContent align="start" collisionPadding={12} aria-label={label}>
        {month && <>
          <div className="flex items-center justify-between">
            <div className="flex">{move(-12, "Ano anterior", ChevronsLeft)}{move(-1, "Mês anterior", ChevronLeft)}</div>
            <span aria-live="polite" className="text-xs font-bold capitalize">{named(`${month}-01`, { month: "long" })} {month.slice(0, 4)}</span>
            <div className="flex">{move(1, "Mês seguinte", ChevronRight)}{move(12, "Ano seguinte", ChevronsRight)}</div>
          </div>
          <p role="status" className="py-1.5 text-center text-xs text-[var(--text-tertiary)]">{from && !to ? "Escolha a data de fim" : "Escolha a data de início"}</p>
          <div className="grid grid-cols-7 gap-y-0.5 text-center text-xs">
            {WEEKDAYS.map(day => <span key={day} aria-hidden className="py-1 text-[10px] font-semibold text-[var(--text-tertiary)]">{day}</span>)}
            {monthCells(month).map((day, index) => {
              if (!day) return <span key={`blank-${index}`} />
              const edge = day === from || day === to, inside = Boolean(from && to && day > from && day < to)
              return <button key={day} type="button" onClick={() => pick(day)} aria-pressed={edge || inside} aria-current={day === today ? "date" : undefined}
                aria-label={named(day, { day: "numeric", month: "long", year: "numeric" })}
                className={`h-9 font-semibold tabular-nums ${edge ? "rounded-lg bg-[var(--accent)] text-white" : inside ? "bg-[var(--accent-soft)] text-[var(--accent)]" : `rounded-lg hover:bg-[var(--surface-muted)] ${day === today ? "text-[var(--accent)] underline underline-offset-4" : ""}`}`}>
                {Number(day.slice(8))}
              </button>
            })}
          </div>
          {(from || to) && <button type="button" onClick={() => { onChange({ from: "", to: "" }); setOpen(false) }} className="mt-2 w-full rounded-lg py-2 text-xs font-bold text-[var(--accent)] hover:bg-[var(--surface-muted)]">Limpar datas</button>}
        </>}
      </PopoverContent>
    </Popover>
  )
}
