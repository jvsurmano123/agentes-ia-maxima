/**
 * Ficha da Organização — metas e tolerâncias, organograma, estilo de comunicação e fontes
 * de dados, guardados em `parametrosMetodologia` (ADR-0011). Não é banco de negócio:
 * é a CONFIGURAÇÃO da metodologia daquela fazenda/empresa (o realizado vem sempre de
 * ferramenta).
 *
 * Escrita: read-modify-write do objeto inteiro (`updateOrganizacao` substitui), validado
 * pelo `ParametrosMetodologiaSchema` (≤ 64 KB) e serializado por Organização neste
 * processo (`fila.ts`). Itens inválidos já existentes são PRESERVADOS (o Admin corrige), nunca
 * descartados silenciosamente por uma gravação da IA.
 */
import type { GovernanceStore, OrganizacaoRecord } from "@maxima/governance-db";
import {
  chaveMeta,
  EstiloComunicacaoSchema,
  FonteDadosSchema,
  lerFichaOrganizacao,
  MetaIndicadorSchema,
  ParametrosMetodologiaSchema,
  PessoaOrganogramaSchema,
  type EstiloComunicacao,
  type FichaOrganizacao,
  type FonteDados,
  type MetaIndicador,
  type PessoaOrganograma,
} from "@maxima/shared-types";

export interface FichaCarregada {
  org: OrganizacaoRecord | null;
  ficha: FichaOrganizacao | null;
  descartados: string[];
}

export async function carregarFicha(store: GovernanceStore, organizationId: string): Promise<FichaCarregada> {
  const org = await store.getOrganizacao(organizationId);
  if (!org) return { org: null, ficha: null, descartados: [] };
  const { ficha, descartados } = lerFichaOrganizacao(org.parametrosMetodologia);
  return { org, ficha, descartados };
}

// ---------------------------------------------------------------------------
// Mutações puras sobre `parametrosMetodologia`
// ---------------------------------------------------------------------------
// Tetos de contagem folgados (metas mensais por categoria, fazendas grandes): a trava final é a de 64 KB.
const MAX_METAS = 150;
const MAX_PESSOAS = 150;
const MAX_FONTES = 30;

function normalizar(s: string | undefined): string {
  return (s ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function listaBruta(parametros: Record<string, unknown>, chave: string): unknown[] {
  const v = parametros[chave];
  return Array.isArray(v) ? [...v] : [];
}

export class FichaCheiaError extends Error {
  constructor(readonly chave: string, readonly maximo: number) {
    super(`A Ficha já tem o máximo de ${maximo} itens em "${chave}". Peça à equipe Máxima para remover itens antigos antes de incluir novos.`);
    this.name = "FichaCheiaError";
  }
}

/** Substitui um item que "casa" com o novo (mesma chave natural) ou acrescenta ao final. */
function upsert<T>(
  bruto: unknown[],
  novo: T,
  parse: (item: unknown) => T | null,
  mesmaChave: (a: T, b: T) => boolean,
  chave: string,
  maximo: number,
): { lista: unknown[]; substituido: T | null } {
  const idx = bruto.findIndex((item) => {
    const p = parse(item);
    return p !== null && mesmaChave(p, novo);
  });
  if (idx >= 0) {
    const substituido = parse(bruto[idx]);
    const lista = [...bruto];
    lista[idx] = novo;
    return { lista, substituido };
  }
  if (bruto.length >= maximo) throw new FichaCheiaError(chave, maximo);
  return { lista: [...bruto, novo], substituido: null };
}

const parseMeta = (i: unknown) => {
  const r = MetaIndicadorSchema.safeParse(i);
  return r.success ? r.data : null;
};
const parsePessoa = (i: unknown) => {
  const r = PessoaOrganogramaSchema.safeParse(i);
  return r.success ? r.data : null;
};
const parseFonte = (i: unknown) => {
  const r = FonteDadosSchema.safeParse(i);
  return r.success ? r.data : null;
};

export function mesmaPessoa(a: Pick<PessoaOrganograma, "nome" | "cargo" | "usuarioId">, b: Pick<PessoaOrganograma, "nome" | "cargo" | "usuarioId">): boolean {
  if (a.usuarioId && b.usuarioId) return a.usuarioId === b.usuarioId;
  return normalizar(a.nome) === normalizar(b.nome) && normalizar(a.cargo) === normalizar(b.cargo);
}

export function aplicarMeta(parametros: Record<string, unknown>, meta: MetaIndicador) {
  const { lista, substituido } = upsert(listaBruta(parametros, "metas"), meta, parseMeta, (a, b) => chaveMeta(a) === chaveMeta(b), "metas", MAX_METAS);
  return { parametros: { ...parametros, metas: lista }, anterior: substituido };
}

export function aplicarPessoa(parametros: Record<string, unknown>, pessoa: PessoaOrganograma) {
  const { lista, substituido } = upsert(listaBruta(parametros, "organograma"), pessoa, parsePessoa, mesmaPessoa, "organograma", MAX_PESSOAS);
  return { parametros: { ...parametros, organograma: lista }, anterior: substituido };
}

export function removerPessoa(parametros: Record<string, unknown>, alvo: { nome: string; cargo?: string }) {
  const bruto = listaBruta(parametros, "organograma");
  const removidos: PessoaOrganograma[] = [];
  const lista = bruto.filter((item) => {
    const p = parsePessoa(item);
    const casa = p !== null && normalizar(p.nome) === normalizar(alvo.nome) && (!alvo.cargo || normalizar(p.cargo) === normalizar(alvo.cargo));
    if (casa && p) removidos.push(p);
    return !casa;
  });
  return { parametros: { ...parametros, organograma: lista }, removidos };
}

export function aplicarEstilo(parametros: Record<string, unknown>, estilo: EstiloComunicacao) {
  const anterior = EstiloComunicacaoSchema.safeParse(parametros.estiloComunicacao);
  return { parametros: { ...parametros, estiloComunicacao: estilo }, anterior: anterior.success ? anterior.data : null };
}

export function aplicarFonte(parametros: Record<string, unknown>, fonte: FonteDados) {
  const { lista, substituido } = upsert(
    listaBruta(parametros, "fontesDados"),
    fonte,
    parseFonte,
    (a, b) => normalizar(a.area) === normalizar(b.area) && normalizar(a.fonte) === normalizar(b.fonte),
    "fontesDados",
    MAX_FONTES,
  );
  return { parametros: { ...parametros, fontesDados: lista }, anterior: substituido };
}

/** Valida o objeto inteiro (faixas tipadas + 64 KB) antes de gravar. */
export function validarParametros(parametros: Record<string, unknown>): { ok: true } | { ok: false; erro: string } {
  const r = ParametrosMetodologiaSchema.safeParse(parametros);
  if (r.success) return { ok: true };
  return { ok: false, erro: r.error.issues.map((i) => i.message).join("; ") };
}
