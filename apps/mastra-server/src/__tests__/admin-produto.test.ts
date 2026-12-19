/**
 * API de Administração completa (migration 0003) + bootstrap + credenciais dinâmicas.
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
  ListProvedoresLlmResponseSchema,
  MetricasAuditoriaResponseSchema,
  PapelResponseSchema,
  ProvedorLlmResponseSchema,
  SessaoWahaResponseSchema,
  TestarConexaoResponseSchema,
  TestarProvedorLlmResponseSchema,
  UsuarioComPapeisSchema,
  UsuarioResponseSchema,
  type RequestContextData,
} from "@maxima/shared-types";
import { ToolRegistry } from "@maxima/tool-registry";
import { isBlockedAddress, probeConcessao, probeProvedorLlm, type FetchLike, type LookupLike } from "../admin/probes.js";
import { createApp } from "../app.js";
import { createTestConfig, type MaximaServerConfig } from "../config.js";
import { MAXIMA_CTX_KEY } from "../context.js";
import { bootstrapOrganizations, sessionNameForProfile } from "../dev-seed.js";
import { loadEnvFiles, redactSecrets } from "../env.js";
import { buildPgConnectionOptions } from "../memory/memory.js";
import { createRouterModelResolver, dynamicModelFor, type ModelResolver } from "../models/model-resolver.js";
import { ProviderCredentialResolver, providerForModelId } from "../models/provider-credentials.js";
import { createScriptedModel, type ScriptedReply } from "../models/scripted-model.js";
import { createMaximaRuntime, type MaximaRuntime } from "../runtime.js";

const TOKEN = "test-admin-token";
const AUTH = { authorization: `Bearer ${TOKEN}` };
const ENV_ANTHROPIC_KEY = "sk-ant-env-0123456789abcdefSEGREDO";
const GOOGLE_KEY = "AIzaSyVAULT-google-0123456789-SEGREDO";
const OPENAI_KEY = "sk-proj-vault-openai-0123456789-SEGREDO";
const NOVA_SENHA_CONCESSAO = "rotacionado-segredo-concessao-XYZ987";
const SEED_SECRETS = ["dev-erp-ob-token", "dev-central-maxima-token", "dev-maxsync-token", "dev-farmtell-token", "dev-pluggy-secret"];
const ALL_SECRETS = [ENV_ANTHROPIC_KEY, GOOGLE_KEY, OPENAI_KEY, NOVA_SENHA_CONCESSAO, ...SEED_SECRETS];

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

async function createHarness(opts: HarnessOptions = {}): Promise<Harness> {
  const store = opts.store ?? new InMemoryGovernanceStore({ vaultKey: randomBytes(32).toString("hex") });
  const config = createTestConfig({ cronTickMs: 0, ...(opts.config ?? {}) });
  const runtime = await createMaximaRuntime({
    config,
    store,
    modelResolver: scriptedResolver(opts.respond ?? (() => ({ text: "Rotina de campo pronta: tratos e leitura de cocho organizados." }))),
    toolRegistry: new ToolRegistry(),
    channel: { driver: new InMemoryChannelDriver({ sessions: config.waha.sessions }), queue: new InMemoryMessageQueue() },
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
    config,
    app,
    bodies,
    fetchCalls,
    setFetch: (h) => (handler = h),
    orgs: { maxima: bySlug("maxima-agronegocios"), agua: bySlug("fazenda-agua-chapada"), luzia: bySlug("fazenda-santa-luzia") },
  };
}

async function call<T = Record<string, unknown>>(h: Harness, method: string, path: string, payload?: unknown): Promise<{ status: number; body: T }> {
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

  it("Provedores de IA: cofre vs ambiente, upsert sem vazar chave, teste real (fetch injetado) e exclusão", async () => {
    const inicial = ListProvedoresLlmResponseSchema.parse((await call(h, "GET", org(h.orgs.luzia, "/provedores-llm"))).body);
    expect(inicial.provedores.map((p) => [p.provider, p.origem])).toEqual([
      ["anthropic", "ambiente"],
      ["google", "ausente"],
      ["openai", "ausente"],
      ["deepseek", "ausente"],
    ]);
    expect(inicial.auditoriaCrossModelPronta).toBe(false);
    expect(inicial.executorModel).toBe(h.config.models.executor);

    expect((await call(h, "POST", org(h.orgs.luzia, "/provedores-llm"), { provider: "google" })).status).toBe(400);
    expect((await call(h, "POST", org(h.orgs.luzia, "/provedores-llm"), { provider: "xai", apiKey: GOOGLE_KEY })).status).toBe(400);
    const salvo = await call(h, "POST", org(h.orgs.luzia, "/provedores-llm"), { provider: "google", apiKey: GOOGLE_KEY });
    expect(salvo.status).toBe(201);
    expect(ProvedorLlmResponseSchema.parse(salvo.body)).toMatchObject({ provider: "google", hasKey: true, ativo: true });

    const depois = ListProvedoresLlmResponseSchema.parse((await call(h, "GET", org(h.orgs.luzia, "/provedores-llm"))).body);
    expect(depois.provedores.find((p) => p.provider === "google")).toMatchObject({ origem: "cofre", configurado: true });
    expect(depois.familiasAtivas).toEqual(["anthropic", "google"]);
    expect(depois.auditoriaCrossModelPronta).toBe(true);

    // Teste: chama o endpoint REAL de modelos do Google com o header correto (fetch injetado).
    h.setFetch(async () =>
      Response.json({ models: Array.from({ length: 8 }, (_, i) => ({ name: `models/gemini-teste-${i}` })) }, { status: 200 }),
    );
    const teste = TestarProvedorLlmResponseSchema.parse((await call(h, "POST", org(h.orgs.luzia, "/provedores-llm/google/testar"))).body);
    expect(teste).toMatchObject({ ok: true, origem: "cofre", statusCode: 200 });
    expect(teste.modelsSample).toEqual(["gemini-teste-0", "gemini-teste-1", "gemini-teste-2", "gemini-teste-3", "gemini-teste-4"]);
    const req = h.fetchCalls.at(-1)!;
    expect(req.url).toMatch(/^https:\/\/generativelanguage\.googleapis\.com\/v1beta\/models/);
    expect(req.headers["x-goog-api-key"]).toBe(GOOGLE_KEY);
    expect((await h.store.listProvedoresLlm(h.orgs.luzia))[0]).toMatchObject({ ultimoTesteStatus: "ok" });

    // Anthropic via ambiente: headers x-api-key + anthropic-version; 401 → ok=false.
    h.setFetch(async () => new Response('{"error":"invalid x-api-key"}', { status: 401 }));
    const anth = TestarProvedorLlmResponseSchema.parse((await call(h, "POST", org(h.orgs.luzia, "/provedores-llm/anthropic/testar"))).body);
    expect(anth).toMatchObject({ ok: false, origem: "ambiente", statusCode: 401 });
    expect(h.fetchCalls.at(-1)!.headers).toMatchObject({ "x-api-key": ENV_ANTHROPIC_KEY, "anthropic-version": "2023-06-01" });

    // OpenAI com baseUrl customizada (Bearer) e DeepSeek ausente.
    await call(h, "POST", org(h.orgs.luzia, "/provedores-llm"), { provider: "openai", apiKey: OPENAI_KEY, baseUrl: "https://gateway.example.com/v1" });
    h.setFetch(async () => Response.json({ data: [{ id: "gpt-x" }] }));
    const oa = TestarProvedorLlmResponseSchema.parse((await call(h, "POST", org(h.orgs.luzia, "/provedores-llm/openai/testar"))).body);
    expect(oa).toMatchObject({ ok: true, modelsSample: ["gpt-x"] });
    expect(h.fetchCalls.at(-1)).toMatchObject({ url: "https://gateway.example.com/v1/models", headers: { authorization: `Bearer ${OPENAI_KEY}` } });
    const ds = TestarProvedorLlmResponseSchema.parse((await call(h, "POST", org(h.orgs.luzia, "/provedores-llm/deepseek/testar"))).body);
    expect(ds).toMatchObject({ ok: false, origem: "ausente", statusCode: null });

    expect((await call(h, "POST", org(h.orgs.luzia, "/provedores-llm/xai/testar"))).status).toBe(404);
    expect(await call(h, "DELETE", org(h.orgs.luzia, "/provedores-llm/google"))).toEqual({ status: 200, body: { ok: true } });
    expect((await call(h, "DELETE", org(h.orgs.luzia, "/provedores-llm/google"))).status).toBe(404);
    const fim = ListProvedoresLlmResponseSchema.parse((await call(h, "GET", org(h.orgs.luzia, "/provedores-llm"))).body);
    expect(fim.provedores.find((p) => p.provider === "google")!.origem).toBe("ausente");

    // Nenhum audit log carrega a chave.
    expect(JSON.stringify(await h.store.listAuditLogs(h.orgs.luzia, { limit: 1000 }))).not.toMatch(/SEGREDO/);
  });

  it("Rotinas: valida agente/cron, cria com fuso padrão, edita, executa agora e o cron enxerga as mudanças", async () => {
    expect((await call(h, "POST", org(h.orgs.agua, "/agendamentos"), { agentId: "agente-inexistente", cronExpr: "0 7 * * *" })).status).toBe(400);
    expect((await call(h, "POST", org(h.orgs.agua, "/agendamentos"), { agentId: "fazenda-campo-rotina", cronExpr: "99 7 * * *" })).status).toBe(400);
    expect((await call(h, "POST", org(h.orgs.agua, "/agendamentos"), { agentId: "fazenda-campo-rotina", cronExpr: "0 7 * *" })).status).toBe(400);
    expect((await call(h, "POST", org(h.orgs.agua, "/agendamentos"), { agentId: "fazenda-campo-rotina", cronExpr: "0 7 * * *", timezone: "Marte/Olympus" })).status).toBe(400);

    const criado = await call(h, "POST", org(h.orgs.agua, "/agendamentos"), { agentId: "fazenda-campo-rotina", cronExpr: "30 6 * * 1-5", payload: { prompt: "Rotina das 6h30." } });
    expect(criado.status).toBe(201);
    const ag = AgendamentoResponseSchema.parse(criado.body);
    expect(ag).toMatchObject({ timezone: "America/Sao_Paulo", ativo: true, ultimaExecucaoEm: null });

    // O CronDispatcher relê o store: dispara às 06:30 de Brasília (09:30Z) em dia útil.
    const results = await h.runtime.cron.tick(new Date("2026-12-16T09:30:00Z"));
    expect(results.map((r) => r.agendamentoId)).toContain(ag.id);

    const upd = await call(h, "PUT", org(h.orgs.agua, `/agendamentos/${ag.id}`), { ativo: false, cronExpr: "0 9 * * *" });
    expect(AgendamentoResponseSchema.parse(upd.body)).toMatchObject({ ativo: false, cronExpr: "0 9 * * *" });
    expect(await h.runtime.cron.tick(new Date("2026-12-16T12:00:00Z"))).toEqual([]);
    expect((await call(h, "PUT", org(h.orgs.agua, `/agendamentos/${ag.id}`), { agentId: "nao-existe" })).status).toBe(400);

    const exec = await call(h, "POST", org(h.orgs.agua, `/agendamentos/${ag.id}/executar`));
    expect(exec.status).toBe(200);
    const out = ExecutarAgendamentoResponseSchema.parse(exec.body);
    expect(out.ok).toBe(true);
    expect(out.texto).toContain("Rotina de campo pronta");
    expect(out.agendamento.ultimaExecucaoEm).not.toBeNull();
    const audit = await h.store.listAuditLogs(h.orgs.agua, { eventType: "agendamento.execucao_manual" });
    expect(audit[0]!.payload).toMatchObject({ agendamentoId: ag.id, ok: true });

    expect(await call(h, "DELETE", org(h.orgs.agua, `/agendamentos/${ag.id}`))).toEqual({ status: 200, body: { ok: true } });
    expect((await call(h, "POST", org(h.orgs.agua, `/agendamentos/${ag.id}/executar`))).status).toBe(404);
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
});

describe("Rotina com falha de LLM", () => {
  it("POST /executar devolve ok=false com erro (HTTP 200) sem derrubar o servidor", async () => {
    const h = await createHarness({
      respond: () => {
        throw new Error("Provedor indisponível (simulado) — Bearer sk-ant-abcdefghijk");
      },
    });
    try {
      const ag = (await h.store.listAgendamentos(h.orgs.agua))[0]!;
      const res = await call(h, "POST", org(h.orgs.agua, `/agendamentos/${ag.id}/executar`));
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
// Credenciais dinâmicas dos Provedores de IA
// ---------------------------------------------------------------------------
describe("ProviderCredentialResolver", () => {
  async function setup() {
    let clock = 1_000;
    const store = new InMemoryGovernanceStore({ vaultKey: randomBytes(32).toString("hex") });
    const interna = await store.createOrganizacao({ slug: "maxima", nome: "Máxima", tipo: "interna" });
    const fazenda = await store.createOrganizacao({ slug: "fazenda", nome: "Fazenda", tipo: "cliente" });
    const resolver = new ProviderCredentialResolver({
      store,
      env: { ANTHROPIC_API_KEY: ENV_ANTHROPIC_KEY, GOOGLE_GENERATIVE_AI_API_KEY: "env-google-key-123456" },
      ttlMs: 10_000,
      now: () => clock,
    });
    return { store, interna, fazenda, resolver, tick: (ms: number) => (clock += ms) };
  }

  it("prefere o cofre ao ambiente e segue a cadeia efetiva → própria → interna → ambiente", async () => {
    const { store, interna, fazenda, resolver } = await setup();
    expect(await resolver.resolve([fazenda.id], "anthropic")).toMatchObject({ origem: "ambiente", apiKey: ENV_ANTHROPIC_KEY });
    expect(await resolver.resolve([fazenda.id], "deepseek")).toBeNull();

    await store.upsertProvedorLlm(interna.id, { provider: "anthropic", apiKey: "sk-ant-interna-0123456789" });
    resolver.invalidate(interna.id, "anthropic");
    expect(await resolver.resolve([fazenda.id], "anthropic")).toMatchObject({ origem: "cofre", organizationId: interna.id, apiKey: "sk-ant-interna-0123456789" });

    await store.upsertProvedorLlm(fazenda.id, { provider: "anthropic", apiKey: "sk-ant-fazenda-0123456789" });
    resolver.invalidate(fazenda.id);
    expect(await resolver.resolve([fazenda.id], "anthropic")).toMatchObject({ origem: "cofre", organizationId: fazenda.id, apiKey: "sk-ant-fazenda-0123456789" });

    // Provedor inativo no cofre não vale: volta para a interna.
    await store.upsertProvedorLlm(fazenda.id, { provider: "anthropic", ativo: false });
    resolver.invalidate(fazenda.id, "anthropic");
    expect((await resolver.resolve([fazenda.id], "anthropic"))!.organizationId).toBe(interna.id);
  });

  it("cache por TTL com invalidação explícita (upsert/exclusão pelo Painel)", async () => {
    const { store, fazenda, resolver, tick } = await setup();
    await store.upsertProvedorLlm(fazenda.id, { provider: "openai", apiKey: "sk-openai-primeira-0123" });
    expect((await resolver.resolve([fazenda.id], "openai"))!.apiKey).toBe("sk-openai-primeira-0123");
    await store.upsertProvedorLlm(fazenda.id, { provider: "openai", apiKey: "sk-openai-segunda-4567" });
    expect((await resolver.resolve([fazenda.id], "openai"))!.apiKey).toBe("sk-openai-primeira-0123"); // ainda em cache
    resolver.invalidate(fazenda.id, "openai");
    expect((await resolver.resolve([fazenda.id], "openai"))!.apiKey).toBe("sk-openai-segunda-4567");
    await store.deleteProvedorLlm(fazenda.id, "openai");
    tick(10_001); // TTL expirado também renova
    expect(await resolver.resolve([fazenda.id], "openai")).toBeNull();
  });

  it("modelo dinâmico injeta a chave do cofre da Organização da requisição (sem restart)", async () => {
    const { store, fazenda, resolver } = await setup();
    const ctx = { organizationId: fazenda.id, targetOrganizationId: null } as unknown as RequestContextData;
    const rc = { get: (k: string) => (k === MAXIMA_CTX_KEY ? ctx : undefined) };

    const anth = dynamicModelFor("anthropic/claude-sonnet-5-5", resolver);
    expect(await anth({ requestContext: rc })).toBe("anthropic/claude-sonnet-5-5"); // ambiente: o Mastra lê a env

    await store.upsertProvedorLlm(fazenda.id, { provider: "anthropic", apiKey: "sk-ant-cofre-0123456789", baseUrl: "https://proxy.example.com/v1" });
    resolver.invalidate(fazenda.id);
    // Anthropic: a baseUrl NÃO é repassada (o `url` do Mastra força cliente OpenAI-compatível).
    expect(await anth({ requestContext: rc })).toEqual({ id: "anthropic/claude-sonnet-5-5", apiKey: "sk-ant-cofre-0123456789" });

    await store.upsertProvedorLlm(fazenda.id, { provider: "deepseek", apiKey: "sk-deepseek-cofre-0123", baseUrl: "https://ds.example.com/v1" });
    resolver.invalidate(fazenda.id);
    expect(await dynamicModelFor("deepseek/deepseek-chat", resolver)({ requestContext: rc })).toEqual({
      id: "deepseek/deepseek-chat",
      apiKey: "sk-deepseek-cofre-0123",
      url: "https://ds.example.com/v1",
    });
    // Gateways usam a credencial do próprio gateway.
    expect(await dynamicModelFor("openrouter/anthropic/claude-x", resolver)({ requestContext: rc })).toBe("openrouter/anthropic/claude-x");
    expect(providerForModelId("google/gemini-3.1-pro-preview")).toBe("google");
    expect(providerForModelId("mastra/openai/gpt-5")).toBeNull();
  });

  it("resolver de produção mantém fallbacks e entrega funções dinâmicas com independência cross-model", async () => {
    const { resolver } = await setup();
    const config = createTestConfig();
    const router = createRouterModelResolver(config.models, { credentials: resolver });
    const def = { id: "auditor-cross-model", tier: 0 } as never;
    const chain = router.resolve({ role: "auditor", agent: def }) as Array<{ model: unknown; maxRetries: number }>;
    expect(chain).toHaveLength(2);
    expect(typeof chain[0]!.model).toBe("function");
    expect(router.describe({ role: "auditor", agent: def }).family).not.toBe(router.describe({ role: "especialista", agent: def }).family);
    // Sem resolver de credenciais: strings estáticas (comportamento anterior).
    const estatico = createRouterModelResolver(config.models).resolve({ role: "especialista", agent: def }) as Array<{ model: unknown }>;
    expect(typeof estatico[0]!.model).toBe("string");
  });
});

// ---------------------------------------------------------------------------
// Probes (unitários), anti-SSRF, conexão Postgres e .env
// ---------------------------------------------------------------------------
describe("Probes e utilitários de boot", () => {
  it("anti-SSRF bloqueia link-local/metadados e aceita endereços públicos", () => {
    expect(isBlockedAddress("169.254.169.254")).toBe(true);
    expect(isBlockedAddress("::ffff:169.254.10.1")).toBe(true);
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
    const prov = await probeProvedorLlm({ provider: "google", apiKey: "k", baseUrl: "http://169.254.169.254/v1", origem: "cofre" }, { fetch });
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
