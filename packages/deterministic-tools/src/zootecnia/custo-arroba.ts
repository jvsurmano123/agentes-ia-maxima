import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { FiniteNumberSchema, round } from "../utils.js";

const KILOGRAMAS_POR_ARROBA = 15;

export const CalcularCustoArrobaInputSchema = z.object({
  custoTotalPeriodoReais: FiniteNumberSchema.nonnegative(),
  ganhoPesoVivoTotalKg: FiniteNumberSchema.positive(),
  /** Rendimento de carcaça do lote (romaneio do frigorífico, pesagem ou Ficha). Obrigatório: não há padrão universal. */
  rendimentoCarcacaPct: FiniteNumberSchema.gt(0).lte(100),
  cabecas: FiniteNumberSchema.int().positive(),
  dias: FiniteNumberSchema.int().positive(),
});
export type CalcularCustoArrobaInput = z.input<typeof CalcularCustoArrobaInputSchema>;

export const CalcularCustoArrobaOutputSchema = z.object({
  arrobasProduzidas: z.number(),
  custoPorArrobaReais: z.number(),
  custoPorCabecaDiaReais: z.number(),
});
export type CalcularCustoArrobaOutput = z.infer<typeof CalcularCustoArrobaOutputSchema>;

/** Função pura e agnóstica à origem dos dados. */
export function calcularCustoArroba(
  input: CalcularCustoArrobaInput,
): CalcularCustoArrobaOutput {
  const parsed = CalcularCustoArrobaInputSchema.parse(input);
  const pesoCarcacaKg =
    parsed.ganhoPesoVivoTotalKg * (parsed.rendimentoCarcacaPct / 100);
  const arrobasProduzidas = pesoCarcacaKg / KILOGRAMAS_POR_ARROBA;
  const custoPorArrobaReais = parsed.custoTotalPeriodoReais / arrobasProduzidas;
  const custoPorCabecaDiaReais =
    parsed.custoTotalPeriodoReais / (parsed.cabecas * parsed.dias);

  return {
    arrobasProduzidas: round(arrobasProduzidas, 4),
    custoPorArrobaReais: round(custoPorArrobaReais, 2),
    custoPorCabecaDiaReais: round(custoPorCabecaDiaReais, 2),
  };
}

export const calcularCustoArrobaTool = createTool({
  id: "calcularCustoArroba",
  description:
    "Calcula arrobas produzidas, custo por arroba e custo por cabeça-dia a partir do custo total do período, ganho de peso vivo e rendimento de carcaça do lote (romaneio, pesagem ou Ficha — não há rendimento universal; sem o dado, pergunte). Função pura, agnóstica à origem dos dados.",
  inputSchema: CalcularCustoArrobaInputSchema,
  outputSchema: CalcularCustoArrobaOutputSchema,
  execute: async (inputData) => calcularCustoArroba(inputData),
});
