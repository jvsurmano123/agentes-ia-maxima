import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { FiniteNumberSchema, round } from "../utils.js";

/**
 * Classificação do GMD (ganho médio diário) CONTRA A META DA FAZENDA.
 *
 * Metodologia Máxima: não existe benchmark universal de GMD — recria a pasto na seca,
 * semiconfinamento e confinamento têm metas completamente diferentes e cada fazenda
 * define a sua (Ficha da Organização). Sem meta informada, a ferramenta devolve
 * `sem_meta` e o agente deve perguntar a meta ao gestor antes de julgar o número.
 */
export const ClassificacaoGMDSchema = z.enum(["acima_da_meta", "na_meta", "abaixo_da_meta", "sem_meta"]);
export type ClassificacaoGMD = z.infer<typeof ClassificacaoGMDSchema>;

export const CalcularGMDInputSchema = z.object({
  pesoInicialKg: FiniteNumberSchema.positive(),
  pesoFinalKg: FiniteNumberSchema.positive(),
  dias: FiniteNumberSchema.int().positive(),
  /** Meta de GMD da fazenda para o lote/fase (kg/cab/dia), vinda da Ficha da Organização. */
  metaGmdKgDia: FiniteNumberSchema.positive().optional(),
  /** Tolerância combinada (%) da Ficha: desvio até ela ainda é "na meta". Não informada = zero. */
  toleranciaPct: FiniteNumberSchema.min(0).max(100).optional(),
});
export type CalcularGMDInput = z.input<typeof CalcularGMDInputSchema>;

export const CalcularGMDOutputSchema = z.object({
  ganhoTotalKg: z.number(),
  gmdKgDia: z.number(),
  classificacao: ClassificacaoGMDSchema,
  metaGmdKgDia: z.number().nullable(),
  desvioMetaPct: z.number().nullable(),
});
export type CalcularGMDOutput = z.infer<typeof CalcularGMDOutputSchema>;

/** Função pura e agnóstica à origem dos dados. */
export function calcularGMD(input: CalcularGMDInput): CalcularGMDOutput {
  const parsed = CalcularGMDInputSchema.parse(input);
  const ganhoTotalKg = parsed.pesoFinalKg - parsed.pesoInicialKg;
  const gmdKgDia = ganhoTotalKg / parsed.dias;

  let classificacao: ClassificacaoGMD = "sem_meta";
  let desvioMetaPct: number | null = null;
  if (parsed.metaGmdKgDia !== undefined) {
    // Classifica pelo desvio arredondado (o mesmo número mostrado): sem ruído de ponto flutuante.
    desvioMetaPct = round(((gmdKgDia - parsed.metaGmdKgDia) / parsed.metaGmdKgDia) * 100, 2);
    if (Math.abs(desvioMetaPct) <= (parsed.toleranciaPct ?? 0)) classificacao = "na_meta";
    else classificacao = desvioMetaPct > 0 ? "acima_da_meta" : "abaixo_da_meta";
  }

  return {
    ganhoTotalKg: round(ganhoTotalKg, 2),
    gmdKgDia: round(gmdKgDia, 3),
    classificacao,
    metaGmdKgDia: parsed.metaGmdKgDia ?? null,
    desvioMetaPct,
  };
}

export const calcularGMDTool = createTool({
  id: "calcularGMD",
  description:
    "Calcula o ganho médio diário (GMD, kg/cab/dia) a partir de peso inicial, peso final e dias. Se a meta de GMD da fazenda for informada (Ficha da Organização), classifica acima/na/abaixo da meta com a tolerância combinada (não informada = zero); sem meta devolve 'sem_meta' (pergunte a meta ao gestor). Função pura, agnóstica à origem dos dados.",
  inputSchema: CalcularGMDInputSchema,
  outputSchema: CalcularGMDOutputSchema,
  execute: async (inputData) => calcularGMD(inputData),
});
