/** Arquivo de prova: sem localização, guardado em local privado, e o modelo só acrescenta dúvida (SAA-257, item 22). */
import { deflateSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";
import { chaveDaProva, criarGuardaMemoria, criarGuardaSupabase } from "../acoes/guarda.js";
import { capturarProva, fotoSemLocalizacao, perguntarAoModelo } from "../acoes/prova.js";
import type { InboundChannelMessage } from "@maxima/shared-types";
import { jpeg } from "./acoes-cenario.js";

const texto = (b: Uint8Array | undefined) => Buffer.from(b ?? []).toString("latin1");

describe("localização embutida na foto", () => {
  it("JPEG: tira EXIF e comentário, mantém a imagem e corta o que vem depois do fim", () => {
    const suja = new Uint8Array(Buffer.concat([jpeg("a", true), Buffer.from("Exif\0\0GPS escondido")]));
    const limpa = fotoSemLocalizacao(suja);
    expect(limpa?.mime).toBe("image/jpeg");
    expect(Buffer.from(limpa!.bytes)).toEqual(Buffer.from(jpeg("a")));
  });

  it("JPEG: perfil de cor fica; XMP e dado de fabricante saem", () => {
    const seg = (marca: number, dados: string) => Buffer.from([0xff, marca, 0, dados.length + 2, ...Buffer.from(dados, "latin1")]);
    const base = Buffer.from(jpeg("a"));
    const foto = Buffer.concat([base.subarray(0, 2), seg(0xe0, "JFIF\0"), seg(0xe1, "http://ns.adobe.com/xap"), seg(0xe2, "ICC_PROFILE\0x"), seg(0xe2, "MPF\0"), seg(0xed, "Photoshop"), seg(0xee, "Adobe"), base.subarray(2)]);
    const limpa = texto(fotoSemLocalizacao(new Uint8Array(foto))?.bytes);
    for (const fica of ["JFIF", "ICC_PROFILE", "Adobe"]) expect(limpa).toContain(fica);
    for (const sai of ["xap", "MPF", "Photoshop"]) expect(limpa).not.toContain(sai);
  });

  it("JPEG: marca de preenchimento e várias passadas não confundem o corte", () => {
    const b = Buffer.from(jpeg("a"));
    const sos = b.subarray(b.indexOf(Buffer.from([0xff, 0xda])), -2);
    const exif = Buffer.from([0xff, 0xff, 0xe1, 0, 8, ...Buffer.from("Exif\0\0")]);
    const foto = Buffer.concat([b.subarray(0, -2), exif, sos, b.subarray(-2)]);
    const limpa = fotoSemLocalizacao(new Uint8Array(foto))!.bytes;
    expect(texto(limpa)).not.toContain("Exif");
    expect(texto(limpa).split("\xff\xda")).toHaveLength(3);
  });

  it("PNG e WebP: saem EXIF, texto e XMP; a estrutura continua certa", () => {
    const bloco = (tipo: string, dados: Buffer) => {
      const n = Buffer.alloc(4);
      n.writeUInt32BE(dados.length);
      return Buffer.concat([n, Buffer.from(tipo), dados, Buffer.alloc(4)]);
    };
    const assinatura = Buffer.from("\x89PNG\r\n\x1a\n", "latin1");
    const [ihdr, idat, iend] = [bloco("IHDR", Buffer.alloc(13)), bloco("IDAT", deflateSync(Buffer.alloc(4))), bloco("IEND", Buffer.alloc(0))];
    const png = Buffer.concat([assinatura, ihdr, bloco("eXIf", Buffer.from("GPS")), bloco("iTXt", Buffer.from("GPS")), idat, iend, Buffer.from("GPS")]);
    expect(Buffer.from(fotoSemLocalizacao(new Uint8Array(png))!.bytes)).toEqual(Buffer.concat([assinatura, ihdr, idat, iend]));

    const pedaco = (tipo: string, dados: Buffer) => {
      const n = Buffer.alloc(4);
      n.writeUInt32LE(dados.length);
      return Buffer.concat([Buffer.from(tipo), n, dados, Buffer.alloc(dados.length % 2)]);
    };
    const webp = (...p: Buffer[]) => {
      const n = Buffer.alloc(4);
      n.writeUInt32LE(4 + p.reduce((t, x) => t + x.length, 0));
      return Buffer.concat([Buffer.from("RIFF"), n, Buffer.from("WEBP"), ...p]);
    };
    const vp8 = pedaco("VP8 ", Buffer.from("img"));
    const cabecalho = (marcas: number) => pedaco("VP8X", Buffer.from([marcas, 0, 0, 0, 0, 0, 0, 0, 0, 0]));
    const suja = webp(cabecalho(0x1c), vp8, pedaco("EXIF", Buffer.from("GPS")), pedaco("XMP ", Buffer.from("GPSx")));
    expect(Buffer.from(fotoSemLocalizacao(new Uint8Array(suja))!.bytes)).toEqual(webp(cabecalho(0x10), vp8));
  });

  it.each([
    ["HEIC", Buffer.from("\0\0\0\x18ftypheic\0\0\0\0")],
    ["TIFF", Buffer.from("II*\0resto do arquivo")],
    ["JPEG cortado", Buffer.from(jpeg("a")).subarray(0, -2)],
    ["JPEG com tamanho mentiroso", Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff, 1])],
    ["PNG cortado", Buffer.from("\x89PNG\r\n\x1a\n\0\0\0\x0dIHDR", "latin1")],
    ["WebP cortado", Buffer.from("RIFF\xff\xff\0\0WEBPVP8 ", "latin1")],
    ["qualquer outra coisa", Buffer.from("não é foto")],
  ])("%s não dá para limpar: não guarda", (_, bytes) => expect(fotoSemLocalizacao(new Uint8Array(bytes))).toBeNull());
});

describe("captura", () => {
  const msg = (media?: InboundChannelMessage["media"], extra: Partial<InboundChannelMessage> = {}): InboundChannelMessage => ({
    messageId: "false_5500000000001@c.us_ABC", idDoProvedor: "ABC", sessionId: "s", riskProfile: "farm", chatId: "5500000000001@c.us", isGroup: false,
    senderPhone: "5500000000001", text: "", mentionsBot: false, isReplyToBot: false, timestamp: "2026-12-18T19:01:00.000Z", ...(media ? { media } : {}), ...extra,
  });
  const capturar = (media: NonNullable<InboundChannelMessage["media"]> | undefined, bytes: Uint8Array | null, guarda = criarGuardaMemoria(), mimeType = media?.mimeType ?? "") =>
    capturarProva({ guarda, baixarMidia: async () => bytes && { bytes, mimeType } }, "org-1", msg(media), "pesei 350 kg");

  it("foto: guarda sem a localização, com impressão, data e id da mensagem sem telefone", async () => {
    const guarda = criarGuardaMemoria();
    const r = await capturar({ kind: "image", mimeType: "image/jpeg" }, jpeg("a", true), guarda);
    expect(r).toMatchObject({ ok: true, dados: { tipo: "foto", sessao: "s", providerMessageId: "ABC", mensagemEm: "2026-12-18T19:01:00.000Z", arquivoStatus: "guardado", mime: "image/jpeg" } });
    if (!r.ok) throw new Error();
    expect(r.dados.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(r.dados.arquivoChave).toBe(chaveDaProva("org-1", r.dados.sha256!));
    expect(Buffer.from((await guarda.ler(r.dados.arquivoChave!))!)).toEqual(Buffer.from(jpeg("a")));
    expect(JSON.stringify(r.dados)).not.toContain("5500000000001");
  });

  it("foto mandada como documento é foto e também perde a localização", async () => {
    for (const mime of ["image/jpeg", "application/octet-stream"]) {
      const r = await capturar({ kind: "document", mimeType: mime }, jpeg("a", true));
      expect(r.ok && r.dados.tipo).toBe("foto");
      expect(texto(r.ok ? r.arquivo?.bytes : undefined)).not.toContain("GPS");
    }
    expect(await capturar({ kind: "document", mimeType: "application/octet-stream" }, new Uint8Array(Buffer.from("\0\0\0\x18ftypheic")))).toEqual({ ok: false, motivo: "localizacao" });
  });

  it("documento, áudio, número e texto", async () => {
    const bytes = new Uint8Array(Buffer.from("%PDF-1.7"));
    expect(await capturar({ kind: "document", mimeType: "application/pdf" }, bytes)).toMatchObject({ ok: true, dados: { tipo: "documento" } });
    expect(await capturar({ kind: "audio", mimeType: "audio/ogg; codecs=opus" }, bytes)).toMatchObject({ ok: true, dados: { tipo: "audio", mime: "audio/ogg" } });
    expect(await capturar(undefined, null)).toMatchObject({ ok: true, dados: { tipo: "numero", texto: "pesei 350 kg" }, arquivo: null });
    expect(await capturarProva({ guarda: criarGuardaMemoria(), baixarMidia: async () => null }, "o", msg(), "feito")).toMatchObject({ ok: true, dados: { tipo: "texto" } });
  });

  it("não baixou, grande demais, vídeo ou não guardou: diz o motivo e não vira prova", async () => {
    const imagem = { kind: "image" as const, mimeType: "image/jpeg" };
    expect(await capturar(imagem, null)).toEqual({ ok: false, motivo: "nao_baixou" });
    expect(await capturar(imagem, new Uint8Array(15 * 1024 * 1024 + 1))).toEqual({ ok: false, motivo: "grande" });
    expect(await capturar({ kind: "document", mimeType: "video/mp4" }, jpeg("a"))).toEqual({ ok: false, motivo: "formato" });
    expect(await capturar(imagem, new Uint8Array(Buffer.from("nada")))).toEqual({ ok: false, motivo: "localizacao" });
    const fora = { salvar: async () => Promise.reject(new Error("fora do ar")), ler: async () => null };
    expect(await capturar(imagem, jpeg("a"), fora)).toEqual({ ok: false, motivo: "nao_guardou" });
  });

  it("modelo: só `true` vira dúvida; erro, demora ou ausência não mudam nada", async () => {
    const p = { acao: "x", combinado: null, tipo: "foto" as const, texto: null, arquivo: null };
    expect(await perguntarAoModelo(async () => true, p)).toBe(true);
    expect(await perguntarAoModelo(async () => "reprovar" as never, p)).toBe(false);
    expect(await perguntarAoModelo(async () => Promise.reject(new Error("x")), p)).toBe(false);
    expect(await perguntarAoModelo(() => new Promise(() => undefined), p, 5)).toBe(false);
    expect(await perguntarAoModelo(undefined, p)).toBe(false);
  });
});

describe("guarda no bucket privado", () => {
  const abrir = (respostas: Record<string, () => Response>) => {
    const fetch = vi.fn(async (url: string, init?: RequestInit) => respostas[`${init?.method ?? "GET"} ${new URL(url).pathname}`]?.() ?? new Response("{}", { status: 500 }));
    return { fetch, guarda: criarGuardaSupabase({ endereco: "https://exemplo.supabase.co", chave: "chave-de-teste", bucket: "provas", fetch: fetch as never }) };
  };
  const privado = { "GET /storage/v1/bucket/provas": () => Response.json({ id: "provas", public: false }) };

  it("grava e lê com a chave no cabeçalho, sem seguir redirecionamento, e confere o bucket uma vez", async () => {
    const { fetch, guarda } = abrir({
      ...privado,
      "POST /storage/v1/object/provas/org/1/provas/abc": () => Response.json({ Key: "x" }),
      "GET /storage/v1/object/authenticated/provas/org/1/provas/abc": () => new Response(new Uint8Array([1, 2])),
    });
    await guarda.salvar("org/1/provas/abc", new Uint8Array([1, 2]), "image/jpeg");
    await guarda.salvar("org/1/provas/abc", new Uint8Array([1, 2]), "image/jpeg");
    expect(await guarda.ler("org/1/provas/abc")).toEqual(new Uint8Array([1, 2]));
    expect(fetch.mock.calls.map(([u]) => new URL(u).pathname).filter((u) => u.includes("bucket"))).toHaveLength(1);
    for (const [url, init] of fetch.mock.calls) {
      expect(url).not.toContain("chave-de-teste");
      expect(init).toMatchObject({ redirect: "error", headers: { apikey: "chave-de-teste", Authorization: "Bearer chave-de-teste" } });
    }
    expect(fetch.mock.calls[1]![1]).toMatchObject({ method: "POST", headers: { "Content-Type": "image/jpeg", "x-upsert": "true" }, body: new Uint8Array([1, 2]) });
  });

  it("bucket público, ausente ou fora do ar: não grava nada, e tenta conferir de novo depois", async () => {
    for (const resposta of [() => Response.json({ public: true }), () => Response.json({}, { status: 404 }), () => Response.json({})]) {
      const { fetch, guarda } = abrir({ "GET /storage/v1/bucket/provas": resposta });
      for (let i = 0; i < 2; i += 1) await expect(guarda.salvar("a", new Uint8Array([1]), "image/jpeg")).rejects.toThrow("privado");
      expect(fetch.mock.calls.map(([, init]) => init?.method ?? "GET")).toEqual(["GET", "GET"]);
    }
  });

  it("arquivo ausente é null, nas duas formas do Storage; falha lança sem mostrar a chave", async () => {
    const rota = "GET /storage/v1/object/authenticated/provas/a";
    expect(await abrir({ [rota]: () => Response.json({}, { status: 404 }) }).guarda.ler("a")).toBeNull();
    expect(await abrir({ [rota]: () => Response.json({ statusCode: "404" }, { status: 400 }) }).guarda.ler("a")).toBeNull();
    await expect(abrir({ [rota]: () => new Response("chave-de-teste", { status: 500 }) }).guarda.ler("a")).rejects.toThrow(/^O arquivo de prova não foi lido \(HTTP 500\)\.$/);
    await expect(abrir({ ...privado, "POST /storage/v1/object/provas/a": () => new Response("x", { status: 413 }) }).guarda.salvar("a", new Uint8Array([1]), "x/y")).rejects.toThrow("HTTP 413");
    expect(() => criarGuardaSupabase({ endereco: "http://exemplo", chave: "c", bucket: "b" })).toThrow("https");
  });
});
