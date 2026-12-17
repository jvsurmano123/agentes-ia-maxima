import { z } from "zod";
import { NivelPermissaoSchema } from "./domain.js";

export const AgentTierSchema = z.union([
  z.literal(0), // Estrutural (Orquestrador, Auditor Cross-Model, Arquiteto)
  z.literal(1), // Diretor de Domínio (Comanda e delega)
  z.literal(2), // Subagente Especialista (Executa POPs/Skills)
]);
export type AgentTier = z.infer<typeof AgentTierSchema>;

export const AgentFrontSchema = z.enum(["estrutural", "interna", "cliente", "ponte_b2b"]);
export type AgentFront = z.infer<typeof AgentFrontSchema>;

export const AgentDefinitionSchema = z.object({
  id: z.string().min(2),
  nome: z.string().min(2),
  tier: AgentTierSchema,
  front: AgentFrontSchema,
  parentDirectorId: z.string().nullable(),
  subordinateIds: z.array(z.string()).default([]),
  descricao: z.string().min(5),
  minNivelPermissao: NivelPermissaoSchema.default(0),
  defaultModel: z.string().min(3),
  auditorModel: z.string().min(3).optional(),
  deterministicToolIds: z.array(z.string()).default([]),
  requiredExternalCapabilities: z.array(z.string()).default([]),
  skillIds: z.array(z.string()).default([]),
  requiresCrossModelAudit: z.boolean().default(false),
  hasIrreversibleActions: z.boolean().default(false),
  status: z.enum(["ativo", "sandbox", "inativo"]).default("ativo"),
});
export type AgentDefinition = z.infer<typeof AgentDefinitionSchema>;

/**
 * Hierarquia canônica em 3 níveis do Ecossistema Máxima IA.
 * - Nível 0: Orquestrador (Ponto Único), Auditor Cross-Model, Arquiteto de Agentes
 * - Nível 1: 7 Diretores de Domínio (Interno Máxima, Fazendas Clientes, Ponte B2B)
 * - Nível 2: 22 Subagentes Especialistas sob a asa dos Diretores (32 agentes canônicos)
 */
export const CANONICAL_AGENT_IDS = {
  // Nível 0 — Estrutural
  ORQUESTRADOR: "orquestrador",
  AUDITOR_CROSS_MODEL: "auditor-cross-model",
  ARQUITETO_AGENTES: "arquiteto-agentes",

  // Nível 1 — Diretores Internos (Organização Máxima)
  DIR_FINANCEIRO_CONTROLADORIA: "dir-financeiro-controladoria",
  DIR_OPERACOES_INDUSTRIA: "dir-operacoes-industria",
  DIR_COMERCIAL_CRESCIMENTO: "dir-comercial-crescimento",
  DIR_CONSULTORIA: "dir-consultoria",

  // Nível 1 — Diretores Externos (Organizações Clientes / Fazendas)
  DIR_NEGOCIOS_PECUARIA: "dir-negocios-pecuaria",
  DIR_ADM_FINANCEIRO_FAZENDA: "dir-adm-financeiro-fazenda",

  // Nível 1 — Diretor Ponte B2B (Fazenda <-> Fábrica Máxima)
  DIR_PONTE_COMERCIAL: "dir-ponte-comercial",

  // Nível 2 — Subagentes sob dir-financeiro-controladoria
  MAX_CAIXA_ORCAMENTO: "max-caixa-orcamento",
  MAX_FATURAMENTO_BOLETOS: "max-faturamento-boletos",
  MAX_CONTAS_CONCILIACAO: "max-contas-conciliacao",

  // Nível 2 — Subagentes sob dir-operacoes-industria
  MAX_COMPRAS_MATERIA_PRIMA: "max-compras-materia-prima",
  MAX_INDUSTRIA_PCP: "max-industria-pcp",
  MAX_CUSTOS_ESTOQUE_FABRICA: "max-custos-estoque-fabrica",

  // Nível 2 — Subagentes sob dir-comercial-crescimento
  MAX_SDR_EXPANSAO: "max-sdr-expansao",
  MAX_PROPOSTA_MARGEM: "max-proposta-margem",
  MAX_MARKETING_CONTEUDO: "max-marketing-conteudo",

  // Nível 2 — Subagentes sob dir-consultoria
  MAX_PRE_VISITA_ROTA: "max-pre-visita-rota",
  MAX_RELATORIO_VISITA: "max-relatorio-visita",
  MAX_PLANOS_ACAO_ONBOARDING: "max-planos-acao-onboarding",

  // Nível 2 — Subagentes sob dir-negocios-pecuaria
  FAZENDA_CONFINAMENTO: "fazenda-confinamento",
  FAZENDA_PASTAGEM_SOLO: "fazenda-pastagem-solo",
  FAZENDA_SAL_ROTAS: "fazenda-sal-rotas",
  FAZENDA_CAMPO_ROTINA: "fazenda-campo-rotina",
  FAZENDA_QUESTIONADOR: "fazenda-questionador",

  // Nível 2 — Subagentes sob dir-adm-financeiro-fazenda
  FAZENDA_CONTROLADORIA_MATRICIAL: "fazenda-controladoria-matricial",
  FAZENDA_COMPRAS_COTACOES: "fazenda-compras-cotacoes",
  FAZENDA_ESTOQUE_RECEBIMENTO: "fazenda-estoque-recebimento",

  // Nível 2 — Subagentes sob dir-ponte-comercial
  PONTE_REPOSICAO_PEDIDO: "ponte-reposicao-pedido",
  PONTE_RASTREIO_NF: "ponte-rastreio-nf",
} as const;

export type CanonicalAgentId =
  (typeof CANONICAL_AGENT_IDS)[keyof typeof CANONICAL_AGENT_IDS];

export const DIRECTOR_TO_SUBORDINATES: Record<string, readonly string[]> = {
  [CANONICAL_AGENT_IDS.DIR_FINANCEIRO_CONTROLADORIA]: [
    CANONICAL_AGENT_IDS.MAX_CAIXA_ORCAMENTO,
    CANONICAL_AGENT_IDS.MAX_FATURAMENTO_BOLETOS,
    CANONICAL_AGENT_IDS.MAX_CONTAS_CONCILIACAO,
  ],
  [CANONICAL_AGENT_IDS.DIR_OPERACOES_INDUSTRIA]: [
    CANONICAL_AGENT_IDS.MAX_COMPRAS_MATERIA_PRIMA,
    CANONICAL_AGENT_IDS.MAX_INDUSTRIA_PCP,
    CANONICAL_AGENT_IDS.MAX_CUSTOS_ESTOQUE_FABRICA,
  ],
  [CANONICAL_AGENT_IDS.DIR_COMERCIAL_CRESCIMENTO]: [
    CANONICAL_AGENT_IDS.MAX_SDR_EXPANSAO,
    CANONICAL_AGENT_IDS.MAX_PROPOSTA_MARGEM,
    CANONICAL_AGENT_IDS.MAX_MARKETING_CONTEUDO,
  ],
  [CANONICAL_AGENT_IDS.DIR_CONSULTORIA]: [
    CANONICAL_AGENT_IDS.MAX_PRE_VISITA_ROTA,
    CANONICAL_AGENT_IDS.MAX_RELATORIO_VISITA,
    CANONICAL_AGENT_IDS.MAX_PLANOS_ACAO_ONBOARDING,
  ],
  [CANONICAL_AGENT_IDS.DIR_NEGOCIOS_PECUARIA]: [
    CANONICAL_AGENT_IDS.FAZENDA_CONFINAMENTO,
    CANONICAL_AGENT_IDS.FAZENDA_PASTAGEM_SOLO,
    CANONICAL_AGENT_IDS.FAZENDA_SAL_ROTAS,
    CANONICAL_AGENT_IDS.FAZENDA_CAMPO_ROTINA,
    CANONICAL_AGENT_IDS.FAZENDA_QUESTIONADOR,
  ],
  [CANONICAL_AGENT_IDS.DIR_ADM_FINANCEIRO_FAZENDA]: [
    CANONICAL_AGENT_IDS.FAZENDA_CONTROLADORIA_MATRICIAL,
    CANONICAL_AGENT_IDS.FAZENDA_COMPRAS_COTACOES,
    CANONICAL_AGENT_IDS.FAZENDA_ESTOQUE_RECEBIMENTO,
  ],
  [CANONICAL_AGENT_IDS.DIR_PONTE_COMERCIAL]: [
    CANONICAL_AGENT_IDS.PONTE_REPOSICAO_PEDIDO,
    CANONICAL_AGENT_IDS.PONTE_RASTREIO_NF,
  ],
};
