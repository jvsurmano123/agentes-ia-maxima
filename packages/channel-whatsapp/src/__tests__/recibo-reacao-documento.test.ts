import { createHash } from "node:crypto";
import type { PgBoss } from "pg-boss";
import { describe, expect, it, vi } from "vitest";
import {
  EvolutionApiDriver,
  InMemoryChannelDriver,
  InMemoryMessageQueue,
  PgBossMessageQueue,
  WahaGowsDriver,
  WhatsAppChannelAdapter,
  type ChannelDriver,
  type InboundChannelMessage,
  type OutboundChannelMessage,
} from "../index.js";

const AGORA = Date.parse("2026-12-22T12:00:00.000Z");
const em = new Date(AGORA).toISOString();
const FONE = "5500000000001";
const LID = "111111111111111@lid";
const GRUPO = "120363000000000000@g.us";
const sessions = { s1: "farm" } as const;
const now = () => AGORA;

function comRede(resposta: unknown = {}) {
  const chamadas: Array<{ url: string; corpo: Record<string, unknown> }> = [];
  const fetch = async (url: string, init?: RequestInit) => {
    chamadas.push({ url, corpo: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {} });
    return new Response(JSON.stringify(resposta), { headers: { "content-type": "application/json" } });
  };
  const comum = { sessions, now, fetch, webhookUrl: "https://max.exemplo.com/webhooks" };
  return {
    chamadas,
    evolution: new EvolutionApiDriver({ baseUrl: "https://evolution.exemplo.com", apiKey: "k", ...comum }),
    waha: new WahaGowsDriver({ baseUrl: "https://waha.exemplo.com", ...comum }),
  };
}

const { evolution, waha } = comRede();
const update = (data: Record<string, unknown>) =>
  evolution.parseWebhookEvent({
    event: "messages.update",
    instance: "s1",
    date_time: "2026-12-22T08:00:00.000Z",
    data: { keyId: "3EB0ENVIO", messageId: "id-interno-do-banco", remoteJid: `${FONE}@s.whatsapp.net`, fromMe: true, ...data },
  });
const ack = (payload: Record<string, unknown>, evento = "message.ack") =>
  waha.parseWebhookEvent({ event: evento, session: "s1", timestamp: AGORA, payload: { id: `true_${LID}_3EB0ENVIO`, from: LID, participant: null, fromMe: true, ...payload } });

describe("recibo", () => {
  it.each([["DELIVERY_ACK", 2, "DEVICE", "entregue"], ["READ", 3, "READ", "lida"], ["PLAYED", 4, "PLAYED", "lida"], ["ERROR", -1, "ERROR", "falhou"]])(
    "%s e %i viram o mesmo estado", (status, numero, ackName, estado) => {
      const recibo = { type: "message.receipt", event: { sessionId: "s1", providerMessageId: "3EB0ENVIO", estado, em } };
      expect(update({ status })).toEqual(recibo);
      expect(ack({ ack: numero, ackName })).toEqual(recibo);
      expect(ack({ ackName })).toEqual(recibo);
    });

  it("aceito pelo servidor, estado novo, mensagem da pessoa e grupo não viram recibo", () => {
    const recusados = [
      update({ status: "SERVER_ACK" }), update({ status: "PENDING" }), update({ status: "NOVO" }), update({}),
      update({ status: "READ", fromMe: false }), update({ status: "READ", keyId: undefined }), update({ status: "READ", remoteJid: GRUPO }),
      ack({ ack: 1 }), ack({ ack: 0 }), ack({ ack: 9 }), ack({ ack: null }), ack({ ack: 3, fromMe: false }), ack({ ack: 3, id: undefined }),
      ack({ ack: 3, from: GRUPO, id: `true_${GRUPO}_3EB0ENVIO_${LID}` }), ack({ ack: 3 }, "message.ack.group"),
    ];
    for (const evento of recusados) expect(evento.type).toBe("ignored");
  });

  it("o id do envio pelo WAHA é o mesmo do recibo, ainda que o chat mude para `@lid`", async () => {
    const { waha: driver } = comRede({ id: `true_${FONE}@c.us_3EB0ENVIO` });
    expect((await driver.sendMessage({ sessionId: "s1", chatId: `${FONE}@c.us`, text: "oi" })).providerMessageId).toBe("3EB0ENVIO");
  });

  it("os dois webhooks assinam o recibo; o WAHA assina também a reação", async () => {
    const { evolution: e, waha: w, chamadas } = comRede();
    await e.ensureSession("s1");
    await w.ensureSession("s1");
    expect(JSON.stringify(chamadas.find((c) => c.url.endsWith("/instance/create"))?.corpo)).toContain('"MESSAGES_UPDATE"');
    const put = JSON.stringify(chamadas.find((c) => c.url.endsWith("/api/sessions/s1") && c.corpo.config)?.corpo);
    expect(put).toContain('"message.ack"');
    expect(put).toContain('"message.reaction"');
  });
});

describe("reação", () => {
  const evo = (text: string, key: Record<string, unknown> = {}) =>
    evolution.parseWebhookEvent({
      event: "messages.upsert", instance: "s1",
      data: {
        key: { remoteJid: `${FONE}@s.whatsapp.net`, fromMe: false, id: "3EB0REACAO", ...key }, messageType: "reactionMessage", messageTimestamp: AGORA / 1000,
        message: { reactionMessage: { key: { id: "3EB0ENVIO", fromMe: true, remoteJid: `${FONE}@s.whatsapp.net` }, text } },
      },
    });
  const w = (text: string, evento = "message.reaction", extra: Record<string, unknown> = {}) =>
    waha.parseWebhookEvent({
      event: evento, session: "s1",
      payload: { id: `false_${FONE}@c.us_3EB0REACAO`, from: `${FONE}@c.us`, fromMe: false, timestamp: AGORA / 1000, body: "👍", reaction: { text, messageId: `true_${FONE}@c.us_3EB0ENVIO` }, ...extra },
    });

  it("vira evento próprio, com a mensagem que recebeu a reação", () => {
    const evento = { sessionId: "s1", isGroup: false, messageId: "3EB0ENVIO", emoji: "👍", senderPhone: FONE, remetenteResolvido: true, idDoProvedor: "3EB0REACAO", em };
    expect(evo("👍")).toEqual({ type: "message.reaction", event: { ...evento, chatId: `${FONE}@s.whatsapp.net` } });
    expect(w("👍")).toEqual({ type: "message.reaction", event: { ...evento, chatId: `${FONE}@c.us` } });
    for (const retirada of [evo(""), w("")]) expect(retirada).toMatchObject({ type: "message.reaction", event: { emoji: null } });
  });

  it("nunca vira mensagem, mesmo no evento errado ou do próprio número", () => {
    expect(w("👍", "message").type).toBe("message.reaction");
    expect(w("👍", "message", { reaction: undefined, _data: { Message: { reactionMessage: { text: "👍" } } } }).type).toBe("ignored");
    expect(w("👍", "message.reaction", { reaction: { text: "👍" } }).type).toBe("ignored");
    expect(evo("👍", { fromMe: true }).type).toBe("ignored");
    expect(w("👍", "message.reaction", { fromMe: true }).type).toBe("ignored");
  });
});

it("o canal entrega recibo e reação sem passar pela fila nem pela conversa", async () => {
  const driver = new InMemoryChannelDriver({ sessions, now });
  const queue = new InMemoryMessageQueue();
  const onReceipt = vi.fn();
  const onReaction = vi.fn();
  const onInboundMessage = vi.fn();
  const canal = new WhatsAppChannelAdapter({ driver, queue, sessions, onReceipt, onReaction, onInboundMessage });
  await canal.start();
  const recibo = { sessionId: "s1", providerMessageId: "inmem_1", estado: "lida" as const };
  expect(await canal.processWebhookPayload(driver.simulateReceipt(recibo))).toEqual({ outcome: "receipt", receipt: { ...recibo, em } });
  expect((await canal.processWebhookPayload(driver.simulateReaction({ sessionId: "s1", messageId: "inmem_1", senderPhone: FONE }))).outcome).toBe("reaction");
  expect(onReceipt).toHaveBeenCalledExactlyOnceWith({ ...recibo, em });
  expect(onReaction).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ messageId: "inmem_1", emoji: "👍" }));
  expect(onInboundMessage).not.toHaveBeenCalled();
  expect(queue.getInboundJobs()).toHaveLength(0);
  expect(await canal.processWebhookPayload(driver.simulateReceipt({ ...recibo, sessionId: "outra" }))).toMatchObject({ outcome: "ignored", reason: "unknown_session" });
});

describe("documento em bytes", () => {
  const bytes = new TextEncoder().encode("%PDF-1.7 conteúdo fictício");
  const base64 = Buffer.from(bytes).toString("base64");
  const documento = { nomeArquivo: "Detalhes do pedido.pdf", mimeType: "application/pdf", bytes };
  const envio: OutboundChannelMessage = { sessionId: "s1", chatId: `${FONE}@c.us`, text: "Segue o detalhe", documento };

  it("vai em base64 direto ao provedor, sem endereço", async () => {
    const { evolution: e, waha: w, chamadas } = comRede({ id: "3EB0DOC", key: { id: "3EB0DOC" } });
    expect((await e.sendMessage(envio)).providerMessageId).toBe("3EB0DOC");
    expect((await w.sendMessage({ ...envio, replyToMessageId: "3EB0ORIG" })).providerMessageId).toBe("3EB0DOC");
    expect(chamadas).toEqual([
      {
        url: "https://evolution.exemplo.com/message/sendMedia/s1",
        corpo: { number: envio.chatId, mediatype: "document", mimetype: "application/pdf", caption: "Segue o detalhe", media: base64, fileName: documento.nomeArquivo },
      },
      {
        url: "https://waha.exemplo.com/api/sendFile",
        corpo: { session: "s1", chatId: envio.chatId, file: { mimetype: "application/pdf", filename: documento.nomeArquivo, data: base64 }, caption: "Segue o detalhe", reply_to: "3EB0ORIG" },
      },
    ]);
  });

  it("o driver em memória guarda só a impressão do conteúdo", async () => {
    const driver = new InMemoryChannelDriver({ sessions });
    const canal = new WhatsAppChannelAdapter({ driver, queue: new InMemoryMessageQueue(), sessions });
    await canal.sendNow(envio, { espacar: false });
    const [guardado] = driver.getSentRecords();
    expect(guardado?.documento).toEqual({
      nomeArquivo: documento.nomeArquivo, mimeType: "application/pdf", tamanho: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex"),
    });
    expect(guardado?.message).not.toHaveProperty("documento");
    expect(driver.getSentMessages()[0]).not.toHaveProperty("documento");
  });

  it("não passa pela fila, que grava a mensagem no banco", async () => {
    const queue = new InMemoryMessageQueue();
    const canal = new WhatsAppChannelAdapter({ driver: new InMemoryChannelDriver({ sessions }), queue, sessions });
    await expect(canal.sendMessage(envio)).rejects.toThrow("sendNow");
    expect(queue.getOutboundJobs()).toHaveLength(0);
  });

  it.each([
    ["vazio", { documento: { ...documento, bytes: new Uint8Array() } }],
    ["nome com pasta", { documento: { ...documento, nomeArquivo: "../segredo.pdf" } }],
    ["tipo inválido", { documento: { ...documento, mimeType: "pdf" } }],
    ["junto com endereço", { mediaUrl: "https://exemplo.com/a.pdf" }],
  ])("%s é recusado antes de qualquer chamada", async (_nome, troca) => {
    const { evolution: e, waha: w, chamadas } = comRede();
    const drivers: ChannelDriver[] = [e, w, new InMemoryChannelDriver({ sessions })];
    for (const driver of drivers) await expect(driver.sendMessage({ ...envio, ...troca })).rejects.toThrow();
    expect(chamadas).toHaveLength(0);
  });
});

describe("fila no banco", () => {
  const mensagem: InboundChannelMessage = {
    messageId: "m1", sessionId: "s1", riskProfile: "farm", chatId: "c1", isGroup: false, senderPhone: FONE, text: "LIBERA K7Q2", mentionsBot: false, isReplyToBot: false, timestamp: em,
  };
  const preparar = async (onInbound: () => Promise<void>, deleteJob = vi.fn(async (..._args: unknown[]) => undefined)) => {
    const send = vi.fn(async (..._args: unknown[]) => "job-1");
    const work = vi.fn(async (..._args: unknown[]) => "w");
    const queue = new PgBossMessageQueue({ boss: { createQueue: vi.fn(), send, work, deleteJob } as unknown as PgBoss });
    await queue.enqueueInbound(mensagem);
    await queue.startConsumers({ onInbound, onOutbound: vi.fn() });
    const tratar = work.mock.calls[0]![2] as (jobs: unknown[]) => Promise<void>;
    return { send, deleteJob, tratar: () => tratar([{ id: "job-1", data: mensagem }]) };
  };

  it("apaga o trabalho só depois de tratar a mensagem", async () => {
    const ordem: string[] = [];
    const { tratar, deleteJob } = await preparar(async () => void ordem.push("tratou"), vi.fn(async () => void ordem.push("apagou")) as never);
    await tratar();
    expect(ordem).toEqual(["tratou", "apagou"]);
    expect(deleteJob).toHaveBeenCalledExactlyOnceWith("whatsapp.inbound", "job-1");
  });

  it("mensagem que falhou continua na fila para nova tentativa e expira logo", async () => {
    const { tratar, deleteJob, send } = await preparar(async () => { throw new Error("falha"); });
    await expect(tratar()).rejects.toThrow("falha");
    expect(deleteJob).not.toHaveBeenCalled();
    expect(send.mock.calls[0]?.[2]).toMatchObject({ deleteAfterSeconds: 3600 });
  });

  it("falha ao apagar não repete a mensagem já tratada", async () => {
    const { tratar } = await preparar(async () => undefined, vi.fn(async () => { throw new Error("banco"); }));
    await expect(tratar()).resolves.toBeUndefined();
  });
});
