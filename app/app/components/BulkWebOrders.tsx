"use client"

import * as React from "react"
import { AlertTriangle, CheckCircle2, Download, Loader2, Printer } from "lucide-react"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import type { SyncedOrder } from "@/app/actions/client-ecommerce"
import type { ServicoLinke } from "@/app/ops/configuracao/servicos/types"
import { getServicosLinkeAction } from "@/app/actions/servicos-linke"
import { submitShipmentFormAction } from "@/app/actions/shipment-form"
import { getShipmentLabelAction } from "@/app/actions/shipments"
import { convertZplToPdfAction } from "@/app/actions/ctt"
import { isCorreosQuotationService } from "@/lib/services/correos/shipment-policy"
import { bulkOrderShipment } from "@/lib/ecommerce/bulk-order-shipment"
import { downloadCttLabel, printCttLabel } from "@/lib/label-utils"
import { useClientScope } from "./ClientScope"

const money = (value: number) => value.toLocaleString("pt-PT", { style: "currency", currency: "EUR" })
const orderKey = (order: SyncedOrder) => `${order.store_id}-${order.id}`

/** Every label as one PDF, so a whole batch prints in one go. Labels that can't be read are counted, never invented. */
async function mergedLabels(identifiers: string[]) {
  const pdfs: string[] = []
  for (let i = 0; i < identifiers.length; i += 5) {
    const batch = await Promise.all(identifiers.slice(i, i + 5).map(async id => {
      const raw = await getShipmentLabelAction(id, true).catch(() => null)
      if (!raw?.trim()) return null
      if (!raw.trimStart().startsWith("^XA")) return raw
      const converted = await convertZplToPdfAction(raw).catch(() => null)
      return converted?.success && converted.base64 ? converted.base64 : null
    }))
    pdfs.push(...batch.filter((pdf): pdf is string => Boolean(pdf)))
  }
  if (!pdfs.length) return { pdf: null, missing: identifiers.length }
  const { PDFDocument } = await import("pdf-lib")
  const output = await PDFDocument.create()
  for (const pdf of pdfs) {
    const source = await PDFDocument.load(Uint8Array.from(atob(pdf.replace(/^data:[^,]+,/, "")), c => c.charCodeAt(0)))
    for (const page of await output.copyPages(source, source.getPageIndices())) output.addPage(page)
  }
  return { pdf: await output.saveAsBase64(), missing: identifiers.length - pdfs.length }
}

/** Opens the print tab inside the click (browsers block it later), then fills it with the merged PDF. */
export function useBulkLabels() {
  const [busy, setBusy] = React.useState(false)
  const [message, setMessage] = React.useState("")
  const run = async (identifiers: string[], print: boolean) => {
    if (busy || !identifiers.length) return
    const tab = print ? window.open("", "_blank") : null
    setBusy(true); setMessage("")
    try {
      const { pdf, missing } = await mergedLabels(identifiers)
      if (!pdf) { tab?.close(); setMessage("Nenhuma etiqueta disponível para os envios selecionados."); return }
      const ok = print ? await printCttLabel(pdf, tab, { fallbackDownload: true }) : await downloadCttLabel(pdf, `Etiquetas_${identifiers.length}.pdf`)
      setMessage([!ok && "O browser bloqueou a etiqueta. Tente Descarregar PDF.", missing > 0 && `${missing} etiqueta(s) indisponível(eis) (envio anulado, entregue ou ainda sem etiqueta).`].filter(Boolean).join(" "))
    } catch { tab?.close(); setMessage("Não foi possível juntar as etiquetas. Tente novamente.") }
    finally { setBusy(false) }
  }
  return { busy, message, run }
}

export function LabelButtons({ identifiers, labels }: { identifiers: string[]; labels: ReturnType<typeof useBulkLabels> }) {
  const button = "inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-bold disabled:opacity-50 transition-colors"
  return <>
    <button type="button" disabled={labels.busy || !identifiers.length} onClick={() => void labels.run(identifiers, true)}
      className={`${button} bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white border-transparent`}>
      {labels.busy ? <Loader2 aria-hidden className="w-3.5 h-3.5 animate-spin motion-reduce:animate-none" /> : <Printer aria-hidden className="w-3.5 h-3.5" />}
      Imprimir etiquetas ({identifiers.length})
    </button>
    <button type="button" disabled={labels.busy || !identifiers.length} onClick={() => void labels.run(identifiers, false)}
      className={`${button} bg-white text-slate-700 border-slate-200 hover:bg-slate-50`}>
      <Download aria-hidden className="w-3.5 h-3.5" />Descarregar PDF
    </button>
  </>
}

type Outcome = { order: SyncedOrder; id?: string; guia?: string; error?: string }

/** Creates the selected mainland orders one by one through the same server action as the single form. */
export function BulkCreateGuiasDialog({ orders, open, onOpenChange, onDone }: {
  orders: SyncedOrder[]; open: boolean; onOpenChange: (open: boolean) => void; onDone: () => void
}) {
  const { client } = useClientScope()
  const [services, setServices] = React.useState<ServicoLinke[] | null>(null)
  const [serviceId, setServiceId] = React.useState("")
  const [weight, setWeight] = React.useState("1")
  const [phase, setPhase] = React.useState<"setup" | "running" | "done">("setup")
  const [outcomes, setOutcomes] = React.useState<Outcome[]>([])
  // Fixed at start: the parent clears the selection when the batch ends.
  const [batchSize, setBatchSize] = React.useState(0)
  const stop = React.useRef(false)
  const running = React.useRef(false)
  const labels = useBulkLabels()

  React.useEffect(() => {
    if (!open || services) return
    getServicosLinkeAction().then(list => setServices(list.filter(service => !isCorreosQuotationService(service)))).catch(() => setServices([]))
  }, [open, services])

  const weightKg = Number(weight.replace(",", "."))
  // Services offered = those that work for at least one selected order (one order with bad data must not hide them all).
  const serviceOptions = React.useMemo(() => (services || []).filter(service => orders.some(order =>
    !("error" in bulkOrderShipment(order, { client, services: services!, serviceId: service.id, weightKg: weightKg > 0 ? weightKg : 1 })))), [services, orders, client, weightKg])
  const chosenServiceId = serviceOptions.some(service => service.id === serviceId) ? serviceId : serviceOptions[0]?.id || ""
  const plan = React.useMemo(() => orders.map(order => ({ order, result: services && chosenServiceId && weightKg > 0
    ? bulkOrderShipment(order, { client, services, serviceId: chosenServiceId, weightKg }) : null })), [orders, services, chosenServiceId, weightKg, client])
  const ready = plan.filter(item => item.result && "values" in item.result)
  const skipped = plan.filter(item => item.result && "error" in item.result)
  const total = ready.reduce((sum, item) => sum + (item.result && "price" in item.result ? item.result.price : 0), 0)

  // Closing the tab mid-batch stops emission; the browser asks first.
  React.useEffect(() => {
    if (phase !== "running") return
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault() }
    window.addEventListener("beforeunload", warn)
    return () => window.removeEventListener("beforeunload", warn)
  }, [phase])

  const start = async () => {
    // A double click must never emit the batch twice.
    if (running.current) return
    running.current = true
    stop.current = false
    setPhase("running"); setOutcomes([]); setBatchSize(ready.length)
    let failuresInARow = 0
    for (const item of ready) {
      // e.g. no balance: the same refusal for every order, so stop instead of calling the server 70 times.
      if (stop.current || failuresInARow >= 3) break
      if (!item.result || !("values" in item.result)) continue
      let outcome: Outcome
      try {
        const result = await submitShipmentFormAction(item.result.values, client.id)
        outcome = result.success && result.kind === "shipment" ? { order: item.order, id: result.id || result.guia, guia: result.guia }
          : { order: item.order, error: result.success ? "Foi criado um pedido de cotação em vez de uma guia." : result.fieldErrors?.[0]?.message || result.error }
      } catch {
        outcome = { order: item.order, error: "Sem resposta do servidor. Confirme no histórico antes de repetir." }
      }
      failuresInARow = outcome.error ? failuresInARow + 1 : 0
      setOutcomes(previous => [...previous, outcome])
    }
    running.current = false
    setPhase("done")
    onDone()
  }

  const created = outcomes.filter(o => o.guia)
  const failed = outcomes.filter(o => o.error)
  const notAttempted = phase === "done" ? batchSize - outcomes.length : 0
  const close = (next: boolean) => { if (phase !== "running") { onOpenChange(next); if (!next) { setPhase("setup"); setOutcomes([]) } } }

  return <Dialog open={open} onOpenChange={close}>
    <DialogContent className="max-w-lg max-h-[85vh] overflow-y-auto" onInteractOutside={event => phase === "running" && event.preventDefault()}>
      <DialogTitle className="text-base font-bold">Criar guias em massa</DialogTitle>
      {phase === "setup" ? <div className="mt-3 space-y-4 text-sm">
        <DialogDescription className="text-xs text-slate-500">
          Cada encomenda é emitida como no formulário individual (destinatário, cobrança e observações da loja). Encomendas para as ilhas, Espanha ou estrangeiro não entram: precisam de dimensões.
        </DialogDescription>
        <div className="grid grid-cols-2 gap-3">
          <label className="text-xs font-semibold text-slate-700">Serviço
            <select value={chosenServiceId} onChange={event => setServiceId(event.target.value)} disabled={!services}
              className="mt-1 w-full rounded-lg border border-slate-200 px-2 py-1.5 text-xs font-normal">
              {!services ? <option>A carregar…</option> : !serviceOptions.length ? <option value="">Sem serviços disponíveis</option>
                : serviceOptions.map(service => <option key={service.id} value={service.id}>{service.name}</option>)}
            </select>
          </label>
          <label className="text-xs font-semibold text-slate-700">Peso por guia (kg)
            <input inputMode="decimal" value={weight} onChange={event => setWeight(event.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-200 px-2 py-1.5 text-xs font-normal" />
            <span className="block mt-0.5 text-[10px] font-normal text-slate-500">Usado quando a loja não indica o peso. Se o peso real for superior, é acertado na pesagem dos CTT e ajustado na sua conta.</span>
          </label>
        </div>
        <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs">
          <p className="font-semibold text-slate-900">{ready.length} guias · total estimado {money(total)}</p>
          <p className="text-slate-500 mt-0.5">O valor é debitado por guia, como no envio individual.</p>
        </div>
        {skipped.length > 0 && <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
          <p className="font-semibold flex items-center gap-1"><AlertTriangle aria-hidden className="w-3.5 h-3.5" />{skipped.length} ficam de fora — crie-as individualmente:</p>
          <ul className="mt-1 space-y-0.5">{skipped.map(({ order, result }) => <li key={orderKey(order)}>
            <strong>{order.order_number}</strong> {order.shipping_postal} — {result && "error" in result ? result.error : ""}
          </li>)}</ul>
        </div>}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={() => close(false)} className="px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-semibold">Cancelar</button>
          <button type="button" disabled={!ready.length} onClick={() => void start()}
            className="px-3 py-1.5 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-xs font-bold disabled:opacity-50">
            Emitir {ready.length} guias
          </button>
        </div>
      </div> : <div className="mt-3 space-y-4 text-sm" aria-live="polite">
        {phase === "running" ? <div className="space-y-2">
          <p className="flex items-center gap-2 text-xs font-semibold"><Loader2 aria-hidden className="w-4 h-4 animate-spin motion-reduce:animate-none" />
            A emitir {Math.min(outcomes.length + 1, batchSize)} de {batchSize}… não feche esta janela.</p>
          <div className="h-2 rounded-full bg-slate-100 overflow-hidden"><div className="h-full bg-[var(--accent)] transition-all" style={{ width: `${outcomes.length / Math.max(batchSize, 1) * 100}%` }} /></div>
          <button type="button" onClick={() => { stop.current = true }} className="text-xs font-semibold text-slate-600 underline">Parar depois desta guia</button>
        </div> : <p className="flex items-center gap-2 text-sm font-semibold text-slate-900">
          <CheckCircle2 aria-hidden className="w-5 h-5 text-emerald-600" />{created.length} guias emitidas{failed.length ? `, ${failed.length} falharam` : ""}{notAttempted ? `, ${notAttempted} não tentadas (parou)` : ""}.
        </p>}
        {failed.length > 0 && <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-900">
          <p className="font-semibold">Não emitidas:</p>
          <ul className="mt-1 space-y-0.5">{failed.map(o => <li key={orderKey(o.order)}><strong>{o.order.order_number}</strong> — {o.error}</li>)}</ul>
        </div>}
        {phase === "done" && <>
          <div className="flex flex-wrap gap-2"><LabelButtons identifiers={created.map(o => o.id!)} labels={labels} /></div>
          {labels.message && <p role="alert" className="text-xs text-amber-800">{labels.message}</p>}
          <div className="flex justify-end"><button type="button" onClick={() => close(false)} className="px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-semibold">Fechar</button></div>
        </>}
      </div>}
    </DialogContent>
  </Dialog>
}
