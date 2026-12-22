import type { ConcessaoFerramenta } from "@maxima/shared-types";
import { IngestionGrantConfigSchema } from "./adapters/ingestion.js";
import { PluggyGrantConfigSchema } from "./adapters/pluggy.js";
import { isWriteOperation, RestGrantConfigSchema } from "./adapters/rest-generic.js";
import { LiberacaoDaConcessaoSchema, leituraDaEscrita } from "./hitl.js";
import { McpGrantConfigSchema } from "./registry.js";
import { sanitizeToolId } from "./types.js";

const SCHEMAS = {
  rest_api: RestGrantConfigSchema,
  mcp_http: McpGrantConfigSchema,
  mcp_stdio: McpGrantConfigSchema,
  open_finance_pluggy: PluggyGrantConfigSchema,
  ingestion_pipeline: IngestionGrantConfigSchema,
  deterministic: null,
} as const;

/**
 * Por que este `config` não pode ser gravado; `null` = válido. São os mesmos schemas da carga: o que passa aqui não
 * cai depois por `CONFIG_INVALIDA`. Endereço, comando e segredo ausentes ficam para o teste de conexão.
 */
export function motivoDoConfigInvalido({ tipo, config }: Pick<ConcessaoFerramenta, "tipo"> & { config?: Record<string, unknown> | null }): string | null {
  const lidos = [
    { caminho: ["config"], lido: SCHEMAS[tipo]?.safeParse(config ?? {}) },
    { caminho: ["config", "liberacao"], lido: LiberacaoDaConcessaoSchema.safeParse(config?.liberacao ?? {}) },
  ];
  const problemas = lidos.flatMap(({ caminho, lido }) => (lido?.success === false ? lido.error.issues.map((i) => `${[...caminho, ...i.path].join(".")}: ${i.message}`) : []));
  return problemas.length > 0 ? problemas.join("; ").slice(0, 1000) : null;
}

/** Escritas que a concessão declara. No MCP a lista vem do servidor: só as citadas no `config`. */
function escritasDeclaradas({ tipo, toolKey, config }: ConcessaoFerramenta): string[] {
  if (tipo === "rest_api") {
    const lido = RestGrantConfigSchema.safeParse(config);
    if (!lido.success) return [];
    const { operations, method = "GET" } = lido.data;
    if (!operations) return method === "GET" ? [] : [toolKey];
    return operations.filter(isWriteOperation).map((op) => `${toolKey}_${op.id}`);
  }
  const lido = McpGrantConfigSchema.safeParse(config);
  if (!lido.success) return [];
  const citadas = [...lido.data.writeTools, ...Object.keys(lido.data.acaoIrreversivel), ...Object.keys((config.liberacao as object | undefined) ?? {})];
  return [...new Set(citadas.map((nome) => (nome.startsWith(`${toolKey}_`) ? nome : `${toolKey}_${nome}`)))];
}

/** Campos de `config.liberacao` que faltam em cada escrita: sem eles, quem decide não vê o valor ou quem recebe. */
export function camposDaLiberacaoQueFaltam(grant: ConcessaoFerramenta): string[] {
  if (!grant.ativa || grant.modo !== "escrita_hitl" || !["rest_api", "mcp_http", "mcp_stdio"].includes(grant.tipo)) return [];
  const escritas = escritasDeclaradas(grant);
  if (escritas.length === 0 && grant.tipo !== "rest_api") return ["config.liberacao sem nenhuma ferramenta"];
  return escritas.flatMap((nome) => {
    const leitura = leituraDaEscrita([grant], grant.toolKey, sanitizeToolId(nome));
    const faltam = (["campoValor", "campoReferencia", "campoDestino"] as const).filter((campo) => leitura[campo] === null);
    return faltam.length > 0 ? [`${sanitizeToolId(nome)} sem ${faltam.join(", ")}`] : [];
  });
}
