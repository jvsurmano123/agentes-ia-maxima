# Referência técnica do Mastra para o Ecossistema Máxima

> Documento de apoio para agentes de código que trabalham neste repositório. Denso, por tópico, com assinaturas reais e links-fonte.
>
> **Fontes e versões lidas (2026-12-18):**
> - Documentação embarcada no pacote `@mastra/core@1.89.0` (`dist/docs/references/*.md`, versão exata do `pnpm-lock.yaml` deste repo) — fonte primária para APIs.
> - Documentação pública `https://mastra.ai/llms.txt` e `https://mastra.ai/docs/llms-full.txt` (acompanha a versão mais recente: `@mastra/core@1.91.0`, `@mastra/memory@1.45.0`, `@mastra/pg@1.41.1`, `@mastra/mcp@2.13.2`, `@mastra/observability@1.25.3`, `@mastra/evals@1.10.15` no npm nesta data).
> - Tipos `.d.ts` de `@mastra/core@1.89.0` e `@mastra/memory@1.44.0` (baixados com `npm pack` em `/tmp`, sem instalar no projeto) para confirmar que as APIs citadas existem na versão usada.
>
> Convenção: **[confirmado 1.89]** = visto nos `.d.ts`/docs do pacote 1.89; **[doc web]** = visto apenas na doc pública atual; **[não confirmado]** = inferência, verificar antes de usar.

## Sumário

1. Agentes (`Agent`, instruções dinâmicas, `generate`/`stream`)
2. `RequestContext`, chaves reservadas e `scopes`
3. Tools (`createTool`, `toModelOutput`, `transform`, `hooks`)
4. Human-in-the-loop (aprovação de tools, `suspend()`)
5. Subagentes / supervisor (hierarquia) e padrões multiagente
6. Skills (`createSkill`, resolvers dinâmicos, workspace skills)
7. Processors e guardrails
8. Memória (histórico, working memory, semantic recall, Observational Memory)
9. Knowledge (alpha) — memória compartilhada por escopo
10. Context engineering (o que vai para o contexto e quando)
11. Workflows (suspend/resume, HITL, estado)
12. Evals / scorers / datasets
13. Observabilidade
14. Model router e storage (`@mastra/pg`)
15. MCP e canais (WhatsApp)
16. Memória com escopo de Organização (análise e recomendação)
17. Aplicação no Ecossistema Máxima (arquivo:linha)

---

## 1. Agentes

Fonte: https://mastra.ai/docs/agents/overview · https://mastra.ai/reference/agents/agent

```ts
import { Agent } from '@mastra/core/agent'
new Agent({
  id, name, description?,          // description é o que o supervisor lê para decidir delegar
  instructions,                    // string | string[] | ({ requestContext, user, mastra }) => string | Promise<string>
  model,                           // 'provider/model' (model router) ou função dinâmica
  tools?, agents?, workflows?,     // objeto ou função ({ requestContext }) => ...
  skills?, workspace?, knowledge?, // skills: SkillInput[] | resolver
  memory?,                         // Memory | ({ requestContext }) => Memory
  scopes?,                         // string[] | ({ scopes, requestContext }) => string[]
  inputProcessors?, outputProcessors?, errorProcessors?,
  hooks?: { beforeToolCall?, afterToolCall? },
  scorers?, defaultOptions?, metadata?, backgroundTasks?,
})
```

- **[confirmado 1.89]** Todas as propriedades "configuráveis" (`instructions`, `model`, `tools`, `memory`, `agents`, `workflows`, `scorers`, `inputProcessors`, `outputProcessors`, `skills`) aceitam função que recebe `{ requestContext }` (e `user` quando há auth do servidor Mastra). Fonte: https://mastra.ai/docs/server/request-context
- `agent.generate(msg, opts)` → `{ text, toolCalls, toolResults, steps, usage, tripwire?, object? }`; `agent.stream(msg, opts)` → `MastraModelOutput` (`textStream`, `fullStream`, promessas de `text`, `toolCalls`, `usage`).
- Opções úteis de `generate/stream`: `memory: { resource, thread, options? }`, `scopes`, `requestContext`, `maxSteps`, `structuredOutput: { schema }`, `context: [...]` (mensagens de contexto **não salvas na memória**), `prepareStep`, `requireToolApproval`, `delegation: {...}`, `onIterationComplete`, `isTaskComplete: { scorers, strategy }`, `abortSignal`.
- Obter agente via `mastra.getAgentById(id)` para herdar storage/logger/observability da instância (um agente importado direto não recebe os serviços compartilhados).
- **Instruções que mudam a cada request quebram o cache de prompt do provedor.** A doc recomenda "parte estável primeiro" e passar dados voláteis por mensagens/`context`/signals. Fonte: https://mastra.ai/docs/guides/context-engineering
- Datas/horas devem ser calculadas dentro do callback de `instructions` com `timeZone` explícito (senão ficam congeladas no boot).
- **Agent networks (`agent.network()`) estão deprecadas** em favor de supervisor agents (`agents: {...}`). Fonte: https://mastra.ai/docs/agents/networks

### Structured output

`agent.generate(prompt, { structuredOutput: { schema: z.object({...}) } })` → `result.object` tipado. Aceita Zod, JSON Schema, Valibot. Funciona junto com tools (o modelo roda tools e no fim emite o objeto). Fonte: https://mastra.ai/docs/agents/structured-output. Útil para o `auditor-cross-model` (hoje usa contrato JSON em texto livre).

---

## 2. `RequestContext`, chaves reservadas e `scopes`

Fonte: https://mastra.ai/docs/server/request-context · https://mastra.ai/docs/memory/overview

```ts
import { RequestContext, MASTRA_RESOURCE_ID_KEY, MASTRA_THREAD_ID_KEY, MASTRA_SCOPES_KEY } from '@mastra/core/request-context'
const rc = new RequestContext<{ orgId: string }>()   // tipado: get/set só aceitam chaves declaradas
rc.set('orgId', 'acme'); rc.setRaw('infra.cache', {...}); rc.getRaw('infra.cache')
await agent.generate('...', { requestContext: rc })
```

- Também é possível declarar `requestContextSchema` (Zod) no agente/tool para validar as chaves **[confirmado 1.89 — mencionado na doc]**.
- Chaves reservadas (só o servidor deve setar; o corpo da requisição não consegue sobrescrever):
  - `MASTRA_RESOURCE_ID_KEY` — força o `resourceId` de todas as operações de memória; o servidor valida ownership de threads (403).
  - `MASTRA_THREAD_ID_KEY` — força o thread.
  - `MASTRA_SCOPES_KEY` — lista `<tipo>:<valor>` com os escopos da execução (ex.: `org:acme`). Usado pela Memory (`resource:`/`thread:`) e pela Knowledge (`org:`, `team:`...). Escopos que não são `resource:`/`thread:` são repassados para tools, processors e subagentes.
  - `MASTRA_MESSAGE_AUTHOR_KEY` — autor da mensagem em threads multiusuário.
- `scopes` por chamada: `agent.generate(msg, { scopes: ['org:acme', 'resource:user-1', 'thread:t1'] })`. Precisa concordar com `memory.resource/thread` (conflito lança erro). Uma função `scopes` no agente deve devolver todos os `resource:`/`thread:` recebidos.
- **Subagentes:** "Each delegation receives a request context whose entries are shallowly copied from the parent run, excluding run-scoped identity keys." Logo, chaves de app (como `maxima__ctx`) chegam aos subagentes; `resource:`/`thread:` não.
- Studio: `mastra dev --request-context-presets ./presets.json` cria um dropdown de contextos de teste — alternativa ao middleware que injeta contexto default no Studio deste repo.

---

## 3. Tools

Fonte: https://mastra.ai/docs/agents/tools · https://mastra.ai/reference/tools/create-tool

```ts
import { createTool } from '@mastra/core/tools'
createTool({
  id, description,
  inputSchema: z.object({...}), outputSchema?: z.object({...}),
  requestContextSchema?,                  // valida chaves do RequestContext
  requireApproval?: boolean | (args) => boolean,
  suspendSchema?, resumeSchema?,          // HITL em tempo de execução
  execute: async (inputData, context) => { /* context: requestContext, tracingContext, abortSignal, agent{threadId,resourceId}, suspend, mastra, writer */ },
  toModelOutput?: (output) => ({ type: 'content', value: [...] }),  // o que o MODELO vê (app recebe o bruto)
  transform?: { display?: {...}, transcript?: {...} },              // o que a UI/transcrição vê
})
```

- **Assinatura única** de `execute`: `(inputData, context)`. Tools em objeto literal (sem `createTool`) "falham silenciosamente".
- Se a saída não bate com `outputSchema`, o modelo recebe o erro de validação, não sua mensagem. Para falhas esperadas, lance erro ou modele o caso no schema.
- `toModelOutput` reduz o payload para o modelo; `transform` reduz/oculta para UI e transcrição. Ambos mantêm o resultado bruto para o código.
- **Hooks do agente** (aplicam-se a todas as fontes de tool: próprias, memória, toolsets, subagentes `agent-*`, workflows `workflow-*`, workspace):
  ```ts
  hooks: {
    beforeToolCall: ({ toolName, input, context }) => { /* return { proceed: false, output } para pular */ },
    afterToolCall: async ({ toolName, input, output, error }) => { /* auditoria; deve retornar void */ },
  }
  ```
  Equivale ao wrapper `withExecutionLog` do projeto, sem recriar cada tool.
- Subagentes viram tools `agent-<chave>`; workflows viram `workflow-<chave>`.
- Tools embutidas na 1.89: busca web do provedor, fetch de página, "ask user a question", "submit plan for review", task tracking (ver seção "Built-in tools" da doc de Tools).
- Seleção: `toolChoice`, `activeTools`, e `ToolSearchProcessor` para catálogos grandes.

---

## 4. Human-in-the-loop em agentes

Fonte: https://mastra.ai/docs/agents/human-in-the-loop

- Aprovação **antes** da execução: `requireApproval: true` na tool ou `requireToolApproval: true | (({ toolName, args, requestContext }) => boolean)` na chamada. O stream emite `tool-call-approval`; continuar com `agent.approveToolCall({ runId, toolCallId })` / `agent.declineToolCall({ runId, toolCallId, reason })`. Com `generate()`: `approveToolCallGenerate` / `declineToolCallGenerate`.
- Suspensão **durante** a execução: `execute: async (input, { suspend, resumeData }) => { if (!resumeData) return suspend({ pergunta }) ... }`; stream emite `tool-call-suspended`; retomar com `agent.resumeStream(resumeData, { runId, toolCallId })`. Requer storage (snapshot).
- "Automatic tool resumption" (memória + thread): a próxima mensagem do usuário pode retomar automaticamente a tool suspensa.
- Recomendação de segurança da doc: **vincular a aprovação ao fingerprint exato (toolName + args)** e checar no `beforeToolCall` (padrão "approval bound to exact arguments"). O projeto implementa algo equivalente com `HitlApproval` + Tela Vermelha.
- Aprovações e `suspend()` **propagam pela cadeia de delegação**: uma tool de especialista com `requireApproval` aparece no stream do orquestrador (`chunk.payload` identifica o subagente).
- Durable agents/stored agents só aceitam `requireToolApproval` booleano (função não é serializável).

---

## 5. Subagentes (supervisor) e padrões multiagente

Fontes: https://mastra.ai/docs/subagents (desde `@mastra/core@1.8.0`) · https://mastra.ai/docs/guides/multi-agent-systems · https://mastra.ai/docs/memory/overview#memory-in-multi-agent-systems

- `agents: { especialistaA, especialistaB }` (ou função de `requestContext`) transforma cada subagente numa tool `agent-<chave>`. O supervisor decide com base nas suas `instructions` + `description` de cada subagente (a doc pede que a `description` diga **propósito, formato de retorno e quando usar**).
- `workflows: { wf }` vira tool `workflow-<chave>`; se o workflow suspende, a tool suspende e o supervisor emite `tool-call-suspended`.
- **Ganchos de delegação** (em `defaultOptions.delegation` ou por chamada `delegation: {...}`):
  - `onDelegationStart(ctx)` → `{ proceed, rejectionReason?, modifiedPrompt?, modifiedMaxSteps?, threadMetadata? }`. `ctx` = `{ primitiveId, prompt, iteration, requestContext }`. Pode setar `ctx.requestContext.set(...)` só para o subagente.
  - `onDelegationComplete(ctx)` → `{ feedback? , resultText? }` e `ctx.bail()`. `ctx.result` traz `text, usage, finishReason, subAgentToolResults, subAgentPendingToolCalls, subAgentThreadId, subAgentResourceId`.
  - `messageFilter({ messages, primitiveId, prompt })` → controla quais mensagens do pai chegam ao subagente (padrão: **toda** a conversa do pai).
  - `hookErrorStrategy: 'throw'`; erros de hook ficam em `requestContext.get('__mastra_delegationHookErrors')`.
  - `includeSubAgentToolResultsInModelContext: true` (padrão `false`: o pai vê só o texto do subagente; o app ainda vê `subAgentToolResults`).
  - `enableResultReferences: true` → resultados ganham `[ref: x-1]` e o pai pode reaproveitá-los via `contextFromRefs` sem reescrever.
- `onIterationComplete` (por iteração do loop do pai) e `isTaskComplete: { scorers, strategy: 'all'|'any', onComplete }` (scorers de conclusão; ex.: `createRubricScorer` de `@mastra/evals/scorers/prebuilt`) fazem o supervisor iterar até cumprir critérios.
- `maxSteps` passado pelo modelo ao subagente é limitado pelo `defaultOptions.maxSteps` do subagente; `modifiedMaxSteps` substitui.
- **Memória na delegação (crítico para a Máxima):**
  - Cada delegação cria **thread novo** e `resourceId = {parentResourceId}-{agentName}` (determinístico). Subagentes diferentes **nunca** compartilham resource via delegação.
  - Subagente sem `memory` própria **herda a instância de Memory do pai** e suas opções.
  - Só o prompt de delegação e a resposta do subagente são salvos na memória do subagente; o pai repassa a conversa como contexto (filtrável).
  - Para compartilhar memória entre agentes é preciso **chamá-los diretamente** com o mesmo `resource` (working memory e semantic recall são resource-scoped por padrão).
- `abortSignal` propaga para subagentes. Subagentes não executam client tools (sem `execute`).
- `backgroundTasks: { tools: { sub: { enabled, timeoutMs } } }` + `agent.streamUntilIdle()` para delegações longas.
- Padrões (guia multiagente): **Handoff** (controle passa ao especialista), **Workflow** (caminho conhecido, auditável), **Supervisor** (um líder adapta a delegação), **Council** (vários agentes em paralelo + síntese, via `.parallel()` em workflow). "Comece com um agente; adicione agentes quando a estrutura melhorar qualidade, velocidade ou confiabilidade."

---

## 6. Skills

Fontes: https://mastra.ai/docs/skills · https://mastra.ai/reference/agents/createSkill · https://mastra.ai/docs/sandbox/skills · especificação https://agentskills.io

```ts
import { createSkill, validateSkillContent, validateSkillMetadata } from '@mastra/core/skills'
const pop = createSkill({
  name: 'orcamento-fazenda',          // slug
  description: 'Use quando ...',      // vai para o system message: decide quando carregar
  instructions: '...markdown...',     // carregado só quando o agente ativa a skill
  references?: { 'indicadores.md': '...' }, scripts?: {...}, assets?: {...},
  license?, compatibility?, 'user-invocable'?, metadata?,
})
new Agent({ ..., skills: [pop, './skills/outra'] })               // estático (inline ou caminho com SKILL.md)
new Agent({ ..., skills: async ({ requestContext, tracingContext }) => [...] }) // dinâmico por request
```

- O agente recebe as tools `skill`, `skill_read`, `skill_search` (divulgação progressiva: só `name`+`description` ficam no contexto; o corpo entra sob demanda).
- O resolver dinâmico roda **uma vez por `RequestContext`** (dentro do span `resolve-skills`) e também em leituras de metadados (`agent.listSkills()`, endpoints) — mantê-lo rápido.
- Skills de agente vencem skills de `workspace` com mesmo nome. `agent.getSkill(name)` / `agent.listSkills()` para uso programático.
- `validateSkillContent({ content, directoryName })` valida um `SKILL.md` antes de salvar (útil no `arquiteto-agentes`).
- Conteúdo que **sempre** deve valer (postura/metodologia comum) não deve ser skill — skill é para instrução "necessária só em algumas tarefas" (doc de context engineering). Regras permanentes vão em `instructions` (ou pinned context da Knowledge).

---

## 7. Processors e guardrails

Fontes: https://mastra.ai/docs/agents/processors · https://mastra.ai/docs/agents/guardrails · https://mastra.ai/reference/processors/processor-interface

Interface `Processor` (implemente só os métodos necessários):

| Método | Quando roda | Observação |
|---|---|---|
| `processInput({ messages, systemMessages, messageList, requestContext, abort })` | uma vez antes do loop | pode devolver `{ messages, systemMessages }` |
| `processInputStep({ stepNumber, model, tools, toolChoice, messages, ... })` | a cada passo do loop | devolve overrides `{ model, toolChoice, tools, systemMessages }` (= `prepareStep`) |
| `processLLMRequest({ prompt, ... })` | logo antes da chamada ao provedor | transitório: não grava na memória |
| `processLLMResponse({ chunks, state, fromCache })` | após o passo | par do anterior |
| `processOutputStream` / `processOutputResult` / `processOutputStep` | durante/após a resposta | filtrar stream, validar resposta, `abort()` |
| `processAPIError` | em `errorProcessors` | recuperar de erro do provedor |

- `abort(reason, { retry?, metadata? })` gera **tripwire** (`result.tripwire = { reason, processorId, metadata }` em `generate`; chunk `tripwire` no stream). `onViolation` no processor para auditoria.
- Ordem com memória: entrada = `[processors de memória] → [seus inputProcessors]`; saída = `[seus outputProcessors] → [processors de memória]`. **Um `abort()` em output impede que a mensagem seja salva.**
- Built-ins (`@mastra/core/processors`): `UnicodeNormalizer`, `PromptInjectionDetector`, `ModerationProcessor`, `PIIDetector`, `LanguageDetector`, `SystemPromptScrubber`, `BatchPartsProcessor`, `TokenCostControl` (limite de custo por `scope: 'resource'` + janela), `TokenLimiter`, `ToolCallFilter`, `ToolSearchProcessor`, `ResponseCache` (com escopo por tenant), `EnsureFinalResponseProcessor`, `PrefillErrorHandler`, `StreamErrorRetryProcessor`, `ProviderHistoryCompat` (padrão). Estratégias: `block | warn | detect | redact | rewrite | translate`.
- Guardrails podem rodar em paralelo (workflow como processor) e com modelo rápido.
- Retry: em `processOutputStep`/`processInputStep`, `abort(msg, { retry: true, metadata })` reexecuta o passo com `msg` anexada como lembrete de sistema (preserva cache de prompt). Exige `maxProcessorRetries: N` no `Agent` (padrão: desligado); o processor recebe `retryCount`. Útil para auto-correção de formato/metodologia (ex.: resposta sem "próximo passo" ou número sem fonte) sem descartar o turno **[confirmado 1.89: seção "Retry mechanism"]**.

---

## 8. Memória

Fontes: https://mastra.ai/docs/memory/overview · /message-history · /working-memory · /semantic-recall · /observational-memory · /memory-processors · /multi-user-threads · https://mastra.ai/reference/memory/memory-class

```ts
import { Memory } from '@mastra/memory'
new Memory({
  storage?,                 // senão usa o storage da instância Mastra
  vector?, embedder?,       // para semanticRecall
  options: {
    lastMessages?: number | false,            // padrão 10
    messageHistory?: { maxTokens, atMaxRemoveTokens? },
    readOnly?: boolean,
    semanticRecall?: boolean | { topK, messageRange, scope: 'thread'|'resource' },
    workingMemory?: { enabled, scope?: 'resource'|'thread', template? | schema?, readOnly?, agentManaged?, useStateSignals? },
    observationalMemory?: boolean | { model?, observation?: {...}, reflection?: {...}, retrieval?: boolean | {...} },
    generateTitle?: boolean | {...},
  },
})
// chamada
agent.generate(msg, { memory: { resource: 'quem-é-o-dono', thread: 'conversa', options?: { readOnly: true } } })
```

Conceitos:
- **Thread** = conversa; **Resource** = dono (usuário/entidade). Um thread pertence a **um único** `resourceId`, imutável — não reutilize o mesmo threadId com outro resource.
- O que o modelo vê: system = instructions + working memory (ou state signal) + semantic recall cross-thread + observações OM; mensagens = histórico + recall do mesmo thread + `context` da chamada + mensagem nova.
- **Working memory**: bloco persistente que o agente atualiza com a tool `updateWorkingMemory`.
  - `scope: 'resource'` (**padrão**) — compartilhado por todos os threads do mesmo `resourceId`; requer storage com tabela `mastra_resources` (pg suporta). `scope: 'thread'` — guardado no metadata do thread.
  - `template` (Markdown, **substituição total** a cada update) **ou** `schema` (Zod/JSON Schema, **merge profundo**; arrays substituídos; `null` não apaga campos opcionais declarados).
  - **Concorrência:** com `scope: 'resource'` + `@mastra/pg`, cada merge roda em transação com lock de linha (atomic merge). `await memory.supportsAtomicWorkingMemoryMerge()`.
  - API host: `memory.getWorkingMemory({ threadId, resourceId })`, `memory.updateWorkingMemory({ threadId, resourceId, workingMemory })`, `memory.mergeWorkingMemory({ threadId, resourceId, workingMemory: {...} })` (só schema + resource scope + adapter atômico) **[confirmado 1.89/1.44]**.
  - `readOnly: true` (por chamada) — agente vê, mas não ganha a tool de escrita (ideal para roteadores e subagentes).
  - Personalizar a instrução da tool: subclasse de `Memory` sobrescrevendo `getWorkingMemoryToolInstruction({ template, data })` / `getReadOnlyWorkingMemoryInstruction()`.
  - `useStateSignals: true` (experimental) entrega via state signal (`setWorkingMemory`) preservando cache de prompt.
- **Semantic recall**: RAG sobre mensagens; `scope: 'resource'` busca em todos os threads do resource (pg suporta). Precisa `vector` (ex.: `PgVector`) + `embedder`.
- **Observational Memory (OM)** (`@mastra/memory@1.1.0+`): Observer comprime mensagens em observações datadas (limiar padrão 30k tokens) e Reflector condensa (40k). Recomendado pela Mastra para conversas longas. Com OM, `lastMessages` é ignorado. Thread scope é o padrão; **`scope: 'resource'` está deprecado** ("Knowledge ... is planned to replace resource scope"). `retrieval: true` dá tool `recall` para ler mensagens originais / outros threads do resource. `observation.instruction` / `reflection.instruction` customizam o que observar. `observation.manageWorkingMemory: true` faz o Observer manter a working memory. Chame `await memory.settled()` antes de encerrar processo (serverless!). Debug: `OM_DEBUG=1`.
- **Multi-user threads**: `agent.sendMessage({ contents, attributes: { name, role } }, { resourceId, threadId })` → o modelo vê `<user name="..." role="...">`. `resourceId` deve ser a conversa (ex.: `room_<id>`), não o usuário. Atributos devem vir do servidor autenticado. Encaixa em grupos de WhatsApp.
- **Memória por request**: `memory: ({ requestContext }) => memA | memB`.
- **Processors de memória** (`MessageHistory`, `WorkingMemory`, `SemanticRecall`, `ToolCallFilter`, `TokenLimiter`) podem ser instanciados manualmente; se adicionar `WorkingMemory` processor manualmente, passe `instructionProvider: memory`.

---

## 9. Knowledge (alpha, `@mastra/core@1.82.0+`)

Fontes: https://mastra.ai/docs/knowledge/overview · /scopes-and-access · /pinned-context · /agents-and-tools · https://mastra.ai/reference/knowledge/knowledge-memory-scopes · https://mastra.ai/reference/knowledge/knowledge-class

> "Memory keeps what happens in a conversation... Knowledge holds information that outlasts any conversation and is shared across threads, agents and people." **Alpha: API pode mudar entre releases; não há guardrail contra vazamento entre escopos que o mesmo agente acessa; não expira páginas antigas.**

```ts
import { Knowledge, knowledgeMemoryScopes, knowledgeAgentScopes, encodeKnowledgeScopeId, knowledgeScopeAddress } from '@mastra/core/knowledge'
const knowledge = new Knowledge({
  id: 'maxima',
  storage,                       // ou herda da instância Mastra; @mastra/pg 1.40 tem domínio knowledge
  tools: true | { read: true | { maxTokens }, write: boolean },
  pinnedContext: true | { maxTokens, maxPins },   // exige Memory no agente
  scopes: {
    ...knowledgeMemoryScopes(),  // org:$orgId (editor), resource:$resourceId (owner), thread:$threadId (owner)
    'metas:$orgId': { description: 'Metas e referências da Organização',
      access: [{ principal: 'org:$orgId', role: 'viewer' }],
      pages: [{ key: 'metas', name: 'Metas da fazenda', description: 'GMD alvo, custo da @, ...' }],
    },
    'role:$orgId:gestor': { pinnedContext: ['metas:$orgId#metas'] },
  },
})
new Agent({ ..., knowledge, memory })            // agente ganha knowledge_search/read/page/note/... e instruções
new Mastra({ knowledge: { maxima: knowledge }, server: { apiRoutes: [...KNOWLEDGE_ROUTES] } })
```

- **Página** (markdown, nested `scope#a/b`), **nota** (fato curto atribuído ao autor, com "stamps" de visibilidade), **links** `[[scope#pagina]]`, **escopos** declarados por padrão (`team:$orgId:$teamId`), **papéis** `viewer < contributor < editor < owner` resolvidos por regra a cada tool call (nada armazenado por usuário).
- Escopos da execução vêm do **servidor**: `requestContext.set(MASTRA_SCOPES_KEY, ['org:<id>', ...])` ou `generate(msg, { scopes: [...] })`. Modelo e cliente não conseguem alterá-los.
- `scopes` no agente (lista adiciona; função substitui) permite dar **menos** acesso a um agente do que o usuário tem.
- `knowledgeAgentScopes()` dá identidade ao agente (`agent:<id>`, `agent:<id>:org:<orgId>`, `agent:persona:role:<role>`); `knowledgePersonaScopes()` fixa páginas `#persona` e `#rules` por papel/time.
- **Pinned context**: páginas fixadas por declaração (sempre entregues, mesmo acima do orçamento) ou por agente (`knowledge_pin`), entregues como **state signal** (primeiro turno: snapshot; depois: só deltas; preserva cache de prompt). Ordem de prioridade: thread (2) > resource (1) > org (0).
- Escrita pelo host (sem checagem de escopo): `knowledge.upsertPage(...)`, `addNote`, `removePage`, `movePage` — **nunca** expor como tool sem auth admin. `explainAccess(scopes, { scope })` para testes de acesso.
- Busca semântica opcional (`vector`), `knowledge_activity` lista mudanças num período (útil para PDCA: "o que mudou desde o último ciclo").
- Studio tem aba **Knowledge** (árvore e grafo).

---

## 10. Context engineering (o que vai para o contexto e quando)

Fonte: https://mastra.ai/docs/guides/context-engineering

| Necessidade | Mecanismo Mastra | Observação para a Máxima |
|---|---|---|
| Identidade, regras e restrições estáveis | `instructions` | Camada comum de metodologia + tom por frente. Parte estável **primeiro** (cache de prompt). |
| Dados de banco/API | tools | Zero banco de dados de negócio (ADR-0008): números sempre via tool. |
| Dados correntes do cliente/app | contexto inline na mensagem, ou `context: [...]` (não salvo na memória) | Metas da Organização podem entrar por `context`/instruções no fim, sem poluir histórico. |
| Base grande e estável | RAG (`createVectorQueryTool`) | A doc recomenda começar por tools diretas; RAG só se busca semântica for requisito. |
| Documentos gerenciados por usuário/org | Workspace/filesystem | — |
| Conversa recente / fatos duráveis | Memory (histórico, working memory) | — |
| Conversa longa | Observational Memory | Grupos de WhatsApp longos. |
| Eventos/estado durante a execução | Signals (`sendSignal`, `sendStateSignal`) | — |
| Instruções só para algumas tarefas | Skills dinâmicas | POPs. |

Controles de inchaço: `toModelOutput` (resultado de tool menor para o modelo), `ToolCallFilter` (remove tool calls antigas do prompt sem apagar da memória), `ToolSearchProcessor` (catálogo grande de tools), `TokenLimiter` (orçamento final), `messageFilter` + `onDelegationComplete.resultText` (fronteira de subagentes). "Friends don't let friends do compaction" — prefira OM a sumarização manual.

---

## 11. Workflows

Fontes: https://mastra.ai/docs/workflows/overview · /suspend-and-resume · /human-in-the-loop · /workflow-state · /scheduled-workflows · /control-flow

```ts
import { createWorkflow, createStep } from '@mastra/core/workflows'
const passo = createStep({
  id, inputSchema, outputSchema, suspendSchema?, resumeSchema?, stateSchema?, scorers?,
  execute: async ({ inputData, resumeData, suspendData, suspend, bail, state, setState, requestContext, mastra, runId }) => {...},
})
const wf = createWorkflow({ id, inputSchema, outputSchema, stateSchema?, schedule?: { cron, timezone, inputData } })
  .then(passo).branch([[cond, a], [cond2, b]]).parallel([x, y]).dowhile(s, cond).foreach(s, { concurrency }).map(fn)
  .commit()
const run = await mastra.getWorkflow('id').createRun()
const r = await run.start({ inputData, requestContext })   // r.status: 'success' | 'suspended' | 'failed' ...
await run.resume({ step: 'passo', resumeData, requestContext })
```

- Suspensão persiste snapshot no storage (pg) e sobrevive a restart; `suspendPayload` fica em `r.steps[stepId].suspendPayload`.
- Agente dentro de step: `createStep(agent)` ou `mastra.getAgent(...).generate(...)` no `execute`. Tool dentro de step: `createStep(tool)`.
- **Scheduled workflows** (`schedule: { cron, timezone }`) — o scheduler lê do workflow no boot; entrega "best-effort". Alternativa nativa ao `scheduler/cron-dispatcher.ts` para rotinas do PDCA (fechamento mensal, follow-ups).
- Harness: **Schedules** (`agent` envia prompt a um thread existente em cron), **Goals** (objetivo durável por thread avaliado por juiz — desde 1.43), **Background tasks**, **Durable agents**. Fonte: https://mastra.ai/docs/harness/overview.
- Time travel (re-executar a partir de um passo) e snapshots: https://mastra.ai/docs/workflows/time-travel.

---

## 12. Evals, scorers e datasets

Fontes: https://mastra.ai/docs/evals/overview · /custom-scorers · /gates-and-verdicts · /multi-turn · /running-in-ci · /datasets · /experiments

```ts
import { createScorer, runEvals, filterRun, notScorable } from '@mastra/core/evals'
const s = createScorer({ id, description, judge?: { model, instructions } })
  .preprocess(fnOuPrompt).analyze(fnOuPrompt).generateScore(fn).generateReason(fnOuPrompt)
// ao vivo no agente (assíncrono, amostrado de forma determinística pelo traceId):
new Agent({ ..., scorers: { metodologia: { scorer: s, sampling: { type: 'ratio', rate: 0.2 }, filter? } } })
// CI:
const r = await runEvals({ data: [{ input, groundTruth? } | { inputs: [t1, t2, t3] }], target: mastra.getAgent('x'),
  gates: [checks.calledTool('calcular_gmd'), checks.noToolErrors()], scorers: [{ scorer: s, threshold: 0.8 }] })
r.verdict // 'passed' | 'scored' | 'failed'
```

- `@mastra/evals/checks` (Quick Checks binários: `calledTool`, `noToolErrors`, `includes`...) e `@mastra/evals/scorers/prebuilt` (answer relevancy, faithfulness, toxicity, rubric, etc.).
- **Multi-turn**: `inputs: [...]` roda turnos no mesmo thread (requer memória) — ideal para testar o fluxo "agente pergunta meta → gestor responde → agente grava → próxima conversa usa".
- Juízes LLM: ancorar a escala de nota no prompt (o Mastra não normaliza).
- Datasets versionados + Experiments no Studio para comparar versões de prompt (regressão ao reescrever as instruções).
- `isTaskComplete` (supervisor) e `goal` usam os mesmos scorers em tempo de execução.

---

## 13. Observabilidade

Fontes: https://mastra.ai/docs/observability/overview · https://mastra.ai/docs/observability/tracing/overview · https://mastra.ai/docs/observability/feedback

```ts
import { Observability, MastraStorageExporter, SensitiveDataFilter } from '@mastra/observability'
new Mastra({ observability: new Observability({ configs: { default: {
  serviceName, exporters: [new MastraStorageExporter() /*, LangfuseExporter, OTel... */],
  spanOutputProcessors: [new SensitiveDataFilter()],
  sampling?: { type: 'always' | 'never' | 'ratio' | 'custom', ... },
  requestContextKeys?: ['organizationId', 'agentId'],      // vira metadata dos spans
} } }) })
agent.generate(msg, { tracingOptions: { tags: ['frente:fazenda'], metadata: {...}, requestContextKeys: [...] } })
```

- Spans hierárquicos de agente → LLM → tool → subagente → workflow; o Studio mostra o contexto exato enviado ao modelo (inclui working memory/observações).
- `environment` no `Mastra` adiciona o ambiente a todos os sinais. Composite storage permite mandar o domínio `observability` para outro backend (ClickHouse/DuckDB) mantendo `memory` no Postgres.
- Feedback (👍/👎 de usuário) vinculado a traces: https://mastra.ai/docs/observability/feedback — encaixa com reação no WhatsApp.

---

## 14. Model router e storage

- **Model router**: `model: 'provider/model'` (ex.: `anthropic/claude-sonnet-5-5`, `openai/gpt-6.2-sol`, `google/gemini-3.8-flash`); chave via env do provedor. Fallbacks: `model: [{ model, maxRetries }, ...]` (`ModelWithRetries[]`). Modelo dinâmico por `requestContext`. Catálogo: https://mastra.ai/models. Mastra Gateway (`mastra/<provider>/<model>`) é opcional.
- **Storage** (domínios: `memory`, `workflows`, `observability`, `scores`, `datasets`, `experiments`, `backgroundTasks`, `schedules`, `threadState`, e `knowledge`): `new PostgresStore({ id, connectionString, schemaName, max, idleTimeoutMillis, ssl })` de `@mastra/pg`. `@mastra/pg` 1.40 implementa: working memory resource-scoped com **merge atômico**, semantic recall `scope: 'resource'`, OM, workflows evented, domínio `knowledge` **[confirmado nos `.d.ts` de `@mastra/pg@1.40.1`]**. `PgVector` para embeddings. Composite storage para rotear domínios.
- Fonte: https://mastra.ai/docs/storage · https://mastra.ai/reference/storage/overview

---

## 15. MCP e canais

- **MCP client** (`@mastra/mcp`): `new MCPClient({ servers: { nome: { url, requestInit?, requireToolApproval?: boolean | fn } | { command, args } } })`; `await mcp.listTools()` (estático, nomes prefixados `servidor_tool`) vs `await mcp.listToolsets()` (por request, para credenciais por tenant → `generate(msg, { toolsets })`). Resultados de tools MCP são entrada **não confiável**: sanitizar com processors. Fonte: https://mastra.ai/docs/connections/mcp · OAuth: https://mastra.ai/docs/guides/mcp-authentication-authorization
- **MCP server** embutido (expor agentes/tools a clientes MCP): https://mastra.ai/docs/server/mcp
- **Canais** (`channels: { adapters: { whatsapp: createWhatsAppAdapter() } }` via `@chat-adapter/whatsapp`, WhatsApp **Business Cloud API** da Meta), rota `/api/agents/<id>/channels/whatsapp/webhook`, thread context, aprovação de tools com cartões, multiusuário. Fonte: https://mastra.ai/docs/channels · https://mastra.ai/integrations/channels/whatsapp. O projeto usa adapter próprio (WAHA/GOWS, ADR-0005) — o canal nativo só se aplicaria se migrasse para Cloud API.
- A2A / ACP / SDK agents: conectar agentes externos como subagentes (https://mastra.ai/docs/connections/overview).

---

## 16. Memória com escopo de Organização

**Requisito:** metas e referências (GMD alvo, GDC, custo da @, faixas do farol de pasto, piso de margem, EBITDA-alvo, CPV-alvo...) variam por empresa/fazenda. O agente **pergunta ao gestor** quando não sabe e **guarda na memória da Organização** — não por usuário nem por thread — e todos os agentes da hierarquia (orquestrador → diretores → especialistas) devem enxergar o mesmo valor.

### 16.1 Como o Mastra particiona memória (fatos que restringem o desenho)

1. Thread pertence a **um** `resourceId` imutável. Hoje o 1:1 usa `resource = orgId:userId` e o grupo usa `resource = effOrg:groupId` (`apps/mastra-server/src/memory/memory.ts:61-79`).
2. Working memory `scope: 'resource'` é compartilhada por **todos os threads do mesmo resource** — mas só desse resource. Com `resource = org:user`, uma meta dita pelo gestor ficaria presa ao gestor.
3. **Delegação isola memória:** cada chamada `agent-<id>` cria thread novo com `resourceId = {parentResourceId}-{agentName}`. Diretores e especialistas jamais leem a working memory resource-scoped do orquestrador (nem entre si) pelo caminho nativo de delegação. Fonte: https://mastra.ai/docs/memory/overview#memory-in-multi-agent-systems
4. Template Markdown = **substituição total** a cada update (risco de um agente apagar metas de outro). Schema = **merge profundo** e, com `@mastra/pg`, **merge atômico com lock de linha** (`mergeWorkingMemory`).
5. A escrita nativa é decidida pelo LLM (`updateWorkingMemory`), sem RBAC, sem trilha de quem definiu, sem confirmação.
6. OM `scope: 'resource'` está **deprecado**; a Mastra aponta **Knowledge** (alpha) como substituto para informação compartilhada entre threads/agentes/pessoas.
7. Entradas do `RequestContext` são copiadas (shallow) para subagentes, exceto chaves de identidade de run → `maxima__ctx` (Organização efetiva) chega a todos os níveis; escopos não-`resource:`/`thread:` (ex.: `org:<id>`) também.

### 16.2 Alternativas avaliadas

| Opção | Como | Prós | Contras |
|---|---|---|---|
| **A. Working memory nativa com `resource = org`** | `memory: { resource: 'org:<effOrg>', thread: ... }` em todas as chamadas | Zero código extra | Quebra a posse dos threads por pessoa (todos os 1:1 viram do mesmo resource → perfil "Pessoa" e recall misturam usuários); subagentes continuam isolados por `-agentName`; escrita livre pelo LLM; template sobrescreve. **Não recomendado.** |
| **B. Memory dedicada "Organização" acessada por tools (host API)** | Instância `Memory` separada com `workingMemory: { enabled: true, scope: 'resource', schema: MetasOrganizacaoSchema }` no mesmo `PostgresStore`; `resourceId = org:<effOrgId>`, thread sentinela `org:<effOrgId>:metas`. Tools `consultar_metas_organizacao` / `registrar_meta_organizacao` usam `getWorkingMemory` / `mergeWorkingMemory`; leitura injetada nas instruções de **todos** os agentes | Nativo do Mastra 1.89/1.44; merge atômico no pg; schema Zod valida unidades/faixas; independe da delegação (a Organização efetiva vem do `RequestContext` no servidor); RBAC e confirmação ficam na tool; auditável (gravar `definidoPor`, `em`, `fonte` no próprio schema + `audit_logs`) | Dados "dentro" do schema `mastra` (admin-web precisa ler via API do Mastra); `threadId` é obrigatório na assinatura → criar thread sentinela **[não confirmado se o thread precisa existir para resource scope; criar com `memory.createThread` por segurança]** |
| **C. Knowledge (alpha)** | `Knowledge` com `knowledgeMemoryScopes()` + escopo `metas:$orgId`; página `metas` fixada (pinned context) para os papéis; escrita por tool `knowledge_page`/`knowledge_note` ou `upsertPage` do host | Modelo conceitual exato ("informação que sobrevive à conversa, compartilhada entre agentes e pessoas"); notas atribuídas a quem disse; pinned context como state signal (cache-friendly); `knowledge_activity` para PDCA; papéis por regra; pg suporta | **Alpha** (API muda entre releases; 1.90 já mudou isolamento de escopos); exige Memory para pinned context; conteúdo é Markdown livre (validar números exige camada extra); risco de vazamento entre escopos se um run segurar mais de um `org:` (Carteira) |
| **D. GovernanceStore (`organizacoes.parametrosMetodologia`)** | Já existe JSON ≤16 KB por Organização, editável no admin-web e injetado **apenas nos POPs** (`packages/sop-engine/src/mastra-skills.ts:61-80`, `apps/mastra-server/src/agents/factory.ts:316`) | Já está em produção, com admin-web e auditoria; fora do Mastra | Não é "memória" do Mastra; hoje só chega quando um POP é carregado (diretores/orquestrador não veem); escrita pelo agente exigiria nova tool |

### 16.3 Recomendação

1. **Agora (v1): Opção B**, com contrato estável numa porta própria (`OrgMemory`), para poder trocar o backend depois:
   ```ts
   // apps/mastra-server/src/memory/org-memory.ts (proposta)
   const MetaSchema = z.object({ valor: z.number(), unidade: z.string(), definidoPor: z.string(), em: z.string(), fonte: z.enum(['gestor','orcamento','consultor']) })
   export const MetasOrganizacaoSchema = z.object({
     organizacao: z.record(z.string(), MetaSchema).optional(),               // ex.: 'piso_margem_pct'
     unidades: z.record(z.string(), z.record(z.string(), MetaSchema)).optional(), // unidadeId -> { 'gmd_alvo_kg_dia': ... }
   })
   const orgMemory = new Memory({ storage, options: { lastMessages: false,
     workingMemory: { enabled: true, scope: 'resource', schema: MetasOrganizacaoSchema } } })
   await orgMemory.mergeWorkingMemory({ threadId: `org:${effOrg}:metas`, resourceId: `org:${effOrg}`,
     workingMemory: { unidades: { [unidadeId]: { gmd_alvo_kg_dia: { valor: 1.1, unidade: 'kg/dia', definidoPor, em, fonte: 'gestor' } } } } })
   ```
   - Em `mergeWorkingMemory` (merge direto do host), `null` apaga o campo; omitir mantém. Arrays são substituídos inteiros — por isso o schema usa `z.record` (chave = meta) em vez de listas.
   - **Leitura:** resolver uma vez por run (mesmo padrão de cache por `RunState` de `factory.ts:178-246`) e anexar ao **final** das `instructions` de todos os agentes (bloco "METAS DA ORGANIZAÇÃO (definidas pelo gestor)"), ou via `context` — mantendo a camada de metodologia comum estável no início do prompt.
   - **Escrita:** só por tool, com RBAC (nível mínimo de gestor), eco de confirmação ("Confirma GMD alvo de 1,1 kg/dia para a Unidade X?") e registro em `audit_logs`. Considere `requireApproval` apenas se a meta disparar Ação Irreversível; para meta, confirmação conversacional basta.
   - **Comportamento "pergunta e lembra":** regra comum nas instruções — "Se o cálculo/diagnóstico depende de uma meta ausente em METAS DA ORGANIZAÇÃO, pergunte ao gestor antes de concluir; após confirmação, registre com `registrar_meta_organizacao`."
   - **Ajustar a regra anti-cristalização** (`memory.ts:21-27`): hoje proíbe guardar "qualquer número". Metas/referências de planejamento são parâmetros declarados pelo dono (planejado), diferentes de saldos/realizado (transacional). Sem esse ajuste, as instruções atuais contradizem o requisito.
   - Subagentes: não dependem da memória nativa da delegação — a Organização efetiva já chega a eles pelo `RequestContext`, e a tool/injeção usa `effectiveOrganizationId`.
2. **Depois (v2): avaliar Knowledge** quando sair de alpha (ou ao atualizar para ≥1.90, que adicionou mecanismos de isolamento de escopos): escopo `org:<id>` (encode com `encodeKnowledgeScopeId`), página `metas` pinada para todos os papéis, notas atribuídas para o histórico do PDCA ("meta revista em 05/11 por X porque..."), e passar `scopes: ['org:<effOrg>']` em cada `generate` do `runtime` (ou `MASTRA_SCOPES_KEY` no middleware). A porta `OrgMemory` permite migrar sem reescrever agentes.
3. **Unificar com D:** decidir uma única fonte de verdade. Sugestão: `parametrosMetodologia` continua para parâmetros técnicos de POP configurados pelo time Máxima no admin-web; metas do dono vão para `OrgMemory`. Ou migrar ambos para `OrgMemory` e expor no admin-web via `getWorkingMemory`.

Testes (Mastra-nativos): `runEvals` multi-turn (`inputs: [...]`) cobrindo "pergunta → confirma → grava → nova conversa com outro usuário da mesma Organização usa a meta" e "outra Organização da Carteira não vê a meta".

---

## 17. Aplicação no Ecossistema Máxima

### 17.1 Recursos nativos já usados (e bem usados)

| Recurso | Onde |
|---|---|
| `Agent` com `instructions`, `tools`, `skills`, `memory`, `agents` dinâmicos por `requestContext` | `apps/mastra-server/src/agents/factory.ts:431-461` (especialista), `:463-495` (diretor), `:497-549` (orquestrador) |
| Supervisor nativo (`agents` → tools `agent-<id>`), com diretores visíveis filtrados por frente | `factory.ts:529-537` |
| Skills nativas via `createSkill` + resolver dinâmico por Organização (POP canônico ⊕ override) com cache por run | `packages/sop-engine/src/mastra-skills.ts:117-148`, `factory.ts:294-345` |
| Processors de entrada com `abort()` → tripwire (RBAC, Carteira ambígua, prompt injection) e de saída (anti-alucinação) | `apps/mastra-server/src/processors/guardrails.ts:399-470`; leitura do tripwire em `apps/mastra-server/src/agents/execution.ts:47-56` |
| Memória pg com schema `mastra`, `resource`/`thread` por Organização efetiva; OM opcional com instruções anti-cristalização | `apps/mastra-server/src/memory/memory.ts:61-79`, `:156-189` |
| Workflows com `suspend()`/`resume()` para Tela Vermelha (auditoria 3 camadas, sandbox do arquiteto) | `apps/mastra-server/src/workflows/three-layer-audit.ts:448-530`, `workflows/architect-sandbox.ts:182-240` |
| Model router com fallbacks (`ModelWithRetries[]`) e modelo por papel; credenciais por Organização | `apps/mastra-server/src/models/model-resolver.ts:41-116` |
| Observability + `MastraStorageExporter` | `apps/mastra-server/src/runtime.ts:486-496` |
| `createScorer` (adapters dos scorers determinísticos) | `packages/evals/src/scorers/index.ts:1026-1080` |

### 17.2 Uso não-idiomático / pontos de atenção

1. **Instruções montadas por concatenação de strings em 5 builders** (`factory.ts:439-454`, `:475-489`, `:510-526`, `:561-570`, `:583-594`) com `REGRAS_GERAIS` (`:77-83`) e `formatTrainingInstructions` (`:351-381`). Não há "camada comum de metodologia" nem variação de tom por frente; few-shots são injetados como texto no system prompt (`:365-375`). Para a reescrita: um módulo único `buildInstructions({ camadaComum, vozDaFrente, papel, popResumo, metasOrg, contexto })`, parte estável primeiro (cache de prompt), dados voláteis (contexto/rota/metas) no fim.
2. **Frente ≠ tom:** `AgentFront` é `estrutural | interna | cliente | ponte_b2b` (`packages/shared-types/src/hierarchy.ts:11`) e governa **acesso** (`allowedFrontsFor`). O requisito de tom é `fazenda | interno | comercial` — o Diretor Comercial hoje é `interna` (`apps/mastra-server/src/hierarchy/catalog.ts:166-169`). Criar atributo separado (ex.: `voz`) em vez de reaproveitar `front`.
3. **Wrapper `withExecutionLog` recria cada tool com `createTool`** (`factory.ts:153-175`) para logar entrada/saída. Idiomático: `hooks.afterToolCall` no `Agent` (cobre também tools de memória, `agent-*` e MCP) e/ou spans de tracing. Atenção: o wrapper converte exceção em `{ status: 'ERRO_FERRAMENTA' }`, o que pode violar `outputSchema` da tool original (o modelo veria erro de validação, não a mensagem).
4. **Trilha via `inputProcessor` (`trailProcessor`, `factory.ts:106-115`)**: funciona, mas o tracing nativo já registra a árvore agente → subagente; `onDelegationStart/Complete` são o ponto nativo para registrar delegações.
5. **Delegação sem `delegation` hooks/`messageFilter`** (`execution.ts:42-46` chama `generate` só com `requestContext`, `maxSteps`, `memory`). Hoje o especialista recebe **toda** a conversa do orquestrador+diretor. `messageFilter` reduz custo/latência; `onDelegationComplete.resultText` evita repasses infiéis; `modifiedMaxSteps` controla orçamento.
6. **Diretor como "repassador"** (instrução "repasse a resposta técnica de forma fiel e concisa", `factory.ts:478`) = 3 hops de LLM reescrevendo texto. Alternativas nativas: (a) roteamento determinístico já existente (`hierarchy/router.ts`) chamando o especialista direto quando a rota é certa (padrão *handoff*), (b) `includeSubAgentToolResultsInModelContext: false` + `resultText` para o pai repassar literalmente, (c) workflow para caminhos conhecidos.
7. **Auditor com contrato JSON em texto** (`factory.ts:551-552`, parse em `workflows/three-layer-audit.ts:418-430`) → usar `structuredOutput: { schema }` (Zod) e eliminar o parse manual.
8. **Memória duplicada**: duas instâncias `Memory` (pessoa/contexto) que diferem só no template (`memory.ts:176-189`); `workingMemory` desligada por padrão e, quando ligada, `scope: 'thread'` (`memory.ts:163`) — ou seja, não há memória durável cross-thread hoje. O orquestrador repete a lógica de `memoryConfigFor` (`factory.ts:538-545` vs `:420-429`).
9. **Scorers não acoplados aos agentes**: existem em `packages/evals` mas nenhum `Agent` declara `scorers` (live evals amostrados) nem há `runEvals` com gates no CI.
10. **Serverless + OM**: se `MAXIMA_OBSERVATIONAL_MEMORY` for ligado na Vercel, chamar `await memory.settled()` antes de encerrar a função (buffer assíncrono do OM), senão perde observações.
11. **`logger: false`** na instância (`runtime.ts:513`) desliga logs úteis do Mastra (ex.: avisos de skills, hooks de delegação); preferir logger com nível `warn`.
12. Studio: o middleware que injeta contexto default (`apps/mastra-server/src/mastra/index.ts:73-88`) pode ser substituído/complementado por `mastra dev --request-context-presets` (vários perfis: gestor de fazenda, consultor com Carteira, interno).

### 17.3 Recursos não usados que ajudariam a embutir a metodologia Máxima

| Recurso | Para quê na Máxima | Fonte |
|---|---|---|
| Camada comum via `instructions` dinâmicas + `voz` por frente | Postura "amigo do produtor, foco na última linha", PDCA (planejado × realizado × causa), vocabulário (GMD, GDC, EBITDA, CPV, custo da @) iguais para todos os agentes | /docs/server/request-context |
| `OrgMemory` (working memory schema, resource `org:<id>`, `mergeWorkingMemory`) | Metas por empresa/fazenda: pergunta e lembra (seção 16) | /docs/memory/working-memory |
| Knowledge (alpha) + pinned context | Futuro: metas/orçamento aprovado e "aprendizados do PDCA" como páginas/notas por Organização | /docs/knowledge/overview |
| `processOutputStep` + `abort({ retry: true })` + `maxProcessorRetries` | Guardrail de **metodologia**: resposta com número sem fonte, sem comparação com a meta/orçamento, ou sem "próximo passo/dono/prazo" é refeita no mesmo turno | /docs/agents/processors |
| `isTaskComplete` com `createRubricScorer` no orquestrador/diretores | Critérios de "resposta Máxima completa" (planejado vs realizado, causa, impacto na última linha, ação) | /docs/subagents |
| `structuredOutput` | Auditor; diagnósticos PDCA com campos fixos (planejado, realizado, desvio, causa, ação, dono, prazo) | /docs/agents/structured-output |
| `delegation.messageFilter` / `onDelegationStart` / `onDelegationComplete` | Menos tokens, repasse fiel, orçamento de passos por especialista | /docs/subagents |
| `hooks.beforeToolCall/afterToolCall` | Trilha de auditoria de tools sem wrapper; bloqueio por fingerprint de aprovação | /docs/agents/tools |
| `toModelOutput` | Tools de ERP/MCP retornam payload enorme; o modelo recebe só o resumo necessário | /docs/agents/tools |
| `scorers` no Agent + `runEvals` (gates, multi-turn) + Datasets/Experiments | Regressão ao reescrever prompts "do zero"; medir aderência à metodologia por frente | /docs/evals/overview |
| Multi-user threads (`sendMessage` com `attributes`) | Grupos de WhatsApp: o agente sabe quem (papel) disse o quê | /docs/memory/multi-user-threads |
| Scheduled workflows / Harness Schedules | Rotinas do PDCA (fechamento mensal, cobrança de plano de ação) nativas | /docs/workflows/scheduled-workflows |
| `requestContextSchema` + `RequestContext<T>` tipado | Substituir `get(MAXIMA_CTX_KEY) as ...` por chaves validadas | /docs/server/request-context |
| `tracingOptions.tags` / `requestContextKeys` | Filtrar traces por Organização, frente, agente | /docs/observability/tracing/overview |
| `validateSkillContent` | `arquiteto-agentes` validar `SKILL.md` gerado antes do sandbox | /docs/skills |

---

## Apêndice — o que não foi confirmado / não lido

- Não li integralmente: Gateway/Platform (≈40 páginas de API do Mastra Platform), Sandboxes/Browser/LSP/Code mode, Signals (exceto o resumo no guia de context engineering), A2A/ACP, Auth (JWT/FGA), Server adapters, Harness (só overview e Goals), Datasets/Experiments (só índices), RAG reference, Voice. Não usei `llms-full.txt` completo (10,8 MB); usei `docs/llms-full.txt` (2,6 MB) e a doc embarcada no pacote 1.89 (433 arquivos) por amostragem dirigida.
- **[não confirmado]** se `getWorkingMemory`/`mergeWorkingMemory` com `scope: 'resource'` exigem que o `threadId` exista (a assinatura exige `threadId: string`).
- **[não confirmado]** comportamento de `requestContextSchema` no `Agent` além da menção na doc (tipos existem na 1.89).
- Changelog consultado: `packages/core/CHANGELOG.md` (main) até 1.91.0. A 1.90 adicionou mecanismos para manter escopos de Knowledge separados e `inputProcessors` para subagentes/juiz de goal — motivos para atualizar de 1.89 → 1.91 antes de adotar Knowledge.
- Os IDs de modelo citados na doc (ex.: `openai/gpt-6.2-sol`, `anthropic/claude-sonnet-5-5`) vêm da doc atual; confirme no catálogo https://mastra.ai/models antes de usar.
