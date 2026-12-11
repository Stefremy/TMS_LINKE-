# Cobranças (COD), reembolsos e reconciliação
Atualizado: 2026-12-11.

## Reembolsos
- Fluxo: cobrança entregue → cruzamento com o Excel da CTT → disponível por loja → pagamento ao cliente.
- O Excel da transportadora é a fonte de confirmação; não existe confirmação bancária automática.
- O cliente pede o pagamento em Reembolsos (Solicitar). Prazo indicado aos clientes: até 5 dias úteis.

## Reconciliação
- Tesouraria › Reconciliação importa o ficheiro da transportadora e compara pesos e valores com o TMS.
- Diferenças de peso podem gerar **ajustes de peso/preço** no envio (registos shipment_weight_adjustment e shipment_price_adjustment no audit_log). Cada importação da reconciliação CTT fica em ctt_reconciliation_audit.
- Ilhas (Açores/Madeira) precisam de dimensões reais; guias em massa excluem-nas.
