/** Split currently recorded on the shipment (euros, s/ IVA). */
export type ManualPriceSplit = { price: number; basePrice: number; fuelRatePct: number | null; fuelAmount: number; specialAmount: number }

const cents = (euros: number) => Math.round(euros * 100)

/**
 * New total when OPS changes the freight (transporte base). Fuel follows its recorded % when it was charged,
 * supplements stay as recorded. Same function for the on-screen preview and the server write.
 */
export function planManualPrice(current: ManualPriceSplit, newBase: number) {
  if (!Number.isFinite(newBase) || newBase < 0 || newBase > 99999 || Math.abs(newBase * 100 - cents(newBase)) > 1e-6) throw new Error('Indique um preço de frete válido (até 2 casas decimais).')
  const base = cents(newBase)
  const fuel = current.fuelRatePct && current.fuelAmount > 0 ? Math.round(base * current.fuelRatePct / 100) : cents(current.fuelAmount)
  const total = base + fuel + cents(current.specialAmount)
  return { basePrice: base / 100, fuelAmount: fuel / 100, price: total / 100, difference: (total - cents(current.price)) / 100 }
}
