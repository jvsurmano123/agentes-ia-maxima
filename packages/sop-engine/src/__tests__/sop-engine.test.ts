import path from "node:path";
import { describe, it, expect, beforeEach } from "vitest";
import { isInlineSkill, validateSkillContent } from "@mastra/core/skills";
import {
  CANONICAL_AGENT_IDS,
  DIRECTOR_TO_SUBORDINATES,
  type RequestContextData,
  type SkillPopDocument,
} from "@maxima/shared-types";
import {
  DEFAULT_SOPS_DIR,
  clearSkillCache,
  createCanonicalSopsWorkspace,
  getSkillByName,
  getSkillsForAgent,
  getSkillsForDirector,
  listAllSkills,
  loadCanonicalSkills,
  parseSkillMarkdown,
  resolveSkillsForContext,
  serializeSkillMarkdown,
  toMastraSkill,
  validateSkillPopDocument,
  validateSkillPopMarkdown,
} from "../index.js";

const EXPECTED_LEVEL_2_AGENTS = Object.values(DIRECTOR_TO_SUBORDINATES).flat();

function makeRequestContext(
  overrides: Partial<RequestContextData> = {},
): RequestContextData {
  return {
    correlationId: "corr-test-001",
    organizationId: "11111111-1111-4111-8111-111111111111",
    organizationSlug: "fazenda-santa-fe",
    organizationTipo: "cliente",
    targetOrganizationId: null,
    userId: "22222222-2222-4222-8222-222222222222",
    userName: "João Gestor",
    channelType: "whatsapp_dm",
    groupId: null,
    unitId: "33333333-3333-4333-8333-333333333333",
    papeis: [],
    maxNivelPermissao: 2,
    unitScopes: ["33333333-3333-4333-8333-333333333333"],
    costCenterScopes: [],
    carteira: [],
    ...overrides,
  };
}

describe("@maxima/sop-engine", () => {
  beforeEach(() => {
    clearSkillCache();
  });

  describe("Canonical POPs catalog under sops/", () => {
    it("loads and validates ALL canonical SKILL.md files (one per specialist) with zero errors and zero warnings", () => {
      const skills = loadCanonicalSkills({ sopsDir: DEFAULT_SOPS_DIR });

      expect(skills).toHaveLength(EXPECTED_LEVEL_2_AGENTS.length);

      const loadedAgentIds = new Set(skills.map((s) => s.frontmatter.agentId));
      for (const expectedAgentId of EXPECTED_LEVEL_2_AGENTS) {
        expect(loadedAgentIds.has(expectedAgentId)).toBe(true);
      }

      for (const doc of skills) {
        expect(doc.source).toBe("canonical_git");

        const validation = validateSkillPopDocument(doc, {
          directoryName: doc.frontmatter.name,
        });
        expect(validation.errors, `Erros em ${doc.frontmatter.name}`).toEqual([]);
        expect(validation.warnings, `Avisos em ${doc.frontmatter.name}`).toEqual([]);
        expect(validation.missingDeterministicTools).toEqual([]);
        expect(validation.valid).toBe(true);

        // Confirma compatibilidade nativa com Mastra Agent Skills spec
        const serialized = serializeSkillMarkdown(doc.frontmatter, doc.instructions);
        const mastraCheck = validateSkillContent({
          content: serialized,
          directoryName: doc.frontmatter.name,
        });
        expect(mastraCheck.valid, `Mastra spec inválida em ${doc.frontmatter.name}`).toBe(true);
      }
    });

    it("loads sibling references/*.md files for POPs that bundle references", () => {
      const confinamento = getSkillByName("auditoria-diaria-confinamento");
      expect(confinamento).toBeDefined();
      expect(confinamento?.references["escore-cocho-fezes.md"]).toMatch(/escore de cocho/i);

      const proposta = getSkillByName("validacao-proposta-margem");
      expect(proposta?.references["alcadas-margem.md"]).toMatch(/Aprovação Humana no pedido de liberação/);

      const orcamento = getSkillByName("orcamento-planejamento-fazenda");
      expect(orcamento?.references["estrutura-orcamento.md"]).toMatch(/premissa/i);

      const compraVenda = getSkillByName("analise-compra-venda-gado");
      expect(compraVenda?.references["formulas-compra-venda.md"]).toMatch(/ágio/i);
    });

    it("supports cached lookup helpers by name, agentId, and directorId", () => {
      const first = listAllSkills();
      const second = listAllSkills();
      expect(second).toBe(first); // mesma referência cacheada

      // Um POP por especialista de cada área do organograma.
      for (const [directorId, subordinados] of Object.entries(DIRECTOR_TO_SUBORDINATES)) {
        expect(getSkillsForDirector(directorId), directorId).toHaveLength(subordinados.length);
      }

      const confSkills = getSkillsForAgent(CANONICAL_AGENT_IDS.FAZENDA_CONFINAMENTO);
      expect(confSkills).toHaveLength(1);
      expect(confSkills[0]?.frontmatter.name).toBe("auditoria-diaria-confinamento");
    });

    it("discovers canonical POPs via Mastra Workspace + LocalFilesystem", async () => {
      const workspace = createCanonicalSopsWorkspace(DEFAULT_SOPS_DIR);
      const discovered = await workspace.skills?.list();
      expect(discovered).toBeDefined();
      expect(discovered?.length).toBe(EXPECTED_LEVEL_2_AGENTS.length);
    });
  });

  describe("Mastra skills bridge & resolveSkillsForContext", () => {
    it("filters POPs by agentId and NivelPermissao (Level 0 cannot load Level 3 POPs)", () => {
      const level0Ctx = makeRequestContext({
        organizationTipo: "interna",
        organizationSlug: "maxima-interna",
        maxNivelPermissao: 0,
      });

      const denied = resolveSkillsForContext({
        requestContext: level0Ctx,
        agentId: CANONICAL_AGENT_IDS.MAX_FATURAMENTO_BOLETOS,
      });

      expect(denied.skills).toHaveLength(0);
      expect(denied.documents).toHaveLength(0);
      expect(denied.blockedByPermission).toHaveLength(1);
      expect(denied.blockedByPermission[0]?.frontmatter.name).toBe("regua-boletos-cobranca");

      const level3Ctx = makeRequestContext({
        organizationTipo: "interna",
        organizationSlug: "maxima-interna",
        maxNivelPermissao: 3,
      });

      const allowed = resolveSkillsForContext({
        requestContext: level3Ctx,
        agentId: CANONICAL_AGENT_IDS.MAX_FATURAMENTO_BOLETOS,
      });

      expect(allowed.skills).toHaveLength(1);
      expect(allowed.blockedByPermission).toHaveLength(0);
      expect(isInlineSkill(allowed.skills[0])).toBe(true);
      expect(allowed.skills[0]?.metadata?.requiresHitl).toBe(true);
      expect(allowed.skills[0]?.metadata?.requiresCrossModelAudit).toBe(true);
    });

    it("merges organization override skills over canonical skills and excludes sandbox by default", () => {
      const canonical = loadCanonicalSkills();
      const originalCanonicalDoc = canonical.find(
        (d) => d.frontmatter.name === "auditoria-diaria-confinamento",
      );
      expect(originalCanonicalDoc).toBeDefined();

      const orgOverride: SkillPopDocument = {
        frontmatter: {
          ...originalCanonicalDoc!.frontmatter,
          description:
            "Override exclusivo Fazenda Santa Fé: auditoria diária de confinamento com 3 leituras de cocho.",
          version: "1.1.0-org",
        },
        instructions:
          "# POP Customizado Santa Fé\n\n## Gatilho\nDiariamente às 06h30.\n\n## Procedimento\nRealizar 3 leituras de cocho obrigatórias.",
        references: {
          "protocolo-santa-fe.md": "# Protocolo interno da fazenda",
        },
        source: "organization_override",
      };

      const sandboxDraft: SkillPopDocument = {
        frontmatter: {
          ...originalCanonicalDoc!.frontmatter,
          name: "rascunho-dieta-sandbox",
          description: "Rascunho em sandbox criado pelo arquiteto-agentes ainda sem aprovação.",
        },
        instructions: "# Rascunho Sandbox\n\nEste POP não deve ser ativado em produção.",
        references: {},
        source: "architect_sandbox",
      };

      const resolved = resolveSkillsForContext({
        requestContext: makeRequestContext({ maxNivelPermissao: 2 }),
        agentId: CANONICAL_AGENT_IDS.FAZENDA_CONFINAMENTO,
        canonicalSkills: canonical,
        orgDynamicSkills: [orgOverride, sandboxDraft],
      });

      expect(resolved.skills).toHaveLength(1);
      expect(resolved.documents[0]?.source).toBe("organization_override");
      expect(resolved.documents[0]?.frontmatter.version).toBe("1.1.0-org");
      expect(resolved.skills[0]?.instructions).toContain("3 leituras de cocho obrigatórias");
      expect(resolved.skills[0]?.references).toContain("protocolo-santa-fe.md");
      expect(
        resolved.skills.some((s) => s.name === "rascunho-dieta-sandbox"),
      ).toBe(false);
    });

    it("injects organization methodology parameters without mutating canonical documents", async () => {
      const canonicalDoc = getSkillByName("auditoria-diaria-confinamento")!;
      const originalInstructionsSnapshot = canonicalDoc.instructions;

      const resolved = resolveSkillsForContext({
        requestContext: makeRequestContext({
          organizationSlug: "grupo-boa-esperanca",
          maxNivelPermissao: 2,
        }),
        agentId: CANONICAL_AGENT_IDS.FAZENDA_CONFINAMENTO,
        canonicalSkills: [canonicalDoc],
        orgMethodologyParams: {
          toleranciaBalancaKg: 12,
          horarioAuditoriaDiaria: "17:30",
          tomDeVoz: "direto e objetivo em tópicos curtos",
        },
      });

      expect(resolved.skills).toHaveLength(1);
      const skill = resolved.skills[0]!;
      expect(skill.instructions).toContain("## Parâmetros da Organização (grupo-boa-esperanca)");
      expect(skill.instructions).toContain("**toleranciaBalancaKg:** 12");
      expect(skill.instructions).toContain("**horarioAuditoriaDiaria:** 17:30");
      expect(skill.instructions).toContain("**tomDeVoz:** direto e objetivo em tópicos curtos");

      // Documento canônico original permanece intacto
      expect(canonicalDoc.instructions).toBe(originalInstructionsSnapshot);
      expect(canonicalDoc.instructions).not.toContain("## Parâmetros da Organização");

      // Referência embutida funciona via WorkspaceSkills nativo do Mastra
      const refContent = await resolved.workspaceSkills.getReference(
        "auditoria-diaria-confinamento",
        "references/escore-cocho-fezes.md",
      );
      expect(refContent).toMatch(/escore de cocho/i);

      // Conversão direta via toMastraSkill também produz InlineSkill válido
      const directSkill = toMastraSkill(canonicalDoc);
      expect(isInlineSkill(directSkill)).toBe(true);
      expect(directSkill.name).toBe("auditoria-diaria-confinamento");
    });
  });

  describe("Validator for arquiteto-agentes drafts", () => {
    it("catches an irreversibleAction without requiresHitl: true", () => {
      const badDraft = `---
name: pagamento-sem-trava
description: POP inválido tentando executar pagamento bancário sem HITL obrigatório.
agentId: fazenda-controladoria-matricial
directorId: dir-adm-financeiro-fazenda
front: cliente
minNivelPermissao: 3
triggers:
  - pagar boleto
requiredDeterministicTools:
  - ratearPlanoMatricial
requiredExternalCapabilities:
  - open_finance_iniciacao_pagamento
requiresCrossModelAudit: true
requiresHitl: false
irreversibleAction: pagamento_bancario
version: "1.0.0"
---

# POP Inválido

## Gatilho
Teste de validação de governança.

## Perguntas Obrigatórias
1. Qual o título?

## Ferramentas Externas e Determinísticas
- ratearPlanoMatricial

## Validações
Conferência básica.

## Aprovação Humana e Tela Vermelha
Sem trava HITL (deve falhar).
`;

      const result = validateSkillPopMarkdown(badDraft);
      expect(result.valid).toBe(false);
      expect(result.errors.some((e) => e.code === "IRREVERSIBLE_ACTION_REQUIRES_HITL")).toBe(
        true,
      );
    });

    it("explicitly flags unknown deterministic tools so arquiteto-agentes reports missing code", () => {
      const draftWithMissingTool = `---
name: calculo-silagem-novo
description: Novo POP proposto em sandbox que depende de uma ferramenta determinística ainda não codificada.
agentId: fazenda-confinamento
directorId: dir-negocios-pecuaria
front: cliente
minNivelPermissao: 2
triggers:
  - calcular perdas silagem
requiredDeterministicTools:
  - calcularGMD
  - calcularPerdaSilagemInexistente
requiredExternalCapabilities:
  - maxsync_confinamento_tratos
requiresCrossModelAudit: false
requiresHitl: false
irreversibleAction: null
version: "0.1.0"
---

# POP Perda de Silagem

## Gatilho
Solicitação de auditoria de silo.

## Perguntas Obrigatórias
1. Qual a densidade do silo?

## Ferramentas Externas e Determinísticas
- calcularPerdaSilagemInexistente

## Validações
Validar peso de entrada e saída.

## Aprovação Humana e Tela Vermelha
Apenas diagnóstico técnico.
`;

      const result = validateSkillPopMarkdown(draftWithMissingTool);
      expect(result.valid).toBe(false);
      expect(result.missingDeterministicTools).toEqual(["calcularPerdaSilagemInexistente"]);
      expect(result.errors.some((e) => e.code === "UNKNOWN_DETERMINISTIC_TOOL")).toBe(true);

      // Se a ferramenta for registrada no conjunto conhecido, o mesmo rascunho passa
      const withCustomTool = validateSkillPopMarkdown(draftWithMissingTool, {
        knownDeterministicTools: ["calcularGMD", "calcularPerdaSilagemInexistente"],
      });
      expect(withCustomTool.valid).toBe(true);
      expect(withCustomTool.missingDeterministicTools).toEqual([]);
    });

    it("catches director mismatch for canonical agents and invalid markdown frontmatter", () => {
      const mismatchedDoc = parseSkillMarkdown(`---
name: teste-diretor-errado
description: POP com agente canônico vinculado ao diretor incorreto.
agentId: max-proposta-margem
directorId: dir-financeiro-controladoria
front: interna
minNivelPermissao: 2
requiredDeterministicTools:
  - calcularMargemProposta
requiresHitl: true
irreversibleAction: envio_proposta_abaixo_margem
---

# POP Teste

## Gatilho
Teste.
## Perguntas Obrigatórias
Teste.
## Ferramentas
Teste.
## Validações
Teste.
## Aprovação Humana e Tela Vermelha
Teste.
`);

      const res = validateSkillPopDocument(mismatchedDoc);
      expect(res.valid).toBe(false);
      expect(res.errors.some((e) => e.code === "DIRECTOR_MISMATCH")).toBe(true);

      const broken = validateSkillPopMarkdown("# Sem frontmatter nenhum");
      expect(broken.valid).toBe(false);
      expect(broken.errors[0]?.code).toBe("INVALID_MARKDOWN_OR_YAML");
    });

    it("catches requiresHitl: true without an irreversibleAction", () => {
      const base = loadCanonicalSkills({ forceReload: true })[0]!;
      const result = validateSkillPopDocument({
        ...base,
        frontmatter: { ...base.frontmatter, requiresHitl: true, irreversibleAction: null },
      });
      expect(result.valid).toBe(false);
      expect(result.errors.some((e) => e.code === "HITL_REQUIRES_IRREVERSIBLE_ACTION")).toBe(true);
    });

    it("validates requiredExternalCapabilities against the canonical list when informed", () => {
      const todos = loadCanonicalSkills({ forceReload: true });
      const capacidades = [...new Set(todos.flatMap((s) => s.frontmatter.requiredExternalCapabilities))];
      const base = todos[0]!;
      const valido = validateSkillPopDocument(base, { knownExternalCapabilities: capacidades });
      expect(valido.errors).toEqual([]);
      const invalido = validateSkillPopDocument(
        { ...base, frontmatter: { ...base.frontmatter, requiredExternalCapabilities: ["capacidade_fora_da_lista"] } },
        { knownExternalCapabilities: capacidades },
      );
      expect(invalido.valid).toBe(false);
      expect(invalido.errors.some((e) => e.code === "UNKNOWN_EXTERNAL_CAPABILITY")).toBe(true);
    });

    it("verifies DEFAULT_SOPS_DIR resolves to repository sops directory", () => {
      expect(path.basename(DEFAULT_SOPS_DIR)).toBe("sops");
    });
  });
});
