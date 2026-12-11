# Transportadoras e lojas online
Atualizado: 2026-12-11.

## Transportadoras
- **CTT Expresso**: integração oficial via SOAP API (guias, etiquetas, recolhas, tracking).
- **Correos Express**: guias, recolhas e hora-limite de recolha.
- Credenciais das transportadoras em Configuração › Webservices (permissão Integrações). A ligação à **Moloni** é em Faturação › Configuração, não em Webservices. O Linko Ops nunca lê credenciais.

## Lojas online (Shopify e WooCommerce)
- Cada loja fica ligada a um cliente. As encomendas são importadas e o TMS atualiza o estado/tracking na loja.
- A importação de encomendas é lançada pelo cliente no portal (não há importação automática). Problema = última importação com erro, ou erro ao atualizar a encomenda na loja. Uma loja sem importar há dias pode ser normal.
- Erros ao atualizar encomendas na loja ficam em client_ecommerce_fulfillment_sync.
- Encomendas pagas na entrega são reconhecidas como cobrança (valor = total da encomenda).
