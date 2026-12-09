import "server-only"
import { storeFetch } from "./store-fetch"

/**
 * Shopify Admin API access. Since 1 Jan 2026 stores can no longer create admin "custom apps" (shpat_ tokens):
 * the merchant creates an app in the Dev Dashboard, installs it on the store and gives us its Client ID and
 * Client Secret. We exchange those for a 24h token (client credentials grant) and renew it ourselves.
 * https://shopify.dev/docs/apps/build/authentication-authorization/client-credentials-grant
 * Stores connected before keep working with their saved shpat_ token.
 */
export const SHOPIFY_API_VERSION = "2026-10"
/** Orders to import, and the merchant-managed fulfillment orders needed to send the tracking back. */
export const SHOPIFY_REQUIRED_SCOPES = [
  "read_orders", "write_orders",
  "read_merchant_managed_fulfillment_orders", "write_merchant_managed_fulfillment_orders",
]

/** Client ID is stored as consumer_key and Client Secret as consumer_secret, like the other platforms' key pairs. */
export interface ShopifyCredentials { access_token?: string; consumer_key?: string; consumer_secret?: string }

export class ShopifyAuthError extends Error {
  constructor(message: string) { super(message); this.name = "ShopifyAuthError" }
}

const MYSHOPIFY_DOMAIN = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/
const RENEW_BEFORE_MS = 5 * 60_000
// shortcut: per-instance cache, so each new server instance asks Shopify once; persist it if Shopify ever rate-limits the grant.
const tokens = new Map<string, { token: string; expiresAt: number }>()

export function usesShopifyClientCredentials(creds: ShopifyCredentials): boolean {
  const id = creds.consumer_key?.trim() || "", secret = creds.consumer_secret?.trim() || ""
  // The old form kept WooCommerce keys when switching platform, so ck_/cs_ values on a Shopify store are leftovers, not a Shopify app.
  return Boolean(id && secret && !id.startsWith("ck_") && !secret.startsWith("cs_"))
}

/** Turns Shopify's token-endpoint answer into a message the store owner can act on. */
export function shopifyTokenError(status: number, body: string): string {
  const text = body.toLowerCase()
  if (text.includes("shop_not_permitted")) {
    return "A Shopify recusou o pedido: a app não pertence à mesma organização que a loja. Crie a app no Dev Dashboard com a conta proprietária da loja e instale-a nesta loja."
  }
  if (status === 404) return "Loja não encontrada. Confirme o domínio .myshopify.com."
  if (status === 400 || status === 401 || status === 403 || text.includes("invalid_client")) {
    return "Client ID ou Client Secret inválidos, ou a app ainda não foi instalada nesta loja."
  }
  return `Não foi possível obter o token de acesso da Shopify (HTTP ${status}).`
}

async function requestToken(domain: string, clientId: string, clientSecret: string) {
  // The secret only ever goes to the store's own *.myshopify.com address, never to a redirect target.
  if (!MYSHOPIFY_DOMAIN.test(domain)) {
    throw new ShopifyAuthError("Indique o domínio .myshopify.com da loja (ex.: minhaloja.myshopify.com), não o domínio próprio.")
  }
  const res = await fetch(`https://${domain}/admin/oauth/access_token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams({ grant_type: "client_credentials", client_id: clientId, client_secret: clientSecret }),
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
  })
  const body = await res.text().catch(() => "")
  let data: { access_token?: unknown; expires_in?: unknown } = {}
  try { data = JSON.parse(body) } catch { /* error pages are not JSON */ }
  if (!res.ok || typeof data.access_token !== "string" || !data.access_token) {
    throw new ShopifyAuthError(shopifyTokenError(res.status, body))
  }
  const seconds = typeof data.expires_in === "number" && data.expires_in > 0 ? data.expires_in : 86_399
  return { token: data.access_token, expiresAt: Date.now() + seconds * 1000 }
}

/** The token to send as X-Shopify-Access-Token. `renew` skips the cache (after Shopify rejected the cached one). */
export async function shopifyAccessToken(domain: string, creds: ShopifyCredentials, renew = false): Promise<string> {
  if (!usesShopifyClientCredentials(creds)) {
    const legacy = creds.access_token?.trim()
    if (!legacy) throw new ShopifyAuthError("Faltam as credenciais da Shopify: indique o Client ID e o Client Secret da app.")
    return legacy
  }
  const clientId = creds.consumer_key!.trim(), clientSecret = creds.consumer_secret!.trim()
  const key = `${domain}\n${clientId}\n${clientSecret}`
  const cached = tokens.get(key)
  if (!renew && cached && cached.expiresAt - RENEW_BEFORE_MS > Date.now()) return cached.token
  try {
    const fresh = await requestToken(domain, clientId, clientSecret)
    tokens.set(key, fresh)
    return fresh.token
  } catch (err) {
    // A store still holding its legacy shpat_ token keeps working while the new app is not set up correctly.
    const legacy = creds.access_token?.trim()
    if (legacy && err instanceof ShopifyAuthError) return legacy
    throw err
  }
}

export function shopifyApiUrl(domain: string, resource: string): string {
  return `https://${domain}/admin/api/${SHOPIFY_API_VERSION}/${resource}`
}

/** Admin API request. A token Shopify rejects (app reinstalled, secret rotated) is renewed once and the call retried. */
export async function shopifyFetch(domain: string, creds: ShopifyCredentials, url: string, init: RequestInit = {}): Promise<Response> {
  const send = async (renew: boolean) => {
    const headers = new Headers(init.headers)
    headers.set("X-Shopify-Access-Token", await shopifyAccessToken(domain, creds, renew))
    return storeFetch(url, { ...init, headers })
  }
  const res = await send(false)
  return res.status === 401 && usesShopifyClientCredentials(creds) ? send(true) : res
}
