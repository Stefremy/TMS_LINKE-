'use client'

import { useCallback, useState, type AnimationEvent } from 'react'

/** Open/close state that keeps the panel mounted while its close animation (.tms-chat-close) plays. */
export function useChatPanel() {
  const [state, setState] = useState<'closed' | 'open' | 'closing'>('closed')
  const open = state === 'open'
  // Stable callbacks, so other components can subscribe to window events with them.
  const show = useCallback(() => setState('open'), [])
  const hide = useCallback(() => setState(s => s === 'closed' ? s : 'closing'), [])
  const toggle = useCallback(() => setState(s => s === 'open' ? 'closing' : 'open'), [])
  const onAnimationEnd = useCallback((e: AnimationEvent) => { if (e.target === e.currentTarget) setState(s => s === 'closing' ? 'closed' : s) }, [])
  return {
    open,
    mounted: state !== 'closed',
    className: state === 'closing' ? 'tms-chat-close' : 'tms-chat-open',
    show,
    hide,
    toggle,
    onAnimationEnd,
  }
}
