-- Linko Ops: the AI assistant of the internal /ops panel (admins only for now).
-- Separate from the client Linko tables: no client, its own daily limit, budget and retention.
-- Browser roles never touch these tables; /api/ops/assistente authorizes each request and uses the service role.
BEGIN;
CREATE TABLE IF NOT EXISTS public.ops_assistant_conversations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  user_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS ops_assistant_conversations_recent_idx ON public.ops_assistant_conversations (tenant_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS public.ops_assistant_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  conversation_id uuid NOT NULL REFERENCES public.ops_assistant_conversations(id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  role text NOT NULL CHECK (role IN ('user', 'assistant')),
  body text NOT NULL CHECK (char_length(btrim(body)) BETWEEN 1 AND 12000),
  rating smallint CHECK (rating IN (-1, 1)),
  model text,
  input_tokens integer,
  output_tokens integer,
  cache_read_tokens integer,
  cache_write_tokens integer,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS ops_assistant_messages_conversation_idx ON public.ops_assistant_messages (conversation_id, created_at DESC);
CREATE INDEX IF NOT EXISTS ops_assistant_messages_user_questions_idx ON public.ops_assistant_messages (tenant_id, user_id, created_at DESC) WHERE role = 'user';
CREATE INDEX IF NOT EXISTS ops_assistant_messages_usage_idx ON public.ops_assistant_messages (tenant_id, created_at) WHERE role = 'assistant';

ALTER TABLE public.ops_assistant_conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ops_assistant_messages ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ops_assistant_conversations FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.ops_assistant_messages FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.ops_assistant_conversations TO service_role;
GRANT ALL ON public.ops_assistant_messages TO service_role;
COMMIT;
