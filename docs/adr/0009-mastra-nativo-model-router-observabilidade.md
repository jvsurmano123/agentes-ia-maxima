# Mastra nativo para Model Router e Observabilidade (substituindo LiteLLM e Langfuse na largada)

Adotamos os recursos nativos do **Mastra** — **Model Router** (roteamento multi-provedor por string, seleção dinâmica por `RequestContext` e fallback automático) e **Observability** (`@mastra/observability` com `PostgresStoreVNext`, **Mastra Studio** e **Scorers/Evals**) rodando diretamente sobre o nosso Supabase/PostgreSQL — dispensando subir containers separados de **LiteLLM Proxy** e **Langfuse + ClickHouse** na infraestrutura inicial. Isso reduz toda a operação de produção para apenas **3 blocos** (App Mastra/Hono + Supabase + WAHA Plus), mantém zero lock-in de modelo com auditoria cross-model nativa e concentra tracing, custos de tokens e avaliações no mesmo banco já gerenciado.

## Considered Options

- **LiteLLM Proxy self-hosted (ADR-0003, descartado):** consideramos inicialmente subir LiteLLM via Docker para chaves virtuais e roteamento multi-LLM, mas descartamos após estudar a documentação atual do Mastra, que já entrega roteamento multi-provedor, fallbacks com `maxRetries` e resolução dinâmica por Organização via `RequestContext` sem exigir um proxy adicional.
- **Langfuse self-hosted (Postgres + ClickHouse + Redis):** excelente para altíssimo volume de spans, porém adiciona stack pesada para operar no Dia 1 enquanto o Mastra já persiste traces, custos e scores no `PostgresStoreVNext` e oferece `@mastra/langfuse` como plug-in drop-in caso precisemos escalar observabilidade no futuro.
- **OpenRouter (cloud gerenciado):** descartado por enviar tráfego sensível de fazendas e finanças por agregador terceiro e adicionar markup.

## Consequences

- Todas as chamadas aos provedores diretos (Anthropic, Google, OpenAI e modelos open-weights) usam chaves corporativas com políticas contratuais de *Zero-Data-Retention*, sempre tagueadas com `organizationId`, `agentId` e `sopId` no `RequestContext` para rastreamento de custo.
- Caso o volume futuro exija gateway centralizado de chaves virtuais ou ClickHouse para milhões de spans/dia, tanto LiteLLM/Bifrost (via custom gateway no Model Router) quanto Langfuse (`@mastra/langfuse` `LangfuseExporter`) entram por configuração sem alterar agentes ou POPs.
- Os testes de regressão combinam **Vitest** (ferramentas determinísticas e RLS) + **Scorers nativos do Mastra** + **Promptfoo** no CI.
