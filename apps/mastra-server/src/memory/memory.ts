/**
 * Memória de Contexto e Decisões em 2 escopos (ADR-0008):
 *
 * 1. `Pessoa` (`resource = orgId:userId`): perfil, preferências de formato, horários,
 *    contexto recente do 1:1.
 * 2. `Contexto/Decisões` (`resource = orgId:contextId`): decisões, combinados de
 *    visitas/grupos, planos de ação e aprendizados operacionais.
 *
 * Regra anti-cristalização: a memória NUNCA guarda saldos, custos, estoques ou
 * qualquer número REALIZADO como verdade permanente — números atuais exigem nova
 * consulta à Ferramenta Externa. Metas, tolerâncias e organograma (configuração da
 * metodologia) vivem na Ficha da Organização (ADR-0011), não na memória. Com `DATABASE_URL`, usa `@mastra/pg`; sem ela, cai
 * de forma limpa para armazenamento em memória (testes/local).
 */
import type { MastraCompositeStore } from "@mastra/core/storage";
import { InMemoryStore } from "@mastra/core/storage";
import { Memory } from "@mastra/memory";
import { PostgresStore } from "@mastra/pg";
import type { RequestContextData } from "@maxima/shared-types";
import { effectiveOrganizationId } from "../context.js";

export const ANTI_CRYSTALLIZATION_INSTRUCTIONS = [
  "# Memória — o que guardar e onde (anti-cristalização)",
  "- Memória de conversa: preferências da pessoa, decisões, combinados, pendências, donos e prazos.",
  "- Meta, tolerância, organograma, estilo de comunicação e fontes de dados vão para a Ficha da Organização (registrar_na_ficha, após confirmação) — não para a memória.",
  "- Plano de ação vai para registrar_plano_acao (quem, o quê, quando, prioridade) — é dali que a IA cobra.",
  "- NUNCA guarde saldos, custos, preços, estoques, pesos, consumos ou qualquer número REALIZADO como fato permanente: anote só QUE foi consultado (fonte e data). O realizado atual exige nova consulta à ferramenta.",
].join("\n");

const PESSOA_TEMPLATE = `# Pessoa
- Nome/apelido preferido:
- Papel(is) e responsabilidades:
- Formato preferido (áudio curto, texto objetivo, farol):
- Horários e cadência preferidos:
- Pendências pessoais combinadas (dono + prazo):

> ${ANTI_CRYSTALLIZATION_INSTRUCTIONS.replace(/\n/g, "\n> ")}
`;

const CONTEXTO_TEMPLATE = `# Contexto e Decisões
- Decisões tomadas (data + quem decidiu):
- Combinados de visita/grupo:
- Planos de ação citados (id do plano — o plano em si vive em registrar_plano_acao):
- Aprendizados operacionais:

> ${ANTI_CRYSTALLIZATION_INSTRUCTIONS.replace(/\n/g, "\n> ")}
`;

export type MemoryEscopo = "pessoa" | "contexto";

export interface MemoryScope {
  escopo: MemoryEscopo;
  /** `orgId:userId` (Pessoa) ou `orgId:contextId` (Contexto/Decisões). */
  resource: string;
  thread: string;
}

/**
 * Escopo de memória da requisição — sempre particionado pela Organização efetiva,
 * evitando vazamento de contexto entre Organizações da Carteira.
 *
 * `sessionThreadId` só existe no Playground, que o compõe com o operador: a conversa de teste tem memória
 * própria por operador, Organização dos dados e conversa, também no `resource`.
 */
export function resolveMemoryScope(
  ctx: Pick<RequestContextData, "organizationId" | "targetOrganizationId" | "userId" | "channelType" | "groupId" | "activeAgentId">,
  sessionThreadId?: string,
): MemoryScope {
  const effOrg = effectiveOrganizationId(ctx);
  const suffix = sessionThreadId ? `:s:${effOrg}:${sessionThreadId}` : "";
  if (ctx.channelType === "whatsapp_group" && ctx.groupId) {
    return { escopo: "contexto", resource: `${effOrg}:${ctx.groupId}${suffix}`, thread: `contexto:${effOrg}:${ctx.groupId}${suffix}` };
  }
  if (ctx.channelType === "cron") {
    const contextId = `cron-${ctx.activeAgentId ?? "rotina"}`;
    return { escopo: "contexto", resource: `${effOrg}:${contextId}${suffix}`, thread: `contexto:${effOrg}:${contextId}${suffix}` };
  }
  return {
    escopo: "pessoa",
    resource: `${ctx.organizationId}:${ctx.userId}${suffix}`,
    thread: `pessoa:${ctx.organizationId}:${ctx.userId}${suffix}`,
  };
}

export interface MaximaMemoryOptions {
  databaseUrl?: string;
  /** Schema Postgres das tabelas do Mastra (padrão `mastra`; nunca `public`). */
  schemaName?: string;
  /** Storage já existente (ex.: o mesmo do Mastra). Tem precedência sobre `databaseUrl`. */
  storage?: MastraCompositeStore;
  /** Habilita Observational Memory (Observer/Reflector) — exige modelo configurado. */
  observationalMemory?: boolean;
  /** Habilita workingMemory (ferramenta extra de LLM por turno; desabilitada por padrão para evitar latência e vazamento entre sessões). */
  workingMemory?: boolean;
  lastMessages?: number;
}

export interface MaximaMemory {
  storage: MastraCompositeStore;
  kind: "postgres" | "in-memory";
  pessoa: Memory;
  contexto: Memory;
  forScope(escopo: MemoryEscopo): Memory;
}

/** Schema padrão das tabelas do Mastra — fora do `public` exposto pelo PostgREST do Supabase. */
export const DEFAULT_MASTRA_STORAGE_SCHEMA = "mastra";

export interface PgConnectionOptions {
  /** Connection string SEM os parâmetros de SSL (`sslmode`, `uselibpqcompat`, `ssl`). */
  connectionString: string;
  /** SSL explícito (vence qualquer parâmetro da URL); `undefined` = sem SSL. */
  ssl?: boolean | { rejectUnauthorized: boolean };
}

/**
 * Normaliza uma `DATABASE_URL` (ex.: Supavisor `?uselibpqcompat=true&sslmode=require`) para
 * o `pg`: remove os parâmetros de SSL da URL e devolve um `ssl` explícito com semântica libpq
 * (`require`/`prefer`/`no-verify` = TLS sem verificação de cadeia; `verify-*` = verificação total;
 * `disable` = sem TLS). Evita `SELF_SIGNED_CERT_IN_CHAIN` com o pooler do Supabase.
 */
export function buildPgConnectionOptions(databaseUrl: string): PgConnectionOptions {
  let url: URL;
  try {
    url = new URL(databaseUrl);
  } catch {
    return { connectionString: databaseUrl };
  }
  const sslmode = url.searchParams.get("sslmode")?.toLowerCase() ?? null;
  const sslParam = url.searchParams.get("ssl")?.toLowerCase() ?? null;
  for (const key of ["sslmode", "uselibpqcompat", "ssl", "sslrootcert", "sslcert", "sslkey"]) url.searchParams.delete(key);
  const connectionString = url.toString();
  if (sslmode === "disable" || sslParam === "false" || sslParam === "0") return { connectionString, ssl: false };
  if (sslmode === "verify-full" || sslmode === "verify-ca") return { connectionString, ssl: { rejectUnauthorized: true } };
  if (sslmode || sslParam === "true" || sslParam === "1") return { connectionString, ssl: { rejectUnauthorized: false } };
  return { connectionString };
}

export function createMemoryStorage(
  databaseUrl?: string,
  options: { schemaName?: string } = {},
): { storage: MastraCompositeStore; kind: "postgres" | "in-memory" } {
  if (databaseUrl) {
    const conn = buildPgConnectionOptions(databaseUrl);
    return {
      storage: new PostgresStore({
        id: "maxima-mastra-storage",
        connectionString: conn.connectionString,
        ...(conn.ssl !== undefined ? { ssl: conn.ssl } : {}),
        schemaName: options.schemaName ?? DEFAULT_MASTRA_STORAGE_SCHEMA,
        max: 3,
        idleTimeoutMillis: 3_000,
      }),
      kind: "postgres",
    };
  }
  return { storage: new InMemoryStore(), kind: "in-memory" };
}

function buildMemory(storage: MastraCompositeStore, template: string, options: MaximaMemoryOptions): Memory {
  return new Memory({
    storage,
    options: {
      lastMessages: options.lastMessages ?? 20,
      semanticRecall: false,
      generateTitle: false,
      ...(options.workingMemory ? { workingMemory: { enabled: true, scope: "thread", template } } : {}),
      ...(options.observationalMemory
        ? {
            observationalMemory: {
              observation: { instruction: ANTI_CRYSTALLIZATION_INSTRUCTIONS },
              reflection: { instruction: ANTI_CRYSTALLIZATION_INSTRUCTIONS },
            },
          }
        : {}),
    },
  });
}

/** Uma por execução; some junto com ela. */
const descartaveis = new WeakMap<object, Memory>();

/**
 * Memória de uma prévia ou simulação: vazia, só no processo e com storage próprio (sem ele, o Mastra
 * ligaria o storage de verdade). Um Diretor delega com memória, e o texto da delegação ficaria gravado.
 */
export function memoriaDescartavel(execucao: object): Memory {
  let memoria = descartaveis.get(execucao);
  if (!memoria) descartaveis.set(execucao, (memoria = buildMemory(new InMemoryStore(), CONTEXTO_TEMPLATE, {})));
  return memoria;
}

export function createMaximaMemory(options: MaximaMemoryOptions = {}): MaximaMemory {
  const resolved = options.storage
    ? { storage: options.storage, kind: (options.databaseUrl ? "postgres" : "in-memory") as "postgres" | "in-memory" }
    : createMemoryStorage(options.databaseUrl, options.schemaName ? { schemaName: options.schemaName } : {});
  const pessoa = buildMemory(resolved.storage, PESSOA_TEMPLATE, options);
  const contexto = buildMemory(resolved.storage, CONTEXTO_TEMPLATE, options);
  return {
    storage: resolved.storage,
    kind: resolved.kind,
    pessoa,
    contexto,
    forScope: (escopo) => (escopo === "pessoa" ? pessoa : contexto),
  };
}

/**
 * Funções criadas pelo `@mastra/pg` no init (via `CREATE OR REPLACE`, a cada boot) cujo corpo
 * usa apenas `pg_catalog` (ex.: `NOW()`) — podem ter `search_path` fixo e vazio com segurança.
 * Atende ao lint `function_search_path_mutable` do Supabase Security Advisor.
 */
export const MASTRA_HARDENED_FUNCTIONS = ["trigger_set_timestamps()"] as const;

interface PoolLike {
  query(sql: string, params?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }>;
}

/**
 * Fixa `search_path = ''` nas funções do schema do Mastra após `storage.init()`.
 * Best-effort: storage sem pool (in-memory) ou função inexistente => no-op.
 */
export async function hardenMastraStorageFunctions(storage: unknown, schemaName: string): Promise<string[]> {
  const pool = (storage as { pool?: unknown } | null | undefined)?.pool as PoolLike | undefined;
  if (!pool || typeof pool.query !== "function") return [];
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(schemaName)) return [];
  const ajustadas: string[] = [];
  for (const fn of MASTRA_HARDENED_FUNCTIONS) {
    const signature = `${schemaName}.${fn}`;
    const { rows } = await pool.query("SELECT to_regprocedure($1) IS NOT NULL AS existe", [signature]);
    if (rows[0]?.existe !== true) continue;
    await pool.query(`ALTER FUNCTION "${schemaName}".${fn} SET search_path = ''`);
    ajustadas.push(signature);
  }
  return ajustadas;
}
