"use client"

import * as React from "react"
import Link from "next/link"
import { Headset } from "lucide-react"
import { useOpsNavCounts } from "@/components/ops/useOpsNavCounts"
import { SupportRequestBadge } from "@/components/support/SupportRequestBadge"

/** Navbar shortcut to client support requests: badge with open requests and a chime when a new one arrives. */
export function SupportHeadset() {
  const { support } = useOpsNavCounts({ quotes: false, pickups: false, support: true })
  const previous = React.useRef<number | null>(null)
  const audio = React.useRef<AudioContext | null>(null)

  // Browsers only allow sound after a click/key press on the page, so unlock on the first one.
  React.useEffect(() => {
    const unlock = () => { try { audio.current ||= new AudioContext(); void audio.current.resume() } catch { /* no audio: the badge still shows */ } }
    document.addEventListener("pointerdown", unlock)
    document.addEventListener("keydown", unlock)
    return () => {
      document.removeEventListener("pointerdown", unlock)
      document.removeEventListener("keydown", unlock)
      void audio.current?.close()
      audio.current = null
    }
  }, [])

  React.useEffect(() => {
    const ctx = audio.current
    if (previous.current !== null && support > previous.current && ctx) {
      for (const [delay, freq] of [[0, 880], [0.15, 1175], [0.3, 880]] as const) {
        const osc = ctx.createOscillator(), gain = ctx.createGain()
        osc.connect(gain); gain.connect(ctx.destination)
        osc.frequency.value = freq
        gain.gain.setValueAtTime(0.0001, ctx.currentTime + delay)
        gain.gain.linearRampToValueAtTime(0.12, ctx.currentTime + delay + 0.03)
        gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + delay + 0.4)
        osc.start(ctx.currentTime + delay); osc.stop(ctx.currentTime + delay + 0.4)
      }
    }
    previous.current = support
  }, [support])

  const label = support ? `Pedidos de apoio dos clientes, ${support} abertos` : "Pedidos de apoio dos clientes"
  return (
    <Link href="/ops/mensagens" aria-label={label} title={label} className={`relative transition-colors hover:text-[var(--accent)] ${support ? "text-red-600" : "text-[var(--text-secondary)]"}`}>
      <Headset className={`h-5 w-5 ${support ? "animate-pulse" : ""}`} />
      <SupportRequestBadge count={support} className="absolute -right-2 -top-2 ring-2 ring-[var(--surface-bg)]" />
    </Link>
  )
}
