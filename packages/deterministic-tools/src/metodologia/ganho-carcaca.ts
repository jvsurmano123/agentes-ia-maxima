import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { FiniteNumberSchema, round } from "../utils.js";

/** Uma arroba (@) = 15 kg de carcaça. */
export const KG_CARCACA_POR_ARROBA = 15;

const PctSchema = FiniteNumberSchema.gt(0).lte(100);

export const CalcularGanhoCarcacaInputSchema = z
  .object({
    pesoVivoInicialKg: FiniteNumberSchema.positive(),
    pesoVivoFinalKg: FiniteNumberSchema.positive(),
    dias: FiniteNumberSchema.int().positive(),
    /** Rendimento de carcaça na ENTRADA (%), ex.: 50 para garrote magro. */
    rendimentoCarcacaInicialPct: PctSchema,
    /** Rendimento de carcaça na SAÍDA (%), ex.: 54 para boi gordo. Ignorado se `pesoCarcacaFinalKg` vier. */
    rendimentoCarcacaFinalPct: PctSchema.optional(),
    /** Peso de carcaça real (romaneio do frigorífico), por cabeça. */
    pesoCarcacaFinalKg: FiniteNumberSchema.positive().optional(),
    cabecas: FiniteNumberSchema.int().positive().default(1),
  })
  .refine((v) => v.rendimentoCarcacaFinalPct !== undefined || v.pesoCarcacaFinalKg !== undefined, {
    message: "Informe rendimentoCarcacaFinalPct ou pesoCarcacaFinalKg.",
  });
export type CalcularGanhoCarcacaInput = z.input<typeof CalcularGanhoCarcacaInputSchema>;

export const CalcularGanhoCarcacaOutputSchema = z.object({
  carcacaInicialKg: z.number(),
  carcacaFinalKg: z.number(),
  ganhoCarcacaKg: z.number(),
  gdcKgDia: z.number(),
  gmdKgDia: z.number(),
  arrobasProduzidasPorCabeca: z.number(),
  arrobasProduzidasTotal: z.number(),
  rendimentoCarcacaFinalPct: z.number(),
  /** Quanto do ganho de peso vivo virou carcaça (%). */
  rendimentoDoGanhoPct: z.number().nullable(),
});
export type CalcularGanhoCarcacaOutput = z.infer<typeof CalcularGanhoCarcacaOutputSchema>;

/**
 * GDC (ganho de carcaça) e @ produzidas. Carcaça = peso vivo × rendimento; @ = 15 kg de carcaça.
 * Função pura e agnóstica à origem dos dados.
 */
export function calcularGanhoCarcaca(input: CalcularGanhoCarcacaInput): CalcularGanhoCarcacaOutput {
  const p = CalcularGanhoCarcacaInputSchema.parse(input);
  const carcacaInicialKg = p.pesoVivoInicialKg * (p.rendimentoCarcacaInicialPct / 100);
  const carcacaFinalKg = p.pesoCarcacaFinalKg ?? p.pesoVivoFinalKg * ((p.rendimentoCarcacaFinalPct ?? 0) / 100);
  const ganhoCarcacaKg = carcacaFinalKg - carcacaInicialKg;
  const ganhoVivoKg = p.pesoVivoFinalKg - p.pesoVivoInicialKg;
  const arrobas = ganhoCarcacaKg / KG_CARCACA_POR_ARROBA;
  return {
    carcacaInicialKg: round(carcacaInicialKg, 2),
    carcacaFinalKg: round(carcacaFinalKg, 2),
    ganhoCarcacaKg: round(ganhoCarcacaKg, 2),
    gdcKgDia: round(ganhoCarcacaKg / p.dias, 3),
    gmdKgDia: round(ganhoVivoKg / p.dias, 3),
    arrobasProduzidasPorCabeca: round(arrobas, 3),
    arrobasProduzidasTotal: round(arrobas * p.cabecas, 2),
    rendimentoCarcacaFinalPct: round((carcacaFinalKg / p.pesoVivoFinalKg) * 100, 2),
    rendimentoDoGanhoPct: ganhoVivoKg > 0 ? round((ganhoCarcacaKg / ganhoVivoKg) * 100, 2) : null,
  };
}

export const calcularGanhoCarcacaTool = createTool({
  id: "calcularGanhoCarcaca",
  description:
    "Calcula o GDC (ganho de carcaça, kg/cab/dia), as @ produzidas (15 kg de carcaça) por cabeça e no total, o rendimento de carcaça de saída e o rendimento do ganho, a partir de pesos vivos, dias e rendimentos (ou peso de carcaça do romaneio). Função pura.",
  inputSchema: CalcularGanhoCarcacaInputSchema,
  outputSchema: CalcularGanhoCarcacaOutputSchema,
  execute: async (inputData) => calcularGanhoCarcaca(inputData),
});
