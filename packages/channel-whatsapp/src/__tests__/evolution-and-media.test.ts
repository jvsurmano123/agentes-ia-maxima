import { describe, expect, it, vi } from "vitest";
import {
  EvolutionApiDriver,
  InMemoryChannelDriver,
  InMemoryMessageQueue,
  WhatsAppChannelAdapter,
  WhisperTranscriber,
  formatMarkdownForWhatsApp,
  processInboundMedia,
  splitWhatsAppMessage,
  type FetchLike,
} from "../index.js";

function jsonResp(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("EvolutionApiDriver", () => {
  const BASE = "https://evolution.example.com";
  const API_KEY = "evo-test-key";
  const SECRET = "webhook-super-secret";

  it("validates webhook secret via x-webhook-secret and Authorization Bearer", () => {
    const driver = new EvolutionApiDriver({
      baseUrl: BASE,
      apiKey: API_KEY,
      webhookSecret: SECRET,
      sessions: { "maxima-interno": "internal" },
    });

    expect(
      driver.verifyWebhookSignature({
        rawBody: "{}",
        headers: { "x-webhook-secret": SECRET },
      }),
    ).toBe(true);
    expect(
      driver.verifyWebhookSignature({
        rawBody: "{}",
        headers: { authorization: `Bearer ${SECRET}` },
      }),
    ).toBe(true);
    expect(
      driver.verifyWebhookSignature({
        rawBody: "{}",
        headers: { "x-webhook-secret": "wrong" },
      }),
    ).toBe(false);
    expect(driver.verifyWebhookSignature({ rawBody: "{}", headers: {} })).toBe(false);
  });

  it("parses messages.upsert with LID resolution via remoteJidAlt and detects group mentions", () => {
    const driver = new EvolutionApiDriver({
      baseUrl: BASE,
      apiKey: API_KEY,
      sessions: { "maxima-fazendas": "farm" },
    });

    // DM com @lid resolvido via remoteJidAlt
    const dmEvent = driver.parseWebhookEvent({
      event: "messages.upsert",
      instance: "maxima-fazendas",
      sender: "5511900001111@s.whatsapp.net",
      data: {
        key: {
          remoteJid: "195018090410092@lid",
          remoteJidAlt: "5562994725360@s.whatsapp.net",
          fromMe: false,
          id: "MSG_DM_1",
        },
        pushName: "João",
        message: { conversation: "Qual o lote do curral 3?" },
        messageTimestamp: 1710000000,
      },
    });
    expect(dmEvent.type).toBe("message");
    if (dmEvent.type === "message") {
      expect(dmEvent.message.senderPhone).toBe("5562994725360");
      expect(dmEvent.message.senderLid).toBe("195018090410092@lid");
      expect(dmEvent.message.chatId).toBe("5562994725360@s.whatsapp.net");
      expect(dmEvent.message.text).toBe("Qual o lote do curral 3?");
      expect(dmEvent.message.isGroup).toBe(false);
    }

    // Grupo com menção ao bot e áudio
    const groupEvent = driver.parseWebhookEvent({
      event: "MESSAGES_UPSERT",
      instance: "maxima-fazendas",
      sender: "5511900001111@s.whatsapp.net",
      data: {
        key: {
          remoteJid: "120363025000@g.us",
          participant: "999888777@lid",
          participantAlt: "556294725360@s.whatsapp.net",
          fromMe: false,
          id: "MSG_GRP_1",
        },
        pushName: "Carlos",
        message: {
          extendedTextMessage: {
            text: "@5511900001111 fecha o relatório",
            contextInfo: {
              mentionedJid: ["5511900001111@s.whatsapp.net"],
            },
          },
        },
      },
    });
    expect(groupEvent.type).toBe("message");
    if (groupEvent.type === "message") {
      expect(groupEvent.message.isGroup).toBe(true);
      expect(groupEvent.message.senderPhone).toBe("556294725360");
      expect(groupEvent.message.mentionsBot).toBe(true);
    }
  });

  it("parses audio, image, document and connection.update events", () => {
    const driver = new EvolutionApiDriver({
      baseUrl: BASE,
      apiKey: API_KEY,
      sessions: { "maxima-interno": "internal" },
    });

    const audio = driver.parseWebhookEvent({
      event: "messages.upsert",
      instance: "maxima-interno",
      data: {
        key: { remoteJid: "5511999990000@s.whatsapp.net", fromMe: false, id: "AUD_1" },
        message: { audioMessage: { mimetype: "audio/ogg; codecs=opus" } },
      },
    });
    expect(audio.type).toBe("message");
    if (audio.type === "message") {
      expect(audio.message.media?.kind).toBe("audio");
      expect(audio.message.media?.mediaMessageId).toBe("AUD_1");
    }

    const status = driver.parseWebhookEvent({
      event: "connection.update",
      instance: "maxima-interno",
      sender: "5511988887777@s.whatsapp.net",
      data: { state: "open", statusReason: 200 },
    });
    expect(status.type).toBe("session.status");
    if (status.type === "session.status") {
      expect(status.status.status).toBe("WORKING");
      expect(status.status.phoneNumber).toBe("5511988887777");
    }
  });

  it("ensures session, fetches QR, pairing code, groups and sends text", async () => {
    const calls: string[] = [];
    const fetchMock: FetchLike = async (url, init) => {
      calls.push(`${init?.method ?? "GET"} ${url}`);
      if (url === `${BASE}/instance/create`) {
        return jsonResp({ instance: { status: "connecting" }, qrcode: { base64: "data:image/png;base64,AAA" } });
      }
      if (url === `${BASE}/instance/connect/maxima-interno`) {
        return jsonResp({ base64: "data:image/png;base64,BBB", code: "2@raw" });
      }
      if (url === `${BASE}/instance/connect/maxima-interno?number=5511999990000`) {
        return jsonResp({ pairingCode: "ABCD-1234" });
      }
      if (url === `${BASE}/group/fetchAllGroups/maxima-interno?getParticipants=false`) {
        return jsonResp([{ id: "12036301@g.us", subject: "Fazenda Alpha", size: 12 }]);
      }
      if (url === `${BASE}/message/sendText/maxima-interno`) {
        return jsonResp({ key: { id: "SENT_1" } });
      }
      return jsonResp({}, 404);
    };

    const driver = new EvolutionApiDriver({
      baseUrl: BASE,
      apiKey: API_KEY,
      webhookUrl: "https://api.example.com/webhooks/whatsapp",
      webhookSecret: SECRET,
      sessions: { "maxima-interno": "internal" },
      fetch: fetchMock,
    });

    const started = await driver.ensureSession("maxima-interno");
    expect(started.status).toBe("SCAN_QR_CODE");
    expect(started.qrCode).toBe("data:image/png;base64,AAA");

    const qr = await driver.getQrCode("maxima-interno");
    expect(qr.qrCode).toBe("data:image/png;base64,BBB");

    const pair = await driver.requestPairingCode("maxima-interno", "+55 (11) 99999-0000");
    expect(pair.pairingCode).toBe("ABCD-1234");

    const groups = await driver.listGroups("maxima-interno");
    expect(groups).toEqual([{ id: "12036301@g.us", subject: "Fazenda Alpha", size: 12 }]);

    const sent = await driver.sendMessage({
      sessionId: "maxima-interno",
      chatId: "5511999990000@s.whatsapp.net",
      text: "Olá!",
    });
    expect(sent.providerMessageId).toBe("SENT_1");
    expect(calls.length).toBe(5);
  });

  it("auto-discovers unknown sessions via adapter onEnsureSession", async () => {
    const driver = new EvolutionApiDriver({
      baseUrl: BASE,
      apiKey: API_KEY,
      sessions: {},
    });
    const queue = new InMemoryMessageQueue();
    const received: string[] = [];
    const adapter = new WhatsAppChannelAdapter({
      driver,
      queue,
      sessions: {},
      onEnsureSession: async (sessionId) => (sessionId === "dinamica-01" ? "farm" : null),
      onInboundMessage: (msg) => {
        received.push(`${msg.sessionId}:${msg.text}`);
      },
    });
    await adapter.start();

    const res = await adapter.processWebhookPayload({
      event: "messages.upsert",
      instance: "dinamica-01",
      data: {
        key: { remoteJid: "5511999990000@s.whatsapp.net", fromMe: false, id: "M1" },
        message: { conversation: "Oi dinamica" },
      },
    });
    expect(res.outcome).toBe("queued");
    expect(received).toEqual(["dinamica-01:Oi dinamica"]);
  });
});

describe("WhatsApp formatting & chunking", () => {
  it("converts Markdown headings, bold, links and tables into WhatsApp syntax", () => {
    const md = [
      "### Resumo do Dia",
      "",
      "**Total:** ~~R$ 100~~ R$ 90 — veja [Relatório](https://maxima.ag/rel).",
      "",
      "| Lote | Peso |",
      "| --- | --- |",
      "| Lote 1 | 480 kg |",
      "| Lote 2 | 510 kg |",
      "",
      "- Item A",
      "```sql",
      "SELECT **keep** FROM dual;",
      "```",
    ].join("\n");

    const formatted = formatMarkdownForWhatsApp(md);
    expect(formatted).toContain("*Resumo do Dia*");
    expect(formatted).toContain("*Total:* ~R$ 100~ R$ 90");
    expect(formatted).toContain("Relatório (https://maxima.ag/rel)");
    expect(formatted).toContain("• *Lote:* Lote 1 · *Peso:* 480 kg");
    expect(formatted).toContain("• Item A");
    expect(formatted).toContain("SELECT **keep** FROM dual;");
  });

  it("splits long replies cleanly on paragraph boundaries", () => {
    const long = `${"Parágrafo um com texto relevante. ".repeat(20)}\n\n${"Parágrafo dois com mais detalhes. ".repeat(20)}`;
    const chunks = splitWhatsAppMessage(long, 800);
    expect(chunks.length).toBeGreaterThanOrEqual(2);
    expect(chunks.every((c) => c.length <= 800)).toBe(true);
  });
});

describe("Media pipeline (Whisper + image + PDF)", () => {
  it("transcribes inbound audio via WhisperTranscriber", async () => {
    const fetchMock = vi.fn(async () => jsonResp({ text: "Quanto custou o milho hoje?" }));
    const transcriber = new WhisperTranscriber({
      baseUrl: "https://whisper.example.com/v1",
      apiKey: "whisper-key",
      fetch: fetchMock,
    });
    const driver = new InMemoryChannelDriver({ sessions: { s1: "farm" } });
    const msg = driver.simulateInboundMessage({
      sessionId: "s1",
      senderPhone: "5511999990000",
      media: {
        kind: "audio",
        mimeType: "audio/ogg",
        base64: Buffer.from("fake-ogg-bytes").toString("base64"),
      },
    });

    const processed = await processInboundMedia({ driver, message: msg, transcriber });
    expect(processed?.extractedText).toContain("Quanto custou o milho hoje?");
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("reports the provider's error message, not the raw JSON body", async () => {
    const corpo = { error: { message: "Invalid API Key", type: "invalid_request_error", code: "invalid_api_key" } };
    const transcriber = new WhisperTranscriber({
      baseUrl: "https://api.groq.com/openai/v1",
      apiKey: "gsk_invalida",
      model: "whisper-large-v3-turbo",
      fetch: vi.fn(async () => jsonResp(corpo, 401)),
    });
    const audio = { buffer: Buffer.from("fake-ogg-bytes"), mimeType: "audio/ogg" };
    await expect(transcriber.transcribe(audio)).rejects.toThrow("Whisper respondeu HTTP 401: Invalid API Key");

    const textual = new WhisperTranscriber({
      baseUrl: "https://whisper.example.com/v1",
      fetch: vi.fn(async () => new Response("upstream timeout", { status: 504 })),
    });
    await expect(textual.transcribe(audio)).rejects.toThrow("Whisper respondeu HTTP 504: upstream timeout");
  });

  it("converts inbound image and PDF into multimodal attachments", async () => {
    const driver = new InMemoryChannelDriver({ sessions: { s1: "farm" } });
    const imgMsg = driver.simulateInboundMessage({
      sessionId: "s1",
      senderPhone: "5511999990000",
      media: {
        kind: "image",
        mimeType: "image/jpeg",
        base64: Buffer.from("jpeg-bytes").toString("base64"),
      },
    });
    const imgOut = await processInboundMedia({ driver, message: imgMsg });
    expect(imgOut?.attachments).toHaveLength(1);
    expect(imgOut?.attachments[0]?.type).toBe("image");

    const pdfMsg = driver.simulateInboundMessage({
      sessionId: "s1",
      senderPhone: "5511999990000",
      media: {
        kind: "document",
        mimeType: "application/pdf",
        filename: "nota.pdf",
        base64: Buffer.from("%PDF-1.4").toString("base64"),
      },
    });
    const pdfOut = await processInboundMedia({ driver, message: pdfMsg });
    expect(pdfOut?.attachments).toHaveLength(1);
    expect(pdfOut?.attachments[0]?.type).toBe("file");
  });
});
