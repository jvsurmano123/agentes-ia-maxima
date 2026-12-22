/** Contrato de `store.envios` (ADR-0020). O porteiro decide; aqui se reserva, registra e consulta. */

/** Classes na ordem de prioridade da fila (ADR-0020 §3.7). Espelha `porteiro/contrato.ts`. */
export const CLASSES_ENVIO = ["liberacao", "liberacao_relogio", "operador_manual", "aviso_sistema", "cobranca", "follow_up", "rotina"] as const;
export type ClasseEnvio = (typeof CLASSES_ENVIO)[number];
export const TIPOS_DESTINO_ENVIO = ["pessoa", "grupo", "conversa", "teste"] as const;
export const MODOS_ENVIO = ["registrar", "aplicar"] as const;
export type ModoEnvio = (typeof MODOS_ENVIO)[number];
export const DECISOES_ENVIO = ["enviar", "adiar", "bloquear"] as const;
export const ENTREGAS_ENVIO = ["pendente", "enviando", "aceita", "falhou", "incerta", "cancelada"] as const;
export type EntregaEnvio = (typeof ENTREGAS_ENVIO)[number];

/** Quem recebe. A pessoa da Máxima com Carteira mora em outra Organização. */
export interface PessoaRef {
  id: string;
  organizationId: string;
}

export interface ConteudoDoEnvio {
  texto: string;
  /** Uma linha para a lista das adiadas. */
  assunto?: string;
  mediaUrl?: string;
  /** Mensagem conjunta: o texto de cada adiada, para tirar só a que deixar de valer. */
  partes?: { envioId: string; texto: string }[];
  /** Quantas ficaram para a próxima conjunta. */
  resto?: number;
}

/** `id` do cadastro; em `teste`, o HMAC em hexadecimal de sessão e chat. Nunca telefone ou chat. */
export interface DestinoDoEnvio {
  tipo: (typeof TIPOS_DESTINO_ENVIO)[number];
  id: string;
}

export interface NovoEnvio {
  chaveIdempotencia: string;
  classe: ClasseEnvio;
  origem: string;
  correlationId: string;
  destino: DestinoDoEnvio;
  /** Obrigatória quando o destino é `pessoa`; em `conversa`, quando há pessoa cadastrada. */
  pessoa?: PessoaRef | null;
  /** Pessoas marcadas no grupo: contam no volume. */
  mencionados?: PessoaRef[];
  sensivel: boolean;
  nivelMinimo: number;
  valorReais?: number | null;
  /** Só ids (agendamento, versão, ações). Nunca texto nem telefone. */
  referencia?: Record<string, unknown> | null;
  conteudo: ConteudoDoEnvio;
  /** Depois disto nenhuma tentativa sai. Mensagem adiada tem prazo próprio, de 7 dias. */
  valeAte: Date;
  agora: Date;
}

/** Registro de uma mensagem ativa, sem o texto. */
export interface EnvioRecord {
  id: string;
  organizationId: string;
  chaveIdempotencia: string;
  classe: ClasseEnvio;
  origem: string;
  correlationId: string;
  destinoTipo: DestinoDoEnvio["tipo"];
  destinoId: string;
  pessoaId: string | null;
  pessoaOrganizationId: string | null;
  mencionados: PessoaRef[];
  sensivel: boolean;
  nivelMinimo: number;
  valorReais: number | null;
  referencia: Record<string, unknown> | null;
  modo: ModoEnvio;
  /** Esta linha pode sair. `false` = só medição. */
  efetivo: boolean;
  decisao: (typeof DECISOES_ENVIO)[number];
  motivo: string | null;
  decididoEm: Date;
  adiadoDesde: Date | null;
  adiadoAte: Date | null;
  /** Saiu dentro desta outra mensagem. */
  agrupadaEm: string | null;
  /** Recusa certa volta sozinha pelo agendador; nas demais classes, só quem chamou refaz, com a mesma chave. */
  repete: boolean;
  entrega: EntregaEnvio | null;
  tentativas: number;
  reservaAte: Date | null;
  proximaTentativaEm: Date | null;
  valeAte: Date;
  sessao: string | null;
  providerMessageId: string | null;
  /** O canal aceitou. */
  enviadoEm: Date | null;
  entregueEm: Date | null;
  lidaEm: Date | null;
  /** O provedor avisou que falhou depois de aceitar. */
  falhouEm: Date | null;
  textoHash: string | null;
  textoTamanho: number;
  criadoEm: Date;
}
export type EnvioComConteudo = EnvioRecord & { conteudo: ConteudoDoEnvio };

export interface PreferenciaEnvio {
  usuarioId: string;
  paradoEm: Date | null;
  pausadoAte: Date | null;
  soTarde: boolean;
  comandoEm: Date | null;
  ultimaMensagemEm: Date | null;
}
export type ComandoDeEnvio = "parar" | "pausar" | "so_tarde" | "voltar";

/** Chave `envio` da Ficha. Ausente ou inválida = `registrar`. `horario` em minutos do dia. */
export interface ConfiguracaoEnvio {
  modo: ModoEnvio;
  horario?: { abre: number; fecha: number };
}

/** O que a decisão precisa do banco, lido com o destino travado. */
export interface EstadoDoEnvio {
  configuracao: ConfiguracaoEnvio;
  registroAnterior: { id: string; modo: ModoEnvio; decisao: "adiar"; adiadoDesde: Date } | null;
  preferencia: PreferenciaEnvio | null;
  /** Da mesma origem ao mesmo destino, inclusive as incertas e em andamento. */
  enviosNaUltimaHora: number;
}

/** Mesmo formato de `DecisaoDoPorteiro`. `duplicado` é decidido aqui: recebê-lo de fora é erro. */
export type DecisaoDeEnvio =
  | { tipo: "enviar" }
  | { tipo: "duplicado"; decisaoOriginalId: string }
  | { tipo: "adiar"; ate: Date; motivo: string }
  | { tipo: "bloquear"; motivo: string };

export interface ParecerDeEnvio {
  /** `false`: só registra a medição, nada sai e a chave não se fecha. */
  efetivo: boolean;
  /** O que vale para esta mensagem. */
  decisao: DecisaoDeEnvio;
  /** O que a regra inteira diria, quando difere (`aviso_sistema` em `registrar`). Vai para a auditoria. */
  calculada?: DecisaoDeEnvio;
}

export type ReservaDeEnvio =
  /** Pode seguir para `iniciarEntrega`: nova ou retomada depois de recusa certa. */
  | { tipo: "enviar"; envio: EnvioRecord; conteudo: ConteudoDoEnvio }
  | { tipo: "adiado" | "bloqueado" | "duplicado" | "registrado"; envio: EnvioRecord };

export interface SaidaDeAdiadas {
  envio: EnvioRecord;
  conteudo: ConteudoDoEnvio;
  /** As adiadas que saem nesta mensagem, na ordem entregue a `montar`. Uma só: é o próprio `envio`. */
  filhas: EnvioRecord[];
}

export type ResultadoDaEntrega =
  | { tipo: "aceita"; sessao: string; providerMessageId: string | null }
  /** Só com certeza de que não saiu. Na dúvida, `incerta`. */
  | { tipo: "falhou" }
  | { tipo: "incerta" }
  /** Veto entre `iniciarEntrega` e o canal: nada foi enviado. */
  | { tipo: "cancelada"; motivo: string }
  /** O horário fechou entre `iniciarEntrega` e o canal: volta para a fila das adiadas. */
  | { tipo: "adiada"; ate: Date; motivo: string; conteudo: ConteudoDoEnvio };

export interface TrabalhoDeEnvio {
  /** Adiadas na hora de sair. Em `registrar`, só as que não dependem do modo. */
  adiadas: EnvioComConteudo[];
  aRepetir: EnvioComConteudo[];
  /** Entregas paradas, repetições sem prazo e adiadas de 7 dias: pedem só banco. */
  vencidas: number;
}

export interface FiltroDeEnvios {
  entregas?: EntregaEnvio[];
  motivos?: string[];
  classes?: ClasseEnvio[];
  pessoaId?: string;
  desde?: Date;
  /** Padrão 50, máximo 200. */
  limite?: number;
}

export interface ResumoDeVolume {
  porDia: { pessoa: PessoaRef; classe: ClasseEnvio; dia: string; quantidade: number }[];
  /** Todos os parados, de qualquer data. */
  parados: { pessoa: PessoaRef; em: Date }[];
  /** 5 ou mais mensagens em 7 dias e nenhuma resposta desde a primeira. */
  silenciosas: { pessoa: PessoaRef; quantidade: number }[];
  recebedores: number;
  /** Parados na semana e silenciosas, cada pessoa uma vez. */
  emAlerta: number;
  /** `emAlerta` passa de 10% de `recebedores`. */
  alerta: boolean;
}

export const ESTADOS_RECIBO = ["entregue", "lida", "falhou"] as const;
export interface ReciboDeEnvio {
  sessao: string;
  providerMessageId: string;
  estado: (typeof ESTADOS_RECIBO)[number];
  em: Date;
}

export interface EnviosStore {
  /**
   * Uma transação: trava o destino, chama `decidir` (síncrona) e grava a linha e a auditoria.
   * A mesma chave só volta a `enviar` se a tentativa anterior foi recusada com certeza.
   */
  reservarEnvio(organizationId: string, novo: NovoEnvio, decidir: (estado: EstadoDoEnvio) => ParecerDeEnvio): Promise<ReservaDeEnvio>;
  /** Uma só instância recebe `true`. Depois dela, confira preferência e versão, e só então chame o canal. */
  iniciarEntrega(organizationId: string, envioId: string, agora: Date): Promise<boolean>;
  /** `null` se a entrega já tinha fim. */
  concluirEntrega(organizationId: string, envioId: string, resultado: ResultadoDaEntrega, agora: Date): Promise<EnvioRecord | null>;
  /** Queda antes do canal = `falhou`; depois de iniciar = `incerta`. */
  encerrarEntregasVencidas(organizationId: string, agora: Date): Promise<{ falhou: number; incerta: number }>;
  /**
   * Reavalia as adiadas do destino e devolve a próxima mensagem, já reservada. Com anexo, sai sozinha:
   * chame de novo até vir `null`. `montar` só é chamada com 2 ou mais, do maior valor para o menor, e diz
   * quantas couberam; as outras seguem adiadas, sem mudança.
   */
  prepararSaida(
    organizationId: string,
    pedido: { destino: DestinoDoEnvio; agora: Date; valeAte: Date },
    reavaliar: (envio: EnvioComConteudo, estado: EstadoDoEnvio) => DecisaoDeEnvio,
    montar: (envios: EnvioComConteudo[]) => { quantas: number; conteudo: ConteudoDoEnvio },
  ): Promise<SaidaDeAdiadas | null>;
  /** Tira da mensagem conjunta as que deixaram de valer: cada uma fica bloqueada com o próprio motivo. */
  tirarDaConjunta(organizationId: string, conjuntaId: string, filhas: { id: string; motivo: string }[], agora: Date): Promise<void>;
  expirarAdiadas(organizationId: string, agora: Date): Promise<number>;
  trabalhoDeEnvio(organizationId: string, agora: Date): Promise<TrabalhoDeEnvio>;
  /** `aplicada: false` quando já vale um comando mais novo. "Parar" também apaga o que esperava para sair. */
  aplicarPreferencia(
    organizationId: string,
    usuarioId: string,
    comando: ComandoDeEnvio,
    em: Date,
  ): Promise<{ aplicada: boolean; preferencia: PreferenciaEnvio }>;
  lerPreferencia(organizationId: string, usuarioId: string): Promise<PreferenciaEnvio | null>;
  registrarMensagemDaPessoa(organizationId: string, usuarioId: string, em: Date): Promise<void>;
  obterEnvio(organizationId: string, envioId: string): Promise<EnvioRecord | null>;
  /** Mais novos primeiro. */
  listarEnvios(organizationId: string, filtro?: FiltroDeEnvios): Promise<EnvioRecord[]>;
  resumoDeVolume(organizationId: string, agora: Date, fuso: string): Promise<ResumoDeVolume>;
  lerConfiguracaoEnvio(organizationId: string): Promise<ConfiguracaoEnvio>;
  /** `horario: null` volta ao padrão. Audita `ficha.envio`. */
  definirConfiguracaoEnvio(
    organizationId: string,
    patch: { modo?: ModoEnvio; horario?: { abre: number; fecha: number } | null },
    operadorId: string,
  ): Promise<ConfiguracaoEnvio>;
  /** Acha o envio em qualquer Organização pela chave exata. `null` = nenhum (guarde o recibo e tente após a entrega). */
  registrarRecibo(recibo: ReciboDeEnvio): Promise<EnvioRecord | null>;
  /** Guarda o recibo sem envio, na Organização dona da sessão. Repetido, não muda nada. */
  guardarRecibo(organizationId: string, recibo: ReciboDeEnvio, agora: Date): Promise<void>;
  /** Os guardados há menos de 7 dias desta mensagem, na ordem em que aconteceram. */
  lerRecibosGuardados(
    organizationId: string,
    mensagem: Pick<ReciboDeEnvio, "sessao" | "providerMessageId">,
    agora: Date,
  ): Promise<ReciboDeEnvio[]>;
}
