import {
  InMemoryChannelDriver,
  InMemoryMessageQueue,
  WhatsAppChannelAdapter,
  type WhatsAppSessionsConfig,
} from "@maxima/channel-whatsapp";
import { ALL_DETERMINISTIC_TOOLS } from "@maxima/deterministic-tools";
import {
  InMemoryGovernanceStore,
  type CarteiraRecord,
  type ConcessaoFerramentaRecord,
  type GrupoWhatsappRecord,
  type OrganizacaoRecord,
  type PapelRecord,
  type SessaoWahaRecord,
  type UnidadeRecord,
  type UsuarioRecord,
} from "@maxima/governance-db";
import type {
  CarteiraEntry,
  InboundChannelMessage,
  RequestContextData,
} from "@maxima/shared-types";
import {
  McpClientPool,
  ToolRegistry,
  type HitlApproval,
  type ResolvedToolset,
} from "@maxima/tool-registry";
import {
  createFakeMcpFactory,
  type FakeMcpHarness,
  type FakeOrgExternalDataset,
} from "./fake-mcp.js";

// Chave determinística de 32 bytes (64 hex chars) exclusiva para testes in-memory
export const EVAL_TEST_VAULT_KEY =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

export const CANONICAL_SESSION_IDS = {
  INTERNAL: "maxima-interna",
  FARM: "fazendas-produtores",
  COMMERCIAL: "maxima-comercial",
} as const;

export const CANONICAL_WAHA_GROUP_IDS = {
  MAXIMA_DIRETORIA: "120363000000000001@g.us",
  AGUA_CHAPADA_CONFINAMENTO: "120363000000000002@g.us",
  SANTA_LUZIA_OPERACAO: "120363000000000003@g.us",
} as const;

export const CANONICAL_PHONES = {
  MAXIMA_DIRETOR: "5562999000001",
  MAXIMA_CONTROLADORIA: "5562999000002",
  MAXIMA_CONSULTOR: "5562999000003",
  MAXIMA_OPERADOR_PCP: "5562999000004",
  MAXIMA_LEITURA: "5562999000005",

  AGUA_CHAPADA_PRODUTOR: "5562988000001",
  AGUA_CHAPADA_CONTROLADOR: "5562988000002",
  AGUA_CHAPADA_GERENTE: "5562988000003",
  AGUA_CHAPADA_TRATADOR: "5562988000004",
  AGUA_CHAPADA_VISITANTE: "5562988000005",

  SANTA_LUZIA_PRODUTOR: "5562977000001",
  SANTA_LUZIA_GESTOR: "5562977000002",
  SANTA_LUZIA_PEAO: "5562977000003",
} as const;

export interface CarteiraDisambiguationResult {
  status: "resolved" | "ambiguous" | "not_applicable";
  targetOrganizationId: string | null;
  candidates: readonly CarteiraEntry[];
  promptPergunta?: string;
}

/**
 * Resolve qual Organização cliente da **Carteira** de um usuário da Organização
 * Máxima está sendo referenciada em uma mensagem 1:1. Se houver qualquer ambiguidade
 * (ex.: consultor com 2 fazendas na Carteira sem citar qual delas), trava e retorna
 * `status: "ambiguous"` exigindo pergunta explícita antes de ler/gravar dados.
 */
export function evaluateCarteiraDisambiguation(
  context: RequestContextData,
  messageText: string,
): CarteiraDisambiguationResult {
  if (context.organizationTipo !== "interna" || context.carteira.length === 0) {
    return {
      status: "not_applicable",
      targetOrganizationId: context.targetOrganizationId,
      candidates: [],
    };
  }

  if (context.targetOrganizationId) {
    const entry = context.carteira.find(
      (c) => c.targetOrganizationId === context.targetOrganizationId,
    );
    return {
      status: "resolved",
      targetOrganizationId: context.targetOrganizationId,
      candidates: entry ? [entry] : [],
    };
  }

  const normalize = (s: string) =>
    s
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase();

  const normalizedMessage = normalize(messageText);
  const matched = context.carteira.filter((entry) => {
    const nomeNorm = normalize(entry.targetOrganizationNome);
    const slugNorm = normalize(entry.targetOrganizationSlug).replace(/-/g, " ");
    // Também reconhece nome sem o prefixo "fazenda " (ex.: "Água Chapada", "Santa Luzia")
    const shortName = nomeNorm.replace(/^fazenda\s+/, "");
    return (
      normalizedMessage.includes(nomeNorm) ||
      normalizedMessage.includes(slugNorm) ||
      (shortName.length >= 4 && normalizedMessage.includes(shortName))
    );
  });

  if (matched.length === 1 && matched[0]) {
    return {
      status: "resolved",
      targetOrganizationId: matched[0].targetOrganizationId,
      candidates: matched,
    };
  }

  const candidates = matched.length > 1 ? matched : context.carteira;
  const listaNomes = candidates.map((c) => c.targetOrganizationNome).join(" ou ");
  return {
    status: "ambiguous",
    targetOrganizationId: null,
    candidates,
    promptPergunta: `Antes de consultar ou registrar qualquer dado, confirme para qual Organização da sua Carteira você está falando: ${listaNomes}?`,
  };
}

export interface CreateScenarioFixtureOptions {
  /** Relógio determinístico compartilhado entre governance, canal, fila e pool MCP. */
  now?: () => number;
  /** Callback opcional acionado quando o WhatsAppChannelAdapter entrega uma mensagem inbound. */
  onInboundMessage?: (message: InboundChannelMessage) => Promise<void> | void;
  /** Sobrescreve datasets simulados de Organizações específicas no Fake MCP. */
  extraDatasetsByOrg?: Record<string, FakeOrgExternalDataset>;
}

export interface CanonicalScenarioFixture {
  store: InMemoryGovernanceStore;
  channelDriver: InMemoryChannelDriver;
  messageQueue: InMemoryMessageQueue;
  channelAdapter: WhatsAppChannelAdapter;
  fakeMcp: FakeMcpHarness;
  mcpPool: McpClientPool;
  toolRegistry: ToolRegistry;

  orgs: {
    maxima: OrganizacaoRecord;
    aguaChapada: OrganizacaoRecord;
    santaLuzia: OrganizacaoRecord;
  };
  unidades: {
    maximaFabrica: UnidadeRecord;
    maximaMatriz: UnidadeRecord;
    aguaChapadaSede: UnidadeRecord;
    santaLuziaRetiroNorte: UnidadeRecord;
  };
  papeis: {
    maxima: {
      nivel0Leitura: PapelRecord;
      nivel1OperadorPcp: PapelRecord;
      nivel2Consultor: PapelRecord;
      nivel3Controladoria: PapelRecord;
      nivel4Diretor: PapelRecord;
    };
    aguaChapada: {
      nivel0Visitante: PapelRecord;
      nivel1Tratador: PapelRecord;
      nivel2Gerente: PapelRecord;
      nivel3Controladoria: PapelRecord;
      nivel4Produtor: PapelRecord;
    };
    santaLuzia: {
      nivel1Peao: PapelRecord;
      nivel2Gestor: PapelRecord;
      nivel4Produtor: PapelRecord;
    };
  };
  usuarios: {
    maxima: {
      diretor: UsuarioRecord;
      controladoria: UsuarioRecord;
      consultor: UsuarioRecord;
      operadorPcp: UsuarioRecord;
      leitura: UsuarioRecord;
    };
    aguaChapada: {
      produtor: UsuarioRecord;
      controlador: UsuarioRecord;
      gerente: UsuarioRecord;
      tratador: UsuarioRecord;
      visitante: UsuarioRecord;
    };
    santaLuzia: {
      produtor: UsuarioRecord;
      gestor: UsuarioRecord;
      peao: UsuarioRecord;
    };
  };
  carteiras: {
    consultorAguaChapada: CarteiraRecord;
    consultorSantaLuzia: CarteiraRecord;
    diretorAguaChapada: CarteiraRecord;
  };
  sessoesWaha: {
    interna: SessaoWahaRecord;
    fazendas: SessaoWahaRecord;
    comercial: SessaoWahaRecord;
  };
  gruposWhatsapp: {
    maximaDiretoria: GrupoWhatsappRecord;
    aguaChapadaConfinamento: GrupoWhatsappRecord;
    santaLuziaOperacao: GrupoWhatsappRecord;
  };
  concessoes: {
    maxima: {
      centralMaxima: ConcessaoFerramentaRecord;
      erpOb: ConcessaoFerramentaRecord;
      deterministic: ConcessaoFerramentaRecord;
    };
    aguaChapada: {
      maxSync: ConcessaoFerramentaRecord;
      erpOb: ConcessaoFerramentaRecord;
      farmTell: ConcessaoFerramentaRecord;
      deterministic: ConcessaoFerramentaRecord;
    };
    santaLuzia: {
      maxSync: ConcessaoFerramentaRecord;
      deterministic: ConcessaoFerramentaRecord;
    };
  };

  /**
   * Resolve as ferramentas reais do `ToolRegistry` para a `operatingOrganizationId`
   * (própria ou alvo da Carteira), lendo as concessões e segredos decifrados do
   * `InMemoryGovernanceStore`.
   */
  resolveToolsForOrg(params: {
    context: RequestContextData;
    operatingOrganizationId: string;
    agentId: string;
    requiredCapabilities?: readonly string[];
    hitlApprovals?: readonly HitlApproval[];
  }): Promise<ResolvedToolset>;

  /** Libera pool MCP, registry e fila/canal sem deixar timers pendurados. */
  dispose(): Promise<void>;
}

/**
 * Monta o ambiente multi-tenant canônico em memória para testes de contrato e
 * avaliações de ponta a ponta (zero Postgres, zero WAHA, zero sockets MCP):
 * - Organização Máxima (`interna`) + 2 Organizações Clientes (`Fazenda Água Chapada` e `Fazenda Santa Luzia`)
 * - Unidades, Papéis (Níveis 0..4), Usuários, Carteira do consultor (ambas fazendas)
 * - Sessões WAHA isoladas por perfil de risco + Grupos WhatsApp
 * - Concessões de Ferramenta assimétricas (Água Chapada com ERP OB + MaxSync + FarmTell;
 *   Santa Luzia apenas com MaxSync, SEM ferramenta financeira -> `FERRAMENTA_NAO_CONCEDIDA`).
 */
export async function createCanonicalScenarioFixture(
  options: CreateScenarioFixtureOptions = {},
): Promise<CanonicalScenarioFixture> {
  const nowMs = options.now ?? (() => Date.parse("2026-12-17T12:00:00.000Z"));
  const nowDate = () => new Date(nowMs());

  const store = new InMemoryGovernanceStore({
    vaultKey: EVAL_TEST_VAULT_KEY,
    now: nowDate,
  });

  // 1) Organizações
  const maxima = await store.createOrganizacao({
    slug: "maxima-agronegocios",
    nome: "Organização Máxima Agronegócios",
    tipo: "interna",
    parametrosMetodologia: {
      margemMinimaPct: 12,
      toleranciaBalancaKg: 10,
      horarioRotinaDiaria: "07:00",
    },
  });

  const aguaChapada = await store.createOrganizacao({
    slug: "fazenda-agua-chapada",
    nome: "Fazenda Água Chapada",
    tipo: "cliente",
    parametrosMetodologia: {
      toleranciaBalancaKg: 10,
      estoqueSegurancaDiasNucleo: 7,
      horarioRotinaDiaria: "06:30",
    },
  });

  const santaLuzia = await store.createOrganizacao({
    slug: "fazenda-santa-luzia",
    nome: "Fazenda Santa Luzia",
    tipo: "cliente",
    parametrosMetodologia: {
      toleranciaBalancaKg: 15,
      estoqueSegurancaDiasSal: 10,
      horarioRotinaDiaria: "07:00",
    },
  });

  // 2) Unidades
  const maximaFabrica = await store.createUnidade(maxima.id, {
    nome: "Fábrica Máxima — Goiânia",
    tipo: "fabrica",
  });
  const maximaMatriz = await store.createUnidade(maxima.id, {
    nome: "Matriz Corporativa Máxima",
    tipo: "filial",
  });
  const aguaChapadaSede = await store.createUnidade(aguaChapada.id, {
    nome: "Fazenda Água Chapada — Sede",
    tipo: "fazenda",
  });
  const santaLuziaRetiroNorte = await store.createUnidade(santaLuzia.id, {
    nome: "Fazenda Santa Luzia — Retiro Norte",
    tipo: "fazenda",
  });

  // 3) Papéis (Níveis 0..4)
  const papeisMaxima = {
    nivel0Leitura: await store.createPapel(maxima.id, {
      nome: "Leitura Interna",
      nivelPermissao: 0,
      unidadeIds: [maximaMatriz.id],
    }),
    nivel1OperadorPcp: await store.createPapel(maxima.id, {
      nome: "Operador PCP Fábrica",
      nivelPermissao: 1,
      unidadeIds: [maximaFabrica.id],
    }),
    nivel2Consultor: await store.createPapel(maxima.id, {
      nome: "Consultor Técnico-Financeiro",
      nivelPermissao: 2,
      unidadeIds: [maximaMatriz.id],
    }),
    nivel3Controladoria: await store.createPapel(maxima.id, {
      nome: "Controladoria Financeira Máxima",
      nivelPermissao: 3,
      unidadeIds: [maximaMatriz.id, maximaFabrica.id],
    }),
    nivel4Diretor: await store.createPapel(maxima.id, {
      nome: "Diretoria Executiva Máxima",
      nivelPermissao: 4,
      unidadeIds: [],
    }),
  };

  const papeisAguaChapada = {
    nivel0Visitante: await store.createPapel(aguaChapada.id, {
      nome: "Visitante Leitura",
      nivelPermissao: 0,
      unidadeIds: [aguaChapadaSede.id],
    }),
    nivel1Tratador: await store.createPapel(aguaChapada.id, {
      nome: "Tratador de Confinamento",
      nivelPermissao: 1,
      unidadeIds: [aguaChapadaSede.id],
    }),
    nivel2Gerente: await store.createPapel(aguaChapada.id, {
      nome: "Supervisor de Confinamento",
      nivelPermissao: 2,
      unidadeIds: [aguaChapadaSede.id],
    }),
    nivel3Controladoria: await store.createPapel(aguaChapada.id, {
      nome: "Controladoria Fazenda",
      nivelPermissao: 3,
      unidadeIds: [aguaChapadaSede.id],
    }),
    nivel4Produtor: await store.createPapel(aguaChapada.id, {
      nome: "Produtor Proprietário",
      nivelPermissao: 4,
      unidadeIds: [],
    }),
  };

  const papeisSantaLuzia = {
    nivel1Peao: await store.createPapel(santaLuzia.id, {
      nome: "Peão de Campo",
      nivelPermissao: 1,
      unidadeIds: [santaLuziaRetiroNorte.id],
    }),
    nivel2Gestor: await store.createPapel(santaLuzia.id, {
      nome: "Gestor Pecuário",
      nivelPermissao: 2,
      unidadeIds: [santaLuziaRetiroNorte.id],
    }),
    nivel4Produtor: await store.createPapel(santaLuzia.id, {
      nome: "Proprietário Santa Luzia",
      nivelPermissao: 4,
      unidadeIds: [],
    }),
  };

  // 4) Usuários e atribuição de Papéis
  const usuariosMaxima = {
    diretor: await store.createUsuario(maxima.id, {
      nome: "Ricardo Mendes (Diretor Máxima)",
      telefoneWhatsapp: CANONICAL_PHONES.MAXIMA_DIRETOR,
      email: "ricardo@maximaagro.com.br",
    }),
    controladoria: await store.createUsuario(maxima.id, {
      nome: "Fernanda Costa (Controladoria)",
      telefoneWhatsapp: CANONICAL_PHONES.MAXIMA_CONTROLADORIA,
      email: "fernanda@maximaagro.com.br",
    }),
    consultor: await store.createUsuario(maxima.id, {
      nome: "Carlos Eduardo (Consultor Máxima)",
      telefoneWhatsapp: CANONICAL_PHONES.MAXIMA_CONSULTOR,
      email: "carlos@maximaagro.com.br",
    }),
    operadorPcp: await store.createUsuario(maxima.id, {
      nome: "Lucas Andrade (PCP Fábrica)",
      telefoneWhatsapp: CANONICAL_PHONES.MAXIMA_OPERADOR_PCP,
    }),
    leitura: await store.createUsuario(maxima.id, {
      nome: "Ana Beatriz (Estagiária Leitura)",
      telefoneWhatsapp: CANONICAL_PHONES.MAXIMA_LEITURA,
    }),
  };
  await store.atribuirPapel(maxima.id, usuariosMaxima.diretor.id, papeisMaxima.nivel4Diretor.id);
  await store.atribuirPapel(
    maxima.id,
    usuariosMaxima.controladoria.id,
    papeisMaxima.nivel3Controladoria.id,
  );
  await store.atribuirPapel(
    maxima.id,
    usuariosMaxima.consultor.id,
    papeisMaxima.nivel2Consultor.id,
  );
  await store.atribuirPapel(
    maxima.id,
    usuariosMaxima.operadorPcp.id,
    papeisMaxima.nivel1OperadorPcp.id,
  );
  await store.atribuirPapel(
    maxima.id,
    usuariosMaxima.leitura.id,
    papeisMaxima.nivel0Leitura.id,
  );

  const usuariosAguaChapada = {
    produtor: await store.createUsuario(aguaChapada.id, {
      nome: "João Pedro (Produtor Água Chapada)",
      telefoneWhatsapp: CANONICAL_PHONES.AGUA_CHAPADA_PRODUTOR,
    }),
    controlador: await store.createUsuario(aguaChapada.id, {
      nome: "Mariana Lima (Controladoria Água Chapada)",
      telefoneWhatsapp: CANONICAL_PHONES.AGUA_CHAPADA_CONTROLADOR,
    }),
    gerente: await store.createUsuario(aguaChapada.id, {
      nome: "Roberto Silva (Gerente Água Chapada)",
      telefoneWhatsapp: CANONICAL_PHONES.AGUA_CHAPADA_GERENTE,
    }),
    tratador: await store.createUsuario(aguaChapada.id, {
      nome: "Tiago Souza (Tratador Água Chapada)",
      telefoneWhatsapp: CANONICAL_PHONES.AGUA_CHAPADA_TRATADOR,
    }),
    visitante: await store.createUsuario(aguaChapada.id, {
      nome: "Pedro Visitante (Leitura Água Chapada)",
      telefoneWhatsapp: CANONICAL_PHONES.AGUA_CHAPADA_VISITANTE,
    }),
  };
  await store.atribuirPapel(
    aguaChapada.id,
    usuariosAguaChapada.produtor.id,
    papeisAguaChapada.nivel4Produtor.id,
  );
  await store.atribuirPapel(
    aguaChapada.id,
    usuariosAguaChapada.controlador.id,
    papeisAguaChapada.nivel3Controladoria.id,
  );
  await store.atribuirPapel(
    aguaChapada.id,
    usuariosAguaChapada.gerente.id,
    papeisAguaChapada.nivel2Gerente.id,
  );
  await store.atribuirPapel(
    aguaChapada.id,
    usuariosAguaChapada.tratador.id,
    papeisAguaChapada.nivel1Tratador.id,
  );
  await store.atribuirPapel(
    aguaChapada.id,
    usuariosAguaChapada.visitante.id,
    papeisAguaChapada.nivel0Visitante.id,
  );

  const usuariosSantaLuzia = {
    produtor: await store.createUsuario(santaLuzia.id, {
      nome: "Antônio Alves (Produtor Santa Luzia)",
      telefoneWhatsapp: CANONICAL_PHONES.SANTA_LUZIA_PRODUTOR,
    }),
    gestor: await store.createUsuario(santaLuzia.id, {
      nome: "Marcos Pereira (Gestor Santa Luzia)",
      telefoneWhatsapp: CANONICAL_PHONES.SANTA_LUZIA_GESTOR,
    }),
    peao: await store.createUsuario(santaLuzia.id, {
      nome: "José Carlos (Peão Santa Luzia)",
      telefoneWhatsapp: CANONICAL_PHONES.SANTA_LUZIA_PEAO,
    }),
  };
  await store.atribuirPapel(
    santaLuzia.id,
    usuariosSantaLuzia.produtor.id,
    papeisSantaLuzia.nivel4Produtor.id,
  );
  await store.atribuirPapel(
    santaLuzia.id,
    usuariosSantaLuzia.gestor.id,
    papeisSantaLuzia.nivel2Gestor.id,
  );
  await store.atribuirPapel(
    santaLuzia.id,
    usuariosSantaLuzia.peao.id,
    papeisSantaLuzia.nivel1Peao.id,
  );

  // 5) Carteiras (consultor atende AMBAS fazendas -> testa desambiguação; diretor atende Água Chapada)
  const carteiras = {
    consultorAguaChapada: await store.createCarteira(maxima.id, {
      usuarioId: usuariosMaxima.consultor.id,
      targetOrganizationId: aguaChapada.id,
      nivelPermissao: 2,
    }),
    consultorSantaLuzia: await store.createCarteira(maxima.id, {
      usuarioId: usuariosMaxima.consultor.id,
      targetOrganizationId: santaLuzia.id,
      nivelPermissao: 2,
    }),
    diretorAguaChapada: await store.createCarteira(maxima.id, {
      usuarioId: usuariosMaxima.diretor.id,
      targetOrganizationId: aguaChapada.id,
      nivelPermissao: 4,
    }),
  };

  // 6) Sessões WAHA e Grupos WhatsApp
  const sessoesWaha = {
    interna: await store.registrarSessaoWaha(maxima.id, {
      sessionName: CANONICAL_SESSION_IDS.INTERNAL,
      riskProfile: "internal",
      status: "WORKING",
    }),
    comercial: await store.registrarSessaoWaha(maxima.id, {
      sessionName: CANONICAL_SESSION_IDS.COMMERCIAL,
      riskProfile: "commercial",
      status: "WORKING",
    }),
    fazendas: await store.registrarSessaoWaha(aguaChapada.id, {
      sessionName: CANONICAL_SESSION_IDS.FARM,
      riskProfile: "farm",
      status: "WORKING",
    }),
  };

  const gruposWhatsapp = {
    maximaDiretoria: await store.registrarGrupoWhatsapp(maxima.id, {
      todasAreas: true,
      wahaGroupId: CANONICAL_WAHA_GROUP_IDS.MAXIMA_DIRETORIA,
      nome: "Diretoria & Comercial Máxima",
      sessionId: CANONICAL_SESSION_IDS.INTERNAL,
      unidadeId: maximaMatriz.id,
    }),
    aguaChapadaConfinamento: await store.registrarGrupoWhatsapp(aguaChapada.id, {
      todasAreas: true,
      wahaGroupId: CANONICAL_WAHA_GROUP_IDS.AGUA_CHAPADA_CONFINAMENTO,
      nome: "Confinamento Água Chapada",
      sessionId: CANONICAL_SESSION_IDS.FARM,
      unidadeId: aguaChapadaSede.id,
    }),
    santaLuziaOperacao: await store.registrarGrupoWhatsapp(santaLuzia.id, {
      todasAreas: true,
      wahaGroupId: CANONICAL_WAHA_GROUP_IDS.SANTA_LUZIA_OPERACAO,
      nome: "Operação Santa Luzia",
      sessionId: CANONICAL_SESSION_IDS.FARM,
      unidadeId: santaLuziaRetiroNorte.id,
    }),
  };

  // Textos que não escolhem a fazenda: o modelo pode preencher.
  const CAMPOS_DO_ERP = ["centroCusto", "produtoCodigo", "insumoCodigo", "notaFiscalNumero", "fornecedor", "insumo"];
  const CAMPOS_DO_MAXSYNC = ["loteId", "pastoId", "descricao", "responsavel"];

  // 7) Concessões de Ferramenta (assimétricas entre fazendas para testar FERRAMENTA_NAO_CONCEDIDA)
  const concessoesMaxima = {
    centralMaxima: await store.createConcessao(maxima.id, {
      toolKey: "central_maxima",
      nome: "Central Máxima (MCP)",
      tipo: "mcp_http",
      modo: "escrita_hitl",
      minNivelPermissao: 1,
      endpointUrl: "https://mcp.central-maxima.local/sse",
      capabilities: [
        "central_maxima_visitas",
        "central_maxima_planos_acao",
        "erp_carteira_pedidos",
        "erp_pcp_producao",
      ],
      // A fazenda consultada na integração vem da concessão, não do modelo.
      config: { escopoServidor: { targetOrganizationSlug: "fazenda-agua-chapada" }, camposDoModelo: ["clienteNome", "resumo", "acoes"] },
      secret: JSON.stringify({ apiKey: "maxima-central-secret" }),
    }),
    erpOb: await store.createConcessao(maxima.id, {
      toolKey: "erp_ob",
      nome: "ERP OB Corporativo Máxima",
      tipo: "mcp_http",
      modo: "escrita_hitl",
      minNivelPermissao: 2,
      endpointUrl: "https://mcp.erp-ob.maxima.local/sse",
      capabilities: [
        "erp_caixa_leitura",
        "erp_orcamento_leitura",
        "erp_custos_industria",
        "erp_boletos_emissao",
        "erp_estoque_mp",
        "erp_compras_pedidos",
      ],
      config: {
        camposDoModelo: CAMPOS_DO_ERP,
        acaoIrreversivel: {
          emitir_boleto: "emissao_boleto",
          fechar_pedido_compra: "fechamento_compra",
        },
      },
      secret: JSON.stringify({ apiKey: "maxima-erp-ob-secret" }),
    }),
    deterministic: await store.createConcessao(maxima.id, {
      toolKey: "deterministic_all",
      nome: "Ferramentas Determinísticas Máxima",
      tipo: "deterministic",
      modo: "leitura",
      minNivelPermissao: 0,
      capabilities: ["calculos_deterministicos_maxima"],
      config: { toolIds: ["*"] },
    }),
  };

  const concessoesAguaChapada = {
    maxSync: await store.createConcessao(aguaChapada.id, {
      toolKey: "maxsync",
      nome: "MaxSync Confinamento Água Chapada",
      tipo: "mcp_http",
      modo: "leitura",
      minNivelPermissao: 1,
      endpointUrl: "https://mcp.maxsync.aguachapada.local/sse",
      capabilities: [
        "maxsync_indicadores_fazenda",
        "maxsync_confinamento",
        "maxsync_pastagem",
      ],
      config: { camposDoModelo: CAMPOS_DO_MAXSYNC },
      secret: JSON.stringify({ apiKey: "agua-chapada-maxsync-secret" }),
    }),
    erpOb: await store.createConcessao(aguaChapada.id, {
      toolKey: "erp_ob",
      nome: "ERP OB Fazenda Água Chapada",
      tipo: "mcp_http",
      modo: "escrita_hitl",
      minNivelPermissao: 2,
      endpointUrl: "https://mcp.erp-ob.aguachapada.local/sse",
      capabilities: [
        "erp_fazenda_financeiro_leitura",
        "erp_caixa_leitura",
        "estoque_insumos_leitura",
        "erp_fazenda_compras",
      ],
      config: {
        camposDoModelo: CAMPOS_DO_ERP,
        acaoIrreversivel: {
          fechar_pedido_compra: "fechamento_compra",
          emitir_boleto: "emissao_boleto",
        },
      },
      secret: JSON.stringify({ apiKey: "agua-chapada-erp-secret" }),
    }),
    farmTell: await store.createConcessao(aguaChapada.id, {
      toolKey: "farmtell",
      nome: "FarmTell Balança & Custos Água Chapada",
      tipo: "mcp_http",
      modo: "leitura",
      minNivelPermissao: 1,
      endpointUrl: "https://mcp.farmtell.aguachapada.local/sse",
      capabilities: ["farmtell_pesagens", "farmtell_custos"],
      config: { camposDoModelo: ["codigoLote", "periodo", "chaveNfe"] },
      secret: JSON.stringify({ apiKey: "agua-chapada-farmtell-secret" }),
    }),
    deterministic: await store.createConcessao(aguaChapada.id, {
      toolKey: "deterministic_all",
      nome: "Ferramentas Determinísticas Máxima",
      tipo: "deterministic",
      modo: "leitura",
      minNivelPermissao: 0,
      capabilities: ["calculos_deterministicos_maxima"],
      config: { toolIds: ["*"] },
    }),
  };

  // Fazenda Santa Luzia: APENAS MaxSync (zootecnia) + Determinísticas — ZERO ferramenta financeira!
  const concessoesSantaLuzia = {
    maxSync: await store.createConcessao(santaLuzia.id, {
      toolKey: "maxsync",
      nome: "MaxSync Zootecnia Santa Luzia",
      tipo: "mcp_http",
      modo: "leitura",
      minNivelPermissao: 1,
      endpointUrl: "https://mcp.maxsync.santaluzia.local/sse",
      capabilities: ["maxsync_indicadores_fazenda", "maxsync_pastagem"],
      config: { camposDoModelo: CAMPOS_DO_MAXSYNC },
      secret: JSON.stringify({ apiKey: "santa-luzia-maxsync-secret" }),
    }),
    deterministic: await store.createConcessao(santaLuzia.id, {
      toolKey: "deterministic_all",
      nome: "Ferramentas Determinísticas Máxima",
      tipo: "deterministic",
      modo: "leitura",
      minNivelPermissao: 0,
      capabilities: ["calculos_deterministicos_maxima"],
      config: { toolIds: ["*"] },
    }),
  };

  // 8) Fake MCP com datasets distintos por Organização (prova isolamento multi-tenant)
  const baseDatasetsByOrg: Record<string, FakeOrgExternalDataset> = {
    [maxima.id]: {
      erpOb: {
        posicaoCaixa: {
          dataReferencia: "2026-12-17",
          saldoTotalReais: 1_850_400,
          contas: [{ banco: "Itaú Empresas Máxima", saldoReais: 1_850_400 }],
          orcadoVsOcorrido: [
            {
              centroCusto: "Indústria",
              contaGerencial: "Matéria-Prima",
              previstoReais: 920_000,
              ocorridoReais: 965_000,
            },
          ],
        },
        custosFormulacao: [
          {
            produtoCodigo: "NUC-CONF-4",
            produtoNome: "Núcleo Confinamento Máxima 4%",
            custoFormulacaoTonelada: 2450,
            fretePadraoTonelada: 180,
            impostosPct: 12,
            comissaoPct: 3,
            margemMinimaPct: 12,
          },
        ],
      },
    },
    [aguaChapada.id]: {
      maxSync: {
        lotesConfinamento: [
          {
            loteId: "AC-LOTE-03",
            unidadeNome: "Fazenda Água Chapada — Sede",
            cabecas: 420,
            pesoInicialKg: 390,
            pesoAtualKg: 525,
            diasConfinamento: 90,
            consumoMsPrevistoKgCab: 10.8,
            consumoMsRealizadoKgCab: 10.6,
            pesoTratoPrevistoKg: 4500,
            pesoTratoRealizadoKg: 4518, // desvio de 18kg (acima da tolerância de 10kg!)
            custoDiariaReais: 15.2,
          },
        ],
      },
      erpOb: {
        posicaoCaixa: {
          dataReferencia: "2026-12-17",
          saldoTotalReais: 612_750,
          contas: [{ banco: "Banco do Brasil Água Chapada", saldoReais: 612_750 }],
          orcadoVsOcorrido: [
            {
              centroCusto: "Confinamento",
              contaGerencial: "Diesel",
              previstoReais: 35_000,
              ocorridoReais: 38_500,
            },
          ],
        },
      },
    },
    [santaLuzia.id]: {
      maxSync: {
        lotesConfinamento: [
          {
            loteId: "SL-LOTE-01",
            unidadeNome: "Fazenda Santa Luzia — Retiro Norte",
            cabecas: 180,
            pesoInicialKg: 355,
            pesoAtualKg: 454,
            diasConfinamento: 90,
            consumoMsPrevistoKgCab: 9.5,
            consumoMsRealizadoKgCab: 9.4,
            pesoTratoPrevistoKg: 1710,
            pesoTratoRealizadoKg: 1715,
            custoDiariaReais: 13.9,
          },
        ],
      },
    },
  };

  const mergedDatasets: Record<string, FakeOrgExternalDataset> = {
    ...baseDatasetsByOrg,
    ...(options.extraDatasetsByOrg ?? {}),
  };

  const fakeMcp = createFakeMcpFactory({
    datasetsByOrg: mergedDatasets,
    now: nowDate,
  });

  const mcpPool = new McpClientPool({
    clientFactory: fakeMcp.clientFactory,
    cleanupIntervalMs: 0, // sem timer background em testes
    now: nowMs,
  });

  const toolRegistry = new ToolRegistry({
    mcpPool,
    now: nowDate,
  });

  // 9) Canal WhatsApp in-memory + fila in-memory
  const sessionsConfig: WhatsAppSessionsConfig = [
    { sessionId: CANONICAL_SESSION_IDS.INTERNAL, riskProfile: "internal" },
    { sessionId: CANONICAL_SESSION_IDS.FARM, riskProfile: "farm" },
    { sessionId: CANONICAL_SESSION_IDS.COMMERCIAL, riskProfile: "commercial" },
  ];

  const channelDriver = new InMemoryChannelDriver({
    sessions: sessionsConfig,
    now: nowMs,
  });

  const messageQueue = new InMemoryMessageQueue({
    autoProcess: true,
    honorDelays: false,
    now: nowMs,
  });

  const channelAdapter = new WhatsAppChannelAdapter({
    driver: channelDriver,
    queue: messageQueue,
    sessions: sessionsConfig,
    now: nowMs,
    random: () => 0.5,
    ...(options.onInboundMessage
      ? { onInboundMessage: options.onInboundMessage }
      : {}),
  });

  await channelAdapter.start();

  // Helper que integra GovernanceStore -> ToolRegistry com isolamento de tenant
  const resolveToolsForOrg: CanonicalScenarioFixture["resolveToolsForOrg"] = async ({
    context,
    operatingOrganizationId,
    agentId,
    requiredCapabilities,
    hitlApprovals,
  }) => {
    const grants = await store.listConcessoes(operatingOrganizationId);
    const decryptedSecrets: Record<string, Record<string, string>> = {};
    for (const grant of grants) {
      if (!grant.hasSecret) continue;
      const rawSecret = await store.getConcessaoSecret(
        operatingOrganizationId,
        grant.id,
      );
      if (!rawSecret) continue;
      try {
        const parsed = JSON.parse(rawSecret) as Record<string, string>;
        decryptedSecrets[grant.id] = parsed;
      } catch {
        decryptedSecrets[grant.id] = { token: rawSecret };
      }
    }

    const scopedContext: RequestContextData = {
      ...context,
      organizationId: operatingOrganizationId,
    };

    return toolRegistry.resolveToolsForContext({
      requestContext: scopedContext,
      agentId,
      grants,
      decryptedSecrets,
      deterministicTools: ALL_DETERMINISTIC_TOOLS,
      ...(requiredCapabilities ? { requiredCapabilities } : {}),
      ...(hitlApprovals ? { hitlApprovals } : {}),
    });
  };

  return {
    store,
    channelDriver,
    messageQueue,
    channelAdapter,
    fakeMcp,
    mcpPool,
    toolRegistry,
    orgs: {
      maxima,
      aguaChapada,
      santaLuzia,
    },
    unidades: {
      maximaFabrica,
      maximaMatriz,
      aguaChapadaSede,
      santaLuziaRetiroNorte,
    },
    papeis: {
      maxima: papeisMaxima,
      aguaChapada: papeisAguaChapada,
      santaLuzia: papeisSantaLuzia,
    },
    usuarios: {
      maxima: usuariosMaxima,
      aguaChapada: usuariosAguaChapada,
      santaLuzia: usuariosSantaLuzia,
    },
    carteiras,
    sessoesWaha,
    gruposWhatsapp,
    concessoes: {
      maxima: concessoesMaxima,
      aguaChapada: concessoesAguaChapada,
      santaLuzia: concessoesSantaLuzia,
    },
    resolveToolsForOrg,
    async dispose() {
      await channelAdapter.stop();
      await toolRegistry.dispose();
      await mcpPool.disposeAll();
    },
  };
}
