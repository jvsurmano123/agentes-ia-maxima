import type {
  InboundChannelMessage,
  OutboundChannelMessage,
  SessionRiskProfile,
} from "@maxima/shared-types";

export * from "@maxima/shared-types";

/**
 * Canonical WhatsApp session status vocabulary, independent of any provider.
 * Drivers translate provider-specific status strings into this union.
 */
export type SessionStatus =
  | "STOPPED"
  | "STARTING"
  | "SCAN_QR_CODE"
  | "WORKING"
  | "FAILED"
  | "UNKNOWN";

export type WhatsAppPresence = "composing" | "recording" | "paused";

/** Configuration binding an isolated provider session to a risk profile. */
export interface WhatsAppSessionDefinition {
  sessionId: string;
  riskProfile: SessionRiskProfile;
}

export type WhatsAppSessionsConfig =
  | readonly WhatsAppSessionDefinition[]
  | Record<string, SessionRiskProfile>;

/** Normalizes array or map session definitions into a Map keyed by sessionId. */
export function normalizeSessionsConfig(
  config: WhatsAppSessionsConfig,
): Map<string, SessionRiskProfile> {
  const result = new Map<string, SessionRiskProfile>();
  if (Array.isArray(config)) {
    for (const definition of config) {
      result.set(definition.sessionId, definition.riskProfile);
    }
    return result;
  }
  for (const [sessionId, riskProfile] of Object.entries(
    config as Record<string, SessionRiskProfile>,
  )) {
    result.set(sessionId, riskProfile);
  }
  return result;
}

export interface SessionStatusSnapshot {
  sessionId: string;
  status: SessionStatus;
  updatedAt: string;
  /** Número WhatsApp pareado em dígitos E.164 sem `+` quando conectado. */
  phoneNumber?: string | null;
  /** Nome de perfil WhatsApp pareado (`pushName`). */
  pushName?: string | null;
  /** Último erro reportado pelo provedor (quando houver). */
  lastError?: string | null;
  raw?: unknown;
}

export interface QrCodeResult {
  sessionId: string;
  /** Data URL (`data:image/png;base64,...`), raw QR string (`2@...`), or URL. Null when unavailable. */
  qrCode: string | null;
  mimeType?: string;
  /** Optional pairing code returned alongside QR by providers that support it. */
  pairingCode?: string | null;
}

export interface PairingCodeResult {
  sessionId: string;
  /** 8-character WhatsApp pairing code (e.g. `ABCD-1234`), or null if unavailable. */
  pairingCode: string | null;
  phoneNumber: string;
}

export interface EnsureSessionOptions {
  webhookUrl?: string;
  webhookSecret?: string;
  /** Telefone E.164 (somente dígitos) quando criando instância para Pairing Code. */
  number?: string;
}

export interface StartSessionResult {
  sessionId: string;
  status: SessionStatus;
  qrCode?: string | null;
  pairingCode?: string | null;
  phoneNumber?: string | null;
  pushName?: string | null;
}

export interface WhatsAppGroupInfo {
  id: string;
  subject: string;
  size: number;
}

/** Participante de um grupo do WhatsApp, como o provedor informa. */
export interface WhatsAppGroupParticipant {
  /** JID (`<dígitos>@s.whatsapp.net`) ou LID (`<id>@lid`). */
  id: string;
  /** Telefone em dígitos, quando o provedor conhece (inclusive para quem aparece por LID). */
  phone: string | null;
  name: string | null;
  admin: "superadmin" | "admin" | null;
}

/** Metadados completos de um grupo (criação, consulta ou evento `groups.upsert`). */
export interface WhatsAppGroupMetadata extends WhatsAppGroupInfo {
  description?: string | null;
  owner?: string | null;
  /** Só administradores enviam mensagens. */
  announce?: boolean;
  /** Só administradores editam os dados do grupo. */
  restrict?: boolean;
  participants?: WhatsAppGroupParticipant[];
}

export type WhatsAppGroupParticipantAction = "add" | "remove" | "promote" | "demote";

/** Resultado, por pessoa, de adicionar, remover, promover ou rebaixar participantes. */
export interface WhatsAppGroupParticipantResult {
  /** Participante como foi pedido (dígitos ou JID). */
  participant: string;
  /** JID devolvido pelo provedor. */
  jid: string | null;
  /**
   * `ok`; `privacy` (a privacidade da pessoa exige convite); `left_recently` (saiu há pouco e
   * o WhatsApp não deixa adicionar de novo); `already` (já está no grupo); `not_found` (o número
   * não tem WhatsApp); `error` (outro código).
   */
  outcome: "ok" | "privacy" | "left_recently" | "already" | "not_found" | "error";
  /** Código devolvido pelo WhatsApp (`200`, `403`, `408`, `409`…). */
  status: string | null;
  /** Convite enviado no privado pelo próprio WhatsApp, quando pedido (`inviteOnAddFailure`). */
  inviteSent?: boolean;
}

export type WhatsAppGroupSetting = "announcement" | "not_announcement" | "locked" | "unlocked";

export interface CreateWhatsAppGroupInput {
  subject: string;
  /** Telefones em dígitos E.164 (ou JIDs). Números sem WhatsApp ficam de fora. */
  participants: readonly string[];
  description?: string;
}

export interface UpdateGroupParticipantsOptions {
  /** Ao adicionar, quem a privacidade bloquear recebe o convite no privado. */
  inviteOnAddFailure?: boolean;
  inviteCaption?: string;
}

/** Referência a uma mensagem já recebida (reação, download de mídia sob demanda). */
export interface WhatsAppMessageRef {
  chatId: string;
  messageId: string;
  /** Autor da mensagem quando ela veio de um grupo (JID ou LID). */
  participant?: string;
  fromMe?: boolean;
}

/** Entrada, saída, promoção ou rebaixamento de participantes num grupo. */
export interface WhatsAppGroupParticipantsEvent {
  sessionId: string;
  groupId: string;
  action: WhatsAppGroupParticipantAction | "modify";
  participants: WhatsAppGroupParticipant[];
  author: string | null;
  occurredAt: string;
}

/**
 * Metadados de grupos vindos do provedor. `upsert`: o número entrou ou criou o grupo (metadados
 * completos, com participantes); `update`: mudou nome, descrição ou configuração.
 */
export interface WhatsAppGroupsMetadataEvent {
  sessionId: string;
  kind: "upsert" | "update";
  groups: WhatsAppGroupMetadata[];
  occurredAt: string;
}

/** Confirmação do provedor para uma mensagem enviada pelo número, só em conversa privada. */
export interface MessageReceiptEvent {
  sessionId: string;
  /** Mesma forma do `providerMessageId` devolvido no envio. */
  providerMessageId: string;
  estado: "entregue" | "lida" | "falhou";
  em: string;
}

/** Reação de uma pessoa a uma mensagem. Nunca vira texto. */
export interface MessageReactionEvent {
  sessionId: string;
  chatId: string;
  isGroup: boolean;
  /** Mensagem que recebeu a reação, na forma de `providerMessageId`. */
  messageId: string;
  /** `null`: a pessoa retirou a reação. */
  emoji: string | null;
  senderPhone: string;
  senderLid?: string;
  remetenteResolvido: boolean;
  /** Id da própria reação no provedor, para não tratar duas vezes. */
  idDoProvedor: string | null;
  em: string;
}

export interface DownloadedMedia {
  buffer: Buffer;
  mimeType: string;
  filename?: string;
}

export interface ChannelSendResult {
  providerMessageId: string;
  sessionId: string;
  chatId: string;
  timestamp: string;
  raw?: unknown;
}

export interface WebhookSignatureVerificationInput {
  rawBody: string | Uint8Array;
  signature?: string | null;
  /** Optional lowercase/case-insensitive HTTP headers (e.g. X-Webhook-Hmac, X-Webhook-Secret). */
  headers?: Record<string, string | string[] | undefined>;
  /** Optional override; defaults to the driver's configured webhook secret. */
  secret?: string;
  /** Optional override; defaults to the driver's configured algorithm. */
  algorithm?: "sha256" | "sha512";
}

/**
 * Driver-facing webhook event. Business/agent code only ever sees
 * {@link InboundChannelMessage} and {@link SessionStatusSnapshot}, never raw
 * provider payloads.
 */
export type ChannelWebhookEvent =
  | { type: "message"; message: InboundChannelMessage }
  | { type: "session.status"; status: SessionStatusSnapshot }
  | { type: "group.participants"; event: WhatsAppGroupParticipantsEvent }
  | { type: "group.metadata"; event: WhatsAppGroupsMetadataEvent }
  | { type: "message.receipt"; event: MessageReceiptEvent }
  | { type: "message.reaction"; event: MessageReactionEvent }
  | { type: "ignored"; reason: string; sessionId?: string };

/**
 * Contract every WhatsApp provider driver must implement.
 * Driver implementations may depend on provider payloads; nothing outside
 * `src/drivers/` should.
 */
export interface ChannelDriver {
  readonly driverKind?: "evolution" | "waha" | "in-memory";
  sendMessage(message: OutboundChannelMessage): Promise<ChannelSendResult>;
  getSessionStatus(sessionId: string): Promise<SessionStatusSnapshot>;
  getQrCode(sessionId: string): Promise<QrCodeResult>;
  startSession(sessionId: string): Promise<StartSessionResult>;
  verifyWebhookSignature(input: WebhookSignatureVerificationInput): boolean;
  parseWebhookEvent(payload: unknown): ChannelWebhookEvent;

  // Dynamic session registration (zero-restart)
  registerSession?(sessionId: string, riskProfile: SessionRiskProfile): void;
  unregisterSession?(sessionId: string): void;

  // Full production lifecycle (optional for minimal drivers)
  ensureSession?(sessionId: string, options?: EnsureSessionOptions): Promise<StartSessionResult>;
  requestPairingCode?(sessionId: string, phoneNumber: string): Promise<PairingCodeResult>;
  logoutSession?(sessionId: string): Promise<void>;
  deleteSession?(sessionId: string): Promise<void>;
  restartSession?(sessionId: string): Promise<StartSessionResult>;
  listGroups?(sessionId: string): Promise<WhatsAppGroupInfo[]>;
  sendPresence?(sessionId: string, chatId: string, presence: WhatsAppPresence, delayMs?: number): Promise<void>;
  markAsRead?(sessionId: string, chatId: string, messageId: string): Promise<void>;
  downloadMedia?(sessionId: string, message: InboundChannelMessage): Promise<DownloadedMedia | null>;
  checkHealth?(): Promise<{ ok: boolean; detail: string; version?: string }>;

  // Identidade do número (ADR-0015): o LID muda a forma como o WhatsApp marca o número nos grupos.
  /** Identidades extras do número da sessão (LID, JID) para reconhecer menções e respostas a ele. */
  setBotIdentities?(sessionId: string, ids: readonly string[]): void;
  updateProfileName?(sessionId: string, name: string): Promise<void>;
  /** Foto do perfil do número: URL pública ou base64. */
  updateProfilePicture?(sessionId: string, picture: string): Promise<void>;

  // Grupos de Área (ADR-0015)
  createGroup?(sessionId: string, input: CreateWhatsAppGroupInput): Promise<WhatsAppGroupMetadata>;
  getGroupInfo?(sessionId: string, groupId: string): Promise<WhatsAppGroupMetadata | null>;
  getGroupParticipants?(sessionId: string, groupId: string): Promise<WhatsAppGroupParticipant[]>;
  updateGroupParticipants?(
    sessionId: string,
    groupId: string,
    action: WhatsAppGroupParticipantAction,
    participants: readonly string[],
    options?: UpdateGroupParticipantsOptions,
  ): Promise<WhatsAppGroupParticipantResult[]>;
  getGroupInviteLink?(sessionId: string, groupId: string): Promise<string>;
  updateGroupSubject?(sessionId: string, groupId: string, subject: string): Promise<void>;
  updateGroupDescription?(sessionId: string, groupId: string, description: string): Promise<void>;
  /** Foto do grupo: URL pública ou base64. */
  updateGroupPicture?(sessionId: string, groupId: string, image: string): Promise<void>;
  updateGroupSetting?(sessionId: string, groupId: string, setting: WhatsAppGroupSetting): Promise<void>;
  sendReaction?(sessionId: string, ref: WhatsAppMessageRef, emoji: string): Promise<void>;
  /** Baixa a mídia de uma mensagem já registrada (ex.: áudio transcrito só quando o Max é chamado). */
  downloadMediaByRef?(sessionId: string, ref: WhatsAppMessageRef): Promise<DownloadedMedia | null>;
}

export interface EnqueueOptions {
  /** Delay before the job becomes eligible, in milliseconds. */
  delayMs?: number;
  /** Provider-neutral key used for singleton/FIFO/throttling semantics. */
  singletonKey?: string;
  /** Optional throttling window in seconds (durable queue only). */
  singletonSeconds?: number;
}

export interface QueueConsumerHandlers {
  onInbound: (message: InboundChannelMessage) => Promise<void> | void;
  onOutbound: (message: OutboundChannelMessage) => Promise<void> | void;
}

/**
 * Durable or in-memory delivery queue contract shared by
 * `PgBossMessageQueue` and `InMemoryMessageQueue`.
 */
export interface MessageQueue {
  enqueueInbound(
    message: InboundChannelMessage,
    options?: EnqueueOptions,
  ): Promise<string | null>;
  enqueueOutbound(
    message: OutboundChannelMessage,
    options?: EnqueueOptions,
  ): Promise<string | null>;
  startConsumers(handlers: QueueConsumerHandlers): Promise<void>;
  stop(): Promise<void>;
}

/** Reason a session requires operator attention. */
export type SessionDisconnectReason =
  | "SESSION_FAILED"
  | "QR_REQUIRED";

/**
 * Emitted by the adapter whenever a session disconnects or requires a fresh QR
 * scan, so the operator can be alerted immediately.
 */
export interface SessionDisconnectAlert {
  type: "session.disconnect";
  sessionId: string;
  riskProfile: SessionRiskProfile;
  status: SessionStatus;
  reason: SessionDisconnectReason;
  occurredAt: string;
  qrCode?: string | null;
  detail?: string;
}

export interface InboundMediaInput {
  kind: "audio" | "image" | "document";
  mimeType: string;
  url?: string;
  base64?: string;
  filename?: string;
  caption?: string;
}

export type { InboundChannelMessage, OutboundChannelMessage, SessionRiskProfile };
