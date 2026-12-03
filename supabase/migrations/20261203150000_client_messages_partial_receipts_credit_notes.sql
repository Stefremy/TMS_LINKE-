-- Client inbox: also announce partial receipts (one message per receipt) and issued credit notes.
-- Same function as 20261023180000_client_messages.sql, extended; earlier messages and keys are unchanged.
-- Notification delivery still never rolls back the fiscal operation (see the EXCEPTION handler).
BEGIN;

CREATE OR REPLACE FUNCTION public.notify_client_system_event() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE c uuid; k text; title text; body text; section text; ref text; kind text; info jsonb; last_receipt jsonb;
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
  IF NEW.action='shipment_weight_adjustment' THEN
   SELECT client_id,COALESCE(tracking_number,carrier_tracking_number,id::text) INTO c,ref FROM public.shipments WHERE tenant_id=NEW.tenant_id AND id::text=info->>'shipment_id' AND client_id::text=info->>'client_id';
   IF c IS NULL THEN RETURN NEW; END IF;
   k:='weight:'||NEW.id::text;kind:='weight';title:='Ajuste de escalão por peso';section:='envios';
   body:='O peso de cobrança passou de '||COALESCE(info->>'previousWeightKg','—')||' kg para '||COALESCE(info->>'weightKg','—')||' kg. O preço passou de '||COALESCE(info->>'previousPrice','—')||' € para '||COALESCE(info->>'price','—')||' € (sem IVA). Diferença: '||COALESCE(info->>'difference','—')||' €.';
  ELSIF NEW.action IN ('billing_statement','custom_invoice') THEN
   IF COALESCE(info->>'moloni_document_id','')!~'^[1-9][0-9]*$' OR COALESCE(info->>'is_pro_forma','false')='true' THEN RETURN NEW; END IF;
   -- Custom invoices of people outside the client list have no client, hence no inbox.
   IF COALESCE(info->>'client_id','')!~'^[0-9a-fA-F-]{36}$' THEN RETURN NEW; END IF;
   c:=(info->>'client_id')::uuid;ref:=COALESCE(info->>'moloni_document_number',info->>'invoice_number',info->>'statement_number','');section:='faturas';
   IF jsonb_typeof(info->'receipts')='array' AND jsonb_array_length(info->'receipts')>0 THEN last_receipt:=info->'receipts'->-1; END IF;
   IF COALESCE(info->>'moloni_receipt_id','')~'^[1-9][0-9]*$' THEN
    k:='receipt:'||(info->>'moloni_receipt_id');kind:='payment';title:='Pagamento registado';body:='O pagamento da fatura '||ref||' foi registado. O respetivo recibo está disponível em Faturas e Extratos.';
   ELSIF info->>'status'='partial' AND COALESCE(last_receipt->>'receipt_id','')~'^[1-9][0-9]*$' THEN
    -- One message per partial receipt: the key is the receipt itself.
    k:='receipt:'||(last_receipt->>'receipt_id');kind:='payment';title:='Pagamento parcial registado';
    body:='Recebemos '||replace(to_char((last_receipt->>'amount')::numeric,'FM999999990.00'),'.',',')||' € referentes à fatura '||ref||'.'
     ||CASE WHEN COALESCE(info->>'remaining_gross','')~'^[0-9]+(\.[0-9]+)?$' THEN ' Fica em dívida '||replace(to_char((info->>'remaining_gross')::numeric,'FM999999990.00'),'.',',')||' €.' ELSE '' END
     ||' O recibo está disponível em Faturas e Extratos.';
   ELSIF NEW.action='billing_statement' THEN
    k:='invoice:'||(info->>'moloni_document_id');kind:='invoice';title:='Nova fatura disponível';body:='A fatura '||ref||' está disponível para consulta em Faturas e Extratos.';
   ELSE RETURN NEW;
   END IF;
  ELSIF NEW.action='credit_note' THEN
   IF info->>'state'<>'issued' OR COALESCE(info->>'client_id','')!~'^[0-9a-fA-F-]{36}$' THEN RETURN NEW; END IF;
   c:=(info->>'client_id')::uuid;ref:=COALESCE(info->>'number','NC');section:='faturas';
   k:='credit:'||NEW.id::text;kind:='invoice';title:='Nota de crédito emitida';
   body:='Foi emitida a nota de crédito '||ref
    ||CASE WHEN COALESCE(info->>'total','')~'^[0-9]+(\.[0-9]+)?$' THEN ' de '||replace(to_char((info->>'total')::numeric,'FM999999990.00'),'.',',')||' €' ELSE '' END
    ||' sobre a fatura '||COALESCE(info->>'invoice_number','')||'.'
    ||CASE WHEN COALESCE(btrim(info->>'reason'),'')<>'' THEN ' Motivo: '||btrim(info->>'reason')||'.' ELSE '' END
    ||' Está disponível em Faturas e Extratos.';
  ELSE RETURN NEW;
  END IF;
 END IF;
 IF c IS NULL OR NOT EXISTS(SELECT 1 FROM public.clients WHERE id=c AND tenant_id=NEW.tenant_id) THEN RETURN NEW; END IF;
 INSERT INTO public.client_messages(tenant_id,client_id,source_key,kind,title,body,section,reference)
 VALUES(NEW.tenant_id,c,k,kind,left(title,160),left(body,4000),section,ref) ON CONFLICT(tenant_id,client_id,source_key) DO NOTHING;
 RETURN NEW;
EXCEPTION WHEN OTHERS THEN RAISE WARNING 'Client notification deferred: %',SQLSTATE; RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS client_message_audit_event ON public.audit_log;
CREATE TRIGGER client_message_audit_event AFTER INSERT OR UPDATE ON public.audit_log FOR EACH ROW
 WHEN (NEW.action IN ('shipment_weight_adjustment','billing_statement','custom_invoice','credit_note')) EXECUTE FUNCTION public.notify_client_system_event();

REVOKE ALL ON FUNCTION public.notify_client_system_event() FROM PUBLIC,anon,authenticated;
COMMIT;
