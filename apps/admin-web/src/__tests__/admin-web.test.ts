import { describe, expect, it, vi } from "vitest";
import {
  AgentDefinitionSchema,
  CANONICAL_AGENT_IDS,
  CarteiraEntrySchema,
  ConcessaoFerramentaSchema,
  DIRECTOR_TO_SUBORDINATES,
  NIVEL_PERMISSAO_LABELS,
  NivelPermissaoSchema,
  OrganizacaoSchema,
  SkillPopDocumentSchema,
  TelaVermelhaSchema,
  UnidadeSchema,
} from "@maxima/shared-types";
import {
  DEFAULT_MASTRA_SERVER_URL,
  createApiClient,
  resolveMastraServerUrl,
} from "../lib/api";
import * as preview from "../lib/preview-data";
import type { ApiErrorInfo, FetchLike, StudioResult } from "../lib/types";

/** Mutação bem-sucedida (narrowing de `StudioResult`). */
function esperarOk<T>(resultado: StudioResult<T>): Extract<StudioResult<T>, { ok: true }> {
  expect(resultado.ok).toBe(true);
  if (!resultado.ok) throw new Error(resultado.error.mensagem);
  return resultado;
}

/** Mutação com mastra-server fora do ar: erro OFFLINE explícito, nunca sucesso simulado. */
function esperarErroOffline<T>(resultado: StudioResult<T>): ApiErrorInfo {
  expect(resultado.ok).toBe(false);
  if (resultado.ok) throw new Error("mutação não deveria simular sucesso offline");
  expect(resultado.error.offline).toBe(true);
  expect(resultado.error.code).toBe("OFFLINE");
  expect(resultado.error.status).toBeNull();
  return resultado.error;
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function criarMockFetch(handler: (url: string, init?: RequestInit) => Promise<Response> | Response) {
  return vi.fn(async (input: string, init?: RequestInit) => handler(input, init));
}

const AGORA_FIXO = new Date("2026-12-17T14:00:00.000Z");
const AGORA_ISO = AGORA_FIXO.toISOString();

function clientOffline() {
  const mock = criarMockFetch(() => {
    throw new Error("ECONNREFUSED");
  });
  return {
    mock,
    client: createApiClient({
      baseUrl: "http://mastra.local:4111",
      fetchImpl: mock as unknown as FetchLike,
      now: () => AGORA_FIXO,
    }),
  };
}

function clientOnline(
  handler: (url: string, init?: RequestInit) => Promise<Response> | Response,
) {
  const mock = criarMockFetch(handler);
  return {
    mock,
    client: createApiClient({
      baseUrl: "http://mastra.local:4111",
      fetchImpl: mock as unknown as FetchLike,
      now: () => AGORA_FIXO,
    }),
  };
}

// ---------------------------------------------------------------------------
// Preview data: hierarquia canônica
// ---------------------------------------------------------------------------

describe("preview-data — hierarquia canônica em 3 níveis", () => {
  it("mapeia todos os IDs canônicos de CANONICAL_AGENT_IDS, sem agente faltante ou extra", () => {
    const canonicalIds = Object.values(CANONICAL_AGENT_IDS);
    // O mapa canônico atual tem 32 IDs (3 estruturais + 7 diretores + 22 subagentes),
    // embora comentários antigos em shared-types/docs falem em 30/20.
    expect(canonicalIds).toHaveLength(32);
    const previewIds = preview.PREVIEW_AGENTS.map((agent) => agent.id);
    expect(new Set(previewIds).size).toBe(canonicalIds.length);
    expect([...previewIds].sort()).toEqual([...canonicalIds].sort());
    expect(Object.keys(preview.PREVIEW_AGENT_BY_ID)).toHaveLength(canonicalIds.length);
  });

  it("deriva 3 agentes de Nível 0, 7 Diretores e todos os subagentes de DIRECTOR_TO_SUBORDINATES", () => {
    const tier0 = preview.PREVIEW_AGENTS.filter((agent) => agent.tier === 0);
    const directors = preview.PREVIEW_AGENTS.filter((agent) => agent.tier === 1);
    const specialists = preview.PREVIEW_AGENTS.filter((agent) => agent.tier === 2);
    expect(tier0).toHaveLength(3);
    expect(tier0.map((agent) => agent.id).sort()).toEqual(
      [
        CANONICAL_AGENT_IDS.ORQUESTRADOR,
        CANONICAL_AGENT_IDS.AUDITOR_CROSS_MODEL,
        CANONICAL_AGENT_IDS.ARQUITETO_AGENTES,
      ].sort(),
    );
    expect(directors).toHaveLength(Object.keys(DIRECTOR_TO_SUBORDINATES).length);
    expect(directors).toHaveLength(7);
    expect(specialists).toHaveLength(
      Object.values(DIRECTOR_TO_SUBORDINATES).reduce((total, ids) => total + ids.length, 0),
    );
    for (const agent of tier0) {
      expect(agent.parentDirectorId).toBeNull();
      expect(agent.subordinateIds).toEqual([]);
      expect(agent.front).toBe("estrutural");
    }
    for (const director of directors) {
      expect(director.parentDirectorId).toBeNull();
      expect(director.subordinateIds).toEqual([...(DIRECTOR_TO_SUBORDINATES[director.id] ?? [])]);
      expect(director.front === "interna" || director.front === "cliente" || director.front === "ponte_b2b").toBe(true);
      for (const subordinateId of director.subordinateIds) {
        const subordinate = preview.PREVIEW_AGENT_BY_ID[subordinateId];
        expect(subordinate).toBeDefined();
        expect(subordinate?.tier).toBe(2);
        expect(subordinate?.parentDirectorId).toBe(director.id);
      }
    }
    for (const specialist of specialists) {
      expect(specialist.parentDirectorId).not.toBeNull();
      expect(Object.keys(DIRECTOR_TO_SUBORDINATES)).toContain(specialist.parentDirectorId);
    }
  });

  it("valida todos os agentes com AgentDefinitionSchema e os POPs SKILL.md com SkillPopDocumentSchema", () => {
    for (const agent of preview.PREVIEW_AGENTS) {
      const parsed = AgentDefinitionSchema.safeParse(agent);
      expect(parsed.success, `agente inválido: ${agent.id}`).toBe(true);
    }
    const specialists = preview.PREVIEW_AGENTS.filter((agent) => agent.tier === 2);
    expect(Object.keys(preview.PREVIEW_SKILL_POPS)).toHaveLength(specialists.length);
    for (const specialist of specialists) {
      expect(specialist.skillIds.length).toBeGreaterThan(0);
      for (const skillId of specialist.skillIds) {
        const skill = preview.PREVIEW_SKILL_POPS[skillId];
        expect(skill, `skill ausente para ${specialist.id}`).toBeDefined();
        const parsed = SkillPopDocumentSchema.safeParse(skill);
        expect(parsed.success, `skill inválida: ${skillId}`).toBe(true);
        expect(skill?.source).toBe("canonical_git");
        expect(skill?.frontmatter.agentId).toBe(specialist.id);
        expect(skill?.frontmatter.directorId).toBe(specialist.parentDirectorId);
        expect(skill?.instructions.length).toBeGreaterThan(20);
        expect(skill?.references.caminhoCanonico).toContain("/SKILL.md");
      }
    }
  });

  it("marca auditoria cross-model, HITL e Ação Irreversível de forma coerente", () => {
    for (const agent of preview.PREVIEW_AGENTS) {
      if (agent.requiresCrossModelAudit) {
        expect(agent.auditorModel).toBeDefined();
        expect(agent.auditorModel).not.toBe(agent.defaultModel);
      }
      if (agent.hasIrreversibleActions) {
        const skill = agent.skillIds[0] ? preview.PREVIEW_SKILL_POPS[agent.skillIds[0]] : undefined;
        if (skill) expect(skill.frontmatter.irreversibleAction).not.toBeNull();
      }
    }
  });
});

// ---------------------------------------------------------------------------
// Preview data: glossário, contratos e seeds
// ---------------------------------------------------------------------------

describe("preview-data — GLOSSARY.md e contratos compartilhados", () => {
  it("mantém termos canônicos e o aviso de preview local", () => {
    for (const termo of [
      "Organização",
      "Unidade",
      "Carteira",
      "Papel",
      "Nível de Permissão",
      "POP",
      "Tela Vermelha",
      "Aprovação Humana",
      "Ação Irreversível",
      "Concessão de Ferramenta",
    ]) {
      expect(preview.GLOSSARY_CANONICAL_TERMS).toContain(termo);
    }
    expect(preview.PREVIEW_AVISO).toBe("Modo Preview Local — conecte mastra-server em :4111");
  });

  it("valida Organizações (interna Máxima + clientes), Unidades e Carteiras com os schemas", () => {
    const orgs = preview.PREVIEW_ORGANIZACOES;
    expect(orgs).toHaveLength(4);
    for (const org of orgs) {
      expect(OrganizacaoSchema.safeParse(org).success, `org inválida: ${org.slug}`).toBe(true);
    }
    const interna = orgs.filter((org) => org.tipo === "interna");
    expect(interna).toHaveLength(1);
    expect(interna[0]?.slug).toBe("maxima");
    expect(orgs.filter((org) => org.tipo === "cliente")).toHaveLength(3);
    const orgIds = new Set(orgs.map((org) => org.id));

    for (const [orgId, unidades] of Object.entries(preview.PREVIEW_UNIDADES)) {
      expect(orgIds.has(orgId)).toBe(true);
      expect(unidades.length).toBeGreaterThan(0);
      for (const unidade of unidades) {
        expect(UnidadeSchema.safeParse(unidade).success).toBe(true);
        expect(unidade.organizationId).toBe(orgId);
      }
    }

    for (const [orgId, carteiras] of Object.entries(preview.PREVIEW_CARTEIRAS)) {
      for (const entry of carteiras) {
        expect(CarteiraEntrySchema.safeParse(entry).success).toBe(true);
        expect(orgIds.has(entry.targetOrganizationId)).toBe(true);
        expect(entry.targetOrganizationId).not.toBe(orgId);
        expect(orgId).toBe(preview.PREVIEW_ORG_MAXIMA_ID);
      }
      if (orgId !== preview.PREVIEW_ORG_MAXIMA_ID) expect(carteiras).toHaveLength(0);
    }
  });

  it("cobre Níveis de Permissão 0–4 em Papéis com os rótulos canônicos", () => {
    const papeis = Object.values(preview.PREVIEW_PAPEIS).flat();
    const niveis = new Set(papeis.map((papel) => papel.nivelPermissao));
    expect([...niveis].sort()).toEqual([0, 1, 2, 3, 4]);
    for (const papel of papeis) {
      expect(NivelPermissaoSchema.safeParse(papel.nivelPermissao).success).toBe(true);
      expect(NIVEL_PERMISSAO_LABELS[papel.nivelPermissao]).toBeDefined();
      expect(papel.unidadeIds.length).toBeGreaterThan(0);
      expect(papel.centroCustoIds.length).toBeGreaterThan(0);
      expect(papel.responsavel.length).toBeGreaterThan(2);
    }
  });

  it("valida Concessões de Ferramenta sem nunca expor segredo em texto puro", () => {
    const orgIds = new Set(preview.PREVIEW_ORGANIZACOES.map((org) => org.id));
    const canonicalIds = new Set<string>(Object.values(CANONICAL_AGENT_IDS));
    const tipos = new Set<string>();
    const modos = new Set<string>();
    for (const [orgId, concessoes] of Object.entries(preview.PREVIEW_CONCESSOES)) {
      expect(orgIds.has(orgId)).toBe(true);
      for (const concessao of concessoes) {
        const parsed = ConcessaoFerramentaSchema.safeParse(concessao);
        expect(parsed.success, `concessão inválida: ${concessao.toolKey}`).toBe(true);
        expect(concessao.organizationId).toBe(orgId);
        expect(["leitura", "escrita_hitl"]).toContain(concessao.modo);
        expect(concessao.agentId === null || canonicalIds.has(concessao.agentId)).toBe(true);
        expect(concessao.minNivelPermissao).toBeGreaterThanOrEqual(0);
        expect(concessao.minNivelPermissao).toBeLessThanOrEqual(4);
        tipos.add(concessao.tipo);
        modos.add(concessao.modo);
        for (const chave of Object.keys(concessao.config)) {
          expect(["secret", "credencialSecreta", "token", "password"]).not.toContain(chave);
        }
      }
    }
    expect(tipos.has("mcp_http")).toBe(true);
    expect(tipos.has("open_finance_pluggy")).toBe(true);
    expect(tipos.has("rest_api")).toBe(true);
    expect(tipos.has("ingestion_pipeline")).toBe(true);
    expect([...modos].sort()).toEqual(["escrita_hitl", "leitura"]);
    const serializado = JSON.stringify(preview.PREVIEW_CONCESSOES);
    expect(serializado).not.toContain("preview_8f31c2a9");
    expect(serializado).not.toContain("segredo");
  });

  it("valida Telas Vermelhas, dupla aprovação B2B e sessões WAHA por perfil de risco", () => {
    const todasTelas = Object.values(preview.PREVIEW_TELAS_VERMELHAS).flat();
    expect(todasTelas.length).toBeGreaterThanOrEqual(5);
    expect(todasTelas.some((tela) => tela.status === "aberta")).toBe(true);
    expect(todasTelas.some((tela) => tela.status === "aprovada")).toBe(true);
    for (const tela of todasTelas) {
      expect(TelaVermelhaSchema.safeParse(tela).success, `tela inválida: ${tela.id}`).toBe(true);
      if (tela.motivo === "dupla_aprovacao_b2b") {
        expect(tela.requiredApprovers).toBeGreaterThanOrEqual(2);
      }
      if (tela.motivo === "acao_irreversivel_hitl") {
        expect(tela.acaoIrreversivel).not.toBeNull();
      }
      if (tela.status === "aprovada") {
        expect(tela.aprovacoes.length).toBeGreaterThanOrEqual(tela.requiredApprovers);
      }
    }
    const telasB2B = todasTelas.filter((tela) => tela.motivo === "dupla_aprovacao_b2b");
    expect(telasB2B.length).toBeGreaterThan(0);

    for (const [orgId, sessoes] of Object.entries(preview.PREVIEW_SESSOES_WAHA)) {
      expect(sessoes).toHaveLength(3);
      expect(sessoes.map((sessao) => sessao.riskProfile).sort()).toEqual([
        "commercial",
        "farm",
        "internal",
      ]);
      for (const sessao of sessoes) {
        expect(sessao.organizationId).toBe(orgId);
        expect(sessao.engine).toBe("GOWS");
        expect(["STOPPED", "STARTING", "SCAN_QR_CODE", "WORKING", "FAILED"]).toContain(sessao.status);
        expect(sessao.pacingMs).toBeGreaterThan(0);
      }
    }
  });

  it("gera rascunho sandbox do arquiteto-agentes com Aprovação Humana Nível 4 e sinaliza Ferramenta Determinística ausente", () => {
    const draft = preview.gerarRascunhoSandboxPreview(
      preview.PREVIEW_ORG_MAXIMA_ID,
      {
        demanda: "Criar agente para calcular margem de contrato B2B e alertar o diretor.",
        solicitante: "Diretoria Comercial",
      },
      { agoraIso: AGORA_ISO },
    );
    expect(draft.status).toBe("sandbox");
    expect(draft.requerAprovacaoNivel).toBe(4);
    expect(draft.front).toBe("ponte_b2b");
    expect(draft.parentDirectorId).toBe(CANONICAL_AGENT_IDS.DIR_PONTE_COMERCIAL);
    expect(draft.caminhoSkill).toContain("/SKILL.md");
    expect(draft.skillPop?.source).toBe("architect_sandbox");
    expect(draft.skillPop?.frontmatter.requiresHitl).toBe(true);
    expect(draft.ferramentasDeterministicasFaltantes.length).toBeGreaterThan(0);
    const parsed = SkillPopDocumentSchema.safeParse(draft.skillPop);
    expect(parsed.success).toBe(true);
    expect(draft.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it("mascara credenciais sem vazar segredos curtos ou longos", () => {
    expect(preview.mascararCredencial("abc")).toBe("••••••••••••");
    const mascarado = preview.mascararCredencial("token-super-secreto-9876");
    expect(mascarado).toBe("••••••••••••9876");
    expect(mascarado).not.toContain("token-super-secreto");
  });
});

// ---------------------------------------------------------------------------
// API client: contrato REST, fallback e normalização
// ---------------------------------------------------------------------------

describe("api client — URL e fallback de preview", () => {
  it("resolve a URL do mastra-server com default http://localhost:4111", () => {
    expect(DEFAULT_MASTRA_SERVER_URL).toBe("http://localhost:4111");
    expect(resolveMastraServerUrl("  ")).toBe("http://localhost:4111");
    expect(resolveMastraServerUrl("http://servidor:4111///")).toBe("http://servidor:4111");
    expect(resolveMastraServerUrl("https://mastra.exemplo.com")).toBe("https://mastra.exemplo.com");
  });

  it("retorna preview claramente sinalizado quando o servidor está offline (GET /health e /api/admin/organizacoes)", async () => {
    const { client, mock } = clientOffline();
    const health = await client.getHealth();
    expect(health.source).toBe("preview");
    expect(health.data.blocks).toHaveLength(3);
    expect(health.data.blocks.map((bloco) => bloco.id)).toEqual(["whatsapp", "mastra", "supabase"]);
    expect(health.fallbackReason).toContain("ECONNREFUSED");
    expect(mock).toHaveBeenCalledWith(
      "http://mastra.local:4111/health",
      expect.objectContaining({ cache: "no-store" }),
    );

    const orgs = await client.listOrganizacoes();
    expect(orgs.source).toBe("preview");
    expect(orgs.data).toHaveLength(4);
    expect(orgs.data[0]?.tipo).toBe("interna");
  });

  it("cai para preview em erro HTTP 500", async () => {
    const { client } = clientOnline(() => new Response("falha interna", { status: 500 }));
    const telas = await client.listTelasVermelhas(preview.PREVIEW_ORG_MAXIMA_ID);
    expect(telas.source).toBe("preview");
    expect(telas.fallbackReason).toContain("HTTP 500");
    expect(telas.data.length).toBeGreaterThan(0);
  });

  it("chama todas as rotas GET do contrato REST e faz fallback preview offline", async () => {
    const { client, mock } = clientOffline();
    const orgId = preview.PREVIEW_ORG_MAXIMA_ID;
    const resultados = await Promise.all([
      client.getHierarchy(),
      client.listOrganizacoes(),
      client.listUnidades(orgId),
      client.listCarteiras(orgId),
      client.listConcessoes(orgId),
      client.listSessoesWaha(orgId),
      client.listTelasVermelhas(orgId),
      client.listAgentesDinamicos(orgId),
    ]);
    for (const resultado of resultados) {
      expect(resultado.source).toBe("preview");
    }
    expect(resultados[0]?.data).toHaveLength(32);
    const urls = mock.mock.calls.map(([url]) => url as string);
    expect(urls).toEqual(
      expect.arrayContaining([
        "http://mastra.local:4111/api/admin/hierarchy",
        "http://mastra.local:4111/api/admin/organizacoes",
        `http://mastra.local:4111/api/admin/organizacoes/${orgId}/unidades`,
        `http://mastra.local:4111/api/admin/organizacoes/${orgId}/carteiras`,
        `http://mastra.local:4111/api/admin/organizacoes/${orgId}/concessoes`,
        `http://mastra.local:4111/api/admin/organizacoes/${orgId}/sessoes-waha`,
        `http://mastra.local:4111/api/admin/organizacoes/${orgId}/telas-vermelhas`,
        `http://mastra.local:4111/api/admin/organizacoes/${orgId}/agentes-dinamicos`,
      ]),
    );
  });
});

describe("api client — modo live e normalização", () => {
  it("consome GET /health e GET /api/admin/hierarchy em modo live", async () => {
    const { client } = clientOnline((url) => {
      if (url.endsWith("/health")) {
        return jsonResponse({
          status: "ok",
          services: { waha: true, mastra: true, supabase: true },
        });
      }
      if (url.endsWith("/api/admin/hierarchy")) {
        return jsonResponse({ agents: preview.PREVIEW_AGENTS });
      }
      return jsonResponse({}, 404);
    });
    const health = await client.getHealth();
    expect(health.source).toBe("live");
    expect(health.data.status).toBe("ok");
    expect(health.data.blocks).toHaveLength(3);
    expect(health.data.blocks.every((bloco) => bloco.status === "ok")).toBe(true);

    const hierarquia = await client.getHierarchy();
    expect(hierarquia.source).toBe("live");
    expect(hierarquia.data).toHaveLength(32);
    expect(hierarquia.data.map((agente) => agente.id).sort()).toEqual(
      Object.values(CANONICAL_AGENT_IDS).sort(),
    );
  });

  it("normaliza sessões WAHA mínimas do servidor com pacing e QR padrão", async () => {
    const orgId = preview.PREVIEW_ORG_MAXIMA_ID;
    const { client } = clientOnline((url) => {
      expect(url).toBe(`http://mastra.local:4111/api/admin/organizacoes/${orgId}/sessoes-waha`);
      return jsonResponse([
        {
          id: "sessao-1",
          organizationId: orgId,
          sessionName: "maxima-fazendas",
          riskProfile: "farm",
          status: "SCAN_QR_CODE",
          ultimoEventoEm: "2026-12-17T13:00:00.000Z",
        },
      ]);
    });
    const resposta = await client.listSessoesWaha(orgId);
    expect(resposta.source).toBe("live");
    const sessao = resposta.data[0];
    expect(sessao?.engine).toBe("GOWS");
    expect(sessao?.pacingMs).toBe(2600);
    expect(sessao?.hourlyLimit).toBe(90);
    expect(sessao?.status).toBe("SCAN_QR_CODE");
    expect(sessao?.qrPayload).toContain("maxima-fazendas");
  });

  it("remove campos sensíveis do config de Concessões de Ferramenta retornados pelo servidor", async () => {
    const orgId = preview.PREVIEW_ORG_MAXIMA_ID;
    const { client } = clientOnline(() =>
      jsonResponse({
        concessoes: [
          {
            id: preview.gerarIdPreview("concessao-teste"),
            organizationId: orgId,
            agentId: null,
            toolKey: "erp_ob",
            nome: "ERP OB",
            tipo: "rest_api",
            modo: "leitura",
            minNivelPermissao: 2,
            capabilities: ["contas_pagar"],
            config: {
              token: "token-brutamente-exposto",
              password: "senha-bruta",
              credencialMascarada: "••••••••1a2b",
            },
            ativa: true,
            hasSecret: true,
          },
        ],
      }),
    );
    const resposta = await client.listConcessoes(orgId);
    expect(resposta.source).toBe("live");
    const config = resposta.data[0]?.config ?? {};
    expect(config.token).toBeUndefined();
    expect(config.password).toBeUndefined();
    expect(config.credencialMascarada).toBe("••••••••1a2b");
    expect(resposta.data[0]?.hasSecret).toBe(true);
  });
});

describe("api client — mutações REST (sem fallback simulado)", () => {
  it("POST /api/admin/organizacoes envia corpo correto e retorna a Organização criada", async () => {
    const criada = {
      ...preview.PREVIEW_ORGANIZACOES[1],
      id: preview.gerarIdPreview("org-nova"),
      nome: "Fazenda Nova",
      slug: "fazenda-nova",
    };
    const { client, mock } = clientOnline((url, init) => {
      if (url.endsWith("/api/admin/organizacoes") && init?.method === "POST") {
        return jsonResponse({ organizacao: criada }, 201);
      }
      return jsonResponse({}, 404);
    });
    const resposta = esperarOk(
      await client.createOrganizacao({
        nome: "Fazenda Nova",
        slug: "fazenda-nova",
        tipo: "cliente",
      }),
    );
    expect(resposta.source).toBe("live");
    expect(resposta.data.id).toBe(criada.id);
    const [url, init] = mock.mock.calls[0] ?? [];
    expect(url).toBe("http://mastra.local:4111/api/admin/organizacoes");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({
      nome: "Fazenda Nova",
      slug: "fazenda-nova",
      tipo: "cliente",
    });
  });

  it("POST /api/admin/organizacoes com mastra-server offline devolve erro OFFLINE (sem Organização de preview)", async () => {
    const { client, mock } = clientOffline();
    const resposta = await client.createOrganizacao({
      nome: "Fazenda Nova",
      slug: "fazenda-nova",
      tipo: "cliente",
    });
    esperarErroOffline(resposta);
    expect(mock).toHaveBeenCalledTimes(1);
  });

  it("POST /api/admin/organizacoes expõe erro 409 do servidor sem mascarar", async () => {
    const { client } = clientOnline(() =>
      jsonResponse({ error: "SLUG_DUPLICADO", mensagem: "Slug já em uso." }, 409),
    );
    const resposta = await client.createOrganizacao({ nome: "Fazenda Nova", slug: "fazenda-nova", tipo: "cliente" });
    expect(resposta.ok).toBe(false);
    if (!resposta.ok) {
      expect(resposta.error.status).toBe(409);
      expect(resposta.error.code).toBe("SLUG_DUPLICADO");
      expect(resposta.error.mensagem).toBe("Slug já em uso.");
      expect(resposta.error.offline).toBe(false);
    }
  });

  it("POST /concessoes envia secret apenas na criação e nunca devolve segredo em texto puro", async () => {
    const orgId = preview.PREVIEW_ORG_MAXIMA_ID;
    const offline = clientOffline();
    const segredo = "segredo-super-secreto-1234";
    const semServidor = await offline.client.createConcessao(orgId, {
      nome: "ERP OB — Financeiro",
      toolKey: "erp_ob_financeiro",
      tipo: "mcp_http",
      modo: "escrita_hitl",
      minNivelPermissao: 4,
      agentId: CANONICAL_AGENT_IDS.MAX_CONTAS_CONCILIACAO,
      endpointUrl: "https://erp-ob.example/mcp",
      capabilities: ["contas_pagar"],
      secret: segredo,
    });
    esperarErroOffline(semServidor);
    expect(JSON.stringify(semServidor)).not.toContain(segredo);

    const criada = {
      id: "8f1c2d3e-4b5a-4c6d-8e7f-0a1b2c3d4e5f",
      organizationId: orgId,
      nome: "ERP OB — Financeiro",
      toolKey: "erp_ob_financeiro",
      tipo: "mcp_http",
      modo: "escrita_hitl",
      minNivelPermissao: 4,
      agentId: CANONICAL_AGENT_IDS.MAX_CONTAS_CONCILIACAO,
      config: { endpointUrl: "https://erp-ob.example/mcp", capabilities: ["contas_pagar"], credencialMascarada: "••••••••••••1234" },
      hasSecret: true,
      ativa: true,
      criadoEm: AGORA_ISO,
    };
    const online = clientOnline((url, init) => {
      if (url.endsWith(`/api/admin/organizacoes/${orgId}/concessoes`) && init?.method === "POST") {
        return jsonResponse({ concessao: criada }, 201);
      }
      return jsonResponse({}, 404);
    });
    const respostaLive = esperarOk(await online.client.createConcessao(orgId, {
      nome: "ERP OB — Financeiro",
      toolKey: "erp_ob_financeiro",
      tipo: "mcp_http",
      modo: "escrita_hitl",
      minNivelPermissao: 4,
      agentId: CANONICAL_AGENT_IDS.MAX_CONTAS_CONCILIACAO,
      endpointUrl: "https://erp-ob.example/mcp",
      capabilities: ["contas_pagar"],
      secret: segredo,
    }));
    expect(respostaLive.source).toBe("live");
    expect(JSON.stringify(respostaLive.data)).not.toContain(segredo);
    const [, init] = online.mock.mock.calls[0] ?? [];
    const body = JSON.parse(String(init?.body));
    expect(body.secret).toBe(segredo);
    expect(body.modo).toBe("escrita_hitl");
    expect(body.minNivelPermissao).toBe(4);
  });

  it("POST /telas-vermelhas/:id/decidir registra Aprovação Humana e recusa rejeição offline", async () => {
    const orgId = preview.PREVIEW_ORG_MAXIMA_ID;
    const tela = preview.getPreviewTelasVermelhas(orgId).find((item) => item.status === "aberta");
    expect(tela).toBeDefined();
    if (!tela) return;

    const online = clientOnline((url, init) => {
      if (
        url.endsWith(`/api/admin/organizacoes/${orgId}/telas-vermelhas/${tela.id}/decidir`) &&
        init?.method === "POST"
      ) {
        return jsonResponse({
          tela: {
            ...tela,
            status: "aprovada",
            aprovacoes: [
              ...tela.aprovacoes,
              {
                userId: preview.gerarIdPreview("aprovador"),
                organizationId: orgId,
                decisao: "aprovada",
                justificativa: "Conferido contra a NF.",
                decididoEm: AGORA_ISO,
              },
            ],
          },
        });
      }
      return jsonResponse({}, 404);
    });
    const resposta = esperarOk(
      await online.client.decidirTelaVermelha(orgId, tela.id, {
        decisao: "aprovada",
        justificativa: "Conferido contra a NF.",
      }),
    );
    expect(resposta.source).toBe("live");
    expect(resposta.data.decisao).toBe("aprovada");
    expect(resposta.data.status).toBe("aprovada");
    expect(resposta.data.aprovacoes?.length).toBe(tela.aprovacoes.length + 1);
    const [, init] = online.mock.mock.calls[0] ?? [];
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({
      decisao: "aprovada",
      justificativa: "Conferido contra a NF.",
    });
    expect(online.mock.mock.calls[0]?.[0]).toBe(
      `http://mastra.local:4111/api/admin/organizacoes/${orgId}/telas-vermelhas/${tela.id}/decidir`,
    );

    const offline = clientOffline();
    const rejeicao = await offline.client.decidirTelaVermelha(orgId, tela.id, {
      decisao: "rejeitada",
      justificativa: "Valor divergente do contrato.",
    });
    esperarErroOffline(rejeicao);
  });

  it("POST /sessoes-waha/:sessionName/qr retorna QR Code de pareamento no contrato REST", async () => {
    const orgId = preview.PREVIEW_ORG_MAXIMA_ID;
    const online = clientOnline((url, init) => {
      if (url.endsWith(`/api/admin/organizacoes/${orgId}/sessoes-waha/maxima-fazendas/qr`)) {
        expect(init?.method).toBe("POST");
        return jsonResponse({ qrCode: "2@maxima-fazendas@live-token", expiresAt: "2026-12-17T14:05:00.000Z" });
      }
      return jsonResponse({}, 404);
    });
    const resposta = esperarOk(await online.client.requestWahaQr(orgId, "maxima-fazendas"));
    expect(resposta.source).toBe("live");
    expect(resposta.data.sessionName).toBe("maxima-fazendas");
    expect(resposta.data.qrCode).toBe("2@maxima-fazendas@live-token");
    expect(resposta.data.expiresAt).toBe("2026-12-17T14:05:00.000Z");

    const offline = clientOffline();
    const fallback = await offline.client.requestWahaQr(orgId, "maxima-fazendas");
    esperarErroOffline(fallback);
  });

  it("POST /arquiteto/propor envia a demanda e devolve rascunho sandbox live e erro OFFLINE sem servidor", async () => {
    const orgId = preview.PREVIEW_ORG_MAXIMA_ID;
    const input = {
      demanda: "Criar agente para monitorar vencimento de contratos da Carteira.",
      solicitante: "Diretoria Comercial",
    };
    const offline = clientOffline();
    const fallback = await offline.client.proporNovoAgente(orgId, input);
    esperarErroOffline(fallback);

    const online = clientOnline((url, init) => {
      if (url.endsWith(`/api/admin/organizacoes/${orgId}/arquiteto/propor`) && init?.method === "POST") {
        return jsonResponse(
          {
            agente: {
              id: preview.gerarIdPreview("agente-live"),
              organizationId: orgId,
              nome: "Agente Live Sandbox",
              front: "interna",
              parentDirectorId: CANONICAL_AGENT_IDS.DIR_COMERCIAL_CRESCIMENTO,
              status: "sandbox",
              criadoEm: AGORA_ISO,
              criadoPor: "Diretoria Comercial",
              definition: {
                descricao: "Monitora renovações da Carteira.",
                requiredExternalCapabilities: ["central_maxima_carteira"],
              },
            },
            skill: {
              frontmatter: {
                name: "pop-agente-live",
                description: "POP sandbox do agente live.",
                agentId: "agente-live",
                directorId: CANONICAL_AGENT_IDS.DIR_COMERCIAL_CRESCIMENTO,
                front: "interna",
                minNivelPermissao: 2,
                triggers: ["renovacao"],
                requiredDeterministicTools: [],
                requiredExternalCapabilities: ["central_maxima_carteira"],
                requiresCrossModelAudit: false,
                requiresHitl: true,
                irreversibleAction: null,
                version: "0.1.0-sandbox",
              },
              instructions: "# POP sandbox vivo com instruções suficientes para validação.",
              references: { caminhoCanonico: "sops/internal/agente-live/SKILL.md" },
            },
          },
          201,
        );
      }
      return jsonResponse({}, 404);
    });
    const live = esperarOk(await online.client.proporNovoAgente(orgId, input));
    expect(live.source).toBe("live");
    expect(live.data.nome).toBe("Agente Live Sandbox");
    expect(live.data.status).toBe("sandbox");
    expect(live.data.skillPop?.frontmatter.agentId).toBe("agente-live");
    expect(live.data.caminhoSkill).toBe("sops/internal/agente-live/SKILL.md");
    expect(live.data.solicitante).toBe("Diretoria Comercial");
    const [, init] = online.mock.mock.calls[0] ?? [];
    expect(JSON.parse(String(init?.body))).toEqual({
      demanda: input.demanda,
      solicitante: "Diretoria Comercial",
    });
  });
});
