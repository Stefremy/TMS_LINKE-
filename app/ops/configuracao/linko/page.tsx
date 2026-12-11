import { requireOpsPageAccess } from "@/lib/auth/ops-page-access"
import { getLinkoAdminAction } from "@/app/actions/linko-settings"
import { getLinkoOpsAdminAction } from "@/app/actions/linko-ops-settings"
import { LinkoSettingsClient } from "./LinkoSettingsClient"
import { LinkoOpsSettingsPanel } from "./LinkoOpsSettingsPanel"

export const dynamic = "force-dynamic"

export default async function LinkoSettingsPage() {
  await requireOpsPageAccess("/ops/configuracao/linko")
  const [client, ops] = await Promise.all([getLinkoAdminAction(), getLinkoOpsAdminAction()])
  return (
    <div className="space-y-8">
      <LinkoSettingsClient initial={client} />
      <LinkoOpsSettingsPanel initial={ops} />
    </div>
  )
}
