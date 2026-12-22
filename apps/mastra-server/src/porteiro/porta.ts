import type { EntregaEnvio } from "@maxima/governance-db";
import type { PedidoDeEnvio } from "./contrato.js";

/** Conferências de quem chama, coladas ao envio: rodam depois do ritmo do número e podem vetar. */
export interface Ganchos {
  /** `false` = não pode mais sair (ex.: a rotina mudou): a mensagem fica `cancelada`. */
  autorizar?(): Promise<boolean>;
  /** Última chamada antes do canal. Se lançar, nada sai. */
  aoComecar?(): Promise<void>;
}

export type ResultadoDoPorteiro =
  | { tipo: "enviado"; envioId: string; sessao: string; providerMessageId: string | null }
  | { tipo: "adiado"; envioId: string; ate: Date; motivo: string }
  /** `envioId: null` = o pedido nem chegou a virar registro. */
  | { tipo: "bloqueado"; envioId: string | null; motivo: string }
  | { tipo: "duplicado"; envioId: string; entrega: EntregaEnvio | null }
  /** Organização em `registrar`: só mediu, nada saiu. */
  | { tipo: "registrado"; envioId: string }
  | { tipo: "cancelado"; envioId: string; motivo: string }
  /** Com certeza não saiu. */
  | { tipo: "falhou"; envioId: string; erro: string }
  /** Pode ter saído: não repita. */
  | { tipo: "incerto"; envioId: string };

export interface ContagemDeSaida {
  enviadas: number;
  falhas: number;
  bloqueadas: number;
  /** Ficaram para o próximo ciclo por falta de tempo. */
  restantes: number;
}

declare const marcaDaCredencial: unique symbol;
/** Só nasce em `credencialDoOperador`, numa rota do Admin com operador identificado. */
export interface CredencialOperador {
  readonly [marcaDaCredencial]: true;
}

/** Única saída de mensagem ativa. Fica fora só a resposta imediata a quem acabou de escrever. */
export interface Porteiro {
  /** Não lança por recusa: o resultado diz o que houve. Recusa `operador_manual`. */
  enviar(pedido: PedidoDeEnvio, ganchos?: Ganchos): Promise<ResultadoDoPorteiro>;
  enviarComoOperador(credencial: CredencialOperador, pedido: PedidoDeEnvio, ganchos?: Ganchos): Promise<ResultadoDoPorteiro>;
  /** A pessoa está apta agora? Cadastro ativo, com número e sem "parar" nem pausa. */
  podeReceber(organizationId: string, pessoa: { usuarioId: string; organizacaoDaPessoa?: string }): Promise<boolean>;
  sairAdiadas(organizationId: string, haTempo: () => boolean): Promise<ContagemDeSaida>;
  repetirRecusadas(organizationId: string, haTempo: () => boolean): Promise<ContagemDeSaida>;
  /** A Organização está em `aplicar`? */
  aplicando(organizationId: string): Promise<boolean>;
}
