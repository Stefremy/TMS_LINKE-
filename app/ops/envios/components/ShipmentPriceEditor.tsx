"use client"

import * as React from "react"
import { Loader2, Lock, Pencil } from "lucide-react"
import { Button } from "@/components/ui/button"
import { adjustShipmentPriceAction, getShipmentPriceEditorAction, type ShipmentPriceEditor as Editor } from "@/app/actions/shipment-charges"
import { planManualPrice } from "@/lib/billing/manual-price"

const money = (amount: number) => new Intl.NumberFormat("pt-PT", { style: "currency", currency: "EUR" }).format(amount)
const parseEuros = (value: string) => Number(value.replace(/\s|€/g, "").replace(",", "."))

/** OPS: change the freight price of a not-yet-invoiced shipment, with a mandatory reason and an audit trail. */
export function ShipmentPriceEditor({ shipmentId, sellPrice, onAdjusted }: { shipmentId: string; sellPrice?: number | string | null; onAdjusted?: (price: number) => void }) {
  const key = `${shipmentId}:${sellPrice ?? ""}`
  const [state, setState] = React.useState<{ key: string; editor: Editor | null } | null>(null)
  const [open, setOpen] = React.useState(false)
  const [base, setBase] = React.useState("")
  const [reason, setReason] = React.useState("")
  const [notify, setNotify] = React.useState(true)
  const [error, setError] = React.useState("")
  const [saving, setSaving] = React.useState(false)

  React.useEffect(() => {
    let active = true
    getShipmentPriceEditorAction(shipmentId)
      .then(editor => { if (active) setState({ key, editor }) })
      .catch(() => { if (active) setState({ key, editor: null }) })
    return () => { active = false }
  }, [key, shipmentId])
  const editor = state?.key === key ? state.editor : undefined
  if (!editor) return null // loading, or no permission to adjust prices

  const { split, vatPct } = editor
  let plan: ReturnType<typeof planManualPrice> | null = null, planError = ""
  if (open && base.trim()) { try { plan = planManualPrice(split, parseEuros(base)) } catch (e) { planError = e instanceof Error ? e.message : "Valor inválido." } }
  const withVat = (n: number) => Math.round(n * (100 + vatPct)) / 100

  const start = () => { setOpen(true); setBase(split.basePrice.toFixed(2).replace(".", ",")); setReason(""); setNotify(true); setError("") }
  const save = async () => {
    if (!plan || plan.difference === 0 || reason.trim().length < 3 || saving) return
    setSaving(true); setError("")
    try {
      const result = await adjustShipmentPriceAction({ shipmentId, expectedPrice: split.price, basePrice: plan.basePrice, reason, notify })
      if (!result.success) { setError(result.error); return }
      setOpen(false)
      onAdjusted?.(result.price)
    } catch { setError("Não foi possível ajustar o preço. Tente novamente.") }
    finally { setSaving(false) }
  }

  const row = (label: string, value: React.ReactNode, strong = false) => (
    <div className="flex items-center justify-between gap-3">
      <span className={strong ? "font-semibold text-[var(--text-primary)]" : "text-[var(--text-tertiary)]"}>{label}</span>
      <span className={`font-mono tabular-nums ${strong ? "font-bold text-[var(--text-primary)]" : "text-[var(--text-secondary)]"}`}>{value}</span>
    </div>
  )

  return (
    <div className="space-y-2 border-t border-[var(--border-subtle)] pt-2.5 text-[11px]">
      {editor.locked ? (
        <p className="flex items-center gap-1.5 text-[var(--text-tertiary)]"><Lock className="h-3 w-3" />Envio faturado, cancelado ou em rascunho: preço bloqueado. Use uma nota de crédito.</p>
      ) : !open ? (
        <Button type="button" variant="outline" size="sm" onClick={start} className="h-7 w-full gap-1.5 text-[11px] font-semibold">
          <Pencil className="h-3 w-3" />Ajustar preço do frete
        </Button>
      ) : (
        <form className="space-y-2.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-muted)] p-3" onSubmit={e => { e.preventDefault(); void save() }}>
          <label className="block space-y-1">
            <span className="font-semibold text-[var(--text-primary)]">Novo frete / transporte base (s/ IVA)</span>
            <input value={base} onChange={e => setBase(e.target.value)} inputMode="decimal" autoFocus aria-invalid={!!planError}
              className="h-8 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--surface-bg)] px-2 font-mono text-xs text-[var(--text-primary)] outline-none focus:border-[var(--accent)]" />
          </label>
          {planError && <p role="alert" className="text-red-600">{planError}</p>}
          {plan && (
            <div className="space-y-1">
              {row("Frete", <>{money(split.basePrice)} → {money(plan.basePrice)}</>)}
              {split.fuelAmount > 0 && row(`Combustível${split.fuelRatePct ? ` (${split.fuelRatePct.toLocaleString("pt-PT")}%)` : ""}`, <>{money(split.fuelAmount)} → {money(plan.fuelAmount)}</>)}
              {split.specialAmount > 0 && row("Suplementos (sem alteração)", money(split.specialAmount))}
              {row("Novo total (s/ IVA)", <>{money(split.price)} → {money(plan.price)}</>, true)}
              {vatPct > 0 && row(`Novo total (c/ IVA ${vatPct}%)`, money(withVat(plan.price)))}
              {plan.difference !== 0 && (
                <p className={`font-semibold ${plan.difference < 0 ? "text-emerald-700" : "text-amber-700"}`}>
                  {plan.difference < 0 ? `Crédito de ${money(-plan.difference)} s/ IVA ao cliente` : `Cobrança adicional de ${money(plan.difference)} s/ IVA`}
                  <span className="block font-normal text-[var(--text-tertiary)]">Pré-pago: o saldo da carteira acerta automaticamente. Conta corrente: entra na próxima fatura.</span>
                </p>
              )}
            </div>
          )}
          <label className="block space-y-1">
            <span className="font-semibold text-[var(--text-primary)]">Motivo (obrigatório, fica no histórico)</span>
            <textarea value={reason} onChange={e => setReason(e.target.value)} rows={2} maxLength={500} placeholder="Ex.: atraso da transportadora, reclamação do cliente…"
              className="w-full resize-none rounded-md border border-[var(--border-subtle)] bg-[var(--surface-bg)] px-2 py-1.5 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--accent)]" />
          </label>
          <label className="flex items-start gap-2">
            <input type="checkbox" checked={notify} onChange={e => setNotify(e.target.checked)} className="mt-0.5 accent-[var(--accent)]" />
            <span>
              <span className="font-semibold text-[var(--text-primary)]">Enviar mensagem ao cliente</span>
              <span className="block text-[var(--text-tertiary)]">O ajuste aparece sempre na app do cliente (lista de envios e Histórico de Ajustes).</span>
              {plan && plan.difference !== 0 && <span className="block text-[var(--text-tertiary)]">“Ajustámos o preço do envio de {money(split.price)} para {money(plan.price)} (s/ IVA).” O motivo não é mostrado.</span>}
            </span>
          </label>
          {error && <p role="alert" className="rounded-md border border-amber-200 bg-amber-50 px-2 py-1.5 text-amber-900">{error}</p>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={() => setOpen(false)} disabled={saving} className="h-7 text-[11px]">Cancelar</Button>
            <Button type="submit" size="sm" disabled={saving || !plan || plan.difference === 0 || reason.trim().length < 3} className="h-7 gap-1.5 text-[11px] font-semibold">
              {saving && <Loader2 className="h-3 w-3 animate-spin" />}Guardar ajuste
            </Button>
          </div>
        </form>
      )}
      {editor.history.length > 0 && (
        <details className="text-[var(--text-tertiary)]">
          <summary className="cursor-pointer select-none">Histórico de ajustes ({editor.history.length})</summary>
          <ul className="mt-1.5 space-y-1.5">
            {editor.history.map(h => (
              <li key={h.at}>
                <span className="font-mono text-[var(--text-secondary)]">{money(h.previousPrice)} → {money(h.price)}</span>
                {" · "}{new Date(h.at).toLocaleString("pt-PT", { dateStyle: "short", timeStyle: "short" })}{h.userName ? ` · ${h.userName}` : ""}
                <span className="block break-words">{h.reason}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  )
}
