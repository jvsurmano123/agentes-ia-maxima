/**
 * Fábrica dos 32 agentes canônicos Mastra da hierarquia de 3 níveis (ADR-0010).
 *
 * - Nível 0: `orquestrador` (Ponto Único; delega aos Diretores e ao `arquiteto-agentes`),
 *   `auditor-cross-model` (família de modelo distinta, sem histórico) e `arquiteto-agentes`.
 * - Nível 1: 7 Diretores com `agents` = seus especialistas (delegação nativa
 *   `agent-<id>`), consolidando as respostas.
 * - Nível 2: 22 Especialistas com `tools` dinâmicas (ToolRegistry + Ferramentas
 *   Determinísticas, sempre na Organização EFETIVA) e `skills` dinâmicas (POPs
 *   canônicos do Git mesclados com overrides da Organização no GovernanceStore).
 */
import { Agent, type MastraDBMessage } from "@mastra/core/agent";
import type { InputProcessor } from "@mastra/core/processors";
import type { RequestContext } from "@mastra/core/request-context";
import type { AgentSkillsResolver } from "@mastra/core/skills";
import { createTool } from "@mastra/core/tools";
import { ALL_DETERMINISTIC_TOOLS } from "@maxima/deterministic-tools";
import type { GovernanceStore } from "@maxima/governance-db";
import {
  NIVEL_PERMISSAO_LABELS,
  type AgentTrainingConfig,
  type ConcessaoFerramenta,
  type RequestContextData,
  type SkillPopDocument,
} from "@maxima/shared-types";
import type { SkillDinamicaRecord } from "@maxima/governance-db";
import { resolveSkillsForContext } from "@maxima/sop-engine";
import type { AnyTool, DecryptedSecrets, HitlApproval, ToolRegistry, ToolSet } from "@maxima/tool-registry";
import {
  effectiveOrganizationId,
  getMaximaContext,
  getRunState,
  toToolRegistryContext,
  type RunState,
} from "../context.js";
import { AGENT_CATALOG, type MaximaAgentDefinition } from "../hierarchy/catalog.js";
import { allowedFrontsFor } from "../hierarchy/router.js";
import { ANTI_CRYSTALLIZATION_INSTRUCTIONS, resolveMemoryScope, type MaximaMemory } from "../memory/memory.js";
import { roleForAgent, type ModelResolver } from "../models/model-resolver.js";
import {
  antiHallucinationOutputGuard,
  carteiraDisambiguationGuard,
  promptInjectionGuard,
  rbacGuard,
} from "../processors/guardrails.js";
import { refreshMcpOAuthIfNeeded } from "../admin/mcp-oauth.js";

export interface AgentFactoryDeps {
  store: GovernanceStore;
  toolRegistry: ToolRegistry;
  modelResolver: ModelResolver;
  /** POPs canônicos (Git) já carregados pelo `@maxima/sop-engine`. */
  canonicalSkills: readonly SkillPopDocument[];
  memory?: MaximaMemory | null;
  /** Ferramentas Determinísticas registradas em código (padrão: `ALL_DETERMINISTIC_TOOLS`). */
  deterministicTools?: Record<string, AnyTool>;
  /** Ferramentas do `arquiteto-agentes` (ex.: `propor_agente_sandbox`) injetadas pelo runtime. */
  architectTools?: ToolSet;
}

export interface HierarchyAgents {
  /** Todos os agentes canônicos, indexados pelo id canônico. */
  all: Record<string, Agent>;
  orquestrador: Agent;
  auditor: Agent;
  arquiteto: Agent;
  directors: Record<string, Agent>;
  specialists: Record<string, Agent>;
}

/** Aprovações Humanas que liberam UMA execução de escrita (fornecidas pelo servidor, nunca pelo LLM). */
export const MAXIMA_HITL_APPROVALS_KEY = "maxima__hitlApprovals";

// ---------------------------------------------------------------------------
// Instruções
// ---------------------------------------------------------------------------
const REGRAS_GERAIS = [
  "Você faz parte do Ecossistema Máxima IA (metodologia Máxima Agronegócios). Responda sempre em português do Brasil.",
  "ZERO BANCO DE DADOS DE NEGÓCIO: nunca invente, estime ou recupere de memória saldos, custos, estoques, pesos ou preços.",
  "Todo número vem de uma Ferramenta Externa concedida ou de uma Ferramenta Determinística; o LLM nunca calcula de cabeça.",
  "Se uma ferramenta devolver FERRAMENTA_NAO_CONCEDIDA, diga explicitamente que não tem acesso a essa informação.",
  "Nenhuma Ação Irreversível (pagamento, boleto, fechamento de compra, emissão fiscal, pedido B2B, publicação) é executada sem Aprovação Humana: proponha e aguarde a Tela Vermelha.",
].join("\n");

function contextoTexto(ctx: RequestContextData | undefined): string {
  if (!ctx) return "Contexto de identidade AUSENTE: não consulte nenhuma ferramenta.";
  const eff = effectiveOrganizationId(ctx);
  return [
    `Pessoa: ${ctx.userName} — ${NIVEL_PERMISSAO_LABELS[ctx.maxNivelPermissao]}.`,
    `Organização efetiva: ${eff}${eff !== ctx.organizationId ? " (via Carteira)" : ""}.`,
    `Canal: ${ctx.channelType}${ctx.groupId ? ` (grupo ${ctx.groupId})` : ""}.`,
  ].join("\n");
}

function rotaTexto(run: RunState | undefined): string {
  const r = run?.routing;
  if (!r) return "";
  if (r.architect) return "ROTA SUGERIDA: arquiteto-agentes";
  if (!r.directorId || !r.specialistId) return "ROTA SUGERIDA: nenhuma (responda ou peça esclarecimento sem consultar dados).";
  return `ROTA SUGERIDA: diretor=${r.directorId} especialista=${r.specialistId}`;
}

// ---------------------------------------------------------------------------
// Processor de trilha (registra a execução de cada agente na árvore)
// ---------------------------------------------------------------------------
function trailProcessor(agentId: string): InputProcessor {
  return {
    id: "maxima-trail",
    name: `Trilha (${agentId})`,
    processInput: ({ messages, requestContext }) => {
      getRunState(requestContext)?.trail.push(agentId);
      return messages;
    },
  };
}

// ---------------------------------------------------------------------------
// Ferramentas dinâmicas dos especialistas
// ---------------------------------------------------------------------------
function parseSecret(raw: string): Record<string, string> {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return Object.fromEntries(Object.entries(parsed as Record<string, unknown>).map(([k, v]) => [k, String(v)]));
    }
  } catch {
    // segredo simples (token)
  }
  return { token: raw, secret: raw, apiKey: raw };
}

async function loadSecrets(
  store: GovernanceStore,
  organizationId: string,
  grants: ReadonlyArray<ConcessaoFerramenta & { hasSecret?: boolean }>,
): Promise<DecryptedSecrets> {
  const out: DecryptedSecrets = {};
  for (const g of grants) {
    if (!g.hasSecret || !g.ativa) continue;
    const rawSecret = await store.getConcessaoSecret(organizationId, g.id);
    const fresh = await refreshMcpOAuthIfNeeded({
      store,
      organizationId,
      concessao: { id: g.id, toolKey: g.toolKey, config: g.config, hasSecret: true },
      secretRaw: rawSecret,
    });
    if (fresh) out[g.id] = parseSecret(fresh);
  }
  return out;
}

/** Envolve cada ferramenta para registrar a saída bruta (insumo do Auditor e do guard). */
function withExecutionLog(tool: AnyTool, agentId: string, organizationId: string, run: RunState | undefined): AnyTool {
  if (!run || !tool.execute) return tool;
  const original = tool;
  return createTool({
    id: original.id,
    description: original.description,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    inputSchema: original.inputSchema as any,
    execute: async (input: unknown, context: unknown) => {
      const at = new Date().toISOString();
      try {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const output = await original.execute!(input as any, context as any);
        run.toolLog.push({ agentId, toolId: original.id, input, output, organizationId, at });
        return output;
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        run.toolLog.push({ agentId, toolId: original.id, input, output: null, organizationId, at, error: msg });
        return { status: "ERRO_FERRAMENTA", code: "EXECUCAO_FALHOU", mensagem: msg };
      }
    },
  }) as AnyTool;
}

/** Cache por requisição (`RunState`) para evitar re-sondagem de BD/Cofre/MCP a cada step do loop Mastra. */
const specialistToolsCache = new WeakMap<RunState, Map<string, Promise<ToolSet>>>();
const specialistSkillsCache = new WeakMap<RunState, Map<string, Promise<Awaited<ReturnType<AgentSkillsResolver>>>>>();

export async function resolveSpecialistTools(
  deps: AgentFactoryDeps,
  def: MaximaAgentDefinition,
  requestContext: RequestContext,
): Promise<ToolSet> {
  const ctx = getMaximaContext(requestContext);
  if (!ctx) return {};
  const run = getRunState(requestContext);
  const effOrg = effectiveOrganizationId(ctx);
  const cacheKey = `${effOrg}:${def.id}`;
  if (run) {
    let perRun = specialistToolsCache.get(run);
    if (!perRun) {
      perRun = new Map();
      specialistToolsCache.set(run, perRun);
    }
    const cached = perRun.get(cacheKey);
    if (cached) return cached;
    const promise = resolveSpecialistToolsUncached(deps, def, requestContext, ctx, run, effOrg);
    perRun.set(cacheKey, promise);
    return promise;
  }
  return resolveSpecialistToolsUncached(deps, def, requestContext, ctx, run, effOrg);
}

async function resolveSpecialistToolsUncached(
  deps: AgentFactoryDeps,
  def: MaximaAgentDefinition,
  requestContext: RequestContext,
  ctx: RequestContextData,
  run: RunState | undefined,
  effOrg: string,
): Promise<ToolSet> {
  // Regra cross-tenant: a Organização efetiva é resolvida ANTES do ToolRegistry.
  const targetOrg = effOrg !== ctx.organizationId ? await deps.store.getOrganizacao(effOrg) : null;
  const registryCtx = toToolRegistryContext(ctx, targetOrg ? { slug: targetOrg.slug, tipo: targetOrg.tipo } : undefined);
  const grants = await deps.store.listConcessoes(effOrg, { agentId: def.id });
  const decryptedSecrets = await loadSecrets(deps.store, effOrg, grants);
  const hitlApprovals = (requestContext.get(MAXIMA_HITL_APPROVALS_KEY) as HitlApproval[] | undefined) ?? [];
  const resolved = await deps.toolRegistry.resolveToolsForContext({
    requestContext: registryCtx,
    agentId: def.id,
    grants,
    decryptedSecrets,
    deterministicTools: deps.deterministicTools ?? ALL_DETERMINISTIC_TOOLS,
    requiredCapabilities: def.requiredExternalCapabilities,
    hitlApprovals,
  });
  const deterministic = deps.deterministicTools ?? ALL_DETERMINISTIC_TOOLS;
  const tools: ToolSet = {};
  // Ferramentas Determinísticas canônicas do especialista: funções puras, sem dados externos.
  for (const id of def.deterministicToolIds) {
    const t = deterministic[id];
    if (t) tools[id] = t;
  }
  Object.assign(tools, resolved.tools);
  run?.toolResolutions.push({
    agentId: def.id,
    organizationId: resolved.organizationId,
    toolIds: Object.keys(tools).sort(),
    missing: resolved.missing.map((m) => m.requestedCapability),
  });
  return Object.fromEntries(
    Object.entries(tools).map(([id, t]) => [id, withExecutionLog(t, def.id, resolved.organizationId, run)]),
  );
}

// ---------------------------------------------------------------------------
// Skills dinâmicas (POPs canônicos + overrides da Organização)
// ---------------------------------------------------------------------------
/**
 * Versão VIGENTE de cada POP da Organização: a versão mais recente que não é rascunho
 * (`sandbox`) e não foi excluída. Só entra em produção se estiver `ativo` (uma versão
 * `inativo` mais recente desliga o POP da Organização).
 */
export function selectActiveOrgSkills(rows: readonly SkillDinamicaRecord[]): SkillDinamicaRecord[] {
  const latest = new Map<string, SkillDinamicaRecord>();
  for (const r of rows) {
    if (r.deletedAt) continue;
    if (r.status === "sandbox") continue;
    const cur = latest.get(r.skillName);
    if (!cur || r.versao > cur.versao) latest.set(r.skillName, r);
  }
  return [...latest.values()].filter((r) => r.status === "ativo");
}

/** O POP pertence ao agente (frontmatter `agentId`) ou é referenciado em `skillIds`? */
function skillAppliesTo(def: Pick<MaximaAgentDefinition, "id" | "skillIds">, doc: SkillPopDocument): boolean {
  return doc.frontmatter.agentId === def.id || def.skillIds.includes(doc.frontmatter.name);
}

/** Reatribui o POP ao agente (ex.: clone/customizado que reutiliza um POP canônico em `skillIds`). */
function retag(def: Pick<MaximaAgentDefinition, "id">, doc: SkillPopDocument): SkillPopDocument {
  return doc.frontmatter.agentId === def.id ? doc : { ...doc, frontmatter: { ...doc.frontmatter, agentId: def.id } };
}

async function orgSkillDocuments(
  store: GovernanceStore,
  organizationId: string,
  def: Pick<MaximaAgentDefinition, "id" | "skillIds">,
): Promise<SkillPopDocument[]> {
  const rows = selectActiveOrgSkills(await store.listSkillsDinamicas(organizationId));
  return rows
    .map((r) => ({
      frontmatter: r.frontmatter,
      instructions: r.instructions,
      references: r.referencesJson,
      source: "organization_override" as const,
    }))
    .filter((doc) => skillAppliesTo(def, doc))
    .map((doc) => retag(def, doc));
}

export function createSpecialistSkillsResolver(deps: AgentFactoryDeps, def: MaximaAgentDefinition): AgentSkillsResolver {
  const canonical = deps.canonicalSkills.filter((doc) => skillAppliesTo(def, doc)).map((doc) => retag(def, doc));
  return async ({ requestContext }) => {
    const ctx = getMaximaContext(requestContext);
    if (!ctx) return [];
    const run = getRunState(requestContext);
    const effOrg = effectiveOrganizationId(ctx);
    const cacheKey = `${effOrg}:${def.id}`;
    const load = async () => {
      const [org, orgDynamicSkills] = await Promise.all([
        deps.store.getOrganizacao(effOrg),
        orgSkillDocuments(deps.store, effOrg, def),
      ]);
      const resolved = resolveSkillsForContext({
        requestContext: {
          organizationId: effOrg,
          organizationSlug: org?.slug ?? ctx.organizationSlug,
          maxNivelPermissao: ctx.maxNivelPermissao,
        },
        agentId: def.id,
        canonicalSkills: canonical,
        orgDynamicSkills,
        orgMethodologyParams: org?.parametrosMetodologia ?? {},
      });
      if (run) {
        for (const doc of resolved.documents) {
          const already = run.loadedSkills.some((l) => l.name === doc.frontmatter.name && l.agentId === def.id);
          if (!already) {
            run.loadedSkills.push({
              name: doc.frontmatter.name,
              agentId: def.id,
              version: doc.frontmatter.version,
              source: doc.source,
            });
          }
        }
      }
      return resolved.skills;
    };
    if (!run) return load();
    let perRun = specialistSkillsCache.get(run);
    if (!perRun) {
      perRun = new Map();
      specialistSkillsCache.set(run, perRun);
    }
    const cached = perRun.get(cacheKey);
    if (cached) return cached;
    const promise = load();
    perRun.set(cacheKey, promise);
    return promise;
  };
}

// ---------------------------------------------------------------------------
// Treinamento (Agent Studio): instruções, tom, anti-transbordamento e few-shot
// ---------------------------------------------------------------------------
/** Texto do treinamento vivo do agente, anexado às instruções de sistema. */
export function formatTrainingInstructions(training: AgentTrainingConfig | undefined | null): string {
  if (!training) return "";
  const partes: string[] = [];
  if (training.systemInstructions.trim()) {
    partes.push(`INSTRUÇÕES DA ORGANIZAÇÃO:\n${training.systemInstructions.trim()}`);
  }
  if (training.toneRules.length > 0) {
    partes.push(`REGRAS DE TOM:\n${training.toneRules.map((r) => `- ${r}`).join("\n")}`);
  }
  if (training.antiOverflowRules.length > 0) {
    partes.push(
      `REGRAS ANTI-TRANSBORDAMENTO (WhatsApp — seja conciso):\n${training.antiOverflowRules.map((r) => `- ${r}`).join("\n")}`,
    );
  }
  if (training.fewShotExamples.length > 0) {
    partes.push(
      [
        "EXEMPLOS DE REFERÊNCIA (few-shot):",
        ...training.fewShotExamples.map(
          (ex, i) =>
            `Exemplo ${i + 1} — Usuário: ${ex.userMessage} / Comportamento esperado: ${ex.expectedBehavior} / Resposta padrão-ouro: ${ex.idealResponse}`,
        ),
      ].join("\n"),
    );
  }
  const params = Object.entries(training.customParameters ?? {});
  if (params.length > 0) {
    partes.push(`PARÂMETROS DO AGENTE:\n${params.map(([k, v]) => `- ${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`).join("\n")}`);
  }
  return partes.join("\n\n");
}

// ---------------------------------------------------------------------------
// Construção dos agentes
// ---------------------------------------------------------------------------
/** Definição efetiva + treinamento vivo + modelo explícito (Agent Studio). */
export interface EffectiveAgentSpec {
  def: MaximaAgentDefinition;
  training?: AgentTrainingConfig | null;
  /** Modelo explícito (override/customizado) — `undefined` usa o modelo padrão do papel. */
  explicitModel?: string | null;
}

/**
 * Entrada da construção do grafo. Sem argumento: os 32 agentes canônicos.
 * Com definições efetivas: `subordinateIds` dos Diretores já recalculados pelo chamador.
 */
export interface HierarchyBuildInput {
  definitions: readonly MaximaAgentDefinition[];
  training?: ReadonlyMap<string, AgentTrainingConfig>;
  explicitModels?: ReadonlyMap<string, string>;
}

function modelFor(deps: AgentFactoryDeps, spec: EffectiveAgentSpec) {
  return deps.modelResolver.resolve({
    role: roleForAgent(spec.def),
    agent: spec.def,
    ...(spec.explicitModel ? { modelId: spec.explicitModel } : {}),
  });
}

function skillMinNivel(deps: AgentFactoryDeps, def: MaximaAgentDefinition) {
  const levels = deps.canonicalSkills
    .filter((s) => def.skillIds.includes(s.frontmatter.name))
    .map((s) => s.frontmatter.minNivelPermissao);
  const min = levels.length > 0 ? Math.min(...levels) : undefined;
  return () => min as RequestContextData["maxNivelPermissao"] | undefined;
}

function memoryConfigFor(deps: AgentFactoryDeps) {
  const memory = deps.memory ?? null;
  if (!memory) return {};
  return {
    memory: ({ requestContext }: { requestContext: RequestContext }) => {
      const ctx = getMaximaContext(requestContext);
      return memory.forScope(ctx ? resolveMemoryScope(ctx).escopo : "pessoa");
    },
  };
}

export function buildSpecialist(deps: AgentFactoryDeps, spec: EffectiveAgentSpec): Agent {
  const def = spec.def;
  const pops = def.skillIds.join(", ") || "nenhum POP vinculado (siga as instruções da Organização)";
  const treino = formatTrainingInstructions(spec.training);
  return new Agent({
    id: def.id,
    name: def.nome,
    description: `${def.nome}: ${def.descricao}`,
    instructions: ({ requestContext }) =>
      [
        `Você é o especialista de Nível 2 "${def.id}" (${def.nome}). ${def.descricao}`,
        `Execute estritamente o(s) POP(s): ${pops}. Carregue o POP com as ferramentas de skill antes de agir.`,
        `Ferramentas Determinísticas da metodologia: ${def.deterministicToolIds.join(", ") || "nenhuma"}.`,
        `Capacidades externas exigidas: ${def.requiredExternalCapabilities.join(", ") || "nenhuma"}. Use verificar_ferramenta_disponivel antes de responder com dados.`,
        def.irreversibleActions.length > 0
          ? `Ações Irreversíveis deste agente (${def.irreversibleActions.join(", ")}) exigem Aprovação Humana: apenas proponha.`
          : "",
        treino,
        REGRAS_GERAIS,
        ANTI_CRYSTALLIZATION_INSTRUCTIONS,
        contextoTexto(getMaximaContext(requestContext)),
      ]
        .filter(Boolean)
        .join("\n\n"),
    model: modelFor(deps, spec),
    tools: async ({ requestContext }) => resolveSpecialistTools(deps, def, requestContext),
    skills: createSpecialistSkillsResolver(deps, def),
    ...memoryConfigFor(deps),
    inputProcessors: [trailProcessor(def.id), rbacGuard(def, { skillMinNivel: skillMinNivel(deps, def) })],
  });
}

export function buildDirector(
  deps: AgentFactoryDeps,
  spec: EffectiveAgentSpec,
  subordinates: ReadonlyArray<{ def: MaximaAgentDefinition; agent: Agent }>,
): Agent {
  const def = spec.def;
  const agents = Object.fromEntries(subordinates.map((s) => [s.def.id, s.agent]));
  const treino = formatTrainingInstructions(spec.training);
  return new Agent({
    id: def.id,
    name: def.nome,
    description: `${def.nome}: ${def.descricao}`,
    instructions: ({ requestContext }) =>
      [
        `Você é o Diretor de Nível 1 "${def.id}" (${def.nome}). ${def.descricao}`,
        "Você COMANDA e DELEGA: não consulte dados diretamente. Delegue em 1 chamada ao especialista certo usando a ferramenta `agent-<id>` e repasse a resposta técnica de forma fiel e concisa.",
        "Se a pergunta for apenas sobre algo já dito nesta conversa (histórico recente), responda diretamente sem delegar novamente.",
        "Especialistas sob seu comando:",
        ...subordinates.map((s) => `- agent-${s.def.id}: ${s.def.descricao} (Nível mínimo ${s.def.minNivelPermissao})`),
        treino,
        REGRAS_GERAIS,
        ANTI_CRYSTALLIZATION_INSTRUCTIONS,
        contextoTexto(getMaximaContext(requestContext)),
        rotaTexto(getRunState(requestContext)),
      ]
        .filter(Boolean)
        .join("\n"),
    model: modelFor(deps, spec),
    agents,
    ...memoryConfigFor(deps),
    inputProcessors: [trailProcessor(def.id), rbacGuard(def)],
  });
}

export function buildOrquestrador(
  deps: AgentFactoryDeps,
  spec: EffectiveAgentSpec,
  directors: ReadonlyArray<{ def: MaximaAgentDefinition; agent: Agent }>,
  arquiteto: Agent,
): Agent {
  const def = spec.def;
  const memory = deps.memory ?? null;
  const treino = formatTrainingInstructions(spec.training);
  return new Agent({
    id: def.id,
    name: def.nome,
    description: def.descricao,
    instructions: ({ requestContext }) =>
      [
        "Você é o `orquestrador`, Ponto Único de Contato do Ecossistema Máxima IA no WhatsApp.",
        "Roteie cada demanda para o Diretor de Nível 1 correto usando a ferramenta `agent-<id>`; pedidos de criação de novos agentes/POPs vão para `agent-arquiteto-agentes`. Ao receber a resposta do Diretor, entregue-a diretamente ao usuário de forma fiel e concisa.",
        "Se a pergunta for sobre a conversa recente já presente no histórico (ex.: relembrar um nome, pasto, decisão ou resumo), responda diretamente pelo histórico sem delegar desnecessariamente.",
        "Nunca consulte dados diretamente. Se a Organização alvo for ambígua na Carteira, pare e pergunte antes de qualquer delegação.",
        "Em grupos, a autorização é sempre do Nível de Permissão de quem perguntou.",
        "Diretores disponíveis:",
        ...directors.map((d) => `- agent-${d.def.id}: ${d.def.descricao}`),
        treino,
        REGRAS_GERAIS,
        ANTI_CRYSTALLIZATION_INSTRUCTIONS,
        contextoTexto(getMaximaContext(requestContext)),
        rotaTexto(getRunState(requestContext)),
      ]
        .filter(Boolean)
        .join("\n"),
    model: modelFor(deps, spec),
    // Apenas os Diretores das frentes acessíveis à Organização efetiva ficam visíveis.
    agents: ({ requestContext }) => {
      const ctx = getMaximaContext(requestContext);
      if (!ctx) return {};
      const fronts = allowedFrontsFor(ctx.organizationTipo, ctx.targetOrganizationId !== null);
      const visible: Record<string, Agent> = {};
      for (const d of directors) if (fronts.includes(d.def.front)) visible[d.def.id] = d.agent;
      visible["arquiteto-agentes"] = arquiteto;
      return visible;
    },
    ...(memory
      ? {
          memory: ({ requestContext }: { requestContext: RequestContext }) => {
            const ctx = getMaximaContext(requestContext);
            return memory.forScope(ctx ? resolveMemoryScope(ctx).escopo : "pessoa");
          },
        }
      : {}),
    inputProcessors: [trailProcessor(def.id), promptInjectionGuard(def.id), carteiraDisambiguationGuard(def.id)],
    outputProcessors: [antiHallucinationOutputGuard(def.id)],
  });
}

export const AUDITOR_OUTPUT_CONTRACT =
  'Responda SOMENTE com JSON: {"veredito":"APROVADO"|"DIVERGENTE","divergencias":["..."],"parecer":"..."}';

export function buildAuditor(deps: AgentFactoryDeps, spec: EffectiveAgentSpec): Agent {
  const def = spec.def;
  const treino = formatTrainingInstructions(spec.training);
  return new Agent({
    id: def.id,
    name: def.nome,
    description: def.descricao,
    instructions: [
      "Você é o `auditor-cross-model` (Camada 3 da auditoria). Você roda em uma família de modelo DIFERENTE do executor e NÃO tem acesso ao histórico da conversa.",
      "Você recebe apenas: regras do POP, saídas brutas das ferramentas e o rascunho do executor.",
      "Confira cada número do rascunho contra as saídas brutas; aponte números sem fonte, cálculos divergentes, violações do POP e bajulação.",
      "Na dúvida, marque DIVERGENTE. Nunca invente dados.",
      treino,
      AUDITOR_OUTPUT_CONTRACT,
    ]
      .filter(Boolean)
      .join("\n"),
    model: modelFor(deps, spec),
    inputProcessors: [trailProcessor(def.id)],
  });
}

export function buildArquiteto(deps: AgentFactoryDeps, spec: EffectiveAgentSpec): Agent {
  const def = spec.def;
  const treino = formatTrainingInstructions(spec.training);
  return new Agent({
    id: def.id,
    name: def.nome,
    description: `${def.nome}: ${def.descricao}`,
    instructions: ({ requestContext }) =>
      [
        "Você é o `arquiteto-agentes`. Entreviste a demanda de negócio (gatilho, perguntas obrigatórias, metodologia, validações, alçadas, ferramentas).",
        "Gere a especificação do novo agente (AgentDefinition) e o POP em SKILL.md e chame `propor_agente_sandbox` para validar e salvar em sandbox.",
        "Sinalize EXPLICITAMENTE qualquer Ferramenta Determinística que ainda não exista em código TypeScript.",
        "Você NUNCA ativa agentes em produção: toda ativação exige Tela Vermelha com Aprovação Humana Nível 4.",
        treino,
        REGRAS_GERAIS,
        contextoTexto(getMaximaContext(requestContext)),
      ]
        .filter(Boolean)
        .join("\n"),
    model: modelFor(deps, spec),
    tools: deps.architectTools ?? {},
    ...memoryConfigFor(deps),
    inputProcessors: [trailProcessor(def.id), rbacGuard(def)],
  });
}

/**
 * Constrói o grafo de agentes ligado à hierarquia de delegação.
 *
 * - Sem `input`: os 32 agentes canônicos (grafo padrão do Mastra Studio).
 * - Com `input`: definições EFETIVAS de uma Organização (Agent Studio). Todos os agentes
 *   são construídos (inclusive `sandbox`, para teste direto no Playground), mas só os
 *   `ativo` entram na cadeia de delegação orquestrador → Diretor → Especialista.
 */
export function createHierarchyAgents(deps: AgentFactoryDeps, input?: HierarchyBuildInput): HierarchyAgents {
  const definitions = input?.definitions ?? AGENT_CATALOG;
  const byId = new Map(definitions.map((d) => [d.id, d]));
  const specOf = (def: MaximaAgentDefinition): EffectiveAgentSpec => ({
    def,
    training: input?.training?.get(def.id) ?? null,
    explicitModel: input?.explicitModels?.get(def.id) ?? null,
  });
  const req = (id: string): MaximaAgentDefinition => {
    const def = byId.get(id);
    if (!def) throw new Error(`Agente estrutural ausente no catálogo efetivo: ${id}`);
    return def;
  };

  const specialists: Record<string, Agent> = {};
  for (const def of definitions) if (def.tier === 2) specialists[def.id] = buildSpecialist(deps, specOf(def));

  const directors: Record<string, Agent> = {};
  const activeDirectors: Array<{ def: MaximaAgentDefinition; agent: Agent }> = [];
  for (const def of definitions) {
    if (def.tier !== 1) continue;
    const subs = def.subordinateIds
      .map((id) => byId.get(id))
      .filter((s): s is MaximaAgentDefinition => s !== undefined && s.tier === 2 && s.status === "ativo" && specialists[s.id] !== undefined)
      .map((s) => ({ def: s, agent: specialists[s.id]! }));
    directors[def.id] = buildDirector(deps, specOf(def), subs);
    if (def.status === "ativo") activeDirectors.push({ def, agent: directors[def.id]! });
  }
  const auditor = buildAuditor(deps, specOf(req("auditor-cross-model")));
  const arquiteto = buildArquiteto(deps, specOf(req("arquiteto-agentes")));
  const orquestrador = buildOrquestrador(deps, specOf(req("orquestrador")), activeDirectors, arquiteto);
  const all: Record<string, Agent> = {
    orquestrador,
    "auditor-cross-model": auditor,
    "arquiteto-agentes": arquiteto,
    ...directors,
    ...specialists,
  };
  const missing = definitions.filter((a) => !all[a.id]).map((a) => a.id);
  if (missing.length > 0) throw new Error(`Agentes não construídos: ${missing.join(", ")}`);
  return { all, orquestrador, auditor, arquiteto, directors, specialists };
}

/** Texto da última mensagem do assistente (utilitário para resultados de subagentes). */
export function assistantText(messages: readonly MastraDBMessage[]): string {
  const last = [...messages].reverse().find((m) => m.role === "assistant");
  if (!last) return "";
  return (last.content.parts ?? []).map((p) => (p.type === "text" ? p.text : "")).join("");
}
