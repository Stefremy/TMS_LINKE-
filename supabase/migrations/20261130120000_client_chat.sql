-- Live chat between each store (Área do Cliente) and the Linke ops team.
-- Browser roles never touch it; /api/client-chat authorizes and uses the service role.
BEGIN;
CREATE TABLE IF NOT EXISTS public.client_chat_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  client_id uuid NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  from_client boolean NOT NULL,
  author_id uuid NOT NULL,
  author_name text NOT NULL CHECK (char_length(author_name) BETWEEN 1 AND 120),
  body text NOT NULL CHECK (char_length(btrim(body)) BETWEEN 1 AND 4000),
  request_id uuid NOT NULL,
  read_at timestamptz, -- read by the other side (ops for client messages, the store for ops replies)
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (tenant_id, author_id, request_id)
);
CREATE INDEX IF NOT EXISTS client_chat_thread_idx ON public.client_chat_messages (tenant_id, client_id, created_at DESC);
CREATE INDEX IF NOT EXISTS client_chat_unread_idx ON public.client_chat_messages (tenant_id, client_id, from_client) WHERE read_at IS NULL;
ALTER TABLE public.client_chat_messages ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.client_chat_messages FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.client_chat_messages TO service_role;

-- One row per store conversation, most recent first, for the ops inbox.
CREATE OR REPLACE FUNCTION public.client_chat_inbox(p_tenant uuid)
RETURNS TABLE (client_id uuid, last_body text, last_at timestamptz, last_from_client boolean, unread bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT * FROM (
    SELECT DISTINCT ON (m.client_id) m.client_id, m.body, m.created_at, m.from_client,
      (SELECT count(*) FROM public.client_chat_messages u
        WHERE u.tenant_id = p_tenant AND u.client_id = m.client_id AND u.from_client AND u.read_at IS NULL)
    FROM public.client_chat_messages m
    WHERE m.tenant_id = p_tenant
    ORDER BY m.client_id, m.created_at DESC
  ) t ORDER BY t.created_at DESC LIMIT 200
$$;
REVOKE ALL ON FUNCTION public.client_chat_inbox(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.client_chat_inbox(uuid) TO service_role;
COMMIT;
