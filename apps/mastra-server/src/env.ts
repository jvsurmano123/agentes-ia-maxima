/**
 * Carregamento automático de `.env` no boot do `@maxima/mastra-server`.
 *
 * Ordem: `apps/mastra-server/.env` e depois `.env` da raiz do monorepo. Arquivos
 * ausentes são ignorados e variáveis JÁ definidas no ambiente (ex.: passadas pelo
 * shell, Docker ou CI) NUNCA são sobrescritas. Valores nunca são registrados em log.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import { mascararTexto } from "@maxima/shared-types";

const APP_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** Caminhos padrão: `.env` do app e `.env` da raiz do monorepo. */
export const DEFAULT_ENV_FILES: readonly string[] = [resolve(APP_DIR, ".env"), resolve(APP_DIR, "../../.env")];

export interface LoadEnvResult {
  /** Arquivos efetivamente lidos (apenas caminhos — nunca valores). */
  arquivos: string[];
  /** Quantidade de variáveis aplicadas (que ainda não existiam no ambiente). */
  aplicadas: number;
}

export function loadEnvFiles(
  files: readonly string[] = DEFAULT_ENV_FILES,
  target: Record<string, string | undefined> = process.env,
): LoadEnvResult {
  const out: LoadEnvResult = { arquivos: [], aplicadas: 0 };
  for (const file of files) {
    if (!existsSync(file)) continue;
    let parsed: Record<string, string>;
    try {
      parsed = parseEnv(readFileSync(file, "utf8")) as Record<string, string>;
    } catch {
      // Arquivo ilegível/malformado: ignorado sem expor conteúdo.
      continue;
    }
    out.arquivos.push(file);
    for (const [key, value] of Object.entries(parsed)) {
      if (target[key] === undefined) {
        target[key] = value;
        out.aplicadas += 1;
      }
    }
  }
  return out;
}

/** O erro do banco repete a consulta, os parâmetros e os valores gravados: fica só o que identifica a falha. */
function semDadosDoBanco(message: string): string {
  return message
    .replace(/Failed query:[\s\S]*/, "Falha na consulta ao banco.")
    .replace(/(invalid input (?:syntax|value) for [^:]+: )[\s\S]*/i, "$1***")
    .replace(/(Failing row contains )[\s\S]*/i, "$1***")
    .replace(/(Key \([^)]*\)=)\(((?=[^)]*\p{L})[^)]*)\)/giu, "$1(***)");
}

/**
 * Texto de um erro para log e auditoria, sem segredo, contato nem dado gravado. Erro do banco traz valores em
 * formatos demais para limpar um a um: com SQLSTATE em qualquer causa, fica só um texto fixo e o código.
 */
export function textoDoErro(error: unknown): string {
  for (let e: unknown = error, i = 0; typeof e === "object" && e !== null && i < 10; e = (e as { cause?: unknown }).cause, i += 1) {
    const codigo = (e as { code?: unknown }).code;
    if (typeof codigo === "string" && /^(?=.*\d)[0-9A-Z]{5}$/.test(codigo)) return `Falha na consulta ao banco. [SQLSTATE ${codigo}]`;
  }
  return redactSecrets(error instanceof Error ? error.message : String(error));
}

/** Tira de uma mensagem de erro as credenciais e os contatos do WhatsApp (nunca logar nenhum dos dois). */
export function redactSecrets(message: string): string {
  message = semDadosDoBanco(message);
  // Credenciais primeiro: a máscara de dígitos partiria uma chave no meio.
  return mascararTexto(
    message
      .replace(/(postgres(?:ql)?:\/\/)[^\s'"]+/gi, "$1***")
      .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, "$1***")
      .replace(/\b(sk-[A-Za-z0-9_-]{6,}|gsk_[A-Za-z0-9]{10,}|AIza[0-9A-Za-z_-]{10,})\b/g, "***"),
  );
}
