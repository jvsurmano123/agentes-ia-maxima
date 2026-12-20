/**
 * Contrato entre o catálogo de agentes e os POPs canônicos (ADR-0011).
 *
 * Em produção o especialista só enxerga as Ferramentas Determinísticas que o catálogo lhe
 * concede (mais as da metodologia). As Ferramentas Externas vêm do que está CONECTADO na
 * Organização (bloco "Suas ferramentas agora"), nunca de um nome escrito no POP.
 * Um POP que peça outra coisa — ou que cite uma ferramenta que não existe — ficaria pendurado
 * no WhatsApp. Este teste trava esse desencontro antes do deploy.
 */
import { describe, expect, it } from "vitest";
import { ALL_DETERMINISTIC_TOOLS } from "@maxima/deterministic-tools";
import type { SkillPopDocument } from "@maxima/shared-types";
import { loadCanonicalSkills, validateSkillPopDocument } from "@maxima/sop-engine";
import { METODOLOGIA_DETERMINISTIC_TOOL_IDS } from "../agents/factory.js";
import { AGENT_CATALOG, getAgentDefinition } from "../hierarchy/catalog.js";
import { routeDemand } from "../hierarchy/router.js";
import { METODOLOGIA_TOOL_IDS } from "../metodologia/tools.js";

const skills = loadCanonicalSkills({ forceReload: true });

const FERRAMENTAS_DETERMINISTICAS = new Set(Object.keys(ALL_DETERMINISTIC_TOOLS));
const FERRAMENTAS_METODOLOGIA = new Set<string>(METODOLOGIA_TOOL_IDS);
const CAPACIDADES_DO_CATALOGO = new Set(AGENT_CATALOG.flatMap((a) => a.requiredExternalCapabilities));
const PREFIXOS_DE_CAPACIDADE = new Set([...CAPACIDADES_DO_CATALOGO].map((c) => c.split("_")[0]!));

/**
 * Especialistas cujo trabalho é justamente inventariar as fontes de dados do cliente: o POP
 * lista as capacidades de todos os agentes como mapa (não as chama).
 */
const POPS_QUE_INVENTARIAM_FONTES = new Set(["max-integracoes-dados"]);

const VERBO_SNAKE = /^(consultar|registrar|atualizar|enviar|listar|buscar|criar|gerar|calcular|avaliar|cobrar|agendar|abrir|executar)_/;
const VERBO_CAMEL =
  /^(calcular|avaliar|simular|projetar|classificar|validar|ratear|comparar|consultar|registrar|gerar|buscar|listar|enviar|criar|atualizar|estimar|analisar)[A-Z]/;

/** Identificadores entre crases no corpo e nas referências do POP. */
function identificadoresCitados(skill: SkillPopDocument): string[] {
  const texto = [skill.instructions, ...Object.values(skill.references)].join("\n");
  return [...new Set([...texto.matchAll(/`([A-Za-z_][A-Za-z0-9_]*)`/g)].map((m) => m[1]!))];
}

function definicaoDoPop(skill: SkillPopDocument) {
  const def = getAgentDefinition(skill.frontmatter.agentId);
  if (!def) throw new Error(`POP ${skill.frontmatter.name}: agentId ${skill.frontmatter.agentId} fora do catálogo`);
  return def;
}

describe("POPs canônicos × catálogo de agentes", () => {
  it("há POPs canônicos carregados", () => {
    expect(skills.length).toBeGreaterThan(0);
  });

  it("valida contra a lista canônica de capacidades externas e acusa HITL sem ação irreversível", () => {
    const capacidades = [...new Set(AGENT_CATALOG.flatMap((a) => a.requiredExternalCapabilities))];
    for (const skill of skills) {
      const r = validateSkillPopDocument(skill, { directoryName: skill.frontmatter.name, knownExternalCapabilities: capacidades });
      expect(r.errors, skill.frontmatter.name).toEqual([]);
    }
    const base = skills[0]!;
    const semAcao = validateSkillPopDocument({ ...base, frontmatter: { ...base.frontmatter, requiresHitl: true, irreversibleAction: null } });
    expect(semAcao.errors.map((e) => e.code)).toContain("HITL_REQUIRES_IRREVERSIBLE_ACTION");
    const capInvalida = validateSkillPopDocument(
      { ...base, frontmatter: { ...base.frontmatter, requiredExternalCapabilities: ["capacidade_inventada"] } },
      { knownExternalCapabilities: capacidades },
    );
    expect(capInvalida.errors.map((e) => e.code)).toContain("UNKNOWN_EXTERNAL_CAPABILITY");
  });

  it("cada gatilho de POP, enviado como mensagem, chega ao próprio especialista (sem gatilho morto)", () => {
    const desviados: string[] = [];
    for (const skill of skills) {
      const def = getAgentDefinition(skill.frontmatter.agentId);
      if (!def) continue;
      const organizationTipo = def.front === "interna" ? "interna" : "cliente";
      for (const gatilho of skill.frontmatter.triggers) {
        const rota = routeDemand(gatilho, { organizationTipo, hasTarget: false, skills });
        if (rota.specialistId !== def.id) desviados.push(`${def.id}: "${gatilho}" → ${rota.specialistId ?? "ninguém"}`);
      }
    }
    expect(desviados).toEqual([]);
  });

  describe.each(skills.map((s) => [s.frontmatter.name, s] as [string, SkillPopDocument]))("POP %s", (_nome, skill) => {
    const fm = skill.frontmatter;

    it("pertence a um especialista do catálogo, com o mesmo diretor, Nível de Permissão e skill", () => {
      const def = definicaoDoPop(skill);
      expect(def.tier).toBe(2);
      expect(fm.directorId).toBe(def.parentDirectorId);
      expect(fm.minNivelPermissao).toBe(def.minNivelPermissao);
      expect(def.skillIds).toContain(fm.name);
    });

    it("só exige Ferramentas Determinísticas que o catálogo concede ao agente", () => {
      const def = definicaoDoPop(skill);
      const concedidas = new Set([...def.deterministicToolIds, ...METODOLOGIA_DETERMINISTIC_TOOL_IDS]);
      expect(fm.requiredDeterministicTools.filter((t) => !concedidas.has(t))).toEqual([]);
    });

    it("só exige capacidades externas que o catálogo declara para o agente", () => {
      const def = definicaoDoPop(skill);
      expect(fm.requiredExternalCapabilities.filter((c) => !def.requiredExternalCapabilities.includes(c))).toEqual([]);
    });

    it("Ação Irreversível e auditoria cruzada batem com o catálogo", () => {
      const def = definicaoDoPop(skill);
      if (fm.irreversibleAction) {
        expect(def.irreversibleActions).toContain(fm.irreversibleAction);
        expect(fm.requiresHitl).toBe(true);
      }
      if (def.irreversibleActions.length > 0) expect(fm.requiresHitl).toBe(true);
      expect(fm.requiresCrossModelAudit === true).toBe(def.requiresCrossModelAudit);
    });

    it("o corpo não cita Ferramenta Externa pelo nome nem o verificador (o agente vê a lista real)", () => {
      // Conectar uma ferramenta no Admin basta: o POP descreve o DADO, nunca o nome da ferramenta.
      const citadas = identificadoresCitados(skill).filter(
        (id) => id === "verificar_ferramenta_disponivel" || CAPACIDADES_DO_CATALOGO.has(id),
      );
      expect(citadas).toEqual([]);
    });

    it("o corpo só cita ferramentas que existem e que o agente recebe", () => {
      const def = definicaoDoPop(skill);
      const concedidas = new Set([...def.deterministicToolIds, ...METODOLOGIA_DETERMINISTIC_TOOL_IDS]);
      const problemas: string[] = [];
      for (const id of identificadoresCitados(skill)) {
        if (FERRAMENTAS_METODOLOGIA.has(id)) continue;
        if (FERRAMENTAS_DETERMINISTICAS.has(id)) {
          if (!concedidas.has(id)) problemas.push(`Ferramenta Determinística não concedida: ${id}`);
          continue;
        }
        if (CAPACIDADES_DO_CATALOGO.has(id)) {
          if (!def.requiredExternalCapabilities.includes(id) && !POPS_QUE_INVENTARIAM_FONTES.has(def.id)) {
            problemas.push(`capacidade de outro agente: ${id}`);
          }
          continue;
        }
        const pareceCapacidade = /^[a-z0-9]+(_[a-z0-9]+)+$/.test(id) && PREFIXOS_DE_CAPACIDADE.has(id.split("_")[0]!);
        if (pareceCapacidade || VERBO_SNAKE.test(id) || VERBO_CAMEL.test(id)) problemas.push(`ferramenta inexistente: ${id}`);
      }
      expect(problemas).toEqual([]);
    });
  });
});
