# Faturação e Moloni
Atualizado: 2026-12-11.

- Documentos fiscais são emitidos no **Moloni**; o TMS guarda-os em audit_log (billing_statement, custom_invoice, credit_note).
- Contas correntes: no fecho de cada período é emitida a fatura Moloni e enviada por email com o extrato detalhado. A fatura fica pendente de pagamento, com a opção **Emitir Recibo**. Com a emissão automática desligada, a equipa emite à mão.
- **Fatura vencida (em atraso)**: data de vencimento anterior a hoje e ainda não paga. Valores em dívida são **sem IVA**, já descontadas notas de crédito e pagamentos parciais.
- Notas de crédito ficam associadas à fatura original.
- Indemnizações: valor a devolver por envio perdido ou danificado, sem IVA; nota de crédito Moloni (rappel) opcional; fica «Por pagar» até registar transferência ou compensação.
- A ligação Moloni é mantida viva por um cron diário (moloni-keepalive). Se cair, volta a ligar em Faturação › Configuração.
- Margem por cliente (Linko Ops) = preço de venda − custo de compra registado no envio, sem IVA.
- Semáforo de saúde dos clientes (Linko Ops): vermelho, amarelo ou verde conforme parou de enviar, queda de envios, faturas em atraso, devoluções/incidências e margem baixa.
