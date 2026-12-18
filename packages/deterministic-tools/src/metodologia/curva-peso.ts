import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { FiniteNumberSchema, round } from "../utils.js";
import { KG_CARCACA_POR_ARROBA } from "./ganho-carcaca.js";

const FaseCurvaSchema = z
  .object({
    nome: z.string().trim().min(2).max(60),
    meses: FiniteNumberSchema.int().positive().max(48),
    /** Curva sazonal da fazenda: ganho em kg/mês de janeiro a dezembro (12 valores). */
    curvaMensalKg: z.array(FiniteNumberSchema).length(12).optional(),
    /** Ganho constante em kg/mês (ex.: confinamento 46,5). */
    ganhoMensalKg: FiniteNumberSchema.optional(),
  })
  .refine((f) => (f.curvaMensalKg === undefined) !== (f.ganhoMensalKg === undefined), {
    message: "Informe curvaMensalKg (12 meses) OU ganhoMensalKg em cada fase.",
  });

export const ProjetarCurvaPesoInputSchema = z.object({
  pesoInicialKg: FiniteNumberSchema.positive(),
  /** Mês de início (1 = janeiro). */
  mesInicial: FiniteNumberSchema.int().min(1).max(12),
  anoInicial: FiniteNumberSchema.int().min(2000).max(2100),
  fases: z.array(FaseCurvaSchema).min(1).max(8),
  /** Rendimento de carcaça na saída (%), para as @ finais. */
  rendimentoCarcacaFinalPct: FiniteNumberSchema.gt(0).lte(100).optional(),
});
export type ProjetarCurvaPesoInput = z.input<typeof ProjetarCurvaPesoInputSchema>;

export const ProjetarCurvaPesoOutputSchema = z.object({
  linhas: z.array(
    z.object({ competencia: z.string(), fase: z.string(), ganhoKg: z.number(), pesoFinalKg: z.number() }),
  ),
  pesoFinalKg: z.number(),
  ganhoTotalKg: z.number(),
  meses: z.number(),
  gmdMedioKgDia: z.number(),
  arrobasFinais: z.number().nullable(),
});
export type ProjetarCurvaPesoOutput = z.infer<typeof ProjetarCurvaPesoOutputSchema>;

const DIAS_MES = 30.4;

/**
 * Projeta a curva de peso mês a mês a partir da curva de ganho da fazenda (sazonal na recria
 * a pasto, constante no confinamento), fase a fase. Função pura.
 */
export function projetarCurvaPeso(input: ProjetarCurvaPesoInput): ProjetarCurvaPesoOutput {
  const p = ProjetarCurvaPesoInputSchema.parse(input);
  let peso = p.pesoInicialKg;
  let mes = p.mesInicial;
  let ano = p.anoInicial;
  const linhas: ProjetarCurvaPesoOutput["linhas"] = [];
  for (const fase of p.fases) {
    for (let i = 0; i < fase.meses; i++) {
      const ganho = fase.curvaMensalKg ? fase.curvaMensalKg[mes - 1]! : (fase.ganhoMensalKg ?? 0);
      peso += ganho;
      linhas.push({
        competencia: `${ano}-${String(mes).padStart(2, "0")}`,
        fase: fase.nome,
        ganhoKg: round(ganho, 2),
        pesoFinalKg: round(peso, 2),
      });
      mes += 1;
      if (mes > 12) {
        mes = 1;
        ano += 1;
      }
    }
  }
  const ganhoTotal = peso - p.pesoInicialKg;
  return {
    linhas,
    pesoFinalKg: round(peso, 2),
    ganhoTotalKg: round(ganhoTotal, 2),
    meses: linhas.length,
    gmdMedioKgDia: round(ganhoTotal / (linhas.length * DIAS_MES), 3),
    arrobasFinais: p.rendimentoCarcacaFinalPct
      ? round((peso * (p.rendimentoCarcacaFinalPct / 100)) / KG_CARCACA_POR_ARROBA, 2)
      : null,
  };
}

export const projetarCurvaPesoTool = createTool({
  id: "projetarCurvaPeso",
  description:
    "Projeta o peso mês a mês a partir do peso inicial e das fases com a curva de ganho da fazenda (curva sazonal de 12 meses ou ganho mensal constante), devolvendo peso final, ganho total, GMD médio e @ finais. Use para planejar e para comparar o peso planejado com a pesagem real. Função pura.",
  inputSchema: ProjetarCurvaPesoInputSchema,
  outputSchema: ProjetarCurvaPesoOutputSchema,
  execute: async (inputData) => projetarCurvaPeso(inputData),
});
