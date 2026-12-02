/** Search, filter and sort for the "por faturar" list in Contas Correntes. Pure: same rows in, rows out. */
export type PendingSort = "total" | "to_invoice" | "awaiting" | "shipments" | "name_asc" | "name_desc"
export type PendingFilter = "all" | "to_invoice" | "awaiting" | "both"

export const PENDING_SORTS: { id: PendingSort; label: string }[] = [
  { id: "total", label: "Maior valor total" },
  { id: "to_invoice", label: "Maior valor a faturar" },
  { id: "awaiting", label: "Maior valor a aguardar recibo" },
  { id: "shipments", label: "Mais envios" },
  { id: "name_asc", label: "Nome (A–Z)" },
  { id: "name_desc", label: "Nome (Z–A)" },
]
export const PENDING_FILTERS: { id: PendingFilter; label: string }[] = [
  { id: "all", label: "Todos" },
  { id: "to_invoice", label: "Com envios por faturar" },
  { id: "awaiting", label: "Com faturas a aguardar recibo" },
  { id: "both", label: "Com ambos" },
]

type Row = {
  client: { short_name?: string | null; legal_name?: string | null; nif?: string | null; code?: string | null }
  activeCount: number; totalValue: number; clientUnpaid: unknown[]; unpaidTotal: number
}

const fold = (value: unknown) => String(value ?? "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()
const name = (row: Row) => (row.client.short_name || row.client.legal_name || "").trim()

export function viewPendingClients<T extends Row>(rows: T[], { search = "", filter = "all", sort = "total" }: { search?: string; filter?: PendingFilter; sort?: PendingSort }): T[] {
  const words = fold(search).split(/\s+/).filter(Boolean)
  const toInvoice = (row: Row) => row.activeCount > 0
  const awaiting = (row: Row) => row.clientUnpaid.length > 0
  const kept = rows.filter(row => {
    if (filter === "to_invoice" && !toInvoice(row)) return false
    if (filter === "awaiting" && !awaiting(row)) return false
    if (filter === "both" && !(toInvoice(row) && awaiting(row))) return false
    if (!words.length) return true
    const haystack = fold([row.client.short_name, row.client.legal_name, row.client.nif, row.client.code].join(" "))
    return words.every(word => haystack.includes(word))
  })
  const byName = (a: Row, b: Row) => name(a).localeCompare(name(b), "pt", { sensitivity: "base" })
  const desc = (pick: (row: Row) => number) => (a: Row, b: Row) => pick(b) - pick(a) || byName(a, b)
  const compare: Record<PendingSort, (a: Row, b: Row) => number> = {
    total: desc(row => row.totalValue + row.unpaidTotal),
    to_invoice: desc(row => row.totalValue),
    awaiting: desc(row => row.unpaidTotal),
    shipments: desc(row => row.activeCount),
    name_asc: byName,
    name_desc: (a, b) => byName(b, a),
  }
  return [...kept].sort(compare[sort])
}
