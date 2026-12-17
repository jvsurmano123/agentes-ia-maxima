import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { FiniteNumberSchema, round } from "../utils.js";

/**
 * Classificação zootécnica do GMD (ganho médio diário) para bovinos.
 * Limiares de referência da metodologia Máxima:
 * - baixo: < 0,8 kg/dia
 * - moderado: >= 0,8 e < 1,2 kg/dia
 * - alto: >= 1,2 kg/dia
 */
export const ClassificacaoGMDSchema = z.enum(["baixo", "moderado", "alto"]);
export type ClassificacaoGMD = z.infer<typeof ClassificacaoGMDSchema>;

export const CalcularGMDInputSchema = z.object({
  pesoInicialKg: FiniteNumberSchema.positive(),
  pesoFinalKg: FiniteNumberSchema.positive(),
  dias: FiniteNumberSchema.int().positive(),
});
export type CalcularGMDInput = z.input<typeof CalcularGMDInputSchema>;

export const CalcularGMDOutputSchema = z.object({
  ganhoTotalKg: z.number(),
  gmdKgDia: z.number(),
  classificacao: ClassificacaoGMDSchema,
});
export type CalcularGMDOutput = z.infer<typeof CalcularGMDOutputSchema>;

/** Função pura e agnóstica à origem dos dados. */
export function calcularGMD(input: CalcularGMDInput): CalcularGMDOutput {
  const parsed = CalcularGMDInputSchema.parse(input);
  const ganhoTotalKg = parsed.pesoFinalKg - parsed.pesoInicialKg;
  const gmdKgDia = ganhoTotalKg / parsed.dias;

  let classificacao: ClassificacaoGMD;
  if (gmdKgDia < 0.8) {
    classificacao = "baixo";
  } else if (gmdKgDia < 1.2) {
    classificacao = "moderado";
  } else {
    classificacao = "alto";
  }

  return {
    ganhoTotalKg: round(ganhoTotalKg, 2),
    gmdKgDia: round(gmdKgDia, 3),
    classificacao,
  };
}

export const calcularGMDTool = createTool({
  id: "calcularGMD",
  description:
    "Calcula o ganho médio diário (GMD) de bovinos a partir de peso inicial, peso final e dias, classificando o resultado em baixo, moderado ou alto. Função pura, agnóstica à origem dos dados.",
  inputSchema: CalcularGMDInputSchema,
  outputSchema: CalcularGMDOutputSchema,
  execute: async (inputData) => calcularGMD(inputData),
});
