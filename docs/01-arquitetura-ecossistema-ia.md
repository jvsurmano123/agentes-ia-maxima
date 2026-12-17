# Arquitetura do Ecossistema Nativo de IA — Máxima Agronegócios

> **Documento Mestre (v2.0 — Alinhado pós `/grill-with-docs`)** — Blueprint oficial da plataforma independente, multi-tenant e 100% agnóstica a ferramentas e dados da Máxima Agronegócios, construída em TypeScript + Mastra.
>
> **Glossário Canônico:** [GLOSSARY.md](../GLOSSARY.md) · **Decisões de Arquitetura:** [docs/adr/](./adr/)

---

## 1. Tese e Visão do Produto

Este repositório constrói um **Sistema Operacional Agêntico puro, independente, multi-tenant e 100% agnóstico a ferramentas e a dados**, desenvolvido em paralelo para as **duas frentes da Máxima** (sem divisão artificial em V1/V2):

1. **Organização Máxima (Interno):** resolve dores corporativas reais (financeiro/caixa/boletos, compras/matéria-prima/cotações, indústria/toneladas em aberto, comercial/trava de margem/marketing e backoffice de consultoria).
2. **Organizações Clientes (Externo — Fazendas):** entrega a metodologia da Máxima rodando 24/7 na operação do produtor (confinamento, campo/manejo/pasto/sal, controladoria financeira matricial, questionador técnico e ponte comercial com a fábrica da Máxima).

**O que este produto É vs. NÃO É:**
- **É:** um cérebro agêntico proprietário cuja propriedade intelectual está na **padronização, metodologia Máxima, POPs, ferramentas determinísticas puras, governança multi-tenant, memória de contexto/decisões e auditoria em 3 camadas**.
- **NÃO É:** um ERP, um banco de dados espelho de fazendas, um MaxSync novo ou um módulo dentro da Central Máxima. **Central Máxima, MaxSync, ERP OB, Pluggy, FarmTell e planilhas são todos tratados igualmente como Ferramentas Externas plugáveis** concedidas por Organização e por Agente.

---

## 2. Princípios Arquiteturais (ADRs)

| ADR | Decisão |
|---|---|
| [0001](./adr/0001-typescript-mastra-monorepo.md) | Monorepo **100% TypeScript + Mastra** como chassis de agentes/workflows, mantendo domínio e POPs desacoplados. |
| [0002](./adr/0002-supabase-drizzle-pgboss.md) | **Supabase** (PostgreSQL + `pgvector` + RLS + Auth + Storage) + **Drizzle ORM** + **`@mastra/pg`** (`PostgresStoreVNext`) + **`pg-boss`** dedicado à fila confiável/pacing do WAHA. |
| [0004](./adr/0004-plataforma-unificada-interno-externo.md) | Construção **simultânea** de Interno + Externo + Ponte Comercial sobre fundação estritamente multi-tenant. |
| [0005](./adr/0005-whatsapp-channel-adapter-waha-gows.md) | **`ChannelAdapter` próprio** com **WAHA Plus (`GOWS`/Go)** como driver principal, sessões isoladas por perfil de risco e *pacing* anti-ban. |
| [0006](./adr/0006-plataforma-ia-independente-e-agnostica.md) | Plataforma **100% independente da Central Máxima**, do MaxSync e do ERP OB — todos entram como **Ferramentas Externas** plugáveis. |
| [0007](./adr/0007-governanca-rbac-pop-auditoria-3-camadas.md) | **POPs-as-Code** (Git + parâmetros no banco), **RBAC em 5 níveis**, trava **HITL** em ações irreversíveis e **Auditoria em 3 Camadas** (*Tela Vermelha*) usando Processors e Workflows nativos do Mastra. |
| [0008](./adr/0008-zero-banco-de-dados-de-negocio-tool-first.md) | **Zero banco de dados de negócio (Tool-First):** dados vêm sempre das Ferramentas Externas em tempo real; **Ferramentas Determinísticas** são funções puras agnósticas à origem; memória em 2 escopos (*Pessoa* e *Contexto/Decisões*). |
| [0009](./adr/0009-mastra-nativo-model-router-observabilidade.md) | **Mastra Nativo** para **Model Router** (multi-provedor + fallback + cross-model) e **Observabilidade** (`PostgresStoreVNext` + Studio + Scorers), reduzindo a infra para **3 blocos**. |

---

## 3. Infraestrutura Enxuta em 3 Blocos

```
┌────────────────────────────────────────────────────────────────────────────┐
│ BLOCO 1 · WHATSAPP GATEWAY — WAHA Plus (Engine GOWS / Go)                  │
│ Sessões isoladas (Máxima Interna · Fazendas · Comercial) · Webhooks        │
└────────────────────────────────────┬───────────────────────────────────────┘
                                     │ ChannelAdapter + pg-boss (pacing)
┌────────────────────────────────────▼───────────────────────────────────────┐
│ BLOCO 2 · APP MASTRA + HONO + ADMIN WEB (Monorepo TypeScript / Docker)     │
│                                                                            │
│  • Ponto Único / Orquestrador + 10 Agentes Especialistas                   │
│  • RequestContext (Org · Unidade · Papel/Nível 0-4 · Carteira · Grants)    │
│  • input/outputProcessors (RBAC · Carteira · Anti-Injection)               │
│  • Mastra Model Router (Claude · Gemini · GPT · Fallbacks · Cross-Model)   │
│  • Mastra Workflows (3 Camadas + suspend/resume HITL + sleepUntil + Cron)  │
│  • Tool Registry + Pool MCPClient gerenciado por Organização               │
│  • Ferramentas Determinísticas Puras (ex.: calcularGMD, calcularMargem)    │
│  • Mastra Observability + Studio + Scorers · Admin Web enxuto (Next.js)    │
└──────────────────┬───────────────────────────────────┬─────────────────────┘
                   │                                   │ MCP / REST / Open Finance / Ingestão
┌──────────────────▼──────────────────┐  ┌─────────────▼─────────────────────┐
│ BLOCO 3 · SUPABASE (PostgreSQL)     │  │ FERRAMENTAS EXTERNAS (Plugáveis)  │
│ (ZERO dados de negócio!)            │  │ • Central Máxima (como Tool!)     │
│ • Governança Multi-Tenant (RLS)     │  │ • MaxSync (MCP/API)               │
│ • Concessões & Cofre de Credenciais │  │ • ERP OB (MCP/API)                │
│ • Memória (Pessoa + Contexto/Dec.)  │  │ • Pluggy (Open Finance Brasil)    │
│ • Checkpoints / Observability VNext │  │ • FarmTell / TOTVS / Excel / PDF  │
│ • Fila pg-boss (WAHA) · Audit Log   │  │ • E-mail / CRM / Mercado          │
└─────────────────────────────────────┘  └───────────────────────────────────┘
```

---

## 4. Anatomia do Harness no Mastra

### 4.1. Multi-Tenancy, Identidade & Roteamento Cross-Tenant
- **Ponto Único de Contato:** cada Organização interage via um único contato no WhatsApp (1:1 privado + grupos operacionais), acessando todos os agentes especialistas de forma invisível por trás do Orquestrador.
- **Resolução de Identidade e `RequestContext`:**
  - Todo evento de WhatsApp resolve `organizationId`, `userId`, `roles`, `permissionLevel (0–4)`, `unitScopes`, `costCenterScopes` e, para usuários da Máxima, a **Carteira** de Organizações clientes autorizadas.
  - **Em Grupos:** a Organização/Unidade é fixa pelo vínculo do grupo; a permissão é avaliada pelo **Nível de Permissão de quem perguntou** (se um usuário autorizado pergunta no grupo, recebe a resposta ali mesmo; usuários sem permissão são bloqueados).
  - **No 1:1 Privado (Consultor / Diretor Máxima):** o roteador identifica a Organização alvo pelo contexto do áudio/texto dentro da **Carteira**; se houver qualquer ambiguidade, **trava e pergunta antes de ler ou gravar qualquer dado**.

### 4.2. Camada de Tools Agnósticas (Externas + Determinísticas Puras)
1. **Ferramentas Externas (`Tool Registry` + Pool `MCPClient`):**
   - Cada Organização configura suas **Concessões de Ferramenta** (quais servidores MCP, APIs REST, Open Finance Pluggy ou canais de ingestão Excel/PDF/OFX/XML estão ativos, com credenciais criptografadas no cofre e modo *leitura* vs. *escrita com HITL*).
   - Um pool gerenciado de `MCPClient` (com TTL e cleanup seguro por `organizationId`) evita vazamento de conexões.
   - Em runtime, `tools: async ({ requestContext }) => ...` injeta no agente **apenas** as tools permitidas para aquela Organização, aquele Agente e aquele Nível de Permissão.
   - Se a Organização não tiver ferramenta conectada para responder uma pergunta (ex.: custo de diesel), o agente responde explicitamente que não possui acesso àquele dado — **nunca inventa**.
2. **Ferramentas Determinísticas Puras (`packages/deterministic-tools`):**
   - Funções puras em TypeScript com schemas `Zod` estritos, **100% agnósticas à origem dos dados**:
     - Ex.: `calcularGMD({ pesoInicialKg, pesoFinalKg, dias })` funciona igualmente se os números vierem do MaxSync, do FarmTell, de um Excel ou de um áudio de campo.
     - Exemplos no catálogo: `calcularGMD`, `calcularCustoArroba`, `calcularMargemProposta`, `validarDesvioBalanca`, `classificarFarolPasto`, `calcularEstoqueSeguranca`, `ratearPlanoMatricial`, `compararPrevistoOcorrido`.
   - O LLM **nunca calcula de cabeça** — busca os dados nas Ferramentas Externas e aciona a Ferramenta Determinística.

### 4.3. Memória Nativa em 2 Escopos (Zero Dados de Negócio)
Configurada via `@mastra/memory` + `@mastra/pg` (**Observational Memory** + **Working Memory** + **Semantic Recall**):
1. **Memória da Pessoa (`resource = orgId:userId`):** perfil comportamental, preferências de formato (áudio curto, texto objetivo, farol), horários e contexto recente do 1:1.
2. **Memória de Contexto e Decisões (`resource = orgId:contextId`):** decisões tomadas, combinados de visitas/grupos, planos de ação e aprendizados operacionais.
- **Regra anti-cristalização:** o *Observer/Reflector* da Observational Memory é instruído explicitamente a **nunca** fixar saldos, custos ou estoques antigos como verdade permanente — números atuais exigem nova consulta à Ferramenta Externa.

### 4.4. POPs-as-Code, Guardrails e Auditoria em 3 Camadas
- **POPs Canônicos (Git) + Parâmetros por Organização (Supabase):** o fluxo e a metodologia ficam em `sops/*.yaml` + `.md` testados no CI; limiares (ex.: tolerância de balança 10kg vs. 15kg), horários, aprovadores, tom de voz e regras anti-transbordamento ficam no treinamento/parâmetros de cada Organização e Agente no banco.
- **Guardrails rápidos (`inputProcessors` / `outputProcessors`):** checagem de RBAC, Carteira, anti-prompt-injection e conformidade básica em toda mensagem.
- **Workflows Críticos de 3 Camadas (Mastra Workflows):**
  1. `Step 1 — Executor:` agente especialista consulta Ferramentas Externas e executa Ferramentas Determinísticas seguindo o POP.
  2. `Step 2 — Validador Determinístico:` código TypeScript puro valida regras rígidas (margem mínima, tolerâncias, campos obrigatórios, permissões).
  3. `Step 3 — Auditor Cross-Model:` agente independente rodando em **outra família de modelo** (via Mastra Model Router) e **sem o histórico conversacional do executor** confere o output contra os dados brutos e o POP.
  - **Divergência:** dispara `suspend()` gerando **Tela Vermelha** (bloqueio + revisão humana).
  - **Ação Irreversível** (pagamento, fechamento de compra, emissão fiscal): dispara `suspend()` obrigatório aguardando **Aprovação Humana** (`resume()` com `resumeSchema` tipado). No Open Finance (Pluggy), apenas leitura e iniciação de pagamento para confirmação no app do banco.

### 4.5. Agendamentos, Timers Longos e Fila WhatsApp
- **Prazos de processos individuais:** `sleepUntil()` nativo nos Mastra Workflows (ex.: cobrar pedido-mãe no dia 8, cobrar plano de ação no dia 28, follow-up de cotação após 4h).
- **Rotinas com horários personalizados por Organização:** um **dispatcher cron único** no Mastra consulta agendamentos ativos no Supabase e dispara o workflow da Organização certa no horário configurado.
- **Fila confiável de WhatsApp:** `pg-boss` (no mesmo Postgres) garante ingestão sem perda de webhooks do WAHA e *pacing* humanizado de saída anti-ban.

---

## 5. Catálogo de Agentes (10 Especialistas + Orquestrador)

Todos acessíveis pelo **Ponto Único de Contato** (Orquestrador/Roteador), construídos sobre o mesmo Harness:

### Frente Interna — Organização Máxima
| # | Agente | Escopo Principal | Trava / Auditoria |
|---|---|---|---|
| 1 | `max-financeiro` | Posição de caixa, previsto vs. ocorrido, contas a pagar/receber, régua pós-carregamento (NF → boleto → envio/prorrogação). | HITL obrigatório em pagamentos/boletos/prorrogações; Auditor Cross-Model. |
| 2 | `max-compras` | Estoque de matéria-prima, última compra vs. médio, impacto de dólar, cotação ativa + cobrança de fornecedor, pedido-mãe/entregas parciais. | Pode cotar e cobrar resposta; HITL obrigatório no fechamento de compra. |
| 3 | `max-industria` | Carteira de pedidos e toneladas em aberto, status de produção/separação/carregamento/expedição. | Validação determinística de estoque/carga via tool do ERP. |
| 4 | `max-comercial` | SDR/prospecção, inteligência de fazendas, trava determinística de margem em propostas, orquestração de marketing. | **Tela Vermelha** automática se proposta violar margem mínima. |
| 5 | `max-consultoria` | Relatório de visita por áudio no 1:1 (via Carteira), preparação de visita, planos de ação com dono e prazo. | Desambiguação obrigatória de Organização; validação do consultor antes de envio. |

### Frente Externa — Organizações Clientes (Fazendas)
| # | Agente | Escopo Principal | Trava / Auditoria |
|---|---|---|---|
| 6 | `fazenda-confinamento` | Curva de consumo vs. metodologia Máxima, desvios de trato/balança, cobrança ativa de confirmação + foto de fezes/bebedouro. | Ferramentas determinísticas de consumo/balança; nunca altera dieta sozinho. |
| 7 | `fazenda-campo` | Registro de medicação/manejo por áudio, farol de pastagem, rotas/estoque de sal, diesel/cerca/manutenção. | Pergunta campos faltantes (pasto, prazo, evidência); grava na tool conectada. |
| 8 | `fazenda-financeiro` | *MaxScan* acelerado (12m extratos), plano matricial, NF por foto, fluxo de compra com aprovações + Open Finance (Pluggy). | HITL obrigatório (múltiplas aprovações + pré-lançamento bancário); Auditor Cross-Model. |
| 9 | `fazenda-questionador` | Auditor preditivo da metodologia Máxima: questiona dietas frente à logística local, simula cenários e cobra planos de ação. | Anti-bajulação; ancorado exclusivamente nos dados das tools e POPs Máxima. |

### Verticalização B2B (Fazenda ↔ Indústria Máxima)
| # | Agente | Escopo Principal | Trava / Auditoria |
|---|---|---|---|
| 10 | `ponte-comercial` | Recompra/cotação de núcleos por estoque de segurança, rastreio de carga da fábrica Máxima e entrega de NF para provisão na fazenda. | Exige OK do produtor + OK do técnico/comercial Máxima para confirmar pedido. |

---

## 6. Estrutura Final do Monorepo

```text
agentes-ia-maxima/
├── apps/
│   ├── mastra-server/            # Servidor Hono + Mastra (Agentes, Workflows, MCP, Webhooks, Studio)
│   └── admin-web/                # Admin Web enxuto (Next.js) — Orgs, RBAC, Carteiras, WAHA QR, Tool Grants, Telas Vermelhas
├── packages/
│   ├── governance-db/            # Drizzle ORM + Migrations SQL + RLS (Orgs, Unidades, RBAC, Grants, Audit Log)
│   ├── deterministic-tools/      # Funções puras agnósticas à origem (calcularGMD, calcularMargem, balança, pasto, matricial)
│   ├── tool-registry/            # Pool gerenciado de MCPClient + Adapters (Pluggy, REST, Ingestão Excel/PDF/OFX/XML)
│   ├── channel-whatsapp/         # ChannelAdapter próprio + Driver WAHA Plus (GOWS) + Fila pg-boss anti-ban
│   ├── sop-engine/               # Loader/validador de POPs (YAML/MD) + mesclagem com parâmetros da Organização
│   └── evals/                    # Vitest (tools/RLS) + Mastra Scorers + Promptfoo CI
├── sops/                         # Process-as-Code (POPs canônicos versionados)
│   ├── internal/                 # Financeiro, Compras, Indústria, Comercial, Consultoria
│   ├── farm/                     # Confinamento, Campo, Financeiro Fazenda, Questionador
│   └── bridge/                   # Ponte Comercial Fazenda ↔ Indústria
├── GLOSSARY.md                   # Vocabulário canônico do domínio
└── docs/
    ├── 01-arquitetura-ecossistema-ia.md
    ├── 02-guia-stack-opensource.md
    └── adr/                      # Architecture Decision Records (0001..0009)
```

---

## 7. Qualidade, Testes e Deploy
- **CI Obrigatório (desenvolvimento 100% com IA):** `tsc --noEmit` + `vitest` (ferramentas determinísticas + isolamento RLS entre Organizações) + **Mastra Scorers / Promptfoo** (anti-alucinação e aderência a POPs).
- **Deploy:** conteinerizado via **Docker** (pronto para Railway / Fly.io ou VPS com Coolify, portável para AWS/GCP), conectado ao **Supabase** e ao container **WAHA Plus (`GOWS`)**.
