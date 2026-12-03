import "server-only"
import { randomBytes, timingSafeEqual } from "node:crypto"
import { NextRequest, NextResponse } from "next/server"
import { errorMessage } from "@/lib/errors"
import { MoloniClient } from "@/lib/moloni/moloni-client"
import { createAdminClient } from "@/lib/supabase/server"
import { requireEmployee } from "@/lib/auth/context"
import { moloniAppCredentials, moloniAppRedirectUri } from "@/lib/moloni/app-credentials"
import { MOLONI_ENVIRONMENT_LABEL, parseMoloniEnvironment, pickMoloniCompany, saveMoloniConnection } from "@/lib/moloni/connection"

const RETURN_PATH = "/ops/configuracao/faturacao"
const STATE_COOKIE = "moloni_oauth_state"

/**
 * Starts the Moloni authorization. `state` = "<environment>.<random>", also kept in an httpOnly cookie for 10 minutes:
 * the callback only accepts the browser that started the request (a code sent in someone else's link is refused).
 */
export async function startMoloniOAuth(request: NextRequest) {
  const environment = parseMoloniEnvironment(new URL(request.url).searchParams.get("environment")) || "test"
  try {
    await requireEmployee("Faturação & Contas Correntes")
    const { clientId } = moloniAppCredentials(environment)
    if (!clientId) throw new Error("Aplicação Moloni de Produção não configurada.")
    const state = `${environment}.${randomBytes(24).toString("base64url")}`
    const target = new URL("https://www.moloni.pt/ac/root/oauth/")
    target.search = new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: moloniAppRedirectUri(environment, new URL(request.url).origin)!, state }).toString()
    const res = NextResponse.redirect(target)
    res.cookies.set(STATE_COOKIE, state, { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/", maxAge: 600 })
    return res
  } catch (err) {
    return NextResponse.redirect(new URL(`${RETURN_PATH}?moloni_error=${encodeURIComponent(errorMessage(err) || "Sem acesso")}`, request.url))
  }
}

function sameState(received: string | null, expected: string | undefined) {
  if (!received || !expected) return false
  const a = Buffer.from(received), b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

/** Shared Moloni OAuth callback. `state` must match the cookie set by startMoloniOAuth; it carries the environment. */
export async function handleMoloniOAuthCallback(request: NextRequest) {
  const { searchParams } = new URL(request.url)
  const back = (query: string) => {
    const res = NextResponse.redirect(new URL(`${RETURN_PATH}?${query}`, request.url))
    res.cookies.delete(STATE_COOKIE) // single use
    return res
  }
  const code = searchParams.get("code")
  const error = searchParams.get("error")
  if (error) return back(`moloni_error=${encodeURIComponent(error)}`)
  if (!code) return back("moloni_error=Codigo_nao_fornecido")
  const state = searchParams.get("state")
  if (!sameState(state, request.cookies.get(STATE_COOKIE)?.value)) {
    return back(`moloni_error=${encodeURIComponent("Pedido de ligação expirado ou iniciado noutro browser. Carregue de novo em Autorizar.")}`)
  }

  const environment = parseMoloniEnvironment(state!.split(".")[0]) || "test"
  try {
    const ctx = await requireEmployee("Faturação & Contas Correntes")
    // The code must be exchanged by the same Moloni application, with the same callback, that issued it.
    const redirectUri = moloniAppRedirectUri(environment, new URL(request.url).origin)!
    const { refreshToken, companies } = await MoloniClient.exchangeAuthCode(code, redirectUri, environment)
    const db = createAdminClient()
    const company = await pickMoloniCompany(db, ctx.tenant_id, companies || [], environment)
    if (!company) {
      throw new Error(environment === "live"
        ? "Esta conta Moloni não tem uma empresa oficial diferente da de Teste."
        : "Nenhuma empresa encontrada nesta conta Moloni.")
    }
    await saveMoloniConnection(db, ctx.tenant_id, environment, company, refreshToken)
    return back(`moloni_connected=true&environment=${environment}&company=${encodeURIComponent(company.name)}`)
  } catch (err) {
    console.error(`Moloni OAuth callback error (${MOLONI_ENVIRONMENT_LABEL[environment]}):`, err)
    return back(`moloni_error=${encodeURIComponent(errorMessage(err) || "Falha ao trocar código Moloni")}`)
  }
}
