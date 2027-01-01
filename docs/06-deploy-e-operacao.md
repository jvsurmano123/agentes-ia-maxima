# Deploy e operação

> Como o código chega à produção. **Push no GitHub não publica nada:** os projetos da Vercel não estão ligados ao repositório, e a Vercel só compila o SHA da `main` que a Infra pedir.

## Branches

`main` é a única branch de produção e é protegida no GitHub: merge só via pull request, com os checks obrigatórios verdes (Lint, Evals e Typecheck e testes com Postgres 16), sem push direto, force-push ou exclusão. A antiga `master` é legado, está protegida e não recebe deploy.

O fluxo de publicação é disparado pelo Boss, sempre a partir da `main` verde: o Boss passa o SHA e a Infra pede à Vercel que compile esse SHA (seção [Publicar](#publicar)). Não publique por conta própria.

## Onde roda

Vercel, time `jvsurmanos-projects`:

| Projeto | O que é | Diretório raiz | Produção |
|---|---|---|---|
| `agentes-ia-maxima-api` | `mastra-server` (Hono + Mastra), função única `api/index` na região `gru1` | `apps/mastra-server` | https://agentes-ia-maxima-api.vercel.app |
| `agentes-ia-maxima` | Admin (Next.js) | `apps/admin-web` | https://agentes-ia-maxima.vercel.app |

- Os dois projetos instalam o workspace pnpm inteiro a partir da raiz do monorepo e fazem o build na Vercel.
- A função da API leva a pasta `sops/**` junto (`apps/mastra-server/vercel.json`): os POPs são lidos do disco em produção.
- Variáveis de ambiente ficam nos projetos da Vercel (modelo em `.env.example`), nunca no repositório. O escopo de cada uma está em [Variáveis por ambiente](#variáveis-por-ambiente).

## Variáveis por ambiente

O `Preview` não recebe credencial que alcance dados ou ações de produção. Por isso a API **não sobe** em preview: sem essas variáveis, ela recusa iniciar.

| Variável | Projeto | `Production` | `Preview` |
|---|---|---|---|
| `SUPABASE_SERVICE_ROLE_KEY`, `CREDENTIALS_ENCRYPTION_KEY` | API | sim | não existe |
| `MASTRA_ADMIN_API_TOKEN` | API e Admin | sim | não existe |
| `DATABASE_URL`, `EVOLUTION_API_KEY`, `WHATSAPP_WEBHOOK_SECRET` | API | entrada própria | entrada separada, com texto inválido |

- Ao criar uma credencial, marque só `Production`. Não marque os dois ambientes na mesma entrada.
- Para ter um preview que funcione, crie banco, chaves e token só dele. Nunca copie os de produção.
- Confira pelo painel da Vercel (Settings → Environment Variables), que mostra o escopo sem mostrar o valor.
- **Voltar atrás:** nas que não existem no `Preview`, devolva o ambiente ao escopo da entrada, sem digitar o valor. Nas de entrada separada, cadastre um valor próprio do preview. Só vale em deploy novo.

## Chaves e modelos de IA (Central de IA)

Chaves, endpoints e modelos de IA são configurados no Admin, em **Ferramentas & Central de IA**
(só Nível 4 da Máxima), não em variáveis de ambiente ([ADR-0014](adr/0014-central-de-ia-conexoes-e-funcoes.md)).

- `CREDENTIALS_ENCRYPTION_KEY` é obrigatória no projeto da API: ela cifra as chaves no banco.
  Sem ela, o Admin recusa salvar chaves. Se ela mudar, as chaves salvas ficam ilegíveis: o Admin
  avisa e é preciso cadastrá-las de novo.
- `ANTHROPIC_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY`, `OPENAI_API_KEY`, `DEEPSEEK_API_KEY`,
  `GROQ_API_KEY` e `WHISPER_BASE_URL` são só reserva de emergência: entram quando a função fica
  sem principal e sem reserva utilizáveis. A Central de IA mostra quais estão configuradas.
- Depois de um deploy que mexe com IA, abra a Central de IA e use **Testar** em cada conexão e
  em cada função. Os alertas (função no reserva, conexão desativada, chave ilegível) aparecem
  no topo da tela.

## Antes de publicar

1. O SHA a publicar está em `main`, com o CI verde.
2. `pnpm typecheck`, `pnpm test` e `pnpm build` passam.
3. Se houver migration nova no `governance-db`, rode `pnpm db:migrate` contra o banco de produção antes de publicar a API.
4. Se algum id de agente mudou ou saiu do catálogo, confira as rotinas e os POPs das Organizações que apontam para ele.
5. Ajustes de agente gravados no formato antigo (cópia completa, antes da `0008` e do ADR-0012) precisam ser reduzidos ao que difere da camada de cima. Rode a prévia `pnpm --filter @maxima/mastra-server normalizar-overrides` com o `DATABASE_URL` de produção; conferida a prévia, rode de novo com `--aplicar`. O script audita cada registro (`agente.ajuste_normalizado`) e, rodado de novo, não muda nada.
6. **Integrações externas:** levante as concessões ativas (REST e MCP) que usam fazenda, propriedade, empresa, filial, produtor, cliente, Organização ou tenant, também com o nome colado (`codfilial`, `idempresa`), e preencha o escopo de cada uma, como em [Escopo das integrações](#escopo-das-integrações). Sem ele, a ferramenta responde `ESCOPO_NAO_RESOLVIDO` e nada é enviado.
7. **Quem atende conversas** de um cliente tem Carteira de Nível 2 ou mais naquela Organização, ou Papel interno irrestrito (Toda a Organização) de Nível 4. Papel interno de Nível 2 ou 3, sozinho, só atende as conversas da própria Máxima. A mesma regra vale para ler as conversas no Admin. Confira as Carteiras antes de publicar, para ninguém perder o atendimento ([ADR-0023](adr/0023-autorizacao-por-nivel-no-admin.md)).
8. **Quem tem Nível 4** na Máxima e nas Carteiras: confira a lista e tire o que não for mais necessário.

### Escopo das integrações

O modelo não vê nem escolhe a fazenda ou a Organização de uma integração. O valor vem de `config` da concessão:

| Campo de `config` | Para que serve |
| :--- | :--- |
| `escopoServidor` | valores fixos, com o nome do campo na integração |
| `usarIdDaOrganizacao` | `true` só quando a integração usa o mesmo id de Organização do Max: preenche `organization_id`, `tenant_id` e afins |
| `camposDoModelo` | lista de nomes exatos que o modelo pode preencher: todo campo de texto ou de caminho (`produto`, `observacao`) e o que parece escolher a fazenda ou a empresa e não escolhe (`area_da_fazenda`, `cliente_id` de quem compra). Aceita `campo` (vale na concessão inteira) ou `ferramenta.campo` (só nela; prefira). `fazenda_id`, `fazenda_atual` e semelhantes não são aceitos aqui |
| `credencialRestrita` | `true` só quando a credencial já enxerga apenas aquela fazenda; sem isso, ferramenta de SQL ou GraphQL livre não roda (`CREDENCIAL_NAO_RESTRITA`) |

Exemplo fictício, de uma ferramenta `consultar_estoque` que recebe a fazenda, o produto e uma data:

```json
{
  "escopoServidor": { "fazenda_id": "fazenda-exemplo-001" },
  "camposDoModelo": ["consultar_estoque.produto"]
}
```

**Todo campo da integração precisa estar declarado.** Campo de texto ou trecho do caminho que o modelo preenche fica em `camposDoModelo`; o que escolhe a fazenda fica em `escopoServidor`, com o valor. Isso vale em REST e em MCP. Seguem sem declaração: data (`2026-12-01`), número em campo numérico fora do caminho, sim ou não e `unidade` com medida. Sem declaração, a resposta é `ESCOPO_NAO_RESOLVIDO`, com os nomes a declarar, e nada é enviado.

O valor segue exatamente como foi escrito. Na Central planejada, com PostgREST, a leitura de tabela usa filtro e a função usa o valor puro, por isso a concessão leva os dois:

```json
{ "escopoServidor": { "fazenda_id": "eq.fazenda-exemplo-001", "p_fazenda_id": "fazenda-exemplo-001" } }
```

`fazenda_id` atende `/rest/v1/documento_versao`; `p_fazenda_id` atende as funções em `/rest/v1/rpc/`. Faltam os campos do modelo de cada operação, pelo id que ela tem na concessão. Para `registrar_acao`, que recebe `chave`, `id` e a ação dentro de `comando`:

```json
{ "camposDoModelo": ["registrar_acao.chave", "registrar_acao.id", "registrar_acao.tipo", "registrar_acao.descricao", "registrar_acao.responsavel"] }
```

Campo dentro de um objeto é declarado pelo próprio nome (`descricao`), não pelo do objeto. Num objeto sem formato definido, declare também os numéricos.

Em ferramenta que não recebe nenhum valor de `escopoServidor`, também o identificador numérico (`lote_id: 22`) e o escrito num campo de consulta (`lote_id = 22`, `lote_id.eq.22`) precisam estar em `camposDoModelo`, ou a concessão declara `credencialRestrita`. Um campo de consulta (`filtro`, `query`) só vai para `camposDoModelo` quando não serve para escolher a fazenda. Campo `unidade` com medida (`kg`, `kg/ha`, `R$/@`, `frasco`) segue sem declaração; com outro valor, precisa dela. O texto de uma chamada tem limite de 120 mil caracteres (`TEXTO_LONGO_DEMAIS`).

Campo com nome suspeito e sem valor é recusado com `ESCOPO_NAO_RESOLVIDO`, e a mensagem diz o nome a declarar. Em ferramenta com escopo, campo fora do schema dela é recusado com `CAMPO_NAO_DECLARADO`. O valor de um campo de nome incomum precisa do nome exato em `escopoServidor`.

Para levantar, procure campos como `fazenda_id`, `organization_id` ou `tenant`, ferramentas de fazenda que recebem só `id`, e ferramentas de SQL. Uma concessão atende uma fazenda: para várias, crie uma concessão em cada Organização.

A tela de Concessões mantém o `config`, mas ainda não tem campo para o escopo. Um Nível 4 da Máxima preenche pela API: `GET /api/admin/organizacoes/:orgId/concessoes`, acrescente o campo ao `config` devolvido e envie o `config` **inteiro** em `PUT /api/admin/organizacoes/:orgId/concessoes/:concessaoId`, porque ele substitui o anterior. `config` inválido responde 400 com o motivo e não é gravado.

A lista de Concessões avisa quando uma recusou chamadas nas últimas 24 horas, com o motivo, e quando o `config` gravado não carrega. Cada recusa fica na auditoria (`concessao.chamada_recusada`), sem o valor pedido.

## Publicar

O Boss dispara e informa o SHA completo da `main`. A Infra cria um deploy por projeto com `create_deployment` (MCP ou API da Vercel) e `gitSource`, usando **o mesmo SHA nos dois**. A Vercel busca o código no GitHub e compila; nenhum arquivo local entra no deploy. Publique a API primeiro, porque o Admin depende das rotas dela.

```jsonc
// 1. API (teamId: team_ndhFCg3fEeT54N5OMicQA9rw, skipAutoDetectionConfirmation: "1")
{
  "name": "agentes-ia-maxima-api",
  "project": "prj_rZaUBTft2n93M7G0AyqLxU0IjK9X",
  "target": "production",
  "gitSource": { "type": "github", "org": "jvsurmano123", "repo": "agentes-ia-maxima", "ref": "main", "sha": "<SHA da main>" },
  "projectSettings": {
    "rootDirectory": "apps/mastra-server",
    "framework": null,
    "installCommand": "pnpm install --frozen-lockfile",
    "buildCommand": "pnpm run build",
    "outputDirectory": "public",
    "nodeVersion": "22.x",
    "sourceFilesOutsideRootDirectory": true
  }
}

// 2. Admin: mesmo teamId e mesmo gitSource, só depois de a API passar em "Conferir"
{
  "name": "agentes-ia-maxima",
  "project": "prj_3LzjRyf04v1nus9hfyRGMRiaKSrW",
  "target": "production",
  "gitSource": { "type": "github", "org": "jvsurmano123", "repo": "agentes-ia-maxima", "ref": "main", "sha": "<mesmo SHA>" },
  "projectSettings": {
    "rootDirectory": "apps/admin-web",
    "framework": "nextjs",
    "installCommand": "pnpm install --frozen-lockfile",
    "buildCommand": "pnpm run build",
    "nodeVersion": "22.x",
    "sourceFilesOutsideRootDirectory": true
  }
}
```

- Envie sempre o `projectSettings` completo. Sem o `installCommand`, o build falha.
- Na API, `api/index.js` é versionado e só reexporta `dist/vercel-entry.mjs`, que o build gera. Toda chave de `functions` em `vercel.json` precisa ser um arquivo versionado, porque a Vercel a confere antes de compilar (`vercel-config.test.ts` cobra isso no CI).
- Publique **uma vez por projeto** a cada rodada: o rollback do plano atual só alcança o deploy de produção imediatamente anterior.
- Não use preview para testar a API: ela não sobe nesse ambiente ([Variáveis por ambiente](#variáveis-por-ambiente)).

## Conferir

```bash
curl -s https://agentes-ia-maxima-api.vercel.app/health
# {"status":"ok","agentes":59,"skills":44,"governanceStore":"postgres",...}
curl -s -o /dev/null -w "%{http_code}\n" https://agentes-ia-maxima.vercel.app/login   # 200
```

- `agentes` e `skills` devem bater com o catálogo ([03-catalogo-agentes-e-pops.md](03-catalogo-agentes-e-pops.md)).
- No Studio, a Máxima mostra 38 agentes e cada fazenda mostra 23, herdados do Modelo Fazenda (ADR-0012).
- As rotas protegidas do Admin redirecionam para `/login`.
- Sem credencial, `POST /api/chat/simulate/stream` responde `401` em JSON, o que confirma que a rota existe.
- Erros de runtime: painel da Vercel → projeto → Logs.

## Voltar atrás

Use `request_rollback` (MCP ou API da Vercel) ou o **Instant Rollback** do painel. O tráfego volta para um deploy já pronto, **sem novo build**. Alvos da versão `eb9f8cc`, em produção até a próxima publicação:

| Projeto | `projectId` | `deploymentId` de volta |
|---|---|---|
| API | `prj_rZaUBTft2n93M7G0AyqLxU0IjK9X` | `dpl_4ucVSVHds1k23fFVxuMrtrcvzQam` |
| Admin | `prj_3LzjRyf04v1nus9hfyRGMRiaKSrW` | `dpl_8L3N2g8FCi3W8YefwKPguTe7ei7S` |

- Antes de cada publicação, anote na issue do deploy qual é o deploy de produção em uso: ele é o alvo da próxima volta.
- Depois de um rollback, um deploy novo não assume o domínio sozinho: promova-o com `request_promote`.
- O rollback não desfaz migration, e o deploy antigo roda com as variáveis de ambiente de quando foi criado.
- Se o Admin novo depende de rota nova da API, volte o Admin antes da API.

## Provas de ação

Foto, documento e áudio que provam uma ação ficam num bucket **privado** do Supabase, só alcançado pelo servidor. Crie o bucket sem acesso público e defina no projeto da API `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` e `PROVAS_BUCKET`.

Faltando uma delas, o servidor sobe e registra no log qual falta, mas não guarda arquivo: a pessoa é avisada e a ação continua aberta. Bucket público também é recusado.

## Rotinas agendadas (ADR-0024)

O agendamento está em `apps/mastra-server/vercel.json` e **nasce ativo no primeiro deploy de produção que o contém**. É o relógio externo: a Vercel chama `GET /internal/agendador/tick` a cada 15 minutos, das 7h às 20h45 de Brasília. Cada chamada trata, nesta ordem, os prazos da liberação, os envios recusados a repetir, as mensagens adiadas e as rotinas.

`MAXIMA_ROTINAS_MODO` segura só rotina, cobrança e follow-up. Prazos da liberação e avisos adiados andam com qualquer valor.

| Variável (projeto da API) | Para que serve | Sem ela |
| :--- | :--- | :--- |
| `CRON_SECRET` | segredo aleatório de 32 caracteres ou mais, só do agendador (`openssl rand -hex 32`) | o tick responde 503: nada dispara, e lembrete, subida e aviso de expiração não saem. O banco também fica sem o **ping** (abaixo) |
| `MAXIMA_ROTINAS_MODO` | `desligado`, `simulacao` ou `real` | vale `desligado` |

Mudar variável na Vercel só vale depois de um novo deploy.

**Ping do banco:** em todo ciclo autenticado, em qualquer modo (inclusive `desligado`), o tick escreve e apaga uma linha no banco. O plano gratuito do Supabase pausa o projeto com pouca atividade em 7 dias; o ping evita isso sem deixar dado gravado e sem enviar mensagem. Depende do `CRON_SECRET`. A garantia total contra a pausa é o plano pago ([regra do Supabase](https://supabase.com/docs/guides/platform/free-project-pausing)). Ping que falha entra em `falhas` no log.

**Ligar a simulação:** migrations aplicadas, `CRON_SECRET` criado, `MAXIMA_ROTINAS_MODO=simulacao` e deploy. No Admin, veja a prévia de cada rotina e libere para simulação. Nada sai.

**Envio real:** só com OK do dono para aquela etapa e com o Porteiro de Envio aplicando na Organização. Sem o Porteiro, `real` funciona como simulação.

**Desligar, do mais rápido ao mais completo:**

1. Bloquear a rotina no Admin: vale já para o próximo envio dela, inclusive no meio de uma execução, automática ou manual.
2. `vercel schedules disable agendador-de-rotinas`: para todas, sem deploy. Se depois voltar para um deploy anterior ao recurso e publicar de novo, o agendamento nasce ativo outra vez: confira o passo 3.
3. `MAXIMA_ROTINAS_MODO=desligado` e novo deploy.

Os passos 2 e 3 não alcançam o botão **Executar agora**, que envia de verdade. Bloquear a rotina para um clique em andamento, mas não impede o próximo.

**Conferir:**

```bash
curl -s -o /dev/null -w '%{http_code}\n' https://<api>/internal/agendador/tick   # 401 = protegido; 503 = falta o segredo
```

Cada chamada deixa uma linha `[agendador]` no log com `devidas`, `esperas`, `executadas`, `falhas`, `duracaoMs` e `instanciaNova`. No Admin, em Auditoria, procure `rotina.` e `cron.execucao`.

**Consumo:** são 56 chamadas por dia, 1.736 em 31 dias, de um limite de 5.000 no plano atual. Com a liberação ligada em alguma Organização, toda chamada sobe o servidor completo. Some a CPU e a memória de todos os projetos da conta na página Usage. Com 50% do limite, avise o Boss; com 75%, use o passo 2.

**Voltar um deploy:** a Vercel restaura o agendamento daquele deploy. Anterior a este recurso, nada dispara sozinho. A migration `0013` pode ficar no banco.

## Ligar o Max que conversa, libera e cobra

Tudo nasce desligado. Ligue uma Organização por vez, nesta ordem (ADR-0019, ADR-0020 e ADR-0011):

1. **Banco:** `pnpm db:migrate` aplica `0014_porteiro_envio`, `0015_liberacao` e `0016_acoes`, que só acrescentam. Rode antes de publicar a API.
2. **Variáveis no projeto da API:** `CRON_SECRET`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` e `PROVAS_BUCKET` (bucket privado). Deixe `MAXIMA_ROTINAS_MODO` como está. Publique a API e depois o Admin.
3. **Relógio:** confira que o tick responde 401 sem segredo e que o log `[agendador]` aparece a cada 15 minutos.
4. **Operadores:** pelo menos dois da equipe Máxima, com login e Nível 4. Um propõe e o outro confirma as mudanças de cadastro.
5. **Ferramentas de escrita:** preencha `config.liberacao` na concessão, com o campo do valor. Sem isso, toda escrita pede duas pessoas.
6. **Responsáveis:** cada um precisa de número verificado. Em Governança, use **Verificar ou trocar número**; para só verificar, digite o número atual. Outro operador confirma, a pessoa manda o código pelo próprio WhatsApp, e o número decide 24 h depois.
7. **Liberação:** ligue a chave da Organização. O Admin lista o que falta e recusa enquanto faltar. A partir daí o Admin não decide mais, e os pedidos abertos são trocados por outros com o mesmo prazo.
8. **Porteiro:** confira em Envios o que seria adiado ou bloqueado e passe a Organização de `registrar` para `aplicar`.
9. **Cobrança:** veja a prévia, libere a rotina para `simulacao` e depois para `real`, com `MAXIMA_ROTINAS_MODO=real` e novo deploy.

Os passos 7 e 9 mandam mensagem a pessoas: só com OK do dono.

**Desligar:**

| O quê | Como | Efeito |
| :--- | :--- | :--- |
| Liberação pelo WhatsApp | desligar a chave da Organização | nenhum aviso sai, a equipe Máxima decide no Admin e o pedido entre fazenda e Máxima fica parado |
| Cobrança de uma Organização | bloquear a rotina | para já no próximo envio |
| Cobrança, rotina e follow-up de uma Organização | voltar o porteiro para `registrar` | ficam só registrados; avisos do produto continuam |
| Rotinas de todas | `MAXIMA_ROTINAS_MODO=desligado` e novo deploy | prazos da liberação e avisos continuam |
| Relógio inteiro | `vercel schedules disable agendador-de-rotinas` | também param lembrete, subida, avisos adiados e repetições; o prazo do pedido continua valendo na decisão |

Resultado ou envio `incerto` não se repete sozinho: confira no sistema de origem ou com a pessoa.

## Gateway WhatsApp (Evolution API v2 na VPS)

A Evolution API v2 roda isolada na VPS em `/opt/evolution-api` (Postgres 16 + Redis 7 dedicados) atrás do Caddy com HTTPS automático (`https://evolution.187-127-1-42.sslip.io`), sem interferir no WAHA Core do Máxima Sensores.

- Subir/atualizar: `cd /opt/evolution-api && docker compose up -d`
- Logs: `docker logs -f evolution-api --tail 100`
- Saúde: `curl -s -H "apikey: $EVOLUTION_API_KEY" https://evolution.187-127-1-42.sslip.io/instance/fetchInstances`
- Transcrição de áudio: pela função Transcrição da Central de IA (Groq, `whisper-large-v3-turbo`). O container Whisper/Speaches da VPS (`https://whisper.187-127-1-42.sslip.io/v1`, modelo `Systran/faster-whisper-small`, em `WHISPER_BASE_URL`) fica só como reserva de emergência.
- Webhooks: cada instância criada pelo painel `/whatsapp` aponta automaticamente para `https://agentes-ia-maxima-api.vercel.app/webhooks/whatsapp` com header `x-webhook-secret`.

## Número da Máxima e Grupos de Área (ADR-0015)

Um só número, o da Máxima, atende os grupos de todas as Organizações. Para publicar:

1. Rode `pnpm db:migrate` contra o banco de produção. A `0011_numero_maxima_grupos` cria a
   configuração dos grupos, os participantes e os kits.
2. No projeto da API, defina `WAHA_SESSIONS=maxima:internal`. Opcional: `WHATSAPP_LOGO_URL`
   com a URL `https` da logo da Máxima, que vira a foto dos grupos criados pelo kit.
3. Publique a API e depois o Admin, como em [Publicar](#publicar).

Depois do deploy, no Admin, em **WhatsApp**:

1. **Registrar o número** (Nível 4 da Máxima): cria a sessão `maxima` na Organização interna e a
   instância na Evolution.
2. **Conectar**: QR Code ou código de pareamento, no celular do número da Máxima.
3. **Perfil**: nome "Max · Máxima" e a logo.
4. **Grupos**:
   - os grupos em que o número já está aparecem em "Aguardando configuração": escolha a
     Organização, as Áreas e o Nível de quem não tem cadastro;
   - para um cliente novo, use **Criar grupos** (kit): um grupo Geral e um por Área, criados
     pelo próprio número, com 15 s entre um grupo e outro.
5. **Pessoas**: no detalhe de cada grupo, cadastre quem aparece como "não cadastrado" ou "no
   Organograma sem cadastro".

Conferir:

- `GET /api/admin/whatsapp/numero` mostra `conectado: true`. Com o número desconectado, o Admin
  inteiro mostra um alerta vermelho, porque todos os grupos param.
- Num grupo configurado, faça os testes:
  - uma menção ao Max dentro do tema e outra fora do tema (ele indica o grupo certo);
  - um áudio seguido de uma menção;
  - uma pergunta de um número não cadastrado.
- Confira os participantes no Admin.
- Risco de banimento: o número envia no máximo 20 mensagens por minuto, com pelo menos 1,2 s
  entre uma mensagem e outra. Evite criar muitos grupos de uma vez.

