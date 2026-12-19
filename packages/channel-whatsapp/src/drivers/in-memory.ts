import {
  InboundChannelMessageSchema,
  type InboundChannelMessage,
  type InboundMedia,
  type OutboundChannelMessage,
  type SessionRiskProfile,
} from "@maxima/shared-types";
import {
  normalizeSessionsConfig,
  type ChannelDriver,
  type ChannelSendResult,
  type ChannelWebhookEvent,
  type EnsureSessionOptions,
  type PairingCodeResult,
  type QrCodeResult,
  type SessionStatus,
  type SessionStatusSnapshot,
  type StartSessionResult,
  type WebhookSignatureVerificationInput,
  type WhatsAppGroupInfo,
  type WhatsAppPresence,
  type WhatsAppSessionsConfig,
} from "../types.js";
import {
  normalizeSessionStatus,
  verifyHmacSignature,
} from "./waha-gows.js";

export interface InMemoryChannelDriverOptions {
  sessions: WhatsAppSessionsConfig;
  webhookSecret?: string;
  signatureAlgorithm?: "sha256" | "sha512";
  now?: () => number;
}

export interface SimulatedInboundInput {
  sessionId: string;
  senderPhone: string;
  chatId?: string;
  text?: string;
  isGroup?: boolean;
  senderName?: string;
  media?: InboundMedia;
  mentionsBot?: boolean;
  isReplyToBot?: boolean;
  messageId?: string;
  timestamp?: string;
  riskProfile?: SessionRiskProfile;
}

export interface SentChannelMessageRecord {
  message: OutboundChannelMessage;
  result: ChannelSendResult;
  sentAt: number;
}

interface InMemorySessionState {
  status: SessionStatus;
  qrCode: string | null;
  updatedAt: number;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  return value as Record<string, unknown>;
}

/**
 * Deterministic in-memory driver used for high-level E2E tests: it captures
 * every sent message, tracks per-session pacing timestamps, and simulates
 * inbound messages and session status transitions.
 */
export class InMemoryChannelDriver implements ChannelDriver {
  readonly driverKind = "in-memory" as const;
  private readonly sessions: Map<string, SessionRiskProfile>;
  private readonly webhookSecret: string | undefined;
  private readonly signatureAlgorithm: "sha256" | "sha512";
  private readonly now: () => number;
  private readonly sessionStates = new Map<string, InMemorySessionState>();
  private readonly groupsBySession = new Map<string, WhatsAppGroupInfo[]>();
  private readonly sentRecords: SentChannelMessageRecord[] = [];
  private readonly timestampsBySession = new Map<string, number[]>();
  private sequence = 0;
  private nextSendError: Error | null = null;

  constructor(options: InMemoryChannelDriverOptions) {
    this.sessions = normalizeSessionsConfig(options.sessions);
    this.webhookSecret = options.webhookSecret;
    this.signatureAlgorithm = options.signatureAlgorithm ?? "sha512";
    this.now = options.now ?? (() => Date.now());
    for (const sessionId of this.sessions.keys()) {
      this.sessionStates.set(sessionId, {
        status: "WORKING",
        qrCode: null,
        updatedAt: this.now(),
      });
    }
  }

  registerSession(sessionId: string, riskProfile: SessionRiskProfile): void {
    this.sessions.set(sessionId, riskProfile);
    if (!this.sessionStates.has(sessionId)) {
      this.sessionStates.set(sessionId, {
        status: "STOPPED",
        qrCode: null,
        updatedAt: this.now(),
      });
    }
  }

  unregisterSession(sessionId: string): void {
    this.sessions.delete(sessionId);
    this.sessionStates.delete(sessionId);
    this.groupsBySession.delete(sessionId);
  }

  setSessionGroups(sessionId: string, groups: WhatsAppGroupInfo[]): void {
    this.groupsBySession.set(sessionId, [...groups]);
  }

  private resolveRiskProfile(sessionId: string): SessionRiskProfile | undefined {
    return this.sessions.get(sessionId);
  }

  private ensureSessionState(sessionId: string): InMemorySessionState {
    const existing = this.sessionStates.get(sessionId);
    if (existing) return existing;
    const state: InMemorySessionState = {
      status: "WORKING",
      qrCode: null,
      updatedAt: this.now(),
    };
    this.sessionStates.set(sessionId, state);
    return state;
  }

  verifyWebhookSignature(input: WebhookSignatureVerificationInput): boolean {
    if (!this.webhookSecret && !input.secret) {
      return true;
    }
    return verifyHmacSignature(input, this.webhookSecret, this.signatureAlgorithm);
  }

  parseWebhookEvent(payload: unknown): ChannelWebhookEvent {
    const record = asRecord(payload);
    if (!record) {
      return { type: "ignored", reason: "invalid_payload" };
    }

    const eventName =
      typeof record.event === "string" ? record.event.toLowerCase() : undefined;

    if (
      eventName === "session.status" ||
      record.kind === "session.status"
    ) {
      const payloadRecord = asRecord(record.payload) ?? record;
      const sessionRecord = asRecord(record.session);
      const sessionId =
        (typeof record.session === "string" ? record.session : undefined) ??
        (typeof sessionRecord?.name === "string" ? sessionRecord.name : undefined) ??
        (typeof record.sessionId === "string" ? record.sessionId : undefined) ??
        (typeof payloadRecord.sessionId === "string"
          ? payloadRecord.sessionId
          : undefined) ??
        (typeof payloadRecord.name === "string" ? payloadRecord.name : undefined);
      if (!sessionId) {
        return { type: "ignored", reason: "missing_session" };
      }
      const riskProfile = this.resolveRiskProfile(sessionId);
      if (!riskProfile) {
        return { type: "ignored", reason: "unknown_session", sessionId };
      }
      const status = normalizeSessionStatus(
        payloadRecord.status ?? payloadRecord.state ?? record.status,
      );
      const rawTimestamp =
        payloadRecord.timestamp ?? record.timestamp ?? this.now();
      const updatedAt =
        typeof rawTimestamp === "number"
          ? new Date(
              Math.abs(rawTimestamp) < 1e12
                ? rawTimestamp * 1000
                : rawTimestamp,
            ).toISOString()
          : typeof rawTimestamp === "string" &&
              !Number.isNaN(new Date(rawTimestamp).getTime())
            ? new Date(rawTimestamp).toISOString()
            : new Date(this.now()).toISOString();

      const state = this.ensureSessionState(sessionId);
      state.status = status;
      state.updatedAt = this.now();
      if (status !== "SCAN_QR_CODE" && status !== "FAILED") {
        state.qrCode = null;
      }

      return {
        type: "session.status",
        status: {
          sessionId,
          status,
          updatedAt,
          raw: payload,
        },
      };
    }

    if (typeof record.messageId === "string" && typeof record.chatId === "string") {
      const parsed = InboundChannelMessageSchema.safeParse(record);
      if (!parsed.success) {
        return { type: "ignored", reason: "invalid_inbound_message" };
      }
      const riskProfile = this.resolveRiskProfile(parsed.data.sessionId);
      if (!riskProfile) {
        return {
          type: "ignored",
          reason: "unknown_session",
          sessionId: parsed.data.sessionId,
        };
      }
      const message: InboundChannelMessage = {
        ...parsed.data,
        riskProfile,
      };
      return { type: "message", message };
    }

    if (eventName !== undefined && eventName !== "message" && eventName !== "message.any") {
      return { type: "ignored", reason: `unsupported_event:${eventName}` };
    }

    return { type: "ignored", reason: "unsupported_payload" };
  }

  /** Builds a normalized inbound DM/group message ready for adapter ingestion. */
  simulateInboundMessage(input: SimulatedInboundInput): InboundChannelMessage {
    const riskProfile =
      this.resolveRiskProfile(input.sessionId) ?? input.riskProfile;
    if (!riskProfile) {
      throw new Error(`Unknown in-memory session: ${input.sessionId}`);
    }
    const chatId =
      input.chatId ??
      `${input.senderPhone.replace(/[^0-9+]/g, "")}@c.us`;
    const isGroup = input.isGroup ?? chatId.toLowerCase().endsWith("@g.us");
    const parsed = InboundChannelMessageSchema.parse({
      messageId: input.messageId ?? `inmem_msg_${++this.sequence}`,
      sessionId: input.sessionId,
      riskProfile,
      chatId,
      isGroup,
      senderPhone: input.senderPhone,
      ...(input.senderName !== undefined ? { senderName: input.senderName } : {}),
      text: input.text ?? "",
      ...(input.media !== undefined ? { media: input.media } : {}),
      mentionsBot: input.mentionsBot ?? false,
      isReplyToBot: input.isReplyToBot ?? false,
      timestamp: input.timestamp ?? new Date(this.now()).toISOString(),
    });
    return parsed;
  }

  /** Produces a WAHA-shaped `session.status` payload and updates local state. */
  simulateSessionStatus(
    sessionId: string,
    status: SessionStatus,
    options: { qrCode?: string | null; detail?: string } = {},
  ): Record<string, unknown> {
    if (!this.resolveRiskProfile(sessionId)) {
      throw new Error(`Unknown in-memory session: ${sessionId}`);
    }
    const state = this.ensureSessionState(sessionId);
    state.status = status;
    state.updatedAt = this.now();
    if (options.qrCode !== undefined) {
      state.qrCode = options.qrCode;
    }
    return {
      event: "session.status",
      session: sessionId,
      timestamp: this.now(),
      payload: {
        name: sessionId,
        status,
        ...(options.detail !== undefined ? { data: options.detail } : {}),
      },
    };
  }

  setSessionQr(sessionId: string, qrCode: string | null): void {
    const state = this.ensureSessionState(sessionId);
    state.qrCode = qrCode;
    state.updatedAt = this.now();
  }

  async sendMessage(message: OutboundChannelMessage): Promise<ChannelSendResult> {
    if (!this.resolveRiskProfile(message.sessionId)) {
      throw new Error(`Unknown in-memory session: ${message.sessionId}`);
    }
    if (this.nextSendError) {
      const error = this.nextSendError;
      this.nextSendError = null;
      throw error;
    }
    const now = this.now();
    const result: ChannelSendResult = {
      providerMessageId: `inmem_${++this.sequence}`,
      sessionId: message.sessionId,
      chatId: message.chatId,
      timestamp: new Date(now).toISOString(),
    };
    this.sentRecords.push({
      message: { ...message },
      result,
      sentAt: now,
    });
    const timestamps = this.timestampsBySession.get(message.sessionId) ?? [];
    timestamps.push(now);
    this.timestampsBySession.set(message.sessionId, timestamps);
    return result;
  }

  async getSessionStatus(sessionId: string): Promise<SessionStatusSnapshot> {
    const state = this.sessionStates.get(sessionId);
    if (!state) {
      return {
        sessionId,
        status: "UNKNOWN",
        updatedAt: new Date(this.now()).toISOString(),
      };
    }
    return {
      sessionId,
      status: state.status,
      updatedAt: new Date(state.updatedAt).toISOString(),
    };
  }

  async getQrCode(sessionId: string): Promise<QrCodeResult> {
    const state = this.sessionStates.get(sessionId);
    const qrCode = state?.qrCode ?? null;
    return {
      sessionId,
      qrCode,
      ...(qrCode?.startsWith("data:image/png")
        ? { mimeType: "image/png" }
        : {}),
    };
  }

  async startSession(sessionId: string): Promise<StartSessionResult> {
    if (!this.resolveRiskProfile(sessionId)) {
      throw new Error(`Unknown in-memory session: ${sessionId}`);
    }
    const state = this.ensureSessionState(sessionId);
    state.status = "WORKING";
    state.qrCode = null;
    state.updatedAt = this.now();
    return { sessionId, status: "WORKING" };
  }

  async ensureSession(sessionId: string, _options?: EnsureSessionOptions): Promise<StartSessionResult> {
    return this.startSession(sessionId);
  }

  async restartSession(sessionId: string): Promise<StartSessionResult> {
    return this.startSession(sessionId);
  }

  async requestPairingCode(sessionId: string, phoneNumber: string): Promise<PairingCodeResult> {
    if (!this.resolveRiskProfile(sessionId)) {
      throw new Error(`Unknown in-memory session: ${sessionId}`);
    }
    const digits = phoneNumber.replace(/\D/g, "");
    return { sessionId, pairingCode: "MAXI-2026", phoneNumber: digits };
  }

  async logoutSession(sessionId: string): Promise<void> {
    const state = this.sessionStates.get(sessionId);
    if (state) {
      state.status = "STOPPED";
      state.qrCode = null;
      state.updatedAt = this.now();
    }
  }

  async deleteSession(sessionId: string): Promise<void> {
    this.sessionStates.delete(sessionId);
    this.groupsBySession.delete(sessionId);
  }

  async listGroups(sessionId: string): Promise<WhatsAppGroupInfo[]> {
    return [...(this.groupsBySession.get(sessionId) ?? [])];
  }

  async sendPresence(
    _sessionId: string,
    _chatId: string,
    _presence: WhatsAppPresence,
  ): Promise<void> {
    // no-op in memory
  }

  async markAsRead(_sessionId: string, _chatId: string, _messageId: string): Promise<void> {
    // no-op in memory
  }

  async checkHealth(): Promise<{ ok: boolean; detail: string }> {
    return { ok: true, detail: "Driver em memória (desenvolvimento/testes)" };
  }

  /** Captured outbound messages, optionally filtered by session. */
  getSentMessages(sessionId?: string): OutboundChannelMessage[] {
    return this.sentRecords
      .filter(
        (record) =>
          sessionId === undefined || record.message.sessionId === sessionId,
      )
      .map((record) => record.message);
  }

  getSentRecords(sessionId?: string): SentChannelMessageRecord[] {
    return this.sentRecords
      .filter(
        (record) =>
          sessionId === undefined || record.message.sessionId === sessionId,
      )
      .map((record) => ({
        message: { ...record.message },
        result: { ...record.result },
        sentAt: record.sentAt,
      }));
  }

  /** Per-session delivery timestamps captured for pacing assertions. */
  getSentTimestamps(sessionId: string): number[] {
    return [...(this.timestampsBySession.get(sessionId) ?? [])];
  }

  getSessionRiskProfile(sessionId: string): SessionRiskProfile | undefined {
    return this.resolveRiskProfile(sessionId);
  }

  failNextSend(error: Error = new Error("Simulated send failure")): void {
    this.nextSendError = error;
  }

  resetSent(): void {
    this.sentRecords.length = 0;
    this.timestampsBySession.clear();
  }
}
