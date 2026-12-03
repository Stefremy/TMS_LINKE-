import type { MoloniClient } from './moloni-client'

const MAX_PDF_BYTES = 20_000_000

/** Only Moloni (and its storage CDNs) may serve document PDFs: never follow links elsewhere. */
function trusted(url: string) {
  const u = new URL(url)
  const host = u.hostname.toLowerCase()
  const isAllowed = host === 'moloni.pt' || host.endsWith('.moloni.pt') || host === 'moloni.com' || host.endsWith('.moloni.com') || host.endsWith('.amazonaws.com') || host.endsWith('.cloudfront.net')
  if (u.protocol !== 'https:' || u.username || u.password || !isAllowed) throw new Error('Endereço PDF inválido.')
  return u
}

/** Downloads a Moloni PDF link (following at most 5 trusted redirects) and checks it really is a PDF. */
export async function downloadMoloniPdf(link: string): Promise<ArrayBuffer> {
  let url = trusted(link), response: Response | undefined
  for (let count = 0; count < 5; count++) {
    response = await fetch(url, { cache: 'no-store', redirect: 'manual', signal: AbortSignal.timeout(15000) })
    if (![301, 302, 303, 307, 308].includes(response.status)) break
    const location = response.headers.get('location')
    if (!location) throw new Error('PDF inválido')
    url = trusted(new URL(location, url).href)
  }
  if (!response?.ok) throw new Error('PDF indisponível')
  if (Number(response.headers.get('content-length')) > MAX_PDF_BYTES) throw new Error('PDF demasiado grande')
  const buffer = await response.arrayBuffer()
  if (buffer.byteLength > MAX_PDF_BYTES || new TextDecoder().decode(buffer.slice(0, 4)) !== '%PDF') throw new Error('PDF inválido')
  return buffer
}

/** Moloni generates PDFs lazily: retry the link a few times before giving up. */
export async function moloniPdfLinkWithRetry(moloni: Pick<MoloniClient, 'getDocumentPDFLink'>, documentId: number, attempts = 3): Promise<string | null> {
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      const link = await moloni.getDocumentPDFLink(documentId)
      if (link) return link
    } catch (e) {
      console.warn('Waiting for Moloni PDF generation...', e)
    }
    await new Promise(r => setTimeout(r, 1000))
  }
  return null
}
