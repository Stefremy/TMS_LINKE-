"use client"
import { BillingTabs } from "../BillingTabs"
import { notify } from "@/lib/notify"
import type { Cliente } from "@/app/ops/entidades/clientes/types"
import type { ShipmentRecord } from "@/lib/services/shipments/types"
import type { BillingStatement } from "@/lib/billing/types"
import type { getMoloniConfigAction } from "@/app/actions/moloni"
import { errorMessage } from "@/lib/errors"


import * as React from "react"
import {CreditNoteButton} from "../notas-credito/components/CreditNoteButton"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { Trash2, FolderOpen, FileText, ChevronDown, ChevronRight, Euro, Plug, ReceiptText, Loader2, AlertCircle, Download, Calendar, Package, CheckCircle2, X, Mail, Send, Search } from "lucide-react"
import { groupInvoiceArchive, isInvoicePaid } from "@/lib/billing/invoice-archive"
import { PENDING_FILTERS, PENDING_SORTS, viewPendingClients, type PendingFilter, type PendingSort } from "@/lib/billing/pending-clients-view"
import { InvoiceIssueButton } from "./InvoiceIssueButton"
import { AnimatedDisclosure } from "./AnimatedDisclosure"
import { StoreAvatar } from "./StoreAvatar"
import { resolveShipmentTaxRate } from "@/lib/billing/shipment-invoice-lines"
import { outstandingWithVat } from "@/lib/billing/planning"
import { PeriodStatementCard } from './PeriodStatementCard'
import type { PeriodStatement } from '@/lib/billing/recurring-statements'
import { billingViewFiltersUrl, type BillingViewSelection } from "@/lib/billing/view-filters"
import { addCalendarDays } from '@/lib/billing/recurring-periods'
import { MoloniConnectModal } from "./MoloniConnectModal"
import { useIssueInvoiceDialog } from "./IssueInvoiceDialog"
import { ReceiptAmountField } from "./ReceiptAmountField"
import { invoiceReceipts, isPartiallyPaid, paidPercent } from "@/lib/billing/partial-payments"

/** "Fatura-recibo" (FR, issued already paid) vs "Fatura" (FT, needs a separate recibo). Older records only have the number prefix. */
function DocumentKindBadge({ stmt }: { stmt: { document_type?: string; moloni_document_number?: string | number | null } }) {
  const isFR = stmt.document_type === "FR" || /^\s*FR\b/i.test(String(stmt.moloni_document_number ?? ""))
  return <span className={`font-sans rounded px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide border ${isFR
    ? "bg-emerald-50 text-emerald-800 border-emerald-200" : "bg-slate-50 text-slate-700 border-slate-200"}`}>
    {isFR ? "Fatura-recibo" : "Fatura"}
  </span>
}

export default function ContasCorrenteClient({ 
  clients, 
  shipments, 
  statements = [],
  periodStatements = [],
  initialSelection,
  planningPanel,
  customInvoicesPanel,
  moloniConfig,
  defaultPaymentDays = 30,
  canDeleteTests = false
}: { 
  clients: Cliente[]
  shipments: ShipmentRecord[]
  statements?: BillingStatement[]
  periodStatements?: PeriodStatement[]
  initialSelection?: BillingViewSelection
  planningPanel?: React.ReactNode
  customInvoicesPanel?: React.ReactNode
  moloniConfig?: Awaited<ReturnType<typeof getMoloniConfigAction>>
  defaultPaymentDays?: number
  canDeleteTests?: boolean
}) {
  const router = useRouter()
  const { ask: askIssue, dialog: issueDialog } = useIssueInvoiceDialog()
  // Prazo da ficha do cliente; sem prazo próprio usa o prazo por omissão da empresa.
  const clientPaymentDays = (client?: Partial<Cliente>) =>
    typeof client?.payment_due_days === "number" ? client.payment_due_days : defaultPaymentDays

  // Format Moloni document number: "13" → "FT 2026/13" (or pass through if already formatted)
  const formatFTNumber = (num: string | number | null | undefined): string | null => {
    if (!num) return null
    const s = String(num).trim()
    if (!s) return null
    // Already has prefix (e.g. "FT 2026/13") — return as-is
    if (s.includes('/') || s.toUpperCase().startsWith('FT')) return s
    // Raw sequential number — compose with current year
    return `FT ${new Date().getFullYear()}/${s}`
  }

  const [expandedClient, setExpandedClient] = React.useState<string | null>(null)
  const [showHistory, setShowHistory] = React.useState<boolean>(true)
  const [archiveSearch, setArchiveSearch] = React.useState("")
  const [archiveFrom, setArchiveFrom] = React.useState("")
  const [archiveTo, setArchiveTo] = React.useState("")
  const [archiveKind, setArchiveKind] = React.useState<"faturas" | "recibos">("faturas")
  const [pendingSearch, setPendingSearch] = React.useState("")
  const [pendingFilter, setPendingFilter] = React.useState<PendingFilter>("all")
  const [pendingSort, setPendingSort] = React.useState<PendingSort>("total")
  const [expandedArchiveStores, setExpandedArchiveStores] = React.useState<Set<string>>(new Set())
  const [openActionMenuId, setOpenActionMenuId] = React.useState<string | null>(null)
  const [isMoloniModalOpen, setIsMoloniModalOpen] = React.useState<boolean>(false)
  const [issuedStatement, setIssuedStatement] = React.useState<{
    statementNumber: string
    url: string
    clientName: string
    totalValue: number
    moloniPdf?: string | null
    warning?: string | null
    moloniDocumentNumber?: string | null
  } | null>(null)
  
  // Filtros
  const [startDate, setStartDate] = React.useState<string>(initialSelection?.startDate || "")
  const [endDate, setEndDate] = React.useState<string>(initialSelection?.endDate || "")
  const [periodClientFilter, setPeriodClientFilter] = React.useState<string | null>(null)
  const [periodShipments, setPeriodShipments] = React.useState<ShipmentRecord[] | null>(null)
  const [isLoading, setIsLoading] = React.useState<boolean>(false)
  const [isIssuingInvoice, setIsIssuingInvoice] = React.useState(false)
  const invoiceInFlight = React.useRef(false)

  // Modal emissão de recibo
  const [receiptModalStmt, setReceiptModalStmt] = React.useState<BillingStatement | null>(null)
  const [receiptDate, setReceiptDate] = React.useState<string>(new Date().toISOString().split('T')[0])
  const [receiptPaymentMethod, setReceiptPaymentMethod] = React.useState<number>(3320318)
  const [receiptNotes, setReceiptNotes] = React.useState<string>("")
  const [receiptAmount, setReceiptAmount] = React.useState<number | null>(null)
  const [availablePaymentMethods, setAvailablePaymentMethods] = React.useState<Array<{ payment_method_id: number; name: string }>>([
    { payment_method_id: 3320318, name: "Transferência Bancária" },
    { payment_method_id: 3320323, name: "Multibanco / MB Way" },
    { payment_method_id: 3320308, name: "Numerário" },
    { payment_method_id: 3320313, name: "Cheque" },
  ])
  
  // Envios excluídos manualmente pelo utilizador
  const [excludedShipmentIds, setExcludedShipmentIds] = React.useState<Set<string>>(new Set())

  // Modo de agrupamento da fatura Moloni (Agrupada por serviço e soma total vs Detalhada)
  const groupInvoicesByService = initialSelection?.grouping !== "detailed"

  // Modal de envio de fatura por email
  const [emailModalStmt, setEmailModalStmt] = React.useState<Pick<BillingStatement, "statement_number" | "total_value"> & Partial<BillingStatement> | null>(null)
  const [emailRecipient, setEmailRecipient] = React.useState<string>("")
  const [emailIncludeMoloni, setEmailIncludeMoloni] = React.useState<boolean>(true)
  const [emailIncludeStatement, setEmailIncludeStatement] = React.useState<boolean>(true)
  const [emailIncludeExcel, setEmailIncludeExcel] = React.useState<boolean>(true)
  const invoiceEmailInFlight = React.useRef(false)
  const [isSendingEmail, setIsSendingEmail] = React.useState<boolean>(false)
  const [emailFeedback, setEmailFeedback] = React.useState<{ type: "success" | "error"; message: string } | null>(null)

  const handleOpenEmailModal = (stmt: Pick<BillingStatement, "statement_number" | "total_value"> & Partial<BillingStatement>) => {
    setOpenActionMenuId(null)
    setEmailModalStmt(stmt)
    const client = clients.find((c) => c.id === stmt.client_id || (c.legal_name || c.short_name) === stmt.client_name)
    setEmailRecipient(client?.billing_email || client?.email || "")
    setEmailIncludeMoloni(Boolean(stmt.moloni_document_pdf || stmt.moloni_document_id))
    setEmailIncludeStatement(true)
    setEmailIncludeExcel(true)
    setEmailFeedback(null)
  }

  const renderResendInvoiceButton = (stmt: (typeof statements)[number]) => !stmt.is_pro_forma &&
    (stmt.moloni_document_pdf || stmt.moloni_document_id) ? (
      <button type="button"
        aria-label={`Reenviar fatura ${stmt.moloni_document_number || stmt.statement_number || stmt.id} por e-mail`}
        title="Reenviar fatura por e-mail"
        onClick={event => { event.stopPropagation(); handleOpenEmailModal(stmt) }}
        className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--surface-bg)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--accent)] transition-colors hover:bg-[var(--accent-soft)]">
        <Mail aria-hidden="true" strokeWidth={1.75} className="h-4 w-4" />
        Reenviar e-mail
      </button>
    ) : null

  /** After a manual issue: email the Moloni invoice + extrato to the client's billing email. Never blocks the issue. */
  const autoSendInvoiceEmail = async (statementNumber: string, client?: Partial<Cliente>) => {
    const recipient = (client?.billing_email || client?.email || "").trim()
    if (!recipient.includes("@")) {
      notify.warning("Fatura emitida, mas o cliente não tem email. Use \"Enviar Fatura por Email\".")
      return
    }
    try {
      const { sendStatementInvoiceEmailAction } = await import("@/app/actions/moloni")
      const res = await sendStatementInvoiceEmailAction({ statementIdOrNumber: statementNumber, recipientEmail: recipient, includeMoloniPdf: true, includeStatementPdf: true })
      if (res.success) notify.success(`Fatura enviada por email para ${recipient}.`)
      else notify.error(`Fatura emitida, mas o email falhou: ${res.error || "erro desconhecido"}. Use \"Enviar Fatura por Email\".`)
    } catch {
      notify.error("Fatura emitida, mas não foi possível confirmar o envio do email. Verifique antes de reenviar.")
    }
  }

  const handleSendInvoiceEmail = async () => {
    if (!emailModalStmt || invoiceEmailInFlight.current) return
    if (!emailRecipient || !emailRecipient.includes("@")) {
      setEmailFeedback({ type: "error", message: "Por favor introduza um endereço de email válido." })
      return
    }

    invoiceEmailInFlight.current = true
    setIsSendingEmail(true)
    setEmailFeedback(null)

    try {
      const { sendStatementInvoiceEmailAction } = await import("@/app/actions/moloni")
      const res = await sendStatementInvoiceEmailAction({
        statementIdOrNumber: emailModalStmt.statement_number || emailModalStmt.id || "",
        recipientEmail: emailRecipient,
        includeMoloniPdf: emailIncludeMoloni,
        includeStatementPdf: emailIncludeStatement,
        includeStatementExcel: emailIncludeExcel,
      })

      if (res.success) {
        setEmailFeedback({ type: "success", message: res.message || `Fatura enviada para ${emailRecipient}!` })
        setTimeout(() => {
          setEmailModalStmt(null)
          setEmailFeedback(null)
        }, 2200)
      } else {
        setEmailFeedback({ type: "error", message: res.error || "Não foi possível enviar o email." })
      }
    } catch (err) {
      setEmailFeedback({ type: "error", message: errorMessage(err) || "Erro inesperado ao enviar email." })
    } finally {
      invoiceEmailInFlight.current = false
      setIsSendingEmail(false)
    }
  }

  const toggleExclusion = (shipmentId: string) => {
    setExcludedShipmentIds(prev => {
      const next = new Set(prev)
      if (next.has(shipmentId)) next.delete(shipmentId)
      else next.add(shipmentId)
      return next
    })
  }

  // Archive issued invoices by store and keep outstanding invoices available for receipt issuance.
  const archiveDocuments = React.useMemo(() => [...statements, ...periodStatements], [statements, periodStatements])
  const archiveGroups = React.useMemo(() => groupInvoiceArchive(clients, archiveDocuments, archiveSearch), [clients, archiveDocuments, archiveSearch])
  const invoicedIds = React.useMemo(() => new Set<string>(statements.filter(s => (s.moloni_document_id || s.moloni_document_pdf) && !s.is_pro_forma).flatMap(s => s.shipment_ids || [])), [statements])
  // With a date range the archive becomes one flat list (one line per document), easier to read than per-store boxes.
  const archiveDateActive = Boolean(archiveFrom || archiveTo)
  const archiveRows = React.useMemo(() => {
    if (!archiveDateActive) return []
    const day = (value?: string | null) => value ? new Date(value).toLocaleDateString("sv-SE", { timeZone: "Europe/Lisbon" }) : ""
    return archiveGroups.flatMap(group => group.statements.map(stmt => ({ group, stmt, day: day(stmt.created_at) })))
      .filter(row => row.day && (!archiveFrom || row.day >= archiveFrom) && (!archiveTo || row.day <= archiveTo))
      .sort((a, b) => b.day.localeCompare(a.day) || a.group.name.localeCompare(b.group.name, "pt-PT"))
  }, [archiveGroups, archiveDateActive, archiveFrom, archiveTo])
  // Receipts are filtered by their own date (when the money came in), not the invoice's.
  const archiveReceiptRows = React.useMemo(() => !archiveDateActive ? [] : archiveGroups
    .flatMap(group => group.statements.flatMap(stmt => invoiceReceipts(stmt as BillingStatement).map(receipt => ({ group, stmt: stmt as BillingStatement, receipt }))))
    .filter(({ receipt }) => (!archiveFrom || receipt.date >= archiveFrom) && (!archiveTo || receipt.date <= archiveTo))
    .sort((a, b) => b.receipt.date.localeCompare(a.receipt.date) || a.group.name.localeCompare(b.group.name, "pt-PT")),
  [archiveGroups, archiveDateActive, archiveFrom, archiveTo])
  const archiveDocumentCount = archiveGroups.reduce((count, group) => count + group.statements.length, 0)
  const hasArchiveDocuments = periodStatements.length > 0 || statements.some(stmt => !stmt.is_pro_forma && (stmt.moloni_document_id || stmt.moloni_document_pdf || isInvoicePaid(stmt)))
  const unpaidStatements = React.useMemo(() => statements?.filter((s) => Number(s.outstanding_value ?? s.total_value ?? 0) > 0 && s.status !== 'paid' && !s.moloni_receipt_pdf && !s.moloni_receipt_id && !s.is_pro_forma && Boolean(s.moloni_document_id)) || [], [statements])

  const handleEmitReceipt = async (stmt: BillingStatement) => {
    if (Number(stmt.credited_total || 0) > 0) {
      try {
        const {previewCreditAdjustedReceiptAction} = await import('@/app/actions/credit-notes')
        const result = await previewCreditAdjustedReceiptAction({id:stmt.audit_id||stmt.id,kind:'billing_statement'})
        if (!result.success) {notify.error(result.error);return}
        stmt = {...stmt,receipt_amount:result.data.remainingTotal}
      } catch {
        notify.error('Não foi possível confirmar o valor por liquidar no Moloni. Tente novamente antes de emitir o recibo.')
        return
      }
    }
    if (!moloniConfig?.isConnected) {
      setIsMoloniModalOpen(true)
      return
    }
    // Open the receipt modal instead of confirm()
    setReceiptDate(new Date().toISOString().split('T')[0])
    const defaultMethod = availablePaymentMethods.find(m => /transfer[eê]ncia/i.test(m.name))
    setReceiptPaymentMethod(defaultMethod?.payment_method_id || 3320318)
    setReceiptNotes("")
    setReceiptAmount(null)
    setReceiptModalStmt(stmt)

    // Load actual live payment methods from Moloni
    import("@/app/actions/moloni").then(({ getMoloniPaymentMethodsAction }) => {
      getMoloniPaymentMethodsAction().then(res => {
        if (res.success && res.methods && res.methods.length > 0) {
          setAvailablePaymentMethods(res.methods)
          const m = res.methods.find((x) => /transfer[eê]ncia/i.test(x.name))
          if (m) {
            setReceiptPaymentMethod(m.payment_method_id)
          }
        }
      })
    }).catch(() => {})
  }

  const receiptInFlight = React.useRef(false)
  const handleConfirmReceipt = async () => {
    // Ref, not state: a double-click fires twice before the modal re-renders closed (sent the receipt email twice).
    if (!receiptModalStmt || receiptInFlight.current) return
    receiptInFlight.current = true
    const stmt = receiptModalStmt
    setReceiptModalStmt(null)
    setIsLoading(true)
    try {
      const { emitMoloniReceiptForStatementAction } = await import("@/app/actions/moloni")
      const res = await emitMoloniReceiptForStatementAction(
        stmt.statement_number || stmt.id,
        { date: receiptDate, paymentMethodId: receiptPaymentMethod, notes: receiptNotes || undefined, amount: receiptAmount ?? undefined }
      )
      if (res.success) {
        if (res.moloniReceiptPdf) {
          try {
            const link = document.createElement("a")
            link.href = res.moloniReceiptPdf
            link.setAttribute("download", `Recibo_${(stmt.statement_number || stmt.id).replace(/[\/\\]/g, "_")}.pdf`)
            link.target = "_blank"
            document.body.appendChild(link)
            link.click()
            document.body.removeChild(link)
          } catch (err) {
            console.error("Auto download failed", err)
          }
        }
        const eur = (n: number) => n.toLocaleString("pt-PT", { style: "currency", currency: "EUR" })
        notify.success(res.resumed ? "Foi concluído um recibo anterior que estava por confirmar. Confira a fatura antes de emitir outro."
          : res.settled ? "Recibo emitido com sucesso! A fatura ficou liquidada e está disponível no arquivo da loja."
          : `Recibo parcial de ${eur(res.amount)} emitido. Fica em dívida ${eur(res.remaining)}.`)
        // Email the receipt automatically; a failed email never undoes the receipt.
        try {
          const { sendStatementReceiptEmailAction } = await import("@/app/actions/moloni")
          const mail = await sendStatementReceiptEmailAction(stmt.statement_number || stmt.id)
          if (mail.success) notify.success(`Recibo enviado por email para ${mail.recipient}.`)
          else notify.error(`Recibo emitido, mas o email falhou: ${mail.error}`)
        } catch {
          notify.error("Recibo emitido, mas não foi possível confirmar o envio do email.")
        }
        setTimeout(() => window.location.reload(), 2500)
      } else {
        notify.error(`Erro ao emitir recibo: ${res.error}`)
      }
    } catch (err) {
      notify.error(`Erro ao emitir recibo: ${errorMessage(err) || err}`)
    } finally {
      receiptInFlight.current = false
      setIsLoading(false)
    }
  }

  // Filtrar e agrupar
  const clientDataMap = React.useMemo(() => {
    const map = new Map<string, {
      client: Cliente
      shipments: ShipmentRecord[]
      activeCount: number
      totalValue: number
      totalGross: number
      clientUnpaid: BillingStatement[]
      unpaidTotal: number
      unpaidGross: number
    }>()
    
    const unpaidByStore = new Map(groupInvoiceArchive(clients, unpaidStatements).map(group => [group.key, group.statements]))
    clients.forEach(c => {
      if (periodClientFilter && c.id !== periodClientFilter) return
      const clientUnpaid = unpaidByStore.get(`store:${c.id}`) || []
      const unpaidTotal = clientUnpaid.reduce((acc: number, s) => acc + Number(s.outstanding_value ?? s.total_value ?? 0), 0)
      // Outstanding with VAT: the issued invoice's gross, scaled to what is still owed.
      const unpaidGross = clientUnpaid.reduce((acc: number, s) => acc + (outstandingWithVat(s.invoice_gross == null ? null : Math.round(Number(s.invoice_gross) * 100),
        Math.round(Number(s.outstanding_value ?? s.total_value ?? 0) * 100), Math.round(Number(s.total_value || 0) * 100)) ?? Math.round(Number(s.outstanding_value ?? s.total_value ?? 0) * 123)) / 100, 0)

      map.set(c.id, { 
        client: c, 
        shipments: [], 
        activeCount: 0, 
        totalValue: 0,
        totalGross: 0,
        clientUnpaid,
        unpaidTotal,
        unpaidGross
      })
    })
    
    // Convertemos as datas de filtro para timestamp para ser mais rápido
    const startTs = startDate ? new Date(startDate).getTime() : 0
    // O endDate inclui todo o dia
    const endTs = endDate ? new Date(endDate).getTime() + 86399999 : Infinity

    ;(periodShipments || shipments).forEach(s => {
      if (!s.client_id || !map.has(s.client_id)) return
      
      const sTs = new Date(s.created_at).getTime()
      if (sTs < startTs || sTs > endTs) return // Filtrado por data
      
      const entry = map.get(s.client_id)!
      entry.shipments.push(s)
      
      if (!excludedShipmentIds.has(s.id)) {
        entry.activeCount++
        entry.totalValue += Number(s.sell_price || 0)
        // Same VAT rule as the invoice: islands and exports are exempt.
        entry.totalGross += Number(s.sell_price || 0) * (1 + resolveShipmentTaxRate(s as Parameters<typeof resolveShipmentTaxRate>[0]).vatRate / 100)
      }
    })
    
    // Mostramos clientes que tenham envios após filtro de data OU contas a aguardar recibo
    return Array.from(map.values())
      .filter(x => x.shipments.length > 0 || x.clientUnpaid.length > 0)
      .sort((a, b) => (b.totalValue + b.unpaidTotal) - (a.totalValue + a.unpaidTotal))
  }, [clients, shipments, periodShipments, periodClientFilter, startDate, endDate, excludedShipmentIds, unpaidStatements])
  const visibleClients = React.useMemo(() => viewPendingClients(clientDataMap, { search: pendingSearch, filter: pendingFilter, sort: pendingSort }),
    [clientDataMap, pendingSearch, pendingFilter, pendingSort])
  const pendingFiltered = pendingSearch.trim() !== "" || pendingFilter !== "all"

  return (
    <div className="space-y-6 tms-billing-page">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-lg bg-[var(--surface-bg)] flex items-center justify-center text-[var(--text-secondary)] border border-[var(--border-subtle)]">
            <Euro aria-hidden="true" strokeWidth={1.75} className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-2xl font-semibold text-[var(--text-primary)] tracking-tight">
              Contas Corrente / Faturação
            </h1>
            <p className="text-sm text-[var(--text-secondary)] mt-1">
              Gestão de faturação a clientes e sincronização com software certificado
            </p>
          </div>
        </div>
        
        <div className="flex flex-wrap items-center gap-3">
          {hasArchiveDocuments && (
            <a href="#invoice-archive" onClick={() => setShowHistory(true)} className="flex items-center gap-2 px-3.5 py-2 rounded-md text-xs font-medium text-[var(--text-primary)] bg-[var(--surface-bg)] hover:bg-[var(--surface-muted)] border border-[var(--border-strong)]">
              <FolderOpen aria-hidden="true" strokeWidth={1.75} className="w-4 h-4" /> Arquivo por loja
            </a>
          )}
          <button
            onClick={() => setIsMoloniModalOpen(true)}
            className={`flex items-center gap-2 px-3.5 py-2 border rounded-md font-bold text-xs transition-colors cursor-pointer shadow-2xs ${
              moloniConfig?.isConnected 
                ? "border-[var(--border-subtle)] text-[var(--text-primary)] bg-[var(--surface-bg)] hover:bg-[var(--surface-muted)]"
                : "border-[var(--border-subtle)] text-[var(--text-primary)] bg-[var(--surface-bg)] hover:bg-[var(--surface-muted)]"
            }`}
          >
            {moloniConfig?.isConnected ? (
              <>
                <span className="w-2 h-2 rounded-full bg-[var(--status-success)]" />
                <span>Moloni Ligado ({moloniConfig.companyName || moloniConfig.companyId})</span>
              </>
            ) : (
              <>
                <Plug aria-hidden="true" strokeWidth={1.75} className="w-4 h-4 text-[var(--accent)]" />
                <span>Ligar Moloni</span>
              </>
            )}
          </button>
        </div>
      </div>

      <BillingTabs active="contas" />

      {planningPanel}

      {customInvoicesPanel}

      {/* Aviso de Moloni Desconectado */}
      {!moloniConfig?.isConnected && (
        <div className="p-4 rounded-xl bg-[var(--status-warning-soft)] border border-[rgba(217,119,6,0.25)] text-[var(--text-primary)] flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-2xs">
          <div className="flex items-start gap-3">
            <AlertCircle aria-hidden="true" strokeWidth={1.75} className="w-5 h-5 text-[var(--status-warning)] shrink-0 mt-0.5" />
            <div>
              <p className="text-xs font-bold text-[var(--text-primary)]">Moloni (Fatura Oficial AT) ainda não está ligado</p>
              <p className="text-xs text-[var(--text-secondary)] mt-0.5 leading-relaxed">
                Para emitir a <strong>Fatura Oficial Certificada com QR Code da Autoridade Tributária</strong> e não apenas o extrato interno, ligue a sua conta Moloni em 1 clique.
              </p>
            </div>
          </div>
          <button
            onClick={() => setIsMoloniModalOpen(true)}
            className="px-3.5 py-1.5 bg-[var(--status-warning)] hover:bg-[rgba(217,119,6,0.9)] text-white font-bold text-xs rounded-md shadow-xs transition-colors shrink-0 flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <Plug aria-hidden="true" strokeWidth={1.75} className="w-4 h-4" />
            Ligar Moloni Agora
          </button>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-[11px] text-[var(--text-secondary)]">
        <span>Período dos envios: {startDate || endDate ? `${startDate ? startDate.split('-').reverse().join('/') : 'Início'} a ${endDate ? endDate.split('-').reverse().join('/') : 'hoje'}` : 'Sem filtro de datas'} · Fatura {groupInvoicesByService ? 'agrupada por serviço' : 'detalhada'}</span>
        <div className="flex items-center gap-3">
          {periodClientFilter && <button type="button" onClick={() => { setPeriodClientFilter(null); setPeriodShipments(null); setStartDate(''); setEndDate('') }} className="font-semibold text-[var(--accent)]">Limpar seleção do período</button>}
          <Link href={billingViewFiltersUrl({ startDate, endDate, grouping: groupInvoicesByService ? 'grouped' : 'detailed' })} className="font-semibold text-[var(--accent)] hover:underline">Configurar filtros e faturação</Link>
        </div>
      </div>

      <div id="billing-pending" className="scroll-mt-20 bg-[var(--surface-bg)] border border-[var(--border-subtle)] shadow-2xs rounded-xl overflow-hidden mb-8">
        <div className="flex flex-wrap items-center gap-2 px-4 sm:px-6 py-3 border-b border-[var(--border-subtle)]">
          <label className="relative flex-1 min-w-[200px] max-w-sm">
            <span className="sr-only">Pesquisar cliente</span>
            <Search aria-hidden="true" className="w-4 h-4 text-[var(--text-tertiary)] absolute left-3 top-1/2 -translate-y-1/2" />
            <input type="search" value={pendingSearch} onChange={event => setPendingSearch(event.target.value)} placeholder="Pesquisar por nome, NIF ou código…"
              className="w-full pl-9 pr-3 py-1.5 rounded-md border border-[var(--border-strong)] bg-[var(--surface-bg)] text-xs focus:outline-none focus:ring-2 focus:ring-[var(--accent)]" />
          </label>
          <label className="flex items-center gap-1.5 text-xs text-[var(--text-secondary)]">Mostrar
            <select value={pendingFilter} onChange={event => setPendingFilter(event.target.value as PendingFilter)}
              className="rounded-md border border-[var(--border-strong)] bg-[var(--surface-bg)] px-2 py-1.5 text-xs text-[var(--text-primary)]">
              {PENDING_FILTERS.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
            </select>
          </label>
          <label className="flex items-center gap-1.5 text-xs text-[var(--text-secondary)]">Ordenar por
            <select value={pendingSort} onChange={event => setPendingSort(event.target.value as PendingSort)}
              className="rounded-md border border-[var(--border-strong)] bg-[var(--surface-bg)] px-2 py-1.5 text-xs text-[var(--text-primary)]">
              {PENDING_SORTS.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
            </select>
          </label>
          <span className="ml-auto text-[11px] text-[var(--text-tertiary)] tabular-nums" aria-live="polite">
            {visibleClients.length === clientDataMap.length ? `${clientDataMap.length} clientes` : `${visibleClients.length} de ${clientDataMap.length} clientes`}
          </span>
          {pendingFiltered && <button type="button" onClick={() => { setPendingSearch(""); setPendingFilter("all") }}
            className="text-[11px] font-semibold text-[var(--accent)] hover:underline">Limpar</button>}
        </div>
        <div className="bg-[var(--surface-muted)] border-b border-[var(--border-subtle)] px-6 py-3.5 tms-wide-grid grid-cols-12 gap-4 items-center">
          <div className="col-span-3 text-[11px] font-semibold uppercase tracking-wide text-[var(--text-tertiary)]">Cliente</div>
          <div className="col-span-2 text-[11px] font-semibold uppercase tracking-wide text-[var(--text-tertiary)]">Estado</div>
          <div className="col-span-2 text-[11px] font-semibold uppercase tracking-wide text-[var(--text-tertiary)] text-right">Valor s/ IVA</div>
          <div className="col-span-2 text-[11px] font-semibold uppercase tracking-wide text-[var(--text-tertiary)] text-right">Total c/ IVA</div>
          <div className="col-span-3 text-[11px] font-semibold uppercase tracking-wide text-[var(--text-tertiary)] text-right">Ação</div>
        </div>
        
        <div className="divide-y divide-[var(--border-subtle)]">
          {clientDataMap.length > 0 && visibleClients.length === 0 ? (
             <div className="px-6 py-10 text-center">
               <h3 className="text-sm font-bold text-[var(--text-primary)]">Nenhum cliente corresponde à pesquisa</h3>
               <button type="button" onClick={() => { setPendingSearch(""); setPendingFilter("all") }} className="mt-2 text-xs font-semibold text-[var(--accent)] hover:underline">Limpar pesquisa e filtro</button>
             </div>
          ) : clientDataMap.length === 0 ? (
             <div className="px-6 py-12 text-center">
               <AlertCircle aria-hidden="true" strokeWidth={1.75} className="w-10 h-10 text-[var(--text-tertiary)] mx-auto mb-2.5 opacity-60" />
               <h3 className="text-sm font-bold text-[var(--text-primary)]">Nenhum envio pendente de faturação</h3>
               <p className="text-xs text-[var(--text-tertiary)] mt-1">Todos os envios para este período já foram faturados ou não existem envios.</p>
             </div>
          ) : (
            visibleClients.map(({ client, shipments, activeCount, totalValue, totalGross, clientUnpaid, unpaidTotal, unpaidGross }) => {
              const isExpanded = expandedClient === client.id
              return (
                <div key={client.id} className="flex flex-col transition-colors hover:bg-[var(--surface-muted)]/50">
                  <div 
                    className="px-3 sm:px-5 py-4 tms-billing-row grid gap-3 items-center cursor-pointer select-none group"
                    onClick={() => setExpandedClient(isExpanded ? null : client.id)}
                  >
                    <div className="tms-billing-client flex items-center gap-3">
                      <StoreAvatar name={client.short_name || client.legal_name || "Loja"} logoUrl={client.logo_url} color={client.color} />
                      <div>
                        <p className="font-semibold break-words text-[var(--text-primary)] text-sm group-hover:text-[var(--accent)] transition-colors">
                          {client.legal_name || client.short_name}
                        </p>
                        <p className="text-xs text-[var(--text-tertiary)] tabular-nums">NIF {client.nif || "—"}</p>
                      </div>
                    </div>
                    
                    <div className="tms-billing-count flex flex-col gap-1 text-[11px]">
                      {shipments.length > 0 && (
                        <span className="inline-flex w-fit items-center rounded-full bg-[var(--accent-soft)] px-2 py-0.5 font-medium text-[var(--accent)] tabular-nums">
                          {activeCount === shipments.length ? `${shipments.length} ${shipments.length === 1 ? "envio" : "envios"}` : `${activeCount} de ${shipments.length} envios`}
                        </span>
                      )}
                      {clientUnpaid.length > 0 && (
                        <span className="inline-flex w-fit items-center gap-1.5 rounded-full bg-[var(--status-warning-soft)] px-2 py-0.5 font-medium text-[var(--status-warning)]">
                          <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--status-warning)]" />
                          {clientUnpaid.length} {clientUnpaid.length === 1 ? "fatura por liquidar" : "faturas por liquidar"}
                        </span>
                      )}
                    </div>
                    
                    <div className="tms-billing-total text-right">
                      <span className="tms-mobile-only justify-end text-[10px] uppercase tracking-wide text-[var(--text-tertiary)]">s/ IVA</span>
                      {shipments.length > 0 ? (
                        <>
                          <p className="text-[var(--text-secondary)] text-sm tabular-nums">
                            {totalValue.toLocaleString("pt-PT", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €
                          </p>
                          {clientUnpaid.length > 0 && (
                            <p className="text-[11px] font-medium text-[var(--status-warning)] tabular-nums mt-0.5">
                              + {unpaidTotal.toLocaleString("pt-PT", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} € por liquidar
                            </p>
                          )}
                        </>
                      ) : (
                        <>
                          <p className="text-[var(--status-warning)] text-sm tabular-nums">
                            {unpaidTotal.toLocaleString("pt-PT", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €
                          </p>
                          <p className="text-[11px] font-medium text-[var(--status-warning)] mt-0.5">
                            por liquidar
                          </p>
                        </>
                      )}
                    </div>
                    
                    <div className="tms-billing-total text-right">
                      <span className="tms-mobile-only justify-end text-[10px] uppercase tracking-wide text-[var(--text-tertiary)]">c/ IVA</span>
                      {shipments.length > 0 ? (
                        <>
                          <p className="font-semibold text-[var(--text-primary)] text-sm tabular-nums">
                            {totalGross.toLocaleString("pt-PT", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €
                          </p>
                          {clientUnpaid.length > 0 && (
                            <p className="text-[11px] font-medium text-[var(--status-warning)] tabular-nums mt-0.5">
                              + {unpaidGross.toLocaleString("pt-PT", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} € por liquidar
                            </p>
                          )}
                        </>
                      ) : (
                        <>
                          <p className="font-semibold text-[var(--status-warning)] text-sm tabular-nums">
                            {unpaidGross.toLocaleString("pt-PT", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €
                          </p>
                          <p className="text-[11px] font-medium text-[var(--status-warning)] mt-0.5">
                            por liquidar
                          </p>
                        </>
                      )}
                    </div>
                    
                    <div className="tms-billing-actions flex flex-nowrap items-center justify-end gap-2">
                      {shipments.length > 0 ? (
                        <>
                          <button
                            type="button"
                            disabled={activeCount === 0}
                            onClick={(e) => {
                              e.stopPropagation()
                              const ids = shipments.filter(s => !excludedShipmentIds.has(s.id)).map(s => s.id)
                              window.open(`/api/statements/preview-pdf?client=${encodeURIComponent(client.id)}&ids=${ids.join(",")}`, "_blank", "noopener")
                            }}
                            title="Extrato TMS detalhado dos envios selecionados, sem emitir fatura"
                            className="flex items-center justify-center gap-1.5 px-2.5 py-1.5 bg-[var(--surface-bg)] hover:bg-[var(--surface-muted)] text-[var(--text-primary)] border border-[var(--border-strong)] font-medium text-xs rounded-md shadow-2xs transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                          >
                            <FileText aria-hidden="true" strokeWidth={1.75} className="w-4 h-4" />
                            Extrato
                          </button>
                          <InvoiceIssueButton
                            clientName={client.legal_name || client.short_name}
                            disabled={activeCount === 0 || isIssuingInvoice}
                            onIssue={async () => {
                              const issue = await askIssue({
                                clientName: client.legal_name || client.short_name,
                                paymentDays: clientPaymentDays(client),
                                details: [
                                  { label: "Envios", value: String(activeCount) },
                                  { label: "Total (s/ IVA)", value: `${totalValue.toLocaleString('pt-PT', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}€` },
                                  { label: "Modo", value: groupInvoicesByService ? "Agrupada por serviço" : "Detalhada (1 linha por envio)" },
                                ],
                              })
                              if (issue === null) return
                              
                              if (invoiceInFlight.current) return
                              invoiceInFlight.current = true
                              setIsIssuingInvoice(true)
                              try {
                                const activeShipments = shipments.filter(s => !excludedShipmentIds.has(s.id))
                                const { emitInvoiceAction } = await import("@/app/actions/moloni")
                                const res = await emitInvoiceAction(client.id, activeShipments.map(s => s.id), false, groupInvoicesByService, false, issue)
                                if (!res?.success || !res.statementNumber || !res.moloniDocumentId) {
                                  notify.error(`Erro ao emitir fatura: ${res?.error || "O Moloni não confirmou a emissão."}`)
                                  return
                                }
                                const stmtNum = res.statementNumber
                                setPeriodShipments(null)
                                setPeriodClientFilter(null)
                                const officialPdfUrl = `/api/statements/${encodeURIComponent(stmtNum)}/moloni-pdf`
                                const fallbackUrl = `/api/statements/${encodeURIComponent(stmtNum)}/pdf`
                                // Download only the official invoice. The statement remains an explicit option.
                                if (res.moloniDocumentPdf) {
                                  const link = document.createElement("a")
                                  link.href = officialPdfUrl
                                  link.download = `Fatura_Oficial_${stmtNum.replace(/[\/\\]/g, "_")}.pdf`
                                  link.target = "_blank"
                                  document.body.appendChild(link)
                                  link.click()
                                  link.remove()
                                }
                                setIssuedStatement({
                                  statementNumber: stmtNum,
                                  url: fallbackUrl,
                                  clientName: client.legal_name || client.short_name,
                                  totalValue,
                                  moloniPdf: officialPdfUrl,
                                  moloniDocumentNumber: res.moloniDocumentNumber || null,
                                  warning: res.moloniError || null,
                                })
                                setExpandedClient(client.id)
                                router.refresh()
                                void autoSendInvoiceEmail(stmtNum, client)
                              } catch {
                                notify.critical("Não foi possível confirmar o resultado da emissão. Consulte o Moloni antes de repetir para evitar uma fatura duplicada.")
                              } finally {
                                invoiceInFlight.current = false
                                setIsIssuingInvoice(false)
                              }
                            }}
                          />
                        </>
                      ) : clientUnpaid.length > 0 ? (
                        <>
                          {clientUnpaid[0].moloni_document_id && !clientUnpaid[0].is_pro_forma && (
                            <button
                              onClick={(e) => {
                                e.stopPropagation()
                                handleEmitReceipt(clientUnpaid[0])
                              }}
                              className="flex items-center justify-center gap-1.5 px-2.5 py-1.5 bg-[var(--surface-bg)] hover:bg-[var(--surface-muted)] text-[var(--text-primary)] border border-[var(--border-strong)] font-medium text-xs rounded-md shadow-2xs transition-colors"
                            >
                              <ReceiptText aria-hidden="true" strokeWidth={1.75} className="w-4 h-4" />
                              Emitir Recibo
                            </button>
                          )}
                          {(clientUnpaid[0].moloni_document_pdf || clientUnpaid[0].moloni_document_id) && (
                            <a 
                              href={`/api/statements/${encodeURIComponent(clientUnpaid[0].statement_number || clientUnpaid[0].id)}/moloni-pdf`}
                              target="_blank"
                              rel="noreferrer"
                              onClick={(e) => e.stopPropagation()}
                              className="p-1.5 text-[var(--text-tertiary)] hover:bg-[var(--surface-muted)] hover:text-[var(--accent)] rounded-md transition-colors"
                              title="Descarregar Fatura Moloni"
                            >
                              <Download aria-hidden="true" strokeWidth={1.75} className="w-4 h-4" />
                            </a>
                          )}
                        </>
                      ) : null}

                      <div className="text-[var(--text-tertiary)] p-1">
                        {isExpanded ? <ChevronDown aria-hidden="true" strokeWidth={1.75} className="w-4 h-4" /> : <ChevronRight aria-hidden="true" strokeWidth={1.75} className="w-4 h-4" />}
                      </div>
                    </div>
                  </div>
                  
                  {isExpanded && shipments.length > 0 && (
                    <div className="bg-[var(--surface-muted)]/40 border-t border-[var(--border-subtle)] px-6 py-4 pl-14">
                      <div className="bg-[var(--surface-bg)] rounded-lg border border-[var(--border-subtle)] overflow-hidden shadow-2xs">
                        <div className="bg-[var(--surface-muted)] border-b border-[var(--border-subtle)] px-4 py-2 flex items-center justify-between">
                          <div className="flex items-center gap-2">
                            <FileText aria-hidden="true" strokeWidth={1.75} className="w-4 h-4 text-[var(--text-tertiary)]" />
                            <span className="text-xs font-bold text-[var(--text-primary)]">Detalhe de Novos Envios</span>
                          </div>
                          <p className="text-[10px] text-[var(--text-tertiary)] font-medium">
                            Desmarca os envios que não pretendes incluir na fatura.
                          </p>
                        </div>
                        <div className="divide-y divide-[var(--border-subtle)] max-h-80 overflow-y-auto">
                          {shipments.map((s) => {
                            const isExcluded = excludedShipmentIds.has(s.id)
                            return (
                              <div 
                                key={s.id} 
                                className={`px-4 py-2 flex items-center justify-between hover:bg-[var(--surface-muted)]/50 cursor-pointer transition-colors ${isExcluded ? "opacity-40 bg-[var(--surface-muted)]/20" : ""}`}
                                onClick={() => toggleExclusion(s.id)}
                              >
                                <div className="flex items-center gap-3">
                                  <input 
                                    type="checkbox"
                                    checked={!isExcluded}
                                    onChange={() => {}} 
                                    className="rounded border-[var(--border-strong)] accent-[var(--accent)] text-[var(--accent)] h-3.5 w-3.5 pointer-events-none"
                                  />
                                  <div>
                                    <p className="text-xs font-bold text-[var(--text-primary)] flex items-center gap-1.5 font-mono">
                                      <span className={isExcluded ? "line-through text-[var(--text-tertiary)]" : ""}>{s.tracking_number || s.reference || "S/ Ref"}</span>
                                      {s.is_return && (
                                        <span className="px-1.5 py-0.2 rounded bg-[var(--status-warning-soft)] text-[var(--status-warning)] border border-[rgba(217,119,6,0.2)] text-[9px] font-bold uppercase tracking-wider font-sans">
                                          Retorno
                                        </span>
                                      )}
                                    </p>
                                    <p className="text-[11px] text-[var(--text-tertiary)] font-medium mt-0.5 truncate max-w-[300px]">
                                      Para: {s.recipient_name} ({s.recipient_city})
                                    </p>
                                  </div>
                                </div>
                                <div className="text-right">
                                  <p className="text-xs font-bold text-[var(--text-primary)] font-mono">
                                    {Number(s.sell_price || 0).toLocaleString("pt-PT", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}€
                                  </p>
                                  <p className="text-[10px] text-[var(--text-tertiary)]">
                                    {new Date(s.created_at).toLocaleDateString("pt-PT")}
                                  </p>
                                </div>
                              </div>
                            )
                          })}
                        </div>
                      </div>
                    </div>
                  )}
                    
                  {/* Unpaid Statements for this client */}
                  {isExpanded && clientUnpaid.length > 0 && (
                    <div className="bg-[var(--surface-muted)]/40 px-3 sm:px-5 pb-4">
                      <div className="bg-[var(--surface-bg)] rounded-lg border border-[rgba(217,119,6,0.25)] overflow-hidden shadow-2xs">
                        <div className="bg-[var(--status-warning-soft)]/50 border-b border-[rgba(217,119,6,0.2)] px-4 py-2 flex items-center justify-between">
                          <div className="flex items-center gap-2">
                            <AlertCircle aria-hidden="true" strokeWidth={1.75} className="w-4 h-4 text-[var(--status-warning)]" />
                            <span className="text-xs font-bold text-[var(--status-warning)]">Contas a Receber (Faturas Moloni Emitidas - Aguardando Recibo)</span>
                          </div>
                          <span className="text-[10px] text-[var(--status-warning)] font-semibold">
                            Após emitir o recibo, a conta fica marcada como paga no arquivo da loja
                          </span>
                        </div>
                        <div className="divide-y divide-[var(--border-subtle)]">
                          {clientUnpaid.map(stmt => (
                            <div key={stmt.id} className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 hover:bg-[var(--surface-muted)]/50 transition-colors">
                              <div>
                                <p className="text-xs font-bold text-[var(--text-primary)] font-mono">{stmt.statement_number}</p>
                                {stmt.credit_notes?.map((note:{id:string;number?:string;total?:number})=><a key={note.id} href={`/api/credit-notes/${note.id}/pdf`} className="mt-1 block text-xs font-medium text-[var(--accent)]">{note.number || 'Nota de crédito'} · {Number(note.total||0).toFixed(2)} €</a>)}
                                {stmt.credit_pending && <span className="mt-1 block text-xs text-amber-800">Nota de crédito em preparação / por confirmar</span>}
                                {formatFTNumber(stmt.moloni_document_number) && (
                                  <p className="text-xs font-medium text-[var(--text-secondary)] font-mono mt-1 flex items-center gap-1.5">
                                    <FileText aria-hidden="true" strokeWidth={1.75} className="w-4 h-4 shrink-0" />
                                    <DocumentKindBadge stmt={stmt} />
                                    {formatFTNumber(stmt.moloni_document_number)}
                                  </p>
                                )}
                                <p className="text-[10px] text-[var(--text-tertiary)] flex items-center gap-2 mt-0.5">
                                  <span>Emitido a {new Date(stmt.created_at).toLocaleDateString("pt-PT")}</span>
                                  <span>•</span>
                                  <span>{stmt.shipments_count || stmt.shipment_ids?.length || 0} envios</span>
                                  <span>•</span>
                                  <span className="text-[var(--status-warning)] font-bold">{isPartiallyPaid(stmt) ? `Parcial · ${paidPercent(stmt)}% pago · ${invoiceReceipts(stmt).length} recibo(s)` : 'Aguardando Recibo'}</span>
                                </p>
                              </div>
                              <div className="flex items-center gap-3">
                                <span className="text-xs font-black text-[var(--text-primary)] font-mono">
                                  {Number(stmt.outstanding_value ?? stmt.total_value ?? 0).toLocaleString("pt-PT", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}€ <span className="font-normal text-[var(--text-tertiary)]">s/ IVA</span>
                                </span>
                                {renderResendInvoiceButton(stmt)}
                                {stmt.moloni_document_id && !stmt.is_pro_forma && !stmt.moloni_receipt_pdf && !stmt.moloni_receipt_id && stmt.status !== 'paid' && (
                                  <CreditNoteButton
                                    source={{id: stmt.audit_id || stmt.id, kind: 'billing_statement'}}
                                    className="whitespace-nowrap shrink-0 px-2.5 py-1 bg-[var(--surface-bg)] hover:bg-[var(--surface-muted)] text-[var(--text-primary)] font-semibold text-[11px] rounded-md border border-[var(--border-subtle)] transition-colors inline-flex items-center gap-1.5 shadow-2xs cursor-pointer"
                                  />
                                )}
                                {stmt.moloni_document_id && !stmt.is_pro_forma && (
                                  <button
                                    onClick={(e) => {
                                      e.stopPropagation()
                                      handleEmitReceipt(stmt)
                                    }}
                                    className="px-2.5 py-1 bg-[var(--status-success-soft)] hover:bg-[var(--accent-soft)] text-[var(--status-success)] font-bold text-[11px] rounded-md border border-[rgba(18,138,71,0.2)] transition-colors flex items-center gap-1.5 shadow-2xs"
                                  >
                                    <ReceiptText aria-hidden="true" strokeWidth={1.75} className="w-4 h-4 text-[var(--status-success)]" />
                                    Emitir Recibo
                                  </button>
                                )}
                                {(stmt.moloni_document_pdf || stmt.moloni_document_id) && (
                                  <a 
                                    href={`/api/statements/${encodeURIComponent(stmt.statement_number || stmt.id)}/moloni-pdf`}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="p-1.5 text-[var(--text-tertiary)] hover:bg-[var(--surface-muted)] hover:text-[var(--accent)] rounded-md transition-colors"
                                    title="Descarregar Fatura Moloni"
                                  >
                                    <Download aria-hidden="true" strokeWidth={1.75} className="w-4 h-4" />
                                  </a>
                                )}
                                <a 
                                  href={`/api/statements/${encodeURIComponent(stmt.statement_number || stmt.id)}/proforma-pdf`}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="p-1.5 text-[var(--text-tertiary)] hover:bg-[var(--surface-muted)] hover:text-[var(--status-warning)] rounded-md transition-colors"
                                  title="Descarregar Fatura Linke"
                                >
                                  <FileText aria-hidden="true" strokeWidth={1.75} className="w-4 h-4" />
                                </a>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              )
            })
            )}
          </div>
        </div>

        {/* Arquivo dos documentos emitidos, organizado por loja */}
        {hasArchiveDocuments && (
          <div id="invoice-archive" className="scroll-mt-6 bg-[var(--surface-bg)] border border-[var(--border-subtle)] shadow-2xs rounded-xl mb-32">
            <button
              type="button"
              aria-expanded={showHistory}
              aria-controls="invoice-archive-content"
              className="w-full text-left bg-[var(--surface-muted)] px-4 sm:px-6 py-4 flex items-center justify-between gap-3 cursor-pointer select-none rounded-xl focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
              onClick={() => { setShowHistory(!showHistory); setOpenActionMenuId(null) }}
            >
              <span className="flex items-center gap-3">
                <span className="w-10 h-10 shrink-0 rounded-xl bg-[var(--surface-bg)] border border-[var(--border-strong)] flex items-center justify-center text-[var(--text-secondary)]">
                  <FolderOpen aria-hidden="true" strokeWidth={1.75} className="w-5 h-5" />
                </span>
                <span>
                  <span role="heading" aria-level={2} className="block text-sm font-bold text-[var(--text-primary)]">Arquivo de Faturas e Extratos por Cliente</span>
                  <span className="block text-xs text-[var(--text-secondary)] mt-0.5">{archiveGroups.length} lojas · {archiveDocumentCount} documentos · Abre uma loja para consultar as faturas</span>
                </span>
              </span>
              <span className="text-[var(--text-tertiary)]">
                <ChevronDown aria-hidden="true" strokeWidth={1.75} className={`w-4 h-4 transition-transform duration-300 motion-reduce:transition-none ${showHistory ? "rotate-0" : "-rotate-90"}`} />
              </span>
            </button>

            <AnimatedDisclosure open={showHistory} id="invoice-archive-content">
              <div className="border-t border-[var(--border-subtle)]">
                <div className="px-4 sm:px-6 py-4 border-b border-[var(--border-subtle)]">
                  <label htmlFor="invoice-archive-search" className="block text-xs font-semibold text-[var(--text-secondary)] mb-1.5">Procurar no arquivo</label>
                  <input id="invoice-archive-search" type="search" value={archiveSearch} onChange={event => {
                    const value = event.target.value
                    setArchiveSearch(value)
                    setExpandedArchiveStores(new Set(value.trim() ? groupInvoiceArchive(clients, archiveDocuments, value).map(group => group.key) : []))
                  }}
                    placeholder="Loja, NIF ou número de fatura"
                    className="w-full max-w-md px-3 py-2 rounded-md border border-[var(--border-subtle)] bg-[var(--surface-bg)] text-sm text-[var(--text-primary)]" />
                  <div className="mt-3 flex flex-wrap items-end gap-3">
                    <label className="text-xs font-semibold text-[var(--text-secondary)]">De
                      <input type="date" value={archiveFrom} max={archiveTo || undefined} onChange={event => setArchiveFrom(event.target.value)}
                        className="mt-1.5 block px-3 py-2 rounded-md border border-[var(--border-subtle)] bg-[var(--surface-bg)] text-sm text-[var(--text-primary)]" />
                    </label>
                    <label className="text-xs font-semibold text-[var(--text-secondary)]">Até
                      <input type="date" value={archiveTo} min={archiveFrom || undefined} onChange={event => setArchiveTo(event.target.value)}
                        className="mt-1.5 block px-3 py-2 rounded-md border border-[var(--border-subtle)] bg-[var(--surface-bg)] text-sm text-[var(--text-primary)]" />
                    </label>
                    {archiveDateActive && <div role="group" aria-label="Tipo de documento" className="flex rounded-md border border-[var(--border-subtle)] overflow-hidden">
                      {(["faturas", "recibos"] as const).map(kind => (
                        <button key={kind} type="button" aria-pressed={archiveKind === kind} onClick={() => setArchiveKind(kind)}
                          className={`px-3 py-2 text-xs font-semibold ${archiveKind === kind ? "bg-[var(--accent)] text-white" : "bg-[var(--surface-bg)] text-[var(--text-secondary)] hover:bg-[var(--surface-muted)]"}`}>
                          {kind === "faturas" ? "Faturas" : "Recibos"}
                        </button>
                      ))}
                    </div>}
                    {archiveDateActive && (
                      <button type="button" onClick={() => { setArchiveFrom(""); setArchiveTo("") }}
                        className="px-3 py-2 rounded-md border border-[var(--border-subtle)] text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-muted)]">Limpar datas</button>
                    )}
                  </div>
                </div>
                {archiveDateActive && archiveKind === "recibos" && (archiveReceiptRows.length === 0 ? <p className="px-6 py-6 text-sm text-[var(--text-tertiary)]">Nenhum recibo nestas datas.</p> : (
                  <div className="overflow-x-auto px-3 sm:px-5 py-4">
                    <table className="w-full text-xs">
                      <thead className="text-left text-[var(--text-secondary)] border-b border-[var(--border-strong)]">
                        <tr>
                          <th scope="col" className="py-2 pr-3 font-semibold">Data</th>
                          <th scope="col" className="py-2 pr-3 font-semibold">Cliente</th>
                          <th scope="col" className="py-2 pr-3 font-semibold">NIF</th>
                          <th scope="col" className="py-2 pr-3 font-semibold">Recibo</th>
                          <th scope="col" className="py-2 pr-3 font-semibold">Fatura</th>
                          <th scope="col" className="py-2 font-semibold text-right">Valor c/ IVA</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--border-subtle)]">
                        {archiveReceiptRows.map(({ group, stmt, receipt }) => (
                          <tr key={`${stmt.id}-${receipt.receipt_id}`} className="hover:bg-[var(--surface-muted)]">
                            <td className="py-2 pr-3 tabular-nums whitespace-nowrap">{receipt.date.split("-").reverse().join("/")}</td>
                            <td className="py-2 pr-3 font-semibold text-[var(--text-primary)]">{group.name}</td>
                            <td className="py-2 pr-3 tabular-nums">{group.nif || "—"}</td>
                            <td className="py-2 pr-3 font-mono">
                              {receipt.pdf ? <a href={receipt.pdf} target="_blank" rel="noreferrer" className="text-[var(--accent)] hover:underline">{receipt.number || `Recibo #${receipt.receipt_id}`}</a> : receipt.number || `Recibo #${receipt.receipt_id}`}
                            </td>
                            <td className="py-2 pr-3 font-mono">{formatFTNumber(stmt.moloni_document_number) || stmt.statement_number}</td>
                            <td className="py-2 text-right font-mono font-bold tabular-nums">{Number(receipt.amount).toLocaleString("pt-PT", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}€</td>
                          </tr>
                        ))}
                      </tbody>
                      <tfoot className="border-t border-[var(--border-strong)] font-bold text-[var(--text-primary)]">
                        <tr>
                          <td colSpan={5} className="py-2 pr-3">{archiveReceiptRows.length} recibos</td>
                          <td className="py-2 text-right font-mono tabular-nums">{archiveReceiptRows.reduce((sum, { receipt }) => sum + Number(receipt.amount), 0).toLocaleString("pt-PT", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}€</td>
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                ))}
                {archiveDateActive && archiveKind === "faturas" && (archiveRows.length === 0 ? <p className="px-6 py-6 text-sm text-[var(--text-tertiary)]">Nenhum documento nestas datas.</p> : (
                  <div className="overflow-x-auto px-3 sm:px-5 py-4">
                    <table className="w-full text-xs">
                      <thead className="text-left text-[var(--text-secondary)] border-b border-[var(--border-strong)]">
                        <tr>
                          <th scope="col" className="py-2 pr-3 font-semibold">Data</th>
                          <th scope="col" className="py-2 pr-3 font-semibold">Cliente</th>
                          <th scope="col" className="py-2 pr-3 font-semibold">NIF</th>
                          <th scope="col" className="py-2 pr-3 font-semibold">Documento</th>
                          <th scope="col" className="py-2 pr-3 font-semibold text-right">Envios</th>
                          <th scope="col" className="py-2 pr-3 font-semibold">Estado</th>
                          <th scope="col" className="py-2 font-semibold text-right">Total s/ IVA</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--border-subtle)]">
                        {archiveRows.map(({ group, stmt, day }) => {
                          const period = stmt.document_type === 'period_statement'
                          const invoice = period ? "" : formatFTNumber((stmt as BillingStatement).moloni_document_number)
                          return (
                            <tr key={stmt.id || stmt.statement_number} className="hover:bg-[var(--surface-muted)]">
                              <td className="py-2 pr-3 tabular-nums whitespace-nowrap">{day.split("-").reverse().join("/")}</td>
                              <td className="py-2 pr-3 font-semibold text-[var(--text-primary)]">{group.name}</td>
                              <td className="py-2 pr-3 tabular-nums">{group.nif || "—"}</td>
                              <td className="py-2 pr-3 font-mono">
                                {period ? "Extrato de período" : (stmt.moloni_document_pdf || stmt.moloni_document_id)
                                  ? <a href={`/api/statements/${encodeURIComponent(stmt.statement_number || stmt.id)}/moloni-pdf`} className="text-[var(--accent)] hover:underline">{invoice || stmt.statement_number}</a>
                                  : stmt.statement_number}
                              </td>
                              <td className="py-2 pr-3 text-right tabular-nums">{period ? "—" : stmt.shipments_count || stmt.shipment_ids?.length || 0}</td>
                              <td className="py-2 pr-3 whitespace-nowrap">{period ? "—" : isInvoicePaid(stmt) ? "Paga" : isPartiallyPaid(stmt) ? `Parcial · ${paidPercent(stmt)}%` : (stmt.moloni_document_pdf || stmt.moloni_document_id) ? "Por pagar" : "Por emitir"}</td>
                              <td className="py-2 text-right font-mono font-bold tabular-nums">{period ? "—" : `${Number(stmt.total_value || 0).toLocaleString("pt-PT", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}€`}</td>
                            </tr>
                          )
                        })}
                      </tbody>
                      <tfoot className="border-t border-[var(--border-strong)] font-bold text-[var(--text-primary)]">
                        <tr>
                          <td colSpan={6} className="py-2 pr-3">{archiveRows.length} documentos</td>
                          <td className="py-2 text-right font-mono tabular-nums">{archiveRows.reduce((sum, { stmt }) => sum + (stmt.document_type === 'period_statement' ? 0 : Number(stmt.total_value || 0)), 0).toLocaleString("pt-PT", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}€</td>
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                ))}
                {!archiveDateActive && archiveGroups.length === 0 && <p className="px-6 py-6 text-sm text-[var(--text-tertiary)]">Nenhum documento encontrado.</p>}
                {!archiveDateActive && archiveGroups.map(group => (
                  <div key={group.key} className={`mx-3 sm:mx-5 my-3 rounded-xl border shadow-2xs transition-colors duration-300 ${expandedArchiveStores.has(group.key) ? "border-[var(--border-strong)]" : "border-[var(--border-subtle)]"}`}>
                    <button type="button" aria-expanded={expandedArchiveStores.has(group.key)}
                      aria-controls={`invoice-store-${encodeURIComponent(group.key)}`}
                      className="w-full flex items-center justify-between gap-3 px-4 sm:px-5 py-4 text-left bg-[var(--surface-muted)] hover:bg-[var(--surface-dim)] rounded-xl cursor-pointer transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
                      onClick={() => { setOpenActionMenuId(null); setExpandedArchiveStores(previous => {
                        const next = new Set(previous)
                        if (next.has(group.key)) next.delete(group.key)
                        else next.add(group.key)
                        return next
                      }) }}>
                      <span className="flex items-center gap-3 min-w-0">
                        <StoreAvatar name={group.name} logoUrl={group.logo_url} color={group.color} />
                        <span className="min-w-0">
                          <span className="block text-xs font-medium text-[var(--text-secondary)] mb-1">Cliente</span>
                          <span className="block text-sm font-bold text-[var(--text-primary)] break-words">{group.name}</span>
                          <span className="block text-xs text-[var(--text-secondary)] mt-1 leading-relaxed">
                            {group.nif && `NIF: ${group.nif} · `}{group.paidCount} faturas pagas{group.periodCount > 0 && ` · ${group.periodCount} extratos de período`}{group.awaitingReceiptCount > 0 && ` · ${group.awaitingReceiptCount} a aguardar recibo`}
                          </span>
                          {group.associationMissing && <span className="block text-xs text-[var(--status-warning)] mt-1">Loja por associar</span>}
                        </span>
                      </span>
                      <span className="flex items-center gap-2 sm:gap-4 shrink-0 text-[var(--text-secondary)]">
                        <span className="hidden sm:inline text-[11px] font-semibold">{expandedArchiveStores.has(group.key) ? "Ocultar documentos" : "Ver documentos"}</span>
                        <span className="px-2 py-1 rounded-md bg-[var(--surface-bg)] border border-[var(--border-subtle)] text-xs font-medium tabular-nums">{group.statements.length}<span className="hidden sm:inline"> documentos</span></span>
                        <ChevronDown aria-hidden="true" strokeWidth={1.75} className={`w-4 h-4 transition-transform duration-300 motion-reduce:transition-none ${expandedArchiveStores.has(group.key) ? "rotate-0" : "-rotate-90"}`} />
                      </span>
                    </button>
                    <AnimatedDisclosure open={expandedArchiveStores.has(group.key)} id={`invoice-store-${encodeURIComponent(group.key)}`}>
                      <div className="p-3 sm:p-5 bg-[var(--surface-bg)] rounded-b-xl border-t border-[var(--border-subtle)]">
                        <div className="flex flex-wrap items-center justify-between gap-1 mb-3 pl-3 sm:pl-4">
                          <h3 className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--text-secondary)]"><FileText aria-hidden="true" strokeWidth={1.75} className="w-4 h-4" />Faturas e períodos de envios</h3>
                          <span className="text-[10px] text-[var(--text-tertiary)]">Mais recentes primeiro</span>
                        </div>
                        <div className="divide-y divide-[var(--border-subtle)]">
                        {group.statements.map((stmt) => stmt.document_type === 'period_statement' ? (
                          <PeriodStatementCard key={stmt.id} statement={stmt} invoicedIds={invoicedIds} onSelect={async period => {
                            const { getPeriodShipmentsForBillingAction } = await import('@/app/actions/recurring-statements')
                            const selected = await getPeriodShipmentsForBillingAction(period.id)
                            setPeriodShipments(selected as unknown as ShipmentRecord[]); setPeriodClientFilter(period.client_id)
                            setStartDate(period.period_start); setEndDate(addCalendarDays(period.period_end, -1))
                            setExcludedShipmentIds(new Set())
                            document.getElementById('billing-pending')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
                          }} />
                        ) : (
                          <div key={stmt.id || stmt.statement_number} className="px-3 sm:px-4 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-[var(--surface-muted)] transition-colors">
                            <div className="flex items-center gap-3">
                              <div className="w-8 h-8 rounded-lg bg-[var(--surface-muted)] border border-[var(--border-subtle)] flex items-center justify-center text-[var(--text-secondary)] shrink-0">
                                <FileText aria-hidden="true" strokeWidth={1.75} className="w-4 h-4" />
                              </div>
                              <div>
                                <p className="text-xs font-bold text-[var(--text-primary)] font-mono">{stmt.statement_number}</p>
                                {stmt.credit_notes?.map((note:{id:string;number?:string;total?:number})=><a key={note.id} href={`/api/credit-notes/${note.id}/pdf`} className="mt-1 block text-xs font-medium text-[var(--accent)]">{note.number || 'Nota de crédito'} · {Number(note.total||0).toFixed(2)} €</a>)}
                                {stmt.credit_pending && <span className="mt-1 block text-xs text-amber-800">Nota de crédito em preparação / por confirmar</span>}
                                {formatFTNumber(stmt.moloni_document_number) && (
                                  <p className="text-xs font-medium text-[var(--text-secondary)] font-mono mt-1 flex items-center gap-1.5">
                                    <FileText aria-hidden="true" strokeWidth={1.75} className="w-4 h-4 shrink-0" />
                                    <DocumentKindBadge stmt={stmt} />
                                    {formatFTNumber(stmt.moloni_document_number)}
                                  </p>
                                )}
                                <p className="text-xs text-[var(--text-secondary)] flex flex-wrap items-center gap-2 mt-1">
                                  <span className="flex items-center gap-1">
                                    <Package aria-hidden="true" strokeWidth={1.75} className="w-4 h-4 text-[var(--text-tertiary)]" />
                                    {stmt.shipments_count || stmt.shipment_ids?.length || 0} envios
                                  </span>
                                  <span>•</span>
                                  <span className="flex items-center gap-1">
                                    <Calendar aria-hidden="true" strokeWidth={1.75} className="w-4 h-4 text-[var(--text-tertiary)]" />
                                    {new Date(stmt.created_at).toLocaleDateString("pt-PT")}
                                  </span>
                                </p>
                              </div>
                            </div>

                            <div className="flex items-center gap-4 self-end sm:self-center">
                              {/* Status Badge */}
                              <div className="flex items-center">
                                {isInvoicePaid(stmt) ? (
                                  <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded bg-[var(--status-success-soft)] text-[var(--status-success)] border border-[rgba(18,138,71,0.2)] text-[10px] font-bold uppercase tracking-wider">
                                    <CheckCircle2 aria-hidden="true" strokeWidth={1.75} className="w-4 h-4" />
                                    Paga
                                  </span>
                                ) : isPartiallyPaid(stmt) ? (
                                  <span className="inline-flex flex-col gap-1 px-2 py-0.5 rounded bg-[var(--accent-soft)] text-[var(--accent)] border border-[var(--border-subtle)] text-[10px] font-bold uppercase tracking-wider" title={`Recebido ${invoiceReceipts(stmt).reduce((sum, r) => sum + Number(r.amount), 0).toLocaleString("pt-PT", { style: "currency", currency: "EUR" })} de ${Number(stmt.invoice_gross || 0).toLocaleString("pt-PT", { style: "currency", currency: "EUR" })} (com IVA)`}>
                                    Parcial · {paidPercent(stmt)}% pago
                                    <span aria-hidden="true" className="block h-1 w-full overflow-hidden rounded bg-[var(--surface-muted)]"><span className="block h-full bg-[var(--accent)]" style={{ width: `${paidPercent(stmt)}%` }} /></span>
                                  </span>
                                ) : (stmt.moloni_document_pdf || stmt.moloni_document_id) ? (
                                  <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded bg-[var(--status-warning-soft)] text-[var(--status-warning)] border border-[rgba(217,119,6,0.2)] text-[10px] font-bold uppercase tracking-wider">
                                    <AlertCircle aria-hidden="true" strokeWidth={1.75} className="w-4 h-4" />
                                    Fatura emitida · Por pagar
                                  </span>
                                ) : (
                                  <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded bg-[var(--surface-muted)] text-[var(--text-secondary)] border border-[var(--border-subtle)] text-[10px] font-bold uppercase tracking-wider">
                                    Por Emitir
                                  </span>
                                )}
                              </div>

                              <span className="text-xs font-black text-[var(--text-primary)] font-mono mr-2">
                                {Number(stmt.total_value || 0).toLocaleString("pt-PT", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}€
                              </span>

                              {renderResendInvoiceButton(stmt)}
                              {/* Actions Dropdown */}
                              <div className="relative">
                                <button
                                  onClick={(e) => {
                                    e.stopPropagation()
                                    setOpenActionMenuId(openActionMenuId === stmt.id ? null : stmt.id)
                                  }}
                                  className="flex items-center gap-1.5 px-2.5 py-1.5 bg-[var(--surface-muted)] hover:bg-[var(--surface-dim)] text-[var(--text-primary)] border border-[var(--border-subtle)] rounded-md text-xs font-bold transition-colors shadow-2xs cursor-pointer"
                                >
                                  Opções <ChevronDown aria-hidden="true" strokeWidth={1.75} className="w-4 h-4" />
                                </button>

                                {openActionMenuId === stmt.id && (
                                  <>
                                    <div
                                      className="fixed inset-0 z-10"
                                      onClick={(e) => {
                                        e.stopPropagation()
                                        setOpenActionMenuId(null)
                                      }}
                                    />
                                    <div className="absolute right-0 top-full mt-1.5 w-56 bg-[var(--surface-bg)] rounded-xl shadow-[var(--shadow-layer)] border border-[var(--border-subtle)] py-1.5 z-20 animate-in fade-in zoom-in-95 duration-100">
                                      {/* Emitir no Moloni */}
                                      {!(stmt.moloni_document_pdf || stmt.moloni_document_id) && (
                                          <button
                                            onClick={async (e) => {
                                              e.stopPropagation()
                                              setOpenActionMenuId(null)
                                              if (!moloniConfig?.isConnected) {
                                                setIsMoloniModalOpen(true)
                                                return
                                              }
                                              const stmtClient = clients.find(c => c.id === stmt.client_id)
                                              const issue = await askIssue({
                                                clientName: stmtClient?.legal_name || stmtClient?.short_name || stmt.client_name || "Cliente",
                                                paymentDays: clientPaymentDays(stmtClient),
                                                details: [
                                                  { label: "Extrato", value: stmt.statement_number },
                                                  { label: "Total (s/ IVA)", value: `${Number(stmt.total_value || 0).toLocaleString('pt-PT', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}€` },
                                                  { label: "Modo", value: groupInvoicesByService ? "Agrupada por serviço" : "Detalhada (1 linha por envio)" },
                                                ],
                                              })
                                              if (issue === null) return

                                              const { emitMoloniInvoiceForStatementAction } = await import("@/app/actions/moloni")
                                              const res = await emitMoloniInvoiceForStatementAction(stmt.statement_number || stmt.id, groupInvoicesByService, false, issue)
                                              if (res.success) {
                                                const dlUrl = `/api/statements/${encodeURIComponent(stmt.statement_number || stmt.id)}/moloni-pdf`
                                                try {
                                                  const link = document.createElement("a")
                                                  link.href = dlUrl
                                                  link.setAttribute("download", `Fatura_Oficial_${stmt.statement_number.replace(/[\/\\]/g, "_")}.pdf`)
                                                  document.body.appendChild(link)
                                                  link.click()
                                                  document.body.removeChild(link)
                                                } catch {}

                                                setIssuedStatement({
                                                  statementNumber: stmt.statement_number,
                                                  url: `/api/statements/${encodeURIComponent(stmt.statement_number || stmt.id)}/pdf`,
                                                  clientName: stmt.client_name || "",
                                                  totalValue: Number(stmt.total_value || 0),
                                                  moloniPdf: dlUrl
                                                })
                                                router.refresh()
                                                void autoSendInvoiceEmail(stmt.statement_number || stmt.id, stmtClient)
                                              } else {
                                                notify.error(`Erro: ${res.error || "Não foi possível emitir no Moloni"}`)
                                              }
                                            }}
                                            className="w-full flex items-center gap-2 px-3.5 py-2 text-left text-xs font-bold text-[var(--accent)] hover:bg-[var(--accent-soft)] transition-colors"
                                          >
                                            <FileText aria-hidden="true" strokeWidth={1.75} className="w-4 h-4 text-[var(--accent)]" />
                                            Emitir Fatura no Moloni
                                          </button>
                                      )}

                                      {stmt.moloni_document_id && !stmt.is_pro_forma && !stmt.moloni_receipt_pdf && !stmt.moloni_receipt_id && stmt.status !== 'paid' && (
                                        <CreditNoteButton source={{id:stmt.audit_id||stmt.id,kind:'billing_statement'}} className="flex w-full items-center gap-2 px-3.5 py-2 text-left text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--surface-muted)]" />
                                      )}
                                      {/* Fatura Moloni (If emitted) */}
                                      {(stmt.moloni_document_pdf || stmt.moloni_document_id) && (
                                        <>
                                          {!stmt.is_pro_forma && (
                                            <a
                                              href={`/api/statements/${encodeURIComponent(stmt.statement_number || stmt.id)}/moloni-pdf`}
                                              download={`Fatura_Oficial_${(stmt.statement_number || stmt.id).replace(/[\/\\]/g, "_")}.pdf`}
                                              target="_blank"
                                              rel="noreferrer"
                                              className="flex items-center gap-2 px-3.5 py-2 text-xs font-bold text-[var(--status-success)] hover:bg-[var(--status-success-soft)] transition-colors"
                                            >
                                              <Download aria-hidden="true" strokeWidth={1.75} className="w-4 h-4 text-[var(--status-success)]" />
                                              Descarregar Fatura (AT)
                                            </a>
                                          )}
                                          <button
                                            type="button"
                                            onClick={(e) => {
                                              e.stopPropagation()
                                              handleOpenEmailModal(stmt)
                                            }}
                                            className="w-full flex items-center gap-2 px-3.5 py-2 text-left text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--surface-muted)] transition-colors cursor-pointer"
                                          >
                                            <Mail aria-hidden="true" strokeWidth={1.75} className="w-4 h-4 text-[var(--accent)]" />
                                            Enviar Fatura por Email
                                          </button>
                                        </>
                                      )}

                                      {!(stmt.moloni_document_pdf || stmt.moloni_document_id) && (
                                        <button
                                          type="button"
                                          onClick={(e) => {
                                            e.stopPropagation()
                                            handleOpenEmailModal(stmt)
                                          }}
                                          className="w-full flex items-center gap-2 px-3.5 py-2 text-left text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--surface-muted)] transition-colors cursor-pointer"
                                        >
                                          <Mail aria-hidden="true" strokeWidth={1.75} className="w-4 h-4 text-[var(--accent)]" />
                                          Enviar Extrato por Email
                                        </button>
                                      )}

                                      <div className="h-px bg-[var(--border-subtle)] my-1 mx-2" />

                                      {invoiceReceipts(stmt).length > 0 && (
                                        <div className="px-3.5 py-2 text-xs">
                                          <p className="mb-1 font-bold text-[var(--text-secondary)]">Recibos ({invoiceReceipts(stmt).length})</p>
                                          <ul className="space-y-1">
                                            {invoiceReceipts(stmt).map(r => (
                                              <li key={r.receipt_id} className="flex items-center justify-between gap-3">
                                                <span className="tabular-nums text-[var(--text-primary)]">{r.number || `Recibo #${r.receipt_id}`} · {r.date.split("-").reverse().join("/")} · {Number(r.amount).toLocaleString("pt-PT", { style: "currency", currency: "EUR" })}</span>
                                                {r.pdf ? <a href={r.pdf} target="_blank" rel="noreferrer" className="font-bold text-[var(--accent)] underline">Descarregar</a> : <span className="text-[var(--text-tertiary)]">Sem PDF</span>}
                                              </li>
                                            ))}
                                          </ul>
                                          {isPartiallyPaid(stmt) && <p className="mt-1 text-[var(--text-secondary)]">Em dívida: {Number(stmt.outstanding_value ?? 0).toLocaleString("pt-PT", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}€ s/ IVA ({100 - (paidPercent(stmt) || 0)}%)</p>}
                                        </div>
                                      )}
                                      {invoiceReceipts(stmt).length > 0 && isInvoicePaid(stmt) ? null : stmt.moloni_receipt_pdf ? (
                                        <a
                                          href={stmt.moloni_receipt_pdf}
                                          target="_blank"
                                          rel="noreferrer"
                                          className="flex items-center gap-2 px-3.5 py-2 text-xs font-bold text-[var(--accent)] hover:bg-[var(--accent-soft)] transition-colors"
                                        >
                                          <Download aria-hidden="true" strokeWidth={1.75} className="w-4 h-4 text-[var(--accent)]" />
                                          Descarregar Recibo
                                        </a>
                                      ) : (stmt.moloni_document_id && !stmt.is_pro_forma && !stmt.credit_pending && Number(stmt.outstanding_value ?? stmt.total_value ?? 0)>0) ? (
                                        <button
                                          onClick={(e) => {
                                            e.stopPropagation()
                                            setOpenActionMenuId(null)
                                            handleEmitReceipt(stmt)
                                          }}
                                          className="w-full flex items-center gap-2 px-3.5 py-2 text-left text-xs font-bold text-[var(--accent)] hover:bg-[var(--accent-soft)] transition-colors"
                                        >
                                          <ReceiptText aria-hidden="true" strokeWidth={1.75} className="w-4 h-4 text-[var(--accent)]" />
                                          {isPartiallyPaid(stmt) ? 'Emitir outro recibo' : 'Emitir Recibo'}
                                        </button>
                                      ) : (
                                        <div className="flex items-center gap-2 px-3.5 py-2 text-xs font-bold text-[var(--text-tertiary)] cursor-not-allowed opacity-60" title="O recibo estará disponível após a fatura ser emitida">
                                          <Download aria-hidden="true" strokeWidth={1.75} className="w-4 h-4" />
                                          {stmt.credit_pending ? 'Confirmar nota de crédito' : Number(stmt.credited_total||0)>0 && Number(stmt.outstanding_value??0)<=0 ? 'Fatura creditada' : 'Recibo (Pendente)'}
                                        </div>
                                      )}


                                      {/* Extrato TMS Interno (Always visible) */}
                                      <a
                                        href={`/api/statements/${encodeURIComponent(stmt.statement_number || stmt.id)}/pdf`}
                                        download={`Extrato_TMS_${(stmt.statement_number || stmt.id).replace(/[\/\\]/g, "_")}.pdf`}
                                        target="_blank"
                                        rel="noreferrer"
                                        className="flex items-center gap-2 px-3.5 py-2 text-xs font-semibold text-[var(--text-secondary)] hover:bg-[var(--surface-muted)] transition-colors"
                                      >
                                        <FileText aria-hidden="true" strokeWidth={1.75} className="w-4 h-4 text-[var(--text-tertiary)]" />
                                        Ver Extrato TMS Interno
                                      </a>
                                      <a
                                        href={`/api/statements/${encodeURIComponent(stmt.statement_number || stmt.id)}/pdf?format=xlsx`}
                                        download={`Extrato_TMS_${(stmt.statement_number || stmt.id).replace(/[\/\\]/g, "_")}.xlsx`}
                                        className="flex items-center gap-2 px-3.5 py-2 text-xs font-semibold text-[var(--text-secondary)] hover:bg-[var(--surface-muted)] transition-colors"
                                      >
                                        <FileText aria-hidden="true" strokeWidth={1.75} className="w-4 h-4 text-[var(--text-tertiary)]" />
                                        Extrato TMS (Excel)
                                      </a>

                                      {/* Limpeza de testes: sem fatura ou fatura do Moloni de teste. */}
                                      {canDeleteTests && (!stmt.moloni_document_id || stmt.moloni_environment === 'test') && (
                                        <button
                                          type="button"
                                          onClick={async (e) => {
                                            e.stopPropagation()
                                            setOpenActionMenuId(null)
                                            const label = stmt.moloni_document_number ? `${stmt.statement_number} (${formatFTNumber(stmt.moloni_document_number)}, Moloni de teste)` : stmt.statement_number
                                            if (!window.confirm(`Eliminar definitivamente ${label} e os seus ${stmt.shipments_count || stmt.shipment_ids?.length || 0} envios?\n\nDeixam de contar em receitas, margens e estatísticas. Esta ação não pode ser desfeita.`)) return
                                            const { deleteTestStatementAction } = await import("@/app/actions/test-cleanup")
                                            const res = await deleteTestStatementAction(stmt.statement_number)
                                            if (!res.success) { notify.error(res.error); return }
                                            notify.success(`${stmt.statement_number} eliminado (${res.shipmentsDeleted} envios).`)
                                            router.refresh()
                                          }}
                                          className="w-full flex items-center gap-2 px-3.5 py-2 text-left text-xs font-semibold text-[var(--status-critical)] hover:bg-[var(--status-critical-soft)] border-t border-[var(--border-subtle)] mt-1 pt-2 transition-colors"
                                        >
                                          <Trash2 aria-hidden="true" strokeWidth={1.75} className="w-4 h-4" />
                                          Eliminar (teste)
                                        </button>
                                      )}
                                    </div>
                                  </>
                                )}
                              </div>
                            </div>
                          </div>
                        ))}
                        </div>
                      </div>
                    </AnimatedDisclosure>
                  </div>
                ))}
              </div>
            </AnimatedDisclosure>
          </div>
        )}


      {/* Modal de Sucesso com Botão Direto de Download */}
      {issuedStatement && (
        <div className="tms-modal-overlay fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40 backdrop-blur-xs">
          <div className="tms-modal-scroll relative w-full max-w-lg bg-[var(--surface-bg)] rounded-2xl shadow-[var(--shadow-layer)] border border-[var(--border-subtle)] overflow-hidden animate-in fade-in zoom-in-95 duration-200">
            <div className="bg-[var(--accent)] p-6 text-white text-center relative">
              <button 
                onClick={() => setIssuedStatement(null)}
                className="absolute top-4 right-4 text-white/80 hover:text-white p-1 rounded-md transition-colors cursor-pointer"
              >
                <X aria-hidden="true" strokeWidth={1.75} className="w-5 h-5" />
              </button>
              <div className="w-12 h-12 rounded-xl bg-white/20 backdrop-blur-md mx-auto flex items-center justify-center mb-2.5">
                <CheckCircle2 aria-hidden="true" strokeWidth={1.75} className="w-7 h-7 text-white" />
              </div>
              <h3 className="text-lg font-bold">Fatura Moloni emitida!</h3>
              <p className="text-white/80 text-xs font-mono mt-0.5 font-semibold">
                {issuedStatement.statementNumber}
              </p>
              {issuedStatement.moloniDocumentNumber && (
                <p className="text-white/90 text-xs font-mono font-bold mt-1 bg-white/15 rounded-md px-2 py-0.5 inline-block">
                  📄 {issuedStatement.moloniDocumentNumber}
                </p>
              )}
            </div>

            <div className="p-6 space-y-4">
              <div className="bg-[var(--surface-muted)] rounded-xl p-3.5 border border-[var(--border-subtle)] flex items-center justify-between">
                <div>
                  <p className="text-[10px] text-[var(--text-tertiary)] uppercase tracking-wider font-semibold">Cliente</p>
                  <p className="text-sm font-bold text-[var(--text-primary)]">{issuedStatement.clientName}</p>
                </div>
                <div className="text-right">
                  <p className="text-[10px] text-[var(--text-tertiary)] uppercase tracking-wider font-semibold">Valor Total</p>
                  <p className="text-base font-black text-[var(--text-primary)] font-mono">
                    {issuedStatement.totalValue.toLocaleString("pt-PT", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}€
                  </p>
                </div>
              </div>

              {/* Botões de Download */}
              <div className="space-y-2.5">
                {issuedStatement.moloniPdf && (
                  <a
                    href={issuedStatement.moloniPdf}
                    download={`Fatura_Oficial_${issuedStatement.statementNumber.replace(/[\/\\]/g, "_")}.pdf`}
                    target="_blank"
                    rel="noreferrer"
                    className="w-full py-3 px-4 bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white font-bold text-xs rounded-lg transition-all shadow-sm flex items-center justify-center gap-2 cursor-pointer"
                  >
                    <Download aria-hidden="true" strokeWidth={1.75} className="w-4 h-4" />
                    📥 Descarregar Fatura Oficial AT (PDF)
                  </a>
                )}

                <a
                  href={issuedStatement.url}
                  download={`Extrato_${issuedStatement.statementNumber.replace(/[\/\\]/g, "_")}.pdf`}
                  target="_blank"
                  rel="noreferrer"
                  className={`w-full ${issuedStatement.moloniPdf ? "py-2.5 bg-[var(--surface-muted)] hover:bg-[var(--surface-dim)] text-[var(--text-primary)] font-semibold text-xs border border-[var(--border-subtle)]" : "py-3 bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white font-bold text-xs shadow-sm"} rounded-lg transition-all flex items-center justify-center gap-2 cursor-pointer`}
                >
                  <Download aria-hidden="true" strokeWidth={1.75} className="w-4 h-4" />
                  Descarregar Extrato Detalhado TMS (PDF)
                </a>

                <a
                  href={`${issuedStatement.url}?format=xlsx`}
                  download={`Extrato_${issuedStatement.statementNumber.replace(/[\/\\]/g, "_")}.xlsx`}
                  className="w-full py-2.5 bg-[var(--surface-muted)] hover:bg-[var(--surface-dim)] text-[var(--text-primary)] font-semibold text-xs border border-[var(--border-subtle)] rounded-lg transition-all flex items-center justify-center gap-2 cursor-pointer"
                >
                  <Download aria-hidden="true" strokeWidth={1.75} className="w-4 h-4" />
                  Descarregar Extrato Detalhado TMS (Excel)
                </a>

                <button
                  type="button"
                  onClick={() => {
                    const stmt = statements.find((s) => s.statement_number === issuedStatement.statementNumber || s.id === issuedStatement.statementNumber) || {
                      statement_number: issuedStatement.statementNumber,
                      client_name: issuedStatement.clientName,
                      total_value: issuedStatement.totalValue,
                      moloni_document_number: issuedStatement.moloniDocumentNumber,
                      moloni_document_pdf: issuedStatement.moloniPdf,
                      client_id: clients.find((c) => (c.legal_name || c.short_name) === issuedStatement.clientName)?.id
                    }
                    setIssuedStatement(null)
                    handleOpenEmailModal(stmt)
                  }}
                  className="w-full py-2.5 bg-[var(--surface-muted)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent)] text-[var(--text-primary)] font-semibold text-xs border border-[var(--border-subtle)] rounded-lg transition-all flex items-center justify-center gap-2 cursor-pointer shadow-2xs"
                >
                  <Mail aria-hidden="true" strokeWidth={1.75} className="w-4 h-4 text-[var(--accent)]" />
                  ✉️ Enviar Fatura por Email ao Cliente
                </button>

                {issuedStatement.warning && (
                  <div className="p-3 bg-[var(--status-warning-soft)] rounded-lg border border-[rgba(217,119,6,0.2)] text-[11px] text-[var(--text-primary)] flex items-start gap-2.5">
                    <AlertCircle aria-hidden="true" strokeWidth={1.75} className="w-4 h-4 text-[var(--status-warning)] shrink-0 mt-0.5" />
                    <div>
                      <p className="font-semibold text-[var(--status-warning)]">A fatura já foi emitida. Não volte a emitir.</p>
                      <p className="mt-0.5 text-[var(--text-secondary)] leading-relaxed">
                        {issuedStatement.warning} Pode voltar a tentar descarregar o PDF pelo botão acima.
                      </p>
                    </div>
                  </div>
                )}
              </div>

              <div className="pt-1">
                <button
                  onClick={() => setIssuedStatement(null)}
                  className="w-full py-2 text-xs font-bold text-[var(--text-tertiary)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                >
                  Fechar
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {issueDialog}

      <MoloniConnectModal 
        isOpen={isMoloniModalOpen}
        onClose={() => setIsMoloniModalOpen(false)}
        environment={moloniConfig?.environment}
        config={moloniConfig}
      />

      {/* ── Modal Emitir Recibo ── */}
      {receiptModalStmt && (
        <div className="tms-modal-overlay fixed inset-0 z-50 flex items-center justify-center p-4" style={{ background: 'rgba(0,0,0,0.45)', backdropFilter: 'blur(4px)' }}>
          <div className="tms-modal-scroll w-full max-w-md rounded-2xl" style={{ background: 'var(--surface-bg)', border: '1px solid var(--border-subtle)', boxShadow: 'var(--shadow-layer)' }}>

            {/* Header */}
            <div className="flex items-center justify-between px-6 py-4" style={{ borderBottom: '1px solid var(--border-subtle)' }}>
              <div className="flex items-center gap-3">
                <div className="w-9 h-9 rounded-xl flex items-center justify-center" style={{ background: 'var(--accent-soft)' }}>
                  <FileText aria-hidden="true" strokeWidth={1.75} className="w-5 h-5" style={{ color: 'var(--accent)' }} />
                </div>
                <div>
                  <h3 className="font-semibold text-sm" style={{ color: 'var(--text-primary)' }}>Emitir Recibo</h3>
                  <p className="text-xs" style={{ color: 'var(--text-tertiary)' }}>{receiptModalStmt.statement_number}</p>
                </div>
              </div>
              <button onClick={() => setReceiptModalStmt(null)} className="w-8 h-8 rounded-lg flex items-center justify-center hover:opacity-70 transition-opacity" style={{ background: 'var(--surface-muted)', border: '1px solid var(--border-subtle)' }}>
                <X aria-hidden="true" strokeWidth={1.75} className="w-4 h-4" style={{ color: 'var(--text-secondary)' }} />
              </button>
            </div>

            {/* Body */}
            <div className="px-6 py-5 space-y-4">
              {/* Valor: what was received now; less than owed = partial receipt */}
              <ReceiptAmountField key={String(receiptModalStmt.moloni_document_id)} moloniDocumentId={String(receiptModalStmt.moloni_document_id)} onChange={setReceiptAmount} />

              {/* Data de emissão */}
              <div>
                <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--text-primary)' }}>
                  Data de Emissão
                </label>
                <input
                  type="date"
                  value={receiptDate}
                  onChange={e => setReceiptDate(e.target.value)}
                  className="w-full rounded-xl px-4 py-2.5 text-sm outline-none transition-all"
                  style={{ background: 'var(--surface-muted)', border: '1px solid var(--border-strong)', color: 'var(--text-primary)' }}
                />
              </div>

              {/* Método de pagamento */}
              <div>
                <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--text-primary)' }}>
                  Método de Pagamento
                </label>
                <select
                  value={receiptPaymentMethod}
                  onChange={e => setReceiptPaymentMethod(Number(e.target.value))}
                  className="w-full rounded-xl px-4 py-2.5 text-sm outline-none transition-all cursor-pointer"
                  style={{ background: 'var(--surface-muted)', border: '1px solid var(--border-strong)', color: 'var(--text-primary)' }}
                >
                  {availablePaymentMethods.map(m => (
                    <option key={m.payment_method_id} value={m.payment_method_id} style={{ background: 'var(--surface-bg)', color: 'var(--text-primary)' }}>
                      {m.name}
                    </option>
                  ))}
                </select>
              </div>

              {/* Notas */}
              <div>
                <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--text-primary)' }}>
                  Notas <span className="font-normal" style={{ color: 'var(--text-tertiary)' }}>(opcional)</span>
                </label>
                <textarea
                  value={receiptNotes}
                  onChange={e => setReceiptNotes(e.target.value)}
                  placeholder="Ex: Pagamento referente à fatura FT 2026/12"
                  rows={2}
                  className="w-full rounded-xl px-4 py-2.5 text-sm outline-none transition-all resize-none"
                  style={{ background: 'var(--surface-muted)', border: '1px solid var(--border-strong)', color: 'var(--text-primary)' }}
                />
              </div>
            </div>

            {/* Footer */}
            <div className="flex items-center gap-3 px-6 pb-5" style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: '1rem' }}>
              <button
                onClick={() => setReceiptModalStmt(null)}
                className="flex-1 py-2.5 rounded-xl text-sm font-medium transition-opacity hover:opacity-70"
                style={{ background: 'var(--surface-muted)', color: 'var(--text-secondary)', border: '1px solid var(--border-subtle)' }}
              >
                Cancelar
              </button>
              <button
                onClick={handleConfirmReceipt}
                disabled={isLoading || !receiptDate || receiptAmount === null}
                className="flex-1 py-2.5 rounded-xl text-sm font-semibold transition-all disabled:opacity-40"
                style={{ background: 'var(--accent)', color: '#fff' }}
              >
                {isLoading ? 'A emitir…' : 'Emitir Recibo'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Modal Enviar Fatura por Email ── */}
      {emailModalStmt && (
        <div className="tms-modal-overlay fixed inset-0 z-50 flex items-center justify-center p-4" style={{ background: 'rgba(0,0,0,0.45)', backdropFilter: 'blur(4px)' }}>
          <div className="tms-modal-scroll w-full max-w-md rounded-2xl animate-in fade-in zoom-in-95 duration-150" style={{ background: 'var(--surface-bg)', border: '1px solid var(--border-subtle)', boxShadow: 'var(--shadow-layer)' }}>

            {/* Header */}
            <div className="flex items-center justify-between px-6 py-4" style={{ borderBottom: '1px solid var(--border-subtle)' }}>
              <div className="flex items-center gap-3">
                <div className="w-9 h-9 rounded-xl flex items-center justify-center" style={{ background: 'var(--accent-soft)' }}>
                  <Mail aria-hidden="true" strokeWidth={1.75} className="w-5 h-5" style={{ color: 'var(--accent)' }} />
                </div>
                <div>
                  <h3 className="font-semibold text-sm" style={{ color: 'var(--text-primary)' }}>Enviar Fatura por Email</h3>
                  <p className="text-xs" style={{ color: 'var(--text-tertiary)' }}>
                    {formatFTNumber(emailModalStmt.moloni_document_number) || emailModalStmt.statement_number}
                  </p>
                </div>
              </div>
              <button 
                onClick={() => {
                  setEmailModalStmt(null)
                  setEmailFeedback(null)
                }} 
                className="w-8 h-8 rounded-lg flex items-center justify-center hover:opacity-70 transition-opacity cursor-pointer" 
                style={{ background: 'var(--surface-muted)', border: '1px solid var(--border-subtle)' }}
              >
                <X aria-hidden="true" strokeWidth={1.75} className="w-4 h-4" style={{ color: 'var(--text-secondary)' }} />
              </button>
            </div>

            {/* Body */}
            <div className="px-6 py-5 space-y-4">
              {/* Resumo do Documento */}
              <div className="rounded-xl px-4 py-3 flex items-center justify-between" style={{ background: 'var(--accent-soft)', border: '1px solid rgba(18,138,71,0.15)' }}>
                <div>
                  <span className="text-[10px] font-semibold uppercase tracking-wider block" style={{ color: 'var(--text-secondary)' }}>
                    {emailModalStmt.client_name}
                  </span>
                  <span className="text-xs font-bold" style={{ color: 'var(--text-primary)' }}>
                    {emailModalStmt.shipments_count || emailModalStmt.shipments?.length || 0} envios incluídos
                  </span>
                </div>
                <span className="text-base font-bold font-mono" style={{ color: 'var(--accent)' }}>
                  {Number(emailModalStmt.total_value || 0).toLocaleString('pt-PT', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}€
                </span>
              </div>

              {/* Email Destinatário */}
              <div>
                <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--text-primary)' }}>
                  Email de Destino
                </label>
                <div className="relative">
                  <input
                    type="email"
                    value={emailRecipient}
                    onChange={e => setEmailRecipient(e.target.value)}
                    placeholder="exemplo@empresa.pt"
                    className="w-full rounded-xl px-4 py-2.5 text-sm outline-none transition-all pl-10"
                    style={{ background: 'var(--surface-muted)', border: '1px solid var(--border-strong)', color: 'var(--text-primary)' }}
                  />
                  <Mail aria-hidden="true" strokeWidth={1.75} className="w-4 h-4 absolute left-3.5 top-3 text-[var(--text-tertiary)] pointer-events-none" />
                </div>
                <p className="text-[11px] text-[var(--text-tertiary)] mt-1">
                  Pode alterar ou introduzir outro email para o reenvio da fatura.
                </p>
              </div>

              {/* Opções de Anexo */}
              <div className="space-y-2 pt-1">
                <span className="block text-[11px] font-bold uppercase tracking-wider text-[var(--text-tertiary)]">
                  Ficheiros Anexados
                </span>
                
                {(emailModalStmt.moloni_document_pdf || emailModalStmt.moloni_document_id) && (
                  <label className="flex items-center gap-2.5 p-2.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-muted)] cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={emailIncludeMoloni}
                      onChange={e => setEmailIncludeMoloni(e.target.checked)}
                      className="w-4 h-4 rounded text-[var(--accent)] accent-[var(--accent)] cursor-pointer"
                    />
                    <div className="flex items-center gap-2">
                      <Download aria-hidden="true" strokeWidth={1.75} className="w-4 h-4 text-[var(--status-success)]" />
                      <span className="text-xs font-medium text-[var(--text-primary)]">
                        Fatura Oficial Certificada AT (PDF)
                      </span>
                    </div>
                  </label>
                )}

                <label className="flex items-center gap-2.5 p-2.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-muted)] cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={emailIncludeStatement}
                    onChange={e => setEmailIncludeStatement(e.target.checked)}
                    className="w-4 h-4 rounded text-[var(--accent)] accent-[var(--accent)] cursor-pointer"
                  />
                  <div className="flex items-center gap-2">
                    <FileText aria-hidden="true" strokeWidth={1.75} className="w-4 h-4 text-[var(--text-tertiary)]" />
                    <span className="text-xs font-medium text-[var(--text-primary)]">
                      Extrato Detalhado Linke TMS (PDF)
                    </span>
                  </div>
                </label>

                <label className="flex items-center gap-2.5 p-2.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-muted)] cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={emailIncludeExcel}
                    onChange={e => setEmailIncludeExcel(e.target.checked)}
                    className="w-4 h-4 rounded text-[var(--accent)] accent-[var(--accent)] cursor-pointer"
                  />
                  <div className="flex items-center gap-2">
                    <FileText aria-hidden="true" strokeWidth={1.75} className="w-4 h-4 text-[var(--text-tertiary)]" />
                    <span className="text-xs font-medium text-[var(--text-primary)]">
                      Extrato Detalhado Linke TMS (Excel)
                    </span>
                  </div>
                </label>
              </div>

              {/* Feedback Alert */}
              {emailFeedback && (
                <div className={`p-3 rounded-xl border text-xs flex items-center gap-2.5 ${
                  emailFeedback.type === "success"
                    ? "bg-[var(--status-success-soft)] border-[rgba(18,138,71,0.2)] text-[var(--status-success)]"
                    : "bg-[var(--status-error-soft)] border-[rgba(239,68,68,0.2)] text-[var(--status-error)]"
                }`}>
                  {emailFeedback.type === "success" ? (
                    <CheckCircle2 aria-hidden="true" strokeWidth={1.75} className="w-4 h-4 shrink-0 text-[var(--status-success)]" />
                  ) : (
                    <AlertCircle aria-hidden="true" strokeWidth={1.75} className="w-4 h-4 shrink-0 text-[var(--status-error)]" />
                  )}
                  <span>{emailFeedback.message}</span>
                </div>
              )}
            </div>

            {/* Footer */}
            <div className="flex items-center gap-3 px-6 pb-5" style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: '1rem' }}>
              <button
                onClick={() => {
                  setEmailModalStmt(null)
                  setEmailFeedback(null)
                }}
                disabled={isSendingEmail}
                className="flex-1 py-2.5 rounded-xl text-sm font-medium transition-opacity hover:opacity-70 cursor-pointer disabled:opacity-40"
                style={{ background: 'var(--surface-muted)', color: 'var(--text-secondary)', border: '1px solid var(--border-subtle)' }}
              >
                Cancelar
              </button>
              <button
                onClick={handleSendInvoiceEmail}
                disabled={isSendingEmail || !emailRecipient}
                className="flex-1 py-2.5 rounded-xl text-sm font-semibold transition-all disabled:opacity-40 flex items-center justify-center gap-2 cursor-pointer shadow-xs"
                style={{ background: 'var(--accent)', color: '#fff' }}
              >
                {isSendingEmail ? (
                  <>
                    <Loader2 aria-hidden="true" strokeWidth={1.75} className="w-4 h-4 animate-spin" />
                    A enviar...
                  </>
                ) : (
                  <>
                    <Send aria-hidden="true" strokeWidth={1.75} className="w-4 h-4" />
                    Enviar Email
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
