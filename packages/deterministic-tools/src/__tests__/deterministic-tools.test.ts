import { describe, expect, it } from "vitest";
import {
  ALL_DETERMINISTIC_TOOLS,
  DETERMINISTIC_TOOL_IDS,
  getDeterministicToolsByIds,
  calcularGMD,
  CalcularGMDInputSchema,
  calcularGMDTool,
  calcularCustoArroba,
  calcularCustoArrobaTool,
  avaliarCurvaConsumo,
  avaliarCurvaConsumoTool,
  validarDesvioBalanca,
  validarDesvioBalancaTool,
  classificarFarolPasto,
  classificarFarolPastoTool,
  calcularEstoqueSeguranca,
  calcularEstoqueSegurancaTool,
  ratearPlanoMatricial,
  ratearPlanoMatricialTool,
  compararPrevistoOcorrido,
  compararPrevistoOcorridoTool,
  calcularMargemProposta,
  calcularMargemPropostaTool,
  calcularImpactoCambialCompra,
  calcularImpactoCambialCompraTool,
  simularCenarioPecuario,
  simularCenarioPecuarioTool,
} from "../index.js";

describe("calcularGMD", () => {
  it("calcula ganho total e GMD; sem meta não julga o número", () => {
    expect(
      calcularGMD({ pesoInicialKg: 300, pesoFinalKg: 510, dias: 90 }),
    ).toEqual({
      ganhoTotalKg: 210,
      gmdKgDia: 2.333,
      classificacao: "sem_meta",
      metaGmdKgDia: null,
      desvioMetaPct: null,
    });
  });

  it("classifica contra a meta da fazenda; folga só se a tolerância for combinada", () => {
    // Recria a pasto na seca: 0,62 kg/dia contra meta de 0,75 => abaixo da meta.
    const abaixo = calcularGMD({ pesoInicialKg: 300, pesoFinalKg: 355.8, dias: 90, metaGmdKgDia: 0.75 });
    expect(abaixo.classificacao).toBe("abaixo_da_meta");
    expect(abaixo.desvioMetaPct).toBeCloseTo(-17.33, 1);
    // Confinamento: 1,55 contra meta 1,55 => na meta.
    expect(
      calcularGMD({ pesoInicialKg: 360, pesoFinalKg: 519.65, dias: 103, metaGmdKgDia: 1.55 }).classificacao,
    ).toBe("na_meta");
    // 1,0 kg/dia é ótimo a pasto (meta 0,7) e péssimo no confinamento (meta 1,5): depende da meta.
    expect(calcularGMD({ pesoInicialKg: 300, pesoFinalKg: 400, dias: 100, metaGmdKgDia: 0.7 }).classificacao).toBe(
      "acima_da_meta",
    );
    expect(calcularGMD({ pesoInicialKg: 300, pesoFinalKg: 400, dias: 100, metaGmdKgDia: 1.5 }).classificacao).toBe(
      "abaixo_da_meta",
    );
    // Tolerância combinada caso a caso; sem tolerância na Ficha, desvio é desvio (não há folga universal).
    expect(
      calcularGMD({ pesoInicialKg: 300, pesoFinalKg: 390, dias: 100, metaGmdKgDia: 1, toleranciaPct: 10 }).classificacao,
    ).toBe("na_meta");
    expect(calcularGMD({ pesoInicialKg: 300, pesoFinalKg: 390, dias: 100, metaGmdKgDia: 1 }).classificacao).toBe(
      "abaixo_da_meta",
    );
    expect(calcularGMD({ pesoInicialKg: 300, pesoFinalKg: 399, dias: 100, metaGmdKgDia: 1 }).desvioMetaPct).toBe(-1);
  });

  it("rejeita dias <= 0 e pesos inválidos", () => {
    expect(() =>
      calcularGMD({ pesoInicialKg: 300, pesoFinalKg: 400, dias: 0 }),
    ).toThrow();
    expect(() =>
      calcularGMD({ pesoInicialKg: 300, pesoFinalKg: 400, dias: -5 }),
    ).toThrow();
    expect(() =>
      calcularGMD({ pesoInicialKg: 0, pesoFinalKg: 400, dias: 30 }),
    ).toThrow();
    expect(() =>
      CalcularGMDInputSchema.parse({
        pesoInicialKg: 300,
        pesoFinalKg: Number.NaN,
        dias: 30,
      }),
    ).toThrow();
  });

  it("expõe tool Mastra funcional", async () => {
    expect(calcularGMDTool.id).toBe("calcularGMD");
    const resultado = await calcularGMDTool.execute!({
      pesoInicialKg: 300,
      pesoFinalKg: 420,
      dias: 100,
    });
    expect(resultado).toMatchObject({ ganhoTotalKg: 120, gmdKgDia: 1.2 });
  });
});

describe("calcularCustoArroba", () => {
  it("calcula arrobas, custo por arroba e custo por cabeça-dia", () => {
    expect(
      calcularCustoArroba({
        custoTotalPeriodoReais: 30000,
        ganhoPesoVivoTotalKg: 1500,
        rendimentoCarcacaPct: 52,
        cabecas: 10,
        dias: 100,
      }),
    ).toEqual({
      arrobasProduzidas: 52,
      custoPorArrobaReais: 576.92,
      custoPorCabecaDiaReais: 30,
    });
  });

  it("exige o rendimento de carcaça do lote (não há rendimento universal)", () => {
    expect(() =>
      calcularCustoArroba({ custoTotalPeriodoReais: 15000, ganhoPesoVivoTotalKg: 1000, cabecas: 5, dias: 50 } as never),
    ).toThrow();
    const resultado = calcularCustoArroba({
      custoTotalPeriodoReais: 15000,
      ganhoPesoVivoTotalKg: 1000,
      rendimentoCarcacaPct: 52,
      cabecas: 5,
      dias: 50,
    });
    expect(resultado.arrobasProduzidas).toBe(34.6667);
    expect(resultado.custoPorCabecaDiaReais).toBe(60);
  });

  it("valida ganho, cabeças, dias e rendimento", () => {
    expect(() =>
      calcularCustoArroba({
        custoTotalPeriodoReais: 1000,
        ganhoPesoVivoTotalKg: 0,
        rendimentoCarcacaPct: 52,
        cabecas: 10,
        dias: 10,
      }),
    ).toThrow();
    expect(() =>
      calcularCustoArroba({
        custoTotalPeriodoReais: 1000,
        ganhoPesoVivoTotalKg: 100,
        rendimentoCarcacaPct: 52,
        cabecas: 0,
        dias: 10,
      }),
    ).toThrow();
    expect(() =>
      calcularCustoArroba({
        custoTotalPeriodoReais: 1000,
        ganhoPesoVivoTotalKg: 100,
        rendimentoCarcacaPct: 120,
        cabecas: 10,
        dias: 10,
      }),
    ).toThrow();
    expect(() =>
      calcularCustoArroba({
        custoTotalPeriodoReais: -1,
        ganhoPesoVivoTotalKg: 100,
        rendimentoCarcacaPct: 52,
        cabecas: 10,
        dias: 10,
      }),
    ).toThrow();
  });

  it("expõe tool Mastra", () => {
    expect(calcularCustoArrobaTool.id).toBe("calcularCustoArroba");
  });
});

describe("avaliarCurvaConsumo", () => {
  it("retorna na_meta quando consumo está dentro da tolerância", () => {
    const resultado = avaliarCurvaConsumo({
      pesoVivoMedioKg: 450,
      consumoRealizadoKgMs: 10.8,
      metaPctPesoVivo: 2.4,
      toleranciaPct: 5,
    });
    expect(resultado).toEqual({
      consumoPctPesoVivo: 2.4,
      metaKgMs: 10.8,
      desvioKgMs: 0,
      desvioPct: 0,
      status: "na_meta",
      alertaTelaVermelha: false,
    });
  });

  it("detecta consumo abaixo da meta e aciona Tela Vermelha", () => {
    const resultado = avaliarCurvaConsumo({
      pesoVivoMedioKg: 450,
      consumoRealizadoKgMs: 8.1,
      metaPctPesoVivo: 2.4,
      toleranciaPct: 5,
    });
    expect(resultado.status).toBe("abaixo");
    expect(resultado.desvioPct).toBe(-25);
    expect(resultado.alertaTelaVermelha).toBe(true);
  });

  it("detecta consumo acima da meta com tolerância customizada", () => {
    const resultado = avaliarCurvaConsumo({
      pesoVivoMedioKg: 450,
      consumoRealizadoKgMs: 12.15,
      metaPctPesoVivo: 2.4,
      toleranciaPct: 5,
    });
    expect(resultado.status).toBe("acima");
    expect(resultado.desvioPct).toBe(12.5);
    expect(resultado.alertaTelaVermelha).toBe(true);

    const dentroToleranciaAmpla = avaliarCurvaConsumo({
      pesoVivoMedioKg: 450,
      consumoRealizadoKgMs: 12.15,
      metaPctPesoVivo: 2.4,
      toleranciaPct: 15,
    });
    expect(dentroToleranciaAmpla.status).toBe("na_meta");
    expect(dentroToleranciaAmpla.alertaTelaVermelha).toBe(false);
  });

  it("aceita meta percentual customizada", () => {
    const resultado = avaliarCurvaConsumo({
      pesoVivoMedioKg: 400,
      consumoRealizadoKgMs: 8,
      metaPctPesoVivo: 2,
      toleranciaPct: 5,
    });
    expect(resultado.consumoPctPesoVivo).toBe(2);
    expect(resultado.metaKgMs).toBe(8);
    expect(resultado.status).toBe("na_meta");
  });

  it("exige a meta da Ficha; sem tolerância combinada, qualquer desvio sai da meta", () => {
    expect(() => avaliarCurvaConsumo({ pesoVivoMedioKg: 450, consumoRealizadoKgMs: 10.8 } as never)).toThrow();
    // 450 kg × 2,4% = 10,8 kg MS: exatamente na meta mesmo com ruído de ponto flutuante.
    expect(avaliarCurvaConsumo({ pesoVivoMedioKg: 450, consumoRealizadoKgMs: 10.8, metaPctPesoVivo: 2.4 }).status).toBe("na_meta");
    const acima = avaliarCurvaConsumo({ pesoVivoMedioKg: 450, consumoRealizadoKgMs: 10.9, metaPctPesoVivo: 2.4 });
    expect(acima.status).toBe("acima");
    expect(acima.alertaTelaVermelha).toBe(true);
  });

  it("rejeita peso não positivo e consumo negativo", () => {
    expect(() =>
      avaliarCurvaConsumo({ pesoVivoMedioKg: 0, consumoRealizadoKgMs: 5, metaPctPesoVivo: 2.4 }),
    ).toThrow();
    expect(() =>
      avaliarCurvaConsumo({ pesoVivoMedioKg: 450, consumoRealizadoKgMs: -1, metaPctPesoVivo: 2.4 }),
    ).toThrow();
  });

  it("expõe tool Mastra", () => {
    expect(avaliarCurvaConsumoTool.id).toBe("avaliarCurvaConsumo");
  });
});

describe("validarDesvioBalanca", () => {
  it("aprova desvio dentro das tolerâncias combinadas na Ficha", () => {
    const resultado = validarDesvioBalanca({
      pesoPrevistoKg: 1000,
      pesoCarregadoKg: 1010,
      toleranciaKg: 15,
      toleranciaPct: 2,
    });
    expect(resultado.desvioKg).toBe(10);
    expect(resultado.desvioPct).toBe(1);
    expect(resultado.dentroTolerancia).toBe(true);
    expect(resultado.requerTelaVermelha).toBe(false);
    expect(resultado.motivo).toMatch(/dentro/i);
  });

  it("dispara Tela Vermelha quando excede kg e percentual", () => {
    const resultado = validarDesvioBalanca({
      pesoPrevistoKg: 1000,
      pesoCarregadoKg: 1030,
      toleranciaKg: 15,
      toleranciaPct: 2,
    });
    expect(resultado.desvioKg).toBe(30);
    expect(resultado.desvioPct).toBe(3);
    expect(resultado.dentroTolerancia).toBe(false);
    expect(resultado.requerTelaVermelha).toBe(true);
    expect(resultado.motivo).toMatch(/pedido de liberação requer aprovação humana/);
  });

  it("exige ambas as tolerâncias: 18kg acima mas 1,8% dentro ainda dispara Tela Vermelha", () => {
    const resultado = validarDesvioBalanca({
      pesoPrevistoKg: 1000,
      pesoCarregadoKg: 1018,
      toleranciaKg: 15,
      toleranciaPct: 2,
    });
    expect(resultado.dentroTolerancia).toBe(false);
    expect(resultado.requerTelaVermelha).toBe(true);
    expect(resultado.motivo).toMatch(/kg/);
  });

  it("trata desvio negativo e tolerâncias customizadas", () => {
    const dentro = validarDesvioBalanca({
      pesoPrevistoKg: 1000,
      pesoCarregadoKg: 990,
      toleranciaKg: 15,
      toleranciaPct: 2,
    });
    expect(dentro.desvioKg).toBe(-10);
    expect(dentro.desvioPct).toBe(-1);
    expect(dentro.dentroTolerancia).toBe(true);

    const fora = validarDesvioBalanca({
      pesoPrevistoKg: 1000,
      pesoCarregadoKg: 1008,
      toleranciaKg: 5,
      toleranciaPct: 2,
    });
    expect(fora.dentroTolerancia).toBe(false);
    expect(fora.requerTelaVermelha).toBe(true);
  });

  it("aplica só a tolerância informada (ex.: Ficha com tolerância só em kg)", () => {
    const soKg = validarDesvioBalanca({ pesoPrevistoKg: 1000, pesoCarregadoKg: 1012, toleranciaKg: 15 });
    expect(soKg.desvioPct).toBe(1.2);
    expect(soKg.dentroTolerancia).toBe(true);
    const soPct = validarDesvioBalanca({ pesoPrevistoKg: 1000, pesoCarregadoKg: 1012, toleranciaPct: 1 });
    expect(soPct.dentroTolerancia).toBe(false);
    expect(soPct.motivo).toMatch(/1\.2% > 1%/);
  });

  it("sem tolerância combinada, qualquer diferença vai para a Tela Vermelha; peso igual passa", () => {
    const fora = validarDesvioBalanca({ pesoPrevistoKg: 1000, pesoCarregadoKg: 1000.5 });
    expect(fora.requerTelaVermelha).toBe(true);
    expect(fora.motivo).toMatch(/sem tolerância combinada/);
    const igual = validarDesvioBalanca({ pesoPrevistoKg: 1000, pesoCarregadoKg: 1000 });
    expect(igual.dentroTolerancia).toBe(true);
  });

  it("rejeita peso previsto não positivo", () => {
    expect(() =>
      validarDesvioBalanca({ pesoPrevistoKg: 0, pesoCarregadoKg: 10 }),
    ).toThrow();
    expect(() =>
      validarDesvioBalanca({ pesoPrevistoKg: -10, pesoCarregadoKg: 10 }),
    ).toThrow();
  });

  it("expõe tool Mastra", () => {
    expect(validarDesvioBalancaTool.id).toBe("validarDesvioBalanca");
  });
});

describe("classificarFarolPasto", () => {
  const base = {
    alturaAtualCm: 25,
    alturaEntradaCm: 30,
    alturaSaidaCm: 20,
    areaEfetivaHa: 100,
    taxaLotacaoAtualUaHa: 1.5,
    capacidadeSuporteUaHa: 2,
  };

  it("classifica como verde pasto na faixa ideal e lotação adequada", () => {
    const resultado = classificarFarolPasto(base);
    expect(resultado.farol).toBe("verde");
    expect(resultado.percentualLotacao).toBe(75);
    expect(resultado.requerIntervencao).toBe(false);
  });

  it("classifica como azul pasto acima da entrada ou subpastejado", () => {
    const porAltura = classificarFarolPasto({ ...base, alturaAtualCm: 35 });
    expect(porAltura.farol).toBe("azul");
    expect(porAltura.requerIntervencao).toBe(false);

    const porLotacao = classificarFarolPasto({
      ...base,
      taxaLotacaoAtualUaHa: 1.2,
    });
    expect(porLotacao.percentualLotacao).toBe(60);
    expect(porLotacao.farol).toBe("azul");
  });

  it("classifica como amarelo altura próxima à saída, lotação > 100% ou invasoras", () => {
    const porAltura = classificarFarolPasto({ ...base, alturaAtualCm: 21 });
    expect(porAltura.farol).toBe("amarelo");
    expect(porAltura.requerIntervencao).toBe(true);

    const porLotacao = classificarFarolPasto({
      ...base,
      taxaLotacaoAtualUaHa: 2.1,
    });
    expect(porLotacao.percentualLotacao).toBe(105);
    expect(porLotacao.farol).toBe("amarelo");

    const porInvasoras = classificarFarolPasto({
      ...base,
      percentualInvasorasPct: 20,
    });
    expect(porInvasoras.farol).toBe("amarelo");
  });

  it("classifica como vermelho abaixo da saída, superlotação > 120% ou invasoras > 30%", () => {
    const porAltura = classificarFarolPasto({ ...base, alturaAtualCm: 18 });
    expect(porAltura.farol).toBe("vermelho");
    expect(porAltura.requerIntervencao).toBe(true);

    const porLotacao = classificarFarolPasto({
      ...base,
      taxaLotacaoAtualUaHa: 2.5,
    });
    expect(porLotacao.percentualLotacao).toBe(125);
    expect(porLotacao.farol).toBe("vermelho");

    const porInvasoras = classificarFarolPasto({
      ...base,
      percentualInvasorasPct: 35,
    });
    expect(porInvasoras.farol).toBe("vermelho");
  });

  it("valida entradas e usa percentual de invasoras padrão 0", () => {
    expect(() =>
      classificarFarolPasto({ ...base, capacidadeSuporteUaHa: 0 }),
    ).toThrow();
    expect(() =>
      classificarFarolPasto({ ...base, percentualInvasorasPct: 101 }),
    ).toThrow();
    expect(classificarFarolPasto(base).farol).toBe("verde");
  });

  it("expõe tool Mastra", () => {
    expect(classificarFarolPastoTool.id).toBe("classificarFarolPasto");
  });
});

describe("calcularEstoqueSeguranca", () => {
  it("retorna urgência normal quando estoque cobre lead time e margem", () => {
    const resultado = calcularEstoqueSeguranca({
      estoqueAtualKg: 500,
      consumoDiarioKg: 50,
      leadTimeFabricaDias: 3,
      margemSegurancaDias: 5,
    });
    expect(resultado).toEqual({
      diasCobertura: 10,
      pontoReposicaoKg: 400,
      precisaRepor: false,
      quantidadeSugeridaReposicaoKg: 0,
      urgencia: "normal",
    });
  });

  it("retorna atenção quando precisa repor mas ainda cobre o lead time", () => {
    const resultado = calcularEstoqueSeguranca({
      estoqueAtualKg: 350,
      consumoDiarioKg: 50,
      leadTimeFabricaDias: 3,
      margemSegurancaDias: 5,
    });
    expect(resultado.diasCobertura).toBe(7);
    expect(resultado.pontoReposicaoKg).toBe(400);
    expect(resultado.precisaRepor).toBe(true);
    expect(resultado.quantidadeSugeridaReposicaoKg).toBe(50);
    expect(resultado.urgencia).toBe("atencao");
  });

  it("retorna urgência crítica quando cobertura é menor ou igual ao lead time", () => {
    const resultado = calcularEstoqueSeguranca({
      estoqueAtualKg: 100,
      consumoDiarioKg: 50,
      leadTimeFabricaDias: 3,
      margemSegurancaDias: 5,
    });
    expect(resultado.diasCobertura).toBe(2);
    expect(resultado.precisaRepor).toBe(true);
    expect(resultado.quantidadeSugeridaReposicaoKg).toBe(300);
    expect(resultado.urgencia).toBe("critica");
  });

  it("exige a margem da Ficha e trata estoque zero", () => {
    expect(() =>
      calcularEstoqueSeguranca({ estoqueAtualKg: 0, consumoDiarioKg: 20, leadTimeFabricaDias: 2 } as never),
    ).toThrow();
    const resultado = calcularEstoqueSeguranca({
      estoqueAtualKg: 0,
      consumoDiarioKg: 20,
      leadTimeFabricaDias: 2,
      margemSegurancaDias: 5,
    });
    expect(resultado.pontoReposicaoKg).toBe(140);
    expect(resultado.diasCobertura).toBe(0);
    expect(resultado.quantidadeSugeridaReposicaoKg).toBe(140);
    expect(resultado.urgencia).toBe("critica");
  });

  it("rejeita consumo diário não positivo e lead time negativo", () => {
    expect(() =>
      calcularEstoqueSeguranca({
        estoqueAtualKg: 100,
        consumoDiarioKg: 0,
        leadTimeFabricaDias: 3,
        margemSegurancaDias: 5,
      }),
    ).toThrow();
    expect(() =>
      calcularEstoqueSeguranca({
        estoqueAtualKg: 100,
        consumoDiarioKg: 10,
        leadTimeFabricaDias: -1,
        margemSegurancaDias: 5,
      }),
    ).toThrow();
  });

  it("expõe tool Mastra", () => {
    expect(calcularEstoqueSegurancaTool.id).toBe("calcularEstoqueSeguranca");
  });
});

describe("ratearPlanoMatricial", () => {
  it("distribui sem deriva de centavos preservando o total exato", () => {
    const resultado = ratearPlanoMatricial({
      valorTotalReais: 1000.01,
      contaGerencialCodigo: "CG-001",
      contaGerencialNome: "Nutrição",
      criteriosRateio: [
        {
          centroCustoCodigo: "CC-CONF",
          centroCustoNome: "Confinamento",
          percentual: 33.33,
        },
        {
          centroCustoCodigo: "CC-PASTO",
          centroCustoNome: "Pasto",
          percentual: 33.33,
        },
        {
          centroCustoCodigo: "CC-IND",
          centroCustoNome: "Indústria",
          percentual: 33.34,
        },
      ],
    });

    expect(resultado.totalDistribuidoReais).toBe(1000.01);
    expect(resultado.distribuicoes.map((d) => d.valorCentavos)).toEqual([
      33330, 33330, 33341,
    ]);
    expect(
      resultado.distribuicoes.reduce((acc, d) => acc + d.valorCentavos, 0),
    ).toBe(100001);
    expect(resultado.distribuicoes.map((d) => d.valorReais)).toEqual([
      333.3, 333.3, 333.41,
    ]);
  });

  it("aplica método dos maiores restos em rateio de 100 reais", () => {
    const resultado = ratearPlanoMatricial({
      valorTotalReais: 100,
      contaGerencialCodigo: "CG-002",
      contaGerencialNome: "Diesel",
      criteriosRateio: [
        { centroCustoCodigo: "A", centroCustoNome: "A", percentual: 33.333 },
        { centroCustoCodigo: "B", centroCustoNome: "B", percentual: 33.333 },
        { centroCustoCodigo: "C", centroCustoNome: "C", percentual: 33.334 },
      ],
    });
    expect(resultado.distribuicoes.map((d) => d.valorCentavos)).toEqual([
      3333, 3333, 3334,
    ]);
    expect(resultado.totalDistribuidoReais).toBe(100);
  });

  it("aceita soma 99,99 dentro da tolerância de 0,01% e normaliza a distribuição", () => {
    const resultado = ratearPlanoMatricial({
      valorTotalReais: 100,
      contaGerencialCodigo: "CG-003",
      contaGerencialNome: "Mão de Obra",
      criteriosRateio: [
        { centroCustoCodigo: "A", centroCustoNome: "A", percentual: 50 },
        { centroCustoCodigo: "B", centroCustoNome: "B", percentual: 49.99 },
      ],
    });
    expect(resultado.totalDistribuidoReais).toBe(100);
    expect(resultado.distribuicoes.reduce((acc, d) => acc + d.valorCentavos, 0)).toBe(
      10000,
    );
  });

  it("rejeita soma de percentuais fora da tolerância e valor negativo", () => {
    expect(() =>
      ratearPlanoMatricial({
        valorTotalReais: 100,
        contaGerencialCodigo: "CG",
        contaGerencialNome: "Conta",
        criteriosRateio: [
          { centroCustoCodigo: "A", centroCustoNome: "A", percentual: 50 },
          { centroCustoCodigo: "B", centroCustoNome: "B", percentual: 40 },
        ],
      }),
    ).toThrow();
    expect(() =>
      ratearPlanoMatricial({
        valorTotalReais: 100,
        contaGerencialCodigo: "CG",
        contaGerencialNome: "Conta",
        criteriosRateio: [
          { centroCustoCodigo: "A", centroCustoNome: "A", percentual: 99.98 },
        ],
      }),
    ).toThrow();
    expect(() =>
      ratearPlanoMatricial({
        valorTotalReais: -10,
        contaGerencialCodigo: "CG",
        contaGerencialNome: "Conta",
        criteriosRateio: [
          { centroCustoCodigo: "A", centroCustoNome: "A", percentual: 100 },
        ],
      }),
    ).toThrow();
  });

  it("aceita valor zero e lista vazia de critérios é rejeitada", () => {
    const zero = ratearPlanoMatricial({
      valorTotalReais: 0,
      contaGerencialCodigo: "CG",
      contaGerencialNome: "Conta",
      criteriosRateio: [
        { centroCustoCodigo: "A", centroCustoNome: "A", percentual: 100 },
      ],
    });
    expect(zero.totalDistribuidoReais).toBe(0);
    expect(zero.distribuicoes[0]?.valorCentavos).toBe(0);
    expect(() =>
      ratearPlanoMatricial({
        valorTotalReais: 100,
        contaGerencialCodigo: "CG",
        contaGerencialNome: "Conta",
        criteriosRateio: [],
      }),
    ).toThrow();
  });

  it("expõe tool Mastra", () => {
    expect(ratearPlanoMatricialTool.id).toBe("ratearPlanoMatricial");
  });
});

describe("compararPrevistoOcorrido", () => {
  const itemBase = [
    { codigo: "A", nome: "Nutrição", previstoReais: 1000, ocorridoReais: 1150 },
    { codigo: "B", nome: "Diesel", previstoReais: 2000, ocorridoReais: 1900 },
    { codigo: "C", nome: "Mão de Obra", previstoReais: 500, ocorridoReais: 400 },
  ];

  it("calcula desvios por item e consolidados", () => {
    const resultado = compararPrevistoOcorrido({ itens: itemBase, limiarAlertaPct: 10 });
    expect(resultado.itens[0]).toMatchObject({
      codigo: "A",
      desvioReais: 150,
      desvioPct: 15,
      emAlerta: true,
    });
    expect(resultado.itens[1]).toMatchObject({
      codigo: "B",
      desvioReais: -100,
      desvioPct: -5,
      emAlerta: false,
    });
    expect(resultado.totalPrevisto).toBe(3500);
    expect(resultado.totalOcorrido).toBe(3450);
    expect(resultado.desvioReais).toBe(-50);
    expect(resultado.desvioPct).toBe(-1.43);
    expect(resultado.quantidadeItensEmAlerta).toBe(2);
    expect(resultado.itensEmAlerta.map((i) => i.codigo)).toEqual(["A", "C"]);
  });

  it("sem tolerância combinada, toda diferença entra em alerta", () => {
    const resultado = compararPrevistoOcorrido({ itens: itemBase });
    expect(resultado.itens.map((i) => i.emAlerta)).toEqual([true, true, true]);
  });

  it("respeita limiar de alerta customizado", () => {
    const resultado = compararPrevistoOcorrido({
      itens: itemBase,
      limiarAlertaPct: 12,
    });
    expect(resultado.itens.map((i) => i.emAlerta)).toEqual([true, false, true]);
    expect(resultado.itensEmAlerta.map((i) => i.codigo)).toEqual(["A", "C"]);
  });

  it("trata previsto zero sem divisão por zero", () => {
    const resultado = compararPrevistoOcorrido({
      itens: [
        { codigo: "Z1", nome: "Novo gasto", previstoReais: 0, ocorridoReais: 100 },
        { codigo: "Z2", nome: "Sem movimento", previstoReais: 0, ocorridoReais: 0 },
      ],
    });
    expect(resultado.itens[0]?.desvioPct).toBe(100);
    expect(resultado.itens[0]?.emAlerta).toBe(true);
    expect(resultado.itens[1]?.desvioPct).toBe(0);
    expect(resultado.itens[1]?.emAlerta).toBe(false);
    expect(resultado.desvioPct).toBe(100);
  });

  it("rejeita lista vazia e limiar negativo", () => {
    expect(() => compararPrevistoOcorrido({ itens: [] })).toThrow();
    expect(() =>
      compararPrevistoOcorrido({ itens: itemBase, limiarAlertaPct: -1 }),
    ).toThrow();
  });

  it("expõe tool Mastra", () => {
    expect(compararPrevistoOcorridoTool.id).toBe("compararPrevistoOcorrido");
  });
});

describe("calcularMargemProposta", () => {
  it("aprova automaticamente proposta acima da margem mínima", () => {
    const resultado = calcularMargemProposta({
      precoVendaTonelada: 1000,
      custoFormulacaoTonelada: 500,
      freteTonelada: 100,
      impostosPct: 10,
      comissaoPct: 5,
      margemMinimaPct: 20,
    });
    expect(resultado).toEqual({
      receitaLiquidaTonelada: 850,
      custoTotalTonelada: 600,
      margemReaisTonelada: 250,
      margemPct: 25,
      aprovadaAutomaticamente: true,
      dispararTelaVermelha: false,
      deficitMargemPct: 0,
      precoMinimoTonelada: 923.08,
    });
    // O preço mínimo devolvido atinge a margem mínima com os mesmos custos.
    const noMinimo = calcularMargemProposta({
      precoVendaTonelada: 923.08,
      custoFormulacaoTonelada: 500,
      freteTonelada: 100,
      impostosPct: 10,
      comissaoPct: 5,
      margemMinimaPct: 20,
    });
    expect(noMinimo.aprovadaAutomaticamente).toBe(true);
    const umCentavoAbaixo = calcularMargemProposta({
      precoVendaTonelada: 923.07,
      custoFormulacaoTonelada: 500,
      freteTonelada: 100,
      impostosPct: 10,
      comissaoPct: 5,
      margemMinimaPct: 20,
    });
    expect(umCentavoAbaixo.aprovadaAutomaticamente).toBe(false);
  });

  it("preço mínimo: sem margem mínima é o ponto de equilíbrio; impossível quando encargos + margem ≥ 100%", () => {
    const base = { precoVendaTonelada: 1000, custoFormulacaoTonelada: 680, freteTonelada: 0, impostosPct: 10, comissaoPct: 5 };
    expect(calcularMargemProposta({ ...base, margemMinimaPct: 0 }).precoMinimoTonelada).toBe(800);
    expect(calcularMargemProposta({ ...base, margemMinimaPct: -5 }).precoMinimoTonelada).toBe(800);
    expect(calcularMargemProposta({ ...base, margemMinimaPct: 85 }).precoMinimoTonelada).toBeNull();
  });

  it("dispara Tela Vermelha quando margem fica abaixo da mínima", () => {
    const resultado = calcularMargemProposta({
      precoVendaTonelada: 1000,
      custoFormulacaoTonelada: 600,
      freteTonelada: 100,
      impostosPct: 10,
      comissaoPct: 5,
      margemMinimaPct: 30,
    });
    expect(resultado.receitaLiquidaTonelada).toBe(850);
    expect(resultado.custoTotalTonelada).toBe(700);
    expect(resultado.margemReaisTonelada).toBe(150);
    expect(resultado.margemPct).toBe(15);
    expect(resultado.aprovadaAutomaticamente).toBe(false);
    expect(resultado.dispararTelaVermelha).toBe(true);
    expect(resultado.deficitMargemPct).toBe(15);
  });

  it("dispara Tela Vermelha com margem negativa", () => {
    const resultado = calcularMargemProposta({
      precoVendaTonelada: 1000,
      custoFormulacaoTonelada: 800,
      freteTonelada: 100,
      impostosPct: 10,
      comissaoPct: 10,
      margemMinimaPct: 0,
    });
    expect(resultado.margemReaisTonelada).toBe(-100);
    expect(resultado.margemPct).toBe(-10);
    expect(resultado.aprovadaAutomaticamente).toBe(false);
    expect(resultado.dispararTelaVermelha).toBe(true);
    expect(resultado.deficitMargemPct).toBe(10);
  });

  it("aprova exatamente na margem mínima", () => {
    const resultado = calcularMargemProposta({
      precoVendaTonelada: 1000,
      custoFormulacaoTonelada: 500,
      freteTonelada: 100,
      impostosPct: 10,
      comissaoPct: 5,
      margemMinimaPct: 25,
    });
    expect(resultado.aprovadaAutomaticamente).toBe(true);
    expect(resultado.dispararTelaVermelha).toBe(false);
  });

  it("rejeita preço zero, percentuais fora de 0-100", () => {
    expect(() =>
      calcularMargemProposta({
        precoVendaTonelada: 0,
        custoFormulacaoTonelada: 0,
        freteTonelada: 0,
        impostosPct: 0,
        comissaoPct: 0,
        margemMinimaPct: 10,
      }),
    ).toThrow();
    expect(() =>
      calcularMargemProposta({
        precoVendaTonelada: 1000,
        custoFormulacaoTonelada: 500,
        freteTonelada: 100,
        impostosPct: 101,
        comissaoPct: 0,
        margemMinimaPct: 10,
      }),
    ).toThrow();
    expect(() =>
      calcularMargemProposta({
        precoVendaTonelada: 1000,
        custoFormulacaoTonelada: -1,
        freteTonelada: 0,
        impostosPct: 0,
        comissaoPct: 0,
        margemMinimaPct: 10,
      }),
    ).toThrow();
  });

  it("expõe tool Mastra", () => {
    expect(calcularMargemPropostaTool.id).toBe("calcularMargemProposta");
  });
});

describe("calcularImpactoCambialCompra", () => {
  it("recomenda aguardar quando preço e dólar sobem", () => {
    const resultado = calcularImpactoCambialCompra({
      precoUltimaCompraUsd: 400,
      precoMedioHistoricoUsd: 420,
      precoCotacaoAtualUsd: 450,
      cambioAnteriorBrl: 5,
      cambioAtualBrl: 5.2,
      volumeToneladas: 100,
    });
    expect(resultado.precoAtualBrl).toBe(2340);
    expect(resultado.variacaoVsUltimaPct).toBe(12.5);
    expect(resultado.variacaoVsMedioPct).toBe(7.14);
    expect(resultado.impactoFinanceiroTotalBrl).toBe(34000);
    expect(resultado.recomendacaoTiming).toBe("aguardar");
  });

  it("recomenda comprar agora quando preço e câmbio estão favoráveis", () => {
    const resultado = calcularImpactoCambialCompra({
      precoUltimaCompraUsd: 400,
      precoMedioHistoricoUsd: 420,
      precoCotacaoAtualUsd: 380,
      cambioAnteriorBrl: 5.2,
      cambioAtualBrl: 5,
      volumeToneladas: 100,
    });
    expect(resultado.precoAtualBrl).toBe(1900);
    expect(resultado.variacaoVsUltimaPct).toBe(-5);
    expect(resultado.variacaoVsMedioPct).toBe(-9.52);
    expect(resultado.impactoFinanceiroTotalBrl).toBe(-18000);
    expect(resultado.recomendacaoTiming).toBe("comprar_agora");
  });

  it("recomenda monitorar em cenário misto", () => {
    const resultado = calcularImpactoCambialCompra({
      precoUltimaCompraUsd: 400,
      precoMedioHistoricoUsd: 420,
      precoCotacaoAtualUsd: 380,
      cambioAnteriorBrl: 5,
      cambioAtualBrl: 5.2,
      volumeToneladas: 100,
    });
    expect(resultado.precoAtualBrl).toBe(1976);
    expect(resultado.impactoFinanceiroTotalBrl).toBe(-2400);
    expect(resultado.recomendacaoTiming).toBe("monitorar");
  });

  it("rejeita preços, câmbio ou volume não positivos", () => {
    const base = {
      precoUltimaCompraUsd: 400,
      precoMedioHistoricoUsd: 420,
      precoCotacaoAtualUsd: 380,
      cambioAnteriorBrl: 5,
      cambioAtualBrl: 5.2,
      volumeToneladas: 100,
    };
    expect(() =>
      calcularImpactoCambialCompra({ ...base, cambioAtualBrl: 0 }),
    ).toThrow();
    expect(() =>
      calcularImpactoCambialCompra({ ...base, volumeToneladas: -1 }),
    ).toThrow();
    expect(() =>
      calcularImpactoCambialCompra({ ...base, precoMedioHistoricoUsd: 0 }),
    ).toThrow();
  });

  it("expõe tool Mastra", () => {
    expect(calcularImpactoCambialCompraTool.id).toBe(
      "calcularImpactoCambialCompra",
    );
  });
});

describe("simularCenarioPecuario", () => {
  const inputBase = {
    cabecas: 100,
    pesoInicialKg: 300,
    diasConfinamento: 100,
    gmdBaseKgDia: 1.2,
    custoDiariaReais: 12,
    precoArrobaVendaReais: 320,
    rendimentoCarcacaPct: 50,
    valorCompraBoiMagroReais: 2100,
    variacoesGmd: [-0.2, 0, 0.2],
    variacoesArroba: [-20, 0, 20],
  };

  it("calcula o cenário base com lucro, ROI e ponto de equilíbrio", () => {
    const resultado = simularCenarioPecuario(inputBase);
    expect(resultado.cenarioBase).toEqual({
      pesoFinalKg: 420,
      arrobasPorCabeca: 14,
      receitaPorCabecaReais: 4480,
      custoConfinamentoPorCabecaReais: 1200,
      custoTotalPorCabecaReais: 3300,
      lucroPorCabecaReais: 1180,
      investimentoTotalReais: 330000,
      lucroTotalReais: 118000,
      roiPct: 35.76,
      pontoEquilibrioArrobaReais: 235.71,
    });
  });

  it("gera matriz de sensibilidade completa (GMD x arroba)", () => {
    const resultado = simularCenarioPecuario(inputBase);
    expect(resultado.matrizSensibilidade).toHaveLength(9);

    const pior = resultado.matrizSensibilidade[0];
    expect(pior).toMatchObject({
      variacaoGmd: -0.2,
      variacaoArroba: -20,
      gmdKgDia: 1,
      precoArrobaReais: 300,
      pesoFinalKg: 400,
      lucroPorCabecaReais: 700,
      lucroTotalReais: 70000,
      roiPct: 21.21,
      pontoEquilibrioArrobaReais: 247.5,
    });

    const baseNaMatriz = resultado.matrizSensibilidade.find(
      (c) => c.variacaoGmd === 0 && c.variacaoArroba === 0,
    );
    expect(baseNaMatriz?.lucroPorCabecaReais).toBe(
      resultado.cenarioBase.lucroPorCabecaReais,
    );
    expect(baseNaMatriz?.roiPct).toBe(resultado.cenarioBase.roiPct);
    expect(baseNaMatriz?.pontoEquilibrioArrobaReais).toBe(
      resultado.cenarioBase.pontoEquilibrioArrobaReais,
    );

    const melhor = resultado.matrizSensibilidade[8];
    expect(melhor).toMatchObject({
      variacaoGmd: 0.2,
      variacaoArroba: 20,
      gmdKgDia: 1.4,
      precoArrobaReais: 340,
      pesoFinalKg: 440,
    });
    expect(melhor!.lucroPorCabecaReais).toBeGreaterThan(
      resultado.cenarioBase.lucroPorCabecaReais,
    );
  });

  it("exige o rendimento de carcaça e usa as matrizes padrão quando omitidas", () => {
    const base = {
      cabecas: 10,
      pesoInicialKg: 300,
      diasConfinamento: 100,
      gmdBaseKgDia: 1.2,
      custoDiariaReais: 12,
      precoArrobaVendaReais: 320,
      valorCompraBoiMagroReais: 2100,
    };
    expect(() => simularCenarioPecuario(base as never)).toThrow();
    const resultado = simularCenarioPecuario({ ...base, rendimentoCarcacaPct: 53 });
    expect(resultado.cenarioBase.pesoFinalKg).toBe(420);
    expect(resultado.cenarioBase.arrobasPorCabeca).toBe(14.84);
    expect(resultado.matrizSensibilidade).toHaveLength(9);
  });

  it("rejeita cabeças, dias ou GMD inválidos", () => {
    expect(() =>
      simularCenarioPecuario({ ...inputBase, cabecas: 0 }),
    ).toThrow();
    expect(() =>
      simularCenarioPecuario({ ...inputBase, cabecas: 10.5 }),
    ).toThrow();
    expect(() =>
      simularCenarioPecuario({ ...inputBase, diasConfinamento: 0 }),
    ).toThrow();
    expect(() =>
      simularCenarioPecuario({ ...inputBase, gmdBaseKgDia: -0.5 }),
    ).toThrow();
  });

  it("expõe tool Mastra", () => {
    expect(simularCenarioPecuarioTool.id).toBe("simularCenarioPecuario");
  });
});

describe("registro de ferramentas determinísticas", () => {
  it("exporta exatamente as 18 ferramentas", () => {
    expect(DETERMINISTIC_TOOL_IDS).toHaveLength(18);
    expect(Object.keys(ALL_DETERMINISTIC_TOOLS)).toHaveLength(18);
    for (const [key, tool] of Object.entries(ALL_DETERMINISTIC_TOOLS)) {
      expect(tool.id).toBe(key);
      expect(tool.description.length).toBeGreaterThan(10);
      expect(tool.inputSchema).toBeDefined();
      expect(tool.outputSchema).toBeDefined();
      expect(typeof tool.execute).toBe("function");
    }
  });

  it("seleciona ferramentas por id e aceita alias kebab-case", () => {
    const selecionadas = getDeterministicToolsByIds([
      "calcularGMD",
      "calcular-margem-proposta",
    ]);
    expect(Object.keys(selecionadas)).toEqual([
      "calcularGMD",
      "calcularMargemProposta",
    ]);
    expect(selecionadas.calcularGMD?.id).toBe("calcularGMD");
    expect(selecionadas.calcularMargemProposta?.id).toBe(
      "calcularMargemProposta",
    );
  });

  it("lança erro explícito para id desconhecido", () => {
    expect(() => getDeterministicToolsByIds(["naoExiste"])).toThrow(
      /desconhecida/i,
    );
  });

  it("todas as tools estão registradas e expõem schemas Zod válidos", () => {
    expect(ALL_DETERMINISTIC_TOOLS.calcularGMD).toBe(calcularGMDTool);
    expect(ALL_DETERMINISTIC_TOOLS.calcularCustoArroba).toBe(
      calcularCustoArrobaTool,
    );
    expect(ALL_DETERMINISTIC_TOOLS.avaliarCurvaConsumo).toBe(
      avaliarCurvaConsumoTool,
    );
    expect(ALL_DETERMINISTIC_TOOLS.validarDesvioBalanca).toBe(
      validarDesvioBalancaTool,
    );
    expect(ALL_DETERMINISTIC_TOOLS.classificarFarolPasto).toBe(
      classificarFarolPastoTool,
    );
    expect(ALL_DETERMINISTIC_TOOLS.calcularEstoqueSeguranca).toBe(
      calcularEstoqueSegurancaTool,
    );
    expect(ALL_DETERMINISTIC_TOOLS.ratearPlanoMatricial).toBe(
      ratearPlanoMatricialTool,
    );
    expect(ALL_DETERMINISTIC_TOOLS.compararPrevistoOcorrido).toBe(
      compararPrevistoOcorridoTool,
    );
    expect(ALL_DETERMINISTIC_TOOLS.calcularMargemProposta).toBe(
      calcularMargemPropostaTool,
    );
    expect(ALL_DETERMINISTIC_TOOLS.calcularImpactoCambialCompra).toBe(
      calcularImpactoCambialCompraTool,
    );
    expect(ALL_DETERMINISTIC_TOOLS.simularCenarioPecuario).toBe(
      simularCenarioPecuarioTool,
    );
  });
});
