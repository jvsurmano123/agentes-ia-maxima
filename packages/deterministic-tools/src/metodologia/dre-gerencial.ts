import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { FiniteNumberSchema, round } from "../utils.js";

const ValorSchema = FiniteNumberSchema.min(0);

const LinhaSchema = z.object({
  grupo: z.string().trim().min(2).max(80),
  valor: ValorSchema,
});

export const CalcularDreGerencialInputSchema = z.object({
  /** Receita operacional bruta (ROB). */
  receitaBruta: ValorSchema,
  /** Impostos sobre a receita (ex.: Funrural, Fundeinfra). */
  impostosSobreReceita: z.array(LinhaSchema).default([]),
  /** Grupos do CPV (compra de animais, nutrição, mão de obra, medicamentos, pastagem, máquinas, frete...). */
  cpv: z.array(LinhaSchema).min(1),
  despesasAdministrativas: z.array(LinhaSchema).default([]),
  depreciacaoAmortizacao: ValorSchema.default(0),
  receitasFinanceiras: ValorSchema.default(0),
  despesasFinanceiras: ValorSchema.default(0),
  impostoRenda: ValorSchema.default(0),
  /** Área útil (ha) para o lucro por hectare. */
  areaHa: FiniteNumberSchema.positive().optional(),
  /** @ produzidas no período (para CPV por @). */
  arrobasProduzidas: FiniteNumberSchema.positive().optional(),
});
export type CalcularDreGerencialInput = z.input<typeof CalcularDreGerencialInputSchema>;

const GrupoSaidaSchema = z.object({ grupo: z.string(), valor: z.number(), pctRol: z.number().nullable() });

export const CalcularDreGerencialOutputSchema = z.object({
  receitaBruta: z.number(),
  impostos: z.number(),
  receitaLiquida: z.number(),
  cpvTotal: z.number(),
  cpvPorGrupo: z.array(GrupoSaidaSchema),
  lucroBruto: z.number(),
  margemBrutaPct: z.number().nullable(),
  despesasAdministrativas: z.number(),
  ebitda: z.number(),
  margemEbitdaPct: z.number().nullable(),
  ebit: z.number(),
  resultadoFinanceiro: z.number(),
  lair: z.number(),
  lucroLiquido: z.number(),
  margemLiquidaPct: z.number().nullable(),
  lucroPorHectare: z.number().nullable(),
  ebitdaPorHectare: z.number().nullable(),
  cpvPorArroba: z.number().nullable(),
});
export type CalcularDreGerencialOutput = z.infer<typeof CalcularDreGerencialOutputSchema>;

const soma = (linhas: ReadonlyArray<{ valor: number }>) => linhas.reduce((t, l) => t + l.valor, 0);
const pct = (v: number, base: number) => (base === 0 ? null : round((v / base) * 100, 2));

/**
 * DRE gerencial no padrão Máxima: ROB → impostos → ROL → CPV → lucro bruto → despesas
 * administrativas → EBITDA → D&A → EBIT → resultado financeiro → LAIR → IR → lucro líquido
 * → lucro por hectare. Serve tanto para o OCORRIDO quanto para o ORÇADO/RATEADO.
 */
export function calcularDreGerencial(input: CalcularDreGerencialInput): CalcularDreGerencialOutput {
  const p = CalcularDreGerencialInputSchema.parse(input);
  const impostos = soma(p.impostosSobreReceita);
  const rol = p.receitaBruta - impostos;
  const cpvTotal = soma(p.cpv);
  const lucroBruto = rol - cpvTotal;
  const adm = soma(p.despesasAdministrativas);
  const ebitda = lucroBruto - adm;
  const ebit = ebitda - p.depreciacaoAmortizacao;
  const resultadoFinanceiro = p.receitasFinanceiras - p.despesasFinanceiras;
  const lair = ebit + resultadoFinanceiro;
  const lucroLiquido = lair - p.impostoRenda;
  return {
    receitaBruta: round(p.receitaBruta, 2),
    impostos: round(impostos, 2),
    receitaLiquida: round(rol, 2),
    cpvTotal: round(cpvTotal, 2),
    cpvPorGrupo: [...p.cpv]
      .sort((a, b) => b.valor - a.valor)
      .map((l) => ({ grupo: l.grupo, valor: round(l.valor, 2), pctRol: pct(l.valor, rol) })),
    lucroBruto: round(lucroBruto, 2),
    margemBrutaPct: pct(lucroBruto, rol),
    despesasAdministrativas: round(adm, 2),
    ebitda: round(ebitda, 2),
    margemEbitdaPct: pct(ebitda, rol),
    ebit: round(ebit, 2),
    resultadoFinanceiro: round(resultadoFinanceiro, 2),
    lair: round(lair, 2),
    lucroLiquido: round(lucroLiquido, 2),
    margemLiquidaPct: pct(lucroLiquido, rol),
    lucroPorHectare: p.areaHa ? round(lucroLiquido / p.areaHa, 2) : null,
    ebitdaPorHectare: p.areaHa ? round(ebitda / p.areaHa, 2) : null,
    cpvPorArroba: p.arrobasProduzidas ? round(cpvTotal / p.arrobasProduzidas, 2) : null,
  };
}

export const calcularDreGerencialTool = createTool({
  id: "calcularDreGerencial",
  description:
    "Monta a DRE gerencial no padrão Máxima (ROB → impostos → ROL → CPV por grupo → lucro bruto → despesas administrativas → EBITDA → D&A → EBIT → resultado financeiro → LAIR → IR → lucro líquido), com margens, lucro e EBITDA por hectare e CPV por @. Serve para ocorrido, orçado e rateado. Função pura.",
  inputSchema: CalcularDreGerencialInputSchema,
  outputSchema: CalcularDreGerencialOutputSchema,
  execute: async (inputData) => calcularDreGerencial(inputData),
});
