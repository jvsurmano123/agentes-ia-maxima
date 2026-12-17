/**
 * Contratos da API de Administração completa (migration 0003).
 * Garantia central: nenhum schema de resposta deixa passar segredo em texto puro.
 */
import { describe, expect, it } from "vitest";
import {
  AgendamentoResponseSchema,
  AtribuirPapelRequestSchema,
  AuthMeQuerySchema,
  AuthMeResponseSchema,
  CarteiraDetalhadaSchema,
  CreateAgendamentoRequestSchema,
  CreateCarteiraRequestSchema,
  CreateGrupoWhatsappRequestSchema,
  CreatePapelRequestSchema,
  CreateSessaoWahaRequestSchema,
  CreateUsuarioRequestSchema,
  ExecutarAgendamentoResponseSchema,
  LLM_PROVIDERS,
  LLM_PROVIDER_ENV_KEYS,
  LLM_PROVIDER_LABELS,
  ListProvedoresLlmResponseSchema,
  LlmProviderSchema,
  MetricasAuditoriaResponseSchema,
  ProvedorLlmResponseSchema,
  ProvedorLlmTesteStatusSchema,
  SessaoWahaResponseSchema,
  TestarConexaoResponseSchema,
  TestarProvedorLlmResponseSchema,
  UpdateAgendamentoRequestSchema,
  UpdateConcessaoRequestSchema,
  UpdateUsuarioRequestSchema,
  UpsertProvedorLlmRequestSchema,
  UsuarioComPapeisSchema,
} from "../index.js";

const ORG = "6f1c2a0e-4b8d-4f3a-9c1e-2d7b5a8e9f10";
const ORG_B = "0b9e8d7c-6a5f-4e3d-8c2b-1a0f9e8d7c6b";
const USER = "3a2b1c0d-9e8f-4a7b-b6c5-d4e3f2a1b0c9";
const AUTH = "9d8c7b6a-5f4e-4d3c-a2b1-0f9e8d7c6b5a";
const ISO = "2026-12-17T12:00:00.000Z";

const provedor = {
  id: "1e2d3c4b-5a69-4788-9a6b-5c4d3e2f1a0b",
  organizationId: ORG,
  provider: "anthropic" as const,
  nome: "Anthropic (Claude)",
  baseUrl: null,
  ativo: true,
  hasKey: true,
  keyHint: "sk-ant…a1b2",
  ultimoTesteEm: null,
  ultimoTesteStatus: null,
  criadoEm: ISO,
  atualizadoEm: ISO,
};

const usuario = {
  id: USER,
  organizationId: ORG,
  nome: "Diretor A",
  telefoneWhatsapp: "5511999990000",
  email: null,
  ativo: true,
  authUserId: null,
  criadoEm: ISO,
};

describe("Admin — Usuários e Papéis", () => {
  it("CreateUsuarioRequestSchema valida nome, telefone e e-mail", () => {
    expect(
      CreateUsuarioRequestSchema.parse({ nome: "  Ana  ", telefoneWhatsapp: "+55 11 99999-0000", email: "ana@maxima.com.br" }),
    ).toEqual({ nome: "Ana", telefoneWhatsapp: "+55 11 99999-0000", email: "ana@maxima.com.br" });
    expect(CreateUsuarioRequestSchema.safeParse({ nome: "A", telefoneWhatsapp: "5511999990000" }).success).toBe(false);
    expect(CreateUsuarioRequestSchema.safeParse({ nome: "Ana", telefoneWhatsapp: "123" }).success).toBe(false);
    expect(
      CreateUsuarioRequestSchema.safeParse({ nome: "Ana", telefoneWhatsapp: "5511999990000", email: "não-é-email" }).success,
    ).toBe(false);
  });

  it("e-mail vazio no formulário vira null; null e ausência continuam válidos", () => {
    const base = { nome: "Ana", telefoneWhatsapp: "5511999990000" };
    expect(CreateUsuarioRequestSchema.parse({ ...base, email: "" }).email).toBeNull();
    expect(CreateUsuarioRequestSchema.parse({ ...base, email: null }).email).toBeNull();
    expect(CreateUsuarioRequestSchema.parse(base).email).toBeUndefined();
    expect(UpdateUsuarioRequestSchema.parse({ email: "" })).toEqual({ email: null });
  });

  it("UpdateUsuarioRequestSchema exige ao menos um campo e valida authUserId", () => {
    const vazio = UpdateUsuarioRequestSchema.safeParse({});
    expect(vazio.success).toBe(false);
    expect(vazio.error?.issues[0]?.message).toBe("Informe ao menos um campo para atualizar.");
    expect(UpdateUsuarioRequestSchema.parse({ authUserId: AUTH })).toEqual({ authUserId: AUTH });
    expect(UpdateUsuarioRequestSchema.parse({ authUserId: null })).toEqual({ authUserId: null });
    expect(UpdateUsuarioRequestSchema.safeParse({ authUserId: "123" }).success).toBe(false);
    expect(UpdateUsuarioRequestSchema.parse({ ativo: false })).toEqual({ ativo: false });
  });

  it("Papéis e atribuição usam Nível de Permissão 0..4 e UUIDs", () => {
    expect(CreatePapelRequestSchema.parse({ nome: "Gestor de Estoque", nivelPermissao: 2 })).toMatchObject({ nivelPermissao: 2 });
    expect(CreatePapelRequestSchema.safeParse({ nome: "Admin", nivelPermissao: 5 }).success).toBe(false);
    expect(CreatePapelRequestSchema.safeParse({ nome: "Admin", nivelPermissao: 2, unidadeIds: ["x"] }).success).toBe(false);
    expect(AtribuirPapelRequestSchema.safeParse({ papelId: "x" }).success).toBe(false);
    const comPapeis = UsuarioComPapeisSchema.parse({
      ...usuario,
      papeis: [{ id: USER, organizationId: ORG, nome: "Diretor", nivelPermissao: 4, unidadeIds: [], centroCustoIds: [] }],
      maxNivelPermissao: 4,
    });
    expect(comPapeis.papeis).toHaveLength(1);
    expect(UsuarioComPapeisSchema.parse({ ...usuario, papeis: [], maxNivelPermissao: null }).maxNivelPermissao).toBeNull();
  });
});

describe("Admin — Carteiras, Grupos e Sessões WAHA", () => {
  it("Carteira aponta para Organização alvo com Nível de Permissão", () => {
    expect(CreateCarteiraRequestSchema.parse({ usuarioId: USER, targetOrganizationId: ORG_B, nivelPermissao: 3 })).toBeTruthy();
    expect(CreateCarteiraRequestSchema.safeParse({ usuarioId: USER, targetOrganizationId: "x", nivelPermissao: 3 }).success).toBe(
      false,
    );
    const detalhada = CarteiraDetalhadaSchema.parse({
      id: USER,
      organizationId: ORG,
      usuarioId: USER,
      usuarioNome: "Consultor Máxima",
      targetOrganizationId: ORG_B,
      targetOrganizationNome: "Grupo Pecuário B",
      targetOrganizationSlug: "fazenda-b",
      nivelPermissao: 2,
    });
    expect(detalhada.targetOrganizationSlug).toBe("fazenda-b");
  });

  it("grupo WhatsApp exige id terminando em @g.us; sessão WAHA exige nome em minúsculas", () => {
    expect(
      CreateGrupoWhatsappRequestSchema.parse({ wahaGroupId: " 120363401234567890@g.us ", nome: "Confinamento", sessionId: "maxima" }),
    ).toMatchObject({ wahaGroupId: "120363401234567890@g.us" });
    expect(
      CreateGrupoWhatsappRequestSchema.safeParse({ wahaGroupId: "5511999990000@c.us", nome: "DM", sessionId: "maxima" }).success,
    ).toBe(false);
    expect(CreateSessaoWahaRequestSchema.parse({ sessionName: "maxima-farm_1", riskProfile: "farm" })).toBeTruthy();
    expect(CreateSessaoWahaRequestSchema.safeParse({ sessionName: "Maxima", riskProfile: "farm" }).success).toBe(false);
    expect(CreateSessaoWahaRequestSchema.safeParse({ sessionName: "maxima", riskProfile: "vip" }).success).toBe(false);
    expect(
      SessaoWahaResponseSchema.parse({
        id: USER,
        organizationId: ORG,
        sessionName: "maxima",
        riskProfile: "internal",
        status: "WORKING",
        ultimoEventoEm: null,
      }).status,
    ).toBe("WORKING");
  });
});

describe("Admin — Concessões de Ferramenta", () => {
  it("UpdateConcessaoRequestSchema: patch parcial, endpointUrl null limpa, secret nunca vazio", () => {
    expect(UpdateConcessaoRequestSchema.safeParse({}).success).toBe(false);
    expect(UpdateConcessaoRequestSchema.parse({ endpointUrl: null })).toEqual({ endpointUrl: null });
    expect(UpdateConcessaoRequestSchema.parse({ modo: "escrita_hitl", minNivelPermissao: 3 })).toEqual({
      modo: "escrita_hitl",
      minNivelPermissao: 3,
    });
    expect(UpdateConcessaoRequestSchema.safeParse({ secret: "" }).success).toBe(false);
    expect(UpdateConcessaoRequestSchema.safeParse({ endpointUrl: "não é url" }).success).toBe(false);
    expect(UpdateConcessaoRequestSchema.safeParse({ tipo: "ftp" }).success).toBe(false);
  });

  it("TestarConexaoResponseSchema exige latência não negativa", () => {
    const ok = { ok: true, latencyMs: 120, statusCode: 200, mensagem: "Conexão OK", testadoEm: ISO };
    expect(TestarConexaoResponseSchema.parse(ok)).toEqual(ok);
    expect(TestarConexaoResponseSchema.safeParse({ ...ok, latencyMs: -1 }).success).toBe(false);
  });
});

describe("Admin — Provedores de IA (cofre Cross-Model)", () => {
  it("os 4 provedores têm rótulo e variável de ambiente de fallback", () => {
    expect([...LLM_PROVIDERS]).toEqual(["anthropic", "google", "openai", "deepseek"]);
    expect(Object.keys(LLM_PROVIDER_LABELS).sort()).toEqual([...LLM_PROVIDERS].sort());
    expect(Object.keys(LLM_PROVIDER_ENV_KEYS).sort()).toEqual([...LLM_PROVIDERS].sort());
    expect(LLM_PROVIDER_LABELS.anthropic).toBe("Anthropic (Claude)");
    expect(LLM_PROVIDER_ENV_KEYS.google).toBe("GOOGLE_GENERATIVE_AI_API_KEY");
    expect(LlmProviderSchema.safeParse("mistral").success).toBe(false);
    expect(ProvedorLlmTesteStatusSchema.options).toEqual(["ok", "falha"]);
  });

  it("UpsertProvedorLlmRequestSchema: apiKey opcional (edição), aparada, sem espaços; baseUrl só http(s)", () => {
    expect(UpsertProvedorLlmRequestSchema.parse({ provider: "google", ativo: false })).toEqual({ provider: "google", ativo: false });
    expect(UpsertProvedorLlmRequestSchema.parse({ provider: "anthropic", apiKey: "  sk-ant-api03-abcdef  " }).apiKey).toBe(
      "sk-ant-api03-abcdef",
    );
    expect(UpsertProvedorLlmRequestSchema.safeParse({ provider: "anthropic", apiKey: "curta" }).success).toBe(false);
    expect(UpsertProvedorLlmRequestSchema.safeParse({ provider: "anthropic", apiKey: "sk ant 123456" }).success).toBe(false);
    expect(UpsertProvedorLlmRequestSchema.safeParse({ provider: "anthropic", apiKey: "x".repeat(513) }).success).toBe(false);
    expect(UpsertProvedorLlmRequestSchema.safeParse({ provider: "mistral", apiKey: "sk-12345678" }).success).toBe(false);
    expect(
      UpsertProvedorLlmRequestSchema.parse({ provider: "openai", baseUrl: "https://gateway.example.com/v1" }).baseUrl,
    ).toBe("https://gateway.example.com/v1");
    expect(UpsertProvedorLlmRequestSchema.parse({ provider: "openai", baseUrl: null }).baseUrl).toBeNull();
    expect(UpsertProvedorLlmRequestSchema.safeParse({ provider: "openai", baseUrl: "ftp://gateway" }).success).toBe(false);
    expect(UpsertProvedorLlmRequestSchema.safeParse({ provider: "openai", baseUrl: "javascript:alert(1)" }).success).toBe(false);
  });

  it("ProvedorLlmResponseSchema descarta qualquer material de chave que vaze do servidor", () => {
    const vazado = { ...provedor, apiKey: "sk-ant-api03-SEGREDO", encryptedApiKey: "v1:a:b:c" };
    const saida = ProvedorLlmResponseSchema.parse(vazado);
    expect(saida).toEqual(provedor);
    expect(JSON.stringify(saida)).not.toMatch(/SEGREDO|v1:/);
  });

  it("ListProvedoresLlmResponseSchema consolida cofre, ambiente e prontidão cross-model", () => {
    const resp = ListProvedoresLlmResponseSchema.parse({
      provedores: [
        { provider: "anthropic", label: "Anthropic (Claude)", origem: "cofre", configurado: true, ativo: true, registro: provedor },
        { provider: "google", label: "Google Gemini", origem: "ambiente", configurado: true, ativo: true, registro: null },
        { provider: "openai", label: "OpenAI", origem: "ausente", configurado: false, ativo: false, registro: null },
      ],
      familiasAtivas: ["anthropic", "google"],
      auditoriaCrossModelPronta: true,
      executorModel: "anthropic/claude-sonnet-5-5",
      auditorModel: "google/gemini-3.1-pro-preview",
    });
    expect(resp.provedores[0]?.registro?.keyHint).toBe("sk-ant…a1b2");
    expect(
      ListProvedoresLlmResponseSchema.safeParse({ ...resp, provedores: [{ ...resp.provedores[0], origem: "planilha" }] }).success,
    ).toBe(false);
  });

  it("TestarProvedorLlmResponseSchema", () => {
    const ok = {
      ok: true,
      provider: "deepseek",
      origem: "cofre",
      latencyMs: 300,
      statusCode: 200,
      modelsSample: ["deepseek-chat"],
      mensagem: "Chave válida.",
      testadoEm: ISO,
    };
    expect(TestarProvedorLlmResponseSchema.parse(ok)).toEqual(ok);
    expect(TestarProvedorLlmResponseSchema.safeParse({ ...ok, latencyMs: 1.5 }).success).toBe(false);
  });
});

describe("Admin — Rotinas (agendamentos)", () => {
  it("CreateAgendamentoRequestSchema: 5 campos cron e timezone padrão America/Sao_Paulo", () => {
    expect(CreateAgendamentoRequestSchema.parse({ agentId: "fazenda-confinamento", cronExpr: " 0 6 * * 1-5 " })).toEqual({
      agentId: "fazenda-confinamento",
      cronExpr: "0 6 * * 1-5",
      timezone: "America/Sao_Paulo",
    });
    expect(CreateAgendamentoRequestSchema.safeParse({ agentId: "fazenda-confinamento", cronExpr: "todo dia" }).success).toBe(false);
    expect(CreateAgendamentoRequestSchema.safeParse({ agentId: "x", cronExpr: "0 6 * * *" }).success).toBe(false);
  });

  it("UpdateAgendamentoRequestSchema exige ao menos um campo; sopId null limpa", () => {
    expect(UpdateAgendamentoRequestSchema.safeParse({}).success).toBe(false);
    expect(UpdateAgendamentoRequestSchema.parse({ sopId: null })).toEqual({ sopId: null });
    expect(UpdateAgendamentoRequestSchema.parse({ ativo: false, cronExpr: "30 7 * * *" })).toEqual({
      ativo: false,
      cronExpr: "30 7 * * *",
    });
  });

  it("execução manual devolve o agendamento e o texto do agente", () => {
    const agendamento = AgendamentoResponseSchema.parse({
      id: USER,
      organizationId: ORG,
      agentId: "fazenda-confinamento",
      sopId: null,
      cronExpr: "0 6 * * *",
      timezone: "America/Sao_Paulo",
      payload: {},
      ativo: true,
      ultimaExecucaoEm: null,
    });
    const r = ExecutarAgendamentoResponseSchema.parse({
      ok: true,
      agendamento,
      correlationId: "cron:abc",
      texto: "Leitura de cocho conferida.",
      latencyMs: 900,
      executadoEm: ISO,
    });
    expect(r.erro).toBeUndefined();
  });
});

describe("Admin — Auditoria e perfil autenticado", () => {
  it("MetricasAuditoriaResponseSchema", () => {
    const m = MetricasAuditoriaResponseSchema.parse({
      organizationId: ORG,
      totalEventos: 3,
      porEventType: [{ eventType: "tela_vermelha.aberta", total: 1 }],
      porAgente: [{ agentId: "orquestrador", total: 2 }],
      guardrails: { total: 1, porTipo: [{ eventType: "guardrail.bloqueio", total: 1 }] },
      telasVermelhas: { abertas: 1, aprovadas: 0, rejeitadas: 0 },
      ultimos7Dias: [{ dia: "2026-12-17", total: 3 }],
      geradoEm: ISO,
    });
    expect(m.totalEventos).toBe(3);
    expect(MetricasAuditoriaResponseSchema.safeParse({ ...m, totalEventos: -1 }).success).toBe(false);
  });

  it("AuthMe: query exige authUserId UUID; resposta aceita operador ainda não vinculado", () => {
    expect(AuthMeQuerySchema.parse({ authUserId: AUTH, email: "ana@maxima.com.br" })).toEqual({
      authUserId: AUTH,
      email: "ana@maxima.com.br",
    });
    expect(AuthMeQuerySchema.safeParse({ authUserId: "123" }).success).toBe(false);
    const naoVinculado = AuthMeResponseSchema.parse({
      authUserId: AUTH,
      email: null,
      usuario: null,
      organizacoes: [],
      maxNivelPermissao: null,
      vinculadoAgora: false,
    });
    expect(naoVinculado.usuario).toBeNull();
    const vinculado = AuthMeResponseSchema.parse({
      authUserId: AUTH,
      email: "ana@maxima.com.br",
      usuario: { ...usuario, authUserId: AUTH },
      organizacoes: [
        { id: ORG, slug: "maxima", nome: "Máxima Agronegócios", tipo: "interna", nivelPermissao: 4, via: "propria" },
        { id: ORG_B, slug: "fazenda-b", nome: "Grupo Pecuário B", tipo: "cliente", nivelPermissao: 2, via: "carteira" },
      ],
      maxNivelPermissao: 4,
      vinculadoAgora: true,
    });
    expect(vinculado.organizacoes.map((o) => o.via)).toEqual(["propria", "carteira"]);
    expect(
      AuthMeResponseSchema.safeParse({ ...vinculado, organizacoes: [{ ...vinculado.organizacoes[0], via: "admin" }] }).success,
    ).toBe(false);
  });
});
