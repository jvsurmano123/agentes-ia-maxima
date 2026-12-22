import { describe, expect, it, vi } from "vitest";
import { createApiClient } from "../lib/api";
import { textosDoAviso } from "../lib/avisos-concessao";
import { descreverCron, normalizarCron, presetDaExpressao, validarCron, PRESETS_ROTINA, fusoValido } from "../lib/cron";
import type { ConexaoIa, IaFuncaoEstado } from "@maxima/shared-types";
import {
  conexoesParaFuncao,
  exibirDicaChave,
  mascararChave,
  modeloSugerido,
  modelosParaFuncao,
  revisarEscolha,
  rotuloModeloRef,
} from "../lib/central-ia";
import { agruparPorDia, categoriaEvento, diaLocal, resumoPayload, rotuloDia } from "../lib/auditoria";
import { normalizarAuthMe } from "../lib/normalizadores-admin";
import { resumoErro } from "../components/ErrorAlert";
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

});

// ---------------------------------------------------------------------------
// Central de IA (ADR-0014)
// ---------------------------------------------------------------------------
const ORG_UUID = "00000000-0000-4000-8000-000000000001";
const ID_GROQ = "00000000-0000-4000-8000-0000000000a1";
const ID_GOOGLE = "00000000-0000-4000-8000-0000000000a2";
const ID_GROQ_2 = "00000000-0000-4000-8000-0000000000a3";

function conexao(parcial: Partial<ConexaoIa> & Pick<ConexaoIa, "id" | "provider" | "nome">): ConexaoIa {
  return {
    organizationId: ORG_UUID,
    baseUrl: null,
    endpoint: "https://api.example.com/v1",
    ativo: true,
    hasKey: true,
    keyHint: "abcd…wxyz",
    modelos: [],
    ultimoTesteEm: null,
    ultimoTesteStatus: null,
    ultimoTesteMensagem: null,
    emUso: [],
    criadoEm: "2026-12-17T12:00:00.000Z",
    atualizadoEm: "2026-12-17T12:00:00.000Z",
    ...parcial,
  };
}

const GROQ = conexao({
  id: ID_GROQ,
  provider: "groq",
  nome: "Groq",
  endpoint: "https://api.groq.com/openai/v1",
  keyHint: "gsk_…a1b2",
  modelos: ["llama-3.3-70b-versatile", "whisper-large-v3-turbo", "openai/gpt-oss-120b", "llama-guard-4-12b"],
  emUso: ["Transcrição (principal)"],
});
const GOOGLE = conexao({
  id: ID_GOOGLE,
  provider: "google",
  nome: "Google",
  modelos: ["gemini-3-pro", "gemini-3-flash", "text-embedding-004"],
});

function estado(funcao: IaFuncaoEstado["funcao"], parcial: Partial<IaFuncaoEstado> = {}): IaFuncaoEstado {
  return {
    funcao,
    principal: null,
    reserva: null,
    parametros: {},
    cadeia: [],
    situacao: "sem_modelo",
    mensagem: "",
    atualizadoPor: null,
    atualizadoEm: null,
    ...parcial,
  };
}

describe("AdminApiClient · Central de IA", () => {
  const CENTRAL = {
    organizationId: ORG_UUID,
    conexoes: [{ ...GROQ, apiKey: "VAZOU" }],
    funcoes: [estado("transcricao", { principal: { conexaoId: ID_GROQ, modelo: "whisper-large-v3-turbo" }, situacao: "ok" })],
    alertas: [],
    ambiente: [{ provider: "anthropic", variavel: "ANTHROPIC_API_KEY", configurada: true }],
    crossModel: { ok: false, mensagem: "O Auditor está sem modelo utilizável." },
    cofreEfemero: false,
  };

  it("lê a Central pelo schema: descarta campos estranhos e recusa formato inesperado", async () => {
    const { client, mock } = cliente(() => json(CENTRAL));
    const resposta = await client.getCentralIa();
    expect(chamada(mock)).toMatchObject({ url: `${BASE}/api/admin/ia`, method: "GET" });
    expect(resposta.ok).toBe(true);
    if (!resposta.ok) return;
    expect(resposta.data.conexoes[0]).toMatchObject({ nome: "Groq", keyHint: "gsk_…a1b2" });
    expect(JSON.stringify(resposta.data)).not.toContain("VAZOU");

    const { client: quebrado } = cliente(() => json({ provedores: [] }));
    const invalida = await quebrado.getCentralIa();
    expect(invalida.ok).toBe(false);
    if (!invalida.ok) expect(invalida.error.code).toBe("RESPOSTA_INVALIDA");
  });

  it("chama as rotas de conexões e funções com o corpo certo", async () => {
    const teste = {
      ok: true,
      conexaoId: ID_GROQ,
      provider: "groq",
      latencyMs: 90,
      statusCode: 200,
      modelos: ["llama-3.3-70b-versatile"],
      mensagem: "ok",
      testadoEm: AGORA.toISOString(),
    };
    const { client, mock } = cliente((url, init) => {
      if (url.includes("/funcoes/") && url.endsWith("/testar")) {
        return json({ ok: true, funcao: "executor", respondeu: "reserva", modelo: "groq/llama", latencyMs: 300, amostra: "ok", tentativas: [], mensagem: "ok", testadoEm: AGORA.toISOString() });
      }
      if (url.includes("/funcoes/")) return json(estado("executor", { principal: { conexaoId: ID_GROQ, modelo: "llama-3.3-70b-versatile" }, situacao: "ok" }));
      if (url.endsWith("/testar")) return json(teste);
      if (init?.method === "DELETE") return json({ ok: true });
      return json({ conexao: GROQ, teste });
    });
    const criada = await client.criarConexaoIa({ provider: "groq", nome: "Groq", apiKey: "gsk_chave-secreta", baseUrl: null });
    expect(chamada(mock, 0)).toEqual({
      url: `${BASE}/api/admin/ia/conexoes`,
      method: "POST",
      body: { provider: "groq", nome: "Groq", apiKey: "gsk_chave-secreta", baseUrl: null },
    });
    expect(criada.ok && criada.data.teste?.ok).toBe(true);
    await client.atualizarConexaoIa(ID_GROQ, { ativo: false });
    expect(chamada(mock, 1)).toEqual({ url: `${BASE}/api/admin/ia/conexoes/${ID_GROQ}`, method: "PUT", body: { ativo: false } });
    await client.testarConexaoIa(ID_GROQ);
    expect(chamada(mock, 2)).toMatchObject({ url: `${BASE}/api/admin/ia/conexoes/${ID_GROQ}/testar`, method: "POST" });
    await client.removerConexaoIa(ID_GROQ);
    expect(chamada(mock, 3)).toMatchObject({ url: `${BASE}/api/admin/ia/conexoes/${ID_GROQ}`, method: "DELETE" });
    const funcao = await client.atualizarIaFuncao("executor", {
      principal: { conexaoId: ID_GROQ, modelo: "llama-3.3-70b-versatile" },
      reserva: null,
    });
    expect(chamada(mock, 4)).toEqual({
      url: `${BASE}/api/admin/ia/funcoes/executor`,
      method: "PUT",
      body: { principal: { conexaoId: ID_GROQ, modelo: "llama-3.3-70b-versatile" }, reserva: null },
    });
    expect(funcao.ok && funcao.data.situacao).toBe("ok");
    const testeFuncao = await client.testarIaFuncao("executor");
    expect(chamada(mock, 5)).toMatchObject({ url: `${BASE}/api/admin/ia/funcoes/executor/testar`, method: "POST" });
    expect(testeFuncao.ok && testeFuncao.data.respondeu).toBe("reserva");
  });

  it("lê os modelos do Studio pela Organização", async () => {
    const { client, mock } = cliente(() =>
      json({
        padrao: {
          roteador: { rotulo: "anthropic/claude-haiku-5-5 · variável do servidor", familia: "anthropic" },
          executor: { rotulo: "llama-3.3-70b-versatile · Groq", familia: "meta" },
          auditor: { rotulo: "gemini-3-pro · Google", familia: "google" },
        },
        padraoAgenteNovo: "anthropic/claude-sonnet-5-5",
        opcoes: [],
      }),
    );
    const resposta = await client.getStudioModelos(ORG);
    expect(chamada(mock)).toMatchObject({ url: `${ORG_PATH}/studio/modelos`, method: "GET" });
    expect(resposta.ok && resposta.data.padrao.executor.familia).toBe("meta");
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
    modoEnvio: "bloqueada" as const,
    ultimaExecucaoEm: null,
    versao: "v-1",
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

  it("403 de nível chega à tela com a mensagem do servidor nas 4 escritas (SAA-237)", async () => {
    const mensagem = "Editar rotina exige Nível de Permissão 4 (o operador tem Nível 3).";
    const { client } = cliente(() => json({ error: "NIVEL_INSUFICIENTE", mensagem }, 403));
    const respostas = await Promise.all([
      client.criarAgendamento(ORG, { agentId: "diretor-financeiro", cronExpr: "0 7 * * *" }),
      client.atualizarAgendamento(ORG, "a-1", { ativo: false }),
      client.apagarAgendamento(ORG, "a-1"),
      client.executarAgendamento(ORG, AGENDAMENTO),
    ]);
    for (const r of respostas) {
      expect(r).toMatchObject({ ok: false, error: { status: 403, code: "NIVEL_INSUFICIENTE", offline: false, mensagem } });
      if (!r.ok) expect(resumoErro(r.error)).toContain(mensagem);
    }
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

describe("helpers da Central de IA", () => {
  it("mascara chaves sem nunca expor mais que 8 caracteres", () => {
    expect(mascararChave("sk-ant-api03-abcdefghijklmnop-a1b2")).toBe("sk-a…a1b2");
    expect(mascararChave("curta")).toBe("•••••");
    expect(exibirDicaChave({ hasKey: true, keyHint: "sk-a…b2c3" })).toBe("sk-a…b2c3");
    expect(exibirDicaChave({ hasKey: true, keyHint: "sk-ant-api03-chave-completa-que-vazou-1234" })).toBe("sk-a…1234");
    expect(exibirDicaChave({ hasKey: true, keyHint: null })).toBe("Chave cifrada");
    expect(exibirDicaChave({ hasKey: false, keyHint: "qualquer" })).toBe("Sem chave");
  });

  it("oferece só as conexões e os modelos que servem para cada função", () => {
    const desligada = conexao({ id: ID_GROQ_2, provider: "groq", nome: "Groq reserva", ativo: false });
    expect(conexoesParaFuncao([desligada, GOOGLE, GROQ], "transcricao").map((c) => c.nome)).toEqual(["Groq", "Groq reserva"]);
    expect(conexoesParaFuncao([GROQ, GOOGLE], "auditor").map((c) => c.nome)).toEqual(["Google", "Groq"]);
    expect(modelosParaFuncao(GROQ, "transcricao")).toEqual(["whisper-large-v3-turbo"]);
    expect(modelosParaFuncao(GROQ, "executor")).toEqual(["llama-3.3-70b-versatile", "openai/gpt-oss-120b"]);
    expect(modelosParaFuncao(GOOGLE, "executor", "gemini-legado")).toEqual(["gemini-legado", "gemini-3-pro", "gemini-3-flash"]);
    expect(rotuloModeloRef({ conexaoId: ID_GROQ, modelo: "llama-3.3-70b-versatile" }, [GROQ])).toBe("llama-3.3-70b-versatile · Groq");
    expect(rotuloModeloRef({ conexaoId: ID_GOOGLE, modelo: "gemini-3-pro" }, [GROQ])).toBe("gemini-3-pro · conexão removida");
  });

  it("sugere o modelo ao escolher a conexão: o atual, o Whisper turbo da lista ou o padrão do tipo", () => {
    const groqSemLista = conexao({ id: ID_GROQ_2, provider: "groq", nome: "Groq nova", modelos: [] });
    expect(modeloSugerido(GROQ, "transcricao", "")).toBe("whisper-large-v3-turbo");
    expect(modeloSugerido(groqSemLista, "transcricao", "")).toBe("whisper-large-v3-turbo");
    expect(modeloSugerido(GROQ, "executor", "llama-3.3-70b-versatile")).toBe("llama-3.3-70b-versatile");
    expect(modeloSugerido(GROQ, "executor", "gemini-3-pro")).toBe("");
    expect(modeloSugerido(GOOGLE, "executor", "")).toBe("");
    expect(modeloSugerido(undefined, "transcricao", "")).toBe("");
  });

  it("revisa a escolha antes de salvar: Cross-Model, reserva e mesmo fornecedor", () => {
    const conexoes = [GROQ, GOOGLE, conexao({ id: ID_GROQ_2, provider: "groq", nome: "Groq reserva", ativo: false })];
    const funcoes = [
      estado("executor", { principal: { conexaoId: ID_GOOGLE, modelo: "gemini-3-pro" }, situacao: "ok" }),
      estado("auditor", {
        cadeia: [
          {
            origem: "ambiente",
            provider: "google",
            conexaoId: null,
            conexaoNome: null,
            modelo: "google/gemini-3.1-pro-preview",
            familia: "google",
            utilizavel: false,
            motivo: "sem chave",
          },
        ],
      }),
    ];
    // O Auditor não pode ser da família do Executor (Gemini → google).
    const auditor = revisarEscolha("auditor", { principal: { conexaoId: ID_GOOGLE, modelo: "gemini-3-flash" }, reserva: null }, conexoes, funcoes);
    expect(auditor.erros.join(" ")).toContain("mesma família");
    // Llama (meta) no Auditor passa; reserva no mesmo fornecedor (e desativada) só avisa.
    const ok = revisarEscolha(
      "auditor",
      {
        principal: { conexaoId: ID_GROQ, modelo: "llama-3.3-70b-versatile" },
        reserva: { conexaoId: ID_GROQ_2, modelo: "openai/gpt-oss-120b" },
      },
      conexoes,
      funcoes,
    );
    expect(ok.erros).toEqual([]);
    expect(ok.avisos.join(" ")).toContain("mesmo fornecedor");
    expect(ok.avisos.join(" ")).toContain("desativada");
    // Executor na família do Auditor da variável do servidor (google) é recusado.
    const executor = revisarEscolha("executor", { principal: { conexaoId: ID_GOOGLE, modelo: "gemini-3-flash" }, reserva: null }, conexoes, funcoes);
    expect(executor.erros.join(" ")).toContain("troque antes o Auditor");
    // Reserva sozinho e reserva igual ao principal.
    expect(
      revisarEscolha("transcricao", { principal: null, reserva: { conexaoId: ID_GROQ, modelo: "whisper-large-v3" } }, conexoes, funcoes).erros,
    ).toContain("Escolha o modelo principal antes do reserva.");
    const repetido = { conexaoId: ID_GROQ, modelo: "whisper-large-v3-turbo" };
    expect(revisarEscolha("transcricao", { principal: repetido, reserva: repetido }, conexoes, funcoes).erros).toContain(
      "O reserva é o mesmo modelo do principal: escolha outro.",
    );
    expect(revisarEscolha("transcricao", { principal: repetido, reserva: null }, conexoes, funcoes).avisos.join(" ")).toContain(
      "Sem reserva",
    );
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

describe("avisos das concessões", () => {
  it("lê a lista e mostra quantas chamadas foram recusadas e por quê", async () => {
    const bruto = { concessaoId: "c1", recusadas: 3, parcial: false, motivos: ["campo sem declaração"], configInvalida: null, liberacaoIncompleta: [] };
    const mock = async () => new Response(JSON.stringify({ avisos: [bruto, { semId: true }] }), { status: 200, headers: { "content-type": "application/json" } });
    const client = createApiClient({ baseUrl: BASE, adminToken: "t", fetchImpl: mock as unknown as FetchLike, now: () => AGORA });
    const avisos = await client.listAvisosDeConcessao("org-1");
    expect(avisos).toEqual([bruto]);
    expect(textosDoAviso(avisos[0]!)).toEqual(["Recusou 3 chamadas nas últimas 24 h: campo sem declaração"]);
  });

  it("uma chamada, contagem no teto, configuração inválida e nenhum aviso", () => {
    const base = { concessaoId: "c1", recusadas: 0, parcial: false, motivos: [], configInvalida: null, liberacaoIncompleta: [] };
    expect(textosDoAviso(base)).toEqual([]);
    expect(textosDoAviso({ ...base, recusadas: 1 })).toEqual(["Recusou 1 chamada nas últimas 24 h"]);
    expect(textosDoAviso({ ...base, recusadas: 500, parcial: true, motivos: ["a", "b"] })).toEqual(["Recusou 500 ou mais chamadas nas últimas 24 h: a; b"]);
    expect(textosDoAviso({ ...base, configInvalida: "config.x: errado" })).toEqual(["Não carrega, configuração inválida: config.x: errado"]);
    expect(textosDoAviso({ ...base, liberacaoIncompleta: ["erp_pagar sem campoDestino"] })).toEqual(["Pedido de liberação sai incompleto: erp_pagar sem campoDestino"]);
  });

  it("servidor sem resposta: nenhum aviso", async () => {
    const fora = async () => { throw new Error("fora"); };
    const client = createApiClient({ baseUrl: BASE, adminToken: "t", fetchImpl: fora as unknown as FetchLike, now: () => AGORA });
    expect(await client.listAvisosDeConcessao("org-1")).toEqual([]);
  });
});
