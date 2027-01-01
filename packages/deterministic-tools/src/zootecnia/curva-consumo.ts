import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { FiniteNumberSchema, round } from "../utils.js";

export const StatusConsumoCurvaSchema = z.enum(["abaixo", "na_meta", "acima"]);
export type StatusConsumoCurva = z.infer<typeof StatusConsumoCurvaSchema>;

export const AvaliarCurvaConsumoInputSchema = z.object({
  pesoVivoMedioKg: FiniteNumberSchema.positive(),
  consumoRealizadoKgMs: FiniteNumberSchema.nonnegative(),
  /** Meta de consumo de MS em % do peso vivo — da Ficha (definida pelo nutricionista). Obrigatória. */
  metaPctPesoVivo: FiniteNumberSchema.positive(),
  /** Tolerância combinada (% sobre a meta), da Ficha. Não informada = tolerância zero. */
  toleranciaPct: FiniteNumberSchema.nonnegative().optional(),
});
export type AvaliarCurvaConsumoInput = z.input<typeof AvaliarCurvaConsumoInputSchema>;

export const AvaliarCurvaConsumoOutputSchema = z.object({
  consumoPctPesoVivo: z.number(),
  metaKgMs: z.number(),
  desvioKgMs: z.number(),
  desvioPct: z.number(),
  status: StatusConsumoCurvaSchema,
  alertaTelaVermelha: z.boolean(),
});
export type AvaliarCurvaConsumoOutput = z.infer<typeof AvaliarCurvaConsumoOutputSchema>;

/**
 * Metodologia Máxima: a meta de consumo e a tolerância são da Organização (Ficha) — não
 * existe curva universal. Função pura e agnóstica à origem dos dados.
 */
export function avaliarCurvaConsumo(
  input: AvaliarCurvaConsumoInput,
): AvaliarCurvaConsumoOutput {
  const parsed = AvaliarCurvaConsumoInputSchema.parse(input);
  const consumoPctPesoVivo =
    (parsed.consumoRealizadoKgMs / parsed.pesoVivoMedioKg) * 100;
  const metaKgMs =
    parsed.pesoVivoMedioKg * (parsed.metaPctPesoVivo / 100);
  const desvioKgMs = parsed.consumoRealizadoKgMs - metaKgMs;
  // Classifica pelo desvio arredondado (o mesmo número mostrado): sem ruído de ponto flutuante.
  const desvioPct = metaKgMs === 0 ? 0 : round((desvioKgMs / metaKgMs) * 100, 2);

  const toleranciaPct = parsed.toleranciaPct ?? 0;
  let status: StatusConsumoCurva;
  if (desvioPct < -toleranciaPct) {
    status = "abaixo";
  } else if (desvioPct > toleranciaPct) {
    status = "acima";
  } else {
    status = "na_meta";
  }

  return {
    consumoPctPesoVivo: round(consumoPctPesoVivo, 2),
    metaKgMs: round(metaKgMs, 2),
    desvioKgMs: round(desvioKgMs, 2),
    desvioPct,
    status,
    alertaTelaVermelha: status !== "na_meta",
  };
}

export const avaliarCurvaConsumoTool = createTool({
  id: "avaliarCurvaConsumo",
  description:
    "Compara o consumo realizado de matéria seca com a meta de consumo (% do peso vivo) da Ficha da Organização, retornando desvio e status (abaixo, na_meta, acima) e sinal de pedido de liberação fora da tolerância. Meta obrigatória (sem meta na Ficha, pergunte ao nutricionista/gestor); tolerância não informada = zero. Função pura, agnóstica à origem dos dados.",
  inputSchema: AvaliarCurvaConsumoInputSchema,
  outputSchema: AvaliarCurvaConsumoOutputSchema,
  execute: async (inputData) => avaliarCurvaConsumo(inputData),
});
