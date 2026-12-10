'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { MessageCircle, X } from 'lucide-react'
import { ChatThread } from '@/components/client-chat/ChatThread'
import { NewMessagePopup, UnreadBadge } from '@/components/client-chat/NewMessagePopup'
import { useChime } from '@/components/client-chat/useChime'
import { useChatPanel } from '@/components/client-chat/useChatPanel'
import { useClientScope } from './ClientScope'

/** Floating chat with the Linke team, on every page of the Área do Cliente. */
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

  const dismiss = useCallback(() => setPopup(''), [])
  const toggle = () => { if (!panel.open) window.dispatchEvent(new Event('linke:close-linko')); panel.toggle(); setPopup('') }

  return (
    <div className="fixed bottom-20 right-4 z-50 flex flex-col items-end gap-3 print:hidden lg:bottom-6 lg:right-6">
      {panel.mounted && (
        <section aria-label="Chat com a Linke" onAnimationEnd={panel.onAnimationEnd} className={`${panel.className} flex h-[min(560px,calc(100dvh-8rem))] w-[min(380px,calc(100vw-2rem))] flex-col overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-bg)] shadow-2xl`}>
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
      {!open && <NewMessagePopup text={popup} onOpen={toggle} onDismiss={dismiss} />}
      <button type="button" onClick={toggle} aria-expanded={open} aria-label={unread ? `Chat com a Linke, ${unread} mensagens novas` : 'Chat com a Linke'}
        className="relative flex h-14 w-14 items-center justify-center rounded-full bg-[var(--accent)] text-white shadow-lg hover:bg-[var(--accent-hover)]">
        {open ? <X key="x" className="tms-chat-icon h-6 w-6" /> : <MessageCircle key="m" className="tms-chat-icon h-6 w-6" />}
        {unread > 0 && !open && <UnreadBadge count={unread} />}
      </button>
    </div>
  )
}

