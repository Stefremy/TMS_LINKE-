'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { Loader2, Send, Smile } from 'lucide-react'

type ChatMessage = { id: string; from_client: boolean; author_name: string; body: string; created_at: string; read_at: string | null }
const EMOJIS = ['😀','😊','😂','🙂','😉','😍','🙏','👍','👌','👏','💪','🙌','🎉','❤️','✅','❌','⚠️','⏰','📦','🚚','📍','📞','💶','🤔']
export const chatStamp = (value: string) => new Date(value).toLocaleString('pt-PT', { weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })

/** One store's conversation with Linke. `viewerIsClient` decides which side is "mine". */
export function ChatThread({ clientId, viewerIsClient, onRead, onIncoming }: { clientId: string; viewerIsClient: boolean; onRead?: () => void; onIncoming?: () => void }) {
  const [messages, setMessages] = useState<ChatMessage[] | null>(null)
  const [draft, setDraft] = useState('')
  const [error, setError] = useState('')
  const [sending, setSending] = useState(false)
  const requestId = useRef<string | null>(null) // kept across retries so a lost response never duplicates the message
  const onReadRef = useRef(onRead)
  const onIncomingRef = useRef(onIncoming)
  useEffect(() => { onReadRef.current = onRead; onIncomingRef.current = onIncoming })
  const seen = useRef<Set<string> | null>(null) // null until the first load, so history never counts as new
  const [emojiOpen, setEmojiOpen] = useState(false)
  const input = useRef<HTMLTextAreaElement>(null)
  const end = useRef<HTMLDivElement>(null)

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/client-chat?clientId=${encodeURIComponent(clientId)}${viewerIsClient ? '&asClient=1' : ''}`, { cache: 'no-store' })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error)
      const list: ChatMessage[] = data.messages
      if (seen.current && list.some(m => m.from_client !== viewerIsClient && !seen.current!.has(m.id))) onIncomingRef.current?.()
      seen.current = new Set(list.map(m => m.id))
      setMessages(list); setError(''); onReadRef.current?.()
    } catch (e) { setError(e instanceof Error && e.message ? e.message : 'Não foi possível carregar a conversa.') }
  }, [clientId, viewerIsClient])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial fetch; state is set after the network response
    void load()
    const timer = setInterval(() => { if (document.visibilityState === 'visible') void load() }, 15000)
    return () => clearInterval(timer)
  }, [load])
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }) }, [messages?.length])

  const addEmoji = (emoji: string) => {
    const el = input.current, at = el?.selectionStart ?? draft.length, to = el?.selectionEnd ?? at
    setDraft(draft.slice(0, at) + emoji + draft.slice(to)); requestId.current = null; setEmojiOpen(false)
    requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(at + emoji.length, at + emoji.length) })
  }

  const send = async () => {
    const body = draft.trim()
    if (!body || sending) return
    setSending(true); setError('')
    requestId.current ??= crypto.randomUUID()
    try {
      const res = await fetch('/api/client-chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ clientId, body, requestId: requestId.current, asClient: viewerIsClient }) })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error)
      requestId.current = null; setDraft('')
      setMessages(prev => prev?.some(m => m.id === data.message.id) ? prev : [...(prev ?? []), data.message])
    } catch (e) { setError(e instanceof Error && e.message ? e.message : 'Não foi possível enviar a mensagem.') }
    finally { setSending(false) }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4" aria-live="polite">
        {messages === null && !error && <div className="flex justify-center p-6"><Loader2 className="h-5 w-5 animate-spin text-[var(--text-tertiary)]" /></div>}
        {messages?.length === 0 && <p className="p-6 text-center text-sm text-[var(--text-secondary)]">{viewerIsClient ? 'Escreva a sua mensagem. A equipa Linke responde por aqui.' : 'Ainda sem mensagens.'}</p>}
        {messages?.map(m => {
          const mine = m.from_client === viewerIsClient
          return (
            <div key={m.id} className={`flex flex-col ${mine ? 'items-end' : 'items-start'}`}>
              <div className={`max-w-[85%] whitespace-pre-line break-words rounded-2xl px-3 py-2 text-sm ${mine ? 'bg-[var(--accent)] text-white' : 'bg-[var(--surface-muted)] text-[var(--text-primary)]'}`}>{m.body}</div>
              <span className="mt-1 text-[11px] text-[var(--text-tertiary)]">{m.from_client ? m.author_name : `Linke · ${m.author_name}`} · {chatStamp(m.created_at)}{mine && m.read_at ? ' · Lida' : ''}</span>
            </div>
          )
        })}
        <div ref={end} />
      </div>
      {error && <p role="alert" className="mx-3 mb-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">{error}</p>}
      {emojiOpen && (
        <div role="group" aria-label="Emojis" className="mx-3 mb-2 grid grid-cols-8 gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--surface-bg)] p-2 shadow-sm">
          {EMOJIS.map(emoji => <button key={emoji} type="button" onClick={() => addEmoji(emoji)} aria-label={`Inserir ${emoji}`} className="rounded p-1 text-lg leading-none hover:bg-[var(--surface-muted)]">{emoji}</button>)}
        </div>
      )}
      <form className="flex items-end gap-2 border-t border-[var(--border-subtle)] p-3" onSubmit={e => { e.preventDefault(); void send() }}>
        <button type="button" onClick={() => setEmojiOpen(o => !o)} aria-expanded={emojiOpen} aria-label="Emojis"
          className="flex h-10 w-9 shrink-0 items-center justify-center rounded-md text-[var(--text-secondary)] hover:bg-[var(--surface-muted)] hover:text-[var(--text-primary)]"><Smile className="h-5 w-5" /></button>
        <textarea ref={input} value={draft} onChange={e => { setDraft(e.target.value); requestId.current = null }} rows={2} maxLength={4000} aria-label="Mensagem"
          placeholder="Escreva uma mensagem…" onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send() } }}
          className="min-h-[2.5rem] flex-1 resize-none rounded-md border border-[var(--border-subtle)] bg-[var(--surface-bg)] px-3 py-2 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--accent)]" />
        <button type="submit" disabled={sending || !draft.trim()} aria-label="Enviar"
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md bg-[var(--accent)] text-white hover:bg-[var(--accent-hover)] disabled:opacity-50">
          {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
        </button>
      </form>
    </div>
  )
}
