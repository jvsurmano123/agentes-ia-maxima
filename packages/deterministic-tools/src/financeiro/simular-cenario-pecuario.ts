import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { FiniteNumberSchema, round } from "../utils.js";

const KILOGRAMAS_POR_ARROBA = 15;
const VARIACOES_GMD_PADRAO = [-0.1, 0, 0.1];
const VARIACOES_ARROBA_PADRAO = [-10, 0, 10];

export const SimularCenarioPecuarioInputSchema = z.object({
  cabecas: FiniteNumberSchema.int().positive(),
  pesoInicialKg: FiniteNumberSchema.positive(),
  diasConfinamento: FiniteNumberSchema.int().positive(),
  gmdBaseKgDia: FiniteNumberSchema.positive(),
  custoDiariaReais: FiniteNumberSchema.nonnegative(),
  precoArrobaVendaReais: FiniteNumberSchema.positive(),
  /** Rendimento de carcaça esperado do lote (histórico de romaneio ou Ficha). Obrigatório: não há padrão universal. */
  rendimentoCarcacaPct: FiniteNumberSchema.gt(0).lte(100),
  valorCompraBoiMagroReais: FiniteNumberSchema.nonnegative(),
  /** Variações absolutas em kg/dia sobre o GMD base. */
  variacoesGmd: z
    .array(FiniteNumberSchema)
    .default(VARIACOES_GMD_PADRAO),
  /** Variações absolutas em R$/arroba sobre o preço de venda. */
  variacoesArroba: z
    .array(FiniteNumberSchema)
    .default(VARIACOES_ARROBA_PADRAO),
});
export type SimularCenarioPecuarioInput = z.input<
  typeof SimularCenarioPecuarioInputSchema
>;

export const CenarioPecuarioBaseSchema = z.object({
  pesoFinalKg: z.number(),
  arrobasPorCabeca: z.number(),
  receitaPorCabecaReais: z.number(),
  custoConfinamentoPorCabecaReais: z.number(),
  custoTotalPorCabecaReais: z.number(),
  lucroPorCabecaReais: z.number(),
  investimentoTotalReais: z.number(),
  lucroTotalReais: z.number(),
  roiPct: z.number(),
  pontoEquilibrioArrobaReais: z.number(),
});
export type CenarioPecuarioBase = z.infer<typeof CenarioPecuarioBaseSchema>;

export const CenarioSensibilidadePecuarioSchema = z.object({
  variacaoGmd: z.number(),
  variacaoArroba: z.number(),
  gmdKgDia: z.number(),
  precoArrobaReais: z.number(),
  pesoFinalKg: z.number(),
  arrobasPorCabeca: z.number(),
  lucroPorCabecaReais: z.number(),
  lucroTotalReais: z.number(),
  roiPct: z.number(),
  pontoEquilibrioArrobaReais: z.number(),
});
export type CenarioSensibilidadePecuario = z.infer<
  typeof CenarioSensibilidadePecuarioSchema
>;

export const SimularCenarioPecuarioOutputSchema = z.object({
  cenarioBase: CenarioPecuarioBaseSchema,
  matrizSensibilidade: z.array(CenarioSensibilidadePecuarioSchema),
});
export type SimularCenarioPecuarioOutput = z.infer<
  typeof SimularCenarioPecuarioOutputSchema
>;

interface ParametrosCenario {
  pesoInicialKg: number;
  diasConfinamento: number;
  gmdKgDia: number;
  custoDiariaReais: number;
  precoArrobaReais: number;
  rendimentoCarcacaPct: number;
  valorCompraBoiMagroReais: number;
  cabecas: number;
}

function calcularCenario(params: ParametrosCenario) {
  const pesoFinalKg =
    params.pesoInicialKg + params.gmdKgDia * params.diasConfinamento;
  const arrobasPorCabeca =
    ((pesoFinalKg * params.rendimentoCarcacaPct) / 100) / KILOGRAMAS_POR_ARROBA;
  const receitaPorCabecaReais = arrobasPorCabeca * params.precoArrobaReais;
  const custoConfinamentoPorCabecaReais =
    params.custoDiariaReais * params.diasConfinamento;
  const custoTotalPorCabecaReais =
    params.valorCompraBoiMagroReais + custoConfinamentoPorCabecaReais;
  const lucroPorCabecaReais = receitaPorCabecaReais - custoTotalPorCabecaReais;
  const investimentoTotalReais = custoTotalPorCabecaReais * params.cabecas;
  const lucroTotalReais = lucroPorCabecaReais * params.cabecas;
  const roiPct =
    investimentoTotalReais === 0
      ? 0
      : (lucroTotalReais / investimentoTotalReais) * 100;
  const pontoEquilibrioArrobaReais =
    arrobasPorCabeca === 0
      ? 0
      : custoTotalPorCabecaReais / arrobasPorCabeca;

  return {
    pesoFinalKg,
    arrobasPorCabeca,
    receitaPorCabecaReais,
    custoConfinamentoPorCabecaReais,
    custoTotalPorCabecaReais,
    lucroPorCabecaReais,
    investimentoTotalReais,
    lucroTotalReais,
    roiPct,
    pontoEquilibrioArrobaReais,
  };
}

/**
 * Simula o resultado econômico de um confinamento (cenário base) e uma matriz
 * de sensibilidade variando GMD (kg/dia, em deltas absolutos) e preço da
 * arroba (R$/arroba, em deltas absolutos).
 *
 * Função pura e agnóstica à origem dos dados.
 */
export function simularCenarioPecuario(
  input: SimularCenarioPecuarioInput,
): SimularCenarioPecuarioOutput {
  const parsed = SimularCenarioPecuarioInputSchema.parse(input);

  const baseBruto = calcularCenario({
    pesoInicialKg: parsed.pesoInicialKg,
    diasConfinamento: parsed.diasConfinamento,
    gmdKgDia: parsed.gmdBaseKgDia,
    custoDiariaReais: parsed.custoDiariaReais,
    precoArrobaReais: parsed.precoArrobaVendaReais,
    rendimentoCarcacaPct: parsed.rendimentoCarcacaPct,
    valorCompraBoiMagroReais: parsed.valorCompraBoiMagroReais,
    cabecas: parsed.cabecas,
  });

  const cenarioBase: CenarioPecuarioBase = {
    pesoFinalKg: round(baseBruto.pesoFinalKg, 2),
    arrobasPorCabeca: round(baseBruto.arrobasPorCabeca, 4),
    receitaPorCabecaReais: round(baseBruto.receitaPorCabecaReais, 2),
    custoConfinamentoPorCabecaReais: round(
      baseBruto.custoConfinamentoPorCabecaReais,
      2,
    ),
    custoTotalPorCabecaReais: round(baseBruto.custoTotalPorCabecaReais, 2),
    lucroPorCabecaReais: round(baseBruto.lucroPorCabecaReais, 2),
    investimentoTotalReais: round(baseBruto.investimentoTotalReais, 2),
    lucroTotalReais: round(baseBruto.lucroTotalReais, 2),
    roiPct: round(baseBruto.roiPct, 2),
    pontoEquilibrioArrobaReais: round(baseBruto.pontoEquilibrioArrobaReais, 2),
  };

  const matrizSensibilidade: CenarioSensibilidadePecuario[] = [];
  for (const variacaoGmd of parsed.variacoesGmd) {
    for (const variacaoArroba of parsed.variacoesArroba) {
      const gmdKgDia = parsed.gmdBaseKgDia + variacaoGmd;
      const precoArrobaReais = parsed.precoArrobaVendaReais + variacaoArroba;
      const cenario = calcularCenario({
        pesoInicialKg: parsed.pesoInicialKg,
        diasConfinamento: parsed.diasConfinamento,
        gmdKgDia,
        custoDiariaReais: parsed.custoDiariaReais,
        precoArrobaReais,
        rendimentoCarcacaPct: parsed.rendimentoCarcacaPct,
        valorCompraBoiMagroReais: parsed.valorCompraBoiMagroReais,
        cabecas: parsed.cabecas,
      });
      matrizSensibilidade.push({
        variacaoGmd,
        variacaoArroba,
        gmdKgDia: round(gmdKgDia, 3),
        precoArrobaReais: round(precoArrobaReais, 2),
        pesoFinalKg: round(cenario.pesoFinalKg, 2),
        arrobasPorCabeca: round(cenario.arrobasPorCabeca, 4),
        lucroPorCabecaReais: round(cenario.lucroPorCabecaReais, 2),
        lucroTotalReais: round(cenario.lucroTotalReais, 2),
        roiPct: round(cenario.roiPct, 2),
        pontoEquilibrioArrobaReais: round(cenario.pontoEquilibrioArrobaReais, 2),
      });
    }
  }

  return { cenarioBase, matrizSensibilidade };
}

export const simularCenarioPecuarioTool = createTool({
  id: "simularCenarioPecuario",
  description:
    "Simula o cenário econômico base de um confinamento (lucro por cabeça, lucro total, ROI e ponto de equilíbrio da arroba) e uma matriz de sensibilidade para variações de GMD e preço da arroba. Rendimento de carcaça obrigatório (histórico do lote ou Ficha — não há rendimento universal). Função pura, agnóstica à origem dos dados.",
  inputSchema: SimularCenarioPecuarioInputSchema,
  outputSchema: SimularCenarioPecuarioOutputSchema,
  execute: async (inputData) => simularCenarioPecuario(inputData),
});
