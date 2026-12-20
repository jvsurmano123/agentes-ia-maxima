import { describe, expect, it } from "vitest";
import { CANONICAL_AGENT_IDS, type PlaygroundPersona } from "@maxima/shared-types";
import { CENARIOS_RAPIDOS, aplicarCenario, avaliarCenario, montarRequisicaoSimulacao, resumirConformidade, verificarPrerequisitosCenario } from "../lib/playground";
import * as preview from "../lib/preview-data";

const personas = preview.PREVIEW_PERSONAS;
const orgs = preview.PREVIEW_ORGANIZACOES;
const agentes = preview.getPreviewAgentesEfetivos(preview.PREVIEW_ORG_MAXIMA_ID).map(({ id, status }) => ({ id, status }));
const avaliacoes = CENARIOS_RAPIDOS.map((cenario) => avaliarCenario(cenario.id, cenario.statusEsperado));
const requisitos = (id: (typeof CENARIOS_RAPIDOS)[number]["id"], ps = personas, ags = agentes) => verificarPrerequisitosCenario(id, ps, orgs, ags);

describe("playground — Cenários Rápidos ao vivo (SAA-30a)", () => {
  it("RBAC do grupo espera nao_autorizado (P2) e o preview acompanha o runtime", () => {
    expect(CENARIOS_RAPIDOS.find((cenario) => cenario.id === "bloqueio-rbac")?.statusEsperado).toBe("nao_autorizado");
    const rbac = aplicarCenario("bloqueio-rbac", personas, orgs);
    expect(rbac.canal).toBe("whatsapp_group");
    for (const cenario of CENARIOS_RAPIDOS) {
      const resposta = preview.simularChatPreview(montarRequisicaoSimulacao(aplicarCenario(cenario.id, personas, orgs)));
      expect(resposta.status, cenario.id).toBe(cenario.statusEsperado);
    }
    expect(preview.simularChatPreview(montarRequisicaoSimulacao(rbac)).status).toBe("nao_autorizado");
  });

  it("avaliador puro compara status obtido × statusEsperado (P1)", () => {
    for (const cenario of CENARIOS_RAPIDOS) {
      const conforme = avaliarCenario(cenario.id, cenario.statusEsperado);
      expect(conforme, cenario.id).toMatchObject({ cenarioId: cenario.id, veredito: "conforme", rotulo: "Conforme", statusEsperado: cenario.statusEsperado, statusObtido: cenario.statusEsperado });
      expect(conforme.detalhe).toContain("Esperado: ");
      expect(conforme.detalhe).toContain(" × Obtido: ");
    }
    expect(avaliarCenario("bloqueio-rbac", "bloqueado")).toMatchObject({ veredito: "divergente", rotulo: "Divergente", statusEsperado: "nao_autorizado", statusObtido: "bloqueado", detalhe: "Esperado: Não autorizado × Obtido: Bloqueado" });
    expect(avaliarCenario("calcular-gmd", "erro")).toMatchObject({ veredito: "divergente", statusEsperado: "respondido", statusObtido: "erro" });
  });

  it("checa pré-requisitos: persona com grupo, Carteira >= 2 e agente ativo", () => {
    for (const cenario of CENARIOS_RAPIDOS) expect(requisitos(cenario.id), cenario.id).toMatchObject({ pronto: true, pendencias: [] });
    const semPersonas = requisitos("calcular-gmd", []);
    expect(semPersonas.pronto).toBe(false);
    expect(semPersonas.pendencias.join(" ")).toMatch(/persona/i);
    const semGrupo: PlaygroundPersona[] = personas.map((persona) => ({ ...persona, grupos: [] }));
    expect(requisitos("bloqueio-rbac", semGrupo).pendencias.join(" ")).toMatch(/grupo/i);
    expect(requisitos("calcular-gmd", semGrupo).pronto).toBe(true);
    const semCarteira: PlaygroundPersona[] = personas.map((persona) => ({ ...persona, carteira: persona.carteira.slice(0, 1) }));
    expect(requisitos("desambiguacao", semCarteira).pendencias.join(" ")).toMatch(/Carteira/i);
    const master: PlaygroundPersona[] = personas.map((persona) => (persona.grupos.length > 0 ? { ...persona, maxNivelPermissao: 4 } : persona));
    expect(requisitos("bloqueio-rbac", master).pendencias.join(" ")).toMatch(/Nível/i);
    const inativo = agentes.map((agente) => (agente.id === CANONICAL_AGENT_IDS.ORQUESTRADOR ? { ...agente, status: "inativo" as const } : agente));
    expect(requisitos("calcular-gmd", personas, inativo).pendencias.join(" ")).toMatch(/ativo/i);
    expect(requisitos("calcular-gmd", personas, []).pendencias.join(" ")).toMatch(/agente/i);
  });

  it("resume a conformidade para o Rodar os 4", () => {
    expect(resumirConformidade(avaliacoes)).toMatchObject({ total: 4, conformes: 4, divergentes: 0, pendentes: 0, texto: "4 de 4 conformes" });
    const tres = resumirConformidade([avaliacoes[0]!, avaliacoes[1]!, avaliacoes[2]!, avaliarCenario("calcular-gmd", "erro")]);
    expect(tres).toMatchObject({ conformes: 3, divergentes: 1, pendentes: 0, texto: "3 de 4 conformes · 1 divergente" });
    const dois = resumirConformidade([avaliarCenario("calcular-gmd", "erro"), avaliarCenario("desambiguacao", "respondido")]);
    expect(dois).toMatchObject({ conformes: 0, divergentes: 2, pendentes: 2, texto: "0 de 4 conformes · 2 divergentes · 2 sem status" });
    expect(resumirConformidade([avaliacoes[0]!])).toMatchObject({ conformes: 1, divergentes: 0, pendentes: 3, texto: "1 de 4 conformes · 3 sem status" });
  });

  it("fluxo dos 4 cenários mantém deliver:false e fecha conforme no preview", () => {
    for (const cenario of CENARIOS_RAPIDOS) {
      expect(requisitos(cenario.id).pronto, cenario.id).toBe(true);
      const requisicao = montarRequisicaoSimulacao(aplicarCenario(cenario.id, personas, orgs));
      expect(requisicao.deliver, cenario.id).toBe(false);
      expect(avaliarCenario(cenario.id, preview.simularChatPreview(requisicao).status).veredito, cenario.id).toBe("conforme");
    }
  });
});
