# Guia de Arquitetura & Stack Open-Source — Ecossistema Máxima IA

> **Decisão Final Adotada:** após estudo técnico das docs do Mastra e rodadas de `/grill-with-docs`, a Máxima adotou a **Stack Unificada TypeScript com Mastra Nativo** (3 blocos em produção: **App Mastra/Hono + Supabase + WAHA Plus `GOWS`**), dispensando **LiteLLM Proxy** e **Langfuse self-hosted** na largada — mantendo ambos como plug-ins opcionais caso a escala futura exija. Ver [docs/adr/0001..0011](./adr/).

---

## 1. Padrão de Arquitetura Adotado

Entre os três padrões de produção multi-agente (*Swarm livre*, *Supervisor puro* e *Híbrido*), adotamos o **Híbrido (Grafo Determinístico + Roteador Leve + Nós Agênticos Especializados)**:
- **POPs críticos** rodam como **Mastra Workflows** determinísticos com **Auditoria em 3 Camadas** (`Executor → Validador Determinístico → Auditor Cross-Model`) e `suspend()/resume()` para **Tela Vermelha** e **Aprovação Humana**.
- **LLMs** atuam dentro dos agentes especialistas (um POP cada; lista em [03-catalogo-agentes-e-pops.md](03-catalogo-agentes-e-pops.md)) com **Ferramentas Externas** injetadas dinamicamente via `RequestContext` e **Ferramentas Determinísticas** puras agnósticas à origem dos dados.
- **Ponto Único (Orquestrador)** faz roteamento leve respeitando **Organização**, **Carteira** e **Nível de Permissão (0–4)**.

---

## 2. Stack Final Adotada vs. Alternativas Avaliadas

| Bloco | **Escolha Adotada (Máxima)** | Alternativas Avaliadas & Motivo do Descarte/Reserva |
|---|---|---|
| **Chassis de Agentes & Workflows** | **Mastra** (Apache 2.0, 100% TypeScript + Zod) | **LangGraph (Python):** ótimo em grafos cíclicos, mas impõe stack dupla (Python + TS) e pegadinha de re-execução no `interrupt()`. **n8n/Dify/CrewAI:** fracos para produto multi-tenant versionado no Git 100% codado por IA. |
| **Model Router (Multi-LLM)** | **Mastra Model Router Nativo** (string `provider/model`, `RequestContext`, fallbacks automáticos) | **LiteLLM Proxy / Bifrost:** excelentes gateways self-hosted, mas desnecessários na largada já que o Mastra roteia diretamente provedores com *Zero-Data-Retention*; permanecem plugáveis depois. **OpenRouter:** descartado (dados financeiros em intermediário cloud). |
| **Observabilidade, Custos & Evals** | **Mastra Observability (`PostgresStoreVNext`) + Mastra Studio + Scorers + Vitest + Promptfoo** | **Langfuse / Opik self-hosted:** excelentes em altíssimo volume (ClickHouse), mas dispensáveis no Dia 1; `@mastra/langfuse` entra em 3 linhas se precisarmos escalar. |
| **Banco, Memória & Multi-Tenancy** | **Supabase (PostgreSQL + `pgvector` + RLS + Auth + Storage) + Drizzle ORM + `@mastra/pg`** | **Zero banco de negócio (ADR-0008):** Postgres armazena apenas governança, concessões, memória em 2 escopos (*Observational + Working Memory + Semantic Recall*), checkpoints e audit log. **Graphiti (Zep):** reservado para evolução futura caso precisemos de grafo temporal. |
| **Timers Longos & Filas** | **Mastra `sleepUntil()` + Dispatcher Cron (POPs) + `pg-boss` no Postgres (fila/pacing WAHA)** | **Temporal / Trigger.dev:** reservados para fase de escala massiva (Mastra já suporta migração para Temporal). |
| **Protocolo de Ferramentas** | **MCP (`@mastra/mcp` com pool `MCPClient` gerenciado por Organização) + Adapters REST/Open Finance (Pluggy) + Ingestão** | **Acoplamento direto a ERPs / Central Máxima:** descartado; todos os sistemas entram como Ferramentas Externas plugáveis. |
| **WhatsApp Gateway** | **`ChannelAdapter` próprio + WAHA Plus (`GOWS`/Go)** | **Meta Cloud API oficial:** limita grupos a 8 pessoas e exige OBA/convite (mantida como driver opcional). **Evolution API:** presa ao Baileys + cláusula de logo. **wacli:** CLI local single-user. |
| **Admin & Infra** | **Mastra Studio + Admin Web enxuto (Next.js) + Docker** (Railway / Fly.io / VPS Coolify) | **UI de negócio / Central Máxima neste repo:** descartado (Central Máxima é ferramenta externa). |
