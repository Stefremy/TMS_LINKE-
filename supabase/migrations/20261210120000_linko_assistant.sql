-- Linko, the AI assistant of the Área do Cliente: conversations, messages, ratings and token usage.
-- Browser roles never touch these tables; /api/assistente authorizes each request and uses the service role.
BEGIN;
CREATE TABLE IF NOT EXISTS public.assistant_conversations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  client_id uuid NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  handed_off_at timestamptz, -- the client pressed "Falar com a equipa"
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS assistant_conversations_recent_idx ON public.assistant_conversations (tenant_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS public.assistant_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  conversation_id uuid NOT NULL REFERENCES public.assistant_conversations(id) ON DELETE CASCADE,
  client_id uuid NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  role text NOT NULL CHECK (role IN ('user', 'assistant')),
  body text NOT NULL CHECK (char_length(btrim(body)) BETWEEN 1 AND 8000),
  rating smallint CHECK (rating IN (-1, 1)),
  model text,
  input_tokens integer,
  output_tokens integer,
  cache_read_tokens integer,
  cache_write_tokens integer,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS assistant_messages_conversation_idx ON public.assistant_messages (conversation_id, created_at DESC);
-- Daily limit: questions per user in the last 24 hours.
CREATE INDEX IF NOT EXISTS assistant_messages_user_questions_idx ON public.assistant_messages (tenant_id, user_id, created_at DESC) WHERE role = 'user';
-- Weekly review of thumbs-down answers.
CREATE INDEX IF NOT EXISTS assistant_messages_rated_idx ON public.assistant_messages (tenant_id, created_at DESC) WHERE rating IS NOT NULL;

ALTER TABLE public.assistant_conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.assistant_messages ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.assistant_conversations FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.assistant_messages FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.assistant_conversations TO service_role;
GRANT ALL ON public.assistant_messages TO service_role;
COMMIT;
