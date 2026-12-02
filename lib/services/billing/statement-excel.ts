import 'server-only'
import ExcelJS from 'exceljs'
import { statementLines, type BillingStatementPdfData } from './statement-pdf'

const currency = '#,##0.00 "EUR"'
// Layout approved by the team (Extrato_TMS_EXT-2026_12-9907.xlsx): widths per column A–N.
const WIDTHS = [40, 36, 23, 16, 16, 29, 19, 13, 24, 24, 28, 28, 12, 15]
const MONEY_COLUMNS = [8, 9, 10, 12, 14] // H, I, J, L, N
const HEADER_FILL: ExcelJS.Fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEBF1DE' } }

/** Excel version of the detailed extrato: same lines and totals as the PDF (statementLines). */
export async function generateStatementExcelBuffer(data: BillingStatementPdfData): Promise<Buffer> {
  const { items, totalBase, totalFuel, totalSpecial, subtotalNet, iva, ivaLabel, totalWithIva } = statementLines(data)
  const book = new ExcelJS.Workbook()
  const sheet = book.addWorksheet('Extrato')
  sheet.columns = WIDTHS.map(width => ({ width }))

  sheet.addRow(['LINKE | EXTRATO DETALHADO']).font = { bold: true }
  sheet.addRow([data.statementNumber]).font = { bold: true }
  sheet.addRow([])
  sheet.addRow(['Cliente', data.clientName])
  sheet.addRow(['NIF', data.clientNif || ''])
  sheet.addRow(['Morada', [data.clientAddress, data.clientCity].filter(Boolean).join(', ')])
  sheet.addRow(['Data', data.dateStr || ''])
  if (data.periodLabel) sheet.addRow(['Período', data.periodLabel])
  sheet.addRow([])

  const header = sheet.addRow(['#', 'Data', 'Guia / Tracking', 'Serviço', 'Peso (kg)', 'Destinatário', 'Cidade', 'Base (EUR)', 'Combustível (EUR)', 'Extras (EUR)', 'Descrição extras', 'Total s/ IVA (EUR)', 'IVA %', 'IVA (EUR)'])
  header.font = { bold: true }
  header.eachCell(cell => { cell.fill = HEADER_FILL })

  for (const i of items) {
    const row = sheet.addRow([i.index, i.date, i.tracking, i.service, i.weightKg ?? null, i.recipientName, i.recipientCity,
      i.hasBase ? i.basePrice : null, i.hasFuel ? i.fuelTax : null, i.hasSpecial ? i.specialFees : null,
      i.specialDetails.map(d => d.amount != null ? `${d.name} (${d.amount.toFixed(2)})` : d.name).join('; '),
      i.sellPrice, i.vatRate, i.vatAmount])
    for (const col of MONEY_COLUMNS) row.getCell(col).numFmt = currency
  }

  sheet.addRow([])
  const totals: [string, number][] = [['Total base', totalBase], ['Total combustível', totalFuel], ['Total extras', totalSpecial],
    ['Subtotal s/ IVA', subtotalNet], [ivaLabel.replace(/:$/, ''), iva], ['TOTAL c/ IVA', totalWithIva]]
  for (const [label, value] of totals) {
    const row = sheet.addRow([label, null, null, null, null, null, null, value])
    row.getCell(8).numFmt = currency
    if (label === 'TOTAL c/ IVA') { row.getCell(1).font = { bold: true }; row.getCell(8).font = { bold: true } }
  }

  return Buffer.from(await book.xlsx.writeBuffer())
}
