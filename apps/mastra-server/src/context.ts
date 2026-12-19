/**
 * Ponte entre o `RequestContextData` de governança (`@maxima/shared-types`) e o
 * `RequestContext` nativo do Mastra.
 *
 * Convenção: o contexto de identidade vive na chave `"maxima"` (mesma chave lida por
 * `createDynamicSkillsResolver` do `@maxima/sop-engine`). Estado de execução por
 * requisição (trilha de delegação, saídas brutas de ferramentas, rota sugerida) vive
 * em chaves próprias com objetos mutáveis compartilhados — o Mastra copia o contexto
 * de forma rasa para subagentes, então o pai enxerga o que o filho registrou.
 */
import { RequestContext } from "@mastra/core/request-context";
import type { AgentFront, OrganizacaoTipo, PlaygroundRunEvent, RequestContextData } from "@maxima/shared-types";

export const MAXIMA_CTX_KEY = "maxima";
export const MAXIMA_RUN_STATE_KEY = "maxima__run";
/**
 * Flags do Playground (Máxima Agent Studio) — fornecidas SOMENTE pelo servidor no
 * teste direto de um agente (`targetAgentId`), nunca pelo LLM ou pelo usuário final.
 */
export const MAXIMA_PLAYGROUND_KEY = "maxima__playground";
export interface PlaygroundFlags {
  /** Permite executar agentes em `sandbox` (teste antes da ativação). */
  allowSandbox: boolean;
}

/** Rota decidida pelo orquestrador (determinística ou por LLM). */
export interface RoutingDecision {
  directorId: string | null;
  specialistId: string | null;
  /** Encaminhamento ao `arquiteto-agentes`. */
  architect: boolean;
  score: number;
  motivo: string;
}

/** Registro bruto de uma execução de ferramenta (insumo do Auditor e do guard anti-alucinação). */
export interface ToolExecutionRecord {
  agentId: string;
  toolId: string;
  input: unknown;
  output: unknown;
  /** Organização efetivamente consultada (nunca outra que não a efetiva). */
  organizationId: string;
  at: string;
  error?: string;
}

/** Estado mutável compartilhado por toda a árvore de agentes de UMA requisição. */
export interface RunState {
  correlationId: string;
  /** Trilha de execução (ex.: `orquestrador` → `dir-x` → `especialista-y`). */
  trail: string[];
  toolLog: ToolExecutionRecord[];
  /** Organizações efetivas para as quais o ToolRegistry resolveu ferramentas. */
  toolResolutions: Array<{ agentId: string; organizationId: string; toolIds: string[]; missing: string[] }>;
  routing: RoutingDecision | null;
  guardrailEvents: Array<{ guard: string; agentId: string; motivo: string }>;
  /** POPs (`SKILL.md`) efetivamente entregues aos agentes nesta requisição (Raio-X do Playground). */
  loadedSkills: LoadedSkillRecord[];
  /** Definição efetiva (front/Diretor) do especialista roteado — usada pelos guards de Carteira. */
  routedSpecialist?: { front: AgentFront; parentDirectorId: string | null } | null;
  /**
   * Chamadas de modelo concluídas (Central de IA): quem respondeu e quem falhou, por agente.
   * O Raio-X mostra o modelo que respondeu de fato. Nunca contém chave.
   */
  modelCalls?: ModelCallRecord[];
  /**
   * Ouvinte ao vivo (Playground em streaming). Definido via `attachRunEmitter` como
   * propriedade NÃO enumerável: não entra em snapshots/serializações do RequestContext.
   */
  readonly emit?: RunEventListener;
}

export type RunEventListener = (event: PlaygroundRunEvent) => void;

/** Uma chamada de modelo concluída (Raio-X). */
export interface ModelCallRecord {
  agentId: string;
  funcao: "roteador" | "executor" | "auditor" | "transcricao" | "fala";
  /** De onde veio o modelo: escolhido para o agente, principal, reserva ou variável do servidor. */
  origem: "agente" | "principal" | "reserva" | "ambiente";
  routerId: string;
  conexaoNome: string | null;
  ok: boolean;
  erro: string | null;
  em: string;
}

/** Anexa o ouvinte ao vivo ao `RunState` (não enumerável; compartilhado com subagentes). */
export function attachRunEmitter(run: RunState, listener: RunEventListener | undefined): RunState {
  Object.defineProperty(run, "emit", { value: listener, enumerable: false, configurable: true, writable: false });
  return run;
}

/** Emite um evento ao vivo, se houver ouvinte. Um ouvinte com falha NUNCA quebra a execução. */
export function emitRun(run: Pick<RunState, "emit"> | undefined | null, event: PlaygroundRunEvent): void {
  safeEmit(run?.emit, event);
}

export function safeEmit(listener: RunEventListener | undefined | null, event: PlaygroundRunEvent): void {
  if (!listener) return;
  try {
    listener(event);
  } catch {
    // ouvinte do transporte falhou (ex.: cliente desconectou) — a execução segue.
  }
}

/**
 * Registro por requisição (`correlationId`) de ouvintes ao vivo para o Workflow Crítico:
 * o `inputData` do workflow é validado/serializado, então a função não pode trafegar nele.
 */
const workflowEmitters = new Map<string, RunEventListener>();
export function registerWorkflowEmitter(correlationId: string, listener: RunEventListener): () => void {
  workflowEmitters.set(correlationId, listener);
  return () => {
    if (workflowEmitters.get(correlationId) === listener) workflowEmitters.delete(correlationId);
  };
}
export function getWorkflowEmitter(correlationId: string): RunEventListener | undefined {
  return workflowEmitters.get(correlationId);
}

export interface LoadedSkillRecord {
  name: string;
  agentId: string;
  version: string;
  source: "canonical_git" | "organization_override" | "architect_sandbox";
}

export function createRunState(correlationId: string, routing: RoutingDecision | null = null): RunState {
  return { correlationId, trail: [], toolLog: [], toolResolutions: [], routing, guardrailEvents: [], loadedSkills: [] };
}

/** Organização efetivamente operada: alvo da Carteira (Máxima cross-tenant) ou a própria. */
export function effectiveOrganizationId(ctx: Pick<RequestContextData, "organizationId" | "targetOrganizationId">): string {
  return ctx.targetOrganizationId ?? ctx.organizationId;
}

/**
 * Organização cujo catálogo de agentes executa a demanda (ADR-0012). Em geral é a dos dados;
 * difere quando a Consultoria da Máxima atende uma fazenda da Carteira (grafo da Máxima, dados
 * da fazenda).
 */
export function agentOrganizationId(
  ctx: Pick<RequestContextData, "organizationId" | "targetOrganizationId" | "agentOrganizationId">,
): string {
  return ctx.agentOrganizationId ?? effectiveOrganizationId(ctx);
}

/**
 * Contexto a ser entregue ao `ToolRegistry`, que filtra Concessões ESTRITAMENTE por
 * `requestContext.organizationId`. Para operação cross-tenant via Carteira, a
 * Organização efetiva (alvo) é resolvida ANTES da resolução de ferramentas.
 */
export function toToolRegistryContext(
  ctx: RequestContextData,
  target?: { slug: string; tipo: OrganizacaoTipo },
): RequestContextData {
  const effectiveOrgId = effectiveOrganizationId(ctx);
  if (effectiveOrgId === ctx.organizationId) return ctx;
  return {
    ...ctx,
    organizationId: effectiveOrgId,
    organizationSlug: target?.slug ?? ctx.organizationSlug,
    organizationTipo: target?.tipo ?? "cliente",
    // Já está operando na Organização alvo: o alvo deixa de existir neste contexto derivado.
    targetOrganizationId: null,
  };
}

export interface BuildRequestContextOptions {
  runState?: RunState;
  extra?: Record<string, unknown>;
}

export function buildMastraRequestContext(data: RequestContextData, options: BuildRequestContextOptions = {}): RequestContext {
  const rc = new RequestContext();
  rc.set(MAXIMA_CTX_KEY, data);
  rc.set(MAXIMA_RUN_STATE_KEY, options.runState ?? createRunState(data.correlationId));
  for (const [k, v] of Object.entries(options.extra ?? {})) rc.set(k, v);
  return rc;
}

interface ContextReader {
  get(key: string): unknown;
}

export function getMaximaContext(rc: ContextReader | undefined | null): RequestContextData | undefined {
  const value = rc?.get(MAXIMA_CTX_KEY);
  return value && typeof value === "object" ? (value as RequestContextData) : undefined;
}

export function getPlaygroundFlags(rc: ContextReader | undefined | null): PlaygroundFlags | undefined {
  const value = rc?.get(MAXIMA_PLAYGROUND_KEY);
  return value && typeof value === "object" ? (value as PlaygroundFlags) : undefined;
}

export function getRunState(rc: ContextReader | undefined | null): RunState | undefined {
  const value = rc?.get(MAXIMA_RUN_STATE_KEY);
  return value && typeof value === "object" ? (value as RunState) : undefined;
}

/** Recorte mínimo e serializável para auditoria/logs (sem segredos). */
export function summarizeContext(ctx: RequestContextData): Record<string, unknown> {
  return {
    correlationId: ctx.correlationId,
    organizationId: ctx.organizationId,
    targetOrganizationId: ctx.targetOrganizationId,
    effectiveOrganizationId: effectiveOrganizationId(ctx),
    userId: ctx.userId,
    channelType: ctx.channelType,
    groupId: ctx.groupId,
    maxNivelPermissao: ctx.maxNivelPermissao,
  };
}
