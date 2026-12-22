import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { FiniteNumberSchema, round } from "../utils.js";

export const CalcularMargemPropostaInputSchema = z.object({
  precoVendaTonelada: FiniteNumberSchema.positive(),
  custoFormulacaoTonelada: FiniteNumberSchema.nonnegative(),
  freteTonelada: FiniteNumberSchema.nonnegative(),
  impostosPct: FiniteNumberSchema.min(0).max(100),
  comissaoPct: FiniteNumberSchema.min(0).max(100),
  margemMinimaPct: FiniteNumberSchema,
});
export type CalcularMargemPropostaInput = z.input<
  typeof CalcularMargemPropostaInputSchema
>;

export const CalcularMargemPropostaOutputSchema = z.object({
  receitaLiquidaTonelada: z.number(),
  custoTotalTonelada: z.number(),
  margemReaisTonelada: z.number(),
  margemPct: z.number(),
  aprovadaAutomaticamente: z.boolean(),
  dispararTelaVermelha: z.boolean(),
  deficitMargemPct: z.number(),
  /**
   * Menor preço de venda por tonelada que atinge a margem mínima (e não dá prejuízo), com os
   * mesmos custos e encargos. `null` quando impossível (encargos + margem mínima ≥ 100%).
   */
  precoMinimoTonelada: z.number().nullable(),
});
export type CalcularMargemPropostaOutput = z.infer<
  typeof CalcularMargemPropostaOutputSchema
>;

/**
 * Calcula a margem de uma proposta comercial por tonelada.
 * - receitaLiquidaTonelada = preço de venda líquido de impostos e comissão;
 * - custoTotalTonelada = formulação + frete;
 * - margemPct = margem em reais / preço de venda bruto;
 * - deficitMargemPct = pontos percentuais abaixo da margem mínima (0 se aprovada);
 * - dispararTelaVermelha = margem abaixo da mínima ou margem negativa;
 * - precoMinimoTonelada = custo / (1 − encargos − max(margem mínima, 0)), arredondado PARA CIMA
 *   no centavo (nunca fica abaixo da margem por arredondamento); `null` se o denominador ≤ 0.
 *
 * Função pura e agnóstica à origem dos dados.
 */
export function calcularMargemProposta(
  input: CalcularMargemPropostaInput,
): CalcularMargemPropostaOutput {
  const parsed = CalcularMargemPropostaInputSchema.parse(input);
  const encargosPct = parsed.impostosPct + parsed.comissaoPct;
  const receitaLiquidaTonelada =
    parsed.precoVendaTonelada * (1 - encargosPct / 100);
  const custoTotalTonelada =
    parsed.custoFormulacaoTonelada + parsed.freteTonelada;
  const margemReaisTonelada = receitaLiquidaTonelada - custoTotalTonelada;
  const margemPct = (margemReaisTonelada / parsed.precoVendaTonelada) * 100;
  const aprovadaAutomaticamente =
    margemPct >= parsed.margemMinimaPct && margemReaisTonelada >= 0;
  const deficitMargemPct = aprovadaAutomaticamente
    ? 0
    : Math.max(0, parsed.margemMinimaPct - margemPct);
  const denominador = 1 - encargosPct / 100 - Math.max(parsed.margemMinimaPct, 0) / 100;
  const precoMinimoTonelada =
    denominador > 0 ? Math.ceil(round((custoTotalTonelada / denominador) * 100, 6)) / 100 : null;

  return {
    receitaLiquidaTonelada: round(receitaLiquidaTonelada, 2),
    custoTotalTonelada: round(custoTotalTonelada, 2),
    margemReaisTonelada: round(margemReaisTonelada, 2),
    margemPct: round(margemPct, 2),
    aprovadaAutomaticamente,
    dispararTelaVermelha: !aprovadaAutomaticamente,
    deficitMargemPct: round(deficitMargemPct, 2),
    precoMinimoTonelada,
  };
}

export const calcularMargemPropostaTool = createTool({
  id: "calcularMargemProposta",
  description:
    "Calcula margem líquida por tonelada de uma proposta comercial (impostos, comissão, formulação e frete), aprova automaticamente acima da margem mínima e dispara pedido de liberação caso contrário. Devolve também o preço mínimo por tonelada que atinge a margem mínima. Função pura, agnóstica à origem dos dados.",
  inputSchema: CalcularMargemPropostaInputSchema,
  outputSchema: CalcularMargemPropostaOutputSchema,
  execute: async (inputData) => calcularMargemProposta(inputData),
});
