"use client"
import { notify } from "@/lib/notify"
import type { ShipmentRecord, ShipmentTimelineEvent } from "@/lib/services/shipments/types"
import { errorMessage } from "@/lib/errors"


import * as React from "react"
import { 
  Package, 
  Printer, 
  Download, 
  RotateCcw, 
  Truck, 
  Mail, 
  ChevronDown, 
  Loader2, 
  Trash2, 
  Edit3, 
  Undo2,
  Lock,
  Copy
} from "lucide-react"

import { 
  dispatchShipmentAction, 
  deleteShipmentAction, 
  hardDeleteShipmentAction,
  createReturnShipmentAction,
  getShipmentLabelAction
} from "@/app/actions/shipments"
import { convertZplToPdfAction, syncCttTrackingAction } from "@/app/actions/ctt"
import { printCttLabel, downloadCttLabel } from "@/lib/label-utils"
import { fetchOfficialShipmentLabel } from "@/lib/official-shipment-label"
import { DELIVERED_LABEL_MESSAGE } from "@/lib/shipments/label-access"
import { DuplicateShipmentModal } from "./DuplicateShipmentModal"
import { isDeliveredStatus } from "@/lib/status-helpers"

interface ActionMenuProps {
  shipment?: ShipmentRecord
  shipmentId?: string
  trackingRef?: string
  isCtt?: boolean
  onOpenDetails?: () => void
  onUpdateShipment?: (updated: Partial<ShipmentRecord>) => void
  onDeleteShipment?: (id: string) => void
  canHardDelete?: boolean
}

export function ActionMenu({ 
  shipment, 
  shipmentId, 
  trackingRef, 
  isCtt = true,
  onOpenDetails,
  onUpdateShipment,
  onDeleteShipment,
  canHardDelete = false
}: ActionMenuProps) {
  const [isOpen, setIsOpen] = React.useState(false)
  const [isEmitting, setIsEmitting] = React.useState(false)
  const [isProcessing, setIsProcessing] = React.useState(false)
  const [isDeleting, setIsDeleting] = React.useState(false)
  const [isCreatingReturn, setIsCreatingReturn] = React.useState(false)
  const [isDuplicateOpen, setIsDuplicateOpen] = React.useState(false)
  const menuRef = React.useRef<HTMLDivElement>(null)

  const effectiveId = shipmentId || shipment?.id
  const effectiveRef = trackingRef || shipment?.tracking_number || effectiveId

  // Verifica se o envio já foi faturado
  const isBilled = Boolean(
    shipment?.billing_statement_id || 
    shipment?.rawShipment?.billing_statement_id ||
    shipment?.is_invoiced ||
    shipment?.invoiced
  )

  const rawStatus = String(shipment?.rawShipment?.status ?? shipment?.status ?? "").toLowerCase()
  const isVoided = ["anulado", "cancelado"].includes(rawStatus)
  const isDelivered = isDeliveredStatus(rawStatus)
  // Mesma regra do servidor (shipment-deleter): só antes do primeiro scan da transportadora.
  const canVoid = ["pendente", "rascunho"].includes(rawStatus)

  // Rascunho ainda não emitido: pode ser enviado à transportadora (CTT ou Correos).
  const isEmittableDraft = ["rascunho", "draft"].includes(String(shipment?.status || "").toLowerCase()) &&
    !shipment?.carrier_tracking_number
  const draftCarrierName = String(shipment?.carrier_code || "").toLowerCase().includes("correos") ? "Correos" : "CTT"

  // Close when clicking outside
  React.useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setIsOpen(false)
      }
    }
    document.addEventListener("mousedown", handleClickOutside)
    return () => document.removeEventListener("mousedown", handleClickOutside)
  }, [])

  const resolveLabel = async (rawLabel: string | null | undefined): Promise<string | null> => {
    if (!rawLabel) return null
    if (rawLabel.trimStart().startsWith("^XA")) {
      const res = await convertZplToPdfAction(rawLabel)
      if (res.success && res.base64) return res.base64
      notify.error(`Falha ao converter etiqueta ZPL para PDF: ${res.error || "Erro desconhecido"}`)
      return null
    }
    return rawLabel
  }

  const getOrFetchLabel = async (): Promise<string | null> => {
    const rawLabel = await fetchOfficialShipmentLabel(shipment, getShipmentLabelAction, [effectiveId, effectiveRef])

    if (!rawLabel) {
      notify.warning("A etiqueta oficial da transportadora ainda não está disponível para este envio.")
      return null
    }

    return resolveLabel(rawLabel)
  }

  const handlePrint = async () => {
    setIsOpen(false)
    if (isVoided) { notify.warning("Envio anulado: a etiqueta já não pode ser impressa nem descarregada."); return }
    if (rawStatus === "entregue") { notify.warning(DELIVERED_LABEL_MESSAGE); return }
    setIsProcessing(true)
    try {
      const label = await getOrFetchLabel()
      if (label) printCttLabel(label)
    } finally {
      setIsProcessing(false)
    }
  }

  const handleDownload = async () => {
    setIsOpen(false)
    if (isVoided) { notify.warning("Envio anulado: a etiqueta já não pode ser impressa nem descarregada."); return }
    if (rawStatus === "entregue") { notify.warning(DELIVERED_LABEL_MESSAGE); return }
    setIsProcessing(true)
    try {
      const label = await getOrFetchLabel()
      if (label) {
        const carrierCode = (shipment?.service_type || shipment?.carrier_name || "").toLowerCase().includes("correos")
          ? "Correos"
          : "CTT"
        await downloadCttLabel(label, `${effectiveRef}_Etiqueta_${carrierCode}.pdf`)
      }
    } finally {
      setIsProcessing(false)
    }
  }

  const handleEmitCtt = async () => {
    if (!effectiveId || isEmitting) return
    const confirmed = window.confirm(`Emitir a guia ${effectiveRef} na ${draftCarrierName}?\n\nO envio será registado na transportadora e esta ação não pode ser repetida.`)
    if (!confirmed) return
    setIsEmitting(true)
    try {
      const result = await dispatchShipmentAction(effectiveId)
      if (!result.success) throw new Error(result.error || "Os CTT não aceitaram o envio.")
      onUpdateShipment?.({ ...shipment, status: "pendente", carrier_tracking_number: result.trackingNumber })
      if (result.dbWarning) {
        notify.warning(result.dbWarning)
      } else {
        notify.success(`Guia emitida (${draftCarrierName}). Tracking: ${result.trackingNumber}`)
        window.location.reload()
      }
    } catch (err) {
      notify.error("Erro ao emitir CTT: " + errorMessage(err))
    } finally {
      setIsEmitting(false)
      setIsOpen(false)
    }
  }

  const handleSyncTracking = async () => {
    if (!effectiveRef) return
    setIsProcessing(true)
    try {
      const res = await syncCttTrackingAction(effectiveRef, effectiveId)
      if (res.success) {
        if (onUpdateShipment) {
          onUpdateShipment({ ...shipment, status: res.latestStatus || shipment?.status })
        }
      }
    } catch (e) {
      notify.error("Erro ao sincronizar tracking: " + errorMessage(e))
    } finally {
      setIsProcessing(false)
      setIsOpen(false)
    }
  }

  const handleCreateReturn = async () => {
    if (!effectiveId) return
    if (isVoided) { notify.warning("Envio anulado: não é possível criar devolução."); return }
    const confirmed = window.confirm(`Deseja criar uma guia de DEVOLUÇÃO para o envio ${effectiveRef}?\n\nO Remetente e Destinatário serão invertidos automaticamente.`)
    if (!confirmed) return

    setIsCreatingReturn(true)
    try {
      const res = await createReturnShipmentAction(effectiveId)
      if (res.success) {
        notify.success(`Guia de devolução criada. Novo tracking: ${res.newTrackingNumber}`)
        if (onUpdateShipment) {
          onUpdateShipment({ ...shipment, status: "devolvido" })
        }
        window.location.reload()
      } else {
        notify.error("Erro ao criar devolução: " + (res.error || "Erro desconhecido"))
      }
    } catch (e) {
      notify.error("Erro ao criar devolução: " + errorMessage(e))
    } finally {
      setIsCreatingReturn(false)
      setIsOpen(false)
    }
  }

  const handleHardDelete = async () => {
    if (!effectiveId) return
    const confirmed = window.confirm(`🗑️ ELIMINAR DEFINITIVAMENTE o envio ${effectiveRef}?\n\nApaga o envio, volumes e histórico de rastreio. Não pode ser desfeito.`)
    if (!confirmed) return
    setIsDeleting(true)
    try {
      const res = await hardDeleteShipmentAction(effectiveId)
      if (res.success) {
        notify.success(`Envio ${effectiveRef} eliminado definitivamente.`)
        if (onDeleteShipment) onDeleteShipment(effectiveId)
        else window.location.reload()
      } else {
        notify.error("Erro ao eliminar envio: " + (res.error || "Erro desconhecido"))
      }
    } catch (e) {
      notify.error("Erro ao eliminar envio: " + errorMessage(e))
    } finally {
      setIsDeleting(false)
      setIsOpen(false)
    }
  }

  const handleDelete = async () => {
    if (!effectiveId) return

    // Proteção na UI contra eliminação de envio faturado
    if (isBilled) {
      notify.warning("Este envio já foi faturado e não pode ser eliminado, para garantir a conformidade fiscal e contabilística.")
      return
    }

    const confirmed = window.confirm(`⚠️ Tem a certeza que deseja ANULAR o envio ${effectiveRef}?\n\nO envio mantém-se em Envios com o estado Anulado. O cliente deixa de poder imprimir etiquetas.`)
    if (!confirmed) return

    setIsDeleting(true)
    try {
      const res = await deleteShipmentAction(effectiveId)
      if (res.success) {
        notify.success(`Envio ${effectiveRef} anulado.`)
        if (onDeleteShipment) {
          onDeleteShipment(effectiveId)
        } else {
          window.location.reload()
        }
      } else {
        notify.error("Erro ao eliminar envio: " + (res.error || "Erro desconhecido"))
      }
    } catch (e) {
      notify.error("Erro ao eliminar envio: " + errorMessage(e))
    } finally {
      setIsDeleting(false)
      setIsOpen(false)
    }
  }

  return (
    <div className="relative inline-flex items-center justify-end" ref={menuRef}>
      {/* Botão Principal: Editar */}
      {isBilled ? (
        <button 
          type="button"
          onClick={() => onOpenDetails?.()}
          className="bg-white hover:bg-[#F6F7F7] border border-[#D7DCDF] text-[#626B70] px-2.5 py-1 rounded-l text-[12px] font-semibold shadow-xs transition-colors h-7 flex items-center gap-1.5 cursor-pointer"
          title="🔒 Envio Faturado (Eliminação Bloqueada) • Clique para ver detalhes"
        >
          <Lock className="w-3 h-3 text-[#707A80] shrink-0" />
          <span>Editar</span>
          <span className="w-1.5 h-1.5 rounded-full bg-[#A0A6AA] shrink-0" />
        </button>
      ) : (
        <button 
          type="button"
          onClick={() => onOpenDetails?.()}
          className="bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 px-3 py-1 rounded-l text-[12px] font-semibold shadow-xs transition-colors h-7 flex items-center gap-1.5 cursor-pointer"
          title="Editar / Ver Detalhes do Envio"
        >
          <Edit3 className="w-3 h-3 text-slate-500" />
          <span>Editar</span>
        </button>
      )}

      {/* Botão Dropdown */}
      <button 
        type="button"
        onClick={() => setIsOpen(!isOpen)}
        className={`${
          isBilled 
            ? "bg-[#f5ecdf] border-[#d8c5b2] text-[#6e4e2e] hover:bg-[#ebdcc8]" 
            : "bg-slate-100 border-slate-300 hover:bg-slate-200 text-slate-700"
        } border border-l-0 px-1.5 py-1 rounded-r shadow-xs transition-colors h-7 flex items-center cursor-pointer`}
      >
        <ChevronDown className={`w-4 h-4 transition-transform ${isOpen ? "rotate-180" : ""}`} />
      </button>

      {isOpen && (
        <div className="absolute top-full right-0 mt-1 w-64 bg-white border border-slate-200 rounded-xl shadow-xl py-1.5 z-50 text-left animate-in fade-in-50 zoom-in-95 duration-150 font-sans">
          
          {/* Badge Informativo de Envio Faturado (Castanho Claro) */}
          {isBilled && (
            <div className="mx-2 mb-1.5 px-2.5 py-1.5 rounded-lg bg-[#fbf7f2] border border-[#d8c5b2] flex items-center justify-between text-[11px] font-bold text-[#6e4e2e] shadow-2xs">
              <span className="flex items-center gap-1.5">
                <Lock className="w-3.5 h-3.5 text-[#8f5d30] shrink-0" />
                Envio Faturado
              </span>
              <span className="text-[10px] bg-[#eddccb] text-[#5c3e21] px-1.5 py-0.5 rounded font-mono font-bold">
                🔒 Bloqueado
              </span>
            </div>
          )}

          {/* 1. Detalhes Principais */}
          <div className="px-1.5 py-1">
            <button 
              type="button"
              onClick={() => {
                setIsOpen(false)
                onOpenDetails?.()
              }}
              className="w-full flex items-center gap-2.5 px-2.5 py-2 hover:bg-blue-50 hover:text-blue-800 rounded-lg text-xs text-slate-800 font-bold transition-colors cursor-pointer"
            >
              <Package className="w-4 h-4 text-blue-600" />
              <span>Ver Detalhes & Rastreio</span>
            </button>
          </div>

          <div className="h-px bg-slate-100 my-1" />

          {/* 2. Impressão & Download da Guia/Etiqueta */}
          <div className="px-1.5 py-1">
            <button 
              type="button"
              onClick={handlePrint}
              disabled={isProcessing || isVoided}
              className="w-full flex items-center gap-2.5 px-2.5 py-1.5 hover:bg-slate-50 rounded-lg text-xs text-slate-700 font-semibold transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {isProcessing ? (
                <Loader2 className="w-4 h-4 text-emerald-600 animate-spin" />
              ) : (
                <Printer className="w-4 h-4 text-emerald-600" />
              )}
              <span>Imprimir Etiqueta</span>
            </button>

            <button 
              type="button"
              onClick={handleDownload}
              disabled={isProcessing || isVoided}
              className="w-full flex items-center gap-2.5 px-2.5 py-1.5 hover:bg-slate-50 rounded-lg text-xs text-slate-700 font-semibold transition-colors cursor-pointer disabled:opacity-50"
            >
              <Download className="w-4 h-4 text-emerald-600" />
              <span>Descarregar Etiqueta Oficial</span>
            </button>
          </div>

          <div className="h-px bg-slate-100 my-1" />

          {/* 3. Ações Avançadas: Devolução & Eliminar */}
          <div className="px-1.5 py-1">
            <div className="px-2 py-0.5 text-[10px] font-bold text-slate-400 uppercase tracking-wider">Ações de Gestão</div>

            {/* Duplicar Envio */}
            <button 
              type="button"
              onClick={() => {
                setIsOpen(false)
                setIsDuplicateOpen(true)
              }}
              disabled={isDelivered}
              title={isDelivered ? "Envio entregue: não é possível duplicar." : undefined}
              className="w-full flex items-center gap-2.5 px-2.5 py-1.5 hover:bg-teal-50 rounded-lg text-xs text-teal-800 font-semibold transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:bg-transparent"
            >
              <Copy className="w-4 h-4 text-[#007F8B]" />
              <span>Duplicar Envio</span>
            </button>

            {/* Criar Devolução */}
            <button 
              type="button"
              onClick={handleCreateReturn}
              disabled={isCreatingReturn || isVoided || isDelivered}
              title={isDelivered ? "Envio entregue: não é possível criar devolução." : undefined}
              className="w-full flex items-center gap-2.5 px-2.5 py-1.5 hover:bg-amber-50 rounded-lg text-xs text-amber-800 font-semibold transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:bg-transparent mt-0.5"
            >
              {isCreatingReturn ? (
                <Loader2 className="w-4 h-4 text-amber-600 animate-spin" />
              ) : (
                <Undo2 className="w-4 h-4 text-amber-600" />
              )}
              <span>Criar Devolução</span>
            </button>

            {/* Eliminar Envio (Desativado e com Trava se Faturado) */}
            {isBilled ? (
              <div 
                className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs text-slate-400 font-semibold cursor-not-allowed bg-slate-50 mt-0.5 border border-slate-200/80 select-none"
                title="🔒 Este envio já foi faturado e não pode ser eliminado para garantir conformidade fiscal."
              >
                <div className="flex items-center gap-2">
                  <Trash2 className="w-4 h-4 text-slate-300 shrink-0" />
                  <span className="line-through text-slate-400">Anular Envio</span>
                </div>
                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-bold bg-[#eddccb] text-[#5c3e21]">
                  <Lock className="w-2.5 h-2.5 text-[#8f5d30] shrink-0" /> Faturado
                </span>
              </div>
            ) : (
              <button 
                type="button"
                onClick={handleDelete}
                disabled={isDeleting || !canVoid}
                title={canVoid ? undefined : "Só é possível anular antes da recolha / primeiro scan da transportadora."}
                className="w-full flex items-center gap-2.5 px-2.5 py-1.5 hover:bg-red-50 rounded-lg text-xs text-red-700 font-semibold transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:bg-transparent mt-0.5"
              >
                {isDeleting ? (
                  <Loader2 className="w-4 h-4 text-red-600 animate-spin" />
                ) : (
                  <Trash2 className="w-4 h-4 text-red-600" />
                )}
                <span>Anular Envio</span>
              </button>
            )}

            {canHardDelete && !isBilled && (
              <button
                type="button"
                onClick={handleHardDelete}
                disabled={isDeleting}
                className="w-full flex items-center gap-2.5 px-2.5 py-1.5 hover:bg-red-100 rounded-lg text-xs text-red-800 font-bold transition-colors cursor-pointer disabled:opacity-50 mt-0.5"
                title="Apenas para limpeza de testes"
              >
                <Trash2 className="w-4 h-4 text-red-700" />
                <span>Eliminar definitivamente</span>
              </button>
            )}
          </div>

          <div className="h-px bg-slate-100 my-1" />

          {/* 4. Ações de Transportadora */}
          <div className="px-1.5 py-1 bg-red-50/40 rounded-lg mx-1 my-0.5">
            <div className="px-2 py-0.5 text-[10px] font-black text-red-600 uppercase tracking-wider">Ações de Transportadora</div>

            {isEmittableDraft && (
              <button
                type="button"
                onClick={handleEmitCtt}
                disabled={isEmitting}
                className="w-full flex items-center gap-2.5 px-2.5 py-1.5 bg-white hover:bg-red-100/60 rounded-md text-xs text-red-700 font-bold transition-colors cursor-pointer disabled:opacity-50 mb-0.5"
              >
                {isEmitting ? <Loader2 className="w-3.5 h-3.5 text-red-600 animate-spin" /> : <Truck className="w-3.5 h-3.5 text-red-600" />}
                <span>{isEmitting ? `A emitir na ${draftCarrierName}...` : `Emitir Guia ${draftCarrierName}`}</span>
              </button>
            )}
            


            <button 
              type="button"
              onClick={handleSyncTracking}
              disabled={isProcessing}
              className="w-full flex items-center gap-2.5 px-2.5 py-1.5 hover:bg-red-100/60 rounded-md text-xs text-red-700 font-semibold transition-colors cursor-pointer disabled:opacity-50"
            >
              <RotateCcw className={`w-3.5 h-3.5 text-red-600 ${isProcessing ? "animate-spin" : ""}`} />
              <span>Sincronizar Pickagens</span>
            </button>
          </div>

          <div className="h-px bg-slate-100 my-1" />

          {/* 5. Enviar por E-mail */}
          <div className="px-1.5 py-0.5">
            <button 
              type="button"
              onClick={() => {
                notify.info(`O envio de detalhes por e-mail ainda não está disponível (${effectiveRef}).`)
                setIsOpen(false)
              }}
              className="w-full flex items-center gap-2.5 px-2.5 py-1.5 hover:bg-slate-50 rounded-lg text-xs text-slate-500 font-medium transition-colors cursor-pointer"
            >
              <Mail className="w-3.5 h-3.5 text-slate-400" />
              <span>Enviar por e-mail...</span>
            </button>
          </div>

        </div>
      )}

      {isDuplicateOpen && effectiveId && (
        <DuplicateShipmentModal
          shipmentId={effectiveId}
          trackingRef={effectiveRef}
          onClose={() => setIsDuplicateOpen(false)}
        />
      )}
    </div>
  )
}
