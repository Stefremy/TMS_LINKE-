import { NextResponse } from "next/server"
import { createAdminClient } from "@/lib/supabase/server"
import { purgeOldLinkoConversations } from "@/lib/assistant/server"

export const dynamic = "force-dynamic"
export const maxDuration = 60

/** Daily: deletes Linko conversations and messages older than 12 months (personal data, RGPD). */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET
  if (!secret) return NextResponse.json({ error: "CRON_SECRET is not configured" }, { status: 503 })
  if (request.headers.get("authorization") !== `Bearer ${secret}`) return NextResponse.json({ error: "Não autorizado" }, { status: 401 })
  try {
    return NextResponse.json({ success: true, ...(await purgeOldLinkoConversations(createAdminClient())) })
  } catch (error) {
    return NextResponse.json({ success: false, error: error instanceof Error ? error.message : "Falha" }, { status: 500 })
  }
}
