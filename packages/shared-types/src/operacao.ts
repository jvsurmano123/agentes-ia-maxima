/**
 * Contratos das rotas do Admin para envio, liberação e mudança de cadastro (SAA-257).
 * Nenhum traz telefone inteiro, código de liberação, conteúdo da mensagem ou payload.
 */
import { z } from "zod";

const Uuid = z.string().uuid();
const Instante = z.string().datetime();
/** `telefoneMascarado`: só os últimos dígitos. */
export const PessoaResumoSchema = z.object({ id: Uuid, nome: z.string(), telefoneMascarado: z.string().nullable() });
export type PessoaResumo = z.infer<typeof PessoaResumoSchema>;

// ---------------------------------------------------------------------------
// Pedidos de liberação: GET /organizacoes/:orgId/liberacoes[?situacao=] e /liberacoes/:id
// ---------------------------------------------------------------------------
/** Calculada pela hora, não só pelo status gravado: vencido aparece vencido antes do relógio passar. */
export const SITUACOES_LIBERACAO = [
  "aguardando", "parcial", "sem_responsavel", "vencido", "negado", "substituido",
  "executando", "executado", "falhou", "incerto", "sem_acao",
] as const;
export const SituacaoLiberacaoSchema = z.enum(SITUACOES_LIBERACAO);
export type SituacaoLiberacao = z.infer<typeof SituacaoLiberacaoSchema>;

export const LiberacaoResumoSchema = z.object({
  id: Uuid,
  acao: z.string(),
  /** `null` = não se aplica ou não deu para ler; veja `valorSituacao`. */
  valorCentavos: z.number().int().nullable(),
  valorSituacao: z.enum(["legivel", "ilegivel", "nao_se_aplica"]),
  destino: z.string().nullable(),
  situacao: SituacaoLiberacaoSchema,
  /** `auditor`: a equipe Máxima resolve a discordância; `cliente`: o responsável decide. */
  fase: z.enum(["auditor", "cliente"]),
  liberacoes: z.number().int(),
  liberacoesExigidas: z.number().int(),
  responsaveis: z.array(PessoaResumoSchema),
  solicitante: PessoaResumoSchema.nullable(),
  /** Quem pediu também liberou. */
  autoliberacao: z.boolean(),
  /** Fazenda e fábrica: com a liberação desligada, fica parado. */
  b2b: z.boolean(),
  criadoEm: Instante,
  expiraEm: Instante,
});
export type LiberacaoResumo = z.infer<typeof LiberacaoResumoSchema>;

export const LiberacaoDetalheSchema = LiberacaoResumoSchema.extend({
  porQueTravou: z.string(),
  /** Campos escolhidos pelo servidor, prontos para mostrar. */
  campos: z.array(z.object({ rotulo: z.string(), valor: z.string() })),
  resultado: z.string().nullable(),
  /** Pagamento que o titular ainda confirma no banco. */
  confirmacaoNoBanco: z.object({ solicitacao: z.string(), endereco: z.string().nullable() }).nullable().default(null),
  linhaDoTempo: z.array(z.object({ em: Instante, texto: z.string(), quem: z.string().nullable() })),
  /** O que o operador logado pode fazer agora. `motivo` explica quando não pode. */
  acoes: z.object({
    decidir: z.object({ pode: z.boolean(), motivo: z.string().nullable() }),
    reenviar: z.object({ pode: z.boolean(), motivo: z.string().nullable() }),
  }),
});
export type LiberacaoDetalhe = z.infer<typeof LiberacaoDetalheSchema>;

export const LiberacoesRespostaSchema = z.object({
  ligada: z.boolean(),
  pedidos: z.array(LiberacaoResumoSchema),
  /** De todas as situações, mesmo com filtro. */
  contagens: z.partialRecord(SituacaoLiberacaoSchema, z.number().int()),
});
export type LiberacoesResposta = z.infer<typeof LiberacoesRespostaSchema>;

/** POST /liberacoes/:id/decidir: só com a liberação desligada; ligada responde 409. */
export const DecidirLiberacaoSchema = z.strictObject({
  decisao: z.enum(["aprovada", "rejeitada"]),
  justificativa: z.string().trim().max(400).optional(),
});
/** POST /liberacoes/:id/reenviar-aviso: sem corpo; 409 se desligada, encerrado, vencido ou cedo demais. */

// ---------------------------------------------------------------------------
// Configuração: GET /liberacao/configuracao, PUT /liberacao/chave, POST /mudancas
// ---------------------------------------------------------------------------
export const PAPEIS_RESPONSAVEL = ["dono", "segunda_pessoa", "gerente", "equipe_maxima", "gestor_maxima"] as const;
export const PapelResponsavelSchema = z.enum(PAPEIS_RESPONSAVEL);
export type PapelResponsavel = z.infer<typeof PapelResponsavelSchema>;
const RefSchema = z.strictObject({ organizationId: Uuid, usuarioId: Uuid });

export const ConfiguracaoLiberacaoRespostaSchema = z.object({
  ligada: z.boolean(),
  responsaveis: z.array(z.object({ papel: PapelResponsavelSchema, pessoa: PessoaResumoSchema, organizationId: Uuid, verificado: z.boolean() })),
  /** Quem pode ser escolhido para cada lado. */
  candidatos: z.array(z.object({ pessoa: PessoaResumoSchema, organizationId: Uuid, interna: z.boolean(), nivel: z.number().int(), verificado: z.boolean() })),
  limiteCentavos: z.number().int(),
  prazos: z.object({ lembreteMin: z.number().int(), subidaMin: z.number().int(), expiracaoMin: z.number().int() }),
  /** Em palavras. Vazio = pode ligar. */
  impedimentos: z.array(z.string()),
  /** Pedidos abertos que serão trocados por iguais, com o mesmo prazo, ao mudar a chave. */
  abertos: z.number().int(),
});
export type ConfiguracaoLiberacaoResposta = z.infer<typeof ConfiguracaoLiberacaoRespostaSchema>;
/** Ligar com impedimento responde 409 com `impedimentos`. */
export const ChaveLiberacaoSchema = z.strictObject({ ligada: z.boolean() });

/** POST /mudancas propõe; POST /mudancas/:id/confirmar (outro operador) e /cancelar. GET /mudancas lista. */
export const NovaMudancaSchema = z.discriminatedUnion("tipo", [
  z.strictObject({ tipo: z.literal("telefone"), usuarioId: Uuid, telefoneNovo: z.string().min(8).max(20), justificativa: z.string().trim().min(5).max(400) }),
  z.strictObject({ tipo: z.literal("nivel4"), usuarioId: Uuid, papelId: Uuid, justificativa: z.string().trim().min(5).max(400) }),
  /** Nível 4 na Carteira de quem é da Máxima. */
  z.strictObject({ tipo: z.literal("carteira4"), usuarioId: Uuid, carteiraDe: Uuid, justificativa: z.string().trim().min(5).max(400) }),
  z.strictObject({
    tipo: z.literal("configuracao"),
    responsaveis: z.partialRecord(PapelResponsavelSchema, z.array(RefSchema).max(10)).optional(),
    limiteCentavos: z.number().int().min(0).optional(),
    prazos: z.strictObject({ lembreteMin: z.number().int(), subidaMin: z.number().int(), expiracaoMin: z.number().int() }).optional(),
    justificativa: z.string().trim().min(5).max(400),
  }),
]);
export type NovaMudancaEntrada = z.infer<typeof NovaMudancaSchema>;

export const MudancaResumoSchema = z.object({
  id: Uuid,
  tipo: z.enum(["telefone", "nivel4", "configuracao"]),
  situacao: z.enum(["aguardando_confirmacao", "aguardando_posse", "em_espera", "aplicada", "cancelada", "expirada"]),
  /** O que muda, em palavras e com telefone mascarado. */
  resumo: z.string(),
  pessoa: PessoaResumoSchema.nullable(),
  propostaPor: z.string(),
  /** `false` para quem propôs: a confirmação é de outro operador. */
  possoConfirmar: z.boolean(),
  confirmadaPor: z.string().nullable(),
  criadaEm: Instante,
  codigoExpiraEm: Instante.nullable(),
  valeEm: Instante.nullable(),
});
export type MudancaResumo = z.infer<typeof MudancaResumoSchema>;
export const ConfirmacaoMudancaRespostaSchema = z.object({
  mudanca: MudancaResumoSchema,
  /** Mostrado uma única vez: a pessoa manda este código ao Max pelo número novo. */
  codigoDePosse: z.string().nullable(),
  pedidosCaidos: z.number().int(),
});
export type ConfirmacaoMudancaResposta = z.infer<typeof ConfirmacaoMudancaRespostaSchema>;

// ---------------------------------------------------------------------------
// Envios: GET /envios?aba=incertos|sem_destino|recentes, GET /envios/volume, GET e PUT /envio/configuracao
// ---------------------------------------------------------------------------
export const EnvioResumoSchema = z.object({
  id: Uuid,
  /** Classe e motivo já em palavras. */
  tipo: z.string(),
  destinatario: z.string(),
  situacao: z.enum(["enviado", "entregue", "lido", "respondido", "falhou", "incerto", "adiado", "bloqueado", "cancelado", "so_medido"]),
  motivo: z.string().nullable(),
  /** Quando o provedor não confirma: "sem confirmação"; respondida sem aviso de leitura: "sem confirmação de leitura". */
  confirmacao: z.string().nullable(),
  /** Só na cobrança que saiu: quantas das ações dela já tiveram resposta. */
  respostas: z.object({ respondidas: z.number().int().nonnegative(), total: z.number().int().positive() }).nullable().default(null),
  em: Instante,
  adiadoAte: Instante.nullable(),
  pessoaId: Uuid.nullable(),
});
export type EnvioResumo = z.infer<typeof EnvioResumoSchema>;
export const EnviosRespostaSchema = z.object({ envios: z.array(EnvioResumoSchema) });

/** Cobrança que não teve para quem ir (item 24) ou, com `P` no começo de `acao`, pedido sem gestor para responder. GET /envios?aba=sem_destino */
export const ExcecaoCobrancaSchema = z.object({
  id: z.string(),
  acao: z.string(),
  responsavel: z.string(),
  motivo: z.enum(["sem_cadastro", "pediu_parar", "pausou", "sem_superior", "superior_parou", "sem_dono_confirmado", "pedido_sem_gestor"]),
  subiuPara: z.string().nullable(),
  em: Instante,
  usuarioId: Uuid.nullable(),
});
export type ExcecaoCobranca = z.infer<typeof ExcecaoCobrancaSchema>;
export const ExcecoesRespostaSchema = z.object({ excecoes: z.array(ExcecaoCobrancaSchema) });

export const VolumeRespostaSchema = z.object({
  parados: z.array(z.object({ pessoa: PessoaResumoSchema, em: Instante })),
  silenciosas: z.array(z.object({ pessoa: PessoaResumoSchema, quantidade: z.number().int() })),
  porPessoa: z.array(z.object({ pessoa: PessoaResumoSchema, quantidade: z.number().int() })),
  recebedores: z.number().int(),
  emAlerta: z.number().int(),
  /** Parados na semana e silenciosas passam de 10% de quem recebeu. */
  alerta: z.boolean(),
});
export type VolumeResposta = z.infer<typeof VolumeRespostaSchema>;

export const ConfiguracaoEnvioRespostaSchema = z.object({
  modo: z.enum(["registrar", "aplicar"]),
  /** Minutos do dia. */
  horario: z.object({ abre: z.number().int(), fecha: z.number().int(), fuso: z.string() }),
  /** Trava geral das rotinas no servidor. */
  rotinasModo: z.enum(["desligado", "simulacao", "real"]),
});
export type ConfiguracaoEnvioResposta = z.infer<typeof ConfiguracaoEnvioRespostaSchema>;
export const ConfiguracaoEnvioEntradaSchema = z
  .strictObject({
    modo: z.enum(["registrar", "aplicar"]).optional(),
    horario: z.strictObject({ abre: z.number().int().min(0).max(1439), fecha: z.number().int().min(1).max(1440) }).nullable().optional(),
  })
  .refine((c) => c.modo !== undefined || c.horario !== undefined, "Informe o que muda.");

/** GET /agendamentos/:id/destinatarios: aviso antes de "Executar agora". */
export const DestinatariosRespostaSchema = z.object({
  total: z.number().int(),
  parados: z.array(PessoaResumoSchema),
  pausados: z.array(PessoaResumoSchema),
});
export type DestinatariosResposta = z.infer<typeof DestinatariosRespostaSchema>;
