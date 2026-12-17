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
 * - dispararTelaVermelha = margem abaixo da mínima ou margem negativa.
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

  return {
    receitaLiquidaTonelada: round(receitaLiquidaTonelada, 2),
    custoTotalTonelada: round(custoTotalTonelada, 2),
    margemReaisTonelada: round(margemReaisTonelada, 2),
    margemPct: round(margemPct, 2),
    aprovadaAutomaticamente,
    dispararTelaVermelha: !aprovadaAutomaticamente,
    deficitMargemPct: round(deficitMargemPct, 2),
  };
}

export const calcularMargemPropostaTool = createTool({
  id: "calcularMargemProposta",
  description:
    "Calcula margem líquida por tonelada de uma proposta comercial (impostos, comissão, formulação e frete), aprova automaticamente acima da margem mínima e dispara Tela Vermelha caso contrário. Função pura, agnóstica à origem dos dados.",
  inputSchema: CalcularMargemPropostaInputSchema,
  outputSchema: CalcularMargemPropostaOutputSchema,
  execute: async (inputData) => calcularMargemProposta(inputData),
});
