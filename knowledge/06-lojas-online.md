# Lojas online (Lojas & Webservices e Encomendas Web)
Atualizado: 2026-12-10

Ligando a loja online ao TMS, as encomendas entram em **Encomendas Web** com morada, contactos, artigos e peso, prontas para gerar a guia sem escrever moradas. Plataformas suportadas: **Shopify**, **WooCommerce (WordPress)** e **Linke Store**.

## Dia a dia
- Em **Lojas & Webservices**, no cartão da loja, use **Sincronizar** (ou **Sincronizar Todas**) para importar as encomendas novas.
- As encomendas aparecem em **Encomendas Web**; abra uma para criar a guia com os dados preenchidos.
- Com a opção **"Atualizar automaticamente a encomenda para 'Concluída' na loja e enviar tracking ao emitir guia no TMS"** ligada, ao emitir a guia o TMS marca a encomenda como enviada na loja e grava o código de rastreio.
- Para mudar credenciais: **Editar** no cartão da loja. Para desligar: ícone do caixote do lixo.

## Shopify
Desde 1 de janeiro de 2026 a Shopify já não permite criar "apps personalizadas" no painel da loja (tokens shpat_). A ligação faz-se com uma app no **Dev Dashboard** da Shopify, com **Client ID** e **Client Secret**.
1. No admin da Shopify, com a conta **proprietária** da loja: **Settings > Apps > Develop apps** > **Build apps in Dev Dashboard** (ou abrir dev.shopify.com/dashboard).
2. **Create app** > **Start from Dev Dashboard** > nome "Linke TMS" > **Create**.
3. Criar a versão: **App URL** fica o valor por defeito; **Webhooks API Version** a mais recente; em **Scopes** escolher as 4 permissões: read_orders, write_orders, read_merchant_managed_fulfillment_orders, write_merchant_managed_fulfillment_orders. Clicar em **Release**.
4. **Install app** (cartão Installs) e escolher a loja.
5. Em **Settings** da app, copiar o **Client ID** e o **Client secret**.
6. No TMS: **Lojas & Webservices** > **Configurar Shopify**; preencher **Nome da Loja no TMS**, **Domínio da Loja Shopify** (o domínio …myshopify.com, sem https://; o domínio próprio não serve), **Client ID**, **Client Secret**; **Testar Ligação**; **Gravar e Conectar**.

Erros Shopify:
- "a app não pertence à mesma organização que a loja" (shop_not_permitted): a app foi criada com outra conta (ex.: de uma agência). Criar a app com a conta proprietária da loja e instalá-la nessa loja.
- "Client ID ou Client Secret inválidos, ou a app ainda não foi instalada nesta loja": copiar de novo os valores e confirmar que a app está instalada.
- "Loja não encontrada" / "Indique o domínio .myshopify.com": usar o domínio exato …myshopify.com (está em Definições > Domínios na Shopify).
- "faltam permissões na app": criar nova versão com as 4 permissões, **Release** e aprovar a atualização na loja.
- Sem as permissões de fulfillment o TMS importa encomendas mas não devolve o tracking.
- Lojas ligadas antes de 2026 com token shpat_ continuam a funcionar; mudar para Client ID/Secret é opcional.

## WooCommerce (WordPress)
Requisitos: loja com HTTPS válido; utilizador Administrador ou Gestor de loja; **Ligações permanentes** diferentes de "Simples" (Definições > Ligações permanentes).
1. No WordPress: **WooCommerce > Definições > Avançado > API REST** > **Adicionar chave**.
2. Descrição "Linke TMS"; Utilizador administrador; Permissões **Ler/Escrever**; **Gerar chave da API**.
3. Copiar a **Consumer key** (começa por ck_) e a **Consumer secret** (começa por cs_). A Consumer secret só aparece uma vez.
4. No TMS: **Lojas & Webservices** > **Configurar WooCommerce**; preencher **Nome da Loja no TMS**, **URL da Loja Online** (ex.: https://minhaloja.pt), **Consumer Key**, **Consumer Secret**; **Testar Ligação**; **Gravar e Conectar**. Se colar as duas chaves juntas ou trocadas, o TMS separa-as.

Importa encomendas com estado **Em processamento** ou **Pagamento pendente** (outras, como "Em espera", não entram). Ao emitir a guia, a encomenda passa a **Concluída** e o código de rastreio fica gravado (aparece no email ao cliente se a loja usar a extensão Shipment Tracking).

Erros WooCommerce:
- HTTP 401 / "Consumer key is invalid": chave errada, incompleta ou revogada, ou utilizador sem acesso. Criar chave nova com um Administrador.
- HTTP 404 / "rest_no_route": ligações permanentes em "Simples", WooCommerce desativado ou endereço errado (usar o endereço principal, sem /loja ou /wp-admin).
- HTTP 403: plugin de segurança, Cloudflare ou alojamento a bloquear a API REST; permitir /wp-json/wc/.
- Erro ao atualizar tracking (401/403): chave só de leitura; criar chave **Ler/Escrever**.
- Erro de certificado: a loja precisa de HTTPS válido.

## Segurança
Client Secret e Consumer Secret são como palavras-passe: colar apenas no TMS. Para cortar o acesso: desligar a loja no TMS e desinstalar a app (Shopify) ou revogar a chave (WooCommerce).
