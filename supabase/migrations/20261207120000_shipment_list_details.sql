-- Envios list: what the lists show or filter by beyond shipment_list_metadata (extras, COD, observações,
-- client reference). Same approach: latest snapshot per shipment, decompressed once. Read-only; additive.
CREATE OR REPLACE FUNCTION public.shipment_list_details(p_tenant uuid, p_ids text[])
RETURNS TABLE (shipment_id text, client_id text, recipient_country text, recipient_postal text, is_return jsonb, "isReturn" jsonb, driver_id text, driver_name text,
  observations text, client_reference text, special_fees_description text, cod_value jsonb, cod_amount jsonb, is_cod jsonb)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT i.id, m.client_id, m.recipient_country, m.recipient_postal, m.is_return, m."isReturn", m.driver_id, m.driver_name,
    m.observations, m.client_reference, m.special_fees_description, m.cod_value, m.cod_amount, m.is_cod
  FROM (SELECT DISTINCT unnest(p_ids) AS id) i
  CROSS JOIN LATERAL (
    SELECT a.details FROM public.audit_log a
    WHERE a.tenant_id = p_tenant AND a.action = 'shipment_data' AND a.details->>'id' = i.id
    ORDER BY a.created_at DESC, a.id DESC
    LIMIT 1
  ) latest
  CROSS JOIN LATERAL pg_catalog.jsonb_to_record(latest.details)
    AS m(client_id text, recipient_country text, recipient_postal text, is_return jsonb, "isReturn" jsonb, driver_id text, driver_name text,
      observations text, client_reference text, special_fees_description text, cod_value jsonb, cod_amount jsonb, is_cod jsonb)
$$;

REVOKE ALL ON FUNCTION public.shipment_list_details(uuid, text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.shipment_list_details(uuid, text[]) TO service_role;
