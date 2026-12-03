-- Clients could read whole shipment rows through the Data API, buy_price (Linke's carrier cost) included.
-- The portal reads shipments and packages only on the server with the service role, so these policies served nothing.
DROP POLICY IF EXISTS "Clients can view their own shipments" ON public.shipments;
DROP POLICY IF EXISTS "Clients can view their own packages" ON public.packages;
