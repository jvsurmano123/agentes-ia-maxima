import type { AcaoIrreversivelTipo } from "@maxima/shared-types";

/** Valor da ação em centavos inteiros, lido só do conteúdo que será executado. */
export type Valor =
  | { situacao: "legivel"; centavos: bigint }
  | { situacao: "ilegivel"; centavos: null }
  | { situacao: "nao_se_aplica"; centavos: null };

export const VALOR_ILEGIVEL: Valor = { situacao: "ilegivel", centavos: null };
export const SEM_VALOR: Valor = { situacao: "nao_se_aplica", centavos: null };

/** R$ 50.000,00: até aqui, uma pessoa. */
export const LIMITE_DA_DUPLA_CENTAVOS = 5_000_000n;

const ACOES_SEM_VALOR: ReadonlySet<AcaoIrreversivelTipo> = new Set(["publicacao_marketing", "ativacao_agente_sandbox"]);

/**
 * Lê `campo` (caminho com pontos, vindo da configuração da concessão) como número em reais.
 * Ausente, texto, zero, negativo, impreciso ou com mais de 2 casas é ilegível.
 */
export function lerValorCentavos(payload: unknown, campo: string | null): Valor {
  const bruto = campo ? campo.split(".").reduce(lerPropriedade, payload) : undefined;
  if (typeof bruto !== "number" || !(bruto > 0) || bruto > Number.MAX_SAFE_INTEGER / 100) return VALOR_ILEGIVEL;
  const partes = /^(\d+)(?:\.(\d{1,2}))?$/.exec(String(bruto));
  if (!partes) return VALOR_ILEGIVEL;
  return { situacao: "legivel", centavos: BigInt(`${partes[1]}${(partes[2] ?? "").padEnd(2, "0")}`) };
}

const lerPropriedade = (alvo: unknown, chave: string): unknown =>
  typeof alvo === "object" && alvo !== null && Object.hasOwn(alvo, chave) ? (alvo as Record<string, unknown>)[chave] : undefined;

export const valorDaAcao = (acao: AcaoIrreversivelTipo, payload: unknown, campo: string | null): Valor =>
  ACOES_SEM_VALOR.has(acao) ? SEM_VALOR : lerValorCentavos(payload, campo);

/** Quantas pessoas diferentes precisam liberar. Valor ilegível conta como acima do limite. */
export function liberacoesExigidas(valor: Valor, b2b: boolean, limiteCentavos = LIMITE_DA_DUPLA_CENTAVOS): 1 | 2 {
  if (b2b) return 2;
  if (valor.situacao === "nao_se_aplica") return 1;
  return valor.situacao === "legivel" && valor.centavos <= limiteCentavos ? 1 : 2;
}

/** `R$ 12.400,00`, sem passar por ponto flutuante. */
export function formatarReais(centavos: bigint): string {
  const digitos = centavos.toString().padStart(3, "0");
  return `R$ ${digitos.slice(0, -2).replace(/\B(?=(\d{3})+$)/g, ".")},${digitos.slice(-2)}`;
}
