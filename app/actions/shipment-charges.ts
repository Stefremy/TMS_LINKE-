'use server'

import { requireUser } from '@/lib/auth/context'
import { getMyProfile } from '@/lib/auth/profile'
import { hasPermission, PERMISSIONS } from '@/lib/auth/permissions'
import { planManualPrice, type ManualPriceSplit } from '@/lib/billing/manual-price'
import { createAdminClient } from '@/lib/supabase/server'
import { hydrateShipmentCharges } from '@/lib/services/billing/shipment-charge-snapshots'
import { resolveShipmentTaxRate, shipmentChargeBreakdown, type InvoiceShipment } from '@/lib/billing/shipment-invoice-lines'

export interface ShipmentChargeView {
  vatPct: number
  basePrice: number
  baseVatAmount: number
  fuelRatePct: number | null
  fuelSurchargeAmount: number
  fuelVatAmount: number
  specialItems: { name: string; amount: number; vatAmount: number }[]
  totalPrice: number
  vatAmount: number
  totalWithVat: number
}

/**
 * The charge split recorded when the shipment was priced (same lines as the checkout summary):
 * transport base, fuel, each supplement, subtotal without VAT, VAT per line and total with VAT.
 * Returns null when no consistent historical split exists, never an invented one.
 */
export async function getShipmentChargeBreakdownAction(shipmentId: string): Promise<ShipmentChargeView | null> {
  const ctx = await requireUser()
  if (!ctx.tenant_id || typeof shipmentId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(shipmentId)) return null
  try {
    const db = createAdminClient()
    let query = db.from('shipments').select('id, tenant_id, client_id, sell_price, service_type, recipient_zip4, recipient_zip3')
      .eq('tenant_id', ctx.tenant_id).eq('id', shipmentId)
    if (ctx.role === 'client') query = query.eq('client_id', ctx.client_id!)
    const { data: row, error } = await query.maybeSingle()
    if (error || !row?.client_id || row.sell_price == null) return null
    const [shipment] = await hydrateShipmentCharges<InvoiceShipment>(db, ctx.tenant_id, row.client_id, [row])
    // No snapshot matching the current price: showing "base = total, fuel 0" would be an invented split.
    if (shipment.base_price == null) return null
    const split = shipmentChargeBreakdown(shipment)
    const { vatRate } = resolveShipmentTaxRate(shipment)
    // Same rounding as the checkout quote: VAT per line, rounded to the cent.
    const vat = (cents: number) => vatRate > 0 ? Math.round(cents * vatRate / 100) : 0
    const items = split.items.map(item => ({ name: item.name, cents: item.cents, vat: vat(item.cents) }))
    const vatCents = vat(split.base) + vat(split.fuel) + items.reduce((sum, item) => sum + item.vat, 0)
    const rate = shipment.fuel_rate_pct == null ? null : Number(shipment.fuel_rate_pct)
    const euros = (cents: number) => cents / 100
    return {
      vatPct: vatRate,
      basePrice: euros(split.base),
      baseVatAmount: euros(vat(split.base)),
      fuelRatePct: rate !== null && Number.isFinite(rate) && rate > 0 ? rate : null,
      fuelSurchargeAmount: euros(split.fuel),
      fuelVatAmount: euros(vat(split.fuel)),
      specialItems: items.map(item => ({ name: item.name, amount: euros(item.cents), vatAmount: euros(item.vat) })),
      totalPrice: euros(split.total),
      vatAmount: euros(vatCents),
      totalWithVat: euros(split.total + vatCents),
    }
  } catch {
    return null
  }
}

export interface ShipmentPriceEditor {
  split: ManualPriceSplit
  vatPct: number
  locked: boolean
  history: { at: string; previousPrice: number; price: number; reason: string; userName: string | null }[]
}

const SHIPMENT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Price edits move money (wallet balance / next invoice): finance staff and super-admins only. */
async function priceEditContext(shipmentId: string) {
  // Clients open the same side panel: requireEmployee would redirect them to /login and reload their page.
  const ctx = await requireUser()
  if (!hasPermission(ctx, PERMISSIONS.finance) || typeof shipmentId !== 'string' || !SHIPMENT_ID.test(shipmentId)) return null
  const db = createAdminClient()
  const { data: row, error } = await db.from('shipments').select('id, tenant_id, client_id, sell_price, service_type, recipient_zip4, recipient_zip3')
    .eq('tenant_id', ctx.tenant_id).eq('id', shipmentId).maybeSingle()
  if (error || !row?.client_id || row.sell_price == null) return null
  const price = Number(row.sell_price)
  let split: ManualPriceSplit = { price, basePrice: price, fuelRatePct: null, fuelAmount: 0, specialAmount: 0 }
  let shipment: InvoiceShipment = row
  try {
    ;[shipment] = await hydrateShipmentCharges<InvoiceShipment>(db, ctx.tenant_id, row.client_id, [row])
    if (shipment.base_price != null) {
      const b = shipmentChargeBreakdown(shipment)
      const rate = shipment.fuel_rate_pct == null ? null : Number(shipment.fuel_rate_pct)
      split = { price: b.total / 100, basePrice: b.base / 100, fuelRatePct: rate !== null && Number.isFinite(rate) && rate > 0 ? rate : null,
        fuelAmount: b.fuel / 100, specialAmount: b.items.reduce((n, i) => n + i.cents, 0) / 100 }
    }
  } catch { /* no consistent recorded split: the whole price is treated as freight */ }
  return { ctx, db, row, split, vatPct: resolveShipmentTaxRate(shipment).vatRate }
}

export async function getShipmentPriceEditorAction(shipmentId: string): Promise<ShipmentPriceEditor | null> {
  const scope = await priceEditContext(shipmentId)
  if (!scope) return null
  const { ctx, db, split, vatPct } = scope
  const [locked, history] = await Promise.all([
    db.rpc('shipment_price_locked', { p_tenant: ctx.tenant_id, p_shipment: shipmentId }),
    db.from('audit_log').select('created_at, details').eq('tenant_id', ctx.tenant_id).eq('action', 'shipment_price_adjustment')
      .eq('details->>shipment_id', shipmentId).order('created_at', { ascending: false }).limit(5),
  ])
  return {
    split, vatPct,
    locked: locked.error ? true : locked.data === true, // unknown state never allows an edit
    history: (history.data ?? []).map(h => ({ at: h.created_at, previousPrice: Number(h.details?.previousPrice), price: Number(h.details?.price),
      reason: String(h.details?.reason ?? ''), userName: h.details?.user_name ?? null })),
  }
}

export async function adjustShipmentPriceAction(input: { shipmentId: string; expectedPrice: number; basePrice: number; reason: string; notify?: boolean }):
  Promise<{ success: true; price: number } | { success: false; error: string }> {
  const scope = await priceEditContext(input?.shipmentId)
  if (!scope) return { success: false, error: 'Sem permissão para ajustar preços (requer Faturação & Contas Correntes).' }
  const { ctx, db, row, split } = scope
  const reason = typeof input.reason === 'string' ? input.reason.replace(/\0/g, '').trim().slice(0, 500) : ''
  if (reason.length < 3) return { success: false, error: 'Indique o motivo do ajuste.' }
  if (Number(input.expectedPrice) !== split.price) return { success: false, error: 'O preço do envio mudou entretanto. Feche e abra o envio para ver o valor atual.' }
  let plan
  try { plan = planManualPrice(split, Number(input.basePrice)) } catch (e) { return { success: false, error: e instanceof Error ? e.message : 'Preço inválido.' } }
  if (plan.difference === 0) return { success: false, error: 'O novo preço é igual ao atual.' }
  const profile = await getMyProfile()
  const { data, error } = await db.rpc('apply_manual_shipment_price', {
    p_tenant: ctx.tenant_id, p_client: row.client_id, p_shipment: row.id, p_expected_price: Number(row.sell_price),
    p_plan: { price: plan.price, basePrice: plan.basePrice, fuelAmount: plan.fuelAmount, reason, userId: ctx.user.id,
      userName: profile?.name || ctx.user.email?.split('@')[0] || null, notify: input.notify === true },
  })
  if (error) return { success: false, error: 'Não foi possível ajustar o preço. Tente novamente.' }
  if (data?.status === 'locked') return { success: false, error: 'Este envio já está faturado, cancelado ou em rascunho. Use uma nota de crédito.' }
  if (data?.status !== 'adjusted') return { success: false, error: 'O preço do envio mudou entretanto. Feche e abra o envio para ver o valor atual.' }
  return { success: true, price: plan.price }
}
