"use server"

import { errorMessage } from "@/lib/errors"
import { createAdminClient } from "@/lib/supabase/server"
import { requireClientAccess } from "@/lib/auth/context"
import { revalidatePath } from "next/cache"
import { storeFetch } from "@/lib/ecommerce/store-fetch"
import { SHOPIFY_REQUIRED_SCOPES, ShopifyAuthError, shopifyApiUrl, shopifyFetch } from "@/lib/ecommerce/shopify-auth"

export type PlatformType = "woocommerce" | "shopify" | "linke_store" | "prestashop" | "custom_api"

export interface ClientEcommerceStore {
  id: string
  client_id: string
  tenant_id?: string
  name: string
  platform: PlatformType
  store_url: string
  credentials: {
    consumer_key?: string
    consumer_secret?: string
    access_token?: string
    api_key?: string
  }
  is_active: boolean
  auto_fulfill?: boolean
  last_synced_at?: string
  last_sync_status?: "success" | "error" | "pending"
  last_error_message?: string
  orders_count?: number
  created_at: string
}

export interface SyncedOrder {
  id: string
  store_id: string
  store_name: string
  platform: PlatformType
  order_number: string
  status: string
  created_at: string
  total_price: number
  currency: string
  customer_name: string
  customer_email: string
  customer_phone: string
  shipping_address: string
  shipping_city: string
  shipping_postal: string
  shipping_country: string
  /** Company on the delivery address, when the customer filled it in. */
  customer_company?: string
  /** District / state, informative only (not used by CTT). */
  shipping_province?: string
  /** Note left by the customer at checkout (delivery instructions). */
  customer_note?: string
  /** Short label text the store prepares itself (WooCommerce `_ctt_obs`, e.g. "DESPOCINZAL+CALCAPRETOL"). */
  carrier_note?: string
  /** Total weight declared by the store, in kg; absent when the store does not send it. */
  total_weight_kg?: number
  payment_method: string
  is_cod: boolean
  cod_amount: number
  line_items: Array<{
    id?: string | number
    name: string
    quantity: number
    price: number
    sku?: string
  }>
  tracking_number?: string
  shipment_created?: boolean
}

function cleanUrl(url: string): string {
  let cleaned = (url || "").trim()
  // Store APIs are only called over HTTPS; a typed http:// address is upgraded instead of failing.
  cleaned = cleaned.replace(/^http:\/\//i, "https://")
  if (!/^https:\/\//i.test(cleaned)) {
    cleaned = "https://" + cleaned
  }
  return cleaned.replace(/\/+$/, "")
}

function cleanShopifyDomain(url: string): string {
  let cleaned = (url || "").trim().toLowerCase()
  cleaned = cleaned.replace(/^https?:\/\//, "").replace(/\/+$/, "")
  if (!cleaned.includes(".")) {
    cleaned = `${cleaned}.myshopify.com`
  }
  return cleaned
}

function sanitizeWooCredentials(ck?: string, cs?: string): { ck: string; cs: string } {
  let cleanedCk = (ck || "").trim()
  let cleanedCs = (cs || "").trim()

  // Se o utilizador colou acidentalmente a chave e o segredo juntos no primeiro campo (ex: ck_...cs_...)
  if (cleanedCk.includes("cs_")) {
    const parts = cleanedCk.split("cs_")
    cleanedCk = parts[0].trim()
    if (!cleanedCs || cleanedCs.includes("••••")) {
      cleanedCs = "cs_" + parts[1].trim()
    }
  }

  // Se o utilizador trocou os campos acidentalmente
  if (cleanedCk.startsWith("cs_") && cleanedCs.startsWith("ck_")) {
    const temp = cleanedCk
    cleanedCk = cleanedCs
    cleanedCs = temp
  }

  return { ck: cleanedCk, cs: cleanedCs }
}

type StoreCredentials = ClientEcommerceStore["credentials"]

/** Secrets never leave the server: the interface only needs to know which fields are filled in. */
function maskCredentials(creds: StoreCredentials = {}): StoreCredentials {
  return {
    consumer_key: creds.consumer_key ? `${creds.consumer_key.slice(0, 7)}••••••••` : undefined,
    consumer_secret: creds.consumer_secret ? `cs_••••••••` : undefined,
    access_token: creds.access_token ? `••••••••${creds.access_token.slice(-4)}` : undefined,
    api_key: creds.api_key ? `••••••••` : undefined,
  }
}

/**
 * The store with this id, as configured by THIS client. Every lookup by store id goes through here:
 * a store id alone is not proof of ownership, since all Linke clients share one tenant.
 * The latest record wins, so a store deleted by its owner is no longer found.
 */
async function loadOwnedStore(
  supabase: ReturnType<typeof createAdminClient>,
  tenantId: string,
  clientId: string,
  storeId: string | undefined
): Promise<ClientEcommerceStore | null> {
  if (!storeId || !clientId) return null
  const { data, error } = await supabase
    .from("audit_log")
    .select("action, details, created_at")
    .eq("tenant_id", tenantId)
    .in("action", ["client_ecommerce_store", "client_ecommerce_store_deleted"])
    .eq("details->>id", storeId)
    .eq("details->>client_id", clientId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle()
  if (error) throw new Error("Não foi possível consultar a loja.")
  if (!data || data.action !== "client_ecommerce_store") return null
  const store = data.details as ClientEcommerceStore | null
  return store && store.id === storeId && store.client_id === clientId ? store : null
}

/**
 * Obtém as lojas configuradas para o cliente especificado
 */
export async function getClientStoresAction(clientId: string): Promise<ClientEcommerceStore[]> {
  const ctx = await requireClientAccess(clientId)
  const supabase = createAdminClient()

  try {
    const { data: logs, error } = await supabase
      .from("audit_log")
      .select("id, action, details, created_at")
      .eq("tenant_id", ctx.tenant_id)
      .in("action", ["client_ecommerce_store", "client_ecommerce_store_deleted"])
      .order("created_at", { ascending: false })

    if (error || !logs) {
      return []
    }

    const storesMap = new Map<string, ClientEcommerceStore>()
    const deletedIds = new Set<string>()

    for (const log of logs) {
      const details = log.details as (Partial<ClientEcommerceStore> & { id?: string; client_id?: string }) | null
      if (!details || details.client_id !== clientId) continue

      if (log.action === "client_ecommerce_store_deleted") {
        if (details.id) deletedIds.add(details.id)
        continue
      }

      if (details.id && !deletedIds.has(details.id) && !storesMap.has(details.id)) {
        // Mask credentials before returning to UI
        storesMap.set(details.id, { ...(details as ClientEcommerceStore), credentials: maskCredentials(details.credentials) })
      }
    }

    return Array.from(storesMap.values())
  } catch (err) {
    console.error("Erro ao carregar lojas do cliente:", err)
    return []
  }
}

/**
 * Grava ou atualiza a configuração de uma loja
 */
export async function saveClientStoreAction(
  clientId: string,
  storePayload: {
    id?: string
    name: string
    platform: PlatformType
    store_url: string
    credentials: {
      consumer_key?: string
      consumer_secret?: string
      access_token?: string
      api_key?: string
    }
    is_active?: boolean
    auto_fulfill?: boolean
  }
) {
  const ctx = await requireClientAccess(clientId)
  const supabase = createAdminClient()
  const tenantId = ctx.tenant_id

  const storeId = storePayload.id || crypto.randomUUID()
  const now = new Date().toISOString()

  // Se já existir, preservar credenciais existentes caso o utilizador não tenha reintroduzido (campos com ••••)
  const finalCredentials = { ...storePayload.credentials }
  if (storePayload.id) {
    // Editing is only possible on this client's own store; another store id is never reused.
    let existing: ClientEcommerceStore | null
    try { existing = await loadOwnedStore(supabase, tenantId, clientId, storeId) }
    catch { return { success: false, error: "Não foi possível consultar a loja." } }
    if (!existing) return { success: false, error: "Loja não encontrada." }

    if (existing.credentials) {
      const prev = existing.credentials
      if (!finalCredentials.consumer_key || finalCredentials.consumer_key.includes("••••")) {
        finalCredentials.consumer_key = prev.consumer_key
      }
      if (!finalCredentials.consumer_secret || finalCredentials.consumer_secret.includes("••••")) {
        finalCredentials.consumer_secret = prev.consumer_secret
      }
      if (!finalCredentials.access_token || finalCredentials.access_token.includes("••••")) {
        finalCredentials.access_token = prev.access_token
      }
      if (!finalCredentials.api_key || finalCredentials.api_key.includes("••••")) {
        finalCredentials.api_key = prev.api_key
      }
    }
  }

  if (storePayload.platform === "woocommerce" || storePayload.platform === "linke_store") {
    const sanitized = sanitizeWooCredentials(finalCredentials.consumer_key, finalCredentials.consumer_secret)
    finalCredentials.consumer_key = sanitized.ck
    finalCredentials.consumer_secret = sanitized.cs
  }

  const record: ClientEcommerceStore = {
    id: storeId,
    client_id: clientId,
    tenant_id: tenantId,
    name: storePayload.name.trim(),
    platform: storePayload.platform,
    store_url: storePayload.platform === "shopify"
      ? cleanShopifyDomain(storePayload.store_url)
      : cleanUrl(storePayload.store_url),
    credentials: finalCredentials,
    is_active: storePayload.is_active ?? true,
    auto_fulfill: storePayload.auto_fulfill ?? true,
    created_at: now,
  }

  const { error } = await supabase.from("audit_log").insert({
    tenant_id: tenantId,
    action: "client_ecommerce_store",
    details: record,
  })

  if (error) {
    return { success: false, error: "Não foi possível guardar a loja: " + error.message }
  }

  revalidatePath("/app", "layout")
  return { success: true, store: { ...record, credentials: maskCredentials(record.credentials) } }
}

/**
 * Elimina a configuração de uma loja
 */
export async function deleteClientStoreAction(clientId: string, storeId: string) {
  const ctx = await requireClientAccess(clientId)
  const supabase = createAdminClient()

  const { error } = await supabase.from("audit_log").insert({
    tenant_id: ctx.tenant_id,
    action: "client_ecommerce_store_deleted",
    details: { id: storeId, client_id: clientId, deleted_at: new Date().toISOString() },
  })

  if (error) {
    return { success: false, error: "Não foi possível remover a loja." }
  }

  revalidatePath("/app", "layout")
  return { success: true }
}

/**
 * Testa a ligação em tempo real com a loja externa
 */
export async function testStoreConnectionAction(
  clientId: string,
  params: {
    platform: PlatformType
    store_url: string
    credentials: {
      consumer_key?: string
      consumer_secret?: string
      access_token?: string
      api_key?: string
    }
    existingStoreId?: string
  }
) {
  const ctx = await requireClientAccess(clientId)
  const supabase = createAdminClient()

  const { platform, store_url, credentials: rawCredentials, existingStoreId } = params
  const credentials = { ...rawCredentials }

  // Se o utilizador não editou o campo e tem máscara, obter chaves originais
  if (existingStoreId) {
    // Saved secrets are only reused for this client's own store.
    let existing: ClientEcommerceStore | null
    try { existing = await loadOwnedStore(supabase, ctx.tenant_id, clientId, existingStoreId) }
    catch { return { success: false, error: "Não foi possível consultar a loja." } }
    if (!existing) return { success: false, error: "Loja não encontrada." }

    if (existing.credentials) {
      const prev = existing.credentials
      if (!credentials.consumer_key || credentials.consumer_key.includes("••••")) {
        credentials.consumer_key = prev.consumer_key
      }
      if (!credentials.consumer_secret || credentials.consumer_secret.includes("••••")) {
        credentials.consumer_secret = prev.consumer_secret
      }
      if (!credentials.access_token || credentials.access_token.includes("••••")) {
        credentials.access_token = prev.access_token
      }
      if (!credentials.api_key || credentials.api_key.includes("••••")) {
        credentials.api_key = prev.api_key
      }
    }
  }

  const startTime = Date.now()

  try {
    if (platform === "woocommerce" || platform === "linke_store") {
      const base = cleanUrl(store_url)
      const sanitized = sanitizeWooCredentials(credentials.consumer_key, credentials.consumer_secret)
      const ck = sanitized.ck
      const cs = sanitized.cs

      if (!ck || !cs) {
        return { success: false, error: "Consumer Key e Consumer Secret são obrigatórios." }
      }

      // Tentar autenticação via Basic Auth
      const basicAuth = Buffer.from(`${ck}:${cs}`).toString("base64")
      let testEndpoint = `${base}/wp-json/wc/v3/system_status`

      let res = await storeFetch(testEndpoint, {
        method: "GET",
        headers: {
          Authorization: `Basic ${basicAuth}`,
          "User-Agent": "LinkeTMS/2.0",
        },
        cache: "no-store",
      })

      // Fallback para query params se basic auth falhar no host do cliente
      if (res.status === 401 || res.status === 404) {
        testEndpoint = `${base}/wp-json/wc/v3/system_status?consumer_key=${encodeURIComponent(ck)}&consumer_secret=${encodeURIComponent(cs)}`
        res = await storeFetch(testEndpoint, {
          method: "GET",
          headers: { "User-Agent": "LinkeTMS/2.0" },
          cache: "no-store",
        })
      }

      // Se system_status der 404, tentar listar 1 encomenda para confirmar
      if (res.status === 404) {
        const ordersUrl = `${base}/wp-json/wc/v3/orders?per_page=1&consumer_key=${encodeURIComponent(ck)}&consumer_secret=${encodeURIComponent(cs)}`
        res = await storeFetch(ordersUrl, {
          method: "GET",
          headers: { "User-Agent": "LinkeTMS/2.0" },
          cache: "no-store",
        })
      }

      const latencyMs = Date.now() - startTime

      if (!res.ok) {
        const errorText = await res.text().catch(() => "")
        let message = `Falha na ligação (HTTP ${res.status})`
        try {
          const parsed = JSON.parse(errorText)
          if (parsed.message) message = parsed.message
        } catch {
          if (errorText.length < 200) message = errorText || message
        }
        return { success: false, error: message, latencyMs }
      }

      const data = await res.json().catch(() => ({}))
      const storeName = data.environment?.site_url || data.name || base

      return {
        success: true,
        message: `Ligação estabelecida com sucesso! (${platform === "linke_store" ? "Linke Store" : "WooCommerce"})`,
        latencyMs,
        details: {
          storeName,
          environment: data.environment?.wp_version ? `WordPress ${data.environment.wp_version}` : "REST API v3",
          currency: data.settings?.currency || "EUR",
        },
      }
    } else if (platform === "shopify") {
      const domain = cleanShopifyDomain(store_url)
      let res: Response
      try {
        res = await shopifyFetch(domain, credentials, shopifyApiUrl(domain, "shop.json"), { cache: "no-store" })
      } catch (err) {
        if (err instanceof ShopifyAuthError) return { success: false, error: err.message, latencyMs: Date.now() - startTime }
        throw err
      }

      const latencyMs = Date.now() - startTime

      if (!res.ok) {
        const errText = await res.text().catch(() => "")
        return {
          success: false,
          error: `Falha na autenticação Shopify (HTTP ${res.status}): ${errText.slice(0, 200) || "Verifique as credenciais da app"}`,
          latencyMs,
        }
      }

      const data = await res.json()
      const shop = data.shop || {}
      // Installed scopes can be narrower than the ones asked for; a missing one only shows up later, on sync or tracking.
      const scopesRes = await shopifyFetch(domain, credentials, `https://${domain}/admin/oauth/access_scopes.json`, { cache: "no-store" }).catch(() => null)
      const granted = scopesRes?.ok
        ? new Set((((await scopesRes.json().catch(() => ({}))) as { access_scopes?: { handle?: string }[] }).access_scopes || []).map(s => s.handle))
        : null
      const missing = granted ? SHOPIFY_REQUIRED_SCOPES.filter(scope => !granted.has(scope)) : []

      return {
        success: true,
        message: missing.length
          ? `Ligação à Shopify estabelecida, mas faltam permissões na app: ${missing.join(", ")}. Adicione-as numa nova versão da app, lance-a e aprove-as na loja.`
          : `Ligação à Shopify estabelecida com sucesso!`,
        latencyMs,
        details: {
          storeName: shop.name || domain,
          email: shop.email,
          currency: shop.currency || "EUR",
          domain: shop.domain || domain,
        },
      }
    } else if (platform === "prestashop") {
      const base = cleanUrl(store_url)
      const apiKey = credentials.api_key?.trim() || ""
      const auth = Buffer.from(`${apiKey}:`).toString("base64")

      const res = await storeFetch(`${base}/api?output_format=JSON`, {
        method: "GET",
        headers: {
          Authorization: `Basic ${auth}`,
        },
        cache: "no-store",
      })

      const latencyMs = Date.now() - startTime
      if (!res.ok) {
        return { success: false, error: `Falha na API PrestaShop (HTTP ${res.status})`, latencyMs }
      }

      return {
        success: true,
        message: "Ligação ao PrestaShop estabelecida com sucesso!",
        latencyMs,
      }
    }

    return { success: true, message: "Teste de ligação concluído com sucesso.", latencyMs: Date.now() - startTime }
  } catch (err) {
    return {
      success: false,
      error: `Não foi possível alcançar o servidor: ${errorMessage(err)}`,
      latencyMs: Date.now() - startTime,
    }
  }
}

// shortcut: stops at 10 pages (1000 WooCommerce / 2500 Shopify open orders); raise it if a store really has more pending.
const MAX_SYNC_PAGES = 10

/**
 * Sincroniza encomendas da loja conectada
 */
export async function syncStoreOrdersAction(
  clientId: string,
  storeId: string
): Promise<{ success: boolean; orders?: SyncedOrder[]; error?: string }> {
  const ctx = await requireClientAccess(clientId)
  const supabase = createAdminClient()
  const tenantId = ctx.tenant_id

  try {
    // 1. Obter dados da loja
    const store = await loadOwnedStore(supabase, tenantId, clientId, storeId)
    if (!store) {
      return { success: false, error: "Loja não encontrada." }
    }

    const { platform, store_url, credentials, name: storeName } = store
    let rawOrders: SyncedOrder[] = []

    if (platform === "woocommerce" || platform === "linke_store") {
      const base = cleanUrl(store_url)
      const sanitized = sanitizeWooCredentials(credentials.consumer_key, credentials.consumer_secret)
      const ck = sanitized.ck
      const cs = sanitized.cs

      const basicAuth = Buffer.from(`${ck}:${cs}`).toString("base64")
      // Every pending order, page by page (WooCommerce caps a page at 100); keyed by id in case a new order shifts pages mid-sync.
      const byId = new Map<string, WooOrderRaw>()
      for (let page = 1; page <= MAX_SYNC_PAGES; page++) {
        const query = `status=processing,pending&per_page=100&page=${page}`
        let res = await storeFetch(`${base}/wp-json/wc/v3/orders?${query}`, {
          headers: {
            Authorization: `Basic ${basicAuth}`,
            "User-Agent": "LinkeTMS/2.0",
          },
          cache: "no-store",
        })

        if (res.status === 401 || res.status === 404) {
          const fallbackUrl = `${base}/wp-json/wc/v3/orders?${query}&consumer_key=${encodeURIComponent(ck)}&consumer_secret=${encodeURIComponent(cs)}`
          res = await storeFetch(fallbackUrl, {
            headers: { "User-Agent": "LinkeTMS/2.0" },
            cache: "no-store",
          })
        }

        if (!res.ok) {
          const msg = await res.text().catch(() => "")
          return { success: false, error: `Erro ao buscar encomendas (HTTP ${res.status}): ${msg.slice(0, 150)}` }
        }

        const batch: unknown = await res.json()
        if (!Array.isArray(batch)) break
        for (const order of batch as WooOrderRaw[]) byId.set(String(order.id), order)
        if (batch.length < 100) break
      }

      interface WooAddress {
        first_name?: string
        last_name?: string
        email?: string
        phone?: string
        company?: string
        address_1?: string
        address_2?: string
        city?: string
        state?: string
        postcode?: string
        country?: string
      }
      interface WooLineItemRaw {
        id: string | number
        name?: string
        quantity?: number
        total?: string | number
        price?: string | number
        sku?: string
      }
      interface WooOrderRaw {
        id: string | number
        number?: string | number
        status?: string
        date_created?: string
        total?: string | number
        currency?: string
        customer_email?: string
        payment_method?: string
        payment_method_title?: string
        customer_note?: string
        shipping?: WooAddress
        billing?: WooAddress
        line_items?: WooLineItemRaw[]
        meta_data?: Array<{ key?: string; value?: unknown }>
      }

      {
        rawOrders = [...byId.values()].map((order) => {
          const shipping = order.shipping || {}
          const billing = order.billing || {}
          const name = [shipping.first_name || billing.first_name || "", shipping.last_name || billing.last_name || ""]
            .filter(Boolean)
            .join(" ")
            .trim() || "Cliente"

          const isCod = (order.payment_method || "").toLowerCase().includes("cod") ||
            (order.payment_method_title || "").toLowerCase().includes("entrega") ||
            (order.payment_method_title || "").toLowerCase().includes("cobrança")

          const lineItems = Array.isArray(order.line_items)
            ? order.line_items.map((li) => ({
                id: li.id,
                name: li.name || "Artigo",
                quantity: li.quantity || 1,
                price: parseFloat(String(li.total || li.price || 0)),
                sku: li.sku || "",
              }))
            : []

          // Detectar se já tem tracking associado nos metadados
          let trackingCode = ""
          if (Array.isArray(order.meta_data)) {
            const meta = order.meta_data.find((m) =>
              m.key === "_linke_tracking_code" || m.key === "tracking_number" || m.key === "_tracking_number"
            )
            if (meta?.value) trackingCode = String(meta.value)
          }
          const carrierNote = order.meta_data?.find(m => m.key === "_ctt_obs")?.value

          return {
            id: String(order.id),
            store_id: storeId,
            store_name: storeName,
            platform,
            order_number: `#${order.number || order.id}`,
            status: order.status || "processing",
            created_at: order.date_created || new Date().toISOString(),
            total_price: parseFloat(String(order.total || 0)),
            currency: order.currency || "EUR",
            customer_name: name,
            customer_email: billing.email || order.customer_email || "",
            customer_phone: shipping.phone || billing.phone || "",
            // A delivery address is used as a whole; billing only fills in when no delivery address was given.
            shipping_address: (shipping.address_1
              ? [shipping.address_1, shipping.address_2]
              : [billing.address_1, billing.address_2]).filter(Boolean).join(", "),
            shipping_city: (shipping.address_1 ? shipping.city : billing.city) || shipping.city || billing.city || "",
            shipping_postal: (shipping.address_1 ? shipping.postcode : billing.postcode) || shipping.postcode || billing.postcode || "",
            shipping_country: (shipping.address_1 ? shipping.country : billing.country) || shipping.country || billing.country || "PT",
            customer_company: (shipping.address_1 ? shipping.company : billing.company) || shipping.company || billing.company || "",
            shipping_province: (shipping.address_1 ? shipping.state : billing.state) || "",
            customer_note: (order.customer_note || "").trim(),
            carrier_note: typeof carrierNote === "string" ? carrierNote.replace(/\s+/g, " ").trim() : "",
            payment_method: order.payment_method_title || order.payment_method || "Online",
            is_cod: isCod,
            cod_amount: isCod ? parseFloat(String(order.total || 0)) : 0,
            line_items: lineItems,
            tracking_number: trackingCode,
            shipment_created: !!trackingCode,
          }
        })
      }
    } else if (platform === "shopify") {
      const domain = cleanShopifyDomain(store_url)

      // Shopify paginates by cursor: follow the Link header's rel="next" until it runs out.
      const orders: ShopifyOrderRaw[] = []
      let endpoint: string | undefined = shopifyApiUrl(domain, "orders.json?status=open&fulfillment_status=unfulfilled&limit=250")
      for (let page = 1; endpoint && page <= MAX_SYNC_PAGES; page++) {
        const res = await shopifyFetch(domain, credentials, endpoint, { cache: "no-store" })

        if (!res.ok) {
          return { success: false, error: `Erro na API da Shopify (HTTP ${res.status})` }
        }

        orders.push(...(((await res.json()) as { orders?: ShopifyOrderRaw[] }).orders || []))
        endpoint = res.headers.get("link")?.match(/<([^>]+)>;\s*rel="next"/)?.[1]
      }

      interface ShopifyPersonAddress {
        first_name?: string
        last_name?: string
        email?: string
        phone?: string
        company?: string
        address1?: string
        address2?: string
        city?: string
        province?: string
        zip?: string
        country_code?: string
      }
      interface ShopifyLineItemRaw {
        id: string | number
        title?: string
        name?: string
        quantity?: number
        price?: string | number
        sku?: string
        grams?: number
      }
      interface ShopifyOrderRaw {
        id: string | number
        name?: string
        order_number?: string | number
        financial_status?: string
        created_at?: string
        total_price?: string | number
        currency?: string
        email?: string
        phone?: string
        note?: string
        total_weight?: number
        gateway?: string
        payment_gateway_names?: string[]
        shipping_address?: ShopifyPersonAddress
        billing_address?: ShopifyPersonAddress
        customer?: ShopifyPersonAddress
        line_items?: ShopifyLineItemRaw[]
        fulfillments?: Array<{ tracking_number?: string }>
      }

      rawOrders = orders.map((order) => {
        const shipping = order.shipping_address || order.billing_address || {}
        const customer = order.customer || {}
        const name = [shipping.first_name || customer.first_name, shipping.last_name || customer.last_name]
          .filter(Boolean)
          .join(" ")
          .trim() || "Cliente"

        const isCod = (order.gateway || "").toLowerCase().includes("cod") ||
          (order.payment_gateway_names || []).some((g: string) => g.toLowerCase().includes("cash") || g.toLowerCase().includes("cobrança"))

        const lineItems = Array.isArray(order.line_items)
          ? order.line_items.map((li) => ({
              id: li.id,
              name: li.title || li.name || "Artigo",
              quantity: li.quantity || 1,
              price: parseFloat(String(li.price || 0)),
              sku: li.sku || "",
            }))
          : []

        return {
          id: String(order.id),
          store_id: storeId,
          store_name: storeName,
          platform: "shopify",
          order_number: order.name || `#${order.order_number || order.id}`,
          status: order.financial_status || "open",
          created_at: order.created_at || new Date().toISOString(),
          total_price: parseFloat(String(order.total_price || 0)),
          currency: order.currency || "EUR",
          customer_name: name,
          customer_email: order.email || customer.email || "",
          customer_phone: shipping.phone || order.phone || order.billing_address?.phone || customer.phone || "",
          shipping_address: [shipping.address1, shipping.address2].filter(Boolean).join(", ") || "",
          shipping_city: shipping.city || "",
          shipping_postal: shipping.zip || "",
          shipping_country: shipping.country_code || "PT",
          customer_company: shipping.company || "",
          shipping_province: shipping.province || "",
          customer_note: (order.note || "").trim(),
          // Shopify reports grams; line items carry per-unit grams when the order total is missing.
          total_weight_kg: (() => {
            const grams = Number(order.total_weight) > 0 ? Number(order.total_weight)
              : (order.line_items || []).reduce((sum, li) => sum + (Number(li.grams) || 0) * (li.quantity || 1), 0)
            return grams > 0 ? Math.round(grams) / 1000 : undefined
          })(),
          payment_method: (order.payment_gateway_names || []).join(", ") || "Shopify Payments",
          is_cod: isCod,
          cod_amount: isCod ? parseFloat(String(order.total_price || 0)) : 0,
          line_items: lineItems,
          tracking_number: order.fulfillments?.[0]?.tracking_number || "",
          shipment_created: !!order.fulfillments?.[0]?.tracking_number,
        }
      })
    }

    // 2. Guardar encomendas em audit_log com action 'client_ecommerce_synced_orders'
    const now = new Date().toISOString()
    await supabase.from("audit_log").insert({
      tenant_id: tenantId,
      action: "client_ecommerce_synced_orders",
      details: {
        store_id: storeId,
        client_id: clientId,
        synced_at: now,
        orders_count: rawOrders.length,
        orders: rawOrders,
      },
    })

    // 3. Atualizar metadata da loja
    const updatedStore: ClientEcommerceStore = {
      ...store,
      last_synced_at: now,
      last_sync_status: "success",
      orders_count: rawOrders.length,
      last_error_message: undefined,
    }

    await supabase.from("audit_log").insert({
      tenant_id: tenantId,
      action: "client_ecommerce_store",
      details: updatedStore,
    })

    revalidatePath("/app", "layout")
    return { success: true, orders: rawOrders }
  } catch (err) {
    return { success: false, error: "Erro ao sincronizar encomendas: " + errorMessage(err) }
  }
}

/**
 * Obtém as encomendas sincronizadas em cache
 */
export async function getClientSyncedOrdersAction(
  clientId: string,
  storeId?: string
): Promise<SyncedOrder[]> {
  const ctx = await requireClientAccess(clientId)
  const supabase = createAdminClient()

  try {
    let query = supabase
      .from("audit_log")
      .select("details")
      .eq("tenant_id", ctx.tenant_id)
      .eq("action", "client_ecommerce_synced_orders")
      .eq("details->>client_id", clientId)
      .order("created_at", { ascending: false })

    if (storeId) {
      query = query.eq("details->>store_id", storeId)
    }

    const { data: logs, error } = await query.limit(10)
    if (error || !logs) return []

    // Coletar as encomendas mais recentes por store_id
    const seenStores = new Set<string>()
    const allOrders: SyncedOrder[] = []

    for (const log of logs) {
      const details = log.details as { store_id?: string; orders?: SyncedOrder[] } | null
      const sId = details?.store_id
      if (sId && !seenStores.has(sId) && Array.isArray(details.orders)) {
        seenStores.add(sId)
        allOrders.push(...details.orders)
      }
    }

    // A guia emitted in the TMS is recorded immediately; the store snapshot only learns it on the next sync.
    try {
      const { loadOnlineOrderLinks } = await import("@/lib/ecommerce/online-order-links")
      const links = await loadOnlineOrderLinks(supabase, ctx.tenant_id, { clientId })
      const emitted = new Map(links.map(link => [`${link.store_id}|${link.order_id}`, link.tracking_code || link.shipment_id]))
      for (const order of allOrders) {
        const tracking = emitted.get(`${order.store_id}|${order.id}`)
        if (tracking && !order.tracking_number) Object.assign(order, { tracking_number: tracking, shipment_created: true })
      }
    } catch (err) {
      console.warn("Não foi possível cruzar encomendas com guias emitidas:", errorMessage(err))
    }

    return allOrders.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
  } catch (err) {
    console.error("Erro ao carregar encomendas sincronizadas:", err)
    return []
  }
}

/**
 * Atualiza o estado da encomenda e envia o código de rastreio de volta para a loja (WooCommerce, Shopify, Linke Store)
 */
export async function updateStoreOrderTrackingAction(
  clientId: string,
  storeId: string,
  orderId: string,
  trackingCode: string
): Promise<{ success: boolean; error?: string }> {
  const ctx = await requireClientAccess(clientId)
  const supabase = createAdminClient()

  try {
    const store = await loadOwnedStore(supabase, ctx.tenant_id, clientId, storeId)
    if (!store) {
      return { success: false, error: "Loja não encontrada." }
    }

    const { platform, store_url, credentials } = store

    if (platform === "woocommerce" || platform === "linke_store") {
      const base = cleanUrl(store_url)
      const sanitized = sanitizeWooCredentials(credentials.consumer_key, credentials.consumer_secret)
      const ck = sanitized.ck
      const cs = sanitized.cs
      const basicAuth = Buffer.from(`${ck}:${cs}`).toString("base64")

      const updatePayload = {
        status: "completed",
        meta_data: [
          { key: "_linke_tracking_code", value: trackingCode },
          { key: "tracking_number", value: trackingCode },
          {
            key: "_wc_shipment_tracking_items",
            value: [
              {
                tracking_number: trackingCode,
                custom_tracking_provider: "Linke Logistics",
                carrier: "Linke",
                date_shipped: new Date().toISOString().split("T")[0],
              },
            ],
          },
        ],
      }

      const res = await storeFetch(`${base}/wp-json/wc/v3/orders/${orderId}`, {
        method: "PUT",
        headers: {
          Authorization: `Basic ${basicAuth}`,
          "Content-Type": "application/json",
          "User-Agent": "LinkeTMS/2.0",
        },
        body: JSON.stringify(updatePayload),
        signal: AbortSignal.timeout(7000),
      })

      if (!res.ok) {
        return { success: false, error: `Erro ao atualizar tracking na loja (HTTP ${res.status})` }
      }

      return { success: true }
    } else if (platform === "shopify") {
      const domain = cleanShopifyDomain(store_url)

      // 1. Obter fulfillment orders da encomenda
      const foRes = await shopifyFetch(domain, credentials, shopifyApiUrl(domain, `orders/${encodeURIComponent(orderId)}/fulfillment_orders.json`), {
        signal: AbortSignal.timeout(7000),
      })

      if (!foRes.ok) {
        return { success: false, error: "Não foi possível obter ordens de fulfillment da Shopify." }
      }

      const foData = await foRes.json()
      const fulfillmentOrderId = foData.fulfillment_orders?.[0]?.id

      if (!fulfillmentOrderId) {
        return { success: false, error: "Nenhuma ordem de fulfillment pendente encontrada." }
      }

      // 2. Criar fulfillment com tracking
      const createFulfillmentRes = await shopifyFetch(domain, credentials, shopifyApiUrl(domain, "fulfillments.json"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fulfillment: {
            line_items_by_fulfillment_order: [
              {
                fulfillment_order_id: fulfillmentOrderId,
              },
            ],
            tracking_info: {
              number: trackingCode,
              company: "Linke Express",
              url: `https://linke.pt/tracking?q=${trackingCode}`,
            },
            notify_customer: true,
          },
        }),
        signal: AbortSignal.timeout(7000),
      })

      if (!createFulfillmentRes.ok) {
        return { success: false, error: "Falha ao registar envio na Shopify." }
      }

      return { success: true }
    }

    return { success: true }
  } catch (err) {
    return { success: false, error: errorMessage(err) }
  }
}

export interface EcommerceFulfillmentSyncRecord {
  sync_key: string
  client_id: string
  shipment_id: string
  store_id: string
  store_name: string
  order_id: string
  order_number: string
  tracking_code: string
  status: "synced" | "failed"
  attempts: number
  last_error?: string
  updated_at: string
}

async function writeFulfillmentSyncAudit(
  tenantId: string,
  record: EcommerceFulfillmentSyncRecord
) {
  try {
    const supabase = createAdminClient()
    await supabase.from("audit_log").insert({
      tenant_id: tenantId,
      action: "client_ecommerce_fulfillment_sync",
      details: record,
    })
  } catch (err) {
    console.warn("Falha ao registar estado de sincronização e-commerce:", errorMessage(err))
  }
}

/** Shipments of this client created from an imported web-store order, keyed by shipment id and tracking code. */
export async function getClientOnlineOrderBadgesAction(clientId: string) {
  const ctx = await requireClientAccess(clientId)
  try {
    const { loadOnlineOrderLinks, onlineOrderBadges } = await import("@/lib/ecommerce/online-order-links")
    return onlineOrderBadges(await loadOnlineOrderLinks(createAdminClient(), ctx.tenant_id, { clientId }))
  } catch {
    return {}
  }
}

/**
 * Sincroniza de forma aguardada e persistente o tracking de um envio emitido para a loja e-commerce correspondente.
 */
export async function syncStoreOrderForEmittedShipmentAction(
  clientId: string,
  params: {
    shipmentId: string
    trackingCode: string
    orderRef: string
  }
): Promise<{
  matched: boolean
  synced: boolean
  error?: string
  orderNumber?: string
  storeName?: string
}> {
  const ctx = await requireClientAccess(clientId)
  const orders = await getClientSyncedOrdersAction(clientId)
  const cleanOrderRef = params.orderRef.trim().replace(/^#/, "")
  const matched = orders.find(
    (o) => o.order_number.replace(/^#/, "") === cleanOrderRef || o.id === cleanOrderRef
  )

  if (!matched || !matched.store_id) {
    return { matched: false, synced: false }
  }

  const syncKey = `${params.shipmentId}|${matched.store_id}|${matched.id}`
  const res = await updateStoreOrderTrackingAction(
    clientId,
    matched.store_id,
    matched.id,
    params.trackingCode
  )

  await writeFulfillmentSyncAudit(ctx.tenant_id, {
    sync_key: syncKey,
    client_id: clientId,
    shipment_id: params.shipmentId,
    store_id: matched.store_id,
    store_name: matched.store_name || "Loja",
    order_id: matched.id,
    order_number: matched.order_number,
    tracking_code: params.trackingCode,
    status: res.success ? "synced" : "failed",
    attempts: 1,
    last_error: res.error,
    updated_at: new Date().toISOString(),
  })

  return {
    matched: true,
    synced: res.success,
    error: res.error,
    orderNumber: matched.order_number,
    storeName: matched.store_name,
  }
}

/**
 * Lista sincronizações falhadas mais recentes (que ainda não foram recuperadas com sucesso) para reenvio manual.
 */
export async function getClientFulfillmentSyncFailuresAction(
  clientId: string
): Promise<EcommerceFulfillmentSyncRecord[]> {
  const ctx = await requireClientAccess(clientId)
  const supabase = createAdminClient()

  try {
    const { data: logs, error } = await supabase
      .from("audit_log")
      .select("details")
      .eq("tenant_id", ctx.tenant_id)
      .eq("action", "client_ecommerce_fulfillment_sync")
      .eq("details->>client_id", clientId)
      .order("created_at", { ascending: false })
      .limit(50)

    if (error || !logs) return []

    const latestByKey = new Map<string, EcommerceFulfillmentSyncRecord>()
    for (const row of logs) {
      const d = row.details as Partial<EcommerceFulfillmentSyncRecord> | null
      if (!d?.sync_key || latestByKey.has(d.sync_key)) continue
      if (d.status === "synced" || d.status === "failed") {
        latestByKey.set(d.sync_key, d as EcommerceFulfillmentSyncRecord)
      }
    }

    return Array.from(latestByKey.values()).filter((r) => r.status === "failed")
  } catch {
    return []
  }
}

/**
 * Reenvia uma sincronização e-commerce que falhou anteriormente.
 */
export async function retryClientFulfillmentSyncAction(
  clientId: string,
  syncKey: string
): Promise<{ success: boolean; error?: string }> {
  const ctx = await requireClientAccess(clientId)
  const failures = await getClientFulfillmentSyncFailuresAction(clientId)
  const target = failures.find((f) => f.sync_key === syncKey)

  if (!target) {
    return { success: false, error: "Registo de falha não encontrado ou já sincronizado." }
  }

  const res = await updateStoreOrderTrackingAction(
    clientId,
    target.store_id,
    target.order_id,
    target.tracking_code
  )

  await writeFulfillmentSyncAudit(ctx.tenant_id, {
    ...target,
    status: res.success ? "synced" : "failed",
    attempts: (target.attempts || 1) + 1,
    last_error: res.success ? undefined : res.error,
    updated_at: new Date().toISOString(),
  })

  if (res.success) revalidatePath("/app", "layout")
  return res
}

