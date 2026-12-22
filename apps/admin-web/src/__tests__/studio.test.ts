import { describe, expect, it, vi } from "vitest";
import {
  CANONICAL_AGENT_IDS,
  EffectiveAgentSchema,
  PlaygroundPersonaSchema,
  PlaygroundSimulateResponseSchema,
  SkillCatalogEntrySchema,
  SkillPopFrontmatterSchema,
  SkillVersionRecordSchema,
  formatarModeloDeConexao,
  type EffectiveAgent,
  type StudioModelosResponse,
} from "@maxima/shared-types";
import { contarTelasAbertas, createApiClient, mapearErroApi, motivoSemAcesso, normalizarSimulacao } from "../lib/api";
import { FERRAMENTAS_DETERMINISTICAS, FERRAMENTA_DETERMINISTICA_IDS } from "../lib/deterministic-tools";
import {
  CENARIOS_RAPIDOS,
  aplicarCenario,
  consolidarChamadas,
  escolherPersonaParaCenario,
  formatarLatencia,
  linkPlaygroundAgente,
  linkTelaVermelha,
  montarRaioX,
  montarRequisicaoSimulacao,
} from "../lib/playground";
import * as preview from "../lib/preview-data";
import {
  FILTRO_AGENTES_PADRAO,
  avisoCrossModel,
  calcularPatchAgente,
  capacidadesExternasCanonicas,
  capacidadesForaDoCatalogo,
  camposAlterados,
  confirmacaoExclusaoValida,
  construirOrganograma,
  fewShotReducer,
  filtrarOrganograma,
  frontmatterPadraoSkill,
  guardaExclusaoAgente,
  guardaExclusaoSkill,
  listaReducer,
  montarCreateAgentRequest,
  montarSkillMarkdown,
  familiasDaPlataforma,
  novoAgenteFormPadrao,
  opcoesModeloAgente,
  parseParametrosCustomizados,
  proximaVersaoSemantica,
  rascunhoDoAgente,
  rascunhoSujo,
  rotuloModelo,
  rotuloModeloDoAgente,
  sugerirSlug,
  validarNovoAgente,
  validarSkillMarkdownBruto,
  validarTreinamento,
} from "../lib/studio";
import type { FetchLike } from "../lib/types";

const BASE = "http://mastra.local:4111";
const ORG = preview.PREVIEW_ORG_MAXIMA_ID;
const ORG_PATH = `${BASE}/api/admin/organizacoes/${ORG}`;
const AGORA = new Date("2026-12-17T14:00:00.000Z");

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
}

function cliente(handler: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  const mock = vi.fn(async (url: string, init?: RequestInit) => handler(url, init));
  return { mock, client: createApiClient({ baseUrl: BASE, fetchImpl: mock as unknown as FetchLike, now: () => AGORA }) };
}

function offline() {
  return cliente(() => {
    throw new Error("ECONNREFUSED");
  });
}

function chamada(mock: ReturnType<typeof cliente>["mock"], indice = 0) {
  const [url, init] = mock.mock.calls[indice] ?? [];
  const headers = (init?.headers ?? {}) as Record<string, string>;
  return {
    url: url as string,
    method: init?.method ?? "GET",
    body: init?.body ? (JSON.parse(String(init.body)) as unknown) : undefined,
    headers,
  };
}

const agentesMaxima = preview.getPreviewAgentesEfetivos(ORG);
const agentePorId = (id: string) => agentesMaxima.find((agente) => agente.id === id) as EffectiveAgent;

// ---------------------------------------------------------------------------
// Preview data do Studio
// ---------------------------------------------------------------------------

describe("preview-data — Máxima Agent Studio", () => {
  it("gera agentes efetivos válidos (canônicos + override + customizado) com Nível 0 protegido", () => {
    expect(agentesMaxima.length).toBe(60); // 59 canônicos + 1 customizado
    for (const agente of agentesMaxima) {
      expect(EffectiveAgentSchema.safeParse(agente).success, agente.id).toBe(true);
    }
    const estruturais = agentesMaxima.filter((agente) => agente.isStructural);
    expect(estruturais.map((agente) => agente.id).sort()).toEqual(
      ["arquiteto-agentes", "auditor-cross-model", "orquestrador"].sort(),
    );
    expect(estruturais.every((agente) => !agente.deletable)).toBe(true);
    expect(agentePorId(CANONICAL_AGENT_IDS.MAX_PROPOSTA_MARGEM).source).toBe("canonical_override");
    expect(agentePorId("max-renovacao-contratos").source).toBe("custom");
    expect(agentePorId(CANONICAL_AGENT_IDS.DIR_CONSULTORIA).subordinateIds).toContain("max-renovacao-contratos");
    expect(agentePorId(CANONICAL_AGENT_IDS.FAZENDA_CONFINAMENTO).trainingConfig.fewShotExamples.length).toBeGreaterThan(0);
  });

  it("valida POPs, versões e personas com os schemas compartilhados", () => {
    const skills = preview.getPreviewSkills(ORG);
    for (const skill of skills) expect(SkillCatalogEntrySchema.safeParse(skill).success, skill.name).toBe(true);
    const override = skills.find((skill) => skill.source === "organization_override");
    expect(override?.hasOverride).toBe(true);
    expect(skills.some((skill) => skill.source === "custom")).toBe(true);
    const versoes = preview.getPreviewSkillVersoes(ORG, override?.name ?? "");
    expect(versoes.map((versao) => versao.versao)).toEqual([2, 1]);
    for (const versao of versoes) expect(SkillVersionRecordSchema.safeParse(versao).success).toBe(true);
    expect(preview.PREVIEW_PERSONAS.length).toBeGreaterThanOrEqual(4);
    for (const persona of preview.PREVIEW_PERSONAS) {
      expect(PlaygroundPersonaSchema.safeParse(persona).success, persona.nome).toBe(true);
    }
    expect(preview.getPreviewPersonas(preview.PREVIEW_ORG_SANTA_CLARA_ID).every((p) => p.grupos.length > 0)).toBe(true);
  });

  it("mantém as 11 Ferramentas Determinísticas espelhadas", () => {
    expect(FERRAMENTAS_DETERMINISTICAS).toHaveLength(11);
    expect(new Set(FERRAMENTA_DETERMINISTICA_IDS).size).toBe(11);
    expect(FERRAMENTA_DETERMINISTICA_IDS).toContain("calcularGMD");
    expect(FERRAMENTA_DETERMINISTICA_IDS).toContain("simularCenarioPecuario");
  });
});

// ---------------------------------------------------------------------------
// API client — Agentes
// ---------------------------------------------------------------------------

describe("api client — Studio: agentes", () => {
  it("GET /agentes em modo live com Bearer e lista de ocultos", async () => {
    const { client, mock } = cliente(() =>
      json({ total: 2, agentes: agentesMaxima.slice(0, 2), ocultos: ["max-sdr-expansao"] }),
    );
    const resposta = await client.listAgentes(ORG);
    expect(resposta.source).toBe("live");
    expect(resposta.data.agentes).toHaveLength(2);
    expect(resposta.data.ocultos).toEqual(["max-sdr-expansao"]);
    const req = chamada(mock);
    expect(req.url).toBe(`${ORG_PATH}/agentes`);
    expect(req.method).toBe("GET");
    expect(req.headers.Authorization).toMatch(/^Bearer .+/);
  });

  it("normaliza agente efetivo parcial do servidor com defaults tolerantes", async () => {
    const { client } = cliente(() =>
      json({
        agentes: [
          {
            id: "orquestrador",
            nome: "Orquestrador",
            tier: 0,
            front: "estrutural",
            parentDirectorId: null,
            descricao: "Ponto Único de Contato.",
            defaultModel: "google/gemini-2.5-flash",
            status: "ativo",
            source: "canonical",
          },
        ],
      }),
    );
    const resposta = await client.listAgentes(ORG);
    const agente = resposta.data.agentes[0];
    expect(agente?.isStructural).toBe(true);
    expect(agente?.deletable).toBe(false);
    expect(agente?.trainingConfig.fewShotExamples).toEqual([]);
  });

  it("cai para preview offline e marca a fonte", async () => {
    const { client } = offline();
    const resposta = await client.listAgentes(ORG);
    expect(resposta.source).toBe("preview");
    expect(resposta.fallbackReason).toContain("ECONNREFUSED");
    expect(resposta.data.agentes.length).toBe(agentesMaxima.length);
  });

  it("GET /agentes/:id devolve null live em 404 NAO_ENCONTRADO", async () => {
    const { client, mock } = cliente(() => json({ error: "NAO_ENCONTRADO", mensagem: "Agente oculto." }, 404));
    const resposta = await client.getAgente(ORG, "max-sdr-expansao");
    expect(resposta.source).toBe("live");
    expect(resposta.data).toBeNull();
    expect(resposta.fallbackReason).toBe("Agente oculto.");
    expect(chamada(mock).url).toBe(`${ORG_PATH}/agentes/max-sdr-expansao`);
  });

  it("POST /agentes envia CreateAgentRequest e devolve o agente criado", async () => {
    const corpo = montarCreateAgentRequest({
      ...novoAgenteFormPadrao(),
      id: "fazenda-sanidade-lote",
      nome: "Sanidade por Lote",
      descricao: "Registra ocorrências sanitárias por lote.",
      tier: 2,
      parentDirectorId: CANONICAL_AGENT_IDS.DIR_NEGOCIOS_PECUARIA,
      front: "cliente",
      deterministicToolIds: ["calcularGMD"],
      requiredExternalCapabilities: [" registro_sanitario_lote ", ""],
    });
    const criado = { ...agentePorId("max-renovacao-contratos"), id: corpo.id, nome: corpo.nome };
    const { client, mock } = cliente(() => json(criado, 201));
    const resultado = await client.criarAgente(ORG, corpo);
    expect(resultado.ok).toBe(true);
    if (resultado.ok) expect(resultado.data.id).toBe("fazenda-sanidade-lote");
    const req = chamada(mock);
    expect(req.method).toBe("POST");
    expect(req.url).toBe(`${ORG_PATH}/agentes`);
    expect(req.body).toEqual({
      id: "fazenda-sanidade-lote",
      nome: "Sanidade por Lote",
      descricao: "Registra ocorrências sanitárias por lote.",
      tier: 2,
      front: "cliente",
      parentDirectorId: CANONICAL_AGENT_IDS.DIR_NEGOCIOS_PECUARIA,
      minNivelPermissao: 1,
      defaultModel: "anthropic/claude-sonnet-5-5",
      deterministicToolIds: ["calcularGMD"],
      requiredExternalCapabilities: ["registro_sanitario_lote"],
      requiresCrossModelAudit: false,
      hasIrreversibleActions: false,
      status: "sandbox",
    });
  });

  it("PUT /agentes/:id envia só o patch e expõe 422 INDEPENDENCIA_CROSS_MODEL", async () => {
    const { client, mock } = cliente(() =>
      json(
        {
          error: "INDEPENDENCIA_CROSS_MODEL",
          mensagem: "max-proposta-margem e auditor-cross-model compartilham a família google.",
        },
        422,
      ),
    );
    const resultado = await client.atualizarAgente(ORG, CANONICAL_AGENT_IDS.MAX_PROPOSTA_MARGEM, {
      defaultModel: "google/gemini-3.1-pro-preview",
    });
    expect(resultado.ok).toBe(false);
    if (!resultado.ok) {
      expect(resultado.error.status).toBe(422);
      expect(resultado.error.code).toBe("INDEPENDENCIA_CROSS_MODEL");
      expect(resultado.error.mensagem).toContain("compartilham a família");
      expect(resultado.error.offline).toBe(false);
    }
    const req = chamada(mock);
    expect(req.method).toBe("PUT");
    expect(req.url).toBe(`${ORG_PATH}/agentes/max-proposta-margem`);
    expect(req.body).toEqual({ defaultModel: "google/gemini-3.1-pro-preview" });
  });

  it("DELETE estrutural expõe 422 AGENTE_ESTRUTURAL_PROTEGIDO e DELETE canônico retorna tombstone", async () => {
    const protegido = cliente(() =>
      json({ error: "AGENTE_ESTRUTURAL_PROTEGIDO", mensagem: "O orquestrador é estrutural (Nível 0)." }, 422),
    );
    const erro = await protegido.client.apagarAgente(ORG, "orquestrador");
    expect(erro.ok).toBe(false);
    if (!erro.ok) {
      expect(erro.error.code).toBe("AGENTE_ESTRUTURAL_PROTEGIDO");
      expect(erro.error.mensagem).toBe("O orquestrador é estrutural (Nível 0).");
    }
    expect(chamada(protegido.mock).method).toBe("DELETE");

    const ok = cliente(() => json({ agentId: "max-sdr-expansao", modo: "tombstone" }));
    const resultado = await ok.client.apagarAgente(ORG, "max-sdr-expansao");
    expect(resultado).toEqual({ ok: true, source: "live", data: { agentId: "max-sdr-expansao", modo: "tombstone" } });
  });

  it("POST /clonar usa CloneAgentRequest", async () => {
    const clone = { ...agentePorId(CANONICAL_AGENT_IDS.FAZENDA_CONFINAMENTO), id: "confinamento-v2", source: "custom" };
    const { client, mock } = cliente(() => json(clone, 201));
    const resultado = await client.clonarAgente(ORG, CANONICAL_AGENT_IDS.FAZENDA_CONFINAMENTO, {
      novoAgentId: "confinamento-v2",
      novoNome: "Confinamento v2",
      status: "sandbox",
    });
    expect(resultado.ok && resultado.data.id).toBe("confinamento-v2");
    expect(chamada(mock).url).toBe(`${ORG_PATH}/agentes/fazenda-confinamento/clonar`);
    expect(chamada(mock).body).toEqual({ novoAgentId: "confinamento-v2", novoNome: "Confinamento v2", status: "sandbox" });
  });

  it("escritas offline retornam erro claro de Modo Preview Local", async () => {
    const { client } = offline();
    const resultado = await client.atualizarAgente(ORG, "orquestrador", { status: "inativo" });
    expect(resultado.ok).toBe(false);
    if (!resultado.ok) {
      expect(resultado.error.offline).toBe(true);
      expect(resultado.error.code).toBe("OFFLINE");
      expect(resultado.error.status).toBeNull();
      expect(resultado.error.mensagem).toContain("Modo Preview Local");
    }
  });

  it("mapeia ENTRADA_INVALIDA com issues e erros sem envelope", () => {
    const comIssues = mapearErroApi({
      reason: "HTTP 400",
      status: 400,
      body: { error: "ENTRADA_INVALIDA", issues: [{ path: ["id"], message: "Use apenas letras minúsculas" }] },
    });
    expect(comIssues.mensagem).toBe("Entrada inválida: id: Use apenas letras minúsculas");
    expect(comIssues.issues).toEqual([{ path: "id", message: "Use apenas letras minúsculas" }]);
    const pop = mapearErroApi({
      reason: "HTTP 400",
      status: 400,
      body: {
        error: "ENTRADA_INVALIDA",
        mensagem: "POP inválido.",
        issues: [{ code: "FRONTMATTER_INVALIDO", field: "description", message: "Descrição curta" }],
        warnings: [],
      },
    });
    expect(pop.mensagem).toBe("POP inválido.");
    expect(pop.issues).toEqual([{ path: "description", message: "Descrição curta" }]);
    const semCorpo = mapearErroApi({ reason: "HTTP 403", status: 403, body: { error: "NIVEL_INSUFICIENTE" } });
    expect(semCorpo.mensagem).toContain("Nível de Permissão 4");
    const texto = mapearErroApi({ reason: "HTTP 500", status: 500, body: "falha interna" });
    expect(texto.code).toBe("HTTP_500");
    expect(texto.mensagem).toBe("falha interna");
  });
});

// ---------------------------------------------------------------------------
// API client — POPs, personas, simulação e Telas Vermelhas
// ---------------------------------------------------------------------------

describe("api client — Studio: POPs, personas, Playground e Telas Vermelhas", () => {
  it("chama as rotas de POPs com método, URL e corpo corretos", async () => {
    const skills = preview.getPreviewSkills(ORG);
    const versao = preview.getPreviewSkillVersoes(ORG, "pop-max-renovacao-contratos")[0];
    const { client, mock } = cliente((url, init) => {
      if (url.endsWith("/versoes")) return json({ skillName: "pop-max-renovacao-contratos", versoes: [versao] });
      if (init?.method === "DELETE") return json({ skillName: "pop-max-renovacao-contratos", versoesAfetadas: 1 });
      if (init?.method === "POST" || init?.method === "PUT") return json(versao, init.method === "POST" ? 201 : 200);
      return json({ total: skills.length, skills });
    });
    const lista = await client.listSkills(ORG);
    expect(lista.source).toBe("live");
    expect(lista.data).toHaveLength(skills.length);
    const versoes = await client.listSkillVersoes(ORG, "pop-max-renovacao-contratos");
    expect(versoes.data[0]?.versao).toBe(1);
    const criado = await client.criarSkill(ORG, {
      skillMarkdown: "---\nname: x\n---\nConteúdo suficiente para o POP.",
      status: "sandbox",
    });
    expect(criado.ok).toBe(true);
    const atualizado = await client.atualizarSkill(ORG, "pop-max-renovacao-contratos", {
      instructions: "Instruções revisadas com mais de vinte caracteres.",
      notaVersao: "Ajuste de prazo",
    });
    expect(atualizado.ok).toBe(true);
    const apagado = await client.apagarSkill(ORG, "pop-max-renovacao-contratos");
    expect(apagado.ok && apagado.data.versoesAfetadas).toBe(1);

    const chamadas = mock.mock.calls.map((_, indice) => chamada(mock, indice));
    expect(chamadas.map((item) => `${item.method} ${item.url.replace(ORG_PATH, "")}`)).toEqual([
      "GET /skills",
      "GET /skills/pop-max-renovacao-contratos/versoes",
      "POST /skills",
      "PUT /skills/pop-max-renovacao-contratos",
      "DELETE /skills/pop-max-renovacao-contratos",
    ]);
    expect(chamadas[3]?.body).toEqual({
      instructions: "Instruções revisadas com mais de vinte caracteres.",
      notaVersao: "Ajuste de prazo",
    });
  });

  it("expõe 409 CONFLITO ao apagar POP canônico", async () => {
    const { client } = cliente(() =>
      json({ error: "CONFLITO", mensagem: "POP canônico do Git não pode ser apagado." }, 409),
    );
    const resultado = await client.apagarSkill(ORG, "pop-fazenda-confinamento");
    expect(resultado.ok).toBe(false);
    if (!resultado.ok) expect(resultado.error.mensagem).toContain("POP canônico");
  });

  it("lista personas (live e preview) e POST /api/chat/simulate", async () => {
    const persona = preview.PREVIEW_PERSONAS[0];
    const requisicao = { senderPhone: "5565999220001", text: "Calcula o GMD do lote 12", channel: "whatsapp_dm" as const };
    const respostaSimulada = preview.simularChatPreview(requisicao);
    const { client, mock } = cliente((url) =>
      url.endsWith("/personas") ? json({ personas: [persona] }) : json(respostaSimulada),
    );
    const personas = await client.listPersonas(ORG);
    expect(personas.source).toBe("live");
    expect(personas.data[0]?.nome).toBe(persona?.nome);
    const resultado = await client.simularChat(requisicao);
    expect(resultado.ok && resultado.source).toBe("live");
    expect(chamada(mock, 1).url).toBe(`${BASE}/api/chat/simulate`);
    expect(chamada(mock, 1).method).toBe("POST");
    expect(chamada(mock, 1).body).toEqual(requisicao);
    expect(chamada(mock, 1).headers.Authorization).toMatch(/^Bearer /);

    const sem = offline();
    const fallbackPersonas = await sem.client.listPersonas(preview.PREVIEW_ORG_SANTA_CLARA_ID);
    expect(fallbackPersonas.source).toBe("preview");
    expect(fallbackPersonas.data.length).toBe(2);
    const fallback = await sem.client.simularChat(requisicao);
    expect(fallback.ok).toBe(false);
    if (!fallback.ok) {
      expect(fallback.error.offline).toBe(true);
      expect(fallback.error.code).toBe("OFFLINE");
    }
  });

  it("403 em personas e Telas Vermelhas: lista vazia com o motivo do servidor, nunca demonstração", async () => {
    const mensagem = "Listar personas exige Nível de Permissão 2 (o operador tem Nível 0).";
    const { client } = cliente(() => json({ error: "NIVEL_INSUFICIENTE", mensagem }, 403));
    const esperado = { data: [], source: "live", fallbackReason: mensagem };
    expect(await client.listPersonas(ORG)).toEqual(esperado);
    expect(await client.listTelasVermelhas(ORG)).toEqual(esperado);
  });

  it("contador de Telas Vermelhas: sem acesso não vira zero", async () => {
    const mensagem = "Listar Telas Vermelhas exige Nível de Permissão 2 (o operador tem Nível 1).";
    const negado = await cliente(() => json({ error: "NIVEL_INSUFICIENTE", mensagem }, 403)).client.listTelasVermelhas(ORG);
    expect(contarTelasAbertas(negado)).toBeNull();
    expect(motivoSemAcesso(negado)).toBe(mensagem);
    const vazio = await cliente(() => json({ telas: [] })).client.listTelasVermelhas(ORG);
    expect(contarTelasAbertas(vazio)).toBe(0);
    expect(motivoSemAcesso(vazio)).toBeNull();
  });

  it("POST /decidir envia o corpo simplificado e expõe NIVEL_INSUFICIENTE", async () => {
    const tela = preview.getPreviewTelasVermelhas(ORG).find((item) => item.status === "aberta");
    expect(tela).toBeDefined();
    if (!tela) return;
    const ok = cliente(() => json({ tela: { ...tela, status: "aprovada" } }));
    const resultado = await ok.client.decidirTela(ORG, tela.id, { decisao: "aprovada", justificativa: "  Conferido.  " });
    expect(resultado.ok && resultado.data.status).toBe("aprovada");
    expect(chamada(ok.mock).url).toBe(`${ORG_PATH}/telas-vermelhas/${tela.id}/decidir`);
    expect(chamada(ok.mock).body).toEqual({ decisao: "aprovada", justificativa: "Conferido." });

    const semJustificativa = cliente(() => json({ status: "aprovada" }));
    await semJustificativa.client.decidirTela(ORG, tela.id, { decisao: "aprovada" });
    expect(chamada(semJustificativa.mock).body).toEqual({ decisao: "aprovada" });

    const negado = cliente(() => json({ error: "NIVEL_INSUFICIENTE", mensagem: "Nenhum usuário Nível 4." }, 403));
    const erro = await negado.client.decidirTela(ORG, tela.id, { decisao: "rejeitada", justificativa: "Valor divergente" });
    expect(erro.ok).toBe(false);
    if (!erro.ok) expect(erro.error.mensagem).toBe("Nenhum usuário Nível 4.");

    const sem = offline();
    const simulado = await sem.client.decidirTela(ORG, tela.id, { decisao: "rejeitada", justificativa: "x" });
    expect(simulado.ok).toBe(false);
    if (!simulado.ok) expect(simulado.error.offline).toBe(true);
  });

  it("normaliza Raio-X parcial do servidor", () => {
    const normalizada = normalizarSimulacao(
      {
        status: "respondido",
        resposta: "Ok",
        trail: ["orquestrador"],
        toolCalls: [{ toolId: "calcularGMD", agentId: "a", input: { x: 1 }, kind: "deterministica" }],
      },
      { senderPhone: "5565999110001", text: "oi", targetAgentId: "fazenda-confinamento" },
    );
    expect(normalizada?.mode).toBe("direto");
    expect(normalizada?.toolCalls).toHaveLength(1);
    expect(normalizada?.loadedSkills).toEqual([]);
    expect(PlaygroundSimulateResponseSchema.safeParse(normalizada).success).toBe(true);
    expect(normalizarSimulacao("lixo", { senderPhone: "5565999110001", text: "oi" })).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Helpers puros — organograma, diff, editores, guardas
// ---------------------------------------------------------------------------

describe("studio — organograma, filtros e diff", () => {
  it("constrói o organograma em 3 níveis a partir de parentDirectorId", () => {
    const organograma = construirOrganograma(agentesMaxima);
    expect(organograma.estruturais).toHaveLength(3);
    expect(organograma.diretores).toHaveLength(12);
    const consultoria = organograma.diretores.find((ramo) => ramo.diretor.id === CANONICAL_AGENT_IDS.DIR_CONSULTORIA);
    expect(consultoria?.subordinados.map((agente) => agente.id)).toContain("max-renovacao-contratos");
    expect(organograma.orfaos).toEqual([]);

    const semDiretor = agentesMaxima.filter((agente) => agente.id !== CANONICAL_AGENT_IDS.DIR_PONTE_COMERCIAL);
    const comOrfaos = construirOrganograma(semDiretor);
    expect(comOrfaos.orfaos.map((agente) => agente.id).sort()).toEqual(["ponte-rastreio-nf", "ponte-reposicao-pedido"]);
  });

  it("filtra mantendo o contexto do Diretor", () => {
    const organograma = construirOrganograma(agentesMaxima);
    const porBusca = filtrarOrganograma(organograma, { ...FILTRO_AGENTES_PADRAO, busca: "renovação" });
    expect(porBusca.estruturais).toHaveLength(0);
    expect(porBusca.diretores).toHaveLength(1);
    expect(porBusca.diretores[0]?.subordinados.map((agente) => agente.id)).toEqual(["max-renovacao-contratos"]);
    const sandbox = filtrarOrganograma(organograma, { ...FILTRO_AGENTES_PADRAO, status: "sandbox" });
    expect(sandbox.total).toBe(2);
    const inativos = filtrarOrganograma(organograma, { ...FILTRO_AGENTES_PADRAO, status: "inativo" });
    expect(inativos.diretores[0]?.subordinados[0]?.id).toBe(CANONICAL_AGENT_IDS.MAX_MARKETING_CONTEUDO);
    expect(filtrarOrganograma(organograma, FILTRO_AGENTES_PADRAO)).toBe(organograma);
  });

  it("calcula o patch apenas com campos alterados (dirty state)", () => {
    const original = agentePorId(CANONICAL_AGENT_IDS.FAZENDA_CONFINAMENTO);
    const rascunho = rascunhoDoAgente(original);
    expect(rascunhoSujo(original, rascunho)).toBe(false);
    expect(calcularPatchAgente(original, rascunho)).toEqual({});

    rascunho.nome = `${original.nome} `;
    expect(rascunhoSujo(original, rascunho)).toBe(false);
    rascunho.status = "inativo";
    rascunho.deterministicToolIds = [...original.deterministicToolIds].reverse();
    expect(calcularPatchAgente(original, rascunho)).toEqual({ status: "inativo" });

    rascunho.trainingConfig.toneRules = [...rascunho.trainingConfig.toneRules, "  Nova regra  ", ""];
    const patch = calcularPatchAgente(original, rascunho);
    expect(camposAlterados(patch).sort()).toEqual(["status", "trainingConfig"]);
    expect(patch.trainingConfig?.toneRules?.at(-1)).toBe("Nova regra");
    expect(original.trainingConfig.toneRules).not.toContain("  Nova regra  ");
  });

  it("aplica reducers de listas e Few-Shot", () => {
    expect(listaReducer(["a", "b"], { tipo: "adicionar" })).toEqual(["a", "b", ""]);
    expect(listaReducer(["a", "b"], { tipo: "editar", indice: 1, valor: "c" })).toEqual(["a", "c"]);
    expect(listaReducer(["a", "b"], { tipo: "remover", indice: 0 })).toEqual(["b"]);
    expect(listaReducer(["a", "b", "c"], { tipo: "mover", indice: 2, direcao: -1 })).toEqual(["a", "c", "b"]);
    expect(listaReducer(["a"], { tipo: "mover", indice: 0, direcao: -1 })).toEqual(["a"]);

    let exemplos = fewShotReducer([], { tipo: "adicionar" });
    expect(exemplos).toEqual([{ userMessage: "", expectedBehavior: "", idealResponse: "" }]);
    exemplos = fewShotReducer(exemplos, { tipo: "editar", indice: 0, campo: "userMessage", valor: "Qual o GMD?" });
    exemplos = fewShotReducer(exemplos, {
      tipo: "adicionar",
      exemplo: { userMessage: "b", expectedBehavior: "b", idealResponse: "b" },
    });
    exemplos = fewShotReducer(exemplos, { tipo: "mover", indice: 1, direcao: -1 });
    expect(exemplos[0]?.userMessage).toBe("b");
    const treino = agentePorId(CANONICAL_AGENT_IDS.ORQUESTRADOR).trainingConfig;
    expect(validarTreinamento({ ...treino, fewShotExamples: exemplos })).toEqual([
      expect.objectContaining({ campo: "fewShotExamples.1" }),
    ]);
    expect(fewShotReducer(exemplos, { tipo: "remover", indice: 1 })).toHaveLength(1);
  });

  it("valida o editor JSON de parâmetros customizados", () => {
    expect(parseParametrosCustomizados("")).toEqual({ ok: true, valor: {} });
    expect(parseParametrosCustomizados('{"metaGmdKg": 1.1}')).toEqual({ ok: true, valor: { metaGmdKg: 1.1 } });
    const invalido = parseParametrosCustomizados("{metaGmdKg: 1}");
    expect(invalido.ok).toBe(false);
    if (!invalido.ok) expect(invalido.erro).toContain("JSON inválido");
    expect(parseParametrosCustomizados("[1,2]").ok).toBe(false);
  });

  it("avisa violação de independência cross-model", () => {
    const base = { agentId: "x", agentes: agentesMaxima };
    expect(
      avisoCrossModel({
        ...base,
        defaultModel: "google/gemini-3.1-pro-preview",
        auditorModel: "google/gemini-2.5-pro",
        requiresCrossModelAudit: true,
      }),
    ).toContain("mesma família");
    expect(
      avisoCrossModel({ ...base, defaultModel: "anthropic/claude-sonnet-5-5", auditorModel: "", requiresCrossModelAudit: true }),
    ).toBeNull();
    expect(
      avisoCrossModel({ ...base, defaultModel: "google/gemini-3.1-pro-preview", auditorModel: "", requiresCrossModelAudit: false }),
    ).toBeNull();
    expect(
      avisoCrossModel({
        agentId: CANONICAL_AGENT_IDS.AUDITOR_CROSS_MODEL,
        defaultModel: "anthropic/claude-opus-5-5",
        requiresCrossModelAudit: false,
        agentes: agentesMaxima,
      }),
    ).toContain("INDEPENDENCIA_CROSS_MODEL");
  });

  it("seletor de modelo: Padrão da plataforma + modelos das conexões ativas (Central de IA)", () => {
    const groq = "00000000-0000-4000-8000-0000000000a1";
    const llama = formatarModeloDeConexao({ conexaoId: groq, modelo: "llama-3.3-70b-versatile" });
    const modelos: StudioModelosResponse = {
      padrao: {
        roteador: { rotulo: "anthropic/claude-haiku-5-5 · variável do servidor", familia: "anthropic" },
        executor: { rotulo: "gemini-3-pro · Google", familia: "google" },
        auditor: { rotulo: "llama-3.3-70b-versatile · Groq", familia: "meta" },
      },
      padraoAgenteNovo: "anthropic/claude-sonnet-5-5",
      opcoes: [
        { valor: llama, modelo: "llama-3.3-70b-versatile", conexaoId: groq, conexaoNome: "Groq", provider: "groq", familia: "meta" },
      ],
    };
    const padrao = { valor: "anthropic/claude-sonnet-5-5", funcao: "executor" as const };
    expect(opcoesModeloAgente({ valor: padrao.valor, modelos, padrao })).toEqual({
      padrao: { valor: padrao.valor, rotulo: "Padrão da plataforma (gemini-3-pro · Google)" },
      grupos: [{ rotulo: "Groq", opcoes: [{ valor: llama, rotulo: "llama-3.3-70b-versatile" }] }],
      atual: null,
      semConexoes: false,
    });
    // Modelo antigo do catálogo fixo continua visível como "atual".
    expect(opcoesModeloAgente({ valor: "anthropic/claude-opus-5-5", modelos, padrao }).atual).toEqual({
      valor: "anthropic/claude-opus-5-5",
      rotulo: "Claude Opus 5.5 (atual)",
    });
    // Sem a Central (servidor antigo/offline): catálogo fixo, sem repetir o valor do padrão.
    const offline = opcoesModeloAgente({ valor: padrao.valor, modelos: null, padrao });
    expect(offline.padrao?.rotulo).toBe("Padrão da plataforma");
    expect(offline.grupos.flatMap((g) => g.opcoes.map((o) => o.valor))).not.toContain(padrao.valor);
    expect(opcoesModeloAgente({ valor: padrao.valor, modelos: { ...modelos, opcoes: [] }, padrao }).semConexoes).toBe(true);

    expect(rotuloModelo(llama, modelos)).toBe("llama-3.3-70b-versatile · Groq");
    expect(rotuloModelo(llama)).toBe("llama-3.3-70b-versatile");
    expect(rotuloModeloDoAgente({ defaultModel: padrao.valor, modeloPadrao: padrao.valor })).toBe("Padrão");
    expect(rotuloModeloDoAgente({ defaultModel: llama, modeloPadrao: padrao.valor }, modelos)).toBe("llama-3.3-70b-versatile · Groq");

    // Cross-Model na tela usa a família que a função usa agora (Executor no Gemini → google).
    const plataforma = familiasDaPlataforma(modelos);
    const gemini = formatarModeloDeConexao({ conexaoId: groq, modelo: "gemini-3-flash" });
    const agentes = agentesMaxima.map((agente) =>
      agente.id === CANONICAL_AGENT_IDS.AUDITOR_CROSS_MODEL
        ? { ...agente, defaultModel: "google/gemini-3.1-pro-preview", modeloPadrao: "google/gemini-3.1-pro-preview" }
        : agente,
    );
    const base = { agentId: "x", agentes, requiresCrossModelAudit: true, auditorModel: "", plataforma };
    // Agente no padrão (Gemini) com Auditor da plataforma no Llama: independente.
    expect(avisoCrossModel({ ...base, defaultModel: padrao.valor, modeloPadrao: padrao.valor })).toBeNull();
    // Agente escolhe Llama: mesma família do Auditor da plataforma.
    expect(avisoCrossModel({ ...base, defaultModel: llama, modeloPadrao: padrao.valor })).toContain('família "meta"');
    // Gemini explícito com Auditor da plataforma no Llama: sem falso alarme.
    expect(avisoCrossModel({ ...base, defaultModel: gemini, modeloPadrao: padrao.valor })).toBeNull();
  });

  it("protege agentes estruturais e explica tombstone vs exclusão definitiva", () => {
    for (const id of ["orquestrador", "auditor-cross-model", "arquiteto-agentes"]) {
      const guarda = guardaExclusaoAgente(agentePorId(id));
      expect(guarda.permitido, id).toBe(false);
      expect(guarda.motivo).toContain("Nível 0");
    }
    expect(guardaExclusaoAgente(agentePorId(CANONICAL_AGENT_IDS.MAX_SDR_EXPANSAO))).toMatchObject({
      permitido: true,
      modo: "tombstone",
    });
    expect(guardaExclusaoAgente(agentePorId("max-renovacao-contratos"))).toMatchObject({
      permitido: true,
      modo: "hard_delete",
    });
    expect(guardaExclusaoAgente(agentePorId(CANONICAL_AGENT_IDS.DIR_CONSULTORIA), 4).permitido).toBe(false);
    const diretorServidor = { ...agentePorId(CANONICAL_AGENT_IDS.DIR_CONSULTORIA), deletable: false };
    expect(guardaExclusaoAgente(diretorServidor).motivo).toContain("Subagentes vigentes");
    expect(confirmacaoExclusaoValida(" max-sdr-expansao ", "max-sdr-expansao")).toBe(true);
    expect(confirmacaoExclusaoValida("max-sdr", "max-sdr-expansao")).toBe(false);
  });

  it("valida criação manual (slug, Diretor Pai obrigatório no Nível 2, cross-model)", () => {
    const base = { ...novoAgenteFormPadrao(), nome: "Sanidade por Lote", descricao: "Registra ocorrências sanitárias." };
    expect(sugerirSlug("Sanidade por Lote — Confinamento")).toBe("sanidade-por-lote-confinamento");
    const erros = validarNovoAgente({ ...base, id: "Sanidade Lote" }, agentesMaxima);
    expect(Object.keys(erros).sort()).toEqual(["id", "parentDirectorId"]);
    expect(validarNovoAgente({ ...base, id: "orquestrador", tier: 1 }, agentesMaxima).id).toContain("Já existe");
    expect(
      validarNovoAgente({ ...base, id: "sanidade-lote", parentDirectorId: CANONICAL_AGENT_IDS.MAX_SDR_EXPANSAO }, agentesMaxima)
        .parentDirectorId,
    ).toContain("Diretor de Nível 1");
    const crossModel = validarNovoAgente(
      {
        ...base,
        id: "sanidade-lote",
        parentDirectorId: CANONICAL_AGENT_IDS.DIR_NEGOCIOS_PECUARIA,
        requiresCrossModelAudit: true,
        auditorModel: "anthropic/claude-haiku-5-5",
      },
      agentesMaxima,
    );
    expect(Object.keys(crossModel)).toEqual(["auditorModel"]);
    const diretor = montarCreateAgentRequest({ ...base, id: "dir-sanidade", tier: 1, parentDirectorId: "x" });
    expect(diretor.parentDirectorId).toBeNull();
    expect(diretor.trainingConfig).toBeUndefined();
  });

  it("compõe e valida SKILL.md e protege POP canônico", () => {
    const frontmatter = {
      ...frontmatterPadraoSkill(agentePorId(CANONICAL_AGENT_IDS.FAZENDA_CONFINAMENTO)),
      description: "POP de teste com descrição longa.",
    };
    expect(frontmatter.directorId).toBe(CANONICAL_AGENT_IDS.DIR_NEGOCIOS_PECUARIA);
    const markdown = montarSkillMarkdown(frontmatter, "# Corpo\n\nPasso a passo do POP.");
    expect(markdown.startsWith("---\nname: pop-fazenda-confinamento-novo\n")).toBe(true);
    expect(markdown).toContain('requiredDeterministicTools: ["avaliarCurvaConsumo"');
    expect(markdown).toContain("irreversibleAction: null");
    expect(validarSkillMarkdownBruto(markdown)).toBeNull();
    expect(validarSkillMarkdownBruto("# sem frontmatter nenhum aqui")).toContain("frontmatter");
    expect(proximaVersaoSemantica("1.0.9")).toBe("1.0.10");

    const skills = preview.getPreviewSkills(ORG);
    const canonico = skills.find((skill) => skill.source === "canonical_git");
    const override = skills.find((skill) => skill.source === "organization_override");
    const custom = skills.find((skill) => skill.source === "custom");
    expect(canonico && guardaExclusaoSkill(canonico).permitido).toBe(false);
    expect(canonico && guardaExclusaoSkill(canonico).motivo).toContain("Git");
    expect(override && guardaExclusaoSkill(override)).toMatchObject({ permitido: true });
    expect(override && guardaExclusaoSkill(override).motivo).toContain("restaura");
    expect(custom && guardaExclusaoSkill(custom).permitido).toBe(true);
  });

  it("nunca gera POP com requiresHitl true e irreversibleAction null (S7)", () => {
    const base = agentePorId(CANONICAL_AGENT_IDS.FAZENDA_CONFINAMENTO);
    const semAcao = frontmatterPadraoSkill({ ...base, hasIrreversibleActions: true, irreversibleActions: [] });
    expect(semAcao).toMatchObject({ requiresHitl: false, irreversibleAction: null });
    const acaoInvalida = frontmatterPadraoSkill({
      ...base,
      hasIrreversibleActions: true,
      irreversibleActions: ["acao_que_nao_existe"],
    });
    expect(acaoInvalida).toMatchObject({ requiresHitl: false, irreversibleAction: null });
    const comAcao = frontmatterPadraoSkill({
      ...base,
      hasIrreversibleActions: true,
      irreversibleActions: ["acao_que_nao_existe", "pagamento_bancario", "emissao_boleto"],
    });
    expect(comAcao).toMatchObject({ requiresHitl: true, irreversibleAction: "pagamento_bancario" });
    for (const frontmatter of [semAcao, acaoInvalida, comAcao]) {
      expect(frontmatter.requiresHitl && frontmatter.irreversibleAction === null).toBe(false);
      expect(
        SkillPopFrontmatterSchema.safeParse({ ...frontmatter, description: "POP de teste com descrição longa." }).success,
      ).toBe(true);
    }
    const markdown = montarSkillMarkdown(
      { ...comAcao, description: "POP de teste com descrição longa." },
      "# Corpo\n\nPasso a passo do POP.",
    );
    expect(markdown).toContain("requiresHitl: true");
    expect(markdown).toContain("irreversibleAction: pagamento_bancario");
    expect(validarSkillMarkdownBruto(markdown)).toBeNull();
  });

  it("deriva sugestões canônicas de capacidades externas do catálogo efetivo carregado (S6)", () => {
    const sugestoes = capacidadesExternasCanonicas(agentesMaxima);
    expect(sugestoes.length).toBeGreaterThan(0);
    expect(sugestoes).toEqual([...new Set(sugestoes)].sort());
    const esperadas = [...new Set(agentesMaxima.flatMap((agente) => agente.requiredExternalCapabilities))].sort();
    expect(sugestoes).toEqual(esperadas);
    expect(
      capacidadesExternasCanonicas([
        { requiredExternalCapabilities: ["zeta", " alfa ", "", "alfa"] },
        { requiredExternalCapabilities: ["beta"] },
      ]),
    ).toEqual(["alfa", "beta", "zeta"]);
  });

  it("acusa capacidades externas fora do catálogo canônico para exibir aviso na tela (S6)", () => {
    expect(
      capacidadesForaDoCatalogo(["erp_ob_financeiro", "capacidade_xyz", " capacidade_xyz ", ""], ["erp_ob_financeiro"]),
    ).toEqual(["capacidade_xyz"]);
    expect(capacidadesForaDoCatalogo(["qualquer"], [])).toEqual([]);
    expect(capacidadesForaDoCatalogo(["erp_ob_financeiro"], ["erp_ob_financeiro"])).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Playground — Cenários Rápidos e Raio-X
// ---------------------------------------------------------------------------

describe("playground — Cenários Rápidos e Raio-X", () => {
  const personas = preview.PREVIEW_PERSONAS;
  const orgs = preview.PREVIEW_ORGANIZACOES;

  it("escolhe personas adequadas por cenário com fallback gracioso", () => {
    expect(CENARIOS_RAPIDOS.map((cenario) => cenario.titulo)).toEqual([
      "Calcular GMD",
      "Relatório de visita sem citar fazenda (Desambiguação)",
      "Vaqueiro tentando pagamento no grupo (Bloqueio RBAC)",
      "Proposta abaixo da margem (Tela Vermelha)",
    ]);
    expect(escolherPersonaParaCenario("calcular-gmd", personas, orgs)?.nome).toBe("Marcos Tavares");
    expect(escolherPersonaParaCenario("desambiguacao", personas, orgs)?.carteira.length).toBeGreaterThanOrEqual(2);
    expect(escolherPersonaParaCenario("bloqueio-rbac", personas, orgs)?.nome).toBe("José Aparecido");
    expect(escolherPersonaParaCenario("tela-vermelha", personas, orgs)?.organizationId).toBe(ORG);
    expect(escolherPersonaParaCenario("bloqueio-rbac", [], orgs)).toBeNull();
    const soHelena = personas.filter((persona) => persona.nome === "Helena Prado");
    expect(escolherPersonaParaCenario("bloqueio-rbac", soHelena, orgs)?.nome).toBe("Helena Prado");
  });

  it("aplica o cenário de grupo e rebaixa para 1:1 quando a persona não tem grupo", () => {
    const grupo = aplicarCenario("bloqueio-rbac", personas, orgs);
    expect(grupo.canal).toBe("whatsapp_group");
    expect(grupo.organizationId).toBe(preview.PREVIEW_ORG_SANTA_CLARA_ID);
    expect(grupo.aviso).toBeNull();
    const semGrupo = aplicarCenario("bloqueio-rbac", personas.filter((persona) => persona.grupos.length === 0), orgs);
    expect(semGrupo.canal).toBe("whatsapp_dm");
    expect(semGrupo.aviso).toContain("não participa de grupo");
    expect(aplicarCenario("calcular-gmd", [], orgs).aviso).toContain("Nenhuma persona");
  });

  it("mapeia configuração → PlaygroundSimulateRequest", () => {
    const jose = personas.find((persona) => persona.nome === "José Aparecido") ?? null;
    expect(
      montarRequisicaoSimulacao({
        persona: jose,
        canal: "whatsapp_group",
        alvo: "orquestrador",
        texto: "  @Máxima paga o boleto  ",
        sessionId: "sessao-1",
      }),
    ).toEqual({
      senderPhone: "5565999220002",
      senderName: "José Aparecido",
      text: "@Máxima paga o boleto",
      channel: "whatsapp_group",
      isGroup: true,
      targetAgentId: "orquestrador",
      deliver: false,
      chatId: "120363041234567890@g.us",
      mentionsBot: true,
      sessionId: "sessao-1",
    });
    const rafael = personas.find((persona) => persona.nome === "Rafael Menezes") ?? null;
    const direto = montarRequisicaoSimulacao({
      persona: rafael,
      canal: "whatsapp_dm",
      alvo: "max-relatorio-visita",
      texto: "Relatório",
      targetOrganizationId: preview.PREVIEW_ORG_BOA_ESPERANCA_ID,
    });
    expect(direto.isGroup).toBe(false);
    expect(direto.chatId).toBeUndefined();
    expect(direto.targetAgentId).toBe("max-relatorio-visita");
    expect(direto.targetOrganizationId).toBe(preview.PREVIEW_ORG_BOA_ESPERANCA_ID);
    expect(() => montarRequisicaoSimulacao({ persona: null, canal: "whatsapp_dm", alvo: "", texto: "oi" })).toThrow(/persona/);
    expect(() => montarRequisicaoSimulacao({ persona: rafael, canal: "whatsapp_group", alvo: "", texto: "oi" })).toThrow(/grupo/);
    expect(() => montarRequisicaoSimulacao({ persona: rafael, canal: "whatsapp_dm", alvo: "", texto: "  " })).toThrow(/mensagem/);
  });

  it("gera Raio-X de preview válido e coerente para cada Cenário Rápido", () => {
    for (const cenario of CENARIOS_RAPIDOS) {
      const aplicacao = aplicarCenario(cenario.id, personas, orgs);
      const resposta = preview.simularChatPreview(montarRequisicaoSimulacao(aplicacao));
      expect(PlaygroundSimulateResponseSchema.safeParse(resposta).success, cenario.id).toBe(true);
      expect(resposta.status, cenario.id).toBe(cenario.statusEsperado);
    }
  });

  it("formata o Raio-X: ferramentas por tipo, capacidades faltantes e Tela Vermelha", () => {
    const margem = preview.simularChatPreview({
      senderPhone: "5565999110003",
      text: "Envia a proposta com 12% de margem",
      channel: "whatsapp_dm",
    });
    const raioX = montarRaioX(margem);
    expect(raioX.statusRotulo).toBe("Aguardando Aprovação Humana");
    expect(raioX.statusTom).toBe("amber");
    expect(raioX.ferramentasDeterministicas.map((item) => item.toolId)).toEqual(["calcularMargemProposta"]);
    expect(raioX.ferramentasExternas.map((item) => item.toolId)).toEqual(["central_maxima_precos"]);
    expect(raioX.telaVermelhaId).toBeTruthy();
    expect(linkTelaVermelha(raioX.telaVermelhaId ?? "")).toMatch(/^\/telas-vermelhas\?tela=/);
    expect(raioX.trilha[0]).toBe("orquestrador");

    const gmd = preview.simularChatPreview({ senderPhone: "5565999220001", text: "GMD do lote 12", channel: "whatsapp_dm" });
    expect(montarRaioX(gmd).capacidadesFaltantes).toEqual([
      { agentId: CANONICAL_AGENT_IDS.FAZENDA_CONFINAMENTO, capacidade: "balanca_eletronica_lote" },
    ]);

    const semLog = {
      ...gmd,
      toolLog: [],
      toolCalls: [...gmd.toolCalls, { agentId: "x", toolId: "consultaErp", input: {}, kind: "externa" as const }],
      toolResults: [...gmd.toolResults].reverse(),
    };
    const consolidadas = consolidarChamadas(semLog);
    expect(consolidadas).toHaveLength(2);
    expect(consolidadas[0]?.output).toEqual(gmd.toolResults[0]?.output);
    expect(consolidadas[1]?.output).toBeUndefined();

    expect(formatarLatencia(640)).toBe("640 ms");
    expect(formatarLatencia(2140)).toBe("2,14 s");
    expect(formatarLatencia(-1)).toBe("—");
    expect(linkPlaygroundAgente("fazenda-confinamento")).toBe("/playground?agentId=fazenda-confinamento");
  });

  it("simula número desconhecido como não autorizado e teste direto de agente", () => {
    expect(preview.simularChatPreview({ senderPhone: "5500000000000", text: "oi" }).status).toBe("nao_autorizado");
    const direto = preview.simularChatPreview({
      senderPhone: "5565999110002",
      text: "Olá",
      targetAgentId: "max-relatorio-visita",
    });
    expect(direto.mode).toBe("direto");
    expect(direto.trail).toEqual(["max-relatorio-visita"]);
  });
});
