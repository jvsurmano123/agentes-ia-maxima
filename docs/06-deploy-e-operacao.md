# Deploy e operação

> Como o código chega à produção. **Push no GitHub não publica nada:** os projetos da Vercel não estão ligados ao repositório, e o deploy é feito pela CLI.

## Branches

`main` é a branch padrão no GitHub. `master` é mantida igual a ela, então ao subir atualize as duas:

```bash
git push origin HEAD:main HEAD:master
```

## Onde roda

Vercel, time `jvsurmanos-projects`:

| Projeto | O que é | Diretório raiz | Produção |
|---|---|---|---|
| `agentes-ia-maxima-api` | `mastra-server` (Hono + Mastra), função única `api/index` na região `gru1` | `apps/mastra-server` | https://agentes-ia-maxima-api.vercel.app |
| `agentes-ia-maxima` | Admin (Next.js) | `apps/admin-web` | https://agentes-ia-maxima.vercel.app |

- Os dois projetos instalam o workspace pnpm inteiro a partir da raiz do monorepo e fazem o build na Vercel.
- A função da API leva a pasta `sops/**` junto (`apps/mastra-server/vercel.json`): os POPs são lidos do disco em produção.
- Variáveis de ambiente ficam nos projetos da Vercel (modelo em `.env.example`), nunca no repositório.

## Antes de publicar

1. O commit a publicar está em `main`/`master` e o worktree está limpo (`git status` vazio).
2. `pnpm typecheck`, `pnpm test` e `pnpm build` passam.
3. Se houver migration nova no `governance-db`, rode `pnpm db:migrate` contra o banco de produção antes de publicar a API.
4. Se algum id de agente mudou ou saiu do catálogo, confira as rotinas e os POPs das Organizações que apontam para ele.
5. Ajustes de agente gravados no formato antigo (cópia completa, antes da `0008` e do ADR-0012) precisam ser reduzidos ao que difere da camada de cima. Rode a prévia `pnpm --filter @maxima/mastra-server normalizar-overrides` com o `DATABASE_URL` de produção; conferida a prévia, rode de novo com `--aplicar`. O script audita cada registro (`agente.ajuste_normalizado`) e, rodado de novo, não muda nada.

## Publicar

Sempre da raiz do monorepo, com a CLI logada (`vercel whoami`). Publique a API primeiro, porque o Admin depende das rotas dela.

```bash
# 1. API: gera o bundle (apps/mastra-server/api/index.mjs) e publica
pnpm --filter @maxima/mastra-server build
VERCEL_ORG_ID=team_ndhFCg3fEeT54N5OMicQA9rw VERCEL_PROJECT_ID=prj_rZaUBTft2n93M7G0AyqLxU0IjK9X \
  vercel deploy --prod --yes

# 2. Admin
VERCEL_ORG_ID=team_ndhFCg3fEeT54N5OMicQA9rw VERCEL_PROJECT_ID=prj_3LzjRyf04v1nus9hfyRGMRiaKSrW \
  vercel deploy --prod --yes
```

`VERCEL_ORG_ID` e `VERCEL_PROJECT_ID` escolhem o projeto sem `vercel link`, já que os dois partem da mesma raiz.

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

No painel da Vercel, use **Instant Rollback** no deploy anterior de cada projeto, ou pela CLI:

```bash
vercel rollback <url-do-deploy-anterior> --scope jvsurmanos-projects
```

- Se o Admin novo depende de rota nova da API, volte o Admin antes da API.

## Gateway WhatsApp (Evolution API v2 na VPS)

A Evolution API v2 roda isolada na VPS em `/opt/evolution-api` (Postgres 16 + Redis 7 dedicados) atrás do Caddy com HTTPS automático (`https://evolution.187-127-1-42.sslip.io`), sem interferir no WAHA Core do Máxima Sensores.

- Subir/atualizar: `cd /opt/evolution-api && docker compose up -d`
- Logs: `docker logs -f evolution-api --tail 100`
- Saúde: `curl -s -H "apikey: $EVOLUTION_API_KEY" https://evolution.187-127-1-42.sslip.io/instance/fetchInstances`
- Transcrição de áudio: usa o container Whisper/Speaches (`https://whisper.187-127-1-42.sslip.io/v1`, modelo `Systran/faster-whisper-small`).
- Webhooks: cada instância criada pelo painel `/whatsapp` aponta automaticamente para `https://agentes-ia-maxima-api.vercel.app/webhooks/whatsapp` com header `x-webhook-secret`.
