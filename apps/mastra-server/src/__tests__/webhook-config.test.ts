import { describe, expect, it } from "vitest";
import { ConfigError, loadConfig } from "../config.js";

const PROD_BASE = {
  NODE_ENV: "production",
  DATABASE_URL: "postgresql://usuario:senha@localhost:5432/maxima",
  CREDENTIALS_ENCRYPTION_KEY: "a".repeat(64),
  MASTRA_ADMIN_API_TOKEN: "token-de-producao-com-mais-de-24-caracteres",
};

describe("Configuração do segredo do webhook WhatsApp", () => {
  it("em produção, sem WHATSAPP_WEBHOOK_SECRET nem WAHA_WEBHOOK_SECRET, o servidor não sobe", () => {
    expect(() => loadConfig({ ...PROD_BASE })).toThrowError(ConfigError);
    expect(() => loadConfig({ ...PROD_BASE })).toThrowError(/WHATSAPP_WEBHOOK_SECRET/);
  });

  it("em produção, com segredo, aceita os dois nomes e ignora a flag de dev mesmo se ligada", () => {
    const comWhatsapp = loadConfig({
      ...PROD_BASE,
      WHATSAPP_WEBHOOK_SECRET: "segredo-producao",
      WHATSAPP_WEBHOOK_ALLOW_UNSIGNED: "true",
    });
    expect(comWhatsapp.whatsapp.webhookSecret).toBe("segredo-producao");
    expect(comWhatsapp.whatsapp.allowUnsignedWebhooks).toBe(false);

    const comWaha = loadConfig({ ...PROD_BASE, WAHA_WEBHOOK_SECRET: "segredo-waha" });
    expect(comWaha.whatsapp.webhookSecret).toBe("segredo-waha");
  });

  it("em desenvolvimento, a flag começa desligada e só libera webhook sem assinatura quando ligada", () => {
    expect(loadConfig({ NODE_ENV: "development" }).whatsapp.allowUnsignedWebhooks).toBe(false);
    expect(
      loadConfig({ NODE_ENV: "development", WHATSAPP_WEBHOOK_ALLOW_UNSIGNED: "true" }).whatsapp.allowUnsignedWebhooks,
    ).toBe(true);
  });
});
