/**
 * Playground e registros: o turno exige o Nível do operador na Organização que o próprio turno resolve
 * (ADR-0023), o que ele grava diz a origem, e a auditoria guarda referência em vez de conversa.
 */
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InMemoryGovernanceStore } from "@maxima/governance-db";
import type { InboundChannelMessage } from "@maxima/shared-types";
import { redactSecrets, textoDoErro } from "../env.js";
import type { ModelResolver } from "../models/model-resolver.js";
import { createScriptedModel, type ScriptedCall } from "../models/scripted-model.js";
import { criarInstancia, criarOperador, novoStore, pedir, semearOrganizacoes, type Instancia } from "./autorizacao-harness.js";

/** Pessoas da semente (dados fictícios). */
const MARCELO = "5562999990001"; // Máxima N4; Carteira: Água Chapada e Santa Luzia (N4)
const RENAN = "5562999990002"; // Máxima N2; Carteira: as duas (N2)
const VITOR = "5527999990010"; // Água Chapada N4
const OPERACAO = "5527999990011"; // Água Chapada N1
const GRUPO_AGUA = "5527999990010-1700000000@g.us";
const PEDIDO = "Como está o consumo do trato no confinamento do lote 7?";

let store: InMemoryGovernanceStore;
let h: Instancia;
let orgs: { maxima: string; agua: string; luzia: string };
let chamadas: ScriptedCall[];
let modelResolver: ModelResolver;

beforeEach(async () => {
  store = novoStore();
  chamadas = [];
  const modelo = createScriptedModel({
    modelId: "anthropic/claude-scripted",
    respond: (call) => {
      chamadas.push(call);
      return { text: "Tudo certo por aqui." };
    },
  });
  modelResolver = {
    resolve: () => modelo.model as ReturnType<ModelResolver["resolve"]>,
    describe: ({ role }) => (role === "auditor" ? { modelId: "google/x", family: "google" } : { modelId: "anthropic/x", family: "anthropic" }),
  };
  h = await criarInstancia(store, { modelResolver });
  orgs = await semearOrganizacoes(h, store);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await h.runtime.stop();
});

const todaAuditoria = async () =>
  (await Promise.all(Object.values(orgs).map((o) => store.listAuditLogs(o, { limit: 1000 })))).flat();
const simular = (login: string, corpo: Record<string, unknown>, rota = "/api/chat/simulate") =>
  pedir(h.app, login, "POST", rota, { text: PEDIDO, ...corpo });

/** Recusado antes de rodar: nenhum modelo chamado e, na auditoria, só a decisão de Nível. */
async function esperarRecusa(login: string, corpo: Record<string, unknown>, organizationId: string, nivelExigido: number) {
  const antes = new Set((await todaAuditoria()).map((a) => a.id));
  const r = await simular(login, corpo);
  expect(r, JSON.stringify(r.body)).toMatchObject({ status: 403, body: { error: "NIVEL_INSUFICIENTE" } });
  expect(chamadas).toEqual([]);
  const novas = (await todaAuditoria()).filter((a) => !antes.has(a.id));
  // Nenhum outro evento, nem do turno: só as decisões (a da Máxima pode passar antes da recusa).
  expect(novas.filter((a) => a.eventType !== "admin.autorizacao_nivel" || a.payload.decisao === "negado")).toHaveLength(1);
  expect(novas.find((a) => a.payload.decisao === "negado")).toMatchObject({
    eventType: "admin.autorizacao_nivel",
    organizationId,
    payload: { decisao: "negado", nivelExigido, origem: "playground" },
  });
}

describe("Nível para simular uma conversa", () => {
  it("pede o Nível 2 e nunca menos que o da persona, na Organização dela", async () => {
    const semCarteira = await criarOperador(store, orgs.maxima, 3);
    await esperarRecusa(semCarteira.login, { senderPhone: OPERACAO }, orgs.agua, 2);
    const nivel1 = await criarOperador(store, orgs.maxima, 3, { [orgs.agua]: 1 });
    await esperarRecusa(nivel1.login, { senderPhone: OPERACAO }, orgs.agua, 2);
    const nivel3 = await criarOperador(store, orgs.maxima, 3, { [orgs.agua]: 3 });
    await esperarRecusa(nivel3.login, { senderPhone: VITOR }, orgs.agua, 4);
    expect((await simular(nivel3.login, { senderPhone: OPERACAO })).status).toBe(200);
    expect(chamadas.length).toBeGreaterThan(0);
  });

  it("não muda com o que o corpo diz: conversa de outra Organização, alvo ou variação do telefone", async () => {
    const daLuzia = await criarOperador(store, orgs.maxima, 3, { [orgs.luzia]: 4 });
    const conversa = { sessionThreadId: randomUUID(), playgroundConversa: { organizationId: orgs.luzia, alvo: "orquestrador" } };
    await esperarRecusa(daLuzia.login, { senderPhone: VITOR, ...conversa }, orgs.agua, 4);
    await esperarRecusa(daLuzia.login, { senderPhone: VITOR, targetOrganizationId: orgs.luzia }, orgs.agua, 4);
    // Mesmo número sem o nono dígito.
    await esperarRecusa(daLuzia.login, { senderPhone: "552799990010" }, orgs.agua, 4);
    await esperarRecusa(daLuzia.login, { senderPhone: `+${VITOR}`, isGroup: true, chatId: GRUPO_AGUA }, orgs.agua, 4);
  });

  it("em grupo de fazenda, quem é da Máxima pede o próprio Nível nela e também o da fazenda", async () => {
    const noGrupo = { isGroup: true, chatId: GRUPO_AGUA };
    const soFazenda = await criarOperador(store, orgs.maxima, 3, { [orgs.agua]: 4 });
    await esperarRecusa(soFazenda.login, { senderPhone: MARCELO, ...noGrupo }, orgs.maxima, 4);
    const semFazenda = await criarOperador(store, orgs.maxima, 3, { [orgs.luzia]: 4 });
    await esperarRecusa(semFazenda.login, { senderPhone: RENAN, ...noGrupo }, orgs.agua, 2);
  });

  it("em grupo de fazenda, número sem cadastro pede o Nível 2 na Máxima e na fazenda do grupo", async () => {
    const semCadastro = { senderPhone: "5500099998888", isGroup: true, chatId: GRUPO_AGUA };
    const soFazenda = await criarOperador(store, orgs.maxima, 1, { [orgs.agua]: 4 });
    await esperarRecusa(soFazenda.login, semCadastro, orgs.maxima, 2);
    const soMaxima = await criarOperador(store, orgs.maxima, 3, { [orgs.luzia]: 4 });
    await esperarRecusa(soMaxima.login, semCadastro, orgs.agua, 2);
    const osDois = await criarOperador(store, orgs.maxima, 2, { [orgs.agua]: 2 });
    expect((await simular(osDois.login, semCadastro)).status).toBe(200);
  });

  it("também não salva a conversa numa Organização sem acesso", async () => {
    const daAgua = await criarOperador(store, orgs.maxima, 3, { [orgs.agua]: 4 });
    const conversa = { sessionThreadId: randomUUID(), playgroundConversa: { organizationId: orgs.luzia, alvo: "orquestrador" } };
    for (const rota of ["/api/chat/simulate", "/api/chat/simulate/stream"]) {
      expect((await simular(daAgua.login, { senderPhone: VITOR, ...conversa }, rota)).status).toBe(403);
    }
    expect(chamadas).toEqual([]);
  });

  it("número sem cadastro pede o Nível 4 da Máxima", async () => {
    const desconhecido = { senderPhone: "5500099998888" };
    const nivel3 = await criarOperador(store, orgs.maxima, 3, { [orgs.agua]: 4, [orgs.luzia]: 4 });
    await esperarRecusa(nivel3.login, desconhecido, orgs.maxima, 4);
    await esperarRecusa(nivel3.login, { ...desconhecido, isGroup: true, chatId: "120363000000000999@g.us" }, orgs.maxima, 4);
    const nivel4 = await criarOperador(store, orgs.maxima, 4);
    expect((await simular(nivel4.login, desconhecido)).status).toBe(200);
  });

  it("persona com Carteira: confere a Máxima e cada Organização escolhida, inclusive no turno seguinte", async () => {
    const soMaxima = await criarOperador(store, orgs.maxima, 2, { [orgs.agua]: 2 });
    // Escolha pelo corpo e pelo texto.
    await esperarRecusa(soMaxima.login, { senderPhone: RENAN, targetOrganizationId: orgs.luzia }, orgs.luzia, 2);
    chamadas.length = 0;
    const porTexto = await simular(soMaxima.login, { senderPhone: RENAN, text: "Na Fazenda Santa Luzia, como está o consumo do trato no confinamento?" });
    expect(porTexto.status).toBe(403);
    expect(chamadas).toEqual([]);
    // Pergunta de qual fazenda; a resposta escolhe a que o operador não alcança.
    const conversa = { senderPhone: RENAN, sessionThreadId: randomUUID() };
    const pergunta = await simular(soMaxima.login, conversa);
    expect(pergunta, JSON.stringify(pergunta.body)).toMatchObject({ status: 200, body: { status: "desambiguacao" } });
    expect((await simular(soMaxima.login, { ...conversa, text: "Fazenda Santa Luzia" })).status).toBe(403);
    expect(chamadas).toEqual([]);
    const liberada = await simular(soMaxima.login, { ...conversa, text: "Fazenda Água Chapada" });
    expect(liberada, JSON.stringify(liberada.body)).toMatchObject({ status: 200, body: { effectiveOrganizationId: orgs.agua } });

    // Alcançar a fazenda não basta para agir como alguém da Máxima acima do próprio Nível.
    const nivel3 = await criarOperador(store, orgs.maxima, 3, { [orgs.agua]: 4 });
    chamadas.length = 0;
    await esperarRecusa(nivel3.login, { senderPhone: MARCELO, targetOrganizationId: orgs.agua }, orgs.maxima, 4);
  });

  it("ao vivo, a recusa é o 403 em JSON, antes de abrir o stream", async () => {
    const semCarteira = await criarOperador(store, orgs.maxima, 3);
    const chamar = (login: string) =>
      h.app.request("/api/chat/simulate/stream", {
        method: "POST",
        headers: { authorization: "Bearer test-admin-token", "x-operator-id": login, "content-type": "application/json" },
        body: JSON.stringify({ senderPhone: OPERACAO, text: PEDIDO }),
      });
    const negado = await chamar(semCarteira.login);
    expect(negado.status).toBe(403);
    expect(negado.headers.get("content-type")).toContain("application/json");
    expect(await negado.json()).toMatchObject({ error: "NIVEL_INSUFICIENTE" });
    expect(chamadas).toEqual([]);
    const liberado = await chamar((await criarOperador(store, orgs.maxima, 0, { [orgs.agua]: 2 })).login);
    expect(liberado.status).toBe(200);
    const eventos = (await liberado.text()).trim().split("\n").map((l) => JSON.parse(l) as { type: string });
    expect(eventos.at(-1)).toMatchObject({ type: "final" });
  });

  it("sem login, em desenvolvimento, continua liberado", async () => {
    const r = await h.app.request("/api/chat/simulate", {
      method: "POST",
      headers: { authorization: "Bearer test-admin-token", "content-type": "application/json" },
      body: JSON.stringify({ senderPhone: VITOR, text: PEDIDO }),
    });
    expect(r.status).toBe(200);
  });

  it("o que o turno grava na auditoria diz que veio do Playground e quem simulou", async () => {
    const operador = await criarOperador(store, orgs.maxima, 2, { [orgs.agua]: 2 });
    const antes = new Set((await todaAuditoria()).map((a) => a.id));
    expect((await simular(operador.login, { senderPhone: OPERACAO })).status).toBe(200);
    const novas = (await todaAuditoria()).filter((a) => !antes.has(a.id));
    expect(novas.length).toBeGreaterThan(1);
    // O pedido é auditado pelo próprio store: liga-se à origem por `liberacao.teste`.
    const doTurno = novas.filter((a) => a.eventType !== "liberacao.aberta");
    for (const a of doTurno) expect(a.payload).toMatchObject({ origem: "playground", operadorId: operador.id });
    const pedidosDe = (tipo: string) => novas.filter((a) => a.eventType === tipo).map((a) => (a.payload as { pedidoId: string }).pedidoId);
    expect(pedidosDe("liberacao.teste")).toEqual(pedidosDe("liberacao.aberta"));
  });
});

describe("Pendências e registros", () => {
  const mensagem = (text: string): InboundChannelMessage => ({
    messageId: `wamid.${randomUUID()}`,
    sessionId: "maxima-interno",
    riskProfile: "internal",
    chatId: `${RENAN}@s.whatsapp.net`,
    senderPhone: RENAN,
    senderName: "Renan",
    text,
    isGroup: false,
    mentionsBot: false,
    isReplyToBot: false,
    timestamp: new Date().toISOString(),
  });

  it("a pergunta feita no WhatsApp é retomada por outra instância, e a auditoria não guarda o pedido nem o telefone", async () => {
    expect((await h.runtime.handleInboundMessage(mensagem(PEDIDO))).status).toBe("desambiguacao");
    const [pendente] = await store.listAuditLogs(orgs.maxima, { eventType: "desambiguacao.pendente" });
    expect(pendente!.payload).toMatchObject({ caracteres: PEDIDO.length });
    expect(JSON.stringify(pendente)).not.toContain(RENAN);
    expect(JSON.stringify(pendente)).not.toContain("lote 7");

    const outra = await criarInstancia(store, { modelResolver });
    try {
      // A mesma pessoa no Playground não vê nem responde essa pergunta.
      const operador = await criarOperador(store, orgs.maxima, 4, { [orgs.agua]: 4, [orgs.luzia]: 4 });
      await pedir(outra.app, operador.login, "POST", "/api/chat/simulate", { senderPhone: RENAN, text: "1", chatId: `${RENAN}@s.whatsapp.net` });
      expect(await store.listAuditLogs(orgs.maxima, { eventType: "desambiguacao.resolvida" })).toEqual([]);
      chamadas.length = 0;
      await outra.runtime.handleInboundMessage(mensagem("1"));
      expect(chamadas.some((c) => JSON.stringify(c.userTexts).includes("lote 7"))).toBe(true);
      const [resolvida] = await store.listAuditLogs(orgs.maxima, { eventType: "desambiguacao.resolvida" });
      expect(resolvida!.payload.pendingRef).toBe(pendente!.payload.pendingRef);
      expect(JSON.stringify(resolvida)).not.toContain(RENAN);
    } finally {
      await outra.runtime.stop();
    }
  });

  it("a conversa salva do Playground também é retomada por outra instância", async () => {
    const operador = await criarOperador(store, orgs.maxima, 4, { [orgs.agua]: 4, [orgs.luzia]: 4 });
    const corpo = { senderPhone: RENAN, sessionThreadId: randomUUID(), playgroundConversa: { organizationId: orgs.maxima, alvo: "orquestrador" } };
    const falar = async (i: Instancia, text: string) => {
      const r = await i.app.request("/api/chat/simulate/stream", {
        method: "POST",
        headers: { authorization: "Bearer test-admin-token", "x-operator-id": operador.login, "content-type": "application/json" },
        body: JSON.stringify({ ...corpo, text }),
      });
      return r.text();
    };
    expect(await falar(h, PEDIDO)).toContain('"desambiguacao"');
    const outra = await criarInstancia(store, { modelResolver });
    try {
      await falar(outra, "1");
      expect(chamadas.some((c) => JSON.stringify(c.userTexts).includes("lote 7"))).toBe(true);
    } finally {
      await outra.runtime.stop();
    }
  });

  it("erro do banco chega ao registro com o código e o correlationId, sem a consulta nem os valores", async () => {
    const causa = Object.assign(new Error(`invalid input syntax for type uuid: "${PEDIDO}"`), { code: "22P02" });
    const erro = new Error(`Failed query: insert into "mensagens" ("texto") values ($1)\nparams: ${PEDIDO},${RENAN}`, { cause: causa });
    expect(textoDoErro(erro)).toBe("Falha na consulta ao banco. [SQLSTATE 22P02]");
    expect(redactSecrets(causa.message)).not.toContain("lote 7");
    expect(redactSecrets('duplicate key: Key (nome)=(Maria da Silva) already exists')).not.toContain("Maria");

    const linhas: unknown[][] = [];
    for (const metodo of ["warn", "error"] as const) vi.spyOn(console, metodo).mockImplementation((...a) => void linhas.push(a));
    vi.spyOn(store, "registrarMensagemWhatsapp").mockRejectedValue(erro);
    await h.runtime.handleInboundMessage(mensagem(PEDIDO));
    const texto = linhas.flat().map(String).join("\n");
    expect(texto).toMatch(/correlationId=[0-9a-f-]{36}/);
    expect(texto).toContain("SQLSTATE 22P02");
    expect(texto).not.toContain("lote 7");
    expect(texto).not.toContain(RENAN);
  });
});

describe("Leituras que juntam Organizações", () => {
  it("a visão geral e o organograma mostram só o que o operador pode ler", async () => {
    type Visao = { grupos: { organizationId: string }[]; aguardando: unknown[] };
    const visao = async (login: string) => (await pedir(h.app, login, "GET", "/api/admin/whatsapp/visao-geral")).body as unknown as Visao;
    const semNivel = await criarOperador(store, orgs.maxima, 0);
    expect(await visao(semNivel.login)).toMatchObject({ grupos: [], aguardando: [] });
    const daAgua = await criarOperador(store, orgs.maxima, 0, { [orgs.agua]: 2 });
    expect(new Set((await visao(daAgua.login)).grupos.map((g) => g.organizationId))).toEqual(new Set([orgs.agua]));

    const ficha = async (login: string, rota: string) => JSON.stringify((await pedir(h.app, login, "GET", rota)).body);
    for (const rota of ["/api/admin/organizacoes", `/api/admin/organizacoes/${orgs.agua}`]) {
      expect(await ficha(semNivel.login, rota)).not.toContain(VITOR);
      expect(await ficha(daAgua.login, rota)).toContain(VITOR);
    }
  });

  it("a conversa salva só abre para quem lê também a Organização dos dados", async () => {
    const operador = await criarOperador(store, orgs.maxima, 4, { [orgs.agua]: 4 });
    const id = randomUUID();
    const abrir = () => pedir(h.app, operador.login, "GET", `/api/chat/conversas/${id}?organizationId=${orgs.maxima}`);
    const detalhe = { id, operadorId: operador.login, turnos: [{ resposta: { organizationId: orgs.maxima, effectiveOrganizationId: orgs.agua } }] };
    vi.spyOn(store, "getConversaPlayground").mockResolvedValue(detalhe as never);
    expect((await abrir()).status).toBe(200);
    const carteira = (await store.listCarteirasDaOrg(orgs.maxima)).find((c) => c.usuarioId === operador.id)!;
    await store.deleteCarteira(orgs.maxima, carteira.id);
    await store.updatePapel(orgs.maxima, operador.papelId, { nivelPermissao: 3 });
    expect((await abrir()).status).toBe(403);
  });
});
