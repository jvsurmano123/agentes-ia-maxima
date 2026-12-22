/**
 * Plano de Ação (ACT do PDCA): quem, o quê, quando e prioridade — com evidências e cobranças.
 *
 * Persistência por eventos no audit log (append-only, ADR-0008: sem tabela de negócio).
 * Cada evento `plano_acao.evento` carrega o delta (`tipo`, `acaoId`, `detalhe`) E o
 * retrato completo do plano após o evento (`plano`, `versao`). A leitura pega o retrato de
 * maior versão por plano — robusta ao limite de leitura do audit log (1000 eventos).
 */
import { randomUUID } from "node:crypto";
import type { GovernanceStore } from "@maxima/governance-db";
import {
  PlanoAcaoSchema,
  situacaoAcao,
  type AcaoPlano,
  type NovoPlanoAcao,
  type PlanoAcao,
  type ResponsavelAcao,
  type StatusAcao,
} from "@maxima/shared-types";
import { serializarPorOrganizacao } from "./fila.js";

export const PLANO_ACAO_EVENT_TYPE = "plano_acao.evento";
const LIMITE_LEITURA = 1000;
const MAX_EVIDENCIAS = 20;
const MAX_COBRANCAS = 10;

export type TipoEventoPlano = "plano_criado" | "acao_atualizada" | "cobranca_registrada" | "cobranca_nao_confirmada";

export type PlanoAcaoVersionado = PlanoAcao & { versao: number };

export interface AutorEvento {
  correlationId: string;
  /** UUID do usuário (ou do usuário técnico do agendador). */
  userId: string | null;
  agentId: string | null;
  /** Nome legível de quem fez (vai no retrato do plano). */
  nome: string;
}

export class PlanoAcaoError extends Error {
  constructor(
    readonly code: "PLANO_NAO_ENCONTRADO" | "ACAO_NAO_ENCONTRADA" | "TRANSICAO_INVALIDA",
    message: string,
  ) {
    super(message);
    this.name = "PlanoAcaoError";
  }
}

/** Data local (AAAA-MM-DD) no fuso da Organização. */
export function hojeNoFuso(agora: Date, timeZone = "America/Sao_Paulo"): string {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(agora);
  } catch {
    return agora.toISOString().slice(0, 10);
  }
}

/** Fuso da Organização (`parametrosMetodologia.fusoHorario`) ou Brasília. */
export function fusoDaOrganizacao(parametros: Record<string, unknown> | undefined): string {
  const tz = parametros?.fusoHorario;
  if (typeof tz === "string" && tz.trim()) {
    try {
      new Intl.DateTimeFormat("en-CA", { timeZone: tz.trim() });
      return tz.trim();
    } catch {
      // fuso inválido: cai no padrão
    }
  }
  return "America/Sao_Paulo";
}

// ---------------------------------------------------------------------------
// Leitura
// ---------------------------------------------------------------------------
export async function listarPlanos(store: GovernanceStore, organizationId: string): Promise<PlanoAcaoVersionado[]> {
  const logs = await store.listAuditLogs(organizationId, { eventType: PLANO_ACAO_EVENT_TYPE, limit: LIMITE_LEITURA });
  const porPlano = new Map<string, PlanoAcaoVersionado>();
  for (const log of logs) {
    const versao = typeof log.payload.versao === "number" ? log.payload.versao : null;
    const parsed = PlanoAcaoSchema.safeParse(log.payload.plano);
    if (versao === null || !parsed.success) continue;
    // Defesa em profundidade: nunca aceitar retrato de outra Organização.
    if (parsed.data.organizationId !== organizationId) continue;
    const atual = porPlano.get(parsed.data.id);
    if (!atual || versao > atual.versao) porPlano.set(parsed.data.id, { ...parsed.data, versao });
  }
  return [...porPlano.values()].sort((a, b) => b.criadoEm.localeCompare(a.criadoEm));
}

export async function obterPlano(store: GovernanceStore, organizationId: string, planoId: string): Promise<PlanoAcaoVersionado> {
  const plano = (await listarPlanos(store, organizationId)).find((p) => p.id === planoId);
  if (!plano) throw new PlanoAcaoError("PLANO_NAO_ENCONTRADO", `Plano ${planoId} não encontrado nesta Organização.`);
  return plano;
}

// ---------------------------------------------------------------------------
// Escrita
// ---------------------------------------------------------------------------
async function gravarEvento(
  store: GovernanceStore,
  organizationId: string,
  autor: AutorEvento,
  tipo: TipoEventoPlano,
  plano: PlanoAcaoVersionado,
  extra: { acaoId?: string; detalhe?: Record<string, unknown> } = {},
): Promise<void> {
  const { versao, ...retrato } = plano;
  await store.appendAuditLog(organizationId, {
    correlationId: autor.correlationId,
    userId: autor.userId,
    agentId: autor.agentId,
    eventType: PLANO_ACAO_EVENT_TYPE,
    payload: {
      tipo,
      planoId: plano.id,
      versao,
      ...(extra.acaoId ? { acaoId: extra.acaoId } : {}),
      ...(extra.detalhe ? { detalhe: extra.detalhe } : {}),
      por: autor.nome,
      plano: retrato,
    },
  });
}

export async function criarPlano(
  store: GovernanceStore,
  organizationId: string,
  novo: NovoPlanoAcao,
  autor: AutorEvento,
  agora: Date = new Date(),
): Promise<PlanoAcaoVersionado> {
  const plano: PlanoAcaoVersionado = {
    id: randomUUID(),
    organizationId,
    titulo: novo.titulo,
    problema: novo.problema,
    ...(novo.causaRaiz ? { causaRaiz: novo.causaRaiz } : {}),
    ...(novo.indicador ? { indicador: novo.indicador } : {}),
    criadoPor: autor.nome,
    agentId: autor.agentId,
    criadoEm: agora.toISOString(),
    acoes: novo.acoes.map((a, i) => ({ ...a, id: `A${i + 1}`, status: "aberta", evidencias: [], cobrancas: [] })),
    versao: 1,
  };
  await serializarPorOrganizacao(organizationId, () => gravarEvento(store, organizationId, autor, "plano_criado", plano));
  return plano;
}

export interface AtualizacaoAcao {
  status?: Exclude<StatusAcao, "aberta"> | "aberta";
  /** Novo prazo (AAAA-MM-DD) — repactuação. */
  quando?: string;
  /** Novo responsável (férias, saída, mudança de função) — já completado pelo organograma/cadastro. */
  quem?: ResponsavelAcao;
  /** Evidência entregue (foto, áudio, GPS, documento — descreva o que comprova). */
  evidencia?: string;
  observacao?: string;
}

function mesmaPessoa(a: ResponsavelAcao, b: ResponsavelAcao): boolean {
  if (a.usuarioId && b.usuarioId) return a.usuarioId === b.usuarioId;
  return a.nome.trim().toLowerCase() === b.nome.trim().toLowerCase();
}

function aplicarAtualizacao(acao: AcaoPlano, patch: AtualizacaoAcao, agoraIso: string): AcaoPlano {
  const encerrada = acao.status === "concluida" || acao.status === "cancelada";
  const reabrindo = patch.status === "aberta" || patch.status === "em_andamento";
  if (encerrada && !reabrindo && (patch.status || patch.quando || patch.quem)) {
    throw new PlanoAcaoError("TRANSICAO_INVALIDA", `A ação ${acao.id} já está ${acao.status}; reabra-a antes de alterar prazo, responsável ou status.`);
  }
  const next: AcaoPlano = { ...acao, evidencias: [...acao.evidencias], cobrancas: [...acao.cobrancas] };
  // Prazo novo, responsável novo ou reabertura: novo ciclo de cobrança (justiça na cobrança).
  const novoCiclo =
    (patch.quando !== undefined && patch.quando !== acao.quando) ||
    (patch.quem !== undefined && !mesmaPessoa(patch.quem, acao.quem)) ||
    (encerrada && reabrindo);
  if (novoCiclo) next.cobrancaDesde = agoraIso;
  if (patch.quando) next.quando = patch.quando;
  if (patch.quem) next.quem = patch.quem;
  if (patch.evidencia) next.evidencias = [...next.evidencias, { descricao: patch.evidencia, em: agoraIso }].slice(-MAX_EVIDENCIAS);
  if (patch.status) {
    next.status = patch.status;
    if (patch.status === "concluida") next.concluidaEm = agoraIso;
    else delete next.concluidaEm;
  }
  return next;
}

async function mutarAcao(
  store: GovernanceStore,
  organizationId: string,
  planoId: string,
  acaoId: string,
  autor: AutorEvento,
  tipo: TipoEventoPlano,
  mutacao: (acao: AcaoPlano) => AcaoPlano,
  detalhe: Record<string, unknown>,
): Promise<{ plano: PlanoAcaoVersionado; acao: AcaoPlano }> {
  return serializarPorOrganizacao(organizationId, async () => {
    const plano = await obterPlano(store, organizationId, planoId);
    const idx = plano.acoes.findIndex((a) => a.id.toUpperCase() === acaoId.toUpperCase());
    if (idx < 0) throw new PlanoAcaoError("ACAO_NAO_ENCONTRADA", `Ação ${acaoId} não existe no plano "${plano.titulo}".`);
    const acao = mutacao(plano.acoes[idx]!);
    const acoes = [...plano.acoes];
    acoes[idx] = acao;
    const proximo: PlanoAcaoVersionado = { ...plano, acoes, versao: plano.versao + 1 };
    await gravarEvento(store, organizationId, autor, tipo, proximo, { acaoId: acao.id, detalhe });
    return { plano: proximo, acao };
  });
}

export function atualizarAcao(
  store: GovernanceStore,
  organizationId: string,
  planoId: string,
  acaoId: string,
  patch: AtualizacaoAcao,
  autor: AutorEvento,
  agora: Date = new Date(),
) {
  const { quem, ...resto } = patch;
  const detalhe = {
    ...Object.fromEntries(Object.entries(resto).filter(([, v]) => v !== undefined)),
    ...(quem ? { quem: quem.nome } : {}),
  };
  return mutarAcao(store, organizationId, planoId, acaoId, autor, "acao_atualizada", (a) => aplicarAtualizacao(a, patch, agora.toISOString()), detalhe);
}

export type ResultadoCobranca = "enviada" | "falhou" | "incerta";

/**
 * Grava a cobrança de uma mensagem inteira: um evento por plano, com todas as ações dele. Chamar de novo
 * com o mesmo instante e a mesma pessoa corrige o resultado em vez de somar outra cobrança.
 */
export async function registrarCobrancas(
  store: GovernanceStore,
  organizationId: string,
  itens: ReadonlyArray<{ planoId: string; acaoId: string; escalada: boolean }>,
  { para, resultado }: { para: string; resultado: ResultadoCobranca },
  autor: AutorEvento,
  agora: Date = new Date(),
): Promise<void> {
  const em = agora.toISOString();
  await serializarPorOrganizacao(organizationId, async () => {
    const planos = new Map((await listarPlanos(store, organizationId)).map((p) => [p.id, p]));
    for (const planoId of new Set(itens.map((i) => i.planoId))) {
      const plano = planos.get(planoId);
      if (!plano) throw new PlanoAcaoError("PLANO_NAO_ENCONTRADO", `Plano ${planoId} não encontrado nesta Organização.`);
      const doPlano = new Map(itens.filter((i) => i.planoId === planoId).map((i) => [i.acaoId, i.escalada]));
      const acoes = plano.acoes.map((a) => {
        const escalada = doPlano.get(a.id);
        if (escalada === undefined) return a;
        const cobranca = { em, para, escalada, ...(resultado === "enviada" ? {} : { resultado }) };
        // Da mesma pessoa, só a última falha importa: as antigas tomariam o lugar das cobranças de verdade.
        const anteriores = a.cobrancas.filter((c) => c.para !== para || (c.em !== em && c.resultado !== "falhou"));
        return { ...a, cobrancas: [...anteriores, cobranca].slice(-MAX_COBRANCAS) };
      });
      const tipo = resultado === "enviada" ? "cobranca_registrada" : "cobranca_nao_confirmada";
      const detalhe = { para, resultado, acoes: [...doPlano].map(([acaoId, escalada]) => ({ acaoId, escalada })) };
      await gravarEvento(store, organizationId, autor, tipo, { ...plano, acoes, versao: plano.versao + 1 }, { detalhe });
    }
  });
}

// ---------------------------------------------------------------------------
// Cobrança ativa
// ---------------------------------------------------------------------------
export interface AcaoParaCobrar {
  plano: PlanoAcaoVersionado;
  acao: AcaoPlano;
  situacao: "vence_hoje" | "atrasada";
  diasAtraso: number;
  /** Já foram ≥ 2 cobranças sem conclusão: a próxima também vai para o superior. */
  escalar: boolean;
}

function diasEntre(deIso: string, ateIso: string): number {
  return Math.round((Date.parse(`${ateIso}T00:00:00Z`) - Date.parse(`${deIso}T00:00:00Z`)) / 86_400_000);
}

/** Cobranças confirmadas do ciclo atual (depois do último prazo novo, responsável novo ou reabertura). */
export function cobrancasDoCiclo(acao: Pick<AcaoPlano, "cobrancas" | "cobrancaDesde">): AcaoPlano["cobrancas"] {
  const desde = acao.cobrancaDesde ?? "";
  return acao.cobrancas.filter((c) => c.resultado === undefined && c.em >= desde);
}

/** Data local (AAAA-MM-DD) de um instante ISO no fuso da Organização. */
function dataLocal(iso: string, timeZone: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso.slice(0, 10) : hojeNoFuso(d, timeZone);
}

/**
 * Ações abertas/em andamento que vencem hoje ou estão atrasadas e ainda não foram
 * cobradas hoje. `hojeIso` = data local da Organização (AAAA-MM-DD); "cobrada hoje" também
 * é medido no fuso da Organização (uma cobrança às 23h30 de Brasília já é 02h30 UTC do dia seguinte).
 */
export function acoesParaCobrar(
  planos: readonly PlanoAcaoVersionado[],
  hojeIso: string,
  opts: { cobrancasAntesDeEscalar?: number; timeZone?: string } = {},
): AcaoParaCobrar[] {
  const limite = opts.cobrancasAntesDeEscalar ?? 2;
  const timeZone = opts.timeZone ?? "America/Sao_Paulo";
  const hoje = hojeIso.slice(0, 10);
  const out: AcaoParaCobrar[] = [];
  for (const plano of planos) {
    for (const acao of plano.acoes) {
      const sit = situacaoAcao(acao, hoje);
      const venceHoje = (acao.status === "aberta" || acao.status === "em_andamento") && acao.quando === hoje;
      if (sit !== "atrasada" && !venceHoje) continue;
      const doCiclo = cobrancasDoCiclo(acao);
      // A sem confirmação pode ter chegado: no mesmo dia não repete. A que falhou pode tentar de novo.
      const desde = acao.cobrancaDesde ?? "";
      if (acao.cobrancas.some((c) => c.resultado !== "falhou" && c.em >= desde && dataLocal(c.em, timeZone) === hoje)) continue;
      out.push({
        plano,
        acao,
        situacao: sit === "atrasada" ? "atrasada" : "vence_hoje",
        diasAtraso: Math.max(0, diasEntre(acao.quando, hoje)),
        escalar: doCiclo.length >= limite,
      });
    }
  }
  const peso = { alta: 0, media: 1, baixa: 2 } as const;
  return out.sort((a, b) => peso[a.acao.prioridade] - peso[b.acao.prioridade] || b.diasAtraso - a.diasAtraso);
}

/** Resumo enxuto (para ferramenta/LLM) de um plano com a situação de cada ação. */
export function resumirPlano(plano: PlanoAcaoVersionado, hojeIso: string) {
  return {
    planoId: plano.id,
    titulo: plano.titulo,
    problema: plano.problema,
    ...(plano.causaRaiz ? { causaRaiz: plano.causaRaiz } : {}),
    ...(plano.indicador ? { indicador: plano.indicador } : {}),
    criadoEm: plano.criadoEm,
    criadoPor: plano.criadoPor,
    acoes: plano.acoes.map((a) => ({
      acaoId: a.id,
      oQue: a.oQue,
      quem: a.quem.nome + (a.quem.cargo ? ` (${a.quem.cargo})` : ""),
      quando: a.quando,
      prioridade: a.prioridade,
      situacao: situacaoAcao(a, hojeIso),
      ...(a.evidenciaEsperada ? { evidenciaEsperada: a.evidenciaEsperada } : {}),
      evidencias: a.evidencias.length,
      cobrancas: a.cobrancas.filter((c) => c.resultado === undefined).length,
    })),
  };
}
