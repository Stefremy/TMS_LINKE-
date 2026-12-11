'use client'

import { useState } from 'react'
import { Loader2, XCircle } from 'lucide-react'
import { createSupportRequestAction } from '@/app/actions/support-requests'
import type { LinkoCancelDraft } from '@/lib/assistant/tools'
import type { LinkoCardDone } from './LinkoShipmentCard'
import { useClientScope } from './ClientScope'

/**
 * Linko's cancellation proposal. Sending it opens a support request (Ops › Mensagens › Pedidos de apoio);
 * nothing is cancelled here: the team cancels with the carrier when it still can.
 */
export function LinkoCancelCard({ cancel, done, onDone }: { cancel: LinkoCancelDraft; done?: LinkoCardDone; onDone: (done: LinkoCardDone) => void }) {
  const { client } = useClientScope()
  const [reason, setReason] = useState(cancel.motivo)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const ref = [cancel.guia, cancel.codigoTransportadora].filter(Boolean).join(' · ')

  const send = async () => {
    if (busy || done) return
    setBusy(true); setError('')
    try {
      const result = await createSupportRequestAction({ clientId: client.id, category: 'envio', subject: `Pedido de anulação do envio ${cancel.guia}`, issueDate: '',
        shipmentRef: ref, contact: '',
        description: `O cliente pede a anulação do envio ${cancel.guia}${cancel.destinatario ? ` (destinatário: ${cancel.destinatario})` : ''}, pedido pelo Linko. Estado no momento do pedido: ${cancel.estado}.\nMotivo: ${reason.trim() || 'não indicado'}.` })
      if (!result.success) { setError(result.error); return }
      onDone({ guia: cancel.guia })
    } catch { setError('Não foi possível enviar o pedido. Tente novamente.') }
    finally { setBusy(false) }
  }

  const row = (label: string, value: string) => value ? <div className="flex gap-2"><dt className="w-20 shrink-0 text-[var(--text-tertiary)]">{label}</dt><dd className="min-w-0 break-words text-[var(--text-primary)]">{value}</dd></div> : null
  return (
    <div className="mt-2 max-w-[94%] space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-bg)] p-3 text-xs">
      <p className="text-sm font-semibold text-[var(--text-primary)]">{done ? 'Pedido de anulação enviado' : 'Confira o pedido de anulação'}</p>
      <dl className="space-y-1">
        {row('Envio', ref)}
        {row('Destinatário', cancel.destinatario)}
        {row('Estado', cancel.estado)}
      </dl>
      {done ? (
        <p className="text-[var(--text-primary)]">A equipa Linke recebeu o pedido e vai tratar da anulação do envio <strong>{done.guia}</strong>. Quando estiver anulado, o envio aparece como <strong>Anulado</strong>.</p>
      ) : (
        <>
          <label className="block space-y-1 text-[var(--text-tertiary)]">Motivo (opcional)
            <input value={reason} onChange={e => setReason(e.target.value)} maxLength={300} disabled={busy}
              className="block w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-bg)] px-2 py-1.5 text-xs text-[var(--text-primary)]" />
          </label>
          <p className="text-[var(--text-tertiary)]">Se o envio já tiver sido recolhido pela transportadora, a anulação pode não ser possível.</p>
          <button type="button" onClick={() => void send()} disabled={busy}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3 py-1.5 font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-50">
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <XCircle className="h-3.5 w-3.5" />}{busy ? 'A enviar…' : 'Enviar pedido de anulação'}
          </button>
          {error && <p role="alert" className="text-[var(--status-critical)]">{error}</p>}
        </>
      )}
    </div>
  )
}
