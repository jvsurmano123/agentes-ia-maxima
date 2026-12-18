import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { FiniteNumberSchema, round } from "../utils.js";

const CabecasSchema = FiniteNumberSchema.int().min(0);

export const CalcularIndicadoresRebanhoInputSchema = z.object({
  rebanhoInicial: CabecasSchema,
  /** Inventário contado no fim do período (opcional: habilita a conferência de inventário). */
  rebanhoFinalContado: CabecasSchema.optional(),
  /** Rebanho médio informado (ex.: média dos inventários mensais). Padrão: média inicial/final. */
  rebanhoMedio: FiniteNumberSchema.positive().optional(),
  compras: CabecasSchema.default(0),
  nascimentos: CabecasSchema.default(0),
  transferenciasEntrada: CabecasSchema.default(0),
  vendas: CabecasSchema.default(0),
  abates: CabecasSchema.default(0),
  transferenciasSaida: CabecasSchema.default(0),
  mortes: CabecasSchema.default(0),
  /** Meses do período (para anualizar a mortalidade). */
  meses: FiniteNumberSchema.positive().max(36).default(12),
});
export type CalcularIndicadoresRebanhoInput = z.input<typeof CalcularIndicadoresRebanhoInputSchema>;

export const CalcularIndicadoresRebanhoOutputSchema = z.object({
  rebanhoMedio: z.number(),
  saidasComerciais: z.number(),
  desfrutePct: z.number(),
  mortalidadePct: z.number(),
  mortalidadeAnualizadaPct: z.number(),
  rebanhoFinalEsperado: z.number(),
  diferencaInventario: z.number().nullable(),
  inventarioConfere: z.boolean().nullable(),
});
export type CalcularIndicadoresRebanhoOutput = z.infer<typeof CalcularIndicadoresRebanhoOutputSchema>;

/**
 * Desfrute (vendas + abates ÷ rebanho médio), mortalidade (mortes ÷ rebanho médio) e
 * conferência de inventário (inicial + entradas − saídas − mortes = final esperado).
 * Função pura e agnóstica à origem dos dados.
 */
export function calcularIndicadoresRebanho(input: CalcularIndicadoresRebanhoInput): CalcularIndicadoresRebanhoOutput {
  const p = CalcularIndicadoresRebanhoInputSchema.parse(input);
  const entradas = p.compras + p.nascimentos + p.transferenciasEntrada;
  const saidas = p.vendas + p.abates + p.transferenciasSaida;
  const finalEsperado = p.rebanhoInicial + entradas - saidas - p.mortes;
  const finalParaMedia = p.rebanhoFinalContado ?? finalEsperado;
  const medio = p.rebanhoMedio ?? (p.rebanhoInicial + finalParaMedia) / 2;
  if (medio <= 0) throw new Error("Rebanho médio deve ser positivo.");
  const saidasComerciais = p.vendas + p.abates;
  const mortalidade = (p.mortes / medio) * 100;
  const diferenca = p.rebanhoFinalContado === undefined ? null : p.rebanhoFinalContado - finalEsperado;
  return {
    rebanhoMedio: round(medio, 2),
    saidasComerciais,
    desfrutePct: round((saidasComerciais / medio) * 100, 2),
    mortalidadePct: round(mortalidade, 3),
    mortalidadeAnualizadaPct: round(mortalidade * (12 / p.meses), 3),
    rebanhoFinalEsperado: finalEsperado,
    diferencaInventario: diferenca,
    inventarioConfere: diferenca === null ? null : diferenca === 0,
  };
}

export const calcularIndicadoresRebanhoTool = createTool({
  id: "calcularIndicadoresRebanho",
  description:
    "Calcula desfrute (%), mortalidade (% no período e anualizada) e faz a conferência de inventário do rebanho (inicial + compras + nascimentos + transferências − vendas − abates − transferências − mortes) contra o inventário contado. Função pura.",
  inputSchema: CalcularIndicadoresRebanhoInputSchema,
  outputSchema: CalcularIndicadoresRebanhoOutputSchema,
  execute: async (inputData) => calcularIndicadoresRebanho(inputData),
});
