import { createTool } from "@mastra/core/tools";
import type { MastraMCPServerDefinition } from "@mastra/mcp";
import {
  AcaoIrreversivelTipoSchema,
  ConcessaoFerramentaSchema,
  MissingToolSignalSchema,
  RequestContextDataSchema,
  type ConcessaoFerramenta,
  type MissingToolSignal,
  type RequestContextData,
} from "@maxima/shared-types";
import { z } from "zod";
import { createIngestionTools } from "./adapters/ingestion.js";
import { createPluggyTools, type PluggyClient } from "./adapters/pluggy.js";
import { buildAuthMaterial, createRestToolFromGrant, RestAuthSchema } from "./adapters/rest-generic.js";
import { comEscopoDoServidor, EscopoDaConcessaoSchema, type CodigoDeRecusa } from "./escopo-servidor.js";
import { withHitlGuard } from "./hitl.js";
import { fingerprintDefinition, McpClientPool } from "./mcp-pool.js";
import {
  sanitizeToolId,
  type AdapterBuildResult,
  type AnyTool,
  type DecryptedSecrets,
  type FetchLike,
  type HitlApproval,
  type HitlApprovalVerifier,
  type HitlGuardOptions,
  type ResolvedToolMeta,
  type SkippedItem,
  type ToolSet,
} from "./types.js";

export const VERIFICAR_FERRAMENTA_TOOL_ID = "verificar_ferramenta_disponivel";

/** Motivo pelo qual uma capacidade não está disponível para este agente/contexto. */
export type MotivoIndisponibilidade =
  | "nao_concedida"
  | "concessao_inativa"
  | "agente_nao_autorizado"
  | "nivel_insuficiente"
  | "escrita_nao_concedida"
  | "configuracao_invalida"
  | "indisponivel";

export type CapabilityCheckResult =
  | { disponivel: true; capacidade: string; ferramentas: string[] }
  | (MissingToolSignal & {
      disponivel: false;
      motivo: MotivoIndisponibilidade;
      instrucaoAgente: string;
      /** O que ESTÁ concedido (toolKeys, capacidades e ids), para o agente escolher a ferramenta certa. */
      capacidadesDisponiveis: string[];
    });

export interface ResolveToolsInput {
  requestContext: RequestContextData;
  agentId: string;
  /** Concessões vindas da governança (podem conter outras Organizações — são descartadas). */
  grants: readonly unknown[];
  decryptedSecrets?: DecryptedSecrets;
  /** Ferramentas Determinísticas injetadas (ex.: `@maxima/deterministic-tools`). */
  deterministicTools?: Record<string, AnyTool>;
  /** Aprovações Humanas já concedidas que liberam escritas específicas (uso único). */
  hitlApprovals?: readonly HitlApproval[];
  /** Capacidades exigidas pelo agente/POP; as ausentes viram `MissingToolSignal`. */
  requiredCapabilities?: readonly string[];
}

export interface ResolvedToolset {
  organizationId: string;
  agentId: string;
  /** Tools prontas para o Agent Mastra — sempre inclui `verificar_ferramenta_disponivel`. */
  tools: ToolSet;
  meta: Record<string, ResolvedToolMeta>;
  /** Capacidades disponíveis (normalizadas). */
  capabilities: string[];
  skipped: SkippedItem[];
  /** Sinais para as `requiredCapabilities` ausentes. */
  missing: MissingToolSignal[];
  checkCapability(capacidade: string): CapabilityCheckResult;
}

export interface ToolRegistryOptions {
  mcpPool?: McpClientPool;
  fetch?: FetchLike;
  hitlVerifier?: HitlApprovalVerifier;
  now?: () => Date;
  /** Injeta o cliente Pluggy (testes / SDK próprio). */
  pluggyClientFactory?: (args: { grant: ConcessaoFerramenta; secrets: Record<string, string> }) => PluggyClient;
  /** Chamado a cada recusa por escopo, antes de responder ao modelo. Leva o código, nunca o conteúdo da chamada. */
  aoRecusar?: (recusa: RecusaDaConcessao) => void | Promise<void>;
}

export interface RecusaDaConcessao {
  organizationId: string;
  concessaoId: string;
  toolId: string;
  code: CodigoDeRecusa;
}

export const McpGrantConfigSchema = z.object({
  auth: RestAuthSchema.default({ tipo: "none" }),
  headersFromSecrets: z.record(z.string(), z.string()).default({}),
  envFromSecrets: z.record(z.string(), z.string()).default({}),
  command: z.string().min(1).optional(),
  args: z.array(z.string()).default([]),
  cwd: z.string().optional(),
  timeoutMs: z.number().int().positive().max(300_000).optional(),
  /** Allowlist de tools do servidor (nomes crus). Omitido = todas. */
  allowedTools: z.array(z.string()).optional(),
  /** Tools consideradas leitura mesmo sem anotação `readOnlyHint`. */
  readOnlyTools: z.array(z.string()).default([]),
  /** Tools sempre tratadas como escrita, mesmo anotadas como readOnly. */
  writeTools: z.array(z.string()).default([]),
  acaoIrreversivel: z.record(z.string(), AcaoIrreversivelTipoSchema).default({}),
  ...EscopoDaConcessaoSchema.shape,
});

const MOTIVO_MENSAGENS: Record<MotivoIndisponibilidade, string> = {
  nao_concedida: "Esta Organização não concedeu ao agente nenhuma ferramenta com essa capacidade.",
  concessao_inativa: "A ferramenta com essa capacidade está desativada para esta Organização.",
  agente_nao_autorizado: "A ferramenta com essa capacidade não foi concedida a este agente.",
  nivel_insuficiente: "Seu Nível de Permissão não permite acessar a ferramenta com essa capacidade.",
  escrita_nao_concedida: "A ferramenta foi concedida apenas para leitura; a operação de escrita não está liberada.",
  configuracao_invalida: "A ferramenta com essa capacidade está configurada de forma inválida e não pôde ser carregada.",
  indisponivel: "A ferramenta com essa capacidade está concedida, mas indisponível no momento.",
};

const MOTIVO_PRIORIDADE: MotivoIndisponibilidade[] = [
  "indisponivel",
  "configuracao_invalida",
  "escrita_nao_concedida",
  "nivel_insuficiente",
  "agente_nao_autorizado",
  "concessao_inativa",
  "nao_concedida",
];

function normalizeCapability(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
}

/** Palavras que não identificam um dado (ficam fora do casamento por tokens). */
const TOKENS_GENERICOS = new Set(["leitura", "escrita", "consulta", "consultar", "dados", "local"]);

/**
 * Família de uma concessão externa: o 1º token do `toolKey` (`maxsync_local` → `maxsync`).
 * Liga o vocabulário do catálogo/POPs (`maxsync_pesagens`) à concessão cadastrada no Admin,
 * que usa nomes livres. Concessões determinísticas não têm família (nomes de função genéricos).
 */
function familiaDaConcessao(grant: ConcessaoFerramenta): string | null {
  if (grant.tipo === "deterministic") return null;
  const familia = normalizeCapability(grant.toolKey).split("_")[0] ?? "";
  return familia.length >= 3 ? familia : null;
}

function motivoFromReason(reason: string): MotivoIndisponibilidade {
  switch (reason) {
    case "CONCESSAO_INATIVA":
      return "concessao_inativa";
    case "AGENTE_NAO_AUTORIZADO":
      return "agente_nao_autorizado";
    case "NIVEL_INSUFICIENTE":
    case "NIVEL_CONCESSAO_INSUFICIENTE":
      return "nivel_insuficiente";
    case "MODO_LEITURA":
    case "OPERACAO_ESCRITA_EM_CONCESSAO_LEITURA":
      return "escrita_nao_concedida";
    case "FERRAMENTA_INDISPONIVEL":
      return "indisponivel";
    default:
      return "configuracao_invalida";
  }
}

/**
 * Registro central Tool-First: converte Concessões de Ferramenta em tools Mastra para um
 * `RequestContext` + agente, com isolamento estrito por Organização, Agente e Nível de
 * Permissão, guard de Aprovação Humana para escritas e sinal explícito de ferramenta
 * ausente (`FERRAMENTA_NAO_CONCEDIDA`).
 */
export class ToolRegistry {
  private readonly mcpPool: McpClientPool | null;
  private ownedPool: McpClientPool | null = null;
  private readonly fetchImpl: FetchLike | undefined;
  private readonly hitlVerifier: HitlApprovalVerifier | undefined;
  private readonly now: () => Date;
  private readonly pluggyClientFactory: ToolRegistryOptions["pluggyClientFactory"];
  private readonly aoRecusar: ToolRegistryOptions["aoRecusar"];
  /** Tokens HITL já consumidos — garante uso único entre resoluções. */
  private readonly consumedTokens = new Set<string>();

  constructor(options: ToolRegistryOptions = {}) {
    this.mcpPool = options.mcpPool ?? null;
    this.fetchImpl = options.fetch;
    this.hitlVerifier = options.hitlVerifier;
    this.now = options.now ?? (() => new Date());
    this.pluggyClientFactory = options.pluggyClientFactory;
    this.aoRecusar = options.aoRecusar;
  }

  /** Libera recursos próprios (pool MCP criado internamente). */
  async dispose(): Promise<void> {
    await this.ownedPool?.disposeAll();
    this.ownedPool = null;
  }

  private pool(): McpClientPool {
    if (this.mcpPool) return this.mcpPool;
    this.ownedPool ??= new McpClientPool();
    return this.ownedPool;
  }

  async resolveToolsForContext(input: ResolveToolsInput): Promise<ResolvedToolset> {
    const ctxParsed = RequestContextDataSchema.safeParse(input.requestContext);
    if (!ctxParsed.success) {
      throw new Error(`RequestContext inválido: ${ctxParsed.error.issues.map((i) => i.path.join(".")).join(", ")}`);
    }
    const ctx = ctxParsed.data;
    if (!input.agentId) throw new Error("agentId é obrigatório para resolver ferramentas.");
    const organizationId = ctx.organizationId;
    const agentId = input.agentId;

    const tools: ToolSet = {};
    const meta: Record<string, ResolvedToolMeta> = {};
    const skipped: SkippedItem[] = [];
    const available = new Map<string, Set<string>>();
    const blocked = new Map<string, Set<MotivoIndisponibilidade>>();
    /** família → ids de ferramenta disponíveis / motivos de bloqueio (ver `familiaDaConcessao`). */
    const familias = new Map<string, Set<string>>();
    const familiasBloqueadas = new Map<string, Set<MotivoIndisponibilidade>>();
    const bloquearFamilia = (familia: string | null, motivo: MotivoIndisponibilidade) => {
      if (!familia) return;
      if (!familiasBloqueadas.has(familia)) familiasBloqueadas.set(familia, new Set());
      familiasBloqueadas.get(familia)!.add(motivo);
    };

    const markAvailable = (caps: Iterable<string>, toolId: string) => {
      for (const c of caps) {
        const key = normalizeCapability(c);
        if (!key) continue;
        if (!available.has(key)) available.set(key, new Set());
        available.get(key)!.add(toolId);
      }
    };
    const markBlocked = (caps: Iterable<string>, motivo: MotivoIndisponibilidade) => {
      for (const c of caps) {
        const key = normalizeCapability(c);
        if (!key) continue;
        if (!blocked.has(key)) blocked.set(key, new Set());
        blocked.get(key)!.add(motivo);
      }
    };

    const hitl: HitlGuardOptions = {
      organizationId,
      approvals: input.hitlApprovals ?? [],
      consumedTokens: this.consumedTokens,
      now: this.now,
      ...(this.hitlVerifier ? { verifier: this.hitlVerifier } : {}),
    };

    for (const raw of input.grants) {
      const parsed = ConcessaoFerramentaSchema.safeParse(raw);
      if (!parsed.success) {
        const r = raw as Partial<ConcessaoFerramenta> | null;
        // Concessão malformada de OUTRA Organização é descartada sem rastro.
        if (r?.organizationId === organizationId) {
          skipped.push({
            grantId: String(r?.id ?? "?"),
            toolKey: String(r?.toolKey ?? "?"),
            reason: "CONCESSAO_INVALIDA",
            detalhe: parsed.error.issues.map((i) => i.path.join(".")).join(", "),
          });
          markBlocked([...(r.capabilities ?? []), String(r.toolKey ?? "")], "configuracao_invalida");
        }
        continue;
      }
      const grant = parsed.data;

      // 1) Isolamento estrito por Organização.
      if (grant.organizationId !== organizationId) continue;

      const grantCaps = [grant.toolKey, ...grant.capabilities];
      const familia = familiaDaConcessao(grant);
      const block = (reason: string, detalhe?: string) => {
        skipped.push({ grantId: grant.id, toolKey: grant.toolKey, reason, ...(detalhe ? { detalhe } : {}) });
        markBlocked(grantCaps, motivoFromReason(reason));
        bloquearFamilia(familia, motivoFromReason(reason));
      };

      // 2) Concessão ativa.
      if (grant.ativa !== true) {
        block("CONCESSAO_INATIVA");
        continue;
      }
      // 3) Agente (null = todos os agentes permitidos da Organização).
      if (grant.agentId !== null && grant.agentId !== agentId) {
        block("AGENTE_NAO_AUTORIZADO");
        continue;
      }
      // 4) Nível de Permissão.
      if (ctx.maxNivelPermissao < grant.minNivelPermissao) {
        block("NIVEL_INSUFICIENTE", `Requer nível ${grant.minNivelPermissao}; contexto possui ${ctx.maxNivelPermissao}.`);
        continue;
      }

      const secrets = input.decryptedSecrets?.[grant.id] ?? input.decryptedSecrets?.[grant.toolKey] ?? {};
      let built: AdapterBuildResult;
      try {
        built = await this.buildGrant(grant, secrets, hitl, input.deterministicTools ?? {});
      } catch (error) {
        built = {
          tools: {},
          meta: {},
          skipped: [
            {
              grantId: grant.id,
              toolKey: grant.toolKey,
              reason: "CONFIG_INVALIDA",
              detalhe: (error as Error)?.message ?? String(error),
            },
          ],
        };
      }

      for (const s of built.skipped) {
        skipped.push(s);
        const motivo = motivoFromReason(s.reason);
        markBlocked(s.item ? [s.item] : grantCaps, motivo);
        if (!s.item) bloquearFamilia(familia, motivo);
      }

      for (const [toolId, tool] of Object.entries(built.tools)) {
        const m = built.meta[toolId];
        if (!m) continue;
        if (toolId === VERIFICAR_FERRAMENTA_TOOL_ID || tools[toolId]) {
          skipped.push({ grantId: grant.id, toolKey: grant.toolKey, item: toolId, reason: "ID_DUPLICADO" });
          continue;
        }
        // Invariante de segurança: nenhuma escrita sai sem guard de Aprovação Humana.
        if (m.operacao === "escrita" && !m.hitlGuarded) {
          skipped.push({ grantId: grant.id, toolKey: grant.toolKey, item: toolId, reason: "ESCRITA_SEM_GUARD" });
          continue;
        }
        tools[toolId] = tool;
        meta[toolId] = m;
        markAvailable([toolId, grant.toolKey, ...m.capabilities], toolId);
        if (familia) {
          if (!familias.has(familia)) familias.set(familia, new Set());
          familias.get(familia)!.add(toolId);
        }
      }
    }

    const checkCapability = (capacidade: string): CapabilityCheckResult => {
      const key = normalizeCapability(capacidade);
      const hit = available.get(key);
      if (hit && hit.size > 0) {
        return { disponivel: true, capacidade, ferramentas: [...hit].sort() };
      }
      // Casamento por família: `maxsync` ou `maxsync_pesagens` → concessão `maxsync_local`.
      // Nunca cruza famílias (`erp_*` não casa com `maxsync_*`) e nunca passa por cima de um
      // bloqueio explícito do próprio nome (ex.: tool de escrita não concedida).
      const [familia = "", ...resto] = key.split("_");
      const daFamilia = familias.get(familia);
      const bloqueioExato = (blocked.get(key)?.size ?? 0) > 0;
      if (daFamilia && daFamilia.size > 0 && !bloqueioExato) {
        const tokens = resto.filter((t) => t.length >= 3 && !TOKENS_GENERICOS.has(t));
        const relevancia = (id: string) => tokens.filter((t) => normalizeCapability(id).includes(t)).length;
        const ferramentas = [...daFamilia].sort((a, b) => relevancia(b) - relevancia(a) || a.localeCompare(b));
        return { disponivel: true, capacidade, ferramentas };
      }
      const motivos = new Set([...(blocked.get(key) ?? []), ...(familiasBloqueadas.get(familia) ?? [])]);
      const motivo = MOTIVO_PRIORIDADE.find((m) => motivos.has(m)) ?? "nao_concedida";
      const signal: MissingToolSignal = MissingToolSignalSchema.parse({
        code: "FERRAMENTA_NAO_CONCEDIDA",
        organizationId,
        requestedCapability: capacidade,
        mensagemUsuario: `${MOTIVO_MENSAGENS[motivo]} Não tenho acesso a essa informação por aqui; peça ao administrador da Organização para conceder a ferramenta, se necessário.`,
      });
      return {
        ...signal,
        disponivel: false,
        motivo,
        instrucaoAgente:
          "Se alguma ferramenta da sua lista (veja capacidadesDisponiveis) traz esse dado, use-a. " +
          "Só se nenhuma cobrir: NÃO invente, estime ou recupere de memória esses dados; informe ao " +
          "usuário, de forma explícita, que a ferramenta não está disponível e siga sem esses números.",
        capacidadesDisponiveis: [...available.keys()].filter((k) => k !== VERIFICAR_FERRAMENTA_TOOL_ID).sort(),
      };
    };

    tools[VERIFICAR_FERRAMENTA_TOOL_ID] = createTool({
      id: VERIFICAR_FERRAMENTA_TOOL_ID,
      description:
        "Verifica se uma capacidade/ferramenta externa (ex.: 'extrato_bancario', 'estoque', 'maxsync_pesagens') " +
        "está concedida a você nesta Organização. Use só quando NÃO houver na sua lista uma ferramenta que " +
        "traga o dado — se houver, chame-a direto. O que uma ferramenta devolveu vale mais que esta checagem. " +
        "Se o retorno for FERRAMENTA_NAO_CONCEDIDA e nenhuma ferramenta da lista cobrir o dado, informe o " +
        "usuário que não há acesso — nunca invente números.",
      inputSchema: z.object({
        capacidade: z.string().min(1).describe("Capacidade, toolKey ou id de ferramenta a verificar."),
      }),
      execute: async ({ capacidade }) => checkCapability(capacidade),
    }) as AnyTool;
    meta[VERIFICAR_FERRAMENTA_TOOL_ID] = {
      toolId: VERIFICAR_FERRAMENTA_TOOL_ID,
      grantId: "builtin",
      toolKey: VERIFICAR_FERRAMENTA_TOOL_ID,
      tipo: "deterministic",
      modo: "leitura",
      operacao: "leitura",
      acaoIrreversivel: null,
      capabilities: [],
      hitlGuarded: false,
    };

    const missing: MissingToolSignal[] = [];
    for (const cap of input.requiredCapabilities ?? []) {
      const res = checkCapability(cap);
      if (!res.disponivel) {
        missing.push({
          code: res.code,
          organizationId: res.organizationId,
          requestedCapability: res.requestedCapability,
          mensagemUsuario: res.mensagemUsuario,
        });
      }
    }

    return {
      organizationId,
      agentId,
      tools,
      meta,
      capabilities: [...available.keys()].sort(),
      skipped,
      missing,
      checkCapability,
    };
  }

  private async buildGrant(
    grant: ConcessaoFerramenta,
    secrets: Record<string, string>,
    hitl: HitlGuardOptions,
    deterministicTools: Record<string, AnyTool>,
  ): Promise<AdapterBuildResult> {
    switch (grant.tipo) {
      case "open_finance_pluggy":
        return createPluggyTools({
          grant,
          secrets,
          hitl,
          now: this.now,
          ...(this.fetchImpl ? { fetch: this.fetchImpl } : {}),
          ...(this.pluggyClientFactory ? { client: this.pluggyClientFactory({ grant, secrets }) } : {}),
        });
      case "rest_api":
        return createRestToolFromGrant({
          grant,
          secrets,
          hitl,
          now: this.now,
          ...(this.fetchImpl ? { fetch: this.fetchImpl } : {}),
          ...(this.aoRecusar ? { aoRecusar: this.aoRecusar } : {}),
        });
      case "ingestion_pipeline":
        return createIngestionTools({ grant });
      case "deterministic":
        return this.buildDeterministic(grant, deterministicTools);
      case "mcp_http":
      case "mcp_stdio":
        return this.buildMcp(grant, secrets, hitl);
      default:
        return {
          tools: {},
          meta: {},
          skipped: [{ grantId: grant.id, toolKey: grant.toolKey, reason: "TIPO_NAO_SUPORTADO" }],
        };
    }
  }

  private buildDeterministic(grant: ConcessaoFerramenta, deterministicTools: Record<string, AnyTool>): AdapterBuildResult {
    const result: AdapterBuildResult = { tools: {}, meta: {}, skipped: [] };
    const configured = (grant.config as { toolIds?: unknown }).toolIds;
    const ids = Array.isArray(configured) ? configured.map(String) : [grant.toolKey];
    const selected = ids.includes("*") ? Object.keys(deterministicTools) : ids;
    for (const id of selected) {
      const tool = deterministicTools[id];
      if (!tool) {
        result.skipped.push({
          grantId: grant.id,
          toolKey: grant.toolKey,
          item: id,
          reason: "FERRAMENTA_DETERMINISTICA_NAO_REGISTRADA",
        });
        continue;
      }
      result.tools[id] = tool;
      result.meta[id] = {
        toolId: id,
        grantId: grant.id,
        toolKey: grant.toolKey,
        tipo: grant.tipo,
        modo: grant.modo,
        operacao: "leitura",
        acaoIrreversivel: null,
        capabilities: grant.capabilities,
        hitlGuarded: false,
      };
    }
    return result;
  }

  private async buildMcp(
    grant: ConcessaoFerramenta,
    secrets: Record<string, string>,
    hitl: HitlGuardOptions,
  ): Promise<AdapterBuildResult> {
    const result: AdapterBuildResult = { tools: {}, meta: {}, skipped: [] };
    const skip = (reason: string, detalhe?: string, item?: string) =>
      result.skipped.push({
        grantId: grant.id,
        toolKey: grant.toolKey,
        reason,
        ...(item ? { item } : {}),
        ...(detalhe ? { detalhe } : {}),
      });

    const parsed = McpGrantConfigSchema.safeParse(grant.config ?? {});
    if (!parsed.success) {
      skip("CONFIG_INVALIDA", parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
      return result;
    }
    const config = parsed.data;
    const serverName = sanitizeToolId(grant.toolKey);

    let definition: MastraMCPServerDefinition;
    try {
      if (grant.tipo === "mcp_http") {
        if (!grant.endpointUrl) {
          skip("CONFIG_INVALIDA", "endpointUrl é obrigatório para mcp_http.");
          return result;
        }
        const auth = buildAuthMaterial(config.auth, config.headersFromSecrets, secrets);
        const url = new URL(grant.endpointUrl);
        if (url.protocol !== "https:" && url.hostname !== "localhost" && url.hostname !== "127.0.0.1") {
          skip("CONFIG_INVALIDA", "Servidores MCP remotos devem usar HTTPS.");
          return result;
        }
        for (const [k, v] of Object.entries(auth.query)) url.searchParams.set(k, v);
        definition = {
          url,
          ...(Object.keys(auth.headers).length > 0 ? { requestInit: { headers: auth.headers } } : {}),
          ...(config.timeoutMs ? { timeout: config.timeoutMs } : {}),
        };
      } else {
        if (!config.command) {
          skip("CONFIG_INVALIDA", "config.command é obrigatório para mcp_stdio.");
          return result;
        }
        const env: Record<string, string> = {};
        for (const [envName, secretKey] of Object.entries(config.envFromSecrets)) {
          const value = secrets[secretKey];
          if (!value) {
            skip("SEGREDO_AUSENTE", `Segredo "${secretKey}" ausente no cofre.`);
            return result;
          }
          env[envName] = value;
        }
        definition = {
          command: config.command,
          args: config.args,
          env,
          ...(config.cwd ? { cwd: config.cwd } : {}),
          ...(config.timeoutMs ? { timeout: config.timeoutMs } : {}),
        };
      }
    } catch (error) {
      skip("SEGREDO_AUSENTE", (error as Error).message);
      return result;
    }

    let listed: Record<string, AnyTool>;
    const pool = this.pool();
    const fingerprint = fingerprintDefinition(definition);
    const cachedFailure = pool.getRecentFailure(grant.organizationId, grant.toolKey, fingerprint);
    if (cachedFailure) {
      skip("FERRAMENTA_INDISPONIVEL", `Servidor MCP indisponível (backoff): ${cachedFailure}`);
      return result;
    }
    try {
      const client = await pool.acquire(grant.organizationId, grant.toolKey, definition, {
        serverName,
        ...(config.timeoutMs ? { timeoutMs: config.timeoutMs } : {}),
      });
      listed = await client.listTools();
    } catch (error) {
      const msg = (error as Error)?.message ?? String(error);
      await pool.evict(grant.organizationId, grant.toolKey);
      pool.markFailed(grant.organizationId, grant.toolKey, fingerprint, msg);
      skip("FERRAMENTA_INDISPONIVEL", `Servidor MCP indisponível: ${msg}`);
      return result;
    }

    const prefix = `${serverName}_`;
    for (const [key, tool] of Object.entries(listed)) {
      const rawName = key.startsWith(prefix) ? key.slice(prefix.length) : key;
      const toolId = sanitizeToolId(key);
      if (config.allowedTools && !config.allowedTools.includes(rawName)) {
        skip("FORA_DA_ALLOWLIST", undefined, toolId);
        continue;
      }
      const readOnly =
        !config.writeTools.includes(rawName) &&
        (config.readOnlyTools.includes(rawName) || tool.mcp?.annotations?.readOnlyHint === true);

      if (!readOnly && grant.modo === "leitura") {
        skip("OPERACAO_ESCRITA_EM_CONCESSAO_LEITURA", `Tool MCP ${rawName} não é somente leitura.`, toolId);
        continue;
      }
      const acao = config.acaoIrreversivel[rawName] ?? null;
      const finalTool = readOnly
        ? tool
        : withHitlGuard(
            tool,
            { toolId, toolKey: grant.toolKey, acaoIrreversivel: acao, descricaoAcao: `${grant.nome}: ${rawName}` },
            hitl,
          );
      result.tools[toolId] = comEscopoDoServidor(finalTool, {
        grant,
        escopo: config,
        recurso: rawName,
        nomesFixos: [...Object.keys(config.headersFromSecrets), ...Object.keys(config.envFromSecrets)],
        aoRecusar: (code) => this.aoRecusar?.({ organizationId: grant.organizationId, concessaoId: grant.id, toolId, code }),
      });
      result.meta[toolId] = {
        toolId,
        grantId: grant.id,
        toolKey: grant.toolKey,
        tipo: grant.tipo,
        modo: grant.modo,
        operacao: readOnly ? "leitura" : "escrita",
        acaoIrreversivel: readOnly ? null : acao,
        capabilities: grant.capabilities,
        hitlGuarded: !readOnly,
      };
    }
    return result;
  }
}
