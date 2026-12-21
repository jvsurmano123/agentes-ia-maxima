/**
 * Central de IA (ADR-0014): conexões, funções, cadeia decidida por chamada, alertas, Raio-X e Admin.
 *
 * Sem rede externa: `fetch` e DNS injetados nas rotas e na transcrição; as chamadas de modelo vão
 * para um servidor HTTP local (127.0.0.1). Toda resposta e toda auditoria são inspecionadas para
 * garantir que nenhuma chave vaze.
 */
import { randomBytes, randomUUID } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { InMemoryChannelDriver, InMemoryMessageQueue } from "@maxima/channel-whatsapp";
import { InMemoryGovernanceStore, type ProvedorLlmRecord } from "@maxima/governance-db";
import {
  CentralIaResponseSchema,
  IaFuncaoEstadoSchema,
  SalvarConexaoIaResponseSchema,
  StudioModelosResponseSchema,
  TestarConexaoIaResponseSchema,
  TestarIaFuncaoResponseSchema,
  formatarModeloDeConexao,
  type AgentDefinition,
  type NivelPermissao,
} from "@maxima/shared-types";
import { ToolRegistry } from "@maxima/tool-registry";
import type { FetchLike, LookupLike } from "../admin/probes.js";
import { createApp } from "../app.js";
import { createTestConfig, type MaximaServerConfig } from "../config.js";
import { ALERTA_INTERVALO_MS, CentralIa, rotuloChamada } from "../models/central-ia.js";
import { createCentralIaModelResolver } from "../models/model-resolver.js";
import { createMaximaRuntime, type MaximaRuntime } from "../runtime.js";
import { getAgentDefinition } from "../hierarchy/catalog.js";

const AUTH = { authorization: "Bearer test-admin-token" };
const GROQ_KEY = "gsk_TESTEgroq0123456789SEGREDO";
const GOOGLE_KEY = "AIzaSyTESTE-google-0123456789-SEGREDO";
const ANTHROPIC_KEY = "sk-ant-TESTE-anthropic-0123456789-SEGREDO";
const ANTHROPIC_KEY_NOVA = "sk-ant-TESTE-nova-9876543210-SEGREDO";
const OPENAI_KEY = "sk-proj-TESTE-openai-0123456789-SEGREDO";
const COMPAT_KEY = "compat-TESTE-0123456789-SEGREDO";
const ENV_ANTHROPIC_KEY = "sk-ant-env-0123456789-SEGREDO-AMBIENTE";
const SEGREDOS = [GROQ_KEY, GOOGLE_KEY, ANTHROPIC_KEY, ANTHROPIC_KEY_NOVA, OPENAI_KEY, COMPAT_KEY, ENV_ANTHROPIC_KEY];

/** Logins do Supabase vinculados a pessoas da Máxima. */
const LOGIN = {
  diretor: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  gestor: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
};
const TELEFONE_PRODUTOR = "+5564999990020";
const RESPOSTA_LOCAL = "Bom dia! Tudo certo por aqui.";

const fakeLookup: LookupLike = async (host) =>
  host === "metadata.interno.example" ? [{ address: "169.254.169.254", family: 4 }] : [{ address: "93.184.216.34", family: 4 }];

/** Deixa os alertas (gravados em segundo plano) chegarem à auditoria. */
const esperar = () => new Promise((r) => setTimeout(r, 10));

// ---------------------------------------------------------------------------
// Servidor de modelos local (formato OpenAI; os demais formatos só registram a chamada)
// ---------------------------------------------------------------------------
interface ChamadaLocal {
  url: string;
  model: string | null;
  headers: Record<string, string>;
}

const llm = { base: "", hits: [] as ChamadaLocal[], falham: new Set<string>(), server: null as http.Server | null };

beforeAll(async () => {
  llm.server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      let body: { model?: string; stream?: boolean } = {};
      try {
        body = JSON.parse(raw) as typeof body;
      } catch {
        body = {};
      }
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers[k] = v;
      const model = body.model ?? null;
      llm.hits.push({ url: req.url ?? "", model, headers });
      const chat = (req.url ?? "").endsWith("/chat/completions");
      if (!chat || (model && llm.falham.has(model))) {
        res.statusCode = 500;
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ error: { message: "modelo fora do ar", type: "server_error" } }));
        return;
      }
      const usage = { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 };
      if (body.stream) {
        res.setHeader("content-type", "text/event-stream");
        const chunk = (d: unknown) => res.write(`data: ${JSON.stringify(d)}\n\n`);
        chunk({ id: "c1", object: "chat.completion.chunk", created: 1, model, choices: [{ index: 0, delta: { role: "assistant", content: RESPOSTA_LOCAL } }] });
        chunk({ id: "c1", object: "chat.completion.chunk", created: 1, model, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage });
        res.end("data: [DONE]\n\n");
        return;
      }
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          id: "c1",
          object: "chat.completion",
          created: 1,
          model,
          choices: [{ index: 0, message: { role: "assistant", content: RESPOSTA_LOCAL }, finish_reason: "stop" }],
          usage,
        }),
      );
    });
  });
  await new Promise<void>((resolve) => llm.server!.listen(0, "127.0.0.1", () => resolve()));
  llm.base = `http://127.0.0.1:${(llm.server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => (llm.server ? llm.server.close(() => resolve()) : resolve()));
});

beforeEach(() => {
  llm.hits.length = 0;
  llm.falham.clear();
});

// ---------------------------------------------------------------------------
// Dados
// ---------------------------------------------------------------------------
interface Fixture {
  maxima: string;
  agua: string;
  diretor: string;
  gestor: string;
}

async function seed(store: InMemoryGovernanceStore): Promise<Fixture> {
  const maxima = await store.createOrganizacao({ slug: "maxima", nome: "Máxima Agronegócios", tipo: "interna" });
  const agua = await store.createOrganizacao({ slug: "agua-chapada", nome: "Fazenda Água Chapada", tipo: "cliente" });
  const pessoa = async (org: string, nome: string, telefone: string, nivel: NivelPermissao, login?: string) => {
    const u = await store.createUsuario(org, { nome, telefoneWhatsapp: telefone });
    const papel = await store.createPapel(org, { nome: `Papel ${nome}`, nivelPermissao: nivel });
    await store.atribuirPapel(org, u.id, papel.id);
    if (login) await store.updateUsuario(org, u.id, { authUserId: login });
    return u.id;
  };
  const diretor = await pessoa(maxima.id, "Marcelo Diretor", "+5562999990001", 4, LOGIN.diretor);
  const gestor = await pessoa(maxima.id, "Renan Gestor", "+5562999990002", 3, LOGIN.gestor);
  await pessoa(agua.id, "Vitor Produtor", TELEFONE_PRODUTOR, 4);
  return { maxima: maxima.id, agua: agua.id, diretor, gestor };
}

function definicao(id: string, extra: Partial<AgentDefinition> = {}): AgentDefinition {
  return {
    id,
    nome: `Agente ${id}`,
    tier: 2,
    front: "cliente",
    parentDirectorId: "dir-negocios-pecuaria",
    subordinateIds: [],
    descricao: "Agente de teste da Central de IA.",
    minNivelPermissao: 1,
    defaultModel: "anthropic/claude-sonnet-5-5",
    deterministicToolIds: [],
    requiredExternalCapabilities: [],
    skillIds: [],
    requiresCrossModelAudit: false,
    hasIrreversibleActions: false,
    status: "ativo",
    ...extra,
  };
}

const ref = (c: Pick<ProvedorLlmRecord, "id">, modelo: string) => ({ conexaoId: c.id, modelo });

/** A chave-mestra do cofre mudou (ex.: CREDENTIALS_ENCRYPTION_KEY trocada sem migrar as chaves). */
function trocarChaveMestra(store: InMemoryGovernanceStore): void {
  (store as unknown as { vaultKey: Buffer }).vaultKey = randomBytes(32);
}

// ---------------------------------------------------------------------------
// CentralIa (módulo)
// ---------------------------------------------------------------------------
interface CentralOptions {
  env?: Record<string, string | undefined>;
  whisper?: { baseUrl: string | undefined; apiKey: string | undefined; model: string };
  fetch?: (input: string, init?: RequestInit) => Promise<Response>;
}

async function criarCentral(opts: CentralOptions = {}) {
  let relogio = Date.now();
  const store = new InMemoryGovernanceStore({ vaultKey: randomBytes(32).toString("hex") });
  const fx = await seed(store);
  const config = createTestConfig();
  const avisos: string[] = [];
  const central = new CentralIa({
    store,
    models: config.models,
    env: opts.env ?? {},
    ...(opts.whisper ? { whisper: opts.whisper } : {}),
    ...(opts.fetch ? { fetch: opts.fetch } : {}),
    now: () => relogio,
    lookup: fakeLookup,
    warn: (m) => avisos.push(m),
  });
  return { store, fx, central, avisos, config, avancar: (ms: number) => (relogio += ms) };
}

describe("Central de IA — cadeia por chamada", () => {
  it("modelo do agente → principal → reserva; o ambiente só completa cadeias curtas", async () => {
    const { store, fx, central } = await criarCentral({ env: { ANTHROPIC_API_KEY: ENV_ANTHROPIC_KEY } });
    const groq = await store.createConexaoIa(fx.maxima, { provider: "groq", nome: "Groq", apiKey: GROQ_KEY });
    const google = await store.createConexaoIa(fx.maxima, { provider: "google", nome: "Google", apiKey: GOOGLE_KEY });

    // Nada configurado: só as variáveis do servidor (OpenAI sem chave fica de fora).
    let s = await central.carregar();
    expect(central.cadeiaLlm(s, "executor").utilizaveis.map((c) => [c.origem, c.routerId])).toEqual([["ambiente", "anthropic/claude-sonnet-5-5"]]);
    expect(central.cadeiaLlm(s, "roteador").utilizaveis.map((c) => c.routerId)).toEqual(["anthropic/claude-haiku-5-5", "anthropic/claude-sonnet-5-5"]);

    await store.upsertIaFuncao(fx.maxima, "executor", { principal: ref(groq, "llama-3.3-70b-versatile"), reserva: ref(google, "gemini-3-flash") });
    central.invalidar();
    s = await central.carregar();
    expect(central.cadeiaLlm(s, "executor").utilizaveis.map((c) => [c.origem, c.routerId, c.familia])).toEqual([
      ["principal", "groq/llama-3.3-70b-versatile", "meta"],
      ["reserva", "google/gemini-3-flash", "google"],
    ]);

    // Modelo escolhido no Studio vai na frente; repetido não entra duas vezes.
    const doAgente = formatarModeloDeConexao({ conexaoId: google.id, modelo: "gemini-3-pro" });
    expect(central.cadeiaLlm(s, "executor", doAgente).utilizaveis.map((c) => [c.origem, c.routerId])).toEqual([
      ["agente", "google/gemini-3-pro"],
      ["principal", "groq/llama-3.3-70b-versatile"],
      ["reserva", "google/gemini-3-flash"],
    ]);
    const igualAoPrincipal = formatarModeloDeConexao({ conexaoId: groq.id, modelo: "llama-3.3-70b-versatile" });
    expect(central.cadeiaLlm(s, "executor", igualAoPrincipal).utilizaveis.map((c) => c.origem)).toEqual(["agente", "reserva"]);

    // Id antigo do Model Router usa a conexão ativa mais antiga do tipo.
    expect(central.cadeiaLlm(s, "executor", "google/gemini-2.5-pro").utilizaveis[0]).toMatchObject({
      origem: "agente",
      conexaoId: google.id,
      routerId: "google/gemini-2.5-pro",
    });
    // Tipo sem conexão nem variável: o modelo do agente é pulado com o motivo.
    const semConexao = central.cadeiaLlm(s, "executor", "deepseek/deepseek-chat");
    expect(semConexao.pulados).toEqual([expect.objectContaining({ origem: "agente", problema: "modelo_do_agente_indisponivel", apiKey: null })]);
    expect(semConexao.utilizaveis.map((c) => c.origem)).toEqual(["principal", "reserva"]);

    // O resolver descreve quem responde primeiro (regra Cross-Model e Raio-X).
    const resolver = createCentralIaModelResolver(central);
    const agente = getAgentDefinition("fazenda-campo-rotina")!;
    expect(resolver.describe({ role: "especialista", agent: agente })).toEqual({ modelId: "groq/llama-3.3-70b-versatile", family: "meta" });
    expect(resolver.describe({ role: "orquestrador", agent: agente })).toEqual({ modelId: "anthropic/claude-haiku-5-5", family: "anthropic" });
    expect(resolver.describe({ role: "especialista", agent: agente, modelId: doAgente })).toEqual({ modelId: "google/gemini-3-pro", family: "google" });
  });

  it("cache de 30 s, uma leitura por vez e invalidação explícita", async () => {
    const { store, fx, central, avancar } = await criarCentral();
    const a = await central.carregar();
    expect(a.organizationId).toBe(fx.maxima);
    expect(a.conexoes.size).toBe(0);
    await store.createConexaoIa(fx.maxima, { provider: "groq", nome: "Groq", apiKey: GROQ_KEY });
    expect(await central.carregar()).toBe(a); // ainda em cache
    avancar(30_001);
    expect((await central.carregar()).conexoes.size).toBe(1);
    await store.createConexaoIa(fx.maxima, { provider: "google", nome: "Google", apiKey: GOOGLE_KEY });
    central.invalidar();
    const [x, y] = await Promise.all([central.carregar(), central.carregar()]);
    expect(x).toBe(y);
    expect(x.conexoes.size).toBe(2);
  });

  it("conexão desativada não é usada: a função passa ao reserva e o Admin recebe 1 alerta a cada 10 min", async () => {
    const { store, fx, central, avisos, avancar } = await criarCentral();
    const groq = await store.createConexaoIa(fx.maxima, { provider: "groq", nome: "Groq", apiKey: GROQ_KEY });
    const google = await store.createConexaoIa(fx.maxima, { provider: "google", nome: "Google", apiKey: GOOGLE_KEY });
    await store.upsertIaFuncao(fx.maxima, "executor", { principal: ref(groq, "llama-3.3-70b-versatile"), reserva: ref(google, "gemini-3-flash") });
    await store.updateConexaoIa(fx.maxima, groq.id, { ativo: false });

    const cadeia = await central.modelosPara("executor", null);
    expect(cadeia.map((m) => [m.id, m.maxRetries])).toEqual([["reserva:google/gemini-3-flash", 1]]);
    await esperar();
    const alertas = await central.alertasRecentes();
    expect(alertas).toEqual([expect.objectContaining({ funcao: "executor", tipo: "conexao_desativada" })]);
    expect(alertas[0]!.mensagem).toContain("Conexão desativada");
    expect(avisos.filter((a) => a.includes("Conexão desativada"))).toHaveLength(1);

    const estado = central.estadoDasFuncoes(await central.carregar(), alertas).find((f) => f.funcao === "executor")!;
    expect(estado.situacao).toBe("reserva");
    expect(estado.cadeia.map((c) => [c.origem, c.utilizavel])).toEqual([
      ["principal", false],
      ["reserva", true],
    ]);

    // Dentro de 10 min: nenhum alerta novo. Depois: de novo.
    await central.modelosPara("executor", null);
    await esperar();
    expect(await central.alertasRecentes()).toHaveLength(1);
    avancar(ALERTA_INTERVALO_MS + 1);
    await central.modelosPara("executor", null);
    await esperar();
    expect(await central.alertasRecentes()).toHaveLength(2);
    expect(JSON.stringify(await store.listAuditLogs(fx.maxima, { limit: 1000 }))).not.toMatch(/SEGREDO/);
  });

  it("chave que não decifra vira alerta: nunca cai calada no ambiente", async () => {
    const { store, fx, central } = await criarCentral({ env: { ANTHROPIC_API_KEY: ENV_ANTHROPIC_KEY } });
    const groq = await store.createConexaoIa(fx.maxima, { provider: "groq", nome: "Groq", apiKey: GROQ_KEY });
    await store.upsertIaFuncao(fx.maxima, "executor", { principal: ref(groq, "llama-3.3-70b-versatile"), reserva: null });
    trocarChaveMestra(store);

    const s = await central.carregar();
    expect(s.conexoes.get(groq.id)).toMatchObject({ chaveIlegivel: true, apiKey: null });
    const cadeia = await central.modelosPara("executor", null);
    expect(cadeia.map((m) => m.id)).toEqual(["ambiente:anthropic/claude-sonnet-5-5"]);
    await esperar();
    expect((await central.alertasRecentes()).map((a) => [a.funcao, a.tipo])).toContainEqual(["executor", "chave_ilegivel"]);
    const estado = central.estadoDasFuncoes(s, []).find((f) => f.funcao === "executor")!;
    expect(estado.situacao).toBe("ambiente");
    expect(estado.cadeia[0]).toMatchObject({ origem: "principal", utilizavel: false });
    expect(estado.cadeia[0]!.motivo).toContain("não pôde ser lida");
  });

  it("Auditor: a reserva de emergência nunca é da família do Executor", async () => {
    const { store, fx, central, config } = await criarCentral({
      env: { GOOGLE_GENERATIVE_AI_API_KEY: "env-google-0123456789", OPENAI_API_KEY: "sk-env-openai-0123456789" },
    });
    const google = await store.createConexaoIa(fx.maxima, { provider: "google", nome: "Google", apiKey: GOOGLE_KEY });
    await store.upsertIaFuncao(fx.maxima, "executor", { principal: ref(google, "gemini-3-pro"), reserva: null });
    const s = await central.carregar();
    // Sem Auditor configurado, o ambiente teria o Gemini (mesma família do Executor): fica de fora.
    expect(config.models.auditor.startsWith("google/")).toBe(true);
    expect(central.cadeiaLlm(s, "auditor").utilizaveis.map((c) => [c.origem, c.routerId])).toEqual([["ambiente", "openai/gpt-5.2"]]);
    // A chave do Google também é aceita como GOOGLE_API_KEY.
    const outra = new CentralIa({ store, models: config.models, env: { GOOGLE_API_KEY: "env-google-alias-0123" } });
    expect(outra.temChaveNoAmbiente("google")).toBe(true);
    expect(outra.temChaveNoAmbiente("groq")).toBe(false);
  });

  it("endpoint próprio vale para todos os tipos, cada um com o seu cabeçalho de chave", async () => {
    const { store, fx, central } = await criarCentral();
    const casos = [
      { provider: "anthropic", modelo: "claude-sonnet-5-5", caminho: "/anthropic/v1/messages", header: "x-api-key", prefixo: "" },
      { provider: "google", modelo: "gemini-3-flash", caminho: "/google/v1/models/gemini-3-flash:generateContent", header: "x-goog-api-key", prefixo: "" },
      { provider: "openai", modelo: "gpt-5.2", caminho: "/openai/v1/responses", header: "authorization", prefixo: "Bearer " },
      { provider: "deepseek", modelo: "deepseek-chat", caminho: "/deepseek/v1/chat/completions", header: "authorization", prefixo: "Bearer " },
      { provider: "groq", modelo: "llama-3.3-70b-versatile", caminho: "/groq/v1/chat/completions", header: "authorization", prefixo: "Bearer " },
      { provider: "openai_compativel", modelo: "meta-llama/llama-4", caminho: "/openai_compativel/v1/chat/completions", header: "authorization", prefixo: "Bearer " },
    ] as const;
    for (const caso of casos) {
      const chave = `chave-${caso.provider}-0123456789`;
      const conexao = await store.createConexaoIa(fx.maxima, {
        provider: caso.provider,
        nome: `Conexão ${caso.provider}`,
        apiKey: chave,
        baseUrl: `${llm.base}/${caso.provider}/v1`,
      });
      central.invalidar();
      const s = await central.carregar();
      const degrau = central.cadeiaLlm(s, "executor", formatarModeloDeConexao({ conexaoId: conexao.id, modelo: caso.modelo })).utilizaveis[0]!;
      expect(degrau).toMatchObject({ origem: "agente", conexaoId: conexao.id, endpointProprio: true });
      await central
        .modeloDoDegrau(degrau)
        .doGenerate({ prompt: [{ role: "user", content: [{ type: "text", text: "oi" }] }] } as never)
        .catch(() => undefined);
      const chamada = llm.hits.at(-1)!;
      expect(chamada.url, caso.provider).toBe(caso.caminho);
      expect(chamada.headers[caso.header], caso.provider).toBe(`${caso.prefixo}${chave}`);
      if (caso.provider === "openai_compativel") expect(chamada.model).toBe("meta-llama/llama-4");
    }
  });

  it("anti-SSRF no caminho de execução: endpoint que resolve para metadados nunca recebe a chave", async () => {
    const { store, fx, central } = await criarCentral();
    const interno = await store.createConexaoIa(fx.maxima, {
      provider: "openai",
      nome: "Gateway interno",
      apiKey: OPENAI_KEY,
      baseUrl: "http://metadata.interno.example/v1",
    });
    const literal = await store.createConexaoIa(fx.maxima, { provider: "groq", nome: "IP de metadados", apiKey: GROQ_KEY, baseUrl: "http://169.254.169.254/v1" });
    await store.upsertIaFuncao(fx.maxima, "executor", { principal: ref(interno, "gpt-5.2"), reserva: ref(literal, "llama-3.3-70b-versatile") });
    const s = await central.carregar();
    expect(s.conexoes.get(interno.id)!.bloqueio).toMatch(/bloqueado/i);
    expect(s.conexoes.get(literal.id)!.bloqueio).toMatch(/bloqueado/i);
    const { utilizaveis, pulados } = central.cadeiaLlm(s, "executor");
    expect(utilizaveis).toEqual([]);
    expect(pulados.map((p) => [p.origem, p.utilizavel, p.apiKey])).toEqual([
      ["principal", false, null],
      ["reserva", false, null],
    ]);
    expect(pulados[0]!.motivo).toMatch(/bloqueado/i);
  });

  it("transcrição montada a cada chamada pela função Transcrição, com idioma, reserva e variável do servidor", async () => {
    const chamadas: Array<{ url: string; auth: string | null; model: string; language: string | null }> = [];
    let groqFora = false;
    const fetch = async (url: string, init?: RequestInit): Promise<Response> => {
      const form = init?.body as FormData;
      chamadas.push({
        url,
        auth: new Headers(init?.headers).get("authorization"),
        model: String(form.get("model")),
        language: (form.get("language") as string | null) ?? null,
      });
      if (groqFora && url.startsWith("https://api.groq.com/")) return new Response("fora do ar", { status: 503 });
      return Response.json({ text: "Quantos animais tem no lote 7?" });
    };
    const audio = { buffer: Buffer.from("ogg-de-teste"), mimeType: "audio/ogg" };

    // Nada configurado e sem WHISPER_*: sem transcrição.
    const vazia = await criarCentral({ fetch });
    expect(await vazia.central.transcritor()).toBeNull();

    // Só a variável do servidor (Whisper da VPS): é usada como reserva de emergência.
    const soAmbiente = await criarCentral({ fetch, whisper: { baseUrl: "http://whisper.vps.example/v1", apiKey: undefined, model: "Systran/faster-whisper-small" } });
    expect(await (await soAmbiente.central.transcritor())!.transcribe(audio)).toBe("Quantos animais tem no lote 7?");
    expect(chamadas.at(-1)).toEqual({ url: "http://whisper.vps.example/v1/audio/transcriptions", auth: null, model: "Systran/faster-whisper-small", language: "pt" });

    // Groq (principal) + OpenAI (reserva), em inglês.
    const { store, fx, central } = await criarCentral({ fetch });
    const groq = await store.createConexaoIa(fx.maxima, { provider: "groq", nome: "Groq", apiKey: GROQ_KEY });
    const openai = await store.createConexaoIa(fx.maxima, { provider: "openai", nome: "OpenAI", apiKey: OPENAI_KEY });
    await store.upsertIaFuncao(fx.maxima, "transcricao", {
      principal: ref(groq, "whisper-large-v3-turbo"),
      reserva: ref(openai, "whisper-1"),
      parametros: { idioma: "en" },
    });
    const t = await central.transcritor();
    expect(await t!.transcribe(audio)).toBe("Quantos animais tem no lote 7?");
    expect(chamadas.at(-1)).toEqual({
      url: "https://api.groq.com/openai/v1/audio/transcriptions",
      auth: `Bearer ${GROQ_KEY}`,
      model: "whisper-large-v3-turbo",
      language: "en",
    });
    groqFora = true;
    expect(await t!.transcribe(audio)).toBe("Quantos animais tem no lote 7?");
    expect(chamadas.slice(-2).map((c) => [c.url, c.model])).toEqual([
      ["https://api.groq.com/openai/v1/audio/transcriptions", "whisper-large-v3-turbo"],
      ["https://api.openai.com/v1/audio/transcriptions", "whisper-1"],
    ]);
    await esperar();
    expect((await central.alertasRecentes()).map((a) => [a.funcao, a.tipo])).toContainEqual(["transcricao", "principal_falhou"]);

    // Conexão que não transcreve (Anthropic) é pulada.
    const anth = await store.createConexaoIa(fx.maxima, { provider: "anthropic", nome: "Anthropic", apiKey: ANTHROPIC_KEY });
    await store.upsertIaFuncao(fx.maxima, "transcricao", { principal: ref(anth, "claude-sonnet-5-5"), reserva: null });
    central.invalidar();
    const { utilizaveis, pulados } = central.cadeiaTranscricao(await central.carregar());
    expect(utilizaveis).toEqual([]);
    expect(pulados[0]!.motivo).toContain("não faz transcrição");
  });
});

// ---------------------------------------------------------------------------
// Raio-X: o modelo que respondeu de fato
// ---------------------------------------------------------------------------
describe("Central de IA — Raio-X", () => {
  let runtime: MaximaRuntime | null = null;
  afterEach(async () => {
    await runtime?.stop();
    runtime = null;
  });

  it("o principal falha, o reserva responde e o Raio-X mostra o reserva (com alerta para o Admin)", async () => {
    const store = new InMemoryGovernanceStore({ vaultKey: randomBytes(32).toString("hex") });
    const fx = await seed(store);
    const config = createTestConfig({ cronTickMs: 0 });
    const avisos: string[] = [];
    const centralIa = new CentralIa({ store, models: config.models, env: {}, warn: (m) => avisos.push(m) });
    runtime = await createMaximaRuntime({
      config,
      store,
      centralIa,
      env: {},
      toolRegistry: new ToolRegistry(),
      channel: { driver: new InMemoryChannelDriver({ sessions: config.waha.sessions }), queue: new InMemoryMessageQueue() },
      knownOrganizationIds: [fx.maxima, fx.agua],
      enableMemory: false,
      enableObservability: false,
    });
    const compat = await store.createConexaoIa(fx.maxima, {
      provider: "openai_compativel",
      nome: "Servidor próprio",
      apiKey: COMPAT_KEY,
      baseUrl: `${llm.base}/compat/v1`,
    });
    const groq = await store.createConexaoIa(fx.maxima, { provider: "groq", nome: "Groq", apiKey: GROQ_KEY, baseUrl: `${llm.base}/groq/v1` });
    for (const funcao of ["roteador", "executor"] as const) {
      await store.upsertIaFuncao(fx.maxima, funcao, { principal: ref(compat, "modelo-instavel"), reserva: ref(groq, "llama-3.3-70b-versatile") });
    }
    centralIa.invalidar();
    llm.falham.add("modelo-instavel");

    const r = await runtime.simulateChat({ senderPhone: TELEFONE_PRODUTOR, text: "Bom dia, Max!" });
    expect(r.status).toBe("respondido");
    expect(r.resposta).toContain(RESPOSTA_LOCAL);
    expect(r.modelUsed).toBe("groq/llama-3.3-70b-versatile (reserva)");
    expect(r.modelUsed).toBe(rotuloChamada({ routerId: "groq/llama-3.3-70b-versatile", origem: "reserva" }));
    // O principal é tentado UMA vez (sem as repetições do Mastra) e o reserva responde, cada um com a sua chave.
    expect(llm.hits.map((h) => [h.url, h.model])).toEqual([
      ["/compat/v1/chat/completions", "modelo-instavel"],
      ["/groq/v1/chat/completions", "llama-3.3-70b-versatile"],
    ]);
    expect(llm.hits[0]!.headers.authorization).toBe(`Bearer ${COMPAT_KEY}`);
    expect(llm.hits[1]!.headers.authorization).toBe(`Bearer ${GROQ_KEY}`);

    await esperar();
    const alertas = await centralIa.alertasRecentes();
    expect(alertas.find((a) => a.tipo === "principal_falhou")?.mensagem).toMatch(/openai_compativel\/modelo-instavel .*falhou .*groq\/llama-3\.3-70b-versatile/);
    expect(JSON.stringify({ r, alertas, avisos })).not.toMatch(/SEGREDO/);
  }, 30_000);
});

// ---------------------------------------------------------------------------
// Admin: /api/admin/ia*
// ---------------------------------------------------------------------------
interface AdminHarness {
  store: InMemoryGovernanceStore;
  fx: Fixture;
  runtime: MaximaRuntime;
  app: ReturnType<typeof createApp>;
  centralIa: CentralIa;
  bodies: string[];
  fetchCalls: Array<{ url: string; headers: Record<string, string> }>;
  setFetch(handler: FetchLike): void;
}

async function criarAdmin(opts: { config?: Partial<MaximaServerConfig>; env?: Record<string, string | undefined> } = {}): Promise<AdminHarness> {
  const store = new InMemoryGovernanceStore({ vaultKey: randomBytes(32).toString("hex") });
  const fx = await seed(store);
  const config = createTestConfig({ cronTickMs: 0, ...(opts.config ?? {}) });
  const env = opts.env ?? { ANTHROPIC_API_KEY: ENV_ANTHROPIC_KEY };
  const centralIa = new CentralIa({ store, models: config.models, env, lookup: fakeLookup, warn: () => undefined });
  const runtime = await createMaximaRuntime({
    config,
    store,
    centralIa,
    env,
    toolRegistry: new ToolRegistry(),
    channel: { driver: new InMemoryChannelDriver({ sessions: config.waha.sessions }), queue: new InMemoryMessageQueue() },
    knownOrganizationIds: [fx.maxima, fx.agua],
    enableMemory: false,
    enableObservability: false,
  });
  const bodies: string[] = [];
  const fetchCalls: AdminHarness["fetchCalls"] = [];
  let handler: FetchLike = async () => Response.json({ data: [] });
  const app = createApp(runtime, {
    fetch: async (url, init) => {
      const headers: Record<string, string> = {};
      new Headers(init?.headers).forEach((v, k) => (headers[k] = v));
      fetchCalls.push({ url, headers });
      return handler(url, init);
    },
    lookup: fakeLookup,
  });
  return { store, fx, runtime, app, centralIa, bodies, fetchCalls, setFetch: (h) => (handler = h) };
}

async function call<T = { error?: string; mensagem?: string } & Record<string, unknown>>(
  h: AdminHarness,
  method: string,
  path: string,
  payload?: unknown,
  operador?: string,
): Promise<{ status: number; body: T }> {
  const res = await h.app.request(path, {
    method,
    headers: {
      ...AUTH,
      ...(payload !== undefined ? { "content-type": "application/json" } : {}),
      ...(operador ? { "x-operator-id": operador } : {}),
    },
    ...(payload !== undefined ? { body: JSON.stringify(payload) } : {}),
  });
  const text = await res.text();
  h.bodies.push(text);
  return { status: res.status, body: (text ? JSON.parse(text) : null) as T };
}

async function semSegredos(h: AdminHarness): Promise<void> {
  const auditoria = JSON.stringify(await h.store.listAuditLogs(h.fx.maxima, { limit: 1000 }));
  for (const segredo of SEGREDOS) {
    for (const texto of h.bodies) expect(texto.includes(segredo), `segredo vazou numa resposta: ${segredo.slice(0, 6)}…`).toBe(false);
    expect(auditoria.includes(segredo), `segredo vazou na auditoria: ${segredo.slice(0, 6)}…`).toBe(false);
  }
}

describe("Central de IA — Admin", () => {
  let h: AdminHarness;
  beforeEach(async () => {
    h = await criarAdmin();
  });
  afterEach(async () => {
    await h.runtime.stop();
  });

  it("estado inicial: variáveis do servidor em uso, funções sem modelo e Fala desligada", async () => {
    const r = await call(h, "GET", "/api/admin/ia");
    expect(r.status).toBe(200);
    const ia = CentralIaResponseSchema.parse(r.body);
    expect(ia.organizationId).toBe(h.fx.maxima);
    expect(ia.conexoes).toEqual([]);
    expect(Object.fromEntries(ia.funcoes.map((f) => [f.funcao, f.situacao]))).toEqual({
      roteador: "ambiente",
      executor: "ambiente",
      auditor: "sem_modelo",
      transcricao: "sem_modelo",
      fala: "desligada",
    });
    expect(ia.ambiente.find((a) => a.provider === "anthropic")).toEqual({ provider: "anthropic", variavel: "ANTHROPIC_API_KEY", configurada: true });
    expect(ia.ambiente.find((a) => a.provider === "groq")).toEqual({ provider: "groq", variavel: "GROQ_API_KEY", configurada: false });
    expect(ia.ambiente.some((a) => a.provider === "openai_compativel")).toBe(false);
    expect(ia.crossModel.ok).toBe(false);
    expect(ia.cofreEfemero).toBe(false);
    await semSegredos(h);
  });

  it("só o Nível 4 da Máxima: Nível 3 recebe 403; Nível 4 e o operador local passam", async () => {
    expect(await call(h, "GET", "/api/admin/ia", undefined, LOGIN.gestor)).toMatchObject({ status: 403, body: { error: "NIVEL_INSUFICIENTE" } });
    const criarComoGestor = await call(h, "POST", "/api/admin/ia/conexoes", { provider: "groq", nome: "Groq", apiKey: GROQ_KEY }, LOGIN.gestor);
    expect(criarComoGestor).toMatchObject({ status: 403, body: { error: "NIVEL_INSUFICIENTE" } });
    expect((await call(h, "POST", "/api/admin/ia/funcoes/executor/testar", undefined, LOGIN.gestor)).status).toBe(403);
    expect(await h.store.listProvedoresLlm(h.fx.maxima)).toEqual([]);

    expect((await call(h, "GET", "/api/admin/ia", undefined, LOGIN.diretor)).status).toBe(200);
    expect((await call(h, "GET", "/api/admin/ia", undefined, "local")).status).toBe(200);
    expect((await call(h, "GET", "/api/admin/ia", undefined, "dddddddd-dddd-4ddd-8ddd-dddddddddddd")).status).toBe(403);
  });

  it("conexões: salvar testa na hora, lista os modelos, registra quem mudou e nunca devolve a chave", async () => {
    h.setFetch(async () => Response.json({ data: [{ id: "whisper-large-v3-turbo" }, { id: "llama-3.3-70b-versatile" }, { id: "openai/gpt-oss-120b" }] }));
    const r = await call(h, "POST", "/api/admin/ia/conexoes", { provider: "groq", nome: "Groq principal", apiKey: GROQ_KEY }, LOGIN.diretor);
    expect(r.status).toBe(201);
    const salvo = SalvarConexaoIaResponseSchema.parse(r.body);
    expect(salvo.conexao).toMatchObject({
      provider: "groq",
      nome: "Groq principal",
      baseUrl: null,
      endpoint: "https://api.groq.com/openai/v1",
      hasKey: true,
      ativo: true,
      ultimoTesteStatus: "ok",
      emUso: [],
    });
    expect(salvo.conexao.modelos).toEqual(["llama-3.3-70b-versatile", "openai/gpt-oss-120b", "whisper-large-v3-turbo"]);
    expect(salvo.teste).toMatchObject({ ok: true, statusCode: 200 });
    expect(h.fetchCalls.at(-1)).toMatchObject({ url: "https://api.groq.com/openai/v1/models", headers: { authorization: `Bearer ${GROQ_KEY}` } });
    const criada = (await h.store.listAuditLogs(h.fx.maxima, { eventType: "conexao_ia.criada" }))[0]!;
    expect(criada).toMatchObject({ userId: h.fx.diretor, payload: expect.objectContaining({ ator: "Marcelo Diretor" }) });

    // Entradas inválidas e nome repetido.
    expect((await call(h, "POST", "/api/admin/ia/conexoes", { provider: "openai_compativel", nome: "Sem endpoint", apiKey: COMPAT_KEY })).status).toBe(400);
    expect((await call(h, "POST", "/api/admin/ia/conexoes", { provider: "xai", nome: "X", apiKey: COMPAT_KEY })).status).toBe(400);
    expect((await call(h, "POST", "/api/admin/ia/conexoes", { provider: "groq", nome: "Groq principal", apiKey: GROQ_KEY })).status).toBe(409);

    // Chave recusada: a conexão fica salva com o teste em falha.
    h.setFetch(async () => new Response('{"error":"invalid x-api-key"}', { status: 401 }));
    const recusada = SalvarConexaoIaResponseSchema.parse(
      (await call(h, "POST", "/api/admin/ia/conexoes", { provider: "anthropic", nome: "Anthropic", apiKey: ANTHROPIC_KEY })).body,
    );
    expect(recusada.teste).toMatchObject({ ok: false, statusCode: 401 });
    expect(recusada.conexao.ultimoTesteStatus).toBe("falha");
    expect(h.fetchCalls.at(-1)!.headers).toMatchObject({ "x-api-key": ANTHROPIC_KEY, "anthropic-version": "2023-06-01" });

    // Trocar a chave testa de novo; renomear não.
    h.setFetch(async () => Response.json({ data: [{ id: "claude-sonnet-5-5" }] }));
    const trocada = SalvarConexaoIaResponseSchema.parse(
      (await call(h, "PUT", `/api/admin/ia/conexoes/${recusada.conexao.id}`, { apiKey: ANTHROPIC_KEY_NOVA }, LOGIN.diretor)).body,
    );
    expect(trocada.teste).toMatchObject({ ok: true });
    expect(trocada.conexao).toMatchObject({ ultimoTesteStatus: "ok", modelos: ["claude-sonnet-5-5"] });
    expect(h.fetchCalls.at(-1)!.headers["x-api-key"]).toBe(ANTHROPIC_KEY_NOVA);
    const renomeada = SalvarConexaoIaResponseSchema.parse(
      (await call(h, "PUT", `/api/admin/ia/conexoes/${recusada.conexao.id}`, { nome: "Anthropic (Máxima)" })).body,
    );
    expect(renomeada).toMatchObject({ teste: null, conexao: { nome: "Anthropic (Máxima)" } });
    const atualizacoes = await h.store.listAuditLogs(h.fx.maxima, { eventType: "conexao_ia.atualizada" });
    expect(atualizacoes.some((l) => l.payload.ator === "Marcelo Diretor")).toBe(true);

    // Endpoint que resolve para metadados: o teste é bloqueado sem chamar a rede.
    const chamadasAntes = h.fetchCalls.length;
    const bloqueada = SalvarConexaoIaResponseSchema.parse(
      (await call(h, "POST", "/api/admin/ia/conexoes", { provider: "openai", nome: "Gateway", apiKey: OPENAI_KEY, baseUrl: "http://metadata.interno.example/v1" })).body,
    );
    expect(bloqueada.teste).toMatchObject({ ok: false });
    expect(bloqueada.teste!.mensagem).toMatch(/bloqueado/i);
    expect(h.fetchCalls.length).toBe(chamadasAntes);

    // A conexão de outra Organização (ou inexistente) não existe para a Central.
    expect((await call(h, "POST", `/api/admin/ia/conexoes/${randomUUID()}/testar`)).status).toBe(404);
    await semSegredos(h);
  });

  it("funções: tipos permitidos, regra Cross-Model ao salvar, Fala desligada e auditoria", async () => {
    const groq = await h.store.createConexaoIa(h.fx.maxima, { provider: "groq", nome: "Groq", apiKey: GROQ_KEY });
    const google = await h.store.createConexaoIa(h.fx.maxima, { provider: "google", nome: "Google", apiKey: GOOGLE_KEY });
    const anth = await h.store.createConexaoIa(h.fx.maxima, { provider: "anthropic", nome: "Anthropic", apiKey: ANTHROPIC_KEY });

    const exec = await call(h, "PUT", "/api/admin/ia/funcoes/executor", { principal: ref(anth, "claude-sonnet-5-5"), reserva: ref(groq, "llama-3.3-70b-versatile") }, LOGIN.diretor);
    expect(exec.status).toBe(200);
    expect(IaFuncaoEstadoSchema.parse(exec.body)).toMatchObject({ funcao: "executor", situacao: "ok", atualizadoPor: "Marcelo Diretor" });

    // Auditor da mesma família do Executor (no principal ou no reserva): 422.
    expect(await call(h, "PUT", "/api/admin/ia/funcoes/auditor", { principal: ref(anth, "claude-opus-5-5"), reserva: null })).toMatchObject({
      status: 422,
      body: { error: "INDEPENDENCIA_CROSS_MODEL" },
    });
    expect((await call(h, "PUT", "/api/admin/ia/funcoes/auditor", { principal: ref(google, "gemini-3-pro"), reserva: ref(anth, "claude-haiku-5-5") })).status).toBe(422);
    const aud = await call(h, "PUT", "/api/admin/ia/funcoes/auditor", { principal: ref(google, "gemini-3-pro"), reserva: ref(groq, "openai/gpt-oss-120b") });
    expect(aud.status).toBe(200);
    // Agora o Executor não pode ir para o Google.
    expect((await call(h, "PUT", "/api/admin/ia/funcoes/executor", { principal: ref(google, "gemini-3-flash"), reserva: null })).status).toBe(422);

    // Transcrição só com tipos que transcrevem; parâmetros guardados.
    expect((await call(h, "PUT", "/api/admin/ia/funcoes/transcricao", { principal: ref(anth, "claude-sonnet-5-5") })).status).toBe(400);
    const tr = await call(h, "PUT", "/api/admin/ia/funcoes/transcricao", { principal: ref(groq, "whisper-large-v3-turbo"), parametros: { idioma: "pt" } });
    expect(IaFuncaoEstadoSchema.parse(tr.body)).toMatchObject({ funcao: "transcricao", situacao: "ok", parametros: { idioma: "pt" } });

    // Fala desligada; função desconhecida; conexão inexistente; reserva sem principal.
    expect((await call(h, "PUT", "/api/admin/ia/funcoes/fala", { principal: ref(groq, "playai-tts") })).status).toBe(400);
    expect((await call(h, "PUT", "/api/admin/ia/funcoes/visao", { principal: null })).status).toBe(404);
    expect((await call(h, "PUT", "/api/admin/ia/funcoes/roteador", { principal: { conexaoId: randomUUID(), modelo: "x" } })).status).toBe(404);
    expect((await call(h, "PUT", "/api/admin/ia/funcoes/roteador", { principal: null, reserva: ref(groq, "llama-3.3-70b-versatile") })).status).toBe(400);

    const ia = CentralIaResponseSchema.parse((await call(h, "GET", "/api/admin/ia")).body);
    expect(ia.conexoes.find((c) => c.id === groq.id)!.emUso).toEqual(["Executor (reserva)", "Auditor (reserva)", "Transcrição (principal)"]);
    expect(ia.crossModel).toMatchObject({ ok: true });
    const auditoria = await h.store.listAuditLogs(h.fx.maxima, { eventType: "ia_funcao.atualizada" });
    expect(auditoria.length).toBeGreaterThanOrEqual(3);
    expect(auditoria.find((l) => l.payload.ator === "Marcelo Diretor")).toBeDefined();
    await semSegredos(h);
  });

  it("remover conexão: bloqueado enquanto uma função ou um agente a usa", async () => {
    const groq = await h.store.createConexaoIa(h.fx.maxima, { provider: "groq", nome: "Groq", apiKey: GROQ_KEY });
    const google = await h.store.createConexaoIa(h.fx.maxima, { provider: "google", nome: "Google", apiKey: GOOGLE_KEY });
    expect((await call(h, "PUT", "/api/admin/ia/funcoes/executor", { principal: ref(groq, "llama-3.3-70b-versatile") })).status).toBe(200);
    const emFuncao = await call(h, "DELETE", `/api/admin/ia/conexoes/${groq.id}`);
    expect(emFuncao).toMatchObject({ status: 409, body: { error: "CONFLITO" } });
    expect(emFuncao.body.mensagem).toContain("Executor (principal)");

    // Agente da fazenda com modelo desta conexão escolhido no Studio.
    await h.store.createAgenteDinamico(h.fx.agua, {
      definition: definicao("fazenda-brinco", { defaultModel: formatarModeloDeConexao({ conexaoId: google.id, modelo: "gemini-3-flash" }) }),
    });
    const emAgente = await call(h, "DELETE", `/api/admin/ia/conexoes/${google.id}`);
    expect(emAgente.status).toBe(409);
    expect(emAgente.body.mensagem).toContain("Agente fazenda-brinco (Fazenda Água Chapada)");

    const livre = await h.store.createConexaoIa(h.fx.maxima, { provider: "deepseek", nome: "DeepSeek", apiKey: "sk-deepseek-0123456789" });
    expect(await call(h, "DELETE", `/api/admin/ia/conexoes/${livre.id}`, undefined, LOGIN.diretor)).toEqual({ status: 200, body: { ok: true } });
    expect((await call(h, "DELETE", `/api/admin/ia/conexoes/${livre.id}`)).status).toBe(404);
    expect((await h.store.listAuditLogs(h.fx.maxima, { eventType: "conexao_ia.excluida" }))[0]).toMatchObject({ userId: h.fx.diretor });
  });

  it("testar conexão com a chave ilegível registra a falha sem chamar a rede", async () => {
    const groq = await h.store.createConexaoIa(h.fx.maxima, { provider: "groq", nome: "Groq", apiKey: GROQ_KEY });
    trocarChaveMestra(h.store);
    const r = TestarConexaoIaResponseSchema.parse((await call(h, "POST", `/api/admin/ia/conexoes/${groq.id}/testar`)).body);
    expect(r).toMatchObject({ ok: false, conexaoId: groq.id, provider: "groq" });
    expect(r.mensagem).toContain("chave-mestra");
    expect(h.fetchCalls).toHaveLength(0);
    expect((await h.store.listProvedoresLlm(h.fx.maxima))[0]).toMatchObject({ ultimoTesteStatus: "falha" });
  });

  it("testar função: chamada mínima pela cadeia; o principal falha e o reserva responde", async () => {
    const compat = await h.store.createConexaoIa(h.fx.maxima, {
      provider: "openai_compativel",
      nome: "Servidor próprio",
      apiKey: COMPAT_KEY,
      baseUrl: `${llm.base}/compat/v1`,
    });
    const groq = await h.store.createConexaoIa(h.fx.maxima, { provider: "groq", nome: "Groq", apiKey: GROQ_KEY, baseUrl: `${llm.base}/groq/v1` });
    expect(
      (await call(h, "PUT", "/api/admin/ia/funcoes/executor", { principal: ref(compat, "modelo-instavel"), reserva: ref(groq, "llama-3.3-70b-versatile") })).status,
    ).toBe(200);
    llm.falham.add("modelo-instavel");
    const teste = TestarIaFuncaoResponseSchema.parse((await call(h, "POST", "/api/admin/ia/funcoes/executor/testar", undefined, LOGIN.diretor)).body);
    expect(teste).toMatchObject({ ok: true, funcao: "executor", respondeu: "reserva", modelo: "groq/llama-3.3-70b-versatile", amostra: RESPOSTA_LOCAL });
    expect(teste.tentativas.map((t) => [t.origem, t.modelo, t.ok])).toEqual([
      ["principal", "openai_compativel/modelo-instavel", false],
      ["reserva", "groq/llama-3.3-70b-versatile", true],
    ]);
    expect(teste.mensagem).toContain("O principal falhou");
    expect(llm.hits.map((c) => [c.url, c.model])).toEqual([
      ["/compat/v1/chat/completions", "modelo-instavel"],
      ["/groq/v1/chat/completions", "llama-3.3-70b-versatile"],
    ]);

    // Transcrição: áudio de amostra embutido, pela conexão escolhida.
    expect((await call(h, "PUT", "/api/admin/ia/funcoes/transcricao", { principal: ref(groq, "whisper-large-v3-turbo") })).status).toBe(200);
    h.setFetch(async () => Response.json({ text: "" }));
    const tr = TestarIaFuncaoResponseSchema.parse((await call(h, "POST", "/api/admin/ia/funcoes/transcricao/testar")).body);
    expect(tr).toMatchObject({ ok: true, respondeu: "principal", modelo: "groq/whisper-large-v3-turbo", amostra: null });
    expect(h.fetchCalls.at(-1)).toMatchObject({ url: `${llm.base}/groq/v1/audio/transcriptions`, headers: { authorization: `Bearer ${GROQ_KEY}` } });

    // Sem modelo e Fala desligada.
    expect(TestarIaFuncaoResponseSchema.parse((await call(h, "POST", "/api/admin/ia/funcoes/auditor/testar")).body)).toMatchObject({
      ok: false,
      tentativas: [],
    });
    expect(TestarIaFuncaoResponseSchema.parse((await call(h, "POST", "/api/admin/ia/funcoes/fala/testar")).body)).toMatchObject({
      ok: false,
      respondeu: null,
      tentativas: [],
    });
    await semSegredos(h);
  });

  it("Studio: modelos das conexões ativas, sem transcrição nem embeddings, e o padrão de cada função", async () => {
    const groq = await h.store.createConexaoIa(h.fx.maxima, { provider: "groq", nome: "Groq", apiKey: GROQ_KEY });
    const google = await h.store.createConexaoIa(h.fx.maxima, { provider: "google", nome: "Google", apiKey: GOOGLE_KEY });
    const desligada = await h.store.createConexaoIa(h.fx.maxima, { provider: "openai", nome: "OpenAI", apiKey: OPENAI_KEY, ativo: false });
    await h.store.registrarTesteConexaoIa(h.fx.maxima, groq.id, {
      status: "ok",
      mensagem: "ok",
      modelos: ["llama-3.3-70b-versatile", "openai/gpt-oss-120b", "whisper-large-v3-turbo"],
    });
    await h.store.registrarTesteConexaoIa(h.fx.maxima, google.id, { status: "ok", mensagem: "ok", modelos: ["gemini-3-flash", "text-embedding-004"] });
    await h.store.registrarTesteConexaoIa(h.fx.maxima, desligada.id, { status: "ok", mensagem: "ok", modelos: ["gpt-5.2"] });
    await h.store.upsertIaFuncao(h.fx.maxima, "executor", { principal: ref(google, "gemini-3-pro"), reserva: null });
    h.centralIa.invalidar();

    const r = StudioModelosResponseSchema.parse((await call(h, "GET", `/api/admin/organizacoes/${h.fx.agua}/studio/modelos`)).body);
    expect(r.padrao).toEqual({
      roteador: { rotulo: "anthropic/claude-haiku-5-5 · variável do servidor", familia: "anthropic" },
      executor: { rotulo: "gemini-3-pro · Google", familia: "google" },
      // Sem chave do Google nem da OpenAI no servidor: o Auditor está sem modelo.
      auditor: { rotulo: "sem modelo utilizável", familia: "google" },
    });
    expect(r.padraoAgenteNovo).toBe("anthropic/claude-sonnet-5-5");

    // Cada agente diz qual valor é o "Padrão da plataforma" e que função o atende.
    const lista = (await call(h, "GET", `/api/admin/organizacoes/${h.fx.maxima}/agentes`)).body as {
      agentes: Array<{ id: string; tier: number; modeloPadrao?: string; funcaoIa?: string }>;
    };
    const doAgente = (id: string) => lista.agentes.find((a) => a.id === id);
    expect(doAgente("orquestrador")).toMatchObject({ modeloPadrao: "anthropic/claude-haiku-5-5", funcaoIa: "roteador" });
    expect(doAgente("auditor-cross-model")).toMatchObject({ modeloPadrao: "google/gemini-3.1-pro-preview", funcaoIa: "auditor" });
    expect(doAgente("arquiteto-agentes")).toMatchObject({ modeloPadrao: "anthropic/claude-sonnet-5-5", funcaoIa: "executor" });
    const diretor = lista.agentes.find((a) => a.tier === 1 && a.id !== "orquestrador");
    expect(diretor).toMatchObject({ funcaoIa: "roteador" });
    expect(lista.agentes.find((a) => a.tier === 2)).toMatchObject({ funcaoIa: "executor" });
    expect(r.opcoes.map((o) => [o.conexaoNome, o.modelo, o.familia])).toEqual([
      ["Google", "gemini-3-pro", "google"],
      ["Google", "gemini-3-flash", "google"],
      ["Groq", "llama-3.3-70b-versatile", "meta"],
      ["Groq", "openai/gpt-oss-120b", "openai"],
    ]);
    expect(r.opcoes[0]!.valor).toBe(formatarModeloDeConexao({ conexaoId: google.id, modelo: "gemini-3-pro" }));
    expect((await call(h, "GET", `/api/admin/organizacoes/${randomUUID()}/studio/modelos`)).status).toBe(404);
    await semSegredos(h);
  });

  it("SAA-100 · requireNivel(4) nas 4 escritas de conexões, com 403 ao Nível 3 e auditoria", async () => {
    const acoes = ["Salvar conexão de IA", "Atualizar conexão de IA", "Excluir conexão de IA", "Testar conexão de IA"];
    const semNivel = [
      await call(h, "POST", "/api/admin/ia/conexoes", { provider: "groq", nome: "Sem nível", apiKey: GROQ_KEY }, LOGIN.gestor),
      await call(h, "PUT", `/api/admin/ia/conexoes/${randomUUID()}`, { nome: "Sem nível" }, LOGIN.gestor),
      await call(h, "DELETE", `/api/admin/ia/conexoes/${randomUUID()}`, undefined, LOGIN.gestor),
      await call(h, "POST", `/api/admin/ia/conexoes/${randomUUID()}/testar`, undefined, LOGIN.gestor),
    ];
    expect(semNivel.map((r) => r.status)).toEqual([403, 403, 403, 403]);

    h.setFetch(async () => Response.json({ data: [{ id: "llama-3.3-70b-versatile" }] }));
    const criada = await call(h, "POST", "/api/admin/ia/conexoes", { provider: "groq", nome: "SAA-100", apiKey: GROQ_KEY }, LOGIN.diretor);
    expect(criada.status).toBe(201);
    const id = (criada.body as { conexao: { id: string } }).conexao.id;
    expect((await call(h, "PUT", `/api/admin/ia/conexoes/${id}`, { nome: "SAA-100 editada" }, LOGIN.diretor)).status).toBe(200);
    expect((await call(h, "POST", `/api/admin/ia/conexoes/${id}/testar`, undefined, LOGIN.diretor)).status).toBe(200);
    expect((await call(h, "DELETE", `/api/admin/ia/conexoes/${id}`, undefined, LOGIN.diretor)).status).toBe(200);

    const logs = await h.store.listAuditLogs(h.fx.maxima, { eventType: "admin.autorizacao_nivel", limit: 100 });
    for (const acao of acoes) {
      const daAcao = logs.filter((l) => (l.payload as { acao?: string }).acao === acao);
      expect(daAcao.map((l) => (l.payload as { decisao?: string }).decisao).sort()).toEqual(["negado", "permitido"]);
    }
  });
});

describe("Central de IA — chave-mestra efêmera", () => {
  it("com banco persistente e chave-mestra efêmera, recusa gravar chaves (e avisa no Admin)", async () => {
    const h = await criarAdmin({ config: { encryptionKeyEphemeral: true } });
    try {
      Object.defineProperty(h.store, "kind", { value: "postgres" });
      expect(await call(h, "POST", "/api/admin/ia/conexoes", { provider: "groq", nome: "Groq", apiKey: GROQ_KEY })).toMatchObject({
        status: 503,
        body: { error: "COFRE_SEM_CHAVE_MESTRA" },
      });
      expect(await h.store.listProvedoresLlm(h.fx.maxima)).toEqual([]);
      expect(CentralIaResponseSchema.parse((await call(h, "GET", "/api/admin/ia")).body).cofreEfemero).toBe(true);
      await semSegredos(h);
    } finally {
      await h.runtime.stop();
    }
  });
});
