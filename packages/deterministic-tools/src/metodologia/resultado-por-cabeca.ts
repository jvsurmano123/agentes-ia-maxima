import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { FiniteNumberSchema, round } from "../utils.js";

const FaseCusteioSchema = z
  .object({
    nome: z.string().trim().min(2).max(60),
    /** Custeio médio da fase (R$/cab/mês). */
    custoCabMes: FiniteNumberSchema.min(0).optional(),
    meses: FiniteNumberSchema.positive().max(60).optional(),
    /** Custo total da fase por cabeça (ex.: confinamento já calculado). */
    custoTotalCab: FiniteNumberSchema.min(0).optional(),
  })
  .refine((f) => f.custoTotalCab !== undefined || (f.custoCabMes !== undefined && f.meses !== undefined), {
    message: "Cada fase precisa de custoTotalCab ou de custoCabMes + meses.",
  });

export const CalcularResultadoPorCabecaInputSchema = z.object({
  /** Preço de compra do animal (R$/cab), já com frete/comissão se for o caso. */
  precoCompraCab: FiniteNumberSchema.positive(),
  /** @ do animal na compra (equivalente carcaça), para R$/@ de compra, ágio e @ produzidas. */
  arrobasCompraCab: FiniteNumberSchema.positive().optional(),
  fases: z.array(FaseCusteioSchema).min(1).max(8),
  /** Mortalidade esperada no ciclo (%). */
  mortalidadePct: FiniteNumberSchema.min(0).lt(100).default(0),
  /** @ de carcaça na venda, por cabeça. */
  arrobasVendaCab: FiniteNumberSchema.positive(),
  /** Preço projetado de venda (R$/@). */
  precoArrobaVenda: FiniteNumberSchema.positive(),
  /** Preço atual do boi gordo (R$/@) para o ágio; padrão: precoArrobaVenda. */
  precoArrobaBoiGordoAtual: FiniteNumberSchema.positive().optional(),
});
export type CalcularResultadoPorCabecaInput = z.input<typeof CalcularResultadoPorCabecaInputSchema>;

export const CalcularResultadoPorCabecaOutputSchema = z.object({
  precoArrobaCompra: z.number().nullable(),
  agioPct: z.number().nullable(),
  custeioTotalCab: z.number(),
  mesesPermanencia: z.number(),
  custeioMedioCabMes: z.number().nullable(),
  custoFinalCab: z.number(),
  receitaVendaCab: z.number(),
  saldoCab: z.number(),
  saldoPct: z.number(),
  precoEquilibrioArroba: z.number(),
  arrobasProduzidasCab: z.number().nullable(),
  custoArrobaProduzida: z.number().nullable(),
  fases: z.array(z.object({ nome: z.string(), custoCab: z.number() })),
});
export type CalcularResultadoPorCabecaOutput = z.infer<typeof CalcularResultadoPorCabecaOutputSchema>;

/**
 * Análise de compra/venda por cabeça no padrão Máxima:
 * - Ágio = R$/@ compra ÷ R$/@ boi gordo − 1
 * - Custeio total = Σ fases (R$/cab/mês × meses, ou custo total da fase)
 * - Custo final = (preço de compra + custeio total) ÷ (1 − mortalidade)
 * - Venda = @ de venda × R$/@; Saldo = venda − custo final; Saldo % = saldo ÷ custo final
 * - Preço de equilíbrio = custo final ÷ @ de venda
 */
export function calcularResultadoPorCabeca(input: CalcularResultadoPorCabecaInput): CalcularResultadoPorCabecaOutput {
  const p = CalcularResultadoPorCabecaInputSchema.parse(input);
  const fases = p.fases.map((f) => ({
    nome: f.nome,
    custoCab: f.custoTotalCab ?? (f.custoCabMes ?? 0) * (f.meses ?? 0),
    meses: f.meses ?? 0,
  }));
  const custeioTotal = fases.reduce((t, f) => t + f.custoCab, 0);
  const meses = fases.reduce((t, f) => t + f.meses, 0);
  const custoFinal = (p.precoCompraCab + custeioTotal) / (1 - p.mortalidadePct / 100);
  const receita = p.arrobasVendaCab * p.precoArrobaVenda;
  const saldo = receita - custoFinal;
  const precoArrobaCompra = p.arrobasCompraCab ? p.precoCompraCab / p.arrobasCompraCab : null;
  const boiGordo = p.precoArrobaBoiGordoAtual ?? p.precoArrobaVenda;
  const arrobasProduzidas = p.arrobasCompraCab ? p.arrobasVendaCab - p.arrobasCompraCab : null;
  return {
    precoArrobaCompra: precoArrobaCompra === null ? null : round(precoArrobaCompra, 2),
    agioPct: precoArrobaCompra === null ? null : round((precoArrobaCompra / boiGordo - 1) * 100, 2),
    custeioTotalCab: round(custeioTotal, 2),
    mesesPermanencia: round(meses, 2),
    custeioMedioCabMes: meses > 0 ? round(custeioTotal / meses, 2) : null,
    custoFinalCab: round(custoFinal, 2),
    receitaVendaCab: round(receita, 2),
    saldoCab: round(saldo, 2),
    saldoPct: round((saldo / custoFinal) * 100, 2),
    precoEquilibrioArroba: round(custoFinal / p.arrobasVendaCab, 2),
    arrobasProduzidasCab: arrobasProduzidas === null ? null : round(arrobasProduzidas, 3),
    custoArrobaProduzida:
      arrobasProduzidas !== null && arrobasProduzidas > 0 ? round(custeioTotal / arrobasProduzidas, 2) : null,
    fases: fases.map((f) => ({ nome: f.nome, custoCab: round(f.custoCab, 2) })),
  };
}

export const calcularResultadoPorCabecaTool = createTool({
  id: "calcularResultadoPorCabeca",
  description:
    "Análise de compra/venda por cabeça no padrão Máxima: ágio (R$/@ compra ÷ R$/@ boi gordo − 1), custeio por fase, custo final ((compra + custeio) ÷ (1 − mortalidade)), receita, saldo R$/cab e %, preço de equilíbrio da @ e custo da @ produzida. Função pura.",
  inputSchema: CalcularResultadoPorCabecaInputSchema,
  outputSchema: CalcularResultadoPorCabecaOutputSchema,
  execute: async (inputData) => calcularResultadoPorCabeca(inputData),
});
