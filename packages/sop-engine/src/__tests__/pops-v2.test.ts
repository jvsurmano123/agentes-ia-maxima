/**
 * POPs v2 (padrão-ouro Máxima) + validação de POPs criados/editados no Agent Studio.
 */
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { SkillPopDocument } from "@maxima/shared-types";
import {
  DEFAULT_SOPS_DIR,
  loadCanonicalSkills,
  parseSkillMarkdown,
  serializeSkillMarkdown,
  validateSkillPopDocument,
  validateSkillPopMarkdown,
} from "../index.js";

const POPS_V2 = [
  "posicao-caixa-orcamento",
  "regua-pos-carregamento-boletos",
  "cotacao-materia-prima-pedido-mae",
  "validacao-proposta-margem",
  "relatorio-visita-audio",
  "auditoria-diaria-confinamento",
  "farol-pastagem-uso-solo",
  "registro-campo-rotina-diaria",
  "maxscan-plano-matricial-open-finance",
  "questionador-tecnico-financeiro",
  "reposicao-nucleo-pedido-b2b",
] as const;

const skills = loadCanonicalSkills({ forceReload: true });
const byName = new Map(skills.map((s) => [s.frontmatter.name, s]));

describe("POPs canônicos — integridade do acervo", () => {
  it("carrega os 22 SKILL.md e todos passam no validador sem erros nem avisos", () => {
    expect(skills).toHaveLength(22);
    for (const skill of skills) {
      const result = validateSkillPopDocument(skill, { directoryName: skill.frontmatter.name });
      expect(result.errors, skill.frontmatter.name).toEqual([]);
      expect(result.warnings, skill.frontmatter.name).toEqual([]);
      expect(result.valid).toBe(true);
    }
  });
});

describe.each(POPS_V2)("POP v2 padrão-ouro: %s", (name) => {
  const skill = byName.get(name)!;

  it("existe e está na versão 2.0.0", () => {
    expect(skill).toBeDefined();
    expect(skill.frontmatter.version).toBe("2.0.0");
  });

  it("traz Regras de Ouro anti-bajulação, anti-alucinação e concisão", () => {
    expect(skill.instructions).toMatch(/## Regras de Ouro/);
    expect(skill.instructions).toMatch(/Bajula/i);
    expect(skill.instructions).toMatch(/Alucina/i);
    expect(skill.instructions).toMatch(/Concis/i);
  });

  it("traz Checklist de Sondagem Obrigatória com perguntas literais", () => {
    expect(skill.instructions).toMatch(/Checklist de Sondagem Obrigatória/);
    // Perguntas exatas entre aspas, terminando em "?".
    expect((skill.instructions.match(/["“][^"”\n]{5,}\?["”]/g) ?? []).length).toBeGreaterThanOrEqual(2);
  });

  it("traz Limiares de Tela Vermelha explícitos", () => {
    expect(skill.instructions).toMatch(/## Limiares de Tela Vermelha/);
    expect(skill.instructions).toMatch(/Tela Vermelha/);
  });

  it("traz ao menos 3 Exemplos Few-Shot de WhatsApp", () => {
    expect(skill.instructions).toMatch(/## Exemplos Few-Shot \(WhatsApp\)/);
    expect((skill.instructions.match(/^### Exemplo \d+/gm) ?? []).length).toBeGreaterThanOrEqual(3);
  });

  it("mantém a regra ZERO banco de dados de negócio (nenhum número sem fonte)", () => {
    expect(skill.instructions).toMatch(/Ferramenta/);
    expect(skill.instructions).toMatch(/não tenho acesso/i);
  });
});

describe("POPs do Agent Studio (Organização) — validação antes de persistir", () => {
  const base = byName.get("auditoria-diaria-confinamento")!;

  it("aceita um POP customizado serializado e re-parseado (round-trip)", () => {
    const custom: SkillPopDocument = {
      ...base,
      source: "organization_override",
      frontmatter: { ...base.frontmatter, version: "2.1.0", triggers: [...base.frontmatter.triggers, "leitura de cocho noturna"] },
      instructions: `${base.instructions}\n\n## Ajuste da Organização\n\nLeitura de cocho também às 22h.`,
    };
    const md = serializeSkillMarkdown(custom.frontmatter, custom.instructions);
    const reparsed = parseSkillMarkdown(md, { source: "organization_override" });
    expect(reparsed.frontmatter.version).toBe("2.1.0");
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
