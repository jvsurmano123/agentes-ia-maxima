# Ecossistema Máxima IA

Agentes de IA da **Máxima Agronegócios**. Um Ponto Único de Contato no WhatsApp (o Max) que, por trás, é um organograma de agentes rodando a Metodologia Máxima: consulta os sistemas do cliente, calcula com código, compara com a meta da fazenda, cobra o plano de ação e trava o que é irreversível até um humano aprovar.

Documentação: [docs/README.md](docs/README.md). Vocabulário: [GLOSSARY.md](GLOSSARY.md).

## Estrutura

| Pasta | O que é |
|---|---|
| `apps/mastra-server` | Servidor (Hono + Mastra): agentes, metodologia (Ficha, Plano de Ação, Cobrança Ativa), workflows, canal WhatsApp e API do Admin |
| `apps/admin-web` | Admin (Next.js): Organizações, Agent Studio, Playground ao vivo, Rotinas e Telas Vermelhas |
| `packages/shared-types` | Tipos e schemas Zod compartilhados |
| `packages/deterministic-tools` | Ferramentas Determinísticas (as fórmulas da Máxima como funções puras) |
| `packages/sop-engine` | Carregamento e validação dos POPs (`SKILL.md`) como Mastra Skills |
| `packages/tool-registry` | Ferramentas Externas: adapters REST, MCP, Open Finance e ingestão |
| `packages/governance-db` | Governança em Postgres: Organizações, usuários, papéis, concessões, agendamentos e audit log |
| `packages/channel-whatsapp` | Canal WhatsApp (ChannelAdapter + WAHA) |
| `packages/evals` | Scorers de comportamento dos agentes |
| `packages/pdf-reports` | Núcleo de PDFs padronizados: política, nome canônico e schemas com origem obrigatória (ADR-0018) |
| `sops/` | POPs, um por especialista |
| `docs/` | Documentação |

## Comandos

```bash
pnpm install
pnpm dev:server        # mastra-server em modo watch
pnpm dev:admin         # Admin
pnpm typecheck
pnpm test
pnpm build
pnpm docs:catalogo     # regenera os docs gerados do catálogo de agentes
pnpm db:migrate        # migrations do governance-db
```

WhatsApp local (WAHA): defina no `.env` as suas próprias `WAHA_API_KEY` e `WHATSAPP_WEBHOOK_SECRET` (`openssl rand -hex 32` gera cada uma) e rode `docker compose up`. Sem elas, o ambiente não sobe.

Variáveis de ambiente: veja `.env.example`. Push não publica; o deploy está em [docs/06-deploy-e-operacao.md](docs/06-deploy-e-operacao.md).
