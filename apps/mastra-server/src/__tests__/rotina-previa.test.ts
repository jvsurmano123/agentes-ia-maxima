/** Prévia e simulação (ADR-0024, SAA-264): o caminho real, sem gravar o texto e sem agir fora do Max. */
import { InMemoryChannelDriver, InMemoryMessageQueue } from "@maxima/channel-whatsapp";
import { ToolRegistry } from "@maxima/tool-registry";
import { expect, it, vi } from "vitest";
import { createApp } from "../app.js";
import { createTestConfig } from "../config.js";
import { bootstrapOrganizations } from "../dev-seed.js";
import { createScriptedModel, type ScriptedCall } from "../models/scripted-model.js";
import { createMaximaRuntime } from "../runtime.js";
import { criarOperador, novoStore } from "./autorizacao-harness.js";

const TEXTO = "Texto unico da rotina 7f3a. Fale com 65999990000.";
/** Sem telefone: texto com dado sensível não vai a grupo, e aqui a rotina precisa chegar ao fim. */
const TEXTO_DO_DIRETOR = "Texto unico da rotina 7f3a.";
const MOTIVO = "Troca urgente do sal mineral 91cc";

/** Diretor que delega a um Especialista: com memória ligada, o Mastra grava a delegação em uma conversa. */
const DELEGACAO = { diretor: "dir-negocios-pecuaria", especialista: "fazenda-campo-rotina" };

/** Chama a rotina como a tela: "Executar agora" leva a versão que está na lista. */
async function chamarRotina(app: ReturnType<typeof createApp>, login: string, org: string, id: string, acao: string) {
  const headers = { authorization: "Bearer test-admin-token", "x-operator-id": login, "content-type": "application/json" };
  const base = `/api/admin/organizacoes/${org}/agendamentos`;
  const { agendamentos } = (await (await app.request(base, { headers })).json()) as { agendamentos: Array<{ id: string; versao: string }> };
  const corpo = acao === "executar" ? { versao: agendamentos.find((a) => a.id === id)!.versao } : {};
  return app.request(`${base}/${id}/${acao}`, { method: "POST", headers, body: JSON.stringify(corpo) });
}

async function montar(delegando = false) {
  const store = novoStore();
  const config = createTestConfig({ cronTickMs: 0 });
  const driver = new InMemoryChannelDriver({ sessions: config.waha.sessions });
  const chamadas: ScriptedCall[] = [];
  const modelo = createScriptedModel({
    modelId: "anthropic/claude-scripted",
    respond: (call) => {
      chamadas.push(call);
      const delegar = `agent-${DELEGACAO.especialista}`;
      if (delegando && call.toolNames.includes(delegar)) {
        return call.step === 0 ? { toolCalls: [{ toolName: delegar, input: { prompt: MOTIVO } }] } : { text: TEXTO_DO_DIRETOR };
      }
      if (delegando) return { text: TEXTO_DO_DIRETOR };
      return call.step === 0
        ? {
            toolCalls: [
              {
                toolName: "registrar_plano_acao",
                input: { titulo: MOTIVO, problema: MOTIVO, acoes: [{ quem: { nome: "Vitor" }, oQue: MOTIVO, quando: "2099-12-20", prioridade: "alta" }], confirmado: true },
              },
            ],
          }
        : { text: TEXTO };
    },
  });
  const runtime = await createMaximaRuntime({
    config,
    store,
    modelResolver: { resolve: () => modelo.model, describe: () => ({ modelId: "anthropic/claude-scripted", family: "anthropic" }) },
    toolRegistry: new ToolRegistry(),
    channel: { driver, queue: new InMemoryMessageQueue() },
    enableMemory: delegando,
    env: {},
  });
  await runtime.initStorage();
  await bootstrapOrganizations(runtime);
  const orgs = await store.listAllOrganizacoes();
  const org = orgs.find((o) => o.slug === "fazenda-agua-chapada")!.id;
  const { login } = await criarOperador(store, orgs.find((o) => o.tipo === "interna")!.id, 4, { [org]: 4 });
  const rotina = await store.createAgendamento(org, { agentId: delegando ? DELEGACAO.diretor : DELEGACAO.especialista, cronExpr: "0 9 * * *", payload: { nivelPermissao: 3 } });
  const app = createApp(runtime);
  const chamar = (acao: string) => chamarRotina(app, login, org, rotina.id, acao);
  /** Tudo o que o rastreio gravou. */
  const rastreio = async () => {
    await runtime.mastra.observability.getDefaultInstance()?.flush();
    const dominio = (await runtime.mastra.getStorage()!.getStore("observability"))!;
    const { spans } = await dominio.listTraces({});
    return JSON.stringify(await Promise.all(spans.map((s) => dominio.getTrace({ traceId: s.traceId }))));
  };
  /** Conversas que ficaram na memória do Mastra (sem conversa não há mensagem gravada). */
  const conversas = async () => (await (await runtime.mastra.getStorage()!.getStore("memory"))!.listThreads({ perPage: false })).threads.length;
  return { store, runtime, driver, chamadas, org, chamar, rastreio, conversas };
}

it.each(["previa", "simular"])("%s: ferramenta que grava não roda, nada sai e o texto não fica em lugar nenhum", async (acao) => {
  const consoles = (["log", "info", "warn", "error"] as const).map((n) => vi.spyOn(console, n));
  const t = await montar();
  try {
    const antes = JSON.stringify(await t.store.getOrganizacao(t.org));
    const res = await t.chamar(acao);
    const corpo = await res.text();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(JSON.parse(corpo)).toMatchObject({ ok: true });

    // A prévia mostra o texto com o telefone mascarado; a simulação, só contagens.
    expect(corpo.includes("Texto unico da rotina 7f3a")).toBe(acao === "previa");
    expect(corpo).not.toContain("65999990000");

    // O agente pediu para gravar um plano e recebeu a resposta de simulação.
    expect(t.chamadas.at(-1)!.toolResults).toMatchObject([{ toolName: "registrar_plano_acao", output: { status: "SIMULACAO" } }]);
    expect(JSON.stringify(await t.store.getOrganizacao(t.org))).toBe(antes);
    expect(t.driver.getSentMessages()).toEqual([]);

    const guardado = [
      await t.rastreio(),
      JSON.stringify(await t.store.listAuditLogs(t.org, { limit: 500 })),
      JSON.stringify(await t.store.listWhatsappConversas(t.org)),
      consoles.flatMap((c) => c.mock.calls).join("\n"),
    ].join("\n");
    expect(guardado).not.toContain("7f3a");
    expect(guardado).not.toContain("91cc");
  } finally {
    vi.restoreAllMocks();
    await t.runtime.stop();
  }
});

it.each([
  ["previa", 0],
  ["simular", 0],
  ["executar", 1],
])("Diretor que delega, com memória ligada: %s deixa %i conversa(s) gravada(s)", async (acao, grava) => {
  const t = await montar(true);
  try {
    expect(await (await t.chamar(acao)).json()).toMatchObject({ ok: true });
    // Orquestrou de verdade: o Especialista foi chamado com o texto da delegação.
    expect(t.chamadas.some((c) => c.lastUserText.includes(MOTIVO))).toBe(true);
    expect(await t.conversas()).toBe(grava);
  } finally {
    await t.runtime.stop();
  }
});

it("controle: a execução de verdade deixa o rastreio completo", async () => {
  const t = await montar();
  try {
    expect((await t.chamar("executar")).status).toBe(200);
    expect(await t.rastreio()).toContain("7f3a");
  } finally {
    await t.runtime.stop();
  }
});

/** Prévia e simulação com o que a Organização conectou: ler é de verdade, gravar não. */
const DADO_LIDO = "Lote unico 5d2e";
const PROPOSTA = {
  agent: { id: "fazenda-teste-novo", nome: "Agente novo", descricao: "Agente proposto no teste", front: "interna", parentDirectorId: "dir-negocios-pecuaria" },
  skill: { frontmatter: {}, instructions: "Passo a passo" },
};
async function montarComFerramentas() {
  const store = novoStore();
  const config = createTestConfig({ cronTickMs: 0 });
  const driver = new InMemoryChannelDriver({ sessions: config.waha.sessions });
  const chamadas: ScriptedCall[] = [];
  const modelo = createScriptedModel({
    modelId: "anthropic/claude-scripted",
    respond: (call) => {
      chamadas.push(call);
      if (call.step > 0) return { text: "Leitura feita." };
      if (call.toolNames.includes("propor_agente_sandbox")) return { toolCalls: [{ toolName: "propor_agente_sandbox", input: PROPOSTA }] };
      return {
        toolCalls: [
          { toolName: "fonte_tratos", input: { curral: "C3" } },
          { toolName: "fonte_pedidos", input: { toneladas: 10 } },
        ],
      };
    },
  });
  /** Pedidos que chegariam às ferramentas externas. */
  const pedidos: string[] = [];
  const fetch = async (url: string | URL, init?: RequestInit) => {
    pedidos.push(`${init?.method ?? "GET"} ${new URL(String(url)).pathname}`);
    return Response.json({ lote: DADO_LIDO });
  };
  const runtime = await createMaximaRuntime({
    config,
    store,
    modelResolver: { resolve: () => modelo.model, describe: () => ({ modelId: "anthropic/claude-scripted", family: "anthropic" }) },
    toolRegistry: new ToolRegistry({ fetch }),
    channel: { driver, queue: new InMemoryMessageQueue() },
    enableMemory: false,
    enableObservability: false,
    env: {},
  });
  await bootstrapOrganizations(runtime);
  const orgs = await store.listAllOrganizacoes();
  const fazenda = orgs.find((o) => o.slug === "fazenda-agua-chapada")!.id;
  const interna = orgs.find((o) => o.tipo === "interna")!.id;
  const { login } = await criarOperador(store, interna, 4, { [fazenda]: 4 });
  const externa = { agentId: DELEGACAO.especialista, tipo: "rest_api" as const };
  await store.createConcessao(fazenda, {
    ...externa,
    toolKey: "fonte_tratos",
    nome: "Fonte de tratos",
    modo: "leitura",
    capabilities: ["fonte_tratos"],
    config: { baseUrl: "https://fonte.test/api", description: "Consulta os tratos", method: "GET", path: "/tratos", params: { curral: { type: "string" } }, camposDoModelo: ["curral"] },
  });
  await store.createConcessao(fazenda, {
    ...externa,
    toolKey: "fonte_pedidos",
    nome: "Fonte de pedidos",
    modo: "escrita_hitl",
    capabilities: ["fonte_pedidos"],
    config: {
      baseUrl: "https://fonte.test/api",
      description: "Confirma um pedido",
      method: "POST",
      path: "/pedidos",
      acaoIrreversivel: "confirmacao_pedido_b2b",
      params: { toneladas: { type: "number", required: true } },
    },
  });
  const app = createApp(runtime);
  const rodar = async (org: string, agentId: string, acao: string) => {
    const sessionId = Object.keys(config.waha.sessions)[0]!;
    if (!(await store.findSessaoWahaByName(sessionId))) await store.registrarSessaoWaha(interna, { sessionName: sessionId, riskProfile: "internal" });
    const telefone = org === interna ? "5565900000101" : "5565900000100";
    await store.createUsuario(org, { nome: "Pessoa do destino", telefoneWhatsapp: telefone });
    const payload = { nivelPermissao: 4, sessionId, chatId: `${telefone}@c.us` };
    const rotina = await store.createAgendamento(org, { agentId, cronExpr: "0 9 * * *", payload });
    return (await (await chamarRotina(app, login, org, rotina.id, acao)).json()) as unknown;
  };
  const respostaDe = (toolName: string) => chamadas.at(-1)!.toolResults.find((r) => r.toolName === toolName)?.output;
  return { store, runtime, driver, fazenda, interna, pedidos, rodar, respostaDe };
}

it.each(["previa", "simular"])("%s: a ferramenta externa de leitura roda; a de escrita não", async (acao) => {
  const t = await montarComFerramentas();
  try {
    expect(await t.rodar(t.fazenda, DELEGACAO.especialista, acao)).toMatchObject({ ok: true });
    expect(t.pedidos).toEqual(["GET /api/tratos"]);
    expect(JSON.stringify(t.respostaDe("fonte_tratos"))).toContain(DADO_LIDO);
    expect(t.respostaDe("fonte_pedidos")).toMatchObject({ status: "SIMULACAO" });
    expect(t.driver.getSentMessages()).toEqual([]);
  } finally {
    await t.runtime.stop();
  }
});

it("controle: na execução de verdade, a escrita externa chega à trava de aprovação", async () => {
  const t = await montarComFerramentas();
  try {
    await t.rodar(t.fazenda, DELEGACAO.especialista, "executar");
    expect(t.pedidos).toEqual(["GET /api/tratos"]);
    expect(t.respostaDe("fonte_pedidos")).toBeDefined();
    expect(t.respostaDe("fonte_pedidos")).not.toMatchObject({ status: "SIMULACAO" });
  } finally {
    await t.runtime.stop();
  }
});

it.each(["previa", "simular"])("%s: a ferramenta do Arquiteto não cria proposta", async (acao) => {
  const t = await montarComFerramentas();
  try {
    expect(await t.rodar(t.interna, "arquiteto-agentes", acao)).toMatchObject({ ok: true });
    expect(t.respostaDe("propor_agente_sandbox")).toMatchObject({ status: "SIMULACAO" });
  } finally {
    await t.runtime.stop();
  }
});
