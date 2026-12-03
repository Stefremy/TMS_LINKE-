'use client'

import { useEffect, useState, useTransition } from 'react'
import { saftMonthLabel } from '@/lib/billing/saft-reminder'
import { archiveMonthNowAction, getArchivedDocumentsAction, type ArchivedFile } from '@/app/actions/document-archive'

/** Last 12 months, newest first, as YYYY-MM. */
function recentMonths(today: string) {
  let [year, month] = today.split('-').map(Number)
  return Array.from({ length: 12 }, () => {
    const period = `${year}-${String(month).padStart(2, '0')}`
    if (--month === 0) { month = 12; year-- }
    return period
  })
}

/** Monthly copy of the Moloni PDFs kept in the TMS; filled daily, or on demand for one month. */
export function DocumentArchive({ today }: { today: string }) {
  const months = recentMonths(today)
  const [period, setPeriod] = useState(months[1])
  const [opened, setOpened] = useState(false)
  const [files, setFiles] = useState<ArchivedFile[] | null>(null)
  const [message, setMessage] = useState('')
  const [pending, start] = useTransition()
  const load = (month: string) => start(async () => {
    const res = await getArchivedDocumentsAction(month)
    setFiles(res.files)
    setMessage(res.error || '')
  })
  useEffect(() => { if (opened) load(period) }, [opened, period])
  const archiveNow = () => start(async () => {
    const res = await archiveMonthNowAction(period)
    const r = res.result
    setMessage(res.error || (r ? `${r.found} documentos no Moloni · ${r.archived} arquivados agora · ${r.alreadyArchived} já estavam${r.failed ? ` · ${r.failed} falharam` : ''}${r.pending ? ` · ${r.pending} por arquivar (carregue de novo)` : ''}` : ''))
    const list = await getArchivedDocumentsAction(period)
    setFiles(list.files)
  })
  return <details className="border-t border-[var(--border-subtle)] px-3 py-2 text-[11px]" onToggle={e => setOpened((e.target as HTMLDetailsElement).open)}>
    <summary className="cursor-pointer font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)]">Arquivo mensal de documentos (PDF)</summary>
    <div className="mt-2 flex flex-wrap items-center gap-2">
      <label>Mês <select value={period} onChange={e => setPeriod(e.target.value)} className="rounded-md border border-[var(--border-subtle)] bg-[var(--surface-bg)] px-2 py-1">
        {months.map(m => <option key={m} value={m}>{saftMonthLabel(m)}</option>)}
      </select></label>
      <button type="button" onClick={archiveNow} disabled={pending} className="rounded-md border border-[var(--border-strong)] px-2 py-1 font-semibold text-[var(--accent)] hover:bg-[var(--surface-muted)] disabled:opacity-50">{pending ? 'A processar…' : 'Arquivar este mês agora'}</button>
      <span className="text-[var(--text-tertiary)]">Cópia automática diária dos PDFs emitidos no Moloni (Produção). Não substitui o SAF-T.</span>
    </div>
    {message && <p role="status" className="mt-2 text-[var(--text-secondary)]">{message}</p>}
    {files && <div className="mt-2">
      <p className="mb-1 font-semibold">{files.length} documentos em {saftMonthLabel(period)}</p>
      {files.length > 0 && <ul className="max-h-60 divide-y divide-[var(--border-subtle)] overflow-y-auto">{files.map(file => <li key={file.name} className="flex items-center justify-between gap-2 py-1">
        <span className="truncate">{file.name.replace(/\.pdf$/, '').replace(/_/g, ' ')}</span>
        {file.url ? <a href={file.url} className="shrink-0 font-semibold text-[var(--accent)] underline">Descarregar</a> : <span className="shrink-0 text-[var(--text-tertiary)]">Indisponível</span>}
      </li>)}</ul>}
    </div>}
  </details>
}
