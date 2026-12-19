import { z } from "zod";

export const OrganizacaoTipoSchema = z.enum(["interna", "cliente"]);
export type OrganizacaoTipo = z.infer<typeof OrganizacaoTipoSchema>;

export const NivelPermissaoSchema = z.union([
  z.literal(0), // 0-Leitura
  z.literal(1), // 1-Coleta
  z.literal(2), // 2-Gestão/Técnico
  z.literal(3), // 3-Controladoria/Pré-Lançamento
  z.literal(4), // 4-Master/Aprovação
]);
export type NivelPermissao = z.infer<typeof NivelPermissaoSchema>;

export const NIVEL_PERMISSAO_LABELS: Record<NivelPermissao, string> = {
  0: "0-Leitura",
  1: "1-Coleta",
  2: "2-Gestão/Técnico",
  3: "3-Controladoria/Pré-Lançamento",
  4: "4-Master/Aprovação",
};

export const OrganizacaoSchema = z.object({
  id: z.string().uuid(),
  slug: z.string().min(2),
  nome: z.string().min(2),
  tipo: OrganizacaoTipoSchema,
  ativa: z.boolean().default(true),
  parametrosMetodologia: z.record(z.string(), z.unknown()).default({}),
  criadoEm: z.string().datetime(),
});
export type Organizacao = z.infer<typeof OrganizacaoSchema>;

export const UnidadeSchema = z.object({
  id: z.string().uuid(),
  organizationId: z.string().uuid(),
  nome: z.string().min(2),
  tipo: z.enum(["fazenda", "fabrica", "filial", "holding"]),
  ativa: z.boolean().default(true),
});
export type Unidade = z.infer<typeof UnidadeSchema>;

export const CentroCustoSchema = z.object({
  id: z.string().uuid(),
  organizationId: z.string().uuid(),
  unidadeId: z.string().uuid().nullable(),
  codigo: z.string().min(1),
  nome: z.string().min(2),
});
export type CentroCusto = z.infer<typeof CentroCustoSchema>;

export const ContaGerencialSchema = z.object({
  id: z.string().uuid(),
  organizationId: z.string().uuid(),
  codigo: z.string().min(1),
  nome: z.string().min(2),
  natureza: z.enum(["receita", "custo", "despesa", "investimento"]),
});
export type ContaGerencial = z.infer<typeof ContaGerencialSchema>;

export const PapelAtribuicaoSchema = z.object({
  papelId: z.string().uuid(),
  nome: z.string().min(2),
  nivelPermissao: NivelPermissaoSchema,
  unidadeIds: z.array(z.string().uuid()).default([]),
  centroCustoIds: z.array(z.string().uuid()).default([]),
});
export type PapelAtribuicao = z.infer<typeof PapelAtribuicaoSchema>;

export const CarteiraEntrySchema = z.object({
  targetOrganizationId: z.string().uuid(),
  targetOrganizationSlug: z.string(),
  targetOrganizationNome: z.string(),
  nivelPermissao: NivelPermissaoSchema,
});
export type CarteiraEntry = z.infer<typeof CarteiraEntrySchema>;

export const RequestContextDataSchema = z.object({
  correlationId: z.string().min(1),
  organizationId: z.string().uuid(),
  organizationSlug: z.string(),
  organizationTipo: OrganizacaoTipoSchema,
  targetOrganizationId: z.string().uuid().nullable().default(null),
  /**
   * Organização cujo catálogo de agentes executa a demanda (ADR-0012), quando difere da
   * Organização dos dados (`targetOrganizationId ?? organizationId`): ex.: a Consultoria da
   * Máxima atendendo, via Carteira, com os dados de uma fazenda. Ausente = a dos dados.
   */
  agentOrganizationId: z.string().uuid().optional(),
  userId: z.string().uuid(),
  userName: z.string(),
  userPhone: z.string().optional(),
  channelType: z.enum(["whatsapp_dm", "whatsapp_group", "admin_web", "cron", "eval"]),
  groupId: z.string().nullable().default(null),
  unitId: z.string().uuid().nullable().default(null),
  papeis: z.array(PapelAtribuicaoSchema).default([]),
  maxNivelPermissao: NivelPermissaoSchema,
  unitScopes: z.array(z.string().uuid()).default([]),
  costCenterScopes: z.array(z.string().uuid()).default([]),
  carteira: z.array(CarteiraEntrySchema).default([]),
  activeAgentId: z.string().optional(),
  activeSopId: z.string().optional(),
  /**
   * Pessoa sem cadastro falando num Grupo de Área (ADR-0015): atendida no Nível definido no
   * grupo, sem Papéis, e nunca executa Ação Irreversível nem aprovação. `userId` é sintético.
   */
  naoCadastrado: z.boolean().optional(),
  /**
   * Áreas (ids dos Diretores) que o Grupo de Área atende, quando não atende todas (ADR-0015):
   * o Max só roteia e só enxerga essas áreas. Ausente = sem restrição.
   */
  areasDoGrupo: z.array(z.string().min(1)).optional(),
});
export type RequestContextData = z.infer<typeof RequestContextDataSchema>;
