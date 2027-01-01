import {
  exigirUrlDeMidiaPublica,
  mascararTexto,
  type InboundChannelMessage,
  type OutboundChannelMessage,
  type SessionRiskProfile,
} from "@maxima/shared-types";
import { documentoDaMensagem, mascararErro } from "./protecao.js";
import {
  EXPLICIT_POP_COMMAND_PATTERN,
  PacingPolicy,
  WINDOW_MS,
  type PacingOverrides,
  type PacingPlan,
} from "./pacing.js";
import {
  normalizeSessionsConfig,
  type ChannelDriver,
  type ChannelSendResult,
  type ChannelWebhookEvent,
  type EnsureSessionOptions,
  type MessageQueue,
  type MessageReactionEvent,
  type MessageReceiptEvent,
  type PairingCodeResult,
  type SessionDisconnectAlert,
  type SessionStatus,
  type SessionStatusSnapshot,
  type StartSessionResult,
  type WhatsAppGroupInfo,
  type WhatsAppPresence,
  type WhatsAppSessionsConfig,
  type WhatsAppSessionDefinition,
} from "./types.js";

/** Evento de grupo vindo do provedor (participantes ou metadados). */
export type WhatsAppGroupWebhookEvent = Extract<
  ChannelWebhookEvent,
  { type: "group.participants" } | { type: "group.metadata" }
>;

export interface WhatsAppChannelAdapterOptions {
  driver: ChannelDriver;
  queue: MessageQueue;
  sessions: WhatsAppSessionsConfig;
  /** Pacing policy instance or per-profile overrides. */
  pacing?: PacingPolicy | PacingOverrides;
  webhookSecret?: string;
  now?: () => number;
  random?: () => number;
  onInboundMessage?: (
    message: InboundChannelMessage,
  ) => Promise<void> | void;
  /** Chamado em TODA transição de status de sessão (`WORKING`, `SCAN_QR_CODE`, `STOPPED`, `FAILED`, `STARTING`). */
  onSessionStatus?: (
    snapshot: SessionStatusSnapshot,
  ) => Promise<void> | void;
  onDisconnectAlert?: (
    alert: SessionDisconnectAlert,
  ) => Promise<void> | void;
  /**
   * Auto-descoberta sob demanda de sessão (ex.: cold-start serverless quando uma sessão
   * foi criada recentemente no banco e ainda não estava no Map local).
   */
  onEnsureSession?: (
    sessionId: string,
  ) => Promise<SessionRiskProfile | null> | SessionRiskProfile | null;
  /** Optional hook marking a message as an explicit POP event. */
  isExplicitPopEvent?: (message: InboundChannelMessage) => boolean;
  /**
   * Mensagem de grupo que não chamou o Max (ADR-0015): vira contexto para quando ele for
   * chamado, sem resposta e sem LLM.
   */
  onGroupContext?: (message: InboundChannelMessage) => Promise<void> | void;
  /** Participantes que entraram, saíram ou mudaram de papel, e metadados de grupos. */
  onGroupEvent?: (event: WhatsAppGroupWebhookEvent) => Promise<void> | void;
  /** Entrega, leitura ou falha de uma mensagem enviada. Se lançar, o provedor repete o aviso. */
  onReceipt?: (event: MessageReceiptEvent) => Promise<void> | void;
  /** Reação de uma pessoa. Nunca chega como mensagem. */
  onReaction?: (event: MessageReactionEvent) => Promise<void> | void;
  /**
   * Para uma mensagem de grupo que cita outra: diz se a citada foi enviada pelo número (resposta
   * ao Max). Cobre grupos em que o número aparece por um LID ainda não aprendido.
   */
  isReplyToOwnMessage?: (message: InboundChannelMessage) => Promise<boolean> | boolean;
}

export interface OutboundEnqueueResult {
  jobId: string | null;
  delayMs: number;
  scheduledAt: number;
  plan: PacingPlan;
}

export interface WebhookProcessResult {
  outcome:
    | "queued"
    | "ignored"
    | "status"
    | "group_event"
    | "receipt"
    | "reaction"
    | "invalid_signature"
    | "invalid_payload";
  reason?: string;
  message?: InboundChannelMessage;
  jobId?: string | null;
  status?: SessionStatusSnapshot;
  alert?: SessionDisconnectAlert;
  groupEvent?: WhatsAppGroupWebhookEvent;
  receipt?: MessageReceiptEvent;
  reaction?: MessageReactionEvent;
}

export interface RawWebhookAuthOptions {
  signature?: string | null;
  algorithm?: "sha256" | "sha512";
  headers?: Record<string, string | string[] | undefined>;
}

export type RawWebhookAuth = string | null | RawWebhookAuthOptions | undefined;

const DISCONNECT_STATUSES: ReadonlySet<SessionStatus> = new Set<SessionStatus>([
  "FAILED",
  "SCAN_QR_CODE",
]);

/**
 * High-level WhatsApp channel orchestrator. Wires a provider-agnostic
 * `ChannelDriver` to a `MessageQueue`, enforces anti-ban pacing per isolated
 * risk-profile session, filters idle group chatter, and emits disconnect/QR
 * alerts.
 */
export class WhatsAppChannelAdapter {
  readonly driver: ChannelDriver;
  readonly queue: MessageQueue;
  readonly pacingPolicy: PacingPolicy;
  readonly webhookSecret: string | undefined;
  private readonly sessions: Map<string, SessionRiskProfile>;
  private readonly now: () => number;
  private readonly random: () => number;
  private readonly onInboundMessage:
    | ((message: InboundChannelMessage) => Promise<void> | void)
    | undefined;
  private readonly onSessionStatus:
    | ((snapshot: SessionStatusSnapshot) => Promise<void> | void)
    | undefined;
  private readonly onDisconnectAlert:
    | ((alert: SessionDisconnectAlert) => Promise<void> | void)
    | undefined;
  private readonly onEnsureSession:
    | ((sessionId: string) => Promise<SessionRiskProfile | null> | SessionRiskProfile | null)
    | undefined;
  private readonly isExplicitPopEvent:
    | ((message: InboundChannelMessage) => boolean)
    | undefined;
  private readonly onGroupContext:
    | ((message: InboundChannelMessage) => Promise<void> | void)
    | undefined;
  private readonly onGroupEvent:
    | ((event: WhatsAppGroupWebhookEvent) => Promise<void> | void)
    | undefined;
  private readonly onReceipt: ((event: MessageReceiptEvent) => Promise<void> | void) | undefined;
  private readonly onReaction: ((event: MessageReactionEvent) => Promise<void> | void) | undefined;
  private readonly isReplyToOwnMessage:
    | ((message: InboundChannelMessage) => Promise<boolean> | boolean)
    | undefined;
  private readonly scheduledBySession = new Map<string, number[]>();
  private readonly processedInbound: InboundChannelMessage[] = [];
  private readonly alerts: SessionDisconnectAlert[] = [];
  private readonly sentResults: ChannelSendResult[] = [];

  constructor(options: WhatsAppChannelAdapterOptions) {
    this.driver = options.driver;
    this.queue = options.queue;
    this.sessions = normalizeSessionsConfig(options.sessions);
    this.pacingPolicy =
      options.pacing instanceof PacingPolicy
        ? options.pacing
        : new PacingPolicy(options.pacing);
    this.webhookSecret = options.webhookSecret;
    this.now = options.now ?? (() => Date.now());
    this.random = options.random ?? Math.random;
    this.onInboundMessage = options.onInboundMessage;
    this.onSessionStatus = options.onSessionStatus;
    this.onDisconnectAlert = options.onDisconnectAlert;
    this.onEnsureSession = options.onEnsureSession;
    this.isExplicitPopEvent = options.isExplicitPopEvent;
    this.onGroupContext = options.onGroupContext;
    this.onGroupEvent = options.onGroupEvent;
    this.onReceipt = options.onReceipt;
    this.onReaction = options.onReaction;
    this.isReplyToOwnMessage = options.isReplyToOwnMessage;
  }

  registerSession(sessionId: string, riskProfile: SessionRiskProfile): void {
    this.sessions.set(sessionId, riskProfile);
    this.driver.registerSession?.(sessionId, riskProfile);
  }

  unregisterSession(sessionId: string): void {
    this.sessions.delete(sessionId);
    this.driver.unregisterSession?.(sessionId);
  }

  /** Identidades extras do número (ex.: LID aprendido) para reconhecer menções e respostas. */
  setBotIdentities(sessionId: string, ids: readonly string[]): void {
    this.driver.setBotIdentities?.(sessionId, ids);
  }

  getSessionDefinition(sessionId: string): WhatsAppSessionDefinition | undefined {
    const riskProfile = this.sessions.get(sessionId);
    if (!riskProfile) return undefined;
    return { sessionId, riskProfile };
  }

  getRiskProfile(sessionId: string): SessionRiskProfile | undefined {
    return this.sessions.get(sessionId);
  }

  private requireRiskProfile(sessionId: string): SessionRiskProfile {
    const riskProfile = this.sessions.get(sessionId);
    if (!riskProfile) {
      throw new Error(`Unknown WhatsApp session: ${mascararTexto(sessionId)}`);
    }
    return riskProfile;
  }

  async start(): Promise<void> {
    await this.queue.startConsumers({
      onInbound: (message) => this.dispatchInbound(message),
      onOutbound: (message) => this.deliverOutbound(message),
    });
  }

  async stop(): Promise<void> {
    await this.queue.stop();
  }

  /**
   * Verifies the raw webhook signature, parses JSON, and routes the normalized
   * event through the adapter pipeline.
   */
  async processWebhookRaw(
    rawBody: string | Uint8Array,
    auth?: RawWebhookAuth,
  ): Promise<WebhookProcessResult> {
    const options: RawWebhookAuthOptions =
      typeof auth === "string" || auth === null || auth === undefined
        ? { signature: auth ?? null }
        : auth;

    const verified = this.driver.verifyWebhookSignature({
      rawBody,
      signature: options.signature ?? null,
      ...(options.headers ? { headers: options.headers } : {}),
      ...(options.algorithm ? { algorithm: options.algorithm } : {}),
      ...(this.webhookSecret ? { secret: this.webhookSecret } : {}),
    });
    if (!verified) {
      return {
        outcome: "invalid_signature",
        reason: "webhook_signature_verification_failed",
      };
    }

    let payload: unknown;
    try {
      const bodyString =
        typeof rawBody === "string"
          ? rawBody
          : Buffer.from(rawBody).toString("utf8");
      payload = JSON.parse(bodyString);
    } catch {
      return { outcome: "invalid_payload", reason: "invalid_json" };
    }
    return this.processWebhookPayload(payload);
  }

  async processWebhookPayload(payload: unknown): Promise<WebhookProcessResult> {
    let event = this.driver.parseWebhookEvent(payload);
    if (
      event.type === "ignored" &&
      event.reason === "unknown_session" &&
      event.sessionId &&
      this.onEnsureSession
    ) {
      const discovered = await this.onEnsureSession(event.sessionId);
      if (discovered) {
        this.registerSession(event.sessionId, discovered);
        event = this.driver.parseWebhookEvent(payload);
      }
    }
    switch (event.type) {
      case "message":
        return this.ingestInboundMessage(event.message);
      case "session.status":
        return this.handleSessionStatus(event.status);
      case "group.participants":
      case "group.metadata":
        return this.handleGroupEvent(event);
      case "message.receipt":
        if (!this.sessions.has(event.event.sessionId)) return { outcome: "ignored", reason: "unknown_session" };
        await this.onReceipt?.(event.event);
        return { outcome: "receipt", receipt: event.event };
      case "message.reaction":
        if (!this.sessions.has(event.event.sessionId)) return { outcome: "ignored", reason: "unknown_session" };
        await this.onReaction?.(event.event);
        return { outcome: "reaction", reaction: event.event };
      case "ignored":
        return {
          outcome: "ignored",
          reason: event.reason,
        };
    }
  }

  /** Entrega o evento de grupo ao servidor, só para sessões configuradas. */
  async handleGroupEvent(event: WhatsAppGroupWebhookEvent): Promise<WebhookProcessResult> {
    if (!this.sessions.has(event.event.sessionId)) {
      return { outcome: "ignored", reason: "unknown_session" };
    }
    if (this.onGroupEvent) {
      await this.onGroupEvent(event);
    }
    return { outcome: "group_event", groupEvent: event };
  }

  /**
   * Decide se uma mensagem de grupo chama o Max: menção, resposta a ele (inclusive pela citação
   * de uma mensagem enviada pelo número), nome no começo ou `/pop`. Quando a resposta foi
   * reconhecida pela citação, a mensagem volta marcada com `isReplyToBot`.
   */
  async resolveGroupTrigger(
    message: InboundChannelMessage,
  ): Promise<{ triggered: boolean; message: InboundChannelMessage }> {
    const explicitPopEvent =
      (this.isExplicitPopEvent?.(message) ?? false) ||
      EXPLICIT_POP_COMMAND_PATTERN.test(message.text);
    if (this.pacingPolicy.shouldProcessGroupMessage(message, { explicitPopEvent })) {
      return { triggered: true, message };
    }
    if (message.quoted && this.isReplyToOwnMessage && (await this.isReplyToOwnMessage(message))) {
      return { triggered: true, message: { ...message, isReplyToBot: true } };
    }
    return { triggered: false, message };
  }

  /** Normalizes a message with the configured session profile and queues it. */
  async ingestInboundMessage(
    message: InboundChannelMessage,
  ): Promise<WebhookProcessResult> {
    const configuredRiskProfile = this.sessions.get(message.sessionId);
    if (!configuredRiskProfile) {
      return {
        outcome: "ignored",
        reason: "unknown_session",
      };
    }

    // Session configuration is authoritative for risk-profile isolation.
    let normalized: InboundChannelMessage =
      message.riskProfile === configuredRiskProfile
        ? message
        : { ...message, riskProfile: configuredRiskProfile };

    if (normalized.isGroup) {
      const trigger = await this.resolveGroupTrigger(normalized);
      normalized = trigger.message;
      if (!trigger.triggered) {
        // Conversa do grupo sem chamar o Max: vira contexto (ADR-0015).
        if (this.onGroupContext) {
          try {
            await this.onGroupContext(normalized);
          } catch {
            return { outcome: "ignored", reason: "group_context_failed", message: normalized };
          }
        }
        return {
          outcome: "ignored",
          reason: "group_chatter_ignored",
          message: normalized,
        };
      }
    }

    const jobId = await this.queue.enqueueInbound(normalized);
    return {
      outcome: "queued",
      message: normalized,
      jobId,
    };
  }

  private async dispatchInbound(message: InboundChannelMessage): Promise<void> {
    const configuredRiskProfile = this.sessions.get(message.sessionId);
    const normalized =
      configuredRiskProfile && message.riskProfile !== configuredRiskProfile
        ? { ...message, riskProfile: configuredRiskProfile }
        : message;

    if (normalized.isGroup) {
      const explicitPopEvent =
        (this.isExplicitPopEvent?.(normalized) ?? false) ||
        EXPLICIT_POP_COMMAND_PATTERN.test(normalized.text);
      if (
        !this.pacingPolicy.shouldProcessGroupMessage(normalized, {
          explicitPopEvent,
        })
      ) {
        return;
      }
    }

    this.processedInbound.push(normalized);
    if (this.onInboundMessage) {
      await this.onInboundMessage(normalized);
    }
  }

  private async deliverOutbound(
    message: OutboundChannelMessage,
  ): Promise<void> {
    try {
      this.sentResults.push(await this.driver.sendMessage(message));
    } catch (error) {
      // A fila grava o erro do envio: ele sai daqui sem telefone e com o correlationId.
      throw mascararErro(error, message.correlationId);
    }
  }

  private planSend(message: OutboundChannelMessage, riskProfile: SessionRiskProfile): PacingPlan {
    const now = this.now();
    const existing = this.scheduledBySession.get(message.sessionId) ?? [];
    const activeTimestamps = existing.filter(
      (timestamp) => timestamp > now - WINDOW_MS * 2,
    );
    const plan = this.pacingPolicy.planNextSend({
      riskProfile,
      textLength: message.text.length,
      scheduledTimestamps: activeTimestamps,
      now,
      random: this.random,
    });
    activeTimestamps.push(plan.scheduledAt);
    this.scheduledBySession.set(message.sessionId, activeTimestamps);
    return plan;
  }

  /**
   * Envia fora da fila, uma única tentativa, e só resolve com a resposta do provedor. A fila repete o
   * envio que falhou, e uma resposta perdida viraria mensagem repetida: rotina agendada usa este caminho.
   * `antesDeEnviar` roda depois do espaçamento, colado ao envio; se lançar, nada sai.
   */
  async sendNow(
    message: OutboundChannelMessage,
    options: { antesDeEnviar?: () => Promise<void>; espacar?: boolean } = {},
  ): Promise<ChannelSendResult> {
    if (!this.sessions.has(message.sessionId) && this.onEnsureSession) {
      const discovered = await this.onEnsureSession(message.sessionId);
      if (discovered) this.registerSession(message.sessionId, discovered);
    }
    const riskProfile = this.requireRiskProfile(message.sessionId);
    if (message.mediaUrl) exigirUrlDeMidiaPublica(message.mediaUrl);
    documentoDaMensagem(message);
    const { delayMs } = this.planSend(message, riskProfile);
    if (options.espacar !== false && delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
    await options.antesDeEnviar?.();
    try {
      const result = await this.driver.sendMessage(message);
      this.sentResults.push(result);
      return result;
    } catch (error) {
      throw mascararErro(error, message.correlationId);
    }
  }

  /**
   * Enqueues an outbound message with anti-ban pacing calculated per isolated
   * session (typing simulation, minimum spacing, and per-minute cap).
   */
  async enqueueOutbound(
    message: OutboundChannelMessage,
  ): Promise<OutboundEnqueueResult> {
    const riskProfile = this.requireRiskProfile(message.sessionId);
    // A fila grava a mensagem no banco: o conteúdo do arquivo não pode ficar lá.
    if (message.documento) throw new Error("Documento em bytes não passa pela fila: use sendNow.");
    // Recusa antes da fila: endereço ruim não melhora com nova tentativa.
    if (message.mediaUrl) exigirUrlDeMidiaPublica(message.mediaUrl);
    const plan = this.planSend(message, riskProfile);

    const jobId = await this.queue.enqueueOutbound(message, {
      delayMs: plan.delayMs,
      singletonKey: `session:${message.sessionId}`,
    });

    return {
      jobId,
      delayMs: plan.delayMs,
      scheduledAt: plan.scheduledAt,
      plan,
    };
  }

  /** Convenience alias for enqueueing an outbound message. */
  sendMessage(message: OutboundChannelMessage): Promise<OutboundEnqueueResult> {
    return this.enqueueOutbound(message);
  }

  private async handleSessionStatus(
    snapshot: SessionStatusSnapshot,
  ): Promise<WebhookProcessResult> {
    const configuredRiskProfile = this.sessions.get(snapshot.sessionId);
    if (!configuredRiskProfile) {
      return { outcome: "ignored", reason: "unknown_session" };
    }

    if (this.onSessionStatus) {
      await this.onSessionStatus(snapshot);
    }

    if (!DISCONNECT_STATUSES.has(snapshot.status)) {
      return { outcome: "status", status: snapshot };
    }

    const reason =
      snapshot.status === "SCAN_QR_CODE" ? "QR_REQUIRED" : "SESSION_FAILED";

    let qrCode: string | null | undefined;
    if (snapshot.status === "SCAN_QR_CODE") {
      try {
        const qrResult = await this.driver.getQrCode(snapshot.sessionId);
        qrCode = qrResult.qrCode;
      } catch {
        qrCode = null;
      }
    }

    const alert: SessionDisconnectAlert = {
      type: "session.disconnect",
      sessionId: snapshot.sessionId,
      riskProfile: configuredRiskProfile,
      status: snapshot.status,
      reason,
      occurredAt: snapshot.updatedAt,
      ...(qrCode !== undefined ? { qrCode } : {}),
      detail:
        snapshot.status === "SCAN_QR_CODE"
          ? "Session requires a new QR code scan"
          : "WhatsApp session failed or disconnected",
    };

    this.alerts.push(alert);
    if (this.onDisconnectAlert) {
      await this.onDisconnectAlert(alert);
    }

    return {
      outcome: "status",
      status: snapshot,
      alert,
    };
  }

  /** Polls the driver for status and emits a disconnect alert if needed. */
  async pollSessionStatus(
    sessionId: string,
  ): Promise<WebhookProcessResult> {
    const snapshot = await this.driver.getSessionStatus(sessionId);
    return this.handleSessionStatus(snapshot);
  }

  async requestQrCode(sessionId: string): Promise<string | null> {
    const result = await this.driver.getQrCode(sessionId);
    return result.qrCode;
  }

  async ensureSession(
    sessionId: string,
    options?: EnsureSessionOptions,
  ): Promise<StartSessionResult> {
    if (this.driver.ensureSession) {
      return this.driver.ensureSession(sessionId, options);
    }
    return this.driver.startSession(sessionId);
  }

  async requestPairingCode(
    sessionId: string,
    phoneNumber: string,
  ): Promise<PairingCodeResult> {
    if (!this.driver.requestPairingCode) {
      return { sessionId, pairingCode: null, phoneNumber };
    }
    return this.driver.requestPairingCode(sessionId, phoneNumber);
  }

  async listGroups(sessionId: string): Promise<WhatsAppGroupInfo[]> {
    if (!this.driver.listGroups) return [];
    return this.driver.listGroups(sessionId);
  }

  async sendPresence(
    sessionId: string,
    chatId: string,
    presence: WhatsAppPresence,
    delayMs?: number,
  ): Promise<void> {
    if (this.driver.sendPresence) {
      await this.driver.sendPresence(sessionId, chatId, presence, delayMs);
    }
  }

  async markAsRead(
    sessionId: string,
    chatId: string,
    messageId: string,
  ): Promise<void> {
    if (this.driver.markAsRead) {
      await this.driver.markAsRead(sessionId, chatId, messageId);
    }
  }

  async logoutSession(sessionId: string): Promise<void> {
    if (this.driver.logoutSession) {
      await this.driver.logoutSession(sessionId);
    }
  }

  async deleteSession(sessionId: string): Promise<void> {
    if (this.driver.deleteSession) {
      await this.driver.deleteSession(sessionId);
    }
  }

  async restartSession(sessionId: string): Promise<StartSessionResult> {
    if (this.driver.restartSession) {
      return this.driver.restartSession(sessionId);
    }
    return this.driver.startSession(sessionId);
  }

  getScheduledTimestamps(sessionId: string): number[] {
    return [...(this.scheduledBySession.get(sessionId) ?? [])];
  }

  getProcessedInbound(): InboundChannelMessage[] {
    return [...this.processedInbound];
  }

  getDisconnectAlerts(): SessionDisconnectAlert[] {
    return [...this.alerts];
  }

  getSentResults(): ChannelSendResult[] {
    return [...this.sentResults];
  }
}
