'use client'

import Link from 'next/link'
import { useState } from 'react'
import { AlertTriangle, CalendarClock, Mail } from 'lucide-react'
import { sendOverdueReminderAction } from '@/app/actions/linko-ops-actions'
import { updateShipmentStatusAction } from '@/app/actions/shipments'
import type { OpsCard } from '@/lib/assistant/ops-tools'

/** Result kept on the message, so a card already used stays done after the chat is reopened. */
export type OpsCardDone = { ok: boolean; text: string }
const box = 'mt-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-bg)] p-3 text-xs text-[var(--text-primary)] shadow-sm'
const button = 'rounded-lg bg-[var(--accent)] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[var(--accent-hover)] disabled:opacity-50'
const field = 'w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-bg)] px-2 py-1.5 text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none'

/** A Linko Ops action card: nothing happens until the team member clicks its button. */
export function LinkoOpsCard({ card, done, onDone }: { card: OpsCard; done?: OpsCardDone; onDone: (done: OpsCardDone) => void }) {
  const [busy, setBusy] = useState(false)
  const [subject, setSubject] = useState(card.kind === 'cobranca' ? card.assunto : '')
  const [body, setBody] = useState(card.kind === 'cobranca' ? card.texto : '')
  const [reason, setReason] = useState(card.kind === 'incidencia' ? card.motivo : '')
  const result = done && <p role={done.ok ? 'status' : 'alert'} className={`mt-2 font-semibold ${done.ok ? 'text-[var(--accent)]' : 'text-[var(--status-critical)]'}`}>{done.text}</p>
  const run = async (task: () => Promise<OpsCardDone>) => {
    setBusy(true)
    try { onDone(await task()) } catch { onDone({ ok: false, text: 'Não foi possível concluir. Tente novamente.' }) } finally { setBusy(false) }
  }

  if (card.kind === 'cobranca') return (
    <div className={box}>
      <p className="flex items-center gap-1.5 font-semibold"><Mail className="h-3.5 w-3.5 text-[var(--accent)]" aria-hidden="true" />Email de cobrança · {card.cliente}</p>
      <p className="mt-1 text-[var(--text-secondary)]">{card.faturas.length} {card.faturas.length === 1 ? 'fatura' : 'faturas'} · {card.total} sem IVA (não vai no email){card.ultimoLembrete ? ` · último lembrete a ${card.ultimoLembrete}` : ''}</p>
      <p className="mt-1">Para: <strong>{card.para || 'sem email de faturação'}</strong></p>
      {!done?.ok && <>
        <label className="mt-2 block font-semibold" htmlFor={`assunto-${card.clientId}`}>Assunto</label>
        <input id={`assunto-${card.clientId}`} value={subject} maxLength={200} onChange={e => setSubject(e.target.value)} className={field} />
        <label className="mt-2 block font-semibold" htmlFor={`texto-${card.clientId}`}>Texto</label>
        <textarea id={`texto-${card.clientId}`} value={body} maxLength={5000} rows={9} onChange={e => setBody(e.target.value)} className={`${field} resize-y`} />
        <div className="mt-2 flex items-center gap-2">
          <button type="button" disabled={busy || !card.para} className={button}
            onClick={() => void run(async () => { const r = await sendOverdueReminderAction({ clientId: card.clientId, subject, body }); return r.success ? { ok: true, text: `Enviado para ${r.to}.` } : { ok: false, text: r.error } })}>
            {busy ? 'A enviar…' : 'Enviar email'}
          </button>
          <span className="text-[var(--text-tertiary)]">Sai de geral@linke.pt</span>
        </div>
      </>}
      {result}
    </div>
  )

  if (card.kind === 'recolha') return (
    <div className={box}>
      <p className="flex items-center gap-1.5 font-semibold"><CalendarClock className="h-3.5 w-3.5 text-[var(--accent)]" aria-hidden="true" />Recolha {card.referencia} · {card.cliente}</p>
      <p className="mt-1 text-[var(--text-secondary)]">
        {card.transportadora}{card.dia ? ` · dia ${card.dia}` : ''}{card.volumes ? ` · ${card.volumes} vol.` : ''}{card.localidade ? ` · ${card.localidade}` : ''}
        {card.diaPassou && <strong className="ml-1 text-[var(--status-critical)]">· o dia já passou</strong>}
      </p>
      <Link href={`/ops/envios/recolhas?pedido=${encodeURIComponent(card.requestId)}`} className={`${button} mt-2 inline-block`}>Abrir para agendar</Link>
      <p className="mt-1 text-[var(--text-tertiary)]">Abre o formulário já preenchido; confirme pesos e medidas e carregue em Agendar.</p>
    </div>
  )

  return (
    <div className={box}>
      <p className="flex items-center gap-1.5 font-semibold"><AlertTriangle className="h-3.5 w-3.5 text-[var(--status-critical)]" aria-hidden="true" />Marcar como Incidência · {card.guia}</p>
      <p className="mt-1 text-[var(--text-secondary)]">{card.cliente} · {card.estado}{card.diasSemAtualizacao !== undefined ? ` · ${card.diasSemAtualizacao} dias sem atualização` : ''}</p>
      {!done?.ok && <>
        <label className="mt-2 block font-semibold" htmlFor={`motivo-${card.shipmentId}`}>Motivo</label>
        <textarea id={`motivo-${card.shipmentId}`} value={reason} maxLength={300} rows={2} onChange={e => setReason(e.target.value)} className={`${field} resize-y`} />
        <button type="button" disabled={busy || !reason.trim()} className={`${button} mt-2`}
          onClick={() => void run(async () => { const r = await updateShipmentStatusAction(card.shipmentId, 'incidencia', reason.trim()); return r.success ? { ok: true, text: 'Marcado como Incidência. Já aparece em Incidências.' } : { ok: false, text: r.error || 'Não foi possível marcar.' } })}>
          {busy ? 'A marcar…' : 'Marcar como Incidência'}
        </button>
      </>}
      {result}
    </div>
  )
}
