'use client'

import { useCallback, useEffect, useRef } from 'react'

/** Same two-note chime as the ops live toasts. Browsers only allow sound after a click/key press, so unlock on the first one. */
export function useChime() {
  const context = useRef<AudioContext | null>(null)
  useEffect(() => {
    const unlock = () => {
      try { context.current ||= new AudioContext(); void context.current.resume() } catch { /* no audio: the red popup still shows */ }
    }
    document.addEventListener('pointerdown', unlock)
    document.addEventListener('keydown', unlock)
    return () => {
      document.removeEventListener('pointerdown', unlock)
      document.removeEventListener('keydown', unlock)
      void context.current?.close()
      context.current = null
    }
  }, [])
  return useCallback(() => {
    const ctx = context.current
    if (!ctx || ctx.state !== 'running') return
    // Three bright rising notes, louder than the team-chat chime so client messages stand out.
    ;[[784, 0], [1047, 0.12], [1319, 0.24]].forEach(([frequency, offset]) => {
      const oscillator = ctx.createOscillator(), gain = ctx.createGain()
      const start = ctx.currentTime + offset
      oscillator.type = 'triangle'
      oscillator.frequency.value = frequency
      gain.gain.setValueAtTime(0, start)
      gain.gain.linearRampToValueAtTime(0.3, start + 0.015)
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.45)
      oscillator.connect(gain); gain.connect(ctx.destination)
      oscillator.start(start); oscillator.stop(start + 0.46)
      oscillator.onended = () => { oscillator.disconnect(); gain.disconnect() }
    })
  }, [])
}
