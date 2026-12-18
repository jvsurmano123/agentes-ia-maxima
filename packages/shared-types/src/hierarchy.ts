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
 * Hierarquia canônica em 3 níveis do Ecossistema Máxima IA, espelhando o
 * organograma real (ADR-0011):
 * - Nível 0: Orquestrador ("Max", Ponto Único), Auditor Cross-Model, Arquiteto de Agentes
 * - Nível 1: 12 áreas do organograma — 8 da Máxima (Diretorias de Operações e de
 *   Expansão), 3 da Fazenda cliente e 1 Ponte B2B
 * - Nível 2: 44 Especialistas, um por família de problema, cada um com seu POP
 */
export const CANONICAL_AGENT_IDS = {
  // Nível 0 — Estrutural
  ORQUESTRADOR: "orquestrador",
  AUDITOR_CROSS_MODEL: "auditor-cross-model",
  ARQUITETO_AGENTES: "arquiteto-agentes",

  // Nível 1 — Máxima / Diretoria de Operações
  DIR_FINANCEIRO_CONTROLADORIA: "dir-financeiro-controladoria",
  DIR_OPERACOES_INDUSTRIA: "dir-operacoes-industria",
  DIR_PESSOAS_RH: "dir-pessoas-rh",
  DIR_PRODUTO_NUTRICAO: "dir-produto-nutricao",

  // Nível 1 — Máxima / Diretoria de Expansão
  DIR_COMERCIAL_CRESCIMENTO: "dir-comercial-crescimento",
  DIR_CONSULTORIA: "dir-consultoria",
  DIR_MARKETING: "dir-marketing",
  DIR_EXPERIENCIA_CLIENTE: "dir-experiencia-cliente",

  // Nível 1 — Fazenda (Organizações clientes; cada uma com o próprio organograma)
  DIR_RESULTADO_FAZENDA: "dir-resultado-fazenda",
  DIR_NEGOCIOS_PECUARIA: "dir-negocios-pecuaria",
  DIR_ADM_FINANCEIRO_FAZENDA: "dir-adm-financeiro-fazenda",

  // Nível 1 — Ponte B2B (Fazenda <-> Fábrica Máxima)
  DIR_PONTE_COMERCIAL: "dir-ponte-comercial",

  // Nível 2 — Financeiro & Administrativo (Máxima)
  MAX_CAIXA_ORCAMENTO: "max-caixa-orcamento",
  MAX_CONTAS_CONCILIACAO: "max-contas-conciliacao",
  MAX_FATURAMENTO_BOLETOS: "max-faturamento-boletos",
  MAX_FISCAL_TRIBUTARIO: "max-fiscal-tributario",
  MAX_CONTROLADORIA_GERENCIAL: "max-controladoria-gerencial",
  MAX_ADMINISTRATIVO_CONTRATOS: "max-administrativo-contratos",

  // Nível 2 — Indústria (Máxima)
  MAX_INDUSTRIA_PCP: "max-industria-pcp",
  MAX_COMPRAS_MATERIA_PRIMA: "max-compras-materia-prima",
  MAX_CUSTOS_ESTOQUE_FABRICA: "max-custos-estoque-fabrica",
  MAX_EXPEDICAO_LOGISTICA: "max-expedicao-logistica",

  // Nível 2 — RH (Máxima)
  MAX_RH_DEPARTAMENTO_PESSOAL: "max-rh-departamento-pessoal",
  MAX_RH_DESENVOLVIMENTO: "max-rh-desenvolvimento",

  // Nível 2 — Desenvolvimento de Produto / Nutrição (Máxima)
  MAX_NUTRICAO_FORMULACAO: "max-nutricao-formulacao",
  MAX_SUPORTE_TECNICO_PRODUTO: "max-suporte-tecnico-produto",

  // Nível 2 — Comercial (Máxima)
  MAX_SDR_EXPANSAO: "max-sdr-expansao",
  MAX_PROPOSTA_MARGEM: "max-proposta-margem",
  MAX_CARTEIRA_RECOMPRA: "max-carteira-recompra",

  // Nível 2 — Consultoria / CLC (Máxima)
  MAX_PDCA_CARTEIRA: "max-pdca-carteira",
  MAX_ORCAMENTO_FAZENDA: "max-orcamento-fazenda",
  MAX_DIAGNOSTICO_ONBOARDING: "max-diagnostico-onboarding",
  MAX_PRE_VISITA_ROTA: "max-pre-visita-rota",
  MAX_RELATORIO_VISITA: "max-relatorio-visita",
  MAX_COMUNICACAO_RESULTADO: "max-comunicacao-resultado",

  // Nível 2 — Marketing (Máxima)
  MAX_MARKETING_CONTEUDO: "max-marketing-conteudo",
  MAX_INTELIGENCIA_MERCADO: "max-inteligencia-mercado",

  // Nível 2 — Inovação e Experiência do Cliente (Máxima)
  MAX_SUCESSO_CLIENTE: "max-sucesso-cliente",
  MAX_INTEGRACOES_DADOS: "max-integracoes-dados",

  // Nível 2 — Gestão & Resultado da Fazenda
  FAZENDA_PDCA_RESULTADO: "fazenda-pdca-resultado",
  FAZENDA_COMPRA_VENDA_GADO: "fazenda-compra-venda-gado",
  FAZENDA_QUESTIONADOR: "fazenda-questionador",
  FAZENDA_COMUNICACAO_EQUIPE: "fazenda-comunicacao-equipe",
  FAZENDA_PESSOAS_ORGANOGRAMA: "fazenda-pessoas-organograma",

  // Nível 2 — Pecuária da Fazenda
  FAZENDA_RECRIA_SUPLEMENTACAO: "fazenda-recria-suplementacao",
  FAZENDA_CONFINAMENTO: "fazenda-confinamento",
  FAZENDA_PASTAGEM_SOLO: "fazenda-pastagem-solo",
  FAZENDA_SANIDADE_REBANHO: "fazenda-sanidade-rebanho",
  FAZENDA_REBANHO_EVOLUCAO: "fazenda-rebanho-evolucao",
  FAZENDA_CAMPO_ROTINA: "fazenda-campo-rotina",

  // Nível 2 — Administrativo & Financeiro da Fazenda
  FAZENDA_CONTROLADORIA_MATRICIAL: "fazenda-controladoria-matricial",
  FAZENDA_COMPRAS_COTACOES: "fazenda-compras-cotacoes",
  FAZENDA_ESTOQUE_RECEBIMENTO: "fazenda-estoque-recebimento",
  FAZENDA_MAQUINAS_BENFEITORIAS: "fazenda-maquinas-benfeitorias",

  // Nível 2 — Ponte B2B
  PONTE_REPOSICAO_PEDIDO: "ponte-reposicao-pedido",
  PONTE_RASTREIO_NF: "ponte-rastreio-nf",
} as const;

export type CanonicalAgentId =
  (typeof CANONICAL_AGENT_IDS)[keyof typeof CANONICAL_AGENT_IDS];

const A = CANONICAL_AGENT_IDS;

export const DIRECTOR_TO_SUBORDINATES: Record<string, readonly string[]> = {
  [A.DIR_FINANCEIRO_CONTROLADORIA]: [
    A.MAX_CAIXA_ORCAMENTO,
    A.MAX_CONTAS_CONCILIACAO,
    A.MAX_FATURAMENTO_BOLETOS,
    A.MAX_FISCAL_TRIBUTARIO,
    A.MAX_CONTROLADORIA_GERENCIAL,
    A.MAX_ADMINISTRATIVO_CONTRATOS,
  ],
  [A.DIR_OPERACOES_INDUSTRIA]: [
    A.MAX_INDUSTRIA_PCP,
    A.MAX_COMPRAS_MATERIA_PRIMA,
    A.MAX_CUSTOS_ESTOQUE_FABRICA,
    A.MAX_EXPEDICAO_LOGISTICA,
  ],
  [A.DIR_PESSOAS_RH]: [A.MAX_RH_DEPARTAMENTO_PESSOAL, A.MAX_RH_DESENVOLVIMENTO],
  [A.DIR_PRODUTO_NUTRICAO]: [A.MAX_NUTRICAO_FORMULACAO, A.MAX_SUPORTE_TECNICO_PRODUTO],
  [A.DIR_COMERCIAL_CRESCIMENTO]: [A.MAX_SDR_EXPANSAO, A.MAX_PROPOSTA_MARGEM, A.MAX_CARTEIRA_RECOMPRA],
  [A.DIR_CONSULTORIA]: [
    A.MAX_PDCA_CARTEIRA,
    A.MAX_ORCAMENTO_FAZENDA,
    A.MAX_DIAGNOSTICO_ONBOARDING,
    A.MAX_PRE_VISITA_ROTA,
    A.MAX_RELATORIO_VISITA,
    A.MAX_COMUNICACAO_RESULTADO,
  ],
  [A.DIR_MARKETING]: [A.MAX_MARKETING_CONTEUDO, A.MAX_INTELIGENCIA_MERCADO],
  [A.DIR_EXPERIENCIA_CLIENTE]: [A.MAX_SUCESSO_CLIENTE, A.MAX_INTEGRACOES_DADOS],
  [A.DIR_RESULTADO_FAZENDA]: [
    A.FAZENDA_PDCA_RESULTADO,
    A.FAZENDA_COMPRA_VENDA_GADO,
    A.FAZENDA_QUESTIONADOR,
    A.FAZENDA_COMUNICACAO_EQUIPE,
    A.FAZENDA_PESSOAS_ORGANOGRAMA,
  ],
  [A.DIR_NEGOCIOS_PECUARIA]: [
    A.FAZENDA_RECRIA_SUPLEMENTACAO,
    A.FAZENDA_CONFINAMENTO,
    A.FAZENDA_PASTAGEM_SOLO,
    A.FAZENDA_SANIDADE_REBANHO,
    A.FAZENDA_REBANHO_EVOLUCAO,
    A.FAZENDA_CAMPO_ROTINA,
  ],
  [A.DIR_ADM_FINANCEIRO_FAZENDA]: [
    A.FAZENDA_CONTROLADORIA_MATRICIAL,
    A.FAZENDA_COMPRAS_COTACOES,
    A.FAZENDA_ESTOQUE_RECEBIMENTO,
    A.FAZENDA_MAQUINAS_BENFEITORIAS,
  ],
  [A.DIR_PONTE_COMERCIAL]: [A.PONTE_REPOSICAO_PEDIDO, A.PONTE_RASTREIO_NF],
};
