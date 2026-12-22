import { randomUUID, timingSafeEqual } from "node:crypto";
import {
  InboundChannelMessageSchema,
  mascararTexto,
  type InboundChannelMessage,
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
  type MessageReceiptEvent,
  type PairingCodeResult,
  type QrCodeResult,
  type SessionStatus,
  type SessionStatusSnapshot,
  type StartSessionResult,
  type UpdateGroupParticipantsOptions,
  type WebhookSignatureVerificationInput,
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
import {
  conferirDestinoDaMidia,
  documentoDaMensagem,
  exigirImagemPublica,
  mascararErro,
  type RedeDeMidia,
} from "../protecao.js";
import { contextosDe, desembrulhar, horarioInformado, procedenciaDe, tipoDaCitada } from "./conteudo.js";
import { verifyHmacSignature, type FetchLike } from "./waha-gows.js";

export interface EvolutionApiDriverOptions {
  /** Base URL da Evolution API v2, ex.: `https://evolution.187-127-1-42.sslip.io`. */
  baseUrl: string;
  /** Chave global ou da instância enviada no header `apikey`. */
  apiKey: string;
  /** Segredo compartilhado enviado nos webhooks (`x-webhook-secret` / `authorization`) ou HMAC. */
  webhookSecret?: string;
  /** Aceita webhook sem assinatura apenas em dev/teste (quando não há segredo configurado). */
  allowUnsignedWebhooks?: boolean;
  /** URL pública de webhook configurada automaticamente ao criar/iniciar instâncias. */
  webhookUrl?: string;
  /** Sessões isoladas mapeadas por perfil de risco. */
  sessions: WhatsAppSessionsConfig;
  /** Perfil fallback para sessões não pré-registradas (omitir para rejeitar desconhecidas). */
  defaultRiskProfile?: SessionRiskProfile;
  /** Identidades conhecidas do bot (JIDs/telefones) para detecção de menção/reply. */
  botIds?: readonly string[];
  fetch?: FetchLike;
  /** Rede usada só para conferir o destino da mídia que a Evolution vai baixar. */
  redeDeMidia?: RedeDeMidia;
  now?: () => number;
}

export class EvolutionApiError extends Error {
  readonly status: number;
  readonly url: string;
  readonly body: string;

  constructor(message: string, status: number, url: string, body: string) {
    // Rota, corpo e mensagem do provedor trazem telefone e conversa.
    super(mascararTexto(message));
    this.name = "EvolutionApiError";
    this.status = status;
    this.url = mascararTexto(url);
    this.body = mascararTexto(body);
  }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

function asString(value: unknown): string | undefined {
  if (typeof value === "string" && value.length > 0) return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return undefined;
}

function firstString(...values: unknown[]): string | undefined {
  for (const v of values) {
    const s = asString(v);
    if (s !== undefined) return s;
  }
  return undefined;
}

function stripDeviceSuffix(jid: string): string {
  const trimmed = jid.trim();
  const at = trimmed.indexOf("@");
  if (at === -1) return trimmed.split(":")[0] ?? trimmed;
  const user = (trimmed.slice(0, at).split(":")[0] ?? "").trim();
  const domain = trimmed.slice(at + 1).trim();
  return `${user}@${domain}`;
}

function jidToDigits(jid: string): string {
  const cleaned = stripDeviceSuffix(jid).toLowerCase();
  const at = cleaned.indexOf("@");
  const user = at === -1 ? cleaned : cleaned.slice(0, at);
  return user.replace(/\D/g, "");
}

function isLidJid(jid: string | undefined): boolean {
  return typeof jid === "string" && jid.toLowerCase().endsWith("@lid");
}

function isPhoneJid(jid: string | undefined): boolean {
  if (!jid) return false;
  const lower = jid.toLowerCase();
  return lower.endsWith("@s.whatsapp.net") || lower.endsWith("@c.us");
}

function headerValue(
  headers: Record<string, string | string[] | undefined> | undefined,
  name: string,
): string | undefined {
  if (!headers) return undefined;
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target) {
      return Array.isArray(v) ? v[0] : v;
    }
  }
  return undefined;
}

function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
}

function toIsoTimestamp(value: unknown, fallbackNow: () => number): string {
  if (typeof value === "number" && Number.isFinite(value)) {
    const ms = Math.abs(value) < 1e12 ? value * 1000 : value;
    const d = new Date(ms);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  if (typeof value === "string") {
    const t = value.trim();
    if (/^\d+$/.test(t)) return toIsoTimestamp(Number(t), fallbackNow);
    const d = new Date(t);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  return new Date(fallbackNow()).toISOString();
}

export function normalizeEvolutionState(raw: unknown, statusReason?: unknown): SessionStatus {
  const s = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  switch (s) {
    case "open":
    case "connected":
    case "working":
      return "WORKING";
    case "connecting":
    case "starting":
      return "STARTING";
    case "qrcode":
    case "qr":
    case "scan_qr_code":
      return "SCAN_QR_CODE";
    case "close":
    case "closed":
    case "disconnected":
    case "stopped": {
      const reason = typeof statusReason === "number" ? statusReason : Number(statusReason);
      // 401 (loggedOut) ou 408/515 exigem atenção/novo QR
      if (reason === 401) return "SCAN_QR_CODE";
      if (Number.isFinite(reason) && reason >= 400 && reason !== 200) return "FAILED";
      return "STOPPED";
    }
    case "failed":
    case "error":
      return "FAILED";
    default:
      return "UNKNOWN";
  }
}

function matchesBotIdentity(candidate: string, botIds: readonly string[]): boolean {
  const cDigits = jidToDigits(candidate);
  const cNorm = stripDeviceSuffix(candidate).toLowerCase();
  for (const botId of botIds) {
    const bNorm = stripDeviceSuffix(botId).toLowerCase();
    if (cNorm === bNorm) return true;
    const bDigits = jidToDigits(botId);
    if (cDigits.length >= 8 && bDigits.length >= 8) {
      if (cDigits === bDigits || cDigits.endsWith(bDigits.slice(-8)) && bDigits.slice(0, 4) === cDigits.slice(0, 4)) {
        return true;
      }
    }
  }
  return false;
}

function inferEvolutionMediaType(url: string): { mediatype: "image" | "document" | "audio"; mimetype: string; fileName: string } {
  const clean = (url.split("?")[0] ?? url).toLowerCase();
  const segments = clean.split("/");
  const fileName = segments[segments.length - 1] || "file";
  if (clean.endsWith(".pdf")) return { mediatype: "document", mimetype: "application/pdf", fileName };
  if (clean.endsWith(".csv")) return { mediatype: "document", mimetype: "text/csv", fileName };
  if (clean.endsWith(".xlsx")) {
    return { mediatype: "document", mimetype: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", fileName };
  }
  if (clean.endsWith(".ogg") || clean.endsWith(".mp3") || clean.endsWith(".m4a")) {
    return { mediatype: "audio", mimetype: clean.endsWith(".mp3") ? "audio/mpeg" : "audio/ogg", fileName };
  }
  if (clean.endsWith(".png")) return { mediatype: "image", mimetype: "image/png", fileName };
  if (clean.endsWith(".webp")) return { mediatype: "image", mimetype: "image/webp", fileName };
  return { mediatype: "image", mimetype: "image/jpeg", fileName: fileName.includes(".") ? fileName : "image.jpg" };
}

/** Mensagens que chegam como texto. A Evolution 2.3.7 troca `extendedTextMessage` por `conversation`. */
const TIPOS_DE_TEXTO = new Set(["conversation", "extendedTextMessage", "ephemeralMessage"]);

/** `status` de MESSAGES_UPDATE (src/utils/renderStatus.ts, 2.3.7). `PENDING` e `SERVER_ACK` não provam entrega. */
const ESTADO_DO_RECIBO: Record<string, MessageReceiptEvent["estado"]> = {
  ERROR: "falhou",
  DELIVERY_ACK: "entregue",
  READ: "lida",
  PLAYED: "lida",
};

const PHONE_DIGITS_RE = /^\d{8,15}$/;

/**
 * Telefone de um participante. A Evolution manda `phoneNumber` como JID (`<dígitos>@s.whatsapp.net`)
 * ou, quando não resolve o LID, repete o próprio LID sem o domínio: esse caso não é telefone.
 */
function participantPhone(id: string, rawPhone: string | undefined): string | null {
  if (rawPhone) {
    if (rawPhone.includes("@")) {
      if (!isPhoneJid(rawPhone)) return null;
      const digits = jidToDigits(rawPhone);
      return PHONE_DIGITS_RE.test(digits) ? digits : null;
    }
    const digits = rawPhone.replace(/\D/g, "");
    if (isLidJid(id) && digits === jidToDigits(id)) return null;
    if (PHONE_DIGITS_RE.test(digits)) return digits;
  }
  if (isPhoneJid(id)) {
    const digits = jidToDigits(id);
    return PHONE_DIGITS_RE.test(digits) ? digits : null;
  }
  return null;
}

/** Participante como a Evolution informa: texto (JID/LID) ou objeto `{ id, phoneNumber?, admin?, name? }`. */
export function parseEvolutionParticipant(raw: unknown): WhatsAppGroupParticipant | null {
  if (typeof raw === "string") {
    const id = stripDeviceSuffix(raw);
    if (!id.includes("@")) return null;
    return { id, phone: participantPhone(id, undefined), name: null, admin: null };
  }
  const rec = asRecord(raw);
  if (!rec) return null;
  const rawId = firstString(rec.id, rec.jid, rec.lid);
  if (!rawId || !rawId.includes("@")) return null;
  const id = stripDeviceSuffix(rawId);
  const alt = firstString(rec.phoneNumber, rec.pn, firstString(rec.jid) !== rawId ? rec.jid : undefined);
  const adminRaw = firstString(rec.admin)?.toLowerCase();
  const admin =
    adminRaw === "superadmin" || rec.isSuperAdmin === true
      ? "superadmin"
      : adminRaw === "admin" || rec.isAdmin === true
        ? "admin"
        : null;
  const name = firstString(rec.name, rec.notify, rec.pushName, rec.verifiedName) ?? null;
  return { id, phone: participantPhone(id, alt), name, admin };
}

function parseParticipantList(raw: unknown): WhatsAppGroupParticipant[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: WhatsAppGroupParticipant[] = [];
  for (const item of raw) {
    const p = parseEvolutionParticipant(item);
    if (!p || seen.has(p.id)) continue;
    seen.add(p.id);
    out.push(p);
  }
  return out;
}

/** Metadados completos de um grupo (`groupMetadata` do Baileys, `findGroupInfos`, `groups.upsert`). */
export function parseEvolutionGroupMetadata(raw: unknown): WhatsAppGroupMetadata | null {
  const rec = asRecord(raw);
  const id = firstString(rec?.id);
  if (!rec || !id || !id.toLowerCase().endsWith("@g.us")) return null;
  const participants = Array.isArray(rec.participants) ? parseParticipantList(rec.participants) : undefined;
  const description = firstString(rec.desc, rec.description);
  const owner = firstString(rec.owner);
  return {
    id,
    subject: firstString(rec.subject, rec.name) ?? id,
    size: typeof rec.size === "number" ? rec.size : (participants?.length ?? 0),
    description: description ?? null,
    owner: owner ?? null,
    ...(typeof rec.announce === "boolean" ? { announce: rec.announce } : {}),
    ...(typeof rec.restrict === "boolean" ? { restrict: rec.restrict } : {}),
    ...(participants ? { participants } : {}),
  };
}

/** Atualização parcial de grupo (`groups.update`): só os campos presentes no evento. */
function parseEvolutionGroupUpdate(raw: unknown): (Partial<WhatsAppGroupMetadata> & { id: string }) | null {
  const rec = asRecord(raw);
  const id = firstString(rec?.id);
  if (!rec || !id || !id.toLowerCase().endsWith("@g.us")) return null;
  const subject = firstString(rec.subject);
  const description = rec.desc !== undefined || rec.description !== undefined ? (firstString(rec.desc, rec.description) ?? null) : undefined;
  const participants = Array.isArray(rec.participants) ? parseParticipantList(rec.participants) : undefined;
  return {
    id,
    ...(subject ? { subject } : {}),
    ...(description !== undefined ? { description } : {}),
    ...(typeof rec.announce === "boolean" ? { announce: rec.announce } : {}),
    ...(typeof rec.restrict === "boolean" ? { restrict: rec.restrict } : {}),
    ...(participants ? { participants, size: participants.length } : {}),
  };
}

const PARTICIPANT_STATUS_OUTCOME: Record<string, WhatsAppGroupParticipantResult["outcome"]> = {
  "200": "ok",
  "403": "privacy",
  "408": "left_recently",
  "409": "already",
  "404": "not_found",
};

/** Normaliza o pedido de participantes: dígitos E.164 (ou JID/LID mantidos), sem repetição. */
function normalizeParticipantInputs(participants: readonly string[]): string[] {
  const out: string[] = [];
  for (const raw of participants) {
    const value = raw.trim();
    const normalized = value.includes("@") ? stripDeviceSuffix(value) : value.replace(/\D/g, "");
    if (normalized.length < 8 || out.includes(normalized)) continue;
    out.push(normalized);
  }
  return out;
}

/**
 * Driver oficial para **Evolution API v2.3+** (multi-sessão open-source via Baileys).
 * Suporta QR Code, Pairing Code (8 dígitos), auto-descoberta de grupos, resolução de LIDs,
 * indicador de digitação (`composing`), download de mídia base64 e webhooks autenticados.
 */
export class EvolutionApiDriver implements ChannelDriver {
  readonly driverKind = "evolution" as const;

  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly webhookSecret: string | undefined;
  private readonly allowUnsignedWebhooks: boolean;
  private readonly webhookUrl: string | undefined;
  private readonly sessions: Map<string, SessionRiskProfile>;
  private readonly defaultRiskProfile: SessionRiskProfile | undefined;
  private readonly botIds: readonly string[];
  private readonly fetchImpl: FetchLike;
  private readonly redeDeMidia: RedeDeMidia;
  private readonly now: () => number;
  /** Identidades aprendidas de cada número (LID), além do JID do dono da instância. */
  private readonly sessionBotIds = new Map<string, string[]>();

  constructor(options: EvolutionApiDriverOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.apiKey = options.apiKey;
    this.webhookSecret = options.webhookSecret;
    this.allowUnsignedWebhooks = options.allowUnsignedWebhooks === true;
    this.webhookUrl = options.webhookUrl;
    this.sessions = normalizeSessionsConfig(options.sessions);
    this.defaultRiskProfile = options.defaultRiskProfile;
    this.botIds = options.botIds ?? [];
    this.fetchImpl = options.fetch ?? ((input, init) => fetch(input, init));
    this.redeDeMidia = options.redeDeMidia ?? {};
    this.now = options.now ?? (() => Date.now());
  }

  registerSession(sessionId: string, riskProfile: SessionRiskProfile): void {
    this.sessions.set(sessionId, riskProfile);
  }

  unregisterSession(sessionId: string): void {
    this.sessions.delete(sessionId);
    this.sessionBotIds.delete(sessionId);
  }

  setBotIdentities(sessionId: string, ids: readonly string[]): void {
    const clean = [...new Set(ids.map((id) => id.trim()).filter((id) => id.length > 0))];
    if (clean.length === 0) this.sessionBotIds.delete(sessionId);
    else this.sessionBotIds.set(sessionId, clean);
  }

  private botIdentities(sessionId: string, instanceOwner: string | undefined): string[] {
    return [
      ...this.botIds,
      ...(this.sessionBotIds.get(sessionId) ?? []),
      ...(instanceOwner ? [instanceOwner] : []),
    ];
  }

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    return {
      Accept: "application/json",
      apikey: this.apiKey,
      ...extra,
    };
  }

  private async request(path: string, init: RequestInit, timeoutMs = 15_000): Promise<Response> {
    const url = `${this.baseUrl}${path}`;
    const signal = init.signal ?? AbortSignal.timeout(timeoutMs);
    try {
      return await this.fetchImpl(url, { ...init, signal });
    } catch (error) {
      throw mascararErro(error, null);
    }
  }

  private async readErrorBody(response: Response): Promise<string> {
    try {
      return (await response.text()).slice(0, 500);
    } catch {
      return "";
    }
  }

  private resolveRiskProfile(sessionId: string): SessionRiskProfile | undefined {
    return this.sessions.get(sessionId) ?? this.defaultRiskProfile;
  }

  verifyWebhookSignature(input: WebhookSignatureVerificationInput): boolean {
    const secret = input.secret ?? this.webhookSecret;
    if (!secret) return this.allowUnsignedWebhooks;

    // 1. Header compartilhado configurado no webhook da Evolution API (`x-webhook-secret` / `x-evolution-secret`)
    const headerSecret =
      headerValue(input.headers, "x-webhook-secret") ??
      headerValue(input.headers, "x-evolution-secret");
    if (headerSecret && safeEqual(headerSecret.trim(), secret)) {
      return true;
    }

    // 2. Authorization: Bearer <secret>
    const authHeader = headerValue(input.headers, "authorization");
    if (authHeader) {
      const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
      if (match?.[1] && safeEqual(match[1].trim(), secret)) {
        return true;
      }
    }

    // 3. Fallback para HMAC (caso um proxy/Evolution assine o corpo)
    if (input.signature || headerValue(input.headers, "x-webhook-hmac")) {
      return verifyHmacSignature(input, secret, input.algorithm ?? "sha256");
    }

    return false;
  }

  parseWebhookEvent(payload: unknown): ChannelWebhookEvent {
    const root = asRecord(payload);
    if (!root) return { type: "ignored", reason: "invalid_payload" };

    const rawEvent = firstString(root.event)?.toLowerCase().replace(/_/g, ".");
    const sessionId = firstString(root.instance, root.instanceName, root.session);
    if (!sessionId) return { type: "ignored", reason: "missing_session" };

    const riskProfile = this.resolveRiskProfile(sessionId);
    if (!riskProfile) return { type: "ignored", reason: "unknown_session", sessionId };

    const occurredAt = toIsoTimestamp(root.date_time ?? root.timestamp, this.now);

    // Grupos (ADR-0015): o número entrou ou criou um grupo, ou o grupo mudou.
    if (rawEvent === "groups.upsert" || rawEvent === "groups.update") {
      const items = Array.isArray(root.data) ? root.data : root.data !== undefined ? [root.data] : [];
      const kind = rawEvent === "groups.upsert" ? "upsert" : "update";
      const groups =
        kind === "upsert"
          ? items.map(parseEvolutionGroupMetadata).filter((g): g is WhatsAppGroupMetadata => g !== null)
          : items
              .map(parseEvolutionGroupUpdate)
              .filter((g): g is Partial<WhatsAppGroupMetadata> & { id: string } => g !== null);
      if (groups.length === 0) return { type: "ignored", reason: "empty_group_event", sessionId };
      return {
        type: "group.metadata",
        event: { sessionId, kind, groups: groups as WhatsAppGroupMetadata[], occurredAt },
      };
    }

    if (rawEvent === "group-participants.update" || rawEvent === "group.participants.update") {
      const update = asRecord(root.data);
      const groupId = firstString(update?.id);
      const action = firstString(update?.action)?.toLowerCase();
      if (!update || !groupId || !groupId.toLowerCase().endsWith("@g.us") || !action) {
        return { type: "ignored", reason: "invalid_group_participants_event", sessionId };
      }
      const resolved = Array.isArray(update.participantsData) ? parseParticipantList(update.participantsData) : [];
      const base = parseParticipantList(update.participants);
      // `participantsData` traz o telefone resolvido; `participants` é a lista original.
      const participants = base.map((p) => {
        const r = resolved.find((x) => x.id === p.id);
        return r ? { ...p, phone: p.phone ?? r.phone, name: p.name ?? r.name } : p;
      });
      for (const r of resolved) if (!participants.some((p) => p.id === r.id)) participants.push(r);
      if (participants.length === 0) return { type: "ignored", reason: "invalid_group_participants_event", sessionId };
      const normalizedAction =
        action === "add" || action === "remove" || action === "promote" || action === "demote" ? action : "modify";
      return {
        type: "group.participants",
        event: {
          sessionId,
          groupId,
          action: normalizedAction,
          participants,
          author: firstString(update.author) ?? null,
          occurredAt,
        },
      };
    }

    const data = asRecord(root.data) ?? {};

    // Evento de conexão / status de sessão
    if (rawEvent === "connection.update" || rawEvent === "connection-update") {
      const state = firstString(data.state, data.status, root.state);
      const statusReason = data.statusReason;
      const status = normalizeEvolutionState(state, statusReason);
      const ownerRaw = firstString(data.wuid, root.sender, data.ownerJid);
      const phoneNumber = ownerRaw ? jidToDigits(ownerRaw) || null : undefined;
      const snapshot: SessionStatusSnapshot = {
        sessionId,
        status,
        updatedAt: toIsoTimestamp(root.date_time ?? root.timestamp, this.now),
        ...(phoneNumber !== undefined ? { phoneNumber } : {}),
        raw: payload,
      };
      return { type: "session.status", status: snapshot };
    }

    if (rawEvent === "qrcode.updated" || rawEvent === "qrcode-updated") {
      return {
        type: "session.status",
        status: {
          sessionId,
          status: "SCAN_QR_CODE",
          updatedAt: toIsoTimestamp(root.date_time ?? root.timestamp, this.now),
          raw: payload,
        },
      };
    }

    // whatsapp.baileys.service.ts (2.3.7), 'messages.update': { keyId, remoteJid, fromMe, participant, status }.
    if (rawEvent === "messages.update" || rawEvent === "messages-update") {
      const providerMessageId = firstString(data.keyId);
      const chat = firstString(data.remoteJid)?.toLowerCase();
      const estado = ESTADO_DO_RECIBO[firstString(data.status)?.toUpperCase() ?? ""];
      if (!estado || !providerMessageId) return { type: "ignored", reason: "receipt_not_conclusive", sessionId };
      if (data.fromMe !== true) return { type: "ignored", reason: "receipt_not_from_me", sessionId };
      // Num grupo, uma pessoa que leu não quer dizer que o grupo leu.
      if (!chat || /@(g\.us|broadcast|newsletter)$/.test(chat)) return { type: "ignored", reason: "receipt_not_private", sessionId };
      // O evento não traz a hora do recibo, e `date_time` é a hora local do servidor escrita como UTC.
      return {
        type: "message.receipt",
        event: { sessionId, providerMessageId, estado, em: new Date(this.now()).toISOString() },
      };
    }

    if (rawEvent !== "messages.upsert" && rawEvent !== "messages-upsert") {
      return { type: "ignored", reason: `unsupported_event:${rawEvent ?? "unknown"}`, sessionId };
    }

    const key = asRecord(data.key);
    if (!key) return { type: "ignored", reason: "missing_message_key", sessionId };
    if (key.fromMe === true || key.fromMe === "true") return { type: "ignored", reason: "message_from_me", sessionId };

    const remoteJid = firstString(key.remoteJid);
    if (!remoteJid) return { type: "ignored", reason: "missing_chat_id", sessionId };
    if (remoteJid === "status@broadcast" || remoteJid.endsWith("@broadcast") || remoteJid.endsWith("@newsletter")) {
      return { type: "ignored", reason: "broadcast_ignored", sessionId };
    }

    const isGroup = remoteJid.toLowerCase().endsWith("@g.us");
    const remoteJidAlt = firstString(key.remoteJidAlt, data.remoteJidAlt);
    const participant = firstString(key.participant, data.participant);
    const participantAlt = firstString(key.participantAlt, data.participantAlt);

    // Resolução de LID: prioriza o JID baseado em telefone (`@s.whatsapp.net` / `@c.us`) quando o principal for `@lid`.
    let senderJid: string;
    let senderLid: string | undefined;
    if (isGroup) {
      if (isLidJid(participant) && isPhoneJid(participantAlt)) {
        senderJid = participantAlt!;
        senderLid = participant;
      } else {
        senderJid = participant ?? participantAlt ?? remoteJid;
        if (isLidJid(participant)) senderLid = participant;
      }
    } else {
      if (isLidJid(remoteJid) && isPhoneJid(remoteJidAlt)) {
        senderJid = remoteJidAlt!;
        senderLid = remoteJid;
      } else {
        senderJid = remoteJid;
        if (isLidJid(remoteJid)) senderLid = remoteJid;
      }
    }

    const senderPhone = jidToDigits(senderJid);
    if (senderPhone.length < 5) {
      return { type: "ignored", reason: "invalid_sender", sessionId };
    }

    // Para responder DM, prefere o JID original (Evolution aceita tanto `@s.whatsapp.net` quanto `@lid`, ou `remoteJidAlt`).
    const replyChatId = isGroup ? remoteJid : (isPhoneJid(remoteJidAlt) ? remoteJidAlt! : remoteJid);

    const remetenteResolvido = isPhoneJid(senderJid);
    const idDoProvedor = firstString(key.id) ?? null;
    const horario = horarioInformado(data.messageTimestamp);

    let rawMessage = desembrulhar(asRecord(data.message));
    // Edição: o texto novo vem dentro de `protocolMessage.editedMessage`.
    const protocolo =
      asRecord(rawMessage.protocolMessage) ??
      asRecord(asRecord(asRecord(rawMessage.editedMessage)?.message)?.protocolMessage);
    const editado = asRecord(protocolo?.editedMessage);
    if (editado) rawMessage = desembrulhar(editado);
    if (Object.keys(rawMessage).length === 0) {
      return { type: "ignored", reason: "empty_message_payload", sessionId };
    }

    const reacao = asRecord(rawMessage.reactionMessage);
    if (reacao) {
      const alvo = firstString(asRecord(reacao.key)?.id);
      if (!alvo) return { type: "ignored", reason: "invalid_reaction", sessionId };
      return {
        type: "message.reaction",
        event: {
          sessionId,
          chatId: replyChatId,
          isGroup,
          messageId: alvo,
          emoji: firstString(reacao.text) ?? null,
          senderPhone,
          ...(senderLid ? { senderLid } : {}),
          remetenteResolvido,
          idDoProvedor,
          em: horario ?? new Date(this.now()).toISOString(),
        },
      };
    }

    // Ignora mensagens de protocolo/recibo sem texto nem mídia relevante
    if (
      rawMessage.protocolMessage ||
      rawMessage.senderKeyDistributionMessage && Object.keys(rawMessage).length === 1
    ) {
      return { type: "ignored", reason: "protocol_message", sessionId };
    }

    const extText = asRecord(rawMessage.extendedTextMessage);
    const imageMsg = asRecord(rawMessage.imageMessage);
    const audioMsg = asRecord(rawMessage.audioMessage);
    const docMsg = asRecord(rawMessage.documentMessage);
    const videoMsg = asRecord(rawMessage.videoMessage);

    const text =
      firstString(
        rawMessage.conversation,
        extText?.text,
        imageMsg?.caption,
        docMsg?.caption,
        videoMsg?.caption,
      ) ?? "";

    const messageId = idDoProvedor ?? `evo_${randomUUID()}`;
    const base64Inline = firstString(rawMessage.base64, data.base64);

    let media: InboundChannelMessage["media"] | undefined;
    if (audioMsg) {
      media = {
        kind: "audio",
        mimeType: firstString(audioMsg.mimetype) ?? "audio/ogg; codecs=opus",
        mediaMessageId: messageId,
        ...(base64Inline ? { base64: base64Inline } : {}),
      };
    } else if (imageMsg) {
      const caption = firstString(imageMsg.caption);
      media = {
        kind: "image",
        mimeType: firstString(imageMsg.mimetype) ?? "image/jpeg",
        mediaMessageId: messageId,
        ...(caption ? { caption } : {}),
        ...(base64Inline ? { base64: base64Inline } : {}),
      };
    } else if (docMsg) {
      const filename = firstString(docMsg.fileName, docMsg.title);
      const caption = firstString(docMsg.caption);
      media = {
        kind: "document",
        mimeType: firstString(docMsg.mimetype) ?? "application/octet-stream",
        mediaMessageId: messageId,
        ...(filename ? { filename } : {}),
        ...(caption ? { caption } : {}),
        ...(base64Inline ? { base64: base64Inline } : {}),
      };
    } else if (videoMsg?.caption) {
      // Mesmo formato do WAHA: a legenda continua em `text`, mas a mensagem não é um texto puro.
      media = {
        kind: "document",
        mimeType: firstString(videoMsg.mimetype) ?? "video/mp4",
        mediaMessageId: messageId,
        ...(text ? { caption: text } : {}),
      };
    }

    if (!text && !media) {
      return { type: "ignored", reason: "unsupported_message_type", sessionId };
    }

    // Identidades do próprio bot (instância conectada + LID aprendido) para menção e reply em grupos.
    const instanceOwner = firstString(root.sender, data.owner);
    const botIds = this.botIdentities(sessionId, instanceOwner);

    // A Evolution tira o `contextInfo` de dentro do texto e o põe em `data.contextInfo` (prepareMessage, 2.3.7).
    const contextos = [...contextosDe(rawMessage), ...[data.contextInfo].map(asRecord).filter((c) => c !== undefined)];
    const contextInfo = contextos.find((c) => c.stanzaId || c.quotedMessage) ?? contextos[0];
    const mentionedJids = Array.isArray(contextInfo?.mentionedJid)
      ? [...new Set(contextInfo.mentionedJid.filter((x): x is string => typeof x === "string" && x.length > 0))]
      : [];
    const mentionsBot =
      mentionedJids.some((m) => matchesBotIdentity(m, botIds)) ||
      botIds.some((id) => {
        const digits = jidToDigits(id);
        return digits.length >= 8 && text.includes(`@${digits}`);
      });

    const quotedParticipant = firstString(contextInfo?.participant);
    const isReplyToBot = Boolean(quotedParticipant && matchesBotIdentity(quotedParticipant, botIds));
    const quotedId = firstString(contextInfo?.stanzaId);
    const quoted = quotedId
      ? {
          messageId: quotedId,
          ...(quotedParticipant ? { participant: stripDeviceSuffix(quotedParticipant) } : {}),
          ...tipoDaCitada(asRecord(contextInfo?.quotedMessage)),
        }
      : undefined;

    const senderName = firstString(data.pushName);
    const timestamp = horario ?? toIsoTimestamp(root.date_time, this.now);
    // Sem `messageType` não dá para saber se a versão repassa o `contextInfo`; sem o id da citada, a
    // citação não aparece em `quoted`. Nos dois casos o texto não pode passar por digitado.
    const legivel = TIPOS_DE_TEXTO.has(firstString(data.messageType) ?? "") && key.fromMe === false && !(contextInfo?.quotedMessage && !quotedId);
    const procedencia = procedenciaDe({
      conteudo: legivel ? Object.fromEntries(Object.entries(rawMessage).filter(([parte]) => parte !== "contextInfo")) : undefined,
      contextos,
      editada: editado !== undefined,
      temMidia: media !== undefined,
    });

    const parsed = InboundChannelMessageSchema.parse({
      messageId,
      sessionId,
      riskProfile,
      chatId: isGroup ? remoteJid : replyChatId,
      isGroup,
      senderPhone,
      ...(senderName ? { senderName } : {}),
      ...(senderLid ? { senderLid } : {}),
      ...(replyChatId !== remoteJid ? { replyChatId } : {}),
      text,
      ...(media ? { media } : {}),
      mentionsBot,
      isReplyToBot,
      ...(mentionedJids.length > 0 ? { mentionedIds: mentionedJids } : {}),
      ...(quoted ? { quoted } : {}),
      timestamp,
      procedencia,
      horarioDoProvedor: horario !== null,
      idDoProvedor,
      remetenteResolvido,
      rawPayload: data,
    });

    return { type: "message", message: parsed };
  }

  private buildWebhookPayload(options?: EnsureSessionOptions): Record<string, unknown> | undefined {
    const url = options?.webhookUrl ?? this.webhookUrl;
    if (!url) return undefined;
    const secret = options?.webhookSecret ?? this.webhookSecret;
    return {
      enabled: true,
      url,
      byEvents: false,
      base64: false,
      ...(secret ? { headers: { "x-webhook-secret": secret } } : {}),
      // Eventos de grupo (ADR-0015). `GROUPS_UPDATE` fica de fora: a Evolution 2.3.x recusa o nome.
      events: [
        "MESSAGES_UPSERT",
        "MESSAGES_UPDATE",
        "CONNECTION_UPDATE",
        "QRCODE_UPDATED",
        "GROUPS_UPSERT",
        "GROUP_PARTICIPANTS_UPDATE",
      ],
    };
  }

  async configureWebhook(sessionId: string, options?: EnsureSessionOptions): Promise<void> {
    const webhook = this.buildWebhookPayload(options);
    if (!webhook) return;
    const path = `/webhook/set/${encodeURIComponent(sessionId)}`;
    const response = await this.request(path, {
      method: "POST",
      headers: this.headers({ "Content-Type": "application/json" }),
      body: JSON.stringify({ webhook }),
    });
    if (!response.ok) {
      // Algumas versões v2.2 aceitam o payload plano sem wrapper `{ webhook }`
      const fallback = await this.request(path, {
        method: "POST",
        headers: this.headers({ "Content-Type": "application/json" }),
        body: JSON.stringify(webhook),
      });
      if (!fallback.ok) {
        const body = await this.readErrorBody(fallback);
        throw new EvolutionApiError(
          `Failed to configure Evolution webhook for ${sessionId}: ${fallback.status}`,
          fallback.status,
          `${this.baseUrl}${path}`,
          body,
        );
      }
    }
  }

  async ensureSession(sessionId: string, options?: EnsureSessionOptions): Promise<StartSessionResult> {
    const webhook = this.buildWebhookPayload(options);
    const createBody: Record<string, unknown> = {
      instanceName: sessionId,
      integration: "WHATSAPP-BAILEYS",
      qrcode: true,
      ...(options?.number ? { number: options.number.replace(/\D/g, "") } : {}),
      rejectCall: false,
      groupsIgnore: false,
      alwaysOnline: false,
      readMessages: false,
      readStatus: false,
      syncFullHistory: false,
      ...(webhook ? { webhook } : {}),
    };

    const createRes = await this.request("/instance/create", {
      method: "POST",
      headers: this.headers({ "Content-Type": "application/json" }),
      body: JSON.stringify(createBody),
    });

    if (createRes.ok) {
      const data = asRecord(await createRes.json().catch(() => null));
      const instance = asRecord(data?.instance);
      const qr = asRecord(data?.qrcode);
      const qrCode = firstString(qr?.base64, qr?.code);
      const pairingCode = firstString(qr?.pairingCode);
      const status = normalizeEvolutionState(firstString(instance?.status, instance?.state));
      return {
        sessionId,
        status: qrCode || pairingCode ? "SCAN_QR_CODE" : status === "UNKNOWN" ? "STARTING" : status,
        ...(qrCode ? { qrCode } : {}),
        ...(pairingCode ? { pairingCode } : {}),
      };
    }

    // 403 / 409 = instância já existe: garante webhook atualizado e retorna estado atual
    if (createRes.status === 403 || createRes.status === 409) {
      await this.configureWebhook(sessionId, options).catch(() => undefined);
      const snap = await this.getSessionStatus(sessionId);
      return {
        sessionId,
        status: snap.status,
        ...(snap.phoneNumber !== undefined ? { phoneNumber: snap.phoneNumber } : {}),
        ...(snap.pushName !== undefined ? { pushName: snap.pushName } : {}),
      };
    }

    const errBody = await this.readErrorBody(createRes);
    throw new EvolutionApiError(
      `Failed to create Evolution instance ${sessionId}: ${createRes.status}`,
      createRes.status,
      `${this.baseUrl}/instance/create`,
      errBody,
    );
  }

  async startSession(sessionId: string): Promise<StartSessionResult> {
    return this.ensureSession(sessionId);
  }

  async restartSession(sessionId: string): Promise<StartSessionResult> {
    const path = `/instance/restart/${encodeURIComponent(sessionId)}`;
    const res = await this.request(path, { method: "POST", headers: this.headers() });
    if (res.status === 404) {
      return this.ensureSession(sessionId);
    }
    if (!res.ok) {
      // Alguns builds usam PUT em vez de POST
      const putRes = await this.request(path, { method: "PUT", headers: this.headers() });
      if (!putRes.ok && putRes.status !== 404) {
        const body = await this.readErrorBody(putRes);
        throw new EvolutionApiError(
          `Failed to restart Evolution instance ${sessionId}: ${putRes.status}`,
          putRes.status,
          `${this.baseUrl}${path}`,
          body,
        );
      }
    }
    await this.configureWebhook(sessionId).catch(() => undefined);
    const snap = await this.getSessionStatus(sessionId);
    return {
      sessionId,
      status: snap.status === "UNKNOWN" ? "STARTING" : snap.status,
      ...(snap.phoneNumber !== undefined ? { phoneNumber: snap.phoneNumber } : {}),
      ...(snap.pushName !== undefined ? { pushName: snap.pushName } : {}),
    };
  }

  async logoutSession(sessionId: string): Promise<void> {
    const path = `/instance/logout/${encodeURIComponent(sessionId)}`;
    const res = await this.request(path, { method: "DELETE", headers: this.headers() });
    if (!res.ok && res.status !== 404) {
      const body = await this.readErrorBody(res);
      throw new EvolutionApiError(
        `Failed to logout Evolution instance ${sessionId}: ${res.status}`,
        res.status,
        `${this.baseUrl}${path}`,
        body,
      );
    }
  }

  async deleteSession(sessionId: string): Promise<void> {
    const path = `/instance/delete/${encodeURIComponent(sessionId)}`;
    const res = await this.request(path, { method: "DELETE", headers: this.headers() });
    if (!res.ok && res.status !== 404) {
      const body = await this.readErrorBody(res);
      throw new EvolutionApiError(
        `Failed to delete Evolution instance ${sessionId}: ${res.status}`,
        res.status,
        `${this.baseUrl}${path}`,
        body,
      );
    }
  }

  async getSessionStatus(sessionId: string): Promise<SessionStatusSnapshot> {
    const statePath = `/instance/connectionState/${encodeURIComponent(sessionId)}`;
    const stateRes = await this.request(statePath, { method: "GET", headers: this.headers() });
    if (stateRes.status === 404) {
      return {
        sessionId,
        status: "STOPPED",
        updatedAt: new Date(this.now()).toISOString(),
        phoneNumber: null,
        pushName: null,
      };
    }
    if (!stateRes.ok) {
      const body = await this.readErrorBody(stateRes);
      throw new EvolutionApiError(
        `Failed to get Evolution status for ${sessionId}: ${stateRes.status}`,
        stateRes.status,
        `${this.baseUrl}${statePath}`,
        body,
      );
    }

    const stateJson = asRecord(await stateRes.json().catch(() => null));
    const instanceState = asRecord(stateJson?.instance);
    const status = normalizeEvolutionState(firstString(instanceState?.state, stateJson?.state));

    // Busca metadados (ownerJid/phoneNumber, profileName) via fetchInstances (best-effort)
    let phoneNumber: string | null = null;
    let pushName: string | null = null;
    try {
      const infoRes = await this.request(
        `/instance/fetchInstances?instanceName=${encodeURIComponent(sessionId)}`,
        { method: "GET", headers: this.headers() },
      );
      if (infoRes.ok) {
        const list: unknown = await infoRes.json().catch(() => null);
        const items = Array.isArray(list) ? list : [list];
        const match = items
          .map((item) => asRecord(item))
          .find((item) => {
            const inner = asRecord(item?.instance);
            return firstString(item?.name, inner?.instanceName, item?.instanceName) === sessionId;
          });
        if (match) {
          const inner = asRecord(match.instance);
          const owner = firstString(match.ownerJid, inner?.owner, match.number);
          phoneNumber = owner ? jidToDigits(owner) || null : null;
          pushName = firstString(match.profileName, inner?.profileName) ?? null;
        }
      }
    } catch {
      // Metadados são best-effort.
    }

    return {
      sessionId,
      status,
      updatedAt: new Date(this.now()).toISOString(),
      phoneNumber,
      pushName,
      raw: stateJson,
    };
  }

  async getQrCode(sessionId: string): Promise<QrCodeResult> {
    const path = `/instance/connect/${encodeURIComponent(sessionId)}`;
    const response = await this.request(path, { method: "GET", headers: this.headers() });
    if (response.status === 404) {
      return { sessionId, qrCode: null };
    }
    if (!response.ok) {
      const body = await this.readErrorBody(response);
      throw new EvolutionApiError(
        `Failed to get Evolution QR for ${sessionId}: ${response.status}`,
        response.status,
        `${this.baseUrl}${path}`,
        body,
      );
    }
    const data = asRecord(await response.json().catch(() => null));
    const base64 = firstString(data?.base64);
    const code = firstString(data?.code);
    const pairingCode = firstString(data?.pairingCode) ?? null;
    if (base64) {
      const qrCode = base64.startsWith("data:") ? base64 : `data:image/png;base64,${base64}`;
      return { sessionId, qrCode, mimeType: "image/png", pairingCode };
    }
    if (code) {
      return { sessionId, qrCode: code, pairingCode };
    }
    return { sessionId, qrCode: null, pairingCode };
  }

  async requestPairingCode(sessionId: string, phoneNumber: string): Promise<PairingCodeResult> {
    const digits = phoneNumber.replace(/\D/g, "");
    const path = `/instance/connect/${encodeURIComponent(sessionId)}?number=${encodeURIComponent(digits)}`;
    const fetchCode = async (): Promise<string | null> => {
      const response = await this.request(path, { method: "GET", headers: this.headers() });
      if (!response.ok) {
        const body = await this.readErrorBody(response);
        throw new EvolutionApiError(
          `Failed to request pairing code for ${sessionId}: ${response.status}`,
          response.status,
          `${this.baseUrl}${path}`,
          body,
        );
      }
      const data = asRecord(await response.json().catch(() => null));
      return firstString(data?.pairingCode) ?? null;
    };

    let pairingCode = await fetchCode();
    if (!pairingCode) {
      // Se a instância ainda não está conectada e estava presa no modo QR, recria com `number` + webhook.
      const snap = await this.getSessionStatus(sessionId).catch(() => null);
      if (snap?.status !== "WORKING") {
        await this.deleteSession(sessionId).catch(() => undefined);
        await new Promise((r) => setTimeout(r, 1_500));
        const recreated = await this.ensureSession(sessionId, { number: digits });
        if (recreated.pairingCode) {
          return { sessionId, pairingCode: recreated.pairingCode, phoneNumber: digits };
        }
        await new Promise((r) => setTimeout(r, 1_500));
        pairingCode = await fetchCode().catch(() => null);
      }
    }
    return { sessionId, pairingCode, phoneNumber: digits };
  }

  async listGroups(sessionId: string): Promise<WhatsAppGroupInfo[]> {
    const path = `/group/fetchAllGroups/${encodeURIComponent(sessionId)}?getParticipants=false`;
    const response = await this.request(path, { method: "GET", headers: this.headers() });
    if (!response.ok) {
      const body = await this.readErrorBody(response);
      throw new EvolutionApiError(
        `Failed to list groups for ${sessionId}: ${response.status}`,
        response.status,
        `${this.baseUrl}${path}`,
        body,
      );
    }
    const raw: unknown = await response.json().catch(() => []);
    const list = Array.isArray(raw) ? raw : [];
    const groups: WhatsAppGroupInfo[] = [];
    for (const item of list) {
      const rec = asRecord(item);
      const id = firstString(rec?.id);
      if (!id || !id.endsWith("@g.us")) continue;
      const subject = firstString(rec?.subject, rec?.name) ?? id;
      const size =
        typeof rec?.size === "number"
          ? rec.size
          : Array.isArray(rec?.participants)
            ? rec.participants.length
            : 0;
      groups.push({ id, subject, size });
    }
    return groups.sort((a, b) => a.subject.localeCompare(b.subject, "pt-BR"));
  }

  async sendPresence(
    sessionId: string,
    chatId: string,
    presence: WhatsAppPresence,
    delayMs = 1_200,
  ): Promise<void> {
    const path = `/chat/sendPresence/${encodeURIComponent(sessionId)}`;
    await this.request(
      path,
      {
        method: "POST",
        headers: this.headers({ "Content-Type": "application/json" }),
        body: JSON.stringify({
          number: chatId,
          presence,
          delay: Math.max(0, Math.min(10_000, Math.round(delayMs))),
        }),
      },
      5_000,
    ).catch(() => undefined);
  }

  async markAsRead(sessionId: string, chatId: string, messageId: string): Promise<void> {
    const path = `/chat/markMessageAsRead/${encodeURIComponent(sessionId)}`;
    await this.request(
      path,
      {
        method: "POST",
        headers: this.headers({ "Content-Type": "application/json" }),
        body: JSON.stringify({
          readMessages: [{ remoteJid: chatId, fromMe: false, id: messageId }],
        }),
      },
      5_000,
    ).catch(() => undefined);
  }

  async downloadMedia(sessionId: string, message: InboundChannelMessage): Promise<DownloadedMedia | null> {
    const media = message.media;
    if (!media) return null;
    const rawData = asRecord(message.rawPayload);
    const rawKey = asRecord(rawData?.key);
    const messagePayload = rawKey
      ? { key: rawKey, ...(rawData?.message ? { message: rawData.message } : {}) }
      : { key: { id: media.mediaMessageId ?? message.messageId, remoteJid: message.chatId, fromMe: false } };

    const path = `/chat/getBase64FromMediaMessage/${encodeURIComponent(sessionId)}`;
    const response = await this.request(path, {
      method: "POST",
      headers: this.headers({ "Content-Type": "application/json" }),
      body: JSON.stringify({ message: messagePayload, convertToMp4: false }),
    });
    if (!response.ok) return null;

    const json = asRecord(await response.json().catch(() => null));
    const b64 = firstString(json?.base64);
    if (!b64) return null;
    const cleaned = b64.replace(/^data:[^;]+;base64,/i, "");
    const mimeType = firstString(json?.mimetype, media.mimeType) ?? media.mimeType;
    return {
      buffer: Buffer.from(cleaned, "base64"),
      mimeType,
      ...(media.filename ? { filename: media.filename } : {}),
    };
  }

  /** A Evolution baixa a foto do endereço: confere o destino real antes. Base64 vai como está. */
  private async imagemConferida(imagem: string): Promise<string> {
    const aceita = exigirImagemPublica(imagem);
    return /^https:/i.test(aceita) ? conferirDestinoDaMidia(aceita, this.redeDeMidia) : aceita;
  }

  async sendMessage(message: OutboundChannelMessage): Promise<ChannelSendResult> {
    const documento = documentoDaMensagem(message);
    const isMedia = typeof message.mediaUrl === "string" && message.mediaUrl.length > 0;
    // Num grupo, a citação só aparece com o autor (`participant`). Sem o texto, a Evolution
    // procura a mensagem no próprio banco e, se não achar, envia sem citar.
    const quoted = message.replyToMessageId
      ? {
          key: {
            id: message.replyToMessageId,
            remoteJid: message.chatId,
            fromMe: false,
            ...(message.replyToParticipant ? { participant: message.replyToParticipant } : {}),
          },
          ...(message.replyToText ? { message: { conversation: message.replyToText } } : {}),
        }
      : undefined;
    // A Evolution aceita dígitos ou JID/LID começando por dígitos, sem repetição.
    const mentioned = [
      ...new Set(
        (message.mentions ?? [])
          .map((m) => (m.includes("@") ? stripDeviceSuffix(m) : m.replace(/\D/g, "")))
          .filter((m) => /^\d{5,}/.test(m)),
      ),
    ];

    if (documento) {
      // sendMedia aceita base64 sem prefixo, com `fileName` obrigatório (sendMessage.controller.ts, 2.3.7).
      return this.postSend(
        `/message/sendMedia/${encodeURIComponent(message.sessionId)}`,
        {
          number: message.chatId,
          mediatype: "document",
          mimetype: documento.mimeType,
          caption: message.text,
          media: Buffer.from(documento.bytes).toString("base64"),
          fileName: documento.nomeArquivo,
          ...(quoted ? { quoted } : {}),
          ...(mentioned.length > 0 ? { mentioned } : {}),
        },
        message,
      );
    }

    if (isMedia && message.mediaUrl) {
      const media = await conferirDestinoDaMidia(message.mediaUrl, this.redeDeMidia);
      const info = inferEvolutionMediaType(message.mediaUrl);
      const path = `/message/sendMedia/${encodeURIComponent(message.sessionId)}`;
      const body: Record<string, unknown> = {
        number: message.chatId,
        mediatype: info.mediatype,
        mimetype: info.mimetype,
        caption: message.text,
        media,
        fileName: info.fileName,
        ...(quoted ? { quoted } : {}),
        ...(mentioned.length > 0 ? { mentioned } : {}),
      };
      return this.postSend(path, body, message);
    }

    const path = `/message/sendText/${encodeURIComponent(message.sessionId)}`;
    const body: Record<string, unknown> = {
      number: message.chatId,
      text: message.text,
      delay: 600,
      ...(quoted ? { quoted } : {}),
      ...(mentioned.length > 0 ? { mentioned } : {}),
    };
    return this.postSend(path, body, message);
  }

  // ---- Grupos de Área e perfil do número (ADR-0015) -------------------------

  private async callJson(
    path: string,
    init: { method: "GET" | "POST"; body?: Record<string, unknown> },
    timeoutMs = 30_000,
  ): Promise<unknown> {
    const response = await this.request(
      path,
      {
        method: init.method,
        headers: this.headers(init.body ? { "Content-Type": "application/json" } : {}),
        ...(init.body ? { body: JSON.stringify(init.body) } : {}),
      },
      timeoutMs,
    );
    if (!response.ok) {
      const errBody = await this.readErrorBody(response);
      throw new EvolutionApiError(
        `Evolution request to ${path.split("?")[0]} failed with status ${response.status}`,
        response.status,
        `${this.baseUrl}${path.split("?")[0]}`,
        errBody,
      );
    }
    return response.json().catch(() => null);
  }

  /** Rotas `/group/*`: o `groupJid` vai na query (GET) e também no corpo (POST). */
  private groupPath(op: string, sessionId: string, groupId?: string): string {
    const query = groupId ? `?groupJid=${encodeURIComponent(groupId)}` : "";
    return `/group/${op}/${encodeURIComponent(sessionId)}${query}`;
  }

  async createGroup(sessionId: string, input: CreateWhatsAppGroupInput): Promise<WhatsAppGroupMetadata> {
    const subject = input.subject.trim();
    if (!subject) throw new Error("O nome do grupo é obrigatório.");
    const participants = normalizeParticipantInputs(input.participants);
    if (participants.length === 0) throw new Error("O grupo precisa de pelo menos um participante com WhatsApp.");
    const description = input.description?.trim();
    const raw = await this.callJson(
      this.groupPath("create", sessionId),
      { method: "POST", body: { subject, participants, ...(description ? { description } : {}) } },
      45_000,
    );
    const group = parseEvolutionGroupMetadata(raw);
    if (!group) {
      throw new EvolutionApiError("Evolution não devolveu o grupo criado.", 502, `${this.baseUrl}/group/create`, "");
    }
    return group;
  }

  async getGroupInfo(sessionId: string, groupId: string): Promise<WhatsAppGroupMetadata | null> {
    try {
      return parseEvolutionGroupMetadata(
        await this.callJson(this.groupPath("findGroupInfos", sessionId, groupId), { method: "GET" }),
      );
    } catch (error) {
      if (error instanceof EvolutionApiError && (error.status === 404 || error.status === 400)) return null;
      throw error;
    }
  }

  async getGroupParticipants(sessionId: string, groupId: string): Promise<WhatsAppGroupParticipant[]> {
    const raw = asRecord(
      await this.callJson(this.groupPath("participants", sessionId, groupId), { method: "GET" }),
    );
    return parseParticipantList(raw?.participants);
  }

  async updateGroupParticipants(
    sessionId: string,
    groupId: string,
    action: WhatsAppGroupParticipantAction,
    participants: readonly string[],
    options: UpdateGroupParticipantsOptions = {},
  ): Promise<WhatsAppGroupParticipantResult[]> {
    const requested = normalizeParticipantInputs(participants);
    if (requested.length === 0) return [];
    const raw = asRecord(
      await this.callJson(this.groupPath("updateParticipant", sessionId, groupId), {
        method: "POST",
        body: {
          groupJid: groupId,
          action,
          participants: requested,
          ...(action === "add" && options.inviteOnAddFailure ? { inviteOnAddFailure: true } : {}),
          ...(action === "add" && options.inviteOnAddFailure && options.inviteCaption
            ? { inviteCaption: options.inviteCaption }
            : {}),
        },
      }),
    );
    const items = Array.isArray(raw?.updateParticipants) ? raw.updateParticipants : [];
    const pending = new Set(requested);
    const results: WhatsAppGroupParticipantResult[] = [];
    items.forEach((item, index) => {
      const rec = asRecord(item);
      const jid = firstString(rec?.jid) ?? null;
      const status = firstString(rec?.status) ?? null;
      // Casa a resposta com o pedido pelo telefone; em grupos por LID, pela ordem.
      const byPhone = jid
        ? [...pending].find((p) => matchesBotIdentity(jid, [p.includes("@") ? p : `${p}@s.whatsapp.net`]))
        : undefined;
      const sameIndex = requested[index];
      const participant =
        byPhone ?? (sameIndex !== undefined && pending.has(sameIndex) ? sameIndex : [...pending][0]) ?? jid ?? "";
      pending.delete(participant);
      const invite = asRecord(rec?.invite);
      results.push({
        participant,
        jid,
        status,
        outcome: status ? (PARTICIPANT_STATUS_OUTCOME[status] ?? "error") : "error",
        ...(typeof invite?.sent === "boolean" ? { inviteSent: invite.sent } : {}),
      });
    });
    for (const participant of pending) {
      results.push({ participant, jid: null, status: null, outcome: "error" });
    }
    return results;
  }

  async getGroupInviteLink(sessionId: string, groupId: string): Promise<string> {
    const raw = asRecord(await this.callJson(this.groupPath("inviteCode", sessionId, groupId), { method: "GET" }));
    const url = firstString(raw?.inviteUrl);
    if (url) return url;
    const code = firstString(raw?.inviteCode);
    if (code) return `https://chat.whatsapp.com/${code}`;
    throw new EvolutionApiError("Evolution não devolveu o link de convite.", 502, `${this.baseUrl}/group/inviteCode`, "");
  }

  async updateGroupSubject(sessionId: string, groupId: string, subject: string): Promise<void> {
    await this.callJson(this.groupPath("updateGroupSubject", sessionId, groupId), {
      method: "POST",
      body: { groupJid: groupId, subject: subject.trim() },
    });
  }

  async updateGroupDescription(sessionId: string, groupId: string, description: string): Promise<void> {
    await this.callJson(this.groupPath("updateGroupDescription", sessionId, groupId), {
      method: "POST",
      body: { groupJid: groupId, description },
    });
  }

  async updateGroupPicture(sessionId: string, groupId: string, image: string): Promise<void> {
    await this.callJson(
      this.groupPath("updateGroupPicture", sessionId, groupId),
      { method: "POST", body: { groupJid: groupId, image: await this.imagemConferida(image) } },
      45_000,
    );
  }

  async updateGroupSetting(sessionId: string, groupId: string, setting: WhatsAppGroupSetting): Promise<void> {
    await this.callJson(this.groupPath("updateSetting", sessionId, groupId), {
      method: "POST",
      body: { groupJid: groupId, action: setting },
    });
  }

  async updateProfileName(sessionId: string, name: string): Promise<void> {
    await this.callJson(`/chat/updateProfileName/${encodeURIComponent(sessionId)}`, {
      method: "POST",
      body: { name: name.trim() },
    });
  }

  async updateProfilePicture(sessionId: string, picture: string): Promise<void> {
    await this.callJson(
      `/chat/updateProfilePicture/${encodeURIComponent(sessionId)}`,
      { method: "POST", body: { picture: await this.imagemConferida(picture) } },
      45_000,
    );
  }

  async sendReaction(sessionId: string, ref: WhatsAppMessageRef, emoji: string): Promise<void> {
    await this.callJson(
      `/message/sendReaction/${encodeURIComponent(sessionId)}`,
      {
        method: "POST",
        body: {
          key: {
            remoteJid: ref.chatId,
            fromMe: ref.fromMe ?? false,
            id: ref.messageId,
            ...(ref.participant ? { participant: ref.participant } : {}),
          },
          reaction: emoji,
        },
      },
      10_000,
    );
  }

  async downloadMediaByRef(sessionId: string, ref: WhatsAppMessageRef): Promise<DownloadedMedia | null> {
    const path = `/chat/getBase64FromMediaMessage/${encodeURIComponent(sessionId)}`;
    const response = await this.request(path, {
      method: "POST",
      headers: this.headers({ "Content-Type": "application/json" }),
      body: JSON.stringify({
        message: {
          key: {
            id: ref.messageId,
            remoteJid: ref.chatId,
            fromMe: ref.fromMe ?? false,
            ...(ref.participant ? { participant: ref.participant } : {}),
          },
        },
        convertToMp4: false,
      }),
    });
    if (!response.ok) return null;
    const json = asRecord(await response.json().catch(() => null));
    const b64 = firstString(json?.base64);
    if (!b64) return null;
    const mimeType = firstString(json?.mimetype) ?? "application/octet-stream";
    const filename = firstString(json?.fileName);
    return {
      buffer: Buffer.from(b64.replace(/^data:[^;]+;base64,/i, ""), "base64"),
      mimeType,
      ...(filename ? { filename } : {}),
    };
  }

  private async postSend(
    path: string,
    body: Record<string, unknown>,
    message: OutboundChannelMessage,
  ): Promise<ChannelSendResult> {
    const response = await this.request(path, {
      method: "POST",
      headers: this.headers({ "Content-Type": "application/json" }),
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      const errBody = await this.readErrorBody(response);
      throw new EvolutionApiError(
        `Evolution request to ${path} failed with status ${response.status}`,
        response.status,
        `${this.baseUrl}${path}`,
        errBody,
      );
    }
    const data = asRecord(await response.json().catch(() => null));
    const key = asRecord(data?.key);
    const providerMessageId =
      firstString(key?.id, data?.messageId, data?.id) ?? `evo_${randomUUID()}`;
    return {
      providerMessageId,
      sessionId: message.sessionId,
      chatId: message.chatId,
      timestamp: new Date(this.now()).toISOString(),
      raw: data,
    };
  }

  async checkHealth(): Promise<{ ok: boolean; detail: string; version?: string }> {
    try {
      const res = await this.request("/instance/fetchInstances", {
        method: "GET",
        headers: this.headers(),
      }, 6_000);
      if (!res.ok) {
        return { ok: false, detail: `Evolution API respondeu HTTP ${res.status}` };
      }
      const list = await res.json().catch(() => []);
      const count = Array.isArray(list) ? list.length : 0;
      return { ok: true, detail: `Evolution API conectada (${count} instância${count === 1 ? "" : "s"})` };
    } catch (error) {
      return {
        ok: false,
        detail: `Evolution API inacessível: ${mascararTexto(error instanceof Error ? error.message : String(error))}`,
      };
    }
  }
}
