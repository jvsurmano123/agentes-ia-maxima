import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { FiniteNumberSchema, round } from "../utils.js";

export const UrgenciaEstoqueSchema = z.enum(["normal", "atencao", "critica"]);
export type UrgenciaEstoque = z.infer<typeof UrgenciaEstoqueSchema>;

export const CalcularEstoqueSegurancaInputSchema = z.object({
  estoqueAtualKg: FiniteNumberSchema.nonnegative(),
  consumoDiarioKg: FiniteNumberSchema.positive(),
  leadTimeFabricaDias: FiniteNumberSchema.nonnegative(),
  /** Margem de segurança em dias, da Ficha da Organização. Obrigatória; 0 só para ler a cobertura. */
  margemSegurancaDias: FiniteNumberSchema.nonnegative(),
});
export type CalcularEstoqueSegurancaInput = z.input<
  typeof CalcularEstoqueSegurancaInputSchema
>;

export const CalcularEstoqueSegurancaOutputSchema = z.object({
  diasCobertura: z.number(),
  pontoReposicaoKg: z.number(),
  precisaRepor: z.boolean(),
  quantidadeSugeridaReposicaoKg: z.number(),
  urgencia: UrgenciaEstoqueSchema,
});
export type CalcularEstoqueSegurancaOutput = z.infer<
  typeof CalcularEstoqueSegurancaOutputSchema
>;

/** Função pura e agnóstica à origem dos dados. */
export function calcularEstoqueSeguranca(
  input: CalcularEstoqueSegurancaInput,
): CalcularEstoqueSegurancaOutput {
  const parsed = CalcularEstoqueSegurancaInputSchema.parse(input);
  const diasCobertura = parsed.estoqueAtualKg / parsed.consumoDiarioKg;
  const pontoReposicaoKg =
    parsed.consumoDiarioKg *
    (parsed.leadTimeFabricaDias + parsed.margemSegurancaDias);
  const precisaRepor = parsed.estoqueAtualKg <= pontoReposicaoKg;
  const quantidadeSugeridaReposicaoKg = precisaRepor
    ? Math.max(0, pontoReposicaoKg - parsed.estoqueAtualKg)
    : 0;

  let urgencia: UrgenciaEstoque;
  if (diasCobertura <= parsed.leadTimeFabricaDias) {
    urgencia = "critica";
  } else if (
    precisaRepor ||
    diasCobertura <= parsed.leadTimeFabricaDias + parsed.margemSegurancaDias
  ) {
    urgencia = "atencao";
  } else {
    urgencia = "normal";
  }

  return {
    diasCobertura: round(diasCobertura, 2),
    pontoReposicaoKg: round(pontoReposicaoKg, 2),
    precisaRepor,
    quantidadeSugeridaReposicaoKg: round(quantidadeSugeridaReposicaoKg, 2),
    urgencia,
  };
}

export const calcularEstoqueSegurancaTool = createTool({
  id: "calcularEstoqueSeguranca",
  description:
    "Calcula dias de cobertura, ponto de reposição, necessidade de reposição, quantidade sugerida e urgência de estoque a partir do consumo diário, lead time e margem de segurança. A margem é da Ficha da Organização (não existe margem universal); sem margem combinada, passe 0 só para ler a cobertura e pergunte a margem antes de julgar a reposição. Função pura, agnóstica à origem dos dados.",
  inputSchema: CalcularEstoqueSegurancaInputSchema,
  outputSchema: CalcularEstoqueSegurancaOutputSchema,
  execute: async (inputData) => calcularEstoqueSeguranca(inputData),
});
