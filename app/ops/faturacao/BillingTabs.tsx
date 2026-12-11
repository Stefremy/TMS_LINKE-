import Link from "next/link"
import { Building, FileText, HandCoins, Undo2 } from "lucide-react"

/** The billing documents in one place: the tabs shown on Contas Corrente and its sibling pages (no sidebar entries of their own). */
const TABS = [
  { id: "contas", href: "/ops/faturacao/contas-corrente", label: "Contas Corrente (Envios de Transporte)", Icon: Building },
  { id: "personalizada", href: "/ops/faturacao/clientes", label: "Fatura Personalizada (Serviços & Consultoria)", Icon: FileText },
  { id: "notas", href: "/ops/faturacao/notas-credito", label: "Notas de Crédito", Icon: Undo2 },
  { id: "indemnizacoes", href: "/ops/faturacao/indemnizacoes", label: "Indemnizações", Icon: HandCoins },
] as const

export function BillingTabs({ active }: { active: (typeof TABS)[number]["id"] }) {
  return (
    <nav aria-label="Documentos de faturação" className="flex items-center gap-2 overflow-x-auto border-b border-[var(--border-subtle)]">
      {TABS.map(({ id, href, label, Icon }) => id === active ? (
        <span key={id} aria-current="page" className="flex shrink-0 items-center gap-2 rounded-t-md border-b-2 border-[var(--accent)] bg-[var(--accent-soft)]/50 px-4 py-2.5 text-xs font-bold text-[var(--accent)]">
          <Icon aria-hidden="true" strokeWidth={1.75} className="h-4 w-4 text-[var(--accent)]" />{label}
        </span>
      ) : (
        <Link key={id} href={href} className="flex shrink-0 items-center gap-2 border-b-2 border-transparent px-4 py-2.5 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]">
          <Icon aria-hidden="true" strokeWidth={1.75} className="h-4 w-4 text-[var(--text-tertiary)]" />{label}
        </Link>
      ))}
    </nav>
  )
}
