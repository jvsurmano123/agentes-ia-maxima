import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { FiniteNumberSchema, round } from "../utils.js";

export const FarolPastoSchema = z.enum(["azul", "verde", "amarelo", "vermelho"]);
export type FarolPasto = z.infer<typeof FarolPastoSchema>;

export const ClassificarFarolPastoInputSchema = z.object({
  alturaAtualCm: FiniteNumberSchema.nonnegative(),
  alturaEntradaCm: FiniteNumberSchema.positive(),
  alturaSaidaCm: FiniteNumberSchema.positive(),
  areaEfetivaHa: FiniteNumberSchema.positive(),
  taxaLotacaoAtualUaHa: FiniteNumberSchema.nonnegative(),
  capacidadeSuporteUaHa: FiniteNumberSchema.positive(),
  percentualInvasorasPct: FiniteNumberSchema.min(0).max(100).default(0),
});
export type ClassificarFarolPastoInput = z.input<
  typeof ClassificarFarolPastoInputSchema
>;

export const ClassificarFarolPastoOutputSchema = z.object({
  farol: FarolPastoSchema,
  percentualLotacao: z.number(),
  recomendacaoAcao: z.string(),
  requerIntervencao: z.boolean(),
});
export type ClassificarFarolPastoOutput = z.infer<
  typeof ClassificarFarolPastoOutputSchema
>;

/**
 * Classifica o farol de um pasto (azul, verde, amarelo ou vermelho) a partir
 * da altura do capim, da faixa de entrada/saída, da lotação frente à capacidade
 * de suporte e da presença de plantas invasoras.
 *
 * Regras:
 * - vermelho: altura abaixo da saída, lotação > 120% ou invasoras > 30% => intervenção imediata;
 * - amarelo: altura próxima à saída (até 10% da faixa útil), lotação > 100% ou invasoras > 15% => planejar intervenção;
 * - azul: altura acima da entrada ou lotação < 70% => sobra de forragem / subpastejo;
 * - verde: dentro da faixa ideal e lotação adequada.
 *
 * Função pura e agnóstica à origem dos dados.
 */
export function classificarFarolPasto(
  input: ClassificarFarolPastoInput,
): ClassificarFarolPastoOutput {
  const parsed = ClassificarFarolPastoInputSchema.parse(input);
  const percentualLotacao =
    (parsed.taxaLotacaoAtualUaHa / parsed.capacidadeSuporteUaHa) * 100;
  const faixaUtilCm = parsed.alturaEntradaCm - parsed.alturaSaidaCm;
  const limiteInicioAmarelo = parsed.alturaSaidaCm + Math.max(0, faixaUtilCm) * 0.1;

  let farol: FarolPasto;
  let recomendacaoAcao: string;

  if (
    parsed.alturaAtualCm < parsed.alturaSaidaCm ||
    percentualLotacao > 120 ||
    parsed.percentualInvasorasPct > 30
  ) {
    farol = "vermelho";
    if (parsed.alturaAtualCm < parsed.alturaSaidaCm) {
      recomendacaoAcao =
        "Altura abaixo da saída: retirar animais imediatamente, ajustar lotação e avaliar recuperação do pasto.";
    } else if (percentualLotacao > 120) {
      recomendacaoAcao =
        "Lotação acima de 120% da capacidade de suporte: reduzir lotação imediatamente ou suplementar em confinamento.";
    } else {
      recomendacaoAcao =
        "Invasoras acima de 30%: acionar plano de controle de invasoras e rever capacidade de suporte.";
    }
  } else if (
    parsed.alturaAtualCm <= limiteInicioAmarelo ||
    percentualLotacao > 100 ||
    parsed.percentualInvasorasPct > 15
  ) {
    farol = "amarelo";
    if (percentualLotacao > 100) {
      recomendacaoAcao =
        "Lotação acima de 100% da capacidade: planejar saída de animais ou suplementação antes de atingir a altura de saída.";
    } else if (parsed.percentualInvasorasPct > 15) {
      recomendacaoAcao =
        "Invasoras entre 15% e 30%: planejar controle e monitorar a altura do pasto.";
    } else {
      recomendacaoAcao =
        "Altura próxima à saída: preparar retirada dos animais e monitorar diariamente.";
    }
  } else if (
    parsed.alturaAtualCm > parsed.alturaEntradaCm ||
    percentualLotacao < 70
  ) {
    farol = "azul";
    recomendacaoAcao =
      "Pasto com sobra de forragem/subpastejo: avaliar entrada de animais ou ajuste de área/lotação.";
  } else {
    farol = "verde";
    recomendacaoAcao =
      "Pasto dentro da faixa ideal e lotação adequada: manter manejo e monitoramento.";
  }

  return {
    farol,
    percentualLotacao: round(percentualLotacao, 2),
    recomendacaoAcao,
    requerIntervencao: farol === "vermelho" || farol === "amarelo",
  };
}

export const classificarFarolPastoTool = createTool({
  id: "classificarFarolPasto",
  description:
    "Classifica o farol do pasto (azul, verde, amarelo, vermelho) por altura, lotação frente à capacidade de suporte e percentual de invasoras, com recomendação de ação. Função pura, agnóstica à origem dos dados.",
  inputSchema: ClassificarFarolPastoInputSchema,
  outputSchema: ClassificarFarolPastoOutputSchema,
  execute: async (inputData) => classificarFarolPasto(inputData),
});
