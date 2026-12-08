# Garimpo
Site para produtos comissionados.

Vitrine de ofertas com Next.js App Router, React, Tailwind CSS e Firebase/Firestore. O catálogo é consultado no servidor, com busca por título e categoria e paginação de 24 produtos.

## Configuração

1. Crie um projeto no Firebase e habilite o Firestore Database.
2. Crie uma conta de serviço com acesso ao Firestore e configure o JSON integral como `FIREBASE_SERVICE_ACCOUNT_JSON` na Vercel e no `.env.local` para desenvolvimento. Não use prefixo `NEXT_PUBLIC_` nessa variável.
3. O catálogo usa a coleção `produtos`; o sincronizador cria documentos nessa coleção automaticamente.
4. A rotina do GitHub Actions em [`.github/workflows/sync-profile.yml`](./.github/workflows/sync-profile.yml) importa os produtos públicos do perfil e sincroniza os cupons da Méliuz a cada 5 minutos. Os links de produtos incluem o código de afiliado `matt_tool=51963698`.
5. Cadastre o conteúdo integral da conta de serviço Firebase em `FIREBASE_SERVICE_ACCOUNT_JSON` como secret do GitHub Actions. Crie um bot com o [@BotFather](https://t.me/BotFather), adicione-o ao grupo do Telegram com permissão para enviar mensagens e cadastre `TELEGRAM_BOT_TOKEN` e `TELEGRAM_CHAT_ID` como secrets do mesmo workflow.
6. Para publicar ofertas e cupons no Canal do WhatsApp, configure `WHATSAPP_API_URL` com o endpoint de envio de imagem compatível com Whapi.Cloud (por exemplo, `https://gate.whapi.cloud/messages/image`), `WHATSAPP_API_KEY` com o token Bearer e `WHATSAPP_CHANNEL_ID` com o ID do canal terminado em `@newsletter`. Cadastre os três como secrets do mesmo workflow. Produtos novos e produtos sem envio anterior são enfileirados no Firestore; cupons ativos também são enfileirados e enviados em mensagens de texto organizadas por loja, incluindo código, regras e links da loja e da Méliuz. Na primeira sincronização após esta integração, os cupons ativos já existentes são anunciados uma vez; os novos cupons são anunciados quando encontrados. O worker mantém intervalo entre mensagens e não republica itens já enviados. Falhas e respostas HTTP 429 permanecem pendentes para nova tentativa na próxima execução. A legenda dos produtos inclui preço promocional no formato De/Por quando houver o campo `preco_promocional` e cupom quando houver o campo `cupom`; o importador atual não extrai cupons vinculados a cada produto.
7. O sincronizador coloca produtos novos na fila do Telegram e os envia ao grupo; falhas ficam pendentes para nova tentativa na próxima execução. O primeiro sincronismo pode ser iniciado em **Actions → Sync Garimpo data → Run workflow**.
8. A conta de serviço e as chaves de API são usadas somente no servidor e nos sincronizadores. Nunca as exponha no navegador, no repositório ou em variáveis `NEXT_PUBLIC_*`.

## Cupons

A página [`/cupons`](./src/app/cupons/page.tsx) lê a coleção `cupons` do Firestore. O sincronizador consulta as páginas da Méliuz para Mercado Livre, Shopee e AliExpress a cada 5 minutos, atualiza os cupons encontrados e marca como inativos os que deixaram de aparecer em uma fonte consultada com sucesso. Se uma fonte falhar ou retornar uma página sem cupons reconhecíveis, os dados já existentes daquela loja são preservados. A Méliuz não informa datas confiáveis de vencimento para todos os cupons, e a fonte pode levar algum tempo para removê-los.

O sincronizador de produtos descobre as listas públicas do perfil e percorre todas as páginas de cada lista; não consegue ler produtos privados ou outros itens da conta. Para evitar sincronização parcial, uma falha ao carregar qualquer página interrompe a execução sem atualizar o Firestore. A rotina aceita até 20 páginas por lista e sinaliza quando o limite é excedido. Como o Mercado Livre não fornece um feed oficial para essas listas, a rotina interpreta a página pública e pode precisar de ajustes se o formato mudar ou o acesso automatizado for bloqueado. Em caso de erro, ela não apaga produtos já cadastrados. Verifique no painel de afiliados se o parâmetro `matt_tool` está atribuindo as comissões esperadas.

Para os disparos no WhatsApp, as miniaturas do Mercado Livre são convertidas para a variante de alta resolução do CDN (até 1200 × 1200). Isso também se aplica a ofertas que já estavam pendentes na fila; mensagens que já foram enviadas não são republicadas.

## Instagram

O workflow [`.github/workflows/publish-instagram.yml`](./.github/workflows/publish-instagram.yml) publica uma foto por produto da coleção `produtos`, incluindo o catálogo existente e os produtos novos. O primeiro ciclo enfileira o catálogo atual uma única vez. Para evitar excesso de publicações, envia no máximo um post a cada 30 minutos e consulta o limite vigente da conta pela API (o limite documentado atualmente é de 50 publicações em 24 horas). Um catálogo grande pode levar alguns dias para ser publicado por completo.

Para habilitar:

1. Use uma conta profissional do Instagram conectada a uma Página do Facebook e configure um app Meta com as permissões `instagram_basic`, `instagram_content_publish` e `pages_read_engagement`, conforme a [documentação de publicação do Instagram](https://developers.facebook.com/docs/instagram-platform/content-publishing/).
2. Em **Settings → Secrets and variables → Actions**, confirme que `FIREBASE_SERVICE_ACCOUNT_JSON` já está cadastrado e adicione `INSTAGRAM_ACCESS_TOKEN` e `INSTAGRAM_USER_ID` como secrets. O token deve ter permissão de publicação e permanecer válido.
3. Cadastre `INSTAGRAM_SITE_URL` como uma variável do repositório, com o domínio público atual do site. Opcionalmente, configure `INSTAGRAM_GRAPH_API_VERSION`; o padrão é `v27.0`.
4. O workflow roda a cada 30 minutos ou pode ser iniciado em **Actions → Publish Garimpo products to Instagram → Run workflow**.

As publicações usam imagens JPEG públicas em alta resolução e incluem a página do produto no site na legenda. Links em legendas do Instagram não são clicáveis; o visitante pode abrir o perfil/site ou copiar o endereço.

## Desenvolvimento

```powershell
npm run dev
```

Abra <http://localhost:3000>. Para validar alterações:

```powershell
npm run lint
npm run build
```

A página consulta o Firestore no servidor. A pesquisa normaliza acentos e filtra título e categoria; a paginação carrega 24 produtos por página. Como o Firestore não oferece busca textual nativa, a filtragem lê a coleção `produtos` antes de paginar; para catálogos grandes, use um serviço dedicado de busca.

Para testar a leitura da lista sem gravar no banco, execute no PowerShell:

```powershell
$env:MELI_AFFILIATE_TOOL = "51963698"
npm run sync:profile -- --dry-run
```

Para testar a leitura dos cupons sem gravar no banco:

```powershell
npm run sync:coupons -- --dry-run
```

Para sincronizar os cupons manualmente, execute `npm run sync:coupons`. O comando
lê a credencial de `.env.local`; o GitHub Actions executa os sincronizadores
automaticamente a cada 5 minutos.
