'use client'

import { useState, type AnimationEvent } from 'react'

/** Open/close state that keeps the panel mounted while its close animation (.tms-chat-close) plays. */
export function useChatPanel() {
  const [state, setState] = useState<'closed' | 'open' | 'closing'>('closed')
  const open = state === 'open'
  return {
    open,
    mounted: state !== 'closed',
    className: state === 'closing' ? 'tms-chat-close' : 'tms-chat-open',
    show: () => setState('open'),
    hide: () => setState(s => s === 'closed' ? s : 'closing'),
    toggle: () => setState(s => s === 'open' ? 'closing' : 'open'),
    onAnimationEnd: (e: AnimationEvent) => { if (e.target === e.currentTarget) setState(s => s === 'closing' ? 'closed' : s) },
  }
}
