/**
 * Equipes por tipo de Organização, Modelo Fazenda, governança do Studio, Carteira e Pedidos de
 * Agente (ADR-0012) — ponta a ponta pela API (Bearer) sobre o runtime REAL (InMemoryGovernanceStore
 * + modelos roteirizados rodando o loop do Mastra).
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { MastraModelConfig } from "@mastra/core/llm";
import { InMemoryChannelDriver, InMemoryMessageQueue } from "@maxima/channel-whatsapp";
import { InMemoryGovernanceStore } from "@maxima/governance-db";
import {
  AtualizarPedidoAgenteResponseSchema,
  EffectiveAgentSchema,
  ImpactoModeloSchema,
  PedidoAgenteSchema,
  PlaygroundSimulateResponseSchema,
  camposDoAjuste,
  type EffectiveAgent,
  type InboundChannelMessage,
  type ListaAgentesEfetivosResponse,
  type NivelPermissao,
  type PlaygroundSimulateResponse,
} from "@maxima/shared-types";
import { ToolRegistry } from "@maxima/tool-registry";
import { toAgentDefinition } from "../agents/dynamic-manager.js";
import { createApp } from "../app.js";
import { createTestConfig } from "../config.js";
import { getAgentDefinition } from "../hierarchy/catalog.js";
import { routeDemand } from "../hierarchy/router.js";
import { tamanhoDaEquipe } from "../hierarchy/equipes.js";
import type { ModelResolver } from "../models/model-resolver.js";
import { createScriptedModel, type ScriptedCall, type ScriptedReply } from "../models/scripted-model.js";
import { createMaximaRuntime, type MaximaRuntime } from "../runtime.js";

// ---------------------------------------------------------------------------
// Modelos roteirizados (orquestrador → Diretor → especialista)
// ---------------------------------------------------------------------------
const EXECUTOR_MODEL = "anthropic/claude-scripted";
const AUDITOR_MODEL = "google/gemini-scripted";

function resultText(output: unknown): string {
  if (typeof output === "string") return output;
  if (output && typeof output === "object" && typeof (output as { text?: unknown }).text === "string") return (output as { text: string }).text;
  return JSON.stringify(output);
}

function respondExecutor(call: ScriptedCall): ScriptedReply {
  const sys = call.system;
  const last = call.toolResults[call.toolResults.length - 1];
  const rota = /ROTA SUGERIDA: diretor=(\S+) especialista=(\S+)/.exec(sys);
  const spec = /especialista de Nível 2 "([^"]+)"/.exec(sys);
  if (spec) {
    if (!last) {
      const grant = call.toolNames.find((t) => t === "maxsync_tratos");
      if (grant) return { toolCalls: [{ toolName: grant, input: { curral: "C3" } }] };
      return { text: `[${spec[1]}] Sem fonte conectada para este dado.` };
    }
    return { text: `[${spec[1]}] Dados: ${call.toolResults.map((r) => JSON.stringify(r.output)).join(" | ")}` };
  }
  const dir = /Diretor de Nível 1 "([^"]+)"/.exec(sys);
  if (dir) {
    if (last) return { text: resultText(last.output) };
    const alvo = rota && call.toolNames.includes(`agent-${rota[2]}`) ? `agent-${rota[2]}` : null;
    return alvo ? { toolCalls: [{ toolName: alvo, input: { prompt: call.lastUserText } }] } : { text: "Sem especialista para esta demanda." };
  }
  if (sys.includes("Você é o `orquestrador`")) {
    if (last) return { text: resultText(last.output) };
    if (rota && call.toolNames.includes(`agent-${rota[1]}`)) {
      return { toolCalls: [{ toolName: `agent-${rota[1]}`, input: { prompt: call.lastUserText } }] };
    }
    return { text: "Pode detalhar melhor a sua demanda?" };
  }
  return { text: "ok" };
}

function createScriptedResolver() {
  const executor = createScriptedModel({ modelId: EXECUTOR_MODEL, respond: respondExecutor });
  const auditor = createScriptedModel({
    modelId: AUDITOR_MODEL,
    respond: () => ({ text: '{"veredito":"APROVADO","divergencias":[],"parecer":"ok"}' }),
  });
  const modelos = new Map<string, MastraModelConfig>([
    ["executor", executor.model],
    ["auditor", auditor.model],
  ]);
  const resolver: ModelResolver = {
    resolve: ({ role }) => modelos.get(role === "auditor" ? "auditor" : "executor") as ReturnType<ModelResolver["resolve"]>,
    describe: ({ role }) => (role === "auditor" ? { modelId: AUDITOR_MODEL, family: "google" } : { modelId: EXECUTOR_MODEL, family: "anthropic" }),
  };
  return { resolver, executor };
}

// ---------------------------------------------------------------------------
// Fixture
// ---------------------------------------------------------------------------
const PHONES = {
  marcelo: "5562999990001", // Máxima — Diretoria (N4), Carteira N4: Água Chapada + Santa Luzia
  renan: "5562999990002", // Máxima — Consultor (N2), Carteira N2: Água Chapada + Santa Luzia
  vitor: "5527999990010", // Água Chapada — Produtor (N4)
};
/** Logins do Supabase vinculados (operador do Admin). */
const LOGIN = {
  marcelo: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  renan: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  vitor: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
};

interface Fixture {
  maxima: string;
  agua: string;
  luzia: string;
  users: Record<keyof typeof PHONES, string>;
}

async function seed(store: InMemoryGovernanceStore): Promise<Fixture> {
  const maxima = await store.createOrganizacao({ slug: "maxima", nome: "Máxima Agronegócios", tipo: "interna" });
  const agua = await store.createOrganizacao({ slug: "agua-chapada", nome: "Fazenda Água Chapada", tipo: "cliente" });
  const luzia = await store.createOrganizacao({ slug: "santa-luzia", nome: "Fazenda Santa Luzia", tipo: "cliente" });
  const papel = async (org: string, nome: string, nivel: NivelPermissao) => (await store.createPapel(org, { nome, nivelPermissao: nivel })).id;
  const pessoa = async (org: string, nome: string, phone: string, papelId: string, login: string) => {
    const u = await store.createUsuario(org, { nome, telefoneWhatsapp: phone });
    await store.atribuirPapel(org, u.id, papelId);
    await store.updateUsuario(org, u.id, { authUserId: login });
    return u.id;
  };
  const marcelo = await pessoa(maxima.id, "Marcelo (Diretoria Máxima)", PHONES.marcelo, await papel(maxima.id, "Diretor", 4), LOGIN.marcelo);
  const renan = await pessoa(maxima.id, "Renan (Consultor Máxima)", PHONES.renan, await papel(maxima.id, "Consultor", 2), LOGIN.renan);
  const vitor = await pessoa(agua.id, "Vitor (Produtor)", PHONES.vitor, await papel(agua.id, "Produtor", 4), LOGIN.vitor);
  for (const target of [agua.id, luzia.id]) {
    await store.createCarteira(maxima.id, { usuarioId: marcelo, targetOrganizationId: target, nivelPermissao: 4 });
    await store.createCarteira(maxima.id, { usuarioId: renan, targetOrganizationId: target, nivelPermissao: 2 });
  }
  await store.registrarSessaoWaha(agua.id, { sessionName: "maxima-fazendas", riskProfile: "farm" });
  await store.createConcessao(agua.id, {
    agentId: "fazenda-confinamento",
    toolKey: "maxsync_tratos",
    nome: "MaxSync Tratos",
    tipo: "rest_api",
    modo: "leitura",
    capabilities: ["maxsync_confinamento_tratos"],
    config: { baseUrl: "https://maxsync.test/api", description: "Tratos", method: "GET", path: "/tratos", params: { curral: { type: "string" } }, camposDoModelo: ["curral"] },
  });
  return { maxima: maxima.id, agua: agua.id, luzia: luzia.id, users: { marcelo, renan, vitor } };
}

interface Harness {
  runtime: MaximaRuntime;
  app: ReturnType<typeof createApp>;
  store: InMemoryGovernanceStore;
  driver: InMemoryChannelDriver;
  fx: Fixture;
  executorCalls: ScriptedCall[];
}

async function createHarness(): Promise<Harness> {
  const config = createTestConfig({ cronTickMs: 0 });
  const store = new InMemoryGovernanceStore({ vaultKey: config.encryptionKey, cadastroInicial: true });
  const fx = await seed(store);
  const toolRegistry = new ToolRegistry({
    fetch: async () => new Response(JSON.stringify({ curral: "C3", consumoKgMs: 1200 }), { status: 200, headers: { "content-type": "application/json" } }),
  });
  const { resolver, executor } = createScriptedResolver();
  const driver = new InMemoryChannelDriver({ sessions: config.waha.sessions });
  const runtime = await createMaximaRuntime({
    config,
    store,
    toolRegistry,
    modelResolver: resolver,
    channel: { driver, queue: new InMemoryMessageQueue() },
    knownOrganizationIds: [fx.maxima, fx.agua, fx.luzia],
    enableMemory: false,
    enableObservability: false,
  });
  await runtime.start();
  return { runtime, app: createApp(runtime), store, driver, fx, executorCalls: executor.calls };
}

const AUTH = { Authorization: "Bearer test-admin-token", "content-type": "application/json" };

async function call<T = unknown>(
  h: Harness,
  method: string,
  path: string,
  payload?: unknown,
  operador?: string,
): Promise<{ status: number; body: T }> {
  const res = await h.app.request(path, {
    method,
    headers: { ...AUTH, ...(operador ? { "x-operator-id": operador } : {}) },
    ...(payload !== undefined ? { body: JSON.stringify(payload) } : {}),
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : null) as T };
}

const orgPath = (org: string, rest = "") => `/api/admin/organizacoes/${org}${rest}`;
const MODELO = "?escopo=modelo_fazenda";

async function simulate(h: Harness, payload: Record<string, unknown>): Promise<PlaygroundSimulateResponse> {
  const res = await call<PlaygroundSimulateResponse>(h, "POST", "/api/chat/simulate", payload);
  expect(res.status).toBe(200);
  return PlaygroundSimulateResponseSchema.parse(res.body);
}

function dm(phone: string, text: string, sessionId = "maxima-fazendas"): InboundChannelMessage {
  return {
    messageId: `m_${Math.random().toString(36).slice(2)}`,
    sessionId,
    riskProfile: "farm",
    chatId: `${phone}@c.us`,
    isGroup: false,
    senderPhone: phone,
    text,
    mentionsBot: false,
    isReplyToBot: false,
    timestamp: new Date().toISOString(),
  };
}

const agente = async (h: Harness, org: string, id: string, escopo = "") =>
  EffectiveAgentSchema.parse((await call<EffectiveAgent>(h, "GET", orgPath(org, `/agentes/${id}${escopo}`))).body);

// ===========================================================================
describe("Equipes por tipo de Organização + Modelo Fazenda (ADR-0012)", () => {
  let h: Harness;
  beforeEach(async () => {
    h = await createHarness();
  });
  afterEach(async () => {
    await h.runtime.stop();
  });

  // -------------------------------------------------------------------------
  describe("catálogos", () => {
    it("Máxima, Modelo Fazenda e fazendas têm equipes separadas", async () => {
      const maxima = (await call<ListaAgentesEfetivosResponse>(h, "GET", orgPath(h.fx.maxima, "/agentes"))).body;
      expect(maxima).toMatchObject({ total: tamanhoDaEquipe("interna"), equipe: "maxima" });
      expect(maxima.agentes.filter((a) => a.front === "cliente" || a.front === "ponte_b2b")).toEqual([]);
      expect(maxima.agentes.map((a) => a.id)).toContain("arquiteto-agentes");

      const modelo = (await call<ListaAgentesEfetivosResponse>(h, "GET", orgPath(h.fx.maxima, `/agentes${MODELO}`))).body;
      expect(modelo).toMatchObject({ total: tamanhoDaEquipe("cliente"), equipe: "modelo_fazenda" });

      const fazenda = (await call<ListaAgentesEfetivosResponse>(h, "GET", orgPath(h.fx.agua, "/agentes"))).body;
      expect(fazenda).toMatchObject({ total: tamanhoDaEquipe("cliente"), equipe: "fazenda" });
      expect(fazenda.agentes.filter((a) => a.front === "interna")).toEqual([]);
      expect(fazenda.agentes.map((a) => a.id)).not.toContain("arquiteto-agentes");
      // Na fazenda, tudo vem do padrão (via Modelo) até alguém ajustar.
      for (const a of fazenda.agentes) expect(a.heranca).toMatchObject({ origem: "padrao", estado: "padrao" });

      // O Modelo só existe na Organização interna.
      expect((await call(h, "GET", orgPath(h.fx.agua, `/agentes${MODELO}`))).status).toBe(400);
      expect((await call(h, "GET", orgPath(h.fx.agua, "/agentes?escopo=qualquer"))).status).toBe(400);
    });

    it("o Max da fazenda é o 'Max, da Máxima' e só oferece as áreas da fazenda", async () => {
      await simulate(h, { senderPhone: PHONES.vitor, text: "Bom dia, Max!" });
      const sys = h.executorCalls.find((c) => c.system.includes("Você é o `orquestrador`"))!.system;
      expect(sys).toContain("Max, da Máxima");
      expect(sys).not.toContain("arquiteto-agentes");
      expect(sys).toContain("a equipe Máxima vai analisar o pedido");
    });

    it("POPs por equipe: a fazenda não vê POPs das áreas da Máxima", async () => {
      const skills = (await call<{ skills: Array<{ agentId: string; source: string }> }>(h, "GET", orgPath(h.fx.agua, "/skills"))).body.skills;
      const fazenda = new Set((await h.runtime.agentManager.getCatalog(h.fx.agua)).definitions.map((d) => d.id));
      expect(skills.length).toBeGreaterThan(0);
      for (const s of skills) expect(fazenda.has(s.agentId)).toBe(true);
    });
  });

  // -------------------------------------------------------------------------
  describe("herança por campo", () => {
    it("mudança no Modelo vale na hora nas fazendas; ajuste da fazenda é por campo", async () => {
      const put = await call<EffectiveAgent>(h, "PUT", orgPath(h.fx.maxima, `/agentes/fazenda-confinamento${MODELO}`), {
        descricao: "Confinamento no padrão Máxima (Modelo).",
      });
      expect(put.status).toBe(200);
      expect(put.body.heranca).toMatchObject({ origem: "padrao", estado: "ajustado", camposAjustados: ["descricao"] });
      for (const f of [h.fx.agua, h.fx.luzia]) {
        const a = await agente(h, f, "fazenda-confinamento");
        expect(a.descricao).toBe("Confinamento no padrão Máxima (Modelo).");
        expect(a.heranca).toMatchObject({ estado: "padrao", ajustadoNoModelo: true });
        // "Atualizado" acompanha a última mudança que vale na fazenda, mesmo vinda do Modelo.
        expect(a.atualizadoEm).not.toBeNull();
      }
      expect((await agente(h, h.fx.agua, "fazenda-pastagem-solo")).atualizadoEm).toBeNull();

      // A fazenda ajusta só o nome: continua recebendo a descrição do Modelo.
      const ajuste = await call<EffectiveAgent>(h, "PUT", orgPath(h.fx.agua, "/agentes/fazenda-confinamento"), { nome: "Confinamento da Água Chapada" });
      expect(ajuste.status).toBe(200);
      expect(ajuste.body).toMatchObject({ source: "canonical_override", nome: "Confinamento da Água Chapada" });
      expect(ajuste.body.heranca).toMatchObject({ estado: "ajustado", camposAjustados: ["nome"] });
      await call(h, "PUT", orgPath(h.fx.maxima, `/agentes/fazenda-confinamento${MODELO}`), { descricao: "Descrição nova do Modelo." });
      const agua = await agente(h, h.fx.agua, "fazenda-confinamento");
      expect(agua).toMatchObject({ nome: "Confinamento da Água Chapada", descricao: "Descrição nova do Modelo." });
      // O registro da fazenda guarda só o que ela mudou.
      const rec = (await h.store.getAgente(h.fx.agua, "fazenda-confinamento"))!;
      expect(Object.keys(rec.definition).sort()).toEqual(["id", "nome"]);
      expect(rec.status).toBeNull();
    });

    it("prévia de impacto, 'aplicar também nas fazendas com ajuste próprio' e 'Voltar ao Modelo'", async () => {
      await call(h, "PUT", orgPath(h.fx.agua, "/agentes/fazenda-confinamento"), { nome: "Confinamento da Água Chapada" });

      const impacto = await call(h, "POST", orgPath(h.fx.maxima, `/agentes/fazenda-confinamento/impacto${MODELO}`), { nome: "Confinamento (Modelo)" });
      expect(impacto.status).toBe(200);
      const prev = ImpactoModeloSchema.parse(impacto.body);
      expect(prev.totalFazendas).toBe(2);
      expect(prev.recebem.map((f) => f.organizationId)).toEqual([h.fx.luzia]);
      expect(prev.comAjusteProprio).toEqual([expect.objectContaining({ organizationId: h.fx.agua, campos: ["nome"] })]);

      // Sem "aplicar em todas": a fazenda com ajuste próprio mantém o dela.
      await call(h, "PUT", orgPath(h.fx.maxima, `/agentes/fazenda-confinamento${MODELO}`), { nome: "Confinamento (Modelo)" });
      expect((await agente(h, h.fx.agua, "fazenda-confinamento")).nome).toBe("Confinamento da Água Chapada");
      expect((await agente(h, h.fx.luzia, "fazenda-confinamento")).nome).toBe("Confinamento (Modelo)");

      // Com "aplicar em todas": o ajuste daquela parte é apagado nas fazendas (auditado).
      const todas = await call(h, "PUT", orgPath(h.fx.maxima, `/agentes/fazenda-confinamento${MODELO}`), {
        nome: "Confinamento Padrão",
        aplicarEmTodas: true,
      });
      expect(todas.status).toBe(200);
      expect((await agente(h, h.fx.agua, "fazenda-confinamento")).nome).toBe("Confinamento Padrão");
      expect(await h.store.getAgente(h.fx.agua, "fazenda-confinamento")).toBeNull();
      expect(await h.store.listAuditLogs(h.fx.maxima, { eventType: "modelo_fazenda.aplicado_em_todas" })).toHaveLength(1);

      // Treinamento por seção + "Voltar ao Modelo" daquela seção.
      const base = await agente(h, h.fx.agua, "fazenda-confinamento");
      const treino = { ...base.trainingConfig, toneRules: ["Fale como peão experiente"] };
      const ajustado = await call<EffectiveAgent>(h, "PUT", orgPath(h.fx.agua, "/agentes/fazenda-confinamento"), { trainingConfig: treino });
      expect(ajustado.body.heranca).toMatchObject({ secoesAjustadas: ["toneRules"] });
      const volta = await call<EffectiveAgent>(h, "POST", orgPath(h.fx.agua, "/agentes/fazenda-confinamento/voltar-ao-padrao"), { secoes: ["toneRules"] });
      expect(volta.status).toBe(200);
      expect(volta.body.trainingConfig.toneRules).toEqual(base.trainingConfig.toneRules);
      expect(volta.body.heranca).toMatchObject({ estado: "padrao" });
    });

    it("ocultar no Modelo some em todas as fazendas; só o Modelo restaura", async () => {
      expect((await call(h, "DELETE", orgPath(h.fx.maxima, `/agentes/fazenda-questionador${MODELO}`))).status).toBe(200);
      const lista = (await call<ListaAgentesEfetivosResponse>(h, "GET", orgPath(h.fx.agua, "/agentes"))).body;
      expect(lista.total).toBe(tamanhoDaEquipe("cliente") - 1);
      expect(lista.ocultosDetalhe).toEqual([expect.objectContaining({ agentId: "fazenda-questionador", ocultoEm: "modelo_fazenda", podeRestaurar: false })]);
      expect((await call(h, "POST", orgPath(h.fx.agua, "/agentes/fazenda-questionador/restaurar"))).status).toBe(409);

      const restaurado = await call<EffectiveAgent>(h, "POST", orgPath(h.fx.maxima, `/agentes/fazenda-questionador/restaurar${MODELO}`));
      expect(restaurado.status).toBe(200);
      expect((await call<ListaAgentesEfetivosResponse>(h, "GET", orgPath(h.fx.luzia, "/agentes"))).body.total).toBe(tamanhoDaEquipe("cliente"));
    });

    it("agente exclusivo da fazenda e 'Promover para o Modelo'", async () => {
      const novo = await call<EffectiveAgent>(h, "POST", orgPath(h.fx.agua, "/agentes"), {
        id: "fazenda-sanidade-lote",
        nome: "Sanidade de Lotes",
        descricao: "Acompanha vacinação e sanidade por lote.",
        tier: 2,
        front: "cliente",
        parentDirectorId: "dir-negocios-pecuaria",
        status: "sandbox",
      });
      expect(novo.status).toBe(201);
      expect(novo.body.heranca).toMatchObject({ origem: "organizacao", estado: "exclusivo" });
      expect((await call(h, "GET", orgPath(h.fx.luzia, "/agentes/fazenda-sanidade-lote"))).status).toBe(404);
      // Frente fora da equipe da fazenda é recusada.
      const interna = await call(h, "POST", orgPath(h.fx.agua, "/agentes"), {
        id: "max-algo",
        nome: "Algo da Máxima",
        descricao: "Área interna da Máxima.",
        tier: 2,
        front: "interna",
        parentDirectorId: "dir-consultoria",
      });
      expect(interna.status).toBe(400);

      const promo = await call<{ agentes: string[] }>(h, "POST", orgPath(h.fx.agua, "/agentes/fazenda-sanidade-lote/promover"));
      expect(promo.status).toBe(200);
      expect(promo.body.agentes).toEqual(["fazenda-sanidade-lote"]);
      const naLuzia = await agente(h, h.fx.luzia, "fazenda-sanidade-lote");
      expect(naLuzia.heranca).toMatchObject({ origem: "modelo_fazenda", estado: "padrao" });
      // Nasceu no Modelo (não no Git): a fazenda mostra a data do registro do Modelo.
      expect(naLuzia.atualizadoEm).not.toBeNull();
      expect((await agente(h, h.fx.agua, "fazenda-sanidade-lote")).heranca).toMatchObject({ origem: "modelo_fazenda" });
      expect(await h.store.listAuditLogs(h.fx.maxima, { eventType: "modelo_fazenda.agente_promovido" })).toHaveLength(1);
    });
  });

  // -------------------------------------------------------------------------
  describe("governança do Studio (operador logado)", () => {
    it("o Admin é da equipe Máxima: login de fazenda é recusado em qualquer rota", async () => {
      expect((await call(h, "GET", orgPath(h.fx.agua, "/agentes"), undefined, LOGIN.vitor)).status).toBe(403);
      expect((await call(h, "POST", "/api/chat/simulate", { senderPhone: PHONES.vitor, text: "oi" }, LOGIN.vitor)).status).toBe(403);
      expect((await call(h, "GET", orgPath(h.fx.agua, "/agentes"), undefined, LOGIN.marcelo)).status).toBe(200);
    });

    it("Nível < 4 não edita o Modelo nem a fazenda; o Nível 4 grava com o próprio usuário como ator", async () => {
      const renan = await call<{ error: string; mensagem: string }>(
        h,
        "PUT",
        orgPath(h.fx.maxima, `/agentes/fazenda-confinamento${MODELO}`),
        { descricao: "Tentativa do consultor." },
        LOGIN.renan,
      );
      expect(renan.status).toBe(403);
      expect(renan.body).toMatchObject({ error: "NIVEL_INSUFICIENTE" });
      expect(renan.body.mensagem).toContain("Modelo Fazenda");
      expect((await call(h, "PUT", orgPath(h.fx.agua, "/agentes/fazenda-confinamento"), { nome: "X do consultor" }, LOGIN.renan)).status).toBe(403);

      const ok = await call(h, "PUT", orgPath(h.fx.maxima, `/agentes/fazenda-confinamento${MODELO}`), { descricao: "Ajuste da Diretoria." }, LOGIN.marcelo);
      expect(ok.status).toBe(200);
      const rec = (await h.store.getAgente(h.fx.maxima, "fazenda-confinamento", { escopo: "modelo_fazenda" }))!;
      expect(rec.atualizadoPor ?? rec.criadoPor).toBe(h.fx.users.marcelo);
    });

    it("em produção, escrita sem login é recusada (sem ator automático)", async () => {
      (h.runtime.config as { env: string }).env = "production";
      h.runtime.agentManager.invalidate();
      const semLogin = await call(h, "PUT", orgPath(h.fx.agua, "/agentes/fazenda-confinamento"), { nome: "Sem login" });
      expect(semLogin.status).toBe(401);
      expect(semLogin.body).toMatchObject({ error: "OPERADOR_OBRIGATORIO" });
      expect((await call(h, "PUT", orgPath(h.fx.agua, "/agentes/fazenda-confinamento"), { nome: "Local" }, "local")).status).toBe(403);
      expect((await call(h, "PUT", orgPath(h.fx.agua, "/agentes/fazenda-confinamento"), { nome: "Com login" }, LOGIN.marcelo)).status).toBe(200);
    });

    it("Concessão por agente só para quem atende a Organização (na fazenda, também a Consultoria)", async () => {
      const base = {
        toolKey: "erp_x",
        nome: "ERP X",
        tipo: "rest_api",
        modo: "leitura",
        config: { baseUrl: "https://erp.test/api", description: "ERP X", method: "GET", path: "/x" },
      };
      expect((await call(h, "POST", orgPath(h.fx.agua, "/concessoes"), { ...base, agentId: "max-caixa-orcamento" })).status).toBe(400);
      expect((await call(h, "POST", orgPath(h.fx.agua, "/concessoes"), { ...base, agentId: "max-pre-visita-rota" })).status).toBe(201);
      expect((await call(h, "POST", orgPath(h.fx.maxima, "/concessoes"), { ...base, agentId: "fazenda-confinamento" })).status).toBe(400);
    });
  });

  // -------------------------------------------------------------------------
  describe("Carteira e roteamento", () => {
    it("pedido de fazenda sem fazenda definida: o Max pergunta qual (1ª passada no Modelo)", async () => {
      const r = await simulate(h, { senderPhone: PHONES.marcelo, text: "Como está o consumo do trato no confinamento do curral 3?" });
      expect(r.status).toBe("desambiguacao");
      expect(r.routing).toMatchObject({ specialistId: "fazenda-confinamento" });
    });

    it("agente de fazenda roda no grafo da fazenda-alvo", async () => {
      const r = await simulate(h, {
        senderPhone: PHONES.marcelo,
        text: "Como está o consumo do trato no confinamento do curral 3?",
        targetOrganizationId: h.fx.agua,
      });
      expect(r).toMatchObject({ status: "respondido", effectiveOrganizationId: h.fx.agua });
      expect(r.trail).toEqual(["orquestrador", "dir-negocios-pecuaria", "fazenda-confinamento"]);
      expect(r.toolLog.map((t) => t.toolId)).toEqual(["maxsync_tratos"]);
    });

    it("Consultoria roda no grafo da Máxima com os dados da fazenda", async () => {
      const r = await simulate(h, {
        senderPhone: PHONES.marcelo,
        text: "Prepare a pauta da pre-visita desta semana",
        targetOrganizationId: h.fx.agua,
      });
      expect(r).toMatchObject({ status: "respondido", effectiveOrganizationId: h.fx.agua });
      expect(r.trail).toEqual(["orquestrador", "dir-consultoria", "max-pre-visita-rota"]);
    });

    it("a Ponte B2B é da equipe da fazenda: com Carteira o Max pergunta a fazenda; sem Carteira não há Ponte", async () => {
      const PEDIDO_B2B = "Quero repor o núcleo: pré-pedido de 10 toneladas";
      const comCarteira = await simulate(h, { senderPhone: PHONES.marcelo, text: PEDIDO_B2B });
      expect(comCarteira.status).toBe("desambiguacao");
      expect(comCarteira.routing?.specialistId).toMatch(/^ponte-/);

      const papel = await h.store.createPapel(h.fx.maxima, { nome: "Financeiro", nivelPermissao: 3 });
      const ana = await h.store.createUsuario(h.fx.maxima, { nome: "Ana (Financeiro Máxima)", telefoneWhatsapp: "5562999990009" });
      await h.store.atribuirPapel(h.fx.maxima, ana.id, papel.id);
      const semCarteira = await simulate(h, { senderPhone: "5562999990009", text: PEDIDO_B2B });
      expect(semCarteira.routing?.specialistId ?? "").not.toMatch(/^ponte-/);
      expect(semCarteira.trail.some((id) => id.startsWith("ponte-") || id === "dir-ponte-comercial")).toBe(false);
    });

    it("rotina de agente fora da equipe da Organização falha com motivo claro", async () => {
      const recusada = await call(h, "POST", orgPath(h.fx.maxima, "/agendamentos"), {
        agentId: "fazenda-confinamento",
        cronExpr: "0 6 * * *",
        timezone: "America/Sao_Paulo",
      });
      expect(recusada.status).toBe(400);

      const ag = await h.store.createAgendamento(h.fx.agua, { agentId: "fazenda-questionador", cronExpr: "0 6 * * *", timezone: "America/Sao_Paulo" });
      await call(h, "DELETE", orgPath(h.fx.agua, "/agentes/fazenda-questionador"));
      const ctx = (await h.runtime.cron.buildCronContext(ag, new Date()))!;
      await expect(h.runtime.runScheduledJob({ agendamento: ag, requestContext: ctx, firedAt: new Date(), origem: "manual", modo: "real", autorizarEnvio: async () => true })).rejects.toMatchObject({
        code: "NAO_ENCONTRADO",
      });
    });
  });

  // -------------------------------------------------------------------------
  describe("Pedidos de Agente", () => {
    const numeroDaMaxima = async () => {
      await h.store.registrarSessaoWaha(h.fx.maxima, { sessionName: "maxima", riskProfile: "internal" });
      h.runtime.registerWhatsappSession("maxima", "internal");
    };

    it("na fazenda, o Max registra o pedido sem LLM; pedido repetido não duplica; Playground não grava", async () => {
      const antes = h.executorCalls.length;
      const r = await h.runtime.handleInboundMessage(dm(PHONES.vitor, "Quero criar um agente novo para controlar a vacinação do rebanho"));
      expect(r.status).toBe("respondido");
      expect(r.resposta).toContain("equipe Máxima");
      expect(r.resposta).toMatch(/Protocolo: [0-9A-F]{8}/);
      expect(h.executorCalls.length).toBe(antes); // determinístico

      const pedidos = await h.store.listPedidosAgente(h.fx.agua);
      expect(pedidos).toHaveLength(1);
      expect(pedidos[0]).toMatchObject({
        status: "novo",
        canal: "whatsapp_dm",
        solicitanteUsuarioId: h.fx.users.vitor,
        solicitanteTelefone: PHONES.vitor,
        sessionId: "maxima-fazendas",
      });

      const repetido = await h.runtime.handleInboundMessage(dm(PHONES.vitor, "Quero criar um agente novo para controlar a vacinação do rebanho"));
      expect(repetido.resposta).toContain("já está registrado");
      expect(await h.store.listPedidosAgente(h.fx.agua)).toHaveLength(1);

      const sim = await simulate(h, { senderPhone: PHONES.vitor, text: "Crie um agente para cuidar da reprodução" });
      expect(sim.resposta).toContain("Simulação do Playground");
      expect(await h.store.listPedidosAgente(h.fx.agua)).toHaveLength(1);
    });

    it("na Máxima, pedido de agente vai para o Arquiteto (não vira Pedido)", async () => {
      const r = await simulate(h, { senderPhone: PHONES.marcelo, text: "Crie um agente novo para a área de compras" });
      expect(r.routing).toMatchObject({ architect: true });
      expect(await h.store.listPedidosAgente(h.fx.agua)).toHaveLength(0);
    });

    it("aviso do pedido: só pelo número que atende a Organização e no grupo que ainda é dela", async () => {
      await h.store.registrarSessaoWaha(h.fx.luzia, { sessionName: "numero-luzia", riskProfile: "farm" });
      await numeroDaMaxima();
      const avisar = async (chatId: string) => {
        const p = await h.store.criarPedidoAgente(h.fx.agua, { descricao: "Agente para controle de vacinas", canal: "whatsapp_group", chatId, solicitanteTelefone: PHONES.vitor });
        const r = await call(h, "PUT", orgPath(h.fx.agua, `/pedidos-agente/${p.id}`), { status: "recusado", motivo: "Já existe um agente para isso." }, LOGIN.marcelo);
        return AtualizarPedidoAgenteResponseSchema.parse(r.body);
      };
      const antes = h.driver.getSentMessages().length;
      await h.store.registrarGrupoWhatsapp(h.fx.agua, { wahaGroupId: "1203630001@g.us", nome: "Grupo A", sessionId: "numero-luzia", todasAreas: true });
      const pelaSessao = await avisar("1203630001@g.us");
      expect(pelaSessao).toMatchObject({ aviso: "pendente", avisoMotivo: expect.stringContaining("Grupo A") });
      expect(h.driver.getSentMessages()).toHaveLength(antes);

      await h.store.registrarGrupoWhatsapp(h.fx.luzia, { wahaGroupId: "1203630002@g.us", nome: "Grupo B", sessionId: "numero-luzia", todasAreas: true });
      await avisar("1203630002@g.us");
      expect(h.driver.getSentMessages().slice(antes).filter((m) => m.chatId === "1203630002@g.us")).toEqual([]);
    });

    it("fila: Novo → Em análise → Atendido (aviso enviado pelo Max) e Recusado exige motivo", async () => {
      await h.runtime.handleInboundMessage(dm(PHONES.vitor, "Quero criar um agente novo para controlar a vacinação do rebanho"));
      const [pedido] = await h.store.listPedidosAgente(h.fx.agua);

      const fila = await call<{ pedidos: unknown[] }>(h, "GET", "/api/admin/pedidos-agente?status=novo", undefined, LOGIN.marcelo);
      expect(fila.status).toBe(200);
      expect(fila.body.pedidos.map((p) => PedidoAgenteSchema.parse(p))).toEqual([
        expect.objectContaining({ id: pedido!.id, organizacaoNome: "Fazenda Água Chapada" }),
      ]);

      const analise = await call(h, "PUT", orgPath(h.fx.agua, `/pedidos-agente/${pedido!.id}`), { status: "em_analise" }, LOGIN.marcelo);
      expect(AtualizarPedidoAgenteResponseSchema.parse(analise.body)).toMatchObject({ aviso: "nao_aplicavel", pedido: { status: "em_analise" } });

      // Consultor Nível 2 não atende pedidos.
      expect((await call(h, "PUT", orgPath(h.fx.agua, `/pedidos-agente/${pedido!.id}`), { status: "atendido" }, LOGIN.renan)).status).toBe(403);
      // O agente informado precisa existir na camada.
      expect(
        (await call(h, "PUT", orgPath(h.fx.agua, `/pedidos-agente/${pedido!.id}`), { status: "atendido", agenteId: "nao-existe" }, LOGIN.marcelo)).status,
      ).toBe(400);

      await numeroDaMaxima();
      const atendido = await call(
        h,
        "PUT",
        orgPath(h.fx.agua, `/pedidos-agente/${pedido!.id}`),
        { status: "atendido", agenteId: "fazenda-sanidade-rebanho" },
        LOGIN.marcelo,
      );
      expect(atendido.status).toBe(200);
      const out = AtualizarPedidoAgenteResponseSchema.parse(atendido.body);
      expect(out).toMatchObject({
        aviso: "enviado",
        pedido: { status: "atendido", agenteId: "fazenda-sanidade-rebanho", agenteEscopo: "modelo_fazenda", avisoStatus: "enviado", atualizadoPor: h.fx.users.marcelo },
      });
      const aviso = h.driver.getSentMessages("maxima");
      expect(aviso).toEqual([expect.objectContaining({ chatId: `${PHONES.vitor}@c.us` })]);
      expect(aviso[0]!.text).toContain("foi atendido");

      // Concluído não volta.
      expect((await call(h, "PUT", orgPath(h.fx.agua, `/pedidos-agente/${pedido!.id}`), { status: "novo" }, LOGIN.marcelo)).status).toBe(409);
    });

    it("recusar exige motivo; sem o Número da Máxima o aviso fica pendente e sai no \"Avisar de novo\"", async () => {
      const leo = await h.store.createUsuario(h.fx.luzia, { nome: "Leo", telefoneWhatsapp: "5500000009001" });
      const outro = await h.store.criarPedidoAgente(h.fx.luzia, { descricao: "Agente para escala de vaqueiros", canal: "whatsapp_dm", solicitanteUsuarioId: leo.id });
      expect((await call(h, "PUT", orgPath(h.fx.luzia, `/pedidos-agente/${outro.id}`), { status: "recusado" }, LOGIN.marcelo)).status).toBe(400);
      const recusado = AtualizarPedidoAgenteResponseSchema.parse(
        (await call(h, "PUT", orgPath(h.fx.luzia, `/pedidos-agente/${outro.id}`), { status: "recusado", motivo: "Já atendido pela área de Pessoas da fazenda." }, LOGIN.marcelo)).body,
      );
      expect(recusado).toMatchObject({ aviso: "pendente", pedido: { status: "recusado", avisoStatus: "pendente" } });
      expect(recusado.avisoMotivo).toContain("sessão");

      await numeroDaMaxima();
      const reenvio = AtualizarPedidoAgenteResponseSchema.parse(
        (await call(h, "POST", orgPath(h.fx.luzia, `/pedidos-agente/${outro.id}/avisar`), undefined, LOGIN.marcelo)).body,
      );
      expect(reenvio).toMatchObject({ aviso: "enviado", pedido: { avisoStatus: "enviado" } });
    });
  });

  // -------------------------------------------------------------------------
  describe("normalização de ajustes antigos (script normalizar-overrides)", () => {
    it("reduz a cópia completa ao que difere do herdado; prévia não grava; rodar de novo não muda nada", async () => {
      const manager = h.runtime.agentManager;
      const marcelo = { userId: h.fx.users.marcelo, organizationId: h.fx.maxima };
      // Como em produção: o Max da Máxima editado antes da herança por campo (cópia completa) —
      // instruções próprias + nome e tom que eram o padrão do Git na época.
      const canon = getAgentDefinition("orquestrador")!;
      const treinoPadrao = (await manager.getCatalog(h.fx.maxima)).training.get("orquestrador")!;
      await h.store.upsertAgente(h.fx.maxima, {
        definition: { ...toAgentDefinition(canon), nome: "Orquestrador (Ponto Único de Contato)", status: "ativo" },
        trainingConfig: { ...treinoPadrao, systemInstructions: "Você se apresenta como Maxsênio.", toneRules: ["Regra de tom antiga do padrão."] },
        origin: "canonical_override",
        aprovador: marcelo,
      });
      // Na fazenda: cópia idêntica ao herdado do Modelo (nenhuma diferença real).
      const fazenda = await manager.getCatalog(h.fx.agua);
      await h.store.upsertAgente(h.fx.agua, {
        definition: { ...toAgentDefinition(fazenda.byId.get("fazenda-confinamento")!), status: "ativo" },
        trainingConfig: fazenda.training.get("fazenda-confinamento")!,
        origin: "canonical_override",
        aprovador: marcelo,
      });
      manager.invalidate();
      const voltar = new Map([["orquestrador", ["nome", "toneRules"]]]);

      const previa = await manager.normalizarAjustes({ aplicar: false, voltar });
      const doMax = previa.find((i) => i.agentId === "orquestrador")!;
      expect(doMax).toMatchObject({
        organizationId: h.fx.maxima,
        escopo: "organizacao",
        mantidos: { campos: [], secoes: ["systemInstructions"], status: null },
        descartados: { status: true },
        apagar: false,
        inalterado: false,
      });
      expect(doMax.descartados.campos).toEqual(expect.arrayContaining(["nome", "descricao", "front", "defaultModel"]));
      expect(doMax.descartados.secoes).toEqual(expect.arrayContaining(["toneRules", "antiOverflowRules", "fewShotExamples", "customParameters"]));
      expect(previa.find((i) => i.agentId === "fazenda-confinamento")).toMatchObject({ organizationId: h.fx.agua, apagar: true, inalterado: false });
      // Prévia: nada gravado.
      expect(Object.keys((await h.store.getAgente(h.fx.maxima, "orquestrador"))!.trainingConfig)).toHaveLength(5);

      const aplicado = await manager.normalizarAjustes({ aplicar: true, voltar });
      expect(aplicado.filter((i) => !i.inalterado).map((i) => i.agentId).sort()).toEqual(["fazenda-confinamento", "orquestrador"]);
      const rec = (await h.store.getAgente(h.fx.maxima, "orquestrador"))!;
      expect(camposDoAjuste(rec.definition)).toEqual([]);
      expect(Object.keys(rec.trainingConfig)).toEqual(["systemInstructions"]);
      expect(rec.status).toBeNull();
      expect(await h.store.getAgente(h.fx.agua, "fazenda-confinamento")).toBeNull();

      // O efetivo mantém a edição de verdade e volta a herdar o resto do padrão atual.
      const max = await agente(h, h.fx.maxima, "orquestrador");
      expect(max.nome).toBe(canon.nome);
      expect(max.trainingConfig.systemInstructions).toBe("Você se apresenta como Maxsênio.");
      expect(max.trainingConfig.toneRules).toEqual(treinoPadrao.toneRules);
      expect(max.heranca).toMatchObject({ estado: "ajustado", camposAjustados: [], secoesAjustadas: ["systemInstructions"] });
      expect((await agente(h, h.fx.agua, "fazenda-confinamento")).heranca).toMatchObject({ estado: "padrao" });

      const auditoria = await h.store.listAuditLogs(h.fx.maxima, { eventType: "agente.ajuste_normalizado" });
      expect(auditoria).toEqual([expect.objectContaining({ agentId: "orquestrador", userId: null })]);

      // Idempotente.
      const de_novo = await manager.normalizarAjustes({ aplicar: true });
      expect(de_novo.every((i) => i.inalterado)).toBe(true);
      expect(await h.store.listAuditLogs(h.fx.maxima, { eventType: "agente.ajuste_normalizado" })).toHaveLength(1);
    });
  });
});

describe("Pedido de agente novo: detecção na fazenda (ADR-0012)", () => {
  const naFazenda = (texto: string) => routeDemand(texto, { organizationTipo: "cliente", hasTarget: false }).architect;
  const naMaxima = (texto: string) => routeDemand(texto, { organizationTipo: "interna", hasTarget: false }).architect;

  it("formas coloquiais viram Pedido de Agente na fazenda", () => {
    expect(naFazenda("Quero criar um agente novo para controlar a vacinação do rebanho")).toBe(true);
    expect(naFazenda("Cria um agente para avisar quando a cerca do pasto 3 cair")).toBe(true);
    expect(naFazenda("Preciso de um agente novo que acompanhe o estoque de sal mineral")).toBe(true);
    expect(naFazenda("a gente queria uns agentes novos pra cuidar da reprodução")).toBe(true);
  });

  it("não confunde com falar com um agente existente nem com outras tarefas", () => {
    expect(naFazenda("quero falar com o agente de compras")).toBe(false);
    expect(naFazenda("o agente novo de compras não respondeu ontem")).toBe(false);
    expect(naFazenda("cria um plano de ação pro Dudu: cerca caída no pasto 3")).toBe(false);
  });

  it("na Máxima o roteamento segue igual", () => {
    expect(naMaxima("Crie um agente novo para a área de compras")).toBe(true);
    expect(naMaxima("o sistema de maquinas do cliente nao tem api, cria um agente pra puxar")).toBe(false);
  });
});
