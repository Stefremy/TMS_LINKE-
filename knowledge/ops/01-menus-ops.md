# Menus e páginas do Ops
Atualizado: 2026-12-11. Acesso por página definido em lib/auth/permissions.ts (OPS_ACCESS_RULES). Administradores veem tudo.

## Envios
- **Envios** (/ops/envios): lista de guias. Permissão: Envios ou Suporte.
- **Novo envio** (/ops/envios/novo): criar guia CTT ou Correos Express para um cliente. Permissão: Envios.
- **Recolhas** (/ops/envios/recolhas): pedidos de recolha dos clientes e recolhas CTT. Botão **Agendar** envia o pedido à transportadora. Permissão: Recolhas.
- **Cotações** (/ops/envios/cotacoes): preços e pedidos de cotação internacional.
- **Mapas** (/ops/envios/mapas): não tem página própria; abre o Tracking.
- **Rastreabilidade** (/ops/envios/rastreabilidade) e **Tracking** (/ops/tracking): histórico de eventos da transportadora.
- Operacional, Tarefas: em desenvolvimento.

## Incidências e comunicações
- **Incidências** (/ops/incidencias): envios que precisam de atenção, motivo, histórico e ações.
- **Comunicações** (/ops/comunicacoes): chat com clientes e WhatsApp (registos em whatsapp_logs).
- **Mensagens** (/ops/mensagens): avisos e mensagens para clientes.

## Entidades
Clientes (/ops/entidades/clientes), Destinatários, Pontos Pickup, Fornecedores, Colaboradores (só administradores).

## Faturação (permissão Faturação & Contas Correntes)
- **Contas correntes** (/ops/faturacao/contas-corrente): fecho de período, emissão de faturas Moloni, recibos, faturas personalizadas.
- **Estatística** (/ops/faturacao/estatistica): totais sem IVA, faturas pagas, em aberto e vencidas.
- **Notas de crédito**, **Indemnizações** (envios perdidos ou danificados), **Faturação personalizada**. Terceiros: em desenvolvimento.

## Tesouraria (permissão Faturação; Salários tem permissão própria)
- **Reembolsos** (/ops/tesouraria/reembolsos): cobranças entregues → cruzamento CTT → disponível por loja → pagamento ao cliente.
- **Reconciliação** (/ops/tesouraria/reconciliacao): importa o Excel da transportadora e cruza pesos e valores.
- Movimentos, SEPA, Cartões, Ajudas de custo, Salários. Portes: em desenvolvimento.

## Outros
Relatórios (permissão Relatórios), Integrações (permissão Integrações), Configuração (só administradores, com exceções por permissão: faturação, serviços, preços, taxas, combustível, zonas, transportadoras, webservices), Documentos, Calendário, Chat da equipa, Mail.
