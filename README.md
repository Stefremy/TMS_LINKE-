# Linke TMS

Aplicação Next.js com autenticação Supabase e dados no Postgres.

## Desenvolvimento

1. Copiar `.env.example` para `.env.local` e configurar as variáveis no ambiente local.
2. Executar `npm ci` e `npm run dev`.
3. Aplicar as migrações em `supabase/migrations` no projeto Supabase antes de publicar alterações de base de dados.

## Consultas de envios

`getShipmentsAction({ includeLabels: false })` lê as vistas `shipment_metadata` e `shipment_audit_metadata`, que retiram etiquetas PDF/ZPL e manifestos antes da transferência do Postgres. A área de cliente pede a etiqueta apenas ao imprimir ou descarregar. O código recorre às tabelas originais durante a instalação da migração; nessa fase a transferência da base de dados ainda não fica reduzida.

A migração `20260929120000_shipment_audit_metadata.sql` acrescenta a vista, a função de leitura individual da etiqueta e índices para as consultas de envios e clientes. Verificar no Supabase as métricas de egress, as consultas mais lentas e o plano de execução depois de aplicar a migração. A listagem continua a carregar todos os envios e deve ser paginada no servidor quando o volume crescer.

O rastreio público procura apenas códigos exatos e consulta no máximo um envio de cada origem. Não cria dados de demonstração. O endpoint `/api/test-providers` não aceita GET e só executa testes por POST para um administrador quando `ENABLE_PROVIDER_TESTS=true`.

## Webhook CTT

Configurar `CTT_WEBHOOK_SECRET` com um valor aleatório forte no ambiente de produção. O emissor do webhook tem de enviar `Authorization: Bearer <segredo>`. Sem o segredo e as variáveis Supabase, o endpoint responde 503. Se a origem CTT não suportar este cabeçalho, colocar um adaptador autenticado entre a origem e o endpoint antes de ativar esta integração.

## Verificação

`npx tsc --noEmit` verifica os tipos; `npm run build` verifica a compilação. `npm run lint` assinala problemas preexistentes que devem ser corrigidos por módulos.

`npm run test:security` executa testes isolados de autorização de PDFs financeiros e tarifação de envios, sem chamadas às integrações reais. Ver [alterações de segurança de 13-10-2026](docs/SECURITY_HARDENING_2026-10-13.md) para impacto, verificações antes do deploy e trabalho restante.

## Linko Ops (assistente interno da equipa)

Assistente só de leitura no painel `/ops`, através de `/api/ops/assistente`. Nesta versão, só administradores.

- **Ativar:** aplicar a migração `20261211150000_linko_ops.sql`; definir `ANTHROPIC_API_KEY_OPS` no Vercel (opcional: sem ela usa `ANTHROPIC_API_KEY`); ligar em Ops › Configurações › Linko › Linko Ops.
- **O que sabe:** `knowledge/ops/*.md` (nunca lido pelo Linko dos clientes) e as ferramentas em `lib/assistant/ops-tools.ts`. «Consultar dados» só lê as tabelas e colunas de `lib/assistant/ops-data.ts`, sempre com o `tenant_id` do utilizador e sem colunas secretas.
- **Registo:** cada chamada de ferramenta fica no `audit_log` (`ops_linko_tool`); conversas em `ops_assistant_conversations` e `ops_assistant_messages`.
- **Resumo diário:** `/api/cron/linko-ops-summary`, dias úteis às 9:00 (Lisboa), no canal geral do chat da equipa, só se ligado nas definições.

## Linko (assistente virtual da Área do Cliente)

O Linko responde a dúvidas dos clientes sobre o TMS com o Claude (modelo `claude-haiku-5-5`), através de `/api/assistente`.

- **Ativar:** aplicar a migração `20261210120000_linko_assistant.sql` e definir `ANTHROPIC_API_KEY` no Vercel. Opcionais: `ASSISTANT_MODEL` e `ASSISTANT_DAILY_LIMIT` (50 perguntas por utilizador em 24 horas, por defeito). Sem chave, o Linko responde que está indisponível.
- **O que sabe:** os ficheiros em `knowledge/` (ver `knowledge/README.md`). As regras de comportamento estão em `lib/assistant/persona.ts`. O Linko não tem acesso aos dados da conta do cliente.
- **Custos:** persona e conhecimento ficam em cache durante 1 hora; só são reenviadas as últimas 10 mensagens da conversa e cada resposta tem no máximo 700 tokens.
- **Rever:** as conversas ficam em `assistant_conversations` e `assistant_messages` (com 👍/👎 em `rating`, consumo de tokens e `handed_off_at` quando o cliente pede a equipa). Por exemplo, as respostas com 👎 da última semana:
  `select m.created_at, q.body as pergunta, m.body as resposta from assistant_messages m join lateral (select body from assistant_messages q where q.conversation_id = m.conversation_id and q.role = 'user' and q.created_at < m.created_at order by q.created_at desc limit 1) q on true where m.rating = -1 and m.created_at > now() - interval '7 days' order by m.created_at desc;`
- **Testes:** `npm run test:assistant`.
- **Animações:** `public/linko/` (feitas com Remotion a partir da mascote; WebM e MP4 de 360 px, mais imagens paradas para quem prefere menos movimento).
