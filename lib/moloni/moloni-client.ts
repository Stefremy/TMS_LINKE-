
import { errorMessage } from "@/lib/errors"
import { isMoloniAccessDenied, moloniMaturityDateId } from "@/lib/billing/payment-terms"
import { moloniAppCredentials, type MoloniAppEnvironment } from "@/lib/moloni/app-credentials"

/**
 * Moloni definitively refused the request (structured error answer, or the request never
 * left because the session could not be obtained). No document was created, so a billing
 * lock taken for it can be released. Network failures and unreadable responses are NOT
 * this error: the document may exist, so their locks must stay.
 */
export class MoloniRejectedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "MoloniRejectedError"
  }
}

const INVOICE_INSERTS = new Set(["invoices/insert", "invoiceReceipts/insert", "invoiceReceipts/update", "proFormaInvoices/insert", "estimates/insert"]);

export class MoloniClient {
  private companyId: string;
  private tenantId?: string;
  private environment?: "test" | "live";
  private developerId: string;
  private clientId: string;
  private clientSecret: string;
  private accessToken: string | null = null;
  private tokenExpiresAt: number = 0;
  
  // Keep tokens scoped to the tenant, company and current authorization.
  private static tokens = new Map<string, { accessToken: string; expiresAt: number }>();
  private static refreshes = new Map<string, Promise<string>>();

  // This could be fetched from DB or ENV, for now ENV
  private refreshTokenVal: string;

  constructor(config?: { companyId?: string; refreshToken?: string; tenantId?: string; environment?: "test" | "live" }) {
    this.tenantId = config?.tenantId;
    this.environment = config?.environment;
    this.companyId = config?.companyId || process.env.MOLONI_COMPANY_ID || "";
    // Renew with the application of this connection's environment (Teste and Produção may differ).
    const app = moloniAppCredentials(config?.environment);
    this.developerId = app.developerId;
    this.clientId = app.clientId;
    this.clientSecret = app.clientSecret;
    this.refreshTokenVal = config?.refreshToken || process.env.MOLONI_REFRESH_TOKEN || "";
  }

  /**
   * Autenticação via utilizador e password da conta Moloni (grant_type=password)
   */
  static async loginWithPassword(username: string, password: string, environment?: MoloniAppEnvironment): Promise<{
    accessToken: string;
    refreshToken: string;
    expiresIn: number;
    companies: Array<{ company_id: number; name: string; vat: string }>;
  }> {
    const { clientId, clientSecret } = moloniAppCredentials(environment);
    
    if (!clientId || !clientSecret) throw new Error("Credenciais do Moloni não configuradas.");
    const params = new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      username,
      password,
    });
    
    const res = await fetch(`https://api.moloni.pt/v1/grant/?grant_type=password&${params.toString()}`);
    const data = await res.json();
    
    if (data.error) {
      throw new Error(`Erro Moloni: ${data.error_description || data.error}`);
    }
    
    const compRes = await fetch(`https://api.moloni.pt/v1/companies/getAll/?access_token=${data.access_token}`);
    const companies = await compRes.json();
    
    return {
      accessToken: data.access_token,
      refreshToken: data.refresh_token,
      expiresIn: data.expires_in,
      companies: Array.isArray(companies) ? companies : [],
    };
  }

  /**
   * Troca de código de autorização OAuth por tokens (grant_type=authorization_code)
   */
  static async exchangeAuthCode(code: string, redirectUri: string, environment?: MoloniAppEnvironment): Promise<{
    accessToken: string;
    refreshToken: string;
    expiresIn: number;
    companies: Array<{ company_id: number; name: string; vat: string }>;
  }> {
    const { clientId, clientSecret } = moloniAppCredentials(environment);
    
    if (!clientId || !clientSecret) throw new Error("Credenciais do Moloni não configuradas.");
    const params = new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      code,
      redirect_uri: redirectUri,
    });
    
    const res = await fetch(`https://api.moloni.pt/v1/grant/?grant_type=authorization_code&${params.toString()}`);
    const data = await res.json();
    
    if (data.error) {
      throw new Error(`Erro Moloni OAuth: ${data.error_description || data.error}`);
    }
    
    const compRes = await fetch(`https://api.moloni.pt/v1/companies/getAll/?access_token=${data.access_token}`);
    const companies = await compRes.json();
    
    return {
      accessToken: data.access_token,
      refreshToken: data.refresh_token,
      expiresIn: data.expires_in,
      companies: Array.isArray(companies) ? companies : [],
    };
  }

  /**
   * Obtém um token de acesso fresco (OAuth2 / Refresh Token)
   */
  async getAccessToken(retried = false): Promise<string> {
    const { createAdminClient } = await import("@/lib/supabase/server");
    const { getTenantId } = await import("@/lib/auth/context");
    const tenantId = this.tenantId || await getTenantId();
    const supabase = createAdminClient();
    // Vercel environment variables are deployment snapshots. A rotated token
    // must be read from durable storage before consulting that initial value.
    const { data: connection, error } = await supabase.from("audit_log")
      .select("details")
      .eq("tenant_id", tenantId)
      .eq("action", "moloni_connection_config")
      .eq("details->>company_id", String(this.companyId))
      .order("created_at", { ascending: false })
      .limit(1).maybeSingle();
    if (error) throw new Error("Não foi possível consultar a sessão Moloni. Tente novamente mais tarde.");
    const saved = connection?.details;
    const currentRefreshToken = saved?.refresh_token || this.refreshTokenVal;
    if (!currentRefreshToken) {
      throw new Error("Conta Moloni ainda não conectada. Use a opção 'Ligar Moloni' para autorizar.");
    }
    const key = JSON.stringify([tenantId, this.companyId, this.clientId, currentRefreshToken]);
    const cached = MoloniClient.tokens.get(key);
    if (cached && Date.now() < cached.expiresAt) return cached.accessToken;
    if (saved?.access_token && Date.now() < Number(saved.access_token_expires_at)) {
      MoloniClient.tokens.set(key, { accessToken: saved.access_token, expiresAt: Number(saved.access_token_expires_at) });
      return saved.access_token;
    }
    const pending = MoloniClient.refreshes.get(key);
    if (pending) return pending;

    const refreshing = (async () => {
      if (!this.clientId || !this.clientSecret) throw new Error("Credenciais do Moloni não configuradas.");
      const params = new URLSearchParams({
        grant_type: "refresh_token", client_id: this.clientId,
        client_secret: this.clientSecret, refresh_token: currentRefreshToken,
      });
      const res = await fetch(`https://api.moloni.pt/v1/grant/?${params.toString()}`, { cache: "no-store" });
      const data = await res.json();
      if (data.error) {
        if (data.error === "invalid_grant" || String(data.error_description || "").toLowerCase().includes("refresh token")) {
          throw new Error("Sessão Moloni expirada. Clique em 'Ligar Moloni' no topo da página para voltar a autorizar a conta.");
        }
        if (data.error === "invalid_client" || String(data.error_description || "").toLowerCase().includes("client credentials")) {
          throw new Error("Credenciais da aplicação Moloni inválidas no servidor. Contacte o administrador (não é preciso voltar a ligar o Moloni).");
        }
        throw new Error(`Erro de autenticação Moloni: ${data.error_description || data.error}`);
      }
      if (!res.ok || !data.access_token || !data.refresh_token || !(Number(data.expires_in) > 0)) {
        throw new Error("O Moloni não devolveu uma sessão válida.");
      }
      const expiresAt = Date.now() + Number(data.expires_in) * 1000 - 60000;
      const { error: saveError } = await supabase.from("audit_log").insert({
        tenant_id: tenantId, action: "moloni_connection_config",
        details: {
          // Rotation must keep the environment: untagged rows are read as the sandbox.
          environment: saved?.environment || this.environment || "test",
          company_name: saved?.company_name, company_vat: saved?.company_vat,
          company_id: this.companyId, refresh_token: data.refresh_token,
          access_token: data.access_token, access_token_expires_at: expiresAt,
          connected_at: new Date().toISOString(), source: "token_rotation",
        },
      });
      if (saveError) throw new Error("Não foi possível guardar a sessão renovada do Moloni. Volte a ligar a conta antes de emitir.");
      const token = { accessToken: data.access_token, expiresAt };
      MoloniClient.tokens.set(key, token);
      const nextKey = JSON.stringify([tenantId, this.companyId, this.clientId, data.refresh_token]);
      MoloniClient.tokens.set(nextKey, token);
      this.refreshTokenVal = data.refresh_token;
      return data.access_token as string;
    })();
    MoloniClient.refreshes.set(key, refreshing);
    try { return await refreshing; }
    catch (err) {
      // Refresh tokens are single-use: another server instance may have rotated it first.
      if (!retried) {
        // Give the winning instance time to store the rotated token.
        await new Promise((resolve) => setTimeout(resolve, 1500));
        const { data: latest } = await supabase.from("audit_log").select("details")
          .eq("tenant_id", tenantId).eq("action", "moloni_connection_config")
          .eq("details->>company_id", String(this.companyId))
          .order("created_at", { ascending: false }).limit(1).maybeSingle();
        if (latest?.details?.refresh_token && latest.details.refresh_token !== currentRefreshToken) {
          return await this.getAccessToken(true);
        }
      }
      throw err;
    }
    finally { MoloniClient.refreshes.delete(key); }
  }

  /**
   * Realiza um pedido genérico à API do Moloni usando JSON
   */
  /** Company IBAN (Configuração → Faturação) printed in the notes of every invoice-type document. */
  private async withIbanNotes(payload: object): Promise<object> {
    const { createAdminClient } = await import("@/lib/supabase/server");
    const { getTenantId } = await import("@/lib/auth/context");
    const tenantId = this.tenantId || await getTenantId();
    const { data } = await createAdminClient().from("audit_log").select("details")
      .eq("tenant_id", tenantId).eq("action", "moloni_billing_settings")
      .order("created_at", { ascending: false }).limit(1).maybeSingle();
    const iban = String(data?.details?.invoiceIban || "").trim();
    if (!iban) return payload;
    const current = String((payload as { notes?: unknown }).notes || "").trim();
    const line = `IBAN: ${iban}`;
    return current.includes(iban) ? payload : { ...payload, notes: current ? `${current}\n${line}` : line };
  }

  public async request(endpoint: string, payload: object = {}) {
    let token: string;
    try {
      token = await this.getAccessToken();
    } catch (err) {
      // Nothing was sent to Moloni.
      throw new MoloniRejectedError(errorMessage(err) || "Sessão Moloni indisponível.");
    }
    const cleanEndpoint = endpoint.startsWith('/') ? endpoint.slice(1) : endpoint;
    if (INVOICE_INSERTS.has(cleanEndpoint.replace(/\/$/, ''))) payload = await this.withIbanNotes(payload);
    const finalEndpoint = cleanEndpoint.endsWith('/') ? cleanEndpoint : `${cleanEndpoint}/`;

    const params = new URLSearchParams();
    params.append('access_token', token);
    params.append('json', 'true');
    params.append('human_errors', 'true');

    const bodyData = {
      company_id: Number(this.companyId),
      ...payload
    };

    const res = await fetch(`https://api.moloni.pt/v1/${finalEndpoint}?${params.toString()}`, {
      method: "POST",
      headers: {
        "Accept": "application/json",
        "Content-Type": "application/json"
      },
      body: JSON.stringify(bodyData),
      cache: "no-store"
    });

    const json = await res.json();
    // A structured error with no document id means Moloni refused and created nothing.
    const Rejected = json && !Array.isArray(json) && json.document_id ? Error : MoloniRejectedError;
    
    // Check for error structures in Moloni API
    if (Array.isArray(json)) {
      if (json[0]?.error) {
        throw new Rejected(`Moloni API Error [${endpoint}]: ${json[0].error_description || json[0].error}`);
      }
      if (json[0]?.msg || json[0]?.description) {
        const errorMsg = json.map((e) => `${e.field || ''}: ${e.msg || e.description || JSON.stringify(e)}`).join(', ');
        throw new Rejected(`Moloni API Error [${endpoint}]: ${errorMsg}`);
      }
    }

    if (json && json.valid === 0) {
      const errorMsg = json.error_description || json.error || json.description || JSON.stringify(json);
      throw new Rejected(`Moloni API Error [${endpoint}]: ${errorMsg}`);
    }

    if (json && json.error) {
      throw new Rejected(`Moloni API Error [${endpoint}]: ${json.error_description || json.error}`);
    }

    return json;
  }

  // --- Helpers extraídos do Linke-store ---

  async getDocumentSet() {
    const sets = await this.request('documentSets/getAll', {});
    if (!Array.isArray(sets) || sets.length === 0) {
      throw new Error("Nenhuma série documental encontrada na empresa Moloni.");
    }
    const activeSet = sets.find((s) => s.active === 1);
    return activeSet ? activeSet.document_set_id : sets[0]?.document_set_id;
  }

  /**
   * Series for a new document. Series ids belong to one Moloni company, so the configured one is
   * checked against the connected company. In Teste a stale series falls back to the company's active
   * series; in Produção it is an explicit error, so real invoices never land in an unexpected series.
   */
  async resolveDocumentSet(preferred?: number | null) {
    if (!preferred) return this.getDocumentSet();
    const sets = await this.request('documentSets/getAll', {});
    const ids = Array.isArray(sets) ? sets.map((s) => Number(s.document_set_id)) : [];
    if (ids.includes(Number(preferred))) return Number(preferred);
    if (this.environment !== "live") return this.getDocumentSet();
    throw new MoloniRejectedError(`A série documental configurada (${preferred}) não existe na empresa Moloni ligada. Escolha a série em Configuração → Faturação.`);
  }

  async getTransportDocumentSet() {
    const sets = await this.request('documentSets/getAll', {});
    if (!Array.isArray(sets) || sets.length === 0) {
      throw new Error("Nenhuma série documental encontrada na empresa Moloni.");
    }
    // Find a document set that is active and configured for AT WebServices
    const transportSet = sets.find((s) => s.active === 1 && (s.e_fatura_ws_at === 1 || s.document_set_wsat_id));
    if (transportSet) {
      return transportSet.document_set_id;
    }
    // Fallback to active set if we couldn't specifically identify a WS AT one
    const activeSet = sets.find((s) => s.active === 1);
    return activeSet ? activeSet.document_set_id : sets[0]?.document_set_id;
  }

  async getTaxId(taxRate: number) {
    const taxes = await this.request('taxes/getAll', {});
    if (Array.isArray(taxes)) {
      const tax = taxes.find((t) => Math.round(parseFloat(t.value)) === taxRate);
      if (tax) return tax.tax_id;
      if (taxes[0]?.tax_id) return taxes[0].tax_id;
    }
    return 0;
  }

  async getMaturityDateId() {
    try {
      const dates = await this.request('maturityDates/getAll', {});
      return Array.isArray(dates) && dates[0]?.maturity_date_id ? dates[0].maturity_date_id : 0;
    } catch (error) {
      // Customers can be created without a default term when the Moloni user lacks this permission.
      if (isMoloniAccessDenied(error)) return 0;
      throw error;
    }
  }

  /** `maturity_date_id` for a document, omitted when the Moloni user may not read payment terms. */
  private async maturityField(paymentDays?: number): Promise<{ maturity_date_id?: number }> {
    if (paymentDays === undefined) return {};
    const id = await moloniMaturityDateId(this, paymentDays);
    return id === null ? {} : { maturity_date_id: id };
  }

  async getPaymentMethodId() {
    const methods = await this.request('paymentMethods/getAll', {});
    return Array.isArray(methods) && methods[0]?.payment_method_id ? methods[0].payment_method_id : 0;
  }

  async getGenericProductId(
    taxId: number,
    preferredRef: string = 'LINKE-TMS',
    preferredName: string = 'Serviço de Transporte',
    preferredSummary: string = ''
  ): Promise<number> {
    const products = await this.request('products/getAll', { qty: 50, offset: 0 });
    if (Array.isArray(products) && products.length > 0) {
      // 1. Procurar exatamente pela referência configurada
      const exactMatch = products.find((p) => p.reference?.toUpperCase() === preferredRef.toUpperCase());
      if (exactMatch) return exactMatch.product_id;

      // 2. Se procurávamos outro e existir LINKE-TMS, reutilizar LINKE-TMS
      const tmsMatch = products.find((p) => p.reference?.toUpperCase() === 'LINKE-TMS');
      if (tmsMatch) return tmsMatch.product_id;

      // 3. Fallback estrito apenas se for serviço de transporte/logística real (excluindo LINKE-ONLINE e referências de exemplo EXE.*)
      const transportService = products.find(
        (p) =>
          p.reference !== 'LINKE-ONLINE' &&
          !p.reference?.toUpperCase().startsWith('EXE.') &&
          !p.name?.toLowerCase().includes('exemplo') &&
          (p.name?.toLowerCase().includes('transporte') ||
           p.name?.toLowerCase().includes('logística') ||
           p.name?.toLowerCase().includes('envio') ||
           p.name?.toLowerCase().includes('frete'))
      );
      if (transportService) return transportService.product_id;
    }

    // Obter ou criar unidade de medida
    let unitId = 0;
    try {
      const measureUnits = await this.request('measurementUnits/getAll', {});
      unitId = Array.isArray(measureUnits) && measureUnits[0]?.unit_id ? measureUnits[0].unit_id : 0;
      if (!unitId) {
        const newUnit = await this.request('measurementUnits/insert', { name: 'Serviço', short_name: 'serv' });
        unitId = newUnit?.unit_id || 0;
      }
    } catch {}

    // Obter ou criar categoria de produto
    let categoryId = 0;
    try {
      const categories = await this.request('productCategories/getAll', {});
      categoryId = Array.isArray(categories) && categories[0]?.category_id ? categories[0].category_id : 0;
      if (!categoryId) {
        const newCat = await this.request('productCategories/insert', { name: 'Transportes', parent_id: 0 });
        categoryId = newCat?.category_id || 0;
      }
    } catch {}

    const result = await this.request('products/insert', {
      name: preferredName || 'Serviços de Logística e Transporte',
      summary: preferredSummary || '',
      reference: preferredRef || 'LINKE-TMS',
      price: 1,
      unit_id: unitId,
      category_id: categoryId,
      type: 1, // Serviço
      has_stock: 0,
      exemption_reason: '',
      taxes: taxId ? [{ tax_id: taxId, value: 23, order: 1, cumulative: 0 }] : []
    });

    if (!result?.product_id) {
      throw new Error(`Não foi possível criar produto genérico no Moloni: ${JSON.stringify(result)}`);
    }
    return result.product_id;
  }

  // --- Entidades Principais ---

  /**
   * Verifica se o cliente existe pelo NIF
   */
  /**
   * O NIF 999999990 (consumidor final) é partilhado por muitos clientes: só devolve um registo com
   * o mesmo nome, para nunca alterar a ficha Moloni de outro cliente.
   */
  async getCustomerByVat(vat: string, name?: string) {
    try {
      const customers = await this.request("customers/getByVat", { vat });
      if (Array.isArray(customers) && customers.length > 0) {
        if (vat === "999999990") {
          const key = (value: unknown) => String(value || "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, " ").trim().toUpperCase()
          return name ? customers.find((customer: { name?: string }) => key(customer.name) === key(name)) || null : null
        }
        return customers[0];
      }
      return null;
    } catch (e) {
      return null;
    }
  }

  /** Country IDs come from Moloni's own country catalogue; never guess a foreign ID. */
  async getCountryId(countryCode = "PT"): Promise<number> {
    const iso = countryCode.trim().toUpperCase() === "UK" ? "GB" : countryCode.trim().toUpperCase()
    if (iso === "PT") return 1 // Existing Portuguese integration ID.
    if (!/^[A-Z]{2}$/.test(iso)) throw new Error("País de faturação inválido.")
    const countries = await this.request("countries/getAll", {})
    const matched = Array.isArray(countries) ? countries.find((item: { iso_3166_1?: string }) => item.iso_3166_1?.toUpperCase() === iso) : undefined
    const id = Number(matched?.country_id)
    if (!Number.isSafeInteger(id) || id <= 0) throw new Error("País de faturação não encontrado no Moloni.")
    return id
  }

  /**
   * Cria um cliente no Moloni
   */
  async createCustomer(customerData: {
    vat: string;
    number?: string;
    name: string;
    address: string;
    zipCode: string;
    city: string;
    country_id?: number;
    countryCode?: string;
    email?: string;
    phone?: string;
  }) {
    const maturityDateId = await this.getMaturityDateId();
    const paymentMethodId = await this.getPaymentMethodId();

    const payload = {
      vat: customerData.vat || "999999990",
      number: customerData.number || `C${Date.now()}`,
      name: customerData.name || "Consumidor Final",
      language_id: 1,
      address: customerData.address || "Desconhecida",
      zip_code: customerData.zipCode || "1000-001",
      city: customerData.city || "Desconhecida",
      country_id: customerData.country_id || await this.getCountryId(customerData.countryCode || "PT"),
      email: customerData.email || "",
      phone: customerData.phone || "",
      maturity_date_id: maturityDateId,
      payment_method_id: paymentMethodId,
      salesman_id: 0,
      payment_day: 0,
      discount: 0,
      credit_limit: 0,
      delivery_method_id: 0,
    };
    
    const result = await this.request("customers/insert", payload);
    return result.customer_id;
  }

  /**
   * Atualiza um cliente no Moloni
   */
  async updateCustomer(customerId: number, customerData: {
    vat: string;
    number?: string;
    name: string;
    address: string;
    zipCode: string;
    city: string;
    country_id?: number;
    countryCode?: string;
    email?: string;
    phone?: string;
  }) {
    const maturityDateId = await this.getMaturityDateId();
    const paymentMethodId = await this.getPaymentMethodId();

    const payload = {
      customer_id: customerId,
      vat: customerData.vat || "999999990",
      number: customerData.number,
      name: customerData.name || "Consumidor Final",
      language_id: 1,
      address: customerData.address || "Desconhecida",
      zip_code: customerData.zipCode || "1000-001",
      city: customerData.city || "Desconhecida",
      country_id: customerData.country_id || await this.getCountryId(customerData.countryCode || "PT"),
      email: customerData.email || "",
      phone: customerData.phone || "",
      maturity_date_id: maturityDateId,
      payment_method_id: paymentMethodId,
      salesman_id: 0,
      payment_day: 0,
      discount: 0,
      credit_limit: 0,
      delivery_method_id: 0,
    };
    
    // Removido "number" se não fornecido para não forçar alteração
    if (!payload.number) {
      delete payload.number;
    }

    const result = await this.request("customers/update", payload);
    return result.customer_id;
  }

  /**
   * Cria uma Fatura (ou documento equivalente)
   * ID típicos do Moloni: 
   * 1 = Fatura
   * 2 = Fatura-Recibo
   * 3 = Fatura Simplificada
   */
  async createInvoice(data: {
    customerId: number;
    date: string;
    expirationDate: string;
    paymentDays?: number;
    documentSetId: number; // Série documental
    products: Array<{
      productId?: number;
      name: string;
      summary?: string;
      qty: number;
      price: number; // Price sem IVA
      exemptionReason?: string; // e.g. "M01" se isento
      taxes?: Array<{ tax_id: number; value: number }>;
    }>;
  }) {
    const formattedProducts = data.products.map((p) => ({
      product_id: p.productId || 0,
      name: p.name,
      summary: p.summary || "",
      qty: p.qty || 1,
      price: Number(p.price || 0),
      discount: 0,
      exemption_reason: p.exemptionReason || "",
      taxes: (p.taxes || []).map((t, tIdx) => ({
        tax_id: t.tax_id,
        value: Number(t.value !== undefined && t.value !== null ? t.value : 23),
        order: tIdx + 1,
        cumulative: 0,
      })),
    }));

    const payload: Record<string, unknown> = {
      date: data.date,
      expiration_date: data.expirationDate,
      ...(await this.maturityField(data.paymentDays)),
      document_set_id: data.documentSetId,
      customer_id: data.customerId,
      status: 1, // 1 = Fechado / Certificado AT
      products: formattedProducts,
    };

    // A failed response may follow a successful fiscal insert. Never insert again as a draft.
    return this.request("invoices/insert", payload);
  }

  /**
   * Cria uma Fatura-Recibo (FR, já paga). Moloni needs a payment equal to the exact document total,
   * so the FR is first saved as a draft (no fiscal number), its total is read back from Moloni, and
   * only then is it closed with that payment. Returns the document id and its number ("FR 2026/1").
   */
  async createInvoiceReceipt(data: {
    customerId: number;
    date: string;
    documentSetId: number;
    paymentMethodId?: number;
    products: Array<{
      productId?: number;
      name: string;
      summary?: string;
      qty: number;
      price: number;
      exemptionReason?: string;
      taxes?: Array<{ tax_id: number; value: number }>;
    }>;
  }): Promise<{ document_id: number; number: string }> {
    const payload: Record<string, unknown> = {
      date: data.date,
      expiration_date: data.date,
      document_set_id: data.documentSetId,
      customer_id: data.customerId,
      status: 0, // draft: closed below once the payment is known
      products: data.products.map((p) => ({
        product_id: p.productId || 0,
        name: p.name,
        summary: p.summary || "",
        qty: p.qty || 1,
        price: Number(p.price || 0),
        discount: 0,
        exemption_reason: p.exemptionReason || "",
        taxes: (p.taxes || []).map((t, tIdx) => ({
          tax_id: t.tax_id,
          value: Number(t.value !== undefined && t.value !== null ? t.value : 23),
          order: tIdx + 1,
          cumulative: 0,
        })),
      })),
    };
    const draft = await this.request("invoiceReceipts/insert", payload);
    const documentId = Number(draft?.document_id);
    if (!(documentId > 0)) throw new MoloniRejectedError(`O Moloni não criou a fatura-recibo: ${JSON.stringify(draft)}`);

    const doc = await this.request("documents/getOne", { document_id: documentId });
    const total = Math.round(Number(doc?.net_value) * 100) / 100;
    if (!(total > 0)) throw new MoloniRejectedError("Fatura-recibo sem valor a pagar. Ficou em rascunho no Moloni.");

    let paymentMethodId = data.paymentMethodId;
    if (!paymentMethodId) {
      const methods = await this.getPaymentMethods();
      paymentMethodId = (methods.find((m) => /transfer[eê]ncia/i.test(m.name)) || methods[0])?.payment_method_id;
    }
    if (!paymentMethodId) throw new MoloniRejectedError("Sem métodos de pagamento no Moloni. A fatura-recibo ficou em rascunho.");

    const closed = await this.request("invoiceReceipts/update", {
      ...payload,
      document_id: documentId,
      status: 1, // Fechado / Certificado AT
      payments: [{ payment_method_id: paymentMethodId, date: data.date, value: total }],
    });
    if (Number(closed?.valid) !== 1 && Number(closed?.document_id) !== documentId) {
      throw new MoloniRejectedError(`O Moloni não fechou a fatura-recibo (ficou em rascunho): ${JSON.stringify(closed)}`);
    }
    // The fiscal number only exists once closed.
    const final = await this.request("documents/getOne", { document_id: documentId }).catch(() => null);
    return { document_id: documentId, number: final?.number ? `FR ${final.year || data.date.slice(0, 4)}/${final.number}` : "" };
  }

  /**
   * Cria uma Guia de Transporte Oficial (Bills of Lading / GT)
   */
  async createBillOfLading(data: {
    customerId: number;
    date: string;
    documentSetId: number;
    notes?: string;
    deliveryDepartureAddress?: string;
    deliveryDepartureZip?: string;
    deliveryDepartureCity?: string;
    deliveryDestinationAddress?: string;
    deliveryDestinationZip?: string;
    deliveryDestinationCity?: string;
    products: Array<{
      productId?: number;
      name: string;
      summary?: string;
      qty: number;
      price?: number;
      exemptionReason?: string;
      taxes?: Array<{ tax_id: number; value: number }>;
    }>;
  }) {
    const formattedProducts = data.products.map((p) => ({
      product_id: p.productId || 0,
      name: p.name,
      summary: p.summary || "",
      qty: p.qty || 1,
      price: Number(p.price || 0),
      discount: 0,
      exemption_reason: p.exemptionReason || "M00",
      taxes: (p.taxes || []).map((t, tIdx) => ({
        tax_id: t.tax_id,
        value: Number(t.value !== undefined && t.value !== null ? t.value : 23),
        order: tIdx + 1,
        cumulative: 0,
      })),
    }));

    const payload: Record<string, unknown> = {
      date: data.date,
      document_set_id: Number(data.documentSetId) > 0 ? Number(data.documentSetId) : 1, // Fallback safe id if not provided
      customer_id: data.customerId,
      notes: data.notes || "",
      status: 1, // 1 = Fechado / Comunicado AT
      products: formattedProducts,
      delivery_datetime: data.date + "T" + new Date().toISOString().split("T")[1].split(".")[0], // e.g. "2024-01-01T12:00:00"
      delivery_method_id: 1, // 1 is usually "Viatura Propria" or "Outro", valid fallback
    };

    if (data.deliveryDepartureAddress) {
      payload.delivery_departure_address = data.deliveryDepartureAddress;
      payload.delivery_departure_city = data.deliveryDepartureCity || "Portugal";
      payload.delivery_departure_zip_code = data.deliveryDepartureZip || "1000-001";
      payload.delivery_departure_country = 1;
    }

    if (data.deliveryDestinationAddress) {
      payload.delivery_destination_address = data.deliveryDestinationAddress;
      payload.delivery_destination_city = data.deliveryDestinationCity || "Portugal";
      payload.delivery_destination_zip_code = data.deliveryDestinationZip || "1000-001";
      payload.delivery_destination_country = 1;
    }

    let result;
    try {
      result = await this.request("billsOfLading/insert", payload);
    } catch (err1) {
      console.warn("Could not insert status 1 bill of lading, falling back to status 0:", errorMessage(err1));
      payload.status = 0;
      try {
        result = await this.request("billsOfLading/insert", payload);
      } catch (err2) {
        console.warn("Could not insert billsOfLading, trying deliveryNotes:", errorMessage(err2));
        result = await this.request("deliveryNotes/insert", payload);
      }
    }

    return result;
  }


  /**
   * Cria uma Fatura Pró-Forma
   */
  async createProFormaInvoice(data: {
    customerId: number;
    date: string;
    expirationDate: string;
    paymentDays?: number;
    documentSetId: number;
    products: Array<{
      productId?: number;
      name: string;
      summary?: string;
      qty: number;
      price: number;
      exemptionReason?: string;
      taxes?: Array<{ tax_id: number; value: number }>;
    }>;
  }) {
    const formattedProducts = data.products.map((p) => ({
      product_id: p.productId || 0,
      name: p.name,
      summary: p.summary || "",
      qty: p.qty || 1,
      price: Number(p.price || 0),
      discount: 0,
      exemption_reason: p.exemptionReason || "",
      taxes: (p.taxes || []).map((t, tIdx) => ({
        tax_id: t.tax_id,
        value: Number(t.value !== undefined && t.value !== null ? t.value : 23),
        order: tIdx + 1,
        cumulative: 0,
      })),
    }));

    const payload: Record<string, unknown> = {
      date: data.date,
      expiration_date: data.expirationDate,
      ...(await this.maturityField(data.paymentDays)),
      document_set_id: data.documentSetId,
      customer_id: data.customerId,
      status: 1, // 1 = Fechado
      products: formattedProducts,
    };

    let result;
    try {
      result = await this.request("proFormaInvoices/insert", payload);
    } catch (err1) {
      if (errorMessage(err1)?.includes("Invalid endpoint")) {
         // Fallback to estimates (Orçamentos) if proFormaInvoices fails
         result = await this.request("estimates/insert", payload);
      } else {
         console.warn("Could not insert status 1 proforma:", errorMessage(err1));
         payload.status = 0;
         result = await this.request("proFormaInvoices/insert", payload);
      }
    }

    return result;
  }

  /**
   * Obtém os Métodos de Pagamento da empresa no Moloni
   */
  async getPaymentMethods(): Promise<Array<{ payment_method_id: number; name: string }>> {
    try {
      const result = await this.request("paymentMethods/getAll", {});
      if (Array.isArray(result)) {
        return result.map((m) => ({
          payment_method_id: Number(m.payment_method_id),
          name: String(m.name || "")
        }));
      }
      return [];
    } catch (e) {
      console.warn("Could not fetch payment methods from Moloni:", e);
      return [];
    }
  }

  /**
   * Cria um Recibo para Liquidar uma Fatura
   */
  async createReceipt(data: {
    customerId: number;
    documentSetId: number;
    date: string;
    invoiceId: number;
    value: number;
    paymentMethodId?: number;
    notes?: string;
  }) {
    const roundTo2 = (num: number) => Math.round((num + Number.EPSILON) * 100) / 100;
    const finalValue = roundTo2(Number(data.value));
    if (!Number.isFinite(finalValue) || finalValue <= 0) throw new Error("Valor do recibo inválido.");

    // Resolver paymentMethodId real do Moloni
    let paymentMethodId = data.paymentMethodId;
    if (!paymentMethodId || paymentMethodId < 100) {
      try {
        const methods = await this.getPaymentMethods();
        if (methods && methods.length > 0) {
          if (paymentMethodId === 1) {
            // Numerário
            const match = methods.find(m => /numer[aá]rio|dinheiro/i.test(m.name));
            paymentMethodId = match ? match.payment_method_id : methods[0].payment_method_id;
          } else if (paymentMethodId === 2) {
            // Multibanco
            const match = methods.find(m => /multibanco|mb/i.test(m.name));
            paymentMethodId = match ? match.payment_method_id : methods[0].payment_method_id;
          } else if (paymentMethodId === 4) {
            // Cheque
            const match = methods.find(m => /cheque/i.test(m.name));
            paymentMethodId = match ? match.payment_method_id : methods[0].payment_method_id;
          } else {
            // Default ou 3: Transferência Bancária
            const match = methods.find(m => /transfer[eê]ncia/i.test(m.name));
            paymentMethodId = match ? match.payment_method_id : (methods.find(m => !/cheque/i.test(m.name))?.payment_method_id || methods[0].payment_method_id);
          }
        } else {
          paymentMethodId = 3320318; // Fallback ID conhecido de Transferência Bancária
        }
      } catch {
        paymentMethodId = 3320318;
      }
    }

    const payload: Record<string, unknown> = {
      date: data.date,
      document_set_id: data.documentSetId,
      customer_id: data.customerId,
      status: 1, // 1 = Fechado
      value: finalValue,
      net_value: finalValue,
      payments: [
        {
          payment_method_id: paymentMethodId,
          date: data.date,
          value: finalValue,
        }
      ],
      associated_documents: [
        {
          associated_id: data.invoiceId,
          value: finalValue
        }
      ]
    };

    if (data.notes) {
      payload.notes = data.notes;
    }

    // A timeout may happen after fiscal creation. Never retry the insert as another document.
    return this.request("receipts/insert", payload);
  }

  /**
   * Obtém o número legível de um documento Moloni (ex: "FT 2025/1")
   */
  async getDocumentNumber(documentId: number): Promise<string | null> {
    try {
      const result = await this.request("documents/getOne", { document_id: documentId });
      return result?.number || null;
    } catch {
      return null;
    }
  }

  /** Total to pay as issued, VAT included (Moloni "net_value"); null when the document can't be read. */
  async getDocumentTotalWithVat(documentId: number): Promise<number | null> {
    try {
      const result = await this.request("documents/getOne", { document_id: documentId });
      const total = Number(result?.net_value);
      return Number.isFinite(total) && total >= 0 ? Math.round(total * 100) : null;
    } catch {
      return null;
    }
  }

  /**
   * Obtém o link PDF de um documento
   */
  async getDocumentPDFLink(documentId: number) {
    const result = await this.request("documents/getPDFLink", { document_id: documentId });
    if (!result?.url) return null;
    const url = result.url;
    if (url.includes("/downloads/?h=")) {
      return url.replace("/downloads/?h=", "/downloads/index.php?action=getDownload&h=") + `&d=${documentId}&e=&i=1`;
    }
    return url;
  }
}
