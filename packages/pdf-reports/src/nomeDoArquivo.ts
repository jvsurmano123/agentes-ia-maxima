import { z } from "zod";
import { dataIsoValida, VersaoDoDocumentoSchema } from "./esquemas.js";
import { TIPOS_DE_DOCUMENTO_PDF, type TipoDeDocumentoPdf } from "./politica.js";

export const NOME_ARQUIVO_PDF_REGEX = /^Max_[A-Za-z0-9]+_[A-Za-z0-9]+_\d{8}_v[1-9]\d*\.pdf$/;

export type EntradaNomeArquivoPdf = { tipo: TipoDeDocumentoPdf; organizacao: string; data: Date | string; versao: number };

const EntradaNomeArquivoPdfSchema = z.object({
  tipo: z.enum(TIPOS_DE_DOCUMENTO_PDF),
  organizacao: z.string().trim().min(1)
    .refine((v) => !/[\\/\0]|\.\./.test(v), "organização não pode conter barra, contrabarra, NUL ou '..'"),
  data: z.union([z.date(), z.string()]),
  versao: VersaoDoDocumentoSchema,
});

function formatarData(data: Date | string): string {
  if (typeof data === "string") {
    const iso = data.trim();
    if (!dataIsoValida(iso)) throw new Error(`data inválida: ${data} (use AAAA-MM-DD)`);
    return iso.replace(/-/g, "");
  }
  if (Number.isNaN(data.getTime())) throw new Error("data inválida");
  return data.toISOString().slice(0, 10).replace(/-/g, "");
}

function organizacaoEmAscii(organizacao: string): string {
  return organizacao
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((parte) => parte.charAt(0).toUpperCase() + parte.slice(1))
    .join("");
}

/** Nome canônico: `Max_{Tipo}_{Organizacao}_{AAAAMMDD}_v{n}.pdf`, ASCII, sem espaços nem traversal. */
export function gerarNomeArquivoPdf(entrada: EntradaNomeArquivoPdf): string {
  const { tipo, organizacao, data, versao } = EntradaNomeArquivoPdfSchema.parse(entrada);
  const org = organizacaoEmAscii(organizacao);
  if (!org) throw new Error("organização precisa conter ao menos uma letra ou número");
  const nome = `Max_${tipo}_${org}_${formatarData(data)}_v${versao}.pdf`;
  if (!NOME_ARQUIVO_PDF_REGEX.test(nome)) throw new Error(`nome de arquivo inválido: ${nome}`);
  return nome;
}
