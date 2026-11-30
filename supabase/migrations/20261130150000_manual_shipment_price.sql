-- OPS manual freight price adjustment (complaints, carrier issues, goodwill).
-- Wallet balances derive from shipments.sell_price, so pay-as-you-go balances follow automatically;
-- conta-corrente shipments are invoiced with the new price. Invoiced shipments are never changed.
BEGIN;
CREATE INDEX IF NOT EXISTS shipment_price_adjustment_lookup ON public.audit_log(tenant_id,(details->>'shipment_id'),created_at DESC) WHERE action='shipment_price_adjustment';

-- Same rule as apply_carrier_weight_adjustment: invoiced, claimed, cancelled or draft shipments keep their price.
CREATE OR REPLACE FUNCTION public.shipment_price_locked(p_tenant uuid,p_shipment uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT NOT EXISTS(SELECT 1 FROM public.shipments s WHERE s.tenant_id=p_tenant AND s.id=p_shipment)
    OR EXISTS(SELECT 1 FROM public.shipments s WHERE s.tenant_id=p_tenant AND s.id=p_shipment
      AND (COALESCE(to_jsonb(s)->>'billing_statement_id','')<>'' OR lower(s.status::text) IN ('rascunho','draft','anulado','cancelado','cancelled','canceled')))
    OR EXISTS(SELECT 1 FROM public.billing_emission_claims c WHERE c.tenant_id=p_tenant AND c.shipment_id=p_shipment)
    OR EXISTS(SELECT 1 FROM public.audit_log a WHERE a.tenant_id=p_tenant AND a.action IN ('billing_statement','period_statement')
      AND (COALESCE(a.details->'shipment_ids','[]'::jsonb)?p_shipment::text
        OR EXISTS(SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(a.details->'shipments')='array' THEN a.details->'shipments' ELSE '[]'::jsonb END) item WHERE item->>'id'=p_shipment::text)))
$$;

-- p_plan: {price, basePrice, fuelAmount, reason, userId, userName, notify}. price must equal base + fuel + recorded supplements.
CREATE OR REPLACE FUNCTION public.apply_manual_shipment_price(p_tenant uuid,p_client uuid,p_shipment uuid,p_expected_price numeric,p_plan jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE s public.shipments; snapshot public.audit_log; k text; amount numeric; next_price numeric; next_base numeric; next_fuel numeric;
  special numeric:=0; has_split boolean; prev_base numeric; adj_id text; ref text; msg_title text; msg_body text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('period:'||p_tenant::text||':'||p_client::text,0));
  PERFORM 1 FROM public.clients WHERE tenant_id=p_tenant AND id=p_client FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Invalid client scope'; END IF;
  SELECT * INTO s FROM public.shipments WHERE tenant_id=p_tenant AND client_id=p_client AND id=p_shipment FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Invalid shipment scope'; END IF;
  IF s.sell_price IS DISTINCT FROM p_expected_price THEN RETURN '{"status":"changed"}'; END IF;
  IF public.shipment_price_locked(p_tenant,p_shipment) THEN RETURN '{"status":"locked"}'; END IF;
  FOREACH k IN ARRAY ARRAY['price','basePrice','fuelAmount'] LOOP
    IF jsonb_typeof(p_plan->k) IS DISTINCT FROM 'number' THEN RAISE EXCEPTION 'Invalid adjustment amount'; END IF;
    amount:=(p_plan->>k)::numeric;
    IF amount::text IN ('NaN','Infinity','-Infinity') OR amount<0 OR amount<>round(amount,2) OR amount>99999 THEN RAISE EXCEPTION 'Invalid adjustment amount'; END IF;
  END LOOP;
  IF length(btrim(COALESCE(p_plan->>'reason','')))<3 OR length(p_plan->>'reason')>500 THEN RAISE EXCEPTION 'Invalid reason'; END IF;
  next_price:=(p_plan->>'price')::numeric; next_base:=(p_plan->>'basePrice')::numeric; next_fuel:=(p_plan->>'fuelAmount')::numeric;
  IF next_price=s.sell_price THEN RETURN '{"status":"unchanged"}'; END IF;
  SELECT * INTO snapshot FROM public.audit_log WHERE tenant_id=p_tenant AND action='shipment_data' AND details->>'id'=p_shipment::text
    ORDER BY created_at DESC,id DESC LIMIT 1;
  -- The recorded split only counts when it still matches the current price (same rule as invoicing).
  has_split:=snapshot.id IS NOT NULL AND snapshot.details->>'client_id'=p_client::text AND (snapshot.details->>'sell_price')::numeric=s.sell_price;
  IF has_split THEN
    special:=COALESCE((snapshot.details->>'special_fees_amount')::numeric,0);
    prev_base:=COALESCE((snapshot.details->>'base_price')::numeric,s.sell_price-COALESCE((snapshot.details->>'fuel_tax_amount')::numeric,0)-special);
  ELSE
    prev_base:=s.sell_price;
  END IF;
  IF next_base+next_fuel+special<>next_price THEN RAISE EXCEPTION 'Adjustment total mismatch'; END IF;
  UPDATE public.shipments SET sell_price=next_price WHERE tenant_id=p_tenant AND id=p_shipment;
  IF snapshot.id IS NOT NULL AND snapshot.details->>'client_id'=p_client::text THEN
    -- Dropping weight_pricing_basis stops automatic weight repricing from overwriting the manual price.
    INSERT INTO public.audit_log(tenant_id,action,details,created_at) VALUES(p_tenant,'shipment_data',
      (snapshot.details-'weight_pricing_basis')||jsonb_build_object('sell_price',next_price,'base_price',next_base,'fuel_tax_amount',next_fuel,
        'special_fees_amount',special,'special_fees_description',CASE WHEN has_split THEN snapshot.details->'special_fees_description' ELSE 'null'::jsonb END,
        'manual_price_adjusted_at',clock_timestamp()),clock_timestamp());
  END IF;
  INSERT INTO public.audit_log(tenant_id,action,details,created_at) VALUES(p_tenant,'shipment_price_adjustment',
    jsonb_build_object('shipment_id',p_shipment,'client_id',p_client,'previousPrice',s.sell_price,'price',next_price,
      'difference',next_price-s.sell_price,'previousBasePrice',prev_base,'basePrice',next_base,'fuelAmount',next_fuel,
      'reason',btrim(p_plan->>'reason'),'user_id',p_plan->>'userId','user_name',p_plan->>'userName',
      'notified',COALESCE((p_plan->>'notify')::boolean,false),'applied_at',clock_timestamp()),clock_timestamp()) RETURNING id::text INTO adj_id;
  -- Optional notice in the client's Área do Cliente > Mensagens (internal reason is never shown).
  IF COALESCE((p_plan->>'notify')::boolean,false) THEN
    ref:=COALESCE(NULLIF(s.tracking_number,''),NULLIF(s.carrier_tracking_number,''),p_shipment::text);
    msg_title:=left('Preço do envio '||ref||' ajustado',160);
    msg_body:='Ajustámos o preço do envio '||ref||' de '||replace(to_char(s.sell_price,'FM999999990.00'),'.',',')||' € para '
      ||replace(to_char(next_price,'FM999999990.00'),'.',',')||' € (s/ IVA). Pode consultar o detalhe em Envios.';
    IF to_regclass('public.client_messages') IS NOT NULL THEN
      EXECUTE 'INSERT INTO public.client_messages(tenant_id,client_id,source_key,kind,title,body,section,reference) VALUES($1,$2,$3,''info'',$4,$5,''envios'',$6) ON CONFLICT DO NOTHING'
        USING p_tenant,p_client,'price:'||adj_id,msg_title,msg_body,ref;
    ELSE -- same audit_log fallback the portal inbox reads when client_messages is not installed
      INSERT INTO public.audit_log(tenant_id,action,details,created_at) VALUES(p_tenant,'client_message',jsonb_build_object('id',gen_random_uuid(),
        'client_id',p_client,'source_key','price:'||adj_id,'kind','info','title',msg_title,'body',msg_body,'section','envios',
        'reference',ref,'created_at',clock_timestamp()),clock_timestamp());
    END IF;
  END IF;
  RETURN jsonb_build_object('status','adjusted','price',next_price,'difference',next_price-s.sell_price);
END $$;
REVOKE ALL ON FUNCTION public.shipment_price_locked(uuid,uuid),public.apply_manual_shipment_price(uuid,uuid,uuid,numeric,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.shipment_price_locked(uuid,uuid),public.apply_manual_shipment_price(uuid,uuid,uuid,numeric,jsonb) TO service_role;
COMMIT;
