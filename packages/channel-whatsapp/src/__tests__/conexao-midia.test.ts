import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TLSSocket } from "node:tls";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  EvolutionApiDriver,
  WahaGowsDriver,
  baixarMidiaParaEnvio,
  baixarMidiaPublica,
  criarBuscaDeMidia,
  processInboundMedia,
  type BuscaDeMidia,
  type ChannelDriver,
  type InboundChannelMessage,
  type LookupLike,
  type RedeDeMidia,
} from "../index.js";

const RECUSA = "A mídia precisa estar em um endereço https público.";
const sessions = { s1: "farm" } as const;
const PUBLICO = "93.184.216.34";
const URL_PNG = "https://exemplo.com/foto.png";
const base64 = (texto: string) => Buffer.from(texto).toString("base64");
const arquivo = (corpo: string | Uint8Array<ArrayBuffer> | ReadableStream | null = "arquivo", headers: Record<string, string> = { "content-type": "image/png" }, status = 200) => new Response(corpo, { status, headers });
const irPara = (location: string) => new Response(null, { status: 302, headers: { location } });
const publico: LookupLike = async () => [{ address: PUBLICO, family: 4 }];

describe("conexão no IP conferido", () => {
  let pasta: string;
  let ca: string;
  let servidor: Server;
  let porta: number;
  let agente: string | undefined;
  const pedidos: Array<{ url: string; host: string | undefined; sni: string | false | null }> = [];

  beforeAll(async () => {
    // Certificado descartável de `midia.invalid`: o nome não existe no DNS.
    pasta = mkdtempSync(join(tmpdir(), "midia-teste-"));
    const chave = join(pasta, "chave.pem");
    const certificado = join(pasta, "certificado.pem");
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=midia.invalid",
      "-addext", "subjectAltName=DNS:midia.invalid", "-keyout", chave, "-out", certificado], { stdio: "ignore" });
    ca = readFileSync(certificado, "utf8");
    servidor = createServer({ key: readFileSync(chave), cert: ca }, (req, res) => {
      agente = req.headers["user-agent"];
      pedidos.push({ url: req.url ?? "", host: req.headers.host, sni: (req.socket as TLSSocket & { servername?: string }).servername ?? null });
      if (req.url === "/ir") return void res.writeHead(302, { location: "https://outro.invalid/x" }).end();
      if (req.url === "/vazio") return void res.writeHead(204).end();
      if (req.url === "/lento") {
        res.writeHead(200, { "content-type": "image/png" });
        return void res.write("começo");
      }
      res.writeHead(200, { "content-type": "image/png" }).end("bytes do arquivo");
    });
    await new Promise<void>((pronto) => servidor.listen(0, "127.0.0.1", pronto));
    porta = (servidor.address() as AddressInfo).port;
  });
  afterAll(async () => {
    servidor.closeAllConnections();
    await new Promise((pronto) => servidor.close(pronto));
    rmSync(pasta, { recursive: true });
  });
  const local = [{ address: "127.0.0.1", family: 4 }];

  it("liga no IP recebido, sem DNS, e mantém nome e certificado", async () => {
    const resposta = await criarBuscaDeMidia({ ca })(`https://midia.invalid:${porta}/a?x=1`, {}, local);
    expect(await resposta.text()).toBe("bytes do arquivo");
    expect(resposta.headers.get("content-type")).toBe("image/png");
    expect(pedidos.at(-1)).toEqual({ url: "/a?x=1", host: `midia.invalid:${porta}`, sni: "midia.invalid" });
    expect(agente, "há site que recusa pedido sem ele").toBe("Mozilla/5.0 (compatible)");
  });

  it("recusa certificado de outro nome e certificado desconhecido", async () => {
    await expect(criarBuscaDeMidia({ ca })(`https://outro.invalid:${porta}/a`, {}, local)).rejects.toThrow(/altnames/i);
    await expect(criarBuscaDeMidia()(`https://midia.invalid:${porta}/a`, {}, local)).rejects.toThrow(/self.signed/i);
  });

  it("sem IP conferido não liga; não segue redirecionamento sozinha; aceita resposta sem corpo", async () => {
    const busca = criarBuscaDeMidia({ ca });
    const antes = pedidos.length;
    await expect(busca(`https://midia.invalid:${porta}/a`)).rejects.toThrow("endereço conferido");
    expect(pedidos).toHaveLength(antes);
    expect((await busca(`https://midia.invalid:${porta}/ir`, {}, local)).status).toBe(302);
    expect((await busca(`https://midia.invalid:${porta}/vazio`, {}, local)).status).toBe(204);
  });

  it("o prazo vale também para o corpo que não termina", async () => {
    const busca: BuscaDeMidia = (url, init) => criarBuscaDeMidia({ ca })(url, init, local);
    await expect(baixarMidiaParaEnvio(`https://midia.invalid:${porta}/lento`, { fetch: busca, lookup: publico }, { prazoMs: 500 })).rejects.toThrow(/timeout/i);
    expect(pedidos.at(-1)?.url).toBe("/lento");
  });
});

describe("resolução única", () => {
  it("cada salto resolve o nome uma vez e entrega à conexão os IPs conferidos", async () => {
    // Na segunda consulta o mesmo nome apontaria para dentro.
    const vistos = new Map<string, number>();
    const lookup = vi.fn(async (nome: string) => {
      vistos.set(nome, (vistos.get(nome) ?? 0) + 1);
      return vistos.get(nome) === 1
        ? [{ address: nome.startsWith("cdn") ? "2606:4700:4700::1111" : PUBLICO, family: 0 }, { address: "8.8.8.8", family: 4 }]
        : [{ address: "127.0.0.1", family: 4 }];
    });
    const busca = vi.fn<BuscaDeMidia>(async (url) => (url === URL_PNG ? irPara("https://cdn.exemplo.com/x.png") : arquivo()));
    await baixarMidiaPublica(URL_PNG, busca, lookup);
    expect(lookup.mock.calls).toEqual([["exemplo.com"], ["cdn.exemplo.com"]]);
    expect(busca.mock.calls.map(([, , ips]) => ips)).toEqual([
      [{ address: PUBLICO, family: 4 }, { address: "8.8.8.8", family: 4 }],
      [{ address: "2606:4700:4700::1111", family: 6 }, { address: "8.8.8.8", family: 4 }],
    ]);
  });

  it("IP escrito na URL vai à conexão sem DNS", async () => {
    const busca = vi.fn<BuscaDeMidia>(async () => arquivo());
    const lookup = vi.fn(publico);
    await baixarMidiaPublica("https://[2606:4700:4700::1111]/a", busca, lookup);
    expect(busca.mock.calls[0]?.[2]).toEqual([{ address: "2606:4700:4700::1111", family: 6 }]);
    expect(lookup).not.toHaveBeenCalled();
  });
});

const provedores: Array<[string, (rede: RedeDeMidia, fetch: never) => ChannelDriver]> = [
  ["Evolution", (redeDeMidia, fetch) => new EvolutionApiDriver({ baseUrl: "https://evolution.exemplo.com", apiKey: "k", sessions, redeDeMidia, fetch })],
  ["WAHA", (redeDeMidia, fetch) => new WahaGowsDriver({ baseUrl: "http://waha.local:3000", apiKey: "k", sessions, redeDeMidia, fetch })],
];

describe.each(provedores)("mídia enviada pelo %s", (_nome, criar) => {
  const preparar = (busca: BuscaDeMidia, lookup: LookupLike = publico) => {
    const provedor = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify({ key: { id: "M1" }, id: "M1" }), { headers: { "content-type": "application/json" } }));
    const midia = vi.fn(busca);
    const driver = criar({ fetch: midia, lookup }, provedor as never);
    return { provedor, midia, enviar: (mediaUrl = URL_PNG) => driver.sendMessage({ sessionId: "s1", chatId: "c1", text: "t", mediaUrl }) };
  };

  it("o provedor recebe os bytes, sem nenhum endereço", async () => {
    const { provedor, enviar } = preparar(async (url) => (url === URL_PNG ? irPara("https://cdn.exemplo.com/final") : arquivo("conteúdo da foto")));
    await enviar();
    expect(provedor).toHaveBeenCalledOnce();
    const corpo = String(provedor.mock.calls[0]?.[1]?.body);
    expect(corpo).toContain(base64("conteúdo da foto"));
    expect(corpo).toContain("image/png");
    expect(corpo).not.toContain("https:");
  });

  it.each([
    ["loopback", ["127.0.0.1"]], ["rede privada", ["10.0.0.5"]], ["privada 172", ["172.31.0.1"]], ["CGNAT", ["100.64.0.1"]],
    ["link-local e metadados", ["169.254.169.254"]], ["qualquer interface", ["0.0.0.0"]], ["IPv6 local", ["::1"]], ["IPv6 zerado", ["::"]],
    ["IPv6 link-local", ["fe80::1"]], ["IPv6 com zona", ["fe80::1%eth0"]], ["metadados IPv6", ["fd00:ec2::254"]], ["mapeado", ["::ffff:169.254.169.254"]],
    ["mapeado em hexadecimal", ["::ffff:7f00:1"]], ["compatível", ["::127.0.0.1"]], ["NAT64", ["64:ff9b::7f00:1"]], ["6to4", ["2002:7f00:1::"]],
    ["Teredo", ["2001:0:7f00:1::"]], ["um público e um interno", [PUBLICO, "192.168.0.2"]], ["resposta que não é IP", ["interno"]], ["sem resposta", []],
  ])("nome que resolve para %s não é buscado nem enviado", async (_caso, ips) => {
    const resolver = (alvo: string): LookupLike => async (nome) => (nome === alvo ? ips : [PUBLICO]).map((address) => ({ address, family: 4 }));
    const direto = preparar(async () => arquivo(), resolver("exemplo.com"));
    await expect(direto.enviar()).rejects.toThrow(RECUSA);
    expect(direto.midia).not.toHaveBeenCalled();
    expect(direto.provedor).not.toHaveBeenCalled();
    const desvio = preparar(async () => irPara("https://cdn.exemplo.com/x.png"), resolver("cdn.exemplo.com"));
    await expect(desvio.enviar()).rejects.toThrow(RECUSA);
    expect(desvio.midia).toHaveBeenCalledOnce();
    expect(desvio.provedor).not.toHaveBeenCalled();
  });

  it.each<[string, () => Response, string]>([
    ["erro do servidor", () => arquivo("x", { "content-type": "image/png" }, 404), "HTTP 404"],
    ["página", () => arquivo("<html>", { "content-type": "text/html" }), "tipo aceito"],
    ["SVG", () => arquivo("<svg/>", { "content-type": "image/svg+xml" }), "tipo aceito"],
    ["nome de propriedade de objeto como tipo", () => arquivo("x", { "content-type": "constructor" }), "tipo aceito"],
    ["corpo comprimido", () => arquivo("x", { "content-type": "image/png", "content-encoding": "gzip" }), "tipo aceito"],
    ["tamanho anunciado grande", () => arquivo("x", { "content-type": "image/png", "content-length": "5242881" }), "tamanho permitido"],
    ["tamanho real grande", () => arquivo(new Uint8Array(5 * 1024 * 1024 + 1)), "tamanho permitido"],
    ["corpo vazio", () => arquivo(null), "vazia"],
  ])("%s não chega ao provedor", async (_caso, resposta, mensagem) => {
    const { provedor, enviar } = preparar(async () => resposta());
    await expect(enviar()).rejects.toThrow(mensagem);
    expect(provedor).not.toHaveBeenCalled();
  });

  it.each([
    ["image/pjpeg", "image/jpeg", "image", "sendImage"],
    ["audio/aac", "audio/aac", "audio", "sendFile"],
    ["video/mp4", "video/mp4", "video", "sendFile"],
    ["application/x-pdf", "application/pdf", "document", "sendFile"],
    ["application/msword", "application/msword", "document", "sendFile"],
    ["application/vnd.ms-excel", "application/vnd.ms-excel", "document", "sendFile"],
  ])("%s sai como %s nos dois provedores", async (informado, mimetype, mediatype, rota) => {
    const redeDeMidia = { lookup: publico, fetch: async () => arquivo("x", { "content-type": informado }) };
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) => new Response("{}"));
    const base = { baseUrl: "https://provedor.exemplo.com", apiKey: "k", sessions, redeDeMidia, fetch };
    const mensagem = { sessionId: "s1", chatId: "c1", text: "oi", mediaUrl: "https://exemplo.com/arquivo" };
    for (const driver of [new EvolutionApiDriver(base), new WahaGowsDriver(base)]) await driver.sendMessage(mensagem).catch(() => undefined);
    const [evolution, waha] = fetch.mock.calls.map(([url, init]) => ({ url, corpo: JSON.parse(String(init?.body)) as Record<string, unknown> }));
    expect(evolution?.corpo).toMatchObject({ mediatype, mimetype });
    expect(waha?.url).toContain(`/api/${rota}`);
    expect(waha?.corpo).toMatchObject({ file: { mimetype } });
  });

  it.each(["image/heic", "image/avif", "video/quicktime"])("%s, que o WhatsApp não aceita, é recusado", async (tipo) => {
    const { provedor, enviar } = preparar(async () => arquivo("x", { "content-type": tipo }));
    await expect(enviar()).rejects.toThrow("tipo aceito");
    expect(provedor).not.toHaveBeenCalled();
  });

  it("sem tipo na resposta vale a extensão; sem os dois, recusa", async () => {
    const generico = async () => arquivo("dados", { "content-type": "application/octet-stream" });
    const pdf = preparar(generico);
    await pdf.enviar("https://exemplo.com/Relatorio.PDF?v=1");
    expect(String(pdf.provedor.mock.calls[0]?.[1]?.body)).toContain("application/pdf");
    const nenhum = preparar(generico);
    await expect(nenhum.enviar("https://exemplo.com/baixar?arquivo=a.png")).rejects.toThrow("tipo aceito");
    expect(nenhum.provedor).not.toHaveBeenCalled();
  });
});

describe("foto de grupo e de perfil", () => {
  const criar = (redeDeMidia: RedeDeMidia) => {
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) => new Response("{}"));
    return { fetch, driver: new EvolutionApiDriver({ baseUrl: "https://evolution.exemplo.com", apiKey: "k", sessions, redeDeMidia, fetch }) };
  };
  it("vai em bytes; destino interno e arquivo que não é imagem são recusados", async () => {
    const ok = criar({ lookup: publico, fetch: async () => arquivo("logo") });
    await ok.driver.updateGroupPicture("s1", "g1", URL_PNG);
    await ok.driver.updateProfilePicture("s1", URL_PNG);
    expect(ok.fetch.mock.calls.map(([, init]) => JSON.parse(String(init?.body)))).toEqual([{ groupJid: "g1", image: base64("logo") }, { picture: base64("logo") }]);

    const recusadas: Array<[RedeDeMidia, string]> = [
      [{ lookup: async () => [{ address: "127.0.0.1", family: 4 }], fetch: async () => arquivo() }, RECUSA],
      [{ lookup: publico, fetch: async () => arquivo("%PDF", { "content-type": "application/pdf" }) }, "tipo aceito"],
    ];
    for (const [rede, mensagem] of recusadas) {
      const { fetch, driver } = criar(rede);
      await expect(driver.updateGroupPicture("s1", "g1", URL_PNG)).rejects.toThrow(mensagem);
      await expect(driver.updateProfilePicture("s1", URL_PNG)).rejects.toThrow(mensagem);
      expect(fetch).not.toHaveBeenCalled();
    }
  });
});

describe("limites de tempo e tamanho", () => {
  const nunca = () => new Promise<never>(() => undefined);
  const parado = () => arquivo(new ReadableStream({ start: (c) => c.enqueue(new Uint8Array(1)) }));
  it.each<[string, RedeDeMidia]>([
    ["DNS", { lookup: nunca, fetch: async () => arquivo() }],
    ["conexão", { lookup: publico, fetch: nunca }],
    ["corpo", { lookup: publico, fetch: async () => parado() }],
  ])("%s que não responde é abandonado", async (_caso, rede) => {
    await expect(baixarMidiaParaEnvio(URL_PNG, rede, { prazoMs: 30 })).rejects.toThrow(/timeout/i);
  });

  it("mídia recebida acima do limite para de ser lida", async () => {
    let lidos = 0;
    const enorme = () => arquivo(new ReadableStream({ pull(c) { lidos += 1; if (lidos > 40) c.close(); else c.enqueue(new Uint8Array(1024 * 1024)); } }));
    const message: InboundChannelMessage = {
      messageId: "m1", sessionId: "s1", riskProfile: "farm", chatId: "c1", isGroup: false, senderPhone: "5565999990000", text: "",
      media: { kind: "image", mimeType: "image/png", url: URL_PNG }, mentionsBot: false, isReplyToBot: false, timestamp: "2026-12-21T12:00:00.000Z",
    };
    await expect(processInboundMedia({ driver: { driverKind: "waha" } as unknown as ChannelDriver, message, fetch: async () => enorme(), lookup: publico }))
      .rejects.toThrow("tamanho permitido");
    expect(lidos).toBeLessThan(20);
  });
});
