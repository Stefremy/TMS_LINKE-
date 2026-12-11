'use client'
import { BillingTabs } from "../BillingTabs"
import { Fragment, useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import { AlertCircle, Building, HandCoins, Loader2, Package, Search } from 'lucide-react'
import { createIndemnityAction, issueIndemnityCreditNoteAction, settleIndemnityAction } from '@/app/actions/indemnities'
import { INDEMNITY_STATE_LABELS, type Indemnity, type IndemnitySettlement } from '@/lib/billing/indemnities-types'
import { parseAmountQuery } from '@/lib/billing/planning'
import { ExtrasSelect } from '@/components/shipments/ExtrasSelect'

const euro = (cents: number) => new Intl.NumberFormat('pt-PT', { style: 'currency', currency: 'EUR' }).format(cents / 100)
const day = (value: string | null) => value ? new Date(`${value.slice(0, 10)}T12:00:00Z`).toLocaleDateString('pt-PT') : '—'
const today = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Lisbon' })
const label = 'block text-[11px] font-bold text-[var(--text-secondary)] uppercase tracking-wider mb-1'
const input = 'w-full text-xs py-2 px-3 bg-[var(--surface-muted)] border border-[var(--border-subtle)] rounded-md text-[var(--text-primary)] font-medium focus:outline-none focus:ring-1 focus:ring-[var(--border-strong)] focus:bg-[var(--surface-bg)] transition-all disabled:opacity-60'
const card = 'bg-[var(--surface-bg)] rounded-xl p-5 shadow-2xs border border-[var(--border-subtle)]'
const smallButton = 'inline-flex items-center gap-1 px-2.5 py-1 bg-[var(--surface-muted)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--surface-dim)] border border-[var(--border-subtle)] rounded-md font-semibold text-xs transition-colors cursor-pointer disabled:opacity-50'
const STATE_STYLE: Record<Indemnity['state'], string> = {
  pending: 'bg-[var(--status-warning-soft)] text-[var(--status-warning)] border-[rgba(217,119,6,0.25)]',
  paid: 'bg-[var(--status-success-soft)] text-[var(--status-success)] border-[rgba(18,138,71,0.25)]',
  offset: 'bg-sky-50 text-sky-700 border-sky-200',
  cancelled: 'bg-[var(--surface-muted)] text-[var(--text-tertiary)] border-[var(--border-subtle)]',
}

function CardTitle({ icon: Icon, children }: { icon: typeof Building; children: React.ReactNode }) {
  return <div className="flex items-center gap-2 mb-4 pb-2 border-b border-[var(--border-subtle)]"><Icon aria-hidden="true" strokeWidth={1.75} className="w-4 h-4 text-[var(--accent)]" /><h2 className="text-sm font-bold text-[var(--text-primary)]">{children}</h2></div>
}

export function IndemnitiesClient({ indemnities, clients }: { indemnities: Indemnity[]; clients: { id: string; label: string }[] }) {
  const pending = indemnities.filter(i => i.state === 'pending')
  return <div className="space-y-6 max-w-7xl mx-auto pb-12">
    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
      <div className="flex items-center gap-3">
        <div className="w-10 h-10 rounded-lg bg-[var(--accent-soft)] flex items-center justify-center text-[var(--accent)] border border-[rgba(18,138,71,0.15)] shadow-2xs"><HandCoins aria-hidden="true" strokeWidth={1.75} className="w-5 h-5" /></div>
        <div>
          <h1 className="text-xl font-bold text-[var(--text-primary)] tracking-tight">Indemnizações</h1>
          <p className="text-xs text-[var(--text-tertiary)] font-medium mt-0.5">Valores a devolver por envios perdidos ou danificados · Sem IVA · nota de crédito Moloni (rappel) opcional</p>
        </div>
      </div>
      <div className="flex items-center gap-2 px-3.5 py-1.5 bg-[var(--status-warning-soft)] text-[var(--status-warning)] border border-[rgba(217,119,6,0.25)] rounded-md text-xs font-semibold shadow-2xs">
        <span>Por pagar: <span className="font-mono">{euro(pending.reduce((s, i) => s + i.amount_cents, 0))}</span> · {pending.length}</span>
      </div>
    </div>
    <BillingTabs active="indemnizacoes" />
    <NewIndemnity clients={clients} />
    <History indemnities={indemnities} />
  </div>
}

function NewIndemnity({ clients }: { clients: { id: string; label: string }[] }) {
  const router = useRouter()
  const [kind, setKind] = useState<'client' | 'other'>('client'), [otherName, setOtherName] = useState(''), [otherNif, setOtherNif] = useState(''), [contact, setContact] = useState({ address: '', zip_code: '', city: '', country_code: 'PT', email: '' })
  const [clientId, setClientId] = useState(''), [tracking, setTracking] = useState(''), [outsideTms, setOutsideTms] = useState(false), [noShipment, setNoShipment] = useState(false), [value, setValue] = useState('')
  const [incidentDate, setIncidentDate] = useState(today()), [reason, setReason] = useState('')
  const clientOptions = useMemo(() => clients.map(c => ({ value: c.id, label: c.label })), [clients])
  const [pending, setPending] = useState(false), [error, setError] = useState(''), [saved, setSaved] = useState('')
  // One id per form: a repeated click returns the same record instead of creating a second one.
  const [requestId, setRequestId] = useState(() => crypto.randomUUID())
  const cents = parseAmountQuery(value)?.cents ?? 0
  const ready = Boolean((kind === 'client' ? clientId : otherName.trim().length >= 2) && (noShipment || tracking.trim().length >= 3) && cents > 0 && incidentDate && reason.trim().length >= 5)
  async function submit(event: React.FormEvent) {
    event.preventDefault()
    if (!ready || pending) return
    setPending(true); setError(''); setSaved('')
    const result = await createIndemnityAction(requestId, { ...(kind === 'client' ? { clientId } : { otherName, otherNif, otherContact: contact }), tracking: noShipment ? '' : tracking, outsideTms: !noShipment && outsideTms, noShipment, amount: cents / 100, reason, incidentDate })
      .catch(() => ({ success: false as const, error: 'Não foi possível guardar. Atualize a página antes de repetir.' }))
    setPending(false)
    if (!result.success) { setError(result.error); return }
    setSaved(`Indemnização de ${euro(result.data.amount_cents)} registada para ${result.data.client_name}.`)
    setRequestId(crypto.randomUUID()); setTracking(''); setValue(''); setReason(''); setOutsideTms(false); setNoShipment(false); setOtherName(''); setOtherNif(''); setContact({ address: '', zip_code: '', city: '', country_code: 'PT', email: '' })
    router.refresh()
  }
  return <form onSubmit={submit} className="grid grid-cols-1 lg:grid-cols-3 gap-6">
    <div className="lg:col-span-2 space-y-6">
      <div className={card}>
        <CardTitle icon={Building}>Beneficiário</CardTitle>
        <fieldset className="mb-4 flex flex-wrap gap-4 text-xs font-medium text-[var(--text-primary)]"><legend className="sr-only">Tipo de beneficiário</legend>
          {([['client', 'Cliente Linke'], ['other', 'Outra pessoa (sem conta Linke)']] as const).map(([key, text]) => <label key={key} className="inline-flex items-center gap-1.5 cursor-pointer"><input type="radio" name="beneficiary" checked={kind === key} disabled={pending} onChange={() => setKind(key)} className="accent-[var(--accent)]" />{text}</label>)}
        </fieldset>
        {kind === 'client'
          ? <div className="block"><span className={label}>Cliente</span><ExtrasSelect single searchable label="Cliente" hint="" placeholder="-- Selecione o cliente --" disabled={pending} selected={clientId ? [clientId] : []} options={clientOptions} onChange={([id]) => setClientId(id || "")} className={`${input} cursor-pointer`} /></div>
          : <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <label className="block"><span className={label}>Nome do beneficiário *</span><input value={otherName} maxLength={120} disabled={pending} onChange={e => setOtherName(e.target.value)} placeholder="Ex.: destinatário da encomenda" className={input} /></label>
            <label className="block"><span className={label}>NIF (opcional)</span><input value={otherNif} maxLength={20} disabled={pending} onChange={e => setOtherNif(e.target.value)} placeholder="Vazio = consumidor final" className={`${input} font-mono`} /></label>
            <p className="sm:col-span-2 text-[11px] text-[var(--text-tertiary)]">Dados para a ficha de cliente no Moloni, criada ao emitir a nota de crédito se ainda não existir. Opcionais: em branco ficam «Desconhecido» e 0000-000.</p>
            <label className="block sm:col-span-2"><span className={label}>Morada</span><input value={contact.address} maxLength={200} disabled={pending} onChange={e => setContact(c => ({ ...c, address: e.target.value }))} className={input} /></label>
            <label className="block"><span className={label}>Código postal</span><input value={contact.zip_code} maxLength={20} disabled={pending} onChange={e => setContact(c => ({ ...c, zip_code: e.target.value }))} placeholder="0000-000" className={`${input} font-mono`} /></label>
            <label className="block"><span className={label}>Localidade</span><input value={contact.city} maxLength={80} disabled={pending} onChange={e => setContact(c => ({ ...c, city: e.target.value }))} className={input} /></label>
            <label className="block"><span className={label}>País (código)</span><input value={contact.country_code} maxLength={2} disabled={pending} onChange={e => setContact(c => ({ ...c, country_code: e.target.value.toUpperCase() }))} placeholder="PT" className={`${input} font-mono uppercase`} /></label>
            <label className="block"><span className={label}>E-mail</span><input type="email" value={contact.email} maxLength={160} disabled={pending} onChange={e => setContact(c => ({ ...c, email: e.target.value }))} className={input} /></label>
          </div>}
      </div>
      <div className={card}>
        <CardTitle icon={Package}>Envio & Ocorrência</CardTitle>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
          <label className="block"><span className={label}>Tracking do envio{noShipment ? '' : ' *'}</span><input value={noShipment ? '' : tracking} disabled={pending || noShipment} onChange={e => setTracking(e.target.value)} placeholder={noShipment ? 'Sem envio associado' : 'Ex.: DA123456789PT'} className={`${input} font-mono`} /></label>
          <label className="block"><span className={label}>Data da ocorrência *</span><input type="date" value={incidentDate} max={today()} disabled={pending} onChange={e => setIncidentDate(e.target.value)} className={`${input} font-mono`} /></label>
        </div>
        <label className="mt-3 flex items-center gap-2 text-xs text-[var(--text-secondary)] cursor-pointer"><input type="checkbox" checked={noShipment} disabled={pending} onChange={e => setNoShipment(e.target.checked)} className="accent-[var(--accent)]" />Sem envio associado</label>
        <label className="mt-2 flex items-center gap-2 text-xs text-[var(--text-secondary)] cursor-pointer"><input type="checkbox" checked={outsideTms && !noShipment} disabled={pending || noShipment} onChange={e => setOutsideTms(e.target.checked)} className="accent-[var(--accent)]" />Envio fora do TMS (plataforma antiga)</label>
        <label className="mt-3.5 block"><span className={label}>Motivo *</span><textarea value={reason} rows={3} maxLength={1000} disabled={pending} onChange={e => setReason(e.target.value)} placeholder="Ex.: encomenda extraviada na rede CTT" className={input} /></label>
      </div>
    </div>
    <div className="space-y-6">
      <div className={`${card} space-y-3.5`}>
        <div className="flex items-center gap-2 pb-2 border-b border-[var(--border-subtle)]"><HandCoins aria-hidden="true" strokeWidth={1.75} className="w-4 h-4 text-[var(--accent)]" /><h2 className="text-sm font-bold text-[var(--text-primary)]">Valor a indemnizar</h2></div>
        <label className="block"><span className={label}>Valor (€) *</span><input inputMode="decimal" value={value} disabled={pending} onChange={e => setValue(e.target.value)} placeholder="Ex.: 45,90" className={`${input} font-mono`} /></label>
        <div className="pt-3 border-t border-[var(--border-strong)] flex items-center justify-between">
          <div><span className="text-[11px] font-black uppercase text-[var(--text-secondary)] tracking-wider">Total a devolver</span><div className="text-[10px] text-[var(--text-tertiary)]">sem IVA</div></div>
          <span className="text-2xl font-black text-[var(--accent)] font-mono">{euro(cents)}</span>
        </div>
        {error && <div role="alert" className="p-3 bg-rose-50 border border-rose-200 text-rose-700 rounded-lg text-xs flex items-start gap-2"><AlertCircle aria-hidden="true" strokeWidth={1.75} className="w-4 h-4 shrink-0 mt-0.5" /><span>{error}</span></div>}
        {saved && <div role="status" className="p-3 bg-[var(--status-success-soft)] border border-[rgba(18,138,71,0.25)] text-[var(--status-success)] rounded-lg text-xs">{saved}</div>}
        <button type="submit" disabled={!ready || pending} className="w-full bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:bg-[var(--surface-dim)] disabled:text-[var(--text-tertiary)] text-white font-bold py-3 px-4 rounded-lg flex items-center justify-center gap-2 shadow-xs transition-all text-xs cursor-pointer disabled:cursor-not-allowed">
          {pending ? <><Loader2 aria-hidden="true" className="w-4 h-4 animate-spin" />A registar...</> : <><HandCoins aria-hidden="true" strokeWidth={1.75} className="w-4 h-4" />Registar indemnização</>}
        </button>
        <p className="text-[10px] text-[var(--text-tertiary)] text-center">Fica «Por pagar» até registar a transferência ou a compensação</p>
      </div>
    </div>
  </form>
}

function History({ indemnities }: { indemnities: Indemnity[] }) {
  const [state, setState] = useState<'all' | Indemnity['state']>('pending'), [search, setSearch] = useState('')
  const query = search.trim().toLowerCase()
  const visible = useMemo(() => indemnities.filter(i => (state === 'all' || i.state === state)
    && (!query || `${i.client_name} ${i.tracking} ${i.reason} ${i.settlement_ref || ''} ${i.beneficiary_nif || ''} ${i.credit_note?.number || ''}`.toLowerCase().includes(query))), [indemnities, state, query])
  return <div className="mt-8 bg-[var(--surface-bg)] rounded-xl p-5 shadow-2xs border border-[var(--border-subtle)]">
    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-5">
      <div>
        <h2 className="text-sm font-bold text-[var(--text-primary)] flex items-center gap-2"><HandCoins aria-hidden="true" strokeWidth={1.75} className="w-4 h-4 text-[var(--accent)]" />Histórico de Indemnizações</h2>
        <p className="text-xs text-[var(--text-tertiary)] mt-0.5">Registe aqui a transferência ou a compensação de cada indemnização</p>
      </div>
      <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row">
        <select aria-label="Estado" value={state} onChange={e => setState(e.target.value as typeof state)} className="py-1.5 px-2 bg-[var(--surface-muted)] border border-[var(--border-subtle)] rounded-md text-xs text-[var(--text-primary)]"><option value="all">Todas</option>{(Object.keys(INDEMNITY_STATE_LABELS) as Indemnity['state'][]).map(s => <option key={s} value={s}>{INDEMNITY_STATE_LABELS[s]}</option>)}</select>
        <div className="relative w-full sm:w-64"><Search aria-hidden="true" strokeWidth={1.75} className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-tertiary)]" /><input type="text" placeholder="Pesquisar beneficiário ou tracking..." value={search} onChange={e => setSearch(e.target.value)} className="w-full pl-9 pr-3 py-1.5 bg-[var(--surface-muted)] border border-[var(--border-subtle)] rounded-md text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:ring-1 focus:ring-[var(--border-strong)] focus:bg-[var(--surface-bg)] transition-all" /></div>
      </div>
    </div>
    {!visible.length
      ? <div className="text-center py-12 border border-dashed border-[var(--border-subtle)] rounded-lg bg-[var(--surface-muted)]/30"><HandCoins aria-hidden="true" strokeWidth={1.75} className="w-8 h-8 text-[var(--text-tertiary)] mx-auto mb-2 opacity-50" /><div className="text-xs font-bold text-[var(--text-secondary)]">Nenhuma indemnização neste filtro</div><p className="text-[11px] text-[var(--text-tertiary)] mt-1">As indemnizações que registar aparecerão aqui.</p></div>
      : <div className="overflow-x-auto rounded-lg border border-[var(--border-subtle)]">
        <table className="w-full text-left text-xs text-[var(--text-secondary)]">
          <thead className="bg-[var(--surface-muted)] text-[11px] font-bold text-[var(--text-secondary)] uppercase border-b border-[var(--border-subtle)]">
            <tr><th className="py-2.5 px-3">Ocorrência</th><th className="py-2.5 px-3">Beneficiário</th><th className="py-2.5 px-3">Envio</th><th className="py-2.5 px-3">Motivo</th><th className="py-2.5 px-3">Estado</th><th className="py-2.5 px-3 text-right">Valor</th><th className="py-2.5 px-3 text-center">Ações</th></tr>
          </thead>
          <tbody className="divide-y divide-[var(--border-subtle)]">{visible.map(i => <Row key={i.id} item={i} />)}</tbody>
        </table>
      </div>}
  </div>
}

function Row({ item }: { item: Indemnity }) {
  const router = useRouter()
  const [action, setAction] = useState<null | 'paid' | 'offset' | 'cancelled' | 'credit'>(null)
  const [date, setDate] = useState(today()), [reference, setReference] = useState('')
  const [pending, setPending] = useState(false), [error, setError] = useState('')
  async function submit() {
    if (!action) return
    setPending(true); setError('')
    const settlement: IndemnitySettlement | null = action === 'credit' ? null : action === 'cancelled' ? { state: 'cancelled', reason: reference } : { state: action, date, reference }
    const result = await (settlement ? settleIndemnityAction(item.id, settlement) : issueIndemnityCreditNoteAction(item.id)).catch(() => ({ success: false as const, error: 'Não foi possível guardar. Atualize a página.' }))
    setPending(false)
    if (!result.success) { setError(result.error); return }
    setAction(null); router.refresh()
  }
  const open = (next: typeof action) => { setAction(next); setReference(''); setError('') }
  return <Fragment>
    <tr className="hover:bg-[var(--surface-muted)]/50 transition-colors align-top">
      <td className="py-2.5 px-3 font-mono text-[var(--text-tertiary)]">{day(item.incident_date)}</td>
      <td className="py-2.5 px-3"><div className="font-bold text-[var(--text-primary)]">{item.client_name}</div>
        {!item.client_id && <div className="text-[10px] text-[var(--text-tertiary)]">Sem conta Linke{item.beneficiary_nif ? <span className="font-mono"> · NIF {item.beneficiary_nif}</span> : ''}</div>}</td>
      <td className="py-2.5 px-3">{item.tracking ? <span className="font-mono font-bold text-[var(--text-primary)]">{item.tracking}</span> : <span className="text-[var(--text-tertiary)]">Sem envio</span>}{item.outside_tms && <div className="text-[10px] text-[var(--text-tertiary)]">Fora do TMS</div>}</td>
      <td className="py-2.5 px-3 max-w-xs"><span className="line-clamp-2" title={item.reason}>{item.reason}</span></td>
      <td className="py-2.5 px-3"><span className={`inline-block rounded-md border px-2 py-0.5 text-[11px] font-semibold ${STATE_STYLE[item.state]}`}>{INDEMNITY_STATE_LABELS[item.state]}</span>
        {item.state !== 'pending' && <div className="mt-1 text-[10px] text-[var(--text-tertiary)]">{item.state !== 'cancelled' && `${day(item.settled_at)} · `}{item.settlement_ref}</div>}
        {item.credit_note?.state === 'issued' && <a href={`/api/indemnities/${item.id}/credit-note-pdf`} target="_blank" rel="noopener noreferrer" title="Abrir para ver ou imprimir" className="mt-1 block text-[10px] font-semibold text-[var(--accent)] hover:underline">{item.credit_note.number} · Ver / imprimir</a>}
        {item.credit_note?.state === 'creating' && <div className="mt-1 text-[10px] text-[var(--status-warning)]">Nota de crédito por confirmar no Moloni</div>}</td>
      <td className="py-2.5 px-3 text-right font-mono font-bold text-[var(--text-primary)]">{euro(item.amount_cents)}</td>
      <td className="py-2.5 px-3 text-center">{!action && <div className="flex flex-wrap items-center justify-center gap-1.5">
        {item.state !== 'cancelled' && item.credit_note?.state !== 'issued' && <button type="button" className={smallButton} onClick={() => open('credit')}>{item.credit_note ? 'Confirmar nota de crédito' : 'Nota de crédito'}</button>}
        {item.state === 'pending' && <>
        <button type="button" className="inline-flex items-center gap-1 px-2.5 py-1 bg-[var(--accent-soft)] text-[var(--accent)] border border-[rgba(18,138,71,0.2)] rounded-md font-bold text-xs shadow-2xs cursor-pointer" onClick={() => open('paid')}>Marcar paga</button>
        <button type="button" className={smallButton} onClick={() => open('offset')}>Compensar</button>
        {!item.credit_note && <button type="button" className={smallButton} onClick={() => open('cancelled')}>Anular</button>}
        </>}
      </div>}</td>
    </tr>
    {action && <tr className="bg-[var(--surface-muted)]/50"><td colSpan={7} className="px-3 py-3">
      {action === 'credit' ? <div className="flex flex-wrap items-center gap-3">
        <p className="flex-1 min-w-56 text-xs text-[var(--text-primary)]">{item.credit_note
          ? 'A tentativa anterior não foi confirmada. O TMS procura a nota no Moloni e só cria outra se não a encontrar.'
          : <>Emitir no Moloni uma nota de crédito de rappel de <strong>{euro(item.amount_cents)}</strong>, sem IVA (M99), para <strong>{item.client_name}</strong>. É um documento fiscal comunicado à AT e não pode ser apagado no TMS.</>}</p>
        <button type="button" className={smallButton} disabled={pending} onClick={() => setAction(null)}>Voltar</button>
        <button type="button" disabled={pending} onClick={submit} className="inline-flex items-center gap-1.5 rounded-md bg-[var(--accent)] hover:bg-[var(--accent-hover)] px-3 py-1.5 text-xs font-bold text-white disabled:opacity-50 cursor-pointer">{pending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}Emitir nota de crédito</button>
      </div> : <div className="flex flex-wrap items-end gap-3">
        {action !== 'cancelled' && <label className="block"><span className={label}>{action === 'paid' ? 'Data da transferência' : 'Data da compensação'}</span><input type="date" value={date} min={item.incident_date} max={today()} disabled={pending} onChange={e => setDate(e.target.value)} className={`${input} font-mono`} /></label>}
        <label className="block min-w-56 flex-1"><span className={label}>{action === 'paid' ? 'Referência da transferência' : action === 'offset' ? 'Onde foi descontada (ex.: fatura FT 2026/123)' : 'Motivo da anulação'}</span><input value={reference} disabled={pending} onChange={e => setReference(e.target.value)} className={input} /></label>
        <button type="button" className={smallButton} disabled={pending} onClick={() => setAction(null)}>Voltar</button>
        <button type="button" disabled={pending || reference.trim().length < (action === 'cancelled' ? 5 : 3)} onClick={submit} className="inline-flex items-center gap-1.5 rounded-md bg-[var(--accent)] hover:bg-[var(--accent-hover)] px-3 py-1.5 text-xs font-bold text-white disabled:opacity-50 cursor-pointer">{pending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}Confirmar</button>
      </div>}
      {error && <p role="alert" className="mt-2 text-xs text-rose-700">{error}</p>}
    </td></tr>}
  </Fragment>
}
