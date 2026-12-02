"use client"

import { useEffect } from "react"
import { Toaster as Sonner, toast } from "sonner"

// Document endpoints that are generated on request (extrato, fatura Moloni, notas de crédito, Excel…).
const DOCUMENT_PATH = /^\/api\/.+\/(pdf|moloni-pdf|proforma-pdf)$/

function filenameFrom(disposition: string | null) {
  const match = disposition?.match(/filename\*?=(?:UTF-8'')?"?([^";]+)"?/i)
  return match ? decodeURIComponent(match[1]) : "documento"
}

/**
 * Every link or button that downloads a generated document shows a loading notice while the
 * server builds it (it can take several seconds), so the page never looks frozen.
 */
function useDocumentDownloadProgress() {
  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
      const link = (event.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null
      if (!link) return
      const url = new URL(link.href, window.location.href)
      if (url.origin !== window.location.origin || !DOCUMENT_PATH.test(url.pathname)) return
      event.preventDefault()

      // "Ver" links open in a new tab: open it now, inside the click, so the browser does not block it.
      const viewer = link.target === "_blank" && !link.hasAttribute("download") ? window.open("", "_blank") : null
      const wantedName = link.getAttribute("download")
      const id = toast.loading("A preparar o documento…", { duration: Infinity })
      fetch(url, { credentials: "same-origin" })
        .then(async response => {
          if (!response.ok) throw new Error((await response.text()).slice(0, 200) || "Não foi possível obter o documento.")
          const blob = await response.blob()
          const objectUrl = URL.createObjectURL(blob)
          if (viewer) viewer.location.href = objectUrl
          else {
            const save = document.createElement("a")
            save.href = objectUrl
            save.download = wantedName || filenameFrom(response.headers.get("Content-Disposition"))
            document.body.appendChild(save)
            save.click()
            save.remove()
          }
          setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000)
          toast.success("Documento pronto.", { id, duration: 2500 })
        })
        .catch((error: unknown) => {
          viewer?.close()
          toast.error(error instanceof Error ? error.message : "Não foi possível obter o documento.", { id, duration: 8000 })
        })
    }
    document.addEventListener("click", onClick, true)
    return () => document.removeEventListener("click", onClick, true)
  }, [])
}

/** In-page notices (replaces window.alert) styled with the design-system tokens. */
export function Toaster() {
  useDocumentDownloadProgress()
  return (
    <Sonner
      position="top-center"
      closeButton
      toastOptions={{
        duration: 6000,
        style: {
          background: "var(--surface-bg)",
          color: "var(--text-primary)",
          border: "1px solid var(--border-strong)",
          boxShadow: "var(--shadow-layer)",
          fontFamily: "inherit",
          fontSize: "13px",
        },
      }}
    />
  )
}
