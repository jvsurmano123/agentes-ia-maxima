import { describe, expect, it } from "vitest";
import {
  ALL_DETERMINISTIC_TOOLS,
  avaliarDesvioMeta,
  calcularCustoDieta,
  calcularDreGerencial,
  calcularGanhoCarcaca,
  calcularIndicadoresRebanho,
  calcularResultadoPorCabeca,
  projetarCurvaPeso,
} from "../index.js";

/** Curva de ganho da recria a pasto (machos) da planilha-modelo Agrochapada (kg/mês, jan→dez). */
const CURVA_RECRIA_MACHO = [25.5, 24, 21, 19.5, 15, 9, 4.5, 3, 1.5, 1.5, 19.5, 24];

describe("calcularResultadoPorCabeca (planilha Agrochapada)", () => {
  const base = {
    precoCompraCab: 3539.55,
    arrobasCompraCab: 7.15,
    fases: [
      { nome: "Recria a pasto", custoCabMes: 82.1757, meses: 13.57 },
      { nome: "Confinamento", custoTotalCab: 2226.485 - 82.1757 * 13.57 },
    ],
    mortalidadePct: 1,
    arrobasVendaCab: 20.75,
    precoArrobaVenda: 370,
    precoArrobaBoiGordoAtual: 360.47,
  };

  it("reproduz ágio, custo final, venda e saldo da análise de mercado", () => {
    const r = calcularResultadoPorCabeca(base);
    expect(r.precoArrobaCompra).toBeCloseTo(495.04, 1);
    expect(r.agioPct).toBeCloseTo(37.33, 1);
    expect(r.custeioTotalCab).toBeCloseTo(2226.49, 1);
    expect(r.custoFinalCab).toBeCloseTo(5824.28, 1);
    expect(r.receitaVendaCab).toBe(7677.5);
    expect(r.saldoCab).toBeCloseTo(1853.22, 1);
    expect(r.saldoPct).toBeCloseTo(31.82, 1);
    expect(r.precoEquilibrioArroba).toBeCloseTo(5824.28 / 20.75, 1);
    expect(r.arrobasProduzidasCab).toBeCloseTo(13.6, 2);
    expect(r.fases).toHaveLength(2);
  });

  it("exige custo por fase", () => {
    expect(() => calcularResultadoPorCabeca({ ...base, fases: [{ nome: "Pasto", custoCabMes: 80 }] })).toThrow();
  });
});

describe("calcularIndicadoresRebanho", () => {
  it("calcula desfrute e mortalidade sobre o rebanho médio", () => {
    expect(calcularIndicadoresRebanho({ rebanhoInicial: 7500, rebanhoMedio: 7500, vendas: 6598 }).desfrutePct).toBeCloseTo(
      87.97,
      2,
    );
    expect(calcularIndicadoresRebanho({ rebanhoInicial: 8000, rebanhoMedio: 8000, mortes: 89 }).mortalidadePct).toBeCloseTo(
      1.1125,
      2,
    );
  });

  it("confere o inventário contado contra o esperado", () => {
    const r = calcularIndicadoresRebanho({
      rebanhoInicial: 1000,
      compras: 200,
      nascimentos: 0,
      vendas: 150,
      mortes: 5,
      rebanhoFinalContado: 1040,
      meses: 6,
    });
    expect(r.rebanhoFinalEsperado).toBe(1045);
    expect(r.diferencaInventario).toBe(-5);
    expect(r.inventarioConfere).toBe(false);
    expect(r.mortalidadeAnualizadaPct).toBeCloseTo(r.mortalidadePct * 2, 2);
  });
});

describe("calcularGanhoCarcaca (GDC)", () => {
  it("calcula ganho de carcaça e @ produzidas", () => {
    const r = calcularGanhoCarcaca({
      pesoVivoInicialKg: 360,
      pesoVivoFinalKg: 520,
      dias: 103,
      rendimentoCarcacaInicialPct: 50,
      rendimentoCarcacaFinalPct: 54,
      cabecas: 100,
    });
    expect(r.carcacaInicialKg).toBe(180);
    expect(r.carcacaFinalKg).toBe(280.8);
    expect(r.ganhoCarcacaKg).toBe(100.8);
    expect(r.gdcKgDia).toBeCloseTo(0.979, 3);
    expect(r.arrobasProduzidasPorCabeca).toBeCloseTo(6.72, 3);
    expect(r.arrobasProduzidasTotal).toBeCloseTo(672, 2);
    expect(r.rendimentoDoGanhoPct).toBeCloseTo(63, 1);
  });

  it("usa o peso de carcaça do romaneio quando informado", () => {
    const r = calcularGanhoCarcaca({
      pesoVivoInicialKg: 360,
      pesoVivoFinalKg: 520,
      dias: 103,
      rendimentoCarcacaInicialPct: 50,
      pesoCarcacaFinalKg: 286,
    });
    expect(r.rendimentoCarcacaFinalPct).toBe(55);
    expect(() =>
      calcularGanhoCarcaca({ pesoVivoInicialKg: 360, pesoVivoFinalKg: 520, dias: 103, rendimentoCarcacaInicialPct: 50 }),
    ).toThrow();
  });
});

describe("calcularDreGerencial", () => {
  it("monta a DRE no padrão Máxima até o lucro por hectare", () => {
    const r = calcularDreGerencial({
      receitaBruta: 1_000_000,
      impostosSobreReceita: [{ grupo: "Funrural", valor: 15_000 }],
      cpv: [
        { grupo: "Nutrição", valor: 200_000 },
        { grupo: "Compra de animais", valor: 500_000 },
        { grupo: "Mão de obra", valor: 50_000 },
      ],
      despesasAdministrativas: [{ grupo: "Administrativo", valor: 30_000 }],
      depreciacaoAmortizacao: 20_000,
      receitasFinanceiras: 5_000,
      despesasFinanceiras: 10_000,
      areaHa: 500,
      arrobasProduzidas: 5000,
    });
    expect(r.receitaLiquida).toBe(985_000);
    expect(r.cpvTotal).toBe(750_000);
    expect(r.cpvPorGrupo[0]?.grupo).toBe("Compra de animais");
    expect(r.lucroBruto).toBe(235_000);
    expect(r.ebitda).toBe(205_000);
    expect(r.margemEbitdaPct).toBeCloseTo(20.81, 2);
    expect(r.ebit).toBe(185_000);
    expect(r.lair).toBe(180_000);
    expect(r.lucroLiquido).toBe(180_000);
    expect(r.lucroPorHectare).toBe(360);
    expect(r.cpvPorArroba).toBe(150);
  });
});

describe("projetarCurvaPeso", () => {
  it("aplica a curva sazonal da fazenda mês a mês e depois o confinamento", () => {
    const r = projetarCurvaPeso({
      pesoInicialKg: 200,
      mesInicial: 1,
      anoInicial: 2027,
      fases: [
        { nome: "Recria a pasto", meses: 12, curvaMensalKg: CURVA_RECRIA_MACHO },
        { nome: "Confinamento", meses: 3, ganhoMensalKg: 46.5 },
      ],
      rendimentoCarcacaFinalPct: 54,
    });
    expect(r.linhas).toHaveLength(15);
    expect(r.linhas[11]).toMatchObject({ competencia: "2027-12", pesoFinalKg: 368 });
    expect(r.linhas[12]?.competencia).toBe("2028-01");
    expect(r.pesoFinalKg).toBe(507.5);
    expect(r.arrobasFinais).toBeCloseTo(18.27, 2);
  });

  it("começa a curva sazonal no mês certo (seca em julho)", () => {
    const r = projetarCurvaPeso({
      pesoInicialKg: 300,
      mesInicial: 7,
      anoInicial: 2027,
      fases: [{ nome: "Seca", meses: 2, curvaMensalKg: CURVA_RECRIA_MACHO }],
    });
    expect(r.linhas.map((l) => l.ganhoKg)).toEqual([4.5, 3]);
  });
});

describe("calcularCustoDieta", () => {
  it("calcula R$/kg MS, R$/cab/dia, custo do kg de ganho e da @ produzida", () => {
    const r = calcularCustoDieta({
      ingredientes: [
        { nome: "Silagem de milho", precoTonMO: 250, msPct: 35, kgMOCabDia: 20 },
        { nome: "Concentrado", precoTonMO: 1800, msPct: 88, kgMOCabDia: 5 },
      ],
      custoOperacionalCabDia: 2,
      gmdKgDia: 1.55,
      rendimentoGanhoCarcacaPct: 62,
      pesoVivoMedioKg: 440,
    });
    expect(r.consumoMSKgCabDia).toBeCloseTo(11.4, 3);
    expect(r.msDietaPct).toBeCloseTo(45.6, 2);
    expect(r.custoDietaCabDia).toBe(14);
    expect(r.custoKgMS).toBeCloseTo(1.2281, 4);
    expect(r.custoTotalCabDia).toBe(16);
    expect(r.custoKgGanho).toBeCloseTo(10.32, 2);
    expect(r.custoArrobaProduzida).toBeCloseTo(249.74, 1);
    expect(r.cmsPctPv).toBeCloseTo(2.591, 3);
    expect(r.participacao[0]?.nome).toBe("Concentrado");
  });
});

describe("avaliarDesvioMeta (Check do PDCA)", () => {
  it("respeita sentido e tolerância e prioriza o que mais dói", () => {
    const r = avaliarDesvioMeta({
      itens: [
        { indicador: "gmd", realizado: 0.62, meta: 0.75, sentido: "maior_melhor", tolerancia: { tipo: "percentual", valor: 10 } },
        { indicador: "custo_arroba_produzida", realizado: 290, meta: 280, sentido: "menor_melhor", tolerancia: { tipo: "percentual", valor: 5 } },
        { indicador: "cms", realizado: 2.3, meta: 2.4, sentido: "alvo", tolerancia: { tipo: "percentual", valor: 5 } },
        { indicador: "mortalidade", realizado: 1.5, meta: 1, sentido: "menor_melhor" },
        { indicador: "desfrute", realizado: 90, meta: 85, sentido: "maior_melhor" },
      ],
    });
    const por = Object.fromEntries(r.itens.map((i) => [i.indicador, i.situacao]));
    expect(por).toEqual({ gmd: "fora", custo_arroba_produzida: "atencao", cms: "ok", mortalidade: "fora", desfrute: "ok" });
    expect(r.prioridade).toEqual(["mortalidade", "gmd"]);
    expect(r.atencao).toEqual(["custo_arroba_produzida"]);
  });

  it("justiça na cobrança: 10 kg de balança não se cobra, 15 kg sim", () => {
    const tol = { tipo: "absoluta" as const, valor: 10 };
    const r = avaliarDesvioMeta({
      itens: [
        { indicador: "balanca_trato_1", realizado: 10, meta: 0, sentido: "menor_melhor", tolerancia: tol },
        { indicador: "balanca_trato_2", realizado: 15, meta: 0, sentido: "menor_melhor", tolerancia: tol },
      ],
    });
    expect(r.itens.map((i) => i.cobrar)).toEqual([false, true]);
  });
});

describe("registro das ferramentas da metodologia", () => {
  it("registra as 7 ferramentas novas com ids canônicos", () => {
    for (const id of [
      "calcularGanhoCarcaca",
      "calcularIndicadoresRebanho",
      "calcularDreGerencial",
      "calcularResultadoPorCabeca",
      "projetarCurvaPeso",
      "calcularCustoDieta",
      "avaliarDesvioMeta",
    ]) {
      expect(ALL_DETERMINISTIC_TOOLS[id]?.id).toBe(id);
    }
  });
});
