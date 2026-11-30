'use client'

import { useEffect } from 'react'
import { X } from 'lucide-react'

/** Red "new message" pill above a chat bubble; hides itself after 10 s. */
export function NewMessagePopup({ text, onOpen, onDismiss }: { text: string; onOpen: () => void; onDismiss: () => void }) {
  useEffect(() => {
    if (!text) return
    const timer = setTimeout(onDismiss, 10000)
    return () => clearTimeout(timer)
  }, [text, onDismiss])
  if (!text) return null
  return (
    <div role="status" className="flex max-w-[min(320px,calc(100vw-2rem))] items-center gap-1 rounded-full bg-red-500 pl-4 pr-1 text-white shadow-lg motion-safe:animate-bounce">
      <button type="button" onClick={onOpen} className="truncate py-2 text-sm font-semibold">{text}</button>
      <button type="button" onClick={onDismiss} aria-label="Dispensar" className="shrink-0 rounded-full p-1.5 hover:bg-red-600"><X className="h-3.5 w-3.5" /></button>
    </div>
  )
}

export function UnreadBadge({ count, className = '-right-1 -top-1' }: { count: number; className?: string }) {
  return (
    <span className={`absolute flex ${className}`}>
      <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-red-400 opacity-75 motion-reduce:hidden" />
      <span className="relative min-w-[1.25rem] rounded-full bg-red-500 px-1.5 text-center text-[11px] font-bold leading-5 text-white tabular-nums">{count}</span>
    </span>
  )
}
