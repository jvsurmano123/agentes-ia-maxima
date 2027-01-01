import type { AberturaPedido, Execucao, Pedido, PedidoCaido, RefPessoa } from "@maxima/governance-db";

/** O que aconteceu com a ação de um pedido liberado. */
export interface DesfechoDaExecucao {
  pedido: Pedido;
  execucao: Execucao;
}

export interface ExecutorDeLiberacao {
  /** Reserva e executa uma única vez. `null` = não liberado, já executado ou com outra instância. Não lança. */
  executar(organizationId: string, pedidoId: string): Promise<DesfechoDaExecucao | null>;
}

/** Mensagens da liberação. Com a chave desligada, nenhuma sai. Todas passam pelo porteiro. */
export interface AvisosDeLiberacao {
  /** Avisa os responsáveis do pedido novo e do que ele substituiu. Devolve a resposta fixa a quem pediu. */
  abertura(organizationId: string, abertura: AberturaPedido): Promise<{ respostaAoSolicitante: string }>;
  /** Liberado ou negado: quem pediu e os outros responsáveis ficam sabendo. */
  decisao(organizationId: string, pedido: Pedido, quem: RefPessoa): Promise<void>;
  resultado(organizationId: string, desfecho: DesfechoDaExecucao): Promise<void>;
  /** Pedidos que perderam a validade (número, nível ou regra mudou). */
  caidos(organizationId: string, caidos: PedidoCaido[]): Promise<void>;
  /** Pedido do Admin. `false` = desligada, encerrado, vencido ou cedo demais. */
  reenviar(organizationId: string, pedidoId: string, operadorId: string): Promise<boolean>;
}
