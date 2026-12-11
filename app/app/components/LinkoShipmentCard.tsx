'use client'

import { useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { Loader2, Printer } from 'lucide-react'
import type { ServicoLinke } from '@/app/ops/configuracao/servicos/types'
import { getServicosLinkeAction } from '@/app/actions/servicos-linke'
import { submitShipmentFormAction } from '@/app/actions/shipment-form'
import { getShipmentLabelAction, markShipmentLabelPrintedAction } from '@/app/actions/shipments'
import { convertZplToPdfAction } from '@/app/actions/ctt'
import { printCttLabel } from '@/lib/label-utils'
import { getClientServiceName } from '@/lib/services/client-service-label'
import { getShipmentQuote } from '@/components/shipments/form/useShipmentQuote'
import { money } from '@/components/shipments/form/steps/ServiceStep'
import type { LinkoCard } from '@/lib/assistant/tools'
import { useClientScope } from './ClientScope'
import { linkoFormValues } from '@/lib/assistant/linko-form-values'
import { LinkoQuoteCard } from './LinkoQuoteCard'

export type LinkoCardDone = { guia: string; id?: string }
const countryLabel = (code: string) => { if (code === 'PT') return ''; try { return `, ${new Intl.DisplayNames(['pt-PT'], { type: 'region' }).of(code) || code}` } catch { return `, ${code}` } }
type Island = '' | 'air' | 'sea' | 'other'
const COD_CODES = ['cod', 'correos_cod']

/** The label is fetched again on demand: base64 PDFs are too big to keep in the saved conversation. */
async function printLabel(created: LinkoCardDone & { labelBase64?: string | null }, tab: Window | null) {
  let label = created.labelBase64 || (created.id ? await getShipmentLabelAction(created.id, true) : null)
  if (!label) throw new Error('A etiqueta ainda não está disponível. Tente «Imprimir etiqueta» daqui a pouco ou veja em Envios. Não volte a emitir o envio.')
  if (label.trimStart().startsWith('^XA')) {
    const converted = await convertZplToPdfAction(label)
    if (!converted.success || !converted.base64) throw new Error('Não foi possível preparar o PDF da etiqueta. O envio já foi emitido.')
    label = converted.base64
  }
  if (!await printCttLabel(label, tab, { fallbackDownload: false })) throw new Error('O browser bloqueou o separador de impressão. Carregue em «Imprimir etiqueta».')
  if (created.labelBase64 && created.id) void markShipmentLabelPrintedAction(created.id, true).catch(() => undefined)
}

/** Print tabs must open synchronously inside the click, before any await, or popup blockers refuse them. */
function openPrintTab() {
  const tab = window.open('', '_blank')
  if (tab) tab.document.body.innerHTML = '<p style="font-family:sans-serif;padding:24px">A preparar a etiqueta…</p>'
  return tab
}

/**
 * Linko's draft, priced with the client's own table exactly like the new-shipment form, and emitted only when the
 * client has checked the data and clicks the button. Nothing is created by Linko himself.
 */
export function LinkoShipmentCard({ card, done, onDone }: { card: Extract<LinkoCard, { kind: 'envio' | 'preco' }>; done?: LinkoCardDone; onDone: (done: LinkoCardDone) => void }) {
  const { client, basePath } = useClientScope()
  const draft = card.draft
  const [services, setServices] = useState<ServicoLinke[] | null>(null)
  const [serviceId, setServiceId] = useState('')
  const [island, setIsland] = useState<Island>('')
  const [checked, setChecked] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true
    getServicosLinkeAction().then(list => { if (active) setServices(list) }, () => { if (active) setError('Não foi possível carregar os serviços. Use o formulário de envio.') })
    return () => { active = false }
  }, [])

  const values = useMemo(() => linkoFormValues(client, draft, serviceId, island), [client, draft, serviceId, island])
  const quote = useMemo(() => services ? getShipmentQuote({ client, services, values, role: 'client' }) : null, [client, services, values])
  const options = quote?.options.filter(o => !o.requiresQuotation) || []
  // A single available service is chosen for the client; with several, the client picks one.
  const chosen = serviceId || (options.length === 1 ? options[0].service.id : '')

  const formLink = useMemo(() => {
    const p = new URLSearchParams()
    const set = (k: string, v: string | number) => { if (v) p.set(k, String(v)) }
    set('dest_name', draft.recipientName); set('dest_address', draft.recipientAddress); set('dest_postal', draft.recipientPostal); set('dest_city', draft.recipientCity)
    set('dest_country', draft.recipientCountry); set('dest_phone', draft.recipientPhone); set('dest_email', draft.recipientEmail)
    set('dest_weight', draft.weightKg); if (draft.codValue > 0) set('dest_cod', draft.codValue.toFixed(2)); set('obs', draft.observations)
    return `${basePath}/criar-guia?${p}`
  }, [basePath, draft])

  const emit = async () => {
    if (!checked || busy || done || !services) return
    setError('')
    const final = { ...values, serviceId: chosen }
    const fresh = getShipmentQuote({ client, services, values: final, role: 'client' })
    if (fresh.isBlocked) { setError(fresh.blockedReason || 'Não foi possível calcular o preço.'); return }
    const cod = fresh.activeSpecialServices.some(code => COD_CODES.includes(code))
    // Never drop a requested COD silently: the client would ship without collecting the money.
    if (draft.codValue > 0 && !cod) { setError('Este serviço não permite cobrança neste destino. Escolha outro serviço ou use o formulário.'); return }
    const tab = openPrintTab()
    setBusy(true)
    try {
      const result = await submitShipmentFormAction({ ...final, selectedSpecialServices: fresh.activeSpecialServices, codValue: cod ? draft.codValue : 0 }, client.id)
      if (!result.success) throw new Error(result.fieldErrors?.map(issue => issue.message).join(' ') || result.error || 'Não foi possível emitir o envio.')
      if (result.kind !== 'shipment' || !result.guia) throw new Error('Este envio precisa de cotação. Use o formulário de envio.')
      onDone({ guia: result.guia, id: result.id || undefined })
      await printLabel({ guia: result.guia, id: result.id || undefined, labelBase64: result.labelBase64 }, tab)
    } catch (e) { tab?.close(); setError(e instanceof Error ? e.message : 'Não foi possível emitir o envio.') }
    finally { setBusy(false) }
  }

  const reprint = async () => {
    if (!done || busy) return
    const tab = openPrintTab()
    setBusy(true); setError('')
    try { await printLabel(done, tab) } catch (e) { tab?.close(); setError(e instanceof Error ? e.message : 'Não foi possível abrir a etiqueta.') } finally { setBusy(false) }
  }

  const row = (label: string, value: string) => value ? <div className="flex gap-2"><dt className="w-20 shrink-0 text-[var(--text-tertiary)]">{label}</dt><dd className="min-w-0 break-words text-[var(--text-primary)]">{value}</dd></div> : null
  const kg = (n: number) => `${n.toLocaleString('pt-PT')} kg`
  const dims = draft.lengthCm ? `${draft.lengthCm}×${draft.widthCm}×${draft.heightCm} cm` : ''

  return (
    <div className="mt-2 max-w-[94%] space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-bg)] p-3 text-xs">
      <p className="text-sm font-semibold text-[var(--text-primary)]">{card.kind === 'envio' ? (done ? 'Envio emitido' : 'Confira os dados do envio') : 'Simulação de preço'}</p>
      <dl className="space-y-1">
        {card.kind === 'envio' && <>
          {row('De', client.short_name || client.legal_name || '')}
          {row('Para', draft.recipientName)}
          {row('Morada', `${draft.recipientAddress}, ${draft.recipientPostal} ${draft.recipientCity}${countryLabel(draft.recipientCountry)}`)}
          {row('Contacto', [draft.recipientPhone, draft.recipientEmail].filter(Boolean).join(' · '))}
        </>}
        {card.kind === 'preco' && row('Destino', `${draft.recipientPostal}${countryLabel(draft.recipientCountry)}`)}
        {row('Volumes', `${draft.volumesCount} · ${kg(draft.weightKg)}${dims ? ` · ${dims}` : ''}`)}
        {row('Cobrança', draft.codValue > 0 ? money(draft.codValue) : '')}
        {card.kind === 'envio' && row('Referência', draft.reference)}
        {card.kind === 'envio' && row('Notas', draft.observations)}
      </dl>

      {done ? (
        <div className="space-y-2">
          <p className="text-[var(--text-primary)]">Guia <strong>{done.guia}</strong>. A etiqueta abre num separador para imprimir.</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => void reprint()} disabled={busy} className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3 py-1.5 font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-50">
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Printer className="h-3.5 w-3.5" />}Imprimir etiqueta
            </button>
            <Link href={`${basePath}/envios`} className="rounded-lg border border-[var(--border-subtle)] px-3 py-1.5 font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]">Ver envios</Link>
          </div>
        </div>
      ) : !quote ? (
        <p className="flex items-center gap-2 text-[var(--text-secondary)]">{error || <><Loader2 className="h-3.5 w-3.5 animate-spin" />A calcular com a sua tabela…</>}</p>
      ) : (
        <>
          {quote.isIsland && quote.islandModes.length > 1 && (
            <div className="flex gap-2" role="radiogroup" aria-label="Transporte para as ilhas">
              {quote.islandModes.map(mode => (
                <button key={mode} type="button" role="radio" aria-checked={island === mode} onClick={() => { setIsland(mode as Island); setServiceId('') }}
                  className={`rounded-lg border px-3 py-1.5 font-medium ${island === mode ? 'border-[var(--accent)] text-[var(--text-primary)]' : 'border-[var(--border-subtle)] text-[var(--text-secondary)]'}`}>
                  {mode === 'air' ? 'Aéreo' : mode === 'sea' ? 'Marítimo' : 'Outro'}
                </button>
              ))}
            </div>
          )}
          {options.length ? (
            <fieldset className="space-y-1.5">
              <legend className="mb-1 text-[var(--text-tertiary)]">{card.kind === 'envio' ? 'Escolha o serviço' : 'Serviços disponíveis'}</legend>
              {options.map(option => {
                const vat = (option.quote?.vatPct ?? 0) > 0
                const body = <>
                  <span className="min-w-0 flex-1 truncate font-medium text-[var(--text-primary)]">{getClientServiceName(option.service.name)}</span>
                  <span className="shrink-0 text-right"><strong className="tabular-nums text-[var(--text-primary)]">{option.quote ? money(option.quote.totalWithVat) : '—'}</strong>
                    <span className="block text-[10px] text-[var(--text-tertiary)]">{option.quote ? (vat ? `${money(option.quote.totalPrice)} + IVA` : 'Isento IVA') : option.error || 'Preço indisponível'}</span></span>
                </>
                return card.kind === 'envio' ? (
                  <label key={option.service.id} className={`flex cursor-pointer items-center gap-2 rounded-lg border p-2 ${chosen === option.service.id ? 'border-[var(--accent)]' : 'border-[var(--border-subtle)]'}`}>
                    <input type="radio" name={`linko-service-${draft.recipientPostal}`} checked={chosen === option.service.id} onChange={() => setServiceId(option.service.id)} disabled={!option.quote} className="accent-[var(--accent)]" />{body}
                  </label>
                ) : <div key={option.service.id} className="flex items-center gap-2 rounded-lg border border-[var(--border-subtle)] p-2">{body}</div>
              })}
            </fieldset>
          ) : draft.recipientCountry !== 'PT' && draft.recipientCountry !== 'ES' ? (
            // No service for this country in the client's table: the Linke team quotes it instead.
            <><p className="text-[var(--text-secondary)]">A sua tabela não tem serviço para este país. Pode pedir uma proposta à Linke:</p>
              <LinkoQuoteCard quote={{ country: draft.recipientCountry, postal: draft.recipientPostal, city: draft.recipientCity, weightKg: draft.weightKg,
                volumes: draft.volumesCount, lengthCm: draft.lengthCm, widthCm: draft.widthCm, heightCm: draft.heightCm }} /></>
          ) : <p className="text-[var(--text-secondary)]">{quote.blockedReason || 'Não há serviços disponíveis para este destino.'}</p>}

          {card.kind === 'envio' && options.length > 0 && <>
            <label className="flex cursor-pointer items-start gap-2 text-[var(--text-primary)]">
              <input type="checkbox" checked={checked} onChange={e => setChecked(e.target.checked)} className="mt-0.5 accent-[var(--accent)]" />
              <span>Conferi o destinatário, a morada, o peso{draft.codValue > 0 ? ' e a cobrança' : ''}. Os dados estão corretos.</span>
            </label>
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={() => void emit()} disabled={!checked || !chosen || busy}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3 py-1.5 font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-50">
                {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Printer className="h-3.5 w-3.5" />}{busy ? 'A emitir…' : 'Emitir etiqueta'}
              </button>
              <Link href={formLink} className="rounded-lg border border-[var(--border-subtle)] px-3 py-1.5 font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]">Corrigir no formulário</Link>
            </div>
          </>}
        </>
      )}
      {error && quote && <p role="alert" className="text-[var(--status-critical)]">{error}</p>}
    </div>
  )
}
