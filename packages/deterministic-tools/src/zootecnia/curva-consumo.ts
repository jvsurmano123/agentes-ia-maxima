import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { FiniteNumberSchema, round } from "../utils.js";

export const StatusConsumoCurvaSchema = z.enum(["abaixo", "na_meta", "acima"]);
export type StatusConsumoCurva = z.infer<typeof StatusConsumoCurvaSchema>;

export const AvaliarCurvaConsumoInputSchema = z.object({
  pesoVivoMedioKg: FiniteNumberSchema.positive(),
  consumoRealizadoKgMs: FiniteNumberSchema.nonnegative(),
  metaPctPesoVivo: FiniteNumberSchema.positive().default(2.4),
  toleranciaPct: FiniteNumberSchema.nonnegative().default(5),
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

/** Função pura e agnóstica à origem dos dados. */
export function avaliarCurvaConsumo(
  input: AvaliarCurvaConsumoInput,
): AvaliarCurvaConsumoOutput {
  const parsed = AvaliarCurvaConsumoInputSchema.parse(input);
  const consumoPctPesoVivo =
    (parsed.consumoRealizadoKgMs / parsed.pesoVivoMedioKg) * 100;
  const metaKgMs =
    parsed.pesoVivoMedioKg * (parsed.metaPctPesoVivo / 100);
  const desvioKgMs = parsed.consumoRealizadoKgMs - metaKgMs;
  const desvioPct = metaKgMs === 0 ? 0 : (desvioKgMs / metaKgMs) * 100;

  let status: StatusConsumoCurva;
  if (desvioPct < -parsed.toleranciaPct) {
    status = "abaixo";
  } else if (desvioPct > parsed.toleranciaPct) {
    status = "acima";
  } else {
    status = "na_meta";
  }

  return {
    consumoPctPesoVivo: round(consumoPctPesoVivo, 2),
    metaKgMs: round(metaKgMs, 2),
    desvioKgMs: round(desvioKgMs, 2),
    desvioPct: round(desvioPct, 2),
    status,
    alertaTelaVermelha: status !== "na_meta",
  };
}

export const avaliarCurvaConsumoTool = createTool({
  id: "avaliarCurvaConsumo",
  description:
    "Compara o consumo realizado de matéria seca com a curva meta (% do peso vivo), retornando desvio e status (abaixo, na_meta, acima) e sinal de Tela Vermelha fora da tolerância. Função pura, agnóstica à origem dos dados.",
  inputSchema: AvaliarCurvaConsumoInputSchema,
  outputSchema: AvaliarCurvaConsumoOutputSchema,
  execute: async (inputData) => avaliarCurvaConsumo(inputData),
});
