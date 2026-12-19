# Máxima Agent Studio — Contrato REST (mastra-server `:4111`)

Todos os formatos de corpo/resposta são definidos em Zod em
`packages/shared-types/src/studio.ts` (fonte única). Todas as rotas abaixo exigem
`Authorization: Bearer <MASTRA_ADMIN_API_TOKEN>` e respondem com CORS aberto.

Erros seguem o envelope existente `{ error: <GovernanceErrorCode>, mensagem }`:
`ENTRADA_INVALIDA` 400 · `NAO_AUTORIZADO` 401/403 · `NAO_ENCONTRADO` 404 · `CONFLITO` 409 ·
`NIVEL_INSUFICIENTE` 403 · `AGENTE_ESTRUTURAL_PROTEGIDO` 422 · `INDEPENDENCIA_CROSS_MODEL` 422.

## Operador (ADR-0012)

O Admin é da equipe Máxima. O proxy do Admin Web envia `x-operator-id` (o `authUserId` do
Supabase) em toda chamada, e o servidor o resolve para o usuário da Organização interna,
com o Nível real dele. Esse usuário é o **ator de toda escrita** e aparece na auditoria.

- Login de fazenda, conta sem vínculo ou usuário inativo → `NAO_AUTORIZADO` em qualquer rota
  `/api/admin/*` (exceto `/api/admin/auth/*`). O Admin mostra "acesso restrito à equipe Máxima".
- Escrever no Studio (agentes e POPs) exige **Nível 4** na camada: o próprio na Máxima e no
  Modelo Fazenda; numa fazenda, o Nível 4 interno ou a Carteira com Nível 4 para ela. Abaixo
  disso → `NIVEL_INSUFICIENTE` 403.
- Status `ativo` continua exigindo Aprovação Humana de Nível 4 efetivo na Organização (o
  `GovernanceStore` recalcula o nível, nunca confia no chamador).
- Sem login (`x-operator-id` ausente ou `local`): em produção → `NAO_AUTORIZADO`. Fora de
  produção vale o ator automático de desenvolvimento, que usa o `ator` do corpo ou um usuário
  Nível 4 da Organização (ou da interna, com Carteira Nível 4 para a fazenda).
- `GET /api/admin/auth/me` devolve `acessoAdmin` (`false` para usuário de fazenda) e as
  `organizacoes` que o operador vê, com `via`: `propria` (a Máxima), `carteira` ou `nivel4`
  (o Nível 4 interno vê todas as fazendas).

## Camadas: Máxima, Modelo Fazenda e fazendas (ADR-0012)

Cada Organização recebe só a **Equipe de Agentes** do seu tipo: a Máxima (`interna`) tem 38
agentes canônicos e cada fazenda (`cliente`) tem 23, herdados do **Modelo Fazenda**.

- `?escopo=modelo_fazenda` (só na Organização interna) seleciona a camada do Modelo nas rotas
  de agentes e POPs; sem o parâmetro (ou `escopo=organizacao`) vale a própria Organização.
  Escopo do Modelo numa fazenda → `400 ENTRADA_INVALIDA`.
- Catálogo efetivo de uma fazenda = Git (equipe da fazenda) ⊕ Modelo ⊕ registros da fazenda.
  Na Máxima: Git (equipe interna) ⊕ registros da Máxima.
- `EffectiveAgent.heranca` = `{ origem, estado, camposAjustados, secoesAjustadas,
  statusAjustado, ajustadoNoModelo }`:
  - `origem`: camada onde o agente nasceu (`padrao` = Git, `modelo_fazenda` ou `organizacao`);
  - `estado`: `padrao` (herdado sem Ajuste nesta camada), `ajustado` ou `exclusivo` (nasceu aqui).
- `SkillCatalogEntry.heranca` = `{ origem, estado, ajustadoNoModelo }` (o POP é herdado inteiro).
- Qualquer escrita no Modelo invalida o cache de todas as fazendas.

## Agentes

| Método | Rota | Corpo | Resposta |
| --- | --- | --- | --- |
| GET | `/api/admin/organizacoes/:orgId/agentes` | — | `{ total, agentes: EffectiveAgent[], ocultos: string[], ocultosDetalhe: AgenteOculto[] }` |
| POST | `/api/admin/organizacoes/:orgId/agentes` | `CreateAgentRequest` | `201 EffectiveAgent` |
| GET | `/api/admin/organizacoes/:orgId/agentes/:agentId` | — | `EffectiveAgent` (404 se inexistente/oculto) |
| PUT | `/api/admin/organizacoes/:orgId/agentes/:agentId` | `UpdateAgentRequest` | `EffectiveAgent` |
| POST | `/api/admin/organizacoes/:orgId/agentes/:agentId/clonar` | `CloneAgentRequest` | `201 EffectiveAgent` |
| DELETE | `/api/admin/organizacoes/:orgId/agentes/:agentId` | — | `DeleteAgentResult` (`422 AGENTE_ESTRUTURAL_PROTEGIDO` no Nível 0) |
| POST | `/api/admin/organizacoes/:orgId/agentes/:agentId/impacto` | `UpdateAgentRequest` | `ImpactoModelo` (prévia; nada é gravado) |
| POST | `/api/admin/organizacoes/:orgId/agentes/:agentId/voltar-ao-padrao` | `VoltarAoPadraoRequest` | `EffectiveAgent` |
| POST | `/api/admin/organizacoes/:orgId/agentes/:agentId/restaurar` | `RestaurarAgenteRequest?` | `EffectiveAgent` |
| POST | `/api/admin/organizacoes/:orgId/agentes/:agentId/promover` | `PromoverAgenteRequest?` | `{ agentes, pops, agente }` |

Regras:

- **Efetivo** = equipe canônica do tipo da Organização ⊕ camadas (Modelo, se fazenda; depois a
  própria) com Ajustes (`canonical_override`, `modelo_override`) e agentes nascidos nelas
  (`custom`, `architect_sandbox`) − ocultos. `subordinateIds` de cada Diretor é recalculado
  com os agentes efetivos cujo `parentDirectorId` aponta para ele (um Nível 2 recém-criado já é
  delegável pelo Diretor, sem restart).
- `POST` cria um agente da camada: na fazenda, um **Agente Exclusivo**. A frente precisa ser da
  equipe (`interna` na Máxima; `cliente` ou `ponte_b2b` no Modelo e nas fazendas), senão `400`.
- `PUT` num agente herdado grava um **Ajuste parcial**: só os campos e as seções do treinamento
  que diferem da camada de cima (`status` também é herdável). `id` e `tier` são imutáveis.
- `PUT` no Modelo vale na hora para todas as fazendas. Com `aplicarEmTodas: true`, apaga também
  o Ajuste das fazendas nas partes alteradas (auditado `modelo_fazenda.aplicado_em_todas`). A
  prévia (`/impacto`) lista as fazendas que `recebem` e as `comAjusteProprio`, parte por parte.
- `voltar-ao-padrao` remove do Ajuste os `campos`, as `secoes` do treinamento, o `status` ou
  `tudo` (o agente volta a seguir a camada de cima).
- `restaurar` desfaz o ocultar **na camada onde ele foi feito** (oculto no Modelo só se
  restaura no Modelo → `409` na fazenda).
- `promover` (Nível 4, Agente Exclusivo de fazenda) move para o Modelo a definição, o
  treinamento e os POPs exclusivos do agente; um Diretor leva junto os especialistas exclusivos
  dele. Auditado `modelo_fazenda.agente_promovido`.
- Editar `defaultModel`/`auditorModel` valida independência cross-model: o executor de qualquer
  agente com `requiresCrossModelAudit` e o `auditor-cross-model` efetivo não podem compartilhar
  família (`modelFamilyOf`). Violação → `422 INDEPENDENCIA_CROSS_MODEL`.
- `DELETE` de agente herdado (Nível 1/2) → oculta só nesta camada (ocultar no Modelo some de
  todas as fazendas); agente nascido na camada → hard delete. Diretor com subordinados vigentes
  → `409 CONFLITO`.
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
| POST | `/api/admin/organizacoes/:orgId/skills/:skillName/impacto` | — | `ImpactoModelo` (prévia de uma versão nova do POP no Modelo) |

Regras:

- Todo POP é validado por `validateSkillPopDocument` (`@maxima/sop-engine`) antes de persistir;
  erros voltam como `400 ENTRADA_INVALIDA` com `issues`.
- `PUT` de um POP canônico do Git que ainda não tem versão na Organização cria a versão 1 do
  override (`organization_override`); demais `PUT` geram versão N+1 (snapshot imutável).
- `DELETE` só se aplica a versões da camada (override/custom): POP herdado puro → `409 CONFLITO`
  (apagar a versão própria volta ao POP da camada de cima).
- Todas as rotas aceitam `?escopo=modelo_fazenda`. A listagem traz só os POPs dos agentes da
  equipe. No Modelo, `PUT` aceita `aplicarEmTodas` (apaga a versão própria das fazendas;
  auditado `modelo_fazenda.pop_aplicado_em_todas`).

## Pedidos das fazendas (Pedidos de Agente)

Na fazenda, quando alguém pede um agente novo ao Max, o pedido é registrado sem LLM, com
protocolo (o Playground não grava). A equipe Máxima atende ou recusa pela fila do Admin.

| Método | Rota | Corpo | Resposta |
| --- | --- | --- | --- |
| GET | `/api/admin/pedidos-agente?status=&limit=` | — | `{ pedidos: PedidoAgente[] }` (fazendas que o operador vê) |
| GET | `/api/admin/organizacoes/:orgId/pedidos-agente?status=&limit=` | — | `{ pedidos: PedidoAgente[] }` |
| PUT | `/api/admin/organizacoes/:orgId/pedidos-agente/:pedidoId` | `AtualizarPedidoAgenteRequest` | `AtualizarPedidoAgenteResponse` |
| POST | `/api/admin/organizacoes/:orgId/pedidos-agente/:pedidoId/avisar` | — | `AtualizarPedidoAgenteResponse` |

Regras:

- Transições: `novo` → `em_analise` | `atendido` | `recusado`; `em_analise` → `novo` |
  `atendido` | `recusado`. `atendido` e `recusado` são finais (`409` para mudar).
- `agenteId` (opcional na API; o Admin exige ao marcar `atendido`) precisa ser um agente do
  catálogo da fazenda. `agenteEscopo` (`modelo_fazenda` ou `organizacao`) é resolvido pelo
  servidor quando omitido. `recusado` exige `motivo` (mínimo de 3 caracteres).
- Ao concluir, o Max avisa quem pediu pelo WhatsApp. A resposta traz `aviso`: `enviado`,
  `pendente` (sem sessão ou sem telefone: o Admin mostra "avise manualmente") ou
  `nao_aplicavel`. `/avisar` tenta de novo.
- Mudar o status ou reenviar o aviso exige o mesmo Nível das escritas do Studio (4) na fazenda;
  o operador fica como ator.
- Auditoria: `pedido_agente.criado` e `pedido_agente.atualizado`, na fazenda.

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
