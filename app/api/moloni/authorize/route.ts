import { NextRequest } from "next/server"
import { startMoloniOAuth } from "@/lib/moloni/oauth-callback"

export const dynamic = "force-dynamic"

export async function GET(request: NextRequest) {
  return startMoloniOAuth(request)
}
