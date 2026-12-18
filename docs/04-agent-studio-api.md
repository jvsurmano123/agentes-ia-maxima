# Máxima Agent Studio — Contrato REST (mastra-server `:4111`)

Todos os formatos de corpo/resposta são definidos em Zod em
`packages/shared-types/src/studio.ts` (fonte única). Todas as rotas abaixo exigem
`Authorization: Bearer <MASTRA_ADMIN_API_TOKEN>` e respondem com CORS aberto.

Erros seguem o envelope existente `{ error: <GovernanceErrorCode>, mensagem }`:
`ENTRADA_INVALIDA` 400 · `NAO_ENCONTRADO` 404 · `CONFLITO` 409 · `NIVEL_INSUFICIENTE` 403 ·
`AGENTE_ESTRUTURAL_PROTEGIDO` 422 · `INDEPENDENCIA_CROSS_MODEL` 422.

## Ator / aprovador (modo conveniência de desenvolvimento)

Escritas que resultam em status `ativo` (agente ou POP) exigem um ator com **Nível de
Permissão 4** efetivo na Organização (o `GovernanceStore` recalcula o nível, nunca confia
no chamador). O corpo pode trazer `ator: { userId, organizationId }`; se omitido, o
servidor resolve automaticamente um usuário Nível 4 da própria Organização (ou, para
Organizações clientes, um usuário da Organização interna com Carteira Nível 4 para ela).
Sem nenhum Nível 4 disponível → `NIVEL_INSUFICIENTE` 403.

## Agentes

| Método | Rota | Corpo | Resposta |
| --- | --- | --- | --- |
| GET | `/api/admin/organizacoes/:orgId/agentes` | — | `{ total, agentes: EffectiveAgent[], ocultos: string[] }` |
| POST | `/api/admin/organizacoes/:orgId/agentes` | `CreateAgentRequest` | `201 EffectiveAgent` |
| GET | `/api/admin/organizacoes/:orgId/agentes/:agentId` | — | `EffectiveAgent` (404 se inexistente/oculto) |
| PUT | `/api/admin/organizacoes/:orgId/agentes/:agentId` | `UpdateAgentRequest` | `EffectiveAgent` |
| POST | `/api/admin/organizacoes/:orgId/agentes/:agentId/clonar` | `CloneAgentRequest` | `201 EffectiveAgent` |
| DELETE | `/api/admin/organizacoes/:orgId/agentes/:agentId` | — | `DeleteAgentResult` (`422 AGENTE_ESTRUTURAL_PROTEGIDO` no Nível 0) |

Regras:

- **Efetivo** = `AGENT_CATALOG` canônico ⊕ overrides (`canonical_override`) ⊕ customizados
  (`custom`, `architect_sandbox`) − tombstones. `subordinateIds` de cada Diretor é recalculado
  com os agentes efetivos cujo `parentDirectorId` aponta para ele (um Nível 2 recém-criado já é
  delegável pelo Diretor, sem restart).
- `PUT` num agente canônico grava um `canonical_override` com a definição mesclada; `id` e `tier`
  são imutáveis.
- Editar `defaultModel`/`auditorModel` valida independência cross-model: o executor de qualquer
  agente com `requiresCrossModelAudit` e o `auditor-cross-model` efetivo não podem compartilhar
  família (`modelFamilyOf`). Violação → `422 INDEPENDENCIA_CROSS_MODEL`.
- `DELETE` canônico (Nível 1/2) → tombstone na Organização (não afeta outras Organizações);
  `custom`/`architect_sandbox` → hard delete. Diretor com subordinados vigentes → `409 CONFLITO`.
- Qualquer escrita invalida o cache do `DynamicAgentManager` daquela Organização
  imediatamente (ZERO restart).

## POPs / Skills (`SKILL.md`)

| Método | Rota | Corpo | Resposta |
| --- | --- | --- | --- |
| GET | `/api/admin/organizacoes/:orgId/skills` | — | `{ total, skills: SkillCatalogEntry[] }` |
| POST | `/api/admin/organizacoes/:orgId/skills` | `UpsertSkillRequest` | `201 SkillVersionRecord` |
| PUT | `/api/admin/organizacoes/:orgId/skills/:skillName` | `UpsertSkillRequest` | `SkillVersionRecord` (nova versão) |
| DELETE | `/api/admin/organizacoes/:orgId/skills/:skillName` | — | `{ skillName, versoesAfetadas }` |
| GET | `/api/admin/organizacoes/:orgId/skills/:skillName/versoes` | — | `{ skillName, versoes: SkillVersionRecord[] }` |

Regras:

- Todo POP é validado por `validateSkillPopDocument` (`@maxima/sop-engine`) antes de persistir;
  erros voltam como `400 ENTRADA_INVALIDA` com `issues`.
- `PUT` de um POP canônico do Git que ainda não tem versão na Organização cria a versão 1 do
  override (`organization_override`); demais `PUT` geram versão N+1 (snapshot imutável).
- `DELETE` só se aplica a versões da Organização (override/custom): POP canônico puro → `409 CONFLITO`
  (apagar o override restaura o POP canônico do Git).

## Playground Multi-Persona

| Método | Rota | Corpo | Resposta |
| --- | --- | --- | --- |
| GET | `/api/admin/organizacoes/:orgId/personas` | — | `{ personas: PlaygroundPersona[] }` |
| POST | `/api/chat/simulate` | `PlaygroundSimulateRequest` | `PlaygroundSimulateResponse` (Raio-X) |
| POST | `/api/chat/simulate/stream` | `PlaygroundSimulateRequest` | NDJSON de `PlaygroundStreamEvent` (ao vivo, termina em `final`) |

- `targetAgentId` omitido ou `orquestrador` → fluxo completo do Ponto Único (identidade →
  anti prompt-injection → roteamento → Carteira → RBAC → execução). Outro id → teste direto do
  agente efetivo (mesmos guardrails de identidade/RBAC).
- `targetOrganizationId` → aplica a Carteira diretamente (sem desambiguação).

### Playground ao vivo (`/api/chat/simulate/stream`)

Mesma entrada e mesmo resultado do `/api/chat/simulate`, mas a execução chega passo a passo.
Autenticação e validação do corpo acontecem **antes** de abrir o stream: `401` e `400` continuam
em JSON. Depois disso a resposta é `application/x-ndjson` (`cache-control: no-store`), com um
evento por linha (`PlaygroundStreamEventSchema` em `shared-types/src/studio.ts`):

| Evento | Quando |
| --- | --- |
| `start` | Sempre o primeiro: `correlationId`, `targetAgentId`, `mode`, `modelUsed` e `critico` |
| `routing` | Decisão de roteamento (Diretor, especialista, pontuação, motivo) |
| `agent` | Um agente começou a trabalhar (cada salto de delegação) |
| `skills` | POPs carregados por um agente |
| `tool-resolution` | Ferramentas concedidas e capacidades que faltam para o agente |
| `tool-start` / `tool-end` | Chamada de ferramenta (`kind`: determinística ou externa), com saída ou erro e duração |
| `guardrail` | Bloqueio de guardrail (prompt-injection, RBAC, catálogo…) |
| `stage` | Etapas do Workflow Crítico: `executor` → `auditor` → `aprovacao_humana` → `finalizacao` |
| `text-delta` | Texto parcial do agente de topo. **Nunca** no Workflow Crítico, que só mostra texto depois da auditoria |
| `final` | Fonte da verdade: a mesma `PlaygroundSimulateResponse` do endpoint JSON, que substitui o texto parcial |
| `error` | Falha depois de aberto o stream (`code`, `message`) |
| `ping` | A cada 10 s, para manter a conexão viva |

Se o cliente desconectar, a execução é cancelada. O Admin consome o stream pelo proxy
same-origin `/api/studio/api/chat/simulate/stream`, que repassa NDJSON sem bufferizar.

### Conversas do Playground (`/api/chat/conversas`)

Cada execução do Playground ao vivo vira um turno de uma **Conversa do Playground** salva
(migration `0006_playground_conversas.sql`). A conversa pertence ao **operador** do Admin Web,
identificado pelo cabeçalho `x-operator-id`. Esse cabeçalho é definido **só** pelo proxy
server-side do Admin Web: o `id` do usuário do Supabase, ou `local` com a auth desabilitada.
Um valor enviado pelo navegador é descartado.

O turno só é gravado quando o corpo do stream traz `sessionThreadId` (UUID, que vira o id da
conversa) e `playgroundConversa` (`organizationId`, `personaUserId`, `personaNome`, `alvo`,
`targetOrganizationId`). A gravação acontece antes do evento `final`/`error`, inclusive quando a
execução é interrompida (`estado: interrompido`). Os eventos ficam guardados com o instante
relativo (`t`, em ms), sem `ping`, `text-delta` e `final`. Se a gravação falhar, a simulação não
é afetada (o erro só vai para o log).

| Método | Rota | Corpo | Resposta |
| --- | --- | --- | --- |
| GET | `/api/chat/conversas?organizationId=` | — | `{ conversas: PlaygroundConversaResumo[] }` (mais recentes primeiro) |
| GET | `/api/chat/conversas/:id?organizationId=` | — | `PlaygroundConversaDetalhe` (turnos com `resposta`, `erro` e `eventos`) |
| PATCH | `/api/chat/conversas/:id?organizationId=` | `{ titulo }` | `PlaygroundConversaResumo` |
| DELETE | `/api/chat/conversas/:id?organizationId=` | — | `204` |

- Sem `x-operator-id` → `400 ENTRADA_INVALIDA`. Uma conversa de outro operador (ou de outra
  Organização) → `404 NAO_ENCONTRADO`.
- Ao reabrir, o Admin reaplica os eventos no mesmo reducer da execução ao vivo
  (`reconstruirExecucao` em `admin-web/src/lib/playground.ts`) e reutiliza o mesmo
  `sessionThreadId`. Assim o agente continua com a memória da conversa.

## Telas Vermelhas

`POST /api/admin/organizacoes/:orgId/telas-vermelhas/:id/decidir` aceita
`{ aprovador: { userId, organizationId }, decisao, justificativa? }` **ou**
`{ decisao, justificativa?, aprovadorUserId? }` (conveniência: resolve o usuário Nível 4 da
Organização quando `aprovador` é omitido).
