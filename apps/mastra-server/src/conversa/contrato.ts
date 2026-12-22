import type { InboundChannelMessage, NivelPermissao } from "@maxima/shared-types";

/** Quem escreveu, já resolvido pelo telefone cadastrado. */
export interface PessoaDaConversa {
  usuarioId: string;
  /** Organização do cadastro da pessoa. */
  organizationId: string;
  nome: string;
  /** Resolvido pelo canal; nunca em log. */
  telefone: string;
  /** Nível efetivo na Organização da conversa. */
  nivel: NivelPermissao;
}

/** Uma mensagem de entrada para os leitores que rodam antes do agente. */
export interface EntradaDaConversa {
  msg: InboundChannelMessage;
  /** `null` = número sem cadastro ou inativo. */
  pessoa: PessoaDaConversa | null;
  /** Organização em que a conversa acontece; `null` enquanto não se sabe. */
  organizationId: string | null;
  correlationId: string;
  agora: Date;
}

/** Resposta pronta, sem modelo. `null` no lugar dela = não é assunto deste leitor, siga adiante. */
export interface RespostaDaConversa {
  /** Vão na ordem, ao privado de quem escreveu. Vazio = tratado em silêncio. */
  textos: string[];
  /** Não gravar a mensagem nem a resposta no histórico (comando de liberação). */
  sigilosa: boolean;
}
