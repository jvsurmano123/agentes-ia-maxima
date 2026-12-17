import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { FiniteNumberSchema, round } from "../utils.js";

export const ValidarDesvioBalancaInputSchema = z.object({
  pesoPrevistoKg: FiniteNumberSchema.positive(),
  pesoCarregadoKg: FiniteNumberSchema.nonnegative(),
  toleranciaKg: FiniteNumberSchema.nonnegative().default(15),
  toleranciaPct: FiniteNumberSchema.nonnegative().default(2),
});
export type ValidarDesvioBalancaInput = z.input<typeof ValidarDesvioBalancaInputSchema>;

export const ValidarDesvioBalancaOutputSchema = z.object({
  desvioKg: z.number(),
  desvioPct: z.number(),
  dentroTolerancia: z.boolean(),
  requerTelaVermelha: z.boolean(),
  motivo: z.string(),
});
export type ValidarDesvioBalancaOutput = z.infer<
  typeof ValidarDesvioBalancaOutputSchema
>;

/**
 * Valida a divergência entre o peso previsto e o peso carregado na balança.
 * A tolerância é considerada atendida quando o desvio absoluto respeita
 * simultaneamente o limite em kg e o limite percentual.
 * Função pura e agnóstica à origem dos dados.
 */
export function validarDesvioBalanca(
  input: ValidarDesvioBalancaInput,
): ValidarDesvioBalancaOutput {
  const parsed = ValidarDesvioBalancaInputSchema.parse(input);
  const desvioKg = parsed.pesoCarregadoKg - parsed.pesoPrevistoKg;
  const desvioPct = (desvioKg / parsed.pesoPrevistoKg) * 100;
  const desvioAbsKg = Math.abs(desvioKg);
  const desvioAbsPct = Math.abs(desvioPct);

  const dentroTolerancia =
    desvioAbsKg <= parsed.toleranciaKg && desvioAbsPct <= parsed.toleranciaPct;
  const requerTelaVermelha = !dentroTolerancia;

  let motivo: string;
  if (dentroTolerancia) {
    motivo = "Desvio de peso dentro das tolerâncias configuradas (kg e %).";
  } else {
    const excedeuKg = desvioAbsKg > parsed.toleranciaKg;
    const excedeuPct = desvioAbsPct > parsed.toleranciaPct;
    const direcao = desvioKg > 0 ? "a mais" : desvioKg < 0 ? "a menos" : "igual";
    const partes: string[] = [];
    if (excedeuKg) {
      partes.push(`desvio absoluto de ${round(desvioAbsKg, 2)} kg > ${parsed.toleranciaKg} kg`);
    }
    if (excedeuPct) {
      partes.push(`desvio percentual de ${round(desvioAbsPct, 2)}% > ${parsed.toleranciaPct}%`);
    }
    motivo = `Peso carregado ${direcao} que o previsto: ${partes.join(" e ")}. Tela Vermelha requer aprovação humana.`;
  }

  return {
    desvioKg: round(desvioKg, 2),
    desvioPct: round(desvioPct, 2),
    dentroTolerancia,
    requerTelaVermelha,
    motivo,
  };
}

export const validarDesvioBalancaTool = createTool({
  id: "validarDesvioBalanca",
  description:
    "Valida desvio entre peso previsto e peso carregado na balança com tolerâncias em kg e percentual, acionando Tela Vermelha quando fora da tolerância. Função pura, agnóstica à origem dos dados.",
  inputSchema: ValidarDesvioBalancaInputSchema,
  outputSchema: ValidarDesvioBalancaOutputSchema,
  execute: async (inputData) => validarDesvioBalanca(inputData),
});
