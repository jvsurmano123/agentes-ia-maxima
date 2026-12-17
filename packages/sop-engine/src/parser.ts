import fs from "node:fs";
import path from "node:path";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import {
  SkillPopDocumentSchema,
  SkillPopFrontmatterSchema,
  type SkillPopDocument,
  type SkillPopFrontmatter,
} from "@maxima/shared-types";

export type SkillPopSource = SkillPopDocument["source"];

export class SkillParseError extends Error {
  public readonly filePath?: string;
  public readonly issues?: readonly string[];

  constructor(message: string, options?: { filePath?: string; issues?: readonly string[]; cause?: unknown }) {
    super(message, { cause: options?.cause });
    this.name = "SkillParseError";
    this.filePath = options?.filePath;
    this.issues = options?.issues;
  }
}

export interface ParseSkillMarkdownOptions {
  source?: SkillPopSource;
  references?: Record<string, string>;
  filePath?: string;
}

const FRONTMATTER_REGEX = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n([\s\S]*))?$/;

/**
 * Extracts raw YAML frontmatter text and Markdown body from a SKILL.md string.
 */
export function splitFrontmatterAndBody(
  rawContent: string,
  filePath?: string,
): { frontmatterYaml: string; body: string } {
  const normalized = rawContent.replace(/^\uFEFF/, "");
  const match = FRONTMATTER_REGEX.exec(normalized);

  if (!match) {
    throw new SkillParseError(
      `SKILL.md inválido${filePath ? ` (${filePath})` : ""}: frontmatter YAML delimitado por "---" não encontrado.`,
      { filePath },
    );
  }

  const frontmatterYaml = match[1] ?? "";
  const body = (match[2] ?? "").trim();

  return { frontmatterYaml, body };
}

/**
 * Parses raw SKILL.md content (YAML frontmatter + Markdown instructions body)
 * and validates strictly against `SkillPopFrontmatterSchema` and `SkillPopDocumentSchema`.
 */
export function parseSkillMarkdown(
  rawContent: string,
  options: ParseSkillMarkdownOptions = {},
): SkillPopDocument {
  const { source = "canonical_git", references = {}, filePath } = options;
  const { frontmatterYaml, body } = splitFrontmatterAndBody(rawContent, filePath);

  let parsedYaml: unknown;
  try {
    parsedYaml = parseYaml(frontmatterYaml);
  } catch (error) {
    throw new SkillParseError(
      `Erro ao interpretar YAML do frontmatter${filePath ? ` em ${filePath}` : ""}: ${
        error instanceof Error ? error.message : String(error)
      }`,
      { filePath, cause: error },
    );
  }

  const frontmatterResult = SkillPopFrontmatterSchema.safeParse(parsedYaml);
  if (!frontmatterResult.success) {
    const issues = frontmatterResult.error.issues.map(
      (issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`,
    );
    throw new SkillParseError(
      `Frontmatter inválido${filePath ? ` em ${filePath}` : ""}: ${issues.join("; ")}`,
      { filePath, issues },
    );
  }

  const docResult = SkillPopDocumentSchema.safeParse({
    frontmatter: frontmatterResult.data,
    instructions: body,
    references,
    source,
  });

  if (!docResult.success) {
    const issues = docResult.error.issues.map(
      (issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`,
    );
    throw new SkillParseError(
      `Documento SKILL.md inválido${filePath ? ` em ${filePath}` : ""}: ${issues.join("; ")}`,
      { filePath, issues },
    );
  }

  return docResult.data;
}

/**
 * Loads all sibling Markdown reference files under `<skillDir>/references/` recursively.
 * Keys are POSIX-normalized paths relative to `references/` (e.g., `"checklist.md"`).
 */
export function readSkillReferences(skillDir: string): Record<string, string> {
  const referencesDir = path.join(skillDir, "references");
  if (!fs.existsSync(referencesDir)) {
    return {};
  }

  const stat = fs.statSync(referencesDir);
  if (!stat.isDirectory()) {
    return {};
  }

  const references: Record<string, string> = {};

  const walk = (currentDir: string): void => {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".md")) {
        const relKey = path.relative(referencesDir, fullPath).split(path.sep).join("/");
        references[relKey] = fs.readFileSync(fullPath, "utf-8");
      }
    }
  };

  walk(referencesDir);
  return references;
}

/**
 * Reads and parses a `SKILL.md` file from disk along with its optional sibling `references/*.md` files.
 */
export function parseSkillFile(
  skillMdPath: string,
  source: SkillPopSource = "canonical_git",
): SkillPopDocument {
  const resolvedPath = path.resolve(skillMdPath);
  if (!fs.existsSync(resolvedPath)) {
    throw new SkillParseError(`Arquivo SKILL.md não encontrado: ${resolvedPath}`, {
      filePath: resolvedPath,
    });
  }

  const rawContent = fs.readFileSync(resolvedPath, "utf-8");
  const skillDir = path.dirname(resolvedPath);
  const references = readSkillReferences(skillDir);

  return parseSkillMarkdown(rawContent, {
    source,
    references,
    filePath: resolvedPath,
  });
}

/**
 * Reads and parses a skill directory containing a `SKILL.md` file and optional `references/*.md`.
 */
export function parseSkillDirectory(
  skillDir: string,
  source: SkillPopSource = "canonical_git",
): SkillPopDocument {
  return parseSkillFile(path.join(skillDir, "SKILL.md"), source);
}

/**
 * Serializes a `SkillPopFrontmatter` + Markdown body into a canonical `SKILL.md` string.
 */
export function serializeSkillMarkdown(
  frontmatter: SkillPopFrontmatter,
  instructions: string,
): string {
  const validated = SkillPopFrontmatterSchema.parse(frontmatter);
  const yamlBlock = stringifyYaml(validated).trimEnd();
  return `---\n${yamlBlock}\n---\n\n${instructions.trim()}\n`;
}
