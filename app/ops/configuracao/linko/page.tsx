import { requireOpsPageAccess } from "@/lib/auth/ops-page-access"
import { getLinkoAdminAction } from "@/app/actions/linko-settings"
import { LinkoSettingsClient } from "./LinkoSettingsClient"

export const dynamic = "force-dynamic"

export default async function LinkoSettingsPage() {
  await requireOpsPageAccess("/ops/configuracao/linko")
  return <LinkoSettingsClient initial={await getLinkoAdminAction()} />
}
