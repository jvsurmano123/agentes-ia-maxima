import type {
  AgentFront,
  CarteiraEntry,
  ConcessaoFerramenta,
  ConcessaoModo,
  ConcessaoTipo,
  NivelPermissao,
  Organizacao,
  PapelAtribuicao,
  SessionRiskProfile,
  SkillPopDocument,
  TelaVermelha,
  TelaVermelhaStatus,
  Unidade,
} from "@maxima/shared-types";

export type ApiSource = "live" | "preview";

export interface ApiResult<T> {
  data: T;
  source: ApiSource;
  fallbackReason?: string;
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface ApiClientOptions {
  /** Base explícita (testes). Sem override: `/api/studio` no navegador. */
  baseUrl?: string;
  /** Bearer explícito para chamadas diretas fora do navegador (nunca usado via proxy). */
  adminToken?: string;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
  now?: () => Date;
}

export interface HealthBlock {
  id: "whatsapp" | "mastra" | "supabase";
  bloco: string;
  nome: string;
  status: "ok" | "degraded" | "offline";
  detalhe: string;
}

export interface HealthStatus {
  status: "ok" | "degraded" | "offline";
  blocks: HealthBlock[];
  consultadoEm: string;
  /** Contadores reportados por `GET /health` do mastra-server (quando disponíveis). */
  agentes?: number;
  skills?: number;
  governanceStore?: string;
  memoria?: string;
  sessoesWhatsapp?: string[];
}

/** Papel de governança exibido no console, preservando o contrato de PapelAtribuicao. */
export interface PapelGovernanca extends PapelAtribuicao {
  organizationId: string;
  responsavel: string;
  escopo: string;
}

/** Concessão retornada pela API nunca contém segredo em texto puro. */
export interface ConcessaoFerramentaView extends ConcessaoFerramenta {
  hasSecret?: boolean;
}

export type WahaSessionStatus = "STOPPED" | "STARTING" | "SCAN_QR_CODE" | "WORKING" | "FAILED";

export interface WahaSession {
  id: string;
  organizationId: string;
  sessionName: string;
  riskProfile: SessionRiskProfile;
  status: WahaSessionStatus;
  engine: "GOWS" | "EVOLUTION";
  driver?: "evolution" | "waha";
  phoneNumber: string | null;
  pushName?: string | null;
  lastError?: string | null;
  queueDepth: number;
  pacingMs: number;
  sentLastHour: number;
  hourlyLimit: number;
  ultimoPing: string | null;
  qrPayload?: string;
}

export interface WahaQrResponse {
  sessionName: string;
  qrCode: string | null;
  expiresAt: string;
  alreadyConnected?: boolean;
  phoneNumber?: string | null;
  pushName?: string | null;
}

export interface WahaPairingCodeResponse {
  sessionName: string;
  pairingCode: string;
  phoneNumber: string;
  expiresAt: string;
}

export interface GrupoDisponivelWhatsappView {
  wahaGroupId: string;
  nome: string;
  participantes: number;
  jaVinculado: boolean;
}

export interface TestarEnvioWhatsappResponse {
  ok: boolean;
  sessionName: string;
  chatId: string;
  providerMessageId: string;
  enviadoEm: string;
}

export interface AgenteDinamicoRascunho {
  id: string;
  organizationId: string;
  nome: string;
  descricao: string;
  front: AgentFront;
  parentDirectorId: string | null;
  status: "sandbox" | "ativo" | "inativo";
  demandaOriginal?: string;
  skillPop?: SkillPopDocument;
  caminhoSkill?: string;
  capacidadesExternas: string[];
  ferramentasDeterministicasFaltantes: string[];
  requerAprovacaoNivel: 4;
  criadoEm: string;
  solicitante: string;
}

export interface NovaOrganizacaoInput {
  nome: string;
  slug: string;
  tipo: Organizacao["tipo"];
}

export interface NovaConcessaoInput {
  nome: string;
  toolKey: string;
  tipo: ConcessaoTipo;
  modo: ConcessaoModo;
  minNivelPermissao: NivelPermissao;
  agentId: string | null;
  endpointUrl?: string;
  capabilities: string[];
  config?: Record<string, unknown>;
  /** Credencial em texto puro enviada apenas na criação; nunca é exibida de volta. */
  secret?: string;
}

export interface DecidirTelaInput {
  decisao: "aprovada" | "rejeitada";
  justificativa: string;
  aprovadorId?: string;
  aprovadorNome?: string;
}

export interface DecisaoTelaResponse {
  telaId: string;
  decisao: "aprovada" | "rejeitada";
  justificativa: string;
  registradaEm: string;
  status?: TelaVermelhaStatus;
  aprovacoes?: TelaVermelha["aprovacoes"];
}

export interface ProporArquitetoInput {
  demanda: string;
  solicitante?: string;
}

/** Corpo simplificado de `POST /telas-vermelhas/:id/decidir` (servidor resolve o Nível 4). */
export interface DecidirTelaSimplificadaInput {
  decisao: "aprovada" | "rejeitada";
  justificativa?: string;
  aprovadorUserId?: string;
}

/** Erro de escrita do Studio, com a `mensagem` do envelope `{ error, mensagem }` do servidor. */
export interface ApiErrorInfo {
  /** HTTP status (null quando o mastra-server está inacessível). */
  status: number | null;
  /** `GovernanceErrorCode` (ex.: AGENTE_ESTRUTURAL_PROTEGIDO) ou OFFLINE / HTTP_<status>. */
  code: string;
  mensagem: string;
  offline: boolean;
  issues?: Array<{ path: string; message: string }>;
}

/** Resultado de escrita do Studio: sucesso (live ou preview simulado) ou erro exibível. */
export type StudioResult<T> =
  | { ok: true; data: T; source: ApiSource; fallbackReason?: string }
  | { ok: false; error: ApiErrorInfo };

export interface ListaAgentesEfetivos {
  agentes: import("@maxima/shared-types").EffectiveAgent[];
  ocultos: string[];
  /** Ocultos com nome e se esta camada pode restaurar (ADR-0012). */
  ocultosDetalhe?: import("@maxima/shared-types").AgenteOculto[];
  /** Equipe exibida: `maxima`, `modelo_fazenda` ou `fazenda`. */
  equipe?: import("@maxima/shared-types").Equipe;
}

/** Resultado de "Promover para o Modelo": agentes e POPs que passaram para o Modelo Fazenda. */
export interface ResultadoPromocao {
  agentes: string[];
  pops: string[];
  agente: import("@maxima/shared-types").EffectiveAgent;
}

export interface ResultadoApagarSkill {
  skillName: string;
  versoesAfetadas: number;
}

// Reexports convenientes para as telas do console.
export type {
  AgentFront,
  CarteiraEntry,
  ConcessaoFerramenta,
  ConcessaoModo,
  ConcessaoTipo,
  NivelPermissao,
  Organizacao,
  PapelAtribuicao,
  SessionRiskProfile,
  SkillPopDocument,
  TelaVermelha,
  TelaVermelhaStatus,
  Unidade,
};

// ---------------------------------------------------------------------------
// API de Administração completa (migration 0003)
// ---------------------------------------------------------------------------

/** Grupo de WhatsApp vinculado a uma Sessão WAHA (e opcionalmente a uma Unidade). */
export interface GrupoWhatsappView {
  id: string;
  organizationId: string;
  unidadeId: string | null;
  wahaGroupId: string;
  nome: string;
  sessionId: string;
  ativo: boolean;
}

export interface NovoGrupoWhatsappInput {
  wahaGroupId: string;
  nome: string;
  sessionId: string;
  unidadeId?: string | null;
}

// ---------------------------------------------------------------------------
// CRUD completo (migration 0004)
// ---------------------------------------------------------------------------

/** Contagens do que saiu em cascata junto com a Organização apagada. */
export interface ContagemRemocaoOrganizacao {
  unidades: number;
  papeis: number;
  concessoes: number;
  provedoresLlm: number;
  agendamentos: number;
  agentesDinamicos: number;
  skillsDinamicas: number;
}

/** Resposta de `DELETE /organizacoes/:orgId`. */
export interface ResultadoExcluirOrganizacao {
  organizationId: string;
  slug: string;
  removidos: ContagemRemocaoOrganizacao;
}

/** Resposta de `PUT /sessoes-waha/:sessionName` (sessão + registro no canal em memória). */
export type SessaoWahaAtualizada = WahaSession & {
  /** `true` quando o canal WAHA do mastra-server já usa o novo perfil de risco. */
  registradoNoCanal: boolean | null;
};

/** Evento de `audit_logs` (payload JSON livre, já sem segredos). */
export interface AuditLogView {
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

export interface AuditLogFiltro {
  limit?: number;
  eventType?: string;
  agentId?: string;
  q?: string;
}

/** Perfil do operador logado devolvido por `GET /api/auth/me` (Route Handler do Admin Web). */
export interface OperadorSessao {
  /** `true` quando `ADMIN_WEB_AUTH_DISABLED=true` ou o Supabase não está configurado. */
  authDesabilitada: boolean;
  authUserId: string | null;
  email: string | null;
  emailConfirmado: boolean;
  /** Nome do `usuarios` vinculado (nunca de `user_metadata`). */
  nome: string | null;
  perfil: import("@maxima/shared-types").AuthMeResponse | null;
  perfilErro: { code: string; mensagem: string; status: number | null } | null;
}
