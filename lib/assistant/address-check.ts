/**
 * Address sanity check used by Linko (validar_morada, preparar_envio and the proactive notices).
 * Advisory only: it never blocks a shipment, it points out what looks wrong so the client can confirm.
 * The postal lookup is injected so this file stays pure and testable (the server passes lookupPostalCode).
 */

export type PostalInfo = { found: boolean; postalCode: string; city: string; cities?: string[]; municipality?: string; district?: string; street?: string; streets?: string[] }
export type PostalLookup = (code: string, country: string) => PostalInfo | null
export type AddressInput = { country?: string; postal?: string; city?: string; address?: string }
export type AddressCheck = { ok: boolean; problems: string[]; postal?: string; expectedCity?: string; municipality?: string }

const fold = (value: unknown) => String(value || "").normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim()
/** Street-type words and connectors that say nothing about which street it is. */
const NOISE = new Set(["rua", "r", "avenida", "av", "avda", "travessa", "tv", "trav", "largo", "lg", "praca", "pc", "pca", "estrada", "estr", "est", "beco", "calcada", "alameda", "al", "bairro", "urbanizacao", "urb", "lugar", "lg", "quinta", "qta", "rotunda", "caminho", "vila", "de", "da", "do", "das", "dos", "e", "n", "no", "lote", "edificio", "edif"])
const words = (value: string) => fold(value).split(" ").filter(w => w.length >= 4 && !NOISE.has(w) && !/^\d+$/.test(w))

export function normalizePtPostal(raw: string) {
  const digits = String(raw || "").replace(/\D/g, "")
  return digits.length === 7 ? `${digits.slice(0, 4)}-${digits.slice(4)}` : ""
}

/** Does the written locality match what the postal code says? Accepts locality, municipality or district, in either direction of containment. */
function cityMatches(city: string, info: PostalInfo) {
  const c = fold(city)
  if (!c) return true
  const known = [info.city, ...(info.cities || []), info.municipality, info.district].map(fold).filter(Boolean)
  return known.some(k => k === c || k.includes(c) || c.includes(k))
}

export function checkAddress(input: AddressInput, lookup: PostalLookup): AddressCheck {
  const country = String(input.country || "PT").trim().toUpperCase()
  const problems: string[] = []
  const address = String(input.address || "").trim(), city = String(input.city || "").trim()

  if (address) {
    if (address.replace(/\s/g, "").length < 8) problems.push("A morada parece incompleta (falta a rua ou o número).")
    else if (!/\d/.test(address) && !/\b(s\/?n|sem n[uú]mero|lote|lugar|quinta|casal)\b/i.test(address)) problems.push("A morada não tem número de porta.")
  }

  if (country === "ES") {
    const cp = String(input.postal || "").replace(/\D/g, "")
    if (cp.length !== 5) return { ok: false, problems: [...problems, "O código postal espanhol tem de ter 5 dígitos."] }
    const info = lookup(cp, "ES")
    if (!info?.found) return { ok: false, problems: [...problems, `O código postal ${cp} não existe em Espanha.`], postal: cp }
    if (city && !cityMatches(city, info)) problems.push(`A localidade «${city}» não corresponde ao código postal ${cp} (${info.municipality || info.city}).`)
    return { ok: !problems.length, problems, postal: cp, expectedCity: info.city || info.municipality, municipality: info.municipality }
  }
  if (country !== "PT") return { ok: !problems.length, problems }

  const postal = normalizePtPostal(String(input.postal || ""))
  if (!postal) return { ok: false, problems: [...problems, "O código postal está incompleto: em Portugal é 0000-000."] }
  const info = lookup(postal, "PT")
  if (!info?.found) return { ok: false, problems: [...problems, `O código postal ${postal} não existe na base dos CTT.`], postal }
  const expected = info.city || info.cities?.join(" / ") || info.municipality || ""
  if (city && !cityMatches(city, info)) problems.push(`A localidade «${city}» não corresponde ao código postal ${postal}, que é de ${expected}${info.municipality && fold(info.municipality) !== fold(expected) ? ` (${info.municipality})` : ""}.`)
  // Streets: only when the CTT list for this code is known and the address names a street we can compare.
  const streets = info.streets?.length ? info.streets : info.street ? [info.street] : []
  const asked = words(address)
  if (streets.length && asked.length && !problems.some(p => p.startsWith("A morada"))) {
    const known = new Set(streets.flatMap(words))
    if (known.size && !asked.some(w => known.has(w))) problems.push(`A rua não aparece nas ruas do código postal ${postal} (ex.: ${streets.slice(0, 2).join(", ")}).`)
  }
  return { ok: !problems.length, problems, postal, expectedCity: expected, municipality: info.municipality }
}
