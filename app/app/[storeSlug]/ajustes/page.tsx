import Link from 'next/link'
import { Scale } from 'lucide-react'
import { requirePortalStore } from '@/lib/client-portal/access'
import { getClientAdjustmentsAction } from '@/app/actions/client-adjustments'
import { lisbonDate } from '@/lib/billing/recurring-periods'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Histórico de Ajustes | Linke' }

const money = (v: number) => v.toLocaleString('pt-PT', { style: 'currency', currency: 'EUR' })
const kg = (v: number | null) => (v === null ? '—' : `${v.toLocaleString('pt-PT')} kg`)
const day = (iso: string) => lisbonDate(iso).split('-').reverse().join('/')

export default async function AjustesPage({ params, searchParams }: {
  params: Promise<{ storeSlug: string }>
  searchParams: Promise<{ tipo?: string }>
}) {
  const { client, basePath } = await requirePortalStore((await params).storeSlug)
  const kind = (await searchParams).tipo === 'preco' ? 'price' : 'weight'
  const all = await getClientAdjustmentsAction(client.id).catch(() => null)
  const rows = all?.filter(r => r.kind === kind) ?? null
  const tabs = [
    { kind: 'weight', href: `${basePath}/ajustes`, label: 'Ajustes de peso (CTT)' },
    { kind: 'price', href: `${basePath}/ajustes?tipo=preco`, label: 'Ajustes de preço do frete' },
  ] as const

  return <div className="space-y-4 p-4 sm:p-8">
    <div className="flex items-center gap-2.5">
      <Scale aria-hidden="true" className="h-5 w-5 text-[var(--accent)]" />
      <div>
        <h1 className="text-xl font-bold text-[var(--text-primary)]">Histórico de Ajustes</h1>
        <p className="mt-1 text-xs text-[var(--text-secondary)]">Correções de preço do frete e ajustes de escalão por peso medido pela CTT. Valores sem IVA.</p>
      </div>
    </div>
    <nav aria-label="Tipo de ajuste" className="flex gap-2 border-b border-[var(--border-subtle)]">
      {tabs.map(t => <Link key={t.kind} href={t.href} aria-current={kind === t.kind ? 'page' : undefined}
        className={`px-3 py-2 text-xs font-semibold ${kind === t.kind ? 'border-b-2 border-[var(--accent)] text-[var(--accent)]' : 'text-[var(--text-secondary)]'}`}>
        {t.label} <span className="tabular-nums opacity-70">({all?.filter(r => r.kind === t.kind).length ?? 0})</span>
      </Link>)}
    </nav>
    {!rows ? <p role="alert" className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-bg)] p-4 text-sm text-[var(--text-secondary)]">Não foi possível carregar os ajustes. Atualize a página.</p> :
    <div className="overflow-x-auto rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-bg)]">
      <table className="w-full text-left text-xs">
        <thead className="bg-[var(--surface-muted)] text-[var(--text-secondary)]"><tr>
          <th className="p-3">Data</th><th className="p-3">Guia</th>{kind === 'weight' && <th className="p-3">Peso de cobrança</th>}
          <th className="p-3 text-right">Preço anterior</th><th className="p-3 text-right">Novo preço</th><th className="p-3 text-right">Diferença</th>
        </tr></thead>
        <tbody className="divide-y divide-[var(--border-subtle)]">
          {rows.map(r => <tr key={r.id}>
            <td className="p-3 whitespace-nowrap">{day(r.at)}</td>
            <td className="p-3"><Link href={`${basePath}/tracking?search=${encodeURIComponent(r.tracking)}`} className="font-mono font-semibold text-[var(--accent)]">{r.tracking}</Link></td>
            {kind === 'weight' && <td className="p-3 whitespace-nowrap">{kg(r.previousWeightKg)} → {kg(r.weightKg)}</td>}
            <td className="p-3 text-right tabular-nums">{money(r.previousPrice)}</td>
            <td className="p-3 text-right tabular-nums">{money(r.price)}</td>
            <td className={`p-3 text-right font-semibold tabular-nums ${r.difference > 0 ? 'text-[#936A32]' : 'text-[var(--accent)]'}`}>{r.difference > 0 ? '+' : ''}{money(r.difference)}</td>
          </tr>)}
          {!rows.length && <tr><td colSpan={kind === 'weight' ? 6 : 5} className="p-8 text-center text-[var(--text-secondary)]">{kind === 'weight' ? 'Ainda não há ajustes de peso nos seus envios.' : 'Ainda não há ajustes de preço nos seus envios.'}</td></tr>}
        </tbody>
      </table>
    </div>}
  </div>
}
