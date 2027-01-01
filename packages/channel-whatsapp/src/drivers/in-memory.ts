import { createHash } from "node:crypto";
import {
  InboundChannelMessageSchema,
  exigirUrlDeMidiaPublica,
  mascararContato,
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
  type CreateWhatsAppGroupInput,
  type DownloadedMedia,
  type EnsureSessionOptions,
  type MessageReactionEvent,
  type MessageReceiptEvent,
  type PairingCodeResult,
  type QrCodeResult,
  type SessionStatus,
  type SessionStatusSnapshot,
  type StartSessionResult,
  type WebhookSignatureVerificationInput,
  type UpdateGroupParticipantsOptions,
  type WhatsAppGroupInfo,
  type WhatsAppGroupMetadata,
  type WhatsAppGroupParticipant,
  type WhatsAppGroupParticipantAction,
  type WhatsAppGroupParticipantResult,
  type WhatsAppGroupSetting,
  type WhatsAppMessageRef,
  type WhatsAppPresence,
  type WhatsAppSessionsConfig,
} from "../types.js";
import { documentoDaMensagem } from "../protecao.js";
import {
  normalizeSessionStatus,
  verifyHmacSignature,
} from "./waha-gows.js";

export interface InMemoryChannelDriverOptions {
  sessions: WhatsAppSessionsConfig;
  webhookSecret?: string;
  /** Aceita webhook sem assinatura apenas em dev/teste (quando não há segredo configurado). */
  allowUnsignedWebhooks?: boolean;
  signatureAlgorithm?: "sha256" | "sha512";
  now?: () => number;
  /** Telefone simulado do número conectado (dono dos grupos criados). */
  botPhone?: string;
}

/** Operação de grupo registrada pelo driver em memória (para os testes). */
export interface InMemoryGroupOperation {
  op:
    | "create"
    | "participants"
    | "subject"
    | "description"
    | "picture"
    | "setting"
    | "invite"
    | "profile_name"
    | "profile_picture"
    | "reaction";
  sessionId: string;
  groupId?: string;
  detail?: unknown;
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
  mentionedIds?: string[];
  quoted?: InboundChannelMessage["quoted"];
  messageId?: string;
  timestamp?: string;
  riskProfile?: SessionRiskProfile;
  senderLid?: string;
  /** Padrão: `digitada` para texto puro, `desconhecida` para o resto. */
  procedencia?: InboundChannelMessage["procedencia"];
  /** Padrão: `true`, o driver faz o papel do provedor. */
  horarioDoProvedor?: boolean;
  /** Padrão: o próprio `messageId`. */
  idDoProvedor?: string | null;
  /** Padrão: `true`, menos com `senderLid`. */
  remetenteResolvido?: boolean;
}

export interface SentChannelMessageRecord {
  message: Omit<OutboundChannelMessage, "documento">;
  /** Documento enviado: só a impressão do conteúdo, nunca os bytes. */
  documento?: { nomeArquivo: string; mimeType: string; tamanho: number; sha256: string };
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
  private readonly allowUnsignedWebhooks: boolean;
  private readonly signatureAlgorithm: "sha256" | "sha512";
  private readonly now: () => number;
  private readonly sessionStates = new Map<string, InMemorySessionState>();
  private readonly groupsBySession = new Map<string, WhatsAppGroupInfo[]>();
  private readonly sentRecords: SentChannelMessageRecord[] = [];
  private readonly timestampsBySession = new Map<string, number[]>();
  private sequence = 0;
  private nextSendError: Error | null = null;
  private readonly botPhone: string;
  private readonly botIdsBySession = new Map<string, string[]>();
  /** Grupos com metadados completos, por sessão. */
  private readonly groupMeta = new Map<string, Map<string, WhatsAppGroupMetadata>>();
  /** Telefones cuja privacidade impede adicionar a grupos (precisam de convite). */
  private readonly privacyBlocked = new Set<string>();
  /** Telefones sem WhatsApp (ficam de fora ao criar grupo). */
  private readonly withoutWhatsapp = new Set<string>();
  private readonly mediaByMessageId = new Map<string, DownloadedMedia>();
  private readonly groupOperations: InMemoryGroupOperation[] = [];
  private readonly profileBySession = new Map<string, { name?: string; picture?: string }>();
  private nextGroupError: Error | null = null;

  constructor(options: InMemoryChannelDriverOptions) {
    this.sessions = normalizeSessionsConfig(options.sessions);
    this.webhookSecret = options.webhookSecret;
    this.allowUnsignedWebhooks = options.allowUnsignedWebhooks === true;
    this.signatureAlgorithm = options.signatureAlgorithm ?? "sha512";
    this.now = options.now ?? (() => Date.now());
    this.botPhone = (options.botPhone ?? "5562900000000").replace(/\D/g, "");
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
    this.groupMeta.delete(sessionId);
    this.botIdsBySession.delete(sessionId);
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
    const secret = input.secret ?? this.webhookSecret;
    if (!secret) {
      return this.allowUnsignedWebhooks;
    }
    return verifyHmacSignature(input, secret, this.signatureAlgorithm);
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

    if (eventName === "group.participants" || eventName === "group.metadata") {
      const sessionId = typeof record.sessionId === "string" ? record.sessionId : undefined;
      if (!sessionId) return { type: "ignored", reason: "missing_session" };
      if (!this.resolveRiskProfile(sessionId)) {
        return { type: "ignored", reason: "unknown_session", sessionId };
      }
      const occurredAt = new Date(this.now()).toISOString();
      if (eventName === "group.participants") {
        const groupId = typeof record.groupId === "string" ? record.groupId : undefined;
        const action = typeof record.action === "string" ? record.action : undefined;
        const participants = Array.isArray(record.participants)
          ? (record.participants as WhatsAppGroupParticipant[])
          : [];
        if (!groupId || !action || participants.length === 0) {
          return { type: "ignored", reason: "invalid_group_participants_event", sessionId };
        }
        return {
          type: "group.participants",
          event: {
            sessionId,
            groupId,
            action: (["add", "remove", "promote", "demote"].includes(action) ? action : "modify") as
              | WhatsAppGroupParticipantAction
              | "modify",
            participants,
            author: typeof record.author === "string" ? record.author : null,
            occurredAt,
          },
        };
      }
      const groups = Array.isArray(record.groups) ? (record.groups as WhatsAppGroupMetadata[]) : [];
      if (groups.length === 0) return { type: "ignored", reason: "empty_group_event", sessionId };
      return {
        type: "group.metadata",
        event: { sessionId, kind: record.kind === "update" ? "update" : "upsert", groups, occurredAt },
      };
    }

    if (eventName === "message.receipt" || eventName === "message.reaction") {
      const event = asRecord(record.payload);
      const sessionId = typeof event?.sessionId === "string" ? event.sessionId : undefined;
      if (!event || !sessionId) return { type: "ignored", reason: "missing_session" };
      if (!this.resolveRiskProfile(sessionId)) return { type: "ignored", reason: "unknown_session", sessionId };
      return eventName === "message.receipt"
        ? { type: "message.receipt", event: event as unknown as MessageReceiptEvent }
        : { type: "message.reaction", event: event as unknown as MessageReactionEvent };
    }

    if (typeof record.messageId === "string" && typeof record.chatId === "string") {
      if (record.fromMe === true) return { type: "ignored", reason: "message_from_me" };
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
    const messageId = input.messageId ?? `inmem_msg_${++this.sequence}`;
    const parsed = InboundChannelMessageSchema.parse({
      messageId,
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
      ...(input.mentionedIds !== undefined ? { mentionedIds: input.mentionedIds } : {}),
      ...(input.quoted !== undefined ? { quoted: input.quoted } : {}),
      timestamp: input.timestamp ?? new Date(this.now()).toISOString(),
      ...(input.senderLid !== undefined ? { senderLid: input.senderLid } : {}),
      procedencia: input.procedencia ?? (input.text && !input.media ? "digitada" : "desconhecida"),
      horarioDoProvedor: input.horarioDoProvedor ?? true,
      idDoProvedor: input.idDoProvedor === undefined ? messageId : input.idDoProvedor,
      remetenteResolvido: input.remetenteResolvido ?? input.senderLid === undefined,
    });
    return parsed;
  }

  /** Payload de entrega, leitura ou falha de uma mensagem enviada. */
  simulateReceipt(input: Omit<MessageReceiptEvent, "em"> & { em?: string }): Record<string, unknown> {
    return { event: "message.receipt", payload: { em: new Date(this.now()).toISOString(), ...input } };
  }

  /** Payload de reação de uma pessoa. */
  simulateReaction(
    input: Pick<MessageReactionEvent, "sessionId" | "messageId" | "senderPhone"> & Partial<MessageReactionEvent>,
  ): Record<string, unknown> {
    const payload: MessageReactionEvent = {
      chatId: `${input.senderPhone}@c.us`,
      isGroup: false,
      emoji: "👍",
      remetenteResolvido: input.senderLid === undefined,
      idDoProvedor: `inmem_reaction_${++this.sequence}`,
      em: new Date(this.now()).toISOString(),
      ...input,
    };
    return { event: "message.reaction", payload };
  }

  /** Payload (formato do driver em memória) de entrada/saída de participantes. */
  simulateGroupParticipants(input: {
    sessionId: string;
    groupId: string;
    action: WhatsAppGroupParticipantAction | "modify";
    participants: WhatsAppGroupParticipant[];
    author?: string;
  }): Record<string, unknown> {
    return { event: "group.participants", ...input };
  }

  /** Payload (formato do driver em memória) de metadados de grupos. */
  simulateGroupMetadata(input: {
    sessionId: string;
    kind?: "upsert" | "update";
    groups: WhatsAppGroupMetadata[];
  }): Record<string, unknown> {
    return { event: "group.metadata", kind: input.kind ?? "upsert", sessionId: input.sessionId, groups: input.groups };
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
    if (message.mediaUrl) exigirUrlDeMidiaPublica(message.mediaUrl);
    const arquivo = documentoDaMensagem(message);
    const { documento: _bytes, ...semDocumento } = message;
    const now = this.now();
    const result: ChannelSendResult = {
      providerMessageId: `inmem_${++this.sequence}`,
      sessionId: message.sessionId,
      chatId: message.chatId,
      timestamp: new Date(now).toISOString(),
    };
    this.sentRecords.push({
      message: semDocumento,
      ...(arquivo
        ? {
            documento: {
              nomeArquivo: arquivo.nomeArquivo,
              mimeType: arquivo.mimeType,
              tamanho: arquivo.bytes.length,
              sha256: createHash("sha256").update(arquivo.bytes).digest("hex"),
            },
          }
        : {}),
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
    this.groupMeta.delete(sessionId);
  }

  async listGroups(sessionId: string): Promise<WhatsAppGroupInfo[]> {
    const listed = [...(this.groupsBySession.get(sessionId) ?? [])];
    for (const meta of this.groupMeta.get(sessionId)?.values() ?? []) {
      if (!listed.some((g) => g.id === meta.id)) listed.push({ id: meta.id, subject: meta.subject, size: meta.size });
    }
    return listed.sort((a, b) => a.subject.localeCompare(b.subject, "pt-BR"));
  }

  // ---- Grupos de Área e perfil do número (ADR-0015) -------------------------

  setBotIdentities(sessionId: string, ids: readonly string[]): void {
    this.botIdsBySession.set(sessionId, [...ids]);
  }

  getBotIdentities(sessionId: string): string[] {
    return [...(this.botIdsBySession.get(sessionId) ?? [])];
  }

  /** Simula pessoas cuja privacidade impede adicionar a grupos (recebem convite). */
  setPrivacyBlocked(phones: readonly string[]): void {
    this.privacyBlocked.clear();
    for (const p of phones) this.privacyBlocked.add(p.replace(/\D/g, ""));
  }

  /** Simula números sem WhatsApp (ficam de fora ao criar o grupo). */
  setWithoutWhatsapp(phones: readonly string[]): void {
    this.withoutWhatsapp.clear();
    for (const p of phones) this.withoutWhatsapp.add(p.replace(/\D/g, ""));
  }

  /** Grupo já existente em que o número está (ex.: criado fora do Admin). */
  setGroupMetadata(sessionId: string, meta: WhatsAppGroupMetadata): void {
    const groups = this.groupMeta.get(sessionId) ?? new Map<string, WhatsAppGroupMetadata>();
    groups.set(meta.id, structuredClone(meta));
    this.groupMeta.set(sessionId, groups);
  }

  /** Mídia disponível para download sob demanda (`downloadMediaByRef`). */
  setMedia(messageId: string, media: DownloadedMedia): void {
    this.mediaByMessageId.set(messageId, media);
  }

  failNextGroupOperation(error: Error = new Error("Simulated group failure")): void {
    this.nextGroupError = error;
  }

  getGroupOperations(): InMemoryGroupOperation[] {
    return this.groupOperations.map((op) => ({ ...op }));
  }

  getProfile(sessionId: string): { name?: string; picture?: string } {
    return { ...(this.profileBySession.get(sessionId) ?? {}) };
  }

  private takeGroupError(): void {
    if (this.nextGroupError) {
      const error = this.nextGroupError;
      this.nextGroupError = null;
      throw error;
    }
  }

  private requireGroup(sessionId: string, groupId: string): WhatsAppGroupMetadata {
    const group = this.groupMeta.get(sessionId)?.get(groupId);
    if (!group) throw new Error(`Grupo ${mascararContato(groupId)} não encontrado na sessão ${sessionId}.`);
    return group;
  }

  private botJid(): string {
    return `${this.botPhone}@s.whatsapp.net`;
  }

  async createGroup(sessionId: string, input: CreateWhatsAppGroupInput): Promise<WhatsAppGroupMetadata> {
    if (!this.resolveRiskProfile(sessionId)) throw new Error(`Unknown in-memory session: ${sessionId}`);
    this.takeGroupError();
    const subject = input.subject.trim();
    if (!subject) throw new Error("O nome do grupo é obrigatório.");
    const phones = [...new Set(input.participants.map((p) => p.replace(/\D/g, "")).filter((p) => p.length >= 8))];
    const withWhatsapp = phones.filter((p) => !this.withoutWhatsapp.has(p));
    if (withWhatsapp.length === 0) throw new Error("O grupo precisa de pelo menos um participante com WhatsApp.");
    const id = `1203630${String(++this.sequence).padStart(11, "0")}@g.us`;
    const participants: WhatsAppGroupParticipant[] = [
      { id: this.botJid(), phone: this.botPhone, name: null, admin: "superadmin" },
      ...withWhatsapp
        .filter((p) => !this.privacyBlocked.has(p))
        .map((p) => ({ id: `${p}@s.whatsapp.net`, phone: p, name: null, admin: null })),
    ];
    const meta: WhatsAppGroupMetadata = {
      id,
      subject,
      size: participants.length,
      description: input.description?.trim() || null,
      owner: this.botJid(),
      announce: false,
      restrict: false,
      participants,
    };
    this.setGroupMetadata(sessionId, meta);
    this.groupOperations.push({ op: "create", sessionId, groupId: id, detail: { subject, participants: phones } });
    return structuredClone(meta);
  }

  async getGroupInfo(sessionId: string, groupId: string): Promise<WhatsAppGroupMetadata | null> {
    const group = this.groupMeta.get(sessionId)?.get(groupId);
    return group ? structuredClone(group) : null;
  }

  async getGroupParticipants(sessionId: string, groupId: string): Promise<WhatsAppGroupParticipant[]> {
    return structuredClone(this.requireGroup(sessionId, groupId).participants ?? []);
  }

  async updateGroupParticipants(
    sessionId: string,
    groupId: string,
    action: WhatsAppGroupParticipantAction,
    participants: readonly string[],
    options: UpdateGroupParticipantsOptions = {},
  ): Promise<WhatsAppGroupParticipantResult[]> {
    this.takeGroupError();
    const group = this.requireGroup(sessionId, groupId);
    const list = group.participants ?? [];
    const results: WhatsAppGroupParticipantResult[] = [];
    for (const raw of participants) {
      const phone = raw.includes("@") ? raw.split("@")[0]!.replace(/\D/g, "") : raw.replace(/\D/g, "");
      const jid = `${phone}@s.whatsapp.net`;
      const index = list.findIndex((p) => p.phone === phone || p.id === jid);
      const result = (outcome: WhatsAppGroupParticipantResult["outcome"], status: string, extra = {}) =>
        results.push({ participant: raw, jid, outcome, status, ...extra });
      if (action === "add") {
        if (index >= 0) result("already", "409");
        else if (this.withoutWhatsapp.has(phone)) result("not_found", "404");
        else if (this.privacyBlocked.has(phone)) {
          result("privacy", "403", options.inviteOnAddFailure ? { inviteSent: true } : {});
        } else {
          list.push({ id: jid, phone, name: null, admin: null });
          result("ok", "200");
        }
      } else if (index < 0) {
        result("not_found", "404");
      } else if (action === "remove") {
        list.splice(index, 1);
        result("ok", "200");
      } else {
        list[index] = { ...list[index]!, admin: action === "promote" ? "admin" : null };
        result("ok", "200");
      }
    }
    group.participants = list;
    group.size = list.length;
    this.groupOperations.push({ op: "participants", sessionId, groupId, detail: { action, participants: [...participants] } });
    return results;
  }

  async getGroupInviteLink(sessionId: string, groupId: string): Promise<string> {
    this.requireGroup(sessionId, groupId);
    this.groupOperations.push({ op: "invite", sessionId, groupId });
    return `https://chat.whatsapp.com/INMEM${groupId.replace(/\D/g, "").slice(-10)}`;
  }

  async updateGroupSubject(sessionId: string, groupId: string, subject: string): Promise<void> {
    this.requireGroup(sessionId, groupId).subject = subject.trim();
    this.groupOperations.push({ op: "subject", sessionId, groupId, detail: subject });
  }

  async updateGroupDescription(sessionId: string, groupId: string, description: string): Promise<void> {
    this.requireGroup(sessionId, groupId).description = description;
    this.groupOperations.push({ op: "description", sessionId, groupId, detail: description });
  }

  async updateGroupPicture(sessionId: string, groupId: string, image: string): Promise<void> {
    this.requireGroup(sessionId, groupId);
    this.groupOperations.push({ op: "picture", sessionId, groupId, detail: image.slice(0, 80) });
  }

  async updateGroupSetting(sessionId: string, groupId: string, setting: WhatsAppGroupSetting): Promise<void> {
    const group = this.requireGroup(sessionId, groupId);
    if (setting === "locked" || setting === "unlocked") group.restrict = setting === "locked";
    else group.announce = setting === "announcement";
    this.groupOperations.push({ op: "setting", sessionId, groupId, detail: setting });
  }

  async updateProfileName(sessionId: string, name: string): Promise<void> {
    this.profileBySession.set(sessionId, { ...this.profileBySession.get(sessionId), name: name.trim() });
    this.groupOperations.push({ op: "profile_name", sessionId, detail: name });
  }

  async updateProfilePicture(sessionId: string, picture: string): Promise<void> {
    this.profileBySession.set(sessionId, { ...this.profileBySession.get(sessionId), picture });
    this.groupOperations.push({ op: "profile_picture", sessionId, detail: picture.slice(0, 80) });
  }

  async sendReaction(sessionId: string, ref: WhatsAppMessageRef, emoji: string): Promise<void> {
    this.groupOperations.push({ op: "reaction", sessionId, groupId: ref.chatId, detail: { ...ref, emoji } });
  }

  async downloadMediaByRef(_sessionId: string, ref: WhatsAppMessageRef): Promise<DownloadedMedia | null> {
    const media = this.mediaByMessageId.get(ref.messageId);
    return media ? { ...media, buffer: Buffer.from(media.buffer) } : null;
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
        ...(record.documento ? { documento: { ...record.documento } } : {}),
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
