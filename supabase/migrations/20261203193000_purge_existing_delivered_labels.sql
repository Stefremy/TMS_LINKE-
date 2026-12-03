-- One-off: 20261127130000_delete_delivered_labels.sql only cleans shipments delivered after it is installed.
-- Strip the labels already stored for shipments delivered before that. Irreversible; acceptance certificates are kept.
UPDATE public.audit_log a SET details = public.strip_label_data(a.details)
  FROM public.shipments s
  WHERE a.action = 'shipment_data' AND s.tenant_id = a.tenant_id AND s.id::text = a.details->>'id' AND s.status = 'entregue'
    AND a.details ?| ARRAY['ctt_label_base64','carrier_label_base64','labelBase64','label_base64','carrier_labels','ctt_documents','rawResponse'];

UPDATE public.wallet_reservations w SET result = public.strip_label_data(w.result)
  FROM public.shipments s
  WHERE w.shipment_id = s.id AND w.tenant_id = s.tenant_id AND s.status = 'entregue' AND w.result IS NOT NULL;
