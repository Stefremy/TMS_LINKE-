-- These "Admin" policies allowed anyone with the public key to read, edit and create email templates.
-- The app reads and writes templates only on the server with the service role.
DROP POLICY IF EXISTS "Admin read" ON public.email_templates;
DROP POLICY IF EXISTS "Admin update" ON public.email_templates;
DROP POLICY IF EXISTS "Admin insert" ON public.email_templates;
