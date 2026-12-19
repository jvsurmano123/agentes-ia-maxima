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
