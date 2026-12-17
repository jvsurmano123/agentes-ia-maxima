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

- `targetAgentId` omitido ou `orquestrador` → fluxo completo do Ponto Único (identidade →
  anti prompt-injection → roteamento → Carteira → RBAC → execução). Outro id → teste direto do
  agente efetivo (mesmos guardrails de identidade/RBAC).
- `targetOrganizationId` → aplica a Carteira diretamente (sem desambiguação).

## Telas Vermelhas

`POST /api/admin/organizacoes/:orgId/telas-vermelhas/:id/decidir` aceita
`{ aprovador: { userId, organizationId }, decisao, justificativa? }` **ou**
`{ decisao, justificativa?, aprovadorUserId? }` (conveniência: resolve o usuário Nível 4 da
Organização quando `aprovador` é omitido).
