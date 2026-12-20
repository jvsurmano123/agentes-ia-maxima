import {
  CANONICAL_AGENT_IDS,
  DIRECTOR_TO_SUBORDINATES,
  NIVEL_PERMISSAO_LABELS,
  type AcaoIrreversivelTipo,
  type AgentDefinition,
  type AgentFront,
  type AgentTier,
  type AgentTrainingConfig,
  type CanonicalAgentId,
  type CarteiraEntry,
  type ConcessaoModo,
  type ConcessaoTipo,
  type NivelPermissao,
  type DiretoriaAgente,
  type EffectiveAgent,
  type Organizacao,
  type PlaygroundPersona,
  type PlaygroundSimulateRequest,
  type PlaygroundSimulateResponse,
  type SkillCatalogEntry,
  type SkillPopDocument,
  type SkillVersionRecord,
  type TelaVermelha,
  type Unidade,
} from "@maxima/shared-types";
import type {
  AgenteDinamicoRascunho,
  ConcessaoFerramentaView,
  HealthStatus,
  NovaConcessaoInput,
  NovaOrganizacaoInput,
  PapelGovernanca,
  ProporArquitetoInput,
  WahaSession,
} from "./types";

// ---------------------------------------------------------------------------
// Constantes e utilitários determinísticos (sem Date.now/random em render)
// ---------------------------------------------------------------------------

export const PREVIEW_NOW_ISO = "2026-12-17T13:45:00.000Z";
export const PREVIEW_AVISO =
  "Modo Preview Local — conecte mastra-server em :4111";

export const GLOSSARY_CANONICAL_TERMS = [
  "Organização",
  "Unidade",
  "Carteira",
  "Papel",
  "Nível de Permissão",
  "Centro de Custo",
  "Conta Gerencial",
  "Plano de Contas Matricial",
  "POP",
  "Ferramenta Externa",
  "Ferramenta Determinística",
  "Concessão de Ferramenta",
  "Memória de Contexto e Decisões",
  "Ação Irreversível",
  "Aprovação Humana",
  "Tela Vermelha",
] as const;

export type GlossaryCanonicalTerm = (typeof GLOSSARY_CANONICAL_TERMS)[number];

/** Gera UUID v4 determinístico a partir de um contador (dados de preview). */
function previewId(n: number): string {
  const hex = n.toString(16).padStart(12, "0").slice(-12);
  return `a0000000-0000-4000-8000-${hex}`;
}

function hashString(input: string): string {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

/** UUID v4 determinístico e válido para entidades criadas em fallback/preview. */
export function gerarIdPreview(seed: string): string {
  const a = hashString(seed).padEnd(8, "0").slice(0, 8);
  const b = hashString(`${seed}:2`).padEnd(4, "0").slice(0, 4);
  const c = `4${hashString(`${seed}:3`).padEnd(3, "0").slice(0, 3)}`;
  const d = `8${hashString(`${seed}:4`).padEnd(3, "0").slice(0, 3)}`;
  const e = `${hashString(`${seed}:5`)}${hashString(`${seed}:6`)}`.slice(0, 12);
  return `${a}-${b}-${c}-${d}-${e}`;
}

export function mascararCredencial(secret?: string): string {
  const limpo = secret?.trim() ?? "";
  if (limpo.length < 8) return "••••••••••••";
  return `••••••••••••${limpo.slice(-4)}`;
}

export function gerarQrPayloadPreview(sessionName: string): string {
  return `2@${sessionName}@waha-gows-preview-${hashString(sessionName)}`;
}

// ---------------------------------------------------------------------------
// Organizações & Unidades
// ---------------------------------------------------------------------------

export const PREVIEW_ORG_MAXIMA_ID = previewId(1);
export const PREVIEW_ORG_SANTA_CLARA_ID = previewId(2);
export const PREVIEW_ORG_BOA_ESPERANCA_ID = previewId(3);
export const PREVIEW_ORG_ALTO_CERRADO_ID = previewId(4);

export const PREVIEW_ORGANIZACOES: Organizacao[] = [
  {
    id: PREVIEW_ORG_MAXIMA_ID,
    slug: "maxima",
    nome: "Máxima Agronegócios",
    tipo: "interna",
    ativa: true,
    parametrosMetodologia: {
      toleranciaBalancoKg: 10,
      margemMinimaPercentual: 18,
      fusoHorario: "America/Sao_Paulo",
      janelaPacingComercialMs: 3200,
    },
    criadoEm: "2025-02-03T12:00:00.000Z",
  },
  {
    id: PREVIEW_ORG_SANTA_CLARA_ID,
    slug: "santa-clara",
    nome: "Grupo Pecuário Santa Clara",
    tipo: "cliente",
    ativa: true,
    parametrosMetodologia: {
      toleranciaBalancoKg: 12,
      margemMinimaPercentual: 18,
      fusoHorario: "America/Cuiaba",
      inicioRotinaCampo: "07:00",
    },
    criadoEm: "2025-08-19T14:30:00.000Z",
  },
  {
    id: PREVIEW_ORG_BOA_ESPERANCA_ID,
    slug: "boa-esperanca",
    nome: "Fazenda Boa Esperança",
    tipo: "cliente",
    ativa: true,
    parametrosMetodologia: {
      toleranciaBalancoKg: 10,
      fusoHorario: "America/Campo_Grande",
      diasAlertaEstoqueNucleo: 15,
    },
    criadoEm: "2025-11-06T10:15:00.000Z",
  },
  {
    id: PREVIEW_ORG_ALTO_CERRADO_ID,
    slug: "alto-cerrado",
    nome: "Café Alto Cerrado",
    tipo: "cliente",
    ativa: true,
    parametrosMetodologia: {
      margemMinimaPercentual: 20,
      fusoHorario: "America/Bahia",
      regraDesvioColheitaPercentual: 5,
    },
    criadoEm: "2026-02-24T09:00:00.000Z",
  },
];

export const PREVIEW_UNIDADES: Record<string, Unidade[]> = {
  [PREVIEW_ORG_MAXIMA_ID]: [
    {
      id: previewId(101),
      organizationId: PREVIEW_ORG_MAXIMA_ID,
      nome: "Matriz Administrativa — Cuiabá",
      tipo: "filial",
      ativa: true,
    },
    {
      id: previewId(102),
      organizationId: PREVIEW_ORG_MAXIMA_ID,
      nome: "Fábrica de Núcleos — Rondonópolis",
      tipo: "fabrica",
      ativa: true,
    },
    {
      id: previewId(103),
      organizationId: PREVIEW_ORG_MAXIMA_ID,
      nome: "Escritório Comercial — Sorriso",
      tipo: "filial",
      ativa: true,
    },
  ],
  [PREVIEW_ORG_SANTA_CLARA_ID]: [
    {
      id: previewId(111),
      organizationId: PREVIEW_ORG_SANTA_CLARA_ID,
      nome: "Fazenda Santa Clara",
      tipo: "fazenda",
      ativa: true,
    },
    {
      id: previewId(112),
      organizationId: PREVIEW_ORG_SANTA_CLARA_ID,
      nome: "Fazenda Retiro Azul",
      tipo: "fazenda",
      ativa: true,
    },
    {
      id: previewId(113),
      organizationId: PREVIEW_ORG_SANTA_CLARA_ID,
      nome: "Holding Familiar Santa Clara",
      tipo: "holding",
      ativa: true,
    },
  ],
  [PREVIEW_ORG_BOA_ESPERANCA_ID]: [
    {
      id: previewId(121),
      organizationId: PREVIEW_ORG_BOA_ESPERANCA_ID,
      nome: "Fazenda Boa Esperança",
      tipo: "fazenda",
      ativa: true,
    },
    {
      id: previewId(122),
      organizationId: PREVIEW_ORG_BOA_ESPERANCA_ID,
      nome: "Confinamento Boa Esperança",
      tipo: "fazenda",
      ativa: true,
    },
  ],
  [PREVIEW_ORG_ALTO_CERRADO_ID]: [
    {
      id: previewId(131),
      organizationId: PREVIEW_ORG_ALTO_CERRADO_ID,
      nome: "Fazenda Alto Cerrado",
      tipo: "fazenda",
      ativa: true,
    },
    {
      id: previewId(132),
      organizationId: PREVIEW_ORG_ALTO_CERRADO_ID,
      nome: "Unidade de Beneficiamento",
      tipo: "fabrica",
      ativa: true,
    },
  ],
};

export function getPreviewUnidades(organizationId: string): Unidade[] {
  return PREVIEW_UNIDADES[organizationId] ?? [];
}

// ---------------------------------------------------------------------------
// Papéis (Nível 0–4) & Carteiras
// ---------------------------------------------------------------------------

export const PREVIEW_PAPEIS: Record<string, PapelGovernanca[]> = {
  [PREVIEW_ORG_MAXIMA_ID]: [
    {
      papelId: previewId(201),
      organizationId: PREVIEW_ORG_MAXIMA_ID,
      nome: "Diretor Financeiro & Controladoria",
      nivelPermissao: 4,
      unidadeIds: [previewId(101), previewId(102)],
      centroCustoIds: [previewId(1201), previewId(1202), previewId(1203)],
      responsavel: "Helena Prado",
      escopo: "Matriz Cuiabá + Fábrica Rondonópolis · aprovação final de Ações Irreversíveis",
    },
    {
      papelId: previewId(202),
      organizationId: PREVIEW_ORG_MAXIMA_ID,
      nome: "Consultor Técnico Sênior",
      nivelPermissao: 3,
      unidadeIds: [previewId(101)],
      centroCustoIds: [previewId(1204), previewId(1205)],
      responsavel: "Rafael Menezes",
      escopo: "Consultoria a Organizações da Carteira · pré-lançamento e validação de relatórios",
    },
    {
      papelId: previewId(203),
      organizationId: PREVIEW_ORG_MAXIMA_ID,
      nome: "Gestor de Controladoria",
      nivelPermissao: 2,
      unidadeIds: [previewId(101)],
      centroCustoIds: [previewId(1201)],
      responsavel: "Juliana Sato",
      escopo: "Conciliação e classificação no Plano de Contas Matricial",
    },
    {
      papelId: previewId(204),
      organizationId: PREVIEW_ORG_MAXIMA_ID,
      nome: "Analista de Coleta Financeira",
      nivelPermissao: 1,
      unidadeIds: [previewId(101)],
      centroCustoIds: [previewId(1202)],
      responsavel: "Diego Farias",
      escopo: "Coleta de extratos e comprovantes · sem escrita em Ferramentas Externas",
    },
    {
      papelId: previewId(205),
      organizationId: PREVIEW_ORG_MAXIMA_ID,
      nome: "Auditoria Interna",
      nivelPermissao: 0,
      unidadeIds: [previewId(101), previewId(102), previewId(103)],
      centroCustoIds: [previewId(1206)],
      responsavel: "Marina Couto",
      escopo: "Leitura integral para auditoria · nenhuma escrita ou aprovação",
    },
  ],
  [PREVIEW_ORG_SANTA_CLARA_ID]: [
    {
      papelId: previewId(211),
      organizationId: PREVIEW_ORG_SANTA_CLARA_ID,
      nome: "Produtor Titular",
      nivelPermissao: 4,
      unidadeIds: [previewId(111), previewId(112), previewId(113)],
      centroCustoIds: [previewId(1211), previewId(1212)],
      responsavel: "Antônio Vieira",
      escopo: "Titularidade plena · Aprovação Humana de Ações Irreversíveis",
    },
    {
      papelId: previewId(212),
      organizationId: PREVIEW_ORG_SANTA_CLARA_ID,
      nome: "Gerente de Confinamento",
      nivelPermissao: 2,
      unidadeIds: [previewId(111)],
      centroCustoIds: [previewId(1211)],
      responsavel: "Camila Duarte",
      escopo: "Confinamento Santa Clara · gestão técnica sem aprovação final",
    },
    {
      papelId: previewId(213),
      organizationId: PREVIEW_ORG_SANTA_CLARA_ID,
      nome: "Operador de Campo",
      nivelPermissao: 1,
      unidadeIds: [previewId(112)],
      centroCustoIds: [previewId(1212)],
      responsavel: "João Batista",
      escopo: "Registro de campo e coleta por áudio · escopo Retiro Azul",
    },
  ],
  [PREVIEW_ORG_BOA_ESPERANCA_ID]: [
    {
      papelId: previewId(221),
      organizationId: PREVIEW_ORG_BOA_ESPERANCA_ID,
      nome: "Produtor Titular",
      nivelPermissao: 4,
      unidadeIds: [previewId(121), previewId(122)],
      centroCustoIds: [previewId(1221)],
      responsavel: "Sérgio Almeida",
      escopo: "Aprovação final e dupla aprovação B2B",
    },
    {
      papelId: previewId(222),
      organizationId: PREVIEW_ORG_BOA_ESPERANCA_ID,
      nome: "Supervisor de Estoque",
      nivelPermissao: 2,
      unidadeIds: [previewId(121), previewId(122)],
      centroCustoIds: [previewId(1221)],
      responsavel: "Patrícia Nunes",
      escopo: "Recebimento, estoque de segurança e solicitações de compra",
    },
  ],
  [PREVIEW_ORG_ALTO_CERRADO_ID]: [
    {
      papelId: previewId(231),
      organizationId: PREVIEW_ORG_ALTO_CERRADO_ID,
      nome: "Diretor Financeiro",
      nivelPermissao: 4,
      unidadeIds: [previewId(131), previewId(132)],
      centroCustoIds: [previewId(1231), previewId(1232)],
      responsavel: "Lúcia Rocha",
      escopo: "Aprovação de pagamentos e fechamentos da colheita",
    },
    {
      papelId: previewId(232),
      organizationId: PREVIEW_ORG_ALTO_CERRADO_ID,
      nome: "Coordenador de Produção",
      nivelPermissao: 2,
      unidadeIds: [previewId(131)],
      centroCustoIds: [previewId(1231)],
      responsavel: "Marcos Tavares",
      escopo: "Beneficiamento e controle de insumos",
    },
  ],
};

export function getPreviewPapeis(organizationId: string): PapelGovernanca[] {
  return PREVIEW_PAPEIS[organizationId] ?? [];
}

export const PREVIEW_CARTEIRAS: Record<string, CarteiraEntry[]> = {
  [PREVIEW_ORG_MAXIMA_ID]: [
    {
      targetOrganizationId: PREVIEW_ORG_SANTA_CLARA_ID,
      targetOrganizationSlug: "santa-clara",
      targetOrganizationNome: "Grupo Pecuário Santa Clara",
      nivelPermissao: 3,
    },
    {
      targetOrganizationId: PREVIEW_ORG_BOA_ESPERANCA_ID,
      targetOrganizationSlug: "boa-esperanca",
      targetOrganizationNome: "Fazenda Boa Esperança",
      nivelPermissao: 2,
    },
    {
      targetOrganizationId: PREVIEW_ORG_ALTO_CERRADO_ID,
      targetOrganizationSlug: "alto-cerrado",
      targetOrganizationNome: "Café Alto Cerrado",
      nivelPermissao: 1,
    },
  ],
  [PREVIEW_ORG_SANTA_CLARA_ID]: [],
  [PREVIEW_ORG_BOA_ESPERANCA_ID]: [],
  [PREVIEW_ORG_ALTO_CERRADO_ID]: [],
};

export function getPreviewCarteiras(organizationId: string): CarteiraEntry[] {
  return PREVIEW_CARTEIRAS[organizationId] ?? [];
}

// ---------------------------------------------------------------------------
// Hierarquia canônica em 3 níveis (derivada de CANONICAL_AGENT_IDS + DIRECTOR_TO_SUBORDINATES)
// ---------------------------------------------------------------------------

const MODEL_ROUTER = "google/gemini-2.5-flash";
const MODEL_EXECUTOR = "anthropic/claude-sonnet-4-6";
const MODEL_AUDITOR = "google/gemini-2.5-pro";

interface AgentMeta {
  nome: string;
  descricao: string;
  front: AgentFront;
  minNivelPermissao: NivelPermissao;
  defaultModel: string;
  deterministicToolIds: string[];
  requiredExternalCapabilities: string[];
  requiresCrossModelAudit: boolean;
  requiresHitl: boolean;
  irreversibleAction: AcaoIrreversivelTipo | null;
  /** Nome do POP (SKILL.md) do especialista — igual ao diretório em `sops/`. */
  pop?: string;
  /** `<frente>/<área>` do POP em `sops/` (ex.: `fazenda/pecuaria`). */
  pastaPop?: string;
}

// Espelho do catálogo do mastra-server (apps/mastra-server/src/hierarchy/catalog.ts) para o modo preview.
const AGENT_METADATA: Record<CanonicalAgentId, AgentMeta> = {
  [CANONICAL_AGENT_IDS.ORQUESTRADOR]: {
    nome: "Max — Orquestrador (Ponto Único de Contato)",
    descricao:
      "Max, o Ponto Único de Contato no WhatsApp: identifica quem fala, desambigua a Organização na Carteira e leva cada demanda para a área certa do organograma.",
    front: "estrutural",
    minNivelPermissao: 0,
    defaultModel: MODEL_ROUTER,
    deterministicToolIds: [],
    requiredExternalCapabilities: [],
    requiresCrossModelAudit: false,
    requiresHitl: false,
    irreversibleAction: null,
  },
  [CANONICAL_AGENT_IDS.AUDITOR_CROSS_MODEL]: {
    nome: "Auditor Cross-Model (Camada 3)",
    descricao:
      "Auditoria independente em outra família de modelo, SEM histórico do executor: confere números, dados brutos e aderência ao POP.",
    front: "estrutural",
    minNivelPermissao: 0,
    defaultModel: MODEL_AUDITOR,
    deterministicToolIds: [],
    requiredExternalCapabilities: [],
    requiresCrossModelAudit: false,
    requiresHitl: false,
    irreversibleAction: null,
  },
  [CANONICAL_AGENT_IDS.ARQUITETO_AGENTES]: {
    nome: "Arquiteto de Agentes e Metodologias",
    descricao:
      "Entrevista demandas, gera AgentDefinition + SKILL.md em sandbox, sinaliza Ferramentas Determinísticas faltantes e exige Aprovação Humana Nível 4.",
    front: "estrutural",
    minNivelPermissao: 2,
    defaultModel: MODEL_EXECUTOR,
    deterministicToolIds: [],
    requiredExternalCapabilities: [],
    requiresCrossModelAudit: false,
    requiresHitl: true,
    irreversibleAction: "ativacao_agente_sandbox",
  },
  [CANONICAL_AGENT_IDS.DIR_FINANCEIRO_CONTROLADORIA]: {
    nome: "Financeiro & Administrativo (Máxima)",
    descricao:
      "Área Financeira e Administrativa da Máxima (Diretoria de Operações): caixa × meta, contas a pagar, boletos e cobrança, fiscal, controladoria gerencial e contratos.",
    front: "interna",
    minNivelPermissao: 0,
    defaultModel: MODEL_ROUTER,
    deterministicToolIds: [],
    requiredExternalCapabilities: [],
    requiresCrossModelAudit: true,
    requiresHitl: true,
    irreversibleAction: "pagamento_bancario",
  },
  [CANONICAL_AGENT_IDS.DIR_OPERACOES_INDUSTRIA]: {
    nome: "Indústria (Máxima)",
    descricao:
      "Indústria Máxima (Diretoria de Operações): PCP e toneladas em aberto, compra de matéria-prima, estoque e custo industrial, expedição e NF.",
    front: "interna",
    minNivelPermissao: 0,
    defaultModel: MODEL_ROUTER,
    deterministicToolIds: [],
    requiredExternalCapabilities: [],
    requiresCrossModelAudit: false,
    requiresHitl: true,
    irreversibleAction: "fechamento_compra",
  },
  [CANONICAL_AGENT_IDS.DIR_PESSOAS_RH]: {
    nome: "RH — Pessoas (Máxima)",
    descricao:
      "Recursos Humanos da Máxima (Diretoria de Operações): departamento pessoal, recrutamento, treinamento e desenvolvimento.",
    front: "interna",
    minNivelPermissao: 0,
    defaultModel: MODEL_ROUTER,
    deterministicToolIds: [],
    requiredExternalCapabilities: [],
    requiresCrossModelAudit: false,
    requiresHitl: false,
    irreversibleAction: null,
  },
  [CANONICAL_AGENT_IDS.DIR_PRODUTO_NUTRICAO]: {
    nome: "Produto & Nutrição (Máxima)",
    descricao:
      "Desenvolvimento de Produto e Nutrição da Máxima (Diretoria de Operações): formulação, custo de dieta e suporte técnico do portfólio MAX.",
    front: "interna",
    minNivelPermissao: 0,
    defaultModel: MODEL_ROUTER,
    deterministicToolIds: [],
    requiredExternalCapabilities: [],
    requiresCrossModelAudit: false,
    requiresHitl: false,
    irreversibleAction: null,
  },
  [CANONICAL_AGENT_IDS.DIR_COMERCIAL_CRESCIMENTO]: {
    nome: "Comercial (Máxima)",
    descricao:
      "Comercial da Máxima (Diretoria de Expansão: gerentes regionais, CLC e agente comercial local): prospecção, proposta com trava de margem e recompra da carteira.",
    front: "interna",
    minNivelPermissao: 0,
    defaultModel: MODEL_ROUTER,
    deterministicToolIds: [],
    requiredExternalCapabilities: [],
    requiresCrossModelAudit: true,
    requiresHitl: true,
    irreversibleAction: "envio_proposta_abaixo_margem",
  },
  [CANONICAL_AGENT_IDS.DIR_CONSULTORIA]: {
    nome: "Consultoria & CLC (Máxima)",
    descricao:
      "Consultoria da Máxima (Diretoria de Expansão: consultores e CLC): PDCA mensal da carteira, orçamento da fazenda, diagnóstico e onboarding, visitas e comunicação de resultado.",
    front: "interna",
    minNivelPermissao: 0,
    defaultModel: MODEL_ROUTER,
    deterministicToolIds: [],
    requiredExternalCapabilities: [],
    requiresCrossModelAudit: true,
    requiresHitl: false,
    irreversibleAction: null,
  },
  [CANONICAL_AGENT_IDS.DIR_MARKETING]: {
    nome: "Marketing (Máxima)",
    descricao:
      "Marketing da Máxima (Diretoria de Expansão): conteúdo, campanhas e inteligência de mercado pecuário.",
    front: "interna",
    minNivelPermissao: 0,
    defaultModel: MODEL_ROUTER,
    deterministicToolIds: [],
    requiredExternalCapabilities: [],
    requiresCrossModelAudit: false,
    requiresHitl: true,
    irreversibleAction: "publicacao_marketing",
  },
  [CANONICAL_AGENT_IDS.DIR_EXPERIENCIA_CLIENTE]: {
    nome: "Inovação & Experiência do Cliente (Máxima)",
    descricao:
      "Inovação e Experiência do Cliente da Máxima (Diretoria de Expansão, Key User): saúde da carteira, adoção da IA e integrações de dados dos clientes.",
    front: "interna",
    minNivelPermissao: 0,
    defaultModel: MODEL_ROUTER,
    deterministicToolIds: [],
    requiredExternalCapabilities: [],
    requiresCrossModelAudit: false,
    requiresHitl: false,
    irreversibleAction: null,
  },
  [CANONICAL_AGENT_IDS.DIR_RESULTADO_FAZENDA]: {
    nome: "Gestão & Resultado da Fazenda",
    descricao:
      "Gestão e resultado da fazenda (dono e gerente): PDCA mensal, compra e venda de gado, questionamento de decisões, comunicação com a equipe e organograma.",
    front: "cliente",
    minNivelPermissao: 0,
    defaultModel: MODEL_ROUTER,
    deterministicToolIds: [],
    requiredExternalCapabilities: [],
    requiresCrossModelAudit: true,
    requiresHitl: false,
    irreversibleAction: null,
  },
  [CANONICAL_AGENT_IDS.DIR_NEGOCIOS_PECUARIA]: {
    nome: "Pecuária da Fazenda",
    descricao:
      "Produção animal da fazenda: recria e suplementação a pasto, confinamento, pastagem, sanidade e mortalidade, evolução de rebanho e rotina de campo.",
    front: "cliente",
    minNivelPermissao: 0,
    defaultModel: MODEL_ROUTER,
    deterministicToolIds: [],
    requiredExternalCapabilities: [],
    requiresCrossModelAudit: true,
    requiresHitl: false,
    irreversibleAction: null,
  },
  [CANONICAL_AGENT_IDS.DIR_ADM_FINANCEIRO_FAZENDA]: {
    nome: "Administrativo & Financeiro da Fazenda",
    descricao:
      "Administrativo e financeiro da fazenda: controladoria e caixa, compras e cotações, estoque e recebimento de insumos, máquinas e benfeitorias.",
    front: "cliente",
    minNivelPermissao: 0,
    defaultModel: MODEL_ROUTER,
    deterministicToolIds: [],
    requiredExternalCapabilities: [],
    requiresCrossModelAudit: true,
    requiresHitl: true,
    irreversibleAction: "pagamento_bancario",
  },
  [CANONICAL_AGENT_IDS.DIR_PONTE_COMERCIAL]: {
    nome: "Ponte Comercial B2B (Fazenda ↔ Máxima)",
    descricao:
      "Ponte entre a fazenda cliente e a fábrica Máxima: reposição de núcleo e pedido B2B com dupla aprovação, rastreio de carga, NF e boleto.",
    front: "ponte_b2b",
    minNivelPermissao: 0,
    defaultModel: MODEL_ROUTER,
    deterministicToolIds: [],
    requiredExternalCapabilities: [],
    requiresCrossModelAudit: true,
    requiresHitl: true,
    irreversibleAction: "confirmacao_pedido_b2b",
  },
  [CANONICAL_AGENT_IDS.MAX_CAIXA_ORCAMENTO]: {
    nome: "Tesouraria — Caixa × Meta (Máxima)",
    descricao:
      "Posição de caixa contra a meta, fluxo de caixa projetado e alerta de caixa da Máxima.",
    front: "interna",
    minNivelPermissao: 2,
    defaultModel: MODEL_EXECUTOR,
    deterministicToolIds: ["compararPrevistoOcorrido", "avaliarDesvioMeta"],
    requiredExternalCapabilities: ["erp_caixa_leitura", "erp_orcamento_leitura", "open_finance_saldos"],
    requiresCrossModelAudit: false,
    requiresHitl: false,
    irreversibleAction: null,
    pop: "posicao-caixa-meta",
    pastaPop: "interna/financeiro",
  },
  [CANONICAL_AGENT_IDS.MAX_CONTAS_CONCILIACAO]: {
    nome: "Contas a Pagar & Conciliação (Máxima)",
    descricao:
      "Agenda de contas a pagar, fluxo de assinaturas do pagamento e conciliação bancária com classificação matricial.",
    front: "interna",
    minNivelPermissao: 3,
    defaultModel: MODEL_EXECUTOR,
    deterministicToolIds: ["ratearPlanoMatricial"],
    requiredExternalCapabilities: ["erp_contas_pagar_receber", "open_finance_extratos", "open_finance_iniciacao_pagamento"],
    requiresCrossModelAudit: true,
    requiresHitl: true,
    irreversibleAction: "pagamento_bancario",
    pop: "contas-pagar-conciliacao",
    pastaPop: "interna/financeiro",
  },
  [CANONICAL_AGENT_IDS.MAX_FATURAMENTO_BOLETOS]: {
    nome: "Boletos, Recebíveis & Cobrança (Máxima)",
    descricao:
      "Régua do boleto após o carregamento (emissão, envio, vencimento, prorrogação), contas a receber e inadimplência.",
    front: "interna",
    minNivelPermissao: 3,
    defaultModel: MODEL_EXECUTOR,
    deterministicToolIds: [],
    requiredExternalCapabilities: ["erp_faturamento_nf", "erp_boletos_emissao", "erp_contas_receber"],
    requiresCrossModelAudit: true,
    requiresHitl: true,
    irreversibleAction: "emissao_boleto",
    pop: "regua-boletos-cobranca",
    pastaPop: "interna/financeiro",
  },
  [CANONICAL_AGENT_IDS.MAX_FISCAL_TRIBUTARIO]: {
    nome: "Fiscal & Tributário (Máxima)",
    descricao:
      "Calendário de impostos (vencimentos do dia 25), apuração, notas de entrada e pendências fiscais.",
    front: "interna",
    minNivelPermissao: 3,
    defaultModel: MODEL_EXECUTOR,
    deterministicToolIds: [],
    requiredExternalCapabilities: ["erp_fiscal_apuracao", "erp_faturamento_nf"],
    requiresCrossModelAudit: false,
    requiresHitl: false,
    irreversibleAction: null,
    pop: "calendario-fiscal-impostos",
    pastaPop: "interna/financeiro",
  },
  [CANONICAL_AGENT_IDS.MAX_CONTROLADORIA_GERENCIAL]: {
    nome: "Controladoria Gerencial (Máxima)",
    descricao:
      "DRE gerencial, orçamento × realizado por centro de custo, rateio matricial e fechamento mensal da Máxima.",
    front: "interna",
    minNivelPermissao: 2,
    defaultModel: MODEL_EXECUTOR,
    deterministicToolIds: ["calcularDreGerencial", "compararPrevistoOcorrido", "ratearPlanoMatricial", "avaliarDesvioMeta"],
    requiredExternalCapabilities: ["erp_dre_gerencial", "erp_orcamento_leitura"],
    requiresCrossModelAudit: false,
    requiresHitl: false,
    irreversibleAction: null,
    pop: "fechamento-gerencial-maxima",
    pastaPop: "interna/financeiro",
  },
  [CANONICAL_AGENT_IDS.MAX_ADMINISTRATIVO_CONTRATOS]: {
    nome: "Administrativo & Contratos (Máxima)",
    descricao:
      "Contratos, documentos, seguros, frota e vencimentos administrativos da Máxima.",
    front: "interna",
    minNivelPermissao: 2,
    defaultModel: MODEL_EXECUTOR,
    deterministicToolIds: [],
    requiredExternalCapabilities: ["gestao_contratos_documentos"],
    requiresCrossModelAudit: false,
    requiresHitl: false,
    irreversibleAction: null,
    pop: "gestao-contratos-vencimentos",
    pastaPop: "interna/financeiro",
  },
  [CANONICAL_AGENT_IDS.MAX_INDUSTRIA_PCP]: {
    nome: "PCP & Carteira de Pedidos (Máxima)",
    descricao:
      "Toneladas em aberto, programação da produção, status do pedido do cliente, pedido-mãe e entregas parciais.",
    front: "interna",
    minNivelPermissao: 1,
    defaultModel: MODEL_EXECUTOR,
    deterministicToolIds: ["compararPrevistoOcorrido"],
    requiredExternalCapabilities: ["erp_carteira_pedidos", "erp_pcp_producao", "erp_expedicao_carregamento"],
    requiresCrossModelAudit: false,
    requiresHitl: false,
    irreversibleAction: null,
    pop: "carteira-pcp-toneladas",
    pastaPop: "interna/industria",
  },
  [CANONICAL_AGENT_IDS.MAX_COMPRAS_MATERIA_PRIMA]: {
    nome: "Compras de Matéria-Prima (Máxima)",
    descricao:
      "Compra preditiva de MP (estoque, consumo, dólar), cotação e cobrança de fornecedor, pedido-mãe. Fechamento só com aprovação humana.",
    front: "interna",
    minNivelPermissao: 2,
    defaultModel: MODEL_EXECUTOR,
    deterministicToolIds: ["calcularImpactoCambialCompra", "calcularEstoqueSeguranca"],
    requiredExternalCapabilities: ["erp_estoque_mp", "erp_compras_pedidos", "cambio_ptax_mercado"],
    requiresCrossModelAudit: false,
    requiresHitl: true,
    irreversibleAction: "fechamento_compra",
    pop: "compra-preditiva-materia-prima",
    pastaPop: "interna/industria",
  },
  [CANONICAL_AGENT_IDS.MAX_CUSTOS_ESTOQUE_FABRICA]: {
    nome: "Estoque & Custo Industrial (Máxima)",
    descricao:
      "Estoque de MP e produto acabado, estoque de segurança, custo industrial por tonelada e inventário da fábrica.",
    front: "interna",
    minNivelPermissao: 2,
    defaultModel: MODEL_EXECUTOR,
    deterministicToolIds: ["calcularEstoqueSeguranca", "compararPrevistoOcorrido"],
    requiredExternalCapabilities: ["erp_estoque_mp", "erp_bateladas_formulacao", "erp_custos_industria"],
    requiresCrossModelAudit: false,
    requiresHitl: false,
    irreversibleAction: null,
    pop: "custo-industrial-estoque",
    pastaPop: "interna/industria",
  },
  [CANONICAL_AGENT_IDS.MAX_EXPEDICAO_LOGISTICA]: {
    nome: "Expedição, Frete & NF de Saída (Máxima)",
    descricao:
      "Carregamento, frete, rota de entrega, emissão da NF de saída (com aprovação humana) e aviso ao cliente para provisionar.",
    front: "interna",
    minNivelPermissao: 1,
    defaultModel: MODEL_EXECUTOR,
    deterministicToolIds: ["validarDesvioBalanca"],
    requiredExternalCapabilities: ["erp_expedicao_carregamento", "erp_faturamento_nf", "tabela_fretes"],
    requiresCrossModelAudit: false,
    requiresHitl: true,
    irreversibleAction: "emissao_fiscal",
    pop: "expedicao-nf-entrega",
    pastaPop: "interna/industria",
  },
  [CANONICAL_AGENT_IDS.MAX_RH_DEPARTAMENTO_PESSOAL]: {
    nome: "Departamento Pessoal (Máxima)",
    descricao:
      "Admissão, desligamento, férias, ponto, folha e encargos dos colaboradores da Máxima.",
    front: "interna",
    minNivelPermissao: 3,
    defaultModel: MODEL_EXECUTOR,
    deterministicToolIds: [],
    requiredExternalCapabilities: ["rh_folha_ponto"],
    requiresCrossModelAudit: false,
    requiresHitl: false,
    irreversibleAction: null,
    pop: "rotina-departamento-pessoal",
    pastaPop: "interna/pessoas",
  },
  [CANONICAL_AGENT_IDS.MAX_RH_DESENVOLVIMENTO]: {
    nome: "Recrutamento & Desenvolvimento (Máxima)",
    descricao:
      "Vagas e recrutamento, integração, treinamento, avaliação de desempenho e rotatividade dos colaboradores.",
    front: "interna",
    minNivelPermissao: 2,
    defaultModel: MODEL_EXECUTOR,
    deterministicToolIds: [],
    requiredExternalCapabilities: ["rh_cadastro_colaboradores"],
    requiresCrossModelAudit: false,
    requiresHitl: false,
    irreversibleAction: null,
    pop: "recrutamento-desenvolvimento",
    pastaPop: "interna/pessoas",
  },
  [CANONICAL_AGENT_IDS.MAX_NUTRICAO_FORMULACAO]: {
    nome: "Formulação & Custo de Dieta (Máxima)",
    descricao:
      "Formulação de núcleos e dietas, custo R$/kg MS, substituição de ingrediente por falta ou preço e checagem de consumo.",
    front: "interna",
    minNivelPermissao: 2,
    defaultModel: MODEL_EXECUTOR,
    deterministicToolIds: ["calcularCustoDieta", "avaliarCurvaConsumo"],
    requiredExternalCapabilities: ["erp_bateladas_formulacao", "erp_estoque_mp", "tabela_precos_insumos"],
    requiresCrossModelAudit: false,
    requiresHitl: false,
    irreversibleAction: null,
    pop: "formulacao-custo-dieta",
    pastaPop: "interna/produto",
  },
  [CANONICAL_AGENT_IDS.MAX_SUPORTE_TECNICO_PRODUTO]: {
    nome: "Suporte Técnico de Produto (Máxima)",
    descricao:
      "Indicação do produto MAX certo por fase, categoria e época, consumo esperado, ficha técnica e reclamação técnica.",
    front: "interna",
    minNivelPermissao: 1,
    defaultModel: MODEL_EXECUTOR,
    deterministicToolIds: ["calcularCustoDieta"],
    requiredExternalCapabilities: ["catalogo_produtos_maxima"],
    requiresCrossModelAudit: false,
    requiresHitl: false,
    irreversibleAction: null,
    pop: "indicacao-tecnica-produto",
    pastaPop: "interna/produto",
  },
  [CANONICAL_AGENT_IDS.MAX_SDR_EXPANSAO]: {
    nome: "Prospecção Inteligente (Máxima)",
    descricao:
      "Prospecção com inteligência: quem é o produtor, tamanho, licença de confinamento, potencial e cadência de contato.",
    front: "interna",
    minNivelPermissao: 1,
    defaultModel: MODEL_EXECUTOR,
    deterministicToolIds: [],
    requiredExternalCapabilities: ["crm_leads_pipeline", "inteligencia_territorial_fazendas"],
    requiresCrossModelAudit: false,
    requiresHitl: false,
    irreversibleAction: null,
    pop: "prospeccao-inteligente",
    pastaPop: "interna/comercial",
  },
  [CANONICAL_AGENT_IDS.MAX_PROPOSTA_MARGEM]: {
    nome: "Proposta & Margem (Máxima)",
    descricao:
      "Proposta comercial com trava de margem mínima (custo, frete, prazo). Abaixo da margem, só com aprovação humana.",
    front: "interna",
    minNivelPermissao: 2,
    defaultModel: MODEL_EXECUTOR,
    deterministicToolIds: ["calcularMargemProposta"],
    requiredExternalCapabilities: ["erp_custos_industria", "crm_propostas_comerciais", "tabela_fretes"],
    requiresCrossModelAudit: true,
    requiresHitl: true,
    irreversibleAction: "envio_proposta_abaixo_margem",
    pop: "validacao-proposta-margem",
    pastaPop: "interna/comercial",
  },
  [CANONICAL_AGENT_IDS.MAX_CARTEIRA_RECOMPRA]: {
    nome: "Carteira & Recompra (Máxima)",
    descricao:
      "Recompra preditiva pelo consumo de cada cliente, clientes sem comprar, meta comercial por região e status para o vendedor.",
    front: "interna",
    minNivelPermissao: 1,
    defaultModel: MODEL_EXECUTOR,
    deterministicToolIds: ["calcularEstoqueSeguranca"],
    requiredExternalCapabilities: ["erp_carteira_pedidos", "crm_clientes_carteira"],
    requiresCrossModelAudit: false,
    requiresHitl: false,
    irreversibleAction: null,
    pop: "recompra-preditiva-carteira",
    pastaPop: "interna/comercial",
  },
  [CANONICAL_AGENT_IDS.MAX_PDCA_CARTEIRA]: {
    nome: "PDCA Mensal da Carteira (Máxima)",
    descricao:
      "Fechamento mensal previsto × ocorrido de cada fazenda da carteira, ranking de desvios e acompanhamento dos planos de ação.",
    front: "interna",
    minNivelPermissao: 2,
    defaultModel: MODEL_EXECUTOR,
    deterministicToolIds: ["avaliarDesvioMeta", "compararPrevistoOcorrido", "calcularGMD", "calcularCustoArroba", "calcularDreGerencial"],
    requiredExternalCapabilities: ["central_maxima_planejamento", "maxsync_indicadores_fazenda"],
    requiresCrossModelAudit: false,
    requiresHitl: false,
    irreversibleAction: null,
    pop: "pdca-mensal-carteira",
    pastaPop: "interna/consultoria",
  },
  [CANONICAL_AGENT_IDS.MAX_ORCAMENTO_FAZENDA]: {
    nome: "Orçamento & Planejamento da Fazenda (Máxima)",
    descricao:
      "Monta e revisa o orçamento da fazenda: premissas, curvas de ganho, evolução de rebanho, análise de compra, DRE e fluxo de caixa projetados.",
    front: "interna",
    minNivelPermissao: 2,
    defaultModel: MODEL_EXECUTOR,
    deterministicToolIds: ["projetarCurvaPeso", "calcularResultadoPorCabeca", "calcularDreGerencial", "simularCenarioPecuario", "calcularCustoDieta", "calcularIndicadoresRebanho"],
    requiredExternalCapabilities: ["central_maxima_planejamento", "maxsync_indicadores_fazenda", "erp_fazenda_financeiro_leitura"],
    requiresCrossModelAudit: true,
    requiresHitl: false,
    irreversibleAction: null,
    pop: "orcamento-planejamento-fazenda",
    pastaPop: "interna/consultoria",
  },
  [CANONICAL_AGENT_IDS.MAX_DIAGNOSTICO_ONBOARDING]: {
    nome: "Diagnóstico & Onboarding de Cliente (Máxima)",
    descricao:
      "Diagnóstico de cliente novo (extrato de 12 meses, o que diz × o que produz) e onboarding em 20–30 dias com a Ficha da fazenda.",
    front: "interna",
    minNivelPermissao: 2,
    defaultModel: MODEL_EXECUTOR,
    deterministicToolIds: ["calcularDreGerencial", "calcularIndicadoresRebanho", "avaliarDesvioMeta"],
    requiredExternalCapabilities: ["ingestao_extrato_ofx_pdf", "ingestao_kml_documentos", "maxsync_indicadores_fazenda"],
    requiresCrossModelAudit: false,
    requiresHitl: false,
    irreversibleAction: null,
    pop: "diagnostico-onboarding-cliente",
    pastaPop: "interna/consultoria",
  },
  [CANONICAL_AGENT_IDS.MAX_PRE_VISITA_ROTA]: {
    nome: "Agenda, Rota & Pauta de Visita (Máxima)",
    descricao:
      "Agenda e rota do consultor, pauta pré-visita com os desvios que doem no bolso e as ações vencidas da fazenda.",
    front: "interna",
    minNivelPermissao: 1,
    defaultModel: MODEL_EXECUTOR,
    deterministicToolIds: ["avaliarDesvioMeta"],
    requiredExternalCapabilities: ["central_maxima_visitas", "agenda_rotas_consultoria", "maxsync_indicadores_fazenda"],
    requiresCrossModelAudit: false,
    requiresHitl: false,
    irreversibleAction: null,
    pop: "pauta-pre-visita",
    pastaPop: "interna/consultoria",
  },
  [CANONICAL_AGENT_IDS.MAX_RELATORIO_VISITA]: {
    nome: "Relatório de Visita & Atas (Máxima)",
    descricao:
      "Transforma áudio de visita ou reunião transcrita em relatório no padrão Máxima e em plano de ação com dono e prazo.",
    front: "interna",
    minNivelPermissao: 1,
    defaultModel: MODEL_EXECUTOR,
    deterministicToolIds: ["avaliarDesvioMeta"],
    requiredExternalCapabilities: ["central_maxima_relatorios", "maxsync_indicadores_fazenda"],
    requiresCrossModelAudit: false,
    requiresHitl: false,
    irreversibleAction: null,
    pop: "relatorio-visita-plano-acao",
    pastaPop: "interna/consultoria",
  },
  [CANONICAL_AGENT_IDS.MAX_COMUNICACAO_RESULTADO]: {
    nome: "Comunicação de Resultado & PNL (Máxima)",
    descricao:
      "Prepara a conversa de resultado com o dono (perfil comportamental, escada de valor, objeções) e a mensagem certa para cada nível.",
    front: "interna",
    minNivelPermissao: 1,
    defaultModel: MODEL_EXECUTOR,
    deterministicToolIds: [],
    requiredExternalCapabilities: ["central_maxima_relatorios"],
    requiresCrossModelAudit: false,
    requiresHitl: false,
    irreversibleAction: null,
    pop: "comunicacao-resultado-dono",
    pastaPop: "interna/consultoria",
  },
  [CANONICAL_AGENT_IDS.MAX_MARKETING_CONTEUDO]: {
    nome: "Conteúdo & Campanhas (Máxima)",
    descricao:
      "Calendário editorial, conteúdo técnico, cases de resultado (com autorização do cliente) e campanhas. Publicação só com aprovação humana.",
    front: "interna",
    minNivelPermissao: 1,
    defaultModel: MODEL_EXECUTOR,
    deterministicToolIds: [],
    requiredExternalCapabilities: ["calendario_editorial_campanhas", "canais_publicacao_marketing"],
    requiresCrossModelAudit: false,
    requiresHitl: true,
    irreversibleAction: "publicacao_marketing",
    pop: "conteudo-campanhas-marketing",
    pastaPop: "interna/marketing",
  },
  [CANONICAL_AGENT_IDS.MAX_INTELIGENCIA_MERCADO]: {
    nome: "Inteligência de Mercado (Máxima)",
    descricao:
      "Leitura do mercado do boi, da reposição, dos insumos e do câmbio, com fonte e data, para comercial, consultoria e conteúdo.",
    front: "interna",
    minNivelPermissao: 0,
    defaultModel: MODEL_EXECUTOR,
    deterministicToolIds: ["calcularResultadoPorCabeca"],
    requiredExternalCapabilities: ["mercado_arroba_insumos", "cambio_ptax_mercado"],
    requiresCrossModelAudit: false,
    requiresHitl: false,
    irreversibleAction: null,
    pop: "leitura-mercado-pecuario",
    pastaPop: "interna/marketing",
  },
  [CANONICAL_AGENT_IDS.MAX_SUCESSO_CLIENTE]: {
    nome: "Sucesso do Cliente (Máxima)",
    descricao:
      "Saúde da carteira: engajamento, uso da IA, satisfação, risco de perda e treinamento dos usuários do cliente.",
    front: "interna",
    minNivelPermissao: 1,
    defaultModel: MODEL_EXECUTOR,
    deterministicToolIds: [],
    requiredExternalCapabilities: ["crm_clientes_carteira", "central_maxima_visitas"],
    requiresCrossModelAudit: false,
    requiresHitl: false,
    irreversibleAction: null,
    pop: "saude-carteira-clientes",
    pastaPop: "interna/experiencia",
  },
  [CANONICAL_AGENT_IDS.MAX_INTEGRACOES_DADOS]: {
    nome: "Integrações & Fontes de Dados (Máxima)",
    descricao:
      "Mapa das fontes de dados de cada cliente, acessos que faltam, qualidade do dado e pedido de nova integração ou novo agente.",
    front: "interna",
    minNivelPermissao: 2,
    defaultModel: MODEL_EXECUTOR,
    deterministicToolIds: [],
    requiredExternalCapabilities: [],
    requiresCrossModelAudit: false,
    requiresHitl: false,
    irreversibleAction: null,
    pop: "mapa-fontes-dados-cliente",
    pastaPop: "interna/experiencia",
  },
  [CANONICAL_AGENT_IDS.FAZENDA_PDCA_RESULTADO]: {
    nome: "PDCA & Resultado da Fazenda",
    descricao:
      "Resultado do mês previsto × ocorrido (DRE, EBITDA, lucro/ha, custo da @), investigação de causa e plano de ação.",
    front: "cliente",
    minNivelPermissao: 2,
    defaultModel: MODEL_EXECUTOR,
    deterministicToolIds: ["avaliarDesvioMeta", "compararPrevistoOcorrido", "calcularDreGerencial", "calcularCustoArroba", "calcularGMD", "calcularGanhoCarcaca"],
    requiredExternalCapabilities: ["maxsync_indicadores_fazenda", "erp_fazenda_financeiro_leitura", "central_maxima_planejamento"],
    requiresCrossModelAudit: true,
    requiresHitl: false,
    irreversibleAction: null,
    pop: "fechamento-mensal-pdca",
    pastaPop: "fazenda/resultado",
  },
  [CANONICAL_AGENT_IDS.FAZENDA_COMPRA_VENDA_GADO]: {
    nome: "Compra & Venda de Gado",
    descricao:
      "Análise de compra de reposição (ágio, custo final, saldo por cabeça, preço de equilíbrio) e do momento de venda.",
    front: "cliente",
    minNivelPermissao: 2,
    defaultModel: MODEL_EXECUTOR,
    deterministicToolIds: ["calcularResultadoPorCabeca", "simularCenarioPecuario", "calcularGanhoCarcaca"],
    requiredExternalCapabilities: ["mercado_arroba_insumos", "maxsync_indicadores_fazenda"],
    requiresCrossModelAudit: false,
    requiresHitl: false,
    irreversibleAction: null,
    pop: "analise-compra-venda-gado",
    pastaPop: "fazenda/resultado",
  },
  [CANONICAL_AGENT_IDS.FAZENDA_QUESTIONADOR]: {
    nome: "Questionador da Fazenda",
    descricao:
      "Questiona decisões, relatórios e dietas no contexto real (mercado, logística, caixa, risco) com número de ferramenta. Anti-bajulação.",
    front: "cliente",
    minNivelPermissao: 1,
    defaultModel: MODEL_EXECUTOR,
    deterministicToolIds: ["simularCenarioPecuario", "calcularCustoArroba", "calcularResultadoPorCabeca", "calcularCustoDieta", "avaliarDesvioMeta"],
    requiredExternalCapabilities: ["maxsync_indicadores_fazenda", "erp_fazenda_financeiro_leitura", "mercado_arroba_insumos"],
    requiresCrossModelAudit: true,
    requiresHitl: false,
    irreversibleAction: null,
    pop: "questionador-decisoes",
    pastaPop: "fazenda/resultado",
  },
  [CANONICAL_AGENT_IDS.FAZENDA_COMUNICACAO_EQUIPE]: {
    nome: "Comunicação com a Equipe da Fazenda",
    descricao:
      "Mensagens para cada nível da equipe (dono, gerente, vaqueiro), ranking e reconhecimento, cobrança humanizada conforme o perfil.",
    front: "cliente",
    minNivelPermissao: 1,
    defaultModel: MODEL_EXECUTOR,
    deterministicToolIds: [],
    requiredExternalCapabilities: [],
    requiresCrossModelAudit: false,
    requiresHitl: false,
    irreversibleAction: null,
    pop: "comunicacao-equipe-campo",
    pastaPop: "fazenda/resultado",
  },
  [CANONICAL_AGENT_IDS.FAZENDA_PESSOAS_ORGANOGRAMA]: {
    nome: "Pessoas & Organograma da Fazenda",
    descricao:
      "Mapa do organograma da fazenda (quem é quem, a quem responde, quem cobrar), mão de obra, folha e rotatividade.",
    front: "cliente",
    minNivelPermissao: 2,
    defaultModel: MODEL_EXECUTOR,
    deterministicToolIds: [],
    requiredExternalCapabilities: ["erp_fazenda_folha"],
    requiresCrossModelAudit: false,
    requiresHitl: false,
    irreversibleAction: null,
    pop: "organograma-mao-de-obra",
    pastaPop: "fazenda/resultado",
  },
  [CANONICAL_AGENT_IDS.FAZENDA_RECRIA_SUPLEMENTACAO]: {
    nome: "Recria, Engorda a Pasto & Suplementação",
    descricao:
      "Ganho a pasto contra a curva sazonal da fazenda (GMD/GDC), suplementação e sal (consumo g/cab/dia), abastecimento de cocho.",
    front: "cliente",
    minNivelPermissao: 1,
    defaultModel: MODEL_EXECUTOR,
    deterministicToolIds: ["calcularGMD", "calcularGanhoCarcaca", "projetarCurvaPeso", "calcularEstoqueSeguranca", "avaliarDesvioMeta"],
    requiredExternalCapabilities: ["maxsync_pastagens_lotes", "maxsync_rotas_sal_gps", "estoque_insumos_leitura"],
    requiresCrossModelAudit: false,
    requiresHitl: false,
    irreversibleAction: null,
    pop: "desempenho-recria-pasto",
    pastaPop: "fazenda/pecuaria",
  },
  [CANONICAL_AGENT_IDS.FAZENDA_CONFINAMENTO]: {
    nome: "Confinamento",
    descricao:
      "Auditoria diária do confinamento: curva de consumo (CMS), leitura de cocho, desvio de balança do trato, GMD e custo da @ produzida.",
    front: "cliente",
    minNivelPermissao: 1,
    defaultModel: MODEL_EXECUTOR,
    deterministicToolIds: ["avaliarCurvaConsumo", "validarDesvioBalanca", "calcularGMD", "calcularCustoArroba", "calcularCustoDieta", "calcularGanhoCarcaca"],
    requiredExternalCapabilities: ["maxsync_confinamento_tratos", "balanca_trato_leitura"],
    requiresCrossModelAudit: true,
    requiresHitl: false,
    irreversibleAction: null,
    pop: "auditoria-diaria-confinamento",
    pastaPop: "fazenda/pecuaria",
  },
  [CANONICAL_AGENT_IDS.FAZENDA_PASTAGEM_SOLO]: {
    nome: "Pastagem & Solo",
    descricao:
      "Farol de pastagem (altura de entrada e saída), lotação, pasto rapado, rotação, adubação e reforma.",
    front: "cliente",
    minNivelPermissao: 1,
    defaultModel: MODEL_EXECUTOR,
    deterministicToolIds: ["classificarFarolPasto"],
    requiredExternalCapabilities: ["maxsync_pastagens_lotes", "mapas_kml_areas"],
    requiresCrossModelAudit: false,
    requiresHitl: false,
    irreversibleAction: null,
    pop: "farol-pastagem-lotacao",
    pastaPop: "fazenda/pecuaria",
  },
  [CANONICAL_AGENT_IDS.FAZENDA_SANIDADE_REBANHO]: {
    nome: "Sanidade & Mortalidade",
    descricao:
      "Plano sanitário por carimbo (faixa de peso), vacinação e vermifugação, mortalidade contra a meta e investigação de causa de morte.",
    front: "cliente",
    minNivelPermissao: 1,
    defaultModel: MODEL_EXECUTOR,
    deterministicToolIds: ["calcularIndicadoresRebanho", "avaliarDesvioMeta"],
    requiredExternalCapabilities: ["maxsync_manejo_sanitario", "maxsync_rebanho_inventario"],
    requiresCrossModelAudit: false,
    requiresHitl: false,
    irreversibleAction: null,
    pop: "sanidade-mortalidade",
    pastaPop: "fazenda/pecuaria",
  },
  [CANONICAL_AGENT_IDS.FAZENDA_REBANHO_EVOLUCAO]: {
    nome: "Evolução de Rebanho & Pesagens",
    descricao:
      "Inventário e conferência de rebanho, desfrute, pesagens contra a curva planejada, plano tático por pasto e lote, rastreabilidade.",
    front: "cliente",
    minNivelPermissao: 1,
    defaultModel: MODEL_EXECUTOR,
    deterministicToolIds: ["calcularIndicadoresRebanho", "projetarCurvaPeso", "calcularGMD"],
    requiredExternalCapabilities: ["maxsync_rebanho_inventario", "maxsync_pesagens"],
    requiresCrossModelAudit: false,
    requiresHitl: false,
    irreversibleAction: null,
    pop: "evolucao-rebanho-pesagens",
    pastaPop: "fazenda/pecuaria",
  },
  [CANONICAL_AGENT_IDS.FAZENDA_CAMPO_ROTINA]: {
    nome: "Rotina & Lançamentos de Campo",
    descricao:
      "Lançamentos de campo pelo WhatsApp (áudio, foto, GPS), checklist do dia, evidências e cobrança da rotina.",
    front: "cliente",
    minNivelPermissao: 1,
    defaultModel: MODEL_EXECUTOR,
    deterministicToolIds: ["validarDesvioBalanca"],
    requiredExternalCapabilities: ["maxsync_manejo_escrita", "erp_fazenda_apontamentos"],
    requiresCrossModelAudit: false,
    requiresHitl: false,
    irreversibleAction: null,
    pop: "lancamentos-rotina-campo",
    pastaPop: "fazenda/pecuaria",
  },
  [CANONICAL_AGENT_IDS.FAZENDA_CONTROLADORIA_MATRICIAL]: {
    nome: "Controladoria & Caixa da Fazenda",
    descricao:
      "Caixa da fazenda contra o orçado, contas, classificação por centro de custo (rateio matricial) e DRE ocorrido/rateado.",
    front: "cliente",
    minNivelPermissao: 2,
    defaultModel: MODEL_EXECUTOR,
    deterministicToolIds: ["ratearPlanoMatricial", "calcularDreGerencial", "compararPrevistoOcorrido"],
    requiredExternalCapabilities: ["open_finance_extratos", "open_finance_iniciacao_pagamento", "ingestao_extrato_ofx_pdf", "erp_fazenda_financeiro_leitura"],
    requiresCrossModelAudit: true,
    requiresHitl: true,
    irreversibleAction: "pagamento_bancario",
    pop: "controladoria-financeira-fazenda",
    pastaPop: "fazenda/adm-financeiro",
  },
  [CANONICAL_AGENT_IDS.FAZENDA_COMPRAS_COTACOES]: {
    nome: "Compras & Cotações da Fazenda",
    descricao:
      "Cotação de insumos com fornecedores, comparação de propostas e pedido de compra. Fechamento só com aprovação humana.",
    front: "cliente",
    minNivelPermissao: 2,
    defaultModel: MODEL_EXECUTOR,
    deterministicToolIds: ["calcularEstoqueSeguranca"],
    requiredExternalCapabilities: ["erp_fazenda_compras", "fornecedores_cotacao"],
    requiresCrossModelAudit: false,
    requiresHitl: true,
    irreversibleAction: "fechamento_compra",
    pop: "compras-cotacoes-fazenda",
    pastaPop: "fazenda/adm-financeiro",
  },
  [CANONICAL_AGENT_IDS.FAZENDA_ESTOQUE_RECEBIMENTO]: {
    nome: "Estoque & Recebimento de Insumos",
    descricao:
      "Recebimento de NF e pesagem na chegada, estoque do almoxarifado e da fábrica de ração, estoque de segurança.",
    front: "cliente",
    minNivelPermissao: 1,
    defaultModel: MODEL_EXECUTOR,
    deterministicToolIds: ["calcularEstoqueSeguranca", "validarDesvioBalanca"],
    requiredExternalCapabilities: ["ingestao_nf_xml_foto", "erp_fazenda_estoque_escrita"],
    requiresCrossModelAudit: false,
    requiresHitl: false,
    irreversibleAction: null,
    pop: "recebimento-estoque-insumos",
    pastaPop: "fazenda/adm-financeiro",
  },
  [CANONICAL_AGENT_IDS.FAZENDA_MAQUINAS_BENFEITORIAS]: {
    nome: "Máquinas, Diesel & Benfeitorias",
    descricao:
      "Consumo de diesel, horas-máquina, manutenção preventiva e corretiva, custo de máquinas e benfeitorias (cerca, água, curral).",
    front: "cliente",
    minNivelPermissao: 1,
    defaultModel: MODEL_EXECUTOR,
    deterministicToolIds: ["compararPrevistoOcorrido"],
    requiredExternalCapabilities: ["erp_fazenda_maquinas_abastecimento"],
    requiresCrossModelAudit: false,
    requiresHitl: false,
    irreversibleAction: null,
    pop: "maquinas-diesel-manutencao",
    pastaPop: "fazenda/adm-financeiro",
  },
  [CANONICAL_AGENT_IDS.PONTE_REPOSICAO_PEDIDO]: {
    nome: "Reposição & Pedido B2B",
    descricao:
      "Previsão de reposição pelo consumo e estoque da fazenda, pré-pedido à Máxima e confirmação com dupla aprovação humana.",
    front: "ponte_b2b",
    minNivelPermissao: 1,
    defaultModel: MODEL_EXECUTOR,
    deterministicToolIds: ["calcularEstoqueSeguranca"],
    requiredExternalCapabilities: ["estoque_insumos_leitura", "erp_maxima_comercial_cotacao", "erp_maxima_pedidos_b2b"],
    requiresCrossModelAudit: true,
    requiresHitl: true,
    irreversibleAction: "confirmacao_pedido_b2b",
    pop: "reposicao-nucleo-pedido-b2b",
    pastaPop: "ponte/comercial",
  },
  [CANONICAL_AGENT_IDS.PONTE_RASTREIO_NF]: {
    nome: "Rastreio de Carga, NF & Boleto",
    descricao:
      "Onde está a carga, previsão de chegada, NF e boleto do pedido para a fazenda provisionar o pagamento.",
    front: "ponte_b2b",
    minNivelPermissao: 0,
    defaultModel: MODEL_EXECUTOR,
    deterministicToolIds: [],
    requiredExternalCapabilities: ["erp_expedicao_carregamento", "erp_faturamento_nf", "erp_fazenda_contas_pagar_provisao"],
    requiresCrossModelAudit: false,
    requiresHitl: false,
    irreversibleAction: null,
    pop: "rastreio-carga-entrega-nf",
    pastaPop: "ponte/comercial",
  },
};

const TIER_0_IDS: readonly string[] = [
  CANONICAL_AGENT_IDS.ORQUESTRADOR,
  CANONICAL_AGENT_IDS.AUDITOR_CROSS_MODEL,
  CANONICAL_AGENT_IDS.ARQUITETO_AGENTES,
];

const DIRECTOR_IDS: readonly string[] = Object.keys(DIRECTOR_TO_SUBORDINATES);

export function skillIdDoAgente(agentId: string): string {
  return AGENT_METADATA[agentId as CanonicalAgentId]?.pop ?? `pop-${agentId}`;
}

export function caminhoSkillDoAgente(agentId: string): string {
  const meta = AGENT_METADATA[agentId as CanonicalAgentId];
  if (!meta?.pop || !meta.pastaPop) return `sops/${agentId}/SKILL.md`;
  return `sops/${meta.pastaPop}/${meta.pop}/SKILL.md`;
}

function directorDoSubagente(agentId: string): string | null {
  for (const [directorId, subordinateIds] of Object.entries(DIRECTOR_TO_SUBORDINATES)) {
    if (subordinateIds.includes(agentId)) return directorId;
  }
  return null;
}

function tierDoAgente(agentId: string): AgentTier {
  if (TIER_0_IDS.includes(agentId)) return 0;
  if (DIRECTOR_IDS.includes(agentId)) return 1;
  return 2;
}

function construirAgentesPreview(): AgentDefinition[] {
  return Object.values(CANONICAL_AGENT_IDS).map((agentId) => {
    const meta = AGENT_METADATA[agentId];
    const tier = tierDoAgente(agentId);
    const parentDirectorId = tier === 2 ? directorDoSubagente(agentId) : null;
    const subordinateIds =
      tier === 1 ? [...(DIRECTOR_TO_SUBORDINATES[agentId] ?? [])] : [];
    const skillIds = tier === 2 ? [skillIdDoAgente(agentId)] : [];
    const agent: AgentDefinition = {
      id: agentId,
      nome: meta.nome,
      tier,
      front: meta.front,
      parentDirectorId,
      subordinateIds,
      descricao: meta.descricao,
      minNivelPermissao: meta.minNivelPermissao,
      defaultModel: meta.defaultModel,
      deterministicToolIds: [...meta.deterministicToolIds],
      requiredExternalCapabilities: [...meta.requiredExternalCapabilities],
      skillIds,
      requiresCrossModelAudit: meta.requiresCrossModelAudit,
      hasIrreversibleActions: meta.irreversibleAction !== null,
      status: "ativo",
    };
    if (meta.requiresCrossModelAudit) {
      agent.auditorModel = MODEL_AUDITOR;
    }
    return agent;
  });
}

export const PREVIEW_AGENTS: AgentDefinition[] = construirAgentesPreview();
export const PREVIEW_AGENT_BY_ID: Record<string, AgentDefinition> = Object.fromEntries(
  PREVIEW_AGENTS.map((agent) => [agent.id, agent]),
);

export function getNomeAgente(agentId: string): string {
  return PREVIEW_AGENT_BY_ID[agentId]?.nome ?? agentId;
}

function construirSkillPop(agent: AgentDefinition): SkillPopDocument {
  const meta = AGENT_METADATA[agent.id as CanonicalAgentId];
  const directorId = agent.parentDirectorId ?? "estrutural";
  const ferramentasTexto =
    meta.deterministicToolIds.length > 0
      ? meta.deterministicToolIds.join(", ")
      : "nenhuma Ferramenta Determinística obrigatória neste POP";
  const instrucoes = [
    `# ${meta.nome}`,
    "",
    "## Objetivo",
    meta.descricao,
    "",
    "## Metodologia obrigatória",
    "1. Confirmar no RequestContext a Organização, a Unidade, o Papel, o Nível de Permissão e a Carteira aplicável.",
    "2. Consultar exclusivamente as Ferramentas Externas concedidas para a Organização e o agente; se faltar concessão, responder FERRAMENTA_NAO_CONCEDIDA sem inventar dados.",
    `3. Acionar as Ferramentas Determinísticas obrigatórias: ${ferramentasTexto}.`,
    meta.requiresCrossModelAudit
      ? "4. Encaminhar o resultado à Auditoria Cross-Model independente antes de qualquer resposta com efeito operacional."
      : "4. Registrar premissas e fontes no contexto da resposta.",
    meta.requiresHitl
      ? "5. Toda Ação Irreversível ou escrita exige Aprovação Humana de Nível de Permissão autorizado; nunca executar autonomamente."
      : "5. Nunca executar Ações Irreversíveis sem Aprovação Humana.",
    "",
    "## Limites",
    "- Não copiar dados transacionais para a Memória de Contexto e Decisões.",
    "- Seguir o vocabulário canônico do GLOSSARY.md em toda comunicação.",
  ].join("\n");

  return {
    frontmatter: {
      name: skillIdDoAgente(agent.id),
      description: meta.descricao,
      agentId: agent.id,
      directorId,
      front: meta.front,
      minNivelPermissao: meta.minNivelPermissao,
      triggers: [meta.nome, agent.id, ...meta.deterministicToolIds.slice(0, 2)],
      requiredDeterministicTools: [...meta.deterministicToolIds],
      requiredExternalCapabilities: [...meta.requiredExternalCapabilities],
      requiresCrossModelAudit: meta.requiresCrossModelAudit,
      requiresHitl: meta.requiresHitl,
      irreversibleAction: meta.irreversibleAction,
      version: "1.0.0",
    },
    instructions: instrucoes,
    references: {
      caminhoCanonico: caminhoSkillDoAgente(agent.id),
      carregamento: "Mastra Agent Skills (progressive disclosure) · válido para a Organização via RequestContext",
    },
    source: "canonical_git",
  };
}

export const PREVIEW_SKILL_POPS: Record<string, SkillPopDocument> = Object.fromEntries(
  PREVIEW_AGENTS.filter((agent) => agent.tier === 2).map((agent) => [
    skillIdDoAgente(agent.id),
    construirSkillPop(agent),
  ]),
);

// ---------------------------------------------------------------------------
// Concessões de Ferramenta (segredos sempre mascarados — nunca texto puro)
// ---------------------------------------------------------------------------

function criarConcessao(
  id: string,
  organizationId: string,
  dados: {
    toolKey: string;
    nome: string;
    tipo: ConcessaoTipo;
    modo: ConcessaoModo;
    minNivelPermissao: NivelPermissao;
    agentId?: string | null;
    endpointUrl?: string;
    capabilities: string[];
    config: Record<string, unknown>;
  },
): ConcessaoFerramentaView {
  return {
    id,
    organizationId,
    agentId: dados.agentId ?? null,
    toolKey: dados.toolKey,
    nome: dados.nome,
    tipo: dados.tipo,
    modo: dados.modo,
    minNivelPermissao: dados.minNivelPermissao,
    ...(dados.endpointUrl ? { endpointUrl: dados.endpointUrl } : {}),
    capabilities: [...dados.capabilities],
    config: { ...dados.config },
    ativa: true,
  };
}

export const PREVIEW_CONCESSOES: Record<string, ConcessaoFerramentaView[]> = {
  [PREVIEW_ORG_MAXIMA_ID]: [
    criarConcessao(previewId(301), PREVIEW_ORG_MAXIMA_ID, {
      toolKey: "central_maxima",
      nome: "Central Máxima — Consultoria & Carteira",
      tipo: "mcp_http",
      modo: "leitura",
      minNivelPermissao: 1,
      endpointUrl: "https://mcp.central-maxima.example/v1",
      capabilities: ["carteira_consultores", "relatorios_visita", "planos_acao"],
      config: {
        transporte: "streamable_http",
        cofreRef: "vault://maxima/central-maxima",
        credencialMascarada: mascararCredencial("cm_preview_8f31c2a9"),
      },
    }),
    criarConcessao(previewId(302), PREVIEW_ORG_MAXIMA_ID, {
      toolKey: "erp_ob_financeiro",
      nome: "ERP OB — Financeiro & Controladoria",
      tipo: "mcp_http",
      modo: "leitura",
      minNivelPermissao: 3,
      agentId: CANONICAL_AGENT_IDS.MAX_CONTAS_CONCILIACAO,
      endpointUrl: "https://erp-ob.example/mcp/financeiro",
      capabilities: ["contas_pagar", "contas_receber", "extrato_bancario"],
      config: {
        transporte: "streamable_http",
        cofreRef: "vault://maxima/erp-ob-financeiro",
        credencialMascarada: mascararCredencial("erp_preview_7a9f14b2"),
      },
    }),
    criarConcessao(previewId(303), PREVIEW_ORG_MAXIMA_ID, {
      toolKey: "erp_ob_pagamentos",
      nome: "ERP OB — Pagamentos & Boletos (Escrita HITL)",
      tipo: "mcp_http",
      modo: "escrita_hitl",
      minNivelPermissao: 4,
      agentId: CANONICAL_AGENT_IDS.MAX_FATURAMENTO_BOLETOS,
      endpointUrl: "https://erp-ob.example/mcp/pagamentos",
      capabilities: ["iniciar_pagamento", "emitir_boleto", "prorrogar_boleto"],
      config: {
        transporte: "streamable_http",
        cofreRef: "vault://maxima/erp-ob-pagamentos",
        credencialMascarada: mascararCredencial("erp_preview_3c4d08e1"),
      },
    }),
    criarConcessao(previewId(304), PREVIEW_ORG_MAXIMA_ID, {
      toolKey: "pluggy_corporativo",
      nome: "Pluggy — Open Finance Corporativo",
      tipo: "open_finance_pluggy",
      modo: "leitura",
      minNivelPermissao: 3,
      agentId: CANONICAL_AGENT_IDS.MAX_CONTAS_CONCILIACAO,
      endpointUrl: "https://api.pluggy.ai",
      capabilities: ["saldos_contas", "extratos_bancarios", "iniciacao_pagamento"],
      config: {
        ambiente: "producao",
        cofreRef: "vault://maxima/pluggy-corporativo",
        credencialMascarada: mascararCredencial("pluggy_preview_94c2e6f0"),
      },
    }),
    criarConcessao(previewId(305), PREVIEW_ORG_MAXIMA_ID, {
      toolKey: "ingestao_extratos_ofx",
      nome: "Ingestão de Extratos & Notas (OFX / PDF / XLSX)",
      tipo: "ingestion_pipeline",
      modo: "leitura",
      minNivelPermissao: 1,
      capabilities: ["extrato_ofx", "nota_fiscal_pdf", "planilha_xlsx"],
      config: {
        formatosAceitos: ["OFX", "PDF", "XLSX", "XML"],
        cofreRef: "vault://maxima/ingestao-arquivos",
        credencialMascarada: mascararCredencial("ing_preview_2f5a6b7c"),
      },
    }),
    criarConcessao(previewId(306), PREVIEW_ORG_MAXIMA_ID, {
      toolKey: "crm_comercial_webhook",
      nome: "CRM Comercial — Webhook de Leads",
      tipo: "rest_api",
      modo: "leitura",
      minNivelPermissao: 1,
      agentId: CANONICAL_AGENT_IDS.MAX_SDR_EXPANSAO,
      endpointUrl: "https://crm.maxima.example/api/v1/webhooks",
      capabilities: ["lead_criado", "qualificacao_fazenda", "territorio_expansao"],
      config: {
        metodo: "GET",
        autenticacao: "hmac",
        cofreRef: "vault://maxima/crm-webhook",
        credencialMascarada: mascararCredencial("crm_preview_5d9e1a23"),
      },
    }),
    criarConcessao(previewId(307), PREVIEW_ORG_MAXIMA_ID, {
      toolKey: "deterministicas_maxima",
      nome: "Ferramentas Determinísticas Máxima",
      tipo: "deterministic",
      modo: "leitura",
      minNivelPermissao: 0,
      capabilities: [
        "calcularGMD",
        "calcularCustoArroba",
        "avaliarCurvaConsumo",
        "validarDesvioBalanca",
        "classificarFarolPasto",
        "calcularEstoqueSeguranca",
        "ratearPlanoMatricial",
        "compararPrevistoOcorrido",
        "calcularMargemProposta",
        "calcularImpactoCambialCompra",
        "simularCenarioPecuario",
      ],
      config: {
        origem: "packages/deterministic-tools",
        credencialMascarada: "Sem credencial — funções puras em código",
      },
    }),
  ],
  [PREVIEW_ORG_SANTA_CLARA_ID]: [
    criarConcessao(previewId(311), PREVIEW_ORG_SANTA_CLARA_ID, {
      toolKey: "maxsync_rebanho",
      nome: "MaxSync — Rebanho, Pesagens & Curral",
      tipo: "mcp_http",
      modo: "leitura",
      minNivelPermissao: 1,
      endpointUrl: "https://mcp.maxsync.example/santa-clara",
      capabilities: ["rebanho", "pesagens", "lotes_confinamento", "estoque_sal"],
      config: {
        transporte: "streamable_http",
        cofreRef: "vault://santa-clara/maxsync",
        credencialMascarada: mascararCredencial("mxs_preview_61a0f8d2"),
      },
    }),
    criarConcessao(previewId(312), PREVIEW_ORG_SANTA_CLARA_ID, {
      toolKey: "pluggy_fazenda",
      nome: "Pluggy — Open Finance da Fazenda",
      tipo: "open_finance_pluggy",
      modo: "leitura",
      minNivelPermissao: 4,
      agentId: CANONICAL_AGENT_IDS.FAZENDA_CONTROLADORIA_MATRICIAL,
      endpointUrl: "https://api.pluggy.ai",
      capabilities: ["contas_bancarias", "extratos_12m", "iniciacao_pagamento"],
      config: {
        ambiente: "producao",
        cofreRef: "vault://santa-clara/pluggy",
        credencialMascarada: mascararCredencial("plg_preview_48b7e2c1"),
      },
    }),
    criarConcessao(previewId(313), PREVIEW_ORG_SANTA_CLARA_ID, {
      toolKey: "farmtell_campo",
      nome: "FarmTell — Registros de Campo & Pastagem",
      tipo: "rest_api",
      modo: "leitura",
      minNivelPermissao: 2,
      agentId: CANONICAL_AGENT_IDS.FAZENDA_CAMPO_ROTINA,
      endpointUrl: "https://api.farmtell.example/v2",
      capabilities: ["registros_campo", "medicacao", "pastagem", "manutencao_cerca"],
      config: {
        metodo: "GET",
        autenticacao: "bearer",
        cofreRef: "vault://santa-clara/farmtell",
        credencialMascarada: mascararCredencial("fmt_preview_9e0a3f45"),
      },
    }),
    criarConcessao(previewId(314), PREVIEW_ORG_SANTA_CLARA_ID, {
      toolKey: "ingestao_planilhas_fazenda",
      nome: "Ingestão de Planilhas & Notas da Fazenda",
      tipo: "ingestion_pipeline",
      modo: "leitura",
      minNivelPermissao: 1,
      capabilities: ["xlsx", "pdf_nota_fiscal", "ofx"],
      config: {
        formatosAceitos: ["XLSX", "PDF", "OFX", "XML"],
        cofreRef: "vault://santa-clara/ingestao",
        credencialMascarada: mascararCredencial("ing_preview_a71c4d92"),
      },
    }),
    criarConcessao(previewId(315), PREVIEW_ORG_SANTA_CLARA_ID, {
      toolKey: "maxsync_compras",
      nome: "MaxSync — Pedidos de Compra (Escrita HITL)",
      tipo: "mcp_http",
      modo: "escrita_hitl",
      minNivelPermissao: 4,
      agentId: CANONICAL_AGENT_IDS.FAZENDA_COMPRAS_COTACOES,
      endpointUrl: "https://mcp.maxsync.example/santa-clara/compras",
      capabilities: ["emitir_pedido_compra", "cadastrar_fornecedor", "entregas_parciais"],
      config: {
        transporte: "streamable_http",
        cofreRef: "vault://santa-clara/maxsync-compras",
        credencialMascarada: mascararCredencial("mxs_preview_b3d85e10"),
      },
    }),
  ],
  [PREVIEW_ORG_BOA_ESPERANCA_ID]: [
    criarConcessao(previewId(321), PREVIEW_ORG_BOA_ESPERANCA_ID, {
      toolKey: "maxsync_boa_esperanca",
      nome: "MaxSync — Estoque & Rebanho Boa Esperança",
      tipo: "mcp_http",
      modo: "leitura",
      minNivelPermissao: 1,
      endpointUrl: "https://mcp.maxsync.example/boa-esperanca",
      capabilities: ["estoque_nucleo", "rebanho", "pesagens"],
      config: {
        transporte: "streamable_http",
        cofreRef: "vault://boa-esperanca/maxsync",
        credencialMascarada: mascararCredencial("mxs_preview_7c2e4a90"),
      },
    }),
    criarConcessao(previewId(322), PREVIEW_ORG_BOA_ESPERANCA_ID, {
      toolKey: "estoque_nf_xml",
      nome: "Recebimento de NF por XML/Foto",
      tipo: "ingestion_pipeline",
      modo: "escrita_hitl",
      minNivelPermissao: 2,
      agentId: CANONICAL_AGENT_IDS.FAZENDA_ESTOQUE_RECEBIMENTO,
      capabilities: ["leitura_xml_nf", "conferencia_foto", "lancamento_recebimento"],
      config: {
        formatosAceitos: ["XML", "JPG", "PNG"],
        cofreRef: "vault://boa-esperanca/recebimento",
        credencialMascarada: mascararCredencial("nfx_preview_0b6f2c84"),
      },
    }),
    criarConcessao(previewId(323), PREVIEW_ORG_BOA_ESPERANCA_ID, {
      toolKey: "catalogo_nucleos_maxima",
      nome: "Catálogo de Núcleos Máxima (Ponte B2B)",
      tipo: "rest_api",
      modo: "leitura",
      minNivelPermissao: 2,
      agentId: CANONICAL_AGENT_IDS.PONTE_REPOSICAO_PEDIDO,
      endpointUrl: "https://catalogo.maxima.example/api/v1/nucleos",
      capabilities: ["catalogo_nucleos", "preco_vigente", "prazo_entrega"],
      config: {
        metodo: "GET",
        cofreRef: "vault://boa-esperanca/catalogo-maxima",
        credencialMascarada: mascararCredencial("cat_preview_f519d0a7"),
      },
    }),
  ],
  [PREVIEW_ORG_ALTO_CERRADO_ID]: [
    criarConcessao(previewId(331), PREVIEW_ORG_ALTO_CERRADO_ID, {
      toolKey: "erp_cafe_ob",
      nome: "ERP OB — Financeiro Café Alto Cerrado",
      tipo: "mcp_http",
      modo: "leitura",
      minNivelPermissao: 2,
      endpointUrl: "https://erp-ob.example/mcp/alto-cerrado",
      capabilities: ["contas_pagar", "contas_receber", "centros_custo"],
      config: {
        transporte: "streamable_http",
        cofreRef: "vault://alto-cerrado/erp-ob",
        credencialMascarada: mascararCredencial("erp_preview_9a1c3e20"),
      },
    }),
    criarConcessao(previewId(332), PREVIEW_ORG_ALTO_CERRADO_ID, {
      toolKey: "ingestao_colheita_planilhas",
      nome: "Ingestão de Colheita & Beneficiamento",
      tipo: "ingestion_pipeline",
      modo: "leitura",
      minNivelPermissao: 1,
      capabilities: ["xlsx", "xml_fiscal", "pdf_relatorio"],
      config: {
        formatosAceitos: ["XLSX", "XML", "PDF"],
        cofreRef: "vault://alto-cerrado/ingestao",
        credencialMascarada: mascararCredencial("ing_preview_3d7f8b11"),
      },
    }),
    criarConcessao(previewId(333), PREVIEW_ORG_ALTO_CERRADO_ID, {
      toolKey: "erp_cafe_pagamentos",
      nome: "ERP OB — Fechamento & Pagamentos (Escrita HITL)",
      tipo: "mcp_http",
      modo: "escrita_hitl",
      minNivelPermissao: 4,
      endpointUrl: "https://erp-ob.example/mcp/alto-cerrado/pagamentos",
      capabilities: ["fechamento_compra", "pagamento_bancario", "emissao_fiscal"],
      config: {
        transporte: "streamable_http",
        cofreRef: "vault://alto-cerrado/erp-pagamentos",
        credencialMascarada: mascararCredencial("erp_preview_5f0b2d67"),
      },
    }),
  ],
};

export function getPreviewConcessoes(organizationId: string): ConcessaoFerramentaView[] {
  return PREVIEW_CONCESSOES[organizationId] ?? [];
}

// ---------------------------------------------------------------------------
// WhatsApp / WAHA Plus (GOWS)
// ---------------------------------------------------------------------------

interface SessaoSeed {
  id: string;
  organizationId: string;
  sessionName: string;
  riskProfile: WahaSession["riskProfile"];
  status: WahaSession["status"];
  phoneNumber: string | null;
  queueDepth: number;
  sentLastHour: number;
  ultimoPing: string | null;
}

const PACING_PADRAO: Record<WahaSession["riskProfile"], { pacingMs: number; hourlyLimit: number }> = {
  internal: { pacingMs: 1800, hourlyLimit: 120 },
  farm: { pacingMs: 2600, hourlyLimit: 90 },
  commercial: { pacingMs: 3200, hourlyLimit: 60 },
};

function criarSessao(seed: SessaoSeed): WahaSession {
  const pacing = PACING_PADRAO[seed.riskProfile];
  const sessao: WahaSession = {
    id: seed.id,
    organizationId: seed.organizationId,
    sessionName: seed.sessionName,
    riskProfile: seed.riskProfile,
    status: seed.status,
    engine: "GOWS",
    phoneNumber: seed.phoneNumber,
    queueDepth: seed.queueDepth,
    pacingMs: pacing.pacingMs,
    sentLastHour: seed.sentLastHour,
    hourlyLimit: pacing.hourlyLimit,
    ultimoPing: seed.ultimoPing,
  };
  if (seed.status === "SCAN_QR_CODE") {
    sessao.qrPayload = gerarQrPayloadPreview(seed.sessionName);
  }
  return sessao;
}

export const PREVIEW_SESSOES_WAHA: Record<string, WahaSession[]> = {
  [PREVIEW_ORG_MAXIMA_ID]: [
    criarSessao({
      id: previewId(501),
      organizationId: PREVIEW_ORG_MAXIMA_ID,
      sessionName: "maxima-interna",
      riskProfile: "internal",
      status: "WORKING",
      phoneNumber: "+55 65 99612-4401",
      queueDepth: 2,
      sentLastHour: 46,
      ultimoPing: "2026-12-17T13:42:10.000Z",
    }),
    criarSessao({
      id: previewId(502),
      organizationId: PREVIEW_ORG_MAXIMA_ID,
      sessionName: "maxima-fazendas",
      riskProfile: "farm",
      status: "SCAN_QR_CODE",
      phoneNumber: null,
      queueDepth: 7,
      sentLastHour: 0,
      ultimoPing: "2026-12-17T13:38:05.000Z",
    }),
    criarSessao({
      id: previewId(503),
      organizationId: PREVIEW_ORG_MAXIMA_ID,
      sessionName: "maxima-comercial",
      riskProfile: "commercial",
      status: "WORKING",
      phoneNumber: "+55 65 99612-4403",
      queueDepth: 1,
      sentLastHour: 18,
      ultimoPing: "2026-12-17T13:41:54.000Z",
    }),
  ],
  [PREVIEW_ORG_SANTA_CLARA_ID]: [
    criarSessao({
      id: previewId(511),
      organizationId: PREVIEW_ORG_SANTA_CLARA_ID,
      sessionName: "santa-clara-interna",
      riskProfile: "internal",
      status: "STOPPED",
      phoneNumber: null,
      queueDepth: 0,
      sentLastHour: 0,
      ultimoPing: "2026-12-16T21:10:00.000Z",
    }),
    criarSessao({
      id: previewId(512),
      organizationId: PREVIEW_ORG_SANTA_CLARA_ID,
      sessionName: "santa-clara-fazenda",
      riskProfile: "farm",
      status: "WORKING",
      phoneNumber: "+55 66 99840-1277",
      queueDepth: 3,
      sentLastHour: 24,
      ultimoPing: "2026-12-17T13:43:20.000Z",
    }),
    criarSessao({
      id: previewId(513),
      organizationId: PREVIEW_ORG_SANTA_CLARA_ID,
      sessionName: "santa-clara-comercial",
      riskProfile: "commercial",
      status: "WORKING",
      phoneNumber: "+55 66 99840-1278",
      queueDepth: 0,
      sentLastHour: 9,
      ultimoPing: "2026-12-17T13:39:48.000Z",
    }),
  ],
  [PREVIEW_ORG_BOA_ESPERANCA_ID]: [
    criarSessao({
      id: previewId(521),
      organizationId: PREVIEW_ORG_BOA_ESPERANCA_ID,
      sessionName: "boa-esperanca-interna",
      riskProfile: "internal",
      status: "STOPPED",
      phoneNumber: null,
      queueDepth: 0,
      sentLastHour: 0,
      ultimoPing: "2026-12-15T18:02:00.000Z",
    }),
    criarSessao({
      id: previewId(522),
      organizationId: PREVIEW_ORG_BOA_ESPERANCA_ID,
      sessionName: "boa-esperanca-fazenda",
      riskProfile: "farm",
      status: "WORKING",
      phoneNumber: "+55 67 99125-8034",
      queueDepth: 1,
      sentLastHour: 31,
      ultimoPing: "2026-12-17T13:44:05.000Z",
    }),
    criarSessao({
      id: previewId(523),
      organizationId: PREVIEW_ORG_BOA_ESPERANCA_ID,
      sessionName: "boa-esperanca-comercial",
      riskProfile: "commercial",
      status: "STARTING",
      phoneNumber: null,
      queueDepth: 0,
      sentLastHour: 0,
      ultimoPing: "2026-12-17T13:44:52.000Z",
    }),
  ],
  [PREVIEW_ORG_ALTO_CERRADO_ID]: [
    criarSessao({
      id: previewId(531),
      organizationId: PREVIEW_ORG_ALTO_CERRADO_ID,
      sessionName: "alto-cerrado-interna",
      riskProfile: "internal",
      status: "STOPPED",
      phoneNumber: null,
      queueDepth: 0,
      sentLastHour: 0,
      ultimoPing: "2026-12-14T17:30:00.000Z",
    }),
    criarSessao({
      id: previewId(532),
      organizationId: PREVIEW_ORG_ALTO_CERRADO_ID,
      sessionName: "alto-cerrado-fazenda",
      riskProfile: "farm",
      status: "WORKING",
      phoneNumber: "+55 75 99911-2640",
      queueDepth: 2,
      sentLastHour: 15,
      ultimoPing: "2026-12-17T13:42:38.000Z",
    }),
    criarSessao({
      id: previewId(533),
      organizationId: PREVIEW_ORG_ALTO_CERRADO_ID,
      sessionName: "alto-cerrado-comercial",
      riskProfile: "commercial",
      status: "STOPPED",
      phoneNumber: null,
      queueDepth: 0,
      sentLastHour: 0,
      ultimoPing: "2026-12-16T11:55:00.000Z",
    }),
  ],
};

export function getPreviewSessoesWaha(organizationId: string): WahaSession[] {
  return PREVIEW_SESSOES_WAHA[organizationId] ?? [];
}

// ---------------------------------------------------------------------------
// Telas Vermelhas & Aprovações Humanas
// ---------------------------------------------------------------------------

export const PREVIEW_TELAS_VERMELHAS: Record<string, TelaVermelha[]> = {
  [PREVIEW_ORG_MAXIMA_ID]: [
    {
      id: previewId(401),
      organizationId: PREVIEW_ORG_MAXIMA_ID,
      workflowRunId: "wf-pagamento-2026-0412",
      agentId: CANONICAL_AGENT_IDS.MAX_CONTAS_CONCILIACAO,
      sopId: skillIdDoAgente(CANONICAL_AGENT_IDS.MAX_CONTAS_CONCILIACAO),
      motivo: "acao_irreversivel_hitl",
      acaoIrreversivel: "pagamento_bancario",
      resumo: "Aprovar pagamento bancário de fornecedor — R$ 84.320,00 (vence hoje)",
      payloadExecutor: {
        acao: "pagamento_bancario",
        fornecedor: "Nutrição Forte Ltda.",
        cnpj: "12.345.678/0001-90",
        valorCentavos: 8432000,
        moeda: "BRL",
        vencimento: "2026-12-17",
        contaOrigem: "Banco Safra •••• 2481",
        linhaDigitavel: "34191.79001 01043.510047 91020.150008 5 10000008432000",
        solicitadoPor: "max-contas-conciliacao",
      },
      parecerAuditor:
        "Sem divergência numérica em relação ao extrato e à NF 44821. O pagamento consta no fluxo de contas a pagar; porém é uma Ação Irreversível e exige Aprovação Humana de Nível 4 antes da execução.",
      status: "aberta",
      requiredApprovers: 1,
      minNivelAprovador: 4,
      aprovacoes: [],
      criadoEm: "2026-12-17T12:58:00.000Z",
    },
    {
      id: previewId(402),
      organizationId: PREVIEW_ORG_MAXIMA_ID,
      workflowRunId: "wf-proposta-2026-0187",
      agentId: CANONICAL_AGENT_IDS.MAX_PROPOSTA_MARGEM,
      sopId: skillIdDoAgente(CANONICAL_AGENT_IDS.MAX_PROPOSTA_MARGEM),
      motivo: "divergencia_cross_model",
      acaoIrreversivel: null,
      resumo: "Divergência cross-model na margem da proposta — Grupo Pecuário Santa Clara",
      payloadExecutor: {
        propostaId: "PROP-2026-0187",
        cliente: "Grupo Pecuário Santa Clara",
        toneladas: 42,
        precoPorTonelada: 4180,
        custoPorTonelada: 3650,
        margemDeclaradaExecutorPercentual: 12.7,
        margemMinimaMetodologiaPercentual: 18.0,
        descontoSolicitadoPercentual: 6.0,
        ferramentaDeterministica: "calcularMargemProposta",
      },
      parecerAuditor:
        "DIVERGÊNCIA DETECTADA: o Executor declarou margem de 12,7%, porém, recalculando a partir do custo real de formulação (R$ 3.650/t) e do preço com desconto (R$ 4.180/t), a margem é 12,68% e já viola a margem mínima de 18,0%. Bloquear o envio e manter a Tela Vermelha aberta.",
      status: "aberta",
      requiredApprovers: 1,
      minNivelAprovador: 4,
      aprovacoes: [],
      criadoEm: "2026-12-17T12:14:00.000Z",
    },
    {
      id: previewId(403),
      organizationId: PREVIEW_ORG_MAXIMA_ID,
      workflowRunId: "wf-b2b-2026-0093",
      agentId: CANONICAL_AGENT_IDS.PONTE_REPOSICAO_PEDIDO,
      sopId: skillIdDoAgente(CANONICAL_AGENT_IDS.PONTE_REPOSICAO_PEDIDO),
      motivo: "dupla_aprovacao_b2b",
      acaoIrreversivel: "confirmacao_pedido_b2b",
      resumo: "Pré-pedido B2B de núcleo mineral — 42 t (produtor + técnico Máxima)",
      payloadExecutor: {
        prePedidoId: "B2B-2026-0093",
        organizacaoProdutor: "Fazenda Boa Esperança",
        produto: "Núcleo Mineral 80g",
        quantidadeToneladas: 42,
        coberturaEstoqueDias: 6,
        nivelSegurancaDias: 15,
        valorTotal: 175560,
        ferramentaDeterministica: "calcularEstoqueSeguranca",
      },
      parecerAuditor:
        "Estoque de segurança abaixo do mínimo (6 dias vs. 15 dias). Pré-pedido elegível. Regra B2B exige dupla Aprovação Humana: produtor e técnico/comercial Máxima, de Organizações distintas.",
      status: "aberta",
      requiredApprovers: 2,
      minNivelAprovador: 3,
      aprovacoes: [
        {
          userId: previewId(911),
          organizationId: PREVIEW_ORG_BOA_ESPERANCA_ID,
          decisao: "aprovada",
          justificativa: "Produtor aprovou o pré-pedido e a quantidade de 42 t.",
          decididoEm: "2026-12-17T11:40:00.000Z",
        },
      ],
      criadoEm: "2026-12-17T11:05:00.000Z",
    },
    {
      id: previewId(404),
      organizationId: PREVIEW_ORG_MAXIMA_ID,
      workflowRunId: "wf-sandbox-2026-0051",
      agentId: CANONICAL_AGENT_IDS.ARQUITETO_AGENTES,
      sopId: null,
      motivo: "aprovacao_agente_sandbox",
      acaoIrreversivel: "ativacao_agente_sandbox",
      resumo: "Ativar em produção o agente sandbox “Monitor de Renovação de Carteira”",
      payloadExecutor: {
        agenteSandboxId: previewId(601),
        nome: "Monitor de Renovação de Carteira",
        front: "interna",
        diretorResponsavel: CANONICAL_AGENT_IDS.DIR_COMERCIAL_CRESCIMENTO,
        caminhoSkill: "sops/internal/monitor-renovacao-carteira/SKILL.md",
        modeloPadrao: MODEL_EXECUTOR,
        requerAuditoriaCrossModel: false,
        capacidadesExternas: ["central_maxima_carteira"],
        ferramentasDeterministicasFaltantes: [],
      },
      parecerAuditor:
        "Rascunho gerado pelo arquiteto-agentes em sandbox. POP válido e escopo restrito à Carteira. Ativação em produção exige Aprovação Humana explícita de Nível 4.",
      status: "aberta",
      requiredApprovers: 1,
      minNivelAprovador: 4,
      aprovacoes: [],
      criadoEm: "2026-12-16T17:25:00.000Z",
    },
    {
      id: previewId(405),
      organizationId: PREVIEW_ORG_MAXIMA_ID,
      workflowRunId: "wf-pagamento-2026-0398",
      agentId: CANONICAL_AGENT_IDS.MAX_CONTAS_CONCILIACAO,
      sopId: skillIdDoAgente(CANONICAL_AGENT_IDS.MAX_CONTAS_CONCILIACAO),
      motivo: "acao_irreversivel_hitl",
      acaoIrreversivel: "pagamento_bancario",
      resumo: "Pagamento de frete agropecuário — R$ 12.480,00 (histórico aprovado)",
      payloadExecutor: {
        acao: "pagamento_bancario",
        fornecedor: "Transportadora Cerrado Ltda.",
        valorCentavos: 1248000,
        moeda: "BRL",
        notaFiscal: "NF 39110",
        comprovanteEntrega: "canhoto-digitalizado.pdf",
      },
      parecerAuditor:
        "Valores conferem com a NF e com o canhoto de entrega. Pagamento elegível para Aprovação Humana.",
      status: "aprovada",
      requiredApprovers: 1,
      minNivelAprovador: 4,
      aprovacoes: [
        {
          userId: previewId(912),
          organizationId: PREVIEW_ORG_MAXIMA_ID,
          decisao: "aprovada",
          justificativa: "Conferido contra NF e comprovante de entrega.",
          decididoEm: "2026-12-16T15:48:00.000Z",
        },
      ],
      criadoEm: "2026-12-16T14:52:00.000Z",
    },
  ],
  [PREVIEW_ORG_SANTA_CLARA_ID]: [
    {
      id: previewId(411),
      organizationId: PREVIEW_ORG_SANTA_CLARA_ID,
      workflowRunId: "wf-compra-2026-0107",
      agentId: CANONICAL_AGENT_IDS.FAZENDA_COMPRAS_COTACOES,
      sopId: skillIdDoAgente(CANONICAL_AGENT_IDS.FAZENDA_COMPRAS_COTACOES),
      motivo: "acao_irreversivel_hitl",
      acaoIrreversivel: "fechamento_compra",
      resumo: "Fechamento de compra de sal mineral — 18 t (R$ 39.240,00)",
      payloadExecutor: {
        acao: "fechamento_compra",
        fornecedor: "Mineral Campo Bom",
        produto: "Sal Mineral 60g",
        quantidadeToneladas: 18,
        valorTotal: 39240,
        cotacoesConferidas: 3,
        melhorCotacaoFornecedor: "Mineral Campo Bom",
      },
      parecerAuditor:
        "Cotação vencedora é a de menor preço entre as três coletadas. Estoque projetado cobre 22 dias. Fechamento é Ação Irreversível e exige Aprovação Humana do produtor.",
      status: "aberta",
      requiredApprovers: 1,
      minNivelAprovador: 4,
      aprovacoes: [],
      criadoEm: "2026-12-17T12:41:00.000Z",
    },
    {
      id: previewId(412),
      organizationId: PREVIEW_ORG_SANTA_CLARA_ID,
      workflowRunId: "wf-confinamento-2026-0221",
      agentId: CANONICAL_AGENT_IDS.FAZENDA_CONFINAMENTO,
      sopId: skillIdDoAgente(CANONICAL_AGENT_IDS.FAZENDA_CONFINAMENTO),
      motivo: "divergencia_cross_model",
      acaoIrreversivel: null,
      resumo: "Divergência de consumo de trato no curral 04 do Confinamento Santa Clara",
      payloadExecutor: {
        curral: "04",
        lote: "L-2026-014",
        diasConfinamento: 42,
        consumoObservadoKgCabDia: 10.8,
        consumoEsperadoCurvaKgCabDia: 9.4,
        desvioTratoSugeridoKg: -1.4,
        toolDeterministica: "avaliarCurvaConsumo",
      },
      parecerAuditor:
        "DIVERGÊNCIA DETECTADA: o Executor sugeriu ajuste de trato, mas a curva de consumo recalculada indica desvio de +14,9% e possível erro de pesagem ou sobra de cocho. Solicitar foto de cocho e fezes antes de qualquer recomendação. Não alterar dieta.",
      status: "aberta",
      requiredApprovers: 1,
      minNivelAprovador: 3,
      aprovacoes: [],
      criadoEm: "2026-12-17T10:19:00.000Z",
    },
    {
      id: previewId(413),
      organizationId: PREVIEW_ORG_SANTA_CLARA_ID,
      workflowRunId: "wf-estoque-2026-0088",
      agentId: CANONICAL_AGENT_IDS.FAZENDA_ESTOQUE_RECEBIMENTO,
      sopId: skillIdDoAgente(CANONICAL_AGENT_IDS.FAZENDA_ESTOQUE_RECEBIMENTO),
      motivo: "violacao_regra_deterministica",
      acaoIrreversivel: null,
      resumo: "Divergência de quantidade no recebimento — NF 44821 (histórico aprovado)",
      payloadExecutor: {
        notaFiscal: "NF 44821",
        quantidadeInformadaKg: 24000,
        quantidadeConferidaKg: 23840,
        divergenciaKg: 160,
        toleranciaKg: 250,
      },
      parecerAuditor:
        "Divergência dentro da tolerância de balança da Organização (250 kg). Registro liberado com observação.",
      status: "aprovada",
      requiredApprovers: 1,
      minNivelAprovador: 2,
      aprovacoes: [
        {
          userId: previewId(913),
          organizationId: PREVIEW_ORG_SANTA_CLARA_ID,
          decisao: "aprovada",
          justificativa: "Divergência de 160 kg dentro da tolerância aprovada para a Unidade.",
          decididoEm: "2026-12-16T16:22:00.000Z",
        },
      ],
      criadoEm: "2026-12-16T15:58:00.000Z",
    },
  ],
  [PREVIEW_ORG_BOA_ESPERANCA_ID]: [
    {
      id: previewId(421),
      organizationId: PREVIEW_ORG_BOA_ESPERANCA_ID,
      workflowRunId: "wf-b2b-2026-0093-produtor",
      agentId: CANONICAL_AGENT_IDS.PONTE_REPOSICAO_PEDIDO,
      sopId: skillIdDoAgente(CANONICAL_AGENT_IDS.PONTE_REPOSICAO_PEDIDO),
      motivo: "dupla_aprovacao_b2b",
      acaoIrreversivel: "confirmacao_pedido_b2b",
      resumo: "Confirmação de pré-pedido B2B de núcleo mineral — 42 t (aprovação do produtor)",
      payloadExecutor: {
        prePedidoId: "B2B-2026-0093",
        produto: "Núcleo Mineral 80g",
        quantidadeToneladas: 42,
        coberturaEstoqueDias: 6,
        nivelSegurancaDias: 15,
        valorTotal: 175560,
        aprovacaoTecnicoMaxima: "pendente",
      },
      parecerAuditor:
        "Estoque de segurança abaixo do mínimo (6 dias vs. 15 dias). Confirmação exige dupla Aprovação Humana: produtor e técnico/comercial Máxima.",
      status: "aberta",
      requiredApprovers: 2,
      minNivelAprovador: 4,
      aprovacoes: [],
      criadoEm: "2026-12-17T11:05:00.000Z",
    },
    {
      id: previewId(422),
      organizationId: PREVIEW_ORG_BOA_ESPERANCA_ID,
      workflowRunId: "wf-recebimento-2026-0034",
      agentId: CANONICAL_AGENT_IDS.FAZENDA_ESTOQUE_RECEBIMENTO,
      sopId: skillIdDoAgente(CANONICAL_AGENT_IDS.FAZENDA_ESTOQUE_RECEBIMENTO),
      motivo: "acao_irreversivel_hitl",
      acaoIrreversivel: "fechamento_compra",
      resumo: "Lançamento de recebimento de 24 t de suplemento — XML NF 8821",
      payloadExecutor: {
        acao: "lancamento_recebimento",
        notaFiscal: "XML NF 8821",
        fornecedor: "Nutrição Forte Ltda.",
        quantidadeKg: 24000,
        conferenciaFoto: "cocho-baia-03.jpg",
        estoqueSegurancaAntesKg: 3200,
        estoqueSegurancaDepoisKg: 27200,
      },
      parecerAuditor:
        "XML da NF e foto de recebimento coerentes com a quantidade declarada. O lançamento em Ferramenta Externa em modo escrita exige Aprovação Humana.",
      status: "aberta",
      requiredApprovers: 1,
      minNivelAprovador: 4,
      aprovacoes: [],
      criadoEm: "2026-12-17T09:32:00.000Z",
    },
  ],
  [PREVIEW_ORG_ALTO_CERRADO_ID]: [
    {
      id: previewId(431),
      organizationId: PREVIEW_ORG_ALTO_CERRADO_ID,
      workflowRunId: "wf-fechamento-2026-0064",
      agentId: CANONICAL_AGENT_IDS.MAX_COMPRAS_MATERIA_PRIMA,
      sopId: skillIdDoAgente(CANONICAL_AGENT_IDS.MAX_COMPRAS_MATERIA_PRIMA),
      motivo: "acao_irreversivel_hitl",
      acaoIrreversivel: "fechamento_compra",
      resumo: "Fechamento de compra de embalagens para colheita — R$ 58.900,00",
      payloadExecutor: {
        acao: "fechamento_compra",
        fornecedor: "Embalagens Cerrado S.A.",
        item: "Sacos juta 60 kg",
        quantidade: 12000,
        valorTotal: 58900,
        centroCusto: "Beneficiamento",
        cotacoesConferidas: 3,
      },
      parecerAuditor:
        "Cotação vencedora coerente com histórico de compra e impacto cambial calculado. Fechamento é Ação Irreversível e exige Aprovação Humana de Nível 4.",
      status: "aberta",
      requiredApprovers: 1,
      minNivelAprovador: 4,
      aprovacoes: [],
      criadoEm: "2026-12-17T12:02:00.000Z",
    },
    {
      id: previewId(432),
      organizationId: PREVIEW_ORG_ALTO_CERRADO_ID,
      workflowRunId: "wf-relatorio-2026-0019",
      agentId: "max-industria-pcp",
      sopId: skillIdDoAgente(CANONICAL_AGENT_IDS.MAX_INDUSTRIA_PCP),
      motivo: "violacao_regra_deterministica",
      acaoIrreversivel: null,
      resumo: "Divergência entre produção declarada e beneficiamento — 1.240 sacas (histórico aprovado)",
      payloadExecutor: {
        unidade: "Unidade de Beneficiamento",
        lote: "BEN-2026-021",
        sacasDeclaradas: 1240,
        sacasConferidas: 1236,
        divergenciaPercentual: 0.32,
        limiteMetodologiaPercentual: 5,
      },
      parecerAuditor:
        "Divergência de 0,32% abaixo do limite de 5% da metodologia. Registro liberado com observação.",
      status: "aprovada",
      requiredApprovers: 1,
      minNivelAprovador: 3,
      aprovacoes: [
        {
          userId: previewId(914),
          organizationId: PREVIEW_ORG_ALTO_CERRADO_ID,
          decisao: "aprovada",
          justificativa: "Dentro da tolerância metodológica de 5%.",
          decididoEm: "2026-12-16T13:10:00.000Z",
        },
      ],
      criadoEm: "2026-12-16T12:45:00.000Z",
    },
  ],
};

export function getPreviewTelasVermelhas(organizationId: string): TelaVermelha[] {
  return PREVIEW_TELAS_VERMELHAS[organizationId] ?? [];
}

// ---------------------------------------------------------------------------
// Arquiteto de Agentes — rascunhos em sandbox
// ---------------------------------------------------------------------------

function rotearDiretorPreview(
  organizationId: string,
  demanda: string,
): { front: AgentFront; parentDirectorId: string } {
  const texto = demanda.toLowerCase();
  const ehMaxima = organizationId === PREVIEW_ORG_MAXIMA_ID;
  if (/b2b|pedido|rastreio|nf|carga|ponte/.test(texto)) {
    return { front: "ponte_b2b", parentDirectorId: CANONICAL_AGENT_IDS.DIR_PONTE_COMERCIAL };
  }
  if (/confinamento|pasto|gado|rebanho|sal mineral|campo|trato|balan[cç]a/.test(texto)) {
    return { front: "cliente", parentDirectorId: CANONICAL_AGENT_IDS.DIR_NEGOCIOS_PECUARIA };
  }
  if (/margem|proposta|sdr|marketing|campanha|expans/.test(texto)) {
    return { front: "interna", parentDirectorId: CANONICAL_AGENT_IDS.DIR_COMERCIAL_CRESCIMENTO };
  }
  if (/caixa|boleto|faturamento|conta|pagamento|or[cç]amento/.test(texto)) {
    return {
      front: ehMaxima ? "interna" : "cliente",
      parentDirectorId: ehMaxima
        ? CANONICAL_AGENT_IDS.DIR_FINANCEIRO_CONTROLADORIA
        : CANONICAL_AGENT_IDS.DIR_ADM_FINANCEIRO_FAZENDA,
    };
  }
  if (/compra|mat[eé]ria-prima|estoque|ind[uú]stria|fabrica|produ[cç][aã]o|pcp/.test(texto)) {
    return ehMaxima
      ? { front: "interna", parentDirectorId: CANONICAL_AGENT_IDS.DIR_OPERACOES_INDUSTRIA }
      : { front: "cliente", parentDirectorId: CANONICAL_AGENT_IDS.DIR_ADM_FINANCEIRO_FAZENDA };
  }
  if (/consultoria|visita|plano de a[cç][aã]o|onboarding|carteira/.test(texto)) {
    return { front: "interna", parentDirectorId: CANONICAL_AGENT_IDS.DIR_CONSULTORIA };
  }
  if (/extrato|concilia|controladoria|matricial|pluggy|open finance/.test(texto)) {
    return {
      front: ehMaxima ? "interna" : "cliente",
      parentDirectorId: ehMaxima
        ? CANONICAL_AGENT_IDS.DIR_FINANCEIRO_CONTROLADORIA
        : CANONICAL_AGENT_IDS.DIR_ADM_FINANCEIRO_FAZENDA,
    };
  }
  return ehMaxima
    ? { front: "interna", parentDirectorId: CANONICAL_AGENT_IDS.DIR_CONSULTORIA }
    : { front: "cliente", parentDirectorId: CANONICAL_AGENT_IDS.DIR_NEGOCIOS_PECUARIA };
}

function slugify(texto: string): string {
  return texto
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40) || "agente-sandbox";
}

export function gerarRascunhoSandboxPreview(
  organizationId: string,
  input: ProporArquitetoInput,
  opcoes: { agoraIso?: string; id?: string } = {},
): AgenteDinamicoRascunho {
  const demanda = input.demanda.trim();
  const resumoDemanda = demanda.replace(/\s+/g, " ");
  const trechoNome = resumoDemanda.slice(0, 42);
  const nome = `Agente Sandbox — ${trechoNome}${resumoDemanda.length > 42 ? "…" : ""}`;
  const slug = slugify(demanda);
  const agentId = `sandbox-${slug}`;
  const rota = rotearDiretorPreview(organizationId, demanda);
  const agoraIso = opcoes.agoraIso ?? PREVIEW_NOW_ISO;
  const id = opcoes.id ?? gerarIdPreview(`${organizationId}:${demanda}:${agoraIso}`);
  const caminhoFrente =
    rota.front === "interna" ? "internal" : rota.front === "cliente" ? "farm" : rota.front === "ponte_b2b" ? "bridge" : "structural";
  const caminhoSkill = `sops/${caminhoFrente}/${slug}/SKILL.md`;
  const precisaFerramentaDeterministica =
    /(c[aá]lculo|calcular|margem|gmd|custo|indicador|simula[cç][aã]o|simular|[ií]ndice)/i.test(demanda);
  const ferramentasDeterministicasFaltantes = precisaFerramentaDeterministica
    ? ["Nova Ferramenta Determinística pura em TypeScript a especificar antes da ativação"]
    : [];
  const descricao = `Rascunho em sandbox gerado pelo arquiteto-agentes para a demanda: ${resumoDemanda}`;

  const skillPop: SkillPopDocument = {
    frontmatter: {
      name: agentId,
      description: descricao,
      agentId,
      directorId: rota.parentDirectorId,
      front: rota.front,
      minNivelPermissao: 2,
      triggers: [slug, "sandbox", "arquiteto-agentes"],
      requiredDeterministicTools: [],
      requiredExternalCapabilities: [],
      requiresCrossModelAudit: false,
      requiresHitl: true,
      irreversibleAction: null,
      version: "0.1.0-sandbox",
    },
    instructions: [
      `# ${nome}`,
      "",
      "## Demanda original",
      demanda,
      "",
      "## Status",
      "POP em modo sandbox. Não pode ser carregado em produção antes da Aprovação Humana de Nível 4.",
      "",
      "## Metodologia proposta",
      "1. Confirmar Organização, Unidade, Papel, Nível de Permissão e Carteira no RequestContext.",
      "2. Declarar explicitamente as Ferramentas Externas necessárias como Concessões de Ferramenta.",
      ferramentasDeterministicasFaltantes.length > 0
        ? "3. Sinalizar Ferramenta Determinística ausente em código antes de qualquer cálculo."
        : "3. Reutilizar apenas Ferramentas Determinísticas já existentes.",
      "4. Encaminhar respostas com efeito operacional para revisão humana.",
    ].join("\n"),
    references: {
      caminhoCanonico: caminhoSkill,
      revisao: "Requer Aprovação Humana (Nível 4) na fila de Telas Vermelhas",
    },
    source: "architect_sandbox",
  };

  const solicitante = input.solicitante?.trim() || "Diretoria Executiva";

  return {
    id,
    organizationId,
    nome,
    descricao,
    front: rota.front,
    parentDirectorId: rota.parentDirectorId,
    status: "sandbox",
    demandaOriginal: demanda,
    skillPop,
    caminhoSkill,
    capacidadesExternas: [],
    ferramentasDeterministicasFaltantes,
    requerAprovacaoNivel: 4,
    criadoEm: agoraIso,
    solicitante,
  };
}

function construirDraftSandbox(
  id: string,
  organizationId: string,
  dados: {
    nome: string;
    descricao: string;
    front: AgentFront;
    parentDirectorId: string;
    demandaOriginal: string;
    caminhoSkill: string;
    capacidadesExternas: string[];
    ferramentasDeterministicasFaltantes: string[];
    criadoEm: string;
    solicitante: string;
  },
): AgenteDinamicoRascunho {
  const slug = slugify(dados.nome);
  const agentId = `sandbox-${slug}`;
  const skillPop: SkillPopDocument = {
    frontmatter: {
      name: agentId,
      description: dados.descricao,
      agentId,
      directorId: dados.parentDirectorId,
      front: dados.front,
      minNivelPermissao: 2,
      triggers: [slug, "sandbox"],
      requiredDeterministicTools: [],
      requiredExternalCapabilities: [...dados.capacidadesExternas],
      requiresCrossModelAudit: false,
      requiresHitl: true,
      irreversibleAction: null,
      version: "0.1.0-sandbox",
    },
    instructions: [
      `# ${dados.nome}`,
      "",
      "## Demanda original",
      dados.demandaOriginal,
      "",
      "## Metodologia proposta",
      "1. Confirmar Organização, Unidade, Papel, Nível de Permissão e Carteira no RequestContext.",
      "2. Consultar as Ferramentas Externas concedidas para a Organização.",
      dados.ferramentasDeterministicasFaltantes.length > 0
        ? "3. Sinalizar que falta Ferramenta Determinística em código antes da ativação."
        : "3. Aplicar apenas Ferramentas Determinísticas existentes.",
      "4. Manter o agente em sandbox até Aprovação Humana de Nível 4.",
    ].join("\n"),
    references: {
      caminhoCanonico: dados.caminhoSkill,
      revisao: "Requer Aprovação Humana (Nível 4) na fila de Telas Vermelhas",
    },
    source: "architect_sandbox",
  };

  return {
    id,
    organizationId,
    nome: dados.nome,
    descricao: dados.descricao,
    front: dados.front,
    parentDirectorId: dados.parentDirectorId,
    status: "sandbox",
    demandaOriginal: dados.demandaOriginal,
    skillPop,
    caminhoSkill: dados.caminhoSkill,
    capacidadesExternas: dados.capacidadesExternas,
    ferramentasDeterministicasFaltantes: dados.ferramentasDeterministicasFaltantes,
    requerAprovacaoNivel: 4,
    criadoEm: dados.criadoEm,
    solicitante: dados.solicitante,
  };
}

export const PREVIEW_AGENTES_DINAMICOS: Record<string, AgenteDinamicoRascunho[]> = {
  [PREVIEW_ORG_MAXIMA_ID]: [
    construirDraftSandbox(previewId(601), PREVIEW_ORG_MAXIMA_ID, {
      nome: "Monitor de Renovação de Carteira",
      descricao:
        "Acompanha vencimento de planos de consultoria e renovações da Carteira, sugerindo plano de ação e alerta ao consultor responsável.",
      front: "interna",
      parentDirectorId: CANONICAL_AGENT_IDS.DIR_COMERCIAL_CRESCIMENTO,
      demandaOriginal:
        "Quero um agente que monitore a renovação dos contratos de consultoria da Carteira e avise o consultor 30 dias antes do vencimento.",
      caminhoSkill: "sops/internal/monitor-renovacao-carteira/SKILL.md",
      capacidadesExternas: ["central_maxima_carteira", "crm_prospeccao"],
      ferramentasDeterministicasFaltantes: [],
      criadoEm: "2026-12-16T17:20:00.000Z",
      solicitante: "Diretoria Comercial",
    }),
    construirDraftSandbox(previewId(602), PREVIEW_ORG_MAXIMA_ID, {
      nome: "Auditor de Contratos B2B",
      descricao:
        "Revisa cláusulas comerciais e prazos de pré-pedidos B2B antes da dupla Aprovação Humana.",
      front: "ponte_b2b",
      parentDirectorId: CANONICAL_AGENT_IDS.DIR_PONTE_COMERCIAL,
      demandaOriginal:
        "Precisamos de um agente que calcule o índice de risco de contrato B2B e destaque cláusulas fora do padrão antes da confirmação do pedido.",
      caminhoSkill: "sops/bridge/auditor-contratos-b2b/SKILL.md",
      capacidadesExternas: ["catalogo_nucleos_maxima"],
      ferramentasDeterministicasFaltantes: [
        "calcularIndiceRiscoContratoB2B (Ferramenta Determinística pura em TypeScript)",
      ],
      criadoEm: "2026-12-15T14:05:00.000Z",
      solicitante: "Diretoria da Ponte Comercial",
    }),
  ],
  [PREVIEW_ORG_SANTA_CLARA_ID]: [
    construirDraftSandbox(previewId(611), PREVIEW_ORG_SANTA_CLARA_ID, {
      nome: "Planejador de Suplementação por Lote",
      descricao:
        "Consolida consumo projetado, estoque de sal e datas de entrega para apoiar o planejamento de compras do confinamento.",
      front: "cliente",
      parentDirectorId: CANONICAL_AGENT_IDS.DIR_NEGOCIOS_PECUARIA,
      demandaOriginal:
        "Quero um agente que projete a necessidade de sal mineral dos lotes do confinamento para as próximas duas semanas.",
      caminhoSkill: "sops/farm/planejador-suplementacao-lote/SKILL.md",
      capacidadesExternas: ["maxsync_rebanho", "farmtell_estoque_sal"],
      ferramentasDeterministicasFaltantes: [
        "projetarConsumoSuplementoPorLote (Ferramenta Determinística pura em TypeScript)",
      ],
      criadoEm: "2026-12-16T10:12:00.000Z",
      solicitante: "Gerência de Confinamento",
    }),
  ],
  [PREVIEW_ORG_BOA_ESPERANCA_ID]: [],
  [PREVIEW_ORG_ALTO_CERRADO_ID]: [],
};

export function getPreviewAgentesDinamicos(organizationId: string): AgenteDinamicoRascunho[] {
  return PREVIEW_AGENTES_DINAMICOS[organizationId] ?? [];
}

// ---------------------------------------------------------------------------
// Saúde dos 3 blocos (fallback de preview)
// ---------------------------------------------------------------------------

export function getPreviewHealth(): HealthStatus {
  return {
    status: "degraded",
    consultadoEm: PREVIEW_NOW_ISO,
    blocks: [
      {
        id: "whatsapp",
        bloco: "Bloco 1",
        nome: "WhatsApp Gateway — WAHA Plus (GOWS)",
        status: "degraded",
        detalhe: "Sessão maxima-fazendas aguardando leitura do QR de pareamento",
      },
      {
        id: "mastra",
        bloco: "Bloco 2",
        nome: "App Mastra + Hono + Admin Web",
        status: "ok",
        detalhe: "Ponto Único, Workflows 3 Camadas e Model Router operacionais",
      },
      {
        id: "supabase",
        bloco: "Bloco 3",
        nome: "Supabase PostgreSQL",
        status: "ok",
        detalhe: "Governança RLS, cofre de credenciais, memória e fila pg-boss",
      },
    ],
  };
}

// ---------------------------------------------------------------------------
// Fábricas de fallback para mutações (usadas pelo client de API offline)
// ---------------------------------------------------------------------------

export function criarOrganizacaoPreview(
  input: NovaOrganizacaoInput,
  agoraIso: string = PREVIEW_NOW_ISO,
): Organizacao {
  const id = gerarIdPreview(`org:${input.slug}:${agoraIso}`);
  return {
    id,
    slug: input.slug,
    nome: input.nome,
    tipo: input.tipo,
    ativa: true,
    parametrosMetodologia: {},
    criadoEm: agoraIso,
  };
}

export function criarConcessaoPreview(
  organizationId: string,
  input: NovaConcessaoInput,
  agoraIso: string = PREVIEW_NOW_ISO,
): ConcessaoFerramentaView {
  const id = gerarIdPreview(`concessao:${organizationId}:${input.toolKey}:${agoraIso}`);
  const segredoLimpo = input.secret?.trim() ?? "";
  const config: Record<string, unknown> = {
    ...(input.config ?? {}),
    cofreRef: `vault://${organizationId.slice(0, 8)}/${input.toolKey}`,
    credencialMascarada: segredoLimpo
      ? mascararCredencial(segredoLimpo)
      : "Sem credencial cadastrada",
  };
  // Nunca persistir nem devolver o segredo em texto puro no preview/fallback.
  delete config.credencialSecreta;
  delete config.secret;
  delete config.password;
  delete config.token;
  return {
    id,
    organizationId,
    agentId: input.agentId ?? null,
    toolKey: input.toolKey,
    nome: input.nome,
    tipo: input.tipo,
    modo: input.modo,
    minNivelPermissao: input.minNivelPermissao,
    ...(input.endpointUrl ? { endpointUrl: input.endpointUrl } : {}),
    capabilities: [...input.capabilities],
    config,
    ativa: true,
    hasSecret: segredoLimpo.length > 0,
  };
}

export function criarRespostaQrPreview(
  organizationId: string,
  sessionName: string,
  agora: Date,
): { sessionName: string; qrCode: string; expiresAt: string } {
  const expira = new Date(agora.getTime() + 120_000).toISOString();
  void organizationId;
  return {
    sessionName,
    qrCode: gerarQrPayloadPreview(sessionName),
    expiresAt: expira,
  };
}

// Compatibilidade de leitura dos rótulos canônicos sem duplicar string.
export const LABELS_NIVEL_PERMISSAO = NIVEL_PERMISSAO_LABELS;

// ===========================================================================
// Máxima Agent Studio — agentes efetivos, POPs versionados, personas e Raio-X
// ===========================================================================

const TREINAMENTO_VAZIO: AgentTrainingConfig = {
  systemInstructions: "",
  toneRules: [],
  antiOverflowRules: [],
  fewShotExamples: [],
  customParameters: {},
};

const TOM_MAXIMA_PADRAO = [
  "Tratar o produtor pelo nome e responder em português do Brasil, direto e cordial.",
  "Usar unidades do campo: kg/cab/dia, @, cab, R$/@.",
];

const ANTI_TRANSBORDAMENTO_PADRAO = [
  "Responder em no máximo 4 linhas no WhatsApp; detalhes só se o usuário pedir.",
  "Nunca enviar tabelas longas no grupo — oferecer o relatório em PDF.",
];

const TREINAMENTOS_PREVIEW: Partial<Record<string, AgentTrainingConfig>> = {
  [CANONICAL_AGENT_IDS.ORQUESTRADOR]: {
    systemInstructions:
      "Você é o Ponto Único de Contato da Máxima. Resolva identidade e Carteira antes de rotear; nunca responda conteúdo técnico sem delegar ao Diretor de Domínio correto.",
    toneRules: ["Cumprimentar uma única vez por conversa.", ...TOM_MAXIMA_PADRAO],
    antiOverflowRules: ANTI_TRANSBORDAMENTO_PADRAO,
    fewShotExamples: [
      {
        userMessage: "Bom dia, preciso do relatório da visita",
        expectedBehavior: "Remetente com Carteira de várias Organizações: perguntar qual fazenda antes de rotear.",
        idealResponse: "Bom dia, Rafael! De qual fazenda é a visita? 1) Santa Clara 2) Boa Esperança 3) Alto Cerrado",
      },
    ],
    customParameters: { limiteMensagensPorMinuto: 6 },
  },
  [CANONICAL_AGENT_IDS.FAZENDA_CONFINAMENTO]: {
    systemInstructions:
      "Especialista em confinamento. Todo cálculo zootécnico (GMD, custo da @, curva de consumo) sai obrigatoriamente das Ferramentas Determinísticas — nunca calcule de cabeça.",
    toneRules: TOM_MAXIMA_PADRAO,
    antiOverflowRules: ANTI_TRANSBORDAMENTO_PADRAO,
    fewShotExamples: [
      {
        userMessage: "Qual o GMD do lote 12?",
        expectedBehavior: "Pedir peso de entrada, peso atual e dias de cocho se não estiverem na mensagem; depois chamar calcularGMD.",
        idealResponse: "Me passa o peso médio de entrada, o peso de hoje e quantos dias de cocho o lote 12 tem que eu calculo na hora.",
      },
      {
        userMessage: "Lote 7 entrou com 390 e hoje deu 448 com 50 dias",
        expectedBehavior: "Chamar calcularGMD e comparar com a meta do protocolo da Organização.",
        idealResponse: "GMD do lote 7: 1,16 kg/cab/dia (58 kg em 50 dias). Acima da meta de 1,1 kg. 👍",
      },
    ],
    customParameters: { metaGmdKg: 1.1, toleranciaBalancoKg: 12 },
  },
  [CANONICAL_AGENT_IDS.MAX_PROPOSTA_MARGEM]: {
    systemInstructions:
      "Monte propostas comerciais com margem calculada por calcularMargemProposta. Proposta abaixo da margem mínima da Organização nunca é enviada sem Tela Vermelha e Aprovação Humana de Nível 4.",
    toneRules: ["Linguagem comercial objetiva, sem jargão financeiro.", ...TOM_MAXIMA_PADRAO],
    antiOverflowRules: ["Resumo da proposta em até 5 linhas; PDF completo como anexo."],
    fewShotExamples: [
      {
        userMessage: "Manda proposta pra Boa Esperança com 12% de margem",
        expectedBehavior: "Calcular margem, detectar violação da mínima (18%) e abrir Tela Vermelha sem enviar.",
        idealResponse: "Proposta retida: 12% está abaixo da margem mínima de 18%. Abri uma Tela Vermelha para Aprovação Humana.",
      },
    ],
    customParameters: { margemMinimaPercentual: 18 },
  },
};

const EXTRAS_EFETIVOS_PREVIEW: Record<string, EffectiveAgent[]> = {
  [PREVIEW_ORG_MAXIMA_ID]: [
    {
      id: "max-renovacao-contratos",
      nome: "Renovação de Contratos da Carteira",
      tier: 2,
      front: "interna",
      parentDirectorId: CANONICAL_AGENT_IDS.DIR_CONSULTORIA,
      subordinateIds: [],
      descricao:
        "Acompanha o vencimento dos contratos de consultoria da Carteira e avisa o consultor responsável 30 dias antes.",
      minNivelPermissao: 2,
      defaultModel: "anthropic/claude-haiku-5-5",
      deterministicToolIds: [],
      requiredExternalCapabilities: ["central_maxima_carteira", "agenda_consultores"],
      skillIds: ["pop-max-renovacao-contratos"],
      requiresCrossModelAudit: false,
      hasIrreversibleActions: false,
      status: "sandbox",
      trainingConfig: {
        systemInstructions: "Avise com antecedência e sempre cite a Organização, o contrato e a data de vencimento.",
        toneRules: TOM_MAXIMA_PADRAO,
        antiOverflowRules: ANTI_TRANSBORDAMENTO_PADRAO,
        fewShotExamples: [],
        customParameters: { diasAntecedencia: 30 },
      },
      source: "custom",
      isStructural: false,
      deletable: true,
      irreversibleActions: [],
      dynamicRecordId: previewId(2601),
      atualizadoEm: "2026-12-16T18:20:00.000Z",
    },
  ],
  [PREVIEW_ORG_SANTA_CLARA_ID]: [
    {
      id: "fazenda-sanidade-lote",
      nome: "Sanidade por Lote",
      tier: 2,
      front: "cliente",
      parentDirectorId: CANONICAL_AGENT_IDS.DIR_NEGOCIOS_PECUARIA,
      subordinateIds: [],
      descricao:
        "Registra ocorrências sanitárias por lote (vacinação, vermifugação, tratamentos) e alerta carência antes do embarque.",
      minNivelPermissao: 1,
      defaultModel: "anthropic/claude-sonnet-5-5",
      deterministicToolIds: ["calcularGMD"],
      requiredExternalCapabilities: ["registro_sanitario_lote"],
      skillIds: [],
      requiresCrossModelAudit: false,
      hasIrreversibleActions: false,
      status: "sandbox",
      trainingConfig: { ...TREINAMENTO_VAZIO },
      source: "architect_sandbox",
      isStructural: false,
      deletable: true,
      irreversibleActions: [],
      dynamicRecordId: previewId(2602),
      atualizadoEm: "2026-12-15T11:05:00.000Z",
    },
  ],
};

const OVERRIDES_PREVIEW: Record<string, Partial<Record<string, Partial<EffectiveAgent>>>> = {
  [PREVIEW_ORG_MAXIMA_ID]: {
    [CANONICAL_AGENT_IDS.MAX_PROPOSTA_MARGEM]: {
      defaultModel: "anthropic/claude-sonnet-5-5",
      auditorModel: "google/gemini-3.1-pro-preview",
      atualizadoEm: "2026-12-12T16:40:00.000Z",
    },
    [CANONICAL_AGENT_IDS.MAX_MARKETING_CONTEUDO]: {
      status: "inativo",
      atualizadoEm: "2026-11-28T09:10:00.000Z",
    },
  },
  [PREVIEW_ORG_SANTA_CLARA_ID]: {
    [CANONICAL_AGENT_IDS.FAZENDA_CONFINAMENTO]: {
      atualizadoEm: "2026-12-14T07:45:00.000Z",
    },
  },
};

function irreversiveisDoAgente(agentId: string): string[] {
  const meta = AGENT_METADATA[agentId as CanonicalAgentId] as AgentMeta | undefined;
  return meta?.irreversibleAction ? [meta.irreversibleAction] : [];
}

/**
 * Diretoria no modo preview (o mastra-server real resolve pela identidade canônica).
 * Especialistas da Máxima ficam sem valor e herdam a do Diretor no Mapa da Hierarquia.
 */
function diretoriaPreview(agente: AgentDefinition): DiretoriaAgente | undefined {
  if (agente.front === "estrutural") return "Estrutural";
  if (agente.front === "cliente") return "Fazenda";
  if (agente.front === "ponte_b2b") return "Ponte B2B";
  if (agente.tier !== 1) return undefined;
  return agente.descricao.includes("Diretoria de Expansão") ? "Máxima — Diretoria de Expansão" : "Máxima — Diretoria de Operações";
}

/** Agentes efetivos de preview: catálogo canônico ⊕ overrides ⊕ customizados da Organização. */
export function getPreviewAgentesEfetivos(organizationId: string): EffectiveAgent[] {
  const overrides = OVERRIDES_PREVIEW[organizationId] ?? {};
  const extras = EXTRAS_EFETIVOS_PREVIEW[organizationId] ?? [];
  const canonicos: EffectiveAgent[] = PREVIEW_AGENTS.map((agente) => {
    const override = overrides[agente.id];
    const estrutural = TIER_0_IDS.includes(agente.id);
    const treino = TREINAMENTOS_PREVIEW[agente.id] ?? TREINAMENTO_VAZIO;
    const efetivo: EffectiveAgent = {
      ...agente,
      subordinateIds: [...agente.subordinateIds],
      deterministicToolIds: [...agente.deterministicToolIds],
      requiredExternalCapabilities: [...agente.requiredExternalCapabilities],
      skillIds: [...agente.skillIds],
      trainingConfig: {
        systemInstructions: treino.systemInstructions,
        toneRules: [...treino.toneRules],
        antiOverflowRules: [...treino.antiOverflowRules],
        fewShotExamples: treino.fewShotExamples.map((exemplo) => ({ ...exemplo })),
        customParameters: { ...treino.customParameters },
      },
      source: override ? "canonical_override" : "canonical",
      isStructural: estrutural,
      deletable: !estrutural,
      irreversibleActions: irreversiveisDoAgente(agente.id),
      dynamicRecordId: override ? gerarIdPreview(`override:${organizationId}:${agente.id}`) : null,
      atualizadoEm: null,
      diretoria: diretoriaPreview(agente),
      ...(override ?? {}),
    };
    return efetivo;
  });
  const todos = [...canonicos, ...extras.map((extra) => ({ ...extra, trainingConfig: { ...extra.trainingConfig } }))];
  return todos.map((agente) =>
    agente.tier === 1
      ? {
          ...agente,
          subordinateIds: todos.filter((item) => item.parentDirectorId === agente.id).map((item) => item.id),
        }
      : agente,
  );
}

function entradaSkillCanonica(organizationId: string, doc: SkillPopDocument): SkillCatalogEntry {
  void organizationId;
  return {
    name: doc.frontmatter.name,
    agentId: doc.frontmatter.agentId,
    directorId: doc.frontmatter.directorId,
    description: doc.frontmatter.description,
    source: "canonical_git",
    status: "ativo",
    version: doc.frontmatter.version,
    versao: null,
    hasOverride: false,
    deletable: false,
    frontmatter: { ...doc.frontmatter },
    instructions: doc.instructions,
    references: { ...doc.references },
    atualizadoEm: null,
  };
}

function versoesSkillPreview(organizationId: string): Record<string, SkillVersionRecord[]> {
  if (organizationId === PREVIEW_ORG_MAXIMA_ID) {
    const baseProposta = PREVIEW_SKILL_POPS[skillIdDoAgente(CANONICAL_AGENT_IDS.MAX_PROPOSTA_MARGEM)];
    const resultado: Record<string, SkillVersionRecord[]> = {};
    if (baseProposta) {
      const nome = baseProposta.frontmatter.name;
      resultado[nome] = [
        {
          id: previewId(2701),
          organizationId,
          skillName: nome,
          agentId: CANONICAL_AGENT_IDS.MAX_PROPOSTA_MARGEM,
          versao: 1,
          status: "ativo",
          frontmatter: { ...baseProposta.frontmatter, version: "1.0.1" },
          instructions: `${baseProposta.instructions}\n\n## Ajuste da Organização\n- Margem mínima da Máxima: 18% (parâmetro da Organização).`,
          references: { ...baseProposta.references },
          notaVersao: "Override inicial: margem mínima de 18% explícita no POP.",
          criadoPor: "Helena Prado",
          criadoEm: "2026-11-30T14:00:00.000Z",
          deletedAt: null,
        },
        {
          id: previewId(2702),
          organizationId,
          skillName: nome,
          agentId: CANONICAL_AGENT_IDS.MAX_PROPOSTA_MARGEM,
          versao: 2,
          status: "ativo",
          frontmatter: { ...baseProposta.frontmatter, version: "1.0.2", triggers: [...baseProposta.frontmatter.triggers, "desconto"] },
          instructions: `${baseProposta.instructions}\n\n## Ajuste da Organização\n- Margem mínima da Máxima: 18% (parâmetro da Organização).\n- Pedido de desconto acima de 5% abre Tela Vermelha automaticamente.`,
          references: { ...baseProposta.references },
          notaVersao: "Gatilho de desconto e regra de 5% adicionados após reunião comercial.",
          criadoPor: "Helena Prado",
          criadoEm: "2026-12-12T16:40:00.000Z",
          deletedAt: null,
        },
      ];
    }
    resultado["pop-max-renovacao-contratos"] = [
      {
        id: previewId(2703),
        organizationId,
        skillName: "pop-max-renovacao-contratos",
        agentId: "max-renovacao-contratos",
        versao: 1,
        status: "sandbox",
        frontmatter: {
          name: "pop-max-renovacao-contratos",
          description: "Aviso de renovação dos contratos de consultoria da Carteira 30 dias antes do vencimento.",
          agentId: "max-renovacao-contratos",
          directorId: CANONICAL_AGENT_IDS.DIR_CONSULTORIA,
          front: "interna",
          minNivelPermissao: 2,
          triggers: ["renovação", "vencimento de contrato"],
          requiredDeterministicTools: [],
          requiredExternalCapabilities: ["central_maxima_carteira", "agenda_consultores"],
          requiresCrossModelAudit: false,
          requiresHitl: false,
          irreversibleAction: null,
          version: "1.0.0",
        },
        instructions:
          "# Renovação de Contratos da Carteira\n\n1. Consultar a Central Máxima e listar contratos com vencimento em até 30 dias.\n2. Avisar o consultor responsável com Organização, contrato e data.\n3. Nunca alterar contrato — apenas avisar.",
        references: {},
        notaVersao: "Criado no Studio.",
        criadoPor: "Rafael Menezes",
        criadoEm: "2026-12-16T18:20:00.000Z",
        deletedAt: null,
      },
    ];
    return resultado;
  }
  return {};
}

/** Catálogo de POPs (`SKILL.md`) efetivo de preview: Git ⊕ overrides/customizados da Organização. */
export function getPreviewSkills(organizationId: string): SkillCatalogEntry[] {
  const versoes = versoesSkillPreview(organizationId);
  const entradas = Object.values(PREVIEW_SKILL_POPS).map((doc) => {
    const base = entradaSkillCanonica(organizationId, doc);
    const historico = versoes[doc.frontmatter.name];
    const ultima = historico?.[historico.length - 1];
    if (!ultima) return base;
    return {
      ...base,
      source: "organization_override" as const,
      status: ultima.status,
      version: ultima.frontmatter.version,
      versao: ultima.versao,
      hasOverride: true,
      deletable: true,
      frontmatter: { ...ultima.frontmatter },
      instructions: ultima.instructions,
      atualizadoEm: ultima.criadoEm,
    };
  });
  const nomesCanonicos = new Set(entradas.map((entrada) => entrada.name));
  for (const [nome, historico] of Object.entries(versoes)) {
    if (nomesCanonicos.has(nome)) continue;
    const ultima = historico[historico.length - 1];
    if (!ultima) continue;
    entradas.push({
      name: nome,
      agentId: ultima.agentId,
      directorId: ultima.frontmatter.directorId,
      description: ultima.frontmatter.description,
      source: "custom",
      status: ultima.status,
      version: ultima.frontmatter.version,
      versao: ultima.versao,
      hasOverride: false,
      deletable: true,
      frontmatter: { ...ultima.frontmatter },
      instructions: ultima.instructions,
      references: { ...ultima.references },
      atualizadoEm: ultima.criadoEm,
    });
  }
  return entradas;
}

export function getPreviewSkillVersoes(organizationId: string, skillName: string): SkillVersionRecord[] {
  return [...(versoesSkillPreview(organizationId)[skillName] ?? [])].sort((a, b) => b.versao - a.versao);
}

// ---------------------------------------------------------------------------
// Personas do Playground Multi-Persona
// ---------------------------------------------------------------------------

const GRUPO_CONFINAMENTO_SANTA_CLARA = {
  wahaGroupId: "120363041234567890@g.us",
  nome: "Confinamento Santa Clara · Lote 12",
};

export const PREVIEW_PERSONAS: PlaygroundPersona[] = [
  {
    userId: previewId(2801),
    organizationId: PREVIEW_ORG_MAXIMA_ID,
    nome: "Helena Prado",
    telefoneWhatsapp: "5565999110001",
    maxNivelPermissao: 4,
    papeis: ["Diretor Financeiro & Controladoria"],
    carteira: PREVIEW_CARTEIRAS[PREVIEW_ORG_MAXIMA_ID]?.map((entrada) => ({ ...entrada, nivelPermissao: 4 as const })) ?? [],
    grupos: [],
  },
  {
    userId: previewId(2802),
    organizationId: PREVIEW_ORG_MAXIMA_ID,
    nome: "Rafael Menezes",
    telefoneWhatsapp: "5565999110002",
    maxNivelPermissao: 3,
    papeis: ["Consultor Técnico Sênior"],
    carteira: PREVIEW_CARTEIRAS[PREVIEW_ORG_MAXIMA_ID]?.map((entrada) => ({ ...entrada })) ?? [],
    grupos: [],
  },
  {
    userId: previewId(2803),
    organizationId: PREVIEW_ORG_MAXIMA_ID,
    nome: "Paula Ribeiro",
    telefoneWhatsapp: "5565999110003",
    maxNivelPermissao: 2,
    papeis: ["Executiva Comercial"],
    carteira: (PREVIEW_CARTEIRAS[PREVIEW_ORG_MAXIMA_ID] ?? [])
      .filter((entrada) => entrada.targetOrganizationId === PREVIEW_ORG_BOA_ESPERANCA_ID)
      .map((entrada) => ({ ...entrada })),
    grupos: [],
  },
  {
    userId: previewId(2804),
    organizationId: PREVIEW_ORG_SANTA_CLARA_ID,
    nome: "Marcos Tavares",
    telefoneWhatsapp: "5565999220001",
    maxNivelPermissao: 2,
    papeis: ["Gerente de Confinamento"],
    carteira: [],
    grupos: [{ ...GRUPO_CONFINAMENTO_SANTA_CLARA }],
  },
  {
    userId: previewId(2805),
    organizationId: PREVIEW_ORG_SANTA_CLARA_ID,
    nome: "José Aparecido",
    telefoneWhatsapp: "5565999220002",
    maxNivelPermissao: 1,
    papeis: ["Vaqueiro · Coleta de Campo"],
    carteira: [],
    grupos: [{ ...GRUPO_CONFINAMENTO_SANTA_CLARA }],
  },
];

export function getPreviewPersonas(organizationId: string): PlaygroundPersona[] {
  return PREVIEW_PERSONAS.filter((persona) => persona.organizationId === organizationId).map((persona) => ({
    ...persona,
    papeis: [...persona.papeis],
    carteira: persona.carteira.map((entrada) => ({ ...entrada })),
    grupos: persona.grupos.map((grupo) => ({ ...grupo })),
  }));
}

// ---------------------------------------------------------------------------
// Raio-X de preview (respostas canônicas por cenário quando o servidor está offline)
// ---------------------------------------------------------------------------

function normalizarTextoPreview(texto: string): string {
  return texto
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

function respostaBasePreview(
  req: PlaygroundSimulateRequest,
  persona: PlaygroundPersona | undefined,
  agoraIso: string,
): PlaygroundSimulateResponse {
  const emGrupo = req.channel === "whatsapp_group" || req.isGroup === true;
  const alvo = req.targetAgentId ?? CANONICAL_AGENT_IDS.ORQUESTRADOR;
  return {
    correlationId: `preview:${gerarIdPreview(`${req.senderPhone}:${req.text}:${agoraIso}`)}`,
    status: "respondido",
    resposta: "",
    chatId: emGrupo ? (req.chatId ?? GRUPO_CONFINAMENTO_SANTA_CLARA.wahaGroupId) : `${req.senderPhone}@c.us`,
    sessionId: req.sessionId ?? `playground:${req.senderPhone}`,
    organizationId: persona?.organizationId ?? null,
    effectiveOrganizationId: req.targetOrganizationId ?? persona?.organizationId ?? null,
    routing: null,
    trail: [CANONICAL_AGENT_IDS.ORQUESTRADOR],
    loadedSkills: [],
    toolLog: [],
    toolCalls: [],
    toolResults: [],
    toolResolutions: [],
    guardrailEvents: [],
    telaVermelhaId: null,
    workflowRunId: null,
    delivered: false,
    latencyMs: 0,
    modelUsed: null,
    targetAgentId: alvo,
    mode: alvo === CANONICAL_AGENT_IDS.ORQUESTRADOR ? "orquestrador" : "direto",
  };
}

function comFerramentas(
  resposta: PlaygroundSimulateResponse,
  chamadas: Array<{ agentId: string; toolId: string; input: unknown; output: unknown; kind: "deterministica" | "externa" }>,
  agoraIso: string,
): PlaygroundSimulateResponse {
  const orgId = resposta.effectiveOrganizationId ?? resposta.organizationId ?? PREVIEW_ORG_MAXIMA_ID;
  return {
    ...resposta,
    toolLog: chamadas.map((chamada) => ({ ...chamada, organizationId: orgId, at: agoraIso })),
    toolCalls: chamadas.map(({ agentId, toolId, input, kind }) => ({ agentId, toolId, input, kind })),
    toolResults: chamadas.map(({ agentId, toolId, output }) => ({ agentId, toolId, output })),
  };
}

/** Gera um Raio-X plausível para o Playground em Modo Preview Local. */
export function simularChatPreview(
  req: PlaygroundSimulateRequest,
  agoraIso: string = PREVIEW_NOW_ISO,
): PlaygroundSimulateResponse {
  const persona = PREVIEW_PERSONAS.find((item) => item.telefoneWhatsapp === req.senderPhone);
  const base = respostaBasePreview(req, persona, agoraIso);
  const texto = normalizarTextoPreview(req.text);
  const emGrupo = base.chatId.endsWith("@g.us");
  const primeiroNome = persona?.nome.split(" ")[0] ?? "";

  if (!persona) {
    return {
      ...base,
      status: "nao_autorizado",
      resposta: "Este número não está cadastrado em nenhuma Organização. Procure o administrador da sua fazenda.",
      guardrailEvents: [
        { guard: "identidade", agentId: CANONICAL_AGENT_IDS.ORQUESTRADOR, motivo: "Telefone sem usuário vinculado." },
      ],
      latencyMs: 180,
    };
  }

  if (emGrupo && /(paga|pagamento|boleto|pix|transfer)/.test(texto) && persona.maxNivelPermissao < 4) {
    return {
      ...base,
      status: "nao_autorizado",
      resposta: `${primeiroNome}, pagamento não pode ser pedido pelo grupo e exige Aprovação Humana de Nível 4. Avisei o financeiro da fazenda.`,
      routing: {
        directorId: CANONICAL_AGENT_IDS.DIR_ADM_FINANCEIRO_FAZENDA,
        specialistId: null,
        architect: false,
        score: 0.91,
        motivo: "Intenção de pagamento bancário detectada (Ação Irreversível) — Diretor Adm./Financeiro da Fazenda.",
      },
      trail: [CANONICAL_AGENT_IDS.ORQUESTRADOR, CANONICAL_AGENT_IDS.DIR_ADM_FINANCEIRO_FAZENDA],
      guardrailEvents: [
        {
          guard: "rbac_nivel_permissao",
          agentId: CANONICAL_AGENT_IDS.ORQUESTRADOR,
          motivo: `Pagamento bancário exige Nível 4-Master/Aprovação; remetente tem Nível ${persona.maxNivelPermissao}.`,
        },
        {
          guard: "acao_irreversivel_em_grupo",
          agentId: CANONICAL_AGENT_IDS.ORQUESTRADOR,
          motivo: "Ações Irreversíveis nunca são executadas a partir de grupo WhatsApp.",
        },
      ],
      latencyMs: 640,
      modelUsed: "google/gemini-2.5-flash",
    };
  }

  if (/gmd|ganho medio|ganho de peso/.test(texto)) {
    const agentId = CANONICAL_AGENT_IDS.FAZENDA_CONFINAMENTO;
    return comFerramentas(
      {
        ...base,
        status: "respondido",
        resposta: `${primeiroNome}, GMD do lote 12: 1,15 kg/cab/dia (69 kg em 60 dias). Acima da meta de 1,1 kg do protocolo.`,
        routing: {
          directorId: CANONICAL_AGENT_IDS.DIR_NEGOCIOS_PECUARIA,
          specialistId: agentId,
          architect: false,
          score: 0.96,
          motivo: "Cálculo zootécnico de ganho de peso em confinamento.",
        },
        trail:
          base.mode === "direto"
            ? [base.targetAgentId]
            : [CANONICAL_AGENT_IDS.ORQUESTRADOR, CANONICAL_AGENT_IDS.DIR_NEGOCIOS_PECUARIA, agentId],
        loadedSkills: [{ name: skillIdDoAgente(agentId), agentId, version: "1.0.0", source: "canonical_git" }],
        toolResolutions: [
          {
            agentId,
            organizationId: base.effectiveOrganizationId ?? PREVIEW_ORG_SANTA_CLARA_ID,
            toolIds: ["calcularGMD", "calcularCustoArroba", "avaliarCurvaConsumo", "validarDesvioBalanca"],
            missing: ["balanca_eletronica_lote"],
          },
        ],
        latencyMs: 2140,
        modelUsed: "anthropic/claude-sonnet-5-5",
      },
      [
        {
          agentId,
          toolId: "calcularGMD",
          kind: "deterministica",
          input: { pesoInicialKg: 382, pesoFinalKg: 451, dias: 60, lote: "12" },
          output: { gmdKgDia: 1.15, ganhoTotalKg: 69, metaKgDia: 1.1, situacao: "acima_da_meta" },
        },
      ],
      agoraIso,
    );
  }

  if (/(proposta|margem|desconto)/.test(texto)) {
    const agentId = CANONICAL_AGENT_IDS.MAX_PROPOSTA_MARGEM;
    const tela = getPreviewTelasVermelhas(PREVIEW_ORG_MAXIMA_ID).find(
      (item) => item.agentId === agentId && item.status === "aberta",
    );
    return comFerramentas(
      {
        ...base,
        status: "aguardando_aprovacao",
        resposta:
          "Proposta retida: margem de 12% está abaixo da mínima de 18% da Máxima. Abri uma Tela Vermelha para Aprovação Humana de Nível 4 antes do envio.",
        routing: {
          directorId: CANONICAL_AGENT_IDS.DIR_COMERCIAL_CRESCIMENTO,
          specialistId: agentId,
          architect: false,
          score: 0.93,
          motivo: "Proposta comercial com cálculo de margem para Organização da Carteira.",
        },
        trail: [CANONICAL_AGENT_IDS.ORQUESTRADOR, CANONICAL_AGENT_IDS.DIR_COMERCIAL_CRESCIMENTO, agentId, CANONICAL_AGENT_IDS.AUDITOR_CROSS_MODEL],
        loadedSkills: [
          { name: skillIdDoAgente(agentId), agentId, version: "1.0.2", source: "organization_override" },
        ],
        toolResolutions: [
          {
            agentId,
            organizationId: PREVIEW_ORG_MAXIMA_ID,
            toolIds: ["calcularMargemProposta", "central_maxima_precos"],
            missing: [],
          },
        ],
        guardrailEvents: [
          {
            guard: "margem_minima",
            agentId,
            motivo: "Margem de 12% abaixo do mínimo de 18% da Organização — Ação Irreversível envio_proposta_abaixo_margem.",
          },
        ],
        telaVermelhaId: tela?.id ?? gerarIdPreview(`tela-margem:${agoraIso}`),
        workflowRunId: tela?.workflowRunId ?? "wf-proposta-preview",
        latencyMs: 3480,
        modelUsed: "anthropic/claude-sonnet-5-5",
      },
      [
        {
          agentId,
          toolId: "central_maxima_precos",
          kind: "externa",
          input: { produto: "Núcleo Mineral Confinamento", quantidadeT: 40 },
          output: { custoUnitarioPorT: 2830, precoTabelaPorT: 3450, moeda: "BRL" },
        },
        {
          agentId,
          toolId: "calcularMargemProposta",
          kind: "deterministica",
          input: { custoTotal: 113200, precoProposto: 128636, margemMinimaPercentual: 18 },
          output: { margemPercentual: 12, abaixoDaMinima: true, diferencaPontos: -6 },
        },
      ],
      agoraIso,
    );
  }

  if (/(relatorio|visita)/.test(texto) && persona.carteira.length >= 2 && !req.targetOrganizationId) {
    const opcoes = persona.carteira.map((entrada, indice) => `${indice + 1}) ${entrada.targetOrganizationNome}`).join("  ");
    return {
      ...base,
      status: "desambiguacao",
      resposta: `${primeiroNome}, de qual fazenda é a visita? ${opcoes}`,
      effectiveOrganizationId: null,
      guardrailEvents: [
        {
          guard: "desambiguacao_carteira",
          agentId: CANONICAL_AGENT_IDS.ORQUESTRADOR,
          motivo: `Remetente atende ${persona.carteira.length} Organizações na Carteira e a mensagem não cita a fazenda.`,
        },
      ],
      latencyMs: 820,
      modelUsed: "google/gemini-2.5-flash",
    };
  }

  if (base.mode === "direto") {
    return {
      ...base,
      resposta: `Teste direto do agente ${base.targetAgentId}: mensagem recebida e processada conforme o treinamento atual (Modo Preview Local).`,
      trail: [base.targetAgentId],
      latencyMs: 1310,
      modelUsed: "anthropic/claude-sonnet-5-5",
    };
  }

  return {
    ...base,
    resposta: `Oi ${primeiroNome}! Recebi sua mensagem. Pode detalhar a Unidade e o lote para eu encaminhar ao especialista certo?`,
    routing: {
      directorId: null,
      specialistId: null,
      architect: false,
      score: 0.41,
      motivo: "Intenção ambígua — pedido de complemento antes de rotear.",
    },
    latencyMs: 960,
    modelUsed: "google/gemini-2.5-flash",
  };
}
