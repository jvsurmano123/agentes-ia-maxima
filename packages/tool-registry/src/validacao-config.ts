import type { ConcessaoFerramenta } from "@maxima/shared-types";
import { IngestionGrantConfigSchema } from "./adapters/ingestion.js";
import { PluggyGrantConfigSchema } from "./adapters/pluggy.js";
import { RestGrantConfigSchema } from "./adapters/rest-generic.js";
import { LiberacaoDaConcessaoSchema } from "./hitl.js";
import { McpGrantConfigSchema } from "./registry.js";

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
