/** Rotas de envio do Admin (SAA-257, itens 3, 4 e 7): contrato, nível, Organização, telefone e auditoria. */
import { randomUUID } from "node:crypto";
import { GovernanceError, type GovernanceStore } from "@maxima/governance-db";
import {
  ConfiguracaoEnvioRespostaSchema,
  DestinatariosRespostaSchema,
  EnviosRespostaSchema,
  ExcecoesRespostaSchema,
  VolumeRespostaSchema,
} from "@maxima/shared-types";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { z } from "zod";
import { registerEnviosRoutes } from "../admin/envios-routes.js";
import { criarInstancia, criarOperador, novoStore, type OperadorTeste } from "./autorizacao-harness.js";
import { criarAmbiente, erroHttp, MEIO_DIA, MIN, NOITE, type AmbienteDaPorta } from "./porteiro-ambiente.js";

const STATUS: Partial<Record<GovernanceError["code"], number>> = { NAO_ENCONTRADO: 404, NIVEL_INSUFICIENTE: 403, NAO_AUTORIZADO: 401, ENTRADA_INVALIDA: 400 };

let f: AmbienteDaPorta;
let store: GovernanceStore;
let app: Hono;
let leitor: OperadorTeste;
let chefe: OperadorTeste;
let semCarteira: OperadorTeste;
const excecoesDeCobranca = vi.fn();
const destinatariosDaCobranca = vi.fn();

beforeEach(async () => {
  store = novoStore();
  f = await criarAmbiente([store, store]);
  const { runtime } = await criarInstancia(store);
  leitor = await criarOperador(store, f.interna.id, 2, { [f.org.id]: 2 });
  chefe = await criarOperador(store, f.interna.id, 4);
  semCarteira = await criarOperador(store, f.interna.id, 2);
  excecoesDeCobranca.mockReset().mockResolvedValue([]);
  destinatariosDaCobranca.mockReset().mockResolvedValue([]);
  app = new Hono();
  app.onError((error, c) =>
    error instanceof GovernanceError ? c.json({ error: error.code, mensagem: error.message }, (STATUS[error.code] ?? 500) as 400) : c.json({ error: String(error) }, 500),
  );
  app.use("*", async (c, next) => {
    c.set("operadorResolvido" as never, (await runtime.agentManager.resolverOperador(c.req.header("x-operator-id") ?? null)) as never);
    await next();
  });
  registerEnviosRoutes(
    app,
    runtime,
    async (c, schema) => {
      const lido = schema.safeParse(await c.req.json().catch(() => null));
      if (!lido.success) throw new GovernanceError("ENTRADA_INVALIDA", "Corpo inválido.");
      return lido.data as never;
    },
    {
      now: () => f.relogio.agora,
      requireOrg: async (orgId) => {
        const org = await store.getOrganizacao(orgId);
        if (!org) throw new GovernanceError("NAO_ENCONTRADO", "Organização não encontrada.");
        return org;
      },
      excecoesDeCobranca,
      destinatariosDaCobranca,
    },
  );
});

const pedir = async (caminho: string, operador: OperadorTeste | null = leitor, corpo?: unknown, org = f.org.id) => {
  const res = await app.request(`/organizacoes/${org}${caminho}`, {
    method: corpo === undefined ? "GET" : "PUT",
    headers: { "content-type": "application/json", ...(operador ? { "x-operator-id": operador.login } : {}) },
    ...(corpo === undefined ? {} : { body: JSON.stringify(corpo) }),
  });
  const texto = await res.text();
  return { status: res.status, texto, body: JSON.parse(texto) as unknown };
};
const ler = async <T extends z.ZodType>(caminho: string, schema: T): Promise<z.infer<T>> => {
  const res = await pedir(caminho);
  expect(res.status, res.texto).toBe(200);
  // Identificador pode ter dez algarismos seguidos; fora dele, seria telefone.
  expect(res.texto.replace(/"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}"/g, '""')).not.toMatch(/\d{10,}/);
  return schema.parse(res.body);
};
const semMascara = (texto: string) => expect(texto).not.toMatch(/55000\d{8}/);

describe("mensagens", () => {
  it("mostra cada situação em palavras, com a confirmação do provedor à parte", async () => {
    await f.aplicar();
    const enviado = await f.porta.enviar(f.pedido());
    f.relogio.agora = new Date(MEIO_DIA.getTime() + MIN);
    f.driver.failNextSend(new Error("tempo esgotado"));
    await f.porta.enviar(f.pedido({ classe: "cobranca", origem: "cobranca:1" }));
    f.relogio.agora = new Date(MEIO_DIA.getTime() + 2 * MIN);
    f.driver.failNextSend(erroHttp(422));
    await f.porta.enviar(f.pedido({ classe: "cobranca", origem: "cobranca:2" }));
    f.relogio.agora = NOITE;
    await f.porta.enviar(f.pedido({ classe: "follow_up", origem: "follow_up:1" }));
    const { envios } = await ler("/envios", EnviosRespostaSchema);
    expect(envios.map(({ tipo, destinatario, situacao, motivo, confirmacao, adiadoAte }) => [tipo, destinatario, situacao, motivo, confirmacao, adiadoAte])).toEqual([
      ["Retorno combinado", "Ana", "adiado", "Fora do horário permitido", null, "2026-12-22T10:00:00.000Z"],
      ["Cobrança", "Ana", "falhou", null, null, null],
      ["Cobrança", "Ana", "incerto", null, null, null],
      ["Rotina", "Ana", "enviado", null, "sem confirmação", null],
    ]);
    const incertos = await ler("/envios?aba=incertos", EnviosRespostaSchema);
    expect(incertos.envios.map((e) => e.situacao)).toEqual(["incerto"]);

    const linha = (await store.envios.obterEnvio(f.org.id, "envioId" in enviado ? enviado.envioId! : ""))!;
    const recibo = (estado: "entregue" | "lida") => store.envios.registrarRecibo({ sessao: linha.sessao!, providerMessageId: linha.providerMessageId!, estado, em: NOITE });
    for (const [estado, situacao] of [["entregue", "entregue"], ["lida", "lido"]] as const) {
      await recibo(estado);
      expect((await ler("/envios", EnviosRespostaSchema)).envios.at(-1)).toMatchObject({ situacao, confirmacao: null });
    }
  });

  it("toda recusa da porta tem motivo em palavras, e a medição aparece como medição", async () => {
    await f.porta.enviar(f.pedido());
    expect((await ler("/envios", EnviosRespostaSchema)).envios).toMatchObject([{ situacao: "so_medido" }]);
    await f.aplicar();
    await store.envios.aplicarPreferencia(f.org.id, f.ana.id, "parar", MEIO_DIA);
    await f.porta.enviar(f.pedido());
    await f.porta.enviar(f.pedido({ destino: { tipo: "pessoa", usuarioId: randomUUID() } }));
    await f.porta.enviar(f.pedido({ destino: { tipo: "grupo", grupoId: (await f.grupo()).id }, sensivel: true }));
    const { envios } = await ler("/envios", EnviosRespostaSchema);
    expect(envios.filter((e) => e.situacao === "bloqueado").map((e) => [e.destinatario, e.motivo]).sort()).toEqual([
      ["Ana", "A pessoa pediu para parar"],
      ["Compras", "Conteúdo restrito não vai a grupo"],
      ["Pessoa fora do cadastro", "Destino fora do cadastro, sem número ou por um número de WhatsApp que não atende esta Organização"],
    ]);
  });

  it("a adiada que saiu junto mostra o fim da mensagem conjunta", async () => {
    await f.aplicar();
    f.relogio.agora = NOITE;
    await f.porta.enviar(f.pedido());
    await f.porta.enviar(f.pedido());
    f.relogio.agora = new Date("2026-12-22T10:00:00Z");
    f.driver.failNextSend(new Error("tempo esgotado"));
    await f.porta.sairAdiadas(f.org.id, () => true);
    expect((await ler("/envios", EnviosRespostaSchema)).envios.map((e) => e.situacao)).toEqual(["incerto", "incerto", "incerto"]);
  });

  it("sem destino vem da cobrança; aba desconhecida é erro", async () => {
    const excecao = { id: "x", acao: "Comprar sal", responsavel: "Zé", motivo: "sem_cadastro", subiuPara: null, em: MEIO_DIA.toISOString(), usuarioId: null };
    excecoesDeCobranca.mockResolvedValue([excecao]);
    expect(await ler("/envios?aba=sem_destino", ExcecoesRespostaSchema)).toEqual({ excecoes: [excecao] });
    expect(excecoesDeCobranca).toHaveBeenCalledWith(f.org.id);
    expect((await pedir("/envios?aba=todas")).status).toBe(400);
  });
});

it("volume: parados, silenciosas, total por pessoa e alerta, sem telefone inteiro", async () => {
  await f.aplicar();
  const bia = await f.pessoa("Bia");
  await store.envios.aplicarPreferencia(f.org.id, bia.id, "parar", MEIO_DIA);
  for (let i = 0; i < 5; i += 1) await f.porta.enviar(f.pedido());
  const volume = await ler("/envios/volume", VolumeRespostaSchema);
  const ana = { id: f.ana.id, nome: "Ana", telefoneMascarado: `***${f.ana.telefone.slice(-4)}` };
  expect(volume).toMatchObject({ recebedores: 1, emAlerta: 2, alerta: true });
  expect(volume.porPessoa).toEqual([{ pessoa: ana, quantidade: 5 }]);
  expect(volume.silenciosas).toEqual([{ pessoa: ana, quantidade: 5 }]);
  expect(volume.parados).toMatchObject([{ pessoa: { nome: "Bia" }, em: MEIO_DIA.toISOString() }]);
});

describe("configuração", () => {
  const rota = "/envio/configuracao";

  it("nasce em registrar; só o Nível 4 da Máxima muda, com o nome dele na auditoria", async () => {
    expect(await ler(rota, ConfiguracaoEnvioRespostaSchema)).toEqual({ modo: "registrar", horario: { abre: 420, fecha: 1140, fuso: "America/Sao_Paulo" }, rotinasModo: "desligado" });
    const cliente4 = await criarOperador(store, f.interna.id, 2, { [f.org.id]: 4 });
    for (const operador of [leitor, cliente4]) expect((await pedir(rota, operador, { modo: "aplicar" })).status).toBe(403);
    expect((await pedir(rota, null, { modo: "aplicar" })).status).toBe(401);
    expect((await store.envios.lerConfiguracaoEnvio(f.org.id)).modo).toBe("registrar");
    expect((await pedir(rota, chefe, { modo: "aplicar", horario: { abre: 480, fecha: 1080 } })).body).toMatchObject({ modo: "aplicar", horario: { abre: 480, fecha: 1080 } });
    expect((await pedir(rota, chefe, { horario: null })).body).toMatchObject({ modo: "aplicar", horario: { abre: 420, fecha: 1140 } });
    expect((await store.listAuditLogs(f.org.id, { eventType: "ficha.envio" })).map((l) => l.userId)).toEqual([chefe.id, chefe.id]);
  });

  it("recusa corpo vazio, campo estranho e horário invertido", async () => {
    for (const corpo of [{}, { modo: "ligado" }, { modo: "aplicar", x: 1 }, { horario: { abre: 600, fecha: 600 } }]) {
      expect((await pedir(rota, chefe, corpo)).status, JSON.stringify(corpo)).toBe(400);
    }
  });

  it("mostra o fuso errado como está no cadastro", async () => {
    await store.updateOrganizacao(f.org.id, { parametrosMetodologia: { fusoHorario: "Brasil/Fazenda" } });
    expect((await ler(rota, ConfiguracaoEnvioRespostaSchema)).horario.fuso).toBe("Brasil/Fazenda");
  });
});

describe("destinatários antes de executar", () => {
  const rotina = (payload: Record<string, unknown>, org = f.org.id) =>
    store.createAgendamento(org, { agentId: "fazenda-compras-cotacoes", cronExpr: "0 8 * * *", timezone: "America/Sao_Paulo", payload });
  const ver = async (payload: Record<string, unknown>) => ler(`/agendamentos/${(await rotina(payload)).id}/destinatarios`, DestinatariosRespostaSchema);

  it("diz quem parou e quem pausou, em cada formato de destino", async () => {
    const privado = { destino: { tipo: "privado", usuarioId: f.ana.id } };
    expect(await ver(privado)).toEqual({ total: 1, parados: [], pausados: [] });
    await store.envios.aplicarPreferencia(f.org.id, f.ana.id, "pausar", MEIO_DIA);
    expect(await ver(privado)).toMatchObject({ parados: [], pausados: [{ nome: "Ana" }] });
    await store.envios.aplicarPreferencia(f.org.id, f.ana.id, "parar", MEIO_DIA);
    expect(await ver(privado)).toMatchObject({ parados: [{ nome: "Ana" }], pausados: [] });
    expect(await ver({ destino: { tipo: "grupo_da_area" } })).toEqual({ total: 1, parados: [], pausados: [] });
    const bia = await f.pessoa("Bia");
    destinatariosDaCobranca.mockResolvedValue([{ id: f.ana.id, organizationId: f.org.id }, { id: bia.id, organizationId: f.org.id }]);
    expect(await ver({ rotina: "cobranca_plano_acao" })).toMatchObject({ total: 2, parados: [{ nome: "Ana" }] });
  });

  it("rotina de outra Organização é 404", async () => {
    const deFora = await rotina({ destino: { tipo: "grupo_da_area" } }, f.outra.id);
    expect((await pedir(`/agendamentos/${deFora.id}/destinatarios`)).status).toBe(404);
    expect((await pedir(`/agendamentos/${randomUUID()}/destinatarios`)).status).toBe(404);
  });
});

it("leitura exige Nível 2 na Organização, Organização inexistente é 404 e só a recusa é auditada", async () => {
  const rotas = ["/envios", "/envios?aba=sem_destino", "/envios/volume", "/envio/configuracao", `/agendamentos/${randomUUID()}/destinatarios`];
  for (const rota of rotas.slice(0, 4)) expect((await pedir(rota)).status, rota).toBe(200);
  expect(await store.listAuditLogs(f.org.id, { eventType: "admin.autorizacao_nivel" })).toEqual([]);
  for (const rota of rotas) {
    expect((await pedir(rota, semCarteira)).status, rota).toBe(403);
    expect((await pedir(rota, chefe, undefined, randomUUID())).status, rota).toBe(404);
  }
  expect((await pedir("/envio/configuracao", chefe, { modo: "aplicar" }, randomUUID())).status).toBe(404);
  const recusas = await store.listAuditLogs(f.org.id, { eventType: "admin.autorizacao_nivel", limit: 50 });
  expect(recusas).toHaveLength(rotas.length);
  semMascara(JSON.stringify(recusas));
});
