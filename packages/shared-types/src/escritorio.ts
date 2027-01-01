/**
 * Escritório 3D (`GET /api/admin/organizacoes/:orgId/escritorio`): o que os agentes fazem agora e o que
 * fizeram há pouco, em formato enxuto. Todo texto já sai do servidor mascarado e cortado.
 */
import { z } from "zod";
import { PlaygroundChannelSchema, PlaygroundStreamStageSchema } from "./studio.js";

/** Tamanho máximo do que um agente disse ao outro, no evento ao vivo e no histórico. */
export const MAX_FALA_ENTRE_AGENTES = 280;

export const EscritorioDadoSchema = z.object({
  campo: z.string(),
  valor: z.string(),
});
export type EscritorioDado = z.infer<typeof EscritorioDadoSchema>;

const comTempo = {
  /** Milissegundos desde o início do atendimento. */ t: z.number().int().nonnegative(),
};

export const EscritorioEventoSchema = z.discriminatedUnion("tipo", [
  /** O Max decidiu quem atende. */
  z.object({
    ...comTempo,
    tipo: z.literal("rota"),
    diretorId: z.string().nullable(),
    especialistaId: z.string().nullable(),
    arquiteto: z.boolean(),
  }),
  /** Um agente começou (`inicio`) ou entregou (`fim`) a parte dele. `de`/`para` só quando um agente chamou o outro. */
  z.object({
    ...comTempo,
    tipo: z.literal("agente"),
    agenteId: z.string(),
    fase: z.enum(["inicio", "fim"]),
    /** Quem chamou este agente. */
    de: z.string().nullable(),
    /** No início, o pedido recebido; no fim, a resposta entregue. */
    texto: z.string().nullable(),
  }),
  z.object({
    ...comTempo,
    tipo: z.literal("ferramenta"),
    id: z.string(),
    agenteId: z.string(),
    ferramenta: z.string(),
    classe: z.enum(["deterministica", "externa"]),
    enviados: z.array(EscritorioDadoSchema),
  }),
  z.object({
    ...comTempo,
    tipo: z.literal("ferramenta_fim"),
    id: z.string(),
    erro: z.boolean(),
    recebidos: z.array(EscritorioDadoSchema),
    duracaoMs: z.number().nonnegative(),
  }),
  z.object({
    ...comTempo,
    tipo: z.literal("trava"),
    agenteId: z.string(),
    motivo: z.string(),
  }),
  z.object({
    ...comTempo,
    tipo: z.literal("etapa"),
    etapa: PlaygroundStreamStageSchema,
    estado: z.enum(["running", "done"]),
  }),
]);
export type EscritorioEvento = z.infer<typeof EscritorioEventoSchema>;

export const EscritorioEstadoSchema = z.enum(["em_andamento", "concluido", "erro", "bloqueado", "aguardando_aprovacao"]);
export type EscritorioEstado = z.infer<typeof EscritorioEstadoSchema>;

export const EscritorioAtendimentoSchema = z.object({
  /** `correlationId` do atendimento no WhatsApp ou id do turno do Playground. */
  id: z.string(),
  origem: z.enum(["whatsapp", "playground"]),
  canal: PlaygroundChannelSchema,
  solicitante: z.string(),
  pedido: z.string(),
  resposta: z.string().nullable(),
  estado: EscritorioEstadoSchema,
  iniciadoEm: z.string(),
  duracaoMs: z.number().nonnegative().nullable(),
  /** Agente que assinou a resposta. */
  agenteId: z.string().nullable(),
  eventos: z.array(EscritorioEventoSchema),
});
export type EscritorioAtendimento = z.infer<typeof EscritorioAtendimentoSchema>;

export const EscritorioRotinaSchema = z.object({
  id: z.string(),
  agenteId: z.string(),
  nome: z.string(),
  modo: z.enum(["simulacao", "real"]),
  status: z.enum(["reservada", "concluida", "simulada", "falhou", "interrompida"]),
  envios: z.number().int().nonnegative(),
  iniciadaEm: z.string(),
  finalizadaEm: z.string().nullable(),
});
export type EscritorioRotina = z.infer<typeof EscritorioRotinaSchema>;

export const EscritorioAprovacaoSchema = z.object({
  id: z.string(),
  agenteId: z.string(),
  resumo: z.string(),
  criadaEm: z.string(),
});
export type EscritorioAprovacao = z.infer<typeof EscritorioAprovacaoSchema>;

export const EscritorioResponseSchema = z.object({
  geradoEm: z.string(),
  /** Do mais antigo ao mais novo. */
  atendimentos: z.array(EscritorioAtendimentoSchema),
  rotinas: z.array(EscritorioRotinaSchema),
  /** Telas Vermelhas pendentes: agente parado à espera de uma pessoa. */
  aprovacoes: z.array(EscritorioAprovacaoSchema),
});
export type EscritorioResponse = z.infer<typeof EscritorioResponseSchema>;
