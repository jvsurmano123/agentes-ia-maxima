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
  AcaoIrreversivelTipo,
  AgentDefinition,
  AgentOrigin,
  AgentTrainingConfig,
  AgentFront,
  AgentTier,
  ConcessaoFerramenta,
  ConcessaoModo,
  ConcessaoTipo,
  NivelPermissao,
  OrganizacaoTipo,
  RequestContextData,
  SessionRiskProfile,
  SkillPopFrontmatter,
  TelaVermelhaStatus,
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

export interface SessaoWahaRecord {
  id: string;
  organizationId: string;
  sessionName: string;
  riskProfile: SessionRiskProfile;
  status: SessaoWahaStatus;
  ultimoEventoEm: string | null;
}

export interface GrupoWhatsappRecord {
  id: string;
  organizationId: string;
  unidadeId: string | null;
  wahaGroupId: string;
  nome: string;
  sessionId: string;
  ativo: boolean;
}

/** Concessão sem o envelope cifrado (o segredo só sai via `getConcessaoSecret`). */
export type ConcessaoFerramentaRecord = ConcessaoFerramenta & { hasSecret: boolean };

export interface AgenteDinamicoRecord {
  id: string;
  organizationId: string;
  agentId: string;
  nome: string;
  tier: AgentTier;
  front: AgentFront;
  parentDirectorId: string | null;
  definition: AgentDefinition;
  status: StatusDinamico;
  criadoPor: string | null;
  aprovadoPor: string | null;
  criadoEm: string;
  /** Treinamento (instruções, tom, anti-transbordamento, few-shot) — migration 0002. */
  trainingConfig: AgentTrainingConfig;
  /** `canonical_override` (template do Git ajustado), `custom` (Studio) ou `architect_sandbox`. */
  origin: AgentOrigin;
  /** Tombstone: template canônico oculto/apagado nesta Organização (null = vigente). */
  deletedAt: string | null;
  atualizadoEm: string;
  atualizadoPor: string | null;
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
}

export interface AprovacaoRecord {
  userId: string;
  organizationId: string;
  decisao: "aprovada" | "rejeitada";
  justificativa?: string;
  nivelPermissaoEfetivo: NivelPermissao;
  decididoEm: string;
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
}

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
// Migration 0003 — Provedores de IA, Carteira detalhada
// ---------------------------------------------------------------------------
export type LlmProviderId = "anthropic" | "google" | "openai" | "deepseek";

/** Provedor de IA da Organização (cofre). NUNCA carrega a chave em texto puro. */
export interface ProvedorLlmRecord {
  id: string;
  organizationId: string;
  provider: LlmProviderId;
  nome: string;
  baseUrl: string | null;
  ativo: boolean;
  hasKey: boolean;
  /** Dica mascarada (ex.: `sk-ant-…a1b2`), calculada no momento do upsert. */
  keyHint: string | null;
  ultimoTesteEm: string | null;
  ultimoTesteStatus: string | null;
  criadoEm: string;
  atualizadoEm: string;
}

export interface UpsertProvedorLlmInput {
  provider: LlmProviderId;
  nome?: string;
  /** Texto puro — cifrado (AES-256-GCM) antes de persistir. Obrigatório na criação. */
  apiKey?: string;
  baseUrl?: string | null;
  ativo?: boolean;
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

/** `wahaGroupId` é imutável (identidade do grupo no WhatsApp). */
export interface UpdateGrupoWhatsappPatch {
  nome?: string;
  unidadeId?: string | null;
  sessionId?: string;
  ativo?: boolean;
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
}

export interface RegistrarGrupoWhatsappInput {
  wahaGroupId: string;
  nome: string;
  sessionId: string;
  unidadeId?: string | null;
  ativo?: boolean;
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
}

// ---------------------------------------------------------------------------
// Agent Studio — CRUD de Agentes e POPs (migration 0002)
// ---------------------------------------------------------------------------
export interface UpsertAgenteInput {
  /** Definição COMPLETA (o store não conhece o catálogo canônico; o servidor mescla antes). */
  definition: AgentDefinition;
  trainingConfig?: AgentTrainingConfig;
  /** `canonical_override` exige id canônico; `custom`/`architect_sandbox` exigem id NÃO canônico e tier 1|2. */
  origin: AgentOrigin;
  /** Quem está editando (audit log / `atualizado_por`). */
  atorUserId?: string | null;
  /** Obrigatório (Nível 4 efetivo na Organização) quando o status resultante é `ativo`. */
  aprovador?: AprovadorRef;
}

/** Patch parcial aplicado sobre um registro EXISTENTE (`updateAgente`). */
export interface UpdateAgentePatch {
  definition?: Partial<Omit<AgentDefinition, "id" | "tier">>;
  trainingConfig?: AgentTrainingConfig;
  status?: StatusDinamico;
  atorUserId?: string | null;
  aprovador?: AprovadorRef;
}

export interface CloneAgenteInput {
  sourceAgentId: string;
  novoAgentId: string;
  novoNome: string;
  parentDirectorId?: string | null;
  /** Usado quando a origem não tem registro no store (ex.: template canônico do Git). */
  sourceDefinition?: AgentDefinition;
  sourceTrainingConfig?: AgentTrainingConfig;
  /** Padrão `sandbox`; `ativo` exige `aprovador` Nível 4. */
  status?: StatusDinamico;
  atorUserId?: string | null;
  aprovador?: AprovadorRef;
}

export interface DeleteAgenteOptions {
  atorUserId?: string | null;
  /** Definição do template canônico — necessária para gravar o tombstone quando ainda não há override. */
  canonicalSnapshot?: AgentDefinition;
}

export interface DeleteAgenteResult {
  agentId: string;
  modo: "hard_delete" | "tombstone";
}

/** Registros vigentes da Organização + ids canônicos ocultos por tombstone. */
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
  | "USUARIO_SEM_ACESSO_AO_GRUPO"
  | "CARTEIRA_NAO_AUTORIZADA";

export type ResolveRequestContextResult =
  | {
      ok: true;
      context: RequestContextData;
      usuario: UsuarioRecord;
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
  erro: { code: string; message: string } | null;
  eventos: PlaygroundEventoGravado[];
  duracaoMs: number | null;
}
