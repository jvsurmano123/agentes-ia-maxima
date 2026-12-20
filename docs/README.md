# Documentação — Ecossistema Máxima IA

Vocabulário em [GLOSSARY.md](../GLOSSARY.md). Visão e regras do produto em [PRODUTO.md](PRODUTO.md). Decisões difíceis de reverter em [adr/](adr/).

## Por onde começar

1. [PRODUTO.md](PRODUTO.md): princípios do produto (100% WhatsApp, Painel Admin Interno, Pedido de Liberação), públicos e fora de escopo.
2. [01 — Arquitetura do ecossistema](01-arquitetura-ecossistema-ia.md): visão geral, camadas, governança e catálogo resumido.
3. [Metodologia Máxima — núcleo](metodologia/00-nucleo.md): postura, PDCA, Indicadores Sagrados, quem usa a IA e como.
4. [Visão e arquitetura do Cérebro Máxima](metodologia/01-visao-e-arquitetura.md): como a metodologia vira agentes, Ficha da Organização e Plano de Ação no Mastra.
5. [05 — Mapa de tarefas, entregas e metodologia](05-mapa-tarefas-entregas-metodologia.md): o que cada área resolve, tipos de entrega, lacunas e decisões em aberto.
6. [03 — Catálogo de agentes e POPs](03-catalogo-agentes-e-pops.md): todos os agentes, com POP, Nível mínimo, ferramentas e travas.

## Mapa dos documentos

| Documento | Para quê | Manutenção |
|---|---|---|
| [PRODUTO.md](PRODUTO.md) | Princípios do produto, públicos, fluxo de Pedido de Liberação e fora de escopo | Manual (Produto) |
| [01-arquitetura-ecossistema-ia.md](01-arquitetura-ecossistema-ia.md) | Arquitetura, camadas, governança e estrutura do monorepo | Manual; a seção 5 é gerada |
| [02-guia-stack-opensource.md](02-guia-stack-opensource.md) | Stack adotada e alternativas avaliadas | Manual |
| [03-catalogo-agentes-e-pops.md](03-catalogo-agentes-e-pops.md) | Catálogo completo de agentes e POPs | **Gerado** (`pnpm docs:catalogo`) |
| [04-agent-studio-api.md](04-agent-studio-api.md) | Contrato REST do Agent Studio e do Playground, inclusive o streaming ao vivo | Manual |
| [05-mapa-tarefas-entregas-metodologia.md](05-mapa-tarefas-entregas-metodologia.md) | Tarefas por área, tipos de entrega, lacunas e decisões | Manual |
| [06-deploy-e-operacao.md](06-deploy-e-operacao.md) | Branches, projetos da Vercel e como publicar, conferir e voltar atrás | Manual |
| [metodologia/](metodologia/) | Metodologia Máxima (núcleo comum dos agentes) e visão do produto | Conteúdo do time |
| [adr/](adr/) | Registros de decisão de arquitetura | Só se acrescenta |
| [agents/](agents/) | Instruções para agentes de código: issue tracker, labels de triagem, domínio e referência técnica do Mastra | Manual |
| [../sops/](../sops/) | POPs, um por especialista, em `sops/<frente>/<área>/<pop>/SKILL.md` | Conteúdo do time |

## Decisões de arquitetura (ADRs)

| ADR | Decisão |
|---|---|
| [0001](adr/0001-typescript-mastra-monorepo.md) | Monorepo TypeScript com Mastra como chassis de agentes |
| [0002](adr/0002-supabase-drizzle-pgboss.md) | Supabase (PostgreSQL + pgvector + RLS) com Drizzle ORM e Mastra PostgresStore |
| [0004](adr/0004-plataforma-unificada-interno-externo.md) | Plataforma unificada, construindo Interno e Externo juntos |
| [0005](adr/0005-whatsapp-channel-adapter-waha-gows.md) | ChannelAdapter próprio com WAHA Plus (GOWS) para o WhatsApp |
| [0006](adr/0006-plataforma-ia-independente-e-agnostica.md) | Plataforma de IA independente e agnóstica a ferramentas |
| [0007](adr/0007-governanca-rbac-pop-auditoria-3-camadas.md) | POPs como código, RBAC em 5 níveis, trava HITL e auditoria em 3 camadas |
| [0008](adr/0008-zero-banco-de-dados-de-negocio-tool-first.md) | Zero banco de dados de negócio (Tool-First) |
| [0009](adr/0009-mastra-nativo-model-router-observabilidade.md) | Mastra nativo para Model Router e observabilidade |
| [0010](adr/0010-hierarquia-agentes-skills-arquiteto.md) | Hierarquia de agentes em 3 níveis, POPs como Agent Skills e Arquiteto de Agentes |
| [0011](adr/0011-metodologia-maxima-organograma-ficha-plano-de-acao.md) | Metodologia Máxima embutida: organograma, Ficha da Organização, Plano de Ação e Cobrança Ativa |
| [0012](adr/0012-equipes-por-tipo-de-organizacao-e-modelo-fazenda.md) | Equipes por tipo de Organização, Modelo Fazenda com herança por campo e Pedidos de Agente |

## Convenções

- **Gerado não se edita à mão.** O `docs/03` e a seção 5 do `docs/01` saem do catálogo (`apps/mastra-server/src/hierarchy/catalog.ts`). Depois de mudar o catálogo ou a pasta `sops/`, rode `pnpm docs:catalogo`; o teste `docs-catalogo.test.ts` falha se os docs ficarem para trás.
- **Termos canônicos** vêm do [GLOSSARY.md](../GLOSSARY.md). Termo novo ou ambíguo se resolve lá primeiro.
- **ADR** só para decisão difícil de reverter, surpreendente sem contexto e fruto de um trade-off real. ADR antiga não se reescreve: a nova aponta para ela, e a antiga ganha uma nota no topo.
- **Metodologia é do time.** Conteúdo novo de metodologia (POPs, metas, alçadas) vem de entrevista com os consultores e a diretoria.
