import { describe, expect, it, vi } from "vitest";
import { createApiClient } from "../lib/api";
import { descreverCron, normalizarCron, presetDaExpressao, validarCron, PRESETS_ROTINA, fusoValido } from "../lib/cron";
import { exibirDicaChave, familiaDoModelo, mascararChave, prontidaoCrossModel } from "../lib/provedores";
import { agruparPorDia, categoriaEvento, diaLocal, resumoPayload, rotuloDia } from "../lib/auditoria";
import { normalizarAuthMe, normalizarListaProvedores } from "../lib/normalizadores-admin";
import type { AuditLogView, FetchLike } from "../lib/types";

const BASE = "http://mastra.local:4111";
const ORG = "org-maxima";
const ORG_PATH = `${BASE}/api/admin/organizacoes/${ORG}`;
const AGORA = new Date("2026-12-17T14:00:00.000Z");

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
}

function cliente(handler: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  const mock = vi.fn(async (url: string, init?: RequestInit) => handler(url, init));
  return {
    mock,
    client: createApiClient({ baseUrl: BASE, adminToken: "t", fetchImpl: mock as unknown as FetchLike, now: () => AGORA }),
  };
}

function chamada(mock: ReturnType<typeof cliente>["mock"], indice = 0) {
  const [url, init] = mock.mock.calls[indice] ?? [];
  return {
    url: url as string,
    method: init?.method ?? "GET",
    body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined,
  };
}

const PAPEL_MASTER = {
  id: "p-4",
  organizationId: ORG,
  nome: "Diretoria",
  nivelPermissao: 4,
  unidadeIds: [],
  centroCustoIds: [],
};
const PAPEL_CAMPO = { ...PAPEL_MASTER, id: "p-1", nome: "Campo", nivelPermissao: 1, unidadeIds: ["u-1"] };

describe("AdminApiClient · Usuários & Papéis", () => {
  it("lista Usuários com Papéis e calcula o nível máximo quando o servidor omite", async () => {
    const { client, mock } = cliente(() =>
      json({
        usuarios: [
          {
            id: "u-a",
            organizationId: ORG,
            nome: "Ana",
            telefoneWhatsapp: "5565999990000",
            email: null,
            ativo: true,
            authUserId: null,
            criadoEm: "2026-01-01T00:00:00.000Z",
            papeis: [PAPEL_CAMPO, PAPEL_MASTER],
          },
          { semId: true },
        ],
      }),
    );
    const resposta = await client.listUsuarios(ORG);
    expect(chamada(mock).url).toBe(`${ORG_PATH}/usuarios`);
    expect(resposta.ok).toBe(true);
    if (!resposta.ok) return;
    expect(resposta.data).toHaveLength(1);
    expect(resposta.data[0]?.maxNivelPermissao).toBe(4);
    expect(resposta.data[0]?.papeis.map((papel) => papel.nome)).toEqual(["Campo", "Diretoria"]);
  });

  it("cria Usuário sem enviar e-mail vazio e atribui/revoga Papel nas rotas do contrato", async () => {
    const { client, mock } = cliente((url, init) =>
      init?.method === "DELETE" ? json({ ok: true }) : json({ id: "u-b", nome: "Bruno", telefoneWhatsapp: "5565988887777" }, 201),
    );
    const criado = await client.criarUsuario(ORG, { nome: " Bruno ", telefoneWhatsapp: "5565988887777", email: "  " });
    expect(criado.ok && criado.data?.nome).toBe("Bruno");
    expect(chamada(mock, 0)).toEqual({
      url: `${ORG_PATH}/usuarios`,
      method: "POST",
      body: { nome: "Bruno", telefoneWhatsapp: "5565988887777" },
    });
    await client.atribuirPapel(ORG, "u-b", "p-4");
    expect(chamada(mock, 1)).toEqual({ url: `${ORG_PATH}/usuarios/u-b/papeis`, method: "POST", body: { papelId: "p-4" } });
    const revogado = await client.revogarPapel(ORG, "u-b", "p-4");
    expect(revogado.ok).toBe(true);
    expect(chamada(mock, 2)).toMatchObject({ url: `${ORG_PATH}/usuarios/u-b/papeis/p-4`, method: "DELETE" });
  });

  it("cria Papel com Nível e Unidades e devolve o erro real do servidor", async () => {
    const { client, mock } = cliente(() =>
      json({ error: "ENTRADA_INVALIDA", mensagem: "nivelPermissao inválido", issues: [{ path: ["nivelPermissao"], message: "x" }] }, 400),
    );
    const resposta = await client.criarPapel(ORG, { nome: "Gerente", nivelPermissao: 2, unidadeIds: ["u-1"] });
    expect(chamada(mock).body).toEqual({ nome: "Gerente", nivelPermissao: 2, unidadeIds: ["u-1"] });
    expect(resposta.ok).toBe(false);
    if (resposta.ok) return;
    expect(resposta.error).toMatchObject({ status: 400, code: "ENTRADA_INVALIDA", mensagem: "nivelPermissao inválido" });
  });

  it("mutação com corpo inesperado conta como sucesso (sem inventar o registro)", async () => {
    const { client } = cliente(() => new Response(null, { status: 204 }));
    const resposta = await client.atualizarUsuario(ORG, "u-a", { ativo: false });
    expect(resposta).toEqual({ ok: true, data: null, source: "live" });
  });
});

describe("AdminApiClient · Carteiras, Grupos e Sessões WAHA", () => {
  it("lista Carteiras detalhadas e cria/remove pelo id", async () => {
    const { client, mock } = cliente((url, init) => {
      if (init?.method === "POST") return json({ id: "c-2" }, 201);
      if (init?.method === "DELETE") return json({ ok: true });
      return json({
        carteiras: [
          {
            id: "c-1",
            organizationId: ORG,
            usuarioId: "u-a",
            usuarioNome: "Ana",
            targetOrganizationId: "org-sc",
            targetOrganizationNome: "Santa Clara",
            targetOrganizationSlug: "santa-clara",
            nivelPermissao: 3,
          },
        ],
      });
    });
    const lista = await client.listCarteirasDetalhadas(ORG);
    expect(lista.ok && lista.data[0]).toMatchObject({ usuarioNome: "Ana", targetOrganizationNome: "Santa Clara", nivelPermissao: 3 });
    await client.criarCarteira(ORG, { usuarioId: "u-a", targetOrganizationId: "org-bv", nivelPermissao: 2 });
    expect(chamada(mock, 1).body).toEqual({ usuarioId: "u-a", targetOrganizationId: "org-bv", nivelPermissao: 2 });
    await client.removerCarteira(ORG, "c-1");
    expect(chamada(mock, 2)).toMatchObject({ url: `${ORG_PATH}/carteiras/c-1`, method: "DELETE" });
  });

  it("vincula grupo @g.us a uma Sessão WAHA e cria sessão com perfil de risco", async () => {
    const { client, mock } = cliente((url) =>
      url.endsWith("/grupos")
        ? json({ id: "g-1", wahaGroupId: "1203@g.us", nome: "Operação", sessionId: "fazendas", ativo: true }, 201)
        : json({ id: "s-1", sessionName: "fazendas-mt", riskProfile: "farm", status: "STOPPED", ultimoEventoEm: null }, 201),
    );
    const grupo = await client.criarGrupo(ORG, { wahaGroupId: " 1203@g.us ", nome: "Operação", sessionId: "fazendas", unidadeId: null });
    expect(chamada(mock, 0).body).toEqual({ wahaGroupId: "1203@g.us", nome: "Operação", sessionId: "fazendas" });
    expect(grupo.ok && grupo.data?.unidadeId).toBeNull();
    const sessao = await client.criarSessaoWaha(ORG, { sessionName: "fazendas-mt", riskProfile: "farm" });
    expect(chamada(mock, 1)).toEqual({
      url: `${ORG_PATH}/sessoes-waha`,
      method: "POST",
      body: { sessionName: "fazendas-mt", riskProfile: "farm" },
    });
    expect(sessao.ok && sessao.data).toMatchObject({ sessionName: "fazendas-mt", riskProfile: "farm", status: "STOPPED" });
  });

  it("leitura de endpoint ainda não publicado (404 sem envelope) vira erro exibível, sem dados falsos", async () => {
    const { client } = cliente(() => new Response("404 Not Found", { status: 404 }));
    const resposta = await client.listGrupos(ORG);
    expect(resposta.ok).toBe(false);
    if (resposta.ok) return;
    expect(resposta.error.status).toBe(404);
    expect(resposta.error.mensagem).toMatch(/ainda não disponível/);
  });

  it("leitura com mastra-server offline não menciona alteração não persistida", async () => {
    const { client } = cliente(() => {
      throw new Error("ECONNREFUSED");
    });
    const resposta = await client.listAgendamentos(ORG);
    expect(resposta.ok).toBe(false);
    if (resposta.ok) return;
    expect(resposta.error.offline).toBe(true);
    expect(resposta.error.mensagem).toContain("Os dados não puderam ser carregados");
    expect(resposta.error.mensagem).not.toContain("alteração");
  });
});

describe("AdminApiClient · Concessões e Provedores de IA", () => {
  it("edição da concessão nunca envia segredo vazio; rotação envia só o segredo", async () => {
    const { client, mock } = cliente(() => json({ concessao: { id: "x" } }));
    await client.atualizarConcessao(ORG, "c-9", { nome: "ERP", secret: "   ", ativa: false });
    expect(chamada(mock, 0)).toEqual({ url: `${ORG_PATH}/concessoes/c-9`, method: "PUT", body: { nome: "ERP", ativa: false } });
    await client.atualizarConcessao(ORG, "c-9", { secret: "novo-token" });
    expect(chamada(mock, 1).body).toEqual({ secret: "novo-token" });
  });

  it("teste de conexão normaliza ok/latência/status", async () => {
    const { client, mock } = cliente(() => json({ ok: false, latencyMs: 812.4, statusCode: 401, mensagem: "Credencial recusada" }));
    const resposta = await client.testarConcessao(ORG, "c-9");
    expect(chamada(mock)).toMatchObject({ url: `${ORG_PATH}/concessoes/c-9/testar`, method: "POST" });
    expect(resposta.ok && resposta.data).toEqual({
      ok: false,
      latencyMs: 812,
      statusCode: 401,
      mensagem: "Credencial recusada",
      testadoEm: AGORA.toISOString(),
    });
  });

  it("lista sempre os 4 provedores e calcula a prontidão Cross-Model", async () => {
    const { client } = cliente(() =>
      json({
        provedores: [
          {
            provider: "anthropic",
            label: "Anthropic (Claude)",
            origem: "cofre",
            configurado: true,
            ativo: true,
            registro: { id: "r-1", provider: "anthropic", hasKey: true, keyHint: "sk-a…b2c3", ativo: true, apiKey: "VAZOU" },
          },
          { provider: "google", origem: "ambiente", configurado: true, ativo: true, registro: null },
        ],
        executorModel: "anthropic/claude-sonnet-4-6",
        auditorModel: "google/gemini-2.5-pro",
      }),
    );
    const resposta = await client.listProvedoresLlm(ORG);
    expect(resposta.ok).toBe(true);
    if (!resposta.ok) return;
    expect(resposta.data.provedores.map((item) => item.provider)).toEqual(["anthropic", "google", "openai", "deepseek"]);
    expect(resposta.data.provedores[2]).toMatchObject({ origem: "ausente", configurado: false });
    expect(resposta.data.familiasAtivas).toEqual(["anthropic", "google"]);
    expect(resposta.data.auditoriaCrossModelPronta).toBe(true);
    expect(JSON.stringify(resposta.data)).not.toContain("VAZOU");
  });

  it("salvar provedor omite apiKey vazia (mantém a chave do cofre) e testa pela rota do provedor", async () => {
    const { client, mock } = cliente((url) =>
      url.endsWith("/testar")
        ? json({ ok: true, provider: "openai", origem: "cofre", latencyMs: 120, statusCode: 200, mensagem: "OK", modelsSample: ["gpt-4o"] })
        : json({ id: "r-2", provider: "openai", hasKey: true }),
    );
    await client.salvarProvedorLlm(ORG, { provider: "openai", apiKey: "  ", ativo: false, baseUrl: "" });
    expect(chamada(mock, 0)).toEqual({
      url: `${ORG_PATH}/provedores-llm`,
      method: "POST",
      body: { provider: "openai", baseUrl: null, ativo: false },
    });
    const teste = await client.testarProvedorLlm(ORG, "openai");
    expect(chamada(mock, 1).url).toBe(`${ORG_PATH}/provedores-llm/openai/testar`);
    expect(teste.ok && teste.data.modelsSample).toEqual(["gpt-4o"]);
    await client.removerProvedorLlm(ORG, "openai");
    expect(chamada(mock, 2)).toMatchObject({ url: `${ORG_PATH}/provedores-llm/openai`, method: "DELETE" });
  });
});

describe("AdminApiClient · Rotinas e Auditoria", () => {
  const AGENDAMENTO = {
    id: "a-1",
    organizationId: ORG,
    agentId: "diretor-financeiro",
    sopId: null,
    cronExpr: "0 7 * * *",
    timezone: "America/Sao_Paulo",
    payload: {},
    ativo: true,
    ultimaExecucaoEm: null,
  };

  it("cria Rotina com fuso padrão e executa agora devolvendo texto e latência", async () => {
    const { client, mock } = cliente((url) =>
      url.endsWith("/executar")
        ? json({
            ok: true,
            agendamento: { ...AGENDAMENTO, ultimaExecucaoEm: "2026-12-17T13:59:00.000Z" },
            correlationId: "corr-1",
            texto: "Briefing pronto.",
            latencyMs: 15321,
            executadoEm: "2026-12-17T13:59:00.000Z",
          })
        : json(AGENDAMENTO, 201),
    );
    await client.criarAgendamento(ORG, { agentId: "diretor-financeiro", cronExpr: " 0 7 * * * " });
    expect(chamada(mock, 0).body).toEqual({ agentId: "diretor-financeiro", cronExpr: "0 7 * * *", timezone: "America/Sao_Paulo" });
    const execucao = await client.executarAgendamento(ORG, AGENDAMENTO);
    expect(chamada(mock, 1).url).toBe(`${ORG_PATH}/agendamentos/a-1/executar`);
    expect(execucao.ok && execucao.data).toMatchObject({
      ok: true,
      texto: "Briefing pronto.",
      latencyMs: 15321,
      agendamento: { ultimaExecucaoEm: "2026-12-17T13:59:00.000Z" },
    });
  });

  it("filtros de auditoria vão para a query string (server-side)", async () => {
    const { client, mock } = cliente(() =>
      json({
        auditLogs: [
          { id: "l-1", organizationId: ORG, correlationId: "c", eventType: "guardrail_bloqueio", payload: { motivo: "x" }, criadoEm: "2026-12-17T10:00:00.000Z" },
        ],
      }),
    );
    const resposta = await client.listAuditLogs(ORG, { limit: 50, eventType: "guardrail_bloqueio", agentId: "orquestrador", q: "  boleto " });
    const url = new URL(chamada(mock).url);
    expect(url.pathname).toBe(`/api/admin/organizacoes/${ORG}/audit-logs`);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      limit: "50",
      eventType: "guardrail_bloqueio",
      agentId: "orquestrador",
      q: "boleto",
    });
    expect(resposta.ok && resposta.data[0]).toMatchObject({ agentId: null, userId: null, payload: { motivo: "x" } });
  });

  it("normaliza métricas de auditoria", async () => {
    const { client } = cliente(() =>
      json({
        organizationId: ORG,
        totalEventos: 42,
        porEventType: [{ eventType: "resposta", total: 30 }],
        porAgente: [{ agentId: "orquestrador", total: 40 }],
        guardrails: { total: 3, porTipo: [{ eventType: "guardrail_bloqueio", total: 3 }] },
        telasVermelhas: { abertas: 1, aprovadas: 2, rejeitadas: 0 },
        ultimos7Dias: [{ dia: "2026-12-17", total: 5 }],
        geradoEm: "2026-12-17T14:00:00.000Z",
      }),
    );
    const resposta = await client.getMetricasAuditoria(ORG);
    expect(resposta.ok && resposta.data).toMatchObject({ totalEventos: 42, guardrails: { total: 3 }, telasVermelhas: { aprovadas: 2 } });
  });
});

describe("helpers de cron (Rotinas)", () => {
  it("valida 5 campos e limites", () => {
    expect(validarCron("0 7 * * *")).toBeNull();
    expect(validarCron("*/15 8-18 * * 1-5")).toBeNull();
    expect(validarCron("0 7 * *")).toMatch(/5 campos/);
    expect(validarCron("60 7 * * *")).toMatch(/minuto/);
    expect(validarCron("0 24 * * *")).toMatch(/hora/);
    expect(validarCron("0 7 * * MON")).toMatch(/dia da semana/);
    expect(validarCron("0 7 5-1 * *")).toMatch(/invertido/);
  });

  it("presets cobrem os horários pedidos e mapeiam de volta", () => {
    expect(PRESETS_ROTINA.find((preset) => preset.rotulo === "Todo dia às 07:00")?.cron).toBe("0 7 * * *");
    expect(PRESETS_ROTINA.find((preset) => preset.rotulo === "Dias úteis às 08:00")?.cron).toBe("0 8 * * 1-5");
    expect(presetDaExpressao("0   9 * * 1")?.rotulo).toBe("Toda segunda às 09:00");
    expect(presetDaExpressao("5 9 * * 1")).toBeNull();
    expect(normalizarCron("  0  7 *  * * ")).toBe("0 7 * * *");
  });

  it("descreve expressões em PT-BR", () => {
    expect(descreverCron("0 7 * * *")).toBe("Todo dia às 07:00");
    expect(descreverCron("0 8 * * 1-5")).toBe("Dias úteis às 08:00");
    expect(descreverCron("0 9 * * 1")).toBe("Toda segunda-feira às 09:00");
    expect(descreverCron("0 9 * * 6")).toBe("Todo sábado às 09:00");
    expect(descreverCron("30 6,18 * * *")).toBe("Todo dia às 06:30 e 18:30");
    expect(descreverCron("0 9 * * 1,3,5")).toBe("Segunda, quarta e sexta às 09:00");
    expect(descreverCron("*/15 * * * *")).toBe("A cada 15 minutos");
    expect(descreverCron("0 * * * *")).toBe("A cada hora");
    expect(descreverCron("0 8 1 * *")).toBe("Todo dia 1º do mês às 08:00");
    expect(descreverCron("0 6 15 3 *")).toBe("Todo 15 de março às 06:00");
    expect(descreverCron("0 7 * * MON")).toMatch(/^Expressão inválida/);
    expect(descreverCron("0 7 1-7 * 1")).toMatch(/^Cron personalizado/);
  });

  it("valida fusos IANA", () => {
    expect(fusoValido("America/Sao_Paulo")).toBe(true);
    expect(fusoValido("Brasil/Cuiaba")).toBe(false);
  });
});

describe("helpers de Provedores de IA", () => {
  it("mascara chaves sem nunca expor mais que 8 caracteres", () => {
    expect(mascararChave("sk-ant-api03-abcdefghijklmnop-a1b2")).toBe("sk-a…a1b2");
    expect(mascararChave("curta")).toBe("•••••");
    expect(exibirDicaChave("sk-a…b2c3", "cofre")).toBe("sk-a…b2c3");
    expect(exibirDicaChave("sk-ant-api03-chave-completa-que-vazou-1234", "cofre")).toBe("sk-a…1234");
    expect(exibirDicaChave(null, "ambiente")).toBe("Definida no servidor");
    expect(exibirDicaChave("qualquer", "ausente")).toBe("Sem chave");
  });

  it("prontidão Cross-Model exige ≥ 2 famílias independentes", () => {
    expect(prontidaoCrossModel(["anthropic"])).toMatchObject({ pronta: false, rotulo: "1 família independente ativa" });
    expect(prontidaoCrossModel(["anthropic", "google", "anthropic"])).toMatchObject({
      pronta: true,
      total: 2,
      rotulo: "2 famílias independentes ativas",
    });
    expect(prontidaoCrossModel([]).rotulo).toBe("Nenhuma família ativa");
  });

  it("identifica a família pelo id do modelo", () => {
    expect(familiaDoModelo("anthropic/claude-sonnet-4-6")).toBe("anthropic");
    expect(familiaDoModelo("google/gemini-2.5-pro")).toBe("google");
    expect(familiaDoModelo("deepseek/deepseek-chat")).toBe("deepseek");
    expect(familiaDoModelo("mistral/large")).toBeNull();
  });

  it("normalizador de provedores tolera envelope sem familiasAtivas", () => {
    const dados = normalizarListaProvedores({ provedores: [{ provider: "openai", origem: "cofre", ativo: false }] });
    expect(dados?.familiasAtivas).toEqual([]);
    expect(dados?.auditoriaCrossModelPronta).toBe(false);
    expect(normalizarListaProvedores({ outro: 1 })).toBeNull();
  });
});

describe("helpers de Auditoria", () => {
  const log = (id: string, criadoEm: string, eventType = "resposta"): AuditLogView => ({
    id,
    organizationId: ORG,
    correlationId: "c",
    userId: null,
    agentId: null,
    sopId: null,
    eventType,
    payload: {},
    criadoEm,
  });

  it("agrupa por dia local de São Paulo, mais recente primeiro", () => {
    const grupos = agruparPorDia(
      [log("a", "2026-12-16T12:00:00.000Z"), log("b", "2026-12-17T02:30:00.000Z"), log("c", "2026-12-17T13:00:00.000Z")],
      AGORA,
    );
    // 02:30Z do dia 17 ainda é dia 16 em São Paulo (UTC−3).
    expect(diaLocal("2026-12-17T02:30:00.000Z")).toBe("2026-12-16");
    expect(grupos.map((grupo) => [grupo.rotulo, grupo.itens.map((item) => item.id)])).toEqual([
      ["Hoje", ["c"]],
      ["Ontem", ["b", "a"]],
    ]);
    expect(rotuloDia("2026-12-10", AGORA)).toMatch(/10\/12/);
  });

  it("classifica eventos e resume o payload", () => {
    expect(categoriaEvento("guardrail_bloqueio")).toBe("guardrail");
    expect(categoriaEvento("tela_vermelha_aberta")).toBe("tela_vermelha");
    expect(categoriaEvento("cron_execucao")).toBe("execucao");
    expect(categoriaEvento("algo")).toBe("outro");
    expect(resumoPayload({ motivo: "  margem   abaixo do mínimo " })).toBe("margem abaixo do mínimo");
    expect(resumoPayload({ a: 1, b: 2 })).toBe("{ a, b }");
    expect(resumoPayload({})).toBe("Sem payload");
  });
});

describe("normalizarAuthMe", () => {
  it("aceita o perfil do operador e descarta organizações malformadas", () => {
    const perfil = normalizarAuthMe({
      authUserId: "auth-1",
      email: "ana@maxima.agr.br",
      usuario: { id: "u-a", nome: "Ana", telefoneWhatsapp: "5565" },
      organizacoes: [
        { id: "org-1", slug: "maxima", nome: "Máxima", tipo: "interna", nivelPermissao: 4, via: "propria" },
        { id: "org-2", tipo: "desconhecido", nivelPermissao: 2 },
      ],
      maxNivelPermissao: 4,
    });
    expect(perfil?.usuario?.nome).toBe("Ana");
    expect(perfil?.organizacoes).toHaveLength(1);
    expect(perfil?.vinculadoAgora).toBe(false);
    expect(normalizarAuthMe({ email: "x" })).toBeNull();
  });
});
