import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { AuthContext } from '@/lib/auth/context'
import { authorizeMessageClient } from '@/lib/client-messages/server'
import { canSendClientMessages, ClientMessageError, messageText, messageUuid } from '@/lib/client-messages/types'

const COLUMNS = 'id, from_client, author_name, body, created_at, read_at'
const fail = (message: string, status = 503) => new ClientMessageError(message, status)

function requireOps(ctx: AuthContext | null) {
  if (!ctx || ctx.role === 'client' || !canSendClientMessages(ctx)) throw fail('Sem acesso ao chat de clientes.', 403)
  return ctx
}

/** Stores see only their own conversation; staff need the client-communication permissions.
 * `asClient`: staff using the store's portal act as the store (clients can never act as Linke). */
async function chatScope(db: SupabaseClient, ctx: AuthContext | null, clientId: string, asClient = false) {
  const scope = await authorizeMessageClient(db, ctx, clientId)
  if (ctx!.role !== 'client') requireOps(ctx)
  return { ...scope, fromClient: ctx!.role === 'client' || asClient }
}

export async function readClientChat(db: SupabaseClient, ctx: AuthContext | null, clientId: string, asClient = false) {
  const s = await chatScope(db, ctx, clientId, asClient)
  const { data, error } = await db.from('client_chat_messages').select(COLUMNS)
    .eq('tenant_id', s.tenant).eq('client_id', s.client).order('created_at', { ascending: false }).limit(100)
  if (error) throw fail('Não foi possível carregar a conversa.')
  // Opening the thread marks the other side's messages as read.
  await db.from('client_chat_messages').update({ read_at: new Date().toISOString() })
    .eq('tenant_id', s.tenant).eq('client_id', s.client).eq('from_client', !s.fromClient).is('read_at', null)
  return (data ?? []).reverse()
}

export async function countUnreadClientChat(db: SupabaseClient, ctx: AuthContext | null, clientId: string, asClient = false) {
  const s = await chatScope(db, ctx, clientId, asClient)
  const { count, error } = await db.from('client_chat_messages').select('id', { count: 'exact', head: true })
    .eq('tenant_id', s.tenant).eq('client_id', s.client).eq('from_client', !s.fromClient).is('read_at', null)
  if (error) throw fail('Não foi possível verificar novas mensagens.')
  return count ?? 0
}

export async function readClientChatInbox(db: SupabaseClient, ctx: AuthContext | null) {
  const { tenant_id } = requireOps(ctx)
  const { data, error } = await db.rpc('client_chat_inbox', { p_tenant: tenant_id })
  if (error) throw fail('Não foi possível carregar as conversas.')
  const rows = (data ?? []) as { client_id: string; last_body: string; last_at: string; last_from_client: boolean; unread: number }[]
  const { data: clients } = rows.length
    ? await db.from('clients').select('id, name').eq('tenant_id', tenant_id).in('id', rows.map(r => r.client_id))
    : { data: [] }
  const names = new Map((clients ?? []).map(c => [c.id, c.name as string]))
  return rows.map(r => ({ clientId: r.client_id, clientName: names.get(r.client_id) || 'Cliente', lastBody: r.last_body,
    lastAt: r.last_at, lastFromClient: r.last_from_client, unread: Number(r.unread) || 0 }))
}

export async function sendClientChat(db: SupabaseClient, ctx: AuthContext | null, input: Record<string, unknown>) {
  const s = await chatScope(db, ctx, String(input.clientId || ''), input.asClient === true)
  const body = messageText(input.body, 4000)
  if (!messageUuid(input.requestId)) throw fail('Pedido inválido.', 400)
  const since = new Date(Date.now() - 60_000).toISOString()
  const { count } = await db.from('client_chat_messages').select('id', { count: 'exact', head: true })
    .eq('tenant_id', s.tenant).eq('author_id', s.user).gte('created_at', since)
  if ((count ?? 0) >= 20) throw fail('Está a enviar mensagens demasiado depressa. Aguarde um momento.', 429)
  const meta = ctx!.user.user_metadata ?? {}
  const author = String(meta.full_name || meta.name || ctx!.user.email?.split('@')[0] || (s.fromClient ? 'Cliente' : 'Linke')).slice(0, 120)
  const row = { tenant_id: s.tenant, client_id: s.client, from_client: s.fromClient, author_id: s.user, author_name: author, body, request_id: input.requestId }
  const { data, error } = await db.from('client_chat_messages').insert(row).select(COLUMNS).single()
  if (!error) return data
  if (error.code !== '23505') throw fail('Não foi possível enviar a mensagem. Tente novamente.')
  // Retry of a message that was already saved.
  const { data: prior } = await db.from('client_chat_messages').select(COLUMNS)
    .eq('tenant_id', s.tenant).eq('author_id', s.user).eq('request_id', input.requestId).maybeSingle()
  if (!prior) throw fail('Não foi possível enviar a mensagem. Tente novamente.')
  return prior
}
