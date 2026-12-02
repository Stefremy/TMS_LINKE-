import 'server-only'
import * as XLSX from 'xlsx'
import { statementLines, type BillingStatementPdfData } from './statement-pdf'

const currency = '#,##0.00 "EUR"'

/** Excel version of the detailed extrato: same lines and totals as the PDF (statementLines). */
export function generateStatementExcelBuffer(data: BillingStatementPdfData): Buffer {
  const { items, totalBase, totalFuel, totalSpecial, subtotalNet, iva, ivaLabel, totalWithIva } = statementLines(data)
  const header = ['#', 'Data', 'Guia / Tracking', 'Serviço', 'Peso (kg)', 'Destinatário', 'Cidade', 'Base (EUR)', 'Combustível (EUR)', 'Extras (EUR)', 'Descrição extras', 'Total s/ IVA (EUR)', 'IVA %', 'IVA (EUR)']
  const rows: (string | number | null)[][] = [
    ['LINKE | EXTRATO DETALHADO'],
    [data.statementNumber],
    [],
    ['Cliente', data.clientName],
    ['NIF', data.clientNif || ''],
    ['Morada', [data.clientAddress, data.clientCity].filter(Boolean).join(', ')],
    ['Data', data.dateStr || ''],
    ...(data.periodLabel ? [['Período', data.periodLabel]] : []),
    [],
    header,
    ...items.map(i => [i.index, i.date, i.tracking, i.service, i.weightKg ?? null, i.recipientName, i.recipientCity,
      i.hasBase ? i.basePrice : null, i.hasFuel ? i.fuelTax : null, i.hasSpecial ? i.specialFees : null,
      i.specialDetails.map(d => d.amount != null ? `${d.name} (${d.amount.toFixed(2)})` : d.name).join('; '),
      i.sellPrice, i.vatRate, i.vatAmount]),
    [],
    ['Total base', null, null, null, null, null, null, totalBase],
    ['Total combustível', null, null, null, null, null, null, totalFuel],
    ['Total extras', null, null, null, null, null, null, totalSpecial],
    ['Subtotal s/ IVA', null, null, null, null, null, null, subtotalNet],
    [ivaLabel.replace(/:$/, ''), null, null, null, null, null, null, iva],
    ['TOTAL c/ IVA', null, null, null, null, null, null, totalWithIva],
  ]
  const sheet = XLSX.utils.aoa_to_sheet(rows)
  // Money columns (H–J, L, N) and the totals block in H get the currency format.
  const range = XLSX.utils.decode_range(sheet['!ref']!)
  const headerRow = rows.indexOf(header)
  for (let r = headerRow + 1; r <= range.e.r; r++) for (const col of ['H', 'I', 'J', 'L', 'N']) {
    const cell = sheet[`${col}${r + 1}`]
    if (cell?.t === 'n') cell.z = currency
  }
  sheet['!cols'] = [4, 11, 22, 22, 9, 28, 18, 12, 14, 12, 30, 16, 7, 11].map(wch => ({ wch }))
  const book = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(book, sheet, 'Extrato')
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer
}
