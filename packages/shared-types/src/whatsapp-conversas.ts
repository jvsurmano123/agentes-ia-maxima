import { z } from "zod";
import { SessionRiskProfileSchema } from "./channel.js";
import {
  PlaygroundChannelSchema,
  PlaygroundEventoGravadoSchema,
  PlaygroundSimulateResponseSchema,
} from "./studio.js";

export const WhatsappDirecaoMensagemSchema = z.enum([
  "inbound",
  "outbound_agente",
  "outbound_operador",
  "outbound_rotina",
]);
export type WhatsappDirecaoMensagem = z.infer<typeof WhatsappDirecaoMensagemSchema>;

export const WhatsappStatusEntregaSchema = z.enum([
  "recebida",
  "enviada",
  "falha",
  "nao_enviada",
]);
export type WhatsappStatusEntrega = z.infer<typeof WhatsappStatusEntregaSchema>;

export const WhatsappStatusExecucaoSchema = z.enum([
  "respondido",
  "negado",
  "desambiguacao",
  "bloqueado",
  "nao_autorizado",
  "aguardando_aprovacao",
  "erro",
]);
export type WhatsappStatusExecucao = z.infer<typeof WhatsappStatusExecucaoSchema>;

export const WhatsappMidiaResumoSchema = z.object({
  kind: z.enum(["audio", "image", "document"]),
  mimeType: z.string(),
  filename: z.string().optional(),
  caption: z.string().optional(),
  summary: z.string().optional(),
});
export type WhatsappMidiaResumo = z.infer<typeof WhatsappMidiaResumoSchema>;

export const WhatsappConversaResumoSchema = z.object({
  id: z.string().uuid(),
  organizationId: z.string().uuid(),
  sessionName: z.string(),
  chatId: z.string(),
  canal: PlaygroundChannelSchema,
  titulo: z.string(),
  contatoTelefone: z.string().nullable(),
  contatoNome: z.string().nullable(),
  usuarioId: z.string().uuid().nullable(),
  grupoId: z.string().uuid().nullable(),
  riskProfile: SessionRiskProfileSchema,
  totalMensagens: z.number().int().nonnegative(),
  totalTurnosAgente: z.number().int().nonnegative(),
  totalErros: z.number().int().nonnegative(),
  totalGuardrails: z.number().int().nonnegative(),
  ultimaMensagemPreview: z.string().nullable(),
  ultimoStatus: z.string().nullable(),
  ultimoAgenteId: z.string().nullable(),
  agentePausado: z.boolean(),
  observacoesOperador: z.string().nullable(),
  criadoEm: z.string(),
  atualizadoEm: z.string(),
});
export type WhatsappConversaResumo = z.infer<typeof WhatsappConversaResumoSchema>;

export const WhatsappMensagemSalvaSchema = z.object({
  id: z.string().uuid(),
  conversaId: z.string().uuid(),
  ordem: z.number().int().positive(),
  direcao: WhatsappDirecaoMensagemSchema,
  providerMessageId: z.string().nullable(),
  correlationId: z.string().nullable(),
  remetenteTelefone: z.string().nullable(),
  remetenteNome: z.string().nullable(),
  remetenteUsuarioId: z.string().uuid().nullable(),
  texto: z.string(),
  textoTranscrito: z.string().nullable(),
  midia: WhatsappMidiaResumoSchema.nullable(),
  statusExecucao: z.string().nullable(),
  statusEntrega: WhatsappStatusEntregaSchema.nullable(),
  erroEntrega: z.string().nullable(),
  agenteId: z.string().nullable(),
  modeloUsado: z.string().nullable(),
  latenciaMs: z.number().int().nonnegative().nullable(),
  raioX: PlaygroundSimulateResponseSchema.nullable(),
  eventos: z.array(PlaygroundEventoGravadoSchema),
  enviadoEm: z.string(),
});
export type WhatsappMensagemSalva = z.infer<typeof WhatsappMensagemSalvaSchema>;

export const WhatsappConversaDetalheSchema = WhatsappConversaResumoSchema.extend({
  mensagens: z.array(WhatsappMensagemSalvaSchema),
});
export type WhatsappConversaDetalhe = z.infer<typeof WhatsappConversaDetalheSchema>;

export const WhatsappConversasMetricasSchema = z.object({
  totalConversas: z.number().int().nonnegative(),
  totalMensagens: z.number().int().nonnegative(),
  totalTurnosAgente: z.number().int().nonnegative(),
  totalErros: z.number().int().nonnegative(),
  totalGuardrails: z.number().int().nonnegative(),
  totalPausadas: z.number().int().nonnegative(),
  latenciaMediaMs: z.number().int().nonnegative().nullable(),
  taxaEntregaPct: z.number().min(0).max(100).nullable(),
});
export type WhatsappConversasMetricas = z.infer<typeof WhatsappConversasMetricasSchema>;

export const WhatsappConversasListResponseSchema = z.object({
  conversas: z.array(WhatsappConversaResumoSchema),
  total: z.number().int().nonnegative(),
  metricas: WhatsappConversasMetricasSchema,
});
export type WhatsappConversasListResponse = z.infer<typeof WhatsappConversasListResponseSchema>;

export const AtualizarWhatsappConversaRequestSchema = z
  .object({
    agentePausado: z.boolean().optional(),
    observacoesOperador: z.string().trim().max(4000).nullable().optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, {
    message: "Informe ao menos um campo para atualizar.",
  });
export type AtualizarWhatsappConversaRequest = z.input<typeof AtualizarWhatsappConversaRequestSchema>;

export const ResponderWhatsappConversaRequestSchema = z.object({
  texto: z.string().trim().min(1, "Informe a mensagem.").max(4000),
});
export type ResponderWhatsappConversaRequest = z.input<typeof ResponderWhatsappConversaRequestSchema>;
