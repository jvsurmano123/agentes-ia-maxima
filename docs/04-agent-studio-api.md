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
- Sem login: fora de `/api/admin/auth/*`, em produção, a falta de `x-operator-id` responde
  `401 OPERADOR_OBRIGATORIO` e registra a recusa na auditoria da Organização interna (só rota,
  método e `correlationId`). Com o cabeçalho presente, `local` ou identificador que não seja
  usuário ativo da Organização interna → `403 NAO_AUTORIZADO`. Fora de produção vale o ator
  automático de desenvolvimento, que usa o `ator` do corpo ou um usuário Nível 4 da Organização
  (ou da interna, com Carteira Nível 4 para a fazenda).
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
- `EffectiveAgent.modeloPadrao` é o valor de `defaultModel` que significa **Padrão da
  plataforma**: quem escolhe o modelo é a Função de IA do agente na Central de IA (ADR-0014).
  `funcaoIa` diz qual: `roteador` (o Max e os Diretores), `executor` (especialistas e o
  Arquiteto) ou `auditor`. Outro valor é o modelo do próprio agente: `conexao:<id>/<modelo>`
  (um modelo de uma Conexão de IA) ou um id do Model Router (formato antigo). Ele vira o
  primeiro degrau da cadeia; o principal e o reserva da função continuam atrás dele.
- Editar `defaultModel`/`auditorModel` valida independência cross-model: o executor de qualquer
  agente com `requiresCrossModelAudit` e o `auditor-cross-model` efetivo não podem compartilhar
  família. No Padrão da plataforma, vale a família que a função Executor (ou Auditor) usa
  agora. Violação → `422 INDEPENDENCIA_CROSS_MODEL`.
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
| `agent` | Um agente começou a trabalhar (cada salto de delegação). Quando outro agente o chamou, traz `de` e `mensagem`; ao entregar, um segundo evento sai com `fase: "fim"` e `resposta` (textos de até 280 caracteres) |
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

### Escritório 3D (`/api/admin/organizacoes/:orgId/escritorio`)

| Método | Rota | Corpo | Resposta |
| --- | --- | --- | --- |
| GET | `/api/admin/organizacoes/:orgId/escritorio?desde=ISO` | — | `EscritorioResponse`: atendimentos com a conversa entre os agentes, rotinas e Telas Vermelhas abertas |

Alimenta a tela **Escritório 3D** do Admin, que consulta a rota a cada 3 s. Exige leitura da
Organização (Nível 2 ou acima). Sem `desde`, cobre as últimas 24 h, que também é o limite.

- **WhatsApp**: aparece ao vivo. O andamento é gravado no próprio registro da mensagem recebida,
  no máximo uma vez a cada 800 ms. Registros anteriores a esta versão não têm as falas entre agentes.
- **Playground**: só os turnos de quem está consultando, e só depois que o turno termina.
- Telefones saem mascarados; textos e dados saem cortados. Nada novo é enviado a modelo de IA.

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

## Central de IA (ADR-0014)

Conexões de IA (fornecedor, endpoint e chave) e o modelo de cada Função de IA. As conexões
pertencem à Organização interna (a Máxima) e valem para todas as Organizações. Formatos em
`packages/shared-types/src/admin.ts` (seção "Central de IA").

| Método | Rota | Corpo | Resposta |
| --- | --- | --- | --- |
| GET | `/api/admin/ia` | — | `CentralIaResponse`: conexões, funções (cadeia e situação), alertas, variáveis do servidor, regra Cross-Model e `cofreEfemero` |
| POST | `/api/admin/ia/conexoes` | `CreateConexaoIaRequest` | `201 SalvarConexaoIaResponse` (a conexão e o primeiro teste) |
| PUT | `/api/admin/ia/conexoes/:id` | `UpdateConexaoIaRequest` | `SalvarConexaoIaResponse` (testa quando muda a chave ou o endpoint, ou quando reativa) |
| DELETE | `/api/admin/ia/conexoes/:id` | — | `{ ok: true }` (`409 CONFLITO` se uma função ou um agente usa a conexão) |
| POST | `/api/admin/ia/conexoes/:id/testar` | — | `TestarConexaoIaResponse` (lista os modelos) |
| PUT | `/api/admin/ia/funcoes/:funcao` | `UpdateIaFuncaoRequest` | `IaFuncaoEstado` |
| POST | `/api/admin/ia/funcoes/:funcao/testar` | — | `TestarIaFuncaoResponse` (uma chamada mínima pela cadeia) |
| GET | `/api/admin/organizacoes/:orgId/studio/modelos` | — | `StudioModelosResponse` (modelos das conexões ativas e o que o Padrão da plataforma usa) |

- As rotas `/api/admin/ia*` exigem operador da Máxima com **Nível 4** (`403 NIVEL_INSUFICIENTE`).
  Toda escrita é auditada com o operador e o antes/depois de cada campo.
- A chave é só de escrita: nenhuma resposta, log ou auditoria a traz (só `hasKey` e `keyHint`).
  Com banco persistente e sem `CREDENTIALS_ENCRYPTION_KEY`, gravar chave → `503 COFRE_SEM_CHAVE_MESTRA`.
- Tipos: `anthropic`, `google`, `openai`, `deepseek`, `groq` e `openai_compativel` (este exige
  endpoint). O endpoint vale para todos os tipos; endereço interno (rede privada, metadados da
  nuvem) é recusado no teste e na execução.
- Funções: `roteador`, `executor`, `auditor`, `transcricao` (só `groq`, `openai` e
  `openai_compativel`; `parametros.idioma`, padrão `pt`) e `fala` (desligada → `400`).
  Reserva sem principal → `400`. Auditor (principal ou reserva) na família do principal do
  Executor → `422 INDEPENDENCIA_CROSS_MODEL`.
- Cada chamada monta a cadeia na hora: modelo do agente (se escolhido) → principal → reserva →
  variável do servidor (só para completar até 2 degraus). Conexão desativada, sem chave ou com
  chave ilegível é pulada. A falha passa na hora ao próximo degrau, sem repetir o mesmo modelo.
- Alertas (`principal_falhou`, `conexao_desativada`, `chave_ilegivel`, `sem_modelo`,
  `modelo_do_agente_indisponivel`) vão para a auditoria da Máxima como `ia.alerta`, no máximo
  1 por função e tipo a cada 10 minutos.
- O Raio-X do Playground mostra o modelo que de fato respondeu (`modelo (reserva)` quando foi o
  reserva).

## Número da Máxima e Grupos de Área (ADR-0015)

Um só número (a sessão `maxima` da Organização interna) atende os grupos de todas as
Organizações. Cada Grupo de Área pertence a uma Organização (e, se quiser, a uma Unidade) e
atende as Áreas escolhidas (os Diretores da Equipe da Organização) ou todas. Formatos em
`packages/shared-types/src/whatsapp-grupos.ts`.

| Método | Rota | Corpo | Resposta |
| --- | --- | --- | --- |
| GET | `/api/admin/whatsapp/visao-geral` | — | `GruposWhatsappVisaoGeral`: número, grupos de todas as Organizações, grupos que aguardam configuração (`aguardando`, ao vivo), `erroAoVivo`, kits em andamento e `permissoes` de quem pede |
| GET | `/api/admin/whatsapp/numero` | — | `NumeroMaxima` (situação, telefone, perfil; o banner do Admin consulta esta rota) |
| POST | `/api/admin/whatsapp/numero/registrar` | — | `201 NumeroMaxima` (cria a sessão `maxima` na Organização interna e prepara a instância no provedor); `200` se já existe |
| PUT | `/api/admin/whatsapp/numero/perfil` | `PerfilNumeroRequest` | `NumeroMaxima` (nome e foto do perfil) |
| PUT | `/api/admin/whatsapp/grupos/:wahaGroupId` | `GrupoAreaConfigRequest` | `GrupoAreaResumo` (configura um grupo em que o número está, ou muda a configuração) |
| GET | `/api/admin/organizacoes/:orgId/whatsapp/grupos` | — | `{ grupos: GrupoAreaResumo[] }` |
| GET | `/api/admin/organizacoes/:orgId/whatsapp/areas` | — | `{ areas: AreaGrupo[] }` (Diretores da equipe efetiva, com o rótulo curto) |
| GET | `/api/admin/organizacoes/:orgId/whatsapp/grupos/:grupoId` | — | `GrupoAreaDetalhe` (participantes com a situação de cada um) |
| POST | `/api/admin/organizacoes/:orgId/whatsapp/grupos/:grupoId/sincronizar` | — | `GrupoAreaDetalhe` (relê os participantes no WhatsApp) |
| PATCH | `/api/admin/organizacoes/:orgId/whatsapp/grupos/:grupoId` | `AtualizarGrupoAreaRequest` | `GrupoAreaResumo` (pausar ou retomar o Max, renomear) |
| DELETE | `/api/admin/organizacoes/:orgId/whatsapp/grupos/:grupoId` | — | `{ ok: true }` (tira a configuração; o grupo continua no WhatsApp e volta a aguardar) |
| POST | `/api/admin/organizacoes/:orgId/whatsapp/grupos/:grupoId/membros` | `AtualizarMembrosRequest` | `AtualizarMembrosResultado` (`adicionados`, `removidos`, `naoAdicionados` e `conviteUrl`) |
| GET | `/api/admin/organizacoes/:orgId/whatsapp/grupos/:grupoId/convite` | — | `{ conviteUrl }` |
| GET | `/api/admin/organizacoes/:orgId/whatsapp/kit/sugestao?unidadeId=` | — | `SugestaoKit` (Geral + um grupo por Área, membros já marcados, `jaExiste` por grupo) |
| POST | `/api/admin/organizacoes/:orgId/whatsapp/kits` | `CriarKitRequest` | `201 KitWhatsapp` (os grupos são criados em segundo plano) |
| GET | `/api/admin/organizacoes/:orgId/whatsapp/kits/:kitId` | — | `KitWhatsapp` (progresso; cada consulta também faz o kit andar) |
| GET | `/api/admin/organizacoes/:orgId/usuarios/:usuarioId/grupos-whatsapp` | — | `{ grupos: GrupoDaPessoa[] }` (grupos de todas as Organizações em que o telefone está; `podeRemover`) |
| POST | `/api/admin/organizacoes/:orgId/usuarios/:usuarioId/remover-dos-grupos` | `RemoverDosGruposRequest` | `RemoverDosGruposResultado` (`removidos` e `falhas`) |

Regras:

- **Número.** É a sessão `maxima`; sem ela, uma sessão da Organização interna (perfil interno
  primeiro, depois pelo nome). A escolha não olha a conexão: se o número cai, ele aparece
  desconectado e o Admin mostra o alerta, em vez de outra sessão tomar o lugar. Desconectar
  mantém o telefone gravado, para mostrar qual número reconectar e para o número continuar
  reconhecido nos grupos; um valor vazio do provedor também não apaga o telefone.
- **Lista de grupos.** `participantes` não conta o próprio número; `chamadas7d` conta as
  respostas do Max nos últimos 7 dias, sem a apresentação.
- **Permissões.** Leitura: qualquer operador do Admin. O número (registrar, perfil) é do Nível 4
  da Máxima. Grupos, membros, kit e saída dos grupos: Nível 4 da Máxima, ou o CLC para as
  Organizações da Carteira dele; os grupos da própria Máxima ficam com o Nível 4. Sem
  permissão → `403 NIVEL_INSUFICIENTE`.
- **Configurar.** O id precisa terminar em `@g.us` (`400`). As Áreas precisam ser Diretores da
  equipe efetiva da Organização (`400`); sem Área, marque `todasAreas`. Grupo configurado em
  outra Organização → `409` (tire a configuração lá antes). Grupo novo exige o número registrado
  (`409`). Na primeira configuração, com `apresentar` (padrão `true`), o Max se apresenta no
  grupo; a apresentação fica guardada como mensagem do Max, então responder a ela chama o Max.
- **Participantes.** `situacao`: `numero_maxima`, `cadastrado` (usuário da Organização),
  `equipe_maxima` (com `observacao` quando a Organização não está na Carteira da pessoa e ela não
  é Nível 4: o Max a atende como quem não tem cadastro), `organograma_sem_cadastro` (telefone na
  Ficha da Organização) e `nao_cadastrado`. O telefone é comparado com e sem o 9º dígito.
- **Membros e convite** só nos grupos em que o número é administrador (`409` nos outros). Quem
  a privacidade do WhatsApp impede de adicionar volta em `naoAdicionados`, com o link de convite.
- **Kit.** Exige o número registrado e conectado (`409`). Nomes repetidos ou grupo sem pessoas
  → `400`; um kit por vez em cada Organização (`409`). Cada grupo é criado pelo número com a
  descrição padrão, "só administradores editam", a foto (`WHATSAPP_LOGO_URL`), os
  administradores promovidos e a apresentação do Max. Entre um grupo e outro há um intervalo de
  15 s. Na Vercel cada execução cria o que cabe em 40 s; a consulta do kit e a visão geral
  retomam o resto. Um item interrompido depois de marcado `criando` vira `falhou` (não é criado
  de novo). Status: `em_andamento`, `concluido`, `concluido_com_falhas` ou `falhou`.
- **Falha do provedor** (Evolution/WAHA) → `502 GATEWAY_WHATSAPP_ERRO` com a mensagem, sem
  segredos.
- **Auditoria** (na Organização do grupo): `whatsapp.grupo_configurado`,
  `whatsapp.grupo_pausado`, `whatsapp.grupo_retomado`, `whatsapp.grupo_configuracao_removida`,
  `whatsapp.grupo_membros`, `whatsapp.pessoa_removida_do_grupo` e `whatsapp.kit_concluido`; na
  Máxima, `whatsapp.numero_registrado`.
- **Playground.** `POST /api/chat/simulate` com `channel: "whatsapp_group"` e o `chatId` de um
  Grupo de Área simula a pergunta naquele grupo (regras, Áreas e Nível de quem não tem cadastro).
- **Rotinas.** `payload.destino` (`DestinoRotina`): `grupo_da_area` (padrão), `grupo` com
  `grupoId`, ou `privado` com `usuarioId`. Sem destino possível, a execução falha antes de rodar.
  A resposta traz `modoEnvio` e `versao`. Em `…/agendamentos/:agendamentoId` (Nível 4, ADR-0024):
  `PUT /modo-envio` com `{ modoEnvio, versao }` (409 se a rotina ou o destino mudou desde a
  revisão), `POST /previa` (mensagens com contato mascarado, sem enviar nem gravar),
  `POST /simular` (só contagens) e `POST /executar` (envia de verdade; 409 se já está em execução).

