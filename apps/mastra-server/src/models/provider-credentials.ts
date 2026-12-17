/**
 * Resolução dinâmica de credenciais dos Provedores de IA (cofre Cross-Model).
 *
 * Antes de invocar um modelo para uma Organização, a chave do provedor é buscada no
 * cofre `provedores_llm` (AES-256-GCM, decifrada SOMENTE no servidor) e, na ausência,
 * na variável de ambiente correspondente (`LLM_PROVIDER_ENV_KEYS`).
 *
 * Cadeia de precedência para uma requisição:
 *   1. cofre da Organização EFETIVA (alvo da Carteira, quando houver);
 *   2. cofre da Organização do solicitante;
 *   3. cofre da(s) Organização(ões) `interna` (Máxima — provedora da plataforma);
 *   4. variável de ambiente do servidor.
 *
 * Cache curto (TTL) por `organização:provedor`, invalidado pela API de administração em
 * todo upsert/exclusão — uma chave cadastrada no Painel vale imediatamente, sem restart.
 * A chave NUNCA é registrada em log, audit log ou resposta HTTP.
 */
import type { GovernanceStore } from "@maxima/governance-db";
import { LLM_PROVIDER_ENV_KEYS, LLM_PROVIDERS, type LlmProvider } from "@maxima/shared-types";
import { modelFamily } from "../config.js";

export type CredentialOrigin = "cofre" | "ambiente";

export interface ProviderCredentials {
  provider: LlmProvider;
  apiKey: string;
  baseUrl: string | null;
  origem: CredentialOrigin;
  /** Organização dona da chave no cofre (`null` quando vem do ambiente). */
  organizationId: string | null;
}

export interface ProviderCredentialResolverOptions {
  store: Pick<GovernanceStore, "getProvedorLlmSecret" | "listAllOrganizacoes">;
  env?: Record<string, string | undefined>;
  /** TTL do cache por organização+provedor (padrão 30s). */
  ttlMs?: number;
  now?: () => number;
  /** Logger de avisos (nunca recebe segredos). */
  warn?: (message: string) => void;
}

interface CacheEntry {
  value: { apiKey: string; baseUrl: string | null } | null;
  expiresAt: number;
}

export function isLlmProvider(value: string): value is LlmProvider {
  return (LLM_PROVIDERS as readonly string[]).includes(value);
}

/**
 * Provedor do cofre correspondente a um ID do Mastra Model Router. Somente IDs DIRETOS
 * (`anthropic/...`, `google/...`, `openai/...`, `deepseek/...`) — gateways
 * (`openrouter/...`, `mastra/...`) usam a credencial do próprio gateway.
 */
export function providerForModelId(modelId: string): LlmProvider | null {
  const first = modelId.trim().toLowerCase().split("/")[0] ?? "";
  if (first !== "anthropic" && first !== "google" && first !== "gemini" && first !== "openai" && first !== "deepseek") return null;
  const family = modelFamily(modelId);
  return isLlmProvider(family) ? family : null;
}

export class ProviderCredentialResolver {
  private readonly cache = new Map<string, CacheEntry>();
  private internas: { ids: string[]; expiresAt: number } | null = null;
  private readonly env: Record<string, string | undefined>;
  private readonly ttlMs: number;
  private readonly now: () => number;

  constructor(private readonly options: ProviderCredentialResolverOptions) {
    this.env = options.env ?? process.env;
    this.ttlMs = options.ttlMs ?? 30_000;
    this.now = options.now ?? Date.now;
  }

  /** Chave do provedor no ambiente do servidor (fallback), ou `null`. */
  envKey(provider: LlmProvider): string | null {
    const v = this.env[LLM_PROVIDER_ENV_KEYS[provider]];
    return v && v.trim().length > 0 ? v.trim() : null;
  }

  /** Credencial do cofre de UMA Organização (com cache), ou `null`. */
  async fromVault(organizationId: string, provider: LlmProvider): Promise<{ apiKey: string; baseUrl: string | null } | null> {
    const key = `${organizationId}:${provider}`;
    const hit = this.cache.get(key);
    if (hit && hit.expiresAt > this.now()) return hit.value;
    try {
      const value = await this.options.store.getProvedorLlmSecret(organizationId, provider);
      this.cache.set(key, { value, expiresAt: this.now() + this.ttlMs });
      return value;
    } catch (error) {
      // Falha do cofre não derruba a execução: cai para o ambiente (sem cachear o erro).
      this.options.warn?.(
        `[maxima] cofre de Provedores de IA indisponível (${provider}): ${error instanceof Error ? error.name : "erro"}.`,
      );
      return null;
    }
  }

  private async internaOrgIds(): Promise<string[]> {
    if (this.internas && this.internas.expiresAt > this.now()) return this.internas.ids;
    try {
      const orgs = await this.options.store.listAllOrganizacoes();
      const ids = orgs.filter((o) => o.tipo === "interna" && o.ativa).map((o) => o.id);
      this.internas = { ids, expiresAt: this.now() + this.ttlMs };
      return ids;
    } catch {
      return [];
    }
  }

  /**
   * Resolve a credencial seguindo a cadeia de precedência. `organizationIds` = cadeia de
   * Organizações a consultar em ordem (efetiva, própria); a Organização interna é anexada.
   */
  async resolve(organizationIds: readonly (string | null | undefined)[], provider: LlmProvider): Promise<ProviderCredentials | null> {
    const chain = [...new Set([...organizationIds.filter((x): x is string => typeof x === "string" && x.length > 0), ...(await this.internaOrgIds())])];
    for (const orgId of chain) {
      const v = await this.fromVault(orgId, provider);
      if (v?.apiKey) return { provider, apiKey: v.apiKey, baseUrl: v.baseUrl, origem: "cofre", organizationId: orgId };
    }
    const envKey = this.envKey(provider);
    return envKey ? { provider, apiKey: envKey, baseUrl: null, origem: "ambiente", organizationId: null } : null;
  }

  /** Invalida o cache (de uma Organização/provedor, ou tudo). */
  invalidate(organizationId?: string, provider?: LlmProvider): void {
    if (!organizationId) {
      this.cache.clear();
      this.internas = null;
      return;
    }
    for (const key of [...this.cache.keys()]) {
      if (key.startsWith(`${organizationId}:`) && (!provider || key === `${organizationId}:${provider}`)) this.cache.delete(key);
    }
    this.internas = null;
  }
}
