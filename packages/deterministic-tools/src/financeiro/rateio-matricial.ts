import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { FiniteNumberSchema, round } from "../utils.js";

export const CriterioRateioSchema = z.object({
  centroCustoCodigo: z.string().min(1),
  centroCustoNome: z.string().min(1),
  percentual: FiniteNumberSchema.gt(0).lte(100),
});
export type CriterioRateio = z.infer<typeof CriterioRateioSchema>;

export const RatearPlanoMatricialInputSchema = z
  .object({
    valorTotalReais: FiniteNumberSchema.nonnegative(),
    contaGerencialCodigo: z.string().min(1),
    contaGerencialNome: z.string().min(1),
    criteriosRateio: z.array(CriterioRateioSchema).min(1),
  })
  .superRefine((value, ctx) => {
    const somaPercentuais = value.criteriosRateio.reduce(
      (acc, criterio) => acc + criterio.percentual,
      0,
    );
    if (Math.abs(somaPercentuais - 100) > 0.01) {
      ctx.addIssue({
        code: "custom",
        path: ["criteriosRateio"],
        message: `A soma dos percentuais de rateio deve ser 100% (tolerância 0,01%). Recebido: ${round(somaPercentuais, 4)}%`,
      });
    }
  });
export type RatearPlanoMatricialInput = z.input<
  typeof RatearPlanoMatricialInputSchema
>;

export const DistribuicaoRateioSchema = z.object({
  centroCustoCodigo: z.string(),
  centroCustoNome: z.string(),
  percentual: z.number(),
  valorReais: z.number(),
  valorCentavos: z.number().int(),
});
export type DistribuicaoRateio = z.infer<typeof DistribuicaoRateioSchema>;

export const RatearPlanoMatricialOutputSchema = z.object({
  contaGerencialCodigo: z.string(),
  contaGerencialNome: z.string(),
  valorTotalReais: z.number(),
  totalDistribuidoReais: z.number(),
  distribuicoes: z.array(DistribuicaoRateioSchema),
});
export type RatearPlanoMatricialOutput = z.infer<
  typeof RatearPlanoMatricialOutputSchema
>;

/**
 * Rateia um valor total entre centros de custo segundo percentuais que somam
 * 100% (tolerância de 0,01%). Usa o método dos maiores restos em centavos para
 * garantir que a soma das distribuições seja exatamente igual ao valor total,
 * sem deriva de arredondamento.
 *
 * Função pura e agnóstica à origem dos dados.
 */
export function ratearPlanoMatricial(
  input: RatearPlanoMatricialInput,
): RatearPlanoMatricialOutput {
  const parsed = RatearPlanoMatricialInputSchema.parse(input);
  const totalCents = Math.round(parsed.valorTotalReais * 100);
  const somaPercentuais = parsed.criteriosRateio.reduce(
    (acc, criterio) => acc + criterio.percentual,
    0,
  );

  const brutos = parsed.criteriosRateio.map((criterio, index) => {
    const exato = totalCents * (criterio.percentual / somaPercentuais);
    const piso = Math.floor(exato);
    return {
      index,
      criterio,
      piso,
      resto: exato - piso,
    };
  });

  const centavosBase = brutos.reduce((acc, item) => acc + item.piso, 0);
  let centavosRestantes = totalCents - centavosBase;

  // Maiores restos primeiro; empate decidido pelo índice original (estável).
  const ordenados = [...brutos].sort((a, b) => {
    if (b.resto !== a.resto) return b.resto - a.resto;
    return a.index - b.index;
  });

  const centavosPorIndice = new Map<number, number>(
    brutos.map((item) => [item.index, item.piso]),
  );

  for (const item of ordenados) {
    if (centavosRestantes <= 0) break;
    const atual = centavosPorIndice.get(item.index) ?? 0;
    centavosPorIndice.set(item.index, atual + 1);
    centavosRestantes -= 1;
  }

  // Salvaguarda numérica para casos extremos de ponto flutuante.
  if (centavosRestantes > 0) {
    const primeiro = ordenados[0];
    if (primeiro) {
      const atual = centavosPorIndice.get(primeiro.index) ?? 0;
      centavosPorIndice.set(primeiro.index, atual + centavosRestantes);
      centavosRestantes = 0;
    }
  }

  const distribuicoes: DistribuicaoRateio[] = brutos.map((item) => {
    const valorCentavos = centavosPorIndice.get(item.index) ?? 0;
    return {
      centroCustoCodigo: item.criterio.centroCustoCodigo,
      centroCustoNome: item.criterio.centroCustoNome,
      percentual: item.criterio.percentual,
      valorReais: valorCentavos / 100,
      valorCentavos,
    };
  });

  const totalDistribuidoCentavos = distribuicoes.reduce(
    (acc, item) => acc + item.valorCentavos,
    0,
  );

  return {
    contaGerencialCodigo: parsed.contaGerencialCodigo,
    contaGerencialNome: parsed.contaGerencialNome,
    valorTotalReais: round(parsed.valorTotalReais, 2),
    totalDistribuidoReais: totalDistribuidoCentavos / 100,
    distribuicoes,
  };
}

export const ratearPlanoMatricialTool = createTool({
  id: "ratearPlanoMatricial",
  description:
    "Rateia um valor entre centros de custo por percentuais que somam 100%, com distribuição exata em centavos (método dos maiores restos) ligada a uma conta gerencial. Função pura, agnóstica à origem dos dados.",
  inputSchema: RatearPlanoMatricialInputSchema,
  outputSchema: RatearPlanoMatricialOutputSchema,
  execute: async (inputData) => ratearPlanoMatricial(inputData),
});
