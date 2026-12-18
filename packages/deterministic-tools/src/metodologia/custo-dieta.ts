import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { FiniteNumberSchema, round } from "../utils.js";
import { KG_CARCACA_POR_ARROBA } from "./ganho-carcaca.js";

const IngredienteSchema = z.object({
  nome: z.string().trim().min(2).max(80),
  /** Preço na matéria original (R$/t MO). */
  precoTonMO: FiniteNumberSchema.min(0),
  /** Matéria seca do ingrediente (%). */
  msPct: FiniteNumberSchema.gt(0).lte(100),
  /** Quantidade fornecida em matéria original (kg/cab/dia). */
  kgMOCabDia: FiniteNumberSchema.min(0),
});

export const CalcularCustoDietaInputSchema = z.object({
  ingredientes: z.array(IngredienteSchema).min(1).max(30),
  /** Custo operacional não alimentar (R$/cab/dia): mão de obra, máquinas, energia... */
  custoOperacionalCabDia: FiniteNumberSchema.min(0).default(0),
  /** GMD esperado (kg/cab/dia) para custo por kg de ganho. */
  gmdKgDia: FiniteNumberSchema.positive().optional(),
  /** Rendimento do ganho em carcaça (%) para o custo da @ produzida na fase. */
  rendimentoGanhoCarcacaPct: FiniteNumberSchema.gt(0).lte(100).optional(),
  /** Peso vivo médio (kg) para o CMS em % do PV. */
  pesoVivoMedioKg: FiniteNumberSchema.positive().optional(),
});
export type CalcularCustoDietaInput = z.input<typeof CalcularCustoDietaInputSchema>;

export const CalcularCustoDietaOutputSchema = z.object({
  consumoMOKgCabDia: z.number(),
  consumoMSKgCabDia: z.number(),
  msDietaPct: z.number(),
  cmsPctPv: z.number().nullable(),
  custoKgMO: z.number(),
  custoKgMS: z.number(),
  custoDietaCabDia: z.number(),
  custoTotalCabDia: z.number(),
  custoKgGanho: z.number().nullable(),
  custoArrobaProduzida: z.number().nullable(),
  participacao: z.array(z.object({ nome: z.string(), custoCabDia: z.number(), pctCusto: z.number(), pctMS: z.number() })),
});
export type CalcularCustoDietaOutput = z.infer<typeof CalcularCustoDietaOutputSchema>;

/**
 * Custo da dieta: R$/kg MO, R$/kg MS (R$/t MO ÷ 1000 ÷ %MS), R$/cab/dia, custo do kg de ganho
 * e da @ produzida na fase. Função pura.
 */
export function calcularCustoDieta(input: CalcularCustoDietaInput): CalcularCustoDietaOutput {
  const p = CalcularCustoDietaInputSchema.parse(input);
  const linhas = p.ingredientes.map((i) => ({
    nome: i.nome,
    kgMO: i.kgMOCabDia,
    kgMS: i.kgMOCabDia * (i.msPct / 100),
    custo: (i.precoTonMO / 1000) * i.kgMOCabDia,
  }));
  const kgMO = linhas.reduce((t, l) => t + l.kgMO, 0);
  const kgMS = linhas.reduce((t, l) => t + l.kgMS, 0);
  if (kgMO <= 0 || kgMS <= 0) throw new Error("A dieta precisa de consumo positivo.");
  const custoDieta = linhas.reduce((t, l) => t + l.custo, 0);
  const custoTotal = custoDieta + p.custoOperacionalCabDia;
  const custoKgGanho = p.gmdKgDia ? custoTotal / p.gmdKgDia : null;
  const arrobasDia =
    p.gmdKgDia && p.rendimentoGanhoCarcacaPct
      ? (p.gmdKgDia * (p.rendimentoGanhoCarcacaPct / 100)) / KG_CARCACA_POR_ARROBA
      : null;
  return {
    consumoMOKgCabDia: round(kgMO, 3),
    consumoMSKgCabDia: round(kgMS, 3),
    msDietaPct: round((kgMS / kgMO) * 100, 2),
    cmsPctPv: p.pesoVivoMedioKg ? round((kgMS / p.pesoVivoMedioKg) * 100, 3) : null,
    custoKgMO: round(custoDieta / kgMO, 4),
    custoKgMS: round(custoDieta / kgMS, 4),
    custoDietaCabDia: round(custoDieta, 2),
    custoTotalCabDia: round(custoTotal, 2),
    custoKgGanho: custoKgGanho === null ? null : round(custoKgGanho, 2),
    custoArrobaProduzida: arrobasDia ? round(custoTotal / arrobasDia, 2) : null,
    participacao: linhas
      .map((l) => ({
        nome: l.nome,
        custoCabDia: round(l.custo, 2),
        pctCusto: custoDieta > 0 ? round((l.custo / custoDieta) * 100, 2) : 0,
        pctMS: round((l.kgMS / kgMS) * 100, 2),
      }))
      .sort((a, b) => b.custoCabDia - a.custoCabDia),
  };
}

export const calcularCustoDietaTool = createTool({
  id: "calcularCustoDieta",
  description:
    "Calcula o custo da dieta a partir dos ingredientes (R$/t MO, %MS, kg MO/cab/dia): consumo de MO e MS, %MS da dieta, CMS em % do PV, R$/kg MO, R$/kg MS, R$/cab/dia (dieta + operacional), custo do kg de ganho e custo da @ produzida na fase, com a participação de cada ingrediente. Função pura.",
  inputSchema: CalcularCustoDietaInputSchema,
  outputSchema: CalcularCustoDietaOutputSchema,
  execute: async (inputData) => calcularCustoDieta(inputData),
});
