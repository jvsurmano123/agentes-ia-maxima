/**
 * Número da Máxima e Grupos de Área (ADR-0015): contratos do Admin.
 *
 * - Um só número (sessão `maxima` da Organização interna) atende os grupos de todas as
 *   Organizações.
 * - Um Grupo de Área pertence a uma Organização (e, opcionalmente, a uma Unidade) e atende as
 *   Áreas escolhidas (Diretores da Equipe de Agentes da Organização), ou todas.
 * - O kit sugerido cria, pelo próprio número, um grupo Geral e um grupo por Área.
 */
import { z } from "zod";
import { SessaoWahaStatusSchema, WhatsappDriverKindSchema } from "./admin.js";
import { OrganizacaoTipoSchema } from "./domain.js";
import { UrlDeMidiaPublicaSchema } from "./midia-publica.js";

const Uuid = z.string().uuid();
const IsoDate = z.string();
const Telefone = z.string().trim().min(10).max(24);

/** Sessão do Número da Máxima quando `WAHA_SESSIONS` não define outra. */
export const SESSAO_NUMERO_MAXIMA = "maxima";
/** Nome de perfil padrão do Número da Máxima. */
export const PERFIL_NUMERO_MAXIMA = "Max · Máxima";
/** Quem não está cadastrado é atendido no máximo no Nível 2 (Gestão). */
export const NIVEL_NAO_CADASTRADO_MAXIMO = 2;
/** Limite do WhatsApp para o nome (assunto) de um grupo. */
export const NOME_GRUPO_WHATSAPP_MAX = 100;

export const NIVEL_NAO_CADASTRADO_LABELS: Record<number, string> = {
  0: "0 · Leitura",
  1: "1 · Operacional",
  2: "2 · Gestão",
};

// ---------------------------------------------------------------------------
// Configuração do Grupo de Área
// ---------------------------------------------------------------------------
export const GrupoAreaConfigRequestSchema = z
  .object({
    organizationId: Uuid,
    unidadeId: Uuid.nullable().optional(),
    /** Nome do grupo na plataforma; sem ele, vale o nome do grupo no WhatsApp. */
    nome: z.string().trim().min(2).max(160).optional(),
    areas: z.array(z.string().trim().min(1).max(80)).max(50).default([]),
    todasAreas: z.boolean().default(false),
    nivelNaoCadastrado: z.number().int().min(0).max(NIVEL_NAO_CADASTRADO_MAXIMO).default(0),
    /** Na primeira configuração, o Max se apresenta no grupo (como chamá-lo e o que atende). */
    apresentar: z.boolean().default(true),
  })
  .strict()
  .refine((v) => v.todasAreas || v.areas.length > 0, {
    message: "Escolha ao menos uma Área ou marque Todas.",
    path: ["areas"],
  });
export type GrupoAreaConfigRequest = z.input<typeof GrupoAreaConfigRequestSchema>;

export const SituacaoParticipanteSchema = z.enum([
  "cadastrado",
  "equipe_maxima",
  "organograma_sem_cadastro",
  "nao_cadastrado",
  "numero_maxima",
]);
export type SituacaoParticipante = z.infer<typeof SituacaoParticipanteSchema>;

export const SITUACAO_PARTICIPANTE_LABELS: Record<SituacaoParticipante, string> = {
  cadastrado: "Cadastrado",
  equipe_maxima: "Equipe Máxima",
  organograma_sem_cadastro: "No Organograma, sem cadastro",
  nao_cadastrado: "Não cadastrado",
  numero_maxima: "Número da Máxima",
};

export const PapelParticipanteSchema = z.enum(["membro", "admin", "superadmin"]);
export type PapelParticipante = z.infer<typeof PapelParticipanteSchema>;

export const ParticipanteGrupoSchema = z.object({
  /** Identidade no WhatsApp (JID `@s.whatsapp.net` ou LID `@lid`). */
  participante: z.string(),
  telefone: z.string().nullable(),
  nome: z.string().nullable(),
  papel: PapelParticipanteSchema,
  situacao: SituacaoParticipanteSchema,
  /** Usuário cadastrado (da Organização do grupo ou da Equipe Máxima). */
  usuarioId: Uuid.nullable(),
  usuarioNome: z.string().nullable(),
  /** Nome no Organograma quando a pessoa aparece lá sem cadastro. */
  organogramaNome: z.string().nullable(),
  /** Aviso sobre como o Max atende a pessoa (ex.: Equipe Máxima sem esta Organização na Carteira). */
  observacao: z.string().nullable(),
});
export type ParticipanteGrupo = z.infer<typeof ParticipanteGrupoSchema>;

export const GrupoAreaResumoSchema = z.object({
  id: Uuid,
  organizationId: Uuid,
  organizationNome: z.string(),
  organizationTipo: OrganizacaoTipoSchema,
  unidadeId: Uuid.nullable(),
  unidadeNome: z.string().nullable(),
  wahaGroupId: z.string(),
  nome: z.string(),
  sessionId: z.string(),
  /** `false` = Max pausado no grupo. */
  ativo: z.boolean(),
  areas: z.array(z.string()),
  /** Nomes das Áreas (Diretores) na ordem de `areas`. */
  areasNomes: z.array(z.string()),
  todasAreas: z.boolean(),
  nivelNaoCadastrado: z.number().int().min(0).max(NIVEL_NAO_CADASTRADO_MAXIMO),
  numeroEAdmin: z.boolean(),
  configurado: z.boolean(),
  configuradoPor: z.string().nullable(),
  configuradoEm: IsoDate.nullable(),
  participantes: z.number().int().nonnegative(),
  naoCadastrados: z.number().int().nonnegative(),
  ultimaMensagemEm: IsoDate.nullable(),
  /** Respostas do Max nos últimos 7 dias. */
  chamadas7d: z.number().int().nonnegative(),
  /** Só ao salvar: a configuração foi gravada, mas falta algo para o Max atender no grupo. */
  aviso: z.string().optional(),
});
export type GrupoAreaResumo = z.infer<typeof GrupoAreaResumoSchema>;

/** Grupo em que o Número da Máxima está, mas que ninguém configurou (lido ao vivo). */
export const GrupoAguardandoSchema = z.object({
  wahaGroupId: z.string(),
  nome: z.string(),
  participantes: z.number().int().nonnegative(),
});
export type GrupoAguardando = z.infer<typeof GrupoAguardandoSchema>;

export const NumeroMaximaSchema = z.object({
  /** A sessão do número está registrada na Organização interna. */
  configurado: z.boolean(),
  organizationId: Uuid.nullable(),
  sessionName: z.string(),
  status: z.union([SessaoWahaStatusSchema, z.literal("UNKNOWN")]),
  conectado: z.boolean(),
  phoneNumber: z.string().nullable(),
  pushName: z.string().nullable(),
  lid: z.string().nullable(),
  lastError: z.string().nullable(),
  ultimoEventoEm: IsoDate.nullable(),
  driver: WhatsappDriverKindSchema.or(z.literal("in-memory")).nullable(),
  perfilNome: z.string(),
});
export type NumeroMaxima = z.infer<typeof NumeroMaximaSchema>;

/**
 * O que o operador do Admin pode fazer no WhatsApp: o Nível 4 da Máxima faz tudo; o CLC cria e
 * configura grupos, membros e cadastro das Organizações da Carteira dele.
 */
export const PermissoesWhatsappSchema = z.object({
  /** Registrar, conectar, desconectar e editar o perfil do Número da Máxima. */
  gerenciarNumero: z.boolean(),
  /** Configura grupos de qualquer Organização. */
  todasOrganizacoes: z.boolean(),
  /** Organizações em que configura grupos (a Carteira do CLC); vazio com `todasOrganizacoes`. */
  organizacoes: z.array(Uuid),
});
export type PermissoesWhatsapp = z.infer<typeof PermissoesWhatsappSchema>;

/** Área que um grupo pode atender: um Diretor da Equipe de Agentes da Organização. */
export const AreaGrupoSchema = z.object({
  id: z.string(),
  /** Rótulo curto da Área (ex.: "Pecuária", "Financeiro & Administrativo"). */
  nome: z.string(),
});
export type AreaGrupo = z.infer<typeof AreaGrupoSchema>;

/** Pausar ou retomar o Max no grupo, ou renomear o grupo na plataforma. */
export const AtualizarGrupoAreaRequestSchema = z
  .object({
    ativo: z.boolean().optional(),
    nome: z.string().trim().min(2).max(160).optional(),
  })
  .strict()
  .refine((v) => v.ativo !== undefined || v.nome !== undefined, { message: "Informe o que mudar no grupo." });
export type AtualizarGrupoAreaRequest = z.input<typeof AtualizarGrupoAreaRequestSchema>;

export const GrupoAreaDetalheSchema = z.object({
  grupo: GrupoAreaResumoSchema,
  participantes: z.array(ParticipanteGrupoSchema),
  participantesAtualizadosEm: IsoDate.nullable(),
  /** Conversa do grupo em `/conversas`, quando já houve mensagem. */
  conversaId: Uuid.nullable(),
});
export type GrupoAreaDetalhe = z.infer<typeof GrupoAreaDetalheSchema>;

export const PerfilNumeroRequestSchema = z
  .object({
    nome: z.string().trim().min(2).max(25),
    fotoUrl: z.string().trim().max(500).pipe(UrlDeMidiaPublicaSchema).optional(),
  })
  .strict();
export type PerfilNumeroRequest = z.input<typeof PerfilNumeroRequestSchema>;

// ---------------------------------------------------------------------------
// Membros e convite
// ---------------------------------------------------------------------------
export const AtualizarMembrosRequestSchema = z
  .object({
    adicionar: z.array(Telefone).max(50).default([]),
    remover: z.array(Telefone).max(50).default([]),
  })
  .strict()
  .refine((v) => v.adicionar.length + v.remover.length > 0, { message: "Informe quem adicionar ou remover." });
export type AtualizarMembrosRequest = z.input<typeof AtualizarMembrosRequestSchema>;

export const AtualizarMembrosResultadoSchema = z.object({
  adicionados: z.array(z.string()),
  removidos: z.array(z.string()),
  /** Telefones que o WhatsApp não deixou adicionar (privacidade): mande o convite. */
  naoAdicionados: z.array(z.string()),
  conviteUrl: z.string().nullable(),
});
export type AtualizarMembrosResultado = z.infer<typeof AtualizarMembrosResultadoSchema>;

export const ConviteGrupoSchema = z.object({ conviteUrl: z.string() });
export type ConviteGrupo = z.infer<typeof ConviteGrupoSchema>;

/** Grupos em que a pessoa está, para o "remover também dos grupos" ao desativar. */
export const GrupoDaPessoaSchema = z.object({
  grupoId: Uuid,
  organizationId: Uuid,
  organizationNome: z.string(),
  nome: z.string(),
  wahaGroupId: z.string(),
  /** Só dá para remover onde o Número da Máxima é administrador. */
  podeRemover: z.boolean(),
});
export type GrupoDaPessoa = z.infer<typeof GrupoDaPessoaSchema>;

export const RemoverDosGruposRequestSchema = z
  .object({
    grupos: z.array(z.object({ organizationId: Uuid, grupoId: Uuid }).strict()).min(1).max(50),
  })
  .strict();
export type RemoverDosGruposRequest = z.input<typeof RemoverDosGruposRequestSchema>;

export const RemoverDosGruposResultadoSchema = z.object({
  removidos: z.array(z.object({ grupoId: Uuid, nome: z.string() })),
  falhas: z.array(z.object({ grupoId: Uuid, nome: z.string(), erro: z.string() })),
});
export type RemoverDosGruposResultado = z.infer<typeof RemoverDosGruposResultadoSchema>;

// ---------------------------------------------------------------------------
// Kit sugerido (criação de grupos pelo número, em segundo plano)
// ---------------------------------------------------------------------------
export const MembroSugeridoSchema = z.object({
  telefone: z.string(),
  nome: z.string(),
  origem: z.enum(["cadastrado", "clc", "equipe_maxima"]),
  /** Já vem marcado para entrar nos grupos do kit. */
  marcado: z.boolean(),
});
export type MembroSugerido = z.infer<typeof MembroSugeridoSchema>;

export const KitGrupoSugeridoSchema = z.object({
  nome: z.string(),
  areas: z.array(z.string()),
  todasAreas: z.boolean(),
  /** Nome da Área (Diretor) ou "Geral". */
  rotulo: z.string(),
  /** Já existe grupo configurado para esta Área na Organização/Unidade. */
  jaExiste: z.boolean(),
});
export type KitGrupoSugerido = z.infer<typeof KitGrupoSugeridoSchema>;

export const SugestaoKitSchema = z.object({
  organizationId: Uuid,
  organizacaoNome: z.string(),
  unidadeId: Uuid.nullable(),
  unidadeNome: z.string().nullable(),
  grupos: z.array(KitGrupoSugeridoSchema),
  membros: z.array(MembroSugeridoSchema),
  /** O número precisa estar conectado para criar grupos. */
  numeroConectado: z.boolean(),
});
export type SugestaoKit = z.infer<typeof SugestaoKitSchema>;

export const KitGrupoPedidoSchema = z
  .object({
    nome: z.string().trim().min(2).max(NOME_GRUPO_WHATSAPP_MAX),
    areas: z.array(z.string().trim().min(1).max(80)).max(50).default([]),
    todasAreas: z.boolean().default(false),
    membros: z.array(Telefone).max(200).default([]),
  })
  .strict()
  .refine((v) => v.todasAreas || v.areas.length > 0, { message: "Cada grupo precisa de uma Área ou de Todas." });
export type KitGrupoPedido = z.input<typeof KitGrupoPedidoSchema>;

export const CriarKitRequestSchema = z
  .object({
    unidadeId: Uuid.nullable().optional(),
    nivelNaoCadastrado: z.number().int().min(0).max(NIVEL_NAO_CADASTRADO_MAXIMO).default(0),
    grupos: z.array(KitGrupoPedidoSchema).min(1).max(12),
    /** Telefones promovidos a administrador em todos os grupos (ex.: o CLC). */
    administradores: z.array(Telefone).max(10).default([]),
  })
  .strict();
export type CriarKitRequest = z.input<typeof CriarKitRequestSchema>;

export const KitStatusSchema = z.enum(["em_andamento", "concluido", "concluido_com_falhas", "falhou"]);
export type KitStatus = z.infer<typeof KitStatusSchema>;

export const KitItemStatusSchema = z.enum(["pendente", "criando", "criado", "falhou"]);
export type KitItemStatus = z.infer<typeof KitItemStatusSchema>;

export const KitItemSchema = z.object({
  nome: z.string(),
  areas: z.array(z.string()),
  todasAreas: z.boolean(),
  membros: z.array(z.string()),
  status: KitItemStatusSchema,
  wahaGroupId: z.string().nullable(),
  grupoId: Uuid.nullable(),
  conviteUrl: z.string().nullable(),
  naoAdicionados: z.array(z.string()),
  erro: z.string().nullable(),
});
export type KitItem = z.infer<typeof KitItemSchema>;

export const KitWhatsappSchema = z.object({
  id: Uuid,
  organizationId: Uuid,
  unidadeId: Uuid.nullable(),
  nivelNaoCadastrado: z.number().int().min(0).max(NIVEL_NAO_CADASTRADO_MAXIMO),
  administradores: z.array(z.string()),
  status: KitStatusSchema,
  solicitadoPor: z.string().nullable(),
  itens: z.array(KitItemSchema),
  /** Quando o próximo grupo pode ser criado (intervalo contra banimento). */
  proximoEm: IsoDate.nullable(),
  criadoEm: IsoDate,
  atualizadoEm: IsoDate,
});
export type KitWhatsapp = z.infer<typeof KitWhatsappSchema>;

export const KIT_STATUS_LABELS: Record<KitStatus, string> = {
  em_andamento: "Criando grupos",
  concluido: "Grupos criados",
  concluido_com_falhas: "Concluído com falhas",
  falhou: "Falhou",
};

// ---------------------------------------------------------------------------
// Visão geral do WhatsApp no Admin
// ---------------------------------------------------------------------------
export const GruposWhatsappVisaoGeralSchema = z.object({
  numero: NumeroMaximaSchema,
  grupos: z.array(GrupoAreaResumoSchema),
  aguardando: z.array(GrupoAguardandoSchema),
  /** Erro ao listar os grupos ao vivo (o número pode estar desconectado). */
  erroAoVivo: z.string().nullable(),
  /** Kits ainda criando grupos: o Admin retoma o acompanhamento. */
  kitsEmAndamento: z.array(KitWhatsappSchema),
  permissoes: PermissoesWhatsappSchema,
});
export type GruposWhatsappVisaoGeral = z.infer<typeof GruposWhatsappVisaoGeralSchema>;

// ---------------------------------------------------------------------------
// Destino das rotinas agendadas
// ---------------------------------------------------------------------------
/**
 * Para onde vai a mensagem de uma rotina (`payload.destino`). Sem destino, vale o grupo da
 * área do agente; se nenhum grupo atende a área, a execução falha com o motivo.
 */
export const DestinoRotinaSchema = z.discriminatedUnion("tipo", [
  z.object({ tipo: z.literal("grupo_da_area") }).strict(),
  z.object({ tipo: z.literal("grupo"), grupoId: Uuid }).strict(),
  z.object({ tipo: z.literal("privado"), usuarioId: Uuid }).strict(),
]);
export type DestinoRotina = z.infer<typeof DestinoRotinaSchema>;

/** Destino como está gravado: o do contrato ou o endereço escrito no formato antigo `{ sessionId, chatId }`. */
export type DestinoLido = DestinoRotina | { tipo: "endereco"; sessionId: string; chatId: string };

/**
 * Única leitura do destino de uma rotina de agente. `destino: null` vale o mesmo que ausente: endereço
 * escrito, se houver; senão, o grupo da área. Devolve `null` quando o destino gravado é inválido.
 */
export function lerDestinoRotina(payload: Record<string, unknown> | null | undefined): DestinoLido | null {
  const { destino, sessionId, chatId } = payload ?? {};
  if (destino === undefined || destino === null) {
    return typeof sessionId === "string" && typeof chatId === "string" ? { tipo: "endereco", sessionId, chatId } : { tipo: "grupo_da_area" };
  }
  const lido = DestinoRotinaSchema.safeParse(destino);
  return lido.success ? lido.data : null;
}

export const DESTINO_ROTINA_LABELS: Record<DestinoRotina["tipo"], string> = {
  grupo_da_area: "Grupo da área (automático)",
  grupo: "Um grupo escolhido",
  privado: "Privado de uma pessoa",
};
