# Estados dos envios
Atualizado: 2026-12-11. Fonte: enum shipment_status e lib/status-helpers.ts.

| Estado na base de dados | Mostrado como |
|---|---|
| rascunho | Rascunho |
| pendente, entrada_rede | Aguarda Entrada (criado, ainda sem leitura da transportadora) |
| recolhido | Em Trânsito |
| recolha | «Recolha» (sem rótulo próprio: o TMS mostra o nome do estado) |
| em_distribuicao | Em Distribuição |
| entregue | Entregue (ou Entregue (PUDO) quando entregue num ponto) |
| incidencia | Incidência |
| devolvido | Devolvido |
| cancelado | Anulado |
| aguarda_correcao | «Aguarda correcao» (sem rótulo próprio: o TMS mostra o nome do estado). Não há envios neste estado. |

- O tracking é sincronizado de 10 em 10 minutos entre as 5h e as 21h UTC (cron sync-tracking).
- «Parado» no Linko Ops = estado ativo sem atualização há mais de N dias (por defeito 4), só envios dos últimos 90 dias.
- O cliente não pode anular um envio: pede no suporte («Pedido de anulação do envio …») e a equipa trata.
