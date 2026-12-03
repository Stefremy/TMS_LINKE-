'use client'

import { useEffect, useState } from 'react'
import { parseAmountQuery } from '@/lib/billing/planning'
import { getInvoicePaymentStatusAction } from '@/app/actions/moloni'

const euro = (cents: number) => (cents / 100).toLocaleString('pt-PT', { style: 'currency', currency: 'EUR' })

/**
 * "Valor recebido" of a receipt: starts at what is still owed in Moloni and accepts any smaller amount (partial payment).
 * Reports the chosen amount in euros, or null while loading/invalid so the caller can disable the submit button.
 * Mount it with `key` = the invoice, so each invoice starts from a fresh Moloni read.
 */
export function ReceiptAmountField({ moloniDocumentId, onChange }: { moloniDocumentId: string; onChange: (amount: number | null) => void }) {
  const [status, setStatus] = useState<{ gross: number; remaining: number } | { error: string } | null>(null)
  const [text, setText] = useState('')
  useEffect(() => {
    let active = true
    getInvoicePaymentStatusAction(moloniDocumentId)
      .then(res => {
        if (!active) return
        setStatus(res)
        if ('remaining' in res) setText(res.remaining.toLocaleString('pt-PT', { minimumFractionDigits: 2, maximumFractionDigits: 2 }))
      })
      .catch(() => { if (active) setStatus({ error: 'Não foi possível consultar a fatura no Moloni.' }) })
    return () => { active = false }
  }, [moloniDocumentId])

  const ready = status && 'remaining' in status ? status : null
  const remainingCents = ready ? Math.round(ready.remaining * 100) : 0
  const grossCents = ready ? Math.round(ready.gross * 100) : 0
  const parsed = parseAmountQuery(text)
  const cents = parsed ? parsed.cents : null
  const valid = ready !== null && cents !== null && cents > 0 && cents <= remainingCents
  // Callers pass a state setter, which is stable.
  useEffect(() => { onChange(valid ? cents! / 100 : null) }, [valid, cents, onChange])

  if (!status) return <div className="rounded-xl px-4 py-3 text-xs" style={{ background: 'var(--surface-muted)', color: 'var(--text-secondary)' }}>A consultar o valor em dívida no Moloni…</div>
  if ('error' in status) return <div role="alert" className="rounded-xl px-4 py-3 text-xs" style={{ background: 'var(--status-warning-soft)', color: 'var(--status-warning)' }}>{status.error}</div>
  const received = grossCents - remainingCents
  const left = valid ? remainingCents - cents! : null
  return <div className="space-y-2">
    <div className="rounded-xl px-4 py-3 text-xs" style={{ background: 'var(--accent-soft)', border: '1px solid rgba(18,138,71,0.15)', color: 'var(--text-secondary)' }}>
      <div className="flex items-center justify-between"><span>Total da fatura (com IVA)</span><strong style={{ color: 'var(--text-primary)' }}>{euro(grossCents)}</strong></div>
      {received > 0 && <div className="mt-1 flex items-center justify-between"><span>Já recebido</span><span>{euro(received)} ({Math.floor(received * 100 / grossCents)}%)</span></div>}
      <div className="mt-1 flex items-center justify-between"><span>Em dívida</span><strong style={{ color: 'var(--accent)' }}>{euro(remainingCents)}</strong></div>
    </div>
    <label className="block text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
      Valor recebido (com IVA)
      <div className="mt-1.5 flex items-center gap-2">
        <input inputMode="decimal" value={text} onChange={e => setText(e.target.value)} aria-invalid={!valid} aria-describedby="receipt-amount-hint"
          className="w-full rounded-xl px-4 py-2.5 text-sm outline-none" style={{ background: 'var(--surface-muted)', border: `1px solid ${valid ? 'var(--border-strong)' : 'var(--status-error, #C2413B)'}`, color: 'var(--text-primary)' }} />
        <span className="text-sm">€</span>
      </div>
    </label>
    <p id="receipt-amount-hint" className="text-xs" style={{ color: valid ? 'var(--text-secondary)' : 'var(--status-error, #C2413B)' }}>
      {!valid ? `Indique um valor entre 0,01 € e ${euro(remainingCents)}.`
        : left === 0 ? 'Liquida a fatura.'
        : `Recibo parcial: ficam em dívida ${euro(left!)} (${Math.floor((received + cents!) * 100 / grossCents)}% pago).`}
    </p>
  </div>
}
