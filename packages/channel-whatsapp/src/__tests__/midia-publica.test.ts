import { describe, expect, it, vi } from "vitest";
import {
  EvolutionApiDriver,
  InMemoryChannelDriver,
  InMemoryMessageQueue,
  WahaGowsDriver,
  WhatsAppChannelAdapter,
  processInboundMedia,
  type ChannelDriver,
  type InboundChannelMessage,
} from "../index.js";

const RECUSA = "A mídia precisa estar em um endereço https público.";
const INTERNO = "https://169.254.169.254/latest";
const PUBLICO = "https://exemplo.com/arquivo.pdf";
const WAHA = "http://waha.local:3000";
const sessions = { s1: "farm" } as const;
const json = () => new Response(JSON.stringify({ key: { id: "M1" }, id: "M1" }), { headers: { "content-type": "application/json" } });

const provedores: Array<[string, (fetch: typeof globalThis.fetch) => ChannelDriver]> = [
  ["Evolution", (fetch) => new EvolutionApiDriver({ baseUrl: "https://evolution.exemplo.com", apiKey: "k", sessions, fetch: fetch as never })],
  ["WAHA", (fetch) => new WahaGowsDriver({ baseUrl: WAHA, apiKey: "k", sessions, fetch: fetch as never })],
];

describe.each(provedores)("envio de mídia pelo %s", (_nome, criar) => {
  it("endereço interno não chega ao provedor; o público segue como antes", async () => {
    const fetch = vi.fn(async () => json());
    const driver = criar(fetch as never);
    const envio = { sessionId: "s1", chatId: "c1", text: "Segue o arquivo" };
    await expect(driver.sendMessage({ ...envio, mediaUrl: INTERNO })).rejects.toThrow(RECUSA);
    expect(fetch).not.toHaveBeenCalled();
    await driver.sendMessage({ ...envio, mediaUrl: PUBLICO });
    expect(fetch).toHaveBeenCalledOnce();
  });
});

it("o canal recusa antes de pôr na fila", async () => {
  const queue = new InMemoryMessageQueue();
  const canal = new WhatsAppChannelAdapter({ driver: new InMemoryChannelDriver({ sessions }), queue, sessions });
  await expect(canal.sendMessage({ sessionId: "s1", chatId: "c1", text: "t", mediaUrl: INTERNO })).rejects.toThrow(RECUSA);
  expect(queue.getOutboundJobs()).toHaveLength(0);
});

it("foto de grupo e de perfil: endereço interno recusado, público e base64 aceitos", async () => {
  const fetch = vi.fn(async () => json());
  const driver = new EvolutionApiDriver({ baseUrl: "https://evolution.exemplo.com", apiKey: "k", sessions, fetch: fetch as never });
  await expect(driver.updateGroupPicture("s1", "g1", INTERNO)).rejects.toThrow(RECUSA);
  await expect(driver.updateProfilePicture("s1", "http://exemplo.com/a.png")).rejects.toThrow(RECUSA);
  expect(fetch).not.toHaveBeenCalled();
  await driver.updateGroupPicture("s1", "g1", "https://exemplo.com/a.png");
  await driver.updateProfilePicture("s1", "iVBORw0KGgo=");
  await driver.updateProfilePicture("s1", "data:image/png;base64,iVBORw0KGgo=");
  expect(fetch).toHaveBeenCalledTimes(3);
});

describe("download de mídia recebida", () => {
  const recebida = (url: string): InboundChannelMessage => ({
    messageId: "m1", sessionId: "s1", riskProfile: "farm", chatId: "c1", isGroup: false, senderPhone: "5565999990000", text: "",
    media: { kind: "document", mimeType: "text/plain", url }, mentionsBot: false, isReplyToBot: false, timestamp: "2026-12-21T12:00:00.000Z",
  });
  const semDownload = { driverKind: "waha" } as unknown as ChannelDriver;
  const texto = (corpo: string) => new Response(corpo, { headers: { "content-type": "text/plain" } });
  const irPara = (location: string) => new Response(null, { status: 302, headers: { location } });

  it("busca o endereço público e segue redirecionamento público, inclusive relativo", async () => {
    const fetch = vi.fn(async (url: string) =>
      url === PUBLICO ? irPara("/v2/arquivo") : url.endsWith("/v2/arquivo") ? irPara("https://cdn.exemplo.com/final") : texto("conteúdo"));
    const out = await processInboundMedia({ driver: semDownload, message: recebida(PUBLICO), fetch });
    expect(out?.extractedText).toContain("conteúdo");
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([PUBLICO, "https://exemplo.com/v2/arquivo", "https://cdn.exemplo.com/final"]);
  });

  it.each(["http://127.0.0.1/a", "https://10.0.0.1/a", "http://exemplo.com/a", "file:///etc/hosts", "//localhost/a"])(
    "não segue redirecionamento para %s", async (destino) => {
      const fetch = vi.fn(async () => irPara(destino));
      await expect(processInboundMedia({ driver: semDownload, message: recebida(PUBLICO), fetch })).rejects.toThrow(RECUSA);
      expect(fetch).toHaveBeenCalledOnce();
    });

  it("desiste de redirecionamento sem fim", async () => {
    const fetch = vi.fn(async () => irPara(PUBLICO));
    await expect(processInboundMedia({ driver: semDownload, message: recebida(PUBLICO), fetch })).rejects.toThrow("vezes demais");
    expect(fetch.mock.calls.length).toBeLessThan(6);
  });

  it("não busca endereço interno", async () => {
    const fetch = vi.fn(async () => texto("x"));
    const out = await processInboundMedia({ driver: semDownload, message: recebida("http://10.0.0.5/a"), fetch });
    expect(out?.summary).toBe("document:download_failed");
    expect(fetch).not.toHaveBeenCalled();
  });

  describe("arquivo guardado no WAHA", () => {
    const baixar = async (url: string, baseUrl = WAHA) => {
      const provedor = vi.fn(async (_url: string, _init?: RequestInit) => texto("áudio do campo"));
      const externo = vi.fn(async () => texto("externo"));
      const driver = new WahaGowsDriver({ baseUrl, apiKey: "chave", sessions, fetch: provedor });
      const out = await processInboundMedia({ driver, message: recebida(url), fetch: externo });
      return { out, provedor, externo };
    };

    it.each([`${WAHA}/api/files/s1/a.txt?x=1`, "http://localhost:3000/api/files/s1/a.txt?x=1"])(
      "%s é lido no endereço configurado, com a chave", async (url) => {
        const { out, provedor, externo } = await baixar(url);
        expect(out?.extractedText).toContain("áudio do campo");
        expect(provedor.mock.calls[0]?.[0]).toBe(`${WAHA}/api/files/s1/a.txt?x=1`);
        expect(provedor.mock.calls[0]?.[1]).toMatchObject({ redirect: "error", headers: { "X-Api-Key": "chave" } });
        expect(externo).not.toHaveBeenCalled();
      });

    it("respeita o prefixo do endereço configurado", async () => {
      const { provedor } = await baixar("https://api.exemplo.com/waha/api/files/s1/a.txt", "https://api.exemplo.com/waha");
      expect(provedor.mock.calls[0]?.[0]).toBe("https://api.exemplo.com/waha/api/files/s1/a.txt");
    });

    it.each([`${WAHA}/api/sessions`, `${WAHA}/api/files/../sessions`, "http://10.0.0.5/admin", "file:///api/files/a"])(
      "%s não é buscado", async (url) => {
        const { out, provedor, externo } = await baixar(url);
        expect(out?.summary).toBe("document:download_failed");
        expect(provedor).not.toHaveBeenCalled();
        expect(externo).not.toHaveBeenCalled();
      });

    it("mídia em armazenamento público não recebe a chave do WAHA", async () => {
      const { out, provedor, externo } = await baixar("https://bucket.exemplo.com/api/files/a.txt");
      expect(out?.extractedText).toContain("externo");
      expect(provedor).not.toHaveBeenCalled();
      expect(externo).toHaveBeenCalledOnce();
    });
  });
});
