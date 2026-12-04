"use client"

import * as React from "react"
import { toast } from "sonner"
import { getShipmentLabelsBundleAction } from "@/app/actions/shipments"
import { downloadCttLabel, printCttLabel } from "@/lib/label-utils"
import type { BulkLabelMode } from "@/components/shipments/CttCertificateControls"

/** Prints or downloads the labels of many shipments as one PDF; resolves to the ids whose label went out. */
export function useBulkLabels() {
  const [busy, setBusy] = React.useState(false)
  const run = async (ids: string[], mode: BulkLabelMode): Promise<string[]> => {
    if (!ids.length || busy) return []
    // Opened during the click, so the browser does not block it after the wait.
    const tab = mode === "print" ? window.open("", "_blank") : null
    setBusy(true)
    try {
      const { pdf, missing } = await getShipmentLabelsBundleAction(ids)
      if (!pdf) { tab?.close(); toast.error("Nenhuma etiqueta disponível para os envios selecionados."); return [] }
      const done = mode === "print" ? await printCttLabel(pdf, tab) : await downloadCttLabel(pdf, `Etiquetas_${ids.length - missing.length}_envios.pdf`)
      if (!done) { toast.error("Não foi possível abrir o PDF das etiquetas."); return [] }
      if (missing.length) toast.warning(`${missing.length} ${missing.length === 1 ? "envio não tem" : "envios não têm"} etiqueta disponível (já em trânsito, anulados ou ainda sem etiqueta da transportadora).`)
      else toast.success(`${ids.length} ${ids.length === 1 ? "etiqueta pronta" : "etiquetas prontas"} num só PDF.`)
      return ids.filter(id => !missing.includes(id))
    } catch {
      tab?.close()
      toast.error("Não foi possível obter as etiquetas. Tente novamente.")
      return []
    } finally { setBusy(false) }
  }
  return { busy, run }
}
