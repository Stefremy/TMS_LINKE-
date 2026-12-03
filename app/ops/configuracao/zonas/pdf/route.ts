import { requireOpsPageAccess } from "@/lib/auth/ops-page-access"
import { getDistributionZoneGroups, ZONES_PDF_GROUPS } from "@/lib/services/geo/distribution-zones"
import { generateZonesPdf } from "@/lib/services/geo/zones-pdf"

export const dynamic = "force-dynamic"

export async function GET(request: Request) {
  await requireOpsPageAccess("/ops/configuracao/zonas")
  const id = new URL(request.url).searchParams.get("group")
  const group = getDistributionZoneGroups().find(item => item.id === id && ZONES_PDF_GROUPS.includes(item.id))
  if (!group) return new Response("Serviço de transporte desconhecido.", { status: 404 })
  const pdf = await generateZonesPdf(group)
  return new Response(Buffer.from(pdf), { headers: {
    "Content-Type": "application/pdf",
    "Content-Disposition": `attachment; filename="Linke_Zonas_${group.id}.pdf"`,
    "Cache-Control": "private, no-store",
  } })
}
