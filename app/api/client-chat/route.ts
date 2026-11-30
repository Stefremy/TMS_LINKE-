import { getAuthContext } from '@/lib/auth/context'
import { createAdminClient } from '@/lib/supabase/server'
import { ClientMessageError } from '@/lib/client-messages/types'
import { countUnreadClientChat, readClientChat, readClientChatInbox, sendClientChat } from '@/lib/client-chat/server'

export const dynamic = 'force-dynamic'
const headers = { 'Cache-Control': 'private, no-store', Vary: 'Cookie, Authorization' }
const reply = (body: unknown, status = 200) => Response.json(body, { status, headers })
const failure = (error: unknown) => error instanceof ClientMessageError ? reply({ error: error.message }, error.status)
  : reply({ error: 'Não foi possível aceder ao chat. Tente novamente.' }, 503)

export async function GET(request: Request) {
  try {
    const ctx = await getAuthContext()
    if (!ctx) return reply({ error: 'Inicie sessão para usar o chat.' }, 401)
    const params = new URL(request.url).searchParams
    const db = createAdminClient()
    if (params.get('inbox') === '1') return reply({ threads: await readClientChatInbox(db, ctx) })
    const clientId = params.get('clientId') || '', asClient = params.get('asClient') === '1'
    if (params.get('summary') === '1') return reply({ unread: await countUnreadClientChat(db, ctx, clientId, asClient) })
    return reply({ messages: await readClientChat(db, ctx, clientId, asClient) })
  } catch (error) { return failure(error) }
}

export async function POST(request: Request) {
  if (request.headers.get('origin') !== new URL(request.url).origin) return reply({ error: 'Origem não autorizada.' }, 403)
  try {
    const ctx = await getAuthContext()
    if (!ctx) return reply({ error: 'Inicie sessão para usar o chat.' }, 401)
    const raw = await request.text()
    if (raw.length > 12000) return reply({ error: 'Mensagem demasiado longa.' }, 400)
    let body: Record<string, unknown>
    try { const parsed = JSON.parse(raw); if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(); body = parsed }
    catch { return reply({ error: 'Pedido inválido.' }, 400) }
    return reply({ message: await sendClientChat(createAdminClient(), ctx, body) }, 201)
  } catch (error) { return failure(error) }
}
