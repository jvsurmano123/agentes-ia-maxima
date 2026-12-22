import { z } from "zod";
import { DataIsoSchema, NumeroComOrigemSchema, OrigemDoNumeroSchema, VersaoDoDocumentoSchema, dataIsoValida } from "../esquemas.js";
import { dadoSensivelEm, limparTexto } from "./dado-sensivel.js";

/** Os limites mantêm o documento em 2 páginas mesmo com tudo preenchido. */
const texto = (maximo: number) => z.string().trim().min(1).max(maximo);
const origem = OrigemDoNumeroSchema.refine((o) => o.fonte.length <= 50, { path: ["fonte"], message: "use até 50 caracteres" });

/** Data e hora no fuso da Organização, sem conversão: AAAA-MM-DDTHH:MM. */
export const DataHoraLocalSchema = z.string().refine(
  (v) => /^.{10}T(?:[01]\d|2[0-3]):[0-5]\d$/.test(v) && dataIsoValida(v.slice(0, 10)),
  "use data e hora locais AAAA-MM-DDTHH:MM",
);

const Numero = NumeroComOrigemSchema
  .refine((n) => Math.abs(n.valor ?? 0) < 1e11, { path: ["valor"], message: "valor fora do limite do documento" })
  .refine((n) => (n.unidade?.length ?? 0) <= 16, { path: ["unidade"], message: "use até 16 caracteres" })
  .refine((n) => n.origem.fonte.length <= 50, { path: ["origem", "fonte"], message: "use até 50 caracteres" });

const afirmacao = (maximo: number) =>
  z.strictObject({ texto: texto(maximo), origem: origem.optional() })
    .refine((a) => a.origem !== undefined || !/\d/.test(a.texto), { path: ["origem"], message: "texto com número precisa de origem" });

function conferirTextos(valor: unknown, caminho: PropertyKey[], ctx: z.RefinementCtx): void {
  if (typeof valor === "string") {
    const tipo = dadoSensivelEm(valor);
    if (tipo) ctx.addIssue({ code: "custom", path: caminho, message: `não pode conter ${tipo}` });
    else if (!limparTexto(valor)) ctx.addIssue({ code: "custom", path: caminho, message: "texto sem conteúdo legível" });
  } else if (valor && typeof valor === "object") {
    for (const [chave, filho] of Object.entries(valor)) conferirTextos(filho, [...caminho, chave], ctx);
  }
}

/**
 * O que o PDF "Detalhes do pedido" mostra. Objetos fechados: não há campo para conta, CPF, Pix, telefone nem
 * código do pedido, e esses dados também são recusados dentro de qualquer texto.
 */
export const DetalhesDoPedidoSchema = z.strictObject({
  organizacao: texto(80),
  unidade: texto(60).optional(),
  versao: VersaoDoDocumentoSchema,
  assunto: texto(100),
  acao: texto(160),
  /** Ausente quando a ação não tem valor; origem `sem_acesso` quando tem e não foi possível ler. */
  valor: Numero.optional(),
  /** Só o nome de quem recebe. */
  destino: texto(80).optional(),
  /** Ausente quando o pedido nasceu de uma rotina. */
  solicitante: texto(80).optional(),
  processoDeOrigem: texto(80),
  abertoEm: DataHoraLocalSchema,
  motivo: afirmacao(220),
  limites: z.array(z.strictObject({
    indicador: texto(60), valor: Numero, meta: Numero.optional(), tolerancia: Numero.optional(),
  })).max(2),
  divergenciaDoAuditor: afirmacao(220).optional(),
  evidencias: z.array(z.strictObject({
    tipo: z.enum(["Cotação", "Cálculo", "Foto", "Documento"]), descricao: texto(100), data: DataIsoSchema, valor: Numero.optional(),
  })).max(3),
  riscoSeFizer: z.array(afirmacao(120)).max(2),
  riscoSeNaoFizer: z.array(afirmacao(120)).max(2),
  responsaveis: z.array(z.strictObject({ nome: texto(60), papel: texto(40) })).min(1).max(4),
  liberacoesNecessarias: z.number().int().min(1).max(2),
  liberacoesQueFaltam: z.number().int().min(1).max(2),
  /** Exigência além da quantidade, como uma pessoa da fazenda e uma da Máxima. */
  regraDeDecisao: texto(80).optional(),
  prazo: DataHoraLocalSchema,
  historico: z.array(z.strictObject({
    em: DataHoraLocalSchema, nome: texto(60), decisao: z.enum(["liberou", "negou"]), motivo: texto(80).optional(),
  })).max(3),
}).superRefine((dados, ctx) => {
  if (dados.liberacoesQueFaltam > dados.liberacoesNecessarias) {
    ctx.addIssue({ code: "custom", path: ["liberacoesQueFaltam"], message: "não pode passar das necessárias" });
  }
  conferirTextos(dados, [], ctx);
});
export type DetalhesDoPedido = z.input<typeof DetalhesDoPedidoSchema>;
