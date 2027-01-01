import { ehUrlDeMidiaPublica, type InboundChannelMessage } from "@maxima/shared-types";
import type { BuscaDeMidia } from "./conexao-midia.js";
import { baixarMidiaPublica, lerCorpoLimitado } from "./protecao.js";
import type { LookupLike } from "./enderecos.js";
import type { ChannelDriver, DownloadedMedia } from "./types.js";

export type FetchLikeMedia = (input: string, init?: RequestInit) => Promise<Response>;

const MAX_AUDIO_BYTES = 15 * 1024 * 1024;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_DOCUMENT_BYTES = 8 * 1024 * 1024;
const MAX_TEXT_DOCUMENT_CHARS = 32_000;
const PRAZO_DOWNLOAD_MS = 30_000;

export interface WhisperTranscriberOptions {
  /** Base URL OpenAI-compatible (ex.: `https://whisper.187-127-1-42.sslip.io/v1`). */
  baseUrl: string;
  /** Bearer API key para o serviço Whisper/Speaches. */
  apiKey?: string;
  /** Nome do modelo (padrão `Systran/faster-whisper-small`). */
  model?: string;
  /** Idioma padrão ISO-639-1 (padrão `pt`). */
  language?: string;
  /** Timeout em ms (padrão 25.000 ms). */
  timeoutMs?: number;
  fetch?: FetchLikeMedia;
}

export interface AudioTranscriber {
  transcribe(audio: { buffer: Buffer; mimeType: string; filename?: string }): Promise<string>;
}

function extensionForMime(mimeType: string): string {
  const clean = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
  switch (clean) {
    case "audio/ogg":
    case "audio/opus":
      return "ogg";
    case "audio/mpeg":
    case "audio/mp3":
      return "mp3";
    case "audio/mp4":
    case "audio/m4a":
    case "audio/aac":
      return "m4a";
    case "audio/wav":
    case "audio/x-wav":
      return "wav";
    case "audio/webm":
      return "webm";
    default:
      return "ogg";
  }
}

/**
 * Cliente OpenAI-compatible (`/audio/transcriptions`) para o Whisper/Speaches na VPS
 * (ou OpenAI Whisper como fallback).
 */
export class WhisperTranscriber implements AudioTranscriber {
  private readonly baseUrl: string;
  private readonly apiKey: string | undefined;
  private readonly model: string;
  private readonly language: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: FetchLikeMedia;

  constructor(options: WhisperTranscriberOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.apiKey = options.apiKey;
    this.model = options.model ?? "Systran/faster-whisper-small";
    this.language = options.language ?? "pt";
    this.timeoutMs = options.timeoutMs ?? 25_000;
    this.fetchImpl = options.fetch ?? ((input, init) => fetch(input, init));
  }

  async transcribe(audio: { buffer: Buffer; mimeType: string; filename?: string }): Promise<string> {
    if (audio.buffer.length === 0) {
      throw new Error("Áudio vazio recebido para transcrição.");
    }
    if (audio.buffer.length > MAX_AUDIO_BYTES) {
      throw new Error(`Áudio excede o limite máximo de ${Math.round(MAX_AUDIO_BYTES / (1024 * 1024))} MB.`);
    }

    const mimeClean = audio.mimeType.split(";")[0]?.trim() || "audio/ogg";
    const filename = audio.filename || `audio.${extensionForMime(mimeClean)}`;
    const form = new FormData();
    const bytes = new Uint8Array(audio.buffer);
    form.append("file", new Blob([bytes], { type: mimeClean }), filename);
    form.append("model", this.model);
    if (this.language) {
      form.append("language", this.language);
    }

    const headers: Record<string, string> = {};
    if (this.apiKey) {
      headers.Authorization = `Bearer ${this.apiKey}`;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const url = `${this.baseUrl}/audio/transcriptions`;
      const response = await this.fetchImpl(url, {
        method: "POST",
        headers,
        body: form,
        signal: controller.signal,
      });
      if (!response.ok) {
        const errText = await response.text().catch(() => "");
        throw new Error(`Whisper respondeu HTTP ${response.status}: ${mensagemDoErro(errText)}`);
      }
      const contentType = response.headers.get("content-type") ?? "";
      if (contentType.includes("application/json")) {
        const json = (await response.json()) as { text?: unknown };
        return typeof json.text === "string" ? json.text.trim() : "";
      }
      return (await response.text()).trim();
    } finally {
      clearTimeout(timer);
    }
  }
}

/**
 * Mensagem legível de um corpo de erro: OpenAI e Groq respondem `{"error":{"message":…}}`;
 * outros servidores, `{"error":"…"}`, `{"message":"…"}` ou texto. Corta em 200 caracteres.
 */
function mensagemDoErro(corpo: string): string {
  try {
    const json = JSON.parse(corpo) as { error?: unknown; message?: unknown };
    const erro = json.error;
    const msg =
      typeof erro === "string"
        ? erro
        : erro && typeof erro === "object" && typeof (erro as { message?: unknown }).message === "string"
          ? (erro as { message: string }).message
          : json.message;
    if (typeof msg === "string" && msg.trim()) return msg.trim().slice(0, 200);
  } catch {
    // O corpo não é JSON: usa o texto.
  }
  return corpo.trim().slice(0, 200) || "sem detalhe";
}

export type InboundMediaAttachment =
  | { type: "image"; dataUrl: string; mimeType: string }
  | { type: "file"; data: Buffer; mimeType: string; filename?: string };

export interface ProcessedInboundMedia {
  /** Texto adicional (ex.: transcrição de áudio ou conteúdo de CSV/TXT) para compor o prompt. */
  extractedText?: string;
  /** Anexos multimodais nativos (imagens e PDFs) enviados ao LLM. */
  attachments: InboundMediaAttachment[];
  /** Nota informativa para auditoria/diagnóstico. */
  summary: string;
}

/** Bytes da mídia recebida. Endereço de fora do provedor só com o destino real conferido. */
export async function resolveMediaBytes(
  driver: ChannelDriver,
  message: InboundChannelMessage,
  busca?: BuscaDeMidia,
  lookup?: LookupLike,
): Promise<DownloadedMedia | null> {
  const media = message.media;
  if (!media) return null;

  if (media.base64) {
    const cleaned = media.base64.replace(/^data:[^;]+;base64,/i, "");
    return {
      buffer: Buffer.from(cleaned, "base64"),
      mimeType: media.mimeType,
      ...(media.filename ? { filename: media.filename } : {}),
    };
  }

  if (driver.downloadMedia) {
    const downloaded = await driver.downloadMedia(message.sessionId, message);
    if (downloaded) return downloaded;
  }

  // Mídia guardada no próprio provedor já saiu por `downloadMedia`; aqui, só endereço público.
  if (media.url && ehUrlDeMidiaPublica(media.url)) {
    const signal = AbortSignal.timeout(PRAZO_DOWNLOAD_MS);
    const res = await baixarMidiaPublica(media.url, busca, lookup, signal);
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      return null;
    }
    return {
      buffer: await lerCorpoLimitado(res, MAX_AUDIO_BYTES, signal),
      mimeType: res.headers.get("content-type") || media.mimeType,
      ...(media.filename ? { filename: media.filename } : {}),
    };
  }

  return null;
}

function isPlainTextMime(mimeType: string, filename?: string): boolean {
  const clean = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (
    clean.startsWith("text/") ||
    clean === "application/json" ||
    clean === "application/xml" ||
    clean === "application/csv"
  ) {
    return true;
  }
  const lowerName = (filename ?? "").toLowerCase();
  return /\.(txt|csv|json|md|xml|log)$/i.test(lowerName);
}

/**
 * Processa mídia recebida pelo WhatsApp (áudio → Whisper, imagem → visão LLM,
 * documento TXT/CSV/JSON → texto, PDF → anexo multimodal).
 */
export async function processInboundMedia(options: {
  driver: ChannelDriver;
  message: InboundChannelMessage;
  transcriber?: AudioTranscriber | null;
  /** Busca de mídia pública. A padrão liga só nos IPs conferidos. */
  fetch?: BuscaDeMidia;
  /** Resolução de nome (testes não acessam a rede). */
  lookup?: LookupLike;
}): Promise<ProcessedInboundMedia | null> {
  const { driver, message, transcriber } = options;
  const media = message.media;
  if (!media) return null;

  if (media.mimeType.toLowerCase().startsWith("video/")) {
    return {
      extractedText: "[Vídeo recebido, mas o conteúdo do vídeo não pode ser lido. Peça uma foto, um áudio ou um texto.]",
      attachments: [],
      summary: "video:unsupported",
    };
  }

  const downloaded = await resolveMediaBytes(driver, message, options.fetch, options.lookup);
  if (!downloaded) {
    return {
      extractedText: `[Mídia (${media.kind}, ${media.mimeType}) recebida, mas não foi possível baixar o conteúdo.]`,
      attachments: [],
      summary: `${media.kind}:download_failed`,
    };
  }

  if (media.kind === "audio") {
    if (!transcriber) {
      return {
        extractedText: "[Áudio recebido no WhatsApp, porém o serviço de transcrição não está configurado.]",
        attachments: [],
        summary: "audio:no_transcriber",
      };
    }
    const transcript = await transcriber.transcribe({
      buffer: downloaded.buffer,
      mimeType: downloaded.mimeType || media.mimeType,
      ...(downloaded.filename ?? media.filename ? { filename: downloaded.filename ?? media.filename } : {}),
    });
    if (!transcript) {
      return {
        extractedText: "[Áudio recebido no WhatsApp, mas a transcrição veio vazia (áudio inaudível ou silencioso).]",
        attachments: [],
        summary: "audio:empty",
      };
    }
    return {
      extractedText: `[Áudio transcrito do WhatsApp]: ${transcript}`,
      attachments: [],
      summary: `audio:transcribed:${transcript.length}chars`,
    };
  }

  if (media.kind === "image") {
    if (downloaded.buffer.length > MAX_IMAGE_BYTES) {
      return {
        extractedText: `[Imagem recebida excede o limite de ${Math.round(MAX_IMAGE_BYTES / (1024 * 1024))} MB.]`,
        attachments: [],
        summary: "image:too_large",
      };
    }
    const mimeClean = (downloaded.mimeType || media.mimeType || "image/jpeg").split(";")[0]!.trim();
    const dataUrl = `data:${mimeClean};base64,${downloaded.buffer.toString("base64")}`;
    return {
      attachments: [{ type: "image", dataUrl, mimeType: mimeClean }],
      summary: `image:${mimeClean}:${downloaded.buffer.length}b`,
    };
  }

  // Documentos (TXT/CSV/JSON/PDF)
  const filename = downloaded.filename ?? media.filename;
  const mimeClean = (downloaded.mimeType || media.mimeType || "application/octet-stream").split(";")[0]!.trim();

  if (isPlainTextMime(mimeClean, filename)) {
    const rawText = downloaded.buffer.toString("utf8").trim();
    const truncated =
      rawText.length > MAX_TEXT_DOCUMENT_CHARS
        ? `${rawText.slice(0, MAX_TEXT_DOCUMENT_CHARS)}\n[... conteúdo truncado ...]`
        : rawText;
    return {
      extractedText: `[Documento recebido (${filename ?? mimeClean})]:\n${truncated}`,
      attachments: [],
      summary: `document:text:${rawText.length}chars`,
    };
  }

  if (mimeClean === "application/pdf" || (filename ?? "").toLowerCase().endsWith(".pdf")) {
    if (downloaded.buffer.length > MAX_DOCUMENT_BYTES) {
      return {
        extractedText: `[PDF "${filename ?? "documento.pdf"}" excede o limite de ${Math.round(MAX_DOCUMENT_BYTES / (1024 * 1024))} MB.]`,
        attachments: [],
        summary: "document:pdf_too_large",
      };
    }
    return {
      attachments: [
        {
          type: "file",
          data: downloaded.buffer,
          mimeType: "application/pdf",
          ...(filename ? { filename } : {}),
        },
      ],
      summary: `document:pdf:${downloaded.buffer.length}b`,
    };
  }

  return {
    extractedText: `[Documento recebido (${filename ?? "arquivo"}, tipo ${mimeClean}) — formato não suportado para leitura direta. Peça em PDF, CSV, TXT ou imagem.]`,
    attachments: [],
    summary: `document:unsupported:${mimeClean}`,
  };
}
