/**
 * Plano de Ação (ACT do PDCA): quem, o quê, quando e prioridade — com evidências e cobranças.
 *
 * O retrato fica em eventos no audit log (append-only); prova, pedido, cobrança e código ficam em `store.acoes`.
 * Cada evento `plano_acao.evento` carrega o delta (`tipo`, `acaoId`, `detalhe`) E o
 * retrato completo do plano após o evento (`plano`, `versao`). Quem lê o último retrato e
 * grava o próximo, com a Organização travada, é `store.acoes`.
 */
import { randomUUID } from "node:crypto";
import {
  EVENTO_PLANO_ACAO,
  MAX_COBRANCAS_NO_RETRATO,
  acaoAberta,
  type EdicaoAcoes,
  type GovernanceStore,
  type RetratoPlano,
} from "@maxima/governance-db";
import {
  hojeNoFuso,
  situacaoAcao,
  type AcaoPlano,
  type NovoPlanoAcao,
  type PlanoAcao,
  type ResponsavelAcao,
  type StatusAcao,
} from "@maxima/shared-types";

export { hojeNoFuso };
export const PLANO_ACAO_EVENT_TYPE = EVENTO_PLANO_ACAO;
const MAX_EVIDENCIAS = 20;

export type TipoEventoPlano = "plano_criado" | "acao_atualizada" | "cobranca_registrada" | "cobranca_nao_confirmada";

export type PlanoAcaoVersionado = RetratoPlano;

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
export function listarPlanos(store: GovernanceStore, organizationId: string): Promise<PlanoAcaoVersionado[]> {
  return store.acoes.listarRetratos(organizationId);
}

function planoNaoEncontrado(planoId: string): PlanoAcaoError {
  return new PlanoAcaoError("PLANO_NAO_ENCONTRADO", `Plano ${planoId} não encontrado nesta Organização.`);
}

export async function obterPlano(store: GovernanceStore, organizationId: string, planoId: string): Promise<PlanoAcaoVersionado> {
  const [plano] = await store.acoes.listarRetratos(organizationId, { planoId });
  if (!plano) throw planoNaoEncontrado(planoId);
  return plano;
}

// ---------------------------------------------------------------------------
// Escrita
// ---------------------------------------------------------------------------
export async function criarPlano(
  store: GovernanceStore,
  organizationId: string,
  novo: NovoPlanoAcao,
  autor: AutorEvento,
  agora: Date = new Date(),
  /** Quem criou disse de quem é cada ação: o homônimo que existir ou surgir depois não tira o dono. */
  { confirmarDonos = false }: { confirmarDonos?: boolean } = {},
): Promise<PlanoAcaoVersionado> {
  const plano = semTelefone({
    id: randomUUID(),
    organizationId,
    titulo: novo.titulo,
    problema: novo.problema,
    ...(novo.causaRaiz ? { causaRaiz: novo.causaRaiz } : {}),
    ...(novo.indicador ? { indicador: novo.indicador } : {}),
    criadoPor: autor.nome,
    agentId: autor.agentId,
    criadoEm: agora.toISOString(),
    acoes: novo.acoes.map((a, i) => ({ ...a, id: `A${i + 1}`, status: "aberta" as const, evidencias: [], cobrancas: [] })),
  });
  return store.acoes.mutar(organizationId, { autor, agora, planoIds: [plano.id] }, (e) => {
    const gravado = e.gravarPlano(plano, { tipo: "plano_criado" });
    for (const { id: acaoId, quem } of confirmarDonos ? gravado.acoes : []) {
      if (quem.usuarioId && autor.userId) e.confirmarDono({ planoId: plano.id, acaoId }, quem.usuarioId, autor.userId);
    }
    return gravado;
  });
}

/** O telefone vem sempre do cadastro: evento novo não o repete. */
function semTelefone(plano: PlanoAcao): PlanoAcao {
  return { ...plano, acoes: plano.acoes.map(({ quem: { telefone: _telefone, ...quem }, ...acao }) => ({ ...acao, quem })) };
}

export interface AtualizacaoAcao {
  status?: Exclude<StatusAcao, "aberta"> | "aberta";
  /** Novo prazo (AAAA-MM-DD) — repactuação. */
  quando?: string;
  /** Novo responsável (férias, saída, mudança de função) — já completado pelo organograma/cadastro. */
  quem?: ResponsavelAcao;
  /** Uma linha sobre a prova já conferida em `store.acoes`. Nunca escrita pelo modelo. */
  evidencia?: string;
  observacao?: string;
}

function mesmaPessoa(a: ResponsavelAcao, b: ResponsavelAcao): boolean {
  if (a.usuarioId || b.usuarioId) return a.usuarioId === b.usuarioId;
  return a.nome.trim().toLowerCase() === b.nome.trim().toLowerCase();
}

function aplicarAtualizacao(acao: AcaoPlano, patch: AtualizacaoAcao, agoraIso: string): AcaoPlano {
  const encerrada = !acaoAberta(acao);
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

/** Altera a ação dentro de uma edição em curso, junto com prova e pedido. */
export function atualizarAcaoNaEdicao(
  edicao: EdicaoAcoes,
  planoId: string,
  acaoId: string,
  patch: AtualizacaoAcao,
): { plano: PlanoAcaoVersionado; acao: AcaoPlano } {
  const plano = edicao.plano(planoId);
  if (!plano) throw planoNaoEncontrado(planoId);
  const atual = plano.acoes.find((a) => a.id.toUpperCase() === acaoId.toUpperCase());
  if (!atual) throw new PlanoAcaoError("ACAO_NAO_ENCONTRADA", `Ação ${acaoId} não existe no plano "${plano.titulo}".`);
  const acao = aplicarAtualizacao(atual, patch, edicao.agora.toISOString());
  const { quem, ...resto } = patch;
  const detalhe = {
    ...Object.fromEntries(Object.entries(resto).filter(([, v]) => v !== undefined)),
    ...(quem ? { quem: quem.nome } : {}),
  };
  const acoes = plano.acoes.map((a) => (a === atual ? acao : a));
  return { plano: edicao.gravarPlano(semTelefone({ ...plano, acoes }), { tipo: "acao_atualizada", acaoId: acao.id, detalhe }), acao };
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
  return store.acoes.mutar(organizationId, { autor, agora, planoIds: [planoId] }, (e) => atualizarAcaoNaEdicao(e, planoId, acaoId, patch));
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
  const planoIds = [...new Set(itens.map((i) => i.planoId))];
  await store.acoes.mutar(organizationId, { autor, agora, planoIds }, (e) => {
    for (const planoId of planoIds) {
      const plano = e.plano(planoId);
      if (!plano) throw planoNaoEncontrado(planoId);
      const doPlano = new Map(itens.filter((i) => i.planoId === planoId).map((i) => [i.acaoId, i.escalada]));
      const acoes = plano.acoes.map((a) => {
        const escalada = doPlano.get(a.id);
        if (escalada === undefined) return a;
        const cobranca = { em, para, escalada, ...(resultado === "enviada" ? {} : { resultado }) };
        // Da mesma pessoa, só a última falha importa: as antigas tomariam o lugar das cobranças de verdade.
        const anteriores = a.cobrancas.filter((c) => c.para !== para || (c.em !== em && c.resultado !== "falhou"));
        return { ...a, cobrancas: [...anteriores, cobranca].slice(-MAX_COBRANCAS_NO_RETRATO) };
      });
      const tipo: TipoEventoPlano = resultado === "enviada" ? "cobranca_registrada" : "cobranca_nao_confirmada";
      const detalhe = { para, resultado, acoes: [...doPlano].map(([acaoId, escalada]) => ({ acaoId, escalada })) };
      e.gravarPlano(semTelefone({ ...plano, acoes }), { tipo, detalhe });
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
