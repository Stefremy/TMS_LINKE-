'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowLeft, Headset, Loader2, X } from 'lucide-react'
import { ChatThread, chatStamp } from '@/components/client-chat/ChatThread'
import { NewMessagePopup, UnreadBadge } from '@/components/client-chat/NewMessagePopup'
import { useChime } from '@/components/client-chat/useChime'
import { useChatPanel } from '@/components/client-chat/useChatPanel'

type Thread = { clientId: string; clientName: string; lastBody: string; lastAt: string; lastFromClient: boolean; unread: number }

function useInbox(onNew?: (thread: Thread) => void) {
  const [threads, setThreads] = useState<Thread[] | null>(null)
  const [error, setError] = useState('')
  const newest = useRef<string | null>(null) // latest client message seen; null until the first load
  const onNewRef = useRef(onNew)
  useEffect(() => { onNewRef.current = onNew })
  const refresh = useCallback(async () => {
    try {
      const res = await fetch('/api/client-chat?inbox=1', { cache: 'no-store' })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error)
      const list: Thread[] = data.threads
      const latest = list.filter(t => t.lastFromClient).sort((a, b) => b.lastAt.localeCompare(a.lastAt))[0]
      if (latest && newest.current !== null && latest.lastAt > newest.current) onNewRef.current?.(latest)
      if (newest.current === null || (latest && latest.lastAt > newest.current)) newest.current = latest?.lastAt ?? ''
      setThreads(list); setError('')
    } catch (e) { setError(e instanceof Error && e.message ? e.message : 'Não foi possível carregar as conversas.') }
  }, [])
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial fetch; state is set after the network response
    void refresh()
    const timer = setInterval(() => { if (document.visibilityState === 'visible') void refresh() }, 15000)
    return () => clearInterval(timer)
  }, [refresh])
  return { threads, error, refresh }
}

/** Conversations list → thread. Used in the floating bubble and in /ops/mensagens?tab=chat. */
function Inbox({ inbox, active, setActive }: { inbox: ReturnType<typeof useInbox>; active: Thread | null; setActive: (t: Thread | null) => void }) {
  if (active) return (
    <div className="flex min-h-0 flex-1 flex-col">
      <button type="button" onClick={() => { setActive(null); void inbox.refresh() }} className="flex items-center gap-2 border-b border-[var(--border-subtle)] px-4 py-2.5 text-left text-sm font-semibold text-[var(--text-primary)] hover:bg-[var(--surface-muted)]">
        <ArrowLeft className="h-4 w-4" />{active.clientName}
      </button>
      <ChatThread key={active.clientId} clientId={active.clientId} viewerIsClient={false} />
    </div>
  )
  const { threads, error } = inbox
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      {error && <p role="alert" className="m-3 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">{error}</p>}
      {threads === null && !error && <div className="flex justify-center p-6"><Loader2 className="h-5 w-5 animate-spin text-[var(--text-tertiary)]" /></div>}
      {threads?.length === 0 && <p className="p-6 text-center text-sm text-[var(--text-secondary)]">Ainda nenhum cliente escreveu no chat.</p>}
      <ul>
        {threads?.map(t => (
          <li key={t.clientId}>
            <button type="button" onClick={() => setActive(t)} className="flex w-full flex-col gap-0.5 border-b border-[var(--border-subtle)] px-4 py-3 text-left hover:bg-[var(--surface-muted)]">
              <span className="flex items-center justify-between gap-2">
                <span className={`truncate text-sm ${t.unread ? 'font-bold' : 'font-medium'} text-[var(--text-primary)]`}>{t.clientName}</span>
                {t.unread > 0 && <span className="shrink-0 rounded-full bg-[var(--accent)] px-2 py-0.5 text-[11px] font-semibold text-white tabular-nums">{t.unread}</span>}
              </span>
              <span className="truncate text-xs text-[var(--text-secondary)]">{t.lastFromClient ? '' : 'Linke: '}{t.lastBody}</span>
              <span className="text-[11px] text-[var(--text-tertiary)]">{chatStamp(t.lastAt)}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}

export function OpsClientChatInbox() {
  const inbox = useInbox()
  const [active, setActive] = useState<Thread | null>(null)
  return (
    <section className="flex h-[min(640px,calc(100dvh-14rem))] flex-col overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-bg)]">
      <Inbox inbox={inbox} active={active} setActive={setActive} />
    </section>
  )
}

/** Always-on bubble in the ops shell with the number of unread client messages. */
export function OpsClientChatBubble() {
  const chime = useChime()
  const [popup, setPopup] = useState<Thread | null>(null)
  const inbox = useInbox(thread => { chime(); setPopup(thread) })
  const panel = useChatPanel()
  const open = panel.open
  const [active, setActive] = useState<Thread | null>(null)
  const dismiss = useCallback(() => setPopup(null), [])
  const unread = inbox.threads?.reduce((sum, t) => sum + t.unread, 0) ?? 0
  return (
    <div className="fixed right-0 top-1/2 z-50 flex -translate-y-1/2 items-center gap-2 print:hidden">
      {panel.mounted && (
        <section aria-label="Chat clientes" onAnimationEnd={panel.onAnimationEnd} className={`${panel.className} tms-chat-side flex h-[min(600px,calc(100dvh-8rem))] w-[min(400px,calc(100vw-2rem))] flex-col overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-bg)] shadow-2xl`}>
          <header className="flex items-center justify-between border-b border-[var(--border-subtle)] px-4 py-3">
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">Chat clientes</h2>
            <button type="button" onClick={panel.hide} aria-label="Fechar chat" className="rounded-md p-1.5 text-[var(--text-tertiary)] hover:bg-[var(--surface-muted)]"><X className="h-4 w-4" /></button>
          </header>
          <Inbox inbox={inbox} active={active} setActive={setActive} />
        </section>
      )}
      {popup && !open && <NewMessagePopup text={`Nova mensagem · ${popup.clientName}`} onDismiss={dismiss}
        onOpen={() => { panel.show(); setActive(popup); setPopup(null) }} />}
      <button type="button" onClick={() => { panel.toggle(); setPopup(null); void inbox.refresh() }} aria-expanded={open} aria-label={unread ? `Chat clientes, ${unread} mensagens por ler` : 'Chat clientes'}
        className="relative flex w-8 flex-col items-center gap-2 rounded-l-lg bg-[var(--accent)] py-3 text-white shadow-md hover:w-9 hover:bg-[var(--accent-hover)] motion-safe:transition-[width]">
        {open ? <X key="x" className="tms-chat-icon h-4 w-4" /> : <Headset key="h" className="tms-chat-icon h-4 w-4" />}
        <span className="text-[11px] font-semibold tracking-wide [writing-mode:vertical-rl] rotate-180">Clientes</span>
        {unread > 0 && !open && <UnreadBadge count={unread} className="-left-2 -top-2" />}
      </button>
    </div>
  )
}
