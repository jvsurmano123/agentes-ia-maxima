/**
 * API de Administração completa (migration 0003) + bootstrap.
 * (A Central de IA — conexões, funções e modelos — tem a sua suíte: central-ia.test.ts.)
 *
 * Sem rede: InMemoryGovernanceStore, `fetch`/DNS injetados nos testes de conexão e
 * modelos roteirizados. Toda resposta HTTP é inspecionada para garantir que NENHUMA
 * chave/segredo em texto puro vaze.
 */
import { randomBytes } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { InMemoryChannelDriver, InMemoryMessageQueue } from "@maxima/channel-whatsapp";
import { InMemoryGovernanceStore } from "@maxima/governance-db";
import {
  AgendamentoResponseSchema,
  AuthMeResponseSchema,
  CarteiraDetalhadaSchema,
  ExecutarAgendamentoResponseSchema,
  MetricasAuditoriaResponseSchema,
  PapelResponseSchema,
  SessaoWahaResponseSchema,
  TestarConexaoResponseSchema,
  UsuarioComPapeisSchema,
  UsuarioResponseSchema,
} from "@maxima/shared-types";
import { ToolRegistry } from "@maxima/tool-registry";
import { isBlockedAddress, probeConcessao, probeConexaoIa, type FetchLike, type LookupLike } from "../admin/probes.js";
import { createApp } from "../app.js";
import { createTestConfig, type MaximaServerConfig } from "../config.js";
import { bootstrapOrganizations, sessionNameForProfile } from "../dev-seed.js";
import { loadEnvFiles, redactSecrets } from "../env.js";
import { buildPgConnectionOptions } from "../memory/memory.js";
import type { ModelResolver } from "../models/model-resolver.js";
import { createScriptedModel, type ScriptedReply } from "../models/scripted-model.js";
import { createMaximaRuntime, type MaximaRuntime } from "../runtime.js";

const TOKEN = "test-admin-token";
const AUTH = { authorization: `Bearer ${TOKEN}` };
const ENV_ANTHROPIC_KEY = "sk-ant-env-0123456789abcdefSEGREDO";
const NOVA_SENHA_CONCESSAO = "rotacionado-segredo-concessao-XYZ987";
const SEED_SECRETS = ["dev-erp-ob-token", "dev-central-maxima-token", "dev-maxsync-token", "dev-farmtell-token", "dev-pluggy-secret"];
const ALL_SECRETS = [ENV_ANTHROPIC_KEY, NOVA_SENHA_CONCESSAO, ...SEED_SECRETS];

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------
function scriptedResolver(respond: () => ScriptedReply | Promise<ScriptedReply>): ModelResolver {
  const executor = createScriptedModel({ modelId: "anthropic/claude-scripted", respond });
  const auditor = createScriptedModel({ modelId: "google/gemini-scripted", respond: () => ({ text: '{"veredito":"APROVADO","divergencias":[],"parecer":"ok"}' }) });
  return {
    resolve: ({ role }) => {
      const handle = role === "auditor" ? auditor : executor;
      return handle.model;
    },
    describe: ({ role }) =>
      role === "auditor" ? { modelId: "google/gemini-scripted", family: "google" } : { modelId: "anthropic/claude-scripted", family: "anthropic" },
  };
}

interface Harness {
  runtime: MaximaRuntime;
  store: InMemoryGovernanceStore;
  queue: InMemoryMessageQueue;
  config: MaximaServerConfig;
  app: ReturnType<typeof createApp>;
  bodies: string[];
  fetchCalls: Array<{ url: string; headers: Record<string, string> }>;
  setFetch(handler: FetchLike): void;
  orgs: { maxima: string; agua: string; luzia: string };
}

interface HarnessOptions {
  store?: InMemoryGovernanceStore;
  env?: Record<string, string | undefined>;
  config?: Partial<MaximaServerConfig>;
  respond?: () => ScriptedReply | Promise<ScriptedReply>;
}

const fakeLookup: LookupLike = async (host) => {
  if (host === "metadata.interno.example") return [{ address: "169.254.169.254", family: 4 }];
  return [{ address: "93.184.216.34", family: 4 }];
};

/** Rotina sai direto pelo provedor, sem fila (ADR-0024): conta o que chegou nele. */
const enviadasPeloProvedor = (h: Harness) => (h.runtime.driver as InMemoryChannelDriver).getSentMessages();

async function createHarness(opts: HarnessOptions = {}): Promise<Harness> {
  const store = opts.store ?? new InMemoryGovernanceStore({ vaultKey: randomBytes(32).toString("hex"), cadastroInicial: true });
  const config = createTestConfig({ cronTickMs: 0, ...(opts.config ?? {}) });
  const queue = new InMemoryMessageQueue();
  const runtime = await createMaximaRuntime({
    config,
    store,
    modelResolver: scriptedResolver(opts.respond ?? (() => ({ text: "Rotina de campo pronta: tratos e leitura de cocho organizados." }))),
    toolRegistry: new ToolRegistry(),
    channel: { driver: new InMemoryChannelDriver({ sessions: config.waha.sessions }), queue },
    enableMemory: false,
    enableObservability: false,
    env: opts.env ?? { ANTHROPIC_API_KEY: ENV_ANTHROPIC_KEY },
  });
  await bootstrapOrganizations(runtime);
  const bodies: string[] = [];
  const fetchCalls: Harness["fetchCalls"] = [];
  let handler: FetchLike = async () => new Response("{}", { status: 200 });
  const app = createApp(runtime, {
    fetch: async (url, init) => {
      const headers: Record<string, string> = {};
      new Headers(init?.headers).forEach((v, k) => (headers[k] = v));
      fetchCalls.push({ url, headers });
      return handler(url, init);
    },
    lookup: fakeLookup,
  });
  const all = await store.listAllOrganizacoes();
  const bySlug = (slug: string) => all.find((o) => o.slug === slug)!.id;
  return {
    runtime,
    store,
    queue,
    config,
    app,
    bodies,
    fetchCalls,
    setFetch: (h) => (handler = h),
    orgs: { maxima: bySlug("maxima-agronegocios"), agua: bySlug("fazenda-agua-chapada"), luzia: bySlug("fazenda-santa-luzia") },
  };
}

async function call<T = Record<string, unknown>>(
  h: Harness,
  method: string,
  path: string,
  payload?: unknown,
  operador?: string,
): Promise<{ status: number; body: T }> {
  const res = await h.app.request(path, {
    method,
    headers: { ...AUTH, ...(operador ? { "x-operator-id": operador } : {}), ...(payload !== undefined ? { "content-type": "application/json" } : {}) },
    ...(payload !== undefined ? { body: JSON.stringify(payload) } : {}),
  });
  const text = await res.text();
  h.bodies.push(text);
  return { status: res.status, body: (text ? JSON.parse(text) : null) as T };
}

const org = (id: string, suffix = "") => `/api/admin/organizacoes/${id}${suffix}`;

function assertNoSecrets(h: Harness): void {
  for (const text of h.bodies) for (const secret of ALL_SECRETS) expect(text.includes(secret), `segredo vazou: ${secret.slice(0, 6)}…`).toBe(false);
}

// ---------------------------------------------------------------------------
// Bootstrap / seed
// ---------------------------------------------------------------------------
describe("Bootstrap das Organizações", () => {
  it("roda o seed UMA vez quando o store está vazio e nunca duplica em reinícios", async () => {
    const store = new InMemoryGovernanceStore({ vaultKey: randomBytes(32).toString("hex") });
    const h1 = await createHarness({ store });
    const orgs1 = await store.listAllOrganizacoes();
    expect(orgs1.map((o) => o.slug).sort()).toEqual(["fazenda-agua-chapada", "fazenda-santa-luzia", "maxima-agronegocios"]);
    const usuarios1 = (await Promise.all(orgs1.map((o) => store.listUsuarios(o.id)))).flat().length;
    const agend1 = (await Promise.all(orgs1.map((o) => store.listAgendamentos(o.id)))).flat();
    // Rotinas da metodologia: compilado 7h, contas 10h, rotina de campo, trato 10h, PDCA mensal e cobrança dos planos.
    expect(agend1).toHaveLength(7);
    expect(agend1.map((a) => [a.agentId, a.cronExpr, a.timezone]).sort()).toEqual([
      ["fazenda-campo-rotina", "0 7 * * *", "America/Sao_Paulo"],
      ["fazenda-confinamento", "0 10 * * *", "America/Sao_Paulo"],
      ["fazenda-pdca-resultado", "0 8 * * *", "America/Sao_Paulo"],
      ["fazenda-pdca-resultado", "0 9 5 * *", "America/Sao_Paulo"],
      ["max-caixa-orcamento", "0 7 * * 1-5", "America/Sao_Paulo"],
      ["max-contas-conciliacao", "0 10 * * 1-5", "America/Sao_Paulo"],
      ["max-pdca-carteira", "0 8 * * 1-5", "America/Sao_Paulo"],
    ]);
    expect(agend1.filter((a) => a.payload.rotina === "cobranca_plano_acao")).toHaveLength(2);
    const niveis = new Set((await Promise.all(orgs1.map((o) => store.listPapeis(o.id)))).flat().map((p) => p.nivelPermissao));
    expect([...niveis].sort()).toEqual([0, 1, 2, 3, 4]);
    // Sessões WAHA usam os NOMES configurados (WAHA_SESSIONS é indexado por nome, não por perfil).
    const sessoes = (await Promise.all(orgs1.map((o) => store.listSessoesWaha(o.id)))).flat();
    expect(sessoes.map((s) => s.sessionName).sort()).toEqual(["maxima-comercial", "maxima-fazendas", "maxima-interno"]);
    const grupos = await store.listGruposWhatsapp(h1.orgs.agua);
    expect(grupos[0]!.sessionId).toBe("maxima-fazendas");
    expect(h1.runtime.listOrganizationIds().sort()).toEqual(orgs1.map((o) => o.id).sort());
    await h1.runtime.stop();

    // "Reinício": novo runtime sobre o MESMO store.
    const config = createTestConfig({ cronTickMs: 0 });
    const runtime2 = await createMaximaRuntime({ config, store, enableMemory: false, enableObservability: false, modelResolver: scriptedResolver(() => ({ text: "ok" })) });
    const boot = await bootstrapOrganizations(runtime2);
    expect(boot.seeded).toBe(false);
    expect(boot.organizacoes).toHaveLength(3);
    expect(await store.listAllOrganizacoes()).toHaveLength(3);
    expect((await Promise.all(orgs1.map((o) => store.listUsuarios(o.id)))).flat()).toHaveLength(usuarios1);
    expect(runtime2.listOrganizationIds()).toHaveLength(3);
    await runtime2.stop();
  });

  it("sessionNameForProfile resolve o nome configurado para cada perfil de risco", () => {
    const sessions = { "maxima-interno": "internal", "maxima-fazendas": "farm" } as const;
    expect(sessionNameForProfile(sessions, "farm", "x")).toBe("maxima-fazendas");
    expect(sessionNameForProfile(sessions, "commercial", "maxima-comercial")).toBe("maxima-comercial");
  });
});

// ---------------------------------------------------------------------------
// Endpoints administrativos
// ---------------------------------------------------------------------------
describe("API de Administração completa", () => {
  let h: Harness;
  beforeEach(async () => {
    h = await createHarness();
  });
  afterEach(async () => {
    if (!h) return;
    assertNoSecrets(h);
    await h.runtime.stop();
  });

  it("GET /organizacoes lista TODAS as Organizações do store", async () => {
    const extra = await h.store.createOrganizacao({ slug: "fazenda-nova", nome: "Fazenda Nova", tipo: "cliente" });
    const res = await call<{ organizacoes: Array<{ id: string }> }>(h, "GET", "/api/admin/organizacoes");
    expect(res.status).toBe(200);
    expect(res.body.organizacoes).toHaveLength(4);
    expect(h.runtime.listOrganizationIds()).toContain(extra.id);
    expect((await h.app.request("/api/admin/organizacoes")).status).toBe(401);
  });

  it("Usuários: lista com Papéis, cria, valida, detecta conflito e atualiza", async () => {
    const lista = await call<{ usuarios: unknown[] }>(h, "GET", org(h.orgs.maxima, "/usuarios"));
    expect(lista.status).toBe(200);
    const usuarios = lista.body.usuarios.map((u) => UsuarioComPapeisSchema.parse(u));
    expect(usuarios.find((u) => u.nome.startsWith("Marcelo"))).toMatchObject({ maxNivelPermissao: 4, authUserId: null });
    expect(usuarios.find((u) => u.nome.startsWith("Renan"))!.papeis[0]!.nivelPermissao).toBe(2);

    const criado = await call(h, "POST", org(h.orgs.luzia, "/usuarios"), { nome: "Carla Souza", telefoneWhatsapp: "+5564999990099", email: "carla@santaluzia.com.br" });
    expect(criado.status).toBe(201);
    const carla = UsuarioResponseSchema.parse(criado.body);
    const semPapel = (await call<{ usuarios: unknown[] }>(h, "GET", org(h.orgs.luzia, "/usuarios"))).body.usuarios
      .map((u) => UsuarioComPapeisSchema.parse(u))
      .find((u) => u.id === carla.id)!;
    expect(semPapel).toMatchObject({ papeis: [], maxNivelPermissao: null });

    expect((await call(h, "POST", org(h.orgs.luzia, "/usuarios"), { nome: "X", telefoneWhatsapp: "1" })).status).toBe(400);
    expect((await call(h, "POST", org(h.orgs.luzia, "/usuarios"), { nome: "Duplicado", telefoneWhatsapp: "+5564999990099" })).status).toBe(409);

    const upd = await call(h, "PUT", org(h.orgs.luzia, `/usuarios/${carla.id}`), { nome: "Carla S. Souza", ativo: false });
    expect(upd.status).toBe(200);
    expect(UsuarioResponseSchema.parse(upd.body)).toMatchObject({ nome: "Carla S. Souza", ativo: false });
    expect((await call(h, "PUT", org(h.orgs.luzia, `/usuarios/${carla.id}`), {})).status).toBe(400);
    expect((await call(h, "PUT", org(h.orgs.luzia, "/usuarios/00000000-0000-4000-8000-000000000000"), { nome: "Ninguém" })).status).toBe(404);
    expect((await call(h, "GET", org("00000000-0000-4000-8000-000000000000", "/usuarios"))).status).toBe(404);
  });

  it("Papéis: lista, cria, atribui e revoga (404 ao revogar de novo)", async () => {
    const papeis = (await call<{ papeis: unknown[] }>(h, "GET", org(h.orgs.luzia, "/papeis"))).body.papeis.map((p) => PapelResponseSchema.parse(p));
    expect(papeis.map((p) => p.nivelPermissao).sort()).toEqual([0, 3]);
    const novo = await call<{ id: string }>(h, "POST", org(h.orgs.luzia, "/papeis"), { nome: "Produtora", nivelPermissao: 4 });
    expect(novo.status).toBe(201);
    expect((await call(h, "POST", org(h.orgs.luzia, "/papeis"), { nome: "Inválido", nivelPermissao: 9 })).status).toBe(400);
    const helena = (await h.store.listUsuarios(h.orgs.luzia)).find((u) => u.nome.startsWith("Helena"))!;
    expect((await call(h, "POST", org(h.orgs.luzia, `/usuarios/${helena.id}/papeis`), { papelId: novo.body.id })).status).toBe(201);
    const del = await call(h, "DELETE", org(h.orgs.luzia, `/usuarios/${helena.id}/papeis/${novo.body.id}`));
    expect(del).toEqual({ status: 200, body: { ok: true } });
    expect((await call(h, "DELETE", org(h.orgs.luzia, `/usuarios/${helena.id}/papeis/${novo.body.id}`))).status).toBe(404);
  });

  it("Carteiras: formato detalhado e exclusão", async () => {
    const res = await call<{ carteiras: unknown[] }>(h, "GET", org(h.orgs.maxima, "/carteiras"));
    expect(res.status).toBe(200);
    const carteiras = res.body.carteiras.map((c) => CarteiraDetalhadaSchema.parse(c));
    expect(carteiras).toHaveLength(4);
    const alvo = carteiras.find((c) => c.usuarioNome.startsWith("Renan") && c.targetOrganizationSlug === "fazenda-santa-luzia")!;
    expect(alvo).toMatchObject({ targetOrganizationNome: "Fazenda Santa Luzia", nivelPermissao: 2 });
    expect(await call(h, "DELETE", org(h.orgs.maxima, `/carteiras/${alvo.id}`))).toEqual({ status: 200, body: { ok: true } });
    expect((await call<{ carteiras: unknown[] }>(h, "GET", org(h.orgs.maxima, "/carteiras"))).body.carteiras).toHaveLength(3);
    expect((await call(h, "DELETE", org(h.orgs.maxima, `/carteiras/${alvo.id}`))).status).toBe(404);
  });

  it("Grupos WhatsApp: valida @g.us, cria e exclui", async () => {
    expect((await call(h, "POST", org(h.orgs.agua, "/grupos"), { wahaGroupId: "123@c.us", nome: "Grupo X", sessionId: "maxima-fazendas" })).status).toBe(400);
    const novo = await call<{ id: string }>(h, "POST", org(h.orgs.agua, "/grupos"), {
      wahaGroupId: "5527999990010-1700000999@g.us",
      nome: "Pastagem — Água Chapada",
      sessionId: "maxima-fazendas",
    });
    expect(novo.status).toBe(201);
    expect((await call<{ grupos: unknown[] }>(h, "GET", org(h.orgs.agua, "/grupos"))).body.grupos).toHaveLength(2);
    expect(await call(h, "DELETE", org(h.orgs.agua, `/grupos/${novo.body.id}`))).toEqual({ status: 200, body: { ok: true } });
    expect((await call(h, "DELETE", org(h.orgs.agua, `/grupos/${novo.body.id}`))).status).toBe(404);
  });

  it("Sessões WAHA: lista do store, cria registrando no canal e QR exige Organização dona", async () => {
    const lista = await call<{ sessoes: Array<Record<string, unknown>> }>(h, "GET", org(h.orgs.maxima, "/sessoes-waha"));
    expect(lista.body.sessoes.map((s) => SessaoWahaResponseSchema.parse(s).sessionName).sort()).toEqual(["maxima-comercial", "maxima-interno"]);
    expect(lista.body.sessoes.every((s) => s.registradoNoCanal === true)).toBe(true);

    expect((await call(h, "POST", org(h.orgs.luzia, "/sessoes-waha"), { sessionName: "Nome Inválido", riskProfile: "farm" })).status).toBe(400);
    const nova = await call<Record<string, unknown>>(h, "POST", org(h.orgs.luzia, "/sessoes-waha"), { sessionName: "santa-luzia-campo", riskProfile: "farm" });
    expect(nova.status).toBe(201);
    expect(nova.body.registradoNoCanal).toBe(true);
    expect(h.runtime.channel.getRiskProfile("santa-luzia-campo")).toBe("farm");
    expect((await call(h, "POST", org(h.orgs.luzia, "/sessoes-waha"), { sessionName: "santa-luzia-campo", riskProfile: "farm" })).status).toBe(409);

    expect((await call(h, "POST", org(h.orgs.luzia, "/sessoes-waha/maxima-interno/qr"))).status).toBe(404);
    expect((await call(h, "POST", org(h.orgs.luzia, "/sessoes-waha/inexistente/qr"))).status).toBe(404);
    const qr = await call<{ sessionName: string; qrPayload: string }>(h, "POST", org(h.orgs.luzia, "/sessoes-waha/santa-luzia-campo/qr"));
    expect(qr.status).toBe(200);
    expect(qr.body.qrPayload.length).toBeGreaterThan(0);
  });

  it("Concessões: edição com rotação de segredo, teste de conexão (fetch injetado), SSRF e exclusão", async () => {
    const concessoes = (await call<{ concessoes: Array<{ id: string; toolKey: string }> }>(h, "GET", org(h.orgs.agua, "/concessoes"))).body.concessoes;
    const maxsync = concessoes.find((c) => c.toolKey === "maxsync-mcp")!;
    const upd = await call<Record<string, unknown>>(h, "PUT", org(h.orgs.agua, `/concessoes/${maxsync.id}`), {
      nome: "MaxSync (Água Chapada) — v2",
      secret: NOVA_SENHA_CONCESSAO,
    });
    expect(upd.status).toBe(200);
    expect(upd.body).toMatchObject({ nome: "MaxSync (Água Chapada) — v2", hasSecret: true });
    expect((await call(h, "PUT", org(h.orgs.agua, `/concessoes/${maxsync.id}`), {})).status).toBe(400);

    // 200 → alcançável e aceito; o segredo vai SOMENTE no cabeçalho de saída.
    h.setFetch(async () => new Response("{}", { status: 200 }));
    const ok = await call(h, "POST", org(h.orgs.agua, `/concessoes/${maxsync.id}/testar`));
    expect(ok.status).toBe(200);
    expect(TestarConexaoResponseSchema.parse(ok.body)).toMatchObject({ ok: true, statusCode: 200 });
    expect(h.fetchCalls.at(-1)!.headers.authorization).toBe(`Bearer ${NOVA_SENHA_CONCESSAO}`);

    // 401 → alcançável, credencial recusada.
    h.setFetch(async () => new Response("nope", { status: 401 }));
    const recusada = TestarConexaoResponseSchema.parse((await call(h, "POST", org(h.orgs.agua, `/concessoes/${maxsync.id}/testar`))).body);
    expect(recusada).toMatchObject({ ok: false, statusCode: 401 });
    expect(recusada.mensagem).toMatch(/credencial foi recusada/);

    // Timeout / DNS → ok=false sem statusCode.
    h.setFetch(async () => {
      throw Object.assign(new Error("aborted"), { name: "AbortError" });
    });
    const timeout = TestarConexaoResponseSchema.parse((await call(h, "POST", org(h.orgs.agua, `/concessoes/${maxsync.id}/testar`))).body);
    expect(timeout).toMatchObject({ ok: false, statusCode: null });
    expect(timeout.mensagem).toMatch(/Tempo esgotado/);
    h.setFetch(async () => {
      throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } });
    });
    expect(TestarConexaoResponseSchema.parse((await call(h, "POST", org(h.orgs.agua, `/concessoes/${maxsync.id}/testar`))).body).mensagem).toMatch(/DNS/);

    // SSRF: endpoint de metadados nunca é contactado.
    const chamadasAntes = h.fetchCalls.length;
    await call(h, "PUT", org(h.orgs.agua, `/concessoes/${maxsync.id}`), { endpointUrl: "http://169.254.169.254/latest/meta-data" });
    const ssrf = TestarConexaoResponseSchema.parse((await call(h, "POST", org(h.orgs.agua, `/concessoes/${maxsync.id}/testar`))).body);
    expect(ssrf.ok).toBe(false);
    expect(ssrf.mensagem).toMatch(/bloqueado/);
    await call(h, "PUT", org(h.orgs.agua, `/concessoes/${maxsync.id}`), { endpointUrl: "https://metadata.interno.example/v1" });
    expect(TestarConexaoResponseSchema.parse((await call(h, "POST", org(h.orgs.agua, `/concessoes/${maxsync.id}/testar`))).body).ok).toBe(false);
    expect(h.fetchCalls.length).toBe(chamadasAntes);

    // Pluggy sem endpoint usa api.pluggy.ai e não envia o segredo como Bearer.
    const pluggy = concessoes.find((c) => c.toolKey === "pluggy-open-finance")!;
    h.setFetch(async () => new Response("{}", { status: 404 }));
    const pl = TestarConexaoResponseSchema.parse((await call(h, "POST", org(h.orgs.agua, `/concessoes/${pluggy.id}/testar`))).body);
    expect(pl).toMatchObject({ ok: true, statusCode: 404 });
    expect(h.fetchCalls.at(-1)!.url).toMatch(/^https:\/\/api\.pluggy\.ai/);
    expect(h.fetchCalls.at(-1)!.headers.authorization).toBeUndefined();

    // Audit log do teste (sem segredo).
    const logs = await h.store.listAuditLogs(h.orgs.agua, { eventType: "concessao.teste_conexao" });
    expect(logs.length).toBeGreaterThanOrEqual(5);
    expect(JSON.stringify(logs)).not.toContain(NOVA_SENHA_CONCESSAO);

    // Concessão de outra Organização → 404; exclusão.
    expect((await call(h, "POST", org(h.orgs.luzia, `/concessoes/${maxsync.id}/testar`))).status).toBe(404);
    expect(await call(h, "DELETE", org(h.orgs.agua, `/concessoes/${maxsync.id}`))).toEqual({ status: 200, body: { ok: true } });
    expect((await call(h, "DELETE", org(h.orgs.agua, `/concessoes/${maxsync.id}`))).status).toBe(404);
  });

  it("Rotinas: valida agente/cron, cria com fuso padrão, edita, executa agora e o cron enxerga as mudanças", async () => {
    expect((await call(h, "POST", org(h.orgs.agua, "/agendamentos"), { agentId: "agente-inexistente", cronExpr: "0 7 * * *" })).status).toBe(400);
    expect((await call(h, "POST", org(h.orgs.agua, "/agendamentos"), { agentId: "fazenda-campo-rotina", cronExpr: "99 7 * * *" })).status).toBe(400);
    expect((await call(h, "POST", org(h.orgs.agua, "/agendamentos"), { agentId: "fazenda-campo-rotina", cronExpr: "0 7 * *" })).status).toBe(400);
    expect((await call(h, "POST", org(h.orgs.agua, "/agendamentos"), { agentId: "fazenda-campo-rotina", cronExpr: "0 7 * * *", timezone: "Marte/Olympus" })).status).toBe(400);

    const criado = await call(h, "POST", org(h.orgs.agua, "/agendamentos"), { agentId: "fazenda-campo-rotina", cronExpr: "30 7 * * 1-5", payload: { prompt: "Rotina das 7h30." } });
    expect(criado.status).toBe(201);
    const ag = AgendamentoResponseSchema.parse(criado.body);
    expect(ag).toMatchObject({ timezone: "America/Sao_Paulo", ativo: true, ultimaExecucaoEm: null });

    // SAA-212: a rotina nasce bloqueada e o cron não a dispara às 07:30 de Brasília (10:30Z).
    expect(ag.modoEnvio).toBe("bloqueada");
    expect(await h.runtime.cron.tick(new Date("2099-12-16T10:30:00Z"))).toEqual([]);

    const upd = await call(h, "PUT", org(h.orgs.agua, `/agendamentos/${ag.id}`), { ativo: false, cronExpr: "0 9 * * *", modoEnvio: "real" });
    // SAA-226: a edição comum ignora `modoEnvio`; só a rota própria, de Nível 4, muda o modo.
    expect(AgendamentoResponseSchema.parse(upd.body)).toMatchObject({ ativo: false, cronExpr: "0 9 * * *", modoEnvio: "bloqueada" });
    expect(await h.runtime.cron.tick(new Date("2099-12-16T12:00:00Z"))).toEqual([]);
    expect((await call(h, "PUT", org(h.orgs.agua, `/agendamentos/${ag.id}`), { agentId: "nao-existe" })).status).toBe(400);

    // C3: "Executar agora" na rotina bloqueada, sem MAXIMA_ROTINAS_MODO, envia uma vez.
    const enviadas = enviadasPeloProvedor(h).length;
    const exec = await call(h, "POST", org(h.orgs.agua, `/agendamentos/${ag.id}/executar`), { versao: AgendamentoResponseSchema.parse(upd.body).versao }, await loginDoOperador(h));
    expect(exec.status).toBe(200);
    expect(enviadasPeloProvedor(h).length - enviadas).toBe(1);
    const out = ExecutarAgendamentoResponseSchema.parse(exec.body);
    expect(out.ok).toBe(true);
    expect(out.texto).toContain("Rotina de campo pronta");
    expect(out.agendamento.ultimaExecucaoEm).not.toBeNull();
    const audit = await h.store.listAuditLogs(h.orgs.agua, { eventType: "agendamento.execucao_manual" });
    expect(audit[0]!.payload).toMatchObject({ agendamentoId: ag.id, ok: true });

    expect(await call(h, "DELETE", org(h.orgs.agua, `/agendamentos/${ag.id}`))).toEqual({ status: 200, body: { ok: true } });
    expect((await call(h, "POST", org(h.orgs.agua, `/agendamentos/${ag.id}/executar`), undefined, await loginDoOperador(h))).status).toBe(404);
    expect((await call(h, "DELETE", org(h.orgs.agua, `/agendamentos/${ag.id}`))).status).toBe(404);
  });

  it("Auditoria: filtros q/agentId/eventType, limite máximo e métricas", async () => {
    await h.store.appendAuditLog(h.orgs.agua, { correlationId: "corr-rbac-1", agentId: "fazenda-confinamento", eventType: "rbac.negado", payload: { code: "NIVEL_INSUFICIENTE" } });
    await h.store.appendAuditLog(h.orgs.agua, {
      correlationId: "corr-msg-1",
      agentId: "orquestrador",
      eventType: "mensagem.respondido",
      payload: { chatId: "5527@c.us", guardrails: ["antiHallucinationOutputGuard"] },
    });
    await h.store.appendAuditLog(h.orgs.agua, { correlationId: "corr-pi-1", agentId: "orquestrador", eventType: "mensagem.bloqueado", payload: { motivo: "prompt injection" } });

    const porQ = await call<{ auditLogs: Array<{ correlationId: string }> }>(h, "GET", org(h.orgs.agua, "/audit-logs?q=NIVEL_INSUF"));
    expect(porQ.body.auditLogs.map((l) => l.correlationId)).toEqual(["corr-rbac-1"]);
    const porAgente = await call<{ auditLogs: Array<{ agentId: string }> }>(h, "GET", org(h.orgs.agua, "/audit-logs?agentId=orquestrador"));
    expect(porAgente.body.auditLogs).toHaveLength(2);
    expect(porAgente.body.auditLogs.every((l) => l.agentId === "orquestrador")).toBe(true);
    const porTipo = await call<{ auditLogs: unknown[] }>(h, "GET", org(h.orgs.agua, "/audit-logs?eventType=rbac.negado&limit=10000"));
    expect(porTipo.body.auditLogs).toHaveLength(1);
    const limitado = await call<{ auditLogs: unknown[] }>(h, "GET", org(h.orgs.agua, "/audit-logs?limit=2"));
    expect(limitado.body.auditLogs).toHaveLength(2);

    const met = MetricasAuditoriaResponseSchema.parse((await call(h, "GET", org(h.orgs.agua, "/metricas-auditoria"))).body);
    expect(met.totalEventos).toBeGreaterThanOrEqual(3);
    expect(met.guardrails.porTipo).toEqual(
      expect.arrayContaining([
        { eventType: "rbac.negado", total: 1 },
        { eventType: "mensagem.bloqueado", total: 1 },
        { eventType: "guardrail.antiHallucinationOutputGuard", total: 1 },
      ]),
    );
    expect(met.guardrails.total).toBe(3);
    expect(met.telasVermelhas).toEqual({ abertas: 1, aprovadas: 0, rejeitadas: 0 });
    expect(met.ultimos7Dias).toHaveLength(7);
    expect(met.ultimos7Dias.at(-1)!.total).toBe(met.totalEventos);
    expect(met.porAgente.find((a) => a.agentId === "orquestrador")!.total).toBe(2);
  });

  it("GET /auth/me: vincula por e-mail, lista Organizações próprias + Carteira e não revincula", async () => {
    const authId = "11111111-1111-4111-8111-111111111111";
    expect((await call(h, "GET", "/api/admin/auth/me?authUserId=nao-uuid")).status).toBe(400);

    const anon = AuthMeResponseSchema.parse((await call(h, "GET", `/api/admin/auth/me?authUserId=${authId}`)).body);
    expect(anon).toMatchObject({ usuario: null, organizacoes: [], maxNivelPermissao: null, vinculadoAgora: false });

    const primeiro = AuthMeResponseSchema.parse(
      (await call(h, "GET", `/api/admin/auth/me?authUserId=${authId}&email=${encodeURIComponent("MARCELO@maximaagro.com.br")}`)).body,
    );
    expect(primeiro.vinculadoAgora).toBe(true);
    expect(primeiro.usuario).toMatchObject({ authUserId: authId });
    expect(primeiro.usuario!.nome).toMatch(/^Marcelo/);
    expect(primeiro.maxNivelPermissao).toBe(4);
    expect(primeiro.acessoAdmin).toBe(true);
    expect(primeiro.organizacoes.map((o) => [o.slug, o.via, o.nivelPermissao])).toEqual([
      ["maxima-agronegocios", "propria", 4],
      ["fazenda-agua-chapada", "carteira", 4],
      ["fazenda-santa-luzia", "carteira", 4],
    ]);

    // Nível 4 da Máxima enxerga também as fazendas fora da Carteira (ADR-0012).
    const nova = await call<{ id: string }>(h, "POST", "/api/admin/organizacoes", { slug: "fazenda-nova", nome: "Fazenda Nova", tipo: "cliente" });
    expect(nova.status).toBe(201);
    const comNova = AuthMeResponseSchema.parse((await call(h, "GET", `/api/admin/auth/me?authUserId=${authId}`)).body);
    expect(comNova.organizacoes.map((o) => [o.slug, o.via, o.nivelPermissao])).toContainEqual(["fazenda-nova", "nivel4", 4]);

    const segundo = AuthMeResponseSchema.parse((await call(h, "GET", `/api/admin/auth/me?authUserId=${authId}`)).body);
    expect(segundo).toMatchObject({ vinculadoAgora: false, usuario: { id: primeiro.usuario!.id } });

    // Outro authUserId com o mesmo e-mail: o usuário já está vinculado — não rouba o vínculo.
    const outro = AuthMeResponseSchema.parse(
      (await call(h, "GET", `/api/admin/auth/me?authUserId=22222222-2222-4222-8222-222222222222&email=marcelo@maximaagro.com.br`)).body,
    );
    expect(outro).toMatchObject({ usuario: null, organizacoes: [], vinculadoAgora: false });

    // Usuário de fazenda: o Admin é da equipe Máxima (ADR-0012) — vinculado, mas sem acesso.
    const vitorAuth = "33333333-3333-4333-8333-333333333333";
    const vitor = AuthMeResponseSchema.parse(
      (await call(h, "GET", `/api/admin/auth/me?authUserId=${vitorAuth}&email=vitor@aguachapada.com.br`)).body,
    );
    expect(vitor.usuario).not.toBeNull();
    expect(vitor).toMatchObject({ acessoAdmin: false, organizacoes: [], maxNivelPermissao: null });
    // E nenhuma rota do Admin responde para ele.
    const bloqueado = await h.app.request(org(h.orgs.agua, "/agentes"), { headers: { ...AUTH, "x-operator-id": vitorAuth } });
    expect(bloqueado.status).toBe(403);
    // O operador da equipe Máxima (Marcelo, Nível 4) segue com acesso.
    const liberado = await h.app.request(org(h.orgs.agua, "/agentes"), { headers: { ...AUTH, "x-operator-id": authId } });
    expect(liberado.status).toBe(200);

    // Usuário inativo nunca é vinculado.
    const helena = (await h.store.listUsuarios(h.orgs.luzia)).find((u) => u.nome.startsWith("Helena"))!;
    await h.store.updateUsuario(h.orgs.luzia, helena.id, { ativo: false });
    const inativo = AuthMeResponseSchema.parse(
      (await call(h, "GET", `/api/admin/auth/me?authUserId=44444444-4444-4444-8444-444444444444&email=helena@santaluzia.com.br`)).body,
    );
    expect(inativo.usuario).toBeNull();
    expect((await h.store.listAuditLogs(h.orgs.maxima, { eventType: "auth.vinculo_operador" }))).toHaveLength(1);
  });
});

describe("GET /auth/me — e-mail de bootstrap", () => {
  it("vincula o primeiro Nível 4 ativo e não vinculado da Organização interna", async () => {
    const h = await createHarness({ config: { bootstrapAdminEmail: "operador@maxima.dev" } });
    try {
      const authId = "55555555-5555-4555-8555-555555555555";
      const res = AuthMeResponseSchema.parse((await call(h, "GET", `/api/admin/auth/me?authUserId=${authId}&email=Operador@Maxima.dev`)).body);
      expect(res.vinculadoAgora).toBe(true);
      expect(res.usuario!.nome).toMatch(/^Marcelo/);
      expect(res.maxNivelPermissao).toBe(4);
      // Segundo operador com o mesmo e-mail de bootstrap: não há outro Nível 4 livre.
      const outro = AuthMeResponseSchema.parse(
        (await call(h, "GET", `/api/admin/auth/me?authUserId=66666666-6666-4666-8666-666666666666&email=operador@maxima.dev`)).body,
      );
      expect(outro.usuario).toBeNull();
    } finally {
      await h.runtime.stop();
    }
  });

  it("depois do primeiro login da equipe, o e-mail de partida não vincula mais ninguém", async () => {
    const h = await createHarness({ config: { bootstrapAdminEmail: "operador@maxima.dev" } });
    try {
      const renan = (await h.store.listUsuarios(h.orgs.maxima)).find((u) => u.nome.startsWith("Renan"))!;
      await h.store.updateUsuario(h.orgs.maxima, renan.id, { authUserId: "77777777-7777-4777-8777-777777777771" });
      const res = AuthMeResponseSchema.parse(
        (await call(h, "GET", `/api/admin/auth/me?authUserId=55555555-5555-4555-8555-555555555555&email=operador@maxima.dev`)).body,
      );
      expect(res).toMatchObject({ usuario: null, vinculadoAgora: false });
    } finally {
      await h.runtime.stop();
    }
  });
});

describe("Trava geral das rotinas (SAA-212)", () => {
  it.each([[undefined], ["real" as const]])(
    "MAXIMA_ROTINAS_MODO=%s: 2 Organizações e 3 rotinas ativas bloqueadas → 0 execuções, 0 envios, nenhum horário reivindicado",
    async (rotinasModo) => {
      const h = await createHarness({ config: rotinasModo ? { rotinasModo } : {} });
      try {
        expect(h.config.rotinasModo).toBe(rotinasModo ?? "desligado");
        for (const [orgId, cronExpr] of [[h.orgs.agua, "* * * * *"], [h.orgs.agua, "30 7 * * *"], [h.orgs.luzia, "* * * * *"]] as const) {
          await h.store.createAgendamento(orgId, { agentId: "fazenda-campo-rotina", cronExpr });
        }
        expect(await h.runtime.cron.tick(new Date("2099-12-16T10:30:00Z"))).toEqual([]);
        expect(h.queue.getOutboundJobs()).toEqual([]);
        expect(enviadasPeloProvedor(h)).toEqual([]);
        for (const orgId of [h.orgs.agua, h.orgs.luzia]) {
          const rotinas = await h.store.listAgendamentos(orgId, { somenteAtivos: true });
          expect(rotinas.map((a) => [a.modoEnvio, a.ultimaExecucaoEm])).toEqual(rotinas.map(() => ["bloqueada", null]));
          expect(await h.store.listAuditLogs(orgId, { eventType: "cron.execucao" })).toEqual([]);
        }
        // Defesa em profundidade: o runtime recusa a execução automática mesmo fora do dispatcher.
        const [ag] = await h.store.listAgendamentos(h.orgs.luzia, { somenteAtivos: true });
        const requestContext = (await h.runtime.cron.buildCronContext(ag!, new Date()))!;
        const job = { agendamento: ag!, requestContext, firedAt: new Date(), origem: "automatica" as const, modo: "real" as const };
        await expect(h.runtime.runScheduledJob(job)).rejects.toThrow("trava geral das rotinas");
        expect(h.queue.getOutboundJobs()).toEqual([]);
        expect(enviadasPeloProvedor(h)).toEqual([]);
      } finally {
        await h.runtime.stop();
      }
    },
  );
});

/** "Executar agora" exige um operador da equipe de Nível 4 identificado: aqui, o Renan da semente. */
async function loginDoOperador(h: Harness): Promise<string> {
  const login = "33333333-3333-4333-8333-333333333333";
  const renan = (await h.store.listUsuarios(h.orgs.maxima)).find((x) => x.nome.startsWith("Renan"))!;
  await h.store.updateUsuario(h.orgs.maxima, renan.id, { authUserId: login });
  const carteira = (await h.store.listCarteirasDaOrg(h.orgs.maxima)).find((c) => c.usuarioId === renan.id && c.targetOrganizationId === h.orgs.agua)!;
  await h.store.updateCarteira(h.orgs.maxima, carteira.id, 4);
  return login;
}

const versaoDe = async (h: Harness, id: string): Promise<string> =>
  ((await call(h, "GET", org(h.orgs.agua, "/agendamentos"))).body as { agendamentos: Array<{ id: string; versao: string }> }).agendamentos.find((a) => a.id === id)!.versao;

describe("Rotina com falha de LLM", () => {
  it("POST /executar devolve ok=false com erro (HTTP 200) sem derrubar o servidor", async () => {
    const h = await createHarness({
      respond: () => {
        throw new Error("Provedor indisponível (simulado) — Bearer sk-ant-abcdefghijk");
      },
    });
    try {
      const ag = (await h.store.listAgendamentos(h.orgs.agua))[0]!;
      const versao = await versaoDe(h, ag.id);
      const res = await call(h, "POST", org(h.orgs.agua, `/agendamentos/${ag.id}/executar`), { versao }, await loginDoOperador(h));
      expect(res.status).toBe(200);
      const out = ExecutarAgendamentoResponseSchema.parse(res.body);
      expect(out.ok).toBe(false);
      expect(out.erro).toContain("Provedor indisponível");
      expect(out.erro).not.toContain("sk-ant-abcdefghijk");
      expect(out.agendamento.ultimaExecucaoEm).not.toBeNull();
      const audit = await h.store.listAuditLogs(h.orgs.agua, { eventType: "agendamento.execucao_manual" });
      expect(audit).toHaveLength(1);
      expect(audit[0]!.payload).toMatchObject({ ok: false });
      expect(JSON.stringify(audit)).not.toContain("sk-ant-abcdefghijk");
      expect((await call(h, "GET", "/health")).status).toBe(200);
    } finally {
      await h.runtime.stop();
    }
  });
});

// ---------------------------------------------------------------------------
// Probes (unitários), anti-SSRF, conexão Postgres e .env
// ---------------------------------------------------------------------------
describe("Probes e utilitários de boot", () => {
  it("anti-SSRF bloqueia link-local/metadados e aceita endereços públicos", () => {
    expect(isBlockedAddress("169.254.169.254")).toBe(true);
    expect(isBlockedAddress("::ffff:169.254.10.1")).toBe(true);
    expect(isBlockedAddress("::ffff:a9fe:a9fe")).toBe(true);
    expect(isBlockedAddress("::ffff:808:808")).toBe(false);
    expect(isBlockedAddress("fe80::1")).toBe(true);
    expect(isBlockedAddress("0.0.0.0")).toBe(true);
    expect(isBlockedAddress("93.184.216.34")).toBe(false);
    expect(isBlockedAddress("2001:db8::1")).toBe(false);
  });

  it("probe de Concessão: tipos sem endpoint e bloqueio de metadados sem chamar a rede", async () => {
    let chamadas = 0;
    const fetch: FetchLike = async () => {
      chamadas++;
      return new Response(null, { status: 200 });
    };
    const semUrl = await probeConcessao({ concessao: { tipo: "mcp_http", endpointUrl: undefined, toolKey: "x" }, secret: null }, { fetch });
    expect(semUrl.ok).toBe(false);
    const det = await probeConcessao({ concessao: { tipo: "deterministic", endpointUrl: undefined, toolKey: "x" }, secret: null }, { fetch });
    expect(det.ok).toBe(true);
    const meta = await probeConcessao(
      { concessao: { tipo: "rest_api", endpointUrl: "http://metadata.google.internal/computeMetadata/v1", toolKey: "x" }, secret: "s" },
      { fetch },
    );
    expect(meta.ok).toBe(false);
    expect(chamadas).toBe(0);
    const prov = await probeConexaoIa({ provider: "google", apiKey: "k", endpoint: "http://169.254.169.254/v1" }, { fetch });
    expect(prov.ok).toBe(false);
    expect(chamadas).toBe(0);
  });

  it("DATABASE_URL do Supavisor vira SSL explícito sem parâmetros libpq na URL", () => {
    const supa = buildPgConnectionOptions("postgresql://u:p@aws-0-sa-east-1.pooler.supabase.com:5432/postgres?uselibpqcompat=true&sslmode=require");
    expect(supa.ssl).toEqual({ rejectUnauthorized: false });
    expect(supa.connectionString).not.toMatch(/sslmode|uselibpqcompat/);
    expect(buildPgConnectionOptions("postgres://u:p@127.0.0.1:5432/db").ssl).toBeUndefined();
    expect(buildPgConnectionOptions("postgres://u:p@h/db?sslmode=verify-full").ssl).toEqual({ rejectUnauthorized: true });
    expect(buildPgConnectionOptions("postgres://u:p@h/db?sslmode=disable").ssl).toBe(false);
  });

  it("loadEnvFiles nunca sobrescreve variáveis existentes e ignora arquivos ausentes", () => {
    const dir = mkdtempSync(join(tmpdir(), "maxima-env-"));
    const file = join(dir, ".env");
    writeFileSync(file, 'MAXIMA_TESTE_A="do-arquivo"\nMAXIMA_TESTE_B=b-arquivo\n');
    const target: Record<string, string | undefined> = { MAXIMA_TESTE_A: "do-shell" };
    const out = loadEnvFiles([join(dir, "nao-existe.env"), file], target);
    expect(out).toEqual({ arquivos: [file], aplicadas: 1 });
    expect(target).toEqual({ MAXIMA_TESTE_A: "do-shell", MAXIMA_TESTE_B: "b-arquivo" });
    expect(redactSecrets("falha em postgresql://user:senha@host/db com Bearer abc.def")).toBe("falha em postgresql://*** com Bearer ***");
  });
});

// ---------------------------------------------------------------------------
// SAA-100 — Nível 4 nas escritas de usuários, papéis, concessões e WAHA
// ---------------------------------------------------------------------------
describe("SAA-100 · Nível 4 nas escritas de usuários, papéis, concessões e sessões WAHA", () => {
  const N4 = "11111111-1111-4111-8111-111111111111";
  const N2 = "22222222-2222-4222-8222-222222222222";
  let h: Harness;
  let auditados: Array<{ metodo: string; rota: string; decisao: string }>;

  beforeEach(async () => {
    h = await createHarness();
    auditados = [];
    for (const [nome, authUserId] of [
      ["Marcelo", N4],
      ["Renan", N2],
    ] as const) {
      const u = (await h.store.listUsuarios(h.orgs.maxima)).find((x) => x.nome.startsWith(nome))!;
      await h.store.updateUsuario(h.orgs.maxima, u.id, { authUserId });
    }
  });
  afterEach(async () => {
    await h.runtime.stop();
  });

  async function callNivel(metodo: string, rota: string, operador: string, payload?: unknown) {
    const r = await call(h, metodo, rota, payload, operador);
    auditados.push({ metodo, rota, decisao: r.status === 403 ? "negado" : "permitido" });
    return r;
  }

  async function conferirAuditoria(): Promise<void> {
    const logs = await h.store.listAuditLogs(h.orgs.maxima, { eventType: "admin.autorizacao_nivel", limit: 500 });
    for (const e of auditados) {
      const achou = logs.some((l) => {
        const p = l.payload as { metodo?: string; rota?: string; decisao?: string };
        return p.metodo === e.metodo && p.rota === e.rota && p.decisao === e.decisao;
      });
      expect(achou, `auditoria ausente: ${e.metodo} ${e.rota} ${e.decisao}`).toBe(true);
    }
  }

  it("usuários: 403 para Nível 2 e 2xx para Nível 4 em POST/PUT/DELETE, com auditoria", async () => {
    const base = org(h.orgs.agua, "/usuarios");
    const vitor = (await h.store.listUsuarios(h.orgs.agua)).find((x) => x.nome.startsWith("Vitor"))!;
    const novo = { nome: "Usuário SAA-100", telefoneWhatsapp: "+5562999990901" };
    expect((await callNivel("POST", base, N2, novo)).status).toBe(403);
    expect((await callNivel("PUT", `${base}/${vitor.id}`, N2, { nome: "Invasão" })).status).toBe(403);
    expect((await callNivel("DELETE", `${base}/${vitor.id}`, N2)).status).toBe(403);

    const criado = await callNivel("POST", base, N4, novo);
    expect(criado.status).toBe(201);
    const id = (criado.body as { id: string }).id;
    expect((await callNivel("PUT", `${base}/${id}`, N4, { nome: "Usuário SAA-100 editado" })).status).toBe(200);
    expect((await callNivel("DELETE", `${base}/${id}`, N4)).status).toBe(200);
    await conferirAuditoria();
  });

  it("papéis e papéis do usuário: 403 para Nível 2 e 2xx para Nível 4 nas 5 rotas, com auditoria", async () => {
    const papeis = org(h.orgs.agua, "/papeis");
    const usuarios = org(h.orgs.agua, "/usuarios");
    const vitor = (await h.store.listUsuarios(h.orgs.agua)).find((x) => x.nome.startsWith("Vitor"))!;
    const papel = (await h.store.listPapeis(h.orgs.agua)).find((x) => x.nome.startsWith("Vaqueiro"))!;
    expect((await callNivel("POST", papeis, N2, { nome: "Papel SAA-100", nivelPermissao: 1 })).status).toBe(403);
    expect((await callNivel("PUT", `${papeis}/${papel.id}`, N2, { nome: "Invasão" })).status).toBe(403);
    expect((await callNivel("DELETE", `${papeis}/${papel.id}`, N2)).status).toBe(403);
    expect((await callNivel("POST", `${usuarios}/${vitor.id}/papeis`, N2, { papelId: papel.id })).status).toBe(403);
    expect((await callNivel("DELETE", `${usuarios}/${vitor.id}/papeis/${papel.id}`, N2)).status).toBe(403);

    const criado = await callNivel("POST", papeis, N4, { nome: "Papel SAA-100", nivelPermissao: 1 });
    expect(criado.status).toBe(201);
    const papelId = (criado.body as { id: string }).id;
    expect((await callNivel("PUT", `${papeis}/${papelId}`, N4, { nome: "Papel SAA-100 editado" })).status).toBe(200);
    expect((await callNivel("POST", `${usuarios}/${vitor.id}/papeis`, N4, { papelId })).status).toBe(201);
    expect((await callNivel("DELETE", `${usuarios}/${vitor.id}/papeis/${papelId}`, N4)).status).toBe(200);
    expect((await callNivel("DELETE", `${papeis}/${papelId}`, N4)).status).toBe(200);
    await conferirAuditoria();
  });

  it("concessões: 403 para Nível 2 e 2xx para Nível 4 em PUT/DELETE/testar/OAuth, com auditoria", async () => {
    const concessoes = org(h.orgs.agua, "/concessoes");
    const lista = (await call<{ concessoes: Array<{ id: string; toolKey: string }> }>(h, "GET", concessoes)).body.concessoes;
    const base = `${concessoes}/${lista.find((c) => c.toolKey === "maxsync-mcp")!.id}`;
    const redirect = { redirectUri: "https://admin.maxima.example/oauth/callback" };
    expect((await callNivel("PUT", base, N2, { nome: "Invasão" })).status).toBe(403);
    expect((await callNivel("POST", `${base}/testar`, N2)).status).toBe(403);
    expect((await callNivel("POST", `${base}/oauth/start`, N2, redirect)).status).toBe(403);
    expect((await callNivel("POST", `${base}/oauth/disconnect`, N2)).status).toBe(403);
    expect((await callNivel("DELETE", base, N2)).status).toBe(403);

    h.setFetch(async () => new Response("{}", { status: 200 }));
    const config = {
      auth: {
        tipo: "oauth2",
        authorizationEndpoint: "https://auth.maxima.example/authorize",
        tokenEndpoint: "https://auth.maxima.example/token",
        clientId: "cid-saa100",
      },
    };
    expect((await callNivel("PUT", base, N4, { nome: "MaxSync (N4)", config })).status).toBe(200);
    expect((await callNivel("POST", `${base}/testar`, N4)).status).toBe(200);
    expect((await callNivel("POST", `${base}/oauth/start`, N4, redirect)).status).toBe(200);
    expect((await callNivel("POST", `${base}/oauth/disconnect`, N4)).status).toBe(200);
    expect((await callNivel("DELETE", base, N4)).status).toBe(200);
    await conferirAuditoria();
  });

  it("sessões WAHA: DELETE 403 para Nível 2 e 2xx para Nível 4, com auditoria", async () => {
    const rota = org(h.orgs.maxima, "/sessoes-waha/maxima-comercial");
    expect((await callNivel("DELETE", rota, N2)).status).toBe(403);
    expect(h.runtime.channel.getRiskProfile("maxima-comercial")).toBe("commercial");
    expect((await callNivel("DELETE", rota, N4)).status).toBe(200);
    expect(h.runtime.channel.getRiskProfile("maxima-comercial")).toBeUndefined();
    await conferirAuditoria();
  });
});

describe("SAA-226 · modo de envio da rotina só com Nível 4", () => {
  const N4 = "11111111-1111-4111-8111-111111111111";
  const N3 = "33333333-3333-4333-8333-333333333333";

  it("Nível 3 recebe 403, outra Organização 404, valor inválido 400; Nível 4 muda com auditoria e o GET expõe", async () => {
    const h = await createHarness();
    try {
      const usuarios = await h.store.listUsuarios(h.orgs.maxima);
      const marcelo = usuarios.find((x) => x.nome.startsWith("Marcelo"))!;
      const renan = usuarios.find((x) => x.nome.startsWith("Renan"))!;
      await h.store.updateUsuario(h.orgs.maxima, marcelo.id, { authUserId: N4 });
      await h.store.updateUsuario(h.orgs.maxima, renan.id, { authUserId: N3 });
      const carteira = (await h.store.listCarteirasDaOrg(h.orgs.maxima)).find((c) => c.usuarioId === renan.id && c.targetOrganizationId === h.orgs.agua)!;
      await h.store.updateCarteira(h.orgs.maxima, carteira.id, 3);
      const ag = await h.store.createAgendamento(h.orgs.agua, { agentId: "fazenda-campo-rotina", cronExpr: "0 7 * * *" });
      const mudar = async (orgId: string, operador: string, payload: unknown) =>
        (await call(h, "PUT", org(orgId, `/agendamentos/${ag.id}/modo-envio`), payload, operador)).status;
      const modoNoGet = async () => {
        const { agendamentos } = (await call(h, "GET", org(h.orgs.agua, "/agendamentos"), undefined, N4)).body as { agendamentos: Array<{ id: string; modoEnvio: string }> };
        return agendamentos.find((a) => a.id === ag.id)?.modoEnvio;
      };
      const { agendamentos } = (await call(h, "GET", org(h.orgs.agua, "/agendamentos"), undefined, N4)).body as { agendamentos: Array<{ id: string; versao: string }> };
      const versao = agendamentos.find((a) => a.id === ag.id)!.versao;

      expect(await mudar(h.orgs.agua, N3, { modoEnvio: "simulacao", versao })).toBe(403);
      expect(await mudar(h.orgs.luzia, N4, { modoEnvio: "simulacao", versao })).toBe(404);
      for (const invalido of [{ modoEnvio: "ligado", versao }, {}, { modoEnvio: "real", versao, ativo: true }, { modoEnvio: "real" }]) expect(await mudar(h.orgs.agua, N4, invalido)).toBe(400);
      // Carteira Nível 4 só nesta fazenda não vale pelo caminho de outra.
      await h.store.updateCarteira(h.orgs.maxima, carteira.id, 4);
      expect(await mudar(h.orgs.luzia, N3, { modoEnvio: "simulacao", versao })).toBe(403);
      expect(await modoNoGet()).toBe("bloqueada");

      expect(await mudar(h.orgs.agua, N4, { modoEnvio: "simulacao", versao })).toBe(200);
      expect(await modoNoGet()).toBe("simulacao");
      expect(await h.store.listAuditLogs(h.orgs.agua, { eventType: "agendamento.modo_alterado" })).toMatchObject([
        { userId: marcelo.id, payload: { agendamentoId: ag.id, autor: marcelo.id, anterior: "bloqueada", novo: "simulacao" } },
      ]);
    } finally {
      await h.runtime.stop();
    }
  });
});

describe("SAA-237 · criar, editar, apagar e executar rotina só com Nível 4 na Organização da rota", () => {
  const OPERADOR = "33333333-3333-4333-8333-333333333333";
  const NOVA = { agentId: "fazenda-campo-rotina", cronExpr: "0 7 * * *" };
  const ROTAS = [
    ["criar", "POST", "", NOVA, 201],
    ["editar", "PUT", "/:id", { cronExpr: "0 9 * * *" }, 200],
    ["apagar", "DELETE", "/:id", undefined, 200],
    ["executar", "POST", "/:id/executar", undefined, 200],
  ] as const;
  let h: Harness;
  let renanId: string;
  let agId: string;

  beforeEach(async () => {
    h = await createHarness();
    renanId = (await h.store.listUsuarios(h.orgs.maxima)).find((x) => x.nome.startsWith("Renan"))!.id;
    await h.store.updateUsuario(h.orgs.maxima, renanId, { authUserId: OPERADOR });
    const ag = await h.store.createAgendamento(h.orgs.agua, NOVA);
    agId = ag.id;
    await h.store.alterarModoEnvioAgendamento(h.orgs.agua, agId, "real", null);
  });
  afterEach(async () => {
    await h.runtime.stop();
  });

  const nivelNaFazenda = async (nivel: 0 | 1 | 2 | 3 | 4) => {
    const carteira = (await h.store.listCarteirasDaOrg(h.orgs.maxima)).find((c) => c.usuarioId === renanId && c.targetOrganizationId === h.orgs.agua)!;
    await h.store.updateCarteira(h.orgs.maxima, carteira.id, nivel);
  };
  const chamar = (orgId: string, metodo: string, sufixo: string, payload: unknown) =>
    call(h, metodo, org(orgId, `/agendamentos${sufixo.replace(":id", agId)}`), payload, OPERADOR);

  describe.each(ROTAS)("%s", (_acao, metodo, sufixo, payload, sucesso) => {
    it.each([0, 1, 2, 3] as const)("Nível %i recebe 403 e nada é gravado ou executado", async (nivel) => {
      await nivelNaFazenda(nivel);
      const antes = await h.store.listAgendamentos(h.orgs.agua);
      const enviadas = enviadasPeloProvedor(h).length;
      expect(await chamar(h.orgs.agua, metodo, sufixo, payload)).toMatchObject({ status: 403, body: { error: "NIVEL_INSUFICIENTE" } });
      expect(await h.store.listAgendamentos(h.orgs.agua)).toEqual(antes);
      expect(enviadasPeloProvedor(h)).toHaveLength(enviadas);
    });

    it("Nível 4 passa", async () => {
      await nivelNaFazenda(4);
      const corpo = sufixo.endsWith("/executar") ? { versao: await versaoDe(h, agId) } : payload;
      expect((await chamar(h.orgs.agua, metodo, sufixo, corpo)).status).toBe(sucesso);
    });
  });

  it("editar pela API bloqueia a rotina e audita quem editou", async () => {
    await nivelNaFazenda(4);
    expect((await chamar(h.orgs.agua, "PUT", "/:id", { cronExpr: "0 9 * * *" })).body).toMatchObject({ modoEnvio: "bloqueada" });
    const [log] = await h.store.listAuditLogs(h.orgs.agua, { eventType: "agendamento.modo_alterado", limit: 1 });
    expect(log).toMatchObject({ userId: renanId, payload: { anterior: "real", novo: "bloqueada", campos: ["cronExpr"] } });
  });

  it("religar rotina já liberada exige Nível 4, mantém `real` e audita quem religou", async () => {
    await h.store.updateAgendamento(h.orgs.agua, agId, { ativo: false });
    await nivelNaFazenda(3);
    expect(await chamar(h.orgs.agua, "PUT", "/:id", { ativo: true })).toMatchObject({ status: 403, body: { error: "NIVEL_INSUFICIENTE" } });
    expect(await h.store.getAgendamento(h.orgs.agua, agId)).toMatchObject({ ativo: false });
    await nivelNaFazenda(4);
    expect(await chamar(h.orgs.agua, "PUT", "/:id", { ativo: true })).toMatchObject({ status: 200, body: { ativo: true, modoEnvio: "real" } });
    const [log] = await h.store.listAuditLogs(h.orgs.agua, { eventType: "agendamento.atualizado", limit: 1 });
    expect(log).toMatchObject({ userId: renanId, payload: { agendamentoId: agId, campos: ["ativo"], ativo: true } });
  });

  it.each(ROTAS.slice(1))("%s rotina de outra Organização responde 404", async (_acao, metodo, sufixo, payload) => {
    await nivelNaFazenda(4);
    const outra = await h.store.createAgendamento(h.orgs.luzia, NOVA);
    agId = outra.id;
    expect((await chamar(h.orgs.agua, metodo, sufixo, payload)).status).toBe(404);
    expect(await h.store.getAgendamento(h.orgs.luzia, outra.id)).toEqual(outra);
  });
});
