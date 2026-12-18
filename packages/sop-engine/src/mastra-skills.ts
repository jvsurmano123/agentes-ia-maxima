import fs from "node:fs";
import path from "node:path";
import {
  createSkill,
  resolveAgentSkills,
  type AgentSkillsResolver,
  type InlineSkill,
  type WorkspaceSkills,
} from "@mastra/core/skills";
import { LocalFilesystem, Workspace } from "@mastra/core/workspace";
import { FICHA_ORGANIZACAO_KEYS, type RequestContextData, type SkillPopDocument } from "@maxima/shared-types";
import { DEFAULT_SOPS_DIR, loadCanonicalSkills } from "./loader.js";

export type MethodologyParams = Record<string, unknown>;

export interface ResolveSkillsForContextInput {
  /** Contexto de requisição resolvido para o usuário/Organização atual. */
  requestContext: Pick<
    RequestContextData,
    "organizationId" | "organizationSlug" | "maxNivelPermissao"
  > &
    Partial<RequestContextData>;
  /** Identificador do agente especialista (ex.: `fazenda-confinamento`). */
  agentId: string;
  /** POPs canônicos carregados do Git. Quando omitido, carrega do `sopsDir` padrão em cache. */
  canonicalSkills?: readonly SkillPopDocument[];
  /** POPs dinâmicos ou sobrescritas (overrides) ativas da Organização (vindas do banco de governança). */
  orgDynamicSkills?: readonly SkillPopDocument[];
  /** Parâmetros de metodologia personalizados da Organização (ex.: tolerância de balança, margem mínima, horários, tom de voz). */
  orgMethodologyParams?: MethodologyParams;
  /** Permite incluir POPs em `architect_sandbox` (somente para testes em sandbox; padrão `false`). */
  includeSandbox?: boolean;
  /** Diretório alternativo de `sops/` caso `canonicalSkills` não seja informado. */
  sopsDir?: string;
}

export interface ResolvedSkillsResult {
  /** Skills nativos do Mastra (`createSkill`) prontos para passar em `new Agent({ skills })`. */
  skills: InlineSkill[];
  /** Documentos `SkillPopDocument` mesclados e com parâmetros da Organização injetados (sem mutar os originais). */
  documents: SkillPopDocument[];
  /** POPs do agente que foram bloqueados por insuficiência de Nível de Permissão. */
  blockedByPermission: SkillPopDocument[];
  /** Visão `WorkspaceSkills` pronta para `skill_search`, `skill` e `skill_read` no Mastra. */
  workspaceSkills: WorkspaceSkills;
}

function formatParamValue(value: unknown): string {
  if (value === null || value === undefined) {
    return "não definido";
  }
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return JSON.stringify(value);
}

/**
 * Formata parâmetros de metodologia específicos da Organização como uma seção Markdown
 * limpa, anexada em memória sem alterar nenhum arquivo canônico do Git.
 */
export function renderOrgMethodologyParamsSection(
  orgMethodologyParams: MethodologyParams,
  organizationSlug?: string,
): string {
  // A Ficha da Organização (metas, organograma, estilo, fontes) entra nas instruções do
  // agente; aqui ficam só os parâmetros escalares que personalizam o POP.
  const entries = Object.entries(orgMethodologyParams).filter(
    ([k, v]) => v !== undefined && !(FICHA_ORGANIZACAO_KEYS as readonly string[]).includes(k),
  );
  if (entries.length === 0) {
    return "";
  }

  const headerSuffix = organizationSlug ? ` (${organizationSlug})` : "";
  const lines = [
    `## Parâmetros da Organização${headerSuffix}`,
    "",
    "Os limiares e preferências abaixo personalizam a execução deste POP para a Organização atual e prevalecem sobre os valores-referência padrão da metodologia quando aplicável:",
    "",
    ...entries.map(([key, value]) => `- **${key}:** ${formatParamValue(value)}`),
  ];

  return lines.join("\n");
}

/**
 * Retorna uma nova cópia imutável do `SkillPopDocument` com os parâmetros de metodologia
 * da Organização injetados nas instruções. Nunca muta o documento original.
 */
export function injectMethodologyParams(
  doc: SkillPopDocument,
  orgMethodologyParams?: MethodologyParams,
  organizationSlug?: string,
): SkillPopDocument {
  if (!orgMethodologyParams || Object.keys(orgMethodologyParams).length === 0) {
    return {
      frontmatter: { ...doc.frontmatter },
      instructions: doc.instructions,
      references: { ...doc.references },
      source: doc.source,
    };
  }

  const section = renderOrgMethodologyParamsSection(orgMethodologyParams, organizationSlug);
  const injectedInstructions = section
    ? `${doc.instructions.trimEnd()}\n\n${section}`
    : doc.instructions;

  return {
    frontmatter: { ...doc.frontmatter },
    instructions: injectedInstructions,
    references: { ...doc.references },
    source: doc.source,
  };
}

/**
 * Converte um `SkillPopDocument` (já mesclado ou canônico) em um `InlineSkill` nativo
 * do Mastra usando `createSkill()` de `@mastra/core/skills`.
 */
export function toMastraSkill(
  doc: SkillPopDocument,
  orgMethodologyParams?: MethodologyParams,
  organizationSlug?: string,
): InlineSkill {
  const prepared = injectMethodologyParams(doc, orgMethodologyParams, organizationSlug);
  const { frontmatter, instructions, references, source } = prepared;

  const hasReferences = Object.keys(references).length > 0;

  return createSkill({
    name: frontmatter.name,
    description: frontmatter.description,
    instructions,
    references: hasReferences ? { ...references } : undefined,
    metadata: {
      agentId: frontmatter.agentId,
      directorId: frontmatter.directorId,
      front: frontmatter.front,
      minNivelPermissao: frontmatter.minNivelPermissao,
      triggers: [...frontmatter.triggers],
      requiredDeterministicTools: [...frontmatter.requiredDeterministicTools],
      requiredExternalCapabilities: [...frontmatter.requiredExternalCapabilities],
      requiresCrossModelAudit: frontmatter.requiresCrossModelAudit,
      requiresHitl: frontmatter.requiresHitl,
      irreversibleAction: frontmatter.irreversibleAction,
      version: frontmatter.version,
      source,
    },
  });
}

/**
 * Resolve dinamicamente os POPs/Skills aplicáveis a um agente e contexto de requisição:
 * 1. Seleciona POPs canônicos e dinâmicos/overrides do `agentId` informado;
 * 2. Aplica precedência de overrides da Organização sobre POPs canônicos de mesmo `name`;
 * 3. Filtra por `requestContext.maxNivelPermissao >= skill.frontmatter.minNivelPermissao`;
 * 4. Injeta `orgMethodologyParams` em cópia imutável das instruções;
 * 5. Converte para `InlineSkill[]` nativos do Mastra (`createSkill`) e `WorkspaceSkills`.
 */
export function resolveSkillsForContext(
  input: ResolveSkillsForContextInput,
): ResolvedSkillsResult {
  const {
    requestContext,
    agentId,
    canonicalSkills,
    orgDynamicSkills = [],
    orgMethodologyParams,
    includeSandbox = false,
    sopsDir,
  } = input;

  const baseCanonical = canonicalSkills ?? loadCanonicalSkills({ sopsDir });

  // 1. Mescla POPs canônicos com overrides dinâmicos da Organização (mesmo `name` -> override vence)
  const mergedByName = new Map<string, SkillPopDocument>();

  for (const doc of baseCanonical) {
    if (doc.frontmatter.agentId !== agentId) {
      continue;
    }
    if (doc.source === "architect_sandbox" && !includeSandbox) {
      continue;
    }
    mergedByName.set(doc.frontmatter.name, doc);
  }

  for (const dynamicDoc of orgDynamicSkills) {
    if (dynamicDoc.frontmatter.agentId !== agentId) {
      continue;
    }
    if (dynamicDoc.source === "architect_sandbox" && !includeSandbox) {
      continue;
    }
    mergedByName.set(dynamicDoc.frontmatter.name, dynamicDoc);
  }

  // 2. Filtra por Nível de Permissão do usuário no RequestContext
  const allowedDocs: SkillPopDocument[] = [];
  const blockedByPermission: SkillPopDocument[] = [];

  for (const doc of mergedByName.values()) {
    if (requestContext.maxNivelPermissao >= doc.frontmatter.minNivelPermissao) {
      allowedDocs.push(
        injectMethodologyParams(doc, orgMethodologyParams, requestContext.organizationSlug),
      );
    } else {
      blockedByPermission.push(doc);
    }
  }

  // 3. Converte para Mastra InlineSkill nativo via createSkill()
  const skills = allowedDocs.map((doc) => toMastraSkill(doc));
  const workspaceSkills = resolveAgentSkills(skills);

  return {
    skills,
    documents: allowedDocs,
    blockedByPermission,
    workspaceSkills,
  };
}

/**
 * Cria um `AgentSkillsResolver` dinâmico compatível diretamente com `new Agent({ skills })`
 * no Mastra, lendo o `RequestContextData` da requisição.
 */
export function createDynamicSkillsResolver(config: {
  agentId: string;
  canonicalSkills?: readonly SkillPopDocument[];
  getOrgDynamicSkills?: (
    organizationId: string,
    agentId: string,
  ) => readonly SkillPopDocument[] | Promise<readonly SkillPopDocument[]>;
  getOrgMethodologyParams?: (
    organizationId: string,
  ) => MethodologyParams | Promise<MethodologyParams>;
  sopsDir?: string;
}): AgentSkillsResolver {
  return async ({ requestContext }) => {
    const maximaCtx = requestContext.get("maxima") as RequestContextData | undefined;
    if (!maximaCtx) {
      return [];
    }

    const [orgDynamicSkills, orgMethodologyParams] = await Promise.all([
      config.getOrgDynamicSkills
        ? config.getOrgDynamicSkills(maximaCtx.organizationId, config.agentId)
        : [],
      config.getOrgMethodologyParams
        ? config.getOrgMethodologyParams(maximaCtx.organizationId)
        : undefined,
    ]);

    const resolved = resolveSkillsForContext({
      requestContext: maximaCtx,
      agentId: config.agentId,
      canonicalSkills: config.canonicalSkills,
      orgDynamicSkills,
      orgMethodologyParams,
      sopsDir: config.sopsDir,
    });

    return resolved.skills;
  };
}

/**
 * Cria um Mastra `Workspace` com `LocalFilesystem` apontando para os diretórios de POPs
 * canônicos em `sops/`, permitindo descoberta nativa via `workspace.skills`.
 */
export function createCanonicalSopsWorkspace(sopsDir: string = DEFAULT_SOPS_DIR): Workspace {
  const resolvedRoot = path.resolve(sopsDir);
  return new Workspace({
    id: "maxima-canonical-sops",
    name: "Máxima Canonical POPs",
    filesystem: new LocalFilesystem({
      basePath: resolvedRoot,
      readOnly: true,
    }),
    skills: listCanonicalSkillRoots(resolvedRoot),
  });
}

/**
 * Diretórios-raiz de POPs (`<frente>/<area>`) descobertos em `sops/`. Cada um contém
 * subpastas `<pop>/SKILL.md`. A estrutura espelha o organograma (ADR-0011).
 */
export function listCanonicalSkillRoots(sopsDir: string = DEFAULT_SOPS_DIR): string[] {
  const root = path.resolve(sopsDir);
  const roots: string[] = [];
  for (const frente of fs.readdirSync(root, { withFileTypes: true })) {
    if (!frente.isDirectory()) continue;
    for (const area of fs.readdirSync(path.join(root, frente.name), { withFileTypes: true })) {
      if (area.isDirectory()) roots.push(`${frente.name}/${area.name}`);
    }
  }
  return roots.sort();
}
