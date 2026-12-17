/**
 * Resolução de modelos injetável (ADR-0009).
 *
 * - Produção: strings do Mastra Model Router com fallbacks (`ModelWithRetries[]`),
 *   Executor e Auditor Cross-Model em FAMÍLIAS distintas.
 * - Testes: qualquer `MastraModelConfig` (ex.: `createScriptedModel`) sem chamadas reais.
 */
import type { ModelWithRetries } from "@mastra/core/agent";
import type { MastraModelConfig, WidenedMastraModelConfig } from "@mastra/core/llm";
import type { RequestContextData } from "@maxima/shared-types";
import { assertCrossModelIndependence, modelFamily, type ModelConfig } from "../config.js";
import { effectiveOrganizationId, MAXIMA_CTX_KEY } from "../context.js";
import type { MaximaAgentDefinition } from "../hierarchy/catalog.js";
import { providerForModelId, type ProviderCredentialResolver } from "./provider-credentials.js";

export type ModelRole = "orquestrador" | "diretor" | "especialista" | "auditor" | "arquiteto";

export interface ModelRequest {
  role: ModelRole;
  agent: MaximaAgentDefinition;
  /**
   * Modelo EXPLÍCITO do agente (override do Studio ou agente customizado com
   * `defaultModel` diferente do canônico). O resolver de produção o usa como primário,
   * mantendo os fallbacks; resolvers roteirizados de teste podem ignorá-lo.
   */
  modelId?: string;
}

export interface ModelDescription {
  modelId: string;
  family: string;
}

export interface ModelResolver {
  /** Modelo (ou cadeia de fallbacks) entregue ao `new Agent({ model })`. */
  resolve(request: ModelRequest): MastraModelConfig | ModelWithRetries[];
  /** Identidade do modelo primário — usada para provar a independência do Auditor. */
  describe(request: ModelRequest): ModelDescription;
}

export function roleForAgent(agent: Pick<MaximaAgentDefinition, "id" | "tier">): ModelRole {
  if (agent.id === "auditor-cross-model") return "auditor";
  if (agent.id === "arquiteto-agentes") return "arquiteto";
  if (agent.id === "orquestrador") return "orquestrador";
  return agent.tier === 1 ? "diretor" : "especialista";
}

/** Provedores com API compatível com OpenAI — os únicos em que `baseUrl` customizada é repassada ao Mastra. */
const OPENAI_COMPATIBLE = new Set(["openai", "deepseek"]);

export interface RouterModelResolverOptions {
  /**
   * Resolver de credenciais do cofre `provedores_llm`. Quando presente, cada modelo vira
   * uma função dinâmica do Mastra (`({ requestContext }) => config`) que injeta a chave da
   * Organização da requisição — cadastrar/rotacionar uma chave no Painel vale sem restart.
   */
  credentials?: ProviderCredentialResolver;
}

type RequestContextLike = { get(key: string): unknown };

/**
 * Modelo dinâmico: resolve a credencial da Organização no momento da chamada.
 * Sem credencial do cofre, devolve o ID puro (o Mastra lê a variável de ambiente do provedor).
 */
export function dynamicModelFor(modelId: string, credentials: ProviderCredentialResolver) {
  const provider = providerForModelId(modelId);
  return async ({ requestContext }: { requestContext?: RequestContextLike }): Promise<MastraModelConfig> => {
    if (!provider) return modelId as MastraModelConfig;
    const ctx = requestContext?.get(MAXIMA_CTX_KEY) as RequestContextData | undefined;
    const orgs = ctx ? [effectiveOrganizationId(ctx), ctx.organizationId] : [];
    const creds = await credentials.resolve(orgs, provider);
    if (!creds || creds.origem === "ambiente") return modelId as MastraModelConfig;
    return {
      id: modelId as `${string}/${string}`,
      apiKey: creds.apiKey,
      // `url` faz o Mastra usar um cliente OpenAI-compatível: só vale para OpenAI/DeepSeek.
      ...(creds.baseUrl && OPENAI_COMPATIBLE.has(provider) ? { url: creds.baseUrl } : {}),
    };
  };
}

/** Resolver de produção baseado em strings do Mastra Model Router com fallbacks. */
export function createRouterModelResolver(models: ModelConfig, options: RouterModelResolverOptions = {}): ModelResolver {
  assertCrossModelIndependence(models);
  const chain = (role: ModelRole): string[] => {
    switch (role) {
      case "auditor":
        return [models.auditor, models.auditorFallback];
      case "orquestrador":
      case "diretor":
        return [models.router, models.executor];
      default:
        return [models.executor, models.executorFallback];
    }
  };
  const chainFor = ({ role, modelId }: Pick<ModelRequest, "role" | "modelId">): string[] => {
    const base = chain(role);
    if (!modelId) return base;
    // Modelo explícito do agente vira o primário; fallbacks do papel continuam valendo.
    return [modelId, ...base.slice(1)];
  };
  return {
    resolve: (req) =>
      [...new Set(chainFor(req))].map((model): ModelWithRetries => {
        const entry: WidenedMastraModelConfig | ReturnType<typeof dynamicModelFor> = options.credentials
          ? dynamicModelFor(model, options.credentials)
          : model;
        return { model: entry as ModelWithRetries["model"], maxRetries: 2 };
      }),
    describe: (req) => {
      const modelId = chainFor(req)[0]!;
      return { modelId, family: modelFamily(modelId) };
    },
  };
}
