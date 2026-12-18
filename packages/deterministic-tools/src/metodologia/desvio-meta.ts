import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { FiniteNumberSchema, round } from "../utils.js";

const ItemDesvioSchema = z.object({
  indicador: z.string().trim().min(2).max(80),
  realizado: FiniteNumberSchema,
  meta: FiniteNumberSchema,
  sentido: z.enum(["maior_melhor", "menor_melhor", "alvo"]),
  /** Tolerância combinada caso a caso com a fazenda. Sem tolerância: qualquer piora é "fora". */
  tolerancia: z
    .object({ tipo: z.enum(["percentual", "absoluta"]), valor: FiniteNumberSchema.min(0) })
    .optional(),
  unidade: z.string().trim().max(32).optional(),
});

export const AvaliarDesvioMetaInputSchema = z.object({
  itens: z.array(ItemDesvioSchema).min(1).max(60),
});
export type AvaliarDesvioMetaInput = z.input<typeof AvaliarDesvioMetaInputSchema>;

export const SituacaoMetaSchema = z.enum(["ok", "atencao", "fora"]);
export type SituacaoMeta = z.infer<typeof SituacaoMetaSchema>;

const ItemResultadoSchema = z.object({
  indicador: z.string(),
  realizado: z.number(),
  meta: z.number(),
  unidade: z.string().nullable(),
  desvio: z.number(),
  desvioPct: z.number().nullable(),
  /** ok = na meta ou melhor; atencao = pior, mas dentro da tolerância; fora = pior além da tolerância. */
  situacao: SituacaoMetaSchema,
  cobrar: z.boolean(),
});

export const AvaliarDesvioMetaOutputSchema = z.object({
  itens: z.array(ItemResultadoSchema),
  fora: z.array(z.string()),
  atencao: z.array(z.string()),
  /** Itens fora da tolerância, do maior para o menor desvio percentual (o que mais dói primeiro). */
  prioridade: z.array(z.string()),
});
export type AvaliarDesvioMetaOutput = z.infer<typeof AvaliarDesvioMetaOutputSchema>;

/**
 * Check do PDCA: compara realizado × meta respeitando o SENTIDO do indicador (GMD maior é
 * melhor; custo da @ menor é melhor; CMS tem alvo) e a TOLERÂNCIA combinada caso a caso
 * (justiça na cobrança: desvio dentro da tolerância não se cobra). Função pura.
 */
export function avaliarDesvioMeta(input: AvaliarDesvioMetaInput): AvaliarDesvioMetaOutput {
  const p = AvaliarDesvioMetaInputSchema.parse(input);
  const itens = p.itens.map((i) => {
    // Decide pelos desvios arredondados (os mesmos números mostrados): sem ruído de ponto flutuante.
    const desvio = round(i.realizado - i.meta, 4);
    const desvioPct = i.meta === 0 ? null : round((desvio / Math.abs(i.meta)) * 100, 2);
    // Quanto o realizado está PIOR que a meta (0 se igual ou melhor).
    const piora =
      i.sentido === "maior_melhor" ? Math.max(0, -desvio) : i.sentido === "menor_melhor" ? Math.max(0, desvio) : Math.abs(desvio);
    const pioraPct = i.meta === 0 ? (piora > 0 ? Number.POSITIVE_INFINITY : 0) : round((piora / Math.abs(i.meta)) * 100, 2);
    let situacao: SituacaoMeta;
    if (piora === 0) situacao = "ok";
    else if (!i.tolerancia) situacao = "fora";
    else {
      const dentro = i.tolerancia.tipo === "percentual" ? pioraPct <= i.tolerancia.valor : piora <= i.tolerancia.valor;
      situacao = dentro ? (i.sentido === "alvo" ? "ok" : "atencao") : "fora";
    }
    return {
      indicador: i.indicador,
      realizado: i.realizado,
      meta: i.meta,
      unidade: i.unidade ?? null,
      desvio,
      desvioPct,
      situacao,
      cobrar: situacao === "fora",
      pioraPct,
    };
  });
  const fora = itens.filter((i) => i.situacao === "fora");
  return {
    itens: itens.map(({ pioraPct: _pioraPct, ...resto }) => resto),
    fora: fora.map((i) => i.indicador),
    atencao: itens.filter((i) => i.situacao === "atencao").map((i) => i.indicador),
    prioridade: [...fora].sort((a, b) => b.pioraPct - a.pioraPct).map((i) => i.indicador),
  };
}

export const avaliarDesvioMetaTool = createTool({
  id: "avaliarDesvioMeta",
  description:
    "Check do PDCA: compara realizado × meta da fazenda para um ou mais indicadores, respeitando o sentido (maior é melhor, menor é melhor, alvo) e a tolerância combinada caso a caso. Devolve desvio, situação (ok/atenção/fora), o que cobrar e a ordem de prioridade (o que mais dói primeiro). Função pura.",
  inputSchema: AvaliarDesvioMetaInputSchema,
  outputSchema: AvaliarDesvioMetaOutputSchema,
  execute: async (inputData) => avaliarDesvioMeta(inputData),
});
