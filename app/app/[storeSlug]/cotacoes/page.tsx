import { requirePortalStore } from "@/lib/client-portal/access"
import { getShipmentQuotationsAction } from "@/app/actions/shipment-quotations"
import { InternationalAirRequestsClient } from "@/components/shipments/quotations/InternationalAirRequestsClient"
import type { QuotationPage } from "@/lib/shipments/quotations/types"
import { quotationPrefillFromParams } from "@/lib/ecommerce/order-shipment-prefill"

export default async function ClientQuotationsPage({ params, searchParams }: {
  params: Promise<{ storeSlug: string }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const { storeSlug } = await params
  const { client } = await requirePortalStore(storeSlug)
  const query = await searchParams, { pedido } = query
  // Linko's card opens this page with the destination, weight and box size already filled in.
  const prefill = quotationPrefillFromParams({ get: key => { const value = query[key]; return typeof value === "string" ? value : null } })
  let initial: QuotationPage = { requests: [], next: null }, error = ""
  try { initial = await getShipmentQuotationsAction(client.id, undefined, true) }
  catch { error = "Não foi possível carregar os pedidos. Tente atualizar." }
  return <InternationalAirRequestsClient key={client.id} initial={initial} initialError={error} selectedId={typeof pedido === "string" ? pedido : undefined} initialValues={prefill} />
}
