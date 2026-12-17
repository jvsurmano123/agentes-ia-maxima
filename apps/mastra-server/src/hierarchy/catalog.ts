/**
 * Manifesto canônico da hierarquia de 3 níveis (ADR-0010) do Ecossistema Máxima IA.
 *
 * - Nível 0 (3): `orquestrador`, `auditor-cross-model`, `arquiteto-agentes`
 * - Nível 1 (7): Diretores de Domínio que comandam, delegam e consolidam
 * - Nível 2 (20): Subagentes Especialistas que executam POPs (`SKILL.md`)
 *
 * Cada especialista é mapeado às suas Ferramentas Determinísticas, Capacidades
 * Externas exigidas (Concessões de Ferramenta), POPs canônicos, flag de auditoria
 * cross-model e Ações Irreversíveis (trava HITL). O manifesto é validado contra
 * `CANONICAL_AGENT_IDS` / `DIRECTOR_TO_SUBORDINATES` de `@maxima/shared-types`
 * no carregamento do módulo — divergência derruba o processo cedo.
 */
import {
  AgentDefinitionSchema,
  CANONICAL_AGENT_IDS,
  DIRECTOR_TO_SUBORDINATES,
  type AcaoIrreversivelTipo,
  type AgentDefinition,
  type AgentFront,
  type AgentTier,
  type CanonicalAgentId,
  type NivelPermissao,
} from "@maxima/shared-types";
import { DEFAULT_AUDITOR_MODEL, DEFAULT_EXECUTOR_MODEL, DEFAULT_ROUTER_MODEL } from "../config.js";

const ID = CANONICAL_AGENT_IDS;

/** Definição canônica estendida com metadados de governança usados pelo runtime. */
export interface MaximaAgentDefinition extends AgentDefinition {
  /** Ações Irreversíveis que o agente pode PROPOR (nunca executar sem Aprovação Humana). */
  irreversibleActions: AcaoIrreversivelTipo[];
  /** Exige dupla Aprovação Humana de Organizações distintas (Ponte B2B). */
  requiresDualApproval: boolean;
  /** Palavras-chave usadas pelo roteador determinístico do `orquestrador`. */
  routingKeywords: string[];
}

interface SpecialistSpec {
  id: CanonicalAgentId;
  nome: string;
  descricao: string;
  skill: string;
  minNivelPermissao: NivelPermissao;
  deterministicToolIds: string[];
  requiredExternalCapabilities: string[];
  requiresCrossModelAudit: boolean;
  irreversibleActions: AcaoIrreversivelTipo[];
  requiresDualApproval?: boolean;
  routingKeywords: string[];
}

interface DirectorSpec {
  id: CanonicalAgentId;
  nome: string;
  front: Exclude<AgentFront, "estrutural">;
  descricao: string;
  routingKeywords: string[];
  specialists: SpecialistSpec[];
}

// ---------------------------------------------------------------------------
// Nível 1 + Nível 2
// ---------------------------------------------------------------------------
const DIRECTORS: DirectorSpec[] = [
  {
    id: ID.DIR_FINANCEIRO_CONTROLADORIA,
    nome: "Diretor Financeiro & Controladoria (Máxima)",
    front: "interna",
    descricao:
      "Comanda caixa/orçamento, régua pós-carregamento de boletos e contas a pagar/receber com conciliação da Organização Máxima.",
    routingKeywords: ["financeiro", "controladoria", "tesouraria"],
    specialists: [
      {
        id: ID.MAX_CAIXA_ORCAMENTO,
        nome: "Caixa & Orçamento (Máxima)",
        descricao: "Posição de caixa em tempo real e previsto vs. ocorrido (compararPrevistoOcorrido).",
        skill: "posicao-caixa-orcamento",
        minNivelPermissao: 2,
        deterministicToolIds: ["compararPrevistoOcorrido"],
        requiredExternalCapabilities: ["erp_caixa_leitura", "erp_orcamento_leitura", "open_finance_saldos"],
        requiresCrossModelAudit: false,
        irreversibleActions: [],
        routingKeywords: ["caixa", "posicao de caixa", "saldo", "orcamento", "previsto", "ocorrido", "fluxo de caixa"],
      },
      {
        id: ID.MAX_FATURAMENTO_BOLETOS,
        nome: "Faturamento & Boletos (Máxima)",
        descricao:
          "Régua pós-carregamento: NF → conferência/emissão de boleto → envio → vencimento/prorrogação/cobrança. HITL obrigatório.",
        skill: "regua-pos-carregamento-boletos",
        minNivelPermissao: 3,
        deterministicToolIds: [],
        requiredExternalCapabilities: ["erp_faturamento_nf", "erp_boletos_emissao", "erp_contas_receber"],
        requiresCrossModelAudit: true,
        irreversibleActions: ["emissao_boleto", "prorrogacao_boleto"],
        routingKeywords: ["boleto", "prorrogacao", "prorrogar", "faturamento", "vencimento", "pos-carregamento", "regua"],
      },
      {
        id: ID.MAX_CONTAS_CONCILIACAO,
        nome: "Contas a Pagar/Receber & Conciliação (Máxima)",
        descricao:
          "Contas a pagar/receber, conciliação bancária e classificação no Plano de Contas Matricial (ratearPlanoMatricial).",
        skill: "contas-pagar-conciliacao",
        minNivelPermissao: 3,
        deterministicToolIds: ["ratearPlanoMatricial"],
        requiredExternalCapabilities: [
          "erp_contas_pagar_receber",
          "open_finance_extratos",
          "open_finance_iniciacao_pagamento",
        ],
        requiresCrossModelAudit: true,
        irreversibleActions: ["pagamento_bancario"],
        routingKeywords: ["contas a pagar", "contas a receber", "conciliacao", "conciliar", "pagamento", "pagar fornecedor"],
      },
    ],
  },
  {
    id: ID.DIR_OPERACOES_INDUSTRIA,
    nome: "Diretor de Operações, Compras & Indústria (Máxima)",
    front: "interna",
    descricao:
      "Comanda compras de matéria-prima, PCP/expedição e custo real de estoque/formulação da fábrica Máxima.",
    routingKeywords: ["fabrica", "industria", "operacoes"],
    specialists: [
      {
        id: ID.MAX_COMPRAS_MATERIA_PRIMA,
        nome: "Compras de Matéria-Prima (Máxima)",
        descricao:
          "Radar de estoque de MP, última compra vs. médio, impacto cambial, cotação ativa e pedido-mãe. HITL no fechamento.",
        skill: "cotacao-materia-prima-pedido-mae",
        minNivelPermissao: 2,
        deterministicToolIds: ["calcularImpactoCambialCompra", "calcularEstoqueSeguranca"],
        requiredExternalCapabilities: ["erp_estoque_mp", "erp_compras_pedidos", "cambio_ptax_mercado"],
        requiresCrossModelAudit: false,
        irreversibleActions: ["fechamento_compra"],
        routingKeywords: ["materia-prima", "materia prima", "pedido-mae", "pedido mae", "cambio", "dolar", "ureia", "cotacao de mp"],
      },
      {
        id: ID.MAX_INDUSTRIA_PCP,
        nome: "Indústria / PCP & Expedição (Máxima)",
        descricao: "Carteira de pedidos, toneladas em aberto, produção, separação, carregamento e expedição.",
        skill: "carteira-pcp-expedicao",
        minNivelPermissao: 1,
        deterministicToolIds: [],
        requiredExternalCapabilities: ["erp_carteira_pedidos", "erp_pcp_producao", "erp_expedicao_carregamento"],
        requiresCrossModelAudit: false,
        irreversibleActions: [],
        routingKeywords: ["toneladas em aberto", "carteira de pedidos", "pcp", "producao", "expedicao", "separacao"],
      },
      {
        id: ID.MAX_CUSTOS_ESTOQUE_FABRICA,
        nome: "Custos & Estoque da Fábrica (Máxima)",
        descricao: "Entrada de MP × bateladas × custo real atualizado de formulação (alimenta a trava de margem).",
        skill: "custo-real-estoque-fabrica",
        minNivelPermissao: 2,
        deterministicToolIds: [],
        requiredExternalCapabilities: ["erp_estoque_mp", "erp_bateladas_formulacao", "erp_custos_industria"],
        requiresCrossModelAudit: false,
        irreversibleActions: [],
        routingKeywords: ["custo real", "batelada", "formulacao", "custo de fabrica", "estoque da fabrica"],
      },
    ],
  },
  {
    id: ID.DIR_COMERCIAL_CRESCIMENTO,
    nome: "Diretor Comercial, Expansão & Marketing (Máxima)",
    front: "interna",
    descricao: "Comanda SDR/expansão, validação de propostas com trava de margem e marketing/conteúdo.",
    routingKeywords: ["comercial", "vendas"],
    specialists: [
      {
        id: ID.MAX_SDR_EXPANSAO,
        nome: "SDR & Expansão Territorial (Máxima)",
        descricao: "Atendimento SDR humanizado, qualificação de fazendas e inteligência territorial.",
        skill: "sdr-expansao-territorial",
        minNivelPermissao: 1,
        deterministicToolIds: [],
        requiredExternalCapabilities: ["crm_leads_pipeline", "inteligencia_territorial_fazendas"],
        requiresCrossModelAudit: false,
        irreversibleActions: [],
        routingKeywords: ["lead", "prospeccao", "prospectar", "sdr", "expansao", "territorio", "qualificar"],
      },
      {
        id: ID.MAX_PROPOSTA_MARGEM,
        nome: "Proposta & Trava de Margem (Máxima)",
        descricao:
          "Valida propostas via calcularMargemProposta — Tela Vermelha automática se violar a margem mínima.",
        skill: "validacao-proposta-margem",
        minNivelPermissao: 2,
        deterministicToolIds: ["calcularMargemProposta"],
        requiredExternalCapabilities: ["erp_custos_industria", "crm_propostas_comerciais", "tabela_fretes"],
        requiresCrossModelAudit: true,
        irreversibleActions: ["envio_proposta_abaixo_margem"],
        routingKeywords: ["proposta", "margem", "desconto", "preco por tonelada", "tabela de preco"],
      },
      {
        id: ID.MAX_MARKETING_CONTEUDO,
        nome: "Marketing & Conteúdo (Máxima)",
        descricao: "Pauta, conteúdo técnico-comercial e campanhas. HITL antes de qualquer publicação pública.",
        skill: "marketing-conteudo-campanhas",
        minNivelPermissao: 2,
        deterministicToolIds: [],
        requiredExternalCapabilities: ["calendario_editorial_campanhas", "canais_publicacao_marketing"],
        requiresCrossModelAudit: false,
        irreversibleActions: ["publicacao_marketing"],
        routingKeywords: ["marketing", "conteudo", "campanha", "post", "instagram", "publicacao", "publicar"],
      },
    ],
  },
  {
    id: ID.DIR_CONSULTORIA,
    nome: "Diretor de Consultoria Técnico-Financeira (Máxima)",
    front: "interna",
    descricao:
      "Comanda pré-visita/rota, relatório de visita por áudio (com desambiguação de Carteira) e planos de ação/onboarding.",
    routingKeywords: ["consultoria", "consultor"],
    specialists: [
      {
        id: ID.MAX_PRE_VISITA_ROTA,
        nome: "Pré-Visita & Rota (Máxima)",
        descricao: "Dossiê pré-visita a partir das Ferramentas Externas da Carteira + agenda e rota semanal.",
        skill: "pre-visita-rota-carteira",
        minNivelPermissao: 2,
        deterministicToolIds: [],
        requiredExternalCapabilities: ["central_maxima_visitas", "maxsync_indicadores_fazenda", "agenda_rotas_consultoria"],
        requiresCrossModelAudit: false,
        irreversibleActions: [],
        routingKeywords: ["pre-visita", "pre visita", "dossie", "preparar visita", "rota semanal", "agenda de visitas"],
      },
      {
        id: ID.MAX_RELATORIO_VISITA,
        nome: "Relatório de Visita (Máxima)",
        descricao:
          "Relatório técnico-financeiro por áudio no 1:1 com desambiguação obrigatória de Organização na Carteira.",
        skill: "relatorio-visita-audio",
        minNivelPermissao: 2,
        deterministicToolIds: [],
        requiredExternalCapabilities: ["central_maxima_relatorios", "maxsync_indicadores_fazenda"],
        requiresCrossModelAudit: false,
        irreversibleActions: [],
        routingKeywords: ["relatorio de visita", "relatorio da visita", "visita tecnica"],
      },
      {
        id: ID.MAX_PLANOS_ACAO_ONBOARDING,
        nome: "Planos de Ação & Onboarding (Máxima)",
        descricao: "Gestão/cobrança de planos de ação da Carteira e onboarding guiado de nova Organização cliente.",
        skill: "planos-acao-onboarding-fazenda",
        minNivelPermissao: 2,
        deterministicToolIds: [],
        requiredExternalCapabilities: ["central_maxima_planos_acao", "ingestao_kml_documentos"],
        requiresCrossModelAudit: false,
        irreversibleActions: [],
        routingKeywords: ["plano de acao", "planos de acao", "onboarding", "kml", "cadastrar fazenda"],
      },
    ],
  },
  {
    id: ID.DIR_NEGOCIOS_PECUARIA,
    nome: "Diretor de Negócios & Pecuária (Fazenda)",
    front: "cliente",
    descricao:
      "Comanda confinamento, pastagem/solo, sal mineral/rotas, rotina de campo e questionador técnico-financeiro da fazenda.",
    routingKeywords: ["pecuaria", "rebanho", "gado", "boi"],
    specialists: [
      {
        id: ID.FAZENDA_CONFINAMENTO,
        nome: "Confinamento (Fazenda)",
        descricao:
          "Curva de consumo, desvio de trato/balança, GMD e custo da arroba com cobrança ativa de evidências. Nunca altera dieta sozinho.",
        skill: "auditoria-diaria-confinamento",
        minNivelPermissao: 1,
        deterministicToolIds: ["avaliarCurvaConsumo", "validarDesvioBalanca", "calcularGMD", "calcularCustoArroba"],
        requiredExternalCapabilities: ["maxsync_confinamento_tratos", "balanca_trato_leitura"],
        requiresCrossModelAudit: true,
        irreversibleActions: [],
        routingKeywords: ["confinamento", "trato", "cocho", "consumo", "balanca", "gmd", "ganho medio", "curral", "arroba", "fezes", "bebedouro"],
      },
      {
        id: ID.FAZENDA_PASTAGEM_SOLO,
        nome: "Pastagem & Solo (Fazenda)",
        descricao: "Farol de pastagem (Azul/Verde/Amarelo/Vermelho), carga/suporte, invasoras, rotação e uso do solo.",
        skill: "farol-pastagem-uso-solo",
        minNivelPermissao: 1,
        deterministicToolIds: ["classificarFarolPasto"],
        requiredExternalCapabilities: ["maxsync_pastagens_lotes", "mapas_kml_areas"],
        requiresCrossModelAudit: false,
        irreversibleActions: [],
        routingKeywords: ["pasto", "pastagem", "farol", "lotacao", "capim", "invasoras", "rotacao", "uso do solo"],
      },
      {
        id: ID.FAZENDA_SAL_ROTAS,
        nome: "Sal Mineral & Rotas (Fazenda)",
        descricao: "Distribuição e estoque de sal mineral, rotas em mapa, validação de GPS e tempo de rota.",
        skill: "rotas-estoque-sal-mineral",
        minNivelPermissao: 1,
        deterministicToolIds: ["calcularEstoqueSeguranca"],
        requiredExternalCapabilities: ["maxsync_rotas_sal_gps", "estoque_insumos_leitura"],
        requiresCrossModelAudit: false,
        irreversibleActions: [],
        routingKeywords: ["sal mineral", "rota do sal", "rotas de sal", "gps", "suplemento mineral", "cocho de sal"],
      },
      {
        id: ID.FAZENDA_CAMPO_ROTINA,
        nome: "Campo & Rotina Diária (Fazenda)",
        descricao: "Registro por áudio de medicação/manejo/diesel/manutenção/cerca e rotina diária das 7h.",
        skill: "registro-campo-rotina-diaria",
        minNivelPermissao: 1,
        deterministicToolIds: [],
        requiredExternalCapabilities: ["maxsync_manejo_escrita", "erp_fazenda_apontamentos"],
        requiresCrossModelAudit: false,
        irreversibleActions: [],
        routingKeywords: ["medicacao", "vacina", "manejo", "manutencao", "cerca", "apontamento", "registro de campo", "abastecimento"],
      },
      {
        id: ID.FAZENDA_QUESTIONADOR,
        nome: "Questionador Técnico-Financeiro (Fazenda)",
        descricao:
          "Auditor preditivo da metodologia Máxima (simularCenarioPecuario): questiona decisões, postura anti-bajulação.",
        skill: "questionador-tecnico-financeiro",
        minNivelPermissao: 2,
        deterministicToolIds: ["simularCenarioPecuario", "calcularCustoArroba"],
        requiredExternalCapabilities: [
          "maxsync_indicadores_fazenda",
          "erp_fazenda_financeiro_leitura",
          "mercado_arroba_insumos",
        ],
        requiresCrossModelAudit: true,
        irreversibleActions: [],
        routingKeywords: ["simular", "simulacao", "cenario", "vale a pena", "viabilidade", "questionar", "estrategia"],
      },
    ],
  },
  {
    id: ID.DIR_ADM_FINANCEIRO_FAZENDA,
    nome: "Diretor Administrativo-Financeiro (Fazenda)",
    front: "cliente",
    descricao:
      "Comanda controladoria matricial/MaxScan/Open Finance, compras e cotações e recebimento/estoque de segurança da fazenda.",
    routingKeywords: ["administrativo", "financeiro da fazenda"],
    specialists: [
      {
        id: ID.FAZENDA_CONTROLADORIA_MATRICIAL,
        nome: "Controladoria Matricial (Fazenda)",
        descricao:
          "MaxScan (12m de extratos), rateio no Plano de Contas Matricial e Open Finance (Pluggy: leitura + iniciação com confirmação no app).",
        skill: "maxscan-plano-matricial-open-finance",
        minNivelPermissao: 3,
        deterministicToolIds: ["ratearPlanoMatricial", "compararPrevistoOcorrido"],
        requiredExternalCapabilities: [
          "open_finance_extratos",
          "open_finance_iniciacao_pagamento",
          "ingestao_extrato_ofx_pdf",
        ],
        requiresCrossModelAudit: true,
        irreversibleActions: ["pagamento_bancario"],
        routingKeywords: ["maxscan", "plano matricial", "plano de contas", "extrato", "rateio", "centro de custo", "open finance", "custo de diesel", "despesa", "gasto"],
      },
      {
        id: ID.FAZENDA_COMPRAS_COTACOES,
        nome: "Compras & Cotações (Fazenda)",
        descricao: "Solicitação de compra → cotação → Aprovação Humana → pedido-mãe → cobrança de entregas parciais.",
        skill: "compras-cotacoes-fazenda",
        minNivelPermissao: 2,
        deterministicToolIds: [],
        requiredExternalCapabilities: ["erp_fazenda_compras", "fornecedores_cotacao"],
        requiresCrossModelAudit: false,
        irreversibleActions: ["fechamento_compra"],
        routingKeywords: ["solicitacao de compra", "cotacao", "cotar", "pedido de compra", "fornecedor", "comprar"],
      },
      {
        id: ID.FAZENDA_ESTOQUE_RECEBIMENTO,
        nome: "Estoque & Recebimento (Fazenda)",
        descricao: "Recebimento por foto/XML da NF → lançamento na Ferramenta Externa + estoque de segurança.",
        skill: "recebimento-nf-estoque-seguranca",
        minNivelPermissao: 1,
        deterministicToolIds: ["calcularEstoqueSeguranca"],
        requiredExternalCapabilities: ["ingestao_nf_xml_foto", "erp_fazenda_estoque_escrita"],
        requiresCrossModelAudit: false,
        irreversibleActions: [],
        routingKeywords: ["recebimento", "recebi", "chegou mercadoria", "xml", "estoque de seguranca", "entrada de estoque"],
      },
    ],
  },
  {
    id: ID.DIR_PONTE_COMERCIAL,
    nome: "Diretor da Ponte Comercial B2B (Fazenda ↔ Fábrica Máxima)",
    front: "ponte_b2b",
    descricao:
      "Comanda reposição de núcleo com pré-pedido sob dupla Aprovação Humana e rastreio de carga/NF da fábrica até a porteira.",
    routingKeywords: ["ponte comercial", "fabrica maxima", "b2b"],
    specialists: [
      {
        id: ID.PONTE_REPOSICAO_PEDIDO,
        nome: "Reposição de Núcleo & Pedido B2B",
        descricao:
          "Monitora estoque de segurança de núcleo mineral, cota proativamente e gera pré-pedido com dupla Aprovação Humana.",
        skill: "reposicao-nucleo-pedido-b2b",
        minNivelPermissao: 2,
        deterministicToolIds: ["calcularEstoqueSeguranca", "calcularMargemProposta"],
        requiredExternalCapabilities: ["estoque_insumos_leitura", "erp_maxima_comercial_cotacao", "erp_maxima_pedidos_b2b"],
        requiresCrossModelAudit: true,
        irreversibleActions: ["confirmacao_pedido_b2b"],
        requiresDualApproval: true,
        routingKeywords: ["nucleo", "reposicao", "recompra", "pre-pedido", "pedido b2b", "pedido de nucleo"],
      },
      {
        id: ID.PONTE_RASTREIO_NF,
        nome: "Rastreio de Carga & NF B2B",
        descricao: "Acompanha a carga da fábrica até a porteira e entrega NF/boleto para provisão na controladoria da fazenda.",
        skill: "rastreio-carga-entrega-nf",
        minNivelPermissao: 1,
        deterministicToolIds: [],
        requiredExternalCapabilities: ["erp_expedicao_carregamento", "erp_faturamento_nf", "erp_fazenda_contas_pagar_provisao"],
        requiresCrossModelAudit: false,
        irreversibleActions: [],
        routingKeywords: ["rastrear carga", "rastreio", "onde esta a carga", "entrega da fabrica", "porteira", "nf da fabrica"],
      },
    ],
  },
];

// ---------------------------------------------------------------------------
// Nível 0
// ---------------------------------------------------------------------------
function level0(): MaximaAgentDefinition[] {
  return [
    {
      id: ID.ORQUESTRADOR,
      nome: "Orquestrador (Ponto Único de Contato)",
      tier: 0,
      front: "estrutural",
      parentDirectorId: null,
      subordinateIds: [...DIRECTORS.map((d) => d.id), ID.ARQUITETO_AGENTES],
      descricao:
        "Ponto Único de Contato: resolve identidade/RequestContext, desambigua Organização na Carteira e roteia para o Diretor de Nível 1 certo.",
      minNivelPermissao: 0,
      defaultModel: DEFAULT_ROUTER_MODEL,
      deterministicToolIds: [],
      requiredExternalCapabilities: [],
      skillIds: [],
      requiresCrossModelAudit: false,
      hasIrreversibleActions: false,
      status: "ativo",
      irreversibleActions: [],
      requiresDualApproval: false,
      routingKeywords: [],
    },
    {
      id: ID.AUDITOR_CROSS_MODEL,
      nome: "Auditor Cross-Model (Camada 3)",
      tier: 0,
      front: "estrutural",
      parentDirectorId: null,
      subordinateIds: [],
      descricao:
        "Auditoria independente em outra família de modelo, SEM histórico do executor: confere números, dados brutos e aderência ao POP.",
      minNivelPermissao: 0,
      defaultModel: DEFAULT_AUDITOR_MODEL,
      auditorModel: DEFAULT_AUDITOR_MODEL,
      deterministicToolIds: [],
      requiredExternalCapabilities: [],
      skillIds: [],
      requiresCrossModelAudit: false,
      hasIrreversibleActions: false,
      status: "ativo",
      irreversibleActions: [],
      requiresDualApproval: false,
      routingKeywords: [],
    },
    {
      id: ID.ARQUITETO_AGENTES,
      nome: "Arquiteto de Agentes e Metodologias",
      tier: 0,
      front: "estrutural",
      parentDirectorId: null,
      subordinateIds: [],
      descricao:
        "Entrevista demandas, gera AgentDefinition + SKILL.md em sandbox, sinaliza Ferramentas Determinísticas faltantes e exige Aprovação Humana Nível 4.",
      minNivelPermissao: 2,
      defaultModel: DEFAULT_EXECUTOR_MODEL,
      deterministicToolIds: [],
      requiredExternalCapabilities: [],
      skillIds: [],
      requiresCrossModelAudit: false,
      hasIrreversibleActions: true,
      status: "ativo",
      irreversibleActions: ["ativacao_agente_sandbox"],
      requiresDualApproval: false,
      routingKeywords: ["criar agente", "novo agente", "nova metodologia", "novo pop", "nova skill", "arquiteto"],
    },
  ];
}

function buildCatalog(): MaximaAgentDefinition[] {
  const out: MaximaAgentDefinition[] = [...level0()];
  for (const d of DIRECTORS) {
    out.push({
      id: d.id,
      nome: d.nome,
      tier: 1,
      front: d.front,
      parentDirectorId: null,
      subordinateIds: d.specialists.map((s) => s.id),
      descricao: d.descricao,
      minNivelPermissao: 0,
      defaultModel: DEFAULT_EXECUTOR_MODEL,
      deterministicToolIds: [],
      requiredExternalCapabilities: [],
      skillIds: [],
      requiresCrossModelAudit: d.specialists.some((s) => s.requiresCrossModelAudit),
      hasIrreversibleActions: d.specialists.some((s) => s.irreversibleActions.length > 0),
      status: "ativo",
      irreversibleActions: [...new Set(d.specialists.flatMap((s) => s.irreversibleActions))],
      requiresDualApproval: d.specialists.some((s) => s.requiresDualApproval === true),
      routingKeywords: d.routingKeywords,
    });
  }
  for (const d of DIRECTORS) {
    for (const s of d.specialists) {
      out.push({
        id: s.id,
        nome: s.nome,
        tier: 2,
        front: d.front,
        parentDirectorId: d.id,
        subordinateIds: [],
        descricao: s.descricao,
        minNivelPermissao: s.minNivelPermissao,
        defaultModel: DEFAULT_EXECUTOR_MODEL,
        ...(s.requiresCrossModelAudit ? { auditorModel: DEFAULT_AUDITOR_MODEL } : {}),
        deterministicToolIds: s.deterministicToolIds,
        requiredExternalCapabilities: s.requiredExternalCapabilities,
        skillIds: [s.skill],
        requiresCrossModelAudit: s.requiresCrossModelAudit,
        hasIrreversibleActions: s.irreversibleActions.length > 0,
        status: "ativo",
        irreversibleActions: s.irreversibleActions,
        requiresDualApproval: s.requiresDualApproval === true,
        routingKeywords: s.routingKeywords,
      });
    }
  }
  return out;
}

/**
 * Manifesto canônico completo derivado de `CANONICAL_AGENT_IDS`/`DIRECTOR_TO_SUBORDINATES`:
 * 3 (Nível 0) + 7 (Nível 1) + 22 (Nível 2) = 32 agentes. O ADR-0010 cita "20 especialistas",
 * mas o mapa canônico de `@maxima/shared-types` (fonte de verdade) tem 22 — um por POP.
 */
export const AGENT_CATALOG: readonly MaximaAgentDefinition[] = Object.freeze(buildCatalog());

const BY_ID = new Map<string, MaximaAgentDefinition>(AGENT_CATALOG.map((a) => [a.id, a]));

export function getAgentDefinition(agentId: string): MaximaAgentDefinition | undefined {
  return BY_ID.get(agentId);
}

export function requireAgentDefinition(agentId: string): MaximaAgentDefinition {
  const def = BY_ID.get(agentId);
  if (!def) throw new Error(`Agente desconhecido no catálogo canônico: ${agentId}`);
  return def;
}

export function listAgentsByTier(tier: AgentTier): MaximaAgentDefinition[] {
  return AGENT_CATALOG.filter((a) => a.tier === tier);
}

export function listDirectors(): MaximaAgentDefinition[] {
  return listAgentsByTier(1);
}

export function listSpecialists(directorId?: string): MaximaAgentDefinition[] {
  return AGENT_CATALOG.filter((a) => a.tier === 2 && (!directorId || a.parentDirectorId === directorId));
}

export function directorOf(specialistId: string): MaximaAgentDefinition | undefined {
  const parent = BY_ID.get(specialistId)?.parentDirectorId;
  return parent ? BY_ID.get(parent) : undefined;
}

/** IDs de skills canônicas referenciadas pelo catálogo (22 POPs). */
export function listCatalogSkillIds(): string[] {
  return [...new Set(AGENT_CATALOG.flatMap((a) => a.skillIds))].sort();
}

/** Árvore serializável para o Admin (`GET /api/admin/hierarchy`). */
export interface HierarchyNode {
  id: string;
  nome: string;
  tier: AgentTier;
  front: AgentFront;
  descricao: string;
  minNivelPermissao: NivelPermissao;
  skillIds: string[];
  deterministicToolIds: string[];
  requiredExternalCapabilities: string[];
  requiresCrossModelAudit: boolean;
  irreversibleActions: AcaoIrreversivelTipo[];
  children: HierarchyNode[];
}

/**
 * Árvore da hierarquia. Sem argumento usa o catálogo canônico; com `lookup` usa as
 * definições EFETIVAS de uma Organização (overrides/customizados − tombstones).
 */
export function buildHierarchyTree(lookup: (agentId: string) => MaximaAgentDefinition | undefined = getAgentDefinition): HierarchyNode {
  const req = (id: string): MaximaAgentDefinition | undefined => lookup(id);
  const toNode = (def: MaximaAgentDefinition): HierarchyNode => ({
    id: def.id,
    nome: def.nome,
    tier: def.tier,
    front: def.front,
    descricao: def.descricao,
    minNivelPermissao: def.minNivelPermissao,
    skillIds: def.skillIds,
    deterministicToolIds: def.deterministicToolIds,
    requiredExternalCapabilities: def.requiredExternalCapabilities,
    requiresCrossModelAudit: def.requiresCrossModelAudit,
    irreversibleActions: def.irreversibleActions,
    children:
      def.tier === 2
        ? []
        : def.subordinateIds
            .map((id) => req(id))
            .filter((d): d is MaximaAgentDefinition => d !== undefined)
            .map((d) => toNode(d)),
  });
  const root = req(ID.ORQUESTRADOR);
  if (!root) throw new Error("Orquestrador ausente no catálogo efetivo.");
  return toNode(root);
}

/**
 * Valida o manifesto contra `@maxima/shared-types` (ids canônicos, mapa
 * Diretor→Subordinados e schema `AgentDefinition`). Lança na primeira divergência.
 */
export function validateCatalog(catalog: readonly MaximaAgentDefinition[] = AGENT_CATALOG): void {
  const canonical = new Set<string>(Object.values(CANONICAL_AGENT_IDS));
  const ids = new Set(catalog.map((a) => a.id));
  if (ids.size !== catalog.length) throw new Error("Catálogo com ids duplicados.");
  for (const id of canonical) if (!ids.has(id)) throw new Error(`Catálogo sem o agente canônico ${id}.`);
  for (const id of ids) if (!canonical.has(id)) throw new Error(`Catálogo com agente não canônico ${id}.`);
  for (const def of catalog) {
    const parsed = AgentDefinitionSchema.safeParse(def);
    if (!parsed.success) throw new Error(`AgentDefinition inválida (${def.id}): ${parsed.error.issues[0]?.message}`);
    if (def.hasIrreversibleActions !== def.irreversibleActions.length > 0) {
      throw new Error(`Flags de Ação Irreversível inconsistentes em ${def.id}.`);
    }
  }
  for (const [directorId, subs] of Object.entries(DIRECTOR_TO_SUBORDINATES)) {
    const dir = catalog.find((a) => a.id === directorId);
    if (!dir || dir.tier !== 1) throw new Error(`Diretor ${directorId} ausente ou fora do Nível 1.`);
    const esperado = [...subs].sort().join(",");
    if ([...dir.subordinateIds].sort().join(",") !== esperado) {
      throw new Error(`Subordinados de ${directorId} divergem de DIRECTOR_TO_SUBORDINATES.`);
    }
    for (const s of subs) {
      const spec = catalog.find((a) => a.id === s);
      if (!spec || spec.tier !== 2 || spec.parentDirectorId !== directorId) {
        throw new Error(`Especialista ${s} não está sob ${directorId} no Nível 2.`);
      }
    }
  }
  const counts = [0, 1, 2].map((t) => catalog.filter((a) => a.tier === t).length);
  const esperadoN1 = Object.keys(DIRECTOR_TO_SUBORDINATES).length;
  const esperadoN2 = Object.values(DIRECTOR_TO_SUBORDINATES).reduce((n, subs) => n + subs.length, 0);
  if (counts[0] !== 3 || counts[1] !== esperadoN1 || counts[2] !== esperadoN2) {
    throw new Error(
      `Hierarquia deve ter 3/${esperadoN1}/${esperadoN2} agentes por nível; encontrado ${counts.join("/")}.`,
    );
  }
}

validateCatalog();
