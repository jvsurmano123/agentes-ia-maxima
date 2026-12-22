// `../schema.js` vem primeiro: ele carrega `./schema.js`, e a ordem inversa quebraria o import circular.
import "../schema.js";
import { hojeNoFuso, type AcaoDetalhe, type CobrancaAcao, type InteracaoPendente, type PedidoAcao, type ProvaAcao, type ResultadoCobrancaAcao } from "@maxima/shared-types";
import type { ContextoMemoria, ContextoPostgres } from "../contexto.js";
import { GovernanceError, isUuid } from "../rules.js";
import { bancoMemoria } from "./memoria.js";
import { bancoPostgres } from "./postgres.js";
import {
  EdicaoAcoes,
  type AutorAcoes,
  type Consulta,
  type Estado,
  type NovaInteracao,
  type Rascunho,
  type RegistrosAcoes,
  type ReservaCobranca,
  type ResultadoReserva,
  type RetratoPlano,
  type TabelaAcoes,
} from "./regras.js";

export {
  EdicaoAcoes,
  EVENTO_PLANO_ACAO,
  MAX_COBRANCAS_NO_RETRATO,
  acaoAberta,
  donoDaAcao,
  duvidasDaProva,
  type AutorAcoes,
  type DecisaoPedidoAcao,
  type ItemDaCobranca,
  type MotivoRecusaCobranca,
  type NovaInteracao,
  type NovaProva,
  type NovoPedidoAcao,
  type PessoaDaOrganizacao,
  type ReservaCobranca,
  type ResultadoReserva,
  type RetratoPlano,
} from "./regras.js";

export type Filtro<K extends TabelaAcoes> = {
  [C in keyof RegistrosAcoes[K]]?: RegistrosAcoes[K][C] | readonly RegistrosAcoes[K][C][];
};

/** O que cada implementação faz: ler e, numa operação só, travar a Organização, ler, decidir e gravar. */
export interface BancoAcoes {
  retratos(org: string, planoIds?: readonly string[]): Promise<RetratoPlano[]>;
  linhas<K extends TabelaAcoes>(org: string, tabela: K, filtro: Filtro<K>): Promise<RegistrosAcoes[K][]>;
  operar<T>(org: string, consulta: Consulta, decidir: (estado: Estado) => { rascunho: Rascunho; resultado: T }): Promise<T>;
}

export interface MudancaDeAcoes {
  autor: AutorAcoes;
  agora: Date;
  /** Planos lidos e travados; inclua o id de um plano novo. */
  planoIds: readonly string[];
  /** Obrigatório para `registrarProva`: acha a mesma mensagem ou arquivo em outra ação. */
  provaIgual?: Consulta["provaIgual"];
}

export interface AcoesStore {
  /** O último retrato válido de cada plano, sem teto de histórico, do plano mais novo ao mais antigo. */
  listarRetratos(org: string, filtro?: { planoId?: string }): Promise<RetratoPlano[]>;
  /**
   * Única porta para mudar plano, prova e pedido. `fn` é síncrona e decide sobre o estado relido com a Organização
   * travada; se lançar, nada é gravado. Não chame modelo, canal ou arquivo dentro dela.
   */
  mutar<T>(org: string, mudanca: MudancaDeAcoes, fn: (edicao: EdicaoAcoes) => T): Promise<T>;
  /** Detalhe e código de cada ação destes planos; dá código às antigas que ainda não têm. */
  detalhes(org: string, planoIds: readonly string[], agora: Date): Promise<AcaoDetalhe[]>;
  acaoPorCodigo(org: string, codigo: number): Promise<AcaoDetalhe | null>;

  pedidoPorCodigo(org: string, codigo: number): Promise<PedidoAcao | null>;
  listarPedidos(org: string, filtro?: Pick<Filtro<"solicitacoesAcao">, "status" | "planoId" | "gestorId" | "solicitanteId">): Promise<PedidoAcao[]>;
  obterProva(org: string, provaId: string): Promise<ProvaAcao | null>;
  listarProvas(org: string, planoId: string): Promise<ProvaAcao[]>;

  /** Confere cada ação de novo e reserva o dia desta pessoa, antes do envio. O que não puder volta em `recusadas`. */
  reservarCobranca(org: string, reserva: ReservaCobranca, autor: AutorAcoes, agora: Date): Promise<ResultadoReserva>;
  /** Resultado do envio. Só avança: `falhou` e `bloqueada` são finais; `aceita` ainda pode virar `falhou`. */
  resolverCobrancas(
    org: string,
    ids: readonly string[],
    r: { resultado: ResultadoCobrancaAcao; envioId: string | null },
    autor: AutorAcoes,
    agora: Date,
  ): Promise<CobrancaAcao[]>;
  /** Liga a resposta à cobrança; vale a primeira. Devolve só as marcadas agora. */
  responderCobrancas(org: string, ids: readonly string[], mensagemId: string, agora: Date): Promise<CobrancaAcao[]>;
  listarCobrancas(org: string, filtro: Pick<Filtro<"cobrancasAcao">, "planoId" | "envioId" | "destinatarioId" | "diaLocal">): Promise<CobrancaAcao[]>;

  /** No máximo uma aberta por pessoa e tipo: a nova toma o lugar. A mesma mensagem devolve a que já existe. */
  abrirInteracao(org: string, nova: NovaInteracao, agora: Date): Promise<InteracaoPendente>;
  /** `null` = não é desta pessoa, venceu ou outra instância já fechou. */
  fecharInteracao(
    org: string,
    id: string,
    por: { usuarioId: string; desfecho: "confirmada" | "descartada" },
    agora: Date,
  ): Promise<InteracaoPendente | null>;
  interacoesAbertas(org: string, usuarioId: string, agora: Date): Promise<InteracaoPendente[]>;
}

/** Leitura e conversa não geram evento de plano; o autor não aparece em lugar nenhum. */
const SEM_AUTOR: AutorAcoes = { correlationId: "acoes", userId: null, agentId: null, nome: "sistema" };

function criarStore(banco: BancoAcoes): AcoesStore {
  const editar = <T>(org: string, consulta: Consulta, autor: AutorAcoes, agora: Date, fn: (e: EdicaoAcoes) => T): Promise<T> =>
    banco.operar(org, consulta, (estado) => {
      const edicao = new EdicaoAcoes(org, estado, consulta, autor, agora);
      const resultado = fn(edicao);
      if (resultado instanceof Promise) throw new GovernanceError("ENTRADA_INVALIDA", "A mudança precisa ser síncrona.");
      return { rascunho: edicao.rascunho, resultado };
    });
  const primeira = async <K extends TabelaAcoes>(org: string, tabela: K, filtro: Filtro<K>) => (await banco.linhas(org, tabela, filtro))[0] ?? null;

  return {
    async listarRetratos(org, { planoId } = {}) {
      const planos = await banco.retratos(org, planoId === undefined ? undefined : [planoId]);
      return planos.sort((a, b) => b.criadoEm.localeCompare(a.criadoEm) || a.id.localeCompare(b.id));
    },
    mutar: (org, { autor, agora, planoIds, provaIgual }, fn) => editar(org, { planoIds, ...(provaIgual ? { provaIgual } : {}) }, autor, agora, fn),
    detalhes: (org, planoIds, agora) =>
      editar(org, { planoIds }, SEM_AUTOR, agora, (e) => [...e.detalhes].sort((a, b) => a.codigo - b.codigo)),
    acaoPorCodigo: (org, codigo) => primeira(org, "acoesDetalhe", { codigo }),

    pedidoPorCodigo: (org, codigo) => primeira(org, "solicitacoesAcao", { codigo }),
    listarPedidos: (org, filtro = {}) => banco.linhas(org, "solicitacoesAcao", filtro),
    obterProva: async (org, id) => (isUuid(id) ? primeira(org, "provasAcao", { id }) : null),
    listarProvas: async (org, planoId) => (isUuid(planoId) ? banco.linhas(org, "provasAcao", { planoId }) : []),

    reservarCobranca: (org, r, autor, agora) =>
      editar(org, { planoIds: [...new Set(r.itens.map((i) => i.planoId))], diaDasCobrancas: hojeNoFuso(agora, r.fuso) }, autor, agora, (e) => e.reservarCobrancas(r)),
    resolverCobrancas: (org, ids, { resultado, envioId }, autor, agora) =>
      editar(org, { cobrancaIds: ids }, autor, agora, (e) => e.resolverCobrancas(ids, resultado, envioId)),
    responderCobrancas: (org, ids, mensagemId, agora) => editar(org, { cobrancaIds: ids }, SEM_AUTOR, agora, (e) => e.responderCobrancas(ids, mensagemId)),
    listarCobrancas: (org, filtro) => banco.linhas(org, "cobrancasAcao", filtro),

    abrirInteracao: (org, nova, agora) => editar(org, { interacoesDe: nova.usuarioId }, SEM_AUTOR, agora, (e) => e.abrirInteracao(nova)),
    fecharInteracao: async (org, id, { usuarioId, desfecho }, agora) =>
      isUuid(id) ? editar(org, { interacaoId: id }, SEM_AUTOR, agora, (e) => e.fecharInteracao(id, usuarioId, desfecho)) : null,
    interacoesAbertas: async (org, usuarioId, agora) =>
      (await banco.linhas(org, "interacoesPendentes", { usuarioId, status: "aberta" })).filter((i) => Date.parse(i.expiraEm) > agora.getTime()),
  };
}

export const criarAcoesMemoria = (ctx: ContextoMemoria): AcoesStore => criarStore(bancoMemoria(ctx));
export const criarAcoesPostgres = (ctx: ContextoPostgres): AcoesStore => criarStore(bancoPostgres(ctx));
