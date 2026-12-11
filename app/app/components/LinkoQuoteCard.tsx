'use client'

import Link from 'next/link'
import { Plane } from 'lucide-react'
import type { LinkoQuoteDraft } from '@/lib/assistant/tools'
import { useClientScope } from './ClientScope'

const countryName = (code: string) => { try { return new Intl.DisplayNames(['pt-PT'], { type: 'region' }).of(code) || code } catch { return code } }

/** International air shipments have no automatic price: the card opens the quotation request form already filled in. */
export function LinkoQuoteCard({ quote }: { quote: LinkoQuoteDraft }) {
  const { basePath } = useClientScope()
  const p = new URLSearchParams()
  const set = (k: string, v: string | number) => { if (v) p.set(k, String(v)) }
  set('dest_country', quote.country); set('dest_postal', quote.postal); set('dest_city', quote.city); set('dest_weight', quote.weightKg)
  set('dest_volumes', quote.volumes); set('dest_length', quote.lengthCm); set('dest_width', quote.widthCm); set('dest_height', quote.heightCm)
  const size = quote.lengthCm && quote.widthCm && quote.heightCm ? ` · ${quote.lengthCm}×${quote.widthCm}×${quote.heightCm} cm` : ''
  const row = (label: string, value: string) => value ? <div className="flex gap-2"><dt className="w-20 shrink-0 text-[var(--text-tertiary)]">{label}</dt><dd className="min-w-0 break-words text-[var(--text-primary)]">{value}</dd></div> : null
  return (
    <div className="mt-2 max-w-[94%] space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-bg)] p-3 text-xs">
      <p className="text-sm font-semibold text-[var(--text-primary)]">Pedido de cotação internacional</p>
      <dl className="space-y-1">
        {row('Destino', [countryName(quote.country), [quote.postal, quote.city].filter(Boolean).join(' ')].filter(Boolean).join(' · '))}
        {row('Volumes', `${quote.volumes} · ${quote.weightKg} kg${size}`)}
      </dl>
      <p className="text-[var(--text-tertiary)]">A Linke faz uma proposta de preço. Complete o destinatário e o conteúdo e envie o pedido.</p>
      <Link href={`${basePath}/cotacoes?${p}#novo-pedido`}
        className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3 py-1.5 font-medium text-white hover:bg-[var(--accent-hover)]">
        <Plane className="h-3.5 w-3.5" aria-hidden="true" />Abrir pedido preenchido
      </Link>
    </div>
  )
}
