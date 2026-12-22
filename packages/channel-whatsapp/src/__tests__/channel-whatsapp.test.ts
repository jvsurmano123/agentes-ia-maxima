import { createHmac } from "node:crypto";
import type { PgBoss } from "pg-boss";
import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_PACING_PROFILES,
  EXPLICIT_POP_COMMAND_PATTERN,
  InMemoryChannelDriver,
  InMemoryMessageQueue,
  PacingPolicy,
  PgBossMessageQueue,
  WahaApiError,
  WahaGowsDriver,
  WhatsAppChannelAdapter,
  shouldProcessGroupMessage,
  type FetchLike,
  type InboundChannelMessage,
  type OutboundChannelMessage,
  type SessionDisconnectAlert,
  type WhatsAppSessionDefinition,
} from "../index.js";

const WAHA_BASE_URL = "http://waha.local";
const WEBHOOK_SECRET = "segredo-webhook-maxima";
const BOT_ID = "5511900000000@c.us";
const FIXED_NOW = 1_760_000_000_000;

const SESSION_INTERNAL = "maxima-internal";
const SESSION_FARM = "fazendas-iao";
const SESSION_COMMERCIAL = "comercial-b2b";

const SESSION_DEFS: WhatsAppSessionDefinition[] = [
  { sessionId: SESSION_INTERNAL, riskProfile: "internal" },
  { sessionId: SESSION_FARM, riskProfile: "farm" },
  { sessionId: SESSION_COMMERCIAL, riskProfile: "commercial" },
];

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function createWahaDriver(
  options: { fetch?: FetchLike; signatureAlgorithm?: "sha256" | "sha512" } = {},
): WahaGowsDriver {
  return new WahaGowsDriver({
    baseUrl: WAHA_BASE_URL,
    apiKey: "api-key-teste",
    webhookSecret: WEBHOOK_SECRET,
    ...(options.signatureAlgorithm
      ? { signatureAlgorithm: options.signatureAlgorithm }
      : {}),
    sessions: SESSION_DEFS,
    botIds: [BOT_ID],
    now: () => FIXED_NOW,
    // A mídia é baixada aqui e vai em bytes (sem rede externa no teste).
    redeDeMidia: {
      lookup: async () => [{ address: "93.184.216.34", family: 4 }],
      fetch: async () => new Response("imagem", { headers: { "content-type": "image/png" } }),
    },
    fetch:
      options.fetch ??
      (async () => {
        throw new Error("Unexpected fetch call in parse-only test");
      }),
  });
}

function inboundTextPayload(overrides: Record<string, unknown> = {}) {
  return {
    event: "message",
    session: SESSION_FARM,
    me: { id: BOT_ID, pushName: "Maxima IA" },
    payload: {
      id: "false_5511988887777@c.us_3EB0ABC",
      timestamp: 1_760_000_000,
      from: "5511988887777@c.us",
      fromMe: false,
      body: "Qual o GMD do lote 12?",
      hasMedia: false,
      pushName: "João Gestor",
      ...overrides,
    },
  };
}

describe("WahaGowsDriver webhook normalization", () => {
  it("normalizes a 1:1 text message into InboundChannelMessage", () => {
    const driver = createWahaDriver();
    const event = driver.parseWebhookEvent(inboundTextPayload());

    expect(event.type).toBe("message");
    if (event.type !== "message") throw new Error("expected message event");
    expect(event.message).toMatchObject({
      messageId: "false_5511988887777@c.us_3EB0ABC",
      sessionId: SESSION_FARM,
      riskProfile: "farm",
      chatId: "5511988887777@c.us",
      isGroup: false,
      senderPhone: "5511988887777",
      senderName: "João Gestor",
      text: "Qual o GMD do lote 12?",
      mentionsBot: false,
      isReplyToBot: false,
      timestamp: new Date(1_760_000_000 * 1000).toISOString(),
    });
    expect(event.message.media).toBeUndefined();
  });

  it("normalizes a group @mention using mentionedIds and group sender participant", () => {
    const driver = createWahaDriver();
    const event = driver.parseWebhookEvent({
      event: "message",
      session: SESSION_FARM,
      me: { id: BOT_ID, pushName: "Maxima IA" },
      payload: {
        id: "false_1203630@g.us_GROUP1",
        timestamp: 1_760_000_100,
        from: "120363042222222222@g.us",
        participant: "5511977776666@c.us",
        fromMe: false,
        body: "@5511900000000@c.us bom dia, qual o status do confinamento?",
        hasMedia: false,
        mentionedIds: [BOT_ID],
        pushName: "Maria Fazenda",
      },
    });

    expect(event.type).toBe("message");
    if (event.type !== "message") throw new Error("expected message event");
    expect(event.message).toMatchObject({
      sessionId: SESSION_FARM,
      riskProfile: "farm",
      chatId: "120363042222222222@g.us",
      isGroup: true,
      senderPhone: "5511977776666",
      senderName: "Maria Fazenda",
      mentionsBot: true,
      isReplyToBot: false,
    });
  });

  it("detects replies to the bot through quoted metadata", () => {
    const driver = createWahaDriver();
    const event = driver.parseWebhookEvent({
      event: "message",
      session: SESSION_COMMERCIAL,
      me: { id: BOT_ID },
      payload: {
        id: "false_1203630@g.us_REPLY1",
        timestamp: 1_760_000_200,
        from: "120363042222222222@g.us",
        participant: "5511966665555@c.us",
        fromMe: false,
        body: "Pode detalhar o frete?",
        hasMedia: false,
        _data: {
          quotedMsg: {
            id: "true_5511900000000@c.us_REPLIED",
            from: BOT_ID,
            fromMe: true,
          },
        },
      },
    });

    expect(event.type).toBe("message");
    if (event.type !== "message") throw new Error("expected message event");
    expect(event.message.riskProfile).toBe("commercial");
    expect(event.message.isReplyToBot).toBe(true);
    expect(event.message.mentionsBot).toBe(false);
  });

  it("extracts audio, image, and document media normalized by kind", () => {
    const driver = createWahaDriver();

    const audioEvent = driver.parseWebhookEvent(
      inboundTextPayload({
        id: "audio_msg_1",
        from: "5511977776666@c.us",
        body: "",
        hasMedia: true,
        media: {
          url: "http://waha.local/api/files/audio1.ogg",
          mimetype: "audio/ogg; codecs=opus",
          filename: "audio.ogg",
        },
      }),
    );
    expect(audioEvent.type).toBe("message");
    if (audioEvent.type !== "message") throw new Error("expected audio message");
    expect(audioEvent.message.media).toEqual({
      kind: "audio",
      mimeType: "audio/ogg; codecs=opus",
      url: "http://waha.local/api/files/audio1.ogg",
      filename: "audio.ogg",
    });

    const imageEvent = driver.parseWebhookEvent(
      inboundTextPayload({
        id: "image_msg_1",
        from: "5511977776666@c.us",
        type: "image",
        body: "Foto do lote",
        hasMedia: true,
        media: {
          url: "http://waha.local/api/files/lote.jpg",
          mimetype: "image/jpeg",
          filename: "lote.jpg",
        },
      }),
    );
    expect(imageEvent.type).toBe("message");
    if (imageEvent.type !== "message") throw new Error("expected image message");
    expect(imageEvent.message.media).toMatchObject({
      kind: "image",
      mimeType: "image/jpeg",
      url: "http://waha.local/api/files/lote.jpg",
      caption: "Foto do lote",
    });

    const documentEvent = driver.parseWebhookEvent(
      inboundTextPayload({
        id: "document_msg_1",
        from: "5511977776666@c.us",
        type: "document",
        body: "Segue relatório",
        hasMedia: true,
        media: {
          url: "http://waha.local/api/files/relatorio.pdf",
          mimetype: "application/pdf",
          filename: "relatorio.pdf",
        },
      }),
    );
    expect(documentEvent.type).toBe("message");
    if (documentEvent.type !== "message") {
      throw new Error("expected document message");
    }
    expect(documentEvent.message.media).toMatchObject({
      kind: "document",
      mimeType: "application/pdf",
      filename: "relatorio.pdf",
      caption: "Segue relatório",
    });
  });

  it("normalizes session.status events including FAILED and SCAN_QR_CODE", () => {
    const driver = createWahaDriver();

    const failed = driver.parseWebhookEvent({
      event: "session.status",
      session: SESSION_FARM,
      timestamp: 1_760_000_300_000,
      payload: { name: SESSION_FARM, status: "FAILED" },
    });
    expect(failed).toMatchObject({
      type: "session.status",
      status: {
        sessionId: SESSION_FARM,
        status: "FAILED",
        updatedAt: new Date(1_760_000_300_000).toISOString(),
      },
    });

    const qr = driver.parseWebhookEvent({
      event: "session.status",
      session: SESSION_COMMERCIAL,
      payload: { name: SESSION_COMMERCIAL, status: "SCAN_QR_CODE" },
    });
    expect(qr).toMatchObject({
      type: "session.status",
      status: { sessionId: SESSION_COMMERCIAL, status: "SCAN_QR_CODE" },
    });
  });

  it("ignores fromMe, unsupported events, and unknown sessions", () => {
    const driver = createWahaDriver();
    expect(
      driver.parseWebhookEvent(inboundTextPayload({ fromMe: true })),
    ).toMatchObject({ type: "ignored", reason: "message_from_me" });
    expect(
      driver.parseWebhookEvent({
        event: "message.ack",
        session: SESSION_FARM,
        payload: { id: "ack1" },
      }),
    ).toMatchObject({ type: "ignored", reason: "unsupported_event:message.ack" });
    expect(
      driver.parseWebhookEvent({
        event: "message",
        session: "sessao-desconhecida",
        payload: { id: "x", from: "5511999999999@c.us" },
      }),
    ).toMatchObject({ type: "ignored", reason: "unknown_session" });
  });
});

describe("Webhook HMAC signature verification", () => {
  const rawBody = JSON.stringify(inboundTextPayload());

  it("verifies HMAC-SHA512 hex, base64, and prefixed signatures", () => {
    const driver = createWahaDriver();
    const hex = createHmac("sha512", WEBHOOK_SECRET).update(rawBody).digest("hex");
    const base64 = createHmac("sha512", WEBHOOK_SECRET)
      .update(rawBody)
      .digest("base64");

    expect(driver.verifyWebhookSignature({ rawBody, signature: hex })).toBe(true);
    expect(driver.verifyWebhookSignature({ rawBody, signature: base64 })).toBe(true);
    expect(
      driver.verifyWebhookSignature({ rawBody, signature: `sha512=${hex}` }),
    ).toBe(true);
    expect(
      driver.verifyWebhookSignature({
        rawBody,
        headers: {
          "X-Webhook-Hmac": hex,
          "X-Webhook-Hmac-Algorithm": "sha512",
        },
      }),
    ).toBe(true);
    expect(
      driver.verifyWebhookSignature({
        rawBody,
        signature: `${hex.slice(0, -2)}00`,
      }),
    ).toBe(false);
    expect(driver.verifyWebhookSignature({ rawBody, signature: "" })).toBe(false);
    expect(driver.verifyWebhookSignature({ rawBody })).toBe(false);
    expect(
      driver.verifyWebhookSignature({
        rawBody,
        signature: hex,
        secret: "segredo-errado",
      }),
    ).toBe(false);

    const tampered = JSON.stringify(inboundTextPayload({ body: "injected" }));
    expect(driver.verifyWebhookSignature({ rawBody: tampered, signature: hex })).toBe(
      false,
    );
  });

  it("verifies HMAC-SHA256 when configured or prefixed", () => {
    const sha256Driver = createWahaDriver({ signatureAlgorithm: "sha256" });
    const hex256 = createHmac("sha256", WEBHOOK_SECRET)
      .update(rawBody)
      .digest("hex");
    expect(
      sha256Driver.verifyWebhookSignature({ rawBody, signature: hex256 }),
    ).toBe(true);
    expect(
      sha256Driver.verifyWebhookSignature({
        rawBody,
        signature: `sha256=${hex256}`,
      }),
    ).toBe(true);
    expect(
      sha256Driver.verifyWebhookSignature({ rawBody, signature: "deadbeef" }),
    ).toBe(false);

    const sha512Driver = createWahaDriver();
    expect(
      sha512Driver.verifyWebhookSignature({
        rawBody,
        signature: `sha256=${hex256}`,
      }),
    ).toBe(true);
  });

  it("adapter rejects invalid signatures and queues valid signed webhooks", async () => {
    const driver = createWahaDriver();
    const queue = new InMemoryMessageQueue({ now: () => FIXED_NOW });
    const received: InboundChannelMessage[] = [];
    const adapter = new WhatsAppChannelAdapter({
      driver,
      queue,
      sessions: SESSION_DEFS,
      now: () => FIXED_NOW,
      onInboundMessage: (message) => {
        received.push(message);
      },
    });
    await adapter.start();

    const invalid = await adapter.processWebhookRaw(rawBody, "invalid-signature");
    expect(invalid).toMatchObject({
      outcome: "invalid_signature",
      reason: "webhook_signature_verification_failed",
    });
    expect(received).toHaveLength(0);

    const validSignature = createHmac("sha512", WEBHOOK_SECRET)
      .update(rawBody)
      .digest("hex");
    const accepted = await adapter.processWebhookRaw(rawBody, validSignature);
    expect(accepted.outcome).toBe("queued");
    expect(received).toHaveLength(1);
    expect(received[0]?.text).toBe("Qual o GMD do lote 12?");

    await adapter.stop();
  });
});

describe("WahaGowsDriver HTTP API", () => {
  it("sends text/image via WAHA endpoints with API key and reply_to, and manages sessions", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchMock: FetchLike = async (url, init) => {
      calls.push({ url, init });
      const method = init?.method ?? "GET";
      const bodyText = typeof init?.body === "string" ? init.body : "";

      if (url === `${WAHA_BASE_URL}/api/sendText`) {
        if (bodyText.includes("FORCE_FAIL")) {
          return new Response("erro interno", {
            status: 500,
            headers: { "content-type": "text/plain" },
          });
        }
        return jsonResponse({ id: "waha_text_id_1" });
      }
      if (url === `${WAHA_BASE_URL}/api/sendImage`) {
        return jsonResponse({ key: { id: "waha_image_id_2" } });
      }
      if (
        url ===
          `${WAHA_BASE_URL}/api/sessions/${SESSION_FARM}/auth/qr` &&
        method === "GET"
      ) {
        return jsonResponse({ mimetype: "image/png", data: "UVJC" });
      }
      if (
        url === `${WAHA_BASE_URL}/api/sessions/${SESSION_FARM}/start` &&
        method === "POST"
      ) {
        return jsonResponse({ status: "STARTING" });
      }
      if (
        url === `${WAHA_BASE_URL}/api/sessions/${SESSION_FARM}` &&
        method === "GET"
      ) {
        return jsonResponse({ name: SESSION_FARM, status: "WORKING" });
      }
      return new Response("not found", { status: 404 });
    };

    const driver = createWahaDriver({ fetch: fetchMock });
    const chatId = "5511977776666@c.us";

    const textResult = await driver.sendMessage({
      sessionId: SESSION_FARM,
      chatId,
      text: "Olá, segue o status",
      replyToMessageId: "false_5511_ABC",
      correlationId: "corr-1",
    });
    expect(textResult.providerMessageId).toBe("waha_text_id_1");
    expect(textResult.sessionId).toBe(SESSION_FARM);
    expect(textResult.chatId).toBe(chatId);

    const textCall = calls.find(
      (call) => call.url === `${WAHA_BASE_URL}/api/sendText`,
    );
    expect(textCall?.init?.method).toBe("POST");
    const textHeaders = textCall?.init?.headers as Record<string, string>;
    expect(textHeaders["X-Api-Key"]).toBe("api-key-teste");
    expect(textHeaders["Content-Type"]).toBe("application/json");
    expect(JSON.parse(String(textCall?.init?.body))).toEqual({
      session: SESSION_FARM,
      chatId,
      text: "Olá, segue o status",
      reply_to: "false_5511_ABC",
    });

    const imageResult = await driver.sendMessage({
      sessionId: SESSION_FARM,
      chatId,
      text: "Foto do lote",
      mediaUrl: "https://cdn.exemplo.com/lote/foto.png",
      replyToMessageId: "msg-anterior",
    });
    expect(imageResult.providerMessageId).toBe("waha_image_id_2");
    const imageCall = calls.find(
      (call) => call.url === `${WAHA_BASE_URL}/api/sendImage`,
    );
    expect(JSON.parse(String(imageCall?.init?.body))).toEqual({
      session: SESSION_FARM,
      chatId,
      file: {
        mimetype: "image/png",
        filename: "foto.png",
        data: Buffer.from("imagem").toString("base64"),
      },
      caption: "Foto do lote",
      reply_to: "msg-anterior",
    });

    const status = await driver.getSessionStatus(SESSION_FARM);
    expect(status.status).toBe("WORKING");
    expect(status.sessionId).toBe(SESSION_FARM);

    const qr = await driver.getQrCode(SESSION_FARM);
    expect(qr).toEqual({
      sessionId: SESSION_FARM,
      qrCode: "data:image/png;base64,UVJC",
      mimeType: "image/png",
    });

    const started = await driver.startSession(SESSION_FARM);
    expect(started).toEqual({ sessionId: SESSION_FARM, status: "STARTING" });

    await expect(
      driver.sendMessage({
        sessionId: SESSION_FARM,
        chatId,
        text: "FORCE_FAIL",
      }),
    ).rejects.toBeInstanceOf(WahaApiError);
    await expect(
      driver.sendMessage({
        sessionId: SESSION_FARM,
        chatId,
        text: "FORCE_FAIL",
      }),
    ).rejects.toMatchObject({ status: 500 });
  });
});

describe("Selective group trigger filter", () => {
  const baseGroup = {
    isGroup: true,
    mentionsBot: false,
    isReplyToBot: false,
    text: "bom dia galera, tudo certo?",
  };

  it("ignores idle group chatter unless mentioned, replied, or explicit POP", () => {
    expect(shouldProcessGroupMessage(baseGroup)).toBe(false);
    expect(shouldProcessGroupMessage({ ...baseGroup, mentionsBot: true })).toBe(
      true,
    );
    expect(shouldProcessGroupMessage({ ...baseGroup, isReplyToBot: true })).toBe(
      true,
    );
    expect(
      shouldProcessGroupMessage(baseGroup, { explicitPopEvent: true }),
    ).toBe(true);
    expect(
      shouldProcessGroupMessage({ ...baseGroup, text: "/pop fechamento" }),
    ).toBe(true);
    expect(
      shouldProcessGroupMessage({ ...baseGroup, text: "!POP relatorio" }),
    ).toBe(true);
    expect(EXPLICIT_POP_COMMAND_PATTERN.test("/pop")).toBe(true);
    expect(shouldProcessGroupMessage({ ...baseGroup, isGroup: false })).toBe(
      true,
    );
  });

  it("adapter filters group messages before queueing while processing triggers", async () => {
    const driver = new InMemoryChannelDriver({
      sessions: SESSION_DEFS,
      now: () => FIXED_NOW,
    });
    const queue = new InMemoryMessageQueue({ now: () => FIXED_NOW });
    const received: InboundChannelMessage[] = [];
    const adapter = new WhatsAppChannelAdapter({
      driver,
      queue,
      sessions: SESSION_DEFS,
      now: () => FIXED_NOW,
      isExplicitPopEvent: (message) => message.text.includes("RODADA POP"),
      onInboundMessage: (message) => {
        received.push(message);
      },
    });
    await adapter.start();
    const groupChatId = "120363042222222222@g.us";

    const chatter = driver.simulateInboundMessage({
      sessionId: SESSION_FARM,
      senderPhone: "5511977776666",
      chatId: groupChatId,
      isGroup: true,
      text: "bom dia galera",
    });
    const chatterResult = await adapter.processWebhookPayload(chatter);
    expect(chatterResult).toMatchObject({
      outcome: "ignored",
      reason: "group_chatter_ignored",
    });
    expect(received).toHaveLength(0);

    const mention = driver.simulateInboundMessage({
      sessionId: SESSION_FARM,
      senderPhone: "5511977776666",
      chatId: groupChatId,
      isGroup: true,
      text: "@maxima qual o estoque?",
      mentionsBot: true,
    });
    const mentionResult = await adapter.processWebhookPayload(mention);
    expect(mentionResult.outcome).toBe("queued");
    expect(received).toHaveLength(1);
    expect(received[0]?.mentionsBot).toBe(true);

    const reply = driver.simulateInboundMessage({
      sessionId: SESSION_FARM,
      senderPhone: "5511977776666",
      chatId: groupChatId,
      isGroup: true,
      text: "Pode confirmar?",
      isReplyToBot: true,
    });
    const replyResult = await adapter.processWebhookPayload(reply);
    expect(replyResult.outcome).toBe("queued");
    expect(received).toHaveLength(2);
    expect(received[1]?.isReplyToBot).toBe(true);

    const popCommand = driver.simulateInboundMessage({
      sessionId: SESSION_FARM,
      senderPhone: "5511977776666",
      chatId: groupChatId,
      isGroup: true,
      text: "!pop fechamento do dia",
    });
    const popResult = await adapter.processWebhookPayload(popCommand);
    expect(popResult.outcome).toBe("queued");
    expect(received).toHaveLength(3);

    const popHook = driver.simulateInboundMessage({
      sessionId: SESSION_FARM,
      senderPhone: "5511977776666",
      chatId: groupChatId,
      isGroup: true,
      text: "RODADA POP agora",
    });
    const popHookResult = await adapter.processWebhookPayload(popHook);
    expect(popHookResult.outcome).toBe("queued");
    expect(received).toHaveLength(4);

    await adapter.stop();
  });
});

describe("Anti-ban pacing and session risk-profile isolation", () => {
  it("exposes stricter defaults for commercial than farm and internal", () => {
    expect(DEFAULT_PACING_PROFILES.commercial.minDelayMs).toBeGreaterThan(
      DEFAULT_PACING_PROFILES.farm.minDelayMs,
    );
    expect(DEFAULT_PACING_PROFILES.farm.minDelayMs).toBeGreaterThan(
      DEFAULT_PACING_PROFILES.internal.minDelayMs,
    );
    expect(DEFAULT_PACING_PROFILES.commercial.maxMessagesPerMinute).toBeLessThan(
      DEFAULT_PACING_PROFILES.farm.maxMessagesPerMinute,
    );
    expect(DEFAULT_PACING_PROFILES.farm.maxMessagesPerMinute).toBeLessThan(
      DEFAULT_PACING_PROFILES.internal.maxMessagesPerMinute,
    );

    const policy = new PacingPolicy();
    for (const profile of ["internal", "farm", "commercial"] as const) {
      const config = policy.getConfig(profile);
      const minDelay = policy.computeInterMessageDelay(profile, () => 0);
      const maxDelay = policy.computeInterMessageDelay(profile, () => 0.999999);
      expect(minDelay).toBe(config.minDelayMs);
      expect(maxDelay).toBeGreaterThanOrEqual(config.minDelayMs);
      expect(maxDelay).toBeLessThanOrEqual(config.minDelayMs + config.jitterMs);

      expect(policy.computeTypingDelay(profile, 1, () => 0)).toBe(
        config.minTypingDelayMs,
      );
      expect(policy.computeTypingDelay(profile, 100_000, () => 0)).toBe(
        config.maxTypingDelayMs,
      );
    }
  });

  it("enforces the per-minute rate cap per session profile", () => {
    const policy = new PacingPolicy({
      internal: {
        maxMessagesPerMinute: 2,
        minDelayMs: 1_000,
        jitterMs: 0,
        minTypingDelayMs: 0,
        maxTypingDelayMs: 0,
        typingCharsPerSecond: 1_000,
      },
    });
    const now = 1_700_000_000_000;
    const scheduled: number[] = [];
    const plans = [0, 1, 2].map(() => {
      const plan = policy.planNextSend({
        riskProfile: "internal",
        textLength: 1,
        scheduledTimestamps: scheduled,
        now,
        random: () => 0,
      });
      scheduled.push(plan.scheduledAt);
      return plan;
    });

    expect(plans[0]?.scheduledAt).toBe(now);
    expect(plans[1]?.scheduledAt).toBeGreaterThanOrEqual(now + 1_000);
    expect(plans[2]?.rateLimited).toBe(true);
    expect(plans[2]?.scheduledAt).toBeGreaterThanOrEqual(now + 60_000);
    expect(
      policy.getRateLimitDelay("internal", [now, now + 1_000], now + 2_000),
    ).toBeGreaterThan(0);
  });

  it("paces each isolated session and routes messages to the right profile session", async () => {
    const now = 1_700_000_000_000;
    const driver = new InMemoryChannelDriver({
      sessions: SESSION_DEFS,
      now: () => now,
    });
    const queue = new InMemoryMessageQueue({
      autoProcess: false,
      now: () => now,
    });
    const adapter = new WhatsAppChannelAdapter({
      driver,
      queue,
      sessions: SESSION_DEFS,
      now: () => now,
      random: () => 0,
    });
    await adapter.start();

    const send = (
      sessionId: string,
      chatId: string,
      text: string,
    ): Promise<import("../adapter.js").OutboundEnqueueResult> =>
      adapter.sendMessage({ sessionId, chatId, text });

    const internal1 = await send(
      SESSION_INTERNAL,
      "5511911111111@c.us",
      "mensagem interna 1",
    );
    const internal2 = await send(
      SESSION_INTERNAL,
      "5511911111111@c.us",
      "mensagem interna 2",
    );
    const farm1 = await send(
      SESSION_FARM,
      "5511922222222@c.us",
      "mensagem fazenda 1",
    );
    const farm2 = await send(
      SESSION_FARM,
      "5511922222222@c.us",
      "mensagem fazenda 2",
    );
    const commercial1 = await send(
      SESSION_COMMERCIAL,
      "5511933333333@c.us",
      "mensagem comercial 1",
    );
    const commercial2 = await send(
      SESSION_COMMERCIAL,
      "5511933333333@c.us",
      "mensagem comercial 2",
    );

    const policy = adapter.pacingPolicy;
    const internalGap = internal2.scheduledAt - internal1.scheduledAt;
    const farmGap = farm2.scheduledAt - farm1.scheduledAt;
    const commercialGap = commercial2.scheduledAt - commercial1.scheduledAt;

    expect(internalGap).toBeGreaterThanOrEqual(
      policy.getConfig("internal").minDelayMs,
    );
    expect(farmGap).toBeGreaterThanOrEqual(
      policy.getConfig("farm").minDelayMs,
    );
    expect(commercialGap).toBeGreaterThanOrEqual(
      policy.getConfig("commercial").minDelayMs,
    );
    expect(commercialGap).toBeGreaterThan(farmGap);
    expect(farmGap).toBeGreaterThan(internalGap);

    // Independent session timelines: no cross-session pacing leakage.
    expect(adapter.getScheduledTimestamps(SESSION_INTERNAL)).toEqual([
      internal1.scheduledAt,
      internal2.scheduledAt,
    ]);
    expect(adapter.getScheduledTimestamps(SESSION_FARM)).toEqual([
      farm1.scheduledAt,
      farm2.scheduledAt,
    ]);
    expect(adapter.getScheduledTimestamps(SESSION_COMMERCIAL)).toEqual([
      commercial1.scheduledAt,
      commercial2.scheduledAt,
    ]);
    expect(internal1.scheduledAt).toBeLessThan(farm1.scheduledAt);
    expect(farm1.scheduledAt).toBeLessThan(commercial1.scheduledAt);

    const outboundJobs = queue.getOutboundJobs();
    expect(outboundJobs).toHaveLength(6);
    expect(outboundJobs.map((job) => job.options.singletonKey)).toEqual([
      `session:${SESSION_INTERNAL}`,
      `session:${SESSION_INTERNAL}`,
      `session:${SESSION_FARM}`,
      `session:${SESSION_FARM}`,
      `session:${SESSION_COMMERCIAL}`,
      `session:${SESSION_COMMERCIAL}`,
    ]);
    expect(outboundJobs[1]?.options.delayMs).toBe(internal2.delayMs);
    expect(outboundJobs[3]?.options.delayMs).toBe(farm2.delayMs);
    expect(outboundJobs[5]?.options.delayMs).toBe(commercial2.delayMs);

    await queue.flush();
    expect(driver.getSentMessages(SESSION_INTERNAL)).toHaveLength(2);
    expect(driver.getSentMessages(SESSION_FARM)).toHaveLength(2);
    expect(driver.getSentMessages(SESSION_COMMERCIAL)).toHaveLength(2);
    for (const record of driver.getSentRecords()) {
      expect(
        SESSION_DEFS.find(
          (definition) => definition.sessionId === record.message.sessionId,
        )?.riskProfile,
      ).toBeDefined();
      expect(adapter.getRiskProfile(record.message.sessionId)).toBeDefined();
    }
    expect(driver.getSentTimestamps(SESSION_INTERNAL)).toHaveLength(2);
    expect(driver.getSentTimestamps(SESSION_FARM)).toHaveLength(2);
    expect(driver.getSentTimestamps(SESSION_COMMERCIAL)).toHaveLength(2);

    await adapter.stop();
  });

  it("rejects outbound messages for unknown sessions", async () => {
    const driver = new InMemoryChannelDriver({ sessions: SESSION_DEFS });
    const queue = new InMemoryMessageQueue();
    const adapter = new WhatsAppChannelAdapter({
      driver,
      queue,
      sessions: SESSION_DEFS,
    });
    await expect(
      adapter.sendMessage({
        sessionId: "sessao-inexistente",
        chatId: "5511999999999@c.us",
        text: "oi",
      }),
    ).rejects.toThrow("Unknown WhatsApp session");
  });
});

describe("Session disconnect and QR alerts", () => {
  it("emits alerts with risk profile and fetched QR for FAILED/SCAN_QR_CODE", async () => {
    const fetchMock: FetchLike = async (url) => {
      if (url === `${WAHA_BASE_URL}/api/sessions/${SESSION_COMMERCIAL}/auth/qr`) {
        return jsonResponse({ mimetype: "image/png", data: "UVJC" });
      }
      return new Response("not found", { status: 404 });
    };
    const driver = createWahaDriver({ fetch: fetchMock });
    const queue = new InMemoryMessageQueue({ now: () => FIXED_NOW });
    const alerts: SessionDisconnectAlert[] = [];
    const adapter = new WhatsAppChannelAdapter({
      driver,
      queue,
      sessions: SESSION_DEFS,
      now: () => FIXED_NOW,
      onDisconnectAlert: (alert) => {
        alerts.push(alert);
      },
    });
    await adapter.start();

    const failedResult = await adapter.processWebhookPayload({
      event: "session.status",
      session: SESSION_FARM,
      payload: { name: SESSION_FARM, status: "FAILED" },
    });
    expect(failedResult.outcome).toBe("status");
    expect(failedResult.alert).toMatchObject({
      type: "session.disconnect",
      sessionId: SESSION_FARM,
      riskProfile: "farm",
      status: "FAILED",
      reason: "SESSION_FAILED",
    });

    const qrResult = await adapter.processWebhookPayload({
      event: "session.status",
      session: SESSION_COMMERCIAL,
      payload: { name: SESSION_COMMERCIAL, status: "SCAN_QR_CODE" },
    });
    expect(qrResult.alert).toMatchObject({
      type: "session.disconnect",
      sessionId: SESSION_COMMERCIAL,
      riskProfile: "commercial",
      status: "SCAN_QR_CODE",
      reason: "QR_REQUIRED",
      qrCode: "data:image/png;base64,UVJC",
    });

    const workingResult = await adapter.processWebhookPayload({
      event: "session.status",
      session: SESSION_FARM,
      payload: { name: SESSION_FARM, status: "WORKING" },
    });
    expect(workingResult.outcome).toBe("status");
    expect(workingResult.alert).toBeUndefined();
    expect(alerts).toHaveLength(2);
    expect(adapter.getDisconnectAlerts()).toEqual(alerts);

    await adapter.stop();
  });

  it("supports simulated session disconnects and QR retrieval on InMemoryChannelDriver", async () => {
    const driver = new InMemoryChannelDriver({
      sessions: SESSION_DEFS,
      now: () => FIXED_NOW,
    });
    const queue = new InMemoryMessageQueue({ now: () => FIXED_NOW });
    const adapter = new WhatsAppChannelAdapter({
      driver,
      queue,
      sessions: SESSION_DEFS,
      now: () => FIXED_NOW,
    });
    await adapter.start();
    driver.setSessionQr(SESSION_FARM, "data:image/png;base64,FAKEQR");
    const payload = driver.simulateSessionStatus(SESSION_FARM, "SCAN_QR_CODE");
    const result = await adapter.processWebhookPayload(payload);
    expect(result.alert).toMatchObject({
      sessionId: SESSION_FARM,
      riskProfile: "farm",
      status: "SCAN_QR_CODE",
      reason: "QR_REQUIRED",
      qrCode: "data:image/png;base64,FAKEQR",
    });

    const started = await driver.startSession(SESSION_FARM);
    expect(started.status).toBe("WORKING");
    expect((await adapter.pollSessionStatus(SESSION_FARM)).alert).toBeUndefined();
    await adapter.stop();
  });
});

describe("End-to-end roundtrip via WhatsAppChannelAdapter + InMemory driver/queue", () => {
  it("dispatches inbound DM, replies via paced outbound, and captures sent messages", async () => {
    let currentNow = FIXED_NOW;
    const driver = new InMemoryChannelDriver({
      sessions: SESSION_DEFS,
      now: () => currentNow,
    });
    const queue = new InMemoryMessageQueue({
      now: () => currentNow,
    });
    const received: InboundChannelMessage[] = [];
    const adapter = new WhatsAppChannelAdapter({
      driver,
      queue,
      sessions: SESSION_DEFS,
      now: () => currentNow,
      random: () => 0,
      onInboundMessage: async (message) => {
        received.push(message);
        await adapter.sendMessage({
          sessionId: message.sessionId,
          chatId: message.chatId,
          text: `Recebido: ${message.text}`,
          correlationId: message.messageId,
        });
      },
    });
    await adapter.start();

    const inbound = driver.simulateInboundMessage({
      sessionId: SESSION_FARM,
      senderPhone: "5511977776666",
      senderName: "Maria Fazenda",
      text: "status do confinamento",
      messageId: "msg_e2e_1",
      timestamp: new Date(FIXED_NOW).toISOString(),
    });
    expect(inbound.riskProfile).toBe("farm");

    const result = await adapter.processWebhookPayload(inbound);
    expect(result.outcome).toBe("queued");
    expect(result.message?.sessionId).toBe(SESSION_FARM);

    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({
      messageId: "msg_e2e_1",
      sessionId: SESSION_FARM,
      riskProfile: "farm",
      isGroup: false,
      senderPhone: "5511977776666",
      text: "status do confinamento",
    });

    const sent = driver.getSentMessages(SESSION_FARM);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      sessionId: SESSION_FARM,
      chatId: "5511977776666@c.us",
      text: "Recebido: status do confinamento",
      correlationId: "msg_e2e_1",
    });
    expect(adapter.getProcessedInbound()).toHaveLength(1);
    expect(driver.getSentTimestamps(SESSION_FARM)).toEqual([FIXED_NOW]);
    expect(queue.getProcessedJobs()).toHaveLength(2);
    expect(queue.getOutboundJobs()[0]?.options.singletonKey).toBe(
      `session:${SESSION_FARM}`,
    );

    // A message for another profile session routes only to that isolated session.
    currentNow += 5_000;
    const internalMessage = driver.simulateInboundMessage({
      sessionId: SESSION_INTERNAL,
      senderPhone: "5511911111111",
      text: "demanda interna",
      messageId: "msg_e2e_2",
      timestamp: new Date(currentNow).toISOString(),
    });
    await adapter.processWebhookPayload(internalMessage);
    expect(driver.getSentMessages(SESSION_INTERNAL)).toHaveLength(1);
    expect(driver.getSentMessages(SESSION_FARM)).toHaveLength(1);
    expect(received[1]?.riskProfile).toBe("internal");

    await adapter.stop();
  });

  it("authoritative session config overrides a mismatched incoming riskProfile", async () => {
    const driver = new InMemoryChannelDriver({
      sessions: SESSION_DEFS,
      now: () => FIXED_NOW,
    });
    const queue = new InMemoryMessageQueue({ now: () => FIXED_NOW });
    const adapter = new WhatsAppChannelAdapter({
      driver,
      queue,
      sessions: SESSION_DEFS,
      now: () => FIXED_NOW,
    });
    await adapter.start();
    const forged: InboundChannelMessage = {
      ...driver.simulateInboundMessage({
        sessionId: SESSION_COMMERCIAL,
        senderPhone: "5511933333333",
        text: "oi",
      }),
      riskProfile: "internal",
    };
    const result = await adapter.processWebhookPayload(forged);
    expect(result.outcome).toBe("queued");
    expect(result.message?.riskProfile).toBe("commercial");
    await adapter.stop();
  });
});

describe("PgBossMessageQueue wrapper contract", () => {
  it("configures queues, per-session singleton keys, retry/backoff, and consumers", async () => {
    const createQueue = vi.fn(async () => undefined);
    const send = vi.fn(async () => "job-id-1");
    const work = vi.fn(async (..._args: unknown[]) => "worker-id");
    const offWork = vi.fn(async () => undefined);
    const stop = vi.fn(async () => undefined);
    const fakeBoss = {
      createQueue,
      send,
      work,
      offWork,
      stop,
    } as unknown as PgBoss;

    const queue = new PgBossMessageQueue({
      boss: fakeBoss,
      now: () => 1_000_000,
      pollingIntervalSeconds: 1,
      retryLimit: 4,
      retryDelay: 15,
      retryBackoff: true,
    });

    const outbound: OutboundChannelMessage = {
      sessionId: SESSION_FARM,
      chatId: "5511977776666@c.us",
      text: "mensagem enfileirada",
    };
    const jobId = await queue.enqueueOutbound(outbound, {
      delayMs: 5_000,
      singletonKey: `session:${SESSION_FARM}`,
    });
    expect(jobId).toBe("job-id-1");

    expect(createQueue).toHaveBeenNthCalledWith(
      1,
      "whatsapp.inbound",
      expect.objectContaining({
        policy: "standard",
        retryLimit: 4,
        retryDelay: 15,
        retryBackoff: true,
      }),
    );
    expect(createQueue).toHaveBeenNthCalledWith(
      2,
      "whatsapp.outbound",
      expect.objectContaining({
        policy: "key_strict_fifo",
        retryLimit: 4,
        retryDelay: 15,
        retryBackoff: true,
      }),
    );
    expect(send).toHaveBeenCalledWith(
      "whatsapp.outbound",
      { ...outbound },
      expect.objectContaining({
        singletonKey: `session:${SESSION_FARM}`,
        retryLimit: 4,
        retryDelay: 15,
        retryBackoff: true,
        startAfter: new Date(1_005_000),
      }),
    );

    const inbound: InboundChannelMessage = {
      messageId: "waha_msg_1",
      sessionId: SESSION_FARM,
      riskProfile: "farm",
      chatId: "5511977776666@c.us",
      isGroup: false,
      senderPhone: "5511977776666",
      text: "mensagem recebida",
      mentionsBot: false,
      isReplyToBot: false,
      timestamp: new Date(FIXED_NOW).toISOString(),
    };
    await queue.enqueueInbound(inbound);
    expect(send).toHaveBeenLastCalledWith(
      "whatsapp.inbound",
      { ...inbound },
      expect.objectContaining({
        singletonKey: `inbound:${SESSION_FARM}:waha_msg_1`,
        retryBackoff: true,
      }),
    );

    const onInbound = vi.fn();
    const onOutbound = vi.fn();
    await queue.startConsumers({ onInbound, onOutbound });
    expect(work).toHaveBeenCalledTimes(2);

    const outboundHandler = work.mock.calls[1]?.[2] as
      | ((jobs: Array<{ data: OutboundChannelMessage }>) => Promise<void>)
      | undefined;
    expect(outboundHandler).toBeTypeOf("function");
    await outboundHandler?.([{ data: outbound }]);
    expect(onOutbound).toHaveBeenCalledWith(outbound);

    await queue.stop();
    expect(offWork).toHaveBeenCalledWith("whatsapp.inbound");
    expect(offWork).toHaveBeenCalledWith("whatsapp.outbound");
    expect(stop).not.toHaveBeenCalled();
  });
});
