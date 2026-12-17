import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { FiniteNumberSchema, round } from "../utils.js";

export const RecomendacaoTimingCambialSchema = z.enum([
  "comprar_agora",
  "aguardar",
  "monitorar",
]);
export type RecomendacaoTimingCambial = z.infer<
  typeof RecomendacaoTimingCambialSchema
>;

export const CalcularImpactoCambialCompraInputSchema = z.object({
  precoUltimaCompraUsd: FiniteNumberSchema.positive(),
  precoMedioHistoricoUsd: FiniteNumberSchema.positive(),
  precoCotacaoAtualUsd: FiniteNumberSchema.positive(),
  cambioAnteriorBrl: FiniteNumberSchema.positive(),
  cambioAtualBrl: FiniteNumberSchema.positive(),
  volumeToneladas: FiniteNumberSchema.positive(),
});
export type CalcularImpactoCambialCompraInput = z.input<
  typeof CalcularImpactoCambialCompraInputSchema
>;

export const CalcularImpactoCambialCompraOutputSchema = z.object({
  precoAtualBrl: z.number(),
  variacaoVsUltimaPct: z.number(),
  variacaoVsMedioPct: z.number(),
  impactoFinanceiroTotalBrl: z.number(),
  recomendacaoTiming: RecomendacaoTimingCambialSchema,
});
export type CalcularImpactoCambialCompraOutput = z.infer<
  typeof CalcularImpactoCambialCompraOutputSchema
>;

/**
 * Calcula o impacto cambial e de preço de uma compra em dólar convertida para
 * reais, comparando a cotação atual com a última compra e com o preço médio
 * histórico, e recomendando o timing de compra.
 *
 * - precoAtualBrl = preço cotado atual (USD) × câmbio atual;
 * - variacoes percentuais comparam o preço em USD atual com última compra/média;
 * - impactoFinanceiroTotalBrl = (preço atual em BRL − preço da última compra em
 *   BRL pelo câmbio anterior) × volume em toneladas.
 *
 * Função pura e agnóstica à origem dos dados.
 */
export function calcularImpactoCambialCompra(
  input: CalcularImpactoCambialCompraInput,
): CalcularImpactoCambialCompraOutput {
  const parsed = CalcularImpactoCambialCompraInputSchema.parse(input);
  const precoAtualBrl = parsed.precoCotacaoAtualUsd * parsed.cambioAtualBrl;
  const variacaoVsUltimaPct =
    ((parsed.precoCotacaoAtualUsd - parsed.precoUltimaCompraUsd) /
      parsed.precoUltimaCompraUsd) *
    100;
  const variacaoVsMedioPct =
    ((parsed.precoCotacaoAtualUsd - parsed.precoMedioHistoricoUsd) /
      parsed.precoMedioHistoricoUsd) *
    100;
  const precoUltimaCompraBrl = parsed.precoUltimaCompraUsd * parsed.cambioAnteriorBrl;
  const impactoFinanceiroTotalBrl =
    (precoAtualBrl - precoUltimaCompraBrl) * parsed.volumeToneladas;

  let recomendacaoTiming: RecomendacaoTimingCambial;
  const dolarMaisBaratoOuIgual = parsed.cambioAtualBrl <= parsed.cambioAnteriorBrl;
  const precoUsdMaisBaratoOuIgual =
    parsed.precoCotacaoAtualUsd <= parsed.precoUltimaCompraUsd;

  if (
    dolarMaisBaratoOuIgual &&
    precoUsdMaisBaratoOuIgual &&
    parsed.precoCotacaoAtualUsd <= parsed.precoMedioHistoricoUsd
  ) {
    recomendacaoTiming = "comprar_agora";
  } else if (
    parsed.precoCotacaoAtualUsd > parsed.precoMedioHistoricoUsd &&
    parsed.cambioAtualBrl > parsed.cambioAnteriorBrl
  ) {
    recomendacaoTiming = "aguardar";
  } else {
    recomendacaoTiming = "monitorar";
  }

  return {
    precoAtualBrl: round(precoAtualBrl, 2),
    variacaoVsUltimaPct: round(variacaoVsUltimaPct, 2),
    variacaoVsMedioPct: round(variacaoVsMedioPct, 2),
    impactoFinanceiroTotalBrl: round(impactoFinanceiroTotalBrl, 2),
    recomendacaoTiming,
  };
}

export const calcularImpactoCambialCompraTool = createTool({
  id: "calcularImpactoCambialCompra",
  description:
    "Calcula preço atual em reais, variações contra última compra e média histórica, impacto financeiro total em BRL por tonelada e recomendação de timing de compra frente ao câmbio. Função pura, agnóstica à origem dos dados.",
  inputSchema: CalcularImpactoCambialCompraInputSchema,
  outputSchema: CalcularImpactoCambialCompraOutputSchema,
  execute: async (inputData) => calcularImpactoCambialCompra(inputData),
});
