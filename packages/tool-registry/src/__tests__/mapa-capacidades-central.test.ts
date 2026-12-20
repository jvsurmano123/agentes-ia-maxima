import { describe, expect, it } from "vitest";
import {
  CAPACIDADES_CENTRAL_PDCA,
  ContratoCentralSchema,
  MAPA_CAPACIDADES_CENTRAL_MAXIMA,
  resolverCapacidadesDaCentralMaxima,
} from "../mapa-capacidades-central-maxima.js";

const TODAS = [...CAPACIDADES_CENTRAL_PDCA];

describe("SAA-43a · mapa capacidade → Central Máxima → contrato/endpoint", () => {
  it("cobre as capacidades dos POPs do piloto PDCA com fonte e contrato declarados", () => {
    for (const capacidade of ["central_maxima_planejamento", "central_maxima_visitas", "central_maxima_relatorios"]) {
      expect(MAPA_CAPACIDADES_CENTRAL_MAXIMA[capacidade]?.fonte).toBe("central_maxima");
      expect(MAPA_CAPACIDADES_CENTRAL_MAXIMA[capacidade]?.contrato.endpoint).toMatch(/^(\/rest\/v1\/|\/functions\/v1\/)/);
    }
    expect(MAPA_CAPACIDADES_CENTRAL_MAXIMA.central_maxima_indicadores?.contrato.endpoint).toBe(
      "/rest/v1/rpc/realizado_das_metas",
    );
    expect(MAPA_CAPACIDADES_CENTRAL_MAXIMA.central_maxima_planos_acao?.contrato.endpoint).toBe(
      "/rest/v1/rpc/acoes_do_campo",
    );
    for (const capacidade of TODAS) {
      expect(() => ContratoCentralSchema.parse(MAPA_CAPACIDADES_CENTRAL_MAXIMA[capacidade]!.contrato)).not.toThrow();
    }
  });

  it("contrato real: planejamento usa fazenda_id e embed documento; registrar_acao é Edge Function sem schema PostgREST", () => {
    const planejamento = MAPA_CAPACIDADES_CENTRAL_MAXIMA.central_maxima_planejamento!.contrato;
    expect(planejamento.endpoint).toBe("/rest/v1/documento_versao");
    const paramsPlanejamento = (planejamento.parametros ?? []).join(" ");
    expect(paramsPlanejamento).toContain("fazenda_id");
    expect(paramsPlanejamento).toContain("documento!inner");
    expect(paramsPlanejamento).toContain("documento.tipo=in.(metas,planejamento_alimentar,plano_tatico)");
    expect(paramsPlanejamento).not.toContain("fazendaId");
    const acao = MAPA_CAPACIDADES_CENTRAL_MAXIMA.central_maxima_registrar_acao!.contrato;
    expect(acao.endpoint).toBe("/functions/v1/registrar-acao");
    expect(acao.schema).toBeUndefined();
    expect(acao.operacao).toBe("escrita");
    const paramsAcao = (acao.parametros ?? []).join(" ");
    expect(paramsAcao).toContain("chave");
    expect(paramsAcao).toContain("id");
    expect(paramsAcao).toMatch(/comando.*tipo.*criar.*acao/);
  });

  it("não carrega credencial nem segredo hardcoded no mapa", () => {
    const bruto = JSON.stringify(MAPA_CAPACIDADES_CENTRAL_MAXIMA);
    expect(bruto).not.toMatch(/https?:\/\//);
    expect(bruto).not.toMatch(/bearer|api[-_]?key|secret|senha|token/i);
  });

  it("resolve capacidade concedida em sandbox/dry-run como leitura sem execução real", () => {
    const [resolvida] = resolverCapacidadesDaCentralMaxima({
      capacidades: ["central_maxima_planejamento"],
      concedidas: ["central_maxima_planejamento"],
    });
    expect(resolvida).toMatchObject({
      capacidade: "central_maxima_planejamento",
      disponivel: true,
      fonte: "central_maxima",
      execucao: "dry_run",
      contrato: { metodo: "GET", endpoint: "/rest/v1/documento_versao", schema: "central" },
    });
  });

  it("capacidade não concedida devolve fallback seguro e explícito (sem inventar número)", () => {
    const [resolvida] = resolverCapacidadesDaCentralMaxima({
      capacidades: ["central_maxima_planejamento"],
      concedidas: ["maxsync_indicadores_fazenda"],
    });
    expect(resolvida).toMatchObject({
      disponivel: false,
      motivo: "NAO_CONCEDIDA",
      fallback: { codigo: "FERRAMENTA_NAO_CONCEDIDA" },
    });
    if (resolvida && !resolvida.disponivel) {
      expect(resolvida.fallback.mensagemUsuario).toMatch(/não tenho acesso/i);
      expect(resolvida.fallback.mensagemUsuario).toMatch(/não invente|não estime/i);
    }
  });

  it("fonte indisponível devolve fallback seguro sem lançar erro", () => {
    const resultado = resolverCapacidadesDaCentralMaxima({
      capacidades: ["central_maxima_indicadores"],
      concedidas: TODAS,
      fonteDisponivel: false,
    });
    expect(resultado).toEqual([
      expect.objectContaining({
        capacidade: "central_maxima_indicadores",
        disponivel: false,
        motivo: "FONTE_INDISPONIVEL",
        fallback: expect.objectContaining({ codigo: "FONTE_INDISPONIVEL" }),
      }),
    ]);
  });

  it("capacidade desconhecida devolve fallback seguro", () => {
    const [resolvida] = resolverCapacidadesDaCentralMaxima({
      capacidades: ["central_maxima_inventada"],
      concedidas: ["central_maxima_inventada"],
    });
    expect(resolvida).toMatchObject({ disponivel: false, motivo: "CAPACIDADE_DESCONHECIDA" });
  });

  it("trava de sandbox/dry-run bloqueia escrita mesmo concedida", () => {
    const [bloqueada] = resolverCapacidadesDaCentralMaxima({
      capacidades: ["central_maxima_registrar_acao"],
      concedidas: ["central_maxima_registrar_acao"],
    });
    expect(bloqueada).toMatchObject({
      disponivel: false,
      motivo: "ESCRITA_BLOQUEADA_NO_SANDBOX",
      fallback: { codigo: "MODO_SANDBOX_SOMENTE_LEITURA" },
    });
  });

  it("em produção, escrita sem autorização/HITL tem bloqueio próprio (diferente do sandbox)", () => {
    const [semPermissao] = resolverCapacidadesDaCentralMaxima({
      capacidades: ["central_maxima_registrar_acao"],
      concedidas: ["central_maxima_registrar_acao"],
      modo: "producao",
    });
    expect(semPermissao).toMatchObject({
      disponivel: false,
      motivo: "ESCRITA_SEM_AUTORIZACAO",
      fallback: { codigo: "AUTORIZACAO_ESCRITA_OBRIGATORIA" },
    });
    const [comPermissao] = resolverCapacidadesDaCentralMaxima({
      capacidades: ["central_maxima_registrar_acao"],
      concedidas: ["central_maxima_registrar_acao"],
      modo: "producao",
      permitirEscrita: true,
    });
    expect(comPermissao).toMatchObject({ disponivel: true, execucao: "real", operacao: "escrita" });
  });
});
