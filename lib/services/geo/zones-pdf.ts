import "server-only"
import fs from "node:fs"
import path from "node:path"
import { PDFDocument, rgb, StandardFonts, type PDFFont, type PDFPage } from "pdf-lib"
import type { DistributionZoneGroup } from "./distribution-zones"

const A4: [number, number] = [595.28, 841.89]
const MARGIN = 40, COLUMNS = 3, ROW = 13
const GREEN = rgb(0.07, 0.54, 0.28), DARK = rgb(0.12, 0.13, 0.15), GREY = rgb(0.42, 0.45, 0.5), LINE = rgb(0.88, 0.89, 0.91)

/** Standard PDF fonts only cover Latin-1: keep accents they support, strip the rest instead of failing. */
function safeText(font: PDFFont, text: string) {
  const supported = new Set(font.getCharacterSet())
  return [...text.normalize("NFC")].map(ch => supported.has(ch.codePointAt(0)!) ? ch
    : ch.normalize("NFD").replace(/[̀-ͯ]/g, "").split("").filter(c => supported.has(c.codePointAt(0)!)).join("") || "?").join("")
}

/** Customer-facing list of the countries in each zone of one carrier service. */
export async function generateZonesPdf(group: DistributionZoneGroup, generatedAt = new Date()): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  doc.setTitle(`Zonas de envio — ${group.carrier} · ${group.service}`)
  const regular = await doc.embedFont(StandardFonts.Helvetica), bold = await doc.embedFont(StandardFonts.HelveticaBold)
  let logo: Awaited<ReturnType<typeof doc.embedPng>> | null = null
  try { logo = await doc.embedPng(fs.readFileSync(path.join(process.cwd(), "public/Linke-logo.png"))) } catch { /* the PDF stays usable without the logo */ }

  const text = (page: PDFPage, value: string, x: number, y: number, size: number, font = regular, color = DARK) =>
    page.drawText(safeText(font, value), { x, y, size, font, color })
  let page!: PDFPage, y = 0
  const newPage = () => {
    page = doc.addPage(A4)
    y = A4[1] - MARGIN
    if (logo) { const s = logo.scale(28 / logo.height); page.drawImage(logo, { x: MARGIN, y: y - 28, width: s.width, height: s.height }) }
    text(page, "Zonas de envio", A4[0] - MARGIN - bold.widthOfTextAtSize("Zonas de envio", 14), y - 14, 14, bold)
    const sub = `${group.carrier} · ${group.service}`
    text(page, sub, A4[0] - MARGIN - regular.widthOfTextAtSize(safeText(regular, sub), 9), y - 27, 9, regular, GREY)
    y -= 44
    page.drawLine({ start: { x: MARGIN, y }, end: { x: A4[0] - MARGIN, y }, thickness: 1, color: GREEN })
    y -= 18
  }
  newPage()
  text(page, group.description, MARGIN, y, 9, regular, GREY)
  y -= 22

  const columnWidth = (A4[0] - 2 * MARGIN) / COLUMNS
  for (const zone of group.zones) {
    const rows = Math.ceil(zone.countries.length / COLUMNS)
    // Keep a zone's heading with at least its first lines.
    if (y - 30 - Math.min(rows, 3) * ROW < MARGIN + 20) newPage()
    text(page, `${zone.code} — ${zone.name}`, MARGIN, y, 11, bold, GREEN)
    const count = `${zone.countries.length} ${zone.countries.length === 1 ? "destino" : "destinos"}`
    text(page, count, A4[0] - MARGIN - regular.widthOfTextAtSize(count, 8), y, 8, regular, GREY)
    y -= 8
    page.drawLine({ start: { x: MARGIN, y }, end: { x: A4[0] - MARGIN, y }, thickness: 0.5, color: LINE })
    y -= 13
    // Fill column by column within what fits on the page, so each page reads alphabetically top to bottom.
    for (let start = 0; start < zone.countries.length;) {
      let fits = Math.floor((y - MARGIN - 20) / ROW) + 1
      if (fits < 1) { newPage(); text(page, `${zone.code} — ${zone.name} (continuação)`, MARGIN, y, 9, bold, GREY); y -= 16; fits = Math.floor((y - MARGIN - 20) / ROW) + 1 }
      const chunk = zone.countries.slice(start, start + fits * COLUMNS), chunkRows = Math.ceil(chunk.length / COLUMNS)
      for (let row = 0; row < chunkRows; row++) {
        for (let col = 0; col < COLUMNS; col++) {
          const country = chunk[col * chunkRows + row]
          if (!country) continue
          const x = MARGIN + col * columnWidth
          text(page, country.code, x, y, 7.5, bold, GREY)
          let name = safeText(regular, country.name)
          while (name.length > 3 && regular.widthOfTextAtSize(name, 8.5) > columnWidth - 26) name = `${name.slice(0, -2).trimEnd()}…`
          text(page, name, x + 16, y, 8.5)
        }
        y -= ROW
      }
      start += chunk.length
      if (start < zone.countries.length) y = MARGIN // the rest goes to the next page
    }
    y -= 14
  }

  const pages = doc.getPages()
  const date = generatedAt.toLocaleDateString("pt-PT", { timeZone: "Europe/Lisbon" })
  pages.forEach((p, i) => {
    text(p, `Linke · Zonas de envio ${group.carrier} · atualizado a ${date}`, MARGIN, 22, 7, regular, GREY)
    const label = `Página ${i + 1} de ${pages.length}`
    text(p, label, A4[0] - MARGIN - regular.widthOfTextAtSize(label, 7), 22, 7, regular, GREY)
  })
  return doc.save()
}
