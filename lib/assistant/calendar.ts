/**
 * Dates Linko talks about: today in Lisbon, Portuguese national holidays and the Christmas season.
 * Pure functions (no server imports) so the widget, the tools and the tests share them.
 */

/** YYYY-MM-DD in Lisbon time. */
export function lisbonDay(now: Date = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Lisbon", year: "numeric", month: "2-digit", day: "2-digit" }).format(now)
}

export const addDays = (day: string, days: number) => new Date(Date.parse(`${day}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10)
/** DD/MM, the way the portal shows short dates. */
export const shortDay = (day: string) => `${day.slice(8, 10)}/${day.slice(5, 7)}`
const WEEKDAYS = ["domingo", "segunda-feira", "terça-feira", "quarta-feira", "quinta-feira", "sexta-feira", "sábado"]
export const weekday = (day: string) => WEEKDAYS[new Date(`${day}T12:00:00Z`).getUTCDay()]
export const isWeekend = (day: string) => { const d = new Date(`${day}T12:00:00Z`).getUTCDay(); return d === 0 || d === 6 }

/** Easter Sunday (Gregorian, anonymous algorithm). */
export function easter(year: number) {
  const a = year % 19, b = Math.floor(year / 100), c = year % 100, d = Math.floor(b / 4), e = b % 4
  const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451)
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`
}

/** National holidays in Portugal (Lei n.º 8/2016). Regional and municipal holidays are not included. */
export function portugueseHolidays(year: number): { day: string; name: string }[] {
  const e = easter(year)
  return [
    { day: `${year}-01-01`, name: "Ano Novo" },
    { day: addDays(e, -2), name: "Sexta-feira Santa" },
    { day: e, name: "Páscoa" },
    { day: `${year}-04-25`, name: "Dia da Liberdade" },
    { day: `${year}-05-01`, name: "Dia do Trabalhador" },
    { day: addDays(e, 60), name: "Corpo de Deus" },
    { day: `${year}-06-10`, name: "Dia de Portugal" },
    { day: `${year}-08-15`, name: "Assunção de Nossa Senhora" },
    { day: `${year}-10-05`, name: "Implantação da República" },
    { day: `${year}-11-01`, name: "Todos os Santos" },
    { day: `${year}-12-01`, name: "Restauração da Independência" },
    { day: `${year}-12-08`, name: "Imaculada Conceição" },
    { day: `${year}-12-25`, name: "Natal" },
  ].sort((a, b) => a.day.localeCompare(b.day))
}

export function holidayOn(day: string) {
  return portugueseHolidays(Number(day.slice(0, 4))).find(h => h.day === day) ?? null
}

/** Holidays from `from` (inclusive) within the next `days` days. */
export function upcomingHolidays(from: string, days: number) {
  const until = addDays(from, days), year = Number(from.slice(0, 4))
  return [...portugueseHolidays(year), ...portugueseHolidays(year + 1)].filter(h => h.day >= from && h.day <= until)
}

/** 2 December to 6 January (Dia de Reis), Lisbon day: Linko wears the Christmas hat and dreams of presents. */
export const isChristmasSeason = (day: string) => { const md = day.slice(5, 10); return md >= "12-02" || md <= "01-06" }

/** Milestones worth a party (number of shipments with the Linke). */
export const LINKO_MILESTONES = [1, 10, 50, 100, 250, 500, 1000, 2500, 5000, 10000, 25000, 50000, 100000]
/** Highest milestone reached by `count`, or null. */
export const milestoneFor = (count: number) => [...LINKO_MILESTONES].reverse().find(m => count >= m) ?? null
