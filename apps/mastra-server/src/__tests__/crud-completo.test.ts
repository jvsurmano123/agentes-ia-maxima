/**
 * CRUD completo (migration 0004) via HTTP — edição e exclusão de Organizações, Unidades,
 * Usuários, Papéis, Carteiras, Grupos WhatsApp e Sessões WAHA.
 *
 * Sem rede: InMemoryGovernanceStore + seed de desenvolvimento, canal em memória e modelos
 * roteirizados. As regras de proteção/conflito são do store; aqui exercitamos o contrato
 * HTTP (status, formato `{ error, mensagem }`, efeito visível no GET e no runtime).
 */
import { randomBytes, randomUUID } from "node:crypto";
import { Hono, type Context } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { InMemoryChannelDriver, InMemoryMessageQueue } from "@maxima/channel-whatsapp";
import { GovernanceError, InMemoryGovernanceStore } from "@maxima/governance-db";
import { CarteiraDetalhadaSchema, PapelResponseSchema, UsuarioComPapeisSchema } from "@maxima/shared-types";
import { ToolRegistry } from "@maxima/tool-registry";
import { requireNivel } from "../admin/require-nivel.js";
import { createApp } from "../app.js";
import { createTestConfig, type MaximaServerConfig } from "../config.js";
import { bootstrapOrganizations } from "../dev-seed.js";
import { createScriptedModel } from "../models/scripted-model.js";
import type { ModelResolver } from "../models/model-resolver.js";
import { createMaximaRuntime, type MaximaRuntime } from "../runtime.js";

const TOKEN = "test-admin-token";
const AUTH = { authorization: `Bearer ${TOKEN}` };
const INEXISTENTE = "00000000-0000-4000-8000-000000000000";
const SEGREDO_CONCESSAO = "segredo-concessao-vazia-ABC123";

function scriptedResolver(): ModelResolver {
  const executor = createScriptedModel({ modelId: "anthropic/claude-scripted", respond: () => ({ text: "ok" }) });
  const auditor = createScriptedModel({ modelId: "google/gemini-scripted", respond: () => ({ text: '{"veredito":"APROVADO","divergencias":[],"parecer":"ok"}' }) });
  return {
    resolve: ({ role }) => (role === "auditor" ? auditor : executor).model,
    describe: ({ role }) =>
      role === "auditor" ? { modelId: "google/gemini-scripted", family: "google" } : { modelId: "anthropic/claude-scripted", family: "anthropic" },
  };
}

interface Harness {
  runtime: MaximaRuntime;
  store: InMemoryGovernanceStore;
  config: MaximaServerConfig;
  app: ReturnType<typeof createApp>;
  bodies: string[];
  orgs: { maxima: string; agua: string; luzia: string };
}

async function createHarness(): Promise<Harness> {
  const store = new InMemoryGovernanceStore({ vaultKey: randomBytes(32).toString("hex") });
  const config = createTestConfig({ cronTickMs: 0 });
  const runtime = await createMaximaRuntime({
    config,
    store,
    modelResolver: scriptedResolver(),
    toolRegistry: new ToolRegistry(),
    channel: { driver: new InMemoryChannelDriver({ sessions: config.waha.sessions }), queue: new InMemoryMessageQueue() },
    enableMemory: false,
    enableObservability: false,
    env: {},
  });
  await bootstrapOrganizations(runtime);
  const app = createApp(runtime);
  const all = await store.listAllOrganizacoes();
  const bySlug = (slug: string) => all.find((o) => o.slug === slug)!.id;
  return {
    runtime,
    store,
    config,
    app,
    bodies: [],
    orgs: { maxima: bySlug("maxima-agronegocios"), agua: bySlug("fazenda-agua-chapada"), luzia: bySlug("fazenda-santa-luzia") },
  };
}

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

async function call<T = Json>(h: Harness, method: string, path: string, payload?: unknown): Promise<{ status: number; body: T }> {
  const res = await h.app.request(path, {
    method,
    headers: { ...AUTH, ...(payload !== undefined ? { "content-type": "application/json" } : {}) },
    ...(payload !== undefined ? { body: JSON.stringify(payload) } : {}),
  });
  const text = await res.text();
  h.bodies.push(text);
  return { status: res.status, body: (text ? JSON.parse(text) : null) as T };
}

const org = (id: string, suffix = "") => `/api/admin/organizacoes/${id}${suffix}`;

describe("CRUD completo (migration 0004)", () => {
  let h: Harness;
  beforeEach(async () => {
    h = await createHarness();
  });
  afterEach(async () => {
    if (!h) return;
    for (const text of h.bodies) expect(text.includes(SEGREDO_CONCESSAO), "segredo vazou em resposta HTTP").toBe(false);
    await h.runtime.stop();
  });

  // -------------------------------------------------------------------------
  // Organizações
  // -------------------------------------------------------------------------
  it("PUT /organizacoes/:orgId edita nome e Parâmetros da Metodologia; valida o corpo", async () => {
    const upd = await call(h, "PUT", org(h.orgs.luzia), {
      nome: "Fazenda Santa Luzia (Pastagem)",
      parametrosMetodologia: { margemMinimaPct: 12, horarioBriefing: "06:30" },
    });
    expect(upd.status).toBe(200);
    expect(upd.body).toMatchObject({
      id: h.orgs.luzia,
      slug: "fazenda-santa-luzia",
      tipo: "cliente",
      nome: "Fazenda Santa Luzia (Pastagem)",
      parametrosMetodologia: { margemMinimaPct: 12, horarioBriefing: "06:30" },
    });
    const get = await call(h, "GET", org(h.orgs.luzia));
    expect(get.status).toBe(200);
    expect(get.body).toMatchObject({ nome: "Fazenda Santa Luzia (Pastagem)", parametrosMetodologia: { margemMinimaPct: 12 } });

    // Desativar Organização cliente é permitido.
    expect((await call(h, "PUT", org(h.orgs.luzia), { ativa: false })).body).toMatchObject({ ativa: false });

    // 400: patch vazio, campo imutável (schema strict), formato HH:MM inválido.
    expect((await call(h, "PUT", org(h.orgs.luzia), {})).status).toBe(400);
    expect((await call(h, "PUT", org(h.orgs.luzia), { slug: "outro-slug" })).status).toBe(400);
    expect((await call(h, "PUT", org(h.orgs.luzia), { parametrosMetodologia: { horarioBriefing: "25:00" } })).status).toBe(400);
    // 404: inexistente e id malformado.
    expect((await call(h, "PUT", org(INEXISTENTE), { nome: "Ninguém" })).status).toBe(404);
    expect((await call(h, "PUT", org("nao-e-uuid"), { nome: "Ninguém" })).status).toBe(404);
    // 401 sem Bearer.
    const semAuth = await h.app.request(org(h.orgs.luzia), {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ nome: "Sem token" }),
    });
    expect(semAuth.status).toBe(401);
  });

  it("Organização interna: não pode ser desativada nem excluída (422 ORGANIZACAO_INTERNA_PROTEGIDA)", async () => {
    const desativar = await call(h, "PUT", org(h.orgs.maxima), { ativa: false });
    expect(desativar.status).toBe(422);
    expect(desativar.body).toMatchObject({ error: "ORGANIZACAO_INTERNA_PROTEGIDA" });
    expect(typeof desativar.body.mensagem).toBe("string");

    const excluir = await call(h, "DELETE", org(h.orgs.maxima));
    expect(excluir.status).toBe(422);
    expect(excluir.body).toMatchObject({ error: "ORGANIZACAO_INTERNA_PROTEGIDA" });
    expect((await call(h, "GET", org(h.orgs.maxima))).body).toMatchObject({ ativa: true });
    expect(h.runtime.listOrganizationIds()).toContain(h.orgs.maxima);
  });

  it("DELETE /organizacoes/:orgId: exclui cliente com usuários/concessões/auditoria em cascata e devolve 404 para inexistente", async () => {
    // Organização cliente com usuários, papéis e histórico: exclui em cascata e desregistra do runtime.
    const comUsuarios = await call(h, "DELETE", org(h.orgs.luzia));
    expect(comUsuarios.status).toBe(200);
    expect(comUsuarios.body).toMatchObject({ ok: true, organizationId: h.orgs.luzia });
    expect((await call(h, "GET", org(h.orgs.luzia))).status).toBe(404);
    expect(h.runtime.listOrganizationIds()).not.toContain(h.orgs.luzia);

    // Organização com concessão (e histórico `concessao.criada`): também exclui em cascata sem vazar segredo.
    const criada = await call(h, "POST", "/api/admin/organizacoes", { slug: "fazenda-auditada", nome: "Fazenda Auditada", tipo: "cliente" });
    expect(criada.status).toBe(201);
    const concessao = await call(h, "POST", org(criada.body.id, "/concessoes"), {
      toolKey: "erp-auditada",
      nome: "ERP da Fazenda Auditada",
      tipo: "rest_api",
      modo: "leitura",
      endpointUrl: "https://erp.example.com/api",
      secret: SEGREDO_CONCESSAO,
    });
    expect(concessao.status).toBe(201);
    const auditada = await call(h, "DELETE", org(criada.body.id));
    expect(auditada.status).toBe(200);
    expect(JSON.stringify(auditada.body)).not.toContain(SEGREDO_CONCESSAO);
    expect((await call(h, "GET", org(criada.body.id))).status).toBe(404);

    expect((await call(h, "DELETE", org(INEXISTENTE))).status).toBe(404);
  });

  it("POST /organizacoes: a Máxima é a única interna; sem tipo, a Organização nova é cliente", async () => {
    const segunda = await call(h, "POST", "/api/admin/organizacoes", { slug: "maxima-2", nome: "Máxima 2", tipo: "interna" });
    expect(segunda.status).toBe(422);
    expect(segunda.body).toMatchObject({ error: "ORGANIZACAO_INTERNA_UNICA" });
    expect(String(segunda.body.mensagem)).toContain("toda Organização nova é cliente");
    const todas = await call<{ organizacoes: Array<{ slug: string; tipo: string }> }>(h, "GET", "/api/admin/organizacoes");
    expect(todas.body.organizacoes.filter((o) => o.tipo === "interna").map((o) => o.slug)).toEqual(["maxima-agronegocios"]);

    const semTipo = await call(h, "POST", "/api/admin/organizacoes", { slug: "fazenda-sem-tipo", nome: "Fazenda Sem Tipo" });
    expect(semTipo.status).toBe(201);
    expect(semTipo.body).toMatchObject({ slug: "fazenda-sem-tipo", tipo: "cliente" });
    expect(h.runtime.listOrganizationIds()).toContain(semTipo.body.id);
  });

  it("DELETE de Organização cliente vazia: cascata, some do GET/runtime e audita na interna", async () => {
    const criada = await call(h, "POST", "/api/admin/organizacoes", { slug: "fazenda-vazia", nome: "Fazenda Vazia", tipo: "cliente" });
    expect(criada.status).toBe(201);
    const vaziaId = criada.body.id as string;
    expect(h.runtime.listOrganizationIds()).toContain(vaziaId);
    expect((await call(h, "POST", org(vaziaId, "/unidades"), { nome: "Retiro Único", tipo: "fazenda" })).status).toBe(201);
    expect((await call(h, "POST", org(vaziaId, "/papeis"), { nome: "Gerente", nivelPermissao: 3 })).status).toBe(201);

    const del = await call(h, "DELETE", org(vaziaId));
    expect(del.status).toBe(200);
    expect(del.body).toMatchObject({ ok: true, organizationId: vaziaId, slug: "fazenda-vazia" });
    expect(del.body.removidos).toMatchObject({ unidades: 1, papeis: 1 });

    expect((await call(h, "GET", org(vaziaId))).status).toBe(404);
    expect((await call<{ organizacoes: Array<{ id: string }> }>(h, "GET", "/api/admin/organizacoes")).body.organizacoes.map((o) => o.id)).not.toContain(
      vaziaId,
    );
    expect(h.runtime.listOrganizationIds()).not.toContain(vaziaId);
    expect((await call(h, "DELETE", org(vaziaId))).status).toBe(404);

    const audit = await call<{ auditLogs: Array<{ eventType: string; payload: Json }> }>(
      h,
      "GET",
      org(h.orgs.maxima, "/audit-logs?eventType=organizacao.excluida"),
    );
    expect(audit.status).toBe(200);
    expect(audit.body.auditLogs).toHaveLength(1);
    expect(audit.body.auditLogs[0]!.payload).toMatchObject({
      organizationId: vaziaId,
      slug: "fazenda-vazia",
      nome: "Fazenda Vazia",
      removidos: { unidades: 1, papeis: 1 },
    });
  });

  it("SAA-99 · operador de nível baixo em DELETE /organizacoes/:orgId recebe 403 e o audit registra negado", async () => {
    const authUserId = "77777777-7777-4777-8777-777777777777";
    const renan = (await h.store.listUsuarios(h.orgs.maxima)).find((u) => u.nome.startsWith("Renan"))!;
    await h.store.updateUsuario(h.orgs.maxima, renan.id, { authUserId });

    const res = await h.app.request(org(h.orgs.luzia), {
      method: "DELETE",
      headers: { ...AUTH, "x-operator-id": authUserId },
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: "NIVEL_INSUFICIENTE" });
    expect((await call(h, "GET", org(h.orgs.luzia))).status).toBe(200);

    const logs = await h.store.listAuditLogs(h.orgs.maxima, { eventType: "admin.autorizacao_nivel" });
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      userId: renan.id,
      payload: {
        operadorId: renan.id,
        operador: expect.stringMatching(/^Renan/),
        decisao: "negado",
        nivelExigido: 4,
        nivelEfetivo: 0,
        metodo: "DELETE",
        rota: org(h.orgs.luzia),
        escopo: "interno",
      },
    });
  });

  it("SAA-99 · operador Nível 4 interno exclui a Organização e o audit registra permitido", async () => {
    const authUserId = "88888888-8888-4888-8888-888888888888";
    const marcelo = (await h.store.listUsuarios(h.orgs.maxima)).find((u) => u.nome.startsWith("Marcelo"))!;
    await h.store.updateUsuario(h.orgs.maxima, marcelo.id, { authUserId });

    const res = await h.app.request(org(h.orgs.luzia), {
      method: "DELETE",
      headers: { ...AUTH, "x-operator-id": authUserId },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, organizationId: h.orgs.luzia });
    expect(await h.store.getOrganizacao(h.orgs.luzia)).toBeNull();
    expect(h.runtime.listOrganizationIds()).not.toContain(h.orgs.luzia);

    const logs = await h.store.listAuditLogs(h.orgs.maxima, { eventType: "admin.autorizacao_nivel" });
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      userId: marcelo.id,
      payload: {
        operadorId: marcelo.id,
        operador: expect.stringMatching(/^Marcelo/),
        decisao: "permitido",
        nivelExigido: 4,
        nivelEfetivo: 4,
        metodo: "DELETE",
        rota: org(h.orgs.luzia),
        escopo: "interno",
      },
    });
    expect(await h.store.listAuditLogs(h.orgs.maxima, { eventType: "organizacao.excluida" })).toHaveLength(1);
  });

  describe("SAA-195 · recorte de Nível por Unidade/Centro de Custo", () => {
    async function criarRestritos() {
      const maxima = h.orgs.maxima;
      const unidadeA = (await h.store.listUnidades(maxima)).find((u) => u.nome === "Fábrica Goiânia")!;
      const unidadeB = (await h.store.listUnidades(maxima)).find((u) => u.nome === "Sede Consultoria Goiânia")!;
      const ccX = randomUUID();
      const criar = async (nome: string, escopo: { unidadeIds?: string[]; centroCustoIds?: string[] }) => {
        const u = await h.store.createUsuario(maxima, { nome, telefoneWhatsapp: `5562${String(randomBytes(4).readUInt32BE(0) % 1_000_000_000).padStart(9, "0")}` });
        const p = await h.store.createPapel(maxima, { nome: `${nome} papel`, nivelPermissao: 4, ...escopo });
        await h.store.atribuirPapel(maxima, u.id, p.id);
        const authUserId = randomUUID();
        await h.store.updateUsuario(maxima, u.id, { authUserId });
        return { u, authUserId };
      };
      return {
        unidadeA,
        unidadeB,
        ccX,
        unidade: await criar("Restrito Unidade", { unidadeIds: [unidadeA.id] }),
        cc: await criar("Restrito CC", { centroCustoIds: [ccX] }),
      };
    }

    function appComEscopo(authUserId: string, nivel: 2 | 4, organizationId: string) {
      const app = new Hono();
      app.onError((err, c) => c.json({ error: err instanceof GovernanceError ? err.code : "ERRO" }, err instanceof GovernanceError && err.code === "NIVEL_INSUFICIENTE" ? 403 : 500));
      app.use("*", async (c, next) => { c.set("operadorResolvido", await h.runtime.agentManager.resolverOperador(authUserId)); await next(); });
      const escopo = (c: Context) => ({
        ...(c.req.query("unidadeId") ? { unidadeId: c.req.query("unidadeId") } : {}),
        ...(c.req.query("centroCustoId") ? { centroCustoId: c.req.query("centroCustoId") } : {}),
      });
      app.post("/nivel", requireNivel(nivel, { store: h.store, manager: h.runtime.agentManager }, { organizationId, escopo }), (c) => c.json({ ok: true }));
      return app;
    }

    it("C4-1: Nível 4 restrito a 1 Unidade recebe 403 no DELETE de Organização e não vira I4 em cliente", async () => {
      const r = await criarRestritos();
      const del = await h.app.request(org(h.orgs.luzia), { method: "DELETE", headers: { ...AUTH, "x-operator-id": r.unidade.authUserId } });
      expect(del.status).toBe(403);
      expect(await del.json()).toMatchObject({ error: "NIVEL_INSUFICIENTE" });
      expect((await call(h, "GET", org(h.orgs.luzia))).status).toBe(200);
      const audit = await h.store.listAuditLogs(h.orgs.maxima, { eventType: "admin.autorizacao_nivel" });
      expect(audit[0]).toMatchObject({
        userId: r.unidade.u.id,
        payload: { decisao: "negado", nivelExigido: 4, nivelEfetivo: 0, escopo: "interno" },
      });
      const cliente = await appComEscopo(r.unidade.authUserId, 4, h.orgs.agua).request("/nivel", { method: "POST" });
      expect(cliente.status).toBe(403);
    });

    it("C4-2/3: Unidade A passa e B falha; CC X passa, CC Y e Unidade inteira sem CC falham; audit registra o alvo", async () => {
      const r = await criarRestritos();
      const u = appComEscopo(r.unidade.authUserId, 4, h.orgs.maxima);
      expect((await u.request(`/nivel?unidadeId=${r.unidadeA.id}`, { method: "POST" })).status).toBe(200);
      expect((await u.request(`/nivel?unidadeId=${r.unidadeB.id}`, { method: "POST" })).status).toBe(403);
      const cc = appComEscopo(r.cc.authUserId, 4, h.orgs.maxima);
      expect((await cc.request(`/nivel?centroCustoId=${r.ccX}`, { method: "POST" })).status).toBe(200);
      expect((await cc.request(`/nivel?centroCustoId=${randomUUID()}`, { method: "POST" })).status).toBe(403);
      expect((await cc.request(`/nivel?unidadeId=${r.unidadeA.id}`, { method: "POST" })).status).toBe(403);
      const logs = await h.store.listAuditLogs(h.orgs.maxima, { eventType: "admin.autorizacao_nivel" });
      const payloads = logs.map((l) => l.payload as { unidadeId?: string; centroCustoId?: string; decisao?: string });
      expect(payloads.some((p) => p.unidadeId === r.unidadeA.id && p.decisao === "permitido")).toBe(true);
      expect(payloads.some((p) => p.centroCustoId === r.ccX && p.decisao === "permitido")).toBe(true);
    });

    it("C4-4/5: Nível 4 irrestrito passa em plataforma, Unidade e CC; Carteira em cliente mantém o nível", async () => {
      const r = await criarRestritos();
      const marcelo = (await h.store.listUsuarios(h.orgs.maxima)).find((x) => x.nome.startsWith("Marcelo"))!;
      const authM = "99999999-9999-4999-8999-999999999999";
      await h.store.updateUsuario(h.orgs.maxima, marcelo.id, { authUserId: authM });
      const irrestrito = appComEscopo(authM, 4, h.orgs.maxima);
      expect((await irrestrito.request("/nivel", { method: "POST" })).status).toBe(200);
      expect((await irrestrito.request(`/nivel?unidadeId=${r.unidadeA.id}`, { method: "POST" })).status).toBe(200);
      expect((await irrestrito.request(`/nivel?centroCustoId=${r.ccX}`, { method: "POST" })).status).toBe(200);
      const renan = (await h.store.listUsuarios(h.orgs.maxima)).find((x) => x.nome.startsWith("Renan"))!;
      const authR = "77777777-7777-4777-8777-777777777777";
      await h.store.updateUsuario(h.orgs.maxima, renan.id, { authUserId: authR });
      expect((await appComEscopo(authR, 2, h.orgs.agua).request("/nivel", { method: "POST" })).status).toBe(200);
      expect((await appComEscopo(authR, 4, h.orgs.agua).request("/nivel", { method: "POST" })).status).toBe(403);
      expect((await h.store.listPapeis(h.orgs.agua)).find((x) => x.nome === "Produtor / Gestor Geral")?.unidadeIds).toEqual([]);
      const telaB2B = (await h.store.listTelasVermelhas(h.orgs.agua)).find((t) => t.workflowRunId === "wf-demo-b2b-002")!;
      const vitor = (await h.store.listUsuarios(h.orgs.agua)).find((x) => x.nome.startsWith("Vitor"))!;
      const b2b1 = await h.store.decidirTelaVermelha(h.orgs.agua, { telaId: telaB2B.id, aprovador: { userId: vitor.id, organizationId: h.orgs.agua }, decisao: "aprovada" });
      const b2b2 = await h.store.decidirTelaVermelha(h.orgs.agua, { telaId: telaB2B.id, aprovador: { userId: marcelo.id, organizationId: h.orgs.maxima }, decisao: "aprovada" });
      expect([b2b1.status, b2b2.status]).toEqual(["aberta", "aprovada"]);
    });
  });

  // -------------------------------------------------------------------------
  // Unidades
  // -------------------------------------------------------------------------
  it("Unidades: PUT edita, DELETE barra referenciada (409) e apaga a livre", async () => {
    const unidadesAgua = (await call<{ unidades: Array<{ id: string; nome: string }> }>(h, "GET", org(h.orgs.agua, "/unidades"))).body.unidades;
    const conf = unidadesAgua.find((u) => u.nome === "Retiro Confinamento Central")!;

    const upd = await call(h, "PUT", org(h.orgs.agua, `/unidades/${conf.id}`), { nome: "Retiro Confinamento Norte", tipo: "fabrica" });
    expect(upd.status).toBe(200);
    expect(upd.body).toMatchObject({ id: conf.id, organizationId: h.orgs.agua, nome: "Retiro Confinamento Norte", tipo: "fabrica" });
    const depois = (await call<{ unidades: Array<{ id: string; nome: string; tipo: string }> }>(h, "GET", org(h.orgs.agua, "/unidades"))).body.unidades;
    expect(depois.find((u) => u.id === conf.id)).toMatchObject({ nome: "Retiro Confinamento Norte", tipo: "fabrica" });

    expect((await call(h, "PUT", org(h.orgs.agua, `/unidades/${conf.id}`), {})).status).toBe(400);
    expect((await call(h, "PUT", org(h.orgs.agua, `/unidades/${conf.id}`), { tipo: "castelo" })).status).toBe(400);
    expect((await call(h, "PUT", org(h.orgs.agua, `/unidades/${conf.id}`), { organizationId: h.orgs.luzia })).status).toBe(400);
    // Unidade de outra Organização / inexistente => 404.
    expect((await call(h, "PUT", org(h.orgs.luzia, `/unidades/${conf.id}`), { nome: "Invasão" })).status).toBe(404);
    expect((await call(h, "PUT", org(h.orgs.agua, `/unidades/${INEXISTENTE}`), { nome: "Ninguém" })).status).toBe(404);

    // Referenciada por grupo WhatsApp e por escopo de Papel => 409.
    const ref = await call(h, "DELETE", org(h.orgs.agua, `/unidades/${conf.id}`));
    expect(ref.status).toBe(409);
    expect(ref.body).toMatchObject({ error: "CONFLITO" });

    const livre = await call<{ id: string }>(h, "POST", org(h.orgs.agua, "/unidades"), { nome: "Retiro Avulso", tipo: "fazenda" });
    expect(livre.status).toBe(201);
    expect((await call(h, "DELETE", org(h.orgs.luzia, `/unidades/${livre.body.id}`))).status).toBe(404);
    expect(await call(h, "DELETE", org(h.orgs.agua, `/unidades/${livre.body.id}`))).toEqual({ status: 200, body: { ok: true } });
    expect((await call<{ unidades: Array<{ id: string }> }>(h, "GET", org(h.orgs.agua, "/unidades"))).body.unidades.map((u) => u.id)).not.toContain(
      livre.body.id,
    );
    expect((await call(h, "DELETE", org(h.orgs.agua, `/unidades/${livre.body.id}`))).status).toBe(404);
  });

  // -------------------------------------------------------------------------
  // Usuários
  // -------------------------------------------------------------------------
  it("DELETE /usuarios/:userId remove o usuário com cascata de Papéis e Carteiras", async () => {
    const usuarios = (await call<{ usuarios: unknown[] }>(h, "GET", org(h.orgs.maxima, "/usuarios"))).body.usuarios.map((u) => UsuarioComPapeisSchema.parse(u));
    const renan = usuarios.find((u) => u.nome.startsWith("Renan"))!;
    expect(renan.papeis.length).toBeGreaterThan(0);
    const carteirasAntes = (await call<{ carteiras: unknown[] }>(h, "GET", org(h.orgs.maxima, "/carteiras"))).body.carteiras.map((c) =>
      CarteiraDetalhadaSchema.parse(c),
    );
    expect(carteirasAntes.filter((c) => c.usuarioId === renan.id)).toHaveLength(2);

    // Usuário de outra Organização / inexistente => 404.
    expect((await call(h, "DELETE", org(h.orgs.luzia, `/usuarios/${renan.id}`))).status).toBe(404);
    expect((await call(h, "DELETE", org(h.orgs.maxima, `/usuarios/${INEXISTENTE}`))).status).toBe(404);

    expect(await call(h, "DELETE", org(h.orgs.maxima, `/usuarios/${renan.id}`))).toEqual({ status: 200, body: { ok: true } });
    const restantes = (await call<{ usuarios: Array<{ id: string }> }>(h, "GET", org(h.orgs.maxima, "/usuarios"))).body.usuarios;
    expect(restantes.map((u) => u.id)).not.toContain(renan.id);
    const carteirasDepois = (await call<{ carteiras: Array<{ usuarioId: string }> }>(h, "GET", org(h.orgs.maxima, "/carteiras"))).body.carteiras;
    expect(carteirasDepois).toHaveLength(carteirasAntes.length - 2);
    expect(carteirasDepois.some((c) => c.usuarioId === renan.id)).toBe(false);
    expect((await call(h, "DELETE", org(h.orgs.maxima, `/usuarios/${renan.id}`))).status).toBe(404);
  });

  // -------------------------------------------------------------------------
  // Papéis
  // -------------------------------------------------------------------------
  it("Papéis: PUT edita Nível/escopo e DELETE remove com cascata de atribuições", async () => {
    const papeis = (await call<{ papeis: unknown[] }>(h, "GET", org(h.orgs.luzia, "/papeis"))).body.papeis.map((p) => PapelResponseSchema.parse(p));
    const gerente = papeis.find((p) => p.nivelPermissao === 3)!;

    const upd = await call(h, "PUT", org(h.orgs.luzia, `/papeis/${gerente.id}`), { nome: "Gerente Geral", nivelPermissao: 2, unidadeIds: [] });
    expect(upd.status).toBe(200);
    expect(PapelResponseSchema.parse(upd.body)).toMatchObject({ id: gerente.id, nome: "Gerente Geral", nivelPermissao: 2, unidadeIds: [] });
    const lista = (await call<{ papeis: unknown[] }>(h, "GET", org(h.orgs.luzia, "/papeis"))).body.papeis.map((p) => PapelResponseSchema.parse(p));
    expect(lista.find((p) => p.id === gerente.id)).toMatchObject({ nome: "Gerente Geral", nivelPermissao: 2 });

    expect((await call(h, "PUT", org(h.orgs.luzia, `/papeis/${gerente.id}`), { nivelPermissao: 7 })).status).toBe(400);
    expect((await call(h, "PUT", org(h.orgs.luzia, `/papeis/${gerente.id}`), {})).status).toBe(400);
    expect((await call(h, "PUT", org(h.orgs.luzia, `/papeis/${gerente.id}`), { organizationId: h.orgs.agua })).status).toBe(400);
    expect((await call(h, "PUT", org(h.orgs.agua, `/papeis/${gerente.id}`), { nome: "Invasão" })).status).toBe(404);
    expect((await call(h, "PUT", org(h.orgs.luzia, `/papeis/${INEXISTENTE}`), { nome: "Ninguém" })).status).toBe(404);

    // Papel atribuído a um usuário: DELETE remove a atribuição junto.
    const novo = await call<{ id: string }>(h, "POST", org(h.orgs.luzia, "/papeis"), { nome: "Temporário", nivelPermissao: 1 });
    const helena = (await h.store.listUsuarios(h.orgs.luzia)).find((u) => u.nome.startsWith("Helena"))!;
    expect((await call(h, "POST", org(h.orgs.luzia, `/usuarios/${helena.id}/papeis`), { papelId: novo.body.id })).status).toBe(201);

    expect((await call(h, "DELETE", org(h.orgs.agua, `/papeis/${novo.body.id}`))).status).toBe(404);
    expect(await call(h, "DELETE", org(h.orgs.luzia, `/papeis/${novo.body.id}`))).toEqual({ status: 200, body: { ok: true } });
    const papeisHelena = (await call<{ papeis: Array<{ id: string }> }>(h, "GET", org(h.orgs.luzia, `/usuarios/${helena.id}/papeis`))).body.papeis;
    expect(papeisHelena.map((p) => p.id)).not.toContain(novo.body.id);
    expect((await call<{ papeis: Array<{ id: string }> }>(h, "GET", org(h.orgs.luzia, "/papeis"))).body.papeis.map((p) => p.id)).not.toContain(
      novo.body.id,
    );
    expect((await call(h, "DELETE", org(h.orgs.luzia, `/papeis/${novo.body.id}`))).status).toBe(404);
  });

  // -------------------------------------------------------------------------
  // Carteiras
  // -------------------------------------------------------------------------
  it("PUT /carteiras/:carteiraId muda o Nível sem recriar a Carteira", async () => {
    const carteiras = (await call<{ carteiras: unknown[] }>(h, "GET", org(h.orgs.maxima, "/carteiras"))).body.carteiras.map((c) =>
      CarteiraDetalhadaSchema.parse(c),
    );
    const alvo = carteiras.find((c) => c.usuarioNome.startsWith("Renan") && c.targetOrganizationSlug === "fazenda-santa-luzia")!;
    expect(alvo.nivelPermissao).toBe(2);

    const upd = await call(h, "PUT", org(h.orgs.maxima, `/carteiras/${alvo.id}`), { nivelPermissao: 3 });
    expect(upd.status).toBe(200);
    expect(CarteiraDetalhadaSchema.parse(upd.body)).toMatchObject({ id: alvo.id, nivelPermissao: 3, targetOrganizationSlug: "fazenda-santa-luzia" });
    const depois = (await call<{ carteiras: unknown[] }>(h, "GET", org(h.orgs.maxima, "/carteiras"))).body.carteiras.map((c) =>
      CarteiraDetalhadaSchema.parse(c),
    );
    expect(depois).toHaveLength(carteiras.length);
    expect(depois.find((c) => c.id === alvo.id)!.nivelPermissao).toBe(3);

    expect((await call(h, "PUT", org(h.orgs.maxima, `/carteiras/${alvo.id}`), { nivelPermissao: 7 })).status).toBe(400);
    expect((await call(h, "PUT", org(h.orgs.maxima, `/carteiras/${alvo.id}`), {})).status).toBe(400);
    expect((await call(h, "PUT", org(h.orgs.maxima, `/carteiras/${alvo.id}`), { nivelPermissao: 1, usuarioId: alvo.usuarioId })).status).toBe(400);
    expect((await call(h, "PUT", org(h.orgs.maxima, `/carteiras/${INEXISTENTE}`), { nivelPermissao: 1 })).status).toBe(404);
    expect((await call(h, "PUT", org(h.orgs.luzia, `/carteiras/${alvo.id}`), { nivelPermissao: 1 })).status).toBe(404);
    expect((await h.app.request(org(h.orgs.maxima, `/carteiras/${alvo.id}`), { method: "PUT" })).status).toBe(401);
  });

  // -------------------------------------------------------------------------
  // Grupos WhatsApp
  // -------------------------------------------------------------------------
  it("PUT /grupos/:grupoId edita nome/unidade/estado (wahaGroupId imutável)", async () => {
    const grupo = (await call<{ grupos: Array<{ id: string; wahaGroupId: string }> }>(h, "GET", org(h.orgs.agua, "/grupos"))).body.grupos[0]!;

    const upd = await call(h, "PUT", org(h.orgs.agua, `/grupos/${grupo.id}`), { nome: "Confinamento — Turno Noite", unidadeId: null, ativo: false });
    expect(upd.status).toBe(200);
    expect(upd.body).toMatchObject({ id: grupo.id, wahaGroupId: grupo.wahaGroupId, nome: "Confinamento — Turno Noite", unidadeId: null, ativo: false });
    const depois = (await call<{ grupos: Array<Json> }>(h, "GET", org(h.orgs.agua, "/grupos"))).body.grupos.find((g) => g.id === grupo.id);
    expect(depois).toMatchObject({ nome: "Confinamento — Turno Noite", unidadeId: null, ativo: false });

    expect((await call(h, "PUT", org(h.orgs.agua, `/grupos/${grupo.id}`), { wahaGroupId: "123-456@g.us" })).status).toBe(400);
    expect((await call(h, "PUT", org(h.orgs.agua, `/grupos/${grupo.id}`), {})).status).toBe(400);
    expect((await call(h, "PUT", org(h.orgs.luzia, `/grupos/${grupo.id}`), { nome: "Invasão" })).status).toBe(404);
    expect((await call(h, "PUT", org(h.orgs.agua, `/grupos/${INEXISTENTE}`), { nome: "Ninguém" })).status).toBe(404);
  });

  // -------------------------------------------------------------------------
  // Sessões WAHA
  // -------------------------------------------------------------------------
  it("PUT /sessoes-waha/:sessionName muda o perfil de risco e re-registra no canal", async () => {
    expect(h.runtime.channel.getRiskProfile("maxima-comercial")).toBe("commercial");
    const upd = await call(h, "PUT", org(h.orgs.maxima, "/sessoes-waha/maxima-comercial"), { riskProfile: "internal", status: "STOPPED" });
    expect(upd.status).toBe(200);
    expect(upd.body).toMatchObject({ sessionName: "maxima-comercial", organizationId: h.orgs.maxima, riskProfile: "internal", status: "STOPPED", registradoNoCanal: true });
    expect(h.runtime.channel.getRiskProfile("maxima-comercial")).toBe("internal");
    expect(h.runtime.config.waha.sessions["maxima-comercial"]).toBe("internal");
    const lista = (await call<{ sessoes: Array<Json> }>(h, "GET", org(h.orgs.maxima, "/sessoes-waha"))).body.sessoes;
    expect(lista.find((s) => s.sessionName === "maxima-comercial")).toMatchObject({ riskProfile: "internal", status: "STOPPED", registradoNoCanal: true });

    expect((await call(h, "PUT", org(h.orgs.maxima, "/sessoes-waha/maxima-comercial"), { riskProfile: "vip" })).status).toBe(400);
    expect((await call(h, "PUT", org(h.orgs.maxima, "/sessoes-waha/maxima-comercial"), {})).status).toBe(400);
    expect((await call(h, "PUT", org(h.orgs.maxima, "/sessoes-waha/maxima-comercial"), { sessionName: "outra" })).status).toBe(400);
    // Sessão de outra Organização / inexistente => 404 (e nada muda no canal).
    expect((await call(h, "PUT", org(h.orgs.luzia, "/sessoes-waha/maxima-comercial"), { riskProfile: "farm" })).status).toBe(404);
    expect((await call(h, "PUT", org(h.orgs.maxima, "/sessoes-waha/inexistente"), { riskProfile: "farm" })).status).toBe(404);
    expect(h.runtime.channel.getRiskProfile("maxima-comercial")).toBe("internal");
  });

  it("DELETE /sessoes-waha/:sessionName: 409 se usada por grupo; senão remove do store e do canal", async () => {
    const emUso = await call(h, "DELETE", org(h.orgs.agua, "/sessoes-waha/maxima-fazendas"));
    expect(emUso.status).toBe(409);
    expect(emUso.body).toMatchObject({ error: "CONFLITO" });
    expect(h.runtime.channel.getRiskProfile("maxima-fazendas")).toBe("farm");

    // Sessão de outra Organização => 404 (não remove do canal).
    expect((await call(h, "DELETE", org(h.orgs.luzia, "/sessoes-waha/maxima-comercial"))).status).toBe(404);
    expect(h.runtime.channel.getRiskProfile("maxima-comercial")).toBe("commercial");

    expect(await call(h, "DELETE", org(h.orgs.maxima, "/sessoes-waha/maxima-comercial"))).toEqual({ status: 200, body: { ok: true } });
    const lista = (await call<{ sessoes: Array<{ sessionName: string }> }>(h, "GET", org(h.orgs.maxima, "/sessoes-waha"))).body.sessoes;
    expect(lista.map((s) => s.sessionName)).toEqual(["maxima-interno"]);
    expect(h.runtime.channel.getRiskProfile("maxima-comercial")).toBeUndefined();
    expect(h.runtime.config.waha.sessions["maxima-comercial"]).toBeUndefined();
    expect((await call(h, "DELETE", org(h.orgs.maxima, "/sessoes-waha/maxima-comercial"))).status).toBe(404);

    // Liberada do grupo, a sessão da fazenda pode ser removida.
    const grupo = (await call<{ grupos: Array<{ id: string }> }>(h, "GET", org(h.orgs.agua, "/grupos"))).body.grupos[0]!;
    expect((await call(h, "DELETE", org(h.orgs.agua, `/grupos/${grupo.id}`))).status).toBe(200);
    expect((await call(h, "DELETE", org(h.orgs.agua, "/sessoes-waha/maxima-fazendas"))).status).toBe(200);
    expect(h.runtime.channel.getRiskProfile("maxima-fazendas")).toBeUndefined();
  });
});
