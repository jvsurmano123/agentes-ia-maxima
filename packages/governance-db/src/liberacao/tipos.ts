import type { AcaoIrreversivelTipo, NivelPermissao } from "@maxima/shared-types";
import { z } from "zod";
import type { AprovacaoRecord, TelaVermelhaMotivo } from "../types.js";
import type { liberacaoAvisos, liberacaoEsperas, liberacaoExecucoes, liberacaoTentativas, mudancasCadastro } from "./schema.js";

/** Pessoa cadastrada: quem é da Máxima fica em outra Organização, por isso o par. */
export interface RefPessoa {
  organizationId: string;
  usuarioId: string;
}

/** `auditor`: a equipe Máxima resolve a discordância. `cliente`: decide o responsável da ação. */
export type FasePedido = "auditor" | "cliente";

export interface Responsavel extends RefPessoa {
  fase: FasePedido;
  nivelMinimo: 2 | 3 | 4;
  /** Só recebe e só decide depois da subida (3 h). */
  superior: boolean;
}

export type ValorSituacao = "legivel" | "ilegivel" | "nao_se_aplica";
export interface Valor {
  situacao: ValorSituacao;
  centavos: number | null;
}

export type StatusPedido = "aberta" | "aprovada" | "rejeitada" | "expirada" | "substituida";
export type MotivoEncerramento = "prazo" | "conteudo_mudou" | "responsavel_mudou" | "regra_mudou" | "chave_mudou";

export interface AprovacaoPedido extends AprovacaoRecord {
  via: "whatsapp" | "admin";
}

/** Pedido de Liberação: linha de `telas_vermelhas` com `payload_hash`. */
export interface Pedido {
  id: string;
  organizationId: string;
  workflowRunId: string;
  agentId: string;
  sopId: string | null;
  motivo: TelaVermelhaMotivo;
  acaoIrreversivel: AcaoIrreversivelTipo | null;
  resumo: string;
  parecerAuditor: string | null;
  /** 4 caracteres; nunca em log, auditoria ou mensagem de erro. */
  codigo: string;
  /** Ferramenta que executa o pedido; `null` = não há ação automática por trás. */
  ferramenta: string | null;
  /** Exatamente o que a ferramenta recebe. */
  payload: unknown;
  payloadHash: string;
  /** Identidade do negócio (ex.: número do título): mesma ferramenta e referência com outro conteúdo substitui. */
  referencia: string | null;
  valor: Valor;
  liberacoesExigidas: number;
  fase: FasePedido;
  auditorDivergiu: boolean;
  responsaveis: Responsavel[];
  aprovacoes: AprovacaoPedido[];
  /** Lista branca do que a pessoa vê. */
  apresentacao: Record<string, string>;
  solicitante: RefPessoa | null;
  origem: "privado" | "grupo" | "rotina";
  pedidoAnteriorId: string | null;
  substituidaPor: string | null;
  status: StatusPedido;
  motivoEncerramento: MotivoEncerramento | null;
  criadoEm: Date;
  lembreteEm: Date;
  subidaEm: Date;
  expiraEm: Date;
}

export type Espera = typeof liberacaoEsperas.$inferSelect;
export type Execucao = typeof liberacaoExecucoes.$inferSelect;
export type Aviso = typeof liberacaoAvisos.$inferSelect;
export type Tentativa = typeof liberacaoTentativas.$inferSelect;
export type Mudanca = typeof mudancasCadastro.$inferSelect;
export type TipoAviso = Aviso["tipo"];

/** Mudança sem segredo: telefone mascarado e sem a impressão do código de posse. */
export type MudancaCadastro = Omit<Mudanca, "codigoHash">;

// ---- Configuração (chave `liberacao` da Ficha) ------------------------------
const Ref = z.strictObject({ organizationId: z.uuid(), usuarioId: z.uuid() });
export const PAPEIS_DE_RESPONSAVEL = ["dono", "segunda_pessoa", "gerente", "equipe_maxima", "gestor_maxima"] as const;
export type PapelDeResponsavel = (typeof PAPEIS_DE_RESPONSAVEL)[number];

const minutos = z.number().int().min(1).max(7 * 24 * 60);
export const PrazosSchema = z
  .strictObject({ lembreteMin: minutos, subidaMin: minutos, expiracaoMin: minutos })
  .refine((p) => p.lembreteMin < p.subidaMin && p.subidaMin < p.expiracaoMin, "Os prazos devem ser crescentes.");
export const ResponsaveisSchema = z.partialRecord(z.enum(PAPEIS_DE_RESPONSAVEL), z.array(Ref).max(10));

export const ConfigLiberacaoSchema = z.strictObject({
  ligada: z.boolean(),
  responsaveis: ResponsaveisSchema,
  limiteCentavos: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  prazos: PrazosSchema,
});
export type ConfigLiberacao = z.infer<typeof ConfigLiberacaoSchema>;

export const ConfiguracaoPropostaSchema = ConfigLiberacaoSchema.omit({ ligada: true })
  .partial()
  .refine((c) => Object.values(c).some((v) => v !== undefined), "Informe ao menos uma regra.");
export type ConfiguracaoProposta = z.infer<typeof ConfiguracaoPropostaSchema>;

export const CONFIG_PADRAO: ConfigLiberacao = {
  ligada: false,
  responsaveis: {},
  limiteCentavos: 5_000_000,
  prazos: { lembreteMin: 60, subidaMin: 180, expiracaoMin: 720 },
};

/** O que impede ligar a liberação pelo WhatsApp. */
export type Impedimento =
  | { motivo: "sem_responsavel"; papel: PapelDeResponsavel }
  | { motivo: "pessoa_nao_apta"; papel: PapelDeResponsavel; pessoa: RefPessoa };

// ---- Pessoa relida do banco na transação -------------------------------------
export interface PessoaRelida extends RefPessoa {
  /** Usuário e Organização dele ativos. */
  ativa: boolean;
  /** Da Organização interna (Máxima). */
  interna: boolean;
  /** Nível efetivo na Organização do pedido (papéis ou Carteira); `null` = sem vínculo. */
  nivel: NivelPermissao | null;
  /** Nível dos papéis na própria Organização. */
  nivelProprio: NivelPermissao;
  telefone: string;
  email?: string | null;
  telefoneVerificado: string | null;
  elegivelEm: Date | null;
}

export type MotivoRecusa =
  | "codigo_desconhecido"
  | "nao_responsavel"
  | "pessoa_inativa"
  | "telefone_diferente"
  | "telefone_nao_verificado"
  | "em_quarentena"
  | "nivel_insuficiente"
  | "liberacao_desligada";

// ---- Entradas e resultados ------------------------------------------------------
export interface NovoPedido {
  workflowRunId: string;
  agentId: string;
  sopId?: string | null;
  motivo: TelaVermelhaMotivo;
  acaoIrreversivel?: AcaoIrreversivelTipo | null;
  resumo: string;
  parecerAuditor?: string | null;
  ferramenta: string | null;
  payload: unknown;
  /** Caminho do valor em reais no payload, vindo da concessão (`"valor"`, `"dados.total"`), nunca do modelo. */
  campoValor: string | null;
  referencia?: string | null;
  /** Campos do payload que o modelo escreve livremente: mudar só eles não faz outro pedido. */
  textosDoModelo?: readonly string[];
  auditorDivergiu: boolean;
  /** Todas as fases e os superiores: a lista não muda depois que o pedido nasce; mudar a chave abre outro, com a lista relida. */
  responsaveis: Responsavel[];
  apresentacao: Record<string, string>;
  solicitante: RefPessoa | null;
  origem: Pedido["origem"];
}

export interface AberturaPedido {
  pedido: Pedido;
  /** Já havia um pedido aberto igual: não avise de novo. */
  reutilizado: boolean;
  /** Reaproveitado, e foi outra pessoa que pediu primeiro: o resultado vai só para ela. */
  pedidoDeOutro?: boolean;
  substituidos: Pedido[];
  /** Responsáveis que podem ser avisados já. Vazio = sem responsável ou sem número verificado. */
  aptos: Responsavel[];
}

export interface ComandoDaPessoa {
  pessoa: RefPessoa;
  /** Número que enviou a mensagem, resolvido pelo canal. */
  telefone: string;
  codigo: string;
}

export type ResultadoComando =
  /** Mesma resposta neutra para código errado, alheio, inexistente ou sem permissão. `alertar`: 5º erro em 1 h. */
  | { tipo: "nao_encontrado"; alertar: boolean }
  /** Já decidido, vencido ou substituído. */
  | { tipo: "encerrado"; pedido: Pedido }
  | { tipo: "confirmar"; pedido: Pedido }
  | { tipo: "detalhes"; pedido: Pedido }
  | { tipo: "falta_outra"; pedido: Pedido }
  /** `proximo`: a discordância do auditor foi resolvida e nasceu o pedido do cliente. */
  | { tipo: "liberado"; pedido: Pedido; proximo: Pedido | null }
  | { tipo: "negado"; pedido: Pedido }
  | { tipo: "ambiguo"; pedidos: Pedido[] }
  | { tipo: "sem_espera" }
  | { tipo: "confirmacao_vencida"; pedido: Pedido };

export interface DecisaoAdmin {
  pedidoId: string;
  operador: RefPessoa;
  decisao: "aprovada" | "rejeitada";
  justificativa?: string;
}

export type ResultadoAdmin =
  | { tipo: "nao_encontrado" }
  /** A Organização decide pelo WhatsApp: a rota do Admin recusa. */
  | { tipo: "decide_no_whatsapp" }
  | { tipo: "b2b_parado"; pedido: Pedido }
  | { tipo: "sem_permissao" }
  | Extract<ResultadoComando, { tipo: "encerrado" | "falta_outra" | "liberado" | "negado" }>;

export type Reserva =
  | { tipo: "executar"; pedido: Pedido }
  /** Encerrada sem chamar ferramenta: `sem_acao` ou `falhou` (quem pediu saiu, conteúdo não confere). */
  | { tipo: "encerrada"; execucao: Execucao; pedido: Pedido };

export interface ResultadoExecucao {
  situacao: "concluido" | "falhou" | "incerto";
  /** Curto; telefones são mascarados ao gravar. */
  resultado?: string;
  /** Pagamento que o titular ainda confirma no banco. Só a equipe vê, no Admin. */
  confirmacao?: ConfirmacaoNoBanco;
}

export interface ConfirmacaoNoBanco {
  solicitacao: string;
  endereco: string | null;
}

export interface PedidoDetalhado {
  pedido: Pedido;
  execucao: Execucao | null;
  avisos: Aviso[];
}

export interface PedidoCaido {
  pedido: Pedido;
  /** Igual ao caído, com código novo; só na mudança da chave. */
  novo: Pedido | null;
}

export type TrabalhoDoRelogio =
  | { tipo: "aviso" | "lembrete" | "subida" | "expiracao" | "resultado"; pedido: Pedido; pessoas: RefPessoa[]; execucao: Execucao | null }
  /** Liberado e comprovadamente não começado. */
  | { tipo: "executar"; pedido: Pedido };

export type NovaMudanca = { operador: string; organizacaoDoOperador: string; justificativa: string } & (
  | { tipo: "telefone"; usuarioId: string; telefoneNovo: string }
  | { tipo: "nivel4"; usuarioId: string; papelId: string }
  /** Nível 4 na Carteira de quem é da Máxima. */
  | { tipo: "nivel4"; usuarioId: string; carteiraDe: string }
  | { tipo: "configuracao"; configuracao: ConfiguracaoProposta }
);

export type ConfirmacaoMudanca =
  | {
      ok: true;
      mudanca: MudancaCadastro;
      /** Mostrar só no Admin, uma vez: o número novo o envia ao Max. `null` quando a mudança já vale. */
      codigoDePosse: string | null;
      /** Número inteiro, só para o aviso ao número antigo. Não registrar. */
      telefoneAntigo: string | null;
      caidos: PedidoCaido[];
    }
  | { ok: false; impedimentos: Impedimento[] };

export interface FiltroPedidos {
  status?: StatusPedido;
  limite?: number;
}

export interface LiberacaoStore {
  // ---- Pedido
  abrirPedido(organizationId: string, novo: NovoPedido): Promise<AberturaPedido>;
  obterPedido(organizationId: string, pedidoId: string): Promise<PedidoDetalhado | null>;
  listarPedidos(organizationId: string, filtro?: FiltroPedidos): Promise<PedidoDetalhado[]>;
  /** Abertos que esperam esta pessoa, em todas as Organizações dela. */
  pedidosDaPessoa(pessoa: RefPessoa, telefone: string): Promise<Pedido[]>;

  // ---- Comandos do privado (sem Organização: o código é procurado na da pessoa e na Carteira dela)
  registrarLibera(comando: ComandoDaPessoa): Promise<ResultadoComando>;
  confirmarSim(comando: Omit<ComandoDaPessoa, "codigo"> & { codigo: string | null }): Promise<ResultadoComando>;
  negar(comando: ComandoDaPessoa): Promise<ResultadoComando>;
  consultarDetalhes(comando: ComandoDaPessoa): Promise<ResultadoComando>;
  /** Códigos com LIBERA feito e ainda no prazo de confirmar, da mais antiga à mais nova. */
  esperasDaPessoa(pessoa: RefPessoa): Promise<string[]>;
  /** `NÃO` ou outra mensagem: cancela só as confirmações abertas; os pedidos continuam. */
  cancelarConfirmacoes(pessoa: RefPessoa): Promise<Pedido[]>;
  /** Texto seguinte à negativa, em até 10 min. `null` = nada esperava motivo. */
  registrarMotivo(pessoa: RefPessoa, texto: string): Promise<{ pedido: Pedido; motivo: string } | null>;

  // ---- Admin
  decidirPeloAdmin(organizationId: string, decisao: DecisaoAdmin): Promise<ResultadoAdmin>;
  /** Número do reenvio aceito; `null` = desligada, encerrado, vencido ou menos de 10 min do anterior. */
  reservarReenvio(organizationId: string, pedidoId: string, operadorId: string): Promise<number | null>;

  // ---- Execução e avisos
  /** `null` = não liberado, já reservado ou à espera do pedido do cliente. */
  reservarExecucao(organizationId: string, pedidoId: string, leaseAte: Date): Promise<Reserva | null>;
  /** `false` = não há execução em curso (ex.: a reserva venceu e virou `incerto`). */
  finalizarExecucao(organizationId: string, pedidoId: string, resultado: ResultadoExecucao): Promise<boolean>;
  /** `true` só para quem deve enviar: uma vez por pedido, pessoa e tipo. */
  reservarAviso(organizationId: string, pedidoId: string, pessoaId: string, tipo: Exclude<TipoAviso, "reenvio">): Promise<boolean>;
  /** Vence pedidos, execuções e mudanças e devolve o que falta fazer. Não reserva aviso nem execução. */
  trabalhoDoRelogio(organizationId: string): Promise<TrabalhoDoRelogio[]>;

  // ---- Configuração
  lerConfiguracao(organizationId: string): Promise<ConfigLiberacao>;
  /** Único lugar que diz quem decide. Consulte antes de qualquer rota ou comando. */
  caminhoDaDecisao(organizationId: string): Promise<"whatsapp" | "admin">;
  impedimentosParaLigar(organizationId: string): Promise<Impedimento[]>;
  /**
   * Liga ou desliga. Os abertos são trocados por iguais, com código novo e o prazo original. `responsaveis`: por id
   * do pedido aberto, quem decide relido agora do cadastro.
   */
  definirChave(
    organizationId: string,
    entrada: { ligada: boolean; operador: RefPessoa; responsaveis?: ReadonlyMap<string, Responsavel[]> },
  ): Promise<{ ok: true; caidos: PedidoCaido[] } | { ok: false; impedimentos: Impedimento[] }>;

  // ---- Cadastro
  proporMudanca(organizationId: string, nova: NovaMudanca): Promise<MudancaCadastro>;
  confirmarMudanca(organizationId: string, mudancaId: string, operador: RefPessoa): Promise<ConfirmacaoMudanca>;
  cancelarMudanca(organizationId: string, mudancaId: string, operador: RefPessoa): Promise<MudancaCadastro>;
  listarMudancas(organizationId: string): Promise<MudancaCadastro[]>;
  /** Código recebido do número novo, cadastrado ou não. `null` = não é prova de posse. */
  provarPosse(entrada: { telefone: string; codigo: string }): Promise<MudancaCadastro | null>;
  /**
   * Derruba na hora os pedidos abertos em que a pessoa é responsável ou já aprovou. Chame ao desativar, excluir
   * ou baixar o nível. `organizacoes`: as que saíram da Carteira na mesma mudança; `soEssas` não toca nas demais.
   */
  invalidarPorPessoa(pessoa: RefPessoa, organizacoes?: string[], soEssas?: boolean): Promise<PedidoCaido[]>;
}
