import { describe, expect, it } from "vitest";
import {
  EvolutionApiDriver,
  InMemoryChannelDriver,
  InMemoryMessageQueue,
  WahaGowsDriver,
  WhatsAppChannelAdapter,
} from "../index.js";

const SESSIONS = { maxima: "internal" as const };

function evolution(options: { webhookSecret?: string; allowUnsignedWebhooks?: boolean } = {}): EvolutionApiDriver {
  return new EvolutionApiDriver({
    baseUrl: "https://evolution.test.local",
    apiKey: "chave-teste",
    sessions: SESSIONS,
    ...options,
  });
}

function inMemory(options: { webhookSecret?: string; allowUnsignedWebhooks?: boolean } = {}): InMemoryChannelDriver {
  return new InMemoryChannelDriver({ sessions: SESSIONS, ...options });
}

function waha(options: { webhookSecret?: string; allowUnsignedWebhooks?: boolean } = {}): WahaGowsDriver {
  return new WahaGowsDriver({
    baseUrl: "http://waha.test.local",
    sessions: SESSIONS,
    fetch: async () => new Response("{}", { status: 200 }),
    ...options,
  });
}

describe("Webhook WhatsApp sem segredo", () => {
  it("recusa webhook sem assinatura por padrão nos três drivers", () => {
    expect(evolution().verifyWebhookSignature({ rawBody: "{}" })).toBe(false);
    expect(inMemory().verifyWebhookSignature({ rawBody: "{}" })).toBe(false);
    expect(waha().verifyWebhookSignature({ rawBody: "{}" })).toBe(false);
  });

  it("aceita sem assinatura só com allowUnsignedWebhooks ligado e sem segredo configurado", () => {
    expect(evolution({ allowUnsignedWebhooks: true }).verifyWebhookSignature({ rawBody: "{}" })).toBe(true);
    expect(inMemory({ allowUnsignedWebhooks: true }).verifyWebhookSignature({ rawBody: "{}" })).toBe(true);
    expect(waha({ allowUnsignedWebhooks: true }).verifyWebhookSignature({ rawBody: "{}" })).toBe(true);
  });

  it("com segredo configurado, a flag de dev não aceita assinatura ausente nem inválida", () => {
    const driver = evolution({ webhookSecret: "segredo", allowUnsignedWebhooks: true });
    expect(driver.verifyWebhookSignature({ rawBody: "{}" })).toBe(false);
    expect(driver.verifyWebhookSignature({ rawBody: "{}", headers: { "x-webhook-secret": "errado" } })).toBe(false);
    expect(driver.verifyWebhookSignature({ rawBody: "{}", headers: { "x-webhook-secret": "segredo" } })).toBe(true);

    expect(inMemory({ webhookSecret: "segredo", allowUnsignedWebhooks: true }).verifyWebhookSignature({ rawBody: "{}" })).toBe(
      false,
    );
    expect(waha({ webhookSecret: "segredo", allowUnsignedWebhooks: true }).verifyWebhookSignature({ rawBody: "{}" })).toBe(
      false,
    );
  });

  it("adapter recusa webhook sem assinatura quando não há segredo nem flag", async () => {
    const queue = new InMemoryMessageQueue();
    const adapter = new WhatsAppChannelAdapter({
      driver: inMemory(),
      queue,
      sessions: SESSIONS,
    });
    await adapter.start();
    const result = await adapter.processWebhookRaw(JSON.stringify({ event: "message", session: "maxima", payload: {} }));
    expect(result).toMatchObject({ outcome: "invalid_signature", reason: "webhook_signature_verification_failed" });
    await adapter.stop();
  });
});
