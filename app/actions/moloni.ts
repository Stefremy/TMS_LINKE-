"use server"
import { invoiceEmailHtml } from "@/lib/email/code-templates"
import type { ShipmentRecord } from "@/lib/services/shipments/types"
import type { BillingStatement, MoloniConnection } from "@/lib/billing/types"
import type { Cliente } from "@/app/ops/entidades/clientes/types"
import { errorMessage } from "@/lib/errors"


import { invoiceBillingAddress, getClientBillingAddress, usesPrincipalBillingAddress, invoiceRecipient, withInvoiceRecipient } from "@/lib/client-addresses"

import {loadInvoiceCredits, invoiceCreditSummary} from "@/lib/billing/credit-notes/balances"
import { createAdminClient } from "@/lib/supabase/server"
import { MoloniClient, MoloniRejectedError } from "@/lib/moloni/moloni-client"
import { getActiveMoloniConnection, getActiveMoloniEnvironment, getMoloniClientForDocument, getMoloniConnection, moloniClientFor, moloniDocumentStamp, parseMoloniEnvironment, pickMoloniCompany, saveMoloniConnection, type MoloniConnectionInfo } from "@/lib/moloni/connection"
import { revalidatePath } from "next/cache"
import { getClientesAction } from "@/app/actions/clientes"
import { getShipmentsAction } from "@/app/actions/shipments"
import { getAuthContext, requireEmployee, requireUser, getTenantId } from "@/lib/auth/context"
import { getBillingConfigAction } from "@/app/actions/billing-config"
import { paymentDueDays } from "@/lib/billing/payment-terms"
import { addCalendarDays, isDateKey, lisbonDate } from "@/lib/billing/recurring-periods"
import { validatePortugueseNif } from "@/lib/tax/vies"
import { moloniAppCredentials, moloniAppRedirectUri } from "@/lib/moloni/app-credentials"
import { buildShipmentInvoiceLines } from "@/lib/billing/shipment-invoice-lines"
import { hydrateShipmentCharges } from "@/lib/services/billing/shipment-charge-snapshots"
import { canInvoiceShipment } from "@/lib/billing/shipment-eligibility"
import { isPrepaidShipment } from "@/lib/billing/client-balance"
import { SHIPMENT_LIST_COLUMNS } from "@/lib/services/shipments/shipment-fetcher"

const isValidUuid = (val?: string) => Boolean(val && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val))

async function claimManualInvoiceShipments(clientId: string, shipmentIds: string[], expected?: { id: string; sell_price?: unknown }[]) {
  const ctx = await requireEmployee("Faturação & Contas Correntes")
  const guarded = expected && process.env.CARRIER_WEIGHT_REPRICING_ENABLED === 'true'
  const emissionId = crypto.randomUUID()
  const { error } = await createAdminClient().rpc(guarded ? 'claim_weight_safe_billing_shipments' : 'claim_billing_shipments', {
    p_tenant: ctx.tenant_id, p_client: clientId, p_emission: emissionId,
    ...(guarded ? { p_expected: expected.map(s => ({ id: s.id, price: Number(s.sell_price) })) } : { p_shipments: shipmentIds }),
  })
  if (error) throw new Error('Os preços ou o estado de faturação destes envios mudaram, ou existe uma emissão em curso/por confirmar. Atualize a página antes de emitir; não repita uma emissão por confirmar.')
  return emissionId
}

/**
 * Runs the fiscal insert; if Moloni definitively refused it (nothing created), frees the
 * shipments locked for this emission so they can be invoiced again. Uncertain failures
 * (timeouts, lost responses) keep the lock, because the invoice may exist in Moloni.
 */
async function releaseClaimOnRejection<T>(emissionId: string | null, insert: () => Promise<T>): Promise<T> {
  try {
    return await insert()
  } catch (err) {
    if (emissionId && err instanceof MoloniRejectedError) {
      const ctx = await requireEmployee("Faturação & Contas Correntes")
      const { error } = await createAdminClient().from("billing_emission_claims").delete()
        .eq("tenant_id", ctx.tenant_id).eq("emission_id", emissionId)
      if (error) console.error("Could not release billing claim after Moloni rejection:", error.message)
    }
    throw err
  }
}

/**
 * Criação da Fatura no Moloni e registo do Extrato Detalhado no TMS.
 */
/** Opções escolhidas por quem emite; o prazo por omissão vem da ficha do cliente. */
/** documentType "FR" = Fatura-Recibo: issued already paid (no separate recibo). */
export type InvoiceIssueOptions = { paymentDays?: number; issueDate?: string; documentType?: "FT" | "FR" }
/** Data de emissão escolhida (YYYY-MM-DD, até hoje); sem escolha, hoje. A ordem da série é validada pelo Moloni. */
function invoiceIssueDate(options: InvoiceIssueOptions) {
  const today = lisbonDate()
  if (!options.issueDate) return today
  if (!isDateKey(options.issueDate) || options.issueDate > today) throw new Error("Data de emissão inválida: indique uma data até hoje.")
  return options.issueDate
}
const DEFAULT_PAYMENT_DAYS = 30
function invoicePaymentDays(options: InvoiceIssueOptions, clientDays: unknown, configDays: unknown) {
  if (options.paymentDays !== undefined) return paymentDueDays(options.paymentDays, 0)
  return paymentDueDays(clientDays, configDays === undefined ? DEFAULT_PAYMENT_DAYS : configDays)
}

export async function internalEmitInvoice(client: Partial<Cliente> & Pick<Cliente, "id">, shipments: ShipmentRecord[], skipMoloni: boolean = false, groupShipments: boolean = true, isProForma: boolean = false, options: InvoiceIssueOptions = {}) {
  const ctx = await requireEmployee("Faturação & Contas Correntes")
  const supabase = createAdminClient()
  if (!client?.id || !shipments?.length) throw new Error("Cliente ou envios não encontrados.")
  const persistedClient = (await getClientesAction(client.id)).find((c) => c.id === client.id)
  if (!persistedClient) throw new Error("Cliente não encontrado nesta empresa.")
  // NIF e nome da fatura: os da ficha, ou o NIF de faturação definido (ex.: consumidor final).
  client = withInvoiceRecipient({ ...persistedClient, tenant_id: ctx.tenant_id })
  const billingAddress = invoiceBillingAddress(client)
  const selectedIds = [...new Set(shipments.map((s) => s.id))]
  const { data: authoritativeShipments, error: shipmentError } = await supabase.from('shipments').select(SHIPMENT_LIST_COLUMNS)
    .eq('tenant_id', ctx.tenant_id).eq('client_id', client.id).in('id', selectedIds)
  if (shipmentError || authoritativeShipments?.length !== selectedIds.length) throw new Error("Envios não encontrados neste cliente.")
  if (authoritativeShipments.some((s: { status?: string | null }) => !canInvoiceShipment(s))) {
    throw new Error("A seleção inclui envios cancelados, anulados ou em rascunho. Estes envios não podem ser faturados. Atualize a página e selecione apenas envios válidos.")
  }
  if (authoritativeShipments.some((s: { created_at?: string | null }) => isPrepaidShipment(client, s))) {
    throw new Error("Os envios de clientes em pré-pagamento são pagos pela wallet e não são faturados. Remova-os da seleção.")
  }
  shipments = await hydrateShipmentCharges(supabase, ctx.tenant_id, client.id, authoritativeShipments)

  

    if (!shipments || shipments.length === 0) {
      throw new Error("Envios não encontrados.")
    }

    // Calcular Totais
    const totalValue = shipments.reduce((acc: number, s) => acc + Number(s.sell_price || 0), 0)

    let moloniDocumentId = null
    let moloniDocumentUrl = null
    let moloniDocumentNumber: string | null = null
    let invoiceDate: string | null = null
    let invoiceDueDate: string | null = null
    
    // Verificar credenciais Moloni (no ambiente ou em audit_log)
    // Novos documentos usam sempre a ligação do ambiente ativo (Teste ou Produção).
    const moloniConfig: MoloniConnectionInfo | null = await getActiveMoloniConnection(supabase, ctx.tenant_id)

    let moloniEmissionError: string | null = null

    if (moloniConfig && !skipMoloni) {
      try {
        const moloni = moloniClientFor(moloniConfig, ctx.tenant_id)
        
        // A. Verificar/Criar Cliente no Moloni
        let moloniCustomerId = null
        if (client.nif) {
          const moloniCust = await moloni.getCustomerByVat(client.nif, client.legal_name || client.short_name)
          if (moloniCust) {
            moloniCustomerId = moloniCust.customer_id
            
            // Sync TMS client data to Moloni to ensure address and postal code are correct
            await moloni.updateCustomer(moloniCustomerId, {
              vat: client.nif || "999999990",
              number: moloniCust.number,
              name: client.legal_name || client.short_name || "Cliente Desconhecido",
              address: billingAddress.address || "Desconhecida",
              zipCode: billingAddress.postal_code || "0000-000",
              city: billingAddress.city || "Desconhecida",
              countryCode: billingAddress.country_code,
              email: client.email,
              phone: client.phone
            })
          }
        }
        
        if (!moloniCustomerId) {
          moloniCustomerId = await moloni.createCustomer({
            vat: client.nif || "999999990",
            number: `C${Date.now()}`,
            name: client.legal_name || client.short_name || "Cliente Desconhecido",
            address: billingAddress.address || "Desconhecida",
            zipCode: billingAddress.postal_code || "0000-000",
            city: billingAddress.city || "Desconhecida",
            countryCode: billingAddress.country_code,
            email: client.email,
            phone: client.phone
          })
        }

        // B. Obter dados base do Moloni (Série, Taxa, Artigo Genérico do TMS)
        const billingConfig = await getBillingConfigAction()
        const taxId = await moloni.getTaxId(billingConfig.defaultVatRate || 23)
        const documentSetId = await moloni.resolveDocumentSet(billingConfig.defaultDocumentSetId)
        const productId = await moloni.getGenericProductId(
          taxId,
          billingConfig.articleReference,
          billingConfig.articleDesignation,
          billingConfig.articleSummary
        )

        // Separate recorded charges without changing the verified shipment totals.
        const products = buildShipmentInvoiceLines(shipments, {
          ...billingConfig, productId, taxId, vatRate: billingConfig.defaultVatRate || 23,
          grouped: typeof groupShipments === "boolean" ? groupShipments : billingConfig.defaultGrouping === "grouped",
        })

        const validProducts = products.filter((p) => p.price > 0)
        
        if (validProducts.length === 0) {
           throw new Error("Todos os envios selecionados têm valor nulo (0€).")
        }

        const dateNow = invoiceIssueDate(options)
        const paymentDays = invoicePaymentDays(options, client.payment_due_days, billingConfig.defaultPaymentDays)
        const expirationDate = addCalendarDays(dateNow, paymentDays)
        invoiceDate = dateNow
        invoiceDueDate = options.documentType === "FR" ? dateNow : expirationDate

        const emissionId = isProForma ? null : await claimManualInvoiceShipments(client.id, shipments.map((s) => s.id), shipments)

        // D. Emitir Fatura ou Fatura Pró-Forma
        let invoiceRes;
        if (isProForma) {
          invoiceRes = await moloni.createProFormaInvoice({
            customerId: moloniCustomerId,
            date: dateNow,
            expirationDate: expirationDate,
            paymentDays,
            documentSetId: documentSetId,
            products: validProducts
          })
        } else {
          invoiceRes = await releaseClaimOnRejection(emissionId, () => options.documentType === "FR"
            ? moloni.createInvoiceReceipt({ customerId: moloniCustomerId, date: dateNow, documentSetId, products: validProducts })
            : moloni.createInvoice({
            customerId: moloniCustomerId,
            date: dateNow,
            expirationDate: expirationDate,
            paymentDays,
            documentSetId: documentSetId,
            products: validProducts
          }))
        }
        
        moloniDocumentId = invoiceRes.document_id
        if (!moloniDocumentId) throw new Error("O Moloni não confirmou o número do documento.")
        try {
          moloniDocumentUrl = await moloni.getDocumentPDFLink(moloniDocumentId)
          if (!moloniDocumentUrl) moloniEmissionError = "O PDF ainda não está disponível no Moloni."
        } catch {
          moloniEmissionError = "Não foi possível obter o PDF da fatura no Moloni."
        }
        // Fetch human-readable FT number (e.g. "FT 2025/123")
        if (moloniDocumentId) {
          try { moloniDocumentNumber = invoiceRes.number || await moloni.getDocumentNumber(moloniDocumentId) } catch {}
        }
      } catch (moloniErr) {
        moloniEmissionError = errorMessage(moloniErr) || "Erro desconhecido ao comunicar com Moloni"
        console.warn("Moloni Invoice Emission Warning (continuing with TMS statement):", moloniEmissionError)
      }
    } else {
      moloniEmissionError = "Conta Moloni ainda não está ligada."
    }

    // An official invoice request must not silently become an internal statement.
    if (!skipMoloni && !moloniDocumentId) {
      return { success: false as const, error: moloniEmissionError || "O Moloni não confirmou a emissão da fatura." }
    }
    
    // 3. Criar Registo de Extrato no audit_log (sem necessidade de tabela separada)
    const statementNumber = `EXT-${new Date().getFullYear()}/${String(new Date().getMonth()+1).padStart(2,'0')}-${Math.floor(Math.random() * 9000 + 1000)}`
    const statementId = crypto.randomUUID()
    const tenantId = isValidUuid((client).tenant_id) ? (client).tenant_id : "11111111-1111-1111-1111-111111111111"
    const shipmentIds = shipments.map((s) => s.id)

    const { error: statementErr } = await supabase.from('audit_log').insert({
      tenant_id: tenantId,
      action: "billing_statement",
      details: {
        id: statementId,
        client_id: client.id,
        client_name: client.short_name || client.legal_name,
        statement_number: statementNumber,
        moloni_document_id: moloniDocumentId,
        moloni_document_number: moloniDocumentNumber,
        moloni_document_pdf: moloniDocumentUrl,
        ...(moloniDocumentId && moloniConfig ? moloniDocumentStamp(moloniConfig) : {}),
        moloni_error: moloniEmissionError,
        invoice_date: moloniDocumentId ? invoiceDate : undefined,
        due_date: moloniDocumentId ? invoiceDueDate : undefined,
        // Fatura-Recibo: paid on issue; the FR itself is the receipt.
        ...(options.documentType === "FR" && moloniDocumentId ? { document_type: "FR", status: "paid", moloni_receipt_id: moloniDocumentId,
          moloni_receipt_pdf: moloniDocumentUrl, paid_at: invoiceDate } : {}),
        is_pro_forma: isProForma,
        total_value: totalValue,
        shipments_count: shipments.length,
        shipment_ids: shipmentIds,
        shipments: shipments.map((s) => ({
          id: s.id,
          tracking_number: s.tracking_number,
          reference: s.reference,
          service_type: s.service_type,
          sell_price: Number(s.sell_price || 0),
          base_price: s.base_price != null ? Number(s.base_price) : undefined,
          fuel_tax_amount: s.fuel_tax_amount != null ? Number(s.fuel_tax_amount) : undefined,
          fuel_rate_pct: s.fuel_rate_pct != null ? Number(s.fuel_rate_pct) : undefined,
          special_fees_amount: s.special_fees_amount != null ? Number(s.special_fees_amount) : undefined,
          special_fees_description: s.special_fees_description || undefined,
          weight_kg: s.weight_kg != null ? Number(s.weight_kg) : undefined,
          created_at: s.created_at,
          recipient_name: s.recipient_name,
          recipient_city: s.recipient_city
        })),
        created_at: new Date().toISOString(),
      }
    })

    if (statementErr) {
      console.error("Erro ao registar extrato no audit_log:", statementErr)
      if (moloniDocumentId) {
        throw new Error(`A fatura Moloni ${moloniDocumentId} foi emitida, mas não foi possível guardar o registo no TMS. Não repita a emissão; confirme o documento no Moloni.`)
      }
      throw new Error("Não foi possível guardar o extrato no TMS.")
    }

    // 4. Marcar Envios como faturados (guardar referência ao extrato) - Apenas se não for Pró-Forma
    if (!isProForma) {
      try {
        await supabase.from('billing_statements').upsert({
          id: statementId,
          tenant_id: tenantId,
          client_id: client.id,
          statement_number: statementNumber,
          moloni_document_id: moloniDocumentId ? String(moloniDocumentId) : null,
          moloni_document_pdf: moloniDocumentUrl || null,
          total_value: totalValue,
          shipments_count: shipments.length,
          created_at: new Date().toISOString()
        }, { onConflict: 'id' })

        await supabase
          .from('shipments')
          .update({ billing_statement_id: statementId })
          .in('id', shipmentIds)
      } catch (e) {
        console.warn("billing_statement_id update error:", e)
      }
    }

    revalidatePath("/ops/faturacao/contas-corrente")
    revalidatePath("/app/[storeSlug]/faturas", "page")
    revalidatePath("/app", "layout")
    
    const localMoloniPdfUrl = `/api/statements/${encodeURIComponent(statementNumber)}/moloni-pdf`
    
    return { 
      success: true as const,
      statementNumber, 
      moloniDocumentId,
      moloniDocumentNumber,
      url: `/api/statements/${encodeURIComponent(statementNumber)}/pdf`,
      moloniDocumentPdf: moloniDocumentUrl ? localMoloniPdfUrl : null,
      rawMoloniUrl: moloniDocumentUrl,
      moloniError: moloniEmissionError
    }


}

/**
 * Consulta histórico de extratos emitidos guardados em audit_log
 */
export async function getBillingStatementsAction(clientId?: string) {
  const ctx = await requireUser()
  const supabase = createAdminClient()
  
  let targetClientId = clientId
  if (ctx.role === 'client') {
    targetClientId = ctx.client_id || undefined
  }
  try {
    let query = supabase
      .from('audit_log')
      .select('id, details, created_at')
      .eq('tenant_id', ctx.tenant_id)
      .eq('action', 'billing_statement')
    if (targetClientId) query = query.eq('details->>client_id', targetClientId)
    const { data, error } = await query.order('created_at', { ascending: false })

    if (error || !data) return []

    let statements = data.map((d) => ({
      id: d.details?.id,
      ...d.details,
      audit_id: d.id,
      created_at: d.details?.created_at || d.created_at
    }))

    if (targetClientId) {
      statements = statements.filter((s) => s.client_id === targetClientId)
    }

    const notes = await loadInvoiceCredits(supabase, ctx.tenant_id, targetClientId)
    return statements.map((stmt: BillingStatement) => ({...stmt,...invoiceCreditSummary(stmt, 'billing_statement', notes)}))
  } catch (err) {
    console.error("getBillingStatementsAction error:", err)
    return []
  }
}

/**
 * Obtém o estado das ligações Moloni (Teste e Produção) e o ambiente ativo.
 */
export async function getMoloniConfigAction() {
  const ctx = await requireEmployee("Faturação & Contas Correntes")
  // Each environment may use its own Moloni application (client ID + registered callback).
  const apps = {
    test: { clientId: moloniAppCredentials("test").clientId, redirectUri: moloniAppRedirectUri("test") },
    live: { clientId: moloniAppCredentials("live").clientId, redirectUri: moloniAppRedirectUri("live") },
  }
  const supabase = createAdminClient()
  try {
    const [environment, test, live] = await Promise.all([
      getActiveMoloniEnvironment(supabase, ctx.tenant_id),
      getMoloniConnection(supabase, ctx.tenant_id, "test"),
      getMoloniConnection(supabase, ctx.tenant_id, "live"),
    ])
    const summary = (c: MoloniConnectionInfo | null) => c
      ? { isConnected: true, companyId: c.companyId, companyName: c.companyName, connectedAt: c.connectedAt, fromEnvironmentVariables: Boolean(c.fromEnvironmentVariables) }
      : { isConnected: false }
    const active = environment === "live" ? live : test
    return {
      environment,
      isConnected: Boolean(active),
      companyId: active?.companyId,
      companyName: active?.companyName,
      connections: { test: summary(test), live: summary(live) },
      apps,
      redirectUri: apps[environment].redirectUri,
      clientId: apps[environment].clientId,
    }
  } catch {
    return { environment: "test" as const, isConnected: false, apps, redirectUri: apps.test.redirectUri, clientId: apps.test.clientId }
  }
}

/**
 * Conecta ao Moloni através de Utilizador e Password (grant_type=password),
 * para o ambiente indicado no formulário (Teste por omissão).
 */
export async function connectMoloniWithPasswordAction(formData: FormData) {
  const ctx = await requireEmployee("Faturação & Contas Correntes")
  try {
    const username = (formData.get("username") as string || "").trim()
    const password = (formData.get("password") as string || "").trim()
    const environment = parseMoloniEnvironment(formData.get("environment")) || "test"

    if (!username || !password) {
      return { success: false, error: "Introduza o utilizador/email e password da sua conta Moloni." }
    }

    const { refreshToken, companies } = await MoloniClient.loginWithPassword(username, password, environment)

    if (!companies || companies.length === 0) {
      return { success: false, error: "Nenhuma empresa associada encontrada nesta conta Moloni." }
    }

    const supabase = createAdminClient()
    const selectedCompany = await pickMoloniCompany(supabase, ctx.tenant_id, companies, environment)
    if (!selectedCompany) {
      return { success: false, error: "Esta conta Moloni não tem uma empresa oficial diferente da de Teste." }
    }
    const companyId = await saveMoloniConnection(supabase, ctx.tenant_id, environment, selectedCompany, refreshToken)

    revalidatePath("/ops/configuracao/faturacao")
    revalidatePath("/ops/faturacao/contas-corrente")

    return {
      success: true,
      environment,
      companyName: selectedCompany.name,
      companyId,
    }
  } catch (err) {
    console.error("connectMoloniWithPasswordAction error:", err)
    return { success: false, error: errorMessage(err) || "Erro ao ligar ao Moloni." }
  }
}

/**
 * Muda o ambiente Moloni ativo. Só administradores; Produção exige confirmação escrita.
 */
export async function switchMoloniEnvironmentAction(target: "test" | "live", confirmation?: string) {
  const ctx = await requireEmployee("Faturação & Contas Correntes")
  if (ctx.role !== "admin") return { success: false, error: "Só um administrador pode mudar o ambiente Moloni." }
  const environment = parseMoloniEnvironment(target)
  if (!environment) return { success: false, error: "Ambiente inválido." }
  if (environment === "live" && (confirmation || "").trim().toUpperCase() !== "PRODUCAO") {
    return { success: false, error: "Escreva PRODUCAO para confirmar a mudança." }
  }
  try {
    const supabase = createAdminClient()
    const current = await getActiveMoloniEnvironment(supabase, ctx.tenant_id)
    if (current === environment) return { success: true, environment }
    const connection = await getMoloniConnection(supabase, ctx.tenant_id, environment)
    if (!connection) {
      return { success: false, error: `Ligue primeiro a conta Moloni de ${environment === "live" ? "Produção" : "Teste"}.` }
    }
    const { error } = await supabase.from("audit_log").insert({
      tenant_id: ctx.tenant_id, user_id: ctx.user?.id, action: "moloni_environment_switch",
      details: { environment, previous: current, company_id: connection.companyId, company_name: connection.companyName,
        changed_by: ctx.user?.email || ctx.user?.id, changed_at: new Date().toISOString() },
    })
    if (error) throw new Error("Não foi possível guardar a mudança de ambiente.")
    revalidatePath("/ops", "layout")
    return { success: true, environment }
  } catch (err) {
    return { success: false, error: errorMessage(err) || "Erro ao mudar o ambiente Moloni." }
  }
}

/**
 * Emite a fatura oficial no Moloni para um extrato previamente criado
 */
export async function emitMoloniInvoiceForStatementAction(statementIdOrNumber: string, groupShipments: boolean = true, isProForma: boolean = false, options: InvoiceIssueOptions = {}) {
  const ctx = await requireEmployee("Faturação & Contas Correntes")
  try {
    const supabase = createAdminClient()
    
    // 1. Obter Extrato do audit_log
    const { data: logs, error } = await supabase
      .from('audit_log')
      .select('*')
      .eq('tenant_id', ctx.tenant_id)
      .eq('action', 'billing_statement')
      .order('created_at', { ascending: false })

    if (error || !logs) throw new Error("Extrato não encontrado.")

    const match = logs.find((l) => 
      l.id === statementIdOrNumber || 
      l.details?.id === statementIdOrNumber ||
      l.details?.statement_number === statementIdOrNumber
    )

    if (!match || !match.details) {
      throw new Error("Extrato não encontrado.")
    }

    const stmt = match.details

    // Se já tiver fatura emitida no Moloni (e NÃO for pró-forma), devolver o link existente
    if ((stmt.moloni_document_id || stmt.moloni_document_pdf) && !stmt.is_pro_forma) {
      return {
        success: true,
        moloniDocumentId: stmt.moloni_document_id,
        moloniDocumentPdf: stmt.moloni_document_pdf,
        alreadyEmitted: true
      }
    }

    stmt.shipments = await hydrateShipmentCharges(supabase, ctx.tenant_id, stmt.client_id, stmt.shipments || [])

    // 2. Verificar se o Moloni está configurado
    // Novos documentos usam sempre a ligação do ambiente ativo (Teste ou Produção).
    const moloniConfig: MoloniConnectionInfo | null = await getActiveMoloniConnection(supabase, ctx.tenant_id)

    if (!moloniConfig) {
      throw new Error("Moloni ainda não está conectado. Clique em 'Ligar Moloni' no topo da página para autenticar.")
    }

    const moloni = moloniClientFor(moloniConfig, ctx.tenant_id)

    // 3. Obter dados do cliente
    const allClients = await getClientesAction()
    const storedClient = allClients.find((c) => c.id === stmt.client_id)
    const client: Partial<Cliente> = storedClient ? withInvoiceRecipient(storedClient) : {
      legal_name: stmt.client_name,
      short_name: stmt.client_name,
      nif: "999999990",
      email: "",
      phone: ""
    }

    const billingAddress = invoiceBillingAddress(client)

    // 4. Verificar ou Criar cliente no Moloni
    let moloniCustomerId = null
    if (client.nif) {
      const moloniCust = await moloni.getCustomerByVat(client.nif, client.legal_name || client.short_name || stmt.client_name)
      if (moloniCust) {
        moloniCustomerId = moloniCust.customer_id

        // Sync TMS client data to Moloni
        await moloni.updateCustomer(moloniCustomerId, {
          vat: client.nif,
          number: moloniCust.number,
          name: client.legal_name || client.short_name || stmt.client_name || "Cliente TMS",
          address: billingAddress.address || "Desconhecida",
          zipCode: billingAddress.postal_code || "0000-000",
          city: billingAddress.city || "Desconhecida",
          countryCode: billingAddress.country_code,
          email: client.email || (client).billing_email || "",
          phone: client.phone || ""
        })
      }
    }

    if (!moloniCustomerId) {
      moloniCustomerId = await moloni.createCustomer({
        vat: client.nif || "999999990",
        number: `C${Date.now()}`,
        name: client.legal_name || client.short_name || stmt.client_name || "Cliente TMS",
        address: billingAddress.address || "Desconhecida",
        zipCode: billingAddress.postal_code || "0000-000",
        city: billingAddress.city || "Desconhecida",
        countryCode: billingAddress.country_code,
        email: client.email || (client).billing_email || "",
        phone: client.phone || ""
      })
    }

    // 5. Obter artigos, taxas e série (respeitando configurações de faturação do TMS)
    const billingConfig = await getBillingConfigAction()
    const taxId = await moloni.getTaxId(billingConfig.defaultVatRate || 23)
    const documentSetId = await moloni.resolveDocumentSet(billingConfig.defaultDocumentSetId)
    const productId = await moloni.getGenericProductId(
      taxId,
      billingConfig.articleReference,
      billingConfig.articleDesignation,
      billingConfig.articleSummary
    )

    // Same separation for a previously saved, not-yet-issued statement.
    const shipments = stmt.shipments || []
    const products = buildShipmentInvoiceLines(shipments, {
      ...billingConfig, productId, taxId, vatRate: billingConfig.defaultVatRate || 23,
      grouped: typeof groupShipments === "boolean" ? groupShipments : billingConfig.defaultGrouping === "grouped",
    })
    if (shipments.length && Math.round(Number(stmt.total_value) * 100) !== products.reduce((n, p) => n + Math.round(p.price * 100), 0)) {
      throw new Error("A discriminação não corresponde ao total do extrato. Confirme os valores antes de faturar.")
    }

    const validProducts = products.filter((p) => p.price > 0)
    if (validProducts.length === 0) {
      validProducts.push({
        productId: productId,
        name: `Extrato TMS ${stmt.statement_number} (${stmt.shipments_count || 1} envios)`,
        summary: `Faturação de conta corrente`,
        qty: 1,
        price: Number(stmt.total_value || 1),
        taxes: [{ tax_id: taxId, value: 23 }]
      })
    }

    const dateNow = invoiceIssueDate(options)
    const paymentDays = invoicePaymentDays(options, client.payment_due_days, billingConfig.defaultPaymentDays)
    const expirationDate = addCalendarDays(dateNow, paymentDays)

    const isFR = !isProForma && options.documentType === "FR"
    const emissionId = isProForma ? null : await claimManualInvoiceShipments(stmt.client_id, stmt.shipment_ids || stmt.shipments?.map((s: ShipmentRecord) => s.id) || [])

    // 7. Criar fatura/pro-forma no Moloni
    let invoiceRes
    if (isProForma) {
      invoiceRes = await moloni.createProFormaInvoice({
        customerId: moloniCustomerId,
        date: dateNow,
        expirationDate: expirationDate,
        paymentDays,
        documentSetId: documentSetId,
        products: validProducts
      })
    } else {
      invoiceRes = await releaseClaimOnRejection(emissionId, () => options.documentType === "FR"
        ? moloni.createInvoiceReceipt({ customerId: moloniCustomerId, date: dateNow, documentSetId, products: validProducts })
        : moloni.createInvoice({
        customerId: moloniCustomerId,
        date: dateNow,
        expirationDate: expirationDate,
        paymentDays,
        documentSetId: documentSetId,
        products: validProducts
      }))
    }

    const moloniDocId = invoiceRes.document_id

    if (!moloniDocId) {
      throw new Error(`Falha ao emitir. Resposta do Moloni: ${JSON.stringify(invoiceRes)}`)
    }

    let moloniDocPdf = null
    try {
      moloniDocPdf = await moloni.getDocumentPDFLink(moloniDocId)
    } catch (e) {
      if (errorMessage(e)?.includes('{"valid":0}')) {
        throw new Error(`Documento emitido (ID: ${moloniDocId}), mas o Moloni recusou gerar o PDF. Verifique se a Pró-Forma ficou em Rascunho.`)
      }
      throw e
    }

    // Fetch human-readable FT number (e.g. "FT 2025/123")
    let moloniDocNumber: string | null = null
    try { moloniDocNumber = invoiceRes.number || await moloni.getDocumentNumber(moloniDocId) } catch {}

    // 8. Atualizar no audit_log
    const updatedDetails = {
      ...stmt,
      moloni_document_id: moloniDocId,
      moloni_document_number: moloniDocNumber || stmt.moloni_document_number || null,
      moloni_document_pdf: moloniDocPdf,
      // Only a Fatura-Recibo is its own receipt; a normal FT stays pending until Emitir Recibo.
      ...(isFR ? { document_type: "FR", status: "paid", moloni_receipt_id: moloniDocId, moloni_receipt_pdf: moloniDocPdf, paid_at: dateNow } : {}),
      is_pro_forma: isProForma,
      moloni_proforma_pdf: stmt.is_pro_forma && !isProForma ? stmt.moloni_document_pdf : (isProForma ? moloniDocPdf : stmt.moloni_proforma_pdf),
      invoice_date: dateNow,
      due_date: isFR ? dateNow : expirationDate,
      moloni_invoiced_at: new Date().toISOString(),
      ...moloniDocumentStamp(moloniConfig),
    }


    await supabase
      .from('audit_log')
      .update({ details: updatedDetails })
      .eq('id', match.id)

    // Se passou de Pró-Forma para Fatura definitiva, marcamos também na tabela de shipments
    if (stmt.is_pro_forma && stmt.shipment_ids && Array.isArray(stmt.shipment_ids) && stmt.shipment_ids.length > 0) {
      try {
        const stmtId = stmt.id || match.id
        await supabase.from('billing_statements').upsert({
          id: stmtId,
          tenant_id: match.tenant_id || "11111111-1111-1111-1111-111111111111",
          client_id: stmt.client_id,
          statement_number: stmt.statement_number || `EXT-${stmtId.slice(0, 8)}`,
          moloni_document_id: moloniDocId ? String(moloniDocId) : null,
          moloni_document_pdf: moloniDocPdf || null,
          total_value: Number(stmt.total_value || 0),
          shipments_count: Number(stmt.shipments_count || stmt.shipment_ids.length),
          created_at: stmt.created_at || new Date().toISOString()
        }, { onConflict: 'id' })

        await supabase
          .from('shipments')
          .update({ billing_statement_id: stmtId })
          .in('id', stmt.shipment_ids)
      } catch (e) {
        console.warn("Could not update shipments billing_statement_id", e)
      }
    }

    revalidatePath("/ops/faturacao/contas-corrente")
    revalidatePath("/app/[storeSlug]/faturas", "page")

    return {
      success: true,
      moloniDocumentId: moloniDocId,
      moloniDocumentPdf: `/api/statements/${encodeURIComponent(stmt.statement_number || stmt.id)}/moloni-pdf`
    }
  } catch (err) {
    console.error("emitMoloniInvoiceForStatementAction error:", err)
    return { success: false, error: errorMessage(err) || "Erro ao emitir fatura no Moloni" }
  }
}

export interface CustomInvoiceItemInput {
  title: string
  description?: string
  qty: number
  unitPrice: number
  taxRate: number // 23, 13, 6, 0
  discountPct?: number
}

export interface CustomInvoicePayload {
  clientId?: string
  clientName: string
  clientVat?: string
  clientAddress?: string
  clientZip?: string
  clientCity?: string
  clientCountryCode?: string
  clientEmail?: string
  clientPhone?: string
  invoiceDate: string
  dueDate: string
  paymentTerms?: string
  paymentMethod?: string
  notes?: string
  items: CustomInvoiceItemInput[]
}

/**
 * Cria uma fatura personalizada no Moloni (para serviços extras como website, lojas online, consultoria, etc.)
 * e guarda o registo no TMS audit_log.
 */
export async function emitCustomInvoiceAction(payload: CustomInvoicePayload) {
  const ctx = await requireEmployee("Faturação & Contas Correntes")
  try {
    const supabase = createAdminClient()

    if (payload.clientId) {
      const persisted = (await getClientesAction(payload.clientId)).find(client => client.id === payload.clientId)
      if (!persisted) throw new Error("Cliente não encontrado nesta empresa.")
      const fiscal = getClientBillingAddress(persisted)
      payload = { ...payload, clientAddress: payload.clientAddress ?? fiscal.address,
        clientZip: payload.clientZip ?? fiscal.postal_code, clientCity: payload.clientCity ?? fiscal.city,
        clientCountryCode: payload.clientCountryCode ?? fiscal.country_code }
      if (!usesPrincipalBillingAddress(persisted)) invoiceBillingAddress({ billing_same_as_pickup: false,
        billing_address: payload.clientAddress, billing_postal_code: payload.clientZip,
        billing_city: payload.clientCity, billing_country_code: payload.clientCountryCode })
    }

    if (!payload.clientName || payload.clientName.trim().length === 0) {
      throw new Error("O nome do cliente é obrigatório.")
    }

    if (!payload.items || payload.items.length === 0) {
      throw new Error("Adicione pelo menos um serviço ou produto à fatura.")
    }

    // NIF: um NIF português errado é recusado antes de qualquer contacto com o Moloni.
    // Sem NIF a fatura sai a Consumidor Final (999999990).
    const vat = (payload.clientVat || "").replace(/[\s.-]+/g, "").toUpperCase()
    const country = (payload.clientCountryCode || "PT").toUpperCase()
    const ptVat = vat.replace(/^PT/, "")
    if (vat && country === "PT" && ptVat !== "999999990" && !validatePortugueseNif(ptVat)) {
      throw new Error(`O NIF ${payload.clientVat} não é um NIF português válido. Corrija-o ou deixe vazio para Consumidor Final.`)
    }
    payload = { ...payload, clientVat: country === "PT" ? ptVat : vat }

    // Vencimento: a data escolhida é enviada ao Moloni com a condição "X Dias" correspondente,
    // para que a data e o prazo impressos na fatura coincidam.
    const invoiceDate = payload.invoiceDate || lisbonDate()
    if (!isDateKey(invoiceDate)) throw new Error("Data da fatura inválida.")
    const dueDate = payload.dueDate || addCalendarDays(invoiceDate,
      paymentDueDays(undefined, (await getBillingConfigAction()).defaultPaymentDays ?? 30))
    if (!isDateKey(dueDate)) throw new Error("Data de vencimento inválida.")
    const paymentDays = Math.round((Date.parse(`${dueDate}T12:00:00Z`) - Date.parse(`${invoiceDate}T12:00:00Z`)) / 86400000)
    if (paymentDays < 0) throw new Error("A data de vencimento não pode ser anterior à data da fatura.")
    paymentDueDays(paymentDays, 0)
    payload = { ...payload, invoiceDate, dueDate }

    const validItems = payload.items.filter(it => Number(it.unitPrice || 0) > 0 && Number(it.qty || 0) > 0)
    if (validItems.length === 0) {
      throw new Error("Pelo menos um serviço deve ter preço superior a 0,00€.")
    }

    // Cálculos financeiros
    let subtotal = 0
    let totalDiscount = 0
    const taxBreakdown: Record<number, { base: number; tax: number }> = {}

    const calculatedItems = validItems.map(it => {
      const qty = Number(it.qty || 1)
      const unitPrice = Number(it.unitPrice || 0)
      const discountPct = Number(it.discountPct || 0)
      const gross = qty * unitPrice
      const discVal = gross * (discountPct / 100)
      const net = gross - discVal
      const taxRate = Number(it.taxRate !== undefined ? it.taxRate : 23)
      const taxVal = net * (taxRate / 100)

      subtotal += gross
      totalDiscount += discVal

      if (!taxBreakdown[taxRate]) {
        taxBreakdown[taxRate] = { base: 0, tax: 0 }
      }
      taxBreakdown[taxRate].base += net
      taxBreakdown[taxRate].tax += taxVal

      return {
        ...it,
        qty,
        unitPrice,
        discountPct,
        net,
        taxRate,
        taxVal,
        total: net + taxVal
      }
    })

    const totalNet = subtotal - totalDiscount
    let totalTax = 0
    Object.values(taxBreakdown).forEach(t => {
      totalTax += t.tax
    })
    const grandTotal = totalNet + totalTax

    // Gerar número de fatura interno
    const invoiceNumber = `FAT-P-${new Date().getFullYear()}/${String(new Date().getMonth()+1).padStart(2,'0')}-${Math.floor(1000 + Math.random() * 9000)}`
    const invoiceId = crypto.randomUUID()

    let moloniDocumentId: number | null = null
    let moloniDocumentPdf: string | null = null
    let moloniEmissionError: string | null = null

    // Só existe fatura quando o Moloni a certifica: sem ligação ou com recusa nada é guardado,
    // para não haver documentos internos que pareçam faturas.
    // Novos documentos usam sempre a ligação do ambiente ativo (Teste ou Produção).
    const moloniClientConfig: MoloniConnectionInfo | null = await getActiveMoloniConnection(supabase, ctx.tenant_id)
    if (!moloniClientConfig) throw new Error("Ligue a conta Moloni antes de emitir faturas.")

    let invoiceSubmitted = false
    {
      try {
        const moloni = moloniClientFor(moloniClientConfig, ctx.tenant_id)

        // 1. Obter ou Criar Cliente no Moloni
        let moloniCustomerId: number | null = null
        const vatToSearch = (payload.clientVat || "").trim()

        if (vatToSearch && vatToSearch !== "999999990") {
          const existingCust = await moloni.getCustomerByVat(vatToSearch)
          if (existingCust?.customer_id) {
            moloniCustomerId = existingCust.customer_id
            await moloni.updateCustomer(existingCust.customer_id, {
              vat: vatToSearch, number: existingCust.number, name: payload.clientName,
              address: payload.clientAddress || "Desconhecida", zipCode: payload.clientZip || "1000-001",
              city: payload.clientCity || "Portugal", countryCode: payload.clientCountryCode || "PT",
              email: payload.clientEmail, phone: payload.clientPhone,
            })
          }
        }

        if (!moloniCustomerId) {
          moloniCustomerId = await moloni.createCustomer({
            vat: vatToSearch || "999999990",
            number: `CP${Date.now()}`,
            name: payload.clientName,
            address: payload.clientAddress || "Desconhecida",
            zipCode: payload.clientZip || "1000-001",
            city: payload.clientCity || "Portugal",
            countryCode: payload.clientCountryCode || "PT",
            email: payload.clientEmail,
            phone: payload.clientPhone
          })
        }

        if (!moloniCustomerId) {
          throw new Error("Não foi possível registar o cliente no Moloni.")
        }

        // 2. Preparar Produtos para o Moloni
        const billingConfig = await getBillingConfigAction()
        const documentSetId = await moloni.resolveDocumentSet(billingConfig.defaultDocumentSetId)
        const defaultTaxId = await moloni.getTaxId(billingConfig.defaultVatRate || 23)
        const genericProductId = await moloni.getGenericProductId(
          defaultTaxId,
          billingConfig.articleReference,
          billingConfig.articleDesignation,
          billingConfig.articleSummary
        )

        const moloniProducts = []
        for (const item of calculatedItems) {
          const itemTaxId = await moloni.getTaxId(item.taxRate)
          moloniProducts.push({
            productId: genericProductId,
            name: item.title,
            summary: item.description || "",
            qty: item.qty,
            price: item.unitPrice * (1 - (item.discountPct || 0) / 100),
            taxes: itemTaxId ? [{ tax_id: itemTaxId, value: item.taxRate }] : []
          })
        }

        invoiceSubmitted = true
        const invoiceRes = await moloni.createInvoice({
          customerId: moloniCustomerId,
          date: invoiceDate,
          expirationDate: dueDate,
          paymentDays,
          documentSetId: documentSetId,
          products: moloniProducts
        })

        moloniDocumentId = invoiceRes?.document_id || null
        if (!moloniDocumentId) throw new Error("O Moloni não confirmou o número da fatura.")
        try {
          moloniDocumentPdf = await moloni.getDocumentPDFLink(moloniDocumentId)
        } catch (pdfErr) {
          // A fatura existe; o PDF oficial é obtido de novo quando for descarregado.
          moloniEmissionError = `Fatura emitida; PDF ainda indisponível (${errorMessage(pdfErr) || "Moloni"}).`
        }
      } catch (mErr) {
        if (moloniDocumentId) throw mErr
        const reason = errorMessage(mErr) || "Erro de comunicação com Moloni"
        console.warn("Moloni Custom Invoice Emission Error:", reason)
        // A validation refusal means Moloni created nothing; only an unanswered insert is uncertain.
        throw new Error(invoiceSubmitted && !(mErr instanceof MoloniRejectedError)
          ? `Não foi possível confirmar a fatura no Moloni (${reason}). Confirme no Moloni se foi emitida antes de repetir.`
          : `O Moloni recusou a fatura: ${reason}`)
      }
    }

    // 4. Guardar no audit_log do Supabase
    const invoiceDetails = {
      id: invoiceId,
      invoice_number: invoiceNumber,
      client_id: payload.clientId || null,
      client_name: payload.clientName,
      client_vat: payload.clientVat || "Consumidor Final",
      client_address: payload.clientAddress || "",
      client_zip: payload.clientZip || "",
      client_city: payload.clientCity || "Portugal",
      client_country_code: payload.clientCountryCode || "PT",
      client_email: payload.clientEmail || "",
      client_phone: payload.clientPhone || "",
      invoice_date: payload.invoiceDate,
      due_date: payload.dueDate,
      payment_terms: payload.paymentTerms || "Pronto Pagamento",
      payment_method: payload.paymentMethod || "Transferência Bancária",
      notes: payload.notes || "",
      items: calculatedItems,
      subtotal,
      total_discount: totalDiscount,
      total_net: totalNet,
      tax_breakdown: taxBreakdown,
      total_tax: totalTax,
      total_value: grandTotal,
      moloni_document_id: moloniDocumentId,
      moloni_document_pdf: moloniDocumentPdf,
      moloni_error: moloniEmissionError,
      ...(moloniDocumentId && moloniClientConfig ? moloniDocumentStamp(moloniClientConfig) : {}),
      created_at: new Date().toISOString()
    }

    const { error: dbErr } = await supabase.from('audit_log').insert({
      // Same UUID as details.id, so receipts and credit notes resolve the invoice by either.
      id: invoiceId,
      tenant_id: (await getTenantId()),
      action: "custom_invoice",
      details: invoiceDetails
    })

    if (dbErr) {
      console.error("Error saving custom invoice to audit_log:", dbErr)
      throw new Error(`Fatura emitida no Moloni (documento ${moloniDocumentId}), mas não foi possível registá-la no TMS. Não repita a emissão; contacte o suporte.`)
    }

    revalidatePath("/ops/faturacao/personalizada")
    revalidatePath("/ops/faturacao/contas-corrente")

    return {
      success: true,
      id: invoiceId,
      invoiceNumber,
      totalValue: grandTotal,
      moloniDocumentId,
      moloniDocumentPdf,
      pdfUrl: `/api/custom-invoices/${encodeURIComponent(invoiceNumber)}/pdf`,
      moloniError: moloniEmissionError
    }
  } catch (err) {
    console.error("emitCustomInvoiceAction error:", err)
    return {
      success: false,
      error: errorMessage(err) || "Erro ao emitir fatura personalizada"
    }
  }
}

/**
 * Obtém a lista de faturas personalizadas emitidas anteriormente
 */
export async function getCustomInvoicesAction() {
  const ctx = await requireEmployee("Faturação & Contas Correntes")
  try {
    const supabase = createAdminClient()
    const { data: logs, error } = await supabase
      .from('audit_log')
      .select('id, created_at, details')
      .eq('tenant_id', ctx.tenant_id)
      .eq('action', 'custom_invoice')
      .order('created_at', { ascending: false })

    if (error || !logs) {
      return []
    }

    const creditNotes = await loadInvoiceCredits(supabase, ctx.tenant_id)
    const mapInvoice = (log: {id:string; created_at:string; details: BillingStatement}) => ({
      audit_id: log.id,
      client_id: log.details?.client_id,
      id: log.details?.id || log.id,
      invoice_number: log.details?.invoice_number || `FAT-${log.id.slice(0, 8)}`,
      client_name: log.details?.client_name || "Cliente Desconhecido",
      client_vat: log.details?.client_vat || "",
      invoice_date: log.details?.invoice_date || log.created_at?.split("T")[0],
      due_date: log.details?.due_date,
      payment_terms: log.details?.payment_terms,
      total_value: Number(log.details?.total_value || 0),
      items_count: Array.isArray(log.details?.items) ? log.details.items.length : 1,
      items: log.details?.items || [],
      moloni_document_id: log.details?.moloni_document_id || null,
      moloni_document_pdf: log.details?.moloni_document_pdf || null,
      moloni_receipt_id: log.details?.moloni_receipt_id || null,
      moloni_receipt_pdf: log.details?.moloni_receipt_pdf || null,
      status: log.details?.status || undefined,
      pdf_url: `/api/custom-invoices/${encodeURIComponent(log.details?.invoice_number || log.details?.id || log.id)}/pdf`,
      created_at: log.created_at
    })
    return logs.map(mapInvoice).map((invoice: ReturnType<typeof mapInvoice>) => ({...invoice,...invoiceCreditSummary(invoice, "custom_invoice", creditNotes)}))
  } catch (err) {
    console.warn("getCustomInvoicesAction error:", err)
    return []
  }
}

/**
 * Emite um Recibo no Moloni para uma fatura existente
 */
export async function emitReceiptAction(statementId: string, clientId: string, moloniDocumentId: number, _totalValue: number) {
  // Keep the legacy call signature; the fiscal remainder always comes from Moloni.
  void _totalValue
  const ctx = await requireEmployee("Faturação & Contas Correntes")
  try {
    const { emitStatementReceipt } = await import("@/lib/billing/receipts")
    const result = await emitStatementReceipt(createAdminClient(), ctx, statementId, {}, {client: clientId, invoice: moloniDocumentId})
    revalidatePath("/ops/faturacao/contas-corrente")
    return result
  } catch (error) {
    return { success: false as const, error: error instanceof Error ? error.message : "Não foi possível confirmar o recibo." }
  }
}

export async function getMoloniPaymentMethodsAction() {
  const ctx = await requireEmployee("Faturação & Contas Correntes")
  try {
    const supabase = createAdminClient()
    // Novos documentos usam sempre a ligação do ambiente ativo (Teste ou Produção).
    const moloniConfig: MoloniConnectionInfo | null = await getActiveMoloniConnection(supabase, ctx.tenant_id)
    if (!moloniConfig) return { success: false, methods: [] }
    const moloni = moloniClientFor(moloniConfig, ctx.tenant_id)
    const methods = await moloni.getPaymentMethods()
    return { success: true, methods }
  } catch (err) {
    console.error("getMoloniPaymentMethodsAction error:", err)
    return { success: false, methods: [] }
  }
}

export async function emitMoloniReceiptForStatementAction(
  statementId: string,
  opts?: { date?: string; paymentMethodId?: number; notes?: string; amount?: number }
) {
  const ctx = await requireEmployee("Faturação & Contas Correntes")
  try {
    const { emitStatementReceipt } = await import("@/lib/billing/receipts")
    const result = await emitStatementReceipt(createAdminClient(), ctx, statementId, opts)
    revalidatePath("/ops/faturacao/contas-corrente")
    revalidatePath("/app", "layout")
    return result
  } catch (error) {
    return { success: false as const, error: error instanceof Error ? error.message : "Não foi possível confirmar o recibo." }
  }
}

/** Liquida uma fatura personalizada (serviços extra), mesmo de quem não é cliente de logística. */
export async function emitCustomInvoiceReceiptAction(
  invoiceId: string,
  opts?: { date?: string; paymentMethodId?: number; notes?: string; amount?: number }
) {
  const ctx = await requireEmployee("Faturação & Contas Correntes")
  try {
    const { emitInvoiceReceipt } = await import("@/lib/billing/receipts")
    const result = await emitInvoiceReceipt(createAdminClient(), ctx, "custom_invoice", invoiceId, opts)
    revalidatePath("/ops/faturacao/contas-corrente")
    revalidatePath("/ops/faturacao/personalizada")
    return result
  } catch (error) {
    return { success: false as const, error: error instanceof Error ? error.message : "Não foi possível confirmar o recibo." }
  }
}

/**
 * Emite a Guia de Transporte Oficial (GT) no Moloni para um envio do Ops
 */
export async function emitMoloniWaybillForShipmentAction(shipmentId: string, notes?: string) {
  const ctx = await requireEmployee("Faturação & Contas Correntes")
  try {
    const supabase = createAdminClient()

    // 1. Obter envio
    const { data: dbShipments } = await supabase
      .from("shipments")
      .select("*")
      .or(`id.eq.${shipmentId},tracking_number.eq.${shipmentId}`)
      .limit(1)

    const shipment = dbShipments?.[0]
    if (!shipment) {
      throw new Error("Envio não encontrado no sistema.")
    }

    // 2. Obter Cliente do TMS
    let client: Partial<Cliente> & Pick<Cliente, "id"> | null = null
    if (shipment.client_id) {
      const allClients = await getClientesAction(shipment.client_id)
      client = allClients[0]
    }

    // 3. Obter Configuração Moloni
    // Novos documentos usam sempre a ligação do ambiente ativo (Teste ou Produção).
    const moloniConfig: MoloniConnectionInfo | null = await getActiveMoloniConnection(supabase, ctx.tenant_id)

    if (!moloniConfig) {
      throw new Error("A conta Moloni não está configurada ou conectada. Vá a Faturação > Gerir Conta Moloni para autorizar.")
    }

    const moloni = moloniClientFor(moloniConfig, ctx.tenant_id)

    // 4. Obter ou Criar Cliente no Moloni
    let moloniCustomerId = null
    const clientVat = client?.nif || "999999990"
    const clientName = shipment.recipient_name || client?.legal_name || client?.short_name || "Cliente Final"
    
    if (client?.nif) {
      const moloniCust = await moloni.getCustomerByVat(client.nif).catch(() => null)
      if (moloniCust) {
        moloniCustomerId = moloniCust.customer_id
      }
    }

    if (!moloniCustomerId) {
      moloniCustomerId = await moloni.createCustomer({
        vat: clientVat,
        number: `C${Date.now()}`,
        name: clientName,
        address: shipment.recipient_address || client?.address || "Desconhecida",
        zipCode: shipment.recipient_zip4 ? `${shipment.recipient_zip4}-${shipment.recipient_zip3 || "001"}` : (client?.postal_code || "1000-001"),
        city: client?.city || "Portugal",
        email: client?.email,
        phone: client?.phone,
      })
    }

    // 5. Obter Série e Artigo
    const billingConfig = await getBillingConfigAction()
    const taxId = await moloni.getTaxId(billingConfig.defaultVatRate || 23)
    // Séries para Faturas e Guias de Transporte podem ser diferentes (AT requirements)
    // Usamos sempre uma série certificada para transporte
    const documentSetId = await moloni.getTransportDocumentSet();
    const productId = await moloni.getGenericProductId(
      taxId,
      "CONSUMIVEIS",
      "Material e Consumíveis de Embalagem",
      "Consumíveis operacionais expedidos via TMS"
    )

    const dateNow = new Date().toISOString().split("T")[0]

    // 6. Criar a Guia de Transporte (Bills of Lading)
    const waybillRes = await moloni.createBillOfLading({
      customerId: moloniCustomerId,
      date: dateNow,
      documentSetId: documentSetId,
      notes: notes || `Expedição ${shipment.tracking_number || ""} · AWB: ${shipment.carrier_tracking_number || ""}`,
      deliveryDepartureAddress: shipment.sender_address || "Sede GO Linke",
      deliveryDepartureZip: shipment.sender_zip4 ? `${shipment.sender_zip4}-${shipment.sender_zip3 || "001"}` : "4000-001",
      deliveryDepartureCity: "Portugal",
      deliveryDestinationAddress: shipment.recipient_address || "Morada Destinatário",
      deliveryDestinationZip: shipment.recipient_zip4 ? `${shipment.recipient_zip4}-${shipment.recipient_zip3 || "001"}` : "1000-001",
      deliveryDestinationCity: "Portugal",
      products: [
        {
          productId: productId,
          name: "Material e Consumíveis de Embalagem",
          summary: `Envio operacional ${shipment.tracking_number} (${shipment.service_type || "CTT"})`,
          qty: 1,
          price: Number(shipment.sell_price || 0),
          exemptionReason: "M00",
          taxes: [{ tax_id: taxId, value: 23 }]
        }
      ]
    })

    const moloniDocId = waybillRes?.document_id
    if (!moloniDocId) {
      throw new Error(`Falha ao emitir Guia no Moloni: ${JSON.stringify(waybillRes)}`)
    }

    let moloniDocNum: string | null = null
    let moloniPdfUrl: string | null = null
    try {
      moloniDocNum = await moloni.getDocumentNumber(moloniDocId)
      moloniPdfUrl = await moloni.getDocumentPDFLink(moloniDocId)
    } catch {}

    // 7. Registar no audit_log
    const tenantId = await getTenantId()
    const userCtx = await getAuthContext()
    await supabase.from("audit_log").insert({
      tenant_id: tenantId,
      user_id: userCtx?.user?.id,
      action: "moloni_waybill_created",
      entity_type: "shipment",
      entity_id: shipment.id,
      details: {
        moloni_document_id: moloniDocId,
        moloni_document_number: moloniDocNum,
        moloni_document_pdf: moloniPdfUrl,
        ...moloniDocumentStamp(moloniConfig),
        tracking_number: shipment.tracking_number,
        carrier_tracking_number: shipment.carrier_tracking_number,
        created_at: new Date().toISOString(),
      }
    })

    revalidatePath("/ops/envios")

    return {
      success: true,
      documentId: moloniDocId,
      documentNumber: moloniDocNum || `GT ${new Date().getFullYear()}/${moloniDocId}`,
      pdfUrl: moloniPdfUrl,
    }
  } catch (err) {
    console.error("emitMoloniWaybillForShipmentAction error:", err)
    return {
      success: false,
      error: errorMessage(err) || "Erro ao emitir Guia de Transporte no Moloni"
    }
  }
}



/**
 * Criação da Fatura no Moloni (Action para ser chamada a partir da UI)
 */
export async function emitInvoiceAction(clientId: string, shipmentIds: string[], skipMoloni: boolean = false, groupShipments: boolean = true, isProForma: boolean = false, options: InvoiceIssueOptions = {}) {
  const ctx = await requireEmployee("Faturação & Contas Correntes")
  try {
    const supabase = createAdminClient()
    
    // 1. Obter Cliente do TMS
    const allClients = await getClientesAction(clientId)
    const client = allClients[0]
      
    if (!client) {
      throw new Error("Cliente não encontrado.")
    }

    // 2. Obter Envios do TMS
    if (!shipmentIds.length || shipmentIds.some(id => !isValidUuid(id))) {
      throw new Error("Selecione envios válidos para faturar.")
    }
    const ids = [...new Set(shipmentIds)]
    const { data: dbShipments, error } = await supabase.from("shipments").select(SHIPMENT_LIST_COLUMNS)
      .eq("tenant_id", ctx.tenant_id).eq("client_id", clientId).in("id", ids)
    if (error || dbShipments?.length !== ids.length) throw new Error("Não foi possível validar os envios deste cliente.")
    const shipments = dbShipments || []
    const { data: existing, error: existingError } = await supabase.from("audit_log")
      .select("details").eq("tenant_id", ctx.tenant_id).eq("action", "billing_statement")
      .eq("details->>client_id", clientId)
    if (existingError) throw new Error("Não foi possível verificar as faturas existentes. Tente novamente mais tarde.")
    if (existing?.some(({details: stmt}: {details: BillingStatement}) => stmt.moloni_document_id && !stmt.is_pro_forma &&
      stmt.shipment_ids?.some((id: string) => ids.includes(id)))) {
      throw new Error("Um dos envios já tem fatura Moloni. Atualize a página antes de continuar.")
    }

    return await internalEmitInvoice(client, shipments, skipMoloni, groupShipments, isProForma, options)
  } catch (err) {
    console.error("Emit Invoice Error:", err)
    return { success: false as const, error: errorMessage(err) || "Failed to emit invoice" }
  }
}

/**
 * Envia ou Reenvia a Fatura e o Extrato por Email ao Cliente com anexos PDF
 */
/** Emails the Moloni receipt (recibo) of a paid extrato to the client's billing email. */
export async function sendStatementReceiptEmailAction(statementIdOrNumber: string) {
  const ctx = await requireEmployee("Faturação & Contas Correntes")
  try {
    const supabase = createAdminClient()
    const { data: logs, error } = await supabase.from("audit_log").select("id, details")
      .eq("tenant_id", ctx.tenant_id).eq("action", "billing_statement")
    if (error) throw new Error("Extrato não encontrado.")
    const match = (logs || []).find((l) => l.id === statementIdOrNumber || l.details?.id === statementIdOrNumber || l.details?.statement_number === statementIdOrNumber)
    const stmt = match?.details
    if (!stmt) throw new Error("Extrato não encontrado.")
    // The newest receipt: the settling one, or the latest partial payment.
    const { invoiceReceipts } = await import("@/lib/billing/partial-payments")
    const lastReceipt = invoiceReceipts(stmt).at(-1)
    const receiptId = Number(lastReceipt?.receipt_id || stmt.moloni_receipt_id)
    if (!(receiptId > 0)) throw new Error("Recibo ainda não emitido.")
    const partial = Boolean(lastReceipt) && stmt.status !== "paid" && !stmt.moloni_receipt_id

    const client = (await getClientesAction()).find((c) => c.id === stmt.client_id)
    const targetEmail = (client?.billing_email || client?.email || "").trim()
    if (!targetEmail.includes("@")) throw new Error("O cliente não tem email configurado.")

    // Receipt is issued by the same Moloni company as its invoice; always ask for a fresh link.
    const issuer = await getMoloniClientForDocument(supabase, ctx.tenant_id, stmt)
    let pdfUrl: string | null = issuer ? await issuer.moloni.getDocumentPDFLink(receiptId).catch(() => null) : null
    pdfUrl = pdfUrl || lastReceipt?.pdf || stmt.moloni_receipt_pdf || null
    if (pdfUrl?.includes("/downloads/?h=")) pdfUrl = pdfUrl.replace("/downloads/?h=", "/downloads/index.php?action=getDownload&h=") + `&d=${receiptId}&e=&i=1`
    if (!pdfUrl) throw new Error("PDF do recibo indisponível no Moloni.")
    const res = await fetch(pdfUrl, { cache: "no-store", signal: AbortSignal.timeout(30000) })
    const pdf = res.ok ? Buffer.from(await res.arrayBuffer()) : null
    if (!pdf || !pdf.subarray(0, 5).equals(Buffer.from("%PDF-"))) throw new Error("O Moloni não devolveu o PDF do recibo.")

    const clientName = client?.legal_name || client?.short_name || stmt.client_name || "Estimado Cliente"
    const invoiceNumber = String(stmt.moloni_document_number || stmt.statement_number)
    const { receiptEmailHtml } = await import("@/lib/email/code-templates")
    const { sendEmail } = await import("@/lib/email/resend")
    const sent = await sendEmail({
      to: targetEmail,
      subject: `Linke | Recibo da fatura ${invoiceNumber}`,
      html: receiptEmailHtml({ clientName, invoiceNumber, statementNumber: stmt.statement_number,
        ...(lastReceipt ? { amount: lastReceipt.amount, remaining: partial ? Number(stmt.remaining_gross || 0) : 0 } : {}) }),
      attachments: [{ filename: `Recibo_${invoiceNumber.replace(/[\/\\\s]/g, "_")}.pdf`, content: pdf }],
    })
    if (!sent.success) throw new Error(`Falha no envio de email: ${JSON.stringify(sent.error)}`)

    await supabase.from("audit_log").insert({
      tenant_id: ctx.tenant_id, action: "billing_receipt_email_sent",
      details: { statement_number: stmt.statement_number, moloni_document_number: stmt.moloni_document_number, moloni_receipt_id: receiptId, recipient_email: targetEmail, sent_at: new Date().toISOString() },
    })
    return { success: true as const, recipient: targetEmail }
  } catch (err) {
    return { success: false as const, error: errorMessage(err) || "Erro ao enviar o recibo por email." }
  }
}

export async function sendStatementInvoiceEmailAction(params: {
  statementIdOrNumber: string
  recipientEmail?: string
  includeMoloniPdf?: boolean
  includeStatementPdf?: boolean
  includeStatementExcel?: boolean
}) {
  const ctx = await requireEmployee("Faturação & Contas Correntes")
  try {
    const supabase = createAdminClient()
    const { statementIdOrNumber, recipientEmail, includeMoloniPdf = true, includeStatementPdf = true, includeStatementExcel = true } = params

    // 1. Procurar extrato em audit_log
    const { data: logs, error } = await supabase
      .from('audit_log')
      .select('*')
      .eq('tenant_id', ctx.tenant_id)
      .eq('action', 'billing_statement')
      .order('created_at', { ascending: false })

    if (error || !logs || logs.length === 0) {
      throw new Error("Extrato não encontrado.")
    }

    const match = logs.find((l) => 
      l.id === statementIdOrNumber || 
      l.details?.id === statementIdOrNumber ||
      l.details?.statement_number === statementIdOrNumber
    )

    if (!match || !match.details) {
      throw new Error("Extrato não encontrado.")
    }

    const stmt = match.details

    // 2. Procurar cliente para obter nome e email padrão
    const allClients = await getClientesAction()
    const client = allClients.find((c) => c.id === stmt.client_id)

    const targetEmail = (recipientEmail || client?.billing_email || client?.email || "").trim()

    if (!targetEmail || !targetEmail.includes("@")) {
      throw new Error("Endereço de email do destinatário não configurado ou inválido.")
    }

    const clientName = client?.legal_name || client?.short_name || stmt.client_name || "Estimado Cliente"
    const ftNumber = stmt.moloni_document_number 
      ? (String(stmt.moloni_document_number).includes("/") ? stmt.moloni_document_number : `FT ${new Date().getFullYear()}/${stmt.moloni_document_number}`)
      : null
    const docTitle = ftNumber || stmt.statement_number
    const totalStr = Number(stmt.total_value || 0).toLocaleString("pt-PT", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    const shipmentsCount = stmt.shipments_count || stmt.shipments?.length || 0
    // Official total (c/ IVA) from the issued Moloni document; omitted from the email if unavailable.
    let grossStr: string | undefined
    if (stmt.moloni_document_id) {
      try {
        const issuer = await getMoloniClientForDocument(supabase, ctx.tenant_id, stmt)
        const doc = issuer ? await issuer.moloni.request("documents/getOne", { document_id: Number(stmt.moloni_document_id) }) : null
        const gross = Number(doc?.net_value)
        if (Number.isFinite(gross) && gross > 0) grossStr = gross.toLocaleString("pt-PT", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
      } catch (err) {
        console.warn("Could not read Moloni invoice total for email:", err)
      }
    }

    // 3. Preparar anexos PDF
    const attachments: Array<{ filename: string; content: Buffer }> = []

    // A. Fatura Moloni (se emitida)
    if (includeMoloniPdf && (stmt.moloni_document_pdf || stmt.moloni_document_id)) {
      let pdfUrl = stmt.moloni_document_pdf
      if (pdfUrl && pdfUrl.includes("/downloads/?h=") && stmt.moloni_document_id) {
        pdfUrl = pdfUrl.replace("/downloads/?h=", "/downloads/index.php?action=getDownload&h=") + `&d=${stmt.moloni_document_id}&e=&i=1`
      }
      if (!pdfUrl && stmt.moloni_document_id) {
        // Documento já emitido: usar sempre a empresa Moloni que o emitiu.
        const issuer = await getMoloniClientForDocument(supabase, ctx.tenant_id, stmt).catch(() => null)
        if (issuer) {
          try {
            const { moloni } = issuer
            pdfUrl = await moloni.getDocumentPDFLink(Number(stmt.moloni_document_id))
          } catch {}
        }
      }

      if (pdfUrl) {
        try {
          const res = await fetch(pdfUrl, { cache: "no-store" })
          if (res.ok) {
            const buf = Buffer.from(await res.arrayBuffer())
            attachments.push({
              filename: `Fatura_Oficial_${docTitle.replace(/[\/\\]/g, "_")}.pdf`,
              content: buf,
            })
          }
        } catch (fetchErr) {
          console.warn("Could not download Moloni PDF attachment:", fetchErr)
        }
      }
    }

    // B. Extrato TMS Interno
    if (includeStatementPdf || includeStatementExcel) {
      try {
        const { generateStatementPdfBuffer } = await import("@/lib/services/billing/statement-pdf")
        
        let enrichedShipments = stmt.shipments || []
        const shipmentIds = (stmt.shipment_ids || enrichedShipments.map((s: ShipmentRecord) => s.id)).filter(Boolean)
        if (shipmentIds.length > 0) {
          const { data: dbShipments } = await supabase
            .from("shipments")
            .select("id, tracking_number, service_type, recipient_name, recipient_city, recipient_address, sell_price, created_at")
            .in("id", shipmentIds)
          
          if (dbShipments && dbShipments.length > 0) {
            enrichedShipments = enrichedShipments.map((s: ShipmentRecord) => {
              const dbS = dbShipments.find((d) => d.id === s.id)
              return {
                ...s,
                tracking_number: s.tracking_number || dbS?.tracking_number,
                service_type: s.service_type || dbS?.service_type,
                recipient_name: s.recipient_name || dbS?.recipient_name,
                recipient_city: s.recipient_city || dbS?.recipient_city,
                recipient_address: s.recipient_address || dbS?.recipient_address,
                sell_price: s.sell_price != null ? Number(s.sell_price) : (dbS?.sell_price != null ? Number(dbS.sell_price) : 0),
                base_price: s.base_price,
                fuel_tax_amount: s.fuel_tax_amount,
                special_fees_amount: s.special_fees_amount,
                special_fees_description: s.special_fees_description,
                weight_kg: s.weight_kg,
                created_at: s.created_at || dbS?.created_at
              }
            })
          }
        }

        const pdfData = {
          statementNumber: stmt.statement_number,
          clientName: (client && invoiceRecipient(client).name) || clientName,
          clientNif: client ? invoiceRecipient(client).nif : "",
          clientAddress: client ? getClientBillingAddress(client).address : "",
          clientCity: client ? getClientBillingAddress(client).city : "",
          clientEmail: targetEmail,
          dateStr: new Date(stmt.created_at || Date.now()).toLocaleDateString("pt-PT"),
          totalValue: Number(stmt.total_value || 0),
          shipments: enrichedShipments
        }
        const stmtBuf = includeStatementPdf ? await generateStatementPdfBuffer(pdfData) : null
        if (stmtBuf) {
          attachments.push({
            filename: `Extrato_TMS_${stmt.statement_number.replace(/[\/\\]/g, "_")}.pdf`,
            content: stmtBuf,
          })
        }
        const { generateStatementExcelBuffer } = await import("@/lib/services/billing/statement-excel")
        if (includeStatementExcel) attachments.push({
          filename: `Extrato_TMS_${stmt.statement_number.replace(/[\/\\]/g, "_")}.xlsx`,
          content: await generateStatementExcelBuffer(pdfData),
        })
      } catch (pdfErr) {
        console.warn("Could not generate statement PDF attachment:", pdfErr)
      }
    }

    // 4. HTML Branded Template
    const html = invoiceEmailHtml({clientName,docTitle,statementNumber:stmt.statement_number,shipmentsCount,totalStr,grossStr})

    // 5. Enviar via Resend
    const { sendEmail } = await import("@/lib/email/resend")
    const sendResult = await sendEmail({
      to: targetEmail,
      subject: `Linke | Fatura de Envios ${docTitle}`,
      html,
      attachments: attachments.length > 0 ? attachments : undefined,
    })

    if (!sendResult.success) {
      throw new Error(`Falha no envio de email: ${JSON.stringify(sendResult.error)}`)
    }

    // 6. Registar em audit_log
    const tenantId = await getTenantId().catch(() => null)
    await supabase.from("audit_log").insert({
      tenant_id: tenantId,
      action: "billing_invoice_email_sent",
      details: {
        statement_number: stmt.statement_number,
        moloni_document_number: stmt.moloni_document_number,
        recipient_email: targetEmail,
        attachments_count: attachments.length,
        sent_at: new Date().toISOString(),
      }
    })

    return { 
      success: true, 
      recipient: targetEmail,
      attachmentsCount: attachments.length,
      message: `Fatura enviada com sucesso para ${targetEmail}` 
    }
  } catch (err) {
    console.error("sendStatementInvoiceEmailAction error:", err)
    return { success: false, error: errorMessage(err) || "Erro desconhecido ao enviar fatura por email" }
  }
}


/**
 * Read-only: each invoice's total with VAT exactly as issued in Moloni (cents), for the billing agenda.
 * At most one agenda page (10) per call; unknown or unreadable documents come back as null.
 */
/** What the invoice totals and what is still owed, both VAT included, as Moloni has it now (receipts and credit notes made there included). */
export async function getInvoicePaymentStatusAction(moloniDocumentId: string): Promise<{ gross: number; remaining: number } | { error: string }> {
  const ctx = await requireEmployee("Faturação & Contas Correntes")
  if (!/^[1-9]\d{0,12}$/.test(moloniDocumentId)) return { error: "Fatura inválida." }
  const supabase = createAdminClient()
  const { data } = await supabase.from("audit_log").select("details").eq("tenant_id", ctx.tenant_id)
    .in("action", ["billing_statement", "custom_invoice"]).eq("details->>moloni_document_id", moloniDocumentId).limit(1).maybeSingle()
  if (!data) return { error: "Fatura não encontrada nesta empresa." }
  try {
    const issuer = await getMoloniClientForDocument(supabase, ctx.tenant_id, data.details as Record<string, unknown>)
    if (!issuer) return { error: "Sem ligação ao Moloni desta fatura." }
    const doc = await issuer.moloni.request("documents/getOne", { document_id: Number(moloniDocumentId) })
    const gross = Number(doc?.net_value), reconciled = Number(doc?.reconciled_value || 0)
    if (!Number.isFinite(gross) || !Number.isFinite(reconciled)) return { error: "O Moloni não devolveu os valores da fatura." }
    return { gross, remaining: Math.max(0, Math.round((gross - reconciled) * 100) / 100) }
  } catch {
    return { error: "Não foi possível consultar a fatura no Moloni." }
  }
}

export async function getInvoiceTotalsWithVatAction(documentIds: string[]): Promise<Record<string, number | null>> {
  const ctx = await requireEmployee("Faturação & Contas Correntes")
  const ids = [...new Set(documentIds.filter(id => /^[1-9]\d{0,12}$/.test(id)))].slice(0, 10)
  if (!ids.length) return {}
  const supabase = createAdminClient()
  const { data } = await supabase.from("audit_log").select("details").eq("tenant_id", ctx.tenant_id)
    .in("action", ["billing_statement", "custom_invoice"]).in("details->>moloni_document_id", ids)
  const totals: Record<string, number | null> = Object.fromEntries(ids.map(id => [id, null]))
  await Promise.all(ids.map(async id => {
    const document = (data || []).map(row => row.details as Record<string, unknown> | null).find(d => String(d?.moloni_document_id) === id)
    if (!document) return
    const issuer = await getMoloniClientForDocument(supabase, ctx.tenant_id, document).catch(() => null)
    totals[id] = issuer ? await issuer.moloni.getDocumentTotalWithVat(Number(id)) : null
  }))
  return totals
}
