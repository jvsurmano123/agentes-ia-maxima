/**
 * POPs canônicos v3 — metodologia Máxima (ADR-0011): um POP por especialista do
 * organograma, todos válidos (zero erros e zero avisos) e no padrão da metodologia.
 */
import path from "node:path";
import { describe, expect, it } from "vitest";
import { DIRECTOR_TO_SUBORDINATES, type SkillPopDocument } from "@maxima/shared-types";
import {
  DEFAULT_SOPS_DIR,
  loadCanonicalSkills,
  parseSkillMarkdown,
  serializeSkillMarkdown,
  validateSkillPopDocument,
  validateSkillPopMarkdown,
} from "../index.js";

const skills = loadCanonicalSkills({ forceReload: true });
const especialistas = Object.values(DIRECTOR_TO_SUBORDINATES).flat();

/** Estimativa usada pelo Mastra para o limite de instruções (palavras × 1,3). */
function tokensEstimados(texto: string): number {
  return Math.ceil(texto.split(/\s+/).filter(Boolean).length * 1.3);
}

describe("POPs canônicos — acervo da metodologia", () => {
  it("cada especialista do organograma tem exatamente um POP canônico", () => {
    const porAgente = new Map<string, string[]>();
    for (const s of skills) porAgente.set(s.frontmatter.agentId, [...(porAgente.get(s.frontmatter.agentId) ?? []), s.frontmatter.name]);
    const semPop = especialistas.filter((id) => !porAgente.has(id));
    expect(semPop, "especialistas sem POP").toEqual([]);
    const duplicados = [...porAgente.entries()].filter(([, nomes]) => nomes.length > 1);
    expect(duplicados, "especialistas com mais de um POP").toEqual([]);
    const orfaos = [...porAgente.keys()].filter((id) => !especialistas.includes(id));
    expect(orfaos, "POPs de agentes fora do organograma").toEqual([]);
    expect(skills).toHaveLength(especialistas.length);
  });

  it("todos passam no validador sem erros nem avisos", () => {
    for (const skill of skills) {
      const result = validateSkillPopDocument(skill, { directoryName: skill.frontmatter.name });
      expect(result.errors, skill.frontmatter.name).toEqual([]);
      expect(result.warnings, skill.frontmatter.name).toEqual([]);
    }
  });
});

describe.each(skills.map((s) => [s.frontmatter.name, s] as [string, SkillPopDocument]))("POP %s", (_name, skill) => {
  const texto = skill.instructions;

  it("está na versão 3.x da metodologia", () => {
    expect(skill.frontmatter.version).toMatch(/^3\./);
  });

  it("tem as seções da metodologia na ordem de trabalho", () => {
    const secoes = [/^## Gatilho/m, /^## Perguntas Obrigatórias/m, /^## Ferramentas/m, /^## Procedimento/m, /^## Validações/m, /^## Aprovação Humana e Pedido de Liberação/m, /^## Exemplos/m];
    const posicoes = secoes.map((re) => texto.search(re));
    expect(posicoes.every((p) => p >= 0), `seções ausentes em ${skill.frontmatter.name}`).toBe(true);
    expect([...posicoes].sort((a, b) => a - b)).toEqual(posicoes);
  });

  it("parte da Ficha da Organização (meta e tolerância da própria fazenda/empresa)", () => {
    expect(texto).toMatch(/consultar_ficha_organizacao/);
  });

  it("declara a falta de acesso em vez de estimar", () => {
    expect(texto).toMatch(/FERRAMENTA_NAO_CONCEDIDA/);
    expect(texto).toMatch(/não tenho acesso/i);
  });

  it("traz ao menos 3 exemplos de WhatsApp", () => {
    expect((texto.match(/^### \d+ — /gm) ?? []).length).toBeGreaterThanOrEqual(3);
  });

  it("cabe no orçamento de contexto do Mastra (< 500 linhas e < 5000 tokens)", () => {
    expect(texto.split("\n").length).toBeLessThan(500);
    expect(tokensEstimados(texto)).toBeLessThan(5000);
  });

  it("Ação Irreversível só com Aprovação Humana", () => {
    if (skill.frontmatter.irreversibleAction) {
      expect(skill.frontmatter.requiresHitl).toBe(true);
      expect(texto).toMatch(/Aprovação Humana/);
    }
  });
});

describe("POPs do Agent Studio (Organização) — validação antes de persistir", () => {
  const base = skills.find((s) => s.frontmatter.name === "fechamento-mensal-pdca")!;

  it("aceita um POP customizado serializado e re-parseado (round-trip)", () => {
    const custom: SkillPopDocument = {
      ...base,
      source: "organization_override",
      frontmatter: { ...base.frontmatter, version: "3.1.0", triggers: [...base.frontmatter.triggers, "fechamento quinzenal"] },
      instructions: `${base.instructions}\n\n## Ajuste da Organização\n\nFechamento também na quinzena.`,
    };
    const md = serializeSkillMarkdown(custom.frontmatter, custom.instructions);
    const reparsed = parseSkillMarkdown(md, { source: "organization_override" });
    expect(reparsed.frontmatter.version).toBe("3.1.0");
    expect(validateSkillPopDocument(reparsed, { directoryName: base.frontmatter.name }).valid).toBe(true);
    expect(validateSkillPopMarkdown(md, { directoryName: base.frontmatter.name, source: "organization_override" }).valid).toBe(true);
  });

  it("rejeita POP que exige Ferramenta Determinística inexistente em código", () => {
    const invalido: SkillPopDocument = {
      ...base,
      source: "organization_override",
      frontmatter: { ...base.frontmatter, requiredDeterministicTools: ["calcularMagiaInexistente"] },
    };
    const result = validateSkillPopDocument(invalido);
    expect(result.valid).toBe(false);
    expect(result.missingDeterministicTools).toContain("calcularMagiaInexistente");
  });

  it("rejeita POP com frontmatter inválido (instruções curtas demais)", () => {
    const result = validateSkillPopDocument({ ...base, instructions: "curto" });
    expect(result.valid).toBe(false);
    expect(result.errors.length).toBeGreaterThan(0);
  });

  it("o diretório canônico padrão aponta para sops/", () => {
    expect(path.basename(DEFAULT_SOPS_DIR)).toBe("sops");
  });
});
