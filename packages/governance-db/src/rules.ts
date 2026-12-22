/**
 * Regras puras de governança compartilhadas por `PostgresGovernanceStore` e
 * `InMemoryGovernanceStore` — garantem semântica idêntica entre os dois.
 */
import { NivelPermissaoSchema, type NivelPermissao } from "@maxima/shared-types";
import type {
  AbrirTelaVermelhaInput,
  AprovacaoRecord,
  PapelRecord,
  TelaVermelhaRecord,
} from "./types.js";

export type GovernanceErrorCode =
  | "ENTRADA_INVALIDA"
  | "NAO_ENCONTRADO"
  | "CONFLITO"
  | "NAO_AUTORIZADO"
  | "NIVEL_INSUFICIENTE"
  | "TELA_VERMELHA_JA_DECIDIDA"
  | "APROVADOR_DUPLICADO"
  | "B2B_ORGANIZACAO_DUPLICADA"
  | "ORGANIZACAO_NAO_INTERNA"
  | "SEGREDO_AUSENTE"
  /** Tentativa de apagar agente estrutural de Nível 0 (ADR-0010). */
  | "AGENTE_ESTRUTURAL_PROTEGIDO"
  /** Executor e Auditor na mesma família de modelo (ADR-0007). */
  | "INDEPENDENCIA_CROSS_MODEL"
  /** Tentativa de apagar (ou desativar) a Organização `interna` raiz (migration 0004). */
  | "ORGANIZACAO_INTERNA_PROTEGIDA"
  /** Tentativa de criar uma segunda Organização `interna`: a Máxima é a única (ADR-0012). */
  | "ORGANIZACAO_INTERNA_UNICA"
  /** Gravar chave sem chave-mestra persistente no servidor: ficaria ilegível após reiniciar (ADR-0014). */
  | "COFRE_SEM_CHAVE_MESTRA"
  /** Tentativa de reduzir/desligar salvaguarda herdada do catálogo/POP canônico (ADR-0017). */
  | "SALVAGUARDA_CANONICA_PROTEGIDA";

export class GovernanceError extends Error {
  readonly code: GovernanceErrorCode;
  constructor(code: GovernanceErrorCode, message: string) {
    super(message);
    this.name = "GovernanceError";
    this.code = code;
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

export function assertUuid(value: unknown, campo: string): asserts value is string {
  if (!isUuid(value)) {
    throw new GovernanceError("ENTRADA_INVALIDA", `${campo} deve ser um UUID válido.`);
  }
}

export function assertNivel(value: unknown, campo: string): asserts value is NivelPermissao {
  if (!NivelPermissaoSchema.safeParse(value).success) {
    throw new GovernanceError("ENTRADA_INVALIDA", `${campo} deve ser um Nível de Permissão entre 0 e 4.`);
  }
}

export function assertTexto(value: unknown, campo: string, min = 1): asserts value is string {
  if (typeof value !== "string" || value.trim().length < min) {
    throw new GovernanceError("ENTRADA_INVALIDA", `${campo} deve ter ao menos ${min} caractere(s).`);
  }
}

/**
 * Normaliza um telefone WhatsApp para dígitos E.164 sem `+`
 * (`"+55 (11) 99999-0000"`, `"5511999990000@c.us"` -> `"5511999990000"`).
 */
export function normalizarTelefone(raw: string): string {
  const semSufixo = raw.trim().replace(/@(c\.us|s\.whatsapp\.net|lid)$/i, "");
  const digitos = semSufixo.replace(/\D/g, "");
  if (!/^[0-9]{10,15}$/.test(digitos)) {
    throw new GovernanceError("ENTRADA_INVALIDA", "Telefone WhatsApp inválido (esperado 10 a 15 dígitos).");
  }
  return digitos;
}

/**
 * Gera variantes de lookup para celulares brasileiros (com e sem o 9º dígito).
 * No WhatsApp (Baileys/GOWS), números do Brasil frequentemente chegam com 12 dígitos
 * (`556294725360`) enquanto o cadastro usa 13 dígitos (`5562994725360`), ou vice-versa.
 * Sempre retorna primeiro o número exato; nunca altera números internacionais ou fixos.
 */
export function gerarVariantesTelefoneBr(normalizado: string): string[] {
  const variantes = [normalizado];
  // Brasil: 55 + DDD (2 dígitos) + número local (8 ou 9 dígitos).
  if (!normalizado.startsWith("55")) return variantes;
  const ddd = normalizado.slice(2, 4);
  const local = normalizado.slice(4);
  if (!/^[1-9][0-9]$/.test(ddd)) return variantes;
  if (local.length === 9 && local.startsWith("9") && /^[6-9]/.test(local.slice(1, 2))) {
    // 13 dígitos -> variante sem o 9º dígito (12 dígitos)
    variantes.push(`55${ddd}${local.slice(1)}`);
  } else if (local.length === 8 && /^[6-9]/.test(local.slice(0, 1))) {
    // 12 dígitos -> variante com o 9º dígito (13 dígitos)
    variantes.push(`55${ddd}9${local}`);
  }
  return variantes;
}

export function assertWahaGroupId(value: unknown): asserts value is string {
  if (typeof value !== "string" || !/^[^\s]+@g\.us$/.test(value)) {
    throw new GovernanceError("ENTRADA_INVALIDA", "waha_group_id deve terminar em @g.us.");
  }
}

export function assertSlug(value: unknown): asserts value is string {
  if (typeof value !== "string" || !/^[a-z0-9][a-z0-9-]{1,62}$/.test(value)) {
    throw new GovernanceError("ENTRADA_INVALIDA", "slug deve conter apenas [a-z0-9-] (2 a 63 caracteres).");
  }
}

export function assertCronExpr(value: unknown): asserts value is string {
  if (typeof value !== "string") {
    throw new GovernanceError("ENTRADA_INVALIDA", "cron_expr deve ser uma string.");
  }
  const campos = value.trim().split(/\s+/);
  if (campos.length < 5 || campos.length > 6 || !campos.every((c) => /^[0-9*/,\-A-Za-z?LW#]+$/.test(c))) {
    throw new GovernanceError("ENTRADA_INVALIDA", "cron_expr deve ter 5 ou 6 campos válidos.");
  }
}

export function assertTimezone(value: string): void {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
  } catch {
    throw new GovernanceError("ENTRADA_INVALIDA", `timezone inválido: ${value}.`);
  }
}

/** AAD que vincula o segredo cifrado à Organização e à concessão. */
export function secretAad(organizationId: string, concessaoId: string): string {
  return `concessoes_ferramenta:${organizationId}:${concessaoId}`;
}

/** Alvo do recorte por Unidade/Centro de Custo (ADR-0023); omitido = plataforma/Organização inteira. */
export type EscopoNivel = { unidadeId?: string; centroCustoId?: string };

type PapelComEscopo = Pick<PapelRecord, "nivelPermissao" | "unidadeIds" | "centroCustoIds">;

function cobreAlvo(ids: readonly string[], alvo: string | undefined): boolean {
  return alvo === undefined || ids.length === 0 || ids.some((id) => id.toLowerCase() === alvo.toLowerCase());
}

/** Regra única do recorte (ADR-0023): [] = irrestrito; alvo de Unidade/CC fail-closed; sem alvo só irrestrito. */
export function papelCobreEscopo(papel: Pick<PapelRecord, "unidadeIds" | "centroCustoIds">, escopo: EscopoNivel = {}): boolean {
  const { unidadeId, centroCustoId } = escopo;
  if (unidadeId === undefined && centroCustoId === undefined) return papel.unidadeIds.length === 0 && papel.centroCustoIds.length === 0;
  if (unidadeId !== undefined && !cobreAlvo(papel.unidadeIds, unidadeId)) return false;
  if (unidadeId !== undefined && centroCustoId === undefined && papel.centroCustoIds.length > 0) return false;
  if (centroCustoId !== undefined && !cobreAlvo(papel.centroCustoIds, centroCustoId)) return false;
  return true;
}

export function maxNivelDosPapeis(papeis: readonly PapelComEscopo[], escopo: EscopoNivel = {}): NivelPermissao {
  let max = 0;
  for (const p of papeis) if (papelCobreEscopo(p, escopo) && p.nivelPermissao > max) max = p.nivelPermissao;
  return max as NivelPermissao;
}

/** Maior nível entre os Papéis, sem recorte de escopo (exibição e contexto de conversa). */
export function nivelMaximoDosPapeis(papeis: readonly Pick<PapelRecord, "nivelPermissao">[]): NivelPermissao {
  let max = 0;
  for (const p of papeis) if (p.nivelPermissao > max) max = p.nivelPermissao;
  return max as NivelPermissao;
}

export function uniao(listas: readonly (readonly string[])[]): string[] {
  return [...new Set(listas.flat())];
}

/** Valida e completa os defaults de uma nova Tela Vermelha (status sempre `aberta`). */
export function prepararNovaTelaVermelha(
  organizationId: string,
  id: string,
  input: AbrirTelaVermelhaInput,
  agora: Date,
): TelaVermelhaRecord {
  assertUuid(organizationId, "organizationId");
  assertTexto(input.workflowRunId, "workflowRunId");
  assertTexto(input.agentId, "agentId", 2);
  assertTexto(input.resumo, "resumo", 5);
  const b2b = input.motivo === "dupla_aprovacao_b2b";
  const requiredApprovers = input.requiredApprovers ?? (b2b ? 2 : 1);
  if (!Number.isInteger(requiredApprovers) || requiredApprovers < 1 || requiredApprovers > 5) {
    throw new GovernanceError("ENTRADA_INVALIDA", "requiredApprovers deve estar entre 1 e 5.");
  }
  if (b2b && requiredApprovers < 2) {
    throw new GovernanceError("ENTRADA_INVALIDA", "Dupla aprovação B2B exige ao menos 2 aprovadores.");
  }
  if (input.motivo === "acao_irreversivel_hitl" && !input.acaoIrreversivel) {
    throw new GovernanceError("ENTRADA_INVALIDA", "Pedido de liberação de ação irreversível exige acaoIrreversivel.");
  }
  const minNivelAprovador = input.minNivelAprovador ?? 4;
  assertNivel(minNivelAprovador, "minNivelAprovador");
  const iso = agora.toISOString();
  return {
    id,
    organizationId,
    workflowRunId: input.workflowRunId,
    agentId: input.agentId,
    sopId: input.sopId ?? null,
    motivo: input.motivo,
    acaoIrreversivel: input.acaoIrreversivel ?? null,
    resumo: input.resumo,
    payloadExecutor: input.payloadExecutor ?? null,
    parecerAuditor: input.parecerAuditor ?? null,
    status: "aberta",
    requiredApprovers,
    minNivelAprovador,
    aprovacoes: [],
    criadoEm: iso,
    atualizadoEm: iso,
  };
}

export interface DecisaoAprovador {
  userId: string;
  organizationId: string;
  /** Nível efetivo calculado pelo store na Organização da Tela Vermelha. */
  nivelPermissaoEfetivo: NivelPermissao;
  decisao: "aprovada" | "rejeitada";
  justificativa?: string;
}

/**
 * Aplica uma decisão humana a uma Tela Vermelha (função pura).
 * - Só telas `aberta` aceitam decisão.
 * - Nível efetivo do aprovador deve ser >= `minNivelAprovador` (inclusive para rejeitar).
 * - Uma pessoa decide no máximo uma vez.
 * - `dupla_aprovacao_b2b`: cada aprovação deve vir de uma Organização distinta.
 * - Qualquer rejeição encerra a tela como `rejeitada`.
 * - Atingido `requiredApprovers`, a tela passa a `aprovada`.
 */
export function aplicarDecisaoTelaVermelha(
  tela: TelaVermelhaRecord,
  decisao: DecisaoAprovador,
  agora: Date,
): TelaVermelhaRecord {
  if (tela.status !== "aberta") {
    throw new GovernanceError(
      "TELA_VERMELHA_JA_DECIDIDA",
      `O pedido de liberação ${tela.id} já está ${tela.status}.`,
    );
  }
  if (decisao.nivelPermissaoEfetivo < tela.minNivelAprovador) {
    throw new GovernanceError(
      "NIVEL_INSUFICIENTE",
      `Nível de Permissão ${decisao.nivelPermissaoEfetivo} insuficiente: exige ${tela.minNivelAprovador}.`,
    );
  }
  if (tela.aprovacoes.some((a) => a.userId === decisao.userId)) {
    throw new GovernanceError("APROVADOR_DUPLICADO", "Esta pessoa já registrou decisão neste pedido de liberação.");
  }
  if (
    tela.motivo === "dupla_aprovacao_b2b" &&
    decisao.decisao === "aprovada" &&
    tela.aprovacoes.some((a) => a.decisao === "aprovada" && a.organizationId === decisao.organizationId)
  ) {
    throw new GovernanceError(
      "B2B_ORGANIZACAO_DUPLICADA",
      "Dupla aprovação B2B exige aprovadores de Organizações distintas.",
    );
  }
  const registro: AprovacaoRecord = {
    userId: decisao.userId,
    organizationId: decisao.organizationId,
    decisao: decisao.decisao,
    nivelPermissaoEfetivo: decisao.nivelPermissaoEfetivo,
    decididoEm: agora.toISOString(),
    ...(decisao.justificativa ? { justificativa: decisao.justificativa } : {}),
  };
  const aprovacoes = [...tela.aprovacoes, registro];
  const aprovadas = aprovacoes.filter((a) => a.decisao === "aprovada").length;
  const status =
    decisao.decisao === "rejeitada" ? "rejeitada" : aprovadas >= tela.requiredApprovers ? "aprovada" : "aberta";
  return { ...tela, aprovacoes, status, atualizadoEm: agora.toISOString() };
}
