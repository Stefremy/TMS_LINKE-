"use client"

import * as React from "react"
import Image from "next/image"
import { useClientScope } from "./ClientScope"
import { clearWhiteBackground } from "@/lib/client-portal/logo-background"

/** Cleaned logo per source URL: "" means keep the original. Survives page navigation. */
const cache = new Map<string, Promise<string>>()

function cleanLogo(source: string): Promise<string> {
  let pending = cache.get(source)
  if (!pending) {
    pending = new Promise(resolve => {
      const img = new window.Image()
      img.crossOrigin = "anonymous"
      img.onload = () => resolve(whiteToTransparent(img))
      img.onerror = () => resolve("")
      img.src = source
    })
    cache.set(source, pending)
  }
  return pending
}

function whiteToTransparent(img: HTMLImageElement): string {
  try {
    const w = img.naturalWidth, h = img.naturalHeight
    if (!w || !h || w * h > 4_000_000) return ""
    const canvas = document.createElement("canvas")
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext("2d")!
    ctx.drawImage(img, 0, 0)
    const data = ctx.getImageData(0, 0, w, h)
    const box = clearWhiteBackground(data.data, w, h)
    if (!box) return ""
    ctx.putImageData(data, 0, 0)
    const out = document.createElement("canvas")
    out.width = box.w
    out.height = box.h
    out.getContext("2d")!.drawImage(canvas, box.x, box.y, box.w, box.h, 0, 0, box.w, box.h)
    return out.toDataURL("image/png")
  } catch {
    return "" // e.g. a host without CORS taints the canvas: show the logo as uploaded
  }
}

/** The shop's own logo when it has one (sense of ownership), otherwise Linke's. */
export function ClientBrandLogo({ width, height, className = "", preload, centered }: {
  width: number
  height: number
  className?: string
  preload?: boolean
  /** Sidebar: centre the shop logo and let square logos grow taller. */
  centered?: boolean
}) {
  const { client } = useClientScope()
  const [failed, setFailed] = React.useState(false)
  const source = client.logo_url?.trim()
  // Starts empty on server and client alike; the cleaned logo swaps in after hydration.
  const [cleaned, setCleaned] = React.useState<string | null>(null)

  React.useEffect(() => {
    if (!source) return
    let cancelled = false
    cleanLogo(source).then(result => { if (!cancelled) setCleaned(result || null) })
    return () => { cancelled = true }
  }, [source])

  if (source && !failed) {
    return (
      // Logos may be data URLs (SVG/WebP) or bucket URLs, so not next/image.
      // eslint-disable-next-line @next/next/no-img-element
      <img src={cleaned || source} alt={client.short_name || "Logótipo"} decoding="async"
        // Fixed box + object-contain so small uploads scale up, not just big ones down.
        style={centered ? { width: "100%", height: height * 3 } : { height: height * 1.8, width: "auto", maxWidth: width * 2.2 }}
        className={`object-contain ${centered ? "object-center" : "object-left"} ${className}`}
        onError={() => setFailed(true)} />
    )
  }
  return <Image src="/Linke-logo.png" alt="Linke" width={width} height={height}
    className={`object-contain ${className}`} style={{ height: "auto" }} preload={preload} />
}
