import { NextResponse } from "next/server"
import { createAdminClient } from "@/lib/supabase/server"
import { postOpsDailySummaries } from "@/lib/assistant/ops-summary"

export const dynamic = "force-dynamic"
export const maxDuration = 60

/** Weekdays 9:00 Lisbon: Linko Ops summary in the team chat, only where it is turned on. Runs at 8 and 9 UTC; only the 9:00 Lisbon run posts. */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET
  if (!secret) return NextResponse.json({ error: "CRON_SECRET is not configured" }, { status: 503 })
  if (request.headers.get("authorization") !== `Bearer ${secret}`) return NextResponse.json({ error: "Não autorizado" }, { status: 401 })
  const hour = Number(new Intl.DateTimeFormat("en-GB", { hour: "2-digit", hour12: false, timeZone: "Europe/Lisbon" }).format(new Date()))
  if (hour !== 9) return NextResponse.json({ success: true, skipped: "not 9:00 in Lisbon" })
  try {
    return NextResponse.json({ success: true, ...(await postOpsDailySummaries(createAdminClient())) })
  } catch (error) {
    console.error("[linko-ops-summary]", error)
    return NextResponse.json({ success: false, error: "Falha ao publicar o resumo." }, { status: 500 })
  }
}
