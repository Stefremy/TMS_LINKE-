const MONTHS = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"]

/** In the first days of each month: which month's SAF-T must be exported from Moloni and sent to the accountant. */
export function saftReminder(today: string, windowDays = 10): { period: string; label: string } | null {
  const [year, month, day] = today.split("-").map(Number)
  if (!year || !month || !day || day > windowDays) return null
  const prevYear = month === 1 ? year - 1 : year, prevMonth = month === 1 ? 12 : month - 1
  return { period: `${prevYear}-${String(prevMonth).padStart(2, "0")}`, label: `${MONTHS[prevMonth - 1]} de ${prevYear}` }
}

/** "2026-11" → "novembro de 2026" (falls back to the raw value). */
export function saftMonthLabel(period: string) {
  const [year, month] = period.split("-").map(Number)
  return year && month >= 1 && month <= 12 ? `${MONTHS[month - 1]} de ${year}` : period
}
