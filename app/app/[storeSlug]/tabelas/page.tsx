import { ChevronDown, Table2 } from 'lucide-react'
import { requirePortalStore } from '@/lib/client-portal/access'
import { getClientPriceTablesAction } from '@/app/actions/servicos-linke'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Tabelas de Preços | Linke' }

const money = (v: number) => v.toLocaleString('pt-PT', { style: 'currency', currency: 'EUR' })
const pct = (v: number) => `${v.toLocaleString('pt-PT', { maximumFractionDigits: 2 })}%`

export default async function TabelasPage({ params }: { params: Promise<{ storeSlug: string }> }) {
  const { client } = await requirePortalStore((await params).storeSlug)
  const tables = await getClientPriceTablesAction(client.id).catch(() => null)

  return <div className="mx-auto max-w-4xl space-y-4 p-4 sm:p-8">
    <div className="flex items-center gap-2.5">
      <Table2 aria-hidden="true" className="h-5 w-5 text-[var(--accent)]" />
      <div>
        <h1 className="text-xl font-bold text-[var(--text-primary)]">Tabelas de Preços</h1>
        <p className="mt-1 text-xs text-[var(--text-secondary)]">Os seus preços por serviço, destino e peso. Valores sem IVA; acresce a taxa de combustível indicada em cada serviço e, quando pedidos, os serviços adicionais.</p>
      </div>
    </div>
    {!tables ? <p role="alert" className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-bg)] p-4 text-sm text-[var(--text-secondary)]">Não foi possível carregar as suas tabelas. Atualize a página.</p>
    : !tables.length ? <p className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-bg)] p-8 text-center text-sm text-[var(--text-secondary)]">Ainda não tem serviços autorizados. Contacte o apoio Linke.</p>
    : tables.map((t, i) => <details key={t.id} open={i === 0} className="group rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-bg)]">
      <summary className="flex cursor-pointer list-none items-center gap-3 p-4 [&::-webkit-details-marker]:hidden">
        <ChevronDown aria-hidden="true" className="h-4 w-4 shrink-0 -rotate-90 text-[var(--text-secondary)] transition-transform group-open:rotate-0" />
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-semibold text-[var(--text-primary)]">{t.sheet ? t.sheet.serviceName : t.name}</span>
          {t.sheet && <span className="block text-[11px] text-[var(--text-secondary)]">{t.sheet.zones.length === 1 ? '1 destino' : `${t.sheet.zones.length} destinos`}</span>}
        </span>
        <span className="shrink-0 rounded-full bg-[var(--surface-muted)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-secondary)]">Combustível {pct(t.fuelPct)}</span>
      </summary>
      {!t.sheet ? <p className="border-t border-[var(--border-subtle)] p-4 text-xs text-[var(--text-secondary)]">{t.error}</p> :
      <div className="grid grid-cols-[repeat(auto-fit,minmax(260px,1fr))] gap-4 border-t border-[var(--border-subtle)] p-4">
        {t.sheet.zones.map(zone => <div key={zone.name} className="overflow-x-auto rounded-md border border-[var(--border-subtle)]">
          <table className="w-full text-left text-xs">
            <caption className="bg-[var(--surface-muted)] p-2.5 text-left font-semibold text-[var(--text-primary)]">{zone.name}</caption>
            <thead className="text-[var(--text-secondary)]"><tr><th className="p-2.5">Peso</th><th className="p-2.5 text-right">Preço</th></tr></thead>
            <tbody className="divide-y divide-[var(--border-subtle)]">
              {zone.rows.map(row => <tr key={row.weight + row.detail} className="even:bg-[var(--surface-muted)]/40">
                <td className="p-2.5">{row.weight}{row.detail && <span className="block text-[11px] text-[var(--text-secondary)]">{row.detail}</span>}</td>
                <td className="p-2.5 text-right font-semibold tabular-nums text-[var(--text-primary)]">{money(row.price)}{row.perKg && <span className="text-[var(--text-secondary)]"> /kg</span>}</td>
              </tr>)}
            </tbody>
          </table>
        </div>)}
      </div>}
    </details>)}
  </div>
}
