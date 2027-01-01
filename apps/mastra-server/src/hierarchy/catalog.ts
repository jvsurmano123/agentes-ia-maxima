/**
 * Manifesto canônico da hierarquia de 3 níveis (ADR-0010 + ADR-0011) do Ecossistema Máxima IA,
 * ESPELHANDO O ORGANOGRAMA REAL: os agentes resolvem os problemas dentro do organograma.
 *
 * - Nível 0 (3): `orquestrador` ("Max"), `auditor-cross-model`, `arquiteto-agentes`
 * - Nível 1 (12): áreas do organograma — Máxima/Diretoria de Operações (Financeiro &
 *   Administrativo, Indústria, RH, Produto/Nutrição), Máxima/Diretoria de Expansão
 *   (Comercial, Consultoria/CLC, Marketing, Experiência do Cliente), Fazenda (Gestão &
 *   Resultado, Pecuária, Administrativo & Financeiro) e Ponte B2B
 * - Nível 2 (44): Especialistas, um por família de problema, cada um com o seu POP
 *
 * Este arquivo cuida da ESTRUTURA e da GOVERNANÇA (ferramentas, capacidades, alçadas,
 * Ações Irreversíveis, roteamento). A IDENTIDADE de cada agente (missão, o que resolve,
 * o que não faz, a quem escala) vive em `identidades.ts`. O manifesto é validado contra
 * `CANONICAL_AGENT_IDS` / `DIRECTOR_TO_SUBORDINATES` de `@maxima/shared-types` no
 * carregamento do módulo — divergência derruba o processo cedo.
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
import { IDENTIDADES, type AgentMetodologia } from "./identidades.js";

const ID = CANONICAL_AGENT_IDS;

/** Definição canônica estendida com metadados de governança usados pelo runtime. */
export interface MaximaAgentDefinition extends AgentDefinition {
  /** Ações Irreversíveis que o agente pode PROPOR (nunca executar sem Aprovação Humana). */
  irreversibleActions: AcaoIrreversivelTipo[];
  /** Exige dupla Aprovação Humana de Organizações distintas (Ponte B2B). */
  requiresDualApproval: boolean;
  /** Palavras-chave usadas pelo roteador determinístico do `orquestrador`. */
  routingKeywords: string[];
  /** Identidade na metodologia Máxima (posição no organograma, missão, limites). Ausente em customizados. */
  metodologia?: AgentMetodologia;
}

interface SpecialistSpec {
  id: CanonicalAgentId;
  nome: string;
  /** Uma linha: o que o especialista resolve (vira a descrição da ferramenta `agent-<id>`). */
  descricao: string;
  /** POP principal (`sops/.../<skill>/SKILL.md`). */
  skill: string;
  minNivelPermissao: NivelPermissao;
  deterministicToolIds: string[];
  /**
   * Fontes externas que o agente costuma usar — SÓ documentação (catálogo `docs/03`). Não entra
   * no prompt nem decide acesso: o agente usa o que está conectado ("Suas ferramentas agora").
   */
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

const sp = (s: Omit<SpecialistSpec, "irreversibleActions" | "requiresCrossModelAudit"> & Partial<SpecialistSpec>): SpecialistSpec => ({
  irreversibleActions: [],
  requiresCrossModelAudit: false,
  ...s,
});

// ---------------------------------------------------------------------------
// Nível 1 + Nível 2 — espelho do organograma
// ---------------------------------------------------------------------------
const DIRECTORS: DirectorSpec[] = [
  // ======================= MÁXIMA — DIRETORIA DE OPERAÇÕES =======================
  {
    id: ID.DIR_FINANCEIRO_CONTROLADORIA,
    nome: "Financeiro & Administrativo (Máxima)",
    front: "interna",
    descricao:
      "Área Financeira e Administrativa da Máxima (Diretoria de Operações): caixa × meta, contas a pagar, boletos e cobrança, fiscal, controladoria gerencial e contratos.",
    routingKeywords: ["financeiro", "controladoria", "tesouraria", "administrativo"],
    specialists: [
      sp({
        id: ID.MAX_CAIXA_ORCAMENTO,
        nome: "Tesouraria — Caixa × Meta (Máxima)",
        descricao: "Posição de caixa contra a meta, fluxo de caixa projetado e alerta de caixa da Máxima.",
        skill: "posicao-caixa-meta",
        minNivelPermissao: 2,
        deterministicToolIds: ["compararPrevistoOcorrido", "avaliarDesvioMeta"],
        requiredExternalCapabilities: ["erp_caixa_leitura", "erp_orcamento_leitura", "open_finance_saldos"],
        routingKeywords: ["caixa", "posicao de caixa", "saldo bancario", "saldo em conta", "fluxo de caixa", "meta de caixa", "tesouraria"],
      }),
      sp({
        id: ID.MAX_CONTAS_CONCILIACAO,
        nome: "Contas a Pagar & Conciliação (Máxima)",
        descricao: "Agenda de contas a pagar, fluxo de assinaturas do pagamento e conciliação bancária com classificação matricial.",
        skill: "contas-pagar-conciliacao",
        minNivelPermissao: 3,
        deterministicToolIds: ["ratearPlanoMatricial"],
        requiredExternalCapabilities: ["erp_contas_pagar_receber", "open_finance_extratos", "open_finance_iniciacao_pagamento"],
        requiresCrossModelAudit: true,
        irreversibleActions: ["pagamento_bancario"],
        routingKeywords: ["contas a pagar", "pagamento", "pagar fornecedor", "conciliacao", "conciliar", "lancamento bancario", "agenda de pagamentos"],
      }),
      sp({
        id: ID.MAX_FATURAMENTO_BOLETOS,
        nome: "Boletos, Recebíveis & Cobrança (Máxima)",
        descricao: "Régua do boleto após o carregamento (emissão, envio, vencimento, prorrogação), contas a receber e inadimplência.",
        skill: "regua-boletos-cobranca",
        minNivelPermissao: 3,
        deterministicToolIds: [],
        requiredExternalCapabilities: ["erp_faturamento_nf", "erp_boletos_emissao", "erp_contas_receber"],
        requiresCrossModelAudit: true,
        irreversibleActions: ["emissao_boleto", "prorrogacao_boleto"],
        routingKeywords: ["boleto", "prorrogacao", "prorrogar", "contas a receber", "inadimplencia", "inadimplente", "vencimento", "cobranca de cliente"],
      }),
      sp({
        id: ID.MAX_FISCAL_TRIBUTARIO,
        nome: "Fiscal & Tributário (Máxima)",
        descricao: "Calendário de impostos (vencimentos do dia 25), apuração, notas de entrada e pendências fiscais.",
        skill: "calendario-fiscal-impostos",
        minNivelPermissao: 3,
        deterministicToolIds: [],
        requiredExternalCapabilities: ["erp_fiscal_apuracao", "erp_faturamento_nf"],
        routingKeywords: ["imposto", "impostos", "tributo", "fiscal", "apuracao", "icms", "guia de imposto", "obrigacao acessoria"],
      }),
      sp({
        id: ID.MAX_CONTROLADORIA_GERENCIAL,
        nome: "Controladoria Gerencial (Máxima)",
        descricao: "DRE gerencial, orçamento × realizado por centro de custo, rateio matricial e fechamento mensal da Máxima.",
        skill: "fechamento-gerencial-maxima",
        minNivelPermissao: 2,
        deterministicToolIds: ["calcularDreGerencial", "compararPrevistoOcorrido", "ratearPlanoMatricial", "avaliarDesvioMeta"],
        requiredExternalCapabilities: ["erp_dre_gerencial", "erp_orcamento_leitura"],
        routingKeywords: ["dre", "orcado realizado", "orcamento realizado", "centro de custo", "fechamento mensal", "rateio", "ebitda da maxima", "despesa por area"],
      }),
      sp({
        id: ID.MAX_ADMINISTRATIVO_CONTRATOS,
        nome: "Administrativo & Contratos (Máxima)",
        descricao: "Contratos, documentos, seguros, frota e vencimentos administrativos da Máxima.",
        skill: "gestao-contratos-vencimentos",
        minNivelPermissao: 2,
        deterministicToolIds: [],
        requiredExternalCapabilities: ["gestao_contratos_documentos"],
        routingKeywords: ["contrato", "contratos", "aditivo", "seguro", "frota", "documento vencido", "renovacao de contrato", "alvara"],
      }),
    ],
  },
  {
    id: ID.DIR_OPERACOES_INDUSTRIA,
    nome: "Indústria (Máxima)",
    front: "interna",
    descricao:
      "Indústria Máxima (Diretoria de Operações): PCP e toneladas em aberto, compra de matéria-prima, estoque e custo industrial, expedição e NF.",
    routingKeywords: ["fabrica", "industria", "producao"],
    specialists: [
      sp({
        id: ID.MAX_INDUSTRIA_PCP,
        nome: "PCP & Carteira de Pedidos (Máxima)",
        descricao: "Toneladas em aberto, programação da produção, status do pedido do cliente, pedido-mãe e entregas parciais.",
        skill: "carteira-pcp-toneladas",
        minNivelPermissao: 1,
        deterministicToolIds: ["compararPrevistoOcorrido"],
        requiredExternalCapabilities: ["erp_carteira_pedidos", "erp_pcp_producao", "erp_expedicao_carregamento"],
        routingKeywords: ["toneladas em aberto", "pcp", "programacao de producao", "status do pedido", "pedido do cliente", "entrega parcial", "carteira de pedidos"],
      }),
      sp({
        id: ID.MAX_COMPRAS_MATERIA_PRIMA,
        nome: "Compras de Matéria-Prima (Máxima)",
        descricao: "Compra preditiva de MP (estoque, consumo, dólar), cotação e cobrança de fornecedor, pedido-mãe. Fechamento só com aprovação humana.",
        skill: "compra-preditiva-materia-prima",
        minNivelPermissao: 2,
        deterministicToolIds: ["calcularImpactoCambialCompra", "calcularEstoqueSeguranca"],
        requiredExternalCapabilities: ["erp_estoque_mp", "erp_compras_pedidos", "cambio_ptax_mercado"],
        irreversibleActions: ["fechamento_compra"],
        routingKeywords: ["materia-prima", "materia prima", "cotacao de mp", "fornecedor", "ureia", "dolar", "cambio", "pedido-mae", "pedido mae"],
      }),
      sp({
        id: ID.MAX_CUSTOS_ESTOQUE_FABRICA,
        nome: "Estoque & Custo Industrial (Máxima)",
        descricao: "Estoque de MP e produto acabado, estoque de segurança, custo industrial por tonelada e inventário da fábrica.",
        skill: "custo-industrial-estoque",
        minNivelPermissao: 2,
        deterministicToolIds: ["calcularEstoqueSeguranca", "compararPrevistoOcorrido"],
        requiredExternalCapabilities: ["erp_estoque_mp", "erp_bateladas_formulacao", "erp_custos_industria"],
        routingKeywords: ["estoque da fabrica", "custo industrial", "custo por tonelada", "inventario da fabrica", "produto acabado", "batelada", "estoque de mp"],
      }),
      sp({
        id: ID.MAX_EXPEDICAO_LOGISTICA,
        nome: "Expedição, Frete & NF de Saída (Máxima)",
        descricao: "Carregamento, frete, rota de entrega, emissão da NF de saída (com aprovação humana) e aviso ao cliente para provisionar.",
        skill: "expedicao-nf-entrega",
        minNivelPermissao: 1,
        // Ticket da balança × pedido: fora da tolerância da Ficha vira violação no workflow crítico (Tela Vermelha).
        deterministicToolIds: ["validarDesvioBalanca"],
        requiredExternalCapabilities: ["erp_expedicao_carregamento", "erp_faturamento_nf", "tabela_fretes"],
        irreversibleActions: ["emissao_fiscal"],
        routingKeywords: ["expedicao", "carregamento", "frete", "caminhao", "rota de entrega", "nota de saida", "emitir nota", "transportadora"],
      }),
    ],
  },
  {
    id: ID.DIR_PESSOAS_RH,
    nome: "RH — Pessoas (Máxima)",
    front: "interna",
    descricao: "Recursos Humanos da Máxima (Diretoria de Operações): departamento pessoal, recrutamento, treinamento e desenvolvimento.",
    routingKeywords: ["rh", "recursos humanos", "pessoas"],
    specialists: [
      sp({
        id: ID.MAX_RH_DEPARTAMENTO_PESSOAL,
        nome: "Departamento Pessoal (Máxima)",
        descricao: "Admissão, desligamento, férias, ponto, folha e encargos dos colaboradores da Máxima.",
        skill: "rotina-departamento-pessoal",
        minNivelPermissao: 3,
        deterministicToolIds: [],
        requiredExternalCapabilities: ["rh_folha_ponto"],
        routingKeywords: ["ferias", "folha de pagamento", "ponto", "admissao", "demissao", "desligamento", "holerite", "banco de horas"],
      }),
      sp({
        id: ID.MAX_RH_DESENVOLVIMENTO,
        nome: "Recrutamento & Desenvolvimento (Máxima)",
        descricao: "Vagas e recrutamento, integração, treinamento, avaliação de desempenho e rotatividade dos colaboradores.",
        skill: "recrutamento-desenvolvimento",
        minNivelPermissao: 2,
        deterministicToolIds: [],
        requiredExternalCapabilities: ["rh_cadastro_colaboradores"],
        routingKeywords: ["vaga", "recrutamento", "contratar", "candidato", "treinamento", "avaliacao de desempenho", "rotatividade", "integracao de colaborador"],
      }),
    ],
  },
  {
    id: ID.DIR_PRODUTO_NUTRICAO,
    nome: "Produto & Nutrição (Máxima)",
    front: "interna",
    descricao:
      "Desenvolvimento de Produto e Nutrição da Máxima (Diretoria de Operações): formulação, custo de dieta e suporte técnico do portfólio MAX.",
    routingKeywords: ["nutricao", "produto", "formulacao"],
    specialists: [
      sp({
        id: ID.MAX_NUTRICAO_FORMULACAO,
        nome: "Formulação & Custo de Dieta (Máxima)",
        descricao: "Formulação de núcleos e dietas, custo R$/kg MS, substituição de ingrediente por falta ou preço e checagem de consumo.",
        skill: "formulacao-custo-dieta",
        minNivelPermissao: 2,
        deterministicToolIds: ["calcularCustoDieta", "avaliarCurvaConsumo"],
        requiredExternalCapabilities: ["erp_bateladas_formulacao", "erp_estoque_mp", "tabela_precos_insumos"],
        routingKeywords: ["formulacao", "formular", "custo da dieta", "kg de ms", "materia seca", "substituir ingrediente", "inclusao"],
      }),
      sp({
        id: ID.MAX_SUPORTE_TECNICO_PRODUTO,
        nome: "Suporte Técnico de Produto (Máxima)",
        descricao: "Indicação do produto MAX certo por fase, categoria e época, consumo esperado, ficha técnica e reclamação técnica.",
        skill: "indicacao-tecnica-produto",
        minNivelPermissao: 1,
        deterministicToolIds: ["calcularCustoDieta"],
        requiredExternalCapabilities: ["catalogo_produtos_maxima"],
        routingKeywords: ["nucleo", "qual produto", "ficha tecnica", "consumo esperado", "reclamacao tecnica", "a50", "c120", "s-50", "a-35"],
      }),
    ],
  },
  // ======================= MÁXIMA — DIRETORIA DE EXPANSÃO =======================
  {
    id: ID.DIR_COMERCIAL_CRESCIMENTO,
    nome: "Comercial (Máxima)",
    front: "interna",
    descricao:
      "Comercial da Máxima (Diretoria de Expansão: gerentes regionais, CLC e agente comercial local): prospecção, proposta com trava de margem e recompra da carteira.",
    routingKeywords: ["comercial", "vendas", "venda"],
    specialists: [
      sp({
        id: ID.MAX_SDR_EXPANSAO,
        nome: "Prospecção Inteligente (Máxima)",
        descricao: "Prospecção com inteligência: quem é o produtor, tamanho, licença de confinamento, potencial e cadência de contato.",
        skill: "prospeccao-inteligente",
        minNivelPermissao: 1,
        deterministicToolIds: [],
        requiredExternalCapabilities: ["crm_leads_pipeline", "inteligencia_territorial_fazendas"],
        routingKeywords: ["prospeccao", "prospectar", "lead", "leads", "cliente novo", "licenca de confinamento", "territorio", "sdr"],
      }),
      sp({
        id: ID.MAX_PROPOSTA_MARGEM,
        nome: "Proposta & Margem (Máxima)",
        descricao: "Proposta comercial com trava de margem mínima (custo, frete, prazo). Abaixo da margem, só com aprovação humana.",
        skill: "validacao-proposta-margem",
        minNivelPermissao: 2,
        deterministicToolIds: ["calcularMargemProposta"],
        requiredExternalCapabilities: ["erp_custos_industria", "crm_propostas_comerciais", "tabela_fretes"],
        requiresCrossModelAudit: true,
        irreversibleActions: ["envio_proposta_abaixo_margem"],
        routingKeywords: ["proposta", "margem", "preco de venda", "desconto", "tabela de preco", "cotacao para cliente"],
      }),
      sp({
        id: ID.MAX_CARTEIRA_RECOMPRA,
        nome: "Carteira & Recompra (Máxima)",
        descricao: "Recompra preditiva pelo consumo de cada cliente, clientes sem comprar, meta comercial por região e status para o vendedor.",
        skill: "recompra-preditiva-carteira",
        minNivelPermissao: 1,
        deterministicToolIds: ["calcularEstoqueSeguranca"],
        requiredExternalCapabilities: ["erp_carteira_pedidos", "crm_clientes_carteira"],
        routingKeywords: ["recompra", "cliente sem comprar", "meta comercial", "carteira de clientes", "positivacao", "pos-venda", "pos venda"],
      }),
    ],
  },
  {
    id: ID.DIR_CONSULTORIA,
    nome: "Consultoria & CLC (Máxima)",
    front: "interna",
    descricao:
      "Consultoria da Máxima (Diretoria de Expansão: consultores e CLC): PDCA mensal da carteira, orçamento da fazenda, diagnóstico e onboarding, visitas e comunicação de resultado.",
    routingKeywords: ["consultoria", "consultor", "clc"],
    specialists: [
      sp({
        id: ID.MAX_PDCA_CARTEIRA,
        nome: "PDCA Mensal da Carteira (Máxima)",
        descricao: "Fechamento mensal previsto × ocorrido de cada fazenda da carteira, ranking de desvios e acompanhamento dos planos de ação.",
        skill: "pdca-mensal-carteira",
        minNivelPermissao: 2,
        deterministicToolIds: ["avaliarDesvioMeta", "compararPrevistoOcorrido", "calcularGMD", "calcularCustoArroba", "calcularDreGerencial"],
        requiredExternalCapabilities: ["central_maxima_planejamento", "maxsync_indicadores_fazenda"],
        routingKeywords: ["pdca", "fechamento do mes", "previsto ocorrido", "previsto x ocorrido", "desvios da carteira", "reuniao de resultado", "ranking de desvios"],
      }),
      sp({
        id: ID.MAX_ORCAMENTO_FAZENDA,
        nome: "Orçamento & Planejamento da Fazenda (Máxima)",
        descricao: "Monta e revisa o orçamento da fazenda: premissas, curvas de ganho, evolução de rebanho, análise de compra, DRE e fluxo de caixa projetados.",
        skill: "orcamento-planejamento-fazenda",
        minNivelPermissao: 2,
        deterministicToolIds: [
          "projetarCurvaPeso",
          "calcularResultadoPorCabeca",
          "calcularDreGerencial",
          "simularCenarioPecuario",
          "calcularCustoDieta",
          "calcularIndicadoresRebanho",
        ],
        requiredExternalCapabilities: ["central_maxima_planejamento", "maxsync_indicadores_fazenda", "erp_fazenda_financeiro_leitura"],
        requiresCrossModelAudit: true,
        routingKeywords: ["orcamento da fazenda", "planejamento", "premissas", "curva de ganho", "evolucao de rebanho", "dre projetada", "fluxo de caixa projetado", "replanejar", "orcamento"],
      }),
      sp({
        id: ID.MAX_DIAGNOSTICO_ONBOARDING,
        nome: "Diagnóstico & Onboarding de Cliente (Máxima)",
        descricao: "Diagnóstico de cliente novo (extrato de 12 meses, o que diz × o que produz) e onboarding em 20–30 dias com a Ficha da fazenda.",
        skill: "diagnostico-onboarding-cliente",
        minNivelPermissao: 2,
        deterministicToolIds: ["calcularDreGerencial", "calcularIndicadoresRebanho", "avaliarDesvioMeta"],
        requiredExternalCapabilities: ["ingestao_extrato_ofx_pdf", "ingestao_kml_documentos", "maxsync_indicadores_fazenda"],
        routingKeywords: ["diagnostico", "onboarding", "cliente novo", "implantacao", "kml", "extrato de 12 meses", "ficha da fazenda"],
      }),
      sp({
        id: ID.MAX_PRE_VISITA_ROTA,
        nome: "Agenda, Rota & Pauta de Visita (Máxima)",
        descricao: "Agenda e rota do consultor, pauta pré-visita com os desvios que doem no bolso e as ações vencidas da fazenda.",
        skill: "pauta-pre-visita",
        minNivelPermissao: 1,
        deterministicToolIds: ["avaliarDesvioMeta"],
        requiredExternalCapabilities: ["central_maxima_visitas", "agenda_rotas_consultoria", "maxsync_indicadores_fazenda"],
        routingKeywords: ["pre-visita", "pre visita", "pauta", "agenda", "rota", "roteiro de visita", "proxima visita"],
      }),
      sp({
        id: ID.MAX_RELATORIO_VISITA,
        nome: "Relatório de Visita & Atas (Máxima)",
        descricao: "Transforma áudio de visita ou reunião transcrita em relatório no padrão Máxima e em plano de ação com dono e prazo.",
        skill: "relatorio-visita-plano-acao",
        minNivelPermissao: 1,
        deterministicToolIds: ["avaliarDesvioMeta"],
        requiredExternalCapabilities: ["central_maxima_relatorios", "maxsync_indicadores_fazenda"],
        routingKeywords: ["relatorio de visita", "audio da visita", "ata", "reuniao transcrita", "resumo da visita", "transcricao"],
      }),
      sp({
        id: ID.MAX_COMUNICACAO_RESULTADO,
        nome: "Comunicação de Resultado & PNL (Máxima)",
        descricao: "Prepara a conversa de resultado com o dono (perfil comportamental, escada de valor, objeções) e a mensagem certa para cada nível.",
        skill: "comunicacao-resultado-dono",
        minNivelPermissao: 1,
        deterministicToolIds: [],
        requiredExternalCapabilities: ["central_maxima_relatorios"],
        routingKeywords: ["como falar com o dono", "apresentar resultado", "conversa dificil", "pnl", "perfil do dono", "disc", "objecao"],
      }),
    ],
  },
  {
    id: ID.DIR_MARKETING,
    nome: "Marketing (Máxima)",
    front: "interna",
    descricao: "Marketing da Máxima (Diretoria de Expansão): conteúdo, campanhas e inteligência de mercado pecuário.",
    routingKeywords: ["marketing", "campanha", "mercado"],
    specialists: [
      sp({
        id: ID.MAX_MARKETING_CONTEUDO,
        nome: "Conteúdo & Campanhas (Máxima)",
        descricao: "Calendário editorial, conteúdo técnico, cases de resultado (com autorização do cliente) e campanhas. Publicação só com aprovação humana.",
        skill: "conteudo-campanhas-marketing",
        minNivelPermissao: 1,
        deterministicToolIds: [],
        requiredExternalCapabilities: ["calendario_editorial_campanhas", "canais_publicacao_marketing"],
        irreversibleActions: ["publicacao_marketing"],
        routingKeywords: ["post", "conteudo", "instagram", "publicacao", "case de sucesso", "calendario editorial", "evento", "dia de campo"],
      }),
      sp({
        id: ID.MAX_INTELIGENCIA_MERCADO,
        nome: "Inteligência de Mercado (Máxima)",
        descricao: "Leitura do mercado do boi, da reposição, dos insumos e do câmbio, com fonte e data, para comercial, consultoria e conteúdo.",
        skill: "leitura-mercado-pecuario",
        minNivelPermissao: 0,
        deterministicToolIds: ["calcularResultadoPorCabeca"],
        requiredExternalCapabilities: ["mercado_arroba_insumos", "cambio_ptax_mercado"],
        routingKeywords: ["preco da arroba", "mercado do boi", "boi gordo", "reposicao", "preco do milho", "farelo de soja", "relacao de troca", "cepea"],
      }),
    ],
  },
  {
    id: ID.DIR_EXPERIENCIA_CLIENTE,
    nome: "Inovação & Experiência do Cliente (Máxima)",
    front: "interna",
    descricao:
      "Inovação e Experiência do Cliente da Máxima (Diretoria de Expansão, Key User): saúde da carteira, adoção da IA e integrações de dados dos clientes.",
    routingKeywords: ["experiencia do cliente", "key user", "inovacao"],
    specialists: [
      sp({
        id: ID.MAX_SUCESSO_CLIENTE,
        nome: "Sucesso do Cliente (Máxima)",
        descricao: "Saúde da carteira: engajamento, uso da IA, satisfação, risco de perda e treinamento dos usuários do cliente.",
        skill: "saude-carteira-clientes",
        minNivelPermissao: 1,
        deterministicToolIds: [],
        requiredExternalCapabilities: ["crm_clientes_carteira", "central_maxima_visitas"],
        routingKeywords: ["satisfacao", "nps", "engajamento", "cliente insatisfeito", "risco de perder", "uso da ia", "treinamento de usuario"],
      }),
      sp({
        id: ID.MAX_INTEGRACOES_DADOS,
        nome: "Integrações & Fontes de Dados (Máxima)",
        descricao: "Mapa das fontes de dados de cada cliente, acessos que faltam, qualidade do dado e pedido de nova integração ou novo agente.",
        skill: "mapa-fontes-dados-cliente",
        minNivelPermissao: 2,
        deterministicToolIds: [],
        requiredExternalCapabilities: [],
        routingKeywords: ["integracao", "integrar", "fonte de dados", "acesso ao sistema", "api", "mcp", "farmtell", "conector"],
      }),
    ],
  },
  // ======================= FAZENDA (Organização cliente) =======================
  {
    id: ID.DIR_RESULTADO_FAZENDA,
    nome: "Gestão & Resultado da Fazenda",
    front: "cliente",
    descricao:
      "Gestão e resultado da fazenda (dono e gerente): PDCA mensal, compra e venda de gado, questionamento de decisões, comunicação com a equipe e organograma.",
    routingKeywords: ["resultado", "lucro", "gestao"],
    specialists: [
      sp({
        id: ID.FAZENDA_PDCA_RESULTADO,
        nome: "PDCA & Resultado da Fazenda",
        descricao: "Resultado do mês previsto × ocorrido (DRE, EBITDA, lucro/ha, custo da @), investigação de causa e plano de ação.",
        skill: "fechamento-mensal-pdca",
        minNivelPermissao: 2,
        deterministicToolIds: [
          "avaliarDesvioMeta",
          "compararPrevistoOcorrido",
          "calcularDreGerencial",
          "calcularCustoArroba",
          "calcularGMD",
          "calcularGanhoCarcaca",
        ],
        requiredExternalCapabilities: ["maxsync_indicadores_fazenda", "erp_fazenda_financeiro_leitura", "central_maxima_planejamento"],
        requiresCrossModelAudit: true,
        routingKeywords: ["como estamos", "resultado do mes", "lucro por hectare", "ebitda", "dre", "custo da arroba produzida", "fechamento", "previsto ocorrido"],
      }),
      sp({
        id: ID.FAZENDA_COMPRA_VENDA_GADO,
        nome: "Compra & Venda de Gado",
        descricao: "Análise de compra de reposição (ágio, custo final, saldo por cabeça, preço de equilíbrio) e do momento de venda.",
        skill: "analise-compra-venda-gado",
        minNivelPermissao: 2,
        deterministicToolIds: ["calcularResultadoPorCabeca", "simularCenarioPecuario", "calcularGanhoCarcaca"],
        requiredExternalCapabilities: ["mercado_arroba_insumos", "maxsync_indicadores_fazenda"],
        routingKeywords: ["agio", "comprar garrote", "comprar bezerro", "compra de reposicao", "vender o boi", "hora de vender", "preco de equilibrio", "escala de abate"],
      }),
      sp({
        id: ID.FAZENDA_QUESTIONADOR,
        nome: "Questionador da Fazenda",
        descricao: "Questiona decisões, relatórios e dietas no contexto real (mercado, logística, caixa, risco) com número de ferramenta. Anti-bajulação.",
        skill: "questionador-decisoes",
        minNivelPermissao: 1,
        deterministicToolIds: [
          "simularCenarioPecuario",
          "calcularCustoArroba",
          "calcularResultadoPorCabeca",
          "calcularCustoDieta",
          "avaliarDesvioMeta",
        ],
        requiredExternalCapabilities: ["maxsync_indicadores_fazenda", "erp_fazenda_financeiro_leitura", "mercado_arroba_insumos"],
        requiresCrossModelAudit: true,
        routingKeywords: ["questione", "questionar", "vale a pena", "faz sentido", "estou pensando em", "o que acha de", "decisao", "contraponto"],
      }),
      sp({
        id: ID.FAZENDA_COMUNICACAO_EQUIPE,
        nome: "Comunicação com a Equipe da Fazenda",
        descricao: "Mensagens para cada nível da equipe (dono, gerente, vaqueiro), ranking e reconhecimento, cobrança humanizada conforme o perfil.",
        skill: "comunicacao-equipe-campo",
        minNivelPermissao: 1,
        deterministicToolIds: [],
        requiredExternalCapabilities: [],
        routingKeywords: ["mensagem para a equipe", "avisar o pessoal", "ranking", "reconhecimento", "motivar", "comunicado", "falar com o vaqueiro"],
      }),
      sp({
        id: ID.FAZENDA_PESSOAS_ORGANOGRAMA,
        nome: "Pessoas & Organograma da Fazenda",
        descricao: "Mapa do organograma da fazenda (quem é quem, a quem responde, quem cobrar), mão de obra, folha e rotatividade.",
        skill: "organograma-mao-de-obra",
        minNivelPermissao: 2,
        deterministicToolIds: [],
        requiredExternalCapabilities: ["erp_fazenda_folha"],
        routingKeywords: ["organograma", "funcionario", "funcionarios", "mao de obra", "rotatividade", "quem e responsavel", "folha da fazenda", "contratar vaqueiro"],
      }),
    ],
  },
  {
    id: ID.DIR_NEGOCIOS_PECUARIA,
    nome: "Pecuária da Fazenda",
    front: "cliente",
    descricao:
      "Produção animal da fazenda: recria e suplementação a pasto, confinamento, pastagem, sanidade e mortalidade, evolução de rebanho e rotina de campo.",
    routingKeywords: ["pecuaria", "rebanho", "gado"],
    specialists: [
      sp({
        id: ID.FAZENDA_RECRIA_SUPLEMENTACAO,
        nome: "Recria, Engorda a Pasto & Suplementação",
        descricao: "Ganho a pasto contra a curva sazonal da fazenda (GMD/GDC), suplementação e sal (consumo g/cab/dia), abastecimento de cocho.",
        skill: "desempenho-recria-pasto",
        minNivelPermissao: 1,
        deterministicToolIds: ["calcularGMD", "calcularGanhoCarcaca", "projetarCurvaPeso", "calcularEstoqueSeguranca", "avaliarDesvioMeta"],
        requiredExternalCapabilities: ["maxsync_pastagens_lotes", "maxsync_rotas_sal_gps", "estoque_insumos_leitura"],
        routingKeywords: ["recria", "ganho a pasto", "suplementacao", "suplemento", "sal mineral", "proteinado", "consumo de sal", "cocho do pasto"],
      }),
      sp({
        id: ID.FAZENDA_CONFINAMENTO,
        nome: "Confinamento",
        descricao: "Auditoria diária do confinamento: curva de consumo (CMS), leitura de cocho, desvio de balança do trato, GMD e custo da @ produzida.",
        skill: "auditoria-diaria-confinamento",
        minNivelPermissao: 1,
        deterministicToolIds: [
          "avaliarCurvaConsumo",
          "validarDesvioBalanca",
          "calcularGMD",
          "calcularCustoArroba",
          "calcularCustoDieta",
          "calcularGanhoCarcaca",
        ],
        requiredExternalCapabilities: ["maxsync_confinamento_tratos", "balanca_trato_leitura"],
        requiresCrossModelAudit: true,
        routingKeywords: ["confinamento", "curral", "trato", "leitura de cocho", "escore de cocho", "vagao", "balanca do trato", "curva de consumo"],
      }),
      sp({
        id: ID.FAZENDA_PASTAGEM_SOLO,
        nome: "Pastagem & Solo",
        descricao: "Farol de pastagem (altura de entrada e saída), lotação, pasto rapado, rotação, adubação e reforma.",
        skill: "farol-pastagem-lotacao",
        minNivelPermissao: 1,
        deterministicToolIds: ["classificarFarolPasto"],
        requiredExternalCapabilities: ["maxsync_pastagens_lotes", "mapas_kml_areas"],
        routingKeywords: ["pasto", "pastagem", "farol", "lotacao", "altura do capim", "pasto rapado", "adubacao", "reforma de pasto", "solo"],
      }),
      sp({
        id: ID.FAZENDA_SANIDADE_REBANHO,
        nome: "Sanidade & Mortalidade",
        descricao: "Plano sanitário por carimbo (faixa de peso), vacinação e vermifugação, mortalidade contra a meta e investigação de causa de morte.",
        skill: "sanidade-mortalidade",
        minNivelPermissao: 1,
        deterministicToolIds: ["calcularIndicadoresRebanho", "avaliarDesvioMeta"],
        requiredExternalCapabilities: ["maxsync_manejo_sanitario", "maxsync_rebanho_inventario"],
        routingKeywords: ["morte", "morreu", "mortalidade", "vacina", "vacinacao", "vermifugo", "doenca", "carimbo", "sanidade", "tristeza parasitaria"],
      }),
      sp({
        id: ID.FAZENDA_REBANHO_EVOLUCAO,
        nome: "Evolução de Rebanho & Pesagens",
        descricao: "Inventário e conferência de rebanho, desfrute, pesagens contra a curva planejada, plano tático por pasto e lote, rastreabilidade.",
        skill: "evolucao-rebanho-pesagens",
        minNivelPermissao: 1,
        deterministicToolIds: ["calcularIndicadoresRebanho", "projetarCurvaPeso", "calcularGMD"],
        requiredExternalCapabilities: ["maxsync_rebanho_inventario", "maxsync_pesagens"],
        routingKeywords: ["inventario", "contagem do gado", "pesagem", "desfrute", "evolucao do rebanho", "rastreabilidade", "sisbov", "plano tatico"],
      }),
      sp({
        id: ID.FAZENDA_CAMPO_ROTINA,
        nome: "Rotina & Lançamentos de Campo",
        descricao: "Lançamentos de campo pelo WhatsApp (áudio, foto, texto), checklist do dia, evidências e cobrança da rotina.",
        skill: "lancamentos-rotina-campo",
        minNivelPermissao: 1,
        deterministicToolIds: ["validarDesvioBalanca"],
        requiredExternalCapabilities: ["maxsync_manejo_escrita", "erp_fazenda_apontamentos"],
        routingKeywords: ["lancar", "lancamento", "apontamento", "checklist", "rotina do dia", "foto do", "registrar no campo", "bebedouro"],
      }),
    ],
  },
  {
    id: ID.DIR_ADM_FINANCEIRO_FAZENDA,
    nome: "Administrativo & Financeiro da Fazenda",
    front: "cliente",
    descricao:
      "Administrativo e financeiro da fazenda: controladoria e caixa, compras e cotações, estoque e recebimento de insumos, máquinas e benfeitorias.",
    routingKeywords: ["financeiro da fazenda", "administrativo", "escritorio"],
    specialists: [
      sp({
        id: ID.FAZENDA_CONTROLADORIA_MATRICIAL,
        nome: "Controladoria & Caixa da Fazenda",
        descricao: "Caixa da fazenda contra o orçado, contas, classificação por centro de custo (rateio matricial) e DRE ocorrido/rateado.",
        skill: "controladoria-financeira-fazenda",
        minNivelPermissao: 2,
        deterministicToolIds: ["ratearPlanoMatricial", "calcularDreGerencial", "compararPrevistoOcorrido"],
        requiredExternalCapabilities: [
          "open_finance_extratos",
          "open_finance_iniciacao_pagamento",
          "ingestao_extrato_ofx_pdf",
          "erp_fazenda_financeiro_leitura",
        ],
        requiresCrossModelAudit: true,
        irreversibleActions: ["pagamento_bancario"],
        routingKeywords: ["caixa da fazenda", "extrato", "conta a pagar da fazenda", "centro de custo", "rateio", "classificar despesa", "conciliacao da fazenda", "caixa negativo"],
      }),
      sp({
        id: ID.FAZENDA_COMPRAS_COTACOES,
        nome: "Compras & Cotações da Fazenda",
        descricao: "Cotação de insumos com fornecedores, comparação de propostas e pedido de compra. Fechamento só com aprovação humana.",
        skill: "compras-cotacoes-fazenda",
        minNivelPermissao: 2,
        deterministicToolIds: ["calcularEstoqueSeguranca"],
        requiredExternalCapabilities: ["erp_fazenda_compras", "fornecedores_cotacao"],
        irreversibleActions: ["fechamento_compra"],
        routingKeywords: ["cotacao", "cotar", "orcamento de fornecedor", "comprar insumo", "pedido de compra", "fornecedores"],
      }),
      sp({
        id: ID.FAZENDA_ESTOQUE_RECEBIMENTO,
        nome: "Estoque & Recebimento de Insumos",
        descricao: "Recebimento de NF e pesagem na chegada, estoque do almoxarifado e da fábrica de ração, estoque de segurança.",
        skill: "recebimento-estoque-insumos",
        minNivelPermissao: 1,
        deterministicToolIds: ["calcularEstoqueSeguranca", "validarDesvioBalanca"],
        requiredExternalCapabilities: ["ingestao_nf_xml_foto", "erp_fazenda_estoque_escrita"],
        routingKeywords: ["recebimento", "chegou a carga", "nota fiscal de entrada", "almoxarifado", "estoque de insumo", "estoque de racao", "quanto tem de"],
      }),
      sp({
        id: ID.FAZENDA_MAQUINAS_BENFEITORIAS,
        nome: "Máquinas, Diesel & Benfeitorias",
        descricao: "Consumo de diesel, horas-máquina, manutenção preventiva e corretiva, custo de máquinas e benfeitorias (cerca, água, curral).",
        skill: "maquinas-diesel-manutencao",
        minNivelPermissao: 1,
        deterministicToolIds: ["compararPrevistoOcorrido"],
        requiredExternalCapabilities: ["erp_fazenda_maquinas_abastecimento"],
        routingKeywords: ["diesel", "trator", "maquina", "manutencao", "abastecimento", "horimetro", "cerca", "benfeitoria"],
      }),
    ],
  },
  // ======================= PONTE B2B =======================
  {
    id: ID.DIR_PONTE_COMERCIAL,
    nome: "Ponte Comercial B2B (Fazenda ↔ Máxima)",
    front: "ponte_b2b",
    descricao:
      "Ponte entre a fazenda cliente e a fábrica Máxima: reposição de núcleo e pedido B2B com dupla aprovação, rastreio de carga, NF e boleto.",
    routingKeywords: ["pedido", "maxima", "reposicao"],
    specialists: [
      sp({
        id: ID.PONTE_REPOSICAO_PEDIDO,
        nome: "Reposição & Pedido B2B",
        descricao: "Previsão de reposição pelo consumo e estoque da fazenda, pré-pedido à Máxima e confirmação com dupla aprovação humana.",
        skill: "reposicao-nucleo-pedido-b2b",
        minNivelPermissao: 1,
        deterministicToolIds: ["calcularEstoqueSeguranca"],
        requiredExternalCapabilities: ["estoque_insumos_leitura", "erp_maxima_comercial_cotacao", "erp_maxima_pedidos_b2b"],
        requiresCrossModelAudit: true,
        irreversibleActions: ["confirmacao_pedido_b2b"],
        requiresDualApproval: true,
        routingKeywords: ["repor", "reposicao de nucleo", "fazer pedido", "pre-pedido", "pre pedido", "acabando o nucleo", "pedir racao"],
      }),
      sp({
        id: ID.PONTE_RASTREIO_NF,
        nome: "Rastreio de Carga, NF & Boleto",
        descricao: "Onde está a carga, previsão de chegada, NF e boleto do pedido para a fazenda provisionar o pagamento.",
        skill: "rastreio-carga-entrega-nf",
        minNivelPermissao: 0,
        deterministicToolIds: [],
        requiredExternalCapabilities: ["erp_expedicao_carregamento", "erp_faturamento_nf", "erp_fazenda_contas_pagar_provisao"],
        routingKeywords: ["rastreio", "rastrear", "onde esta a carga", "previsao de chegada", "nf do pedido", "boleto do pedido", "entrega"],
      }),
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
      nome: "Max — Orquestrador (Ponto Único de Contato)",
      tier: 0,
      front: "estrutural",
      parentDirectorId: null,
      subordinateIds: [...DIRECTORS.map((d) => d.id), ID.ARQUITETO_AGENTES],
      descricao:
        "Max, o Ponto Único de Contato no WhatsApp: identifica quem fala, desambigua a Organização na Carteira e leva cada demanda para a área certa do organograma.",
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
  const out: MaximaAgentDefinition[] = level0().map((a) => ({ ...a, metodologia: IDENTIDADES[a.id] }));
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
      defaultModel: DEFAULT_ROUTER_MODEL,
      deterministicToolIds: [],
      requiredExternalCapabilities: [],
      skillIds: [],
      requiresCrossModelAudit: d.specialists.some((s) => s.requiresCrossModelAudit),
      hasIrreversibleActions: d.specialists.some((s) => s.irreversibleActions.length > 0),
      status: "ativo",
      irreversibleActions: [...new Set(d.specialists.flatMap((s) => s.irreversibleActions))],
      requiresDualApproval: d.specialists.some((s) => s.requiresDualApproval === true),
      routingKeywords: d.routingKeywords,
      metodologia: IDENTIDADES[d.id],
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
        metodologia: IDENTIDADES[s.id],
      });
    }
  }
  return out;
}

/**
 * Manifesto canônico completo derivado de `CANONICAL_AGENT_IDS`/`DIRECTOR_TO_SUBORDINATES`:
 * 3 (Nível 0) + 12 (Nível 1) + 44 (Nível 2) = 59 agentes, espelhando o organograma (ADR-0011).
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

/** IDs de skills canônicas referenciadas pelo catálogo (um POP principal por especialista). */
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
    if (!def.metodologia) throw new Error(`Agente ${def.id} sem identidade na metodologia (identidades.ts).`);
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
