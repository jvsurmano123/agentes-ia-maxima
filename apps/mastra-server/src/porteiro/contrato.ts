import { DocumentoDeSaidaSchema, UrlDeMidiaPublicaSchema } from "@maxima/shared-types";
import { z } from "zod";

/** Classes de envio na ordem de prioridade da fila (ADR-0020 §3.7). */
export const CLASSES_DE_ENVIO = [
  "liberacao", "liberacao_relogio", "operador_manual", "aviso_sistema", "cobranca", "follow_up", "rotina",
] as const;
export type ClasseDeEnvio = (typeof CLASSES_DE_ENVIO)[number];

/** Limite de uma mensagem de texto na API do WhatsApp. O porteiro não divide nem corta texto. */
export const LIMITE_TEXTO_CANAL = 4096;

const id = z.string().uuid();
const naoVazio = z.string().regex(/\S/);
const DestinoSchema = z.discriminatedUnion("tipo", [
  /** `organizacaoDaPessoa`: quem é da Máxima mora em outra Organização. Ausente = a do pedido. */
  z.strictObject({ tipo: z.literal("pessoa"), usuarioId: id, organizacaoDaPessoa: id.optional() }),
  z.strictObject({ tipo: z.literal("grupo"), grupoId: id }),
  z.strictObject({ tipo: z.literal("conversa"), conversaId: id }),
  z.strictObject({ tipo: z.literal("teste"), sessionName: naoVazio, chatId: naoVazio }),
]);

export const PedidoDeEnvioSchema = z
  .strictObject({
    organizationId: id,
    classe: z.enum(CLASSES_DE_ENVIO),
    destino: DestinoSchema,
    conteudo: z.strictObject({
      texto: naoVazio.max(LIMITE_TEXTO_CANAL),
      mediaUrl: UrlDeMidiaPublicaSchema.optional(),
      /** Uma linha com o tema da mensagem. */
      assunto: naoVazio.max(160).optional(),
      /** Só na classe `liberacao`: vai em bytes e nunca é gravado. */
      documento: DocumentoDeSaidaSchema.optional(),
    }),
    /** Pessoas marcadas no grupo: o porteiro resolve os números e tira quem pediu para parar. */
    mencionados: z.array(id).max(20).optional(),
    /** Só ids, para achar de onde veio. Nunca texto, telefone ou código. */
    referencia: z.record(z.string(), z.unknown()).optional(),
    /** Depois disto nenhuma tentativa sai. Ausente = fim do dia na Organização. */
    valeAte: z.date().optional(),
    sensivel: z.boolean(),
    nivelMinimo: z.number().int().min(0).max(4),
    valorReais: z.number().optional(),
    chaveIdempotencia: naoVazio,
    origem: naoVazio,
    correlationId: naoVazio,
  })
  .refine(({ classe, origem }) => classe !== "operador_manual" || origem.startsWith("admin:"))
  .refine(({ classe, conteudo }) => !conteudo.documento || classe === "liberacao")
  .refine(({ classe, destino: { tipo } }) => classe === "operador_manual" || tipo === "pessoa" || tipo === "grupo");
export type PedidoDeEnvio = z.infer<typeof PedidoDeEnvioSchema>;

export type MotivoBloqueio =
  | "destino_invalido" | "destino_inativo" | "sem_permissao" | "sensivel_em_grupo" | "pessoa_pediu_parar"
  | "pessoa_pausou" | "freio_anti_defeito" | "conteudo_invalido" | "expirado";

export type DecisaoDoPorteiro =
  | { tipo: "enviar" } | { tipo: "duplicado"; decisaoOriginalId: string }
  | { tipo: "adiar"; ate: Date; motivo: "fora_do_horario" | "preferencia_pessoa" }
  | { tipo: "bloquear"; motivo: MotivoBloqueio };

/** Janela de envio em minutos do dia, no fuso da Organização: abre em `abre`, fecha em `fecha`. */
export type HorarioPermitido = { abre: number; fecha: number; fuso: string };
export const HORARIO_PADRAO: HorarioPermitido = { abre: 7 * 60, fecha: 19 * 60, fuso: "America/Sao_Paulo" };

/** Janela de quem pediu "só à tarde": das 12h ao fechamento, ou a última hora se a fazenda fecha antes das 13h. */
export const janelaDaTarde = (horario: HorarioPermitido): HorarioPermitido => ({
  ...horario,
  abre: Math.max(horario.abre, Math.min(12 * 60, horario.fecha - 60)),
});

/** Tudo que a decisão precisa saber, já carregado por quem chama. */
export interface ContextoDeEnvio {
  operadorAutenticado: boolean;
  /** Registro da mesma Organização e chave de idempotência. */
  registroAnterior:
    | { id: string; modo: "registrar" | "aplicar"; decisao: "enviar" | "bloquear" }
    | { id: string; modo: "registrar" | "aplicar"; decisao: "adiar"; adiadoDesde: Date }
    | null;
  /** `null` quando o destino não está cadastrado na Organização. `nivel` é o efetivo. */
  destino:
    | { tipo: "pessoa"; ativo: boolean; temNumero: boolean; nivel: number }
    | { tipo: "grupo" | "conversa" | "teste"; ativo: boolean }
    | null;
  /** O chat que vai receber é um grupo? Vem de `ehChatDeGrupo(chatId)`, para todo tipo de destino. */
  chatEhGrupo: boolean;
  preferencia: { paradoEm: Date | null; pausadoAte: Date | null; soTarde: boolean } | null;
  horario: HorarioPermitido;
  /** Mensagens ativas já enviadas pela mesma origem ao mesmo destino na última hora. */
  enviosNaUltimaHora: number;
}
