import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import {
  InboundChannelMessageSchema,
  ehUrlDeMidiaPublica,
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
  type DownloadedMedia,
  type EnsureSessionOptions,
  type MessageReceiptEvent,
  type QrCodeResult,
  type SessionStatus,
  type SessionStatusSnapshot,
  type StartSessionResult,
  type WebhookSignatureVerificationInput,
  type WhatsAppGroupInfo,
  type WhatsAppPresence,
  type WhatsAppSessionsConfig,
} from "../types.js";
import { conferirDestinoDaMidia, documentoDaMensagem, mascararErro, type RedeDeMidia } from "../protecao.js";
import { contextosDe, desembrulhar, horarioInformado, procedenciaDe, tipoDaCitada } from "./conteudo.js";

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface WahaGowsDriverOptions {
  /** Base URL of the WAHA server, e.g. `http://localhost:3000`. */
  baseUrl: string;
  /** WAHA API key sent as `X-Api-Key`. */
  apiKey?: string;
  /** HMAC secret configured on WAHA webhooks (`config.webhooks[].hmac.key`). */
  webhookSecret?: string;
  /** Accept unsigned webhooks only in dev/test when no secret is configured. */
  allowUnsignedWebhooks?: boolean;
  /** Public webhook URL configured when creating/starting sessions. */
  webhookUrl?: string;
  /** Algorithm used when the signature header has no `sha256=`/`sha512=` prefix. */
  signatureAlgorithm?: "sha256" | "sha512";
  /** Isolated sessions mapped to risk profiles. */
  sessions: WhatsAppSessionsConfig;
  /** Optional fallback profile for unknown sessions; when omitted they are ignored. */
  defaultRiskProfile?: SessionRiskProfile;
  /** Known bot identities (JIDs or phone numbers) used for mention/reply detection. */
  botIds?: readonly string[];
  /** Injectable fetch for deterministic tests. */
  fetch?: FetchLike;
  /** Rede usada só para conferir o destino da mídia que o WAHA vai baixar. */
  redeDeMidia?: RedeDeMidia;
  now?: () => number;
}

export class WahaApiError extends Error {
  readonly status: number;
  readonly url: string;
  readonly body: string;

  constructor(message: string, status: number, url: string, body: string) {
    // Rota, corpo e mensagem do provedor trazem telefone e conversa.
    super(mascararTexto(message));
    this.name = "WahaApiError";
    this.status = status;
    this.url = mascararTexto(url);
    this.body = mascararTexto(body);
  }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  return value as Record<string, unknown>;
}

function asString(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return undefined;
}

function firstString(...values: unknown[]): string | undefined {
  for (const value of values) {
    const candidate = asString(value);
    if (candidate !== undefined && candidate.length > 0) return candidate;
  }
  return undefined;
}

function stripDeviceSuffix(jid: string): string {
  const trimmed = jid.trim();
  const atIndex = trimmed.indexOf("@");
  if (atIndex === -1) {
    return trimmed.split(":")[0] ?? trimmed;
  }
  const user = (trimmed.slice(0, atIndex).split(":")[0] ?? "").trim();
  const domain = trimmed.slice(atIndex + 1).trim();
  return `${user}@${domain}`;
}

function normalizeJid(value: string): string {
  return stripDeviceSuffix(value).toLowerCase();
}

function jidToPhone(value: string): string {
  const normalized = normalizeJid(value);
  const atIndex = normalized.indexOf("@");
  const user = atIndex === -1 ? normalized : normalized.slice(0, atIndex);
  return user.replace(/[^0-9+]/g, "");
}

function identitiesMatch(a: string, b: string): boolean {
  const normalizedA = normalizeJid(a);
  const normalizedB = normalizeJid(b);
  if (normalizedA === normalizedB) return true;
  const phoneA = jidToPhone(a);
  const phoneB = jidToPhone(b);
  return phoneA.length >= 5 && phoneB.length >= 5 && phoneA === phoneB;
}

function matchesAnyIdentity(candidate: string, identities: readonly string[]): boolean {
  const normalizedCandidate = normalizeJid(candidate);
  const candidatePhone = jidToPhone(candidate);
  const candidateLower = candidate.toLowerCase();
  for (const identity of identities) {
    if (identitiesMatch(candidate, identity)) return true;
    const normalizedIdentity = normalizeJid(identity);
    const phoneIdentity = jidToPhone(identity);
    if (
      normalizedIdentity.length > 0 &&
      normalizedCandidate.includes(normalizedIdentity)
    ) {
      return true;
    }
    if (phoneIdentity.length >= 5 && candidatePhone.includes(phoneIdentity)) {
      return true;
    }
    if (phoneIdentity.length >= 5 && candidateLower.includes(phoneIdentity)) {
      return true;
    }
  }
  return false;
}

function mentionsIdentityInText(text: string, identities: readonly string[]): boolean {
  if (!text) return false;
  const lower = text.toLowerCase();
  for (const identity of identities) {
    const phone = jidToPhone(identity);
    if (phone.length >= 5 && lower.includes(`@${phone}`)) {
      return true;
    }
    const normalized = normalizeJid(identity);
    if (normalized.length > 0 && lower.includes(`@${normalized}`)) {
      return true;
    }
  }
  return false;
}

function toIsoTimestamp(value: unknown, fallbackNow: () => number): string {
  if (typeof value === "number" && Number.isFinite(value)) {
    const ms = Math.abs(value) < 1e12 ? value * 1000 : value;
    const date = new Date(ms);
    if (!Number.isNaN(date.getTime())) return date.toISOString();
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (/^\d+$/.test(trimmed)) {
      return toIsoTimestamp(Number(trimmed), fallbackNow);
    }
    if (trimmed.length > 0) {
      const parsed = new Date(trimmed);
      if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
    }
  }
  return new Date(fallbackNow()).toISOString();
}

export function normalizeSessionStatus(value: unknown): SessionStatus {
  const raw =
    typeof value === "string" ? value.trim().toUpperCase().replace(/[\s-]+/g, "_") : "";
  switch (raw) {
    case "STOPPED":
    case "DISCONNECTED":
      return raw === "STOPPED" ? "STOPPED" : "FAILED";
    case "STARTING":
    case "INITIALIZING":
      return "STARTING";
    case "SCAN_QR_CODE":
    case "SCAN_QR":
    case "QR":
    case "NEED_QR":
      return "SCAN_QR_CODE";
    case "WORKING":
    case "CONNECTED":
    case "ONLINE":
      return "WORKING";
    case "FAILED":
    case "ERROR":
      return "FAILED";
    default:
      return "UNKNOWN";
  }
}

function safeStringEqual(a: string, b: string): boolean {
  const bufferA = Buffer.from(a, "utf8");
  const bufferB = Buffer.from(b, "utf8");
  if (bufferA.length !== bufferB.length) return false;
  return timingSafeEqual(bufferA, bufferB);
}

function headerValue(
  headers: Record<string, string | string[] | undefined> | undefined,
  name: string,
): string | undefined {
  if (!headers) return undefined;
  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === target) {
      if (Array.isArray(value)) return value[0];
      return value;
    }
  }
  return undefined;
}

/**
 * Verifies HMAC webhook signatures (hex or base64, optional `sha256=`/`sha512=`
 * prefix). Supports WAHA's `X-Webhook-Hmac` and `X-Webhook-Hmac-Algorithm`
 * headers via the optional `headers` field.
 */
export function verifyHmacSignature(
  input: WebhookSignatureVerificationInput & {
    headers?: Record<string, string | string[] | undefined>;
  },
  defaultSecret?: string,
  defaultAlgorithm: "sha256" | "sha512" = "sha512",
): boolean {
  const secret = input.secret ?? defaultSecret;
  if (!secret) return false;

  let signature = input.signature ?? headerValue(input.headers, "x-webhook-hmac");
  if (!signature) {
    signature = headerValue(input.headers, "x-waha-signature");
  }
  if (!signature || signature.trim().length === 0) return false;
  signature = signature.trim();

  let algorithm: "sha256" | "sha512" = input.algorithm ?? defaultAlgorithm;
  const headerAlgorithm = headerValue(
    input.headers,
    "x-webhook-hmac-algorithm",
  )?.toLowerCase();
  if (!input.algorithm && (headerAlgorithm === "sha256" || headerAlgorithm === "sha512")) {
    algorithm = headerAlgorithm;
  }

  let rawSignature = signature;
  const prefixMatch = /^(sha256|sha512)=(.+)$/i.exec(signature);
  if (prefixMatch) {
    algorithm = prefixMatch[1]?.toLowerCase() === "sha256" ? "sha256" : "sha512";
    rawSignature = prefixMatch[2] ?? "";
  }
  if (rawSignature.length === 0) return false;

  const body =
    typeof input.rawBody === "string"
      ? Buffer.from(input.rawBody, "utf8")
      : Buffer.from(input.rawBody);

  const digest = createHmac(algorithm, secret).update(body).digest();
  const expectedHex = digest.toString("hex");
  const expectedBase64 = digest.toString("base64");

  return (
    safeStringEqual(rawSignature.toLowerCase(), expectedHex) ||
    safeStringEqual(rawSignature, expectedBase64)
  );
}

function extractMentionIds(payload: Record<string, unknown>): string[] {
  const data = asRecord(payload._data);
  const contextInfo =
    asRecord(payload.contextInfo) ?? asRecord(data?.contextInfo);
  const candidates: unknown[] = [
    payload.mentionedIds,
    payload.mentions,
    payload.mentionIds,
    data?.mentionedJidList,
    data?.mentions,
    data?.mentionedIds,
    contextInfo?.mentionedJid,
  ];
  const result: string[] = [];
  for (const candidate of candidates) {
    if (!Array.isArray(candidate)) continue;
    for (const item of candidate) {
      if (typeof item === "string") {
        result.push(item);
        continue;
      }
      const record = asRecord(item);
      if (!record) continue;
      const id = firstString(
        record.id,
        record._serialized,
        record.jid,
        record.phoneNumber,
        record.user,
      );
      if (id) result.push(id);
    }
  }
  return result;
}

function extractReplyToBot(
  payload: Record<string, unknown>,
  botIds: readonly string[],
): boolean {
  if (payload.isReplyToBot === true) return true;

  const data = asRecord(payload._data);
  const contextInfo =
    asRecord(payload.contextInfo) ?? asRecord(data?.contextInfo);
  const quotedMsg = asRecord(payload.quotedMessage) ?? asRecord(data?.quotedMsg);

  const quotedCandidates: Array<Record<string, unknown> | undefined> = [
    asRecord(payload.replyTo),
    asRecord(payload.quoted),
    quotedMsg,
    contextInfo,
  ];

  for (const quoted of quotedCandidates) {
    if (!quoted) continue;
    if (quoted.fromMe === true) return true;
    const identities = [
      quoted.from,
      quoted.participant,
      quoted.sender,
      quoted.author,
      quoted.quotedParticipant,
    ].filter((value): value is string => typeof value === "string");
    for (const identity of identities) {
      if (matchesAnyIdentity(identity, botIds)) return true;
    }
    const quotedId = firstString(
      quoted.id,
      quoted._serialized,
      quoted.quotedMessageId,
      quoted.messageId,
    );
    if (quotedId && matchesAnyIdentity(quotedId, botIds)) return true;
  }

  const directReply = payload.replyTo;
  if (typeof directReply === "string" && matchesAnyIdentity(directReply, botIds)) {
    return true;
  }

  const quotedId = firstString(
    payload.quotedMessageId,
    payload.replyToMessageId,
    contextInfo?.quotedMessageId,
  );
  if (quotedId && matchesAnyIdentity(quotedId, botIds)) return true;

  return false;
}

function classifyMediaKind(
  type: string | undefined,
  mimeType: string | undefined,
): "audio" | "image" | "document" {
  const normalizedType = (type ?? "").toLowerCase();
  const normalizedMime = (mimeType ?? "").toLowerCase();
  if (
    normalizedType.includes("audio") ||
    normalizedType === "ptt" ||
    normalizedType === "voice" ||
    normalizedMime.startsWith("audio/")
  ) {
    return "audio";
  }
  if (
    normalizedType.includes("image") ||
    normalizedType === "sticker" ||
    normalizedMime.startsWith("image/")
  ) {
    return "image";
  }
  return "document";
}

function defaultMimeType(kind: "audio" | "image" | "document"): string {
  switch (kind) {
    case "audio":
      return "audio/ogg";
    case "image":
      return "image/jpeg";
    default:
      return "application/octet-stream";
  }
}

function extractMedia(
  payload: Record<string, unknown>,
): InboundChannelMessage["media"] | undefined {
  const mediaRecord =
    asRecord(payload.media) ??
    asRecord(payload.file) ??
    asRecord(payload.mediaData);
  const data = asRecord(payload._data);
  const nestedMessage = asRecord(data?.message);
  const nestedAudio = asRecord(nestedMessage?.audioMessage);
  const nestedImage = asRecord(nestedMessage?.imageMessage);
  const nestedDocument = asRecord(nestedMessage?.documentMessage);

  const explicitFlag =
    payload.hasMedia === true ||
    (payload.hasMedia !== false &&
      (mediaRecord !== undefined ||
        typeof payload.mediaUrl === "string" ||
        typeof payload.mimetype === "string" ||
        typeof payload.mimeType === "string"));

  if (!explicitFlag) return undefined;

  const type = firstString(
    payload.type,
    payload.messageType,
    mediaRecord?.type,
    nestedAudio ? "audio" : undefined,
    nestedImage ? "image" : undefined,
    nestedDocument ? "document" : undefined,
  );
  const mimeType = firstString(
    mediaRecord?.mimetype,
    mediaRecord?.mimeType,
    mediaRecord?.contentType,
    payload.mimetype,
    payload.mimeType,
    nestedAudio?.mimetype,
    nestedImage?.mimetype,
    nestedDocument?.mimetype,
  );
  const kind = classifyMediaKind(type, mimeType);
  const resolvedMimeType = mimeType ?? defaultMimeType(kind);

  const mediaUrlRecord = asRecord(payload.mediaUrl);
  const url = firstString(
    mediaRecord?.url,
    mediaRecord?.mediaUrl,
    mediaRecord?.link,
    typeof payload.mediaUrl === "string" ? payload.mediaUrl : undefined,
    mediaUrlRecord?.url,
    payload.fileUrl,
  );
  const base64 = firstString(
    mediaRecord?.base64,
    mediaRecord?.data,
    payload.base64,
    payload.mediaBase64,
  );
  const filename = firstString(
    mediaRecord?.filename,
    mediaRecord?.fileName,
    mediaRecord?.name,
    payload.filename,
    payload.fileName,
  );
  const caption = firstString(
    payload.caption,
    mediaRecord?.caption,
    typeof payload.body === "string" ? payload.body : undefined,
  );

  return {
    kind,
    mimeType: resolvedMimeType,
    ...(url !== undefined ? { url } : {}),
    ...(base64 !== undefined ? { base64 } : {}),
    ...(filename !== undefined ? { filename } : {}),
    ...(caption !== undefined ? { caption } : {}),
  };
}

function inferMimeFromUrl(url: string): string {
  const lower = url.split("?")[0]?.toLowerCase() ?? "";
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".gif")) return "image/gif";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  return "image/jpeg";
}

function filenameFromUrl(url: string): string {
  const withoutQuery = url.split("?")[0] ?? url;
  const segments = withoutQuery.split("/");
  const last = segments[segments.length - 1];
  return last && last.length > 0 ? last : "image.jpg";
}

function extractMessageId(payload: Record<string, unknown>): string | undefined {
  const rawId = payload.id;
  if (typeof rawId === "string" && rawId.length > 0) return rawId;
  const idRecord = asRecord(rawId);
  const fromRecord = firstString(idRecord?.id, idRecord?._serialized);
  if (fromRecord) return fromRecord;
  const key = asRecord(payload.key);
  return firstString(key?.id, key?._serialized);
}

/**
 * O WAHA escreve o id como `{fromMe}_{chat}_{id}[_{participante}]` (src/core/utils/ids.ts), e o chat muda
 * entre `@c.us` e `@lid`. Só o id do meio casa o envio, o recibo e a citação.
 */
function idSemChat(id: string): string {
  return /^(?:true|false)_[^_]+_(.+?)(?:_[^_]*@[^_]*)?$/.exec(id)?.[1] ?? id;
}

/** `ack` de message.ack (waha.devlike.pro/docs/how-to/events). 0 e 1 não provam entrega. */
const ESTADO_DO_ACK: Record<string, MessageReceiptEvent["estado"]> = {
  "-1": "falhou",
  ERROR: "falhou",
  "2": "entregue",
  DEVICE: "entregue",
  "3": "lida",
  READ: "lida",
  "4": "lida",
  PLAYED: "lida",
};

const ehTelefone = (jid: string | undefined): jid is string => jid !== undefined && /@(s\.whatsapp\.net|c\.us)$/i.test(jid);

interface OrigemWaha {
  chatId: string;
  isGroup: boolean;
  senderPhone: string;
  senderLid?: string;
  remetenteResolvido: boolean;
}

/** Chat e pessoa. Com `@lid`, o telefone vem de `Info.SenderAlt` do GOWS (whatsmeow types/message.go). */
function lerOrigem(payload: Record<string, unknown>): OrigemWaha | { ignorar: string } {
  const from = firstString(payload.from, payload.chatId);
  if (!from) return { ignorar: "missing_chat_id" };
  if (/@(broadcast|newsletter)$/i.test(from)) return { ignorar: "broadcast_ignored" };

  const isGroup =
    from.toLowerCase().endsWith("@g.us") ||
    firstString(payload.chatId)?.toLowerCase().endsWith("@g.us") === true ||
    payload.isGroup === true;

  const data = asRecord(payload._data);
  const key = asRecord(data?.key);
  const original = isGroup
    ? (firstString(
        payload.participant,
        payload.author,
        payload.sender,
        payload.senderId,
        key?.participant,
      ) ?? from)
    : from;
  const senderLid = normalizeJid(original).endsWith("@lid") ? stripDeviceSuffix(original) : undefined;
  const alternativo = firstString(asRecord(data?.Info)?.SenderAlt);
  const senderJid = senderLid && ehTelefone(alternativo) ? alternativo : original;
  const senderPhone = jidToPhone(senderJid) || senderJid;
  if (senderPhone.length < 5) return { ignorar: "invalid_sender" };
  return {
    chatId: from,
    isGroup,
    senderPhone,
    ...(senderLid ? { senderLid } : {}),
    remetenteResolvido: ehTelefone(senderJid),
  };
}

/** Citação: `replyTo` (waha.devlike.pro/docs/how-to/receive-messages) ou, sem ele, o `contextInfo` original. */
function lerCitada(
  payload: Record<string, unknown>,
  contextos: readonly Record<string, unknown>[],
): { quoted?: NonNullable<InboundChannelMessage["quoted"]>; semId: boolean } {
  const resposta = asRecord(payload.replyTo);
  const contexto = contextos.find((c) => c.stanzaID || c.quotedMessage);
  if (!resposta && !contexto && typeof payload.replyTo !== "string") return { semId: false };
  const id = firstString(resposta?.id, payload.replyTo, contexto?.stanzaID);
  if (!id) return { semId: true };
  const participant = firstString(resposta?.participant, contexto?.participant);
  const original = asRecord(resposta?._data) ?? asRecord(contexto?.quotedMessage);
  const body = firstString(resposta?.body);
  return {
    semId: false,
    quoted: {
      messageId: idSemChat(id),
      ...(participant ? { participant: stripDeviceSuffix(participant) } : {}),
      ...(original
        ? tipoDaCitada(original)
        : { kind: body && resposta?.hasMedia !== true ? ("text" as const) : ("other" as const), ...(body ? { text: body } : {}) }),
    },
  };
}

function parseInboundMessage(
  root: Record<string, unknown>,
  payload: Record<string, unknown>,
  sessionId: string,
  riskProfile: SessionRiskProfile,
  botIds: readonly string[],
  now: () => number,
  editada: boolean,
): ChannelWebhookEvent {
  const data = asRecord(payload._data);
  const info = asRecord(data?.Info);
  const idBruto = extractMessageId(payload);
  if (
    payload.fromMe === true ||
    root.fromMe === true ||
    info?.IsFromMe === true ||
    idBruto?.startsWith("true_")
  ) {
    return { type: "ignored", reason: "message_from_me", sessionId };
  }

  const origem = lerOrigem(payload);
  if ("ignorar" in origem) return { type: "ignored", reason: origem.ignorar, sessionId };
  const { chatId, isGroup, senderPhone, senderLid, remetenteResolvido } = origem;
  const idDoProvedor = idBruto ? idSemChat(idBruto) : null;
  const horario = horarioInformado(payload.timestamp);

  // message.reaction: payload.reaction = { text, messageId } (waha.devlike.pro/docs/how-to/events).
  const reacao = asRecord(payload.reaction);
  if (reacao) {
    const alvo = firstString(reacao.messageId);
    if (!alvo) return { type: "ignored", reason: "invalid_reaction", sessionId };
    return {
      type: "message.reaction",
      event: {
        sessionId,
        chatId,
        isGroup,
        messageId: idSemChat(alvo),
        emoji: firstString(reacao.text) ?? null,
        senderPhone,
        ...(senderLid ? { senderLid } : {}),
        remetenteResolvido,
        idDoProvedor,
        em: horario ?? new Date(now()).toISOString(),
      },
    };
  }

  // Mensagem original do GOWS, versão usada. Os outros motores não têm este campo: procedência desconhecida.
  const original = asRecord(data?.Message);
  const conteudo = original ? desembrulhar(original) : undefined;
  if (conteudo?.reactionMessage || (conteudo?.protocolMessage && !editada)) {
    return { type: "ignored", reason: "protocol_message", sessionId };
  }


  const timestamp = horario ?? toIsoTimestamp(root.timestamp, now);
  const messageId =
    idBruto ?? `missing_${Date.parse(timestamp)}_${senderPhone}`;
  const senderName = firstString(
    payload.pushName,
    payload.senderName,
    payload.notifyName,
    data?.pushName,
  );
  const text = firstString(payload.body, payload.text, payload.caption) ?? "";
  const mentions = extractMentionIds(payload);
  const mentionsBot =
    payload.mentionsBot === true ||
    mentions.some((mention) => matchesAnyIdentity(mention, botIds)) ||
    mentionsIdentityInText(text, botIds);
  const isReplyToBot = extractReplyToBot(payload, botIds);
  const media = extractMedia(payload);

  const contextos = [...(conteudo ? contextosDe(conteudo) : []), ...[payload.contextInfo, data?.contextInfo, data].map(asRecord).filter((c) => c !== undefined)];
  const { quoted, semId } = lerCitada(payload, contextos);
  // O GOWS desfaz a edição e marca `IsEdit` ou `Info.Edit` (whatsmeow types/events/events.go).
  const foiEditada = editada || data?.IsEdit === true || Boolean(info?.Edit);
  const procedencia = procedenciaDe({
    conteudo: semId ? undefined : conteudo,
    contextos,
    editada: foiEditada,
    temMidia: media !== undefined || payload.hasMedia === true,
  });

  const parsed = InboundChannelMessageSchema.parse({
    messageId,
    sessionId,
    riskProfile,
    chatId,
    isGroup,
    senderPhone,
    ...(senderName !== undefined ? { senderName } : {}),
    ...(senderLid ? { senderLid } : {}),
    text,
    ...(media !== undefined ? { media } : {}),
    mentionsBot,
    isReplyToBot,
    ...(quoted ? { quoted } : {}),
    timestamp,
    procedencia,
    horarioDoProvedor: horario !== null,
    idDoProvedor,
    remetenteResolvido,
  });

  return { type: "message", message: parsed };
}

export class WahaGowsDriver implements ChannelDriver {
  readonly driverKind = "waha" as const;
  private readonly baseUrl: string;
  private readonly apiKey: string | undefined;
  private readonly webhookSecret: string | undefined;
  private readonly allowUnsignedWebhooks: boolean;
  private readonly webhookUrl: string | undefined;
  private readonly signatureAlgorithm: "sha256" | "sha512";
  private readonly sessions: Map<string, SessionRiskProfile>;
  private readonly defaultRiskProfile: SessionRiskProfile | undefined;
  private readonly botIds: readonly string[];
  private readonly fetchImpl: FetchLike;
  private readonly redeDeMidia: RedeDeMidia;
  private readonly now: () => number;

  constructor(options: WahaGowsDriverOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.apiKey = options.apiKey;
    this.webhookSecret = options.webhookSecret;
    this.allowUnsignedWebhooks = options.allowUnsignedWebhooks === true;
    this.webhookUrl = options.webhookUrl;
    this.signatureAlgorithm = options.signatureAlgorithm ?? "sha512";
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
  }

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    const headers: Record<string, string> = {
      Accept: "application/json",
      ...extra,
    };
    if (this.apiKey) {
      headers["X-Api-Key"] = this.apiKey;
    }
    return headers;
  }

  private async request(
    path: string,
    init: RequestInit,
    timeoutMs = 15_000,
  ): Promise<Response> {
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
      return await response.text();
    } catch {
      return "";
    }
  }

  private resolveSession(sessionId: string): {
    riskProfile: SessionRiskProfile;
  } | null {
    const riskProfile =
      this.sessions.get(sessionId) ?? this.defaultRiskProfile;
    if (!riskProfile) return null;
    return { riskProfile };
  }

  verifyWebhookSignature(input: WebhookSignatureVerificationInput): boolean {
    if (!(input.secret ?? this.webhookSecret)) {
      return this.allowUnsignedWebhooks;
    }
    return verifyHmacSignature(
      input,
      this.webhookSecret,
      this.signatureAlgorithm,
    );
  }

  parseWebhookEvent(payload: unknown): ChannelWebhookEvent {
    const root = asRecord(payload);
    if (!root) {
      return { type: "ignored", reason: "invalid_payload" };
    }

    const eventName = firstString(root.event)?.toLowerCase();
    const body = asRecord(root.payload) ?? root;

    const rootSessionRecord = asRecord(root.session);
    const bodySessionRecord = asRecord(body.session);
    const sessionId = firstString(
      root.session,
      rootSessionRecord?.name,
      root.sessionId,
      body.session,
      body.sessionId,
      bodySessionRecord?.name,
      body.name,
    );

    if (!sessionId) {
      return { type: "ignored", reason: "missing_session" };
    }

    const sessionConfig = this.resolveSession(sessionId);

    if (eventName === "session.status" || eventName === "state.change") {
      const status = normalizeSessionStatus(
        firstString(
          body.status,
          body.state,
          root.status,
          root.state,
          bodySessionRecord?.status,
        ),
      );
      if (!sessionConfig) {
        return { type: "ignored", reason: "unknown_session", sessionId };
      }
      const snapshot: SessionStatusSnapshot = {
        sessionId,
        status,
        updatedAt: toIsoTimestamp(
          body.timestamp ?? root.timestamp ?? root.createdAt,
          this.now,
        ),
        raw: payload,
      };
      return { type: "session.status", status: snapshot };
    }

    if (eventName === "message.ack") {
      const estado = ESTADO_DO_ACK[firstString(body.ack, body.ackName)?.toUpperCase() ?? ""];
      const id = firstString(body.id);
      if (!estado || !id) return { type: "ignored", reason: `unsupported_event:${eventName}`, sessionId };
      if (!sessionConfig) return { type: "ignored", reason: "unknown_session", sessionId };
      if (body.fromMe !== true) return { type: "ignored", reason: "receipt_not_from_me", sessionId };
      // Num grupo, uma pessoa que leu não quer dizer que o grupo leu.
      const chat = firstString(body.from) ?? "";
      if (/@(g\.us|broadcast|newsletter)$/i.test(chat) || /^true_[^_]+@(g\.us|broadcast|newsletter)_/i.test(id)) {
        return { type: "ignored", reason: "receipt_not_private", sessionId };
      }
      return {
        type: "message.receipt",
        event: { sessionId, providerMessageId: idSemChat(id), estado, em: toIsoTimestamp(root.timestamp, this.now) },
      };
    }

    if (
      eventName !== undefined &&
      eventName !== "message.reaction" &&
      eventName !== "message.edited" &&
      eventName !== "message" &&
      eventName !== "message.any" &&
      eventName !== "message.create" &&
      eventName !== "message.received"
    ) {
      return { type: "ignored", reason: `unsupported_event:${eventName}`, sessionId };
    }

    if (!sessionConfig) {
      return { type: "ignored", reason: "unknown_session", sessionId };
    }

    const meRecord =
      asRecord(root.me) ?? asRecord(body.me) ?? asRecord(rootSessionRecord?.me);
    const meId = firstString(meRecord?.id, asRecord(meRecord?.id)?._serialized);
    const payloadBotIds = meId ? [...this.botIds, meId] : this.botIds;

    return parseInboundMessage(
      root,
      body,
      sessionId,
      sessionConfig.riskProfile,
      payloadBotIds,
      this.now,
      eventName === "message.edited",
    );
  }

  async sendMessage(message: OutboundChannelMessage): Promise<ChannelSendResult> {
    const documento = documentoDaMensagem(message);
    if (documento) {
      // POST /api/sendFile com `file.data` em base64 (waha.devlike.pro/docs/how-to/send-messages).
      return this.sendRequest(
        "/api/sendFile",
        {
          session: message.sessionId,
          chatId: message.chatId,
          file: {
            mimetype: documento.mimeType,
            filename: documento.nomeArquivo,
            data: Buffer.from(documento.bytes).toString("base64"),
          },
          caption: message.text,
          ...(message.replyToMessageId ? { reply_to: message.replyToMessageId } : {}),
        },
        message,
      );
    }

    const isMedia = typeof message.mediaUrl === "string" && message.mediaUrl.length > 0;

    if (isMedia && message.mediaUrl) {
      const url = await conferirDestinoDaMidia(message.mediaUrl, this.redeDeMidia);
      const body: Record<string, unknown> = {
        session: message.sessionId,
        chatId: message.chatId,
        file: {
          mimetype: inferMimeFromUrl(message.mediaUrl),
          filename: filenameFromUrl(message.mediaUrl),
          url,
        },
        caption: message.text,
      };
      if (message.replyToMessageId) {
        body.reply_to = message.replyToMessageId;
      }
      return this.sendRequest("/api/sendImage", body, message);
    }

    const body: Record<string, unknown> = {
      session: message.sessionId,
      chatId: message.chatId,
      text: message.text,
    };
    if (message.replyToMessageId) {
      body.reply_to = message.replyToMessageId;
    }
    return this.sendRequest("/api/sendText", body, message);
  }

  /**
   * Arquivo recebido que o próprio WAHA guarda (`/api/files/...`). O endereço que ele informa é
   * interno (`http://localhost:3000/...`), então só o caminho é usado, sempre no `baseUrl`
   * configurado. Qualquer outro endereço fica com a regra de mídia pública.
   */
  async downloadMedia(_sessionId: string, message: InboundChannelMessage): Promise<DownloadedMedia | null> {
    const media = message.media;
    if (!media?.url || !URL.canParse(media.url)) return null;
    const url = new URL(media.url);
    const base = new URL(this.baseUrl);
    const prefixo = base.pathname.replace(/\/+$/, "");
    const caminho = prefixo && url.pathname.startsWith(`${prefixo}/`) ? url.pathname.slice(prefixo.length) : url.pathname;
    const doProvedor = url.origin === base.origin || !ehUrlDeMidiaPublica(media.url);
    if (!/^https?:$/.test(url.protocol) || !caminho.startsWith("/api/files/") || !doProvedor) return null;
    const response = await this.request(`${caminho}${url.search}`, {
      method: "GET",
      headers: this.headers({ Accept: "*/*" }),
      redirect: "error",
    });
    if (!response.ok) return null;
    return {
      buffer: Buffer.from(await response.arrayBuffer()),
      mimeType: response.headers.get("content-type") || media.mimeType,
      ...(media.filename ? { filename: media.filename } : {}),
    };
  }

  private async sendRequest(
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
      const errorBody = await this.readErrorBody(response);
      throw new WahaApiError(
        `WAHA request to ${path} failed with status ${response.status}`,
        response.status,
        `${this.baseUrl}${path}`,
        errorBody,
      );
    }

    let data: unknown = null;
    const contentType = response.headers.get("content-type") ?? "";
    if (contentType.includes("application/json")) {
      data = await response.json().catch(() => null);
    } else {
      const text = await response.text().catch(() => "");
      data = text.length > 0 ? text : null;
    }

    const record = asRecord(data);
    const recordId = asRecord(record?.id);
    const key = asRecord(record?.key);
    const providerMessageId =
      firstString(
        record?.id,
        recordId?.id,
        recordId?._serialized,
        key?.id,
        key?._serialized,
        record?._serialized,
        record?.messageId,
      ) ??
      (typeof data === "string" && data.length > 0 ? data : `waha_${randomUUID()}`);

    return {
      providerMessageId: idSemChat(providerMessageId),
      sessionId: message.sessionId,
      chatId: message.chatId,
      timestamp: new Date(this.now()).toISOString(),
      raw: data,
    };
  }

  async getSessionStatus(sessionId: string): Promise<SessionStatusSnapshot> {
    const path = `/api/sessions/${encodeURIComponent(sessionId)}`;
    const response = await this.request(path, {
      method: "GET",
      headers: this.headers(),
    });
    if (!response.ok) {
      const errorBody = await this.readErrorBody(response);
      throw new WahaApiError(
        `Failed to get WAHA session ${sessionId}: ${response.status}`,
        response.status,
        `${this.baseUrl}${path}`,
        errorBody,
      );
    }
    const data: unknown = await response.json().catch(() => null);
    const record = asRecord(data);
    const status = normalizeSessionStatus(
      firstString(record?.status, record?.state, asRecord(record?.session)?.status),
    );
    const meRecord = asRecord(record?.me);
    const meId = firstString(meRecord?.id, meRecord?.jid);
    const phoneNumber = meId ? jidToPhone(meId) || null : null;
    const pushName = firstString(meRecord?.pushName) ?? null;
    return {
      sessionId,
      status,
      updatedAt: new Date(this.now()).toISOString(),
      phoneNumber,
      pushName,
      raw: data,
    };
  }

  async getQrCode(sessionId: string): Promise<QrCodeResult> {
    const encoded = encodeURIComponent(sessionId);
    // WAHA 2024+ usa `/api/{session}/auth/qr`; fallback para `/api/sessions/{session}/auth/qr` (legado).
    let path = `/api/${encoded}/auth/qr`;
    let response = await this.request(path, {
      method: "GET",
      headers: this.headers({ Accept: "application/json, image/png" }),
    });
    if (response.status === 404) {
      path = `/api/sessions/${encoded}/auth/qr`;
      response = await this.request(path, {
        method: "GET",
        headers: this.headers({ Accept: "application/json, image/png" }),
      });
    }
    if (response.status === 404) {
      return { sessionId, qrCode: null };
    }
    if (!response.ok) {
      const errorBody = await this.readErrorBody(response);
      throw new WahaApiError(
        `Failed to get WAHA QR code for ${sessionId}: ${response.status}`,
        response.status,
        `${this.baseUrl}${path}`,
        errorBody,
      );
    }

    const contentType = response.headers.get("content-type") ?? "";
    if (contentType.includes("application/json")) {
      const data: unknown = await response.json().catch(() => null);
      const record = asRecord(data);
      const mimeType = firstString(record?.mimetype, record?.mimeType);
      const raw = firstString(record?.data, record?.qr, record?.qrcode, record?.value, record?.url);
      if (!raw) {
        return { sessionId, qrCode: null, ...(mimeType ? { mimeType } : {}) };
      }
      if (raw.startsWith("data:") || raw.startsWith("http")) {
        return { sessionId, qrCode: raw, ...(mimeType ? { mimeType } : {}) };
      }
      if (mimeType) {
        return { sessionId, qrCode: `data:${mimeType};base64,${raw}`, mimeType };
      }
      return { sessionId, qrCode: raw };
    }

    if (contentType.startsWith("image/")) {
      const arrayBuffer = await response.arrayBuffer();
      const base64 = Buffer.from(arrayBuffer).toString("base64");
      return {
        sessionId,
        qrCode: `data:${contentType};base64,${base64}`,
        mimeType: contentType,
      };
    }

    const text = await response.text().catch(() => "");
    return { sessionId, qrCode: text.length > 0 ? text : null };
  }

  async ensureSession(sessionId: string, options?: EnsureSessionOptions): Promise<StartSessionResult> {
    const webhookUrl = options?.webhookUrl ?? this.webhookUrl;
    const webhookSecret = options?.webhookSecret ?? this.webhookSecret;
    const config = webhookUrl
      ? {
          webhooks: [
            {
              url: webhookUrl,
              events: ["message", "message.ack", "message.reaction", "session.status"],
              ...(webhookSecret ? { hmac: { key: webhookSecret } } : {}),
            },
          ],
        }
      : undefined;

    const path = `/api/sessions/${encodeURIComponent(sessionId)}/start`;
    let response = await this.request(path, {
      method: "POST",
      headers: this.headers(),
    });

    if (response.status === 404 || response.status === 405) {
      response = await this.request("/api/sessions", {
        method: "POST",
        headers: this.headers({ "Content-Type": "application/json" }),
        body: JSON.stringify({ name: sessionId, start: true, ...(config ? { config } : {}) }),
      });
    } else if (response.ok && config) {
      await this.request(`/api/sessions/${encodeURIComponent(sessionId)}`, {
        method: "PUT",
        headers: this.headers({ "Content-Type": "application/json" }),
        body: JSON.stringify({ config }),
      }).catch(() => undefined);
    }

    if (!response.ok) {
      const errorBody = await this.readErrorBody(response);
      throw new WahaApiError(
        `Failed to start WAHA session ${sessionId}: ${response.status}`,
        response.status,
        `${this.baseUrl}${path}`,
        errorBody,
      );
    }

    const contentType = response.headers.get("content-type") ?? "";
    let data: unknown = null;
    if (contentType.includes("application/json")) {
      data = await response.json().catch(() => null);
    }
    const record = asRecord(data);
    const status = normalizeSessionStatus(record?.status);
    return {
      sessionId,
      status: status === "UNKNOWN" ? "STARTING" : status,
    };
  }

  async startSession(sessionId: string): Promise<StartSessionResult> {
    return this.ensureSession(sessionId);
  }

  async restartSession(sessionId: string): Promise<StartSessionResult> {
    const path = `/api/sessions/${encodeURIComponent(sessionId)}/restart`;
    const response = await this.request(path, { method: "POST", headers: this.headers() });
    if (response.status === 404) return this.ensureSession(sessionId);
    if (!response.ok) {
      const errorBody = await this.readErrorBody(response);
      throw new WahaApiError(
        `Failed to restart WAHA session ${sessionId}: ${response.status}`,
        response.status,
        `${this.baseUrl}${path}`,
        errorBody,
      );
    }
    const data = asRecord(await response.json().catch(() => null));
    const status = normalizeSessionStatus(data?.status);
    return { sessionId, status: status === "UNKNOWN" ? "STARTING" : status };
  }

  async logoutSession(sessionId: string): Promise<void> {
    const path = `/api/sessions/${encodeURIComponent(sessionId)}/logout`;
    const response = await this.request(path, { method: "POST", headers: this.headers() });
    if (!response.ok && response.status !== 404) {
      const errorBody = await this.readErrorBody(response);
      throw new WahaApiError(
        `Failed to logout WAHA session ${sessionId}: ${response.status}`,
        response.status,
        `${this.baseUrl}${path}`,
        errorBody,
      );
    }
  }

  async deleteSession(sessionId: string): Promise<void> {
    const path = `/api/sessions/${encodeURIComponent(sessionId)}`;
    const response = await this.request(path, { method: "DELETE", headers: this.headers() });
    if (!response.ok && response.status !== 404) {
      const errorBody = await this.readErrorBody(response);
      throw new WahaApiError(
        `Failed to delete WAHA session ${sessionId}: ${response.status}`,
        response.status,
        `${this.baseUrl}${path}`,
        errorBody,
      );
    }
  }

  async listGroups(sessionId: string): Promise<WhatsAppGroupInfo[]> {
    const path = `/api/${encodeURIComponent(sessionId)}/groups`;
    const response = await this.request(path, { method: "GET", headers: this.headers() });
    if (!response.ok) {
      const errorBody = await this.readErrorBody(response);
      throw new WahaApiError(
        `Failed to list WAHA groups for ${sessionId}: ${response.status}`,
        response.status,
        `${this.baseUrl}${path}`,
        errorBody,
      );
    }
    const raw: unknown = await response.json().catch(() => []);
    const list = Array.isArray(raw) ? raw : [];
    const groups: WhatsAppGroupInfo[] = [];
    for (const item of list) {
      const rec = asRecord(item);
      const id = firstString(rec?.JID, rec?.id);
      if (!id || !id.endsWith("@g.us")) continue;
      const subject = firstString(rec?.Name, rec?.subject, rec?.name) ?? id;
      const size = Array.isArray(rec?.Participants)
        ? rec.Participants.length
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
  ): Promise<void> {
    const endpoint = presence === "paused" ? "/api/stopTyping" : "/api/startTyping";
    await this.request(endpoint, {
      method: "POST",
      headers: this.headers({ "Content-Type": "application/json" }),
      body: JSON.stringify({ session: sessionId, chatId }),
    }).catch(() => undefined);
  }

  async checkHealth(): Promise<{ ok: boolean; detail: string; version?: string }> {
    try {
      const res = await this.request("/api/version", { method: "GET", headers: this.headers() });
      if (!res.ok) return { ok: false, detail: `WAHA respondeu HTTP ${res.status}` };
      const data = asRecord(await res.json().catch(() => null));
      const version = firstString(data?.version);
      const tier = firstString(data?.tier);
      return {
        ok: true,
        detail: `WAHA ${tier ?? ""} ${version ?? ""} conectado`.trim(),
        ...(version ? { version } : {}),
      };
    } catch (error) {
      return {
        ok: false,
        detail: `WAHA inacessível: ${mascararTexto(error instanceof Error ? error.message : String(error))}`,
      };
    }
  }
}
