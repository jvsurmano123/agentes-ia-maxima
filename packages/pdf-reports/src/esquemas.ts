import { z } from "zod";

export const ORIGENS_DO_NUMERO = ["ferramenta_externa", "ferramenta_deterministica", "ficha_organizacao", "informado_pessoa", "sem_acesso"] as const;
export type OrigemDoNumeroTipo = (typeof ORIGENS_DO_NUMERO)[number];

const TextoNaoVazio = z.string().trim().min(1);
const DataIsoSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "use o formato AAAA-MM-DD");
const EMOJI = /\p{Extended_Pictographic}/u;

export const VersaoDoDocumentoSchema = z.number().int().min(1);
export const rotuloDaVersao = (versao: number): string => `v${VersaoDoDocumentoSchema.parse(versao)}`;

export const OrigemDoNumeroSchema = z.object({ tipo: z.enum(ORIGENS_DO_NUMERO), fonte: TextoNaoVazio, data: DataIsoSchema.optional() });
export type OrigemDoNumero = z.infer<typeof OrigemDoNumeroSchema>;

/** Todo número precisa de origem; `sem_acesso` representa ausência de dado (valor null, nunca estimado). */
export const NumeroComOrigemSchema = z.object({
  valor: z.number().finite().nullable(),
  unidade: TextoNaoVazio.optional(),
  origem: OrigemDoNumeroSchema,
}).superRefine((n, ctx) => {
  if (n.origem.tipo === "sem_acesso" && n.valor !== null) {
    ctx.addIssue({ code: "custom", path: ["valor"], message: "'sem_acesso' não pode carregar número; deixe valor null" });
  }
  if (n.origem.tipo !== "sem_acesso" && n.valor === null) {
    ctx.addIssue({ code: "custom", path: ["valor"], message: "informe o valor numérico ou use origem sem_acesso" });
  }
});
export type NumeroComOrigem = z.infer<typeof NumeroComOrigemSchema>;

export const CATEGORIAS_COR_STATUS = ["verde", "amarelo", "vermelho", "neutro"] as const;
export type CategoriaCorStatus = (typeof CATEGORIAS_COR_STATUS)[number];

/** Status sempre com palavra legível e categoria de cor; nunca só cor, nunca emoji. */
export const SeloDeStatusSchema = z.object({
  palavra: z.string().trim().min(2, "use uma palavra legível")
    .refine((v) => /\p{L}/u.test(v), "use uma palavra legível")
    .refine((v) => !EMOJI.test(v), "status não usa emoji"),
  cor: z.enum(CATEGORIAS_COR_STATUS),
});
export type SeloDeStatus = z.infer<typeof SeloDeStatusSchema>;

export const MetadadosDoDocumentoPdfSchema = z.object({
  organizacao: TextoNaoVazio,
  data: DataIsoSchema,
  versao: VersaoDoDocumentoSchema,
  autor: TextoNaoVazio,
  status: SeloDeStatusSchema.optional(),
});
export type MetadadosDoDocumentoPdf = z.infer<typeof MetadadosDoDocumentoPdfSchema>;
