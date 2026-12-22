/**
 * Cofre de credenciais das Concessões de Ferramenta (AES-256-GCM).
 *
 * - Chave estritamente de 32 bytes (Buffer/Uint8Array ou string hex de 64 caracteres).
 * - IV aleatório de 12 bytes por cifragem (recomendação NIST SP 800-38D para GCM).
 * - Auth tag de 16 bytes verificada na decifragem (adulteração => erro).
 * - AAD opcional vincula o segredo ao seu dono (ex.: `organization_id` + id da concessão),
 *   impedindo que um envelope seja copiado para a linha de outra Organização.
 *
 * Formato do envelope persistido: `v1:<iv b64url>:<tag b64url>:<ciphertext b64url>`.
 */
import { createCipheriv, createDecipheriv, randomBytes, timingSafeEqual } from "node:crypto";

export const VAULT_ENVELOPE_VERSION = "v1";
const ALGORITHM = "aes-256-gcm";
const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;

export type VaultErrorCode =
  | "CHAVE_INVALIDA"
  | "ENVELOPE_INVALIDO"
  | "VERSAO_NAO_SUPORTADA"
  | "FALHA_AUTENTICACAO";

export class VaultError extends Error {
  readonly code: VaultErrorCode;
  constructor(code: VaultErrorCode, message: string) {
    super(message);
    this.name = "VaultError";
    this.code = code;
  }
}

export type VaultKeyInput = Buffer | Uint8Array | string;

export interface VaultCipherOptions {
  /** Additional Authenticated Data — deve ser idêntico na cifragem e decifragem. */
  aad?: string;
}

/**
 * Normaliza e valida a chave mestra. Aceita somente 32 bytes binários ou 64 caracteres hex.
 * Rejeita chaves triviais (todos os bytes iguais).
 */
export function parseVaultKey(key: VaultKeyInput): Buffer {
  let buf: Buffer;
  if (typeof key === "string") {
    const trimmed = key.trim();
    if (!/^[0-9a-fA-F]{64}$/.test(trimmed)) {
      throw new VaultError(
        "CHAVE_INVALIDA",
        "A chave do cofre deve ter exatamente 32 bytes (64 caracteres hexadecimais).",
      );
    }
    buf = Buffer.from(trimmed, "hex");
  } else if (key instanceof Uint8Array) {
    buf = Buffer.from(key);
  } else {
    throw new VaultError("CHAVE_INVALIDA", "Tipo de chave do cofre não suportado.");
  }
  if (buf.length !== KEY_BYTES) {
    throw new VaultError(
      "CHAVE_INVALIDA",
      `A chave do cofre deve ter exatamente ${KEY_BYTES} bytes (recebido: ${buf.length}).`,
    );
  }
  const first = buf[0];
  if (buf.every((b) => b === first)) {
    throw new VaultError("CHAVE_INVALIDA", "A chave do cofre é trivial (todos os bytes iguais).");
  }
  return buf;
}

/** Lê `CREDENTIALS_ENCRYPTION_KEY` do ambiente e valida (lança se ausente/inválida). */
export function loadVaultKeyFromEnv(
  env: Record<string, string | undefined> = process.env,
  variable = "CREDENTIALS_ENCRYPTION_KEY",
): Buffer {
  const raw = env[variable];
  if (!raw) {
    throw new VaultError("CHAVE_INVALIDA", `Variável de ambiente ${variable} não definida.`);
  }
  return parseVaultKey(raw);
}

export function encryptSecret(
  plaintext: string,
  key: VaultKeyInput,
  options: VaultCipherOptions = {},
): string {
  if (typeof plaintext !== "string") {
    throw new TypeError("encryptSecret espera uma string.");
  }
  const keyBuf = parseVaultKey(key);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, keyBuf, iv, { authTagLength: TAG_BYTES });
  if (options.aad !== undefined) cipher.setAAD(Buffer.from(options.aad, "utf8"));
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [
    VAULT_ENVELOPE_VERSION,
    iv.toString("base64url"),
    tag.toString("base64url"),
    ciphertext.toString("base64url"),
  ].join(":");
}

const B64URL = /^[A-Za-z0-9_-]*$/;

export function decryptSecret(
  envelope: string,
  key: VaultKeyInput,
  options: VaultCipherOptions = {},
): string {
  const keyBuf = parseVaultKey(key);
  if (typeof envelope !== "string") {
    throw new VaultError("ENVELOPE_INVALIDO", "Envelope do cofre ausente.");
  }
  const parts = envelope.split(":");
  if (parts.length !== 4) {
    throw new VaultError("ENVELOPE_INVALIDO", "Envelope do cofre malformado.");
  }
  const [version, ivB64, tagB64, ctB64] = parts as [string, string, string, string];
  if (version !== VAULT_ENVELOPE_VERSION) {
    throw new VaultError("VERSAO_NAO_SUPORTADA", `Versão de envelope não suportada: ${version}.`);
  }
  if (![ivB64, tagB64, ctB64].every((p) => B64URL.test(p))) {
    throw new VaultError("ENVELOPE_INVALIDO", "Envelope do cofre com codificação inválida.");
  }
  const iv = Buffer.from(ivB64, "base64url");
  const tag = Buffer.from(tagB64, "base64url");
  const ciphertext = Buffer.from(ctB64, "base64url");
  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) {
    throw new VaultError("ENVELOPE_INVALIDO", "IV ou auth tag com tamanho inválido.");
  }
  try {
    const decipher = createDecipheriv(ALGORITHM, keyBuf, iv, { authTagLength: TAG_BYTES });
    if (options.aad !== undefined) decipher.setAAD(Buffer.from(options.aad, "utf8"));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  } catch {
    // Mensagem genérica: não revela se a falha foi chave errada, AAD errado ou adulteração.
    throw new VaultError(
      "FALHA_AUTENTICACAO",
      "Falha ao decifrar credencial: chave incorreta ou envelope adulterado.",
    );
  }
}

/** true se a string tem o formato de envelope do cofre (não valida criptograficamente). */
export function isVaultEnvelope(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const parts = value.split(":");
  return parts.length === 4 && parts[0] === VAULT_ENVELOPE_VERSION && parts.slice(1).every((p) => B64URL.test(p));
}

/** Comparação em tempo constante de duas chaves (útil para rotação). */
export function vaultKeysEqual(a: VaultKeyInput, b: VaultKeyInput): boolean {
  return timingSafeEqual(parseVaultKey(a), parseVaultKey(b));
}
