import { z } from "zod";

export const SessionRiskProfileSchema = z.enum(["internal", "farm", "commercial"]);
export type SessionRiskProfile = z.infer<typeof SessionRiskProfileSchema>;

export const InboundMediaSchema = z.object({
  kind: z.enum(["audio", "image", "document"]),
  mimeType: z.string(),
  url: z.string().optional(),
  base64: z.string().optional(),
  filename: z.string().optional(),
  caption: z.string().optional(),
  /** Identificador de mensagem/chave do provedor para download sob demanda (ex.: Evolution API). */
  mediaMessageId: z.string().optional(),
});
export type InboundMedia = z.infer<typeof InboundMediaSchema>;

export const InboundChannelMessageSchema = z.object({
  messageId: z.string().min(1),
  sessionId: z.string().min(1),
  riskProfile: SessionRiskProfileSchema,
  chatId: z.string().min(1),
  isGroup: z.boolean(),
  senderPhone: z.string().min(5),
  senderName: z.string().optional(),
  /** LID original do WhatsApp quando resolvido via remoteJidAlt/participantAlt. */
  senderLid: z.string().optional(),
  /** JID preferencial de resposta quando diferente do chatId original. */
  replyChatId: z.string().optional(),
  text: z.string().default(""),
  media: InboundMediaSchema.optional(),
  mentionsBot: z.boolean().default(false),
  isReplyToBot: z.boolean().default(false),
  timestamp: z.string().datetime(),
  rawPayload: z.unknown().optional(),
});
export type InboundChannelMessage = z.infer<typeof InboundChannelMessageSchema>;

export const OutboundChannelMessageSchema = z.object({
  sessionId: z.string().min(1),
  chatId: z.string().min(1),
  text: z.string().min(1),
  replyToMessageId: z.string().optional(),
  mediaUrl: z.string().url().optional(),
  correlationId: z.string().optional(),
});
export type OutboundChannelMessage = z.infer<typeof OutboundChannelMessageSchema>;
