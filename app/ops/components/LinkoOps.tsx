'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { MessageCircle, Send, ThumbsDown, ThumbsUp, X } from 'lucide-react'
import { useChatPanel } from '@/components/client-chat/useChatPanel'
import { LinkoOpsCard, type OpsCardDone } from './LinkoOpsCards'
import type { OpsCard } from '@/lib/assistant/ops-tools'
import { Bubble, CLIPS, DREAMS, MOODS, RichText, Typing, clipSources, type Mood } from '@/app/app/components/LinkoAssistant'

type Msg = { role: 'user' | 'assistant'; text: string; id?: string; rating?: 1 | -1 | 0; pending?: boolean; cards?: OpsCard[]; done?: Record<number, OpsCardDone> }
/** The server sends the action cards after this character (see /api/ops/assistente). */
const CARD_SEPARATOR = '\u001e'
/** Linko checks again for new things to say while /ops stays open. */
const NOTICE_EVERY_MS = 30 * 60 * 1000
type Notice = { id: string; text: string; ask: string }
const IDLE_MS = 20_000
const RESUME_MS = 24 * 60 * 60 * 1000
const SHORTCUTS = [
  { label: 'Faturas em atraso', ask: 'Que faturas estão em atraso?' },
  { label: 'Envios com problemas', ask: 'Que envios têm incidências ou estão parados?' },
  { label: 'Recolhas pendentes', ask: 'Que recolhas estão pendentes?' },
  { label: 'Lojas com erros', ask: 'Há lojas online com erros na importação ou na atualização das encomendas?' },
]
const lisbonDay = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Lisbon' }).format(new Date())
/** Christmas season (2 Dec – 6 Jan), same as the client Linko. */
/** Linko's button size and the minimum gap to the screen edge, in px. Position saved per browser. */
const W = 120, H = 140, EDGE = 12, POSITION_KEY = 'linko-ops:position'
type Position = { right: number; bottom: number }
const clampPosition = (p: Position): Position => ({
  right: Math.round(Math.min(Math.max(p.right, EDGE), window.innerWidth - W - EDGE)),
  bottom: Math.round(Math.min(Math.max(p.bottom, EDGE), window.innerHeight - H - EDGE)),
})
const isNatal = () => { const d = new Date(), m = d.getMonth() + 1, day = d.getDate(); return (m === 12 && day >= 2) || (m === 1 && day <= 6) }

/** Linko Ops: the internal assistant of /ops. Same mascot as the Área do Cliente; read-only tools for the team. */
export function LinkoOps({ userId }: { userId: string }) {
  const panel = useChatPanel()
  const storageKey = `linko-ops:${userId}`
  const [available, setAvailable] = useState(false)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [mood, setMood] = useState<Mood>('awake')
  const [dream, setDream] = useState<string | null>(null)
  const [reduced, setReduced] = useState(false)
  const [natal] = useState(isNatal)
  const [messages, setMessages] = useState<Msg[]>([])
  const [conversationId, setConversationId] = useState('')
  const [input, setInput] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const videos = useRef<Partial<Record<Mood, HTMLVideoElement | null>>>({})
  const openAfterWake = useRef(false)
  const listRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  // Drag to move, same as the client Linko: null = default corner; a drag of a few px is not a click.
  const [position, setPosition] = useState<Position | null>(null)
  const drag = useRef<{ x: number; y: number; from: Position; moved: boolean } | null>(null)
  const dragged = useRef(false)
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(POSITION_KEY) || 'null') as Position | null
      // eslint-disable-next-line react-hooks/set-state-in-effect -- restore once from localStorage after mount
      if (saved && Number.isFinite(saved.right) && Number.isFinite(saved.bottom)) setPosition(clampPosition(saved))
    } catch { /* storage unavailable */ }
    const fit = () => setPosition(p => p && clampPosition(p))
    window.addEventListener('resize', fit)
    return () => window.removeEventListener('resize', fit)
  }, [])
  const startDrag = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return
    const r = e.currentTarget.getBoundingClientRect()
    drag.current = { x: e.clientX, y: e.clientY, from: { right: window.innerWidth - r.right, bottom: window.innerHeight - r.bottom }, moved: false }
    e.currentTarget.setPointerCapture(e.pointerId)
  }
  const moveDrag = (e: React.PointerEvent<HTMLButtonElement>) => {
    const d = drag.current
    if (!d) return
    const dx = e.clientX - d.x, dy = e.clientY - d.y
    if (!d.moved && Math.hypot(dx, dy) < 6) return
    d.moved = true
    setNotice(null)
    setPosition(clampPosition({ right: d.from.right - dx, bottom: d.from.bottom - dy }))
  }
  const endDrag = () => {
    const d = drag.current
    drag.current = null
    if (!d?.moved) return
    dragged.current = true
    setPosition(p => { try { if (p) localStorage.setItem(POSITION_KEY, JSON.stringify(p)) } catch { /* storage unavailable */ } return p })
  }

  useEffect(() => {
    const query = window.matchMedia('(prefers-reduced-motion: reduce)')
    const sync = () => setReduced(query.matches)
    sync()
    query.addEventListener('change', sync)
    return () => query.removeEventListener('change', sync)
  }, [])

  // Linko speaks first: on opening /ops and every 30 min, the most urgent notice not shown yet (ids change when counts change).
  useEffect(() => {
    let active = true
    const check = () => fetch('/api/ops/assistente').then(r => r.json()).then((d: { available?: boolean; notices?: Notice[] }) => {
      if (!active) return
      setAvailable(d.available === true)
      try {
        const next = (Array.isArray(d.notices) ? d.notices : []).find(n => localStorage.getItem(`linko-ops:aviso:${userId}:${n.id}`) !== '1')
        if (!next) return
        localStorage.setItem(`linko-ops:aviso:${userId}:${next.id}`, '1')
        setTimeout(() => {
          if (!active) return
          setNotice(next)
          setMood(m => m === 'asleep' || m === 'falling' ? 'waking' : m)
        }, 1200)
      } catch { /* storage unavailable */ }
    }, () => {})
    void check()
    const timer = setInterval(check, NOTICE_EVERY_MS)
    return () => { active = false; clearInterval(timer) }
  }, [userId])
  useEffect(() => { if (!notice) return; const t = setTimeout(() => setNotice(null), 25000); return () => clearTimeout(t) }, [notice])

  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) || 'null') as { conversationId: string; messages: Msg[]; savedAt: number } | null
      // eslint-disable-next-line react-hooks/set-state-in-effect -- restore once from localStorage after mount
      if (saved && Date.now() - saved.savedAt < RESUME_MS && lisbonDay() === new Date(saved.savedAt).toLocaleDateString('en-CA', { timeZone: 'Europe/Lisbon' })) { setMessages(saved.messages.filter(m => !m.pending)); setConversationId(saved.conversationId) }
      else localStorage.removeItem(storageKey)
    } catch { /* storage unavailable */ }
  }, [storageKey])
  useEffect(() => {
    if (!messages.length) return
    try { localStorage.setItem(storageKey, JSON.stringify({ conversationId, messages: messages.slice(-30), savedAt: Date.now() })) } catch { /* storage unavailable */ }
  }, [storageKey, conversationId, messages])

  useEffect(() => {
    if (panel.open || mood !== 'awake') return
    const sleep = () => setMood(reduced ? 'asleep' : 'falling')
    let timer = setTimeout(sleep, IDLE_MS)
    const reset = () => { clearTimeout(timer); timer = setTimeout(sleep, IDLE_MS) }
    const events = ['pointermove', 'keydown', 'scroll', 'touchstart'] as const
    events.forEach(e => window.addEventListener(e, reset, { passive: true }))
    return () => { clearTimeout(timer); events.forEach(e => window.removeEventListener(e, reset)) }
  }, [panel.open, mood, reduced])

  useEffect(() => {
    if (reduced) return
    for (const m of MOODS) {
      const video = videos.current[m]
      if (!video) continue
      if (m === mood) { video.currentTime = 0; void video.play().catch(() => {}) } else video.pause()
    }
  }, [mood, reduced, available])

  useEffect(() => {
    if (mood !== 'asleep' || reduced) return
    let timer: ReturnType<typeof setTimeout>, last = ''
    const wait = () => { timer = setTimeout(show, 7_000 + Math.random() * 9_000) }
    const show = () => {
      const options = DREAMS.filter(d => d !== last)
      last = options[Math.floor(Math.random() * options.length)]
      setDream(last)
      timer = setTimeout(() => { setDream(null); wait() }, 2_500)
    }
    wait()
    return () => { clearTimeout(timer); setDream(null) }
  }, [mood, reduced])

  const openChat = useCallback(() => { panel.show(); setTimeout(() => inputRef.current?.focus(), 250) }, [panel])
  const onClipEnded = (m: Mood) => {
    if (m === 'falling') setMood('asleep')
    if (m === 'party') setMood('awake')
    if (m === 'waking') { setMood('awake'); if (openAfterWake.current) { openAfterWake.current = false; openChat() } }
  }
  const clickLinko = () => {
    if (panel.open) { panel.hide(); return }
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
      const res = await fetch('/api/ops/assistente', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ conversationId, message: question }) })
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
        update({ text: answer.split(CARD_SEPARATOR)[0] })
      }
      const [reply, cardJson] = answer.split(CARD_SEPARATOR)
      let cards: OpsCard[] | undefined
      try { cards = cardJson ? (JSON.parse(cardJson) as OpsCard[]).slice(0, 8) : undefined } catch { cards = undefined }
      update({ text: reply.trim() || (cards?.length ? 'Preparei os cartões abaixo para rever.' : 'Não consegui responder. Tente reformular a pergunta.'), pending: false, id, cards })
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
    void fetch('/api/ops/assistente', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ messageId: msg.id, rating: next }) }).catch(() => {})
  }

  if (!available) return null
  const sleeping = mood === 'asleep' || mood === 'falling'
  const still = `/linko/linko-${natal ? 'natal-' : ''}${sleeping ? 'dormir' : 'acordado'}.png`

  // Once moved, the chat opens toward the side of the screen with more room.
  const onLeft = position ? position.right > window.innerWidth / 2 - W / 2 : false
  const onTop = position ? position.bottom > window.innerHeight / 2 - H / 2 : false
  const placement = position ? {
    ...(onLeft ? { left: window.innerWidth - position.right - W } : { right: position.right }),
    ...(onTop ? { top: window.innerHeight - position.bottom - H } : { bottom: position.bottom }),
  } : undefined

  return (
    <div style={placement} className={`fixed z-40 flex gap-3 print:hidden ${onTop ? 'flex-col-reverse' : 'flex-col'} ${position
      ? (onLeft ? 'items-start' : 'items-end') : 'bottom-20 left-4 items-start lg:bottom-6 lg:left-auto lg:right-24 lg:items-end'}`}>
      {panel.mounted && (
        <section aria-label="Linko Ops, assistente interno" onAnimationEnd={panel.onAnimationEnd}
          className={`${panel.className} flex h-[min(560px,calc(100dvh-12rem))] w-[min(420px,calc(100vw-2rem))] flex-col overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-bg)] shadow-2xl`}>
          <header className="flex items-center gap-3 border-b border-[var(--border-subtle)] px-4 py-3">
            {/* eslint-disable-next-line @next/next/no-img-element -- small static avatar */}
            <img src="/linko/linko-acordado.jpg" alt="" className="h-9 w-9 rounded-full object-cover object-[50%_30%]" />
            <div className="min-w-0 flex-1">
              <h2 className="text-sm font-semibold text-[var(--text-primary)]">Linko Ops</h2>
              <p className="text-xs text-[var(--text-secondary)]">Assistente interno (IA), só leitura</p>
            </div>
            <button type="button" onClick={panel.hide} aria-label="Fechar o Linko Ops" className="rounded-md p-1.5 text-[var(--text-tertiary)] hover:bg-[var(--surface-muted)]"><X className="h-4 w-4" /></button>
          </header>
          <div ref={listRef} className="flex-1 space-y-3 overflow-y-auto px-4 py-4" aria-live="polite">
            <Bubble role="assistant">Olá! Sou o Linko Ops. Posso procurar envios, ver faturas em atraso, recolhas pendentes, lojas sem sincronizar e analisar clientes. O que precisa?</Bubble>
            {!messages.length && (
              <div className="flex flex-wrap gap-2 pt-1">
                {SHORTCUTS.map(s => <button key={s.label} type="button" onClick={() => void ask(s.ask)} className="rounded-full border border-[var(--border-subtle)] px-3 py-1.5 text-xs text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--text-primary)]">{s.label}</button>)}
              </div>
            )}
            {messages.map((m, i) => (
              <div key={i} className={m.role === 'user' ? 'flex justify-end' : ''}>
                <Bubble role={m.role}>{m.pending && !m.text ? <Typing /> : m.role === 'assistant' ? <RichText text={m.text} linkPrefix="/ops/" /> : m.text}</Bubble>
                {m.cards?.map((card, j) => <LinkoOpsCard key={j} card={card} done={m.done?.[j]}
                  onDone={done => setMessages(list => list.map((x, k) => k === i ? { ...x, done: { ...x.done, [j]: done } } : x))} />)}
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
              <textarea ref={inputRef} rows={1} value={input} maxLength={1500} placeholder="Quem são os clientes com mais devoluções?"
                onChange={e => { setInput(e.target.value); setError('') }}
                onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); e.currentTarget.form?.requestSubmit() } }}
                className="max-h-28 min-h-[38px] flex-1 resize-none rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-bg)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none" />
              <button type="submit" disabled={busy} aria-label="Enviar pergunta" className="flex h-[38px] w-[38px] items-center justify-center rounded-lg bg-[var(--accent)] text-white hover:bg-[var(--accent-hover)] disabled:opacity-50"><Send className="h-4 w-4" /></button>
            </div>
            {error && <p role="alert" className="mt-1.5 text-xs text-[var(--status-critical)]">{error}</p>}
            <p className="mt-1.5 text-[11px] text-[var(--text-tertiary)]">IA: confirme os números importantes no TMS antes de agir. Valores sem IVA.</p>
          </form>
        </section>
      )}

      <div className="relative">
        {notice && !panel.open && (
          <button type="button" onClick={() => { const q = notice.ask; setNotice(null); openChat(); void ask(q) }}
            className={`absolute bottom-3 w-max ${position ? (onLeft ? 'left-[calc(100%+10px)]' : 'right-[calc(100%+10px)]') : 'left-[calc(100%+10px)] lg:left-auto lg:right-[calc(100%+10px)]'} max-w-[260px] rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-bg)] px-3 py-2 text-left text-xs text-[var(--text-primary)] shadow-lg`}>
            {notice.text}
            <span className="mt-1 block font-semibold text-[var(--accent)]">Ver com o Linko →</span>
          </button>
        )}
        <button type="button" onClick={() => { if (dragged.current) { dragged.current = false; return } clickLinko() }} aria-expanded={panel.open}
          onPointerDown={startDrag} onPointerMove={moveDrag} onPointerUp={endDrag} onPointerCancel={endDrag} onDragStart={e => e.preventDefault()}
          title="Linko Ops. Arraste para mudar de sítio."
          aria-label={panel.open ? 'Fechar o Linko Ops' : sleeping ? 'Acordar o Linko Ops' : 'Abrir o Linko Ops'}
          className="relative block h-[140px] w-[120px] cursor-pointer touch-none select-none rounded-2xl drop-shadow-[0_6px_10px_rgba(0,0,0,0.25)] transition-transform hover:scale-105 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[var(--accent)]">
          {reduced ? (
            // eslint-disable-next-line @next/next/no-img-element -- static frame for reduced motion
            <img src={still} alt="" className="h-full w-full object-contain" />
          ) : MOODS.filter(m => m !== 'party').map(m => (
            <video key={`${m}-${natal}`} ref={el => { videos.current[m] = el }} muted playsInline preload="auto" loop={CLIPS[m].loop}
              autoPlay={m === 'awake'} poster={m === 'awake' ? still : undefined} onEnded={() => onClipEnded(m)} aria-hidden="true"
              className={`absolute inset-0 h-full w-full object-contain ${m === mood ? 'opacity-100' : 'opacity-0'}`}>
              {clipSources(CLIPS[m].name, natal).mov && <source src={`/linko/linko-${clipSources(CLIPS[m].name, natal).mov}.mov`} type='video/quicktime; codecs="hvc1"' />}
              <source src={`/linko/linko-${clipSources(CLIPS[m].name, natal).webm}.webm`} type="video/webm" />
            </video>
          ))}
          {mood === 'asleep' && !reduced && DREAMS.map(d => (
            // eslint-disable-next-line @next/next/no-img-element -- small transparent overlay, same frame as the video
            <img key={d} src={`/linko/sonhos/${d}.png`} alt="" aria-hidden="true" className={`pointer-events-none absolute inset-0 h-full w-full object-contain transition-opacity duration-700 ${dream === d ? 'opacity-100' : 'opacity-0'}`} />
          ))}
        </button>
        <span aria-hidden="true" className="pointer-events-none absolute -bottom-1 -right-1 flex h-8 w-8 items-center justify-center rounded-full bg-[var(--accent)] text-white shadow-md ring-2 ring-[var(--surface-bg)]">
          {panel.open ? <X className="h-4 w-4" /> : <MessageCircle className="h-4 w-4" />}
        </span>
      </div>
    </div>
  )
}
