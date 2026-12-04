import { convertZplToPdfBase64 } from "@/lib/label-utils"

export type CarrierLabel = { data: string; format: "pdf" | "zpl" }

/** Preserve every carrier page; never manufacture copies of a parcel's barcode. */
export async function combineCarrierLabels(labels: CarrierLabel[]): Promise<CarrierLabel | null> {
  if (!labels.length) return null
  if (labels.length === 1) return labels[0]
  if (labels.every(label => label.format === "zpl")) {
    return { data: labels.map(label => label.data).join("\n"), format: "zpl" }
  }
  const { PDFDocument } = await import("pdf-lib")
  const output = await PDFDocument.create()
  for (const label of labels) {
    const data = label.format === "zpl" ? await convertZplToPdfBase64(label.data) : label.data
    const source = await PDFDocument.load(Buffer.from(data, "base64"), { updateMetadata: false })
    for (const page of await output.copyPages(source, source.getPageIndices())) output.addPage(page)
  }
  return { data: Buffer.from(await output.save()).toString("base64"), format: "pdf" }
}

/** Many shipments' labels in one PDF (bulk printing). Invalid or repeated ids are dropped; at most 100. */
export async function bundleShipmentLabels(shipmentIds: unknown, readLabel: (id: string) => Promise<string | null>) {
  const ids = [...new Set((Array.isArray(shipmentIds) ? shipmentIds : []).filter((id): id is string => typeof id === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)))].slice(0, 100)
  const labels: (string | null)[] = []
  // Small batches: label branding is CPU-bound and 100 at once would stall the function.
  for (let i = 0; i < ids.length; i += 5) labels.push(...await Promise.all(ids.slice(i, i + 5).map(readLabel)))
  const found = labels.flatMap(data => data ? [{ data, format: "pdf" as const }] : [])
  return { pdf: (await combineCarrierLabels(found))?.data ?? null, missing: ids.filter((_, i) => !labels[i]) }
}
