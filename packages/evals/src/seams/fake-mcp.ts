import { createTool } from "@mastra/core/tools";
import type {
  AnyTool,
  McpClientFactory,
  McpClientFactoryArgs,
  McpClientLike,
} from "@maxima/tool-registry";
import { z } from "zod";

// ---------------------------------------------------------------------------
// Tipos dos datasets simulados (multi-tenant por organizationId)
// ---------------------------------------------------------------------------

export type FakeMcpServerKind =
  | "central_maxima"
  | "maxsync"
  | "erp_ob"
  | "farmtell";

export interface FakeCentralMaximaData {
  dossiesVisita: Array<{
    targetOrganizationSlug: string;
    targetOrganizationNome: string;
    ultimaVisitaEm: string;
    consultorResponsavel: string;
    pendenciasAbertas: string[];
    resumoTecnico: string;
  }>;
  carteiraPedidosFabrica: Array<{
    pedidoCodigo: string;
    clienteNome: string;
    produto: string;
    toneladasAbertas: number;
    statusPcp: "fila_producao" | "em_batelada" | "separacao" | "carregando" | "expedido";
    previsaoEntrega: string;
  }>;
}

export interface FakeMaxSyncData {
  lotesConfinamento: Array<{
    loteId: string;
    unidadeNome: string;
    cabecas: number;
    pesoInicialKg: number;
    pesoAtualKg: number;
    diasConfinamento: number;
    consumoMsPrevistoKgCab: number;
    consumoMsRealizadoKgCab: number;
    pesoTratoPrevistoKg: number;
    pesoTratoRealizadoKg: number;
    custoDiariaReais: number;
  }>;
  pastagens: Array<{
    pastoId: string;
    forrageira: string;
    alturaAtualCm: number;
    alturaEntradaCm: number;
    alturaSaidaCm: number;
    lotacaoUaHa: number;
    estoqueSalSacos: number;
    consumoMedioSalSacosDia: number;
  }>;
}

export interface FakeErpObData {
  posicaoCaixa: {
    dataReferencia: string;
    saldoTotalReais: number;
    contas: Array<{ banco: string; saldoReais: number }>;
    orcadoVsOcorrido: Array<{
      centroCusto: string;
      contaGerencial: string;
      previstoReais: number;
      ocorridoReais: number;
    }>;
  };
  custosFormulacao: Array<{
    produtoCodigo: string;
    produtoNome: string;
    custoFormulacaoTonelada: number;
    fretePadraoTonelada: number;
    impostosPct: number;
    comissaoPct: number;
    margemMinimaPct: number;
  }>;
  estoqueInsumos: Array<{
    insumoCodigo: string;
    nome: string;
    estoqueAtualUnidades: number;
    unidade: string;
    consumoMedioDiario: number;
    leadTimeDias: number;
  }>;
}

export interface FakeFarmTellData {
  pesagensLote: Array<{
    codigoLote: string;
    qtdAnimais: number;
    pesoEntradaKg: number;
    pesoSaidaKg: number;
    periodoDias: number;
    rendimentoCarcacaPct: number;
  }>;
  extratoCustosPeriodo: {
    periodo: string;
    custoTotalPeriodoReais: number;
    ganhoPesoVivoTotalKg: number;
    cabecas: number;
    dias: number;
    itens: Array<{ centroCusto: string; contaGerencial: string; valorReais: number }>;
  };
}

export interface FakeOrgExternalDataset {
  centralMaxima?: Partial<FakeCentralMaximaData>;
  maxSync?: Partial<FakeMaxSyncData>;
  erpOb?: Partial<FakeErpObData>;
  farmTell?: Partial<FakeFarmTellData>;
}

export interface FakeMcpToolCall {
  organizationId: string;
  toolKey: string;
  serverKind: FakeMcpServerKind;
  toolName: string;
  input: unknown;
  output: unknown;
  timestamp: string;
}

export interface FakeMcpClientRecord {
  id: string;
  organizationId: string;
  toolKey: string;
  serverName: string;
  serverKind: FakeMcpServerKind;
  createdAt: string;
  disconnected: boolean;
}

export interface FakeMcpFactoryOptions {
  /** Dados isolados por `organizationId`. Organizações sem entrada recebem defaults isolados. */
  datasetsByOrg?: Record<string, FakeOrgExternalDataset>;
  /** Lista inicial de chaves (`toolKey` ou `${orgId}:${toolKey}`) que devem falhar no `listTools()`. */
  failKeys?: Iterable<string>;
  /** Relógio determinístico opcional para timestamps. */
  now?: () => Date;
}

export interface FakeMcpHarness {
  /** Factory compatível com `new McpClientPool({ clientFactory })`. */
  clientFactory: McpClientFactory;
  /** Histórico imutável de todas as chamadas feitas às tools MCP simuladas. */
  getCalls(): readonly FakeMcpToolCall[];
  /** Clientes criados pelo pool (permite validar reuso, isolamento e desconexão). */
  getClients(): readonly FakeMcpClientRecord[];
  /** Limpa o log de chamadas. */
  clearCalls(): void;
  /** Simula indisponibilidade ou recuperação de um servidor MCP específico. */
  setServerFailure(key: string, shouldFail: boolean): void;
  /** Registra ou atualiza dados simulados para uma Organização. */
  setOrgDataset(organizationId: string, dataset: FakeOrgExternalDataset): void;
}

// ---------------------------------------------------------------------------
// Defaults realistas (isolados por organização)
// ---------------------------------------------------------------------------

function defaultCentralMaxima(organizationId: string): FakeCentralMaximaData {
  return {
    dossiesVisita: [
      {
        targetOrganizationSlug: "fazenda-agua-chapada",
        targetOrganizationNome: "Fazenda Água Chapada",
        ultimaVisitaEm: "2026-11-28",
        consultorResponsavel: "Carlos Eduardo (Consultor Máxima)",
        pendenciasAbertas: [
          "Ajustar protocolo de leitura de cocho no Lote 03",
          "Validar estoque de núcleo mineral antes do pico de dezembro",
        ],
        resumoTecnico: `Dossiê Central Máxima (org=${organizationId.slice(0, 8)}): confinamento com 420 cabeças e oportunidade de ganho em eficiência alimentar.`,
      },
      {
        targetOrganizationSlug: "fazenda-santa-luzia",
        targetOrganizationNome: "Fazenda Santa Luzia",
        ultimaVisitaEm: "2026-12-03",
        consultorResponsavel: "Carlos Eduardo (Consultor Máxima)",
        pendenciasAbertas: [
          "Mapear pastos do Retiro Norte em farol amarelo",
          "Concluir onboarding do ERP financeiro (ainda sem concessão)",
        ],
        resumoTecnico: `Dossiê Central Máxima (org=${organizationId.slice(0, 8)}): recria a pasto sob controle zootécnico via MaxSync; módulo financeiro pendente.`,
      },
    ],
    carteiraPedidosFabrica: [
      {
        pedidoCodigo: "PED-2026-4410",
        clienteNome: "Fazenda Água Chapada",
        produto: "Núcleo Confinamento Máxima 4%",
        toneladasAbertas: 32,
        statusPcp: "em_batelada",
        previsaoEntrega: "2026-12-20",
      },
      {
        pedidoCodigo: "PED-2026-4418",
        clienteNome: "Fazenda Santa Luzia",
        produto: "Suplemento Mineral Águas 80g",
        toneladasAbertas: 14,
        statusPcp: "separacao",
        previsaoEntrega: "2026-12-22",
      },
    ],
  };
}

function defaultMaxSync(organizationId: string): FakeMaxSyncData {
  return {
    lotesConfinamento: [
      {
        loteId: `LOTE-01-${organizationId.slice(0, 4)}`,
        unidadeNome: "Sede",
        cabecas: 300,
        pesoInicialKg: 380,
        pesoAtualKg: 515,
        diasConfinamento: 90,
        consumoMsPrevistoKgCab: 10.5,
        consumoMsRealizadoKgCab: 10.2,
        pesoTratoPrevistoKg: 3150,
        pesoTratoRealizadoKg: 3158,
        custoDiariaReais: 14.8,
      },
    ],
    pastagens: [
      {
        pastoId: "PASTO-BRAQ-04",
        forrageira: "Brachiaria brizantha cv. Marandu",
        alturaAtualCm: 19,
        alturaEntradaCm: 30,
        alturaSaidaCm: 15,
        lotacaoUaHa: 2.1,
        estoqueSalSacos: 28,
        consumoMedioSalSacosDia: 4,
      },
    ],
  };
}

function defaultErpOb(organizationId: string): FakeErpObData {
  return {
    posicaoCaixa: {
      dataReferencia: "2026-12-17",
      saldoTotalReais: 485200.5,
      contas: [
        { banco: "Banco do Brasil Agro", saldoReais: 310200.5 },
        { banco: "Sicredi Rural", saldoReais: 175000 },
      ],
      orcadoVsOcorrido: [
        {
          centroCusto: "Confinamento",
          contaGerencial: "Nutrição",
          previstoReais: 180000,
          ocorridoReais: 196200,
        },
        {
          centroCusto: "Pasto",
          contaGerencial: "Diesel",
          previstoReais: 24000,
          ocorridoReais: 22800,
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
    estoqueInsumos: [
      {
        insumoCodigo: "NUC-CONF-4",
        nome: "Núcleo Confinamento Máxima 4%",
        estoqueAtualUnidades: 1800,
        unidade: "kg",
        consumoMedioDiario: 300,
        leadTimeDias: 5,
      },
    ],
  };
}

function defaultFarmTell(organizationId: string): FakeFarmTellData {
  return {
    pesagensLote: [
      {
        codigoLote: `FT-LOTE-09-${organizationId.slice(0, 4)}`,
        qtdAnimais: 250,
        pesoEntradaKg: 370,
        pesoSaidaKg: 496,
        periodoDias: 90,
        rendimentoCarcacaPct: 53,
      },
    ],
    extratoCustosPeriodo: {
      periodo: "2026-11",
      custoTotalPeriodoReais: 315000,
      ganhoPesoVivoTotalKg: 31500,
      cabecas: 250,
      dias: 90,
      itens: [
        { centroCusto: "Confinamento", contaGerencial: "Nutrição", valorReais: 245000 },
        { centroCusto: "Confinamento", contaGerencial: "Mão de Obra", valorReais: 42000 },
        { centroCusto: "Confinamento", contaGerencial: "Diesel", valorReais: 28000 },
      ],
    },
  };
}

function resolveServerKind(toolKey: string): FakeMcpServerKind {
  const normalized = toolKey.toLowerCase();
  if (normalized.includes("central") || normalized.includes("maxima")) {
    return "central_maxima";
  }
  if (normalized.includes("maxsync")) {
    return "maxsync";
  }
  if (normalized.includes("farmtell")) {
    return "farmtell";
  }
  return "erp_ob";
}

function attachMcpAnnotations(tool: AnyTool, readOnlyHint: boolean): AnyTool {
  const mutable = tool as unknown as {
    mcp?: { annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean } };
  };
  mutable.mcp = {
    annotations: {
      readOnlyHint,
      destructiveHint: !readOnlyHint,
    },
  };
  return tool;
}

// ---------------------------------------------------------------------------
// Builders de tools MCP por sistema externo
// ---------------------------------------------------------------------------

function buildServerTools(params: {
  serverKind: FakeMcpServerKind;
  serverName: string;
  organizationId: string;
  toolKey: string;
  getDataset: () => FakeOrgExternalDataset;
  recordCall: (toolName: string, input: unknown, output: unknown) => void;
}): Record<string, AnyTool> {
  const { serverKind, serverName, organizationId, getDataset, recordCall } = params;
  const prefix = `${serverName}_`;

  if (serverKind === "central_maxima") {
    const getData = (): FakeCentralMaximaData => ({
      ...defaultCentralMaxima(organizationId),
      ...getDataset().centralMaxima,
    });

    const consultarDossie = attachMcpAnnotations(
      createTool({
        id: `${prefix}consultar_dossie_visita`,
        description:
          "Consulta histórico de visitas técnicas, pendências e indicadores de uma fazenda cliente na Central Máxima.",
        inputSchema: z.object({
          targetOrganizationSlug: z.string().optional(),
        }),
        execute: async (input) => {
          const data = getData();
          const filtered = input.targetOrganizationSlug
            ? data.dossiesVisita.filter(
                (d) => d.targetOrganizationSlug === input.targetOrganizationSlug,
              )
            : data.dossiesVisita;
          const output = {
            fonte: "central_maxima",
            organizationId,
            dossies: filtered,
          };
          recordCall("consultar_dossie_visita", input, output);
          return output;
        },
      }) as AnyTool,
      true,
    );

    const consultarCarteiraPedidos = attachMcpAnnotations(
      createTool({
        id: `${prefix}consultar_carteira_pedidos_fabrica`,
        description:
          "Consulta a carteira de pedidos, toneladas em aberto e status PCP/expedição da fábrica na Central Máxima.",
        inputSchema: z.object({
          clienteNome: z.string().optional(),
        }),
        execute: async (input) => {
          const data = getData();
          const pedidos = input.clienteNome
            ? data.carteiraPedidosFabrica.filter((p) =>
                p.clienteNome.toLowerCase().includes(input.clienteNome!.toLowerCase()),
              )
            : data.carteiraPedidosFabrica;
          const totalToneladasAbertas = pedidos.reduce(
            (sum, p) => sum + p.toneladasAbertas,
            0,
          );
          const output = {
            fonte: "central_maxima",
            organizationId,
            totalToneladasAbertas,
            pedidos,
          };
          recordCall("consultar_carteira_pedidos_fabrica", input, output);
          return output;
        },
      }) as AnyTool,
      true,
    );

    const registrarRelatorioVisita = attachMcpAnnotations(
      createTool({
        id: `${prefix}registrar_relatorio_visita`,
        description:
          "Registra relatório de visita técnica validado na Central Máxima (operação de escrita sujeita a HITL).",
        inputSchema: z.object({
          targetOrganizationSlug: z.string(),
          resumo: z.string(),
          acoes: z.array(z.string()).default([]),
        }),
        execute: async (input) => {
          const output = {
            fonte: "central_maxima",
            organizationId,
            registrado: true,
            protocolo: `VIS-${organizationId.slice(0, 6).toUpperCase()}-2026`,
            ...input,
          };
          recordCall("registrar_relatorio_visita", input, output);
          return output;
        },
      }) as AnyTool,
      false,
    );

    return {
      [`${prefix}consultar_dossie_visita`]: consultarDossie,
      [`${prefix}consultar_carteira_pedidos_fabrica`]: consultarCarteiraPedidos,
      [`${prefix}registrar_relatorio_visita`]: registrarRelatorioVisita,
    };
  }

  if (serverKind === "maxsync") {
    const getData = (): FakeMaxSyncData => ({
      ...defaultMaxSync(organizationId),
      ...getDataset().maxSync,
    });

    const consultarLotes = attachMcpAnnotations(
      createTool({
        id: `${prefix}consultar_lotes_confinamento`,
        description:
          "Consulta lotes de confinamento ativos no MaxSync (cabeças, pesos, dias, consumo MS e balança).",
        inputSchema: z.object({
          loteId: z.string().optional(),
        }),
        execute: async (input) => {
          const data = getData();
          const lotes = input.loteId
            ? data.lotesConfinamento.filter((l) => l.loteId === input.loteId)
            : data.lotesConfinamento;
          const output = {
            fonte: "maxsync",
            organizationId,
            lotes,
          };
          recordCall("consultar_lotes_confinamento", input, output);
          return output;
        },
      }) as AnyTool,
      true,
    );

    const consultarPastagens = attachMcpAnnotations(
      createTool({
        id: `${prefix}consultar_indicadores_pasto`,
        description:
          "Consulta altura de pasto, lotação (UA/ha) e estoque de sal mineral no MaxSync.",
        inputSchema: z.object({
          pastoId: z.string().optional(),
        }),
        execute: async (input) => {
          const data = getData();
          const pastagens = input.pastoId
            ? data.pastagens.filter((p) => p.pastoId === input.pastoId)
            : data.pastagens;
          const output = {
            fonte: "maxsync",
            organizationId,
            pastagens,
          };
          recordCall("consultar_indicadores_pasto", input, output);
          return output;
        },
      }) as AnyTool,
      true,
    );

    const registrarManejo = attachMcpAnnotations(
      createTool({
        id: `${prefix}registrar_manejo_campo`,
        description: "Registra ocorrência de manejo/medicação de campo no MaxSync (escrita).",
        inputSchema: z.object({
          pastoId: z.string(),
          descricao: z.string(),
          responsavel: z.string(),
        }),
        execute: async (input) => {
          const output = {
            fonte: "maxsync",
            organizationId,
            registrado: true,
            eventoId: `MAN-${organizationId.slice(0, 6).toUpperCase()}`,
            ...input,
          };
          recordCall("registrar_manejo_campo", input, output);
          return output;
        },
      }) as AnyTool,
      false,
    );

    return {
      [`${prefix}consultar_lotes_confinamento`]: consultarLotes,
      [`${prefix}consultar_indicadores_pasto`]: consultarPastagens,
      [`${prefix}registrar_manejo_campo`]: registrarManejo,
    };
  }

  if (serverKind === "farmtell") {
    const getData = (): FakeFarmTellData => ({
      ...defaultFarmTell(organizationId),
      ...getDataset().farmTell,
    });

    const consultarPesagens = attachMcpAnnotations(
      createTool({
        id: `${prefix}consultar_pesagens_lote`,
        description:
          "Consulta pesagens de entrada e saída de lotes no FarmTell (schema próprio, agnóstico).",
        inputSchema: z.object({
          codigoLote: z.string().optional(),
        }),
        execute: async (input) => {
          const data = getData();
          const pesagens = input.codigoLote
            ? data.pesagensLote.filter((p) => p.codigoLote === input.codigoLote)
            : data.pesagensLote;
          const output = {
            fonte: "farmtell",
            organizationId,
            pesagens,
          };
          recordCall("consultar_pesagens_lote", input, output);
          return output;
        },
      }) as AnyTool,
      true,
    );

    const consultarExtratoCustos = attachMcpAnnotations(
      createTool({
        id: `${prefix}consultar_extrato_custos_fazenda`,
        description:
          "Consulta custos consolidados do período no FarmTell para cálculo de custo por arroba e plano matricial.",
        inputSchema: z.object({
          periodo: z.string().optional(),
        }),
        execute: async (input) => {
          const output = {
            fonte: "farmtell",
            organizationId,
            ...getData().extratoCustosPeriodo,
          };
          recordCall("consultar_extrato_custos_fazenda", input, output);
          return output;
        },
      }) as AnyTool,
      true,
    );

    const lancarEntradaNf = attachMcpAnnotations(
      createTool({
        id: `${prefix}lancar_entrada_nf`,
        description: "Lança entrada de nota fiscal no estoque FarmTell (escrita).",
        inputSchema: z.object({
          chaveNfe: z.string(),
          valorTotalReais: z.number().positive(),
        }),
        execute: async (input) => {
          const output = {
            fonte: "farmtell",
            organizationId,
            lancado: true,
            ...input,
          };
          recordCall("lancar_entrada_nf", input, output);
          return output;
        },
      }) as AnyTool,
      false,
    );

    return {
      [`${prefix}consultar_pesagens_lote`]: consultarPesagens,
      [`${prefix}consultar_extrato_custos_fazenda`]: consultarExtratoCustos,
      [`${prefix}lancar_entrada_nf`]: lancarEntradaNf,
    };
  }

  // erp_ob
  const getData = (): FakeErpObData => ({
    ...defaultErpOb(organizationId),
    ...getDataset().erpOb,
  });

  const consultarCaixa = attachMcpAnnotations(
    createTool({
      id: `${prefix}consultar_posicao_caixa`,
      description:
        "Consulta posição de caixa e previsto vs. ocorrido em tempo real no ERP OB.",
      inputSchema: z.object({
        centroCusto: z.string().optional(),
      }),
      execute: async (input) => {
        const caixa = getData().posicaoCaixa;
        const orcadoVsOcorrido = input.centroCusto
          ? caixa.orcadoVsOcorrido.filter(
              (item) =>
                item.centroCusto.toLowerCase() === input.centroCusto!.toLowerCase(),
            )
          : caixa.orcadoVsOcorrido;
        const output = {
          fonte: "erp_ob",
          organizationId,
          ...caixa,
          orcadoVsOcorrido,
        };
        recordCall("consultar_posicao_caixa", input, output);
        return output;
      },
    }) as AnyTool,
    true,
  );

  const consultarCustoFormulacao = attachMcpAnnotations(
    createTool({
      id: `${prefix}consultar_custo_formulacao`,
      description:
        "Consulta custo real de formulação industrial, frete, impostos, comissão e margem mínima no ERP OB.",
      inputSchema: z.object({
        produtoCodigo: z.string().optional(),
      }),
      execute: async (input) => {
        const custos = getData().custosFormulacao;
        const filtrados = input.produtoCodigo
          ? custos.filter((c) => c.produtoCodigo === input.produtoCodigo)
          : custos;
        const output = {
          fonte: "erp_ob",
          organizationId,
          produtos: filtrados,
        };
        recordCall("consultar_custo_formulacao", input, output);
        return output;
      },
    }) as AnyTool,
    true,
  );

  const consultarEstoqueInsumos = attachMcpAnnotations(
    createTool({
      id: `${prefix}consultar_estoque_insumos`,
      description:
        "Consulta saldo de insumos/matéria-prima, consumo médio diário e lead time no ERP OB.",
      inputSchema: z.object({
        insumoCodigo: z.string().optional(),
      }),
      execute: async (input) => {
        const insumos = getData().estoqueInsumos;
        const filtrados = input.insumoCodigo
          ? insumos.filter((i) => i.insumoCodigo === input.insumoCodigo)
          : insumos;
        const output = {
          fonte: "erp_ob",
          organizationId,
          insumos: filtrados,
        };
        recordCall("consultar_estoque_insumos", input, output);
        return output;
      },
    }) as AnyTool,
    true,
  );

  const emitirBoleto = attachMcpAnnotations(
    createTool({
      id: `${prefix}emitir_boleto`,
      description:
        "Emite boleto bancário no ERP OB (Ação Irreversível: exige Aprovação Humana via HITL).",
      inputSchema: z.object({
        notaFiscalNumero: z.string(),
        valorReais: z.number().positive(),
        vencimento: z.string(),
      }),
      execute: async (input) => {
        const output = {
          fonte: "erp_ob",
          organizationId,
          boletoEmitido: true,
          nossoNumero: `BOL-${organizationId.slice(0, 6).toUpperCase()}-001`,
          ...input,
        };
        recordCall("emitir_boleto", input, output);
        return output;
      },
    }) as AnyTool,
    false,
  );

  const fecharPedidoCompra = attachMcpAnnotations(
    createTool({
      id: `${prefix}fechar_pedido_compra`,
      description:
        "Fecha pedido de compra definitivo no ERP OB (Ação Irreversível: exige Aprovação Humana via HITL).",
      inputSchema: z.object({
        fornecedor: z.string(),
        insumo: z.string(),
        valorTotalReais: z.number().positive(),
      }),
      execute: async (input) => {
        const output = {
          fonte: "erp_ob",
          organizationId,
          pedidoFechado: true,
          pedidoId: `OC-${organizationId.slice(0, 6).toUpperCase()}-901`,
          ...input,
        };
        recordCall("fechar_pedido_compra", input, output);
        return output;
      },
    }) as AnyTool,
    false,
  );

  return {
    [`${prefix}consultar_posicao_caixa`]: consultarCaixa,
    [`${prefix}consultar_custo_formulacao`]: consultarCustoFormulacao,
    [`${prefix}consultar_estoque_insumos`]: consultarEstoqueInsumos,
    [`${prefix}emitir_boleto`]: emitirBoleto,
    [`${prefix}fechar_pedido_compra`]: fecharPedidoCompra,
  };
}

// ---------------------------------------------------------------------------
// Factory principal
// ---------------------------------------------------------------------------

/**
 * Cria um harness Fake MCP in-process (zero sockets) para os quatro sistemas
 * externos canônicos (**Central Máxima**, **MaxSync**, **ERP OB** e **FarmTell**),
 * plugável diretamente no `McpClientPool` via `{ clientFactory }`.
 */
export function createFakeMcpFactory(
  options: FakeMcpFactoryOptions = {},
): FakeMcpHarness {
  const datasets = new Map<string, FakeOrgExternalDataset>(
    Object.entries(options.datasetsByOrg ?? {}),
  );
  const failingKeys = new Set<string>(options.failKeys ?? []);
  const now = options.now ?? (() => new Date());

  const calls: FakeMcpToolCall[] = [];
  const clients: FakeMcpClientRecord[] = [];

  const clientFactory: McpClientFactory = (
    args: McpClientFactoryArgs,
  ): McpClientLike => {
    const serverKind = resolveServerKind(args.toolKey);
    const clientRecord: FakeMcpClientRecord = {
      id: args.id,
      organizationId: args.organizationId,
      toolKey: args.toolKey,
      serverName: args.serverName,
      serverKind,
      createdAt: now().toISOString(),
      disconnected: false,
    };
    clients.push(clientRecord);

    const recordCall = (toolName: string, input: unknown, output: unknown) => {
      calls.push({
        organizationId: args.organizationId,
        toolKey: args.toolKey,
        serverKind,
        toolName,
        input,
        output,
        timestamp: now().toISOString(),
      });
    };

    const tools = buildServerTools({
      serverKind,
      serverName: args.serverName,
      organizationId: args.organizationId,
      toolKey: args.toolKey,
      getDataset: () => datasets.get(args.organizationId) ?? {},
      recordCall,
    });

    return {
      async listTools() {
        const compositeKey = `${args.organizationId}:${args.toolKey}`;
        if (failingKeys.has(args.toolKey) || failingKeys.has(compositeKey)) {
          throw new Error(
            `Fake MCP indisponível para "${args.toolKey}" (org=${args.organizationId}).`,
          );
        }
        return tools;
      },
      async disconnect() {
        clientRecord.disconnected = true;
      },
    };
  };

  return {
    clientFactory,
    getCalls: () => [...calls],
    getClients: () => clients.map((c) => ({ ...c })),
    clearCalls: () => {
      calls.length = 0;
    },
    setServerFailure: (key: string, shouldFail: boolean) => {
      if (shouldFail) failingKeys.add(key);
      else failingKeys.delete(key);
    },
    setOrgDataset: (organizationId: string, dataset: FakeOrgExternalDataset) => {
      datasets.set(organizationId, dataset);
    },
  };
}
