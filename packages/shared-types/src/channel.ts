import { z } from "zod";
import { UrlDeMidiaPublicaSchema } from "./midia-publica.js";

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

/** Resumo da mensagem citada numa resposta: id do provedor, autor e tipo do conteúdo. */
export const QuotedMessageSchema = z.object({
  messageId: z.string().min(1),
  /** Autor da mensagem citada (JID ou LID), quando o provedor informa. */
  participant: z.string().optional(),
  kind: z.enum(["text", "audio", "image", "document", "other"]).default("other"),
  text: z.string().optional(),
});
export type QuotedMessage = z.infer<typeof QuotedMessageSchema>;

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
  /** JIDs/LIDs marcados na mensagem (`contextInfo.mentionedJid`). */
  mentionedIds: z.array(z.string()).optional(),
  /** Mensagem citada quando a mensagem é uma resposta (ex.: áudio citado ao chamar o Max). */
  quoted: QuotedMessageSchema.optional(),
  timestamp: z.string().datetime(),
  rawPayload: z.unknown().optional(),
});
export type InboundChannelMessage = z.infer<typeof InboundChannelMessageSchema>;

export const OutboundChannelMessageSchema = z.object({
  sessionId: z.string().min(1),
  chatId: z.string().min(1),
  text: z.string().min(1),
  replyToMessageId: z.string().optional(),
  /** Autor da mensagem citada (JID ou LID): num grupo, a citação só aparece com ele. */
  replyToParticipant: z.string().optional(),
  /** Texto da mensagem citada, para a citação aparecer mesmo se o provedor não guardou a mensagem. */
  replyToText: z.string().max(4096).optional(),
  /**
   * Pessoas marcadas na mensagem (dígitos E.164 ou JID/LID). Para a marcação aparecer no
   * WhatsApp, o texto também traz `@<dígitos>` de cada uma.
   */
  mentions: z.array(z.string().min(5)).max(50).optional(),
  /** Só https público (`midia-publica.ts`). */
  mediaUrl: UrlDeMidiaPublicaSchema.optional(),
  correlationId: z.string().optional(),
});
export type OutboundChannelMessage = z.infer<typeof OutboundChannelMessageSchema>;
