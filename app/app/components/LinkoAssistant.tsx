'use client'

import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { MessageCircle, Send, ThumbsDown, ThumbsUp, Users, X } from 'lucide-react'
import { UnreadBadge } from '@/components/client-chat/NewMessagePopup'
import { useChatPanel } from '@/components/client-chat/useChatPanel'
import { useClientScope } from './ClientScope'

type Mood = 'awake' | 'falling' | 'asleep' | 'waking'
type Msg = { role: 'user' | 'assistant'; text: string; id?: string; rating?: 1 | -1 | 0; pending?: boolean }
type Saved = { conversationId: string; messages: Msg[] }

const CLIPS: Record<Mood, { name: string; loop: boolean }> = {
  awake: { name: 'acordado', loop: true },
  falling: { name: 'adormecer', loop: false },
  asleep: { name: 'dormir', loop: true },
  waking: { name: 'acordar', loop: false },
}
const MOODS = Object.keys(CLIPS) as Mood[]
/** Page inactivity before Linko falls asleep. */
const IDLE_MS = 20_000
const SUGGESTIONS = ['Como crio um envio?', 'Como ligo a minha loja Shopify?', 'O que significa "Aguarda Entrada"?']
const storageKey = (clientId: string) => `linko:${clientId}`

/** Linko, the AI assistant mascot of the Área do Cliente. Sleeps when the page is idle and wakes up when clicked. */
export function LinkoAssistant() {
  const { client } = useClientScope()
  const panel = useChatPanel()
  const [mood, setMood] = useState<Mood>('awake')
  const [reduced, setReduced] = useState(false)
  const [hello, setHello] = useState(false)
  const [messages, setMessages] = useState<Msg[]>([])
  const [conversationId, setConversationId] = useState('')
  const [input, setInput] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const videos = useRef<Partial<Record<Mood, HTMLVideoElement | null>>>({})
  const openAfterWake = useRef(false)
  const listRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    const query = window.matchMedia('(prefers-reduced-motion: reduce)')
    const sync = () => setReduced(query.matches)
    sync()
    query.addEventListener('change', sync)
    return () => query.removeEventListener('change', sync)
  }, [])

  // Conversation survives page changes within the browser tab.
  useEffect(() => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(storageKey(client.id)) || 'null') as Saved | null
      // eslint-disable-next-line react-hooks/set-state-in-effect -- restore once from sessionStorage after mount
      if (saved?.messages) { setMessages(saved.messages.filter(m => !m.pending)); setConversationId(saved.conversationId || '') }
      if (!sessionStorage.getItem('linko:hello')) { setHello(true); sessionStorage.setItem('linko:hello', '1') }
    } catch { /* storage unavailable */ }
  }, [client.id])
  useEffect(() => {
    try { sessionStorage.setItem(storageKey(client.id), JSON.stringify({ conversationId, messages: messages.slice(-30) })) } catch { /* storage unavailable */ }
  }, [client.id, conversationId, messages])
  useEffect(() => { if (!hello) return; const t = setTimeout(() => setHello(false), 7000); return () => clearTimeout(t) }, [hello])

  // Falls asleep after a while with no activity on the page, unless the chat is open.
  useEffect(() => {
    if (panel.open || mood !== 'awake') return
    // With reduced motion there is no falling-asleep clip: the still picture just changes.
    const sleep = () => setMood(reduced ? 'asleep' : 'falling')
    let timer = setTimeout(sleep, IDLE_MS)
    const reset = () => { clearTimeout(timer); timer = setTimeout(sleep, IDLE_MS) }
    const events = ['pointermove', 'keydown', 'scroll', 'touchstart'] as const
    events.forEach(e => window.addEventListener(e, reset, { passive: true }))
    return () => { clearTimeout(timer); events.forEach(e => window.removeEventListener(e, reset)) }
  }, [panel.open, mood, reduced])

  // Play the clip of the current mood from its start; the others stay paused underneath.
  useEffect(() => {
    if (reduced) return
    for (const m of MOODS) {
      const video = videos.current[m]
      if (!video) continue
      if (m === mood) { video.currentTime = 0; void video.play().catch(() => {}) } else video.pause()
    }
  }, [mood, reduced])

  const openChat = useCallback(() => {
    window.dispatchEvent(new Event('linke:close-team-chat'))
    panel.show()
    setHello(false)
    setTimeout(() => inputRef.current?.focus(), 250)
  }, [panel])

  // Opening the team chat closes Linko, so the two panels never overlap.
  const hidePanel = panel.hide
  useEffect(() => {
    window.addEventListener('linke:close-linko', hidePanel)
    return () => window.removeEventListener('linke:close-linko', hidePanel)
  }, [hidePanel])

  // Unread messages from the team (the team chat has no button of its own: Linko shows the count).
  const [teamUnread, setTeamUnread] = useState(0)
  useEffect(() => {
    const sync = (e: Event) => setTeamUnread(Number((e as CustomEvent<number>).detail) || 0)
    window.addEventListener('linke:team-unread', sync)
    return () => window.removeEventListener('linke:team-unread', sync)
  }, [])

  const onClipEnded = (m: Mood) => {
    if (m === 'falling') setMood('asleep')
    if (m === 'waking') { setMood('awake'); if (openAfterWake.current) { openAfterWake.current = false; openChat() } }
  }

  const clickLinko = () => {
    if (panel.open) { panel.hide(); return }
    // Unread team messages: the click goes straight to them.
    if (teamUnread > 0) { window.dispatchEvent(new Event('linke:open-team-chat')); return }
    if (mood === 'asleep' || mood === 'falling') {
      if (reduced) { setMood('awake'); openChat(); return }
      openAfterWake.current = true; setMood('waking'); return
    }
    if (mood === 'awake') openChat()
  }

  useEffect(() => { listRef.current?.scrollTo({ top: listRef.current.scrollHeight }) }, [messages, panel.open])

  async function ask(text: string) {
    const question = text.trim()
    if (!question || busy) return
    if (question.length > 1500) { setError('A pergunta é demasiado longa (máximo 1500 caracteres).'); return }
    setError(''); setInput(''); setBusy(true)
    setMessages(list => [...list, { role: 'user', text: question }, { role: 'assistant', text: '', pending: true }])
    const update = (patch: Partial<Msg>) => setMessages(list => list.map((m, i) => i === list.length - 1 ? { ...m, ...patch } : m))
    try {
      const res = await fetch('/api/assistente', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clientId: client.id, conversationId, message: question }),
      })
      if (!res.ok || !res.body) {
        const data = await res.json().catch(() => null) as { error?: string } | null
        throw new Error(data?.error || 'O Linko não conseguiu responder. Tente novamente.')
      }
      setConversationId(res.headers.get('X-Linko-Conversation') || conversationId)
      const id = res.headers.get('X-Linko-Message') || undefined
      const reader = res.body.getReader(), decoder = new TextDecoder()
      let answer = ''
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        answer += decoder.decode(value, { stream: true })
        update({ text: answer })
      }
      update({ text: answer.trim() || 'Desculpe, não consegui responder. Tente reformular a pergunta.', pending: false, id })
    } catch (e) {
      setMessages(list => list.slice(0, -1))
      setError(e instanceof Error ? e.message : 'O Linko não conseguiu responder. Tente novamente.')
    } finally { setBusy(false) }
  }

  const rate = (index: number, rating: 1 | -1) => {
    const msg = messages[index]
    if (!msg?.id) return
    const next = msg.rating === rating ? 0 : rating
    setMessages(list => list.map((m, i) => i === index ? { ...m, rating: next } : m))
    void fetch('/api/assistente', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ messageId: msg.id, rating: next }) }).catch(() => {})
  }

  const handoff = () => {
    if (conversationId) void fetch('/api/assistente', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'handoff', conversationId }) }).catch(() => {})
    panel.hide()
    window.dispatchEvent(new Event('linke:open-team-chat'))
  }

  const sleeping = mood === 'asleep' || mood === 'falling'
  const still = sleeping ? '/linko/linko-dormir.jpg' : '/linko/linko-acordado.jpg'

  return (
    <div className="fixed bottom-20 right-4 z-50 flex flex-col items-end gap-3 print:hidden lg:bottom-6 lg:right-6">
      {panel.mounted && (
        <section aria-label="Linko, assistente virtual" onAnimationEnd={panel.onAnimationEnd}
          className={`${panel.className} flex h-[min(540px,calc(100dvh-14rem))] w-[min(380px,calc(100vw-2rem))] flex-col overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-bg)] shadow-2xl`}>
          <header className="flex items-center gap-3 border-b border-[var(--border-subtle)] px-4 py-3">
            {/* eslint-disable-next-line @next/next/no-img-element -- small static avatar */}
            <img src="/linko/linko-acordado.jpg" alt="" className="h-9 w-9 rounded-full object-cover object-[50%_30%]" />
            <div className="min-w-0 flex-1">
              <h2 className="text-sm font-semibold text-[var(--text-primary)]">Linko</h2>
              <p className="text-xs text-[var(--text-secondary)]">Assistente virtual (IA)</p>
            </div>
            <button type="button" onClick={handoff} className="flex items-center gap-1.5 rounded-md px-2 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-muted)] hover:text-[var(--text-primary)]">
              <Users className="h-3.5 w-3.5" aria-hidden="true" />Falar com a equipa
            </button>
            <button type="button" onClick={panel.hide} aria-label="Fechar o Linko" className="rounded-md p-1.5 text-[var(--text-tertiary)] hover:bg-[var(--surface-muted)]"><X className="h-4 w-4" /></button>
          </header>

          <div ref={listRef} className="flex-1 space-y-3 overflow-y-auto px-4 py-4" aria-live="polite">
            <Bubble role="assistant">Olá! Sou o Linko, o assistente virtual da Linke. Posso ajudar com envios, etiquetas, recolhas, rastreio, faturas e lojas online. Em que posso ajudar?</Bubble>
            {!messages.length && (
              <div className="flex flex-wrap gap-2 pt-1">
                {SUGGESTIONS.map(s => (
                  <button key={s} type="button" onClick={() => void ask(s)} className="rounded-full border border-[var(--border-subtle)] px-3 py-1.5 text-xs text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--text-primary)]">{s}</button>
                ))}
              </div>
            )}
            {messages.map((m, i) => (
              <div key={i} className={m.role === 'user' ? 'flex justify-end' : ''}>
                <Bubble role={m.role}>{m.pending && !m.text ? <Typing /> : m.role === 'assistant' ? <RichText text={m.text} /> : m.text}</Bubble>
                {m.role === 'assistant' && m.id && !m.pending && (
                  <div className="mt-1 flex gap-1 pl-1">
                    <button type="button" aria-label="Resposta útil" aria-pressed={m.rating === 1} onClick={() => rate(i, 1)} className={`rounded p-1 ${m.rating === 1 ? 'text-[var(--accent)]' : 'text-[var(--text-tertiary)] hover:text-[var(--text-primary)]'}`}><ThumbsUp className="h-3.5 w-3.5" /></button>
                    <button type="button" aria-label="Resposta pouco útil" aria-pressed={m.rating === -1} onClick={() => rate(i, -1)} className={`rounded p-1 ${m.rating === -1 ? 'text-[var(--status-critical)]' : 'text-[var(--text-tertiary)] hover:text-[var(--text-primary)]'}`}><ThumbsDown className="h-3.5 w-3.5" /></button>
                  </div>
                )}
              </div>
            ))}
          </div>

          <form className="border-t border-[var(--border-subtle)] px-3 pb-2 pt-3" onSubmit={e => { e.preventDefault(); if (!input.trim()) { setError('Escreva uma pergunta primeiro.'); return } void ask(input) }}>
            <div className="flex items-end gap-2">
              <textarea ref={inputRef} rows={1} value={input} maxLength={1500} placeholder="Como imprimo várias etiquetas?"
                onChange={e => { setInput(e.target.value); setError('') }}
                onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); e.currentTarget.form?.requestSubmit() } }}
                className="max-h-28 min-h-[38px] flex-1 resize-none rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-bg)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none" />
              <button type="submit" disabled={busy} aria-label="Enviar pergunta" className="flex h-[38px] w-[38px] items-center justify-center rounded-lg bg-[var(--accent)] text-white hover:bg-[var(--accent-hover)] disabled:opacity-50"><Send className="h-4 w-4" /></button>
            </div>
            {error && <p role="alert" className="mt-1.5 text-xs text-[var(--status-critical)]">{error}</p>}
            <p className="mt-1.5 text-[11px] text-[var(--text-tertiary)]">O Linko é uma IA e pode enganar-se. Para casos concretos, fale com a equipa.</p>
          </form>
        </section>
      )}

      <div className="relative">
        {hello && !panel.open && !sleeping && (
          <div className="absolute bottom-3 right-[calc(100%+10px)] w-max max-w-[220px] rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-bg)] px-3 py-2 text-xs text-[var(--text-primary)] shadow-lg">
            Olá! Sou o Linko. Precisa de ajuda?
          </div>
        )}
        <button type="button" onClick={clickLinko} aria-expanded={panel.open}
          aria-label={panel.open ? 'Fechar o Linko' : teamUnread > 0 ? `${teamUnread} mensagens novas da equipa Linke` : sleeping ? 'Acordar o Linko, assistente virtual' : 'Abrir o Linko, assistente virtual'}
          title={sleeping ? 'O Linko está a dormir. Clique para o acordar.' : 'Linko, assistente virtual'}
          className="relative block h-[104px] w-[104px] cursor-pointer overflow-hidden rounded-full bg-[#4fb3ac] shadow-lg ring-[3px] ring-[var(--accent)] ring-offset-2 ring-offset-[var(--surface-bg)] transition-transform hover:scale-105 focus-visible:outline-none focus-visible:ring-4">
          {reduced ? (
            // eslint-disable-next-line @next/next/no-img-element -- static frame for reduced motion
            <img src={still} alt="" className="h-full w-full origin-[50%_48%] scale-[1.18] object-cover" />
          ) : MOODS.map(m => (
            <video key={m} ref={el => { videos.current[m] = el }} muted playsInline preload="auto" loop={CLIPS[m].loop}
              autoPlay={m === 'awake'} poster={m === 'awake' ? '/linko/linko-acordado.jpg' : undefined}
              onEnded={() => onClipEnded(m)} aria-hidden="true"
              className={`absolute inset-0 h-full w-full origin-[50%_48%] scale-[1.18] object-cover ${m === mood ? 'opacity-100' : 'opacity-0'}`}>
              <source src={`/linko/linko-${CLIPS[m].name}.webm`} type="video/webm" />
              <source src={`/linko/linko-${CLIPS[m].name}.mp4`} type="video/mp4" />
            </video>
          ))}
        </button>
        {/* Chat badge: says "click to talk" at a glance; outside the button so the circle does not clip it. */}
        <span aria-hidden="true" className="pointer-events-none absolute -right-1 -top-1 flex h-8 w-8 items-center justify-center rounded-full bg-[var(--accent)] text-white shadow-md ring-2 ring-[var(--surface-bg)]">
          {panel.open ? <X className="h-4 w-4" /> : <MessageCircle className="h-4 w-4" />}
        </span>
        {teamUnread > 0 && !panel.open && <UnreadBadge count={teamUnread} />}
        {hello && !panel.open && !sleeping && !teamUnread && <span aria-hidden="true" className="pointer-events-none absolute -right-1 -top-1 h-8 w-8 rounded-full bg-[var(--accent)] opacity-60 motion-safe:animate-ping" />}
      </div>
    </div>
  )
}

function Bubble({ role, children }: { role: 'user' | 'assistant'; children: ReactNode }) {
  return (
    <div className={`max-w-[88%] whitespace-pre-wrap break-words rounded-xl px-3 py-2 text-sm leading-relaxed ${role === 'user'
      ? 'ml-auto bg-[var(--accent)] text-white' : 'bg-[var(--surface-muted)] text-[var(--text-primary)]'}`}>
      {children}
    </div>
  )
}

function Typing() {
  return <span className="inline-flex gap-1 py-1" aria-label="O Linko está a escrever">{[0, 1, 2].map(i => <span key={i} className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--text-tertiary)]" style={{ animationDelay: `${i * 150}ms` }} />)}</span>
}

/** Renders the small Markdown subset Linko uses (**bold**, lists, paragraphs) without injecting HTML. */
function RichText({ text }: { text: string }) {
  const bold = (line: string) => line.split(/(\*\*[^*]+\*\*)/g).map((part, i) =>
    part.startsWith('**') && part.endsWith('**') && part.length > 4 ? <strong key={i}>{part.slice(2, -2)}</strong> : <Fragment key={i}>{part}</Fragment>)
  const blocks: ReactNode[] = []
  let list: { ordered: boolean; items: string[] } | null = null
  const flush = () => {
    if (!list) return
    const items = list.items.map((item, i) => <li key={i}>{bold(item)}</li>)
    blocks.push(list.ordered ? <ol key={blocks.length} className="list-decimal space-y-0.5 pl-5">{items}</ol> : <ul key={blocks.length} className="list-disc space-y-0.5 pl-5">{items}</ul>)
    list = null
  }
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    const ordered = /^\d+[.)]\s+(.*)$/.exec(line), bullet = /^[-*•]\s+(.*)$/.exec(line)
    if (ordered || bullet) {
      const isOrdered = !!ordered
      if (list && list.ordered !== isOrdered) flush()
      if (!list) list = { ordered: isOrdered, items: [] }
      list.items.push((ordered || bullet)![1])
      continue
    }
    flush()
    if (line) blocks.push(<p key={blocks.length}>{bold(line.replace(/^#+\s*/, ''))}</p>)
  }
  flush()
  return <div className="space-y-2 whitespace-normal">{blocks}</div>
}
