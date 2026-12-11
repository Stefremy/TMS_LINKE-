# Permissões e Linko Ops
Atualizado: 2026-12-11.

- Permissões da equipa em Configuração › Permissões (só administradores): Envios, Recolhas, Clientes, Suporte, Faturação, Transportadoras, Integrações, Salários, Relatórios, Documentos, caixas de correio.
- **Linko Ops**: definições em Configuração › Linko (secção Linko Ops). Nesta versão, só administradores. Com «Equipa», cada ferramenta exige a permissão Ops correspondente; «Consultar dados» exige Acesso Total.
- O Linko Ops só lê dados. Para três ações prepara um cartão e é a pessoa que confirma:
  - **Email de cobrança** de faturas em atraso: rascunho editável, enviado de geral@linke.pt para o email de faturação do cliente quando alguém carrega em Enviar (permissão Faturação). Fica registado (linko_ops_overdue_reminder). O email lista as faturas e datas, sem valores, porque os valores no TMS são sem IVA.
  - **Agendar recolha**: abre Envios › Recolhas com o pedido preenchido; o operador confirma pesos e medidas e carrega em Agendar.
  - **Marcar envio parado como Incidência**: muda o estado para Incidência com o motivo, e o envio passa a aparecer em Incidências (permissão Envios).
- O Linko Ops lê o Calendário da equipa (eventos, férias, consultas) e os feriados nacionais; não cria nem altera eventos: isso faz-se na página Calendário.
- Cada chamada de ferramenta fica registada no audit_log (ops_linko_tool).
- Resumo diário: às 9:00 (dias úteis) no canal geral do chat da equipa, se ligado. Email só depois de aprovado.
- Os dados ficam sempre filtrados pela empresa (tenant) e sem colunas secretas (tokens, passwords, chaves, IBAN).
