import { validateSkillMetadata } from "@mastra/core/skills";
import {
  CANONICAL_AGENT_IDS,
  DIRECTOR_TO_SUBORDINATES,
  SkillPopDocumentSchema,
  SkillPopFrontmatterSchema,
  type SkillPopDocument,
} from "@maxima/shared-types";
import { parseSkillMarkdown, SkillParseError, type SkillPopSource } from "./parser.js";

/**
 * Conjunto canônico de Ferramentas Determinísticas puras da metodologia Máxima
 * implementadas em `@maxima/deterministic-tools`.
 */
export const CANONICAL_DETERMINISTIC_TOOLS = [
  "compararPrevistoOcorrido",
  "ratearPlanoMatricial",
  "calcularImpactoCambialCompra",
  "calcularMargemProposta",
  "avaliarCurvaConsumo",
  "validarDesvioBalanca",
  "calcularGMD",
  "calcularCustoArroba",
  "classificarFarolPasto",
  "simularCenarioPecuario",
  "calcularEstoqueSeguranca",
  "calcularGanhoCarcaca",
  "calcularIndicadoresRebanho",
  "calcularDreGerencial",
  "calcularResultadoPorCabeca",
  "projetarCurvaPeso",
  "calcularCustoDieta",
  "avaliarDesvioMeta",
] as const;

export type CanonicalDeterministicToolId = (typeof CANONICAL_DETERMINISTIC_TOOLS)[number];

export type ValidationIssueCode =
  | "INVALID_MARKDOWN_OR_YAML"
  | "INVALID_FRONTMATTER_SCHEMA"
  | "INVALID_MASTRA_SKILL_METADATA"
  | "IRREVERSIBLE_ACTION_REQUIRES_HITL"
  | "HITL_REQUIRES_IRREVERSIBLE_ACTION"
  | "UNKNOWN_DETERMINISTIC_TOOL"
  | "UNKNOWN_EXTERNAL_CAPABILITY"
  | "DIRECTOR_MISMATCH"
  | "CUSTOM_AGENT_SANDBOX_WARNING"
  | "MISSING_POP_SECTION";

export interface ValidationIssue {
  code: ValidationIssueCode;
  field?: string;
  message: string;
}

export interface ValidateSkillOptions {
  /**
   * Lista ou Set customizado de Ferramentas Determinísticas registradas em código.
   * Por padrão utiliza `CANONICAL_DETERMINISTIC_TOOLS`.
   */
  knownDeterministicTools?: ReadonlySet<string> | readonly string[];
  /**
   * Lista/Set canônico de capacidades externas (ex.: união das capabilities declaradas em
   * `AGENT_CATALOG`). Quando informado, capacidades fora da lista acusam erro.
   */
  knownExternalCapabilities?: ReadonlySet<string> | readonly string[];
  /**
   * Nome do diretório onde o SKILL.md vive (para validar aderência à especificação Agent Skills).
   */
  directoryName?: string;
  /**
   * Fonte assumida ao validar Markdown bruto.
   */
  source?: SkillPopSource;
}

export interface SkillPopValidationResult {
  valid: boolean;
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
  missingDeterministicTools: string[];
  document?: SkillPopDocument;
}

const CANONICAL_AGENT_SET = new Set<string>(Object.values(CANONICAL_AGENT_IDS));

const SUBORDINATE_TO_DIRECTOR = new Map<string, string>();
for (const [directorId, subordinates] of Object.entries(DIRECTOR_TO_SUBORDINATES)) {
  for (const subordinateId of subordinates) {
    SUBORDINATE_TO_DIRECTOR.set(subordinateId, directorId);
  }
}

const RECOMMENDED_SECTION_PATTERNS: ReadonlyArray<{ label: string; pattern: RegExp }> = [
  { label: "Gatilho", pattern: /##\s+.*gatilho/i },
  { label: "Perguntas Obrigatórias", pattern: /##\s+.*perguntas/i },
  { label: "Ferramentas", pattern: /##\s+.*ferramentas/i },
  { label: "Validações", pattern: /##\s+.*valida/i },
  // "tela vermelha" é o título antigo: POP personalizado já gravado no banco ainda o usa.
  { label: "Aprovação Humana / Pedido de Liberação", pattern: /##\s+.*(aprova|pedido de libera|tela vermelha|governan)/i },
];

function toToolSet(tools?: ReadonlySet<string> | readonly string[]): ReadonlySet<string> {
  if (!tools) {
    return new Set<string>(CANONICAL_DETERMINISTIC_TOOLS);
  }
  return tools instanceof Set ? tools : new Set<string>(tools);
}

function toCapabilitySet(caps: ReadonlySet<string> | readonly string[]): ReadonlySet<string> {
  return caps instanceof Set ? caps : new Set<string>(caps);
}

/**
 * Valida um `SkillPopDocument` (ex.: gerado pelo `arquiteto-agentes` ou carregado do Git)
 * conferindo schema de frontmatter, regras de Mastra Agent Skills, trava HITL para Ações
 * Irreversíveis, existência de Ferramentas Determinísticas e coerência hierárquica.
 */
export function validateSkillPopDocument(
  candidate: unknown,
  options: ValidateSkillOptions = {},
): SkillPopValidationResult {
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];
  const missingDeterministicTools: string[] = [];

  const parsedDoc = SkillPopDocumentSchema.safeParse(candidate);
  if (!parsedDoc.success) {
    for (const issue of parsedDoc.error.issues) {
      errors.push({
        code: "INVALID_FRONTMATTER_SCHEMA",
        field: issue.path.join(".") || undefined,
        message: issue.message,
      });
    }
    return {
      valid: false,
      errors,
      warnings,
      missingDeterministicTools,
    };
  }

  const doc = parsedDoc.data;
  const { frontmatter, instructions } = doc;

  // 1. Validação estrita do frontmatter
  const fmCheck = SkillPopFrontmatterSchema.safeParse(frontmatter);
  if (!fmCheck.success) {
    for (const issue of fmCheck.error.issues) {
      errors.push({
        code: "INVALID_FRONTMATTER_SCHEMA",
        field: `frontmatter.${issue.path.join(".")}`,
        message: issue.message,
      });
    }
  }

  // 2. Compatibilidade com Mastra Agent Skills spec (nome slug, descrição, limites)
  const mastraCheck = validateSkillMetadata({
    metadata: {
      name: frontmatter.name,
      description: frontmatter.description,
    },
    directoryName: options.directoryName,
    instructions,
  });

  if (!mastraCheck.valid) {
    for (const errMsg of mastraCheck.errors) {
      errors.push({
        code: "INVALID_MASTRA_SKILL_METADATA",
        field: "frontmatter.name",
        message: errMsg,
      });
    }
  }
  for (const warnMsg of mastraCheck.warnings) {
    warnings.push({
      code: "INVALID_MASTRA_SKILL_METADATA",
      message: warnMsg,
    });
  }

  // 3. Regra de governança absoluta: Ação Irreversível exige Aprovação Humana (requiresHitl === true)
  if (frontmatter.irreversibleAction !== null && !frontmatter.requiresHitl) {
    errors.push({
      code: "IRREVERSIBLE_ACTION_REQUIRES_HITL",
      field: "frontmatter.requiresHitl",
      message: `Ação Irreversível "${frontmatter.irreversibleAction}" exige requiresHitl: true (trava absoluta de Aprovação Humana).`,
    });
  }

  // 3b. Regra inversa de governança: requiresHitl sem Ação Irreversível declarada é inconsistência
  if (frontmatter.requiresHitl && frontmatter.irreversibleAction === null) {
    errors.push({
      code: "HITL_REQUIRES_IRREVERSIBLE_ACTION",
      field: "frontmatter.irreversibleAction",
      message: "requiresHitl: true exige uma Ação Irreversível declarada em irreversibleAction (null não é permitido).",
    });
  }

  // 4. Verificação de existência das Ferramentas Determinísticas referenciadas
  const knownTools = toToolSet(options.knownDeterministicTools);
  for (const toolId of frontmatter.requiredDeterministicTools) {
    if (!knownTools.has(toolId)) {
      missingDeterministicTools.push(toolId);
      errors.push({
        code: "UNKNOWN_DETERMINISTIC_TOOL",
        field: "frontmatter.requiredDeterministicTools",
        message: `Ferramenta Determinística "${toolId}" não está implementada/registrada em código. Sinalize a necessidade de implementação antes de ativar em produção.`,
      });
    }
  }

  // 4b. Capacidades externas contra a lista canônica (quando o chamador informa o catálogo)
  if (options.knownExternalCapabilities) {
    const knownCapabilities = toCapabilitySet(options.knownExternalCapabilities);
    for (const capability of frontmatter.requiredExternalCapabilities) {
      if (!knownCapabilities.has(capability)) {
        errors.push({
          code: "UNKNOWN_EXTERNAL_CAPABILITY",
          field: "frontmatter.requiredExternalCapabilities",
          message: `Capacidade externa "${capability}" não consta na lista canônica do catálogo.`,
        });
      }
    }
  }

  // 5. Coerência hierárquica (Nível 1 Diretor -> Nível 2 Especialista)
  const expectedDirector = SUBORDINATE_TO_DIRECTOR.get(frontmatter.agentId);
  if (expectedDirector && expectedDirector !== frontmatter.directorId) {
    errors.push({
      code: "DIRECTOR_MISMATCH",
      field: "frontmatter.directorId",
      message: `Agente canônico "${frontmatter.agentId}" pertence ao Diretor "${expectedDirector}", mas o POP declarou "${frontmatter.directorId}".`,
    });
  } else if (!CANONICAL_AGENT_SET.has(frontmatter.agentId)) {
    warnings.push({
      code: "CUSTOM_AGENT_SANDBOX_WARNING",
      field: "frontmatter.agentId",
      message: `Agente "${frontmatter.agentId}" não consta no catálogo canônico; requer validação em modo sandbox e Aprovação Humana (Nível 4) antes da ativação.`,
    });
  }

  // 6. Aderência estrutural às seções recomendadas da metodologia Máxima
  for (const section of RECOMMENDED_SECTION_PATTERNS) {
    if (!section.pattern.test(instructions)) {
      warnings.push({
        code: "MISSING_POP_SECTION",
        field: "instructions",
        message: `Seção recomendada ausente no corpo do POP: "${section.label}".`,
      });
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    missingDeterministicTools,
    document: doc,
  };
}

/**
 * Faz o parse e valida um conteúdo bruto de `SKILL.md` (ex.: rascunho criado pelo `arquiteto-agentes`).
 */
export function validateSkillPopMarkdown(
  rawMarkdown: string,
  options: ValidateSkillOptions = {},
): SkillPopValidationResult {
  try {
    const doc = parseSkillMarkdown(rawMarkdown, {
      source: options.source ?? "architect_sandbox",
    });
    return validateSkillPopDocument(doc, options);
  } catch (error) {
    const issues: ValidationIssue[] =
      error instanceof SkillParseError && error.issues && error.issues.length > 0
        ? error.issues.map((msg) => ({
            code: "INVALID_FRONTMATTER_SCHEMA" as const,
            message: msg,
          }))
        : [
            {
              code: "INVALID_MARKDOWN_OR_YAML" as const,
              message: error instanceof Error ? error.message : String(error),
            },
          ];

    return {
      valid: false,
      errors: issues,
      warnings: [],
      missingDeterministicTools: [],
    };
  }
}
