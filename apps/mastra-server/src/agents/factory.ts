/**
 * Fábrica dos agentes canônicos Mastra — hierarquia de 3 níveis espelhando o organograma
 * (ADR-0010 + ADR-0011): 3 estruturais, 12 áreas (Nível 1) e 44 especialistas (Nível 2).
 *
 * - Nível 0: `orquestrador` (o Max, Ponto Único; delega às áreas e, na Máxima, ao `arquiteto-agentes`),
 *   `auditor-cross-model` (família de modelo distinta, sem histórico) e `arquiteto-agentes` (só na
 *   equipe da Máxima — ADR-0012).
 * - Nível 1: áreas do organograma com `agents` = seus especialistas (delegação nativa
 *   `agent-<id>`), consolidando as respostas.
 * - Nível 2: especialistas com `tools` dinâmicas (ToolRegistry + Ferramentas Determinísticas +
 *   ferramentas da metodologia, sempre na Organização EFETIVA) e `skills` dinâmicas (POPs
 *   canônicos do Git mesclados com overrides da Organização).
 *
 * Instruções em camadas: [núcleo + identidade + treinamento] (bloco estável, com cache de
 * prompt) e [quem fala + Ficha da Organização + rota] (bloco dinâmico, por requisição).
 */
import { randomUUID } from "node:crypto";
import { Agent, type AgentInstructions, type MastraDBMessage } from "@mastra/core/agent";
import type { InputProcessor, OutputProcessor } from "@mastra/core/processors";
import type { RequestContext } from "@mastra/core/request-context";
import type { AgentSkillsResolver } from "@mastra/core/skills";
import { createTool } from "@mastra/core/tools";
import { ALL_DETERMINISTIC_TOOLS } from "@maxima/deterministic-tools";
import { CHAVES_RESERVADAS_DA_FICHA, type GovernanceStore } from "@maxima/governance-db";
import {
  type AgentTrainingConfig,
  type ConcessaoFerramenta,
  MAX_FALA_ENTRE_AGENTES,
  type RequestContextData,
  type SkillPopDocument,
} from "@maxima/shared-types";
import type { SkillDinamicaRecord } from "@maxima/governance-db";
import { resolveSkillsForContext } from "@maxima/sop-engine";
import { VERIFICAR_FERRAMENTA_TOOL_ID } from "@maxima/tool-registry";
import type { AnyTool, DecryptedSecrets, HitlApproval, ToolRegistry, ToolSet } from "@maxima/tool-registry";
import { criarFerramentaDeAviso, MAXIMA_MENSAGEM_KEY } from "../acoes/avisar.js";
import {
  effectiveOrganizationId,
  emitRun,
  getMaximaContext,
  getRunState,
  toToolRegistryContext,
  type RunState,
} from "../context.js";
import { AGENT_CATALOG, type MaximaAgentDefinition } from "../hierarchy/catalog.js";
import { allowedFrontsFor } from "../hierarchy/router.js";
import { ANTI_CRYSTALLIZATION_INSTRUCTIONS, memoriaDescartavel, resolveMemoryScope, type MaximaMemory } from "../memory/memory.js";
import { roleForAgent, type ModelResolver } from "../models/model-resolver.js";
import {
  antiHallucinationOutputGuard,
  carteiraDisambiguationGuard,
  lastUserText,
  promptInjectionGuard,
  rbacGuard,
} from "../processors/guardrails.js";
import { refreshMcpOAuthIfNeeded } from "../admin/mcp-oauth.js";
import {
  carregarFicha,
  createMetodologiaTools,
  NUCLEO_MAXIMA,
  renderContextoOrganizacao,
  renderIdentidade,
  renderQuemFala,
  type FichaCarregada,
} from "../metodologia/index.js";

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
  /** Relógio da prévia de aviso (padrão: o do sistema). */
  now?: () => Date;
}

export interface HierarchyAgents {
  /** Todos os agentes do catálogo, indexados pelo id. */
  all: Record<string, Agent>;
  orquestrador: Agent;
  auditor: Agent;
  /** Só na equipe da Máxima (ADR-0012): as fazendas não têm Arquiteto. */
  arquiteto: Agent | null;
  directors: Record<string, Agent>;
  specialists: Record<string, Agent>;
}

/** Aprovações Humanas que liberam UMA execução de escrita (fornecidas pelo servidor, nunca pelo LLM). */
export const MAXIMA_HITL_APPROVALS_KEY = "maxima__hitlApprovals";
/** Simulação e prévia de rotina: ferramenta que grava ou age fora do Max responde sem executar. */
export const MAXIMA_SOMENTE_LEITURA_KEY = "maxima__somenteLeitura";
/** Ferramentas próprias do Max que só leem. O que não está aqui, nem é cálculo ou leitura concedida, não roda. */
const LEITURAS_DO_MAX: ReadonlySet<string> = new Set(["consultar_ficha_organizacao", "consultar_planos_acao"]);

export function impedirEscrita(tool: AnyTool): AnyTool {
  const { id, description, inputSchema } = tool;
  return createTool({
    id,
    description,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    inputSchema: inputSchema as any,
    execute: async () => ({ status: "SIMULACAO", mensagem: "Simulação de rotina: esta ação não foi executada e nada foi gravado." }),
  }) as AnyTool;
}

/** Ferramentas Determinísticas entregues a TODO especialista (o CHECK do PDCA é universal). */
export const METODOLOGIA_DETERMINISTIC_TOOL_IDS = ["avaliarDesvioMeta"] as const;

// ---------------------------------------------------------------------------
// Instruções em camadas (ADR-0011)
// ---------------------------------------------------------------------------
/** Cache de prompt (Anthropic) no bloco estável: núcleo + identidade + treinamento. */
const CACHE_BLOCO_ESTAVEL = { anthropic: { cacheControl: { type: "ephemeral" } } };

function blocos(estavel: readonly string[], dinamico: readonly string[]): AgentInstructions {
  const fixo = estavel.filter(Boolean).join("\n\n");
  const variavel = dinamico.filter(Boolean).join("\n\n");
  return [
    { role: "system", content: fixo, providerOptions: CACHE_BLOCO_ESTAVEL },
    ...(variavel ? [{ role: "system" as const, content: variavel }] : []),
  ];
}

function rotaTexto(run: RunState | undefined): string {
  const r = run?.routing;
  if (!r) return "";
  if (r.architect) return "ROTA SUGERIDA: arquiteto-agentes";
  if (!r.directorId || !r.specialistId) return "ROTA SUGERIDA: nenhuma (responda ou peça esclarecimento sem consultar dados).";
  return (
    `ROTA SUGERIDA: diretor=${r.directorId} especialista=${r.specialistId} — ` +
    "Pergunta sobre dados, números ou acesso a sistemas/fontes: delegue a essa área (`agent-" +
    r.directorId +
    "`) em vez de responder por conta própria."
  );
}

/** Fontes de dados ativas da Organização efetiva, carregadas uma vez por requisição. */
const fontesCache = new WeakMap<RunState, Map<string, Promise<string>>>();

/**
 * Camada dinâmica do Orquestrador: quais Ferramentas Externas a Organização conectou.
 * O Max não tem ferramentas de dados — sem este bloco ele olhava o próprio painel vazio e
 * respondia "não tenho acesso ao MaxSync" em vez de delegar ao especialista que tem.
 */
export function renderFontesConectadas(
  concessoes: ReadonlyArray<Pick<ConcessaoFerramenta, "toolKey" | "nome" | "tipo" | "capabilities" | "ativa">>,
  orgNome?: string,
): string {
  const ativas = concessoes.filter((c) => c.ativa && c.tipo !== "deterministic");
  const titulo = `## Fontes de dados conectadas${orgNome ? ` em ${orgNome} (Organização desta resposta)` : " nesta Organização"}`;
  const regra = [
    "Você (Max) NÃO tem ferramentas de dados: quem consulta são os especialistas. Nunca responda " +
      "\"não tenho acesso\" a um sistema ou dado olhando só as suas próprias ferramentas — delegue à área certa " +
      "(integrações e fontes de dados: agent-dir-experiencia-cliente) e entregue o que ela devolver.",
    "Cada Organização tem as próprias fontes: \"sem acesso\" numa Organização não desmente um dado trazido " +
      "de outra. Nunca diga que uma resposta anterior foi falsa sem prova; diga de qual Organização veio cada dado.",
  ].join("\n");
  if (ativas.length === 0) {
    return [titulo, "Nenhuma Ferramenta Externa ativa.", regra].join("\n");
  }
  return [
    `${titulo} — acessadas pelos especialistas`,
    ...ativas.map((c) => {
      const caps = c.capabilities.length > 0 ? ` — ${c.capabilities.slice(0, 12).join(", ")}` : "";
      return `- ${c.nome} (\`${c.toolKey}\`)${caps}`;
    }),
    regra,
  ].join("\n");
}

function fontesDaRequisicao(deps: AgentFactoryDeps, requestContext: RequestContext): Promise<string> {
  const ctx = getMaximaContext(requestContext);
  if (!ctx) return Promise.resolve("");
  const orgId = effectiveOrganizationId(ctx);
  const load = () =>
    Promise.all([deps.store.listConcessoes(orgId), fichaDaRequisicao(deps, requestContext)])
      .then(([concessoes, carregada]) => renderFontesConectadas(concessoes, carregada?.org?.nome))
      .catch(() => "");
  const run = getRunState(requestContext);
  if (!run) return load();
  let porRun = fontesCache.get(run);
  if (!porRun) {
    porRun = new Map();
    fontesCache.set(run, porRun);
  }
  const cached = porRun.get(orgId);
  if (cached) return cached;
  const promise = load();
  porRun.set(orgId, promise);
  return promise;
}

/** Ficha da Organização efetiva, carregada uma vez por requisição (`RunState`). */
const fichaCache = new WeakMap<RunState, Map<string, Promise<FichaCarregada>>>();

function fichaDaRequisicao(deps: AgentFactoryDeps, requestContext: RequestContext): Promise<FichaCarregada> | null {
  const ctx = getMaximaContext(requestContext);
  if (!ctx) return null;
  const orgId = effectiveOrganizationId(ctx);
  const load = () => carregarFicha(deps.store, orgId).catch((): FichaCarregada => ({ org: null, ficha: null, descartados: [] }));
  const run = getRunState(requestContext);
  if (!run) return load();
  let porRun = fichaCache.get(run);
  if (!porRun) {
    porRun = new Map();
    fichaCache.set(run, porRun);
  }
  const cached = porRun.get(orgId);
  if (cached) return cached;
  const promise = load();
  porRun.set(orgId, promise);
  return promise;
}

/** Camadas 4 e 5: quem está falando (+ organograma) e o contexto da Organização (Ficha). */
async function camadasDinamicas(
  deps: AgentFactoryDeps,
  requestContext: RequestContext,
  opts: { ficha: boolean; rota: boolean; fontes?: boolean },
): Promise<string[]> {
  const ctx = getMaximaContext(requestContext);
  const [carregada, fontes] = await Promise.all([
    fichaDaRequisicao(deps, requestContext),
    opts.fontes ? fontesDaRequisicao(deps, requestContext) : Promise.resolve(""),
  ]);
  const ficha = carregada?.ficha ?? null;
  const orgNome = carregada?.org?.nome;
  return [
    renderQuemFala(ctx, ficha, orgNome),
    opts.ficha && ctx ? renderContextoOrganizacao(ficha, { ...(orgNome ? { orgNome } : {}), descartados: carregada?.descartados ?? [] }) : "",
    fontes,
    opts.rota ? rotaTexto(getRunState(requestContext)) : "",
  ];
}

// ---------------------------------------------------------------------------
// Processor de trilha (registra a execução de cada agente na árvore)
// ---------------------------------------------------------------------------
const cortarFala = (texto: string): string => {
  const limpo = texto.replace(/\s+/g, " ").trim();
  return limpo.length > MAX_FALA_ENTRE_AGENTES ? `${limpo.slice(0, MAX_FALA_ENTRE_AGENTES - 1)}…` : limpo;
};

/** Quem chamou o agente nesta requisição: o Diretor dele, se já entrou na trilha, ou o Max. */
function quemDelegou(def: MaximaAgentDefinition, trail: readonly string[]): string | undefined {
  if (def.parentDirectorId && trail.includes(def.parentDirectorId)) return def.parentDirectorId;
  return def.id !== "orquestrador" && trail.includes("orquestrador") ? "orquestrador" : undefined;
}

function trailProcessor(def: MaximaAgentDefinition): InputProcessor {
  return {
    id: "maxima-trail",
    name: `Trilha (${def.id})`,
    processInput: ({ messages, requestContext }) => {
      const run = getRunState(requestContext);
      const de = quemDelegou(def, run?.trail ?? []);
      run?.trail.push(def.id);
      const mensagem = de ? cortarFala(lastUserText(messages)) : "";
      emitRun(run, {
        type: "agent",
        agentId: def.id,
        ...(de ? { de } : {}),
        ...(mensagem ? { mensagem } : {}),
      });
      return messages;
    },
  };
}

/** Avisa que o agente entregou a parte dele (o que o Escritório mostra voltando a quem pediu). */
function entregaProcessor(def: MaximaAgentDefinition): OutputProcessor {
  return {
    id: "maxima-entrega",
    name: `Entrega (${def.id})`,
    processOutputResult: ({ messages, requestContext }) => {
      const run = getRunState(requestContext);
      const de = quemDelegou(def, run?.trail ?? []);
      const resposta = de ? cortarFala(assistantText(messages)) : "";
      if (de)
        emitRun(run, {
          type: "agent",
          agentId: def.id,
          de,
          fase: "fim",
          ...(resposta ? { resposta } : {}),
        });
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

/** Mesma classificação do Raio-X (`finish()` do runtime): Ferramenta Determinística ou Externa. */
export function toolKind(toolId: string): "deterministica" | "externa" {
  return toolId in ALL_DETERMINISTIC_TOOLS ? "deterministica" : "externa";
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
      const callId = randomUUID();
      const startedAt = Date.now();
      emitRun(run, { type: "tool-start", id: callId, agentId, toolId: original.id, input, kind: toolKind(original.id) });
      try {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const output = await original.execute!(input as any, context as any);
        run.toolLog.push({ agentId, toolId: original.id, input, output, organizationId, at });
        emitRun(run, { type: "tool-end", id: callId, output, durationMs: Math.max(0, Date.now() - startedAt) });
        return output;
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        run.toolLog.push({ agentId, toolId: original.id, input, output: null, organizationId, at, error: msg });
        emitRun(run, { type: "tool-end", id: callId, error: msg, durationMs: Math.max(0, Date.now() - startedAt) });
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
    // Sem `requiredCapabilities`: o acesso é o que está conectado, não um nome escrito no POP.
    hitlApprovals,
  });
  const deterministic = deps.deterministicTools ?? ALL_DETERMINISTIC_TOOLS;
  const tools: ToolSet = {};
  // Ferramentas Determinísticas canônicas do especialista: funções puras, sem dados externos.
  // `avaliarDesvioMeta` (CHECK do PDCA contra a meta da Ficha) é de todos os especialistas.
  for (const id of new Set([...def.deterministicToolIds, ...METODOLOGIA_DETERMINISTIC_TOOL_IDS])) {
    const t = deterministic[id];
    if (t) tools[id] = t;
  }
  // Ferramentas da metodologia: Ficha da Organização e Plano de Ação (sempre na Organização efetiva).
  Object.assign(tools, createMetodologiaTools({ store: deps.store, agentId: def.id }));
  Object.assign(tools, resolved.tools);
  // O agente enxerga a lista real ("Suas ferramentas agora"); o verificador por nome gerava
  // negativas falsas (ex.: `maxsync_pesagens` × concessão `maxsync_local`).
  delete tools[VERIFICAR_FERRAMENTA_TOOL_ID];
  const nomeDaConcessao = new Map(grants.map((g) => [g.id, g.nome]));
  const origens = new Map<string, string>();
  for (const id of Object.keys(tools)) {
    const m = resolved.meta[id];
    origens.set(
      id,
      m && m.grantId !== "builtin" && m.tipo !== "deterministic"
        ? `${nomeDaConcessao.get(m.grantId) ?? m.toolKey} (\`${m.toolKey}\`)`
        : id in deterministic
          ? "Ferramentas Determinísticas (cálculo)"
          : "Ficha e Plano de Ação da Organização",
    );
  }
  if (requestContext.get(MAXIMA_SOMENTE_LEITURA_KEY) === true) {
    for (const [id, tool] of Object.entries(tools)) {
      const concedida = resolved.meta[id];
      const soLe = concedida ? concedida.operacao === "leitura" : id in deterministic || LEITURAS_DO_MAX.has(id);
      if (!soLe) tools[id] = impedirEscrita(tool);
    }
  }
  const resolution = {
    agentId: def.id,
    organizationId: resolved.organizationId,
    toolIds: Object.keys(tools).sort(),
    missing: resolved.missing.map((m) => m.requestedCapability),
  };
  run?.toolResolutions.push(resolution);
  emitRun(run, { type: "tool-resolution", agentId: def.id, toolIds: resolution.toolIds, missing: resolution.missing });
  const toolset: ToolSet = Object.fromEntries(
    Object.entries(tools).map(([id, t]) => [id, withExecutionLog(t, def.id, resolved.organizationId, run)]),
  );
  origemDasFerramentas.set(toolset, origens);
  // Fontes cadastradas que NÃO entraram (desligadas, fora do ar, sem segredo…): o agente sabe
  // que existem e por quê não funcionam, em vez de concluir que "não há integração".
  const indisponiveis = new Map<string, string>();
  for (const sk of resolved.skipped) {
    if (sk.item) continue; // ferramenta isolada (ex.: escrita em concessão de leitura) — não derruba a fonte
    const nome = grants.find((g) => g.id === sk.grantId)?.nome ?? sk.toolKey;
    indisponiveis.set(`${nome} (\`${sk.toolKey}\`)`, MOTIVO_FONTE[sk.reason] ?? `indisponível (${sk.reason})`);
  }
  fontesIndisponiveis.set(toolset, indisponiveis);
  return toolset;
}

/** Por que uma fonte cadastrada não está na lista do agente (linguagem do Admin). */
const MOTIVO_FONTE: Record<string, string> = {
  CONCESSAO_INATIVA: "desligada (a equipe Máxima reativa a Concessão de Ferramenta)",
  AGENTE_NAO_AUTORIZADO: "concedida só a outros agentes (a equipe Máxima ajusta, se este agente precisar)",
  NIVEL_INSUFICIENTE: "exige Nível de Permissão maior que o de quem perguntou",
  FERRAMENTA_INDISPONIVEL: "cadastrada, mas fora do ar agora (reconectar: servidor, túnel ou consentimento)",
  SEGREDO_AUSENTE: "cadastrada, mas sem a credencial no cofre (a equipe Máxima recadastra o acesso)",
  CONFIG_INVALIDA: "configuração inválida (a equipe Máxima corrige)",
  CONCESSAO_INVALIDA: "configuração inválida (a equipe Máxima corrige)",
};

const fontesIndisponiveis = new WeakMap<ToolSet, Map<string, string>>();

/** Origem (fonte) de cada ferramenta de um ToolSet resolvido — alimenta "Suas ferramentas agora". */
const origemDasFerramentas = new WeakMap<ToolSet, Map<string, string>>();

const DESCRICAO_MAX = 140;

/**
 * Camada dinâmica do especialista: as ferramentas que ele TEM nesta requisição, agrupadas por
 * fonte, com a descrição que veio da própria conexão (MCP/REST). Conectar uma ferramenta no
 * Admin basta para o agente saber que ela existe e para que serve — sem editar POP nem doc.
 */
export function renderFerramentasAgora(toolset: ToolSet, orgNome?: string): string {
  const origens = origemDasFerramentas.get(toolset) ?? new Map<string, string>();
  const grupos = new Map<string, string[]>();
  for (const [id, tool] of Object.entries(toolset).sort(([a], [b]) => a.localeCompare(b))) {
    const origem = origens.get(id) ?? "Outras";
    const bruta = String((tool as { description?: unknown }).description ?? "").replace(/\s+/g, " ").trim();
    const descricao = bruta.length > DESCRICAO_MAX ? `${bruta.slice(0, DESCRICAO_MAX - 1)}…` : bruta;
    if (!grupos.has(origem)) grupos.set(origem, []);
    grupos.get(origem)!.push(descricao ? `  - ${id}: ${descricao}` : `  - ${id}`);
  }
  const externas = [...grupos.keys()].filter((g) => !g.startsWith("Ferramentas Determinísticas") && !g.startsWith("Ficha e Plano"));
  const ordem = [...externas.sort(), ...[...grupos.keys()].filter((g) => !externas.includes(g)).sort()];
  return [
    `## Suas ferramentas agora${orgNome ? ` (Organização: ${orgNome})` : ""}`,
    "Esta lista é a verdade sobre o seu acesso nesta conversa. Para buscar um dado, chame direto a ferramenta " +
      "da lista que o traz; nomes de ferramenta citados no POP são só exemplos. Se nenhuma ferramenta da lista " +
      "traz o dado, diga isso com clareza e não invente.",
    externas.length === 0 ? "Fontes de dados externas: nenhuma conectada para você nesta Organização." : "",
    ...ordem.map((g) => `- ${g}:\n${grupos.get(g)!.join("\n")}`),
    ...(() => {
      const fora = [...(fontesIndisponiveis.get(toolset) ?? new Map<string, string>()).entries()];
      return fora.length === 0
        ? []
        : ["Fontes cadastradas que NÃO estão disponíveis para você agora (diga isso e o motivo; não invente o dado):",
           ...fora.map(([fonte, motivo]) => `- ${fonte}: ${motivo}`)];
    })(),
  ]
    .filter(Boolean)
    .join("\n");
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

/** Regras de envio e de liberação são do servidor: nenhum agente as lê. */
function parametrosDosPops(parametros: Record<string, unknown> = {}): Record<string, unknown> {
  const reservadas: readonly string[] = CHAVES_RESERVADAS_DA_FICHA;
  return Object.fromEntries(Object.entries(parametros).filter(([chave]) => !reservadas.includes(chave)));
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

/**
 * POPs do especialista: canônicos (Git) + versões vigentes das camadas do catálogo (`orgSkills`,
 * já resolvidas pelo `DynamicAgentManager`: Modelo Fazenda e Organização). Sem `orgSkills`
 * (grafo canônico), lê as versões da Organização efetiva no store.
 */
export function createSpecialistSkillsResolver(
  deps: AgentFactoryDeps,
  def: MaximaAgentDefinition,
  orgSkills?: readonly SkillPopDocument[],
): AgentSkillsResolver {
  const canonical = deps.canonicalSkills.filter((doc) => skillAppliesTo(def, doc)).map((doc) => retag(def, doc));
  const doCatalogo = orgSkills ? orgSkills.filter((doc) => skillAppliesTo(def, doc)).map((doc) => retag(def, doc)) : null;
  return async ({ requestContext }) => {
    const ctx = getMaximaContext(requestContext);
    if (!ctx) return [];
    const run = getRunState(requestContext);
    const effOrg = effectiveOrganizationId(ctx);
    const cacheKey = `${effOrg}:${def.id}`;
    const load = async () => {
      const [org, orgDynamicSkills] = await Promise.all([
        deps.store.getOrganizacao(effOrg),
        doCatalogo ? Promise.resolve(doCatalogo) : orgSkillDocuments(deps.store, effOrg, def),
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
        orgMethodologyParams: parametrosDosPops(org?.parametrosMetodologia),
      });
      if (run) {
        const novos: RunState["loadedSkills"] = [];
        for (const doc of resolved.documents) {
          const already = run.loadedSkills.some((l) => l.name === doc.frontmatter.name && l.agentId === def.id);
          if (!already) {
            const rec = { name: doc.frontmatter.name, agentId: def.id, version: doc.frontmatter.version, source: doc.source };
            run.loadedSkills.push(rec);
            novos.push(rec);
          }
        }
        if (novos.length > 0) emitRun(run, { type: "skills", agentId: def.id, skills: novos });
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
/** Texto do treinamento vivo do agente (camada 3), anexado às instruções de sistema. */
export function formatTrainingInstructions(training: AgentTrainingConfig | undefined | null): string {
  if (!training) return "";
  const partes: string[] = [];
  if (training.systemInstructions.trim()) {
    partes.push(`## Roteiro e instruções da Organização\n${training.systemInstructions.trim()}`);
  }
  if (training.toneRules.length > 0) {
    partes.push(`## Voz e tom\n${training.toneRules.map((r) => `- ${r}`).join("\n")}`);
  }
  if (training.antiOverflowRules.length > 0) {
    partes.push(`## Balde (WhatsApp — não transborde)\n${training.antiOverflowRules.map((r) => `- ${r}`).join("\n")}`);
  }
  if (training.fewShotExamples.length > 0) {
    partes.push(
      [
        "## Exemplos padrão-ouro",
        ...training.fewShotExamples.map(
          (ex, i) =>
            `Exemplo ${i + 1} — Usuário: ${ex.userMessage} / Comportamento esperado: ${ex.expectedBehavior} / Resposta padrão-ouro: ${ex.idealResponse}`,
        ),
      ].join("\n"),
    );
  }
  const params = Object.entries(training.customParameters ?? {});
  if (params.length > 0) {
    partes.push(`## Parâmetros do agente\n${params.map(([k, v]) => `- ${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`).join("\n")}`);
  }
  return partes.length > 0 ? `# Treinamento desta Organização (Agent Studio)\n\n${partes.join("\n\n")}` : "";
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
 * Entrada da construção do grafo. Sem argumento: os 59 agentes canônicos.
 * Com definições efetivas: `subordinateIds` dos Diretores já recalculados pelo chamador.
 */
export interface HierarchyBuildInput {
  definitions: readonly MaximaAgentDefinition[];
  training?: ReadonlyMap<string, AgentTrainingConfig>;
  explicitModels?: ReadonlyMap<string, string>;
  /** POPs vigentes das camadas do catálogo (Modelo Fazenda + Organização), já resolvidos. */
  orgSkills?: readonly SkillPopDocument[];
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
      if (requestContext.get(MAXIMA_SOMENTE_LEITURA_KEY) === true) return memoriaDescartavel(getRunState(requestContext) ?? requestContext);
      const ctx = getMaximaContext(requestContext);
      return memory.forScope(ctx ? resolveMemoryScope(ctx).escopo : "pessoa");
    },
  };
}

export function buildSpecialist(deps: AgentFactoryDeps, spec: EffectiveAgentSpec, orgSkills?: readonly SkillPopDocument[]): Agent {
  const def = spec.def;
  const estavel = [NUCLEO_MAXIMA, ANTI_CRYSTALLIZATION_INSTRUCTIONS, renderIdentidade(def), formatTrainingInstructions(spec.training)];
  return new Agent({
    id: def.id,
    name: def.nome,
    description: `${def.nome}: ${def.descricao}`,
    instructions: async ({ requestContext }) => {
      const [camadas, toolset, carregada] = await Promise.all([
        camadasDinamicas(deps, requestContext, { ficha: true, rota: false }),
        resolveSpecialistTools(deps, def, requestContext),
        fichaDaRequisicao(deps, requestContext),
      ]);
      return blocos(estavel, [...camadas, renderFerramentasAgora(toolset, carregada?.org?.nome)]);
    },
    model: modelFor(deps, spec),
    tools: async ({ requestContext }) => resolveSpecialistTools(deps, def, requestContext),
    skills: createSpecialistSkillsResolver(deps, def, orgSkills),
    ...memoryConfigFor(deps),
    inputProcessors: [trailProcessor(def), rbacGuard(def, { skillMinNivel: skillMinNivel(deps, def) })],
    outputProcessors: [entregaProcessor(def)],
  });
}

export function buildDirector(
  deps: AgentFactoryDeps,
  spec: EffectiveAgentSpec,
  subordinates: ReadonlyArray<{ def: MaximaAgentDefinition; agent: Agent }>,
): Agent {
  const def = spec.def;
  const agents = Object.fromEntries(subordinates.map((s) => [s.def.id, s.agent]));
  const estavel = [
    NUCLEO_MAXIMA,
    ANTI_CRYSTALLIZATION_INSTRUCTIONS,
    renderIdentidade(def, { subordinados: subordinates.map((s) => s.def) }),
    formatTrainingInstructions(spec.training),
  ];
  return new Agent({
    id: def.id,
    name: def.nome,
    description: `${def.nome}: ${def.descricao}`,
    instructions: async ({ requestContext }) => blocos(estavel, await camadasDinamicas(deps, requestContext, { ficha: false, rota: true })),
    model: modelFor(deps, spec),
    agents,
    ...memoryConfigFor(deps),
    inputProcessors: [trailProcessor(def), rbacGuard(def)],
    outputProcessors: [entregaProcessor(def)],
  });
}

/** O Max propõe o aviso a outra pessoa; quem confirma é ela, e quem envia é o servidor. Só na conversa privada real. */
function ferramentasDoMax(deps: AgentFactoryDeps, agentId: string, requestContext: RequestContext): ToolSet {
  const ctx = getMaximaContext(requestContext);
  if (ctx?.channelType !== "whatsapp_dm" || ctx.naoCadastrado || !requestContext.get(MAXIMA_MENSAGEM_KEY) || requestContext.get(MAXIMA_SOMENTE_LEITURA_KEY) === true) return {};
  const run = getRunState(requestContext);
  const ferramentas = criarFerramentaDeAviso({ store: deps.store, ...(deps.now ? { now: deps.now } : {}) });
  return Object.fromEntries(Object.entries(ferramentas).map(([id, t]) => [id, withExecutionLog(t, agentId, ctx.organizationId, run)]));
}

export function buildOrquestrador(
  deps: AgentFactoryDeps,
  spec: EffectiveAgentSpec,
  directors: ReadonlyArray<{ def: MaximaAgentDefinition; agent: Agent }>,
  arquiteto: Agent | null,
): Agent {
  const def = spec.def;
  const estavel = [
    NUCLEO_MAXIMA,
    ANTI_CRYSTALLIZATION_INSTRUCTIONS,
    renderIdentidade(def, { areas: directors.map((d) => d.def), comArquiteto: arquiteto !== null }),
    formatTrainingInstructions(spec.training),
  ];
  return new Agent({
    id: def.id,
    name: def.nome,
    description: def.descricao,
    instructions: async ({ requestContext }) =>
      blocos(estavel, await camadasDinamicas(deps, requestContext, { ficha: false, rota: true, fontes: true })),
    model: modelFor(deps, spec),
    tools: ({ requestContext }) => ferramentasDoMax(deps, def.id, requestContext),
    // Apenas as áreas das frentes acessíveis à Organização efetiva ficam visíveis. No Grupo de
    // Área (ADR-0015), só os Diretores das áreas do grupo; o Arquiteto só no grupo que atende
    // todas as áreas e para quem tem cadastro.
    agents: ({ requestContext }) => {
      const ctx = getMaximaContext(requestContext);
      if (!ctx) return {};
      const fronts = allowedFrontsFor(ctx.organizationTipo, ctx.targetOrganizationId !== null);
      const areas = ctx.areasDoGrupo ? new Set(ctx.areasDoGrupo) : null;
      const visible: Record<string, Agent> = {};
      for (const d of directors) {
        if (fronts.includes(d.def.front) && (!areas || areas.has(d.def.id))) visible[d.def.id] = d.agent;
      }
      if (arquiteto && !areas && !ctx.naoCadastrado) visible["arquiteto-agentes"] = arquiteto;
      return visible;
    },
    ...memoryConfigFor(deps),
    inputProcessors: [trailProcessor(def), promptInjectionGuard(def.id), carteiraDisambiguationGuard(def.id)],
    outputProcessors: [antiHallucinationOutputGuard(def.id)],
  });
}

export const AUDITOR_OUTPUT_CONTRACT =
  'Responda SOMENTE com JSON: {"veredito":"APROVADO"|"DIVERGENTE","divergencias":["..."],"parecer":"..."}';

export function buildAuditor(deps: AgentFactoryDeps, spec: EffectiveAgentSpec): Agent {
  const def = spec.def;
  return new Agent({
    id: def.id,
    name: def.nome,
    description: def.descricao,
    instructions: blocos(
      [
        renderIdentidade(def),
        [
          "## Como você audita",
          "Você é a Camada 3 da auditoria: roda em uma família de modelo DIFERENTE do executor e NÃO tem acesso ao histórico da conversa.",
          "Você recebe apenas: regras do POP, saídas brutas das ferramentas e o rascunho do executor.",
          "Confira cada número do rascunho contra as saídas brutas; aponte números sem fonte, cálculos divergentes, violações do POP e bajulação. Na dúvida, DIVERGENTE. Nunca invente dados.",
        ].join("\n"),
        formatTrainingInstructions(spec.training),
        AUDITOR_OUTPUT_CONTRACT,
      ],
      [],
    ),
    model: modelFor(deps, spec),
    inputProcessors: [trailProcessor(def)],
  });
}

export function buildArquiteto(deps: AgentFactoryDeps, spec: EffectiveAgentSpec): Agent {
  const def = spec.def;
  const estavel = [
    NUCLEO_MAXIMA,
    renderIdentidade(def),
    [
      "## Regras do Arquiteto",
      "- Gere a especificação do novo agente (posição no organograma, Diretor pai, Nível mínimo, ferramentas) e o POP em SKILL.md; chame `propor_agente_sandbox` para validar e salvar em sandbox.",
      "- Sinalize EXPLICITAMENTE qualquer Ferramenta Determinística que ainda não exista em código TypeScript.",
      "- Você NUNCA ativa agentes em produção: toda ativação exige pedido de liberação com Aprovação Humana Nível 4.",
    ].join("\n"),
    formatTrainingInstructions(spec.training),
  ];
  return new Agent({
    id: def.id,
    name: def.nome,
    description: `${def.nome}: ${def.descricao}`,
    instructions: async ({ requestContext }) => blocos(estavel, await camadasDinamicas(deps, requestContext, { ficha: false, rota: false })),
    model: modelFor(deps, spec),
    tools: ({ requestContext }: { requestContext: RequestContext }) =>
      requestContext.get(MAXIMA_SOMENTE_LEITURA_KEY) === true
        ? Object.fromEntries(Object.entries(deps.architectTools ?? {}).map(([id, tool]) => [id, impedirEscrita(tool)]))
        : (deps.architectTools ?? {}),
    ...memoryConfigFor(deps),
    inputProcessors: [trailProcessor(def), rbacGuard(def)],
    outputProcessors: [entregaProcessor(def)],
  });
}

/**
 * Constrói o grafo de agentes ligado à hierarquia de delegação.
 *
 * - Sem `input`: os 59 agentes canônicos (grafo padrão do Mastra Studio).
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
  for (const def of definitions) if (def.tier === 2) specialists[def.id] = buildSpecialist(deps, specOf(def), input?.orgSkills);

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
  // O Arquiteto só existe na equipe da Máxima (ADR-0012).
  const arquitetoDef = byId.get("arquiteto-agentes");
  const arquiteto = arquitetoDef ? buildArquiteto(deps, specOf(arquitetoDef)) : null;
  const orquestrador = buildOrquestrador(deps, specOf(req("orquestrador")), activeDirectors, arquiteto);
  const all: Record<string, Agent> = {
    orquestrador,
    "auditor-cross-model": auditor,
    ...(arquiteto ? { "arquiteto-agentes": arquiteto } : {}),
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
