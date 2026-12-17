import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DIRECTOR_TO_SUBORDINATES,
  type SkillPopDocument,
} from "@maxima/shared-types";
import { parseSkillFile, SkillParseError } from "./parser.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/**
 * Diretório padrão dos POPs canônicos no monorepo (`<repo-root>/sops`).
 */
export const DEFAULT_SOPS_DIR = path.resolve(__dirname, "../../../sops");

export interface LoadSkillsOptions {
  /** Diretório raiz onde buscar `SKILL.md` recursivamente. Padrão: `<repo-root>/sops`. */
  sopsDir?: string;
  /** Ignora o cache em memória e recarrega do disco. */
  forceReload?: boolean;
}

const canonicalSkillsCache = new Map<string, readonly SkillPopDocument[]>();

function discoverSkillFilesRecursively(rootDir: string): string[] {
  if (!fs.existsSync(rootDir)) {
    throw new SkillParseError(`Diretório de POPs não encontrado: ${rootDir}`, {
      filePath: rootDir,
    });
  }

  const skillFiles: string[] = [];

  const walk = (currentDir: string): void => {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        // Ignora pastas auxiliares de referências/scripts/assets dentro de um POP
        if (entry.name === "references" || entry.name === "scripts" || entry.name === "assets") {
          continue;
        }
        walk(fullPath);
      } else if (entry.isFile() && entry.name === "SKILL.md") {
        skillFiles.push(fullPath);
      }
    }
  };

  walk(rootDir);
  return skillFiles;
}

/**
 * Carrega recursivamente todos os POPs canônicos (`SKILL.md` + `references/*.md`)
 * a partir de `sops/`, valida-os estritamente e mantém cache em memória por diretório.
 */
export function loadCanonicalSkills(options: LoadSkillsOptions = {}): readonly SkillPopDocument[] {
  const resolvedDir = path.resolve(options.sopsDir ?? DEFAULT_SOPS_DIR);

  if (!options.forceReload) {
    const cached = canonicalSkillsCache.get(resolvedDir);
    if (cached) {
      return cached;
    }
  }

  const files = discoverSkillFilesRecursively(resolvedDir);
  const seenNames = new Map<string, string>();
  const documents: SkillPopDocument[] = [];

  for (const skillFile of files) {
    const doc = parseSkillFile(skillFile, "canonical_git");
    const existingPath = seenNames.get(doc.frontmatter.name);
    if (existingPath) {
      throw new SkillParseError(
        `Nome de POP duplicado "${doc.frontmatter.name}" encontrado em ${skillFile} e ${existingPath}.`,
        { filePath: skillFile },
      );
    }
    seenNames.set(doc.frontmatter.name, skillFile);
    documents.push(doc);
  }

  const frozen = Object.freeze(documents);
  canonicalSkillsCache.set(resolvedDir, frozen);
  return frozen;
}

/**
 * Limpa o cache em memória de POPs canônicos (útil em testes ou hot-reload).
 */
export function clearSkillCache(sopsDir?: string): void {
  if (sopsDir) {
    canonicalSkillsCache.delete(path.resolve(sopsDir));
  } else {
    canonicalSkillsCache.clear();
  }
}

/**
 * Lista todos os POPs canônicos carregados.
 */
export function listAllSkills(options: LoadSkillsOptions = {}): readonly SkillPopDocument[] {
  return loadCanonicalSkills(options);
}

/**
 * Busca um POP canônico pelo seu `frontmatter.name`.
 */
export function getSkillByName(
  skillName: string,
  options: LoadSkillsOptions = {},
): SkillPopDocument | undefined {
  const all = loadCanonicalSkills(options);
  return all.find((doc) => doc.frontmatter.name === skillName);
}

/**
 * Retorna todos os POPs canônicos pertencentes a um agente especialista específico (`agentId`).
 */
export function getSkillsForAgent(
  agentId: string,
  options: LoadSkillsOptions = {},
): SkillPopDocument[] {
  const all = loadCanonicalSkills(options);
  return all.filter((doc) => doc.frontmatter.agentId === agentId);
}

/**
 * Retorna todos os POPs canônicos sob responsabilidade de um Diretor de Nível 1 (`directorId`),
 * cobrindo tanto correspondência direta em `frontmatter.directorId` quanto os subordinados
 * mapeados em `DIRECTOR_TO_SUBORDINATES`.
 */
export function getSkillsForDirector(
  directorId: string,
  options: LoadSkillsOptions = {},
): SkillPopDocument[] {
  const all = loadCanonicalSkills(options);
  const subordinates = new Set<string>(DIRECTOR_TO_SUBORDINATES[directorId] ?? []);

  return all.filter(
    (doc) =>
      doc.frontmatter.directorId === directorId || subordinates.has(doc.frontmatter.agentId),
  );
}
