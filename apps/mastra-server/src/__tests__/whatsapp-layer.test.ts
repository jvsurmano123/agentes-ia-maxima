import { describe, expect, it, vi } from "vitest";
import { InMemoryGovernanceStore } from "@maxima/governance-db";
import {
  EvolutionApiDriver,
  InMemoryMessageQueue,
  type AudioTranscriber,
  type FetchLike,
} from "@maxima/channel-whatsapp";
import { createApp } from "../app.js";
import { createTestConfig } from "../config.js";
import type { ModelResolver } from "../models/model-resolver.js";
import { createScriptedModel } from "../models/scripted-model.js";
import { createMaximaRuntime } from "../runtime.js";
import { operacaoFalsa } from "./operacao-falsa.js";

function jsonResp(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("Camada WhatsApp — Evolution API + áudio Whisper + rotas admin", () => {
  const BASE = "https://evolution.test.local";
  const API_KEY = "evo-api-key-test";
  const WEBHOOK_SECRET = "evo-webhook-secret-test";

  async function setupEvolutionApp() {
    const sentTexts: Array<{ sessionId: string; number: string; text: string }> = [];
    const fetchMock: FetchLike = async (url, init) => {
      if (url === `${BASE}/instance/create`) {
        return jsonResp({
          instance: { status: "connecting" },
          qrcode: { base64: "data:image/png;base64,iVBORw0KGgo=" },
        });
      }
      if (url.startsWith(`${BASE}/instance/connect/fazenda-01?number=`)) {
        return jsonResp({ pairingCode: "9876-5432" });
      }
      if (url === `${BASE}/instance/connect/fazenda-01`) {
        return jsonResp({ base64: "data:image/png;base64,iVBORw0KGgo=" });
      }
      if (url === `${BASE}/instance/connectionState/fazenda-01`) {
        return jsonResp({ instance: { state: "open" } });
      }
      if (url.startsWith(`${BASE}/instance/fetchInstances`)) {
        return jsonResp([
          {
            name: "fazenda-01",
            ownerJid: "556294725360@s.whatsapp.net",
            profileName: "Fazenda Teste",
          },
        ]);
      }
      if (url.startsWith(`${BASE}/group/fetchAllGroups/fazenda-01`)) {
        return jsonResp([
          { id: "1203630999@g.us", subject: "Curral Operação", size: 8 },
          { id: "1203630888@g.us", subject: "Financeiro Fazenda", size: 4 },
        ]);
      }
      if (url === `${BASE}/chat/getBase64FromMediaMessage/fazenda-01`) {
        return jsonResp({
          base64: Buffer.from("fake-audio-ogg").toString("base64"),
          mimetype: "audio/ogg",
        });
      }
      if (url.startsWith(`${BASE}/message/sendText/`)) {
        const sessionId = url.split("/").pop() ?? "";
        const body = JSON.parse(String(init?.body ?? "{}")) as { number: string; text: string };
        sentTexts.push({ sessionId, number: body.number, text: body.text });
        return jsonResp({ key: { id: `evo_sent_${sentTexts.length}` } });
      }
      if (url.startsWith(`${BASE}/chat/sendPresence/`) || url.startsWith(`${BASE}/chat/markMessageAsRead/`)) {
        return jsonResp({ ok: true });
      }
      if (url.startsWith(`${BASE}/instance/logout/`) || url.startsWith(`${BASE}/instance/delete/`)) {
        return jsonResp({ status: "SUCCESS" });
      }
      return jsonResp({}, 404);
    };

    const config = createTestConfig({
      whatsapp: {
        driver: "evolution",
        evolutionBaseUrl: BASE,
        evolutionApiKey: API_KEY,
        webhookSecret: WEBHOOK_SECRET,
        webhookPublicUrl: "https://api.test.local/webhooks/whatsapp",
        queueMode: "direct",
        isVercel: false,
      },
    });
    const store = new InMemoryGovernanceStore({ vaultKey: config.encryptionKey });
    const org = await store.createOrganizacao({ slug: "fazenda-teste", nome: "Fazenda Teste", tipo: "cliente" });
    const papel = await store.createPapel(org.id, { nome: "Gestor", nivelPermissao: 4 });
    // Cadastra com 13 dígitos (com 9º dígito) — WhatsApp enviará 12 dígitos (sem 9º dígito)!
    const user = await store.createUsuario(org.id, { nome: "João Produtor", telefoneWhatsapp: "5562994725360" });
    await store.atribuirPapel(org.id, user.id, papel.id);

    const driver = new EvolutionApiDriver({
      baseUrl: BASE,
      apiKey: API_KEY,
      webhookSecret: WEBHOOK_SECRET,
      webhookUrl: "https://api.test.local/webhooks/whatsapp",
      sessions: {},
      fetch: fetchMock,
    });
    const queue = new InMemoryMessageQueue({ autoProcess: true });
    const transcriber: AudioTranscriber = {
      transcribe: vi.fn(async () => "Qual a meta de ganho de peso do lote?"),
    };
    const scripted = createScriptedModel({
      modelId: "scripted/test-executor",
      respond: () => ({
        text: "### Resumo\n**Meta atual:** 1,45 kg/dia no confinamento.",
      }),
    });
    const modelResolver: ModelResolver = {
      resolve: () => scripted.model,
      describe: (req) =>
        req.role === "auditor"
          ? { modelId: "google/gemini-2.5-pro", family: "google" }
          : { modelId: "anthropic/claude-sonnet-4-6", family: "anthropic" },
    };

    const runtime = await createMaximaRuntime({
      config,
      store,
      modelResolver,
      channel: { driver, queue },
      transcriber,
      enableMemory: false,
      enableObservability: false,
    });
    await runtime.channel.start();
    const app = createApp(runtime, { operacao: operacaoFalsa(store, driver, { semOperador: true }) });
    const auth = { Authorization: `Bearer ${config.adminToken}`, "Content-Type": "application/json" };

    return { app, runtime, store, org, sentTexts, transcriber, auth };
  }

  it("cria sessão, obtém pairing code, lista grupos, testa envio e processa áudio + 9º dígito BR + dedup", async () => {
    const { app, org, sentTexts, transcriber, auth } = await setupEvolutionApp();

    // 1. Cria sessão
    const createRes = await app.request(`/api/admin/organizacoes/${org.id}/sessoes-waha`, {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ sessionName: "fazenda-01", riskProfile: "farm" }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as Record<string, unknown>;
    expect(created.sessionName).toBe("fazenda-01");
    expect(created.status).toBe("SCAN_QR_CODE");

    // 2. Pairing code (8 dígitos)
    const pairRes = await app.request(`/api/admin/organizacoes/${org.id}/sessoes-waha/fazenda-01/pairing-code`, {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ phoneNumber: "+55 (62) 99472-5360" }),
    });
    expect(pairRes.status).toBe(200);
    expect(await pairRes.json()).toMatchObject({ pairingCode: "9876-5432" });

    // 3. Auto-descoberta de grupos
    const groupsRes = await app.request(`/api/admin/organizacoes/${org.id}/sessoes-waha/fazenda-01/grupos-disponiveis`, {
      method: "GET",
      headers: auth,
    });
    expect(groupsRes.status).toBe(200);
    const groupsJson = (await groupsRes.json()) as { grupos: Array<{ wahaGroupId: string; nome: string; jaVinculado: boolean }> };
    expect(groupsJson.grupos).toHaveLength(2);
    expect(groupsJson.grupos[0]?.wahaGroupId).toBe("1203630999@g.us");

    // 4. Testar envio
    const testSendRes = await app.request(`/api/admin/organizacoes/${org.id}/sessoes-waha/fazenda-01/testar-envio`, {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ destino: "5562994725360", texto: "Ping teste" }),
    });
    expect(testSendRes.status).toBe(200);
    expect(sentTexts.some((m) => m.text === "Ping teste")).toBe(true);

    // 5. Webhook sem segredo => 401
    const unauthWebhook = await app.request("/webhooks/whatsapp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ event: "messages.upsert", instance: "fazenda-01", data: {} }),
    });
    expect(unauthWebhook.status).toBe(401);

    const badSecretWebhook = await app.request("/webhooks/whatsapp", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-webhook-secret": "segredo-errado" },
      body: JSON.stringify({ event: "messages.upsert", instance: "fazenda-01", data: {} }),
    });
    expect(badSecretWebhook.status).toBe(401);

    // 6. Webhook de áudio com telefone SEM 9º dígito (556294725360) + @lid => reconhece usuário cadastrado com 13 dígitos!
    const audioPayload = JSON.stringify({
      event: "messages.upsert",
      instance: "fazenda-01",
      data: {
        key: {
          remoteJid: "777888999@lid",
          remoteJidAlt: "556294725360@s.whatsapp.net",
          fromMe: false,
          id: "AUDIO_MSG_01",
        },
        pushName: "João",
        message: { audioMessage: { mimetype: "audio/ogg; codecs=opus" } },
        messageTimestamp: 1710000100,
      },
    });
    const okWebhook = await app.request("/webhooks/whatsapp", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-webhook-secret": WEBHOOK_SECRET },
      body: audioPayload,
    });
    expect(okWebhook.status).toBe(200);
    // Aguarda processamento assíncrono em background (backgroundWork)
    await new Promise((r) => setTimeout(r, 80));
    expect(transcriber.transcribe).toHaveBeenCalledOnce();
    const reply = sentTexts.find((m) => m.text.includes("Meta atual"));
    expect(reply).toBeDefined();
    // Markdown convertido para sintaxe WhatsApp (`*Resumo*`, `*Meta atual:*`)
    expect(reply?.text).toContain("*Resumo*");
    expect(reply?.text).toContain("*Meta atual:*");

    // 7. Reenvio duplicado do mesmo messageId => ignorado pela deduplicação atômica!
    const dupWebhook = await app.request("/webhooks/whatsapp", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-webhook-secret": WEBHOOK_SECRET },
      body: audioPayload,
    });
    expect(dupWebhook.status).toBe(200);
    expect(await dupWebhook.json()).toMatchObject({ outcome: "ignored", reason: "duplicate_message" });
  });
});
