export interface StatusConfig {
  label: string
  color: string
  dotColor: string
  badgeVariant: 'default' | 'success' | 'warning' | 'danger' | 'neutral' | 'info' | 'purple' | 'lime'
}

const DELIVERED_STATUSES = ["entregue", "entregue_pudo", "entregue_em_pudo"]

export function isDeliveredStatus(rawStatus: unknown): boolean {
  return DELIVERED_STATUSES.includes(String(rawStatus || "").toLowerCase().replace(/[\s-]+/g, "_"))
}

/** CTT event EMW "Chegada à Estação de Depósito": the parcel waits for collection at a Ponto CTT / locker. */
export function isAwaitingPudoPickup(rawStatus: unknown, substatus: unknown): boolean {
  const status = String(rawStatus || "").toLowerCase()
  const sub = String(substatus || "").normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase()
  return ["entrada_rede", "em_transito", "recolhido"].includes(status) && (sub === "emw" || sub.includes("estacao de deposito"))
}

export function getShipmentStatusConfig(rawStatus: unknown, substatus?: unknown): StatusConfig {
  const status = typeof rawStatus === 'string' ? rawStatus : String(rawStatus || "")
  const norm = status.toLowerCase().replace(/[\s-]+/g, "_")
  if (isAwaitingPudoPickup(norm, substatus)) {
    return {
      label: "PUDO",
      color: "bg-white text-slate-700 border border-slate-300 font-semibold shadow-xs",
      dotColor: "bg-lime-500",
      badgeVariant: "lime",
    }
  }

  switch (norm) {
    case "pendente":
    case "aguarda_entrada":
    case "entrada_rede":
      return {
        label: "Aguarda Entrada",
        color: "bg-white text-slate-700 border border-slate-300 font-semibold shadow-xs",
        dotColor: "bg-amber-500",
        badgeVariant: "warning",
      }
    case "em_transito":
    case "em_transito_hub":
    case "recolhido":
      return {
        label: "Em Trânsito",
        color: "bg-white text-slate-700 border border-slate-300 font-semibold shadow-xs",
        dotColor: "bg-blue-500",
        badgeVariant: "info",
      }
    case "em_distribuicao":
      return {
        label: "Em Distribuição",
        color: "bg-white text-slate-700 border border-slate-300 font-semibold shadow-xs",
        dotColor: "bg-violet-500",
        badgeVariant: "purple",
      }
    case "entregue":
      return {
        label: "Entregue",
        color: "bg-white text-slate-700 border border-slate-300 font-semibold shadow-xs",
        dotColor: "bg-[var(--status-success)]",
        badgeVariant: "success",
      }
    case "entregue_pudo":
    case "entregue_em_pudo":
      return {
        label: "Entregue (PUDO)",
        color: "bg-white text-slate-700 border border-slate-300 font-semibold shadow-xs",
        dotColor: "bg-[var(--status-success)]",
        badgeVariant: "success",
      }
    case "incidencia":
    case "com_incidencia":
      return {
        label: "Incidência",
        color: "bg-white text-slate-700 border border-slate-300 font-semibold shadow-xs",
        dotColor: "bg-[var(--status-critical)]",
        badgeVariant: "danger",
      }
    case "devolvido":
      return {
        label: "Devolvido",
        color: "bg-slate-50 text-slate-600 border border-slate-200 font-semibold",
        dotColor: "bg-slate-400",
        badgeVariant: "neutral",
      }
    case "anulado":
    case "cancelado":
      return {
        label: "Anulado",
        color: "bg-slate-100 text-slate-500 border border-slate-200 font-semibold",
        dotColor: "bg-slate-400",
        badgeVariant: "neutral",
      }
    default:
      const formatted = status ? status.charAt(0).toUpperCase() + status.slice(1).replace(/_/g, " ") : "Pendente"
      return {
        label: formatted,
        color: "bg-white text-slate-700 border border-slate-300 font-semibold shadow-xs",
        dotColor: "bg-slate-400",
        badgeVariant: "default",
      }
  }
}
