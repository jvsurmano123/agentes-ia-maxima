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
  raw?: unknown;
}

export interface QrCodeResult {
  sessionId: string;
  /** Data URL, raw QR payload/text, or an image URL. Null when unavailable. */
  qrCode: string | null;
  mimeType?: string;
}

export interface StartSessionResult {
  sessionId: string;
  status: SessionStatus;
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
  /** Optional lowercase/case-insensitive HTTP headers (e.g. X-Webhook-Hmac). */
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
  sendMessage(message: OutboundChannelMessage): Promise<ChannelSendResult>;
  getSessionStatus(sessionId: string): Promise<SessionStatusSnapshot>;
  getQrCode(sessionId: string): Promise<QrCodeResult>;
  startSession(sessionId: string): Promise<StartSessionResult>;
  verifyWebhookSignature(input: WebhookSignatureVerificationInput): boolean;
  parseWebhookEvent(payload: unknown): ChannelWebhookEvent;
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
