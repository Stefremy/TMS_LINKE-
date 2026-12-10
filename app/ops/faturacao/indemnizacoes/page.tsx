import { requireOpsPageAccess } from '@/lib/auth/ops-page-access'
import { listIndemnitiesAction } from '@/app/actions/indemnities'
import { getClientesAction } from '@/app/actions/clientes'
import { IndemnitiesClient } from './IndemnitiesClient'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Indemnizações | Linke' }

export default async function IndemnitiesPage() {
  await requireOpsPageAccess("/ops/faturacao/indemnizacoes")
  const [indemnities, clientes] = await Promise.all([listIndemnitiesAction(), getClientesAction()])
  // Both names when they differ: the team searches by the store name ("DETAILER"), invoices use the legal one.
  const clients = clientes.map(c => ({ id: c.id, label: [c.code, ...new Set([c.short_name, c.legal_name].map(n => n?.trim()).filter(Boolean)), c.nif ? `(NIF: ${c.nif})` : ''].filter(Boolean).join(' · ') }))
    .sort((a, b) => a.label.localeCompare(b.label, 'pt'))
  return <IndemnitiesClient indemnities={indemnities} clients={clients} />
}
