import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { FiniteNumberSchema, round } from "../utils.js";

export const ValidarDesvioBalancaInputSchema = z.object({
  pesoPrevistoKg: FiniteNumberSchema.positive(),
  pesoCarregadoKg: FiniteNumberSchema.nonnegative(),
  /** Tolerância em kg combinada pela Organização (Ficha). Não informada = não aplicada. */
  toleranciaKg: FiniteNumberSchema.nonnegative().optional(),
  /** Tolerância em % combinada pela Organização (Ficha). Não informada = não aplicada. */
  toleranciaPct: FiniteNumberSchema.nonnegative().optional(),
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
 * Metodologia Máxima: a tolerância é da Organização (Ficha) — não existe padrão universal.
 * Cada tolerância informada (kg e/ou %) precisa ser respeitada; a não informada não é
 * aplicada. Sem nenhuma tolerância, qualquer diferença fica fora (tolerância zero).
 * Função pura e agnóstica à origem dos dados.
 */
export function validarDesvioBalanca(
  input: ValidarDesvioBalancaInput,
): ValidarDesvioBalancaOutput {
  const parsed = ValidarDesvioBalancaInputSchema.parse(input);
  // Decide pelos desvios arredondados (os mesmos números mostrados): sem ruído de ponto flutuante.
  const desvioKg = round(parsed.pesoCarregadoKg - parsed.pesoPrevistoKg, 2);
  const desvioPct = round(((parsed.pesoCarregadoKg - parsed.pesoPrevistoKg) / parsed.pesoPrevistoKg) * 100, 2);
  const desvioAbsKg = Math.abs(desvioKg);
  const desvioAbsPct = Math.abs(desvioPct);

  const { toleranciaKg, toleranciaPct } = parsed;
  const semTolerancia = toleranciaKg === undefined && toleranciaPct === undefined;
  const excedeuKg = semTolerancia ? desvioAbsKg > 0 : toleranciaKg !== undefined && desvioAbsKg > toleranciaKg;
  const excedeuPct = toleranciaPct !== undefined && desvioAbsPct > toleranciaPct;
  const dentroTolerancia = !excedeuKg && !excedeuPct;
  const requerTelaVermelha = !dentroTolerancia;

  let motivo: string;
  if (dentroTolerancia) {
    motivo = semTolerancia
      ? "Peso carregado igual ao previsto."
      : "Desvio de peso dentro das tolerâncias combinadas pela Organização.";
  } else {
    const direcao = desvioKg > 0 ? "a mais" : desvioKg < 0 ? "a menos" : "igual";
    const partes: string[] = [];
    if (excedeuKg) {
      partes.push(
        semTolerancia
          ? `desvio de ${round(desvioAbsKg, 2)} kg sem tolerância combinada na Ficha`
          : `desvio absoluto de ${round(desvioAbsKg, 2)} kg > ${toleranciaKg} kg`,
      );
    }
    if (excedeuPct) {
      partes.push(`desvio percentual de ${round(desvioAbsPct, 2)}% > ${toleranciaPct}%`);
    }
    motivo = `Peso carregado ${direcao} que o previsto: ${partes.join(" e ")}. O pedido de liberação requer aprovação humana.`;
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
    "Valida desvio entre peso previsto e peso carregado na balança, acionando pedido de liberação quando fora da tolerância. Passe as tolerâncias da Ficha da Organização (kg e/ou %); a não informada não é aplicada e, sem nenhuma, qualquer diferença fica fora (não existe tolerância universal). Função pura, agnóstica à origem dos dados.",
  inputSchema: ValidarDesvioBalancaInputSchema,
  outputSchema: ValidarDesvioBalancaOutputSchema,
  execute: async (inputData) => validarDesvioBalanca(inputData),
});
