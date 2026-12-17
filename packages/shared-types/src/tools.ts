import { z } from "zod";
import { NivelPermissaoSchema } from "./domain.js";

export const ConcessaoTipoSchema = z.enum([
  "mcp_http",
  "mcp_stdio",
  "open_finance_pluggy",
  "rest_api",
  "ingestion_pipeline",
  "deterministic",
]);
export type ConcessaoTipo = z.infer<typeof ConcessaoTipoSchema>;

export const ConcessaoModoSchema = z.enum(["leitura", "escrita_hitl"]);
export type ConcessaoModo = z.infer<typeof ConcessaoModoSchema>;

export const ConcessaoFerramentaSchema = z.object({
  id: z.string().uuid(),
  organizationId: z.string().uuid(),
  agentId: z.string().nullable(), // null = disponível para todos os agentes permitidos da Organização
  toolKey: z.string().min(2),
  nome: z.string().min(2),
  tipo: ConcessaoTipoSchema,
  modo: ConcessaoModoSchema,
  minNivelPermissao: NivelPermissaoSchema.default(0),
  endpointUrl: z.string().url().optional(),
  capabilities: z.array(z.string()).default([]),
  config: z.record(z.string(), z.unknown()).default({}),
  ativa: z.boolean().default(true),
});
export type ConcessaoFerramenta = z.infer<typeof ConcessaoFerramentaSchema>;

export const MissingToolSignalSchema = z.object({
  code: z.literal("FERRAMENTA_NAO_CONCEDIDA"),
  organizationId: z.string().uuid(),
  requestedCapability: z.string(),
  mensagemUsuario: z.string(),
});
export type MissingToolSignal = z.infer<typeof MissingToolSignalSchema>;
