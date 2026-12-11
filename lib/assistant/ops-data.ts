import type { SupabaseClient } from "@supabase/supabase-js"

/**
 * consultar_dados / descrever_dados for Linko Ops: read-only table queries the model describes as data (never SQL).
 * Only the tables below, only with the caller's tenant_id (forced here, whatever the model sends),
 * never a column or JSON key that looks like a secret, at most 200 rows.
 */

/** Any column or JSON key matching this is never selected, filtered, ordered or returned. */
export const SECRET_NAME = /token|secret|passw|api_?key|(^|_)key$|^key_|refresh|hash|iban|credential|stripe_|signature|otp|cookie|session/i
export const isSecretName = (name: string) => SECRET_NAME.test(name)

type TableRule = { description: string; columns: readonly string[]; hidden?: readonly string[] }
/** Approved by the team on 2026-12-11. Every table here has tenant_id. */
export const OPS_DATA_TABLES: Record<string, TableRule> = {
  shipments: { description: "Envios do TMS (preços sem IVA: sell_price ao cliente, buy_price custo).", columns: ["id", "client_id", "tracking_number", "carrier_tracking_number", "carrier_code", "status", "ops_substatus", "service_type", "sender_name", "sender_address", "sender_zip4", "sender_zip3", "sender_phone", "recipient_name", "recipient_address", "recipient_zip4", "recipient_zip3", "recipient_email", "recipient_phone", "buy_price", "sell_price", "billing_statement_id", "ctt_closed_at", "created_at", "updated_at"] },
  packages: { description: "Volumes de cada envio (peso em gramas, dimensões).", columns: ["id", "shipment_id", "weight_g", "dimensions", "created_at"] },
  tracking_events: { description: "Eventos de tracking das transportadoras.", columns: ["id", "shipment_id", "event_code", "description", "timestamp", "created_at"] },
  legacy_shipments: { description: "Histórico de envios da plataforma antiga, por cliente.", columns: ["id", "client_id", "legacy_trk", "carrier_tracking_number", "reference", "service", "recipient_name", "recipient_address", "recipient_zip", "recipient_city", "recipient_country", "recipient_phone", "recipient_email", "volumes", "weight_kg", "status", "status_at", "receiver_name", "shipped_at", "source_file", "imported_at", "transport_price", "fees_price", "fuel_price", "fuel_pct", "total_net", "vat_pct", "invoice"] },
  recolhas: { description: "Recolhas agendadas na transportadora.", columns: ["id", "status", "scheduled_date", "ctt_pickup_id", "created_at"] },
  billing_statements: { description: "Extratos de faturação de transporte (valores sem IVA).", columns: ["id", "client_id", "statement_number", "moloni_document_id", "moloni_document_pdf", "total_value", "shipments_count", "created_at", "updated_at"] },
  billing_emission_claims: { description: "Envios já incluídos numa emissão de faturação.", columns: ["shipment_id", "emission_id", "created_at"] },
  clients: { description: "Clientes (só id e nome; os restantes dados estão em audit_log action=client_data).", columns: ["id", "name", "created_at"] },
  client_transactions: { description: "Carregamentos de saldo (pré-pagamento).", columns: ["id", "client_id", "amount", "status", "created_at", "updated_at", "credited_at"] },
  wallet_reservations: { description: "Reservas de saldo de pré-pagamento por envio.", columns: ["shipment_id", "client_id", "amount", "state", "reference", "result", "vat_pct", "created_at", "updated_at"] },
  credit_limit_reservations: { description: "Reservas do limite de crédito por envio.", columns: ["shipment_id", "client_id", "amount", "reference", "state", "result", "created_at", "updated_at"] },
  recurring_statement_cycles: { description: "Ciclos de faturação recorrente (envio do extrato e emissão da fatura).", columns: ["id", "client_id", "period_start", "period_end", "cycle_days", "statement_id", "delivery_status", "first_attempt_at", "next_attempt_at", "attempts", "provider_message_id", "last_error", "sent_at", "created_at", "invoice_status", "invoice_document_id", "invoice_statement_id", "invoice_error"] },
  recurring_statement_settings: { description: "Definições da faturação recorrente.", columns: ["enabled", "anchor_date", "updated_at"] },
  calendar_events: { description: "Calendário da equipa.", columns: ["id", "title", "description", "time", "event_date", "all_day", "collab_id", "creator_email", "group_id", "shipment_tracking_number", "created_at", "updated_at"] },
  whatsapp_logs: { description: "Mensagens de WhatsApp/SMS enviadas e recebidas.", columns: ["id", "created_at", "direction", "channel", "to_number", "contact_name", "message_text", "template_name", "status", "api_message_id", "shipment_id", "tracking_number", "source_system"] },
  assistant_conversations: { description: "Conversas dos clientes com o Linko.", columns: ["id", "client_id", "user_id", "handed_off_at", "created_at", "updated_at"] },
  assistant_messages: { description: "Mensagens dos clientes com o Linko (perguntas e respostas, avaliações, tokens).", columns: ["id", "conversation_id", "client_id", "user_id", "role", "body", "rating", "model", "input_tokens", "output_tokens", "created_at"] },
  colaboradores: { description: "Equipa interna (sem NIF nem contacto de emergência).", columns: ["id", "code", "name", "role", "department", "email", "phone", "mobile_phone", "status", "access_level", "agency_location", "admission_date", "permissions", "notes", "created_at", "updated_at"] },
  audit_log: { description: "Registo geral: a maior parte dos dados do TMS. Filtre sempre por action (ver actions). Em details, use details->>chave para filtrar.", columns: ["id", "user_id", "action", "details", "created_at"] },
}

/**
 * audit_log actions Linko Ops may read. Left out on purpose: connection configs and stores (credentials),
 * portal access and passwords, mailbox, team chat and anything not listed.
 */
export const OPS_AUDIT_ACTIONS: Record<string, string> = {
  client_data: "Ficha do cliente (contactos, faturação, tipo de conta, saldo, limite de crédito).",
  shipment_data: "Dados completos de cada envio (país, código postal, cobrança, observações, referência).",
  billing_statement: "Faturas de transporte (Moloni, vencimento, pagamento, valores sem IVA).",
  custom_invoice: "Faturas personalizadas.",
  credit_note: "Notas de crédito.",
  period_statement: "Extratos de período.",
  receipt_operation: "Recibos e pagamentos registados.",
  billing_invoice_email_sent: "Emails de fatura enviados.",
  billing_receipt_email_sent: "Emails de recibo enviados.",
  client_pickup_request: "Pedidos de recolha dos clientes.",
  recolha_data: "Dados das recolhas agendadas.",
  recolha_manual_confirmation: "Recolhas confirmadas manualmente.",
  recolha_ctt_status: "Estado das recolhas na CTT.",
  support_request: "Pedidos de apoio dos clientes.",
  support_request_status: "Mudanças de estado dos pedidos de apoio.",
  client_ecommerce_fulfillment_sync: "Sincronização de encomendas das lojas (Shopify/WooCommerce): estado e erros.",
  client_ecommerce_synced_orders: "Encomendas importadas das lojas.",
  shipment_voided: "Envios anulados.",
  shipments_bulk_voided: "Anulações em massa.",
  shipment_deleted: "Envios apagados.",
  shipment_duplicated: "Envios duplicados.",
  shipment_price_adjustment: "Ajustes de preço.",
  shipment_weight_adjustment: "Ajustes de peso.",
  shipment_carrier_measurements: "Pesos e medidas registados pela transportadora.",
  shipment_label_printed: "Etiquetas impressas.",
  shipment_client_reference: "Referências do cliente nos envios.",
  carrier_shipment_rejected: "Envios recusados pela transportadora.",
  manifest_closed: "Certificados de aceitação / fecho de manifesto CTT.",
  ctt_reconciliation_audit: "Reconciliação com a CTT.",
  tracking_email_sent: "Emails de tracking enviados.",
  reembolso_batch: "Lotes de reembolsos à cobrança.",
  client_cod_payout_requests: "Pedidos de reembolso dos clientes.",
  reembolso_missing_reviewed: "Divergências do Excel de reembolsos marcadas como verificadas.",
  client_indemnity: "Indemnizações.",
  servicos_linke_data: "Serviços Linke (tabelas de preços).",
  standard_fuel_surcharge: "Taxa de combustível.",
  standard_special_services_fees: "Taxas de serviços especiais.",
  client_announcement: "Avisos publicados aos clientes.",
  saved_recipient: "Agenda de destinatários dos clientes.",
  client_pickup_location: "Locais de recolha dos clientes.",
  deleted_client: "Clientes apagados.",
  colaborador_created: "Colaboradores criados.",
  colaborador_updated: "Colaboradores alterados.",
  linko_settings: "Definições do Linko de clientes.",
  ops_linko_tool: "Registo das consultas do Linko Ops.",
}

export const OPS_DATA_MAX_ROWS = 200
/** Long strings (label PDFs in shipment snapshots, message bodies) are cut so one answer stays small. */
const MAX_STRING = 400
const MAX_RESULT_CHARS = 60_000
const OPERATORS = ["eq", "neq", "gt", "gte", "lt", "lte", "in", "ilike", "is"] as const
type Operator = (typeof OPERATORS)[number]

export class OpsDataError extends Error {}

/** Columns the model may use: the table's list, minus hidden and secret-looking ones. */
export function allowedColumns(table: string) {
  const rule = OPS_DATA_TABLES[table]
  return rule ? rule.columns.filter(c => !(rule.hidden || []).includes(c) && !isSecretName(c)) : []
}

/** `details->>key` (audit_log only): a JSON key that is a plain name and not a secret. */
function jsonPath(table: string, column: string) {
  const m = /^details->>?([a-z][a-z0-9_]{0,60})$/i.exec(column)
  return table === "audit_log" && m && !isSecretName(m[1]) ? m[1] : null
}
function checkColumn(table: string, column: unknown): string {
  const name = String(column ?? "").trim()
  if (allowedColumns(table).includes(name) || jsonPath(table, name)) return name
  throw new OpsDataError(`Coluna não permitida em ${table}: ${name.slice(0, 60) || "(vazia)"}. Use descrever_dados.`)
}

/** Removes secret-looking keys at any depth and cuts long strings. */
export function sanitizeValue(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return value.length > MAX_STRING ? `${value.slice(0, MAX_STRING)}… [cortado]` : value
  if (Array.isArray(value)) return depth > 6 ? "[…]" : value.slice(0, 50).map(v => sanitizeValue(v, depth + 1))
  if (value && typeof value === "object") {
    if (depth > 6) return "[…]"
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).filter(([k]) => !isSecretName(k)).map(([k, v]) => [k, sanitizeValue(v, depth + 1)]))
  }
  return value
}

const scalar = (v: unknown) => typeof v === "string" ? v.slice(0, 200) : typeof v === "number" && Number.isFinite(v) ? v : typeof v === "boolean" ? v : null

export type OpsDataQuery = { tabela: string; colunas?: string[]; filtros?: { coluna: string; op: string; valor?: unknown }[]; ordenar?: { coluna: string; ascendente?: boolean }; limite?: number }

/** Validates the model's request into a safe query plan, or throws OpsDataError with a message for the model. */
export function planOpsQuery(input: unknown) {
  const q = (input && typeof input === "object" ? input : {}) as Partial<OpsDataQuery>
  const table = String(q.tabela || "")
  if (!OPS_DATA_TABLES[table]) throw new OpsDataError(`Tabela não permitida: ${table.slice(0, 60) || "(vazia)"}. Tabelas: ${Object.keys(OPS_DATA_TABLES).join(", ")}.`)
  const requested = Array.isArray(q.colunas) && q.colunas.length ? q.colunas.slice(0, 30) : allowedColumns(table)
  const columns = requested.map(c => checkColumn(table, c))
  const filters = (Array.isArray(q.filtros) ? q.filtros : []).slice(0, 12).map(f => {
    const column = checkColumn(table, f?.coluna)
    const op = String(f?.op || "") as Operator
    if (!OPERATORS.includes(op)) throw new OpsDataError(`Operador inválido: ${op}. Use ${OPERATORS.join(", ")}.`)
    if (op === "in") {
      if (!Array.isArray(f.valor) || !f.valor.length || f.valor.length > 100) throw new OpsDataError("«in» precisa de uma lista com 1 a 100 valores.")
      const values = f.valor.map(scalar)
      if (values.some(v => v === null)) throw new OpsDataError("Valores inválidos em «in».")
      return { column, op, value: values }
    }
    if (op === "is") {
      if (![null, true, false].includes(f.valor as null)) throw new OpsDataError("«is» aceita null, true ou false.")
      return { column, op, value: f.valor as null | boolean }
    }
    const value = scalar(f.valor)
    if (value === null) throw new OpsDataError(`Valor inválido para ${column}.`)
    if (op === "ilike" && typeof value !== "string") throw new OpsDataError("«ilike» precisa de texto, por exemplo %silva%.")
    return { column, op, value }
  })
  if (table === "audit_log") {
    const action = filters.find(f => f.column === "action" && (f.op === "eq" || f.op === "in"))
    const actions = action ? (Array.isArray(action.value) ? action.value : [action.value]).map(String) : []
    if (!actions.length) throw new OpsDataError(`Em audit_log filtre sempre action (eq ou in). Actions permitidas: ${Object.keys(OPS_AUDIT_ACTIONS).join(", ")}.`)
    const blocked = actions.find(a => !OPS_AUDIT_ACTIONS[a])
    if (blocked) throw new OpsDataError(`Action não permitida: ${blocked.slice(0, 60)}.`)
    if (filters.some(f => f.column === "action" && !["eq", "in"].includes(f.op))) throw new OpsDataError("Em audit_log, action só aceita eq ou in.")
  }
  const order = q.ordenar ? { column: checkColumn(table, q.ordenar.coluna), ascending: q.ordenar.ascendente === true } : null
  const limit = Math.min(Math.max(Number.parseInt(String(q.limite ?? 50), 10) || 50, 1), OPS_DATA_MAX_ROWS)
  return { table, columns, filters, order, limit }
}

/** PostgREST select: JSON paths need an alias (`key:details->>key`). */
const selectList = (table: string, columns: string[]) => columns.map(c => { const key = jsonPath(table, c); return key ? `${key}:${c}` : c }).join(", ")

/** Runs the plan with the caller's tenant_id. Never writes. */
export async function runOpsDataQuery(db: SupabaseClient, tenant: string, input: unknown) {
  const plan = planOpsQuery(input)
  let query = db.from(plan.table).select(selectList(plan.table, plan.columns)).eq("tenant_id", tenant)
  for (const f of plan.filters) {
    if (f.op === "in") query = query.in(f.column, f.value as (string | number | boolean)[])
    else if (f.op === "is") query = query.is(f.column, f.value as null | boolean)
    else query = (query as unknown as Record<string, (c: string, v: unknown) => typeof query>)[f.op](f.column, f.value)
  }
  if (plan.order) query = query.order(plan.order.column, { ascending: plan.order.ascending })
  const { data, error } = await query.limit(plan.limit)
  if (error) throw new OpsDataError(`A consulta falhou: ${String(error.message || "").slice(0, 200)}`)
  const rows = ((data || []) as unknown as Record<string, unknown>[]).map(row => sanitizeValue(row) as Record<string, unknown>)
  // Keep the answer small: drop rows from the end until it fits.
  let kept = rows
  while (kept.length > 1 && JSON.stringify(kept).length > MAX_RESULT_CHARS) kept = kept.slice(0, Math.ceil(kept.length * 0.7))
  return { tabela: plan.table, linhas: kept.length, ...(kept.length < rows.length ? { aviso: `Resultado cortado a ${kept.length} de ${rows.length} linhas; peça menos colunas ou mais filtros.` } : {}), dados: kept }
}

/** What descrever_dados returns: tables, their columns and the audit_log actions. */
export function describeOpsData() {
  return {
    tabelas: Object.entries(OPS_DATA_TABLES).map(([nome, rule]) => ({ nome, descricao: rule.description, colunas: allowedColumns(nome) })),
    audit_log_actions: OPS_AUDIT_ACTIONS,
    regras: `Só leitura. Máximo ${OPS_DATA_MAX_ROWS} linhas. Operadores: ${OPERATORS.join(", ")}. O tenant é aplicado pelo servidor. Em audit_log filtre por action e use details->>chave para filtrar ou escolher campos.`,
  }
}
