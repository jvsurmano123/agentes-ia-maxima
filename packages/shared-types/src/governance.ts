import { z } from "zod";
import { NivelPermissaoSchema } from "./domain.js";

export const AcaoIrreversivelTipoSchema = z.enum([
  "pagamento_bancario",
  "emissao_boleto",
  "prorrogacao_boleto",
  "fechamento_compra",
  "emissao_fiscal",
  "envio_proposta_abaixo_margem",
  "confirmacao_pedido_b2b",
  "publicacao_marketing",
  "ativacao_agente_sandbox",
]);
export type AcaoIrreversivelTipo = z.infer<typeof AcaoIrreversivelTipoSchema>;

export const TelaVermelhaStatusSchema = z.enum([
  "aberta",
  "aprovada",
  "rejeitada",
  "expirada",
  /** Pedido de Liberação que caiu porque o conteúdo, o responsável ou a regra mudou. */
  "substituida",
]);
export type TelaVermelhaStatus = z.infer<typeof TelaVermelhaStatusSchema>;

export const TelaVermelhaSchema = z.object({
  id: z.string().uuid(),
  organizationId: z.string().uuid(),
  workflowRunId: z.string().min(1),
  agentId: z.string().min(1),
  sopId: z.string().nullable(),
  motivo: z.enum([
    "divergencia_cross_model",
    "violacao_regra_deterministica",
    "acao_irreversivel_hitl",
    "violacao_margem_minima",
    "dupla_aprovacao_b2b",
    "aprovacao_agente_sandbox",
  ]),
  acaoIrreversivel: AcaoIrreversivelTipoSchema.nullable(),
  resumo: z.string().min(5),
  payloadExecutor: z.unknown(),
  parecerAuditor: z.string().nullable(),
  status: TelaVermelhaStatusSchema,
  requiredApprovers: z.number().int().min(1).default(1),
  minNivelAprovador: NivelPermissaoSchema.default(4),
  aprovacoes: z
    .array(
      z.object({
        userId: z.string().uuid(),
        organizationId: z.string().uuid(),
        decisao: z.enum(["aprovada", "rejeitada"]),
        justificativa: z.string().optional(),
        decididoEm: z.string().datetime(),
      }),
    )
    .default([]),
  criadoEm: z.string().datetime(),
});
export type TelaVermelha = z.infer<typeof TelaVermelhaSchema>;

export const SkillPopFrontmatterSchema = z.object({
  name: z.string().min(2),
  description: z.string().min(10),
  agentId: z.string().min(2),
  directorId: z.string().min(2),
  front: z.enum(["estrutural", "interna", "cliente", "ponte_b2b"]),
  minNivelPermissao: NivelPermissaoSchema.default(0),
  triggers: z.array(z.string()).default([]),
  requiredDeterministicTools: z.array(z.string()).default([]),
  requiredExternalCapabilities: z.array(z.string()).default([]),
  requiresCrossModelAudit: z.boolean().default(false),
  requiresHitl: z.boolean().default(false),
  irreversibleAction: AcaoIrreversivelTipoSchema.nullable().default(null),
  version: z.string().default("1.0.0"),
});
export type SkillPopFrontmatter = z.infer<typeof SkillPopFrontmatterSchema>;

export const SkillPopDocumentSchema = z.object({
  frontmatter: SkillPopFrontmatterSchema,
  instructions: z.string().min(20),
  references: z.record(z.string(), z.string()).default({}),
  source: z.enum(["canonical_git", "organization_override", "architect_sandbox"]),
});
export type SkillPopDocument = z.infer<typeof SkillPopDocumentSchema>;
