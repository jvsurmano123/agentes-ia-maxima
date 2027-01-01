/**
 * Tipos públicos (registros e inputs) do `@maxima/governance-db`.
 * Datas são sempre strings ISO-8601 para compatibilidade com `@maxima/shared-types`.
 */
import type {
  PlaygroundChannel,
  PlaygroundConversaDetalhe,
  PlaygroundConversaResumo,
  PlaygroundEventoGravado,
  PlaygroundSimulateResponse,
  PlaygroundTurnoEstado,
  PlaygroundTurnoSalvo,
  AcaoIrreversivelTipo,
  AgentDefinition,
  AgentOrigin,
  AgentTrainingConfig,
  AgentFront,
  AgentTier,
  ConcessaoFerramenta,
  ConcessaoModo,
  ConcessaoTipo,
  EscopoRegistro,
  KitItem,
  KitStatus,
  NivelPermissao,
  OrganizacaoTipo,
  PedidoAgente,
  PedidoAgenteStatus,
  PedidoAvisoStatus,
  RequestContextData,
  SessionRiskProfile,
  SkillPopFrontmatter,
  TelaVermelhaStatus,
  WhatsappConversaDetalhe,
  WhatsappConversaResumo,
  WhatsappConversasMetricas,
  WhatsappDirecaoMensagem,
  WhatsappMensagemSalva,
  WhatsappMidiaResumo,
  WhatsappStatusEntrega,
} from "@maxima/shared-types";

export type StatusDinamico = "sandbox" | "ativo" | "inativo";
export type SessaoWahaStatus = "STOPPED" | "STARTING" | "SCAN_QR_CODE" | "WORKING" | "FAILED";
export type UnidadeTipo = "fazenda" | "fabrica" | "filial" | "holding";
export type TelaVermelhaMotivo =
  | "divergencia_cross_model"
  | "violacao_regra_deterministica"
  | "acao_irreversivel_hitl"
  | "violacao_margem_minima"
  | "dupla_aprovacao_b2b"
  | "aprovacao_agente_sandbox";

// ---------------------------------------------------------------------------
// Registros
// ---------------------------------------------------------------------------
export interface OrganizacaoRecord {
  id: string;
  slug: string;
  nome: string;
  tipo: OrganizacaoTipo;
  ativa: boolean;
  parametrosMetodologia: Record<string, unknown>;
  criadoEm: string;
}

export interface UnidadeRecord {
  id: string;
  organizationId: string;
  nome: string;
  tipo: UnidadeTipo;
  ativa: boolean;
  criadoEm: string;
}

export interface UsuarioRecord {
  id: string;
  organizationId: string;
  nome: string;
  telefoneWhatsapp: string;
  email: string | null;
  ativo: boolean;
  /** Vínculo com o usuário do Supabase Auth (`auth.users.id`) — migration 0003. */
  authUserId: string | null;
  criadoEm: string;
  /** Número que provou posse e desde quando decide pedidos (migration 0015). Ausente = nunca verificado. */
  telefoneVerificado?: string | null;
  telefoneVerificadoEm?: string | null;
  elegivelEm?: string | null;
}

export interface PapelRecord {
  id: string;
  organizationId: string;
  nome: string;
  nivelPermissao: NivelPermissao;
  unidadeIds: string[];
  centroCustoIds: string[];
}

export interface UsuarioPapelRecord {
  id: string;
  organizationId: string;
  usuarioId: string;
  papelId: string;
}

export interface CarteiraRecord {
  id: string;
  organizationId: string;
  usuarioId: string;
  targetOrganizationId: string;
  nivelPermissao: NivelPermissao;
}

export type SessaoWahaDriver = "evolution" | "waha";

export interface SessaoWahaRecord {
  id: string;
  organizationId: string;
  sessionName: string;
  riskProfile: SessionRiskProfile;
  status: SessaoWahaStatus;
  ultimoEventoEm: string | null;
  phoneNumber: string | null;
  pushName: string | null;
  driver: SessaoWahaDriver;
  lastError: string | null;
  /** Identidade `@lid` do número pareado (migration 0011). */
  lid: string | null;
}

export interface AtualizarStatusSessaoExtra {
  phoneNumber?: string | null;
  pushName?: string | null;
  driver?: SessaoWahaDriver;
  lastError?: string | null;
  lid?: string | null;
}

/** Grupo de Área (ADR-0015): grupo de WhatsApp de uma Organização e das Áreas que atende. */
export interface GrupoWhatsappRecord {
  id: string;
  organizationId: string;
  unidadeId: string | null;
  wahaGroupId: string;
  nome: string;
  sessionId: string;
  /** `false` = Max pausado no grupo. */
  ativo: boolean;
  /** Ids dos Diretores (Áreas) da Equipe da Organização. */
  areas: string[];
  todasAreas: boolean;
  /** Nível (0 a 2) de quem fala no grupo sem cadastro. */
  nivelNaoCadastrado: number;
  numeroEAdmin: boolean;
  configuradoPor: string | null;
  /** `null` = sem configuração: o Max fica em silêncio. */
  configuradoEm: string | null;
  apresentacaoEnviadaEm: string | null;
  participantesAtualizadosEm: string | null;
  criadoEm: string;
}

export type PapelParticipanteWhatsapp = "membro" | "admin" | "superadmin";

export interface ParticipanteWhatsappRecord {
  organizationId: string;
  grupoId: string;
  /** JID (`@s.whatsapp.net`) ou LID (`@lid`). */
  participante: string;
  telefone: string | null;
  nome: string | null;
  papel: PapelParticipanteWhatsapp;
  atualizadoEm: string;
}

export interface ParticipanteWhatsappInput {
  participante: string;
  telefone?: string | null;
  nome?: string | null;
  papel?: PapelParticipanteWhatsapp;
}

export type AcaoParticipantesWhatsapp = "add" | "remove" | "promote" | "demote";

/** Kit sugerido de Grupos de Área (migration 0011). */
export interface KitWhatsappRecord {
  id: string;
  organizationId: string;
  unidadeId: string | null;
  nivelNaoCadastrado: number;
  administradores: string[];
  status: KitStatus;
  solicitadoPor: string | null;
  itens: KitItem[];
  proximoEm: string | null;
  processandoAte: string | null;
  criadoEm: string;
  atualizadoEm: string;
}

export interface CriarKitWhatsappInput {
  unidadeId?: string | null;
  nivelNaoCadastrado?: number;
  administradores?: string[];
  solicitadoPor?: string | null;
  itens: KitItem[];
}

export interface AtualizarKitWhatsappPatch {
  status?: KitStatus;
  itens?: KitItem[];
  proximoEm?: string | null;
  processandoAte?: string | null;
}

/**
 * Prefixo do `correlationId` da apresentação do Max num grupo recém-configurado (ADR-0015).
 * Ela é guardada como `outbound_agente` (responder a ela chama o Max), mas não é resposta a uma chamada.
 */
export const PREFIXO_CORRELACAO_APRESENTACAO = "whatsapp:apresentacao:";

/** Atividade recente de uma conversa de grupo (lista de Grupos de Área no Admin). */
export interface AtividadeGrupoWhatsapp {
  chatId: string;
  conversaId: string;
  ultimaMensagemEm: string | null;
  /** Respostas do Max (`outbound_agente`) desde o instante pedido, sem contar a apresentação. */
  chamadas: number;
}

/** Um atendimento do WhatsApp visto pelo Escritório 3D: pedido, resposta e o que os agentes fizeram. */
export interface AtendimentoWhatsappRecord {
  correlationId: string;
  canal: PlaygroundChannel;
  solicitante: string | null;
  pedido: string;
  /** `null` enquanto os agentes ainda trabalham. */
  resposta: string | null;
  statusExecucao: string | null;
  agenteId: string | null;
  latenciaMs: number | null;
  eventos: PlaygroundEventoGravado[];
  /** Resposta: quando foi gravada. Em andamento: quando o pedido chegou. */
  em: string;
}

/** Concessão sem o envelope cifrado (o segredo só sai via `getConcessaoSecret`). */
export type ConcessaoFerramentaRecord = ConcessaoFerramenta & { hasSecret: boolean };

/**
 * Definição gravada num registro de agente: COMPLETA quando o agente foi criado nesta camada
 * (`custom`/`architect_sandbox`); só os campos que diferem da camada de cima quando é um
 * ajuste (`canonical_override`/`modelo_override`) — migration 0008.
 */
export type DefinicaoRegistro = Partial<AgentDefinition> & { id: string };

/** Valores efetivos de nome/nível/frente/Diretor de um ajuste (colunas da tabela). */
export interface IdentidadeAgente {
  nome: string;
  tier: AgentTier;
  front: AgentFront;
  parentDirectorId: string | null;
}

export interface AgenteDinamicoRecord {
  id: string;
  organizationId: string;
  agentId: string;
  /** Nome/nível/frente/Diretor efetivos quando o registro foi gravado (o servidor recalcula a herança). */
  nome: string;
  tier: AgentTier;
  front: AgentFront;
  parentDirectorId: string | null;
  definition: DefinicaoRegistro;
  /** `null` = herda o status da camada de cima (só em ajustes). */
  status: StatusDinamico | null;
  criadoPor: string | null;
  aprovadoPor: string | null;
  criadoEm: string;
  /**
   * Treinamento (migration 0002). Agente criado nesta camada: completo. Ajuste: só as seções
   * ajustadas (seção ausente = herda).
   */
  trainingConfig: Partial<AgentTrainingConfig>;
  /**
   * `canonical_override` (template do Git ajustado), `modelo_override` (agente do Modelo ajustado
   * numa fazenda), `custom` (Studio) ou `architect_sandbox`.
   */
  origin: AgentOrigin;
  /** Tombstone: agente herdado oculto nesta camada (null = vigente). */
  deletedAt: string | null;
  atualizadoEm: string;
  atualizadoPor: string | null;
  /** `modelo_fazenda` = registro do Modelo Fazenda (só na Organização interna) — migration 0008. */
  escopo: EscopoRegistro;
}

export interface SkillDinamicaRecord {
  id: string;
  organizationId: string;
  skillName: string;
  agentId: string;
  frontmatter: SkillPopFrontmatter;
  instructions: string;
  referencesJson: Record<string, string>;
  status: StatusDinamico;
  versao: number;
  criadoEm: string;
  /** Quem gerou esta versão (migration 0002). */
  criadoPor: string | null;
  /** Nota livre da alteração (changelog da versão). */
  notaVersao: string | null;
  /** Soft-delete do POP na Organização (todas as versões recebem o mesmo carimbo). */
  deletedAt: string | null;
  /** `modelo_fazenda` = POP do Modelo Fazenda (só na Organização interna) — migration 0008. */
  escopo: EscopoRegistro;
}

/** Pedido de Agente de uma fazenda (tabela `solicitacoes_agente` — migration 0008). */
export type PedidoAgenteRecord = Omit<PedidoAgente, "organizacaoNome"> & { correlationId: string | null };

export interface AprovacaoRecord {
  userId: string;
  organizationId: string;
  decisao: "aprovada" | "rejeitada";
  justificativa?: string;
  nivelPermissaoEfetivo: NivelPermissao;
  decididoEm: string;
  via?: "whatsapp" | "admin";
}

/** Estruturalmente compatível com `TelaVermelha` de `@maxima/shared-types`. */
export interface TelaVermelhaRecord {
  id: string;
  organizationId: string;
  workflowRunId: string;
  agentId: string;
  sopId: string | null;
  motivo: TelaVermelhaMotivo;
  acaoIrreversivel: AcaoIrreversivelTipo | null;
  resumo: string;
  payloadExecutor: unknown;
  parecerAuditor: string | null;
  status: TelaVermelhaStatus;
  requiredApprovers: number;
  minNivelAprovador: NivelPermissao;
  aprovacoes: AprovacaoRecord[];
  criadoEm: string;
  atualizadoEm: string;
  /** Presente = Pedido de Liberação: só `store.liberacao` decide. */
  payloadHash?: string | null;
}

export interface AgendamentoOrgRecord {
  id: string;
  organizationId: string;
  agentId: string;
  sopId: string | null;
  cronExpr: string;
  timezone: string;
  payload: Record<string, unknown>;
  ativo: boolean;
  ultimaExecucaoEm: string | null;
  /** Trava da rotina (ADR-0024 §2): nasce `bloqueada`; só Nível 4 libera. */
  modoEnvio: ModoEnvioRotina;
  modoAlteradoEm: string | null;
  modoAlteradoPor: string | null;
  /** Impressão do que foi revisado na liberação (`versaoDaRotina`); `null` = nunca liberada. */
  versaoLiberada: string | null;
  /** Área do agente na liberação: `""` = agente sem área; `null` = não informada. */
  areaLiberada: string | null;
  religadaEm: string | null;
  /** Última ocorrência já tratada (enviada, perdida ou pulada). */
  ocorrenciasAte: string | null;
}

export type ModoEnvioRotina = "bloqueada" | "simulacao" | "real";

export interface AlterarModoEnvioOpcoes {
  /** Versão que a pessoa revisou. Se a rotina ou o destino mudou, a liberação é recusada (`CONFLITO`). */
  versao?: string;
  /** Área atual do agente (`""` = sem área). */
  area?: string | null;
}

export type OrigemExecucaoRotina = "automatica" | "manual";
export type StatusExecucaoRotina = "reservada" | "concluida" | "simulada" | "falhou" | "interrompida";

export interface ExecucaoRotinaRecord {
  id: string;
  organizationId: string;
  agendamentoId: string;
  origem: OrigemExecucaoRotina;
  modo: "simulacao" | "real";
  /** Ocorrência do horário: a que esta execução atende (automática) ou a que o clique substitui (manual). */
  previstaEm: string | null;
  status: StatusExecucaoRotina;
  /** Envios autorizados até agora. */
  envios: number;
  correlationId: string;
  /** Rotina, destino e chaves (ligada, modo) no momento da reserva. */
  versao: string;
  reservadaEm: string;
  expiraEm: string;
  finalizadaEm: string | null;
}

export interface ReservarExecucaoInput {
  origem: OrigemExecucaoRotina;
  modo: "simulacao" | "real";
  previstaEm: Date | null;
  correlationId: string;
  agora: Date;
  /** Manual: quando o clique chegou. Execução encerrada depois disso atende o mesmo pedido. */
  pedidoEm?: Date;
  /** Área atual do agente (`""` = sem área). */
  area?: string | null;
  /** Manual: versão que a pessoa tinha na tela. Se mudou, a reserva é recusada. */
  versao?: string;
}

export type MotivoReservaRecusada =
  | "inexistente"
  | "em_execucao"
  | "ja_executada"
  | "pausada"
  | "bloqueada"
  | "desatualizada"
  /** O destino escrito na rotina não é desta Organização. */
  | "destino_invalido"
  | "ja_tratada";

export type ReservaExecucaoRotina =
  | {
      ok: true;
      execucao: ExecucaoRotinaRecord;
      /** Rotina e destino lidos na própria reserva: é com eles que o envio acontece. */
      rotina: AgendamentoOrgRecord;
      grupos: GrupoWhatsappRecord[];
    }
  | { ok: false; motivo: MotivoReservaRecusada };

export interface AuditLogRecord {
  id: string;
  organizationId: string;
  correlationId: string;
  userId: string | null;
  agentId: string | null;
  sopId: string | null;
  eventType: string;
  payload: Record<string, unknown>;
  criadoEm: string;
}

// ---------------------------------------------------------------------------
// Migrations 0003 e 0010 — Conexões de IA (cofre), Funções de IA, Carteira detalhada
// ---------------------------------------------------------------------------
export type LlmProviderId = "anthropic" | "google" | "openai" | "deepseek" | "groq" | "openai_compativel";

/** Conexão de IA da Organização (cofre). NUNCA carrega a chave em texto puro. */
export interface ProvedorLlmRecord {
  id: string;
  organizationId: string;
  provider: LlmProviderId;
  nome: string;
  /** Endpoint próprio; `null` = endpoint oficial do tipo. */
  baseUrl: string | null;
  ativo: boolean;
  hasKey: boolean;
  /** Dica mascarada (ex.: `sk-ant-…a1b2`), calculada quando a chave é gravada. */
  keyHint: string | null;
  ultimoTesteEm: string | null;
  ultimoTesteStatus: string | null;
  /** Resumo legível do último teste (ex.: "42 modelos disponíveis"). */
  ultimoTesteMensagem: string | null;
  /** Modelos listados pelo provedor no último teste (ordem alfabética). */
  modelos: string[];
  criadoEm: string;
  atualizadoEm: string;
}

export interface CreateConexaoIaInput {
  provider: LlmProviderId;
  nome: string;
  /** Texto puro — cifrado (AES-256-GCM) antes de persistir. */
  apiKey: string;
  baseUrl?: string | null;
  ativo?: boolean;
}

/** Edição de conexão: o tipo não muda. `apiKey` presente = troca a chave. */
export interface UpdateConexaoIaPatch {
  nome?: string;
  apiKey?: string;
  baseUrl?: string | null;
  ativo?: boolean;
}

export interface ResultadoTesteConexaoInput {
  status: "ok" | "falha";
  mensagem: string;
  /** Quando presente, substitui a lista de modelos guardada. */
  modelos?: string[];
  em?: Date;
}

export type IaFuncaoId = "roteador" | "executor" | "auditor" | "transcricao" | "fala";

/** Referência de modelo de uma Função de IA: conexão + modelo. */
export interface ModeloRefRecord {
  conexaoId: string;
  modelo: string;
}

export interface IaFuncaoRecord {
  organizationId: string;
  funcao: IaFuncaoId;
  principal: ModeloRefRecord | null;
  reserva: ModeloRefRecord | null;
  parametros: Record<string, unknown>;
  /** Quem salvou por último (nome do operador), quando conhecido. */
  atualizadoPor: string | null;
  atualizadoEm: string;
}

export interface UpsertIaFuncaoInput {
  principal: ModeloRefRecord | null;
  reserva: ModeloRefRecord | null;
  parametros?: Record<string, unknown>;
}

/** Quem fez a alteração (gravado na auditoria e em `atualizado_por`). */
export interface AtorAlteracao {
  nome: string;
  usuarioId?: string | null;
}

export type CarteiraDetalhadaRecord = CarteiraRecord & {
  usuarioNome: string;
  targetOrganizationNome: string;
  targetOrganizationSlug: string;
};

export interface UpdateUsuarioPatch {
  nome?: string;
  telefoneWhatsapp?: string;
  email?: string | null;
  ativo?: boolean;
  authUserId?: string | null;
}

export interface UpdateConcessaoPatch {
  nome?: string;
  tipo?: ConcessaoTipo;
  modo?: ConcessaoModo;
  agentId?: string | null;
  minNivelPermissao?: NivelPermissao;
  endpointUrl?: string | null;
  capabilities?: string[];
  config?: Record<string, unknown>;
  ativa?: boolean;
  /** Rotação de segredo (cifrado antes de persistir). */
  secret?: string;
}

export interface UpdateAgendamentoPatch {
  agentId?: string;
  sopId?: string | null;
  cronExpr?: string;
  timezone?: string;
  payload?: Record<string, unknown>;
  ativo?: boolean;
}

// ---------------------------------------------------------------------------
// Migration 0004 — CRUD completo (edição/exclusão de estrutura e canal)
// ---------------------------------------------------------------------------
/** `slug` e `tipo` são imutáveis. `parametrosMetodologia` substitui o objeto inteiro. */
export interface UpdateOrganizacaoPatch {
  nome?: string;
  ativa?: boolean;
  parametrosMetodologia?: Record<string, unknown>;
}

export interface UpdateUnidadePatch {
  nome?: string;
  tipo?: UnidadeTipo;
  ativa?: boolean;
}

/** `unidadeIds`/`centroCustoIds` substituem a lista inteira. */
export interface UpdatePapelPatch {
  nome?: string;
  nivelPermissao?: NivelPermissao;
  unidadeIds?: string[];
  centroCustoIds?: string[];
}

/**
 * `wahaGroupId` é imutável (identidade do grupo no WhatsApp). Mudar `areas`/`todasAreas`
 * (re)configura o grupo: grava `configuradoEm` e exige `configuradoPor`.
 */
export interface UpdateGrupoWhatsappPatch {
  nome?: string;
  unidadeId?: string | null;
  sessionId?: string;
  ativo?: boolean;
  areas?: string[];
  todasAreas?: boolean;
  nivelNaoCadastrado?: number;
  numeroEAdmin?: boolean;
  configuradoPor?: string | null;
  apresentacaoEnviadaEm?: string | null;
}

/** `sessionName` é imutável (chave do lookup cross-tenant do webhook). */
export interface UpdateSessaoWahaPatch {
  riskProfile?: SessionRiskProfile;
  status?: SessaoWahaStatus;
}

/** Contagem do que foi removido em cascata junto com a Organização. */
export interface DeleteOrganizacaoResult {
  organizationId: string;
  slug: string;
  removidos: {
    unidades: number;
    papeis: number;
    concessoes: number;
    provedoresLlm: number;
    agendamentos: number;
    agentesDinamicos: number;
    skillsDinamicas: number;
  };
}

// ---------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------
export interface CreateOrganizacaoInput {
  id?: string;
  slug: string;
  nome: string;
  tipo: OrganizacaoTipo;
  ativa?: boolean;
  parametrosMetodologia?: Record<string, unknown>;
}

export interface CreateUnidadeInput {
  nome: string;
  tipo: UnidadeTipo;
  ativa?: boolean;
}

export interface CreateUsuarioInput {
  nome: string;
  telefoneWhatsapp: string;
  email?: string | null;
  ativo?: boolean;
}

export interface CreatePapelInput {
  nome: string;
  nivelPermissao: NivelPermissao;
  unidadeIds?: string[];
  centroCustoIds?: string[];
}

export interface CreateCarteiraInput {
  usuarioId: string;
  targetOrganizationId: string;
  nivelPermissao: NivelPermissao;
}

export interface RegistrarSessaoWahaInput {
  sessionName: string;
  riskProfile: SessionRiskProfile;
  status?: SessaoWahaStatus;
  driver?: SessaoWahaDriver;
}

export interface RegistrarGrupoWhatsappInput {
  wahaGroupId: string;
  nome: string;
  sessionId: string;
  unidadeId?: string | null;
  ativo?: boolean;
  /**
   * Configuração do Grupo de Área. Sem `areas` nem `todasAreas`, o grupo fica registrado sem
   * configuração (o Max em silêncio). Com eles, grava `configuradoEm`.
   */
  areas?: string[];
  todasAreas?: boolean;
  nivelNaoCadastrado?: number;
  numeroEAdmin?: boolean;
  configuradoPor?: string | null;
}

export interface CreateConcessaoInput {
  agentId?: string | null;
  toolKey: string;
  nome: string;
  tipo: ConcessaoTipo;
  modo: ConcessaoModo;
  minNivelPermissao?: NivelPermissao;
  endpointUrl?: string;
  capabilities?: string[];
  config?: Record<string, unknown>;
  ativa?: boolean;
  /** Credencial em texto puro — é cifrada (AES-256-GCM) antes de persistir. */
  secret?: string;
}

export interface ListConcessoesFiltro {
  /** Retorna concessões do agente + concessões globais (agent_id null). */
  agentId?: string;
  /** Retorna apenas concessões com `minNivelPermissao <= nivelPermissao`. */
  nivelPermissao?: NivelPermissao;
  somenteAtivas?: boolean;
}

export interface CreateAgenteDinamicoInput {
  definition: AgentDefinition;
  criadoPor?: string | null;
  /** Padrão `organizacao`; `modelo_fazenda` só na Organização interna (proposta para o Modelo). */
  escopo?: EscopoRegistro;
}

export interface CreateSkillDinamicaInput {
  frontmatter: SkillPopFrontmatter;
  instructions: string;
  references?: Record<string, string>;
  /** Padrão `sandbox`. `ativo` exige `aprovador` com Nível 4 efetivo. */
  status?: StatusDinamico;
  aprovador?: AprovadorRef;
  criadoPor?: string | null;
  notaVersao?: string | null;
  /** Padrão `organizacao`; `modelo_fazenda` só na Organização interna. */
  escopo?: EscopoRegistro;
}

/** Seleciona a camada do registro: a própria Organização (padrão) ou o Modelo Fazenda. */
export interface EscopoOpcao {
  escopo?: EscopoRegistro;
}

// ---------------------------------------------------------------------------
// Agent Studio — CRUD de Agentes e POPs (migrations 0002 e 0008)
// ---------------------------------------------------------------------------
export interface UpsertAgenteInput {
  /**
   * `custom`/`architect_sandbox`: definição COMPLETA. Ajuste (`canonical_override`/`modelo_override`):
   * só os campos que diferem da camada de cima (+ `id`; `status` quando ajustado) — o servidor
   * calcula a diferença, pois o store não conhece o catálogo nem o Modelo.
   */
  definition: AgentDefinition | DefinicaoRegistro;
  /** Ajuste: só as seções ajustadas (ausente = herda tudo). Demais origens: treinamento completo. */
  trainingConfig?: Partial<AgentTrainingConfig>;
  /**
   * `canonical_override` exige id canônico; `modelo_override` exige id NÃO canônico e Organização
   * cliente; `custom`/`architect_sandbox` exigem id NÃO canônico e tier 1|2.
   */
  origin: AgentOrigin;
  /** Ajuste: nome/nível/frente/Diretor efetivos (colunas da tabela). Opcional se `definition` os trouxer. */
  identidade?: IdentidadeAgente;
  /** Padrão `organizacao`; `modelo_fazenda` só na Organização interna. */
  escopo?: EscopoRegistro;
  /** Quem está editando (audit log / `atualizado_por`). */
  atorUserId?: string | null;
  /** Obrigatório (Nível 4 efetivo na Organização) quando o status gravado é `ativo`. */
  aprovador?: AprovadorRef;
}

/** Patch parcial aplicado sobre um registro EXISTENTE (`updateAgente`). */
export interface UpdateAgentePatch {
  definition?: Partial<Omit<AgentDefinition, "id" | "tier">>;
  /** Substitui o treinamento gravado (num ajuste: o novo conjunto de seções ajustadas). */
  trainingConfig?: Partial<AgentTrainingConfig>;
  /** `null` = volta a herdar o status (só em ajustes). */
  status?: StatusDinamico | null;
  /** Camada do registro (padrão `organizacao`). */
  escopo?: EscopoRegistro;
  atorUserId?: string | null;
  aprovador?: AprovadorRef;
}

export interface CloneAgenteInput {
  sourceAgentId: string;
  novoAgentId: string;
  novoNome: string;
  parentDirectorId?: string | null;
  /**
   * Definição EFETIVA da origem (catálogo + camadas). Tem prioridade sobre o registro do store,
   * que num ajuste guarda só a diferença.
   */
  sourceDefinition?: AgentDefinition;
  sourceTrainingConfig?: AgentTrainingConfig;
  /** Padrão `sandbox`; `ativo` exige `aprovador` Nível 4. */
  status?: StatusDinamico;
  /** Camada onde o clone é criado (padrão `organizacao`). */
  escopo?: EscopoRegistro;
  atorUserId?: string | null;
  aprovador?: AprovadorRef;
}

export interface DeleteAgenteOptions {
  atorUserId?: string | null;
  /**
   * Definição herdada (template canônico ou agente do Modelo) — necessária para ocultar um agente
   * que ainda não tem registro nesta camada.
   */
  canonicalSnapshot?: AgentDefinition;
  escopo?: EscopoRegistro;
}

export interface DeleteAgenteResult {
  agentId: string;
  modo: "hard_delete" | "tombstone";
}

export interface RestaurarAgenteResult {
  agentId: string;
  /** `restaurado`: o ajuste volta a valer; `removido`: não havia ajuste, o agente volta a herdar tudo. */
  modo: "restaurado" | "removido";
}

/** Registros vigentes da camada + ids herdados ocultos por tombstone. */
export interface AgentesEfetivosStore {
  registros: AgenteDinamicoRecord[];
  ocultos: string[];
}

export interface UpdateSkillDinamicaInput {
  frontmatter?: SkillPopFrontmatter;
  instructions?: string;
  references?: Record<string, string>;
  /** Padrão: mantém o status da versão vigente. `ativo` exige `aprovador` Nível 4. */
  status?: StatusDinamico;
  aprovador?: AprovadorRef;
  criadoPor?: string | null;
  notaVersao?: string | null;
  /** Camada do POP (padrão `organizacao`). */
  escopo?: EscopoRegistro;
}

// ---------------------------------------------------------------------------
// Pedidos de Agente (migration 0008)
// ---------------------------------------------------------------------------
export interface CriarPedidoAgenteInput {
  descricao: string;
  canal: PedidoAgente["canal"];
  solicitanteUsuarioId?: string | null;
  solicitanteNome?: string | null;
  solicitanteTelefone?: string | null;
  chatId?: string | null;
  sessionId?: string | null;
  correlationId?: string | null;
}

export interface AtualizarPedidoAgentePatch {
  status?: PedidoAgenteStatus;
  /** Obrigatório para `recusado`. */
  motivo?: string | null;
  /** Agente que atendeu o pedido (no Modelo ou exclusivo da fazenda). */
  agenteId?: string | null;
  agenteEscopo?: EscopoRegistro | null;
  avisoStatus?: PedidoAvisoStatus | null;
  /** ISO-8601. */
  avisoEm?: string | null;
  atorUserId?: string | null;
}

export interface ListPedidosAgenteFiltro {
  status?: PedidoAgenteStatus;
  limit?: number;
}

export interface AbrirTelaVermelhaInput {
  workflowRunId: string;
  agentId: string;
  sopId?: string | null;
  motivo: TelaVermelhaMotivo;
  acaoIrreversivel?: AcaoIrreversivelTipo | null;
  resumo: string;
  payloadExecutor?: unknown;
  parecerAuditor?: string | null;
  requiredApprovers?: number;
  minNivelAprovador?: NivelPermissao;
  correlationId?: string;
}

/** Identidade de quem decide. O nível efetivo é SEMPRE calculado pelo store (nunca confiado ao chamador). */
export interface AprovadorRef {
  userId: string;
  organizationId: string;
}

export interface DecidirTelaVermelhaInput {
  telaId: string;
  aprovador: AprovadorRef;
  decisao: "aprovada" | "rejeitada";
  justificativa?: string;
  correlationId?: string;
}

export interface CreateAgendamentoInput {
  agentId: string;
  sopId?: string | null;
  cronExpr: string;
  timezone?: string;
  payload?: Record<string, unknown>;
  ativo?: boolean;
}

export interface AppendAuditLogInput {
  correlationId: string;
  userId?: string | null;
  agentId?: string | null;
  sopId?: string | null;
  eventType: string;
  payload?: Record<string, unknown>;
}

export interface ListAuditLogsFiltro {
  correlationId?: string;
  eventType?: string;
  limit?: number;
}

// ---------------------------------------------------------------------------
// Resolução de identidade -> RequestContextData
// ---------------------------------------------------------------------------
export type ChannelType = RequestContextData["channelType"];

export interface ResolveRequestContextInput {
  correlationId: string;
  channelType: ChannelType;
  /** Obrigatório para `whatsapp_dm` e `whatsapp_group` (aceita `5511...@c.us`). */
  senderPhone?: string;
  /** Obrigatório para `whatsapp_group` (`...@g.us`). */
  wahaGroupId?: string;
  /** Nome do perfil no WhatsApp: identifica quem fala sem cadastro num Grupo de Área. */
  senderName?: string;
  /** Obrigatório para `admin_web`, `cron` e `eval` (identidade já autenticada). */
  userRef?: AprovadorRef;
  /** Organização cliente alvo escolhida via Carteira (apenas usuários da Organização interna). */
  targetOrganizationId?: string | null;
  activeAgentId?: string;
  activeSopId?: string;
}

export type IdentityDenialCode =
  | "IDENTIFICACAO_AUSENTE"
  | "USUARIO_NAO_CADASTRADO"
  | "USUARIO_INATIVO"
  | "ORGANIZACAO_INATIVA"
  | "GRUPO_NAO_CADASTRADO"
  | "GRUPO_INATIVO"
  | "GRUPO_NAO_CONFIGURADO"
  | "CARTEIRA_NAO_AUTORIZADA";

export type ResolveRequestContextResult =
  | {
      ok: true;
      context: RequestContextData;
      /** `null` para quem fala sem cadastro num Grupo de Área (`context.naoCadastrado`). */
      usuario: UsuarioRecord | null;
      grupo: GrupoWhatsappRecord | null;
      /** Organização efetivamente operada (própria, do grupo ou alvo da Carteira). */
      operatingOrganizationId: string;
    }
  | { ok: false; code: IdentityDenialCode; mensagem: string };

// ---------------------------------------------------------------------------
// Conversas do Playground (migration 0006) — histórico por operador do Admin Web
// ---------------------------------------------------------------------------
export type PlaygroundConversaRecord = PlaygroundConversaResumo & { operadorId: string };
export type PlaygroundConversaDetalheRecord = PlaygroundConversaDetalhe & { operadorId: string };

export interface RegistrarTurnoPlaygroundInput {
  /** = `sessionThreadId` do Playground (UUID). */
  conversaId: string;
  /** authUserId do Supabase (ou `local` com a auth desabilitada). */
  operadorId: string;
  personaUserId: string | null;
  personaNome: string;
  canal: PlaygroundChannel;
  alvo: string;
  targetOrganizationId: string | null;
  /** Sessões a mesclar no mapa da conversa (`persona:canal` → sessionId). */
  sessoes?: Record<string, string>;
  texto: string;
  enviadoEm: string;
  estado: PlaygroundTurnoEstado;
  resposta: PlaygroundSimulateResponse | null;
  erro: PlaygroundTurnoSalvo["erro"];
  eventos: PlaygroundEventoGravado[];
  duracaoMs: number | null;
}

// ---------------------------------------------------------------------------
// Conversas reais de WhatsApp (migration 0009) — histórico completo + observabilidade
// ---------------------------------------------------------------------------
export type WhatsappConversaRecord = WhatsappConversaResumo;
export type WhatsappMensagemRecord = WhatsappMensagemSalva;
export type WhatsappConversaDetalheRecord = WhatsappConversaDetalhe;

export interface RegistrarMensagemWhatsappInput {
  sessionName: string;
  chatId: string;
  canal: PlaygroundChannel;
  /** Título da thread (nome do usuário/contato ou nome do grupo). */
  titulo?: string;
  contatoTelefone?: string | null;
  contatoNome?: string | null;
  usuarioId?: string | null;
  grupoId?: string | null;
  riskProfile?: SessionRiskProfile;
  direcao: WhatsappDirecaoMensagem;
  providerMessageId?: string | null;
  correlationId?: string | null;
  remetenteTelefone?: string | null;
  remetenteNome?: string | null;
  remetenteUsuarioId?: string | null;
  texto: string;
  textoTranscrito?: string | null;
  midia?: WhatsappMidiaResumo | null;
  statusExecucao?: string | null;
  statusEntrega?: WhatsappStatusEntrega | null;
  erroEntrega?: string | null;
  agenteId?: string | null;
  modeloUsado?: string | null;
  latenciaMs?: number | null;
  raioX?: PlaygroundSimulateResponse | null;
  eventos?: PlaygroundEventoGravado[];
  enviadoEm?: string;
}

export interface ListWhatsappConversasFiltro {
  q?: string;
  canal?: PlaygroundChannel;
  sessionName?: string;
  status?: string;
  agenteId?: string;
  somenteComAlerta?: boolean;
  somentePausadas?: boolean;
  limit?: number;
  offset?: number;
}

export interface ListWhatsappConversasResult {
  conversas: WhatsappConversaRecord[];
  total: number;
  metricas: WhatsappConversasMetricas;
}

export interface UpdateWhatsappConversaPatch {
  agentePausado?: boolean;
  observacoesOperador?: string | null;
}
