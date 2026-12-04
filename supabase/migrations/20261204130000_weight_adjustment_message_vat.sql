-- Weight adjustment message, short: «O envio LTK… foi ajustado para 4,03 € + IVA (−0,80 €).» (no VAT added when the
-- shipment is VAT-exempt). Same function as 20261203170000 otherwise; only new messages change.
BEGIN;

CREATE OR REPLACE FUNCTION public.notify_client_system_event() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE c uuid; k text; title text; body text; section text; ref text; kind text; info jsonb; old_info jsonb; last_receipt jsonb; fresh boolean:=true;
  pct numeric; d numeric; eur text:='FM999999990.00';
BEGIN
 IF TG_TABLE_NAME='client_transactions' THEN
  IF NEW.status<>'paid' OR NEW.credited_at IS NULL OR NEW.amount<=0 OR NEW.amount::text IN ('NaN','Infinity','-Infinity') THEN RETURN NEW; END IF;
  c:=NEW.client_id; k:='payment:'||NEW.id::text; kind:='payment'; title:='Carregamento confirmado'; section:='carregamentos';
  body:='O carregamento de '||replace(NEW.amount::text,'.',',')||' € foi confirmado e creditado na sua conta.';
 ELSIF TG_TABLE_NAME='shipments' THEN
  IF NEW.status::text<>'incidencia' THEN RETURN NEW; END IF;
  IF TG_OP='UPDATE' AND OLD.status IS NOT DISTINCT FROM NEW.status AND OLD.ops_substatus IS NOT DISTINCT FROM NEW.ops_substatus THEN RETURN NEW; END IF;
  c:=NEW.client_id; ref:=COALESCE(NEW.tracking_number,NEW.carrier_tracking_number,NEW.id::text);
  k:='incident:'||NEW.id::text||':'||md5(COALESCE(NEW.ops_substatus,'')||COALESCE(NEW.updated_at::text,''));kind:='incident';title:='Incidência no envio '||ref;section:='envios';
  body:='Foi comunicada uma incidência no envio '||ref||'. Consulte o histórico do envio para acompanhar a situação.';
 ELSE
  info:=NEW.details;
  IF TG_OP='UPDATE' THEN old_info:=OLD.details; END IF;
  IF NEW.action='shipment_weight_adjustment' THEN
   SELECT client_id,COALESCE(tracking_number,carrier_tracking_number,id::text) INTO c,ref FROM public.shipments WHERE tenant_id=NEW.tenant_id AND id::text=info->>'shipment_id' AND client_id::text=info->>'client_id';
   IF c IS NULL THEN RETURN NEW; END IF;
   k:='weight:'||NEW.id::text;kind:='weight';title:='Ajuste de escalão por peso';section:='envios';
   -- Short on purpose: the shipment and its new price. A malformed value never drops the message.
   d:=CASE WHEN COALESCE(info->>'difference','')~'^-?[0-9]+(\.[0-9]+)?$' THEN (info->>'difference')::numeric END;
   pct:=CASE WHEN COALESCE(info->>'vatPct','')~'^[0-9]+(\.[0-9]+)?$' THEN (info->>'vatPct')::numeric END;
   body:='O envio '||ref||' foi ajustado para '
    ||CASE WHEN COALESCE(info->>'price','')~'^[0-9]+(\.[0-9]+)?$' THEN replace(to_char((info->>'price')::numeric,eur),'.',',')||' €'||CASE WHEN pct=0 THEN '' ELSE ' + IVA' END
      ELSE 'um novo preço' END
    -- Change from the initial price, same basis as the price shown (before VAT).
    ||CASE WHEN d IS NULL OR d=0 THEN '' ELSE ' ('||CASE WHEN d<0 THEN '−' ELSE '+' END||replace(to_char(abs(d),eur),'.',',')||' €)' END||'.';
  ELSIF NEW.action IN ('billing_statement','custom_invoice') THEN
   IF COALESCE(info->>'moloni_document_id','')!~'^[1-9][0-9]*$' OR COALESCE(info->>'is_pro_forma','false')='true' THEN RETURN NEW; END IF;
   -- Custom invoices of people outside the client list have no client, hence no inbox.
   IF COALESCE(info->>'client_id','')!~'^[0-9a-fA-F-]{36}$' THEN RETURN NEW; END IF;
   c:=(info->>'client_id')::uuid;ref:=COALESCE(info->>'moloni_document_number',info->>'invoice_number',info->>'statement_number','');section:='faturas';
   IF jsonb_typeof(info->'receipts')='array' AND jsonb_array_length(info->'receipts')>0 THEN last_receipt:=info->'receipts'->-1; END IF;
   IF COALESCE(info->>'moloni_receipt_id','')~'^[1-9][0-9]*$' THEN
    k:='receipt:'||(info->>'moloni_receipt_id');kind:='payment';fresh:=old_info->>'moloni_receipt_id' IS DISTINCT FROM info->>'moloni_receipt_id';title:='Pagamento registado';body:='O pagamento da fatura '||ref||' foi registado. O respetivo recibo está disponível em Faturas e Extratos.';
   ELSIF info->>'status'='partial' AND COALESCE(last_receipt->>'receipt_id','')~'^[1-9][0-9]*$' THEN
    -- One message per partial receipt: the key is the receipt itself.
    k:='receipt:'||(last_receipt->>'receipt_id');kind:='payment';fresh:=old_info->'receipts'->-1->>'receipt_id' IS DISTINCT FROM last_receipt->>'receipt_id';title:='Pagamento parcial registado';
    body:='Recebemos '||replace(to_char((last_receipt->>'amount')::numeric,'FM999999990.00'),'.',',')||' € referentes à fatura '||ref||'.'
     ||CASE WHEN COALESCE(info->>'remaining_gross','')~'^[0-9]+(\.[0-9]+)?$' THEN ' Fica em dívida '||replace(to_char((info->>'remaining_gross')::numeric,'FM999999990.00'),'.',',')||' €.' ELSE '' END
     ||' O recibo está disponível em Faturas e Extratos.';
   ELSIF NEW.action='billing_statement' THEN
    k:='invoice:'||(info->>'moloni_document_id');kind:='invoice';fresh:=old_info->>'moloni_document_id' IS DISTINCT FROM info->>'moloni_document_id';title:='Nova fatura disponível';body:='A fatura '||ref||' está disponível para consulta em Faturas e Extratos.';
   ELSE RETURN NEW;
   END IF;
  ELSIF NEW.action='credit_note' THEN
   IF info->>'state'<>'issued' OR COALESCE(info->>'client_id','')!~'^[0-9a-fA-F-]{36}$' THEN RETURN NEW; END IF;
   c:=(info->>'client_id')::uuid;ref:=COALESCE(info->>'number','NC');section:='faturas';
   k:='credit:'||NEW.id::text;kind:='invoice';fresh:=old_info->>'state' IS DISTINCT FROM 'issued';title:='Nota de crédito emitida';
   body:='Foi emitida a nota de crédito '||ref
    ||CASE WHEN COALESCE(info->>'total','')~'^[0-9]+(\.[0-9]+)?$' THEN ' de '||replace(to_char((info->>'total')::numeric,'FM999999990.00'),'.',',')||' €' ELSE '' END
    ||' sobre a fatura '||COALESCE(info->>'invoice_number','')||'.'
    ||CASE WHEN COALESCE(btrim(info->>'reason'),'')<>'' THEN ' Motivo: '||btrim(info->>'reason')||'.' ELSE '' END
    ||' Está disponível em Faturas e Extratos.';
  ELSE RETURN NEW;
  END IF;
 END IF;
 IF c IS NULL OR NOT EXISTS(SELECT 1 FROM public.clients WHERE id=c AND tenant_id=NEW.tenant_id) THEN RETURN NEW; END IF;
 IF NOT fresh THEN RETURN NEW; END IF;
 IF to_regclass('public.client_messages') IS NOT NULL THEN
  INSERT INTO public.client_messages(tenant_id,client_id,source_key,kind,title,body,section,reference)
  VALUES(NEW.tenant_id,c,k,kind,left(title,160),left(body,4000),section,ref) ON CONFLICT(tenant_id,client_id,source_key) DO NOTHING;
 -- Without the table the portal inbox reads audit_log rows action='client_message' (lib/client-messages/server.ts).
 ELSIF NOT EXISTS(SELECT 1 FROM public.audit_log WHERE tenant_id=NEW.tenant_id AND action='client_message' AND details->>'client_id'=c::text AND details->>'source_key'=k) THEN
  INSERT INTO public.audit_log(tenant_id,action,details) VALUES(NEW.tenant_id,'client_message',jsonb_build_object(
   'id',gen_random_uuid(),'client_id',c,'source_key',k,'kind',kind,'title',left(title,160),'body',left(body,4000),
   'section',section,'reference',ref,'created_at',now(),'sender_id',NULL));
 END IF;
 RETURN NEW;
EXCEPTION WHEN OTHERS THEN RAISE WARNING 'Client notification deferred: %',SQLSTATE; RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION public.notify_client_system_event() FROM PUBLIC,anon,authenticated;
COMMIT;
