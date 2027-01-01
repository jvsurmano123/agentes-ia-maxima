/**
 * O que o repositório empresta aos módulos `envios`, `liberacao` e `acoes`. Cada módulo guarda as suas
 * regras puras e as duas implementações; `repository.ts` só os liga.
 */
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { TenantBucket } from "./repository.js";
import type { governanceSchema } from "./schema.js";
import type { AppendAuditLogInput, AuditLogRecord, OrganizacaoRecord } from "./types.js";

export type GovernanceDb = NodePgDatabase<typeof governanceSchema>;
export type GovernanceTx = Parameters<Parameters<GovernanceDb["transaction"]>[0]>[0];

/** Chaves da Ficha que só o módulo dono grava; agente e edição da Organização não mudam nem leem. */
export const CHAVES_RESERVADAS_DA_FICHA = ["envio", "liberacao"] as const;
export type ChaveReservadaDaFicha = (typeof CHAVES_RESERVADAS_DA_FICHA)[number];

export interface ContextoPostgres {
  /** Transação com a RLS presa à Organização. Se `fn` lançar, nada grava. */
  withTenant<T>(organizationId: string, fn: (tx: GovernanceTx) => Promise<T>): Promise<T>;
  audit(tx: GovernanceTx, organizationId: string, input: AppendAuditLogInput): Promise<AuditLogRecord>;
  /** Grava uma chave reservada, com a linha da Organização travada. Audite na mesma transação. */
  gravarChaveDaFicha(tx: GovernanceTx, organizationId: string, chave: ChaveReservadaDaFicha, valor: unknown): Promise<void>;
  now(): Date;
}

/** Em memória, a transação é a função síncrona: ler, decidir e gravar sem `await` no meio. */
export interface ContextoMemoria {
  /** Dados vivos (sem cópia) da Organização; inexistente = vazio. Devolva sempre cópias para fora. */
  ler(organizationId: string): Readonly<TenantBucket>;
  /** Como `ler`, mas Organização inexistente é erro. */
  escrever(organizationId: string): TenantBucket;
  organizacao(organizationId: string): OrganizacaoRecord | null;
  organizacoes(): OrganizacaoRecord[];
  audit(organizationId: string, input: AppendAuditLogInput): AuditLogRecord;
  gravarChaveDaFicha(organizationId: string, chave: ChaveReservadaDaFicha, valor: unknown): void;
  now(): Date;
}

/** Tira da Ficha recebida as chaves reservadas e repõe as que já estavam gravadas. */
export function preservarChavesReservadas(
  recebida: Record<string, unknown>,
  gravada: Record<string, unknown> | null,
): Record<string, unknown> {
  const saida = { ...recebida };
  for (const chave of CHAVES_RESERVADAS_DA_FICHA) {
    delete saida[chave];
    if (gravada && gravada[chave] !== undefined) saida[chave] = gravada[chave];
  }
  return saida;
}
