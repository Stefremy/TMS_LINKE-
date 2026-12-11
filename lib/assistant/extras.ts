import "server-only"
import type { SupabaseClient } from "@supabase/supabase-js"
import { lookupPostalCode } from "@/lib/services/geo/postal-code.service"
import { addDays, holidayOn, isChristmasSeason, lisbonDay, milestoneFor, shortDay, weekday } from "./calendar"
import { checkAddress, type PostalLookup } from "./address-check"
import type { LinkoSettings } from "./settings"
import type { LinkoToolScope } from "./tools"

/**
 * What the widget needs besides the chat: the season (Christmas hat), a milestone to celebrate,
 * the client's last shipment to dream about and short proactive notices. Plain database reads, no AI,
 * so they cost nothing in Anthropic credits. Everything is scoped to the authorized client.
 */
export type LinkoNotice = { id: string; text: string; ask: string }
export type LinkoExtrasPayload = {
  season: "natal" | null
  milestone: { n: number; day: string } | null
  dream: { guia: string; localidade: string } | null
  notices: LinkoNotice[]
}

/** Statuses that are not (yet) a real shipment: drafts and cancellations. Same list as canInvoiceShipment. */
export const NOT_SHIPPED = "(rascunho,draft,anulado,cancelado,cancelled,canceled)"
/** Still with the client: the address can be fixed before the carrier picks it up. */
const NOT_COLLECTED = ["pendente", "aguarda_entrada"]
/** A milestone is only celebrated shortly after it is reached (not years later when the feature ships). */
const MILESTONE_DAYS = 14

export const linkoPostalLookup: PostalLookup = (code, country) => lookupPostalCode(code, country)

/** Shipments store "street, city" in recipient_address; the check wants the street alone. */
export function streetOnly(address: string | null | undefined, city: string | null | undefined) {
  const a = String(address || "").trim(), c = String(city || "").trim()
  return c && a.toLowerCase().endsWith(`, ${c.toLowerCase()}`) ? a.slice(0, -(c.length + 2)).trim() : a.replace(/,\s*$/, "")
}

/** Holiday and Christmas notices for `today` (pure: tested on its own). */
export function calendarNotices(today: string, christmasLastDay: string | null): LinkoNotice[] {
  const notices: LinkoNotice[] = []
  const holidayToday = holidayOn(today), tomorrow = addDays(today, 1), holidayTomorrow = holidayOn(tomorrow)
  if (holidayToday) notices.push({ id: `feriado:${today}`, text: `Hoje é feriado (${holidayToday.name}): normalmente não há recolhas nem entregas.`, ask: "Que prazos tenho esta semana?" })
  else if (holidayTomorrow) notices.push({ id: `feriado:${tomorrow}`, text: `Amanhã, ${shortDay(tomorrow)}, é feriado (${holidayTomorrow.name}): normalmente não há recolhas nem entregas. Planeie os envios para hoje.`, ask: "Que prazos tenho esta semana?" })
  if (christmasLastDay && isChristmasSeason(today) && today <= christmasLastDay) {
    const left = Math.round((Date.parse(christmasLastDay) - Date.parse(today)) / 86_400_000)
    const when = left === 0 ? "hoje" : left === 1 ? "amanhã" : `${weekday(christmasLastDay)}, ${shortDay(christmasLastDay)}`
    // A new id in the last 3 days, so the reminder shows once more near the end.
    notices.push({ id: `natal:${christmasLastDay}:${left <= 3 ? "fim" : "inicio"}`, text: `Para chegar antes do Natal, envie até ${when}.`, ask: "Até quando posso enviar para chegar antes do Natal?" })
  }
  return notices
}

export async function loadLinkoExtras(db: SupabaseClient, scope: LinkoToolScope, settings: LinkoSettings, now = new Date(), lookup: PostalLookup = linkoPostalLookup): Promise<LinkoExtrasPayload> {
  const today = lisbonDay(now), x = settings.extras
  const shipments = () => db.from("shipments").select("tracking_number, status, recipient_city, recipient_address, recipient_postal, recipient_zip4, recipient_zip3, recipient_country, created_at")
    .eq("tenant_id", scope.tenant).eq("client_id", scope.client).not("status", "in", NOT_SHIPPED)

  const [countResult, lastResult, recentResult] = await Promise.all([
    x.marcos ? db.from("shipments").select("id", { count: "exact", head: true }).eq("tenant_id", scope.tenant).eq("client_id", scope.client).not("status", "in", NOT_SHIPPED) : null,
    x.sonhoEnvio ? shipments().order("created_at", { ascending: false }).limit(1).maybeSingle() : null,
    x.avisos ? shipments().in("status", NOT_COLLECTED).gte("created_at", new Date(now.getTime() - 7 * 86_400_000).toISOString()).order("created_at", { ascending: false }).limit(40) : null,
  ])

  let milestone: LinkoExtrasPayload["milestone"] = null
  const count = countResult?.count ?? 0, n = milestoneFor(count)
  if (n) {
    // The n-th shipment ever: when the milestone was reached.
    const { data } = await db.from("shipments").select("created_at").eq("tenant_id", scope.tenant).eq("client_id", scope.client)
      .not("status", "in", NOT_SHIPPED).order("created_at", { ascending: true }).range(n - 1, n - 1).maybeSingle()
    const day = data?.created_at ? lisbonDay(new Date(data.created_at)) : null
    if (day && day >= addDays(today, -MILESTONE_DAYS)) milestone = { n, day }
  }

  const last = lastResult?.data
  const dream = last?.tracking_number ? { guia: String(last.tracking_number), localidade: String(last.recipient_city || "").trim().slice(0, 40) } : null

  const notices: LinkoNotice[] = []
  for (const s of recentResult?.data || []) {
    if (!s.tracking_number) continue
    const check = checkAddress({ country: s.recipient_country || "PT", postal: s.recipient_postal || [s.recipient_zip4, s.recipient_zip3].filter(Boolean).join("-"),
      city: s.recipient_city || "", address: streetOnly(s.recipient_address, s.recipient_city) }, lookup)
    // Only the strong signals: a code that does not exist or a locality from elsewhere. Door numbers and street names are too noisy here.
    const strong = check.problems.find(p => p.includes("não corresponde") || p.includes("não existe"))
    if (strong) { notices.push({ id: `morada:${s.tracking_number}`, text: `Envio ${s.tracking_number}: ${strong} Confirme a morada antes da recolha.`, ask: `Pode verificar a morada do envio ${s.tracking_number}?` }); break }
  }
  if (x.avisos) notices.push(...calendarNotices(today, settings.christmasLastDay))

  return { season: x.natal && isChristmasSeason(today) ? "natal" : null, milestone, dream, notices }
}
