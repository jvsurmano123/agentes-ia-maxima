/**
 * Playground por operador e Organização (ADR-0023): memória da conversa de teste, conversa salva sem
 * resposta, Papel recortado por Unidade e origem da Tela Vermelha. E o que fica na auditoria (ADR-0022).
 */
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InMemoryGovernanceStore } from "@maxima/governance-db";
import type { InboundChannelMessage, NivelPermissao } from "@maxima/shared-types";
import { textoDoErro } from "../env.js";
import { resolveMemoryScope } from "../memory/memory.js";
import type { ModelResolver } from "../models/model-resolver.js";
import { createScriptedModel, type ScriptedCall } from "../models/scripted-model.js";
import { erroSeguro } from "../scheduler/cron-dispatcher.js";
import { criarInstancia, criarOperador, novoStore, pedir, semearOrganizacoes, type Instancia } from "./autorizacao-harness.js";

/** Pessoas da semente (dados fictícios). */
const MARCELO = "5562999990001"; // Máxima N4
const RENAN = "5562999990002"; // Máxima N2, recortado pela sede; Carteira: Água Chapada e Santa Luzia (N2)
const VITOR = "5527999990010"; // Água Chapada N4
const OPERACAO = "5527999990011"; // Água Chapada N1
const GRUPO_AGUA = "5527999990010-1700000000@g.us";
const PEDIDO = "Como está o consumo do trato no confinamento do lote 7?";
const CONVERSA_NORMAL = "Bom dia, o que eu te falei antes?";

let store: InMemoryGovernanceStore;
let h: Instancia;
let orgs: { maxima: string; agua: string; luzia: string };
let chamadas: ScriptedCall[];
let modelResolver: ModelResolver;
let responder: () => string;

beforeEach(async () => {
  store = novoStore();
  chamadas = [];
  responder = () => "Tudo certo por aqui.";
  const modelo = createScriptedModel({
    modelId: "anthropic/claude-scripted",
    respond: (call) => {
      chamadas.push(call);
      return { text: responder() };
    },
  });
  modelResolver = {
    resolve: () => modelo.model as ReturnType<ModelResolver["resolve"]>,
    describe: ({ role }) => (role === "auditor" ? { modelId: "google/x", family: "google" } : { modelId: "anthropic/x", family: "anthropic" }),
  };
  h = await criarInstancia(store, { modelResolver, enableMemory: true });
  orgs = await semearOrganizacoes(h, store);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await h.runtime.stop();
});

const simular = async (login: string, corpo: Record<string, unknown>) => {
  chamadas.length = 0;
  const r = await pedir(h.app, login, "POST", "/api/chat/simulate", { senderPhone: RENAN, ...corpo });
  return { ...r, modelo: JSON.stringify(chamadas) };
};
const tirarCarteira = async (operadorId: string, organizationId: string) => {
  const c = (await store.listCarteirasDaOrg(orgs.maxima)).find((x) => x.usuarioId === operadorId && x.targetOrganizationId === organizationId)!;
  await store.deleteCarteira(orgs.maxima, c.id);
};
/** Operador da Máxima cujo Papel vale só numa Unidade (como o Consultor da semente). */
async function operadorRecortado(nivel: NivelPermissao, carteira: Readonly<Record<string, NivelPermissao>>) {
  const operador = await criarOperador(store, orgs.maxima, 0, carteira);
  const [unidade] = await store.listUnidades(orgs.maxima);
  const papel = await store.createPapel(orgs.maxima, { nome: `Recortado ${operador.id.slice(0, 8)}`, nivelPermissao: nivel, unidadeIds: [unidade!.id] });
  await store.atribuirPapel(orgs.maxima, operador.id, papel.id);
  return operador;
}
const mensagem = (text: string, extra: Partial<InboundChannelMessage> = {}): InboundChannelMessage => ({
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
  ...extra,
});

describe("Memória do Playground", () => {
  it.each([
    ["conversa normal", "Bom dia, anote: o apelido do gerente é MARCA-77", CONVERSA_NORMAL],
    ["Workflow Crítico", "Como está o consumo do trato no confinamento do lote MARCA-77?", PEDIDO],
  ])("%s: é de um operador e de uma Organização, com qualquer id recebido", async (_, anotar, perguntar) => {
    const a = await criarOperador(store, orgs.maxima, 4, { [orgs.agua]: 4, [orgs.luzia]: 4 });
    const b = await criarOperador(store, orgs.maxima, 2, { [orgs.agua]: 2, [orgs.luzia]: 2 });
    const id = randomUUID();
    for (const sessionThreadId of [undefined, id]) {
      const conversa = sessionThreadId ? { sessionThreadId } : {};
      const r = await simular(a.login, { targetOrganizationId: orgs.luzia, text: anotar, ...conversa });
      expect(r).toMatchObject({ status: 200, body: { effectiveOrganizationId: orgs.luzia } });
      expect(r.modelo).toContain("MARCA-77");
      // O mesmo operador continua a conversa na mesma Organização...
      expect((await simular(a.login, { targetOrganizationId: orgs.luzia, text: perguntar, ...conversa })).modelo).toContain("MARCA-77");
      // ...e começa sem memória ao trocar de Organização.
      expect((await simular(a.login, { targetOrganizationId: orgs.agua, text: perguntar, ...conversa })).modelo).not.toContain("MARCA-77");
    }
    for (const sessionThreadId of [id, `playground-${a.id}`, `${a.id}:${id}`, `${a.id}:sem-conversa`, undefined]) {
      for (const targetOrganizationId of [orgs.agua, orgs.luzia]) {
        const r = await simular(b.login, { targetOrganizationId, text: perguntar, ...(sessionThreadId ? { sessionThreadId } : {}) });
        expect(r.status).toBe(200);
        expect(chamadas.length).toBeGreaterThan(0);
        expect(r.modelo).not.toContain("MARCA-77");
      }
    }
  });

  it("sem a Carteira, a mesma conversa não traz o que veio da Organização", async () => {
    const a = await criarOperador(store, orgs.maxima, 2, { [orgs.agua]: 2, [orgs.luzia]: 2 });
    const sessionThreadId = randomUUID();
    await simular(a.login, { sessionThreadId, targetOrganizationId: orgs.luzia, text: "Bom dia, anote: o apelido do gerente é MARCA-88" });
    await tirarCarteira(a.id, orgs.luzia);
    const r = await simular(a.login, { sessionThreadId, targetOrganizationId: orgs.agua, text: CONVERSA_NORMAL });
    expect(r.status).toBe(200);
    expect(r.modelo).not.toContain("MARCA-88");
    expect((await simular(a.login, { sessionThreadId, targetOrganizationId: orgs.luzia, text: CONVERSA_NORMAL })).status).toBe(403);
  });

  it("no WhatsApp continua a mesma de antes, por pessoa", async () => {
    const ctx = { organizationId: "org", targetOrganizationId: "alvo", userId: "u", channelType: "whatsapp_dm", groupId: null } as const;
    expect(resolveMemoryScope(ctx)).toEqual({ escopo: "pessoa", resource: "org:u", thread: "pessoa:org:u" });
    await h.runtime.handleInboundMessage(mensagem("Bom dia, anote: o apelido do gerente é MARCA-99", { chatId: `${VITOR}@s.whatsapp.net`, senderPhone: VITOR }));
    chamadas.length = 0;
    await h.runtime.handleInboundMessage(mensagem(CONVERSA_NORMAL, { chatId: `${VITOR}@s.whatsapp.net`, senderPhone: VITOR }));
    expect(JSON.stringify(chamadas)).toContain("MARCA-99");
  });
});

describe("Papel recortado por Unidade no Playground", () => {
  it("lê as próprias conversas e simula o atendimento, como no WhatsApp", async () => {
    const op = await operadorRecortado(2, { [orgs.agua]: 2 });
    expect((await pedir(h.app, op.login, "GET", `/api/chat/conversas?organizationId=${orgs.maxima}`)).status).toBe(200);
    expect((await simular(op.login, { text: CONVERSA_NORMAL })).status).toBe(200);
    expect((await simular(op.login, { text: CONVERSA_NORMAL, targetOrganizationId: orgs.agua })).status).toBe(200);
  });

  it("não alcança persona de Nível maior, Organização fora da Carteira nem número sem cadastro", async () => {
    const op = await operadorRecortado(4, { [orgs.agua]: 2 });
    const corpos = [
      { senderPhone: MARCELO },
      { senderPhone: VITOR },
      { targetOrganizationId: orgs.luzia },
      { senderPhone: "5500099998888" },
      { senderPhone: "5500099998888", isGroup: true, chatId: "120363000000000999@g.us" },
    ];
    for (const corpo of corpos) {
      expect((await simular(op.login, { text: CONVERSA_NORMAL, ...corpo })).status, JSON.stringify(corpo)).toBe(403);
      expect(chamadas).toEqual([]);
    }
    const nivel1 = await operadorRecortado(1, {});
    expect((await simular(nivel1.login, { text: CONVERSA_NORMAL })).status).toBe(403);
    expect((await pedir(h.app, nivel1.login, "GET", `/api/chat/conversas?organizationId=${orgs.maxima}`)).status).toBe(403);
  });
});

describe("Conversa salva com turno sem resposta", () => {
  const abrir = (login: string, id: string) => pedir(h.app, login, "GET", `/api/chat/conversas/${id}?organizationId=${orgs.maxima}`);

  it("interrompida, só abre para quem lê as Organizações que o turno usou", async () => {
    const a = await criarOperador(store, orgs.maxima, 2, { [orgs.agua]: 2, [orgs.luzia]: 2 });
    const id = randomUUID();
    const parar = new AbortController();
    responder = () => {
      parar.abort();
      return "Resposta que não chega.";
    };
    const res = await h.app.request("/api/chat/simulate/stream", {
      method: "POST",
      signal: parar.signal,
      headers: { authorization: "Bearer test-admin-token", "x-operator-id": a.login, "content-type": "application/json" },
      body: JSON.stringify({
        senderPhone: RENAN,
        text: CONVERSA_NORMAL,
        targetOrganizationId: orgs.luzia,
        sessionThreadId: id,
        playgroundConversa: { organizationId: orgs.maxima, alvo: "orquestrador" },
      }),
    });
    await res.text().catch(() => undefined);
    await vi.waitFor(async () => expect((await store.getConversaPlayground(orgs.maxima, a.login, id))?.turnos).toHaveLength(1));
    const [turno] = (await store.getConversaPlayground(orgs.maxima, a.login, id))!.turnos;
    expect(turno).toMatchObject({ estado: "interrompido", resposta: null });
    expect(turno!.eventos.length).toBeGreaterThan(0);

    const aberta = await abrir(a.login, id);
    expect(aberta.status).toBe(200);
    expect(aberta.body).toMatchObject({ turnos: [{ erro: { code: "INTERROMPIDO", message: expect.any(String) } }] });
    await tirarCarteira(a.id, orgs.luzia);
    expect((await abrir(a.login, id)).status).toBe(403);
  });

  it("registro antigo, com eventos e sem a Organização, só abre para quem lê todas", async () => {
    const op = await criarOperador(store, orgs.maxima, 3, { [orgs.agua]: 4, [orgs.luzia]: 4 });
    const n4 = await criarOperador(store, orgs.maxima, 4);
    const id = randomUUID();
    const turno = (eventos: unknown[]) =>
      ({ id, operadorId: op.login, turnos: [{ resposta: null, erro: { code: "ERRO_INTERNO", message: "Erro interno." }, eventos }] }) as never;
    const ler = vi.spyOn(store, "getConversaPlayground").mockResolvedValue(turno([{ t: 1, evento: { type: "start" } }]));
    expect((await abrir(op.login, id)).status).toBe(403);
    expect((await abrir(n4.login, id)).status).toBe(200);
    ler.mockResolvedValue(turno([]));
    expect((await abrir(op.login, id)).status).toBe(200);
  });
});

describe("Pedidos de Agente de todas as fazendas", () => {
  it("traz só as que o operador pode ler", async () => {
    for (const org of [orgs.agua, orgs.luzia]) {
      await store.criarPedidoAgente(org, { descricao: "Agente para escala de vaqueiros", canal: "whatsapp_dm", solicitanteTelefone: VITOR, chatId: `${VITOR}@c.us` });
    }
    const fila = async (nivel: NivelPermissao, carteira: Record<string, NivelPermissao>) => {
      const { login } = await criarOperador(store, orgs.maxima, nivel, carteira);
      const r = await pedir(h.app, login, "GET", "/api/admin/pedidos-agente");
      expect(r.status).toBe(200);
      return (r.body as unknown as { pedidos: { organizationId: string }[] }).pedidos.map((p) => p.organizationId).sort();
    };
    expect(await fila(0, {})).toEqual([]);
    expect(await fila(3, { [orgs.agua]: 1 })).toEqual([]);
    expect(await fila(0, { [orgs.agua]: 2, [orgs.luzia]: 1 })).toEqual([orgs.agua]);
    expect(await fila(4, {})).toEqual([orgs.agua, orgs.luzia].sort());
  });
});

describe("Pedido que esperou a escolha da fazenda, em outra instância", () => {
  const arquivo = (caption: string, kind: "document" | "image" = "document") =>
    mensagem(caption, {
      media: {
        kind,
        mimeType: kind === "image" ? "image/png" : "text/csv",
        filename: kind === "image" ? "foto.png" : "lote.csv",
        base64: Buffer.from("lote;kg\n7;CONTEUDO-DO-ARQUIVO").toString("base64"),
      },
    } as Partial<InboundChannelMessage>);
  /** Uma mensagem por instância: a segunda não tem nada na memória. */
  const emOutra = async (m: InboundChannelMessage) => {
    const outra = await criarInstancia(store, { modelResolver });
    chamadas.length = 0;
    try {
      const r = await outra.runtime.handleInboundMessage(m);
      return { ...r, modelo: JSON.stringify(chamadas) };
    } finally {
      await outra.runtime.stop();
    }
  };

  it("é retomado mesmo que a mensagem tenha chegado atrasada ou a conversa tenha seguido", async () => {
    const atrasada = mensagem(PEDIDO, { timestamp: new Date(Date.now() - 45 * 60_000).toISOString() });
    expect((await h.runtime.handleInboundMessage(atrasada)).status).toBe("desambiguacao");
    for (let i = 0; i < 70; i += 1) {
      await store.registrarMensagemWhatsapp(orgs.maxima, {
        sessionName: "maxima-interno",
        chatId: atrasada.chatId,
        canal: "whatsapp_dm",
        direcao: "inbound",
        texto: `Mensagem ${i}`,
        correlationId: randomUUID(),
      });
    }
    const r = await emOutra(mensagem("1"));
    expect(r.status).not.toBe("desambiguacao");
    expect(r.modelo).toContain("lote 7");
  });

  it("com a pergunta vencida, não é retomado", async () => {
    await h.runtime.handleInboundMessage(mensagem(PEDIDO));
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 31 * 60_000);
    expect((await emOutra(mensagem("1"))).modelo).not.toContain("lote 7");
  });

  it.each(["document", "image"] as const)("com arquivo (%s), pede o arquivo de novo e aceita o reenvio com o nome na legenda", async (kind) => {
    expect((await h.runtime.handleInboundMessage(arquivo(PEDIDO, kind))).status).toBe("desambiguacao");
    const r = await emOutra(mensagem("1"));
    expect(r.modelo).toBe("[]");
    expect(r.resposta).toMatch(/arquivo de novo/);
    expect(r.resposta).toMatch(/legenda/);
    const fazenda = /é sobre (.+?)\. Não consegui/.exec(r.resposta)![1]!;
    const reenvio = await emOutra(arquivo(`${fazenda}: ${PEDIDO}`));
    expect(reenvio.status).not.toBe("desambiguacao");
    expect(reenvio.modelo).toContain("CONTEUDO-DO-ARQUIVO");
    // O conteúdo do arquivo não foi gravado para isso.
    const gravadas = await store.listMensagensRecentesWhatsapp(orgs.maxima, "maxima-interno", `${RENAN}@s.whatsapp.net`, { limit: 50 });
    expect(gravadas.length).toBeGreaterThan(0);
    expect(JSON.stringify(gravadas)).not.toContain("CONTEUDO-DO-ARQUIVO");
  });

  it.each(["1", "Santa Luzia"])("arquivo reenviado só com a escolha na legenda (%s) segue com o pedido original", async (legenda) => {
    await h.runtime.handleInboundMessage(arquivo(PEDIDO));
    const r = await emOutra(arquivo(legenda));
    expect(r.modelo).toContain("consumo do trato no confinamento");
    expect(r.modelo).toContain("CONTEUDO-DO-ARQUIVO");
  });

  it("sem encontrar o pedido, pede para escrever de novo", async () => {
    await h.runtime.handleInboundMessage(mensagem(PEDIDO));
    vi.spyOn(store, "findMensagemWhatsappPorCorrelationId").mockResolvedValue(null);
    const r = await emOutra(mensagem("1"));
    expect(r.resposta).toMatch(/Escreva de novo/);
    expect(r.modelo).toBe("[]");
  });

  it("na mesma instância, o arquivo segue com o pedido", async () => {
    await h.runtime.handleInboundMessage(arquivo("Bom dia, me ajuda com o consumo do trato do confinamento?", "document"));
    chamadas.length = 0;
    const r = await h.runtime.handleInboundMessage(mensagem("1"));
    expect(r.resposta).not.toMatch(/de novo/);
    expect(JSON.stringify(chamadas)).toContain("CONTEUDO-DO-ARQUIVO");
  });
});

describe("Auditoria e erros", () => {
  const soNumeros = (dados: unknown) => JSON.stringify(dados).replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "");
  const CONTATO = /(?<!\d)55\d{10,11}(?!\d)|\d{6,}(?:-\d+)?(?:@|%40|%2540)(?:g\.us|c\.us|s\.whatsapp\.net|lid)/;

  it("nenhum evento guarda telefone ou conversa inteiros", async () => {
    const n4 = await criarOperador(store, orgs.maxima, 4, { [orgs.agua]: 4, [orgs.luzia]: 4 });
    const n1 = await criarOperador(store, orgs.maxima, 0, { [orgs.agua]: 1 });
    const grupo = encodeURIComponent(GRUPO_AGUA);
    await h.runtime.handleInboundMessage(mensagem(PEDIDO));
    await h.runtime.handleInboundMessage(mensagem("1"));
    await h.runtime.handleInboundMessage(mensagem("Quero criar um agente novo para a vacinação", { chatId: `${VITOR}@s.whatsapp.net`, senderPhone: VITOR }));
    await h.runtime.handleInboundMessage(mensagem("Max, bom dia", { chatId: GRUPO_AGUA, senderPhone: OPERACAO, isGroup: true, mentionsBot: true }));
    for (const org of [orgs.maxima, orgs.agua]) {
      for (const { id } of (await store.listWhatsappConversas(org)).conversas) {
        const url = `/api/admin/organizacoes/${org}/whatsapp-conversas/${id}`;
        expect((await pedir(h.app, n4.login, "PATCH", url, { agentePausado: true })).status).toBe(200);
        await pedir(h.app, n4.login, "POST", `${url}/responder`, { texto: "Resposta" });
        await pedir(h.app, n4.login, "GET", `${url}/exportar`);
      }
    }
    for (const id of [grupo, encodeURIComponent(grupo), GRUPO_AGUA]) {
      for (const op of [n4, n1]) await pedir(h.app, op.login, "PUT", `/api/admin/whatsapp/grupos/${id}`, { organizationId: orgs.agua, todasAreas: true });
      // Login sem usuário e pedido sem operador também vão para a trilha.
      await pedir(h.app, randomUUID(), "PUT", `/api/admin/whatsapp/grupos/${id}`, {});
    }
    vi.spyOn(h.runtime.config, "env", "get").mockReturnValue("production");
    const semOperador = await h.app.request(`/api/admin/whatsapp/grupos/${grupo}`, { method: "PUT", headers: { authorization: "Bearer test-admin-token" } });
    expect(semOperador.status).toBe(401);

    const eventos = (await Promise.all(Object.values(orgs).map((o) => store.listAuditLogs(o, { limit: 1000 })))).flat();
    const tipos = new Set(eventos.map((e) => e.eventType));
    for (const tipo of ["whatsapp_conversa.atualizada", "admin.autorizacao_nivel", "auth.operador_obrigatorio", "desambiguacao.pendente"]) expect(tipos).toContain(tipo);
    expect(eventos.filter((e) => CONTATO.test(soNumeros(e))).map((e) => [e.eventType, soNumeros(e.payload)])).toEqual([]);
    const rotas = eventos.map((e) => String(e.payload.rota ?? "")).filter((r) => r.includes("/whatsapp/grupos/"));
    expect(new Set(rotas)).toEqual(new Set(["/api/admin/whatsapp/grupos/grupo:***0000"]));
  });

  it.each([
    ["22001", "value too long for type character varying(10): MARIA"],
    ["23514", 'new row for relation "x" violates check constraint: MARIA'],
    ["22007", 'invalid input syntax for type timestamp: "MARIA"'],
    ["P0001", "MARIA"],
    ["22P02", 'array literal "MARIA" is malformed'],
  ])("erro do banco %s: texto fixo e o código", (code, message) => {
    const causa = Object.assign(new Error(message), { code, detail: message });
    for (const erro of [causa, new Error("Falha ao gravar MARIA", { cause: causa }), new Error("a", { cause: new Error("b", { cause: causa }) })]) {
      expect(textoDoErro(erro)).toBe(`Falha na consulta ao banco. [SQLSTATE ${code}]`);
      expect(erroSeguro(erro)).toBe(`Falha na consulta ao banco. [SQLSTATE ${code}]`);
    }
  });
});

it("Tela Vermelha aberta num teste do Playground é marcada como teste; a do WhatsApp não", async () => {
  const op = await criarOperador(store, orgs.maxima, 4, { [orgs.agua]: 4 });
  const antes = new Set((await store.listTelasVermelhas(orgs.agua)).map((t) => t.id));
  const novas = async () => (await store.listTelasVermelhas(orgs.agua)).filter((t) => !antes.has(t.id));
  const r = await simular(op.login, { senderPhone: VITOR, text: PEDIDO });
  expect(r.body).toMatchObject({ status: "aguardando_aprovacao" });
  const [teste] = await novas();
  expect(teste!.resumo).toMatch(/^\[Teste do Playground\] /);
  expect(teste!.payloadExecutor).toMatchObject({ origem: "playground", operadorId: op.id, runId: expect.any(String) });
  antes.add(teste!.id);
  await h.runtime.handleInboundMessage(mensagem(PEDIDO, { chatId: `${VITOR}@s.whatsapp.net`, senderPhone: VITOR }));
  const [real] = await novas();
  expect(real!.resumo).not.toContain("Playground");
  expect(real!.payloadExecutor).not.toHaveProperty("origem");
});
