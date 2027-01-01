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

describe("Histórico e Observabilidade de Conversas WhatsApp", () => {
  const BASE = "https://evolution.test.local";
  const API_KEY = "evo-api-key-test";
  const WEBHOOK_SECRET = "evo-webhook-secret-test";

  async function setup() {
    const sentTexts: Array<{ sessionId: string; number: string; text: string }> = [];
    const fetchMock: FetchLike = async (url, init) => {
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
    const org = await store.createOrganizacao({ slug: "fazenda-hist", nome: "Fazenda Histórico", tipo: "cliente" });
    const usuario = await store.createUsuario(org.id, {
      nome: "Carlos Pecuarista",
      telefoneWhatsapp: "5511999991111",
    });
    const papel = await store.createPapel(org.id, { nome: "Diretor", nivelPermissao: 4 });
    await store.atribuirPapel(org.id, usuario.id, papel.id);
    await store.registrarSessaoWaha(org.id, { sessionName: "fazenda-01", riskProfile: "farm", driver: "evolution" });

    const transcriber: AudioTranscriber = {
      transcribe: vi.fn(async () => "Qual o plano de suplementação desta semana?"),
    };

    const driver = new EvolutionApiDriver({
      baseUrl: BASE,
      apiKey: API_KEY,
      webhookSecret: WEBHOOK_SECRET,
      webhookUrl: "https://api.test.local/webhooks/whatsapp",
      sessions: { "fazenda-01": "farm" },
      fetch: fetchMock,
    });

    let llmCalls = 0;
    const scripted = createScriptedModel({
      modelId: "scripted/test-executor",
      respond: () => {
        llmCalls += 1;
        return { text: `Resposta do agente #${llmCalls}: plano de suplementação ativo.` };
      },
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
      channel: { driver, queue: new InMemoryMessageQueue({ autoProcess: true }) },
      transcriber,
      enableMemory: false,
      enableObservability: false,
    });
    await runtime.channel.start();
    const app = createApp(runtime, { operacao: operacaoFalsa(store, driver, { semOperador: true }) });
    const authHeaders = {
      authorization: `Bearer ${config.adminToken}`,
      "content-type": "application/json",
    };

    return { app, runtime, store, org, usuario, sentTexts, getLlmCalls: () => llmCalls, authHeaders };
  }

  it("persiste inbound + transcrição Whisper + outbound_agente com Raio-X e timeline, sem poluir com Playground", async () => {
    const { app, runtime, org, sentTexts, authHeaders } = await setup();

    // 1. Simulação do Playground (`sim_*`) NÃO deve aparecer no histórico real de WhatsApp
    await runtime.simulateChat({
      senderPhone: "5511999991111",
      text: "Teste no playground",
      channel: "whatsapp_dm",
    });
    const antes = await app.request(`/api/admin/organizacoes/${org.id}/whatsapp-conversas`, { headers: authHeaders });
    expect(antes.status).toBe(200);
    const antesBody = (await antes.json()) as { total: number; conversas: unknown[] };
    expect(antesBody.total).toBe(0);

    // 2. Mensagem real de áudio via webhook Evolution API
    const webhookRes = await app.request("/webhooks/whatsapp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-webhook-secret": WEBHOOK_SECRET,
      },
      body: JSON.stringify({
        event: "messages.upsert",
        instance: "fazenda-01",
        data: {
          key: {
            id: "wa-audio-001",
            fromMe: false,
            remoteJid: "5511999991111@s.whatsapp.net",
          },
          pushName: "Carlos Pecuarista",
          messageTimestamp: Math.floor(Date.now() / 1000),
          message: {
            audioMessage: {
              mimetype: "audio/ogg; codecs=opus",
              seconds: 5,
            },
          },
        },
      }),
    });
    expect(webhookRes.status).toBe(200);
    // Aguarda a execução assíncrona do backgroundWork caso aplicável
    await new Promise((r) => setTimeout(r, 120));

    expect(sentTexts).toHaveLength(1);

    // 3. Lista conversas e verifica KPIs
    const listRes = await app.request(`/api/admin/organizacoes/${org.id}/whatsapp-conversas`, { headers: authHeaders });
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as {
      total: number;
      conversas: Array<{ id: string; titulo: string; totalMensagens: number; totalTurnosAgente: number }>;
      metricas: { totalConversas: number; totalMensagens: number; totalTurnosAgente: number; taxaEntregaPct: number };
    };
    expect(listBody.total).toBe(1);
    expect(listBody.conversas[0]!.titulo).toBe("Carlos Pecuarista");
    expect(listBody.conversas[0]!.totalMensagens).toBe(2);
    expect(listBody.conversas[0]!.totalTurnosAgente).toBe(1);
    expect(listBody.metricas.taxaEntregaPct).toBe(100);

    // 4. Detalhe completo com inbound + transcrição + outbound_agente + raioX + eventos
    const conversaId = listBody.conversas[0]!.id;
    const detRes = await app.request(`/api/admin/organizacoes/${org.id}/whatsapp-conversas/${conversaId}`, {
      headers: authHeaders,
    });
    expect(detRes.status).toBe(200);
    const det = (await detRes.json()) as {
      mensagens: Array<{
        ordem: number;
        direcao: string;
        texto: string;
        textoTranscrito: string | null;
        midia: { kind: string } | null;
        statusEntrega: string | null;
        statusExecucao: string | null;
        raioX: { status: string } | null;
        eventos: unknown[];
      }>;
    };
    expect(det.mensagens).toHaveLength(2);
    expect(det.mensagens[0]).toMatchObject({
      ordem: 1,
      direcao: "inbound",
      textoTranscrito: "Qual o plano de suplementação desta semana?",
      statusEntrega: "recebida",
    });
    expect(det.mensagens[0]!.midia?.kind).toBe("audio");
    expect(det.mensagens[1]).toMatchObject({
      ordem: 2,
      direcao: "outbound_agente",
      statusExecucao: "respondido",
      statusEntrega: "enviada",
    });
    expect(det.mensagens[1]!.raioX?.status).toBe("respondido");
    expect(det.mensagens[1]!.eventos.length).toBeGreaterThan(0);
  });

  it("suporta Human Takeover (pausar agente), resposta manual do operador e exportação JSON/Markdown", async () => {
    const { app, runtime, store, org, sentTexts, getLlmCalls, authHeaders } = await setup();

    // Mensagem inicial para criar a conversa
    await runtime.handleInboundMessage({
      messageId: "wa-txt-1",
      sessionId: "fazenda-01",
      riskProfile: "farm",
      chatId: "5511999991111@s.whatsapp.net",
      isGroup: false,
      senderPhone: "5511999991111",
      senderName: "Carlos Pecuarista",
      text: "Oi Max, tudo bem?",
      mentionsBot: false,
      isReplyToBot: false,
      timestamp: new Date().toISOString(),
    });
    expect(getLlmCalls()).toBe(1);
    expect(sentTexts).toHaveLength(1);

    const list1 = await (
      await app.request(`/api/admin/organizacoes/${org.id}/whatsapp-conversas`, { headers: authHeaders })
    ).json();
    const conversaId = (list1 as { conversas: Array<{ id: string }> }).conversas[0]!.id;

    // Pausar agente + salvar observação
    const patchRes = await app.request(`/api/admin/organizacoes/${org.id}/whatsapp-conversas/${conversaId}`, {
      method: "PATCH",
      headers: authHeaders,
      body: JSON.stringify({
        agentePausado: true,
        observacoesOperador: "Consultor assumiu o atendimento.",
      }),
    });
    expect(patchRes.status).toBe(200);
    const patched = (await patchRes.json()) as { agentePausado: boolean; observacoesOperador: string };
    expect(patched.agentePausado).toBe(true);
    expect(patched.observacoesOperador).toBe("Consultor assumiu o atendimento.");

    // Nova mensagem recebida enquanto pausado: DEVE salvar inbound, NÃO chamar LLM e NÃO responder
    const pausedOut = await runtime.handleInboundMessage({
      messageId: "wa-txt-2",
      sessionId: "fazenda-01",
      riskProfile: "farm",
      chatId: "5511999991111@s.whatsapp.net",
      isGroup: false,
      senderPhone: "5511999991111",
      senderName: "Carlos Pecuarista",
      text: "Pode me ligar agora?",
      mentionsBot: false,
      isReplyToBot: false,
      timestamp: new Date().toISOString(),
    });
    expect(pausedOut.delivered).toBe(false);
    expect(getLlmCalls()).toBe(1);
    expect(sentTexts).toHaveLength(1);

    // Operador envia resposta manual pela tela de histórico
    const replyRes = await app.request(
      `/api/admin/organizacoes/${org.id}/whatsapp-conversas/${conversaId}/responder`,
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ texto: "Oi Carlos! Te ligo em 2 minutos." }),
      },
    );
    expect(replyRes.status).toBe(201);
    expect(sentTexts).toHaveLength(2);
    expect(sentTexts[1]!.text).toBe("Oi Carlos! Te ligo em 2 minutos.");

    // A auditoria guarda o contato mascarado; a conversa é achada pelo `conversaId`.
    const teste = await app.request(`/api/admin/organizacoes/${org.id}/sessoes-waha/fazenda-01/testar-envio`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ destino: "5511999992222", texto: "Teste" }),
    });
    expect(teste.status).toBe(200);
    const trilha = await store.listAuditLogs(org.id, { limit: 1000 });
    const doContato = trilha.filter((l) => /^(mensagem\.|whatsapp\.teste_envio|whatsapp_conversa\.resposta_operador)/.test(l.eventType));
    expect(new Set(doContato.map((l) => l.eventType.split(".")[0]))).toEqual(new Set(["mensagem", "whatsapp", "whatsapp_conversa"]));
    for (const l of doContato) expect(l.payload.chatId, l.eventType).toBe(l.eventType === "whatsapp.teste_envio" ? "***2222" : "***1111");
    expect(JSON.stringify(doContato.map((l) => l.payload))).not.toMatch(/55119999\d{5}/);
    expect(doContato.find((l) => l.eventType.endsWith("resposta_operador"))?.payload.conversaId).toBe(conversaId);

    // Verifica timeline completa: inbound(1), outbound_agente(2), inbound(3), outbound_operador(4)
    const det = (await (
      await app.request(`/api/admin/organizacoes/${org.id}/whatsapp-conversas/${conversaId}`, { headers: authHeaders })
    ).json()) as { mensagens: Array<{ ordem: number; direcao: string; texto: string }> };
    expect(det.mensagens.map((m) => m.direcao)).toEqual([
      "inbound",
      "outbound_agente",
      "inbound",
      "outbound_operador",
    ]);
    expect(det.mensagens[2]!.texto).toBe("Pode me ligar agora?");
    expect(det.mensagens[3]!.texto).toBe("Oi Carlos! Te ligo em 2 minutos.");

    // Exportar JSON e Markdown
    const expJson = await app.request(
      `/api/admin/organizacoes/${org.id}/whatsapp-conversas/${conversaId}/exportar?formato=json`,
      { headers: authHeaders },
    );
    expect(expJson.status).toBe(200);
    expect(expJson.headers.get("content-disposition")).toContain(".json");

    const expMd = await app.request(
      `/api/admin/organizacoes/${org.id}/whatsapp-conversas/${conversaId}/exportar?formato=md`,
      { headers: authHeaders },
    );
    expect(expMd.status).toBe(200);
    expect(expMd.headers.get("content-type")).toContain("text/markdown");
    const mdText = await expMd.text();
    expect(mdText).toContain("# Conversa WhatsApp — Carlos Pecuarista");
    expect(mdText).toContain("Oi Carlos! Te ligo em 2 minutos.");
  });

  it("responder: vale pelo número da Organização ou pelo da Máxima, em conversa que é dela", async () => {
    const { app, store, org, sentTexts, authHeaders } = await setup();
    const interna = await store.createOrganizacao({ slug: "interna", nome: "Interna", tipo: "interna" });
    const outra = await store.createOrganizacao({ slug: "outra", nome: "Outra", tipo: "cliente" });
    await store.registrarSessaoWaha(interna.id, { sessionName: "numero-interno", riskProfile: "internal", driver: "evolution" });
    await store.registrarSessaoWaha(outra.id, { sessionName: "numero-b", riskProfile: "farm", driver: "evolution" });
    await store.registrarGrupoWhatsapp(outra.id, { wahaGroupId: "1203630002@g.us", nome: "Grupo B", sessionId: "numero-interno", todasAreas: true });
    await store.registrarGrupoWhatsapp(org.id, { wahaGroupId: "1203630001@g.us", nome: "Grupo A", sessionId: "numero-interno", todasAreas: true });
    const responder = async (sessionName: string, chatId: string) => {
      const { conversa } = await store.registrarMensagemWhatsapp(org.id, {
        sessionName,
        chatId,
        canal: chatId.endsWith("@g.us") ? "whatsapp_group" : "whatsapp_dm",
        direcao: "inbound",
        correlationId: "c",
        texto: "Mensagem antiga",
        statusEntrega: "recebida",
      });
      const res = await app.request(`/api/admin/organizacoes/${org.id}/whatsapp-conversas/${conversa.id}/responder`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ texto: "Resposta" }),
      });
      const mensagens = await store.listMensagensRecentesWhatsapp(org.id, sessionName, chatId);
      return { status: res.status, corpo: await res.text(), gravadas: mensagens.length };
    };
    for (const [sessao, chat, status] of [
      ["numero-b", "5511999991111@s.whatsapp.net", 409],
      ["nao-registrado", "5511999991111@s.whatsapp.net", 409],
      ["fazenda-01", "1203630002@g.us", 404],
    ] as const) {
      const r = await responder(sessao, chat);
      expect(r, `${sessao} ${chat}`).toMatchObject({ status, gravadas: 1 });
      expect(r.corpo).not.toMatch(/Outra|numero-b/);
    }
    expect(sentTexts).toEqual([]);
    expect((await responder("numero-interno", "5511999991111@s.whatsapp.net")).status).toBe(201);
    expect((await responder("numero-interno", "1203630001@g.us")).status).toBe(201);
    expect(sentTexts.map((m) => m.sessionId)).toEqual(["numero-interno", "numero-interno"]);
  });
});
