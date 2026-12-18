import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { FiniteNumberSchema, round } from "../utils.js";

export const ItemPrevistoOcorridoInputSchema = z.object({
  codigo: z.string().min(1),
  nome: z.string().min(1),
  previstoReais: FiniteNumberSchema,
  ocorridoReais: FiniteNumberSchema,
});
export type ItemPrevistoOcorridoInput = z.infer<
  typeof ItemPrevistoOcorridoInputSchema
>;

export const CompararPrevistoOcorridoInputSchema = z.object({
  itens: z.array(ItemPrevistoOcorridoInputSchema).min(1),
  /** Tolerância combinada (%), da Ficha da Organização. Não informada = zero (toda diferença em alerta). */
  limiarAlertaPct: FiniteNumberSchema.nonnegative().optional(),
});
export type CompararPrevistoOcorridoInput = z.input<
  typeof CompararPrevistoOcorridoInputSchema
>;

export const ItemComparacaoPrevistoOcorridoSchema = z.object({
  codigo: z.string(),
  nome: z.string(),
  previstoReais: z.number(),
  ocorridoReais: z.number(),
  desvioReais: z.number(),
  desvioPct: z.number(),
  emAlerta: z.boolean(),
});
export type ItemComparacaoPrevistoOcorrido = z.infer<
  typeof ItemComparacaoPrevistoOcorridoSchema
>;

export const CompararPrevistoOcorridoOutputSchema = z.object({
  itens: z.array(ItemComparacaoPrevistoOcorridoSchema),
  totalPrevisto: z.number(),
  totalOcorrido: z.number(),
  desvioReais: z.number(),
  desvioPct: z.number(),
  itensEmAlerta: z.array(ItemComparacaoPrevistoOcorridoSchema),
  quantidadeItensEmAlerta: z.number().int(),
});
export type CompararPrevistoOcorridoOutput = z.infer<
  typeof CompararPrevistoOcorridoOutputSchema
>;

function calcularDesvioPct(previsto: number, ocorrido: number): number {
  const desvio = ocorrido - previsto;
  if (previsto === 0) {
    if (ocorrido === 0) return 0;
    return desvio > 0 ? 100 : -100;
  }
  return (desvio / previsto) * 100;
}

/**
 * Compara valores previstos e ocorridos por item e consolidados, sinalizando
 * itens cujo desvio percentual absoluto ultrapassa o limiar configurado.
 * Função pura e agnóstica à origem dos dados.
 */
export function compararPrevistoOcorrido(
  input: CompararPrevistoOcorridoInput,
): CompararPrevistoOcorridoOutput {
  const parsed = CompararPrevistoOcorridoInputSchema.parse(input);

  const itens: ItemComparacaoPrevistoOcorrido[] = parsed.itens.map((item) => {
    const desvioReais = item.ocorridoReais - item.previstoReais;
    // Alerta pelo desvio arredondado (o mesmo número mostrado): sem ruído de ponto flutuante.
    const desvioPct = round(calcularDesvioPct(item.previstoReais, item.ocorridoReais), 2);
    const emAlerta = Math.abs(desvioPct) > (parsed.limiarAlertaPct ?? 0);
    return {
      codigo: item.codigo,
      nome: item.nome,
      previstoReais: round(item.previstoReais, 2),
      ocorridoReais: round(item.ocorridoReais, 2),
      desvioReais: round(desvioReais, 2),
      desvioPct: round(desvioPct, 2),
      emAlerta,
    };
  });

  const totalPrevisto = parsed.itens.reduce(
    (acc, item) => acc + item.previstoReais,
    0,
  );
  const totalOcorrido = parsed.itens.reduce(
    (acc, item) => acc + item.ocorridoReais,
    0,
  );
  const desvioReais = totalOcorrido - totalPrevisto;
  const desvioPct = calcularDesvioPct(totalPrevisto, totalOcorrido);
  const itensEmAlerta = itens.filter((item) => item.emAlerta);

  return {
    itens,
    totalPrevisto: round(totalPrevisto, 2),
    totalOcorrido: round(totalOcorrido, 2),
    desvioReais: round(desvioReais, 2),
    desvioPct: round(desvioPct, 2),
    itensEmAlerta,
    quantidadeItensEmAlerta: itensEmAlerta.length,
  };
}

export const compararPrevistoOcorridoTool = createTool({
  id: "compararPrevistoOcorrido",
  description:
    "Compara previsto versus ocorrido por item e consolidado, calculando desvios em reais e percentual e listando itens acima do limiar de alerta. O limiar é a tolerância da Ficha da Organização (não existe tolerância universal); não informado = zero, toda diferença entra em alerta. Função pura, agnóstica à origem dos dados.",
  inputSchema: CompararPrevistoOcorridoInputSchema,
  outputSchema: CompararPrevistoOcorridoOutputSchema,
  execute: async (inputData) => compararPrevistoOcorrido(inputData),
});
