/**
 * Provedores de IA (cofre Cross-Model): rótulos, exibição mascarada de chaves e prontidão da
 * Auditoria Cross-Model. O console NUNCA recebe a chave em texto puro — apenas `keyHint`.
 */
import { LLM_PROVIDER_ENV_KEYS, LLM_PROVIDER_LABELS } from "@maxima/shared-types";
import type { LlmProvider, ProvedorLlmStatus } from "@maxima/shared-types";

export const ROTULOS_ORIGEM_PROVEDOR: Record<ProvedorLlmStatus["origem"], string> = {
  cofre: "Cofre",
  ambiente: "Variável de ambiente",
  ausente: "Não configurado",
};

export const DESCRICOES_ORIGEM_PROVEDOR: Record<ProvedorLlmStatus["origem"], string> = {
  cofre: "Chave cifrada (AES-256-GCM) no cofre desta Organização.",
  ambiente: "Chave lida da variável de ambiente do mastra-server (fallback global).",
  ausente: "Nenhuma chave disponível — esta família de modelo não pode ser usada.",
};

export const DOT_ORIGEM_PROVEDOR: Record<ProvedorLlmStatus["origem"], string> = {
  cofre: "is-green",
  ambiente: "is-blue",
  ausente: "is-gray",
};

/** Prefixo típico da chave de cada provedor (apenas como placeholder do campo). */
export const PLACEHOLDER_CHAVE: Record<LlmProvider, string> = {
  anthropic: "sk-ant-…",
  google: "AIza…",
  openai: "sk-…",
  deepseek: "sk-…",
};

export function rotuloProvedor(provider: LlmProvider): string {
  return LLM_PROVIDER_LABELS[provider];
}

export function variavelAmbiente(provider: LlmProvider): string {
  return LLM_PROVIDER_ENV_KEYS[provider];
}

/**
 * Máscara de exibição: `sk-ant-api03-abc…wxyz` → `sk-a…wxyz`. Usada como defesa em
 * profundidade caso um `keyHint` chegue sem máscara (nunca mostra mais que 8 caracteres).
 */
export function mascararChave(valor: string): string {
  const limpo = valor.trim();
  if (limpo.length === 0) return "";
  if (limpo.length <= 8) return "•".repeat(limpo.length);
  return `${limpo.slice(0, 4)}…${limpo.slice(-4)}`;
}

/** Texto exibido no card do provedor para a dica da chave. */
export function exibirDicaChave(keyHint: string | null | undefined, origem: ProvedorLlmStatus["origem"]): string {
  if (origem === "ausente") return "Sem chave";
  if (!keyHint) return origem === "ambiente" ? "Definida no servidor" : "Chave cifrada";
  const pareceMascarada = /[…*•]|\.{3}/.test(keyHint);
  return pareceMascarada && keyHint.length <= 24 ? keyHint : mascararChave(keyHint.replace(/[…*•]|\.{3}/g, ""));
}

/** Família (provedor) de um id de modelo `provider/modelo` (ex.: `anthropic/claude-sonnet-4-6`). */
export function familiaDoModelo(modelo: string | null | undefined): LlmProvider | null {
  if (!modelo) return null;
  const prefixo = modelo.split("/")[0]?.toLowerCase() ?? "";
  if (prefixo === "anthropic" || prefixo.startsWith("claude")) return "anthropic";
  if (prefixo === "google" || prefixo === "gemini" || prefixo.startsWith("gemini")) return "google";
  if (prefixo === "openai" || prefixo.startsWith("gpt") || prefixo.startsWith("o1") || prefixo.startsWith("o3")) {
    return "openai";
  }
  if (prefixo === "deepseek" || prefixo.startsWith("deepseek")) return "deepseek";
  return null;
}

export interface ProntidaoCrossModel {
  pronta: boolean;
  total: number;
  rotulo: string;
  detalhe: string;
}

/** Badge "N famílias independentes ativas" — pronta quando há ≥ 2 famílias (Executor ≠ Auditor). */
export function prontidaoCrossModel(familiasAtivas: readonly LlmProvider[]): ProntidaoCrossModel {
  const unicas = [...new Set(familiasAtivas)];
  const total = unicas.length;
  const rotulo =
    total === 0
      ? "Nenhuma família ativa"
      : `${total} ${total === 1 ? "família independente ativa" : "famílias independentes ativas"}`;
  const pronta = total >= 2;
  const detalhe = pronta
    ? `Auditoria Cross-Model pronta: ${unicas.map(rotuloProvedor).join(", ")}.`
    : "Ative ao menos 2 famílias de modelo para o Auditor divergir do Executor.";
  return { pronta, total, rotulo, detalhe };
}
