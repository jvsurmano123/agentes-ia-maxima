import { describe, expect, it } from "vitest";
import {
  EvolutionApiDriver,
  EvolutionApiError,
  InMemoryChannelDriver,
  InMemoryMessageQueue,
  WhatsAppChannelAdapter,
  callsMaxByName,
  parseEvolutionGroupMetadata,
  parseEvolutionParticipant,
  shouldProcessGroupMessage,
  type FetchLike,
  type InboundChannelMessage,
  type WhatsAppGroupWebhookEvent,
} from "../index.js";

const BASE = "https://evolution.example.com";
const SESSAO = "maxima";
const GRUPO = "120363400000000001@g.us";
const BOT_PHONE_JID = "5562900000000@s.whatsapp.net";
const BOT_LID = "111111111111111@lid";

function jsonResp(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

interface Chamada {
  method: string;
  url: string;
  body: Record<string, unknown> | null;
}

function fetchGravando(respostas: Record<string, unknown | ((c: Chamada) => Response)>): {
  fetch: FetchLike;
  chamadas: Chamada[];
} {
  const chamadas: Chamada[] = [];
  const fetchMock: FetchLike = async (url, init) => {
    const chamada: Chamada = {
      method: init?.method ?? "GET",
      url,
      body: typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : null,
    };
    chamadas.push(chamada);
    const chave = `${chamada.method} ${url.replace(BASE, "")}`;
    const resposta = respostas[chave];
    if (resposta === undefined) return jsonResp({ message: "not found" }, 404);
    return typeof resposta === "function" ? (resposta as (c: Chamada) => Response)(chamada) : jsonResp(resposta);
  };
  return { fetch: fetchMock, chamadas };
}

function driverEvolution(fetchImpl?: FetchLike): EvolutionApiDriver {
  return new EvolutionApiDriver({
    baseUrl: BASE,
    apiKey: "k",
    webhookUrl: "https://api.example.com/webhooks/whatsapp",
    sessions: { [SESSAO]: "internal" },
    // A mídia é baixada aqui e vai em bytes (sem rede externa no teste).
    redeDeMidia: {
      lookup: async () => [{ address: "93.184.216.34", family: 4 }],
      fetch: async () => new Response("imagem", { headers: { "content-type": "image/png" } }),
    },
    ...(fetchImpl ? { fetch: fetchImpl } : {}),
  });
}

function mensagemGrupo(message: Record<string, unknown>, extraKey: Record<string, unknown> = {}) {
  return {
    event: "messages.upsert",
    instance: SESSAO,
    sender: BOT_PHONE_JID,
    data: {
      key: {
        remoteJid: GRUPO,
        participant: "222222222222222@lid",
        participantAlt: "5562988887777@s.whatsapp.net",
        fromMe: false,
        id: "MSG_G_1",
        ...extraKey,
      },
      pushName: "Ana",
      message,
      messageTimestamp: 1766160000,
    },
  };
}

describe("Gatilho pelo nome (ADR-0015)", () => {
  it("chama o Max no começo da mensagem, com ou sem saudação; 'Máxima' não chama", () => {
    for (const texto of [
      "Max, qual o saldo do caixa?",
      "max me ajuda aqui",
      "@Max preciso do relatório",
      "MAX: fechamento",
      "Oi Max",
      "oi, max! tudo bem?",
      "Bom dia, Max",
      "E aí Max, viu o lote?",
      "Máx, olha isso",
    ]) {
      expect(callsMaxByName(texto), texto).toBe(true);
    }
    for (const texto of [
      "Máxima vai pagar amanhã",
      "A Máxima é a consultoria",
      "falei com o Max ontem",
      "maximo de 10 cabeças",
      "Bom dia pessoal",
      "",
    ]) {
      expect(callsMaxByName(texto), texto).toBe(false);
    }
  });

  it("entra no filtro de grupo; o resto continua sendo conversa", () => {
    const base = { isGroup: true, mentionsBot: false, isReplyToBot: false };
    expect(shouldProcessGroupMessage({ ...base, text: "Max, e o estoque?" })).toBe(true);
    expect(shouldProcessGroupMessage({ ...base, text: "a Máxima mandou o relatório" })).toBe(false);
  });
});

describe("EvolutionApiDriver — mensagens de grupo", () => {
  it("reconhece menção e resposta ao Max pelo LID aprendido", () => {
    const driver = driverEvolution();
    const mencao = mensagemGrupo({
      extendedTextMessage: { text: "@111111111111111 qual o saldo?", contextInfo: { mentionedJid: [BOT_LID] } },
    });
    let evento = driver.parseWebhookEvent(mencao);
    expect(evento.type === "message" && evento.message.mentionsBot).toBe(false);

    driver.setBotIdentities(SESSAO, [BOT_LID]);
    evento = driver.parseWebhookEvent(mencao);
    expect(evento.type).toBe("message");
    if (evento.type !== "message") return;
    expect(evento.message.mentionsBot).toBe(true);
    expect(evento.message.mentionedIds).toEqual([BOT_LID]);
    expect(evento.message.senderPhone).toBe("5562988887777");
    expect(evento.message.senderLid).toBe("222222222222222@lid");

    const resposta = driver.parseWebhookEvent(
      mensagemGrupo({
        extendedTextMessage: {
          text: "e o de ontem?",
          contextInfo: {
            stanzaId: "BOT_MSG_9",
            participant: `${BOT_LID.replace("@", ":3@")}`,
            quotedMessage: { conversation: "O saldo é R$ 10 mil." },
          },
        },
      }),
    );
    expect(resposta.type).toBe("message");
    if (resposta.type !== "message") return;
    expect(resposta.message.isReplyToBot).toBe(true);
    expect(resposta.message.quoted).toEqual({
      messageId: "BOT_MSG_9",
      participant: BOT_LID,
      kind: "text",
      text: "O saldo é R$ 10 mil.",
    });
  });

  it("descreve o áudio citado ao chamar o Max", () => {
    const evento = driverEvolution().parseWebhookEvent(
      mensagemGrupo({
        extendedTextMessage: {
          text: "Max, escuta esse",
          contextInfo: {
            stanzaId: "AUDIO_1",
            participant: "333333333333333@lid",
            quotedMessage: { audioMessage: { mimetype: "audio/ogg; codecs=opus", seconds: 12 } },
          },
        },
      }),
    );
    expect(evento.type).toBe("message");
    if (evento.type !== "message") return;
    expect(evento.message.quoted).toEqual({ messageId: "AUDIO_1", participant: "333333333333333@lid", kind: "audio" });
    expect(evento.message.isReplyToBot).toBe(false);
    expect(shouldProcessGroupMessage(evento.message)).toBe(true);
  });
});

describe("EvolutionApiDriver — eventos de grupo", () => {
  it("groups.upsert vira metadados com participantes, telefone resolvido e papel", () => {
    const evento = driverEvolution().parseWebhookEvent({
      event: "groups.upsert",
      instance: SESSAO,
      date_time: "2026-12-19T12:00:00.000Z",
      data: [
        {
          id: GRUPO,
          subject: "Fazenda Alpha · Pecuária",
          desc: "Grupo da área",
          owner: BOT_PHONE_JID,
          announce: false,
          restrict: true,
          participants: [
            { id: BOT_PHONE_JID, admin: "superadmin" },
            { id: "444444444444444@lid", phoneNumber: "5562977776666@s.whatsapp.net", admin: "admin" },
            { id: "555555555555555@lid" },
            { id: "5562966665555@s.whatsapp.net", admin: null },
          ],
        },
        { id: "nao-e-grupo@s.whatsapp.net" },
      ],
    });
    expect(evento.type).toBe("group.metadata");
    if (evento.type !== "group.metadata") return;
    expect(evento.event.kind).toBe("upsert");
    expect(evento.event.occurredAt).toBe("2026-12-19T12:00:00.000Z");
    expect(evento.event.groups).toHaveLength(1);
    const g = evento.event.groups[0]!;
    expect(g).toMatchObject({ id: GRUPO, subject: "Fazenda Alpha · Pecuária", size: 4, description: "Grupo da área", restrict: true });
    expect(g.participants).toEqual([
      { id: BOT_PHONE_JID, phone: "5562900000000", name: null, admin: "superadmin" },
      { id: "444444444444444@lid", phone: "5562977776666", name: null, admin: "admin" },
      { id: "555555555555555@lid", phone: null, name: null, admin: null },
      { id: "5562966665555@s.whatsapp.net", phone: "5562966665555", name: null, admin: null },
    ]);
  });

  it("group-participants.update usa o telefone resolvido e não confunde LID com telefone", () => {
    const evento = driverEvolution().parseWebhookEvent({
      event: "group-participants.update",
      instance: SESSAO,
      data: {
        id: GRUPO,
        action: "add",
        author: BOT_PHONE_JID,
        participants: ["666666666666666@lid", "777777777777777@lid"],
        participantsData: [
          { jid: "666666666666666@lid", phoneNumber: "5562955554444@s.whatsapp.net", name: "Bruno" },
          // Sem resolução, a Evolution repete o LID sem domínio: não é telefone.
          { jid: "777777777777777@lid", phoneNumber: "777777777777777" },
        ],
      },
    });
    expect(evento.type).toBe("group.participants");
    if (evento.type !== "group.participants") return;
    expect(evento.event).toMatchObject({ sessionId: SESSAO, groupId: GRUPO, action: "add", author: BOT_PHONE_JID });
    expect(evento.event.participants).toEqual([
      { id: "666666666666666@lid", phone: "5562955554444", name: "Bruno", admin: null },
      { id: "777777777777777@lid", phone: null, name: null, admin: null },
    ]);
  });

  it("aceita participantes como objetos (Baileys 7) e ignora eventos sem grupo", () => {
    const driver = driverEvolution();
    const evento = driver.parseWebhookEvent({
      event: "GROUP_PARTICIPANTS_UPDATE",
      instance: SESSAO,
      data: { id: GRUPO, action: "promote", participants: [{ id: "5562944443333@s.whatsapp.net", admin: "admin" }] },
    });
    expect(evento.type === "group.participants" && evento.event.participants[0]).toEqual({
      id: "5562944443333@s.whatsapp.net",
      phone: "5562944443333",
      name: null,
      admin: "admin",
    });
    expect(
      driver.parseWebhookEvent({ event: "group-participants.update", instance: SESSAO, data: { action: "add" } }),
    ).toMatchObject({ type: "ignored", reason: "invalid_group_participants_event" });
    expect(driver.parseWebhookEvent({ event: "groups.upsert", instance: "outra", data: [] })).toMatchObject({
      type: "ignored",
      reason: "unknown_session",
    });
  });

  it("parsers exportados lidam com formas incompletas", () => {
    expect(parseEvolutionParticipant("5562911112222:7@s.whatsapp.net")).toEqual({
      id: "5562911112222@s.whatsapp.net",
      phone: "5562911112222",
      name: null,
      admin: null,
    });
    expect(parseEvolutionParticipant({ id: "sem-dominio" })).toBeNull();
    expect(parseEvolutionGroupMetadata({ id: GRUPO })).toMatchObject({ id: GRUPO, subject: GRUPO, size: 0 });
    expect(parseEvolutionGroupMetadata({ subject: "sem id" })).toBeNull();
  });
});

describe("EvolutionApiDriver — operações de grupo e envio", () => {
  it("assina os eventos de grupo no webhook (sem GROUPS_UPDATE, recusado na 2.3.x)", async () => {
    const { fetch, chamadas } = fetchGravando({ "POST /instance/create": { instance: { status: "connecting" } } });
    await driverEvolution(fetch).ensureSession(SESSAO);
    const webhook = chamadas[0]!.body!.webhook as { events: string[] };
    expect(webhook.events).toEqual([
      "MESSAGES_UPSERT",
      "MESSAGES_UPDATE",
      "CONNECTION_UPDATE",
      "QRCODE_UPDATED",
      "GROUPS_UPSERT",
      "GROUP_PARTICIPANTS_UPDATE",
    ]);
  });

  it("envia menções sem repetição e cita com autor e texto", async () => {
    const { fetch, chamadas } = fetchGravando({ "POST /message/sendText/maxima": { key: { id: "OUT_1" } } });
    const enviado = await driverEvolution(fetch).sendMessage({
      sessionId: SESSAO,
      chatId: GRUPO,
      text: "@5562988887777 o saldo é R$ 10 mil.",
      mentions: ["+55 62 98888-7777", "5562988887777", "222222222222222@lid", "x@lid"],
      replyToMessageId: "MSG_G_1",
      replyToParticipant: "222222222222222@lid",
      replyToText: "Max, qual o saldo?",
    });
    expect(enviado.providerMessageId).toBe("OUT_1");
    expect(chamadas[0]!.body).toEqual({
      number: GRUPO,
      text: "@5562988887777 o saldo é R$ 10 mil.",
      delay: 600,
      quoted: {
        key: { id: "MSG_G_1", remoteJid: GRUPO, fromMe: false, participant: "222222222222222@lid" },
        message: { conversation: "Max, qual o saldo?" },
      },
      mentioned: ["5562988887777", "222222222222222@lid"],
    });
  });

  it("cria grupo, lista participantes, gera convite e ajusta dados e configurações", async () => {
    const { fetch, chamadas } = fetchGravando({
      "POST /group/create/maxima": {
        id: GRUPO,
        subject: "Fazenda Alpha · Geral",
        owner: BOT_PHONE_JID,
        participants: [{ id: BOT_PHONE_JID, admin: "superadmin" }, { id: "5562988887777@s.whatsapp.net" }],
      },
      [`GET /group/participants/maxima?groupJid=${encodeURIComponent(GRUPO)}`]: {
        participants: [{ id: "444444444444444@lid", phoneNumber: "5562977776666@s.whatsapp.net", admin: "admin", name: "Ana" }],
      },
      [`GET /group/inviteCode/maxima?groupJid=${encodeURIComponent(GRUPO)}`]: {
        inviteUrl: "https://chat.whatsapp.com/ABC",
        inviteCode: "ABC",
      },
      [`POST /group/updateGroupDescription/maxima?groupJid=${encodeURIComponent(GRUPO)}`]: { update: "success" },
      [`POST /group/updateGroupPicture/maxima?groupJid=${encodeURIComponent(GRUPO)}`]: { update: "success" },
      [`POST /group/updateGroupSubject/maxima?groupJid=${encodeURIComponent(GRUPO)}`]: { update: "success" },
      [`POST /group/updateSetting/maxima?groupJid=${encodeURIComponent(GRUPO)}`]: { updateSetting: true },
      "POST /chat/updateProfileName/maxima": { update: "success" },
      "POST /chat/updateProfilePicture/maxima": { update: "success" },
      "POST /message/sendReaction/maxima": { key: { id: "R1" } },
    });
    const driver = driverEvolution(fetch);

    const criado = await driver.createGroup(SESSAO, {
      subject: "  Fazenda Alpha · Geral ",
      participants: ["+55 62 98888-7777", "5562988887777", "123"],
      description: "Grupo geral",
    });
    expect(criado.id).toBe(GRUPO);
    expect(criado.participants?.map((p) => p.phone)).toEqual(["5562900000000", "5562988887777"]);
    expect(chamadas[0]!.body).toEqual({
      subject: "Fazenda Alpha · Geral",
      participants: ["5562988887777"],
      description: "Grupo geral",
    });

    expect(await driver.getGroupParticipants(SESSAO, GRUPO)).toEqual([
      { id: "444444444444444@lid", phone: "5562977776666", name: "Ana", admin: "admin" },
    ]);
    expect(await driver.getGroupInviteLink(SESSAO, GRUPO)).toBe("https://chat.whatsapp.com/ABC");

    await driver.updateGroupDescription(SESSAO, GRUPO, "Nova descrição");
    await driver.updateGroupPicture(SESSAO, GRUPO, "https://cdn.example.com/logo.png");
    await driver.updateGroupSubject(SESSAO, GRUPO, " Novo nome ");
    await driver.updateGroupSetting(SESSAO, GRUPO, "locked");
    await driver.updateProfileName(SESSAO, " Max · Máxima ");
    await driver.updateProfilePicture(SESSAO, "https://cdn.example.com/max.png");
    await driver.sendReaction(SESSAO, { chatId: GRUPO, messageId: "MSG_G_1", participant: "222222222222222@lid" }, "👍");

    const corpos = chamadas.slice(3).map((c) => c.body);
    expect(corpos).toEqual([
      { groupJid: GRUPO, description: "Nova descrição" },
      { groupJid: GRUPO, image: Buffer.from("imagem").toString("base64") },
      { groupJid: GRUPO, subject: "Novo nome" },
      { groupJid: GRUPO, action: "locked" },
      { name: "Max · Máxima" },
      { picture: Buffer.from("imagem").toString("base64") },
      {
        key: { remoteJid: GRUPO, fromMe: false, id: "MSG_G_1", participant: "222222222222222@lid" },
        reaction: "👍",
      },
    ]);
  });

  it("traduz o resultado de adicionar participantes, com convite para quem a privacidade bloqueia", async () => {
    const { fetch, chamadas } = fetchGravando({
      [`POST /group/updateParticipant/maxima?groupJid=${encodeURIComponent(GRUPO)}`]: {
        updateParticipants: [
          { status: "200", jid: "5562911110000@s.whatsapp.net" },
          { status: "403", jid: "5562922220000@s.whatsapp.net", invite: { sent: true } },
          { status: "409", jid: "5562933330000@s.whatsapp.net" },
        ],
      },
    });
    const resultados = await driverEvolution(fetch).updateGroupParticipants(
      SESSAO,
      GRUPO,
      "add",
      ["5562933330000", "5562911110000", "5562922220000", "5562944440000"],
      { inviteOnAddFailure: true, inviteCaption: "Convite do grupo" },
    );
    expect(chamadas[0]!.body).toEqual({
      groupJid: GRUPO,
      action: "add",
      participants: ["5562933330000", "5562911110000", "5562922220000", "5562944440000"],
      inviteOnAddFailure: true,
      inviteCaption: "Convite do grupo",
    });
    expect(resultados).toEqual([
      { participant: "5562911110000", jid: "5562911110000@s.whatsapp.net", status: "200", outcome: "ok" },
      {
        participant: "5562922220000",
        jid: "5562922220000@s.whatsapp.net",
        status: "403",
        outcome: "privacy",
        inviteSent: true,
      },
      { participant: "5562933330000", jid: "5562933330000@s.whatsapp.net", status: "409", outcome: "already" },
      { participant: "5562944440000", jid: null, status: null, outcome: "error" },
    ]);
  });

  it("baixa mídia pela referência e trata erros da Evolution", async () => {
    const { fetch, chamadas } = fetchGravando({
      "POST /chat/getBase64FromMediaMessage/maxima": {
        base64: Buffer.from("ogg").toString("base64"),
        mimetype: "audio/ogg",
      },
      [`GET /group/findGroupInfos/maxima?groupJid=${encodeURIComponent(GRUPO)}`]: () => jsonResp({ error: "x" }, 404),
      [`GET /group/inviteCode/maxima?groupJid=${encodeURIComponent(GRUPO)}`]: () => jsonResp({ error: "não é admin" }, 400),
    });
    const driver = driverEvolution(fetch);
    const midia = await driver.downloadMediaByRef(SESSAO, {
      chatId: GRUPO,
      messageId: "AUDIO_1",
      participant: "333333333333333@lid",
    });
    expect(midia?.buffer.toString()).toBe("ogg");
    expect(midia?.mimeType).toBe("audio/ogg");
    expect(chamadas[0]!.body).toEqual({
      message: { key: { id: "AUDIO_1", remoteJid: GRUPO, fromMe: false, participant: "333333333333333@lid" } },
      convertToMp4: false,
    });
    expect(await driver.getGroupInfo(SESSAO, GRUPO)).toBeNull();
    await expect(driver.getGroupInviteLink(SESSAO, GRUPO)).rejects.toBeInstanceOf(EvolutionApiError);
    await expect(driver.createGroup(SESSAO, { subject: "X", participants: ["12"] })).rejects.toThrow(
      /pelo menos um participante/,
    );
  });
});

describe("WhatsAppChannelAdapter — grupos", () => {
  function montar(opcoes: {
    isReplyToOwnMessage?: (m: InboundChannelMessage) => boolean;
    falharContexto?: boolean;
  } = {}) {
    const driver = new InMemoryChannelDriver({ sessions: { [SESSAO]: "internal" } });
    const queue = new InMemoryMessageQueue();
    const recebidas: InboundChannelMessage[] = [];
    const contexto: InboundChannelMessage[] = [];
    const eventos: WhatsAppGroupWebhookEvent[] = [];
    const adapter = new WhatsAppChannelAdapter({
      driver,
      queue,
      sessions: { [SESSAO]: "internal" },
      onInboundMessage: (m) => {
        recebidas.push(m);
      },
      onGroupContext: (m) => {
        if (opcoes.falharContexto) throw new Error("banco fora");
        contexto.push(m);
      },
      onGroupEvent: (e) => {
        eventos.push(e);
      },
      ...(opcoes.isReplyToOwnMessage ? { isReplyToOwnMessage: opcoes.isReplyToOwnMessage } : {}),
    });
    return { driver, adapter, recebidas, contexto, eventos };
  }

  it("guarda a conversa como contexto e responde quando chamam o Max pelo nome", async () => {
    const { driver, adapter, recebidas, contexto } = montar();
    await adapter.start();
    const conversa = driver.simulateInboundMessage({
      sessionId: SESSAO,
      senderPhone: "5562988887777",
      chatId: GRUPO,
      text: "a Máxima mandou o relatório",
    });
    expect(await adapter.processWebhookPayload(conversa)).toMatchObject({
      outcome: "ignored",
      reason: "group_chatter_ignored",
    });
    expect(contexto.map((m) => m.text)).toEqual(["a Máxima mandou o relatório"]);

    const chamada = driver.simulateInboundMessage({
      sessionId: SESSAO,
      senderPhone: "5562988887777",
      chatId: GRUPO,
      text: "Max, resume o relatório",
    });
    expect((await adapter.processWebhookPayload(chamada)).outcome).toBe("queued");
    expect(recebidas.map((m) => m.text)).toEqual(["Max, resume o relatório"]);
    expect(contexto).toHaveLength(1);
  });

  it("reconhece resposta a mensagem do número pela citação, mesmo sem o LID", async () => {
    const citadas: string[] = [];
    const { driver, adapter, recebidas, contexto } = montar({
      isReplyToOwnMessage: (m) => {
        citadas.push(m.quoted!.messageId);
        return m.quoted!.messageId === "OUT_1";
      },
    });
    await adapter.start();
    const resposta = driver.simulateInboundMessage({
      sessionId: SESSAO,
      senderPhone: "5562988887777",
      chatId: GRUPO,
      text: "e o de ontem?",
      quoted: { messageId: "OUT_1", participant: BOT_LID, kind: "text" },
    });
    const resultado = await adapter.processWebhookPayload(resposta);
    expect(resultado.outcome).toBe("queued");
    expect(resultado.message?.isReplyToBot).toBe(true);
    expect(recebidas).toHaveLength(1);

    const outra = driver.simulateInboundMessage({
      sessionId: SESSAO,
      senderPhone: "5562988887777",
      chatId: GRUPO,
      text: "concordo",
      quoted: { messageId: "MSG_DE_OUTRO", kind: "text" },
    });
    expect((await adapter.processWebhookPayload(outra)).reason).toBe("group_chatter_ignored");
    expect(citadas).toEqual(["OUT_1", "MSG_DE_OUTRO"]);
    expect(contexto.map((m) => m.text)).toEqual(["concordo"]);
  });

  it("não derruba o webhook quando gravar o contexto falha", async () => {
    const { driver, adapter } = montar({ falharContexto: true });
    const conversa = driver.simulateInboundMessage({
      sessionId: SESSAO,
      senderPhone: "5562988887777",
      chatId: GRUPO,
      text: "bom dia",
    });
    expect(await adapter.processWebhookPayload(conversa)).toMatchObject({
      outcome: "ignored",
      reason: "group_context_failed",
    });
  });

  it("entrega eventos de grupo e repassa as identidades do número ao driver", async () => {
    const { driver, adapter, eventos } = montar();
    const payload = driver.simulateGroupParticipants({
      sessionId: SESSAO,
      groupId: GRUPO,
      action: "remove",
      participants: [{ id: "5562988887777@s.whatsapp.net", phone: "5562988887777", name: null, admin: null }],
    });
    const resultado = await adapter.processWebhookPayload(payload);
    expect(resultado.outcome).toBe("group_event");
    expect(eventos).toHaveLength(1);
    expect(eventos[0]).toMatchObject({ type: "group.participants", event: { action: "remove", groupId: GRUPO } });

    const meta = driver.simulateGroupMetadata({
      sessionId: SESSAO,
      groups: [{ id: GRUPO, subject: "Fazenda Alpha · Geral", size: 2 }],
    });
    expect((await adapter.processWebhookPayload(meta)).outcome).toBe("group_event");
    expect(eventos[1]?.type).toBe("group.metadata");

    expect(
      await adapter.processWebhookPayload(
        driver.simulateGroupMetadata({ sessionId: "desconhecida", groups: [{ id: GRUPO, subject: "x", size: 1 }] }),
      ),
    ).toMatchObject({ outcome: "ignored", reason: "unknown_session" });

    adapter.setBotIdentities(SESSAO, [BOT_LID]);
    expect(driver.getBotIdentities(SESSAO)).toEqual([BOT_LID]);
  });
});

describe("InMemoryChannelDriver — grupos", () => {
  it("cria grupo deixando de fora quem não tem WhatsApp e quem a privacidade bloqueia", async () => {
    const driver = new InMemoryChannelDriver({ sessions: { [SESSAO]: "internal" }, botPhone: "5562900000000" });
    driver.setPrivacyBlocked(["5562922220000"]);
    driver.setWithoutWhatsapp(["5562944440000"]);
    const grupo = await driver.createGroup(SESSAO, {
      subject: "Fazenda Alpha · Geral",
      participants: ["5562911110000", "5562922220000", "5562944440000"],
    });
    expect(grupo.participants?.map((p) => [p.phone, p.admin])).toEqual([
      ["5562900000000", "superadmin"],
      ["5562911110000", null],
    ]);
    expect((await driver.listGroups(SESSAO)).map((g) => g.id)).toEqual([grupo.id]);

    const resultados = await driver.updateGroupParticipants(
      SESSAO,
      grupo.id,
      "add",
      ["5562922220000", "5562911110000", "5562933330000"],
      { inviteOnAddFailure: true },
    );
    expect(resultados.map((r) => [r.participant, r.outcome, r.inviteSent ?? false])).toEqual([
      ["5562922220000", "privacy", true],
      ["5562911110000", "already", false],
      ["5562933330000", "ok", false],
    ]);
    await driver.updateGroupParticipants(SESSAO, grupo.id, "promote", ["5562933330000"]);
    await driver.updateGroupParticipants(SESSAO, grupo.id, "remove", ["5562911110000"]);
    expect((await driver.getGroupParticipants(SESSAO, grupo.id)).map((p) => [p.phone, p.admin])).toEqual([
      ["5562900000000", "superadmin"],
      ["5562933330000", "admin"],
    ]);
    await driver.updateGroupSetting(SESSAO, grupo.id, "locked");
    expect((await driver.getGroupInfo(SESSAO, grupo.id))?.restrict).toBe(true);
    expect(await driver.getGroupInviteLink(SESSAO, grupo.id)).toMatch(/^https:\/\/chat\.whatsapp\.com\/INMEM/);
    expect(driver.getGroupOperations().map((o) => o.op)).toEqual([
      "create",
      "participants",
      "participants",
      "participants",
      "setting",
      "invite",
    ]);

    driver.setMedia("AUDIO_1", { buffer: Buffer.from("ogg"), mimeType: "audio/ogg" });
    expect((await driver.downloadMediaByRef(SESSAO, { chatId: grupo.id, messageId: "AUDIO_1" }))?.mimeType).toBe(
      "audio/ogg",
    );
    expect(await driver.downloadMediaByRef(SESSAO, { chatId: grupo.id, messageId: "OUTRO" })).toBeNull();

    driver.failNextGroupOperation(new Error("rate-overlimit"));
    await expect(driver.createGroup(SESSAO, { subject: "X", participants: ["5562911110000"] })).rejects.toThrow(
      "rate-overlimit",
    );
  });
});
