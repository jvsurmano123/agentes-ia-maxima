import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";
import {
  ConfiguracaoEnvioEntradaSchema,
  ConfiguracaoEnvioRespostaSchema,
  ConfiguracaoLiberacaoRespostaSchema,
  ConfirmacaoMudancaRespostaSchema,
  DecidirLiberacaoSchema,
  DestinatariosRespostaSchema,
  EnviosRespostaSchema,
  ExcecoesRespostaSchema,
  LiberacaoDetalheSchema,
  LiberacoesRespostaSchema,
  MudancaResumoSchema,
  NovaMudancaSchema,
  VolumeRespostaSchema,
} from "@maxima/shared-types";
import { ORG, dados, uuid } from "../../prova/saa-257-dados.mjs";
import { LARGURAS, roteiro } from "../../prova/saa-257-roteiro.mjs";
import * as proxy from "../app/api/studio/[...path]/route";
import TelasVermelhasPage from "../app/telas-vermelhas/page";
import { categoriaEvento } from "../lib/auditoria";
import { createApiClient } from "../lib/api";
import type { FetchLike, StudioResult } from "../lib/types";

const RAIZ = `/api/admin/organizacoes/${ORG}`;
const d = dados(new Date("2026-12-21T15:00:00.000Z"));
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });

type Cliente = ReturnType<typeof createApiClient>;
function cliente(responder: () => Response) {
  const mock = vi.fn(async (_url: string, _init?: RequestInit) => responder());
  return { mock, client: createApiClient({ baseUrl: "http://mastra.local", adminToken: "t", fetchImpl: mock as unknown as FetchLike }) };
}

const responsavel = { usuarioId: uuid(101), justificativa: "Trocou de aparelho." };
const LEITURAS: Array<[string, (c: Cliente) => Promise<StudioResult<unknown>>, unknown]> = [
  ["/liberacoes", (c) => c.listLiberacoes(ORG), d.lista(true)],
  [`/liberacoes/${uuid(1)}`, (c) => c.getLiberacao(ORG, uuid(1)), d.detalhe(1, true)],
  ["/liberacao/configuracao", (c) => c.getConfiguracaoLiberacao(ORG), d.configuracaoLiberacao(true)],
  ["/mudancas", (c) => c.listMudancas(ORG), { mudancas: d.mudancas }],
  ["/envios?aba=incertos", (c) => c.listEnviosIncertos(ORG), { envios: d.envios }],
  ["/envios?aba=sem_destino", (c) => c.listEnviosSemDestino(ORG), { excecoes: d.excecoes }],
  ["/envios/volume", (c) => c.getVolumeEnvios(ORG), d.volume(true)],
  ["/envio/configuracao", (c) => c.getConfiguracaoEnvio(ORG), d.configuracaoEnvio("registrar")],
  [`/agendamentos/${uuid(501)}/destinatarios`, (c) => c.destinatariosAgendamento(ORG, uuid(501)), d.destinatarios(true)],
];
const ESCRITAS: Array<["POST" | "PUT", string, (c: Cliente) => Promise<StudioResult<unknown>>, unknown]> = [
  ["POST", `/liberacoes/${uuid(1)}/decidir`, (c) => c.decidirLiberacao(ORG, uuid(1), { decisao: "rejeitada", justificativa: "Preço errado." }), { decisao: "rejeitada", justificativa: "Preço errado." }],
  ["POST", `/liberacoes/${uuid(1)}/reenviar-aviso`, (c) => c.reenviarAvisoLiberacao(ORG, uuid(1)), undefined],
  ["PUT", "/liberacao/chave", (c) => c.mudarChaveLiberacao(ORG, true), { ligada: true }],
  ["PUT", "/envio/configuracao", (c) => c.mudarConfiguracaoEnvio(ORG, { horario: null }), { horario: null }],
  ["POST", "/mudancas", (c) => c.proporMudanca(ORG, { tipo: "telefone", telefoneNovo: "5500000000199", ...responsavel }), { tipo: "telefone", telefoneNovo: "5500000000199", ...responsavel }],
  ["POST", `/mudancas/${uuid(201)}/confirmar`, (c) => c.confirmarMudanca(ORG, uuid(201)), undefined],
  ["POST", `/mudancas/${uuid(201)}/cancelar`, (c) => c.cancelarMudanca(ORG, uuid(201)), undefined],
];

describe("API das telas novas", () => {
  it("cada leitura usa a rota do contrato e aceita a resposta certa", async () => {
    for (const [caminho, chamar, corpo] of LEITURAS) {
      const { client, mock } = cliente(() => json(corpo));
      const resposta = await chamar(client);
      expect(mock.mock.calls[0]![0], caminho).toBe(`http://mastra.local${RAIZ}${caminho}`);
      expect(resposta, caminho).toMatchObject({ ok: true, source: "live" });
    }
  });

  it("resposta fora do contrato, erro ou queda nunca vira dado de demonstração", async () => {
    for (const [caminho, chamar] of LEITURAS) {
      for (const responder of [() => json({ qualquer: 1 }), () => json({ error: "X", mensagem: "Falhou." }, 500), () => { throw new TypeError("fetch failed"); }]) {
        const { client } = cliente(responder as () => Response);
        expect((await chamar(client)).ok, caminho).toBe(false);
      }
    }
  });

  it("cada escrita usa método, rota e corpo do contrato", async () => {
    for (const [metodo, caminho, chamar, corpo] of ESCRITAS) {
      const { client, mock } = cliente(() => json(caminho.endsWith("/confirmar") ? d.confirmacao : { ok: true }));
      expect((await chamar(client)).ok, caminho).toBe(true);
      const [url, init] = mock.mock.calls[0]!;
      expect([init?.method, url], caminho).toEqual([metodo, `http://mastra.local${RAIZ}${caminho}`]);
      expect(init?.body ? JSON.parse(String(init.body)) : undefined, caminho).toEqual(corpo);
    }
    expect(DecidirLiberacaoSchema.safeParse(ESCRITAS[0]![3]).success).toBe(true);
    expect(ConfiguracaoEnvioEntradaSchema.safeParse(ESCRITAS[3]![3]).success).toBe(true);
    expect(NovaMudancaSchema.safeParse(ESCRITAS[4]![3]).success).toBe(true);
  });

  it("409 ao ligar traz os impedimentos do servidor", async () => {
    const { client } = cliente(() => json({ error: "CONFLITO", mensagem: "Ainda não dá para ligar.", impedimentos: ["Falta a segunda pessoa."] }, 409));
    const resposta = await client.mudarChaveLiberacao(ORG, true);
    expect(resposta).toMatchObject({ ok: false, error: { status: 409, mensagem: "Ainda não dá para ligar.", issues: [{ message: "Falta a segunda pessoa." }] } });
  });

  it("código de posse vem só da confirmação e exige o contrato inteiro", async () => {
    const certo = await cliente(() => json(d.confirmacao)).client.confirmarMudanca(ORG, uuid(201));
    expect(certo).toMatchObject({ ok: true, data: { codigoDePosse: "EXEMPLO-000", pedidosCaidos: 1 } });
    expect((await cliente(() => json({ ok: true })).client.confirmarMudanca(ORG, uuid(201))).ok).toBe(false);
  });
});

describe("proxy /api/studio repassa as rotas novas", () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    fetchMock.mockReset().mockImplementation(async () => json({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("MASTRA_SERVER_INTERNAL_URL", "http://127.0.0.1:4999");
    vi.stubEnv("MASTRA_ADMIN_API_TOKEN", "token-de-teste");
    vi.stubEnv("ADMIN_WEB_AUTH_DISABLED", "true");
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("GET, POST e PUT chegam com método, caminho, query e corpo", async () => {
    const todas = [...LEITURAS.map(([caminho]) => ["GET", caminho, undefined] as const), ...ESCRITAS.map(([metodo, caminho, , corpo]) => [metodo, caminho, corpo] as const)];
    for (const [metodo, caminho, corpo] of todas) {
      fetchMock.mockClear();
      const nextUrl = new URL(`http://127.0.0.1:3001/api/studio${RAIZ}${caminho}`);
      const texto = corpo ? JSON.stringify(corpo) : "";
      const pedido = { method: metodo, headers: new Headers({ "content-type": "application/json", origin: nextUrl.origin, host: nextUrl.host, "sec-fetch-site": "same-origin" }), nextUrl, text: async () => texto } as unknown as NextRequest;
      const path = nextUrl.pathname.replace("/api/studio/", "").split("/");
      const resposta = await proxy[metodo](pedido, { params: Promise.resolve({ path }) });
      expect(resposta.status, `${metodo} ${caminho}`).toBe(200);
      const [destino, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect([init.method, String(destino)]).toEqual([metodo, `http://127.0.0.1:4999${RAIZ}${caminho}`]);
      if (corpo) expect(JSON.parse(String(init.body))).toEqual(corpo);
    }
  });
});

describe("endereço antigo e auditoria", () => {
  const destino = async (params: Record<string, string>) => {
    const erro = await TelasVermelhasPage({ searchParams: Promise.resolve(params) }).then(() => null, (e: { digest?: string }) => e);
    return erro?.digest?.split(";")[2];
  };
  it("/telas-vermelhas leva ao mesmo pedido em /liberacoes", async () => {
    expect(await destino({ id: uuid(1) })).toBe(`/liberacoes?id=${uuid(1)}`);
    expect(await destino({ tela: uuid(1), org: ORG })).toBe(`/liberacoes?id=${uuid(1)}&org=${ORG}`);
    expect(await destino({})).toBe("/liberacoes");
  });
  it("eventos novos têm categoria própria", () => {
    expect(["liberacao.negada", "liberacao.executada", "porteiro.bloqueado", "tela_vermelha.aberta"].map(categoriaEvento)).toEqual(["liberacao", "liberacao", "porteiro", "tela_vermelha"]);
  });
});

describe("prova: dados falsos e roteiro de capturas", () => {
  it("os dados seguem os contratos e não trazem telefone inteiro nas telas novas", () => {
    for (const ligada of [true, false]) {
      LiberacoesRespostaSchema.parse(d.lista(ligada));
      for (let n = 1; n <= 11; n += 1) LiberacaoDetalheSchema.parse(d.detalhe(n, ligada));
      ConfiguracaoLiberacaoRespostaSchema.parse(d.configuracaoLiberacao(ligada));
      VolumeRespostaSchema.parse(d.volume(ligada));
      DestinatariosRespostaSchema.parse(d.destinatarios(ligada));
    }
    ConfiguracaoEnvioRespostaSchema.parse(d.configuracaoEnvio("aplicar"));
    for (const mudanca of d.mudancas) MudancaResumoSchema.parse(mudanca);
    ConfirmacaoMudancaRespostaSchema.parse(d.confirmacao);
    EnviosRespostaSchema.parse({ envios: [...d.envios, ...d.recentes] });
    ExcecoesRespostaSchema.parse({ excecoes: d.excecoes });
    expect(JSON.stringify([d.lista(true), d.mudancas, d.confirmacao, d.envios, d.volume(true)])).not.toMatch(/\d{10,}(?!["\d-])/);
    for (const { telefoneWhatsapp } of d.usuarios) expect(telefoneWhatsapp).toMatch(/^(55000\d+)?$/);
  });
  it("cada cena tem nome único, URL e respostas; 390 e 1280", () => {
    const cenas = roteiro(new Date("2026-12-21T15:00:00.000Z"));
    expect(new Set(cenas.map((cena) => cena.nome)).size).toBe(cenas.length);
    for (const cena of cenas) {
      expect(cena.url.startsWith("/"), cena.nome).toBe(true);
      for (const chave of Object.keys(cena.respostas)) expect(chave, cena.nome).toMatch(/^(GET|POST|PUT) \//);
    }
    expect(LARGURAS).toEqual([390, 1280]);
  });
});
