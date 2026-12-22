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
  CentralIaResponseSchema,
  ConexaoIaSchema,
  CreateConexaoIaRequestSchema,
  IA_FUNCAO_LABELS,
  IA_FUNCOES,
  IA_FUNCOES_DESLIGADAS,
  LLM_PROVIDERS,
  LLM_PROVIDER_ENDPOINT_PADRAO,
  LLM_PROVIDER_ENV_KEYS,
  LLM_PROVIDER_LABELS,
  LlmProviderSchema,
  MetricasAuditoriaResponseSchema,
  SessaoWahaResponseSchema,
  TestarConexaoResponseSchema,
  TestarIaFuncaoResponseSchema,
  UpdateAgendamentoRequestSchema,
  UpdateConcessaoRequestSchema,
  UpdateConexaoIaRequestSchema,
  UpdateIaFuncaoRequestSchema,
  UpdateUsuarioRequestSchema,
  UsuarioComPapeisSchema,
  endpointDaConexao,
  tiposDeConexaoDaFuncao,
} from "../index.js";

const ORG = "6f1c2a0e-4b8d-4f3a-9c1e-2d7b5a8e9f10";
const ORG_B = "0b9e8d7c-6a5f-4e3d-8c2b-1a0f9e8d7c6b";
const USER = "3a2b1c0d-9e8f-4a7b-b6c5-d4e3f2a1b0c9";
const AUTH = "9d8c7b6a-5f4e-4d3c-a2b1-0f9e8d7c6b5a";
const ISO = "2026-12-17T12:00:00.000Z";

const conexao = {
  id: "1e2d3c4b-5a69-4788-9a6b-5c4d3e2f1a0b",
  organizationId: ORG,
  provider: "anthropic" as const,
  nome: "Anthropic da Máxima",
  baseUrl: null,
  endpoint: "https://api.anthropic.com/v1",
  ativo: true,
  hasKey: true,
  keyHint: "sk-ant…a1b2",
  modelos: ["claude-sonnet-5-5", "claude-haiku-5-5"],
  ultimoTesteEm: ISO,
  ultimoTesteStatus: "ok" as const,
  ultimoTesteMensagem: "Chave válida: 2 modelos.",
  emUso: ["Executor (principal)"],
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

describe("Admin — Central de IA (Conexões e Funções de IA)", () => {
  it("os 6 tipos de conexão têm rótulo, variável do servidor (quando existe) e endpoint padrão", () => {
    expect([...LLM_PROVIDERS]).toEqual(["anthropic", "google", "openai", "deepseek", "groq", "openai_compativel"]);
    expect(Object.keys(LLM_PROVIDER_LABELS).sort()).toEqual([...LLM_PROVIDERS].sort());
    expect(Object.keys(LLM_PROVIDER_ENV_KEYS).sort()).toEqual([...LLM_PROVIDERS].sort());
    expect(Object.keys(LLM_PROVIDER_ENDPOINT_PADRAO).sort()).toEqual([...LLM_PROVIDERS].sort());
    expect(LLM_PROVIDER_LABELS.openai_compativel).toBe("Compatível com OpenAI");
    expect(LLM_PROVIDER_ENV_KEYS.google).toBe("GOOGLE_GENERATIVE_AI_API_KEY");
    expect(LLM_PROVIDER_ENV_KEYS.groq).toBe("GROQ_API_KEY");
    expect(LLM_PROVIDER_ENV_KEYS.openai_compativel).toBeNull();
    expect(LLM_PROVIDER_ENDPOINT_PADRAO.groq).toBe("https://api.groq.com/openai/v1");
    expect(LLM_PROVIDER_ENDPOINT_PADRAO.openai_compativel).toBeNull();
    expect(endpointDaConexao("groq", null)).toBe("https://api.groq.com/openai/v1");
    expect(endpointDaConexao("anthropic", " https://proxy.exemplo.com/v1 ")).toBe("https://proxy.exemplo.com/v1");
    expect(LlmProviderSchema.safeParse("mistral").success).toBe(false);
  });

  it("funções: 5, com a Fala desligada; a Transcrição só aceita tipos com API de áudio", () => {
    expect([...IA_FUNCOES]).toEqual(["roteador", "executor", "auditor", "transcricao", "fala"]);
    expect(IA_FUNCAO_LABELS.transcricao).toBe("Transcrição");
    expect(IA_FUNCOES_DESLIGADAS).toEqual(["fala"]);
    expect(tiposDeConexaoDaFuncao("executor")).toEqual(LLM_PROVIDERS);
    expect(tiposDeConexaoDaFuncao("transcricao")).toEqual(["groq", "openai", "openai_compativel"]);
    expect(tiposDeConexaoDaFuncao("fala")).toEqual([]);
  });

  it("CreateConexaoIaRequestSchema: chave obrigatória, aparada e sem espaços; endpoint http(s); compatível exige endpoint", () => {
    const ok = CreateConexaoIaRequestSchema.parse({ provider: "groq", nome: " Groq da Máxima ", apiKey: "  gsk_abcdef123  " });
    expect(ok).toEqual({ provider: "groq", nome: "Groq da Máxima", apiKey: "gsk_abcdef123" });
    expect(CreateConexaoIaRequestSchema.safeParse({ provider: "groq", nome: "Groq" }).success).toBe(false);
    expect(CreateConexaoIaRequestSchema.safeParse({ provider: "groq", nome: "Groq", apiKey: "curta" }).success).toBe(false);
    expect(CreateConexaoIaRequestSchema.safeParse({ provider: "groq", nome: "Groq", apiKey: "gsk abc 123456" }).success).toBe(false);
    expect(CreateConexaoIaRequestSchema.safeParse({ provider: "groq", nome: "Groq", apiKey: "x".repeat(513) }).success).toBe(false);
    expect(CreateConexaoIaRequestSchema.safeParse({ provider: "mistral", nome: "M", apiKey: "sk-12345678" }).success).toBe(false);
    expect(
      CreateConexaoIaRequestSchema.safeParse({ provider: "openai_compativel", nome: "vLLM", apiKey: "sk-12345678" }).success,
    ).toBe(false);
    expect(
      CreateConexaoIaRequestSchema.parse({
        provider: "openai_compativel",
        nome: "vLLM",
        apiKey: "sk-12345678",
        baseUrl: "https://llm.exemplo.com/v1",
      }).baseUrl,
    ).toBe("https://llm.exemplo.com/v1");
    expect(
      CreateConexaoIaRequestSchema.safeParse({ provider: "openai", nome: "OpenAI", apiKey: "sk-12345678", baseUrl: "ftp://x" }).success,
    ).toBe(false);
    expect(
      CreateConexaoIaRequestSchema.safeParse({ provider: "openai", nome: "OpenAI", apiKey: "sk-12345678", baseUrl: "javascript:alert(1)" })
        .success,
    ).toBe(false);
  });

  it("UpdateConexaoIaRequestSchema exige ao menos um campo; baseUrl null volta ao padrão", () => {
    expect(UpdateConexaoIaRequestSchema.safeParse({}).success).toBe(false);
    expect(UpdateConexaoIaRequestSchema.parse({ baseUrl: null })).toEqual({ baseUrl: null });
    expect(UpdateConexaoIaRequestSchema.parse({ ativo: false })).toEqual({ ativo: false });
    expect(UpdateConexaoIaRequestSchema.safeParse({ provider: "google" }).success).toBe(false);
  });

  it("UpdateIaFuncaoRequestSchema: conexão + modelo; reserva só com principal", () => {
    const principal = { conexaoId: conexao.id, modelo: " claude-sonnet-5-5 " };
    expect(UpdateIaFuncaoRequestSchema.parse({ principal }).principal).toEqual({ conexaoId: conexao.id, modelo: "claude-sonnet-5-5" });
    expect(UpdateIaFuncaoRequestSchema.parse({ principal: null, reserva: null })).toEqual({ principal: null, reserva: null });
    expect(UpdateIaFuncaoRequestSchema.safeParse({ principal: null, reserva: principal }).success).toBe(false);
    expect(UpdateIaFuncaoRequestSchema.safeParse({ principal: { conexaoId: "x", modelo: "m" } }).success).toBe(false);
    expect(UpdateIaFuncaoRequestSchema.safeParse({ principal: { conexaoId: conexao.id, modelo: "" } }).success).toBe(false);
  });

  it("ConexaoIaSchema descarta qualquer material de chave que vaze do servidor", () => {
    const vazado = { ...conexao, apiKey: "sk-ant-api03-SEGREDO", encryptedApiKey: "v1:a:b:c" };
    const saida = ConexaoIaSchema.parse(vazado);
    expect(saida).toEqual(conexao);
    expect(JSON.stringify(saida)).not.toMatch(/SEGREDO|v1:/);
  });

  it("CentralIaResponseSchema consolida conexões, funções com a cadeia efetiva, alertas e variáveis do servidor", () => {
    const resp = CentralIaResponseSchema.parse({
      organizationId: ORG,
      conexoes: [conexao],
      funcoes: [
        {
          funcao: "executor",
          principal: { conexaoId: conexao.id, modelo: "claude-sonnet-5-5" },
          reserva: null,
          parametros: {},
          cadeia: [
            {
              origem: "principal",
              provider: "anthropic",
              conexaoId: conexao.id,
              conexaoNome: conexao.nome,
              modelo: "claude-sonnet-5-5",
              familia: "anthropic",
              utilizavel: true,
              motivo: null,
            },
          ],
          situacao: "ok",
          mensagem: "Usa Claude Sonnet 5.5 (Anthropic da Máxima).",
          atualizadoPor: "Operador",
          atualizadoEm: ISO,
        },
      ],
      alertas: [{ funcao: "executor", tipo: "principal_falhou", mensagem: "O principal falhou; o reserva respondeu.", em: ISO }],
      ambiente: [{ provider: "anthropic", variavel: "ANTHROPIC_API_KEY", configurada: true }],
      crossModel: { ok: true, mensagem: "Executor (anthropic) e Auditor (google) são de famílias diferentes." },
      cofreEfemero: false,
    });
    expect(resp.conexoes[0]?.keyHint).toBe("sk-ant…a1b2");
    expect(CentralIaResponseSchema.safeParse({ ...resp, funcoes: [{ ...resp.funcoes[0], situacao: "quebrada" }] }).success).toBe(false);
  });

  it("TestarIaFuncaoResponseSchema registra quem respondeu e cada tentativa", () => {
    const r = {
      ok: true,
      funcao: "auditor",
      respondeu: "reserva",
      modelo: "gpt-5.2",
      latencyMs: 820,
      amostra: "ok",
      tentativas: [
        { origem: "principal", modelo: "gemini-3.1-pro-preview", ok: false, mensagem: "HTTP 401", latencyMs: 300 },
        { origem: "reserva", modelo: "gpt-5.2", ok: true, mensagem: "Respondeu.", latencyMs: 520 },
      ],
      mensagem: "O principal falhou; o reserva respondeu.",
      testadoEm: ISO,
    };
    expect(TestarIaFuncaoResponseSchema.parse(r)).toEqual(r);
    expect(TestarIaFuncaoResponseSchema.safeParse({ ...r, latencyMs: 1.5 }).success).toBe(false);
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
      modoEnvio: "bloqueada",
      ultimaExecucaoEm: null,
      versao: "v1",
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
