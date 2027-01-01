/** Pedidos de liberação no Admin (SAA-257): regras puras da lista, do detalhe e dos botões. */
import type { LiberacaoDetalhe, LiberacaoResumo, LiberacoesResposta, SituacaoLiberacao } from "@maxima/shared-types";
import { formatarMoedaBRL } from "./labels";
import { recusadoPeloServidor } from "./rotinas-envio";
import type { ApiErrorInfo, StudioResult } from "./types";

export type TomSituacao = "" | "is-green" | "is-amber" | "is-red" | "is-accent";

export const SITUACOES: Record<SituacaoLiberacao, { rotulo: string; tom: TomSituacao }> = {
  aguardando: { rotulo: "Aguardando", tom: "is-amber" },
  parcial: { rotulo: "Aprovação parcial", tom: "is-amber" },
  sem_responsavel: { rotulo: "Sem responsável", tom: "is-red" },
  vencido: { rotulo: "Vencido", tom: "" },
  negado: { rotulo: "Negado", tom: "" },
  substituido: { rotulo: "Substituído", tom: "" },
  executando: { rotulo: "Executando", tom: "is-accent" },
  executado: { rotulo: "Executado", tom: "is-green" },
  falhou: { rotulo: "Falhou", tom: "is-red" },
  incerto: { rotulo: "Resultado incerto", tom: "is-red" },
  sem_acao: { rotulo: "Aprovado, sem ação automática", tom: "" },
};

type ComAprovacoes = Pick<LiberacaoResumo, "situacao" | "liberacoes" | "liberacoesExigidas">;

export function contagemAprovacoes({ liberacoes, liberacoesExigidas }: Omit<ComAprovacoes, "situacao">): string {
  return `${liberacoes} de ${liberacoesExigidas} ${liberacoesExigidas === 1 ? "aprovação" : "aprovações"}`;
}

export function rotuloSituacao(pedido: ComAprovacoes): string {
  return pedido.situacao === "parcial" ? contagemAprovacoes(pedido) : SITUACOES[pedido.situacao].rotulo;
}

const ABERTAS: readonly SituacaoLiberacao[] = ["aguardando", "parcial", "sem_responsavel"];

export function estaAberto({ situacao }: Pick<LiberacaoResumo, "situacao">): boolean {
  return ABERTAS.includes(situacao);
}

export type FiltroLiberacao = "abertos" | "sem_responsavel" | "vencidos" | "problema" | "encerrados" | "proprio" | "todos";

export const FILTROS_LIBERACAO: ReadonlyArray<{
  id: FiltroLiberacao;
  rotulo: string;
  vazio: string;
  /** `null`: não é uma situação (marca do pedido ou lista inteira). */
  situacoes: readonly SituacaoLiberacao[] | null;
}> = [
  { id: "abertos", rotulo: "Abertos", vazio: "Nenhum pedido aguardando decisão.", situacoes: ABERTAS },
  { id: "sem_responsavel", rotulo: "Sem responsável", vazio: "Nenhum pedido sem responsável.", situacoes: ["sem_responsavel"] },
  { id: "vencidos", rotulo: "Vencidos", vazio: "Nenhum pedido vencido.", situacoes: ["vencido"] },
  { id: "problema", rotulo: "Falhou ou incerto", vazio: "Nenhum pedido com falha ou resultado incerto.", situacoes: ["falhou", "incerto"] },
  {
    id: "encerrados",
    rotulo: "Encerrados",
    vazio: "Nenhum pedido encerrado.",
    situacoes: ["executando", "executado", "negado", "substituido", "sem_acao"],
  },
  { id: "proprio", rotulo: "Pediu e liberou", vazio: "Ninguém liberou o próprio pedido.", situacoes: null },
  { id: "todos", rotulo: "Todos", vazio: "Nenhum pedido de liberação ainda.", situacoes: null },
];

export function filtrarLiberacoes(pedidos: readonly LiberacaoResumo[], filtro: FiltroLiberacao): LiberacaoResumo[] {
  const situacoes = FILTROS_LIBERACAO.find((item) => item.id === filtro)?.situacoes;
  const visiveis = pedidos.filter((pedido) => (filtro === "proprio" ? pedido.autoliberacao : !situacoes || situacoes.includes(pedido.situacao)));
  // Aberto: quem vence antes vem primeiro. Encerrado: o mais novo primeiro.
  return visiveis.sort((a, b) => {
    const abertoA = estaAberto(a);
    if (abertoA !== estaAberto(b)) return abertoA ? -1 : 1;
    return abertoA ? a.expiraEm.localeCompare(b.expiraEm) : b.criadoEm.localeCompare(a.criadoEm);
  });
}

/** Total do filtro. Situação usa a contagem do servidor, que vale mesmo se a lista vier cortada. */
export function totalDoFiltro({ pedidos, contagens }: LiberacoesResposta, filtro: FiltroLiberacao): number {
  if (filtro === "proprio") return pedidos.filter((pedido) => pedido.autoliberacao).length;
  const situacoes = FILTROS_LIBERACAO.find((item) => item.id === filtro)?.situacoes ?? (Object.keys(SITUACOES) as SituacaoLiberacao[]);
  return situacoes.reduce((soma, situacao) => soma + (contagens[situacao] ?? 0), 0);
}

export function contarAbertas(resposta: Pick<LiberacoesResposta, "contagens">): number {
  return ABERTAS.reduce((soma, situacao) => soma + (resposta.contagens[situacao] ?? 0), 0);
}

export function textoValor({ valorCentavos, valorSituacao }: Pick<LiberacaoResumo, "valorCentavos" | "valorSituacao">): string {
  if (valorSituacao === "nao_se_aplica") return "Sem valor";
  if (valorSituacao === "ilegivel" || valorCentavos === null) return "Valor não lido";
  return formatarMoedaBRL(valorCentavos / 100);
}

export function quemDecide({ fase, responsaveis }: Pick<LiberacaoResumo, "fase" | "responsaveis">): string {
  if (responsaveis.length > 0) return responsaveis.map((pessoa) => pessoa.nome).join(", ");
  return fase === "auditor" ? "Equipe Máxima" : "Ninguém definido";
}

/** "faltam 3 h 20 min", ou `null` quando o prazo já passou. */
export function tempoRestante(expiraEm: string, agora: Date): string | null {
  const minutos = Math.ceil((new Date(expiraEm).getTime() - agora.getTime()) / 60_000);
  return minutos > 0 ? `faltam ${duracao(minutos)}` : null;
}

export function duracao(minutos: number): string {
  const horas = Math.floor(minutos / 60);
  const resto = minutos % 60;
  if (horas === 0) return `${resto} min`;
  return resto === 0 ? `${horas} h` : `${horas} h ${resto} min`;
}

export type AcaoNoPedido =
  | { tipo: "nenhuma" }
  /** Fazenda e fábrica com a liberação desligada: sem botão. */
  | { tipo: "parado" }
  | { tipo: "decidir" | "reenviar"; pode: boolean; motivo: string | null };

const SEM_MOTIVO = "O servidor não permite esta ação agora.";

/** Nunca há dois caminhos: ligada só reenvia o aviso, desligada só decide. */
export function acaoNoPedido(pedido: LiberacaoDetalhe, ligada: boolean, offline: boolean): AcaoNoPedido {
  if (!estaAberto(pedido)) return { tipo: "nenhuma" };
  if (!ligada && pedido.b2b) return { tipo: "parado" };
  const tipo = ligada ? ("reenviar" as const) : ("decidir" as const);
  if (offline) return { tipo, pode: false, motivo: "Sem conexão com o servidor." };
  const { pode, motivo } = pedido.acoes[tipo];
  return { tipo, pode, motivo: pode ? null : (motivo ?? SEM_MOTIVO) };
}

/** O que acontece se a pessoa aprovar agora, para a janela de confirmação. */
export function efeitoDaAprovacao(pedido: Pick<LiberacaoResumo, "fase" | "liberacoes" | "liberacoesExigidas">): string {
  if (pedido.liberacoes + 1 < pedido.liberacoesExigidas) {
    return `Agora são ${contagemAprovacoes(pedido)}. Depois de você, outra pessoa ainda precisa aprovar.`;
  }
  return pedido.fase === "auditor"
    ? "Resolve a discordância da auditoria. Se a ação não tem volta, ainda nasce um pedido para o responsável."
    : "É a última aprovação: o Max executa a ação em seguida. Não dá para desfazer.";
}

export const MIN_MOTIVO_REJEICAO = 5;
export const MAX_JUSTIFICATIVA = 400;

export type EnvioDoPedido = "aprovada" | "rejeitada" | "reenviar";
export interface Desfecho {
  ok: boolean;
  titulo: string;
  mensagem: string;
  /** Só some depois que o servidor confirmou. */
  limparTexto: boolean;
}

const FEITO: Record<EnvioDoPedido, [string, string]> = {
  aprovada: ["Aprovação registrada", "O pedido mostra se falta outra pessoa ou se já rodou."],
  rejeitada: ["Pedido rejeitado", "Nada foi executado."],
  reenviar: ["Aviso reenviado", "O prazo do pedido não muda."],
};
const RECUSADO: Record<EnvioDoPedido, string> = {
  aprovada: "Não foi possível aprovar",
  rejeitada: "Não foi possível rejeitar",
  reenviar: "O aviso não foi reenviado",
};

export function desfecho(resultado: StudioResult<unknown>, envio: EnvioDoPedido): Desfecho {
  if (resultado.ok) return { ok: true, titulo: FEITO[envio][0], mensagem: FEITO[envio][1], limparTexto: true };
  const { error } = resultado;
  if (error.status === 409) {
    const titulo = envio === "reenviar" ? RECUSADO.reenviar : "Este pedido mudou enquanto você olhava";
    return { ok: false, titulo, mensagem: error.mensagem, limparTexto: false };
  }
  if (recusadoPeloServidor(error)) return { ok: false, titulo: RECUSADO[envio], mensagem: error.mensagem, limparTexto: false };
  return { ok: false, ...SEM_CONFIRMACAO, limparTexto: false };
}

export const SEM_CONFIRMACAO = {
  titulo: "Não deu para confirmar",
  mensagem: "O servidor não respondeu direito e a ação pode ter valido. Confira a situação antes de tentar de novo.",
};

/** Escrita sem resposta clara: não afirma que nada mudou. */
export function erroDeEscrita(erro: ApiErrorInfo): ApiErrorInfo {
  return recusadoPeloServidor(erro) ? erro : { ...erro, mensagem: SEM_CONFIRMACAO.mensagem };
}

export async function comErroHonesto<T>(chamada: Promise<StudioResult<T>>): Promise<StudioResult<T>> {
  const resultado = await chamada;
  return resultado.ok ? resultado : { ok: false, error: erroDeEscrita(resultado.error) };
}
