import { describe, expect, it } from "vitest";
import {
  EvolutionApiDriver,
  InMemoryChannelDriver,
  WahaGowsDriver,
  processInboundMedia,
  type ChannelWebhookEvent,
  type InboundChannelMessage,
} from "../index.js";

/**
 * Formatos dos provedores: Evolution API 2.3.7 (`prepareMessage` em whatsapp.baileys.service.ts) e
 * WAHA 2026.11.1 GOWS (waha.devlike.pro/docs/how-to/events e session.gows.core.ts).
 */
const AGORA = Date.parse("2026-12-22T12:00:00.000Z");
const ENVIADA = Date.parse("2026-12-22T11:58:00.000Z");
const FONE = "5500000000001";
const LID = "111111111111111@lid";
const sessions = { s1: "farm" } as const;
const now = () => AGORA;
const semRede = async (): Promise<Response> => {
  throw new Error("sem rede");
};

const evolution = new EvolutionApiDriver({ baseUrl: "https://evolution.exemplo.com", apiKey: "k", sessions, now, fetch: semRede });
const waha = new WahaGowsDriver({ baseUrl: "https://waha.exemplo.com", sessions, now, fetch: semRede });

function lida(evento: ChannelWebhookEvent): InboundChannelMessage {
  if (evento.type !== "message") throw new Error(`esperava mensagem, veio ${JSON.stringify(evento)}`);
  return evento.message;
}

type Obj = Record<string, unknown>;
const evo = (data: Obj = {}, key: Obj = {}) =>
  evolution.parseWebhookEvent({
    event: "messages.upsert",
    instance: "s1",
    date_time: new Date(AGORA).toISOString(),
    data: {
      key: { remoteJid: `${FONE}@s.whatsapp.net`, fromMe: false, id: "3EB0AAA", ...key },
      messageType: "conversation",
      message: { conversation: "LIBERA K7Q2" },
      messageTimestamp: ENVIADA / 1000,
      ...data,
    },
  });

const gows = (payload: Obj = {}, message: Obj = { conversation: "LIBERA K7Q2" }, info: Obj = {}, evento = "message") =>
  waha.parseWebhookEvent({
    event: evento,
    session: "s1",
    engine: "GOWS",
    timestamp: AGORA,
    payload: {
      id: `false_${FONE}@c.us_3EB0AAA`,
      timestamp: ENVIADA / 1000,
      from: `${FONE}@c.us`,
      fromMe: false,
      body: "LIBERA K7Q2",
      hasMedia: false,
      replyTo: null,
      _data: { Info: { IsFromMe: false, ...info }, Message: message },
      ...payload,
    },
  });

describe("texto digitado", () => {
  it.each([["Evolution", () => evo()], ["WAHA", () => gows()]])("%s: digitada, com horário, id e remetente do provedor", (_nome, ler) => {
    expect(lida(ler())).toMatchObject({
      text: "LIBERA K7Q2",
      procedencia: "digitada",
      horarioDoProvedor: true,
      idDoProvedor: "3EB0AAA",
      remetenteResolvido: true,
      senderPhone: FONE,
      timestamp: new Date(ENVIADA).toISOString(),
    });
  });

  it("aceita texto com metadados do aparelho e de conversa temporária", () => {
    const contextInfo = { expiration: 604800 };
    expect(lida(evo({ message: { conversation: "oi", messageContextInfo: { deviceListMetadata: {} } }, contextInfo })).procedencia).toBe("digitada");
    expect(lida(evo({ messageType: "ephemeralMessage", message: { ephemeralMessage: { message: { extendedTextMessage: { text: "oi", contextInfo } } } } })).procedencia).toBe("digitada");
    expect(lida(gows({}, { extendedTextMessage: { text: "oi", contextInfo }, messageContextInfo: {} })).procedencia).toBe("digitada");
  });
});

describe("encaminhada", () => {
  it.each([{ isForwarded: true }, { forwardingScore: 1 }, { isForwarded: true, forwardingScore: 5 }])("%j", (contextInfo) => {
    // A Evolution põe o contexto fora do texto; versões sem essa troca o deixam dentro.
    expect(lida(evo({ contextInfo })).procedencia).toBe("encaminhada");
    expect(lida(evo({ messageType: "extendedTextMessage", message: { extendedTextMessage: { text: "x", contextInfo } } })).procedencia).toBe("encaminhada");
    expect(lida(gows({}, { extendedTextMessage: { text: "x", contextInfo } })).procedencia).toBe("encaminhada");
  });

  it("reconhece a marca também nos outros motores do WAHA", () => {
    expect(lida(gows({ _data: { isForwarded: true } })).procedencia).toBe("encaminhada");
  });
});

describe("editada", () => {
  const editedMessage = { conversation: "LIBERA K7Q2" };

  it("Evolution: edição dentro da mensagem de protocolo", () => {
    for (const message of [{ protocolMessage: { editedMessage } }, { editedMessage: { message: { protocolMessage: { editedMessage } } } }]) {
      expect(lida(evo({ messageType: "protocolMessage", message }))).toMatchObject({ procedencia: "editada", text: "LIBERA K7Q2" });
    }
    expect(evolution.parseWebhookEvent({ event: "messages.edited", instance: "s1", data: { editedMessage } }).type).toBe("ignored");
  });

  it("WAHA: evento message.edited e marcas do GOWS", () => {
    expect(lida(gows({ editedMessageId: "3EB0ORIG" }, { protocolMessage: { type: 14, editedMessage } }, {}, "message.edited")).procedencia).toBe("editada");
    expect(lida(gows({ _data: { IsEdit: true, Info: {}, Message: editedMessage } })).procedencia).toBe("editada");
    expect(lida(gows({}, editedMessage, { Edit: "1" })).procedencia).toBe("editada");
  });
});

describe("dúvida nunca vira digitada", () => {
  it("Evolution", () => {
    expect(lida(evo({ messageType: undefined })).procedencia).toBe("desconhecida");
    expect(lida(evo({ message: { conversation: "x", campoNovo: {} } })).procedencia).toBe("desconhecida");
    expect(lida(evo({}, { fromMe: undefined })).procedencia).toBe("desconhecida");
    expect(lida(evo({ contextInfo: { quotedMessage: { conversation: "citada sem id" } } })).procedencia).toBe("desconhecida");
  });

  it("WAHA", () => {
    expect(lida(gows({ _data: undefined })).procedencia).toBe("desconhecida");
    expect(lida(gows({ _data: { message: { conversation: "outro motor" } } })).procedencia).toBe("desconhecida");
    expect(lida(gows({}, { conversation: "x", campoNovo: {} })).procedencia).toBe("desconhecida");
    expect(lida(gows({ replyTo: { body: "citada sem id" } })).procedencia).toBe("desconhecida");
    // O provedor diz que há mídia, mesmo que o conteúdo pareça só texto.
    expect(lida(gows({ hasMedia: true })).procedencia).toBe("desconhecida");
  });

  it("vídeo, foto e documento com legenda não são texto digitado", async () => {
    const legenda = { caption: "LIBERA K7Q2" };
    const video = lida(evo({ messageType: "videoMessage", message: { videoMessage: { ...legenda, mimetype: "video/mp4" } } }));
    expect(video).toMatchObject({ procedencia: "desconhecida", media: { kind: "document", mimeType: "video/mp4", caption: "LIBERA K7Q2" } });
    expect(lida(evo({ messageType: "imageMessage", message: { imageMessage: legenda } })).procedencia).toBe("desconhecida");
    const media = { url: "http://localhost:3000/api/files/a.mp4", mimetype: "video/mp4" };
    expect(lida(gows({ hasMedia: true, media }, { videoMessage: legenda }))).toMatchObject({ procedencia: "desconhecida", media: { kind: "document" } });
    expect(lida(gows({ hasMedia: true, media: null }, { videoMessage: legenda })).media).toBeDefined();
    // O vídeo não é baixado: `semRede` lançaria.
    expect((await processInboundMedia({ driver: evolution, message: video }))?.summary).toBe("video:unsupported");
  });
});

describe("horário, id e remetente", () => {
  it.each([undefined, null, 0, "", "ontem"])("horário %j do provedor não vale", (valor) => {
    for (const m of [lida(evo({ messageTimestamp: valor })), lida(gows({ timestamp: valor }))]) {
      expect(m).toMatchObject({ horarioDoProvedor: false, timestamp: new Date(AGORA).toISOString() });
    }
  });

  it("id criado aqui não passa por id do provedor", () => {
    for (const m of [lida(evo({}, { id: undefined })), lida(gows({ id: undefined }))]) {
      expect(m.idDoProvedor).toBeNull();
      expect(m.messageId.length).toBeGreaterThan(5);
    }
  });

  it("`@lid` sem telefone fica marcado; com telefone alternativo, resolve", () => {
    const semFone = { senderPhone: "111111111111111", senderLid: LID, remetenteResolvido: false };
    const comFone = { senderPhone: FONE, senderLid: LID, remetenteResolvido: true };
    const id = `false_${LID}_3EB0AAA`;
    expect(lida(evo({}, { remoteJid: LID }))).toMatchObject(semFone);
    expect(lida(evo({}, { remoteJid: LID, remoteJidAlt: `${FONE}@s.whatsapp.net` }))).toMatchObject(comFone);
    expect(lida(gows({ id, from: LID }))).toMatchObject({ ...semFone, idDoProvedor: "3EB0AAA" });
    expect(lida(gows({ id, from: LID }, undefined, { SenderAlt: `${FONE}:12@s.whatsapp.net` }))).toMatchObject({ ...comFone, chatId: LID });
    const grupo = { from: "120363000000000000@g.us", id: `false_120363000000000000@g.us_3EB0AAA_${LID}`, participant: LID };
    expect(lida(gows(grupo, undefined, { SenderAlt: `${FONE}@s.whatsapp.net` }))).toMatchObject({ ...comFone, isGroup: true, idDoProvedor: "3EB0AAA" });
  });
});

describe("citação", () => {
  it("WAHA preenche a citada com o id que o envio devolveu", () => {
    const quotedMessage = { extendedTextMessage: { text: "Pendência A17" } };
    const contextInfo = { stanzaID: "3EB0ENVIO", participant: "5500000000009:3@s.whatsapp.net", quotedMessage };
    const message = { extendedTextMessage: { text: "feito", contextInfo } };
    const citada = { messageId: "3EB0ENVIO", kind: "text", text: "Pendência A17" };
    const replyTo = { id: "3EB0ENVIO", participant: "5500000000009@c.us", body: "Pendência A17", hasMedia: false, _data: quotedMessage };
    expect(lida(gows({ replyTo }, message)).quoted).toEqual({ ...citada, participant: "5500000000009@c.us" });
    expect(lida(gows({ replyTo: { ...replyTo, id: `true_${LID}_3EB0ENVIO` } }, message)).quoted?.messageId).toBe("3EB0ENVIO");
    expect(lida(gows({}, message)).quoted).toMatchObject(citada);
    expect(lida(gows({ replyTo: { id: "3EB0ENVIO", hasMedia: true, _data: { audioMessage: {} } } })).quoted).toMatchObject({ kind: "audio" });
    expect(lida(gows()).quoted).toBeUndefined();
  });

  it("Evolution lê a citação que vem fora do texto", () => {
    const contextInfo = { stanzaId: "3EB0ENVIO", quotedMessage: { conversation: "Pendência A17" } };
    expect(lida(evo({ contextInfo })).quoted).toEqual({ messageId: "3EB0ENVIO", kind: "text", text: "Pendência A17" });
  });
});

describe("mensagem do próprio número e canais", () => {
  it("nunca chega como mensagem de pessoa", () => {
    const proprias = [
      evo({}, { fromMe: true }),
      evo({}, { fromMe: "true" }),
      gows({ fromMe: true }),
      gows({ fromMe: undefined }, undefined, { IsFromMe: true }),
      gows({ fromMe: undefined, id: `true_${FONE}@c.us_3EB0AAA` }),
      new InMemoryChannelDriver({ sessions }).parseWebhookEvent({ messageId: "m1", chatId: "c1", sessionId: "s1", fromMe: true }),
    ];
    for (const evento of proprias) expect(evento).toMatchObject({ type: "ignored", reason: "message_from_me" });
  });

  it("status e canais do WAHA são ignorados", () => {
    for (const from of ["status@broadcast", "120363000000000000@newsletter"]) {
      expect(gows({ from })).toMatchObject({ type: "ignored", reason: "broadcast_ignored" });
    }
  });
});

it("driver em memória: padrões e valores escolhidos pelo teste", () => {
  const driver = new InMemoryChannelDriver({ sessions, now });
  const base = { sessionId: "s1", senderPhone: FONE, text: "LIBERA K7Q2" };
  expect(driver.simulateInboundMessage({ ...base, messageId: "m1" })).toMatchObject({ procedencia: "digitada", horarioDoProvedor: true, idDoProvedor: "m1", remetenteResolvido: true });
  expect(driver.simulateInboundMessage({ ...base, media: { kind: "image", mimeType: "image/png" } }).procedencia).toBe("desconhecida");
  expect(driver.simulateInboundMessage({ ...base, procedencia: "encaminhada", senderLid: LID, idDoProvedor: null, horarioDoProvedor: false })).toMatchObject({
    procedencia: "encaminhada", remetenteResolvido: false, idDoProvedor: null, horarioDoProvedor: false,
  });
});
