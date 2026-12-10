'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { X } from 'lucide-react'
import { ChatThread } from '@/components/client-chat/ChatThread'
import { NewMessagePopup } from '@/components/client-chat/NewMessagePopup'
import { useChime } from '@/components/client-chat/useChime'
import { useChatPanel } from '@/components/client-chat/useChatPanel'
import { useClientScope } from './ClientScope'

/**
 * Chat with the Linke team, on every page of the Área do Cliente. It has no button of its own: Linko
 * ("Falar com a equipa", or a click while the team has unread messages) opens it, and shows the unread count.
 */
export function ClientChatBubble() {
  const { client, isEmployee } = useClientScope()
  const panel = useChatPanel()
  const open = panel.open
  const [unread, setUnread] = useState(0)
  const [popup, setPopup] = useState('')
  const lastUnread = useRef<number | null>(null)
  const chime = useChime()
  const announce = useCallback((text: string) => { chime(); setPopup(text) }, [chime])

  const check = useCallback(async () => {
    const res = await fetch(`/api/client-chat?summary=1&asClient=1&clientId=${encodeURIComponent(client.id)}`, { cache: 'no-store' }).catch(() => null)
    if (!res?.ok) return
    const count: number = (await res.json()).unread ?? 0
    if (lastUnread.current !== null && count > lastUnread.current) announce('Nova mensagem da Linke')
    lastUnread.current = count
    setUnread(count)
  }, [client.id, announce])

  useEffect(() => {
    if (open) return
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial fetch; state is set after the network response
    void check()
    const timer = setInterval(() => { if (document.visibilityState === 'visible') void check() }, 15000)
    return () => clearInterval(timer)
  }, [open, check])

  // Linko's "Falar com a equipa" opens this chat; opening Linko closes it, so the two panels never overlap.
  const { show, hide } = panel
  useEffect(() => {
    const open = () => { show(); setPopup('') }
    window.addEventListener('linke:open-team-chat', open)
    window.addEventListener('linke:close-team-chat', hide)
    return () => { window.removeEventListener('linke:open-team-chat', open); window.removeEventListener('linke:close-team-chat', hide) }
  }, [show, hide])

  useEffect(() => { window.dispatchEvent(new CustomEvent('linke:team-unread', { detail: open ? 0 : unread })) }, [open, unread])

  const dismiss = useCallback(() => setPopup(''), [])
  const openChat = () => { window.dispatchEvent(new Event('linke:close-linko')); show(); setPopup('') }

  return (
    <div className="fixed bottom-[calc(5rem+132px)] left-4 z-50 flex flex-col items-start gap-3 print:hidden lg:bottom-[calc(1.5rem+132px)] lg:left-[16.5rem]">
      {panel.mounted && (
        <section aria-label="Chat com a Linke" onAnimationEnd={panel.onAnimationEnd} className={`${panel.className} flex h-[min(560px,calc(100dvh-16rem))] w-[min(380px,calc(100vw-2rem))] flex-col overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-bg)] shadow-2xl`}>
          <header className="flex items-center justify-between border-b border-[var(--border-subtle)] px-4 py-3">
            <div>
              <h2 className="text-sm font-semibold text-[var(--text-primary)]">{isEmployee ? `Chat · ${client.short_name || 'Cliente'}` : 'Fale com a Linke'}</h2>
              <p className="text-xs text-[var(--text-secondary)]">Respondemos em horário de expediente.</p>
            </div>
            <button type="button" onClick={panel.hide} aria-label="Fechar chat" className="rounded-md p-1.5 text-[var(--text-tertiary)] hover:bg-[var(--surface-muted)]"><X className="h-4 w-4" /></button>
          </header>
          <ChatThread clientId={client.id} viewerIsClient onRead={() => { setUnread(0); lastUnread.current = 0 }} onIncoming={chime} />
        </section>
      )}
      {!open && <NewMessagePopup text={popup} onOpen={openChat} onDismiss={dismiss} />}
    </div>
  )
}

