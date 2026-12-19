/**
 * Resolução de modelos injetável (ADR-0009, ADR-0014).
 *
 * - Produção: a Central de IA decide, a cada chamada, a cadeia principal → reserva → variável
 *   do servidor de cada Função de IA (Roteador, Executor, Auditor), com Executor e Auditor em
 *   FAMÍLIAS distintas.
 * - Sem Central (scripts e testes): strings do Mastra Model Router das variáveis do servidor.
 * - Testes: qualquer `MastraModelConfig` (ex.: `createScriptedModel`) sem chamadas reais.
 */
import type { ModelWithRetries } from "@mastra/core/agent";
import type { MastraModelConfig } from "@mastra/core/llm";
import { assertCrossModelIndependence, modelFamily, type ModelConfig } from "../config.js";
import { MAXIMA_RUN_STATE_KEY, type RunState } from "../context.js";
import type { MaximaAgentDefinition } from "../hierarchy/catalog.js";
import type { CentralIa, FuncaoLlm } from "./central-ia.js";

export type ModelRole = "orquestrador" | "diretor" | "especialista" | "auditor" | "arquiteto";

export interface ModelRequest {
  role: ModelRole;
  agent: MaximaAgentDefinition;
  /**
   * Modelo EXPLÍCITO do agente (escolhido no Studio, ou `defaultModel` diferente do canônico).
   * Vira o primeiro degrau; o principal e o reserva da função continuam atrás dele. Resolvers
   * roteirizados de teste podem ignorá-lo.
   */
  modelId?: string;
}

export interface ModelDescription {
  modelId: string;
  family: string;
}

type RequestContextLike = { get(key: string): unknown };

/** Cadeia decidida na hora da chamada (o `Agent` do Mastra aceita função que devolve a cadeia). */
export type DynamicModelChain = (args: { requestContext?: RequestContextLike }) => Promise<ModelWithRetries[]>;

export interface ModelResolver {
  /** Modelo, cadeia de fallbacks ou cadeia dinâmica entregue ao `new Agent({ model })`. */
  resolve(request: ModelRequest): MastraModelConfig | ModelWithRetries[] | DynamicModelChain;
  /** Identidade do modelo que responde primeiro — usada para provar a independência do Auditor. */
  describe(request: ModelRequest): ModelDescription;
}

export function roleForAgent(agent: Pick<MaximaAgentDefinition, "id" | "tier">): ModelRole {
  if (agent.id === "auditor-cross-model") return "auditor";
  if (agent.id === "arquiteto-agentes") return "arquiteto";
  if (agent.id === "orquestrador") return "orquestrador";
  return agent.tier === 1 ? "diretor" : "especialista";
}

/** Função de IA de cada papel: o Max e os Diretores roteiam; especialistas e Arquiteto executam. */
export function funcaoDoPapel(role: ModelRole): FuncaoLlm {
  if (role === "auditor") return "auditor";
  if (role === "orquestrador" || role === "diretor") return "roteador";
  return "executor";
}

/** Resolver estático pelas variáveis do servidor (scripts e testes sem Central de IA). */
export function createRouterModelResolver(models: ModelConfig): ModelResolver {
  assertCrossModelIndependence(models);
  const chain = (role: ModelRole): string[] => {
    switch (funcaoDoPapel(role)) {
      case "auditor":
        return [models.auditor, models.auditorFallback];
      case "roteador":
        return [models.router, models.executor];
      default:
        return [models.executor, models.executorFallback];
    }
  };
  const chainFor = ({ role, modelId }: Pick<ModelRequest, "role" | "modelId">): string[] => {
    const base = chain(role);
    return modelId ? [modelId, ...base.slice(1)] : base;
  };
  return {
    resolve: (req) =>
      [...new Set(chainFor(req))].map((model): ModelWithRetries => ({ model: model as ModelWithRetries["model"], maxRetries: 1 })),
    describe: (req) => {
      const modelId = chainFor(req)[0]!;
      return { modelId, family: modelFamily(modelId) };
    },
  };
}

/**
 * Resolver de produção: a cada chamada, a Central de IA monta a cadeia da função do agente e
 * registra no `RunState` (Raio-X) cada chamada concluída — inclusive quem falhou.
 */
export function createCentralIaModelResolver(central: CentralIa): ModelResolver {
  return {
    resolve: (req): DynamicModelChain => async ({ requestContext }) => {
      const run = requestContext?.get(MAXIMA_RUN_STATE_KEY) as RunState | undefined;
      return central.modelosPara(funcaoDoPapel(req.role), req.modelId, (chamada) => {
        if (run) (run.modelCalls ??= []).push({ ...chamada, agentId: req.agent.id });
      });
    },
    describe: (req) => {
      const degrau = central.primeiroDegrau(funcaoDoPapel(req.role), req.modelId);
      return { modelId: degrau.routerId, family: degrau.familia };
    },
  };
}
