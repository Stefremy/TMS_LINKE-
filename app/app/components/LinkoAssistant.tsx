'use client'

import Link from 'next/link'
import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { MessageCircle, Send, ThumbsDown, ThumbsUp, Users, X } from 'lucide-react'
import { UnreadBadge } from '@/components/client-chat/NewMessagePopup'
import { useChatPanel } from '@/components/client-chat/useChatPanel'
import { useClientScope } from './ClientScope'
import { LinkoShipmentCard, type LinkoCardDone } from './LinkoShipmentCard'
import { LinkoPickupCard } from './LinkoPickupCard'
import { LinkoQuoteCard } from './LinkoQuoteCard'
import { LinkoCancelCard } from './LinkoCancelCard'
import type { LinkoCard } from '@/lib/assistant/tools'

export type Mood = 'awake' | 'falling' | 'asleep' | 'waking' | 'party'
type Msg = { role: 'user' | 'assistant'; text: string; id?: string; rating?: 1 | -1 | 0; pending?: boolean; card?: LinkoCard; done?: LinkoCardDone }
/** The server sends a draft-shipment / price card after this character (see /api/assistente). */
const CARD_SEPARATOR = '\u001e'
type Saved = { conversationId: string; messages: Msg[]; savedAt?: number }
/** Coming back within this time continues the last conversation; after it, Linko starts fresh. */
const RESUME_MS = 24 * 60 * 60 * 1000

export const CLIPS: Record<Mood, { name: string; loop: boolean }> = {
  awake: { name: 'acordado', loop: true },
  falling: { name: 'adormecer', loop: false },
  asleep: { name: 'dormir', loop: true },
  waking: { name: 'acordar', loop: false },
  party: { name: 'festa', loop: false },
}
/** Clips that already have a Safari (HEVC-alpha) .mov. A newer clip falls back to the closest one until its .mov is added
 *  (scripts/linko-mov.sh, run on a Mac): Safari then shows Linko without the hat or confetti, never a black box. */
const MOV = new Set(['acordado', 'adormecer', 'dormir', 'acordar', 'festa', 'natal-acordado', 'natal-adormecer', 'natal-dormir', 'natal-acordar', 'natal-festa'])
const MOV_FALLBACK: Record<string, string> = { festa: 'acordado' }
export function clipSources(name: string, natal: boolean) {
  const full = natal ? `natal-${name}` : name
  return { mov: [full, name, MOV_FALLBACK[name]].find(n => n && MOV.has(n)), webm: full }
}
/** From /api/assistente (GET): season, milestone to celebrate, last shipment to dream about, proactive notices. */
type Extras = { season: 'natal' | null; milestone: { n: number; day: string } | null; dream: { guia: string; localidade: string } | null
  notices: { id: string; text: string; ask: string }[] }
type Bubble = { kind: 'party' | 'notice'; text: string; ask?: string }
const seenKey = (clientId: string, what: string) => `linko:visto:${clientId}:${what}`
const seen = (key: string) => { try { return localStorage.getItem(key) === '1' } catch { return true } }
const markSeen = (key: string) => { try { localStorage.setItem(key, '1') } catch { /* storage unavailable */ } }
/** «100.º», «1000.º», «10 000.º» as written in Portugal; the first one has its own words. */
export function milestoneText(n: number, name: string) {
  const who = name ? `, ${name}` : ''
  return n === 1 ? `Parabéns pelo primeiro envio com a Linke${who}! 🎉` : `Parabéns${who}! É o seu ${n.toLocaleString('pt-PT')}.º envio com a Linke. 🎉`
}
export const MOODS = Object.keys(CLIPS) as Mood[]
/** While asleep he shows zZz; now and then one dream appears (never the same twice in a row). */
export const DREAMS = ['osso', 'gato', 'peixe', 'frango', 'encomenda', 'camiao']
/** Christmas season (2 Dec – 6 Jan): presents and a tree join the dreams. 'envio' is the client's own last shipment (named in a balloon). */
const CHRISTMAS_DREAMS = ['presente', 'arvore']
const DREAM_EVERY_MS: [number, number] = [7_000, 16_000]
const DREAM_SHOW_MS = 2_500
/** Page inactivity before Linko falls asleep. */
const IDLE_MS = 20_000
/** Shortcuts on the greeting, each shown only when its capability is on (Ops › Configurações › Linko). */
const SHORTCUTS = [
  { label: 'Criar envio', ask: 'Quero criar um envio.', capability: 'criar_envio' },
  { label: 'Pedir recolha', ask: 'Quero pedir uma recolha.', capability: 'pedir_recolha' },
  { label: 'Onde está o meu envio?', ask: 'Onde está o meu envio?', capability: 'envios' },
  { label: 'Simular preço', ask: 'Quanto custa enviar uma encomenda?', capability: 'simular_preco' },
  { label: 'Faturas em dívida', ask: 'Tenho faturas em dívida?', capability: 'faturas' },
  { label: 'Reembolsos', ask: 'Quanto tenho disponível em reembolsos?', capability: 'reembolsos' },
]
const storageKey = (clientId: string) => `linko:${clientId}`
/** Linko's button size and the minimum gap to the screen edge, in px. */
const SIZE = 120, EDGE = 12
const POSITION_KEY = 'linko:position'
/** Phones only: Linko tucked away into a small avatar button. */
const TUCKED_KEY = 'linko:tucked'
type Position = { right: number; bottom: number }
/** Keeps the button fully on screen (also after the window is resized). */
const clampPosition = (p: Position): Position => ({
  right: Math.round(Math.min(Math.max(p.right, EDGE), window.innerWidth - SIZE - EDGE)),
  bottom: Math.round(Math.min(Math.max(p.bottom, EDGE), window.innerHeight - SIZE - EDGE)),
})

/** First name of the store's manager ("Gestor / Responsável da Loja"), else the store name. Staff viewing a store get the store name. */
export function linkoGreetingName(client: { manager_name?: string; short_name?: string; legal_name?: string }, isEmployee: boolean) {
  const first = isEmployee ? '' : (client.manager_name || '').trim().split(/\s+/)[0].replace(/[^\p{L}'-]/gu, '')
  if (first.length > 1) return first.charAt(0).toLocaleUpperCase('pt-PT') + first.slice(1).toLocaleLowerCase('pt-PT')
  return (client.short_name || client.legal_name || '').trim().slice(0, 40)
}

/** Linko, the AI assistant mascot of the Área do Cliente. Sleeps when the page is idle and wakes up when clicked. */
export function LinkoAssistant() {
  const { client, isEmployee } = useClientScope()
  const greetName = linkoGreetingName(client, isEmployee)
  const hi = greetName ? `Olá, ${greetName}!` : 'Olá!'
  const panel = useChatPanel()
  const [mood, setMood] = useState<Mood>('awake')
  const [dream, setDream] = useState<string | null>(null)
  const [reduced, setReduced] = useState(false)
  const [hello, setHello] = useState(false)
  const [extras, setExtras] = useState<Extras | null>(null)
  const [bubble, setBubble] = useState<Bubble | null>(null)
  const natal = extras?.season === 'natal'
  const [messages, setMessages] = useState<Msg[]>([])
  const [conversationId, setConversationId] = useState('')
  const [input, setInput] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const videos = useRef<Partial<Record<Mood, HTMLVideoElement | null>>>({})
  const openAfterWake = useRef(false)
  const listRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  // Drag to move: null = default corner. A drag of a few px is not a click.
  const [position, setPosition] = useState<Position | null>(null)
  const drag = useRef<{ x: number; y: number; from: Position; moved: boolean } | null>(null)
  const dragged = useRef(false)
  const [tucked, setTucked] = useState(false)
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- restore once from localStorage after mount
    try { setTucked(localStorage.getItem(TUCKED_KEY) === '1') } catch { /* storage unavailable */ }
  }, [])
  const tuck = (value: boolean) => {
    setTucked(value)
    try { if (value) localStorage.setItem(TUCKED_KEY, '1'); else localStorage.removeItem(TUCKED_KEY) } catch { /* storage unavailable */ }
  }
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

  // The conversation survives page changes, closed tabs and new visits for 24 h after the last message.
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey(client.id)) || 'null') as Saved | null
      const fresh = saved?.messages && Date.now() - (saved.savedAt || 0) < RESUME_MS
      // eslint-disable-next-line react-hooks/set-state-in-effect -- restore once from localStorage after mount
      if (fresh) { setMessages(saved.messages.filter(m => !m.pending)); setConversationId(saved.conversationId || '') }
      else localStorage.removeItem(storageKey(client.id))
      if (!sessionStorage.getItem('linko:hello')) { setHello(true); sessionStorage.setItem('linko:hello', '1') }
    } catch { /* storage unavailable */ }
  }, [client.id])
  useEffect(() => {
    if (!messages.length) return
    try { localStorage.setItem(storageKey(client.id), JSON.stringify({ conversationId, messages: messages.slice(-30), savedAt: Date.now() })) } catch { /* storage unavailable */ }
  }, [client.id, conversationId, messages])
  useEffect(() => { if (!hello) return; const t = setTimeout(() => setHello(false), 7000); return () => clearTimeout(t) }, [hello])

  // Once per page load, when the server answers: a milestone party first, else one proactive notice not seen before.
  const greeted = useRef(false)
  useEffect(() => {
    if (!extras || greeted.current) return
    greeted.current = true
    const m = extras.milestone, partyKey = m ? seenKey(client.id, `marco:${m.n}`) : ''
    const notice = extras.notices.find(n => !seen(seenKey(client.id, `aviso:${n.id}`)))
    const t = setTimeout(() => {
      if (m && !seen(partyKey)) {
        markSeen(partyKey); setHello(false)
        setBubble({ kind: 'party', text: milestoneText(m.n, greetName) })
        setMood(current => current === 'awake' && !reduced ? 'party' : current)
      } else if (notice) {
        markSeen(seenKey(client.id, `aviso:${notice.id}`)); setHello(false)
        setBubble({ kind: 'notice', text: notice.text, ask: notice.ask })
      }
    }, 1200)
    return () => clearTimeout(t)
  }, [extras, client.id, greetName, reduced])
  useEffect(() => { if (!bubble) return; const t = setTimeout(() => setBubble(null), bubble.kind === 'party' ? 9000 : 15000); return () => clearTimeout(t) }, [bubble])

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

  // Off for this client (paused, not in the pilot, or monthly budget reached): Linko is not shown at all, only a
  // plain button to the team chat. Unknown until the server answers, so Linko never flashes for clients without access.
  const [available, setAvailable] = useState<boolean | null>(null)
  const [capabilities, setCapabilities] = useState<string[]>([])
  useEffect(() => {
    let active = true
    fetch(`/api/assistente?clientId=${encodeURIComponent(client.id)}`).then(r => r.json()).then((d: { available?: boolean; capabilities?: string[]; extras?: Extras }) => {
      if (!active) return
      setAvailable(d.available === true); setCapabilities(Array.isArray(d.capabilities) ? d.capabilities : [])
      setExtras(d.extras && typeof d.extras === 'object' ? { ...d.extras, notices: Array.isArray(d.extras.notices) ? d.extras.notices : [] } : null)
    }, () => { if (active) setAvailable(false) })
    return () => { active = false }
  }, [client.id])

  const onClipEnded = (m: Mood) => {
    if (m === 'falling') setMood('asleep')
    if (m === 'party') setMood('awake')
    if (m === 'waking') { setMood('awake'); if (openAfterWake.current) { openAfterWake.current = false; openChat() } }
  }

  const clickLinko = () => {
    if (panel.open) { panel.hide(); return }
    // Unread team messages: the click goes straight to them.
    if (teamUnread > 0 || !available) { window.dispatchEvent(new Event('linke:open-team-chat')); return }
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
        update({ text: answer.split(CARD_SEPARATOR)[0] })
      }
      const [reply, cardJson] = answer.split(CARD_SEPARATOR)
      let card: LinkoCard | undefined
      try { card = cardJson ? JSON.parse(cardJson) as LinkoCard : undefined } catch { card = undefined }
      update({ text: reply.trim() || (card ? 'Confira os dados no cartão abaixo.' : 'Desculpe, não consegui responder. Tente reformular a pergunta.'), pending: false, id, card })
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

  // Random dreams while fully asleep: a pause of 7–16 s, one dream for 2.5 s, repeat.
  useEffect(() => {
    if (mood !== 'asleep' || reduced) return
    let timer: ReturnType<typeof setTimeout>, last = ''
    const wait = () => { timer = setTimeout(show, DREAM_EVERY_MS[0] + Math.random() * (DREAM_EVERY_MS[1] - DREAM_EVERY_MS[0])) }
    const show = () => {
      const all = [...DREAMS, ...(natal ? CHRISTMAS_DREAMS : []), ...(extras?.dream ? ['envio', 'envio'] : [])]
      const options = all.filter(d => d !== last)
      last = options[Math.floor(Math.random() * options.length)]
      setDream(last)
      timer = setTimeout(() => { setDream(null); wait() }, DREAM_SHOW_MS)
    }
    wait()
    return () => { clearTimeout(timer); setDream(null) }
  }, [mood, reduced, natal, extras?.dream])

  const sleeping = mood === 'asleep' || mood === 'falling'
  const still = `/linko/linko-${natal ? 'natal-' : ''}${sleeping ? 'dormir' : 'acordado'}.png`

  // Once moved, the chat opens toward the side of the screen with more room.
  // Default corner: bottom-right.
  const onLeft = position ? position.right > (typeof window === 'undefined' ? 0 : window.innerWidth / 2) - SIZE / 2 : false
  const onTop = position ? position.bottom > (typeof window === 'undefined' ? 0 : window.innerHeight / 2) - SIZE / 2 : false
  const placement = position && typeof window !== 'undefined' ? {
    ...(onLeft ? { left: window.innerWidth - position.right - SIZE } : { right: position.right }),
    ...(onTop ? { top: window.innerHeight - position.bottom - SIZE } : { bottom: position.bottom }),
  } : undefined

  if (available === null) return null
  if (!available) return (
    <div className="fixed bottom-20 right-4 z-50 print:hidden lg:bottom-6 lg:right-6">
      <button type="button" onClick={() => window.dispatchEvent(new Event('linke:open-team-chat'))}
        aria-label={teamUnread > 0 ? `${teamUnread} mensagens novas da equipa Linke` : 'Falar com a equipa Linke'} title="Falar com a equipa Linke"
        className="relative flex h-14 w-14 items-center justify-center rounded-full bg-[var(--accent)] text-white shadow-lg transition-transform hover:scale-105 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[var(--accent)]/40">
        <MessageCircle className="h-6 w-6" aria-hidden="true" />
        {teamUnread > 0 && <UnreadBadge count={teamUnread} className="-right-1 -top-1" />}
      </button>
    </div>
  )

  return (<>
    {/* Tucked on phones: a small tab on the right edge, where it covers no buttons; the dragged position does not apply. */}
    {tucked && !panel.open && (
      <button type="button" onClick={() => tuck(false)} aria-label={teamUnread > 0 ? `Mostrar o Linko: ${teamUnread} mensagens novas da equipa Linke` : 'Mostrar o Linko'} title="Mostrar o Linko"
        className="fixed right-0 top-1/2 z-50 flex h-14 w-8 -translate-y-1/2 items-center justify-start overflow-visible rounded-l-full bg-[var(--accent)] pl-1 shadow-lg focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[var(--accent)]/40 print:hidden lg:hidden">
        {/* eslint-disable-next-line @next/next/no-img-element -- small static avatar */}
        <img src="/linko/linko-acordado.jpg" alt="" className="h-6 w-6 rounded-full object-cover object-[50%_30%] ring-2 ring-white" />
        {teamUnread > 0 && <UnreadBadge count={teamUnread} className="-left-2 -top-2" />}
      </button>
    )}
    <div style={placement} className={`fixed z-50 flex gap-3 print:hidden ${onTop ? 'flex-col-reverse' : 'flex-col'} ${onLeft ? 'items-start' : 'items-end'} ${position ? '' : 'bottom-20 right-4 lg:bottom-6 lg:right-6'}`}>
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
            <Bubble role="assistant">{hi} Sou o Linko, o assistente virtual da Linke. Posso ajudar com envios, etiquetas, recolhas, rastreio, faturas e lojas online. Em que posso ajudar?</Bubble>
            {!messages.length && (
              <div className="flex flex-wrap gap-2 pt-1">
                {SHORTCUTS.filter(s => capabilities.includes(s.capability)).map(s => (
                  <button key={s.label} type="button" onClick={() => void ask(s.ask)} className="rounded-full border border-[var(--border-subtle)] px-3 py-1.5 text-xs text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--text-primary)]">{s.label}</button>
                ))}
              </div>
            )}
            {messages.map((m, i) => (
              <div key={i} className={m.role === 'user' ? 'flex justify-end' : ''}>
                <Bubble role={m.role}>{m.pending && !m.text ? <Typing /> : m.role === 'assistant' ? <RichText text={m.text} /> : m.text}</Bubble>
                {m.card && (m.card.kind === 'internacional' ? <LinkoQuoteCard quote={m.card.quote} /> : m.card.kind === 'anulacao'
                  ? <LinkoCancelCard cancel={m.card.cancel} done={m.done} onDone={done => setMessages(list => list.map((x, j) => j === i ? { ...x, done } : x))} />
                  : m.card.kind === 'recolha'
                  ? <LinkoPickupCard pickup={m.card.pickup} done={m.done} onDone={done => setMessages(list => list.map((x, j) => j === i ? { ...x, done } : x))} />
                  : <LinkoShipmentCard card={m.card} done={m.done} onDone={done => setMessages(list => list.map((x, j) => j === i ? { ...x, done } : x))} />)}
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

      <div className={`relative ${tucked && !panel.open ? 'max-lg:hidden' : ''}`}>
        {!panel.open && <button type="button" onClick={() => { tuck(true); setHello(false) }} aria-label="Esconder o Linko" title="Esconder o Linko"
          className={`absolute -top-1 ${onLeft ? '-right-1' : '-left-1'} z-10 flex h-7 w-7 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--surface-bg)] text-[var(--text-tertiary)] shadow-md lg:hidden`}>
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>}
        {bubble && !panel.open && (
          <button type="button" onClick={() => { const question = bubble.ask; setBubble(null); if (question) { openChat(); void ask(question) } }}
            className={`absolute bottom-3 ${onLeft ? 'left-[calc(100%+10px)]' : 'right-[calc(100%+10px)]'} w-max max-w-[240px] rounded-xl border px-3 py-2 text-left text-xs shadow-lg ${bubble.kind === 'party'
              ? 'border-[var(--accent)] bg-[var(--accent-soft)] font-semibold text-[var(--text-primary)]' : 'border-[var(--border-subtle)] bg-[var(--surface-bg)] text-[var(--text-primary)]'}`}>
            {bubble.text}
            {bubble.ask && <span className="mt-1 block font-semibold text-[var(--accent)]">Ver com o Linko →</span>}
          </button>
        )}
        {!bubble && dream === 'envio' && extras?.dream && mood === 'asleep' && !panel.open && (
          <div aria-hidden="true" className={`pointer-events-none absolute top-2 ${onLeft ? 'left-[calc(100%+6px)]' : 'right-[calc(100%+6px)]'} w-max max-w-[200px] rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-bg)] px-2.5 py-1.5 text-[11px] italic text-[var(--text-secondary)] shadow-md`}>
            Zzz… a sonhar com o envio <span className="font-semibold not-italic text-[var(--text-primary)]">{extras.dream.guia}</span>{extras.dream.localidade ? ` para ${extras.dream.localidade}` : ''}
          </div>
        )}
        {hello && !bubble && available && !panel.open && !sleeping && (
          <div className={`absolute bottom-3 ${onLeft ? 'left-[calc(100%+10px)]' : 'right-[calc(100%+10px)]'} w-max max-w-[220px] rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-bg)] px-3 py-2 text-xs text-[var(--text-primary)] shadow-lg`}>
            {hi} Sou o Linko. Precisa de ajuda?
          </div>
        )}
        <button type="button" onClick={() => { if (dragged.current) { dragged.current = false; return } clickLinko() }} aria-expanded={panel.open}
          onPointerDown={startDrag} onPointerMove={moveDrag} onPointerUp={endDrag} onPointerCancel={endDrag} onDragStart={e => e.preventDefault()}
          aria-label={panel.open ? 'Fechar o Linko' : teamUnread > 0 ? `${teamUnread} mensagens novas da equipa Linke` : sleeping ? 'Acordar o Linko, assistente virtual' : 'Abrir o Linko, assistente virtual'}
          title={sleeping ? 'O Linko está a dormir. Clique para o acordar. Arraste para mudar de sítio.' : 'Linko, assistente virtual. Arraste para mudar de sítio.'}
          className="relative block h-[140px] w-[120px] cursor-pointer touch-none select-none rounded-2xl drop-shadow-[0_6px_10px_rgba(0,0,0,0.25)] transition-transform hover:scale-105 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[var(--accent)]">
          {reduced ? (
            // eslint-disable-next-line @next/next/no-img-element -- static frame for reduced motion
            <img src={still} alt="" className="h-full w-full object-contain" />
          ) : MOODS.map(m => (
            <video key={`${m}-${natal}`} ref={el => { videos.current[m] = el }} muted playsInline preload={m === 'party' && !extras?.milestone ? 'none' : 'auto'} loop={CLIPS[m].loop}
              autoPlay={m === 'awake'} poster={m === 'awake' ? still : undefined}
              onEnded={() => onClipEnded(m)} aria-hidden="true"
              className={`absolute inset-0 h-full w-full object-contain ${m === mood ? 'opacity-100' : 'opacity-0'}`}>
              {/* Safari/iOS can't show WebM transparency (black box): it takes the HEVC-alpha .mov; other browsers skip it. */}
              {clipSources(CLIPS[m].name, natal).mov && <source src={`/linko/linko-${clipSources(CLIPS[m].name, natal).mov}.mov`} type='video/quicktime; codecs="hvc1"' />}
              <source src={`/linko/linko-${clipSources(CLIPS[m].name, natal).webm}.webm`} type="video/webm" />
            </video>
          ))}
          {mood === 'asleep' && !reduced && <>
            {/* zZz above his head, hidden while a dream shows. */}
            <span aria-hidden="true" className={`pointer-events-none absolute left-[60%] top-[26%] font-bold text-[var(--accent)] transition-opacity duration-500 ${dream ? 'opacity-0' : 'opacity-100'}`}>
              {['z', 'Z', 'z'].map((z, i) => <span key={i} className="linko-z absolute" style={{ left: `${i * 9}px`, fontSize: `${11 + i * 3}px`, animationDelay: `${i * 0.7}s` }}>{z}</span>)}
            </span>
            {[...DREAMS, ...CHRISTMAS_DREAMS, 'envio'].map(d => (
              // eslint-disable-next-line @next/next/no-img-element -- small transparent overlay, same frame as the video
              <img key={d} src={`/linko/sonhos/${d}.png`} alt="" aria-hidden="true" className={`pointer-events-none absolute inset-0 h-full w-full object-contain transition-opacity duration-700 ${dream === d ? 'opacity-100' : 'opacity-0'}`} />
            ))}
          </>}
        </button>
        {/* Chat badge: says "click to talk" at a glance; outside the button so the circle does not clip it. */}
        <span aria-hidden="true" className="pointer-events-none absolute -bottom-1 -right-1 flex h-8 w-8 items-center justify-center rounded-full bg-[var(--accent)] text-white shadow-md ring-2 ring-[var(--surface-bg)]">
          {panel.open ? <X className="h-4 w-4" /> : <MessageCircle className="h-4 w-4" />}
        </span>
        {teamUnread > 0 && !panel.open && <UnreadBadge count={teamUnread} className="-right-2 bottom-5" />}
        {hello && !panel.open && !sleeping && !teamUnread && <span aria-hidden="true" className="pointer-events-none absolute -bottom-1 -right-1 h-8 w-8 rounded-full bg-[var(--accent)] opacity-60 motion-safe:animate-ping" />}
      </div>
    </div>
  </>)
}

export function Bubble({ role, children }: { role: 'user' | 'assistant'; children: ReactNode }) {
  return (
    <div className={`max-w-[88%] whitespace-pre-wrap break-words rounded-xl px-3 py-2 text-sm leading-relaxed ${role === 'user'
      ? 'ml-auto bg-[var(--accent)] text-white' : 'bg-[var(--surface-muted)] text-[var(--text-primary)]'}`}>
      {children}
    </div>
  )
}

export function Typing() {
  return <span className="inline-flex gap-1 py-1" aria-label="O Linko está a escrever">{[0, 1, 2].map(i => <span key={i} className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--text-tertiary)]" style={{ animationDelay: `${i * 150}ms` }} />)}</span>
}

/** Renders the small Markdown subset Linko uses (**bold**, lists, paragraphs) without injecting HTML.
 *  `linkPrefix` (Linko Ops: "/ops/"): [text](path) becomes a link only for same-site paths under it; anything else stays text. */
export function RichText({ text, linkPrefix }: { text: string; linkPrefix?: string }) {
  const bold = (line: string) => line.split(/(\*\*[^*]+\*\*|\[[^\]]+\]\([^)\s]+\))/g).map((part, i) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) return <strong key={i}>{part.slice(2, -2)}</strong>
    const link = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(part)
    if (link) return linkPrefix && link[2].startsWith(linkPrefix) && !link[2].includes('//')
      ? <Link key={i} href={link[2]} className="font-semibold text-[var(--accent)] underline underline-offset-2">{link[1]}</Link> : <Fragment key={i}>{link[1]}</Fragment>
    return <Fragment key={i}>{part}</Fragment>
  })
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
