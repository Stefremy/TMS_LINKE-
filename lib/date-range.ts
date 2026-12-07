/** Calendar days as "YYYY-MM-DD" text, so no time zone can move them. */
export type DateRange = { from: string; to: string }

/** First click sets the start, the second the end (in either order); a click on a complete range starts again. */
export function pickRangeDay({ from, to }: DateRange, day: string): DateRange {
  if (!from || to) return { from: day, to: "" }
  return day < from ? { from: day, to: from } : { from, to: day }
}

/** "2026-12" moved by a number of months. */
export function shiftMonth(month: string, by: number): string {
  const [year, number] = month.split("-").map(Number)
  return new Date(Date.UTC(year, number - 1 + by, 1)).toISOString().slice(0, 7)
}

/** Days of the month, with empty cells before the first so weeks start on Monday. */
export function monthCells(month: string): (string | null)[] {
  const [year, number] = month.split("-").map(Number)
  const blanks = (new Date(Date.UTC(year, number - 1, 1)).getUTCDay() + 6) % 7
  const days = new Date(Date.UTC(year, number, 0)).getUTCDate()
  return [...Array<null>(blanks).fill(null), ...Array.from({ length: days }, (_, i) => `${month}-${String(i + 1).padStart(2, "0")}`)]
}
