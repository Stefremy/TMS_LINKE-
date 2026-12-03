'use client'
import {useEffect,useRef,useState} from 'react'
import {useRouter} from 'next/navigation'
import {Undo2,X,Loader2,Download} from 'lucide-react'
import {previewCreditNoteAction,prepareCreditNoteAction,confirmCreditNoteAction,cancelCreditNoteDraftAction,refreshCreditNoteAction} from '@/app/actions/credit-notes'
import type {CreditNoteDto} from '@/lib/billing/credit-notes/service'
import {creditMoney,CREDIT_STATE_LABELS,type CreditSource,type CreditPreview,type CreditSelection} from '@/lib/billing/credit-notes/types'
import {adjustedCreditSelections,creditLineGross} from '@/lib/billing/credit-notes/products'
import {parseAmountQuery} from '@/lib/billing/planning'

type CreditMode='lines'|'percent'|'value'

export function CreditNoteButton({source,resume,className,label}:{source:CreditSource;resume?:CreditNoteDto;className?:string;label?:string}) {
  const [open,setOpen]=useState(false)
  const defaultLabel = resume ? 'Consultar / Retomar' : 'Nota de crédito'
  return <>
    <button
      type="button"
      onClick={e=>{e.stopPropagation();setOpen(true)}}
      className={className||'whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 rounded-md border border-[var(--border-subtle)] px-2.5 py-1.5 text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--surface-muted)] cursor-pointer transition-colors'}
    >
      <Undo2 className="h-3.5 w-3.5 shrink-0 text-amber-600" aria-hidden="true" />
      <span className="whitespace-nowrap">{label || defaultLabel}</span>
    </button>
    {open&&<CreditNoteDialog source={source} initial={resume} onClose={()=>setOpen(false)} />}
  </>
}
export function CreditNoteDialog({source,initial,onClose}:{source:CreditSource;initial?:CreditNoteDto;onClose:()=>void}) {
  const router=useRouter(),ref=useRef<HTMLDialogElement>(null)
  const [preview,setPreview]=useState<CreditPreview|null>(null),[note,setNote]=useState<CreditNoteDto|undefined>(initial)
  const [quantities,setQuantities]=useState<Record<string,string>>({}),[reason,setReason]=useState('')
  const [mode,setMode]=useState<CreditMode>('lines'),[adjust,setAdjust]=useState(''),[chosen,setChosen]=useState<number[]>([])
  const [pending,setPending]=useState(true),[error,setError]=useState(''),[requestId]=useState(()=>initial?.id||crypto.randomUUID())
  useEffect(()=>{const dialog=ref.current;if(!dialog)return;const focus=document.activeElement as HTMLElement|null,overflow=document.body.style.overflow;dialog.showModal();document.body.style.overflow='hidden';return()=>{if(dialog.open)dialog.close();document.body.style.overflow=overflow;if(focus?.isConnected)focus.focus()}},[])
  const sourceId=source.id,sourceKind=source.kind,initialId=initial?.id
  useEffect(()=>{let active=true;const load=initialId?refreshCreditNoteAction(initialId):previewCreditNoteAction({id:sourceId,kind:sourceKind})
    load.then(result=>{if(!active)return;if(!result.success){setError(result.error);return}const data=result.data;if('state'in data)setNote(data);else setPreview(data)})
      .catch(e=>{if(active)setError(e instanceof Error?e.message:'Não foi possível consultar o Moloni.')}).finally(()=>{if(active)setPending(false)})
    return()=>{active=false}
  },[sourceId,sourceKind,initialId])
  async function act(kind:'prepare'|'issue'|'cancel'|'refresh') {
    if(pending)return;setPending(true);setError('')
    try {
      const result=kind==='prepare'?await prepareCreditNoteAction(source,requestId,selections!,reason)
        :kind==='issue'?await confirmCreditNoteAction(note!.id):kind==='cancel'?await cancelCreditNoteDraftAction(note!.id):await refreshCreditNoteAction(note!.id)
      if(!result.success){setError(result.error);return}
      setNote(result.data);router.refresh()
    } catch(e){setError(e instanceof Error?e.message:'Não foi possível concluir. Consulte Notas de Crédito antes de repetir.')}
    finally{setPending(false)}
  }
  // Percentage/value: every chosen line in full quantity at a reduced price; Moloni's draft shows the exact totals.
  const amount=mode==='percent'?Number(adjust.replace(',','.')):mode==='value'?(parseAmountQuery(adjust)?.cents??NaN)/100:0
  let selections:CreditSelection[]|null=null,adjustError=''
  if(mode==='lines')selections=Object.entries(quantities).filter(([,q])=>Number(q)>0).map(([id,q])=>({id:Number(id),qty:Number(q)}))
  else if(preview&&chosen.length&&adjust.trim()){try{selections=adjustedCreditSelections(preview.lines,chosen,{kind:mode,amount})}catch(e){adjustError=e instanceof Error?e.message:'Valor inválido.'}}
  const priced=(selections||[]).map(s=>({s,line:preview?.lines.find(l=>l.id===s.id)})).filter(x=>x.line)
  const creditGross=priced.reduce((sum,{s,line})=>sum+creditLineGross(line!,s.qty,s.price),0)
  const selected=Boolean(selections?.length)
  return <dialog ref={ref} aria-label="Nota de crédito" onCancel={e=>{e.preventDefault();if(!pending)onClose()}} onClick={e=>{e.stopPropagation();if(e.target===e.currentTarget&&!pending)onClose()}} className="tms-modal-overlay fixed inset-0 m-0 h-[100dvh] w-screen max-h-none max-w-none border-0 bg-black/55 backdrop-blur-xs hidden open:flex items-center justify-center">
    <div className="tms-modal-fit flex w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-bg)] text-[var(--text-primary)] shadow-xl">
      <header className="flex shrink-0 items-center justify-between gap-4 border-b border-[var(--border-subtle)] px-5 py-4"><div><h2 className="text-base font-semibold">Nota de crédito</h2><p className="mt-1 text-xs text-[var(--text-secondary)]">{note?.invoice_number||preview?.invoiceNumber||'A consultar fatura'} · {note?.client_name||preview?.clientName}</p></div><button type="button" disabled={pending} onClick={onClose} aria-label="Fechar" className="rounded-md p-2 disabled:opacity-40"><X className="h-5 w-5" /></button></header>
      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-5">
        {error&&<p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</p>}
        {pending&&<p role="status" className="flex items-center gap-2 text-sm"><Loader2 className="h-4 w-4 animate-spin" />A processar no Moloni…</p>}
        {!note&&preview&&<>
          <fieldset className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm"><legend className="sr-only">Creditar por</legend><span className="font-medium">Creditar por</span>
            {([['lines','Linhas e quantidades'],['percent','Percentagem'],['value','Valor']] as const).map(([key,label])=><label key={key} className="inline-flex items-center gap-1.5"><input type="radio" name="credit-mode" checked={mode===key} disabled={pending} onChange={()=>{setMode(key);setAdjust('');setChosen(preview.lines.map(l=>l.id))}} className="accent-[var(--accent)]" />{label}</label>)}
          </fieldset>
          {mode==='lines'?<>
          <p className="text-sm leading-6 text-[var(--text-secondary)]">Selecione as linhas e quantidades a creditar. Os preços, impostos e limites vêm da fatura original no Moloni.</p>
          <div className="divide-y divide-[var(--border-subtle)] rounded-lg border border-[var(--border-subtle)]">{preview.lines.map(line=><div key={line.id} className="flex flex-col gap-3 p-3 sm:flex-row sm:items-center"><label className="flex min-w-0 flex-1 items-start gap-3"><input type="checkbox" checked={Number(quantities[line.id]||0)>0} disabled={pending} onChange={e=>setQuantities(q=>({...q,[line.id]:e.target.checked?String(line.availableQty):'0'}))} className="mt-1 accent-[var(--accent)]" /><span><span className="block text-sm font-medium">{line.name}</span><span className="mt-1 block text-xs text-[var(--text-secondary)]">{creditMoney(line.price)} / unidade · Disponível: {line.availableQty}{line.discount>0?` · Desconto original: ${line.discount}%`:''}</span></span></label><label className="shrink-0 text-xs text-[var(--text-secondary)]">Quantidade<input aria-label={`Quantidade a creditar: ${line.name}`} type="number" min="0" max={line.availableQty} step="0.000001" value={quantities[line.id]||'0'} disabled={pending} onChange={e=>setQuantities(q=>({...q,[line.id]:e.target.value}))} className="ml-2 w-28 rounded-md border border-[var(--border-subtle)] bg-[var(--surface-bg)] px-2 py-2 text-sm text-[var(--text-primary)]" /></label></div>)}</div>
          </>:<>
          <label className="block text-sm font-medium">{mode==='percent'?'Percentagem a creditar':'Valor a creditar (com IVA)'}
            <span className="mt-2 flex items-center gap-2"><input inputMode="decimal" value={adjust} disabled={pending} onChange={e=>setAdjust(e.target.value)} placeholder={mode==='percent'?'Ex.: 10':'Ex.: 50,00'} aria-invalid={Boolean(adjustError)} className="w-40 rounded-md border border-[var(--border-subtle)] bg-[var(--surface-bg)] px-3 py-2 text-sm" /><span>{mode==='percent'?'%':'€'}</span></span></label>
          <p className="text-xs leading-5 text-[var(--text-secondary)]">Aplicado às linhas marcadas, em proporção do valor de cada uma. Cada linha marcada fica creditada por inteiro com preço reduzido, por isso <strong>não poderá ser creditada outra vez</strong>. Desmarque as que quer manter disponíveis.</p>
          <div className="divide-y divide-[var(--border-subtle)] rounded-lg border border-[var(--border-subtle)]">{preview.lines.map(line=>{const sel=selections?.find(s=>s.id===line.id);return <label key={line.id} className="flex items-start gap-3 p-3"><input type="checkbox" checked={chosen.includes(line.id)} disabled={pending} onChange={e=>setChosen(c=>e.target.checked?[...c,line.id]:c.filter(id=>id!==line.id))} className="mt-1 accent-[var(--accent)]" /><span className="min-w-0 flex-1"><span className="block text-sm font-medium">{line.name}</span><span className="mt-1 block text-xs text-[var(--text-secondary)]">{line.availableQty} × {creditMoney(line.price)}{sel?` → creditar ${line.availableQty} × ${creditMoney(sel.price)}`:''}</span></span>{sel&&<span className="shrink-0 text-sm tabular-nums">{creditMoney(creditLineGross(line,sel.qty,sel.price))}</span>}</label>})}</div>
          {adjustError&&<p role="alert" className="text-sm text-red-700">{adjustError}</p>}
          </>}
          {selected&&<p className="rounded-lg bg-[var(--surface-muted)] px-3 py-2 text-sm">A creditar: <strong className="tabular-nums">≈ {creditMoney(Math.round(creditGross*100)/100)}</strong> com IVA. O valor exato aparece no rascunho do Moloni, antes da emissão.</p>}
          {!preview.lines.length&&<p className="text-sm">Esta fatura não tem linhas disponíveis para crédito.</p>}
          <label className="block text-sm font-medium">Motivo<textarea value={reason} onChange={e=>setReason(e.target.value)} minLength={5} maxLength={1000} disabled={pending} rows={3} className="mt-2 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-bg)] p-3 text-sm" placeholder="Ex.: correção de suplemento cobrado indevidamente" /></label>
          <p className="text-xs leading-5 text-[var(--text-secondary)]">O próximo passo cria um rascunho no Moloni. Poderá rever os valores calculados antes da emissão oficial.</p>
        </>}
        {note&&<>
          <p className="text-sm font-semibold">{CREDIT_STATE_LABELS[note.state]}{note.state==='issued'?` · ${note.number||'NC'}`:''}</p>
          {note.error&&<p role="alert" className="rounded-lg bg-amber-50 p-3 text-sm leading-6 text-amber-900">{note.error} Use «Consultar Moloni» para verificar o resultado.</p>}
          <div className="grid grid-cols-3 gap-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-muted)] p-4">{[['Sem IVA',note.net],['IVA',note.tax],['Total',note.total]].map(([label,value])=><div key={String(label)}><p className="text-xs text-[var(--text-secondary)]">{label}</p><p className="mt-1 font-semibold">{creditMoney(value as number|undefined)}</p></div>)}</div>
          <ul className="space-y-2 text-sm">{note.lines.map((line,i)=><li key={i} className="flex justify-between gap-4"><span>{line.name}</span><span className="shrink-0 text-[var(--text-secondary)]">{line.qty} × {creditMoney(line.price)}</span></li>)}</ul>
          <p className="text-sm leading-6"><strong>Motivo:</strong> {note.reason}</p>
          <p className="text-xs leading-6 text-[var(--text-secondary)]">{note.state==='draft'?'Pode fechar e retomar este rascunho em Notas de Crédito. Ao confirmar, será emitida a nota de crédito oficial no Moloni. ':''}Esta operação não faz reembolsos Stripe nem carregamentos de saldo.</p>
          {note.document_id&&note.state==='issued'&&(
            <a href={`/api/credit-notes/${note.id}/pdf`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-2 rounded-lg bg-[var(--surface-muted)] px-3 py-2 text-sm font-semibold text-[var(--accent)] hover:bg-[var(--surface-subtle)] transition-colors">
              <Download className="h-4 w-4" />
              <span>Descarregar Nota de Crédito (PDF)</span>
            </a>
          )}
        </>}
      </div>
      <footer className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-[var(--border-subtle)] px-5 py-4">
        <button type="button" disabled={pending} onClick={onClose} className="rounded-lg border border-[var(--border-subtle)] px-4 py-2 text-sm disabled:opacity-50">Fechar</button>
        {!note&&preview&&<button type="button" disabled={pending||!selected||reason.trim().length<5} onClick={()=>act('prepare')} className="rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">Preparar rascunho</button>}
        {(note?.state==='draft'||(note?.state==='review_required'&&note.phase==='create'&&note.document_id))&&<button type="button" disabled={pending} onClick={()=>{if(confirm('Cancelar esta operação de nota de crédito?'))act('cancel')}} className="rounded-lg border border-[var(--border-subtle)] px-4 py-2 text-sm disabled:opacity-50">Cancelar tentativa</button>}
        {note?.state==='draft'&&<button type="button" disabled={pending} onClick={()=>act('issue')} className="rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">Confirmar emissão</button>}
        {note&&note.state!=='cancelled'&&<button type="button" disabled={pending} onClick={()=>act('refresh')} className="rounded-lg border border-[var(--border-subtle)] px-4 py-2 text-sm disabled:opacity-50">Consultar Moloni</button>}
      </footer>
    </div>
  </dialog>
}
