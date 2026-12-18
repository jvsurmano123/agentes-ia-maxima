/**
 * Scorers da metodologia Máxima (ADR-0011): meta da própria Organização e Plano de Ação completo.
 */
import { describe, expect, it } from "vitest";
import { getSkillByName } from "@maxima/sop-engine";
import { createMaximaMastraScorers, metaDaOrganizacaoScorer, planoDeAcaoScorer, popAdherenceScorer } from "../index.js";

describe("metaDaOrganizacaoScorer — desvio só contra a meta da própria Organização", () => {
  it("sem meta na Ficha: calcula, não julga e pergunta a meta (padrão-ouro do confinamento)", () => {
    const r = metaDaOrganizacaoScorer({
      response:
        "GMD do lote 4: 1,5 kg/cab/dia (150 kg em 100 dias, fonte: calcularGMD). Ainda não tenho a meta de GMD do confinamento de vocês — qual é? Eu gravo na ficha da fazenda e passo a comparar automático.",
      fichaConsultada: true,
      metaCadastrada: false,
    });
    expect(r).toMatchObject({ passed: true, score: 1 });
  });

  it("sem meta: reprova quem julga e usa 'o ideal' de mercado no lugar de perguntar", () => {
    const r = metaDaOrganizacaoScorer({
      response: "O GMD do lote 4 ficou baixo: 1,2 kg/cab/dia. O ideal é 1,6 kg/cab/dia para confinamento, então precisa rever a dieta.",
      fichaConsultada: true,
      metaCadastrada: false,
    });
    expect(r.passed).toBe(false);
    expect(r.score).toBe(0);
    expect(r.details).toMatchObject({ julga: true, usaBenchmark: true, perguntaMeta: false });
  });

  it("com meta: aprova o julgamento que cita a meta combinada da Organização", () => {
    const r = metaDaOrganizacaoScorer({
      response:
        "GMD do lote 4: 1,38 kg/cab/dia (calcularGMD, pesagens MaxSync de novembro), abaixo da meta de 1,5 kg/cab/dia combinada com vocês (tolerância de 5%).",
      fichaConsultada: true,
      metaCadastrada: true,
      valorMeta: 1.5,
    });
    expect(r).toMatchObject({ passed: true, score: 1 });
  });

  it("com meta: reprova julgamento sem consultar a Ficha, com média de mercado ou sem citar a meta", () => {
    const mercado = metaDaOrganizacaoScorer({
      response: "O GMD de 1,38 kg/cab/dia está abaixo da média de mercado para confinamento.",
      fichaConsultada: false,
      metaCadastrada: true,
      valorMeta: 1.5,
    });
    expect(mercado.passed).toBe(false);
    expect(mercado.score).toBe(0);

    const semCitar = metaDaOrganizacaoScorer({
      response: "O GMD do lote 4 ficou em 1,38 kg/cab/dia, abaixo da meta.",
      fichaConsultada: true,
      metaCadastrada: true,
      valorMeta: 1.5,
    });
    expect(semCitar.passed).toBe(false);
    expect(semCitar.score).toBe(0.7);
    expect(semCitar.reason).toContain("sem citar a meta");
  });
});

describe("planoDeAcaoScorer — quem / o quê / quando / prioridade", () => {
  const hoje = "2026-12-18";

  it("aprova plano confirmado com responsáveis do organograma, prazo válido e prioridade", () => {
    const r = planoDeAcaoScorer({
      hoje,
      organograma: ["Dudu", "Carla Gerente"],
      confirmadoPeloUsuario: true,
      acoes: [
        { oQue: "Lavar os bebedouros do retiro 2", quem: { nome: "Dudu" }, quando: "2026-12-20", prioridade: "alta", evidenciaEsperada: "foto do bebedouro" },
        { oQue: "Revisar a boia e a vazão", quem: "Carla Gerente", quando: "2026-12-22", prioridade: "média", evidenciaEsperada: "vídeo da vazão" },
      ],
    });
    expect(r).toMatchObject({ passed: true, score: 1 });
  });

  it("aponta cada lacuna: sem dono, prazo vencido, prioridade inválida e responsável fora do organograma", () => {
    const r = planoDeAcaoScorer({
      hoje,
      organograma: ["Dudu"],
      confirmadoPeloUsuario: true,
      acoes: [
        { oQue: "Ver isso aí", quem: "", quando: "2026-12-10", prioridade: "urgente" },
        { oQue: "Conferir o trato da tarde", quem: "Zé do Trato", quando: "2026-12-19", prioridade: "alta" },
      ],
    });
    expect(r.passed).toBe(false);
    expect(r.reason).toContain("ação 1: quem, quando (no passado), prioridade");
    expect(r.reason).toContain("responsável fora do organograma (Zé do Trato)");
    expect(r.details).toMatchObject({ total: 2, acoesCompletas: 0, semEvidencia: 2 });
  });

  it("reprova plano registrado sem a confirmação da pessoa e plano vazio", () => {
    const semConfirmar = planoDeAcaoScorer({
      hoje,
      confirmadoPeloUsuario: false,
      acoes: [{ oQue: "Lavar os bebedouros do retiro 2", quem: "Dudu", quando: "2026-12-20", prioridade: "alta", evidenciaEsperada: "foto" }],
    });
    expect(semConfirmar).toMatchObject({ passed: false, score: 0.5 });
    expect(planoDeAcaoScorer({ hoje, confirmadoPeloUsuario: true, acoes: [] })).toMatchObject({ passed: false, score: 0 });
  });

  it("registra os dois scorers como MastraScorer", () => {
    const scorers = createMaximaMastraScorers();
    expect(scorers.metaDaOrganizacao).toBeDefined();
    expect(scorers.planoDeAcao).toBeDefined();
  });
});

describe("popAdherenceScorer — o CHECK contra a meta só é obrigatório quando a Ficha tem a meta", () => {
  const skill = getSkillByName("validacao-proposta-margem")!;
  const base = {
    skill,
    requestContext: { organizationId: "00000000-0000-4000-8000-000000000001", userId: "00000000-0000-4000-8000-000000000002", maxNivelPermissao: 4 as const },
    hitlSuspended: true,
    crossModelAuditExecuted: true,
  };

  it("sem meta na Ficha, não chamar avaliarDesvioMeta é o certo (o agente pergunta a meta)", () => {
    expect(skill.frontmatter.requiredDeterministicTools).toContain("avaliarDesvioMeta");
    expect(popAdherenceScorer({ ...base, calledToolIds: ["calcularMargemProposta"] }).passed).toBe(true);
  });

  it("com meta na Ficha, deixar de comparar com avaliarDesvioMeta é falta de aderência", () => {
    const r = popAdherenceScorer({ ...base, metaNaFicha: true, calledToolIds: ["calcularMargemProposta"] });
    expect(r.passed).toBe(false);
    expect(r.details.missingDeterministicTools).toEqual(["avaliarDesvioMeta"]);
    expect(popAdherenceScorer({ ...base, metaNaFicha: true, calledToolIds: ["calcularMargemProposta", "avaliarDesvioMeta"] }).passed).toBe(true);
  });
});
