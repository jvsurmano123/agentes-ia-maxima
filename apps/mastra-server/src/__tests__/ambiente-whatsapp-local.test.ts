/** O ambiente local de WhatsApp não sobe com chave padrão: quem usa define a sua. */
import { readdirSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../config.js";

const raiz = new URL("../../../../", import.meta.url);
const ler = (arquivo: string) => readFileSync(new URL(arquivo, raiz), "utf8");
const EH_SEGREDO = /(KEY|SECRET|TOKEN|PASSWORD|SENHA)$/;

/** `NOME: valor` dos blocos `environment` do compose. */
const variaveis = [...ler("docker-compose.yml").matchAll(/^\s+([A-Z][A-Z0-9_]+):\s*(.+)$/gm)].map(([, nome = "", valor = ""]) => ({ nome, valor }));

describe("ambiente local de WhatsApp", () => {
  it("a chave do WAHA é obrigatória, com mensagem clara", () => {
    const chave = variaveis.find((v) => v.nome === "WAHA_API_KEY");
    expect(chave?.valor).toMatch(/^\$\{WAHA_API_KEY:\?[^}]*WAHA_API_KEY[^}]*\}$/);
  });

  it("nenhum segredo do compose tem valor escrito nem padrão", () => {
    const segredos = variaveis.filter((v) => EH_SEGREDO.test(v.nome));
    expect(segredos.map((v) => v.nome)).toEqual(["WAHA_API_KEY", "WHATSAPP_HOOK_HMAC_KEY"]);
    for (const { nome, valor } of segredos) {
      // Só vale outra variável como alternativa, e a última termina em erro (`:?`).
      expect(valor, nome).toMatch(/^(\$\{[A-Z0-9_]+:-)*\$\{[A-Z0-9_]+:\?[^{}]+\}+$/);
    }
  });

  it("o .env.example não traz chave de WhatsApp pronta para uso", () => {
    const exemplo = parseEnv(ler(".env.example"));
    const doWhatsapp = Object.entries(exemplo).filter(([nome]) => /^(WAHA|WHATSAPP|EVOLUTION|WHISPER)_/.test(nome) && EH_SEGREDO.test(nome));
    expect(Object.fromEntries(doWhatsapp)).toEqual({
      EVOLUTION_API_KEY: "", WHATSAPP_WEBHOOK_SECRET: "", WHISPER_API_KEY: "", WAHA_API_KEY: "", WAHA_WEBHOOK_SECRET: "",
    });
    const config = loadConfig({ ...exemplo, NODE_ENV: "development" });
    expect(config.waha.apiKey).toBeUndefined();
    expect(config.whatsapp.webhookSecret).toBeUndefined();
    expect(config.whatsapp.evolutionApiKey).toBeUndefined();
  });

  it("os guias não ensinam uma chave fixa", () => {
    const guias = ["README.md", ...readdirSync(new URL("docs/", raiz)).filter((a) => a.endsWith(".md")).map((a) => `docs/${a}`)];
    for (const guia of guias) {
      expect(ler(guia), guia).not.toMatch(/\b(WAHA_API_KEY|EVOLUTION_API_KEY|WHATSAPP_WEBHOOK_SECRET|WAHA_WEBHOOK_SECRET)\s*[=:]\s*["']?[A-Za-z0-9]/);
    }
  });
});
