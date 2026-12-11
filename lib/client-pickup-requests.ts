import { z } from "zod"
import { addDays, holidayOn, isWeekend, weekday } from "./assistant/calendar"

export { PICKUP_REQUEST_ACTION, PICKUP_REQUEST_PERMISSION, formatPickupTimestamp, pickupWhen } from "./pickup-request-notifications"
export const PICKUP_REQUEST_PAGE_SIZE = 25
export const CTT_PICKUP_PERIODS = ["09:00-19:00"] as const
export const CORREOS_PICKUP_PERIODS = ["09:00-17:00"] as const // Correos Express pickup window
export const PICKUP_PERIODS = [...CTT_PICKUP_PERIODS, ...CORREOS_PICKUP_PERIODS] as const
export function pickupRequestToday() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Lisbon", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date())
}
/** Why no pickup can happen that day (weekend or national holiday), or null on a working day. */
export function pickupDayClosed(day: string) {
  const holiday = holidayOn(day)
  if (holiday) return `${holiday.name} é feriado: não há recolhas. Escolha um dia útil.`
  return isWeekend(day) ? `Não há recolhas ao ${weekday(day)}. Escolha um dia útil.` : null
}
/** First working day from `day` (inclusive). */
export function nextPickupDay(day: string) {
  let next = day
  while (pickupDayClosed(next)) next = addDays(next, 1)
  return next
}
const text = (label: string, max = 100) => z.string().trim().min(1, `Indique ${label}.`).max(max)
const pickupAddressSchema = z.object({
  name: text("o nome do local"), address: text("a morada", 200), city: text("a localidade"),
  postal: z.string().trim().regex(/^\d{4}-?\d{3}$/, "Indique o código postal no formato 0000-000."),
  contact: text("o contacto"), phone: z.string().trim().regex(/^\+?[\d\s().-]{7,22}$/, "Indique um telefone válido."),
  email: z.union([z.literal(""), z.email()]),
})

export const pickupLocationSchema = pickupAddressSchema.extend({ label: text("um nome para o local", 80) }).strict()
export type PickupAddress = z.infer<typeof pickupAddressSchema>
export type PickupLocation = z.infer<typeof pickupLocationSchema> & { id: string }

export function readPickupAddress(data: FormData): PickupAddress {
  const value = (name: string) => String(data.get(name) || "")
  return {
    name: value("name"), address: value("address"), postal: value("postal"), city: value("city"),
    contact: value("contact"), phone: value("phone"), email: value("email"),
  }
}

export const pickupRequestSchema = z.object({
  date: z.string().refine(value => /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value && value >= pickupRequestToday(), "Indique uma data válida, a partir de hoje."),
  period: z.enum(PICKUP_PERIODS),
  carrier: z.enum(["ctt_expresso", "correos_express"]),
  volumes: z.number().int().min(1).max(1000), weightKg: z.number().finite().positive().max(20000),
  heaviestWeightKg: z.number().finite().positive().max(20000),
  ...pickupAddressSchema.shape,
  notes: z.string().trim().max(50, "As observações podem ter no máximo 50 caracteres."), // CTT rejects >50 (EW0074)
}).strict().superRefine((value, ctx) => {
  const closed = pickupDayClosed(value.date)
  if (closed) ctx.addIssue({ code: "custom", path: ["date"], message: closed })
  const periods: readonly string[] = value.carrier === "ctt_expresso" ? CTT_PICKUP_PERIODS : CORREOS_PICKUP_PERIODS
  if (!periods.includes(value.period)) ctx.addIssue({ code: "custom", path: ["period"], message: "Selecione um período disponível para a transportadora." })
  if (value.heaviestWeightKg > value.weightKg || (value.volumes === 1 && value.heaviestWeightKg !== value.weightKg)) ctx.addIssue({ code: "custom", path: ["heaviestWeightKg"], message: "Confirme o peso do volume mais pesado e o peso total." })
})
export type ClientPickupInput = z.infer<typeof pickupRequestSchema>
export type ClientPickupRequest = {
  id: string; reference: string; client_id: string; client_name: string
  status: "pending" | "processing" | "completed" | "cancelled"; pickup: ClientPickupInput
  created_at: string; completed_at?: string; carrier_reference?: string; carrier_name?: string
  cancelled_at?: string; cancel_reason?: string
  /** Dia e período realmente agendados na transportadora (a equipa pode ajustar o pedido do cliente). */
  scheduled_date?: string; scheduled_period?: string
}

export const PICKUP_CANCEL_REASON_MAX = 300

export type PickupRequestPage = { requests: ClientPickupRequest[]; total: number; page: number }
