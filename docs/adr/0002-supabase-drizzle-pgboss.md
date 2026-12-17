# Supabase (PostgreSQL + pgvector + RLS) com Drizzle ORM, Mastra PostgresStore e pg-boss

Adotamos **Supabase** como plataforma unificada de persistência (PostgreSQL + `pgvector` + Row-Level Security + Auth + Storage para mídia/evidências), acessada via **Drizzle ORM** (migrations SQL puras no repositório) para governança multi-tenant, **`@mastra/pg` (`PostgresStoreVNext` + `PgVector`)** para memória, snapshots de `suspend()/resume()`, `sleepUntil()` e observabilidade nativa do Mastra, e **`pg-boss`** dentro do próprio PostgreSQL dedicado à fila durável de webhooks e *pacing* anti-ban do WAHA. Concentrar persistência de plataforma, memória, observabilidade e fila de WhatsApp em um único PostgreSQL elimina infraestrutura supérflua para um time enxuto construindo 100% com IA, preservando portabilidade total.

## Considered Options

- **PostgreSQL puro (RDS/Neon) + S3/R2 + Auth próprio:** exige semanas de boilerplate de autenticação, storage e infra antes de entregar valor.
- **Prisma ORM:** menos transparente para SQL explícito, `pgvector` e políticas de Row-Level Security do que o Drizzle.
- **Temporal ou Trigger.dev desde o Dia 1:** ótimos para escala massiva, mas adicionam cluster ou dependência externa antes de o volume justificar; o Mastra já cobre `suspend()/resume()`, `sleepUntil()` e dispatcher cron sobre o próprio Postgres e suporta migração para Temporal no futuro.

## Consequences

- O PostgreSQL **nunca** armazena dados transacionais/operacionais das fazendas ou ERPs (ver ADR-0008); armazena apenas governança multi-tenant, concessões de ferramentas, memória de contexto/decisões, checkpoints/observabilidade do Mastra, fila `pg-boss` e audit log.
- Todas as migrations e políticas de RLS vivem em SQL puro no repositório (zero configuração manual isolada no painel do Supabase).
- Rotinas com horários personalizados por Organização rodam via um **dispatcher cron único no Mastra** consultando os agendamentos no banco + `sleepUntil()` para prazos de workflows individuais.
