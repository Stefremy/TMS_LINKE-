'use client'

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { CalendarDays, Loader2 } from 'lucide-react'
import { requestClientPickupAction } from '@/app/actions/client-pickup-requests'
import { listClientPickupLocationsAction } from '@/app/actions/client-pickup-locations'
import { CTT_PICKUP_PERIODS, CORREOS_PICKUP_PERIODS, type PickupLocation } from '@/lib/client-pickup-requests'
import type { LinkoPickupDraft } from '@/lib/assistant/tools'
import type { LinkoCardDone } from './LinkoShipmentCard'
import { useClientScope } from './ClientScope'

/**
 * Linko's pickup proposal. The client picks the address (main or a saved location, like the Recolhas page) and sends
 * it with the same action as that page. Nothing is requested by Linko himself.
 */
export function LinkoPickupCard({ pickup, done, onDone }: { pickup: LinkoPickupDraft; done?: LinkoCardDone; onDone: (done: LinkoCardDone) => void }) {
  const { client, basePath } = useClientScope()
  const [locations, setLocations] = useState<PickupLocation[]>([])
  const [locationId, setLocationId] = useState('primary')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const requestId = useRef<string | null>(null)

  useEffect(() => {
    if (done) return
    let active = true
    listClientPickupLocationsAction(client.id).then(result => {
      if (!active || !result.success) return
      setLocations(result.locations)
      if (result.defaultLocationId) setLocationId(result.defaultLocationId)
    }, () => undefined)
    return () => { active = false }
  }, [client.id, done])

  const primary = {
    name: client.short_name || client.legal_name || '', contact: client.pickup_contact_name || client.short_name || client.legal_name || '',
    address: client.address || '', postal: client.postal_code || '', city: client.city || '',
    phone: client.pickup_mobile_phone || client.mobile_phone || client.phone || '', email: client.email || '',
  }
  const saved = locations.find(location => location.id === locationId)
  const address = saved ? { name: saved.name, contact: saved.contact, address: saved.address, postal: saved.postal, city: saved.city, phone: saved.phone, email: saved.email } : primary
  const period = (pickup.carrier === 'ctt_expresso' ? CTT_PICKUP_PERIODS : CORREOS_PICKUP_PERIODS)[0]

  const send = async () => {
    if (busy || done) return
    setBusy(true); setError('')
    requestId.current ||= crypto.randomUUID()
    try {
      const result = await requestClientPickupAction({ date: pickup.date, period, carrier: pickup.carrier, volumes: pickup.volumes,
        weightKg: pickup.weightKg, heaviestWeightKg: pickup.heaviestWeightKg, ...address, notes: pickup.notes }, requestId.current, client.id)
      if (!result.success) { setError(result.error); return }
      onDone({ guia: result.request.reference })
    } catch { setError('Não foi possível confirmar o pedido. Veja em Recolhas antes de tentar de novo.') }
    finally { setBusy(false) }
  }

  const row = (label: string, value: string) => value ? <div className="flex gap-2"><dt className="w-20 shrink-0 text-[var(--text-tertiary)]">{label}</dt><dd className="min-w-0 break-words text-[var(--text-primary)]">{value}</dd></div> : null
  return (
    <div className="mt-2 max-w-[94%] space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-bg)] p-3 text-xs">
      <p className="text-sm font-semibold text-[var(--text-primary)]">{done ? 'Pedido de recolha enviado' : 'Confira o pedido de recolha'}</p>
      <dl className="space-y-1">
        {row('Dia', `${pickup.date.split('-').reverse().join('/')} · ${period.replace('-', ' - ')}`)}
        {row('Transportadora', pickup.carrier === 'ctt_expresso' ? 'CTT Expresso' : 'Correos Express')}
        {row('Volumes', `${pickup.volumes} · ${pickup.weightKg} kg${pickup.volumes > 1 ? ` (o mais pesado ${pickup.heaviestWeightKg} kg)` : ''}`)}
        {row('Observações', pickup.notes)}
      </dl>
      {done ? (
        <div className="space-y-2">
          <p className="text-[var(--text-primary)]">Pedido <strong>{done.guia}</strong> enviado à equipa Linke. A equipa confirma o dia com a transportadora.</p>
          <Link href={`${basePath}/recolhas`} className="inline-block rounded-lg border border-[var(--border-subtle)] px-3 py-1.5 font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]">Ver recolhas</Link>
        </div>
      ) : (
        <>
          <label className="block space-y-1 text-[var(--text-tertiary)]">Local de recolha
            <select value={locationId} onChange={e => setLocationId(e.target.value)} disabled={busy}
              className="block w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-bg)] px-2 py-1.5 text-xs text-[var(--text-primary)]">
              <option value="primary">Morada principal de recolha</option>
              {locations.map(location => <option key={location.id} value={location.id}>{location.label} · {location.postal} {location.city}</option>)}
            </select>
          </label>
          <p className="text-[var(--text-secondary)]">{[address.address, [address.postal, address.city].filter(Boolean).join(' '), address.contact, address.phone].filter(Boolean).join(' · ') || 'Sem morada principal: escolha um local ou use a página Recolhas.'}</p>
          <p className="text-[var(--text-tertiary)]">O dia e o período são preferências, sujeitos a confirmação pela equipa e pela transportadora.</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => void send()} disabled={busy}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3 py-1.5 font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-50">
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CalendarDays className="h-3.5 w-3.5" />}{busy ? 'A enviar…' : 'Enviar pedido à Linke'}
            </button>
            <Link href={`${basePath}/recolhas`} className="rounded-lg border border-[var(--border-subtle)] px-3 py-1.5 font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]">Outra morada</Link>
          </div>
          {error && <p role="alert" className="text-[var(--status-critical)]">{error}</p>}
        </>
      )}
    </div>
  )
}
