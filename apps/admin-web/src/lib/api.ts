import { z } from "zod";
import {
  ConfiguracaoEnvioRespostaSchema,
  ConfiguracaoLiberacaoRespostaSchema,
  ConfirmacaoMudancaRespostaSchema,
  DestinatariosRespostaSchema,
  EnviosRespostaSchema,
  ExcecoesRespostaSchema,
  LiberacaoDetalheSchema,
  LiberacoesRespostaSchema,
  MudancaResumoSchema,
  VolumeRespostaSchema,
  type ConfiguracaoEnvioEntradaSchema,
  type ConfiguracaoEnvioResposta,
  type ConfiguracaoLiberacaoResposta,
  type ConfirmacaoMudancaResposta,
  type DecidirLiberacaoSchema,
  type DestinatariosResposta,
  type EnvioResumo,
  type ExcecaoCobranca,
  type LiberacaoDetalhe,
  type LiberacoesResposta,
  type MudancaResumo,
  type NovaMudancaEntrada,
  type VolumeResposta,
} from "@maxima/shared-types";
import {
  AgentSourceSchema,
  AgentTrainingConfigSchema,
  EffectiveAgentSchema,
  PLAYGROUND_STREAM_CONTENT_TYPE,
  PlaygroundPersonaSchema,
  PlaygroundSimulateResponseSchema,
  PlaygroundStreamEventSchema,
  SkillCatalogEntrySchema,
  SkillVersionRecordSchema,
  WhatsappConversaDetalheSchema,
  WhatsappConversaResumoSchema,
  WhatsappConversasListResponseSchema,
  WhatsappMensagemSalvaSchema,
  emptyTrainingConfig,
  isStructuralAgentId,
} from "@maxima/shared-types";
import type {
  AgentDefinition,
  AgentFront,
  AgentTrainingConfig,
  AtualizarWhatsappConversaRequest,
  CloneAgentRequest,
  CreateAgentRequest,
  DeleteAgentResult,
  EffectiveAgent,
  EscritorioResponse,
  PlaygroundChannel,
  PlaygroundConversaDetalhe,
  PlaygroundConversaResumo,
  PlaygroundPersona,
  PlaygroundSimulateRequest,
  PlaygroundSimulateResponse,
  PlaygroundStreamEvent,
  ResponderWhatsappConversaRequest,
  SkillCatalogEntry,
  SkillVersionRecord,
  UpdateAgentRequest,
  UpsertSkillRequest,
  CarteiraEntry,
  NivelPermissao,
  Organizacao,
  SessionRiskProfile,
  SkillPopDocument,
  TelaVermelha,
  TelaVermelhaStatus,
  Unidade,
  WhatsappConversaDetalhe,
  WhatsappConversaResumo,
  WhatsappConversasListResponse,
  WhatsappMensagemSalva,
} from "@maxima/shared-types";
import {
  PREVIEW_AGENTS,
  PREVIEW_AVISO,
  PREVIEW_ORGANIZACOES,
  gerarIdPreview,
  gerarQrPayloadPreview,
  getPreviewAgentesDinamicos,
  getPreviewCarteiras,
  getPreviewConcessoes,
  getPreviewAgentesEfetivos,
  getPreviewHealth,
  getPreviewPersonas,
  getPreviewSessoesWaha,
  getPreviewSkillVersoes,
  getPreviewSkills,
  getPreviewTelasVermelhas,
  getPreviewUnidades,
} from "./preview-data";
import { CODIGO_SESSAO_EXPIRADA } from "./auth/config";
import { normalizarAvisoDeConcessao, type AvisoDeConcessao } from "./avisos-concessao";
import { urlLogin } from "./auth/redirect";
import {
  normalizarAreaGrupo,
  normalizarDetalheGrupo,
  normalizarGrupoArea,
  normalizarGrupoDaPessoa,
  normalizarKit,
  normalizarNumeroMaxima,
  normalizarResultadoMembros,
  normalizarResultadoRemocao,
  normalizarSugestaoKit,
  normalizarVisaoGeral,
} from "./whatsapp-grupos";
import type {
  AreaGrupo,
  AtualizarGrupoAreaRequest,
  AtualizarMembrosResultado,
  CriarKitRequest,
  GrupoAreaConfigRequest,
  GrupoAreaDetalhe,
  GrupoAreaResumo,
  GrupoDaPessoa,
  GruposWhatsappVisaoGeral,
  KitWhatsapp,
  NumeroMaxima,
  PerfilNumeroRequest,
  RemoverDosGruposRequest,
  RemoverDosGruposResultado,
  SugestaoKit,
} from "@maxima/shared-types";
import {
  listaDe,
  mapearLista,
  normalizarAgendamento,
  normalizarAuditLog,
  normalizarCarteiraDetalhada,
  normalizarExecucao,
  normalizarGrupoWhatsapp,
  normalizarMetricasAuditoria,
  normalizarPapel,
  normalizarPrevia,
  normalizarSimulacaoRotina,
  normalizarTesteConexao,
  normalizarUsuario,
  normalizarUsuarioComPapeis,
  registroDe,
} from "./normalizadores-admin";
import type { PedidoModoEnvio } from "./rotinas-envio";
import type {
  AgendamentoResponse,
  AtribuirPapelRequest,
  CarteiraDetalhada,
  CreateAgendamentoRequest,
  CreateCarteiraRequest,
  CreatePapelRequest,
  CreateSessaoWahaRequest,
  CreateUsuarioRequest,
  ExecutarAgendamentoRequest,
  ExecutarAgendamentoResponse,
  McpOAuthStartRequest,
  McpOAuthStartResponse,
  MetricasAuditoriaResponse,
  PapelResponse,
  PreviaAgendamentoResponse,
  SimularAgendamentoResponse,
  TestarConexaoResponse,
  UpdateAgendamentoRequest,
  UpdateCarteiraRequest,
  UpdateConcessaoRequest,
  UpdateGrupoWhatsappRequest,
  UpdateOrganizacaoRequest,
  UpdatePapelRequest,
  UpdateSessaoWahaRequest,
  UpdateUnidadeRequest,
  UpdateUsuarioRequest,
  UsuarioComPapeis,
  UsuarioResponse,
} from "@maxima/shared-types";
import {
  AgenteOcultoSchema,
  AtualizarPedidoAgenteResponseSchema,
  CentralIaResponseSchema,
  EquipeSchema,
  EscritorioResponseSchema,
  IaFuncaoEstadoSchema,
  ImpactoModeloSchema,
  PedidoAgenteSchema,
  SalvarConexaoIaResponseSchema,
  StudioModelosResponseSchema,
  TestarConexaoIaResponseSchema,
  TestarIaFuncaoResponseSchema,
  type CentralIaResponse,
  type CreateConexaoIaRequest,
  type IaFuncao,
  type IaFuncaoEstado,
  type SalvarConexaoIaResponse,
  type StudioModelosResponse,
  type TestarConexaoIaResponse,
  type TestarIaFuncaoResponse,
  type UpdateConexaoIaRequest,
  type UpdateIaFuncaoRequest,
  type AgenteOculto,
  type AtualizarPedidoAgenteRequest,
  type AtualizarPedidoAgenteResponse,
  type EscopoRegistro,
  type ImpactoModelo,
  type PedidoAgente,
  type PedidoAgenteStatus,
  type VoltarAoPadraoRequest,
} from "@maxima/shared-types";
import type {
  AgenteDinamicoRascunho,
  ApiClientOptions,
  AuditLogFiltro,
  AuditLogView,
  GrupoWhatsappView,
  NovoGrupoWhatsappInput,
  ApiErrorInfo,
  ApiResult,
  ConcessaoFerramentaView,
  ContagemRemocaoOrganizacao,
  DecidirTelaInput,
  DecidirTelaSimplificadaInput,
  ListaAgentesEfetivos,
  ResultadoApagarSkill,
  ResultadoPromocao,
  StudioResult,
  DecisaoTelaResponse,
  HealthBlock,
  HealthStatus,
  NovaConcessaoInput,
  NovaOrganizacaoInput,
  ProporArquitetoInput,
  ResultadoExcluirOrganizacao,
  SessaoWahaAtualizada,
  GrupoDisponivelWhatsappView,
  TestarEnvioWhatsappResponse,
  WahaPairingCodeResponse,
  WahaQrResponse,
  WahaSession,
  WahaSessionStatus,
} from "./types";

export const DEFAULT_MASTRA_SERVER_URL = "http://localhost:4111";

/**
 * Proxy same-origin (Route Handler `app/api/studio/[...path]/route.ts`). No navegador
 * TODAS as chamadas passam por aqui: o Bearer é anexado server-side e o `:4111` nunca
 * precisa ser alcançável pelo navegador.
 */
export const STUDIO_PROXY_BASE = "/api/studio";

function noNavegador(): boolean {
  return typeof window !== "undefined";
}

/**
 * Resolve a base do mastra-server:
 * - `override` explícito (ex.: Vitest) sempre vence;
 * - no navegador → `/api/studio` (same-origin);
 * - fora do navegador → `MASTRA_SERVER_INTERNAL_URL` ou `http://localhost:4111`.
 */
export function resolveMastraServerUrl(override?: string): string {
  const limpoOverride = typeof override === "string" ? override.trim() : "";
  if (limpoOverride.length > 0) return limpoOverride.replace(/\/+$/, "");
  if (override === undefined && noNavegador()) return STUDIO_PROXY_BASE;
  const env = override === undefined ? process.env.MASTRA_SERVER_INTERNAL_URL?.trim() : "";
  return (env && env.length > 0 ? env : DEFAULT_MASTRA_SERVER_URL).replace(/\/+$/, "");
}

/** `true` quando o cliente usa o proxy same-origin (o token fica só no servidor). */
export function usaProxyStudio(baseUrl: string): boolean {
  return baseUrl === STUDIO_PROXY_BASE || baseUrl.endsWith(STUDIO_PROXY_BASE);
}

/** Códigos que o proxy devolve quando o mastra-server não responde (equivalem a "offline"). */
const CODIGOS_PROXY_OFFLINE = new Set(["MASTRA_INACESSIVEL", "MASTRA_TIMEOUT"]);

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

type RawResult =
  | { ok: true; data: unknown; status: number }
  | { ok: false; reason: string; status: number | null; body: unknown };

function formatarErro(erro: unknown): string {
  if (erro instanceof Error) {
    if (erro.name === "AbortError") return "Tempo esgotado ao conectar ao mastra-server";
    return erro.message || erro.name;
  }
  return "Falha de rede ao conectar ao mastra-server";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function asBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

function asStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.filter((item): item is string => typeof item === "string");
}

function extrairArray<T>(payload: unknown, chaves: string[]): T[] | null {
  if (Array.isArray(payload)) return payload as T[];
  if (!isRecord(payload)) return null;
  for (const chave of chaves) {
    const valor = payload[chave];
    if (Array.isArray(valor)) return valor as T[];
  }
  if (isRecord(payload.data)) {
    for (const chave of chaves) {
      const valor = payload.data[chave];
      if (Array.isArray(valor)) return valor as T[];
    }
  }
  if (Array.isArray(payload.data)) return payload.data as T[];
  return null;
}

function extrairRegistro(payload: unknown, chaves: string[]): Record<string, unknown> | null {
  if (!isRecord(payload)) return null;
  for (const chave of chaves) {
    const valor = payload[chave];
    if (isRecord(valor)) return valor;
  }
  if (isRecord(payload.data)) {
    for (const chave of chaves) {
      const valor = payload.data[chave];
      if (isRecord(valor)) return valor;
    }
    return payload.data;
  }
  return payload;
}

function previewResult<T>(data: T, fallbackReason?: string): ApiResult<T> {
  return fallbackReason
    ? { data, source: "preview", fallbackReason }
    : { data, source: "preview" };
}

function liveResult<T>(data: T): ApiResult<T> {
  return { data, source: "live" };
}

/** 403: o servidor respondeu que o operador não pode ler. Lista vazia com o motivo, nunca demonstração. */
function semAcessoResult<T>(res: Extract<RawResult, { ok: false }>): ApiResult<T[]> | null {
  if (res.status !== 403) return null;
  const mensagem = isRecord(res.body) && typeof res.body.mensagem === "string" ? res.body.mensagem : "Seu Nível de Permissão não alcança esta Organização.";
  return { data: [], source: "live", fallbackReason: mensagem };
}

/** Motivo do 403 de uma leitura (`null` quando o operador pode ler): sem acesso não é o mesmo que lista vazia. */
export function motivoSemAcesso(res: ApiResult<unknown>): string | null {
  return res.source === "live" ? (res.fallbackReason ?? null) : null;
}

/** Quantas Telas Vermelhas estão abertas; `null` quando o operador não pode lê-las. */
export function contarTelasAbertas(res: ApiResult<TelaVermelha[]>): number | null {
  return motivoSemAcesso(res) ? null : res.data.filter((tela) => tela.status === "aberta").length;
}

/** Camada do Studio na query (`?escopo=modelo_fazenda`); a própria Organização é o padrão (ADR-0012). */
export function comEscopo(path: string, escopo?: EscopoRegistro): string {
  if (!escopo || escopo === "organizacao") return path;
  return `${path}${path.includes("?") ? "&" : "?"}escopo=${escopo}`;
}

function normalizarOcultos(raw: unknown): AgenteOculto[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  return raw.flatMap((item) => {
    const parsed = AgenteOcultoSchema.safeParse(item);
    return parsed.success ? [parsed.data] : [];
  });
}

function normalizarPedido(raw: unknown): PedidoAgente | null {
  const parsed = PedidoAgenteSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

// ---------------------------------------------------------------------------
// Normalizadores tolerantes de resposta do mastra-server
// ---------------------------------------------------------------------------

function normalizarOrganizacao(raw: unknown, indice: number): Organizacao | null {
  if (!isRecord(raw)) return null;
  const id = asString(raw.id) ?? asString(raw.organizationId);
  const nome = asString(raw.nome) ?? asString(raw.name);
  const slug = asString(raw.slug);
  const tipoRaw = raw.tipo;
  const tipo = tipoRaw === "interna" || tipoRaw === "cliente" ? tipoRaw : null;
  if (!id || !nome || !slug || !tipo) return null;
  void indice;
  return {
    id,
    slug,
    nome,
    tipo,
    ativa: asBoolean(raw.ativa) ?? true,
    parametrosMetodologia: isRecord(raw.parametrosMetodologia)
      ? raw.parametrosMetodologia
      : {},
    criadoEm: asString(raw.criadoEm) ?? new Date(0).toISOString(),
  };
}

function normalizarUnidade(raw: unknown): Unidade | null {
  if (!isRecord(raw)) return null;
  const id = asString(raw.id);
  const organizationId = asString(raw.organizationId);
  const nome = asString(raw.nome);
  const tipo = raw.tipo;
  const tipoValido =
    tipo === "fazenda" || tipo === "fabrica" || tipo === "filial" || tipo === "holding"
      ? tipo
      : null;
  if (!id || !organizationId || !nome || !tipoValido) return null;
  return {
    id,
    organizationId,
    nome,
    tipo: tipoValido,
    ativa: asBoolean(raw.ativa) ?? true,
  };
}

function normalizarCarteira(raw: unknown): CarteiraEntry | null {
  if (!isRecord(raw)) return null;
  const targetOrganizationId = asString(raw.targetOrganizationId);
  const targetOrganizationSlug = asString(raw.targetOrganizationSlug);
  const targetOrganizationNome = asString(raw.targetOrganizationNome);
  const nivel = raw.nivelPermissao;
  if (
    !targetOrganizationId ||
    !targetOrganizationSlug ||
    !targetOrganizationNome ||
    (nivel !== 0 && nivel !== 1 && nivel !== 2 && nivel !== 3 && nivel !== 4)
  ) {
    return null;
  }
  return {
    targetOrganizationId,
    targetOrganizationSlug,
    targetOrganizationNome,
    nivelPermissao: nivel as NivelPermissao,
  };
}

function normalizarAgente(raw: unknown): AgentDefinition | null {
  if (!isRecord(raw)) return null;
  const id = asString(raw.id);
  const nome = asString(raw.nome) ?? asString(raw.name);
  const tier = raw.tier;
  const frontRaw = raw.front;
  const front: AgentFront | null =
    frontRaw === "estrutural" ||
    frontRaw === "interna" ||
    frontRaw === "cliente" ||
    frontRaw === "ponte_b2b"
      ? frontRaw
      : null;
  if (!id || !nome || (tier !== 0 && tier !== 1 && tier !== 2) || !front) return null;
  const minNivelRaw = raw.minNivelPermissao;
  const minNivelPermissao: NivelPermissao =
    minNivelRaw === 0 ||
    minNivelRaw === 1 ||
    minNivelRaw === 2 ||
    minNivelRaw === 3 ||
    minNivelRaw === 4
      ? minNivelRaw
      : 0;
  const statusRaw = raw.status;
  const status =
    statusRaw === "sandbox" || statusRaw === "inativo" ? statusRaw : "ativo";
  return {
    id,
    nome,
    tier,
    front,
    parentDirectorId: asString(raw.parentDirectorId) ?? null,
    subordinateIds: asStringArray(raw.subordinateIds) ?? [],
    descricao: asString(raw.descricao) ?? "Agente da hierarquia canônica.",
    minNivelPermissao,
    defaultModel: asString(raw.defaultModel) ?? "anthropic/claude-sonnet-4-6",
    ...(asString(raw.auditorModel) ? { auditorModel: asString(raw.auditorModel) } : {}),
    deterministicToolIds: asStringArray(raw.deterministicToolIds) ?? [],
    requiredExternalCapabilities: asStringArray(raw.requiredExternalCapabilities) ?? [],
    skillIds: asStringArray(raw.skillIds) ?? [],
    requiresCrossModelAudit: asBoolean(raw.requiresCrossModelAudit) ?? false,
    hasIrreversibleActions: asBoolean(raw.hasIrreversibleActions) ?? false,
    status,
  };
}

const CHAVES_SENSIVEIS_CONFIG = new Set([
  "secret",
  "secrets",
  "credencialSecreta",
  "credencial",
  "password",
  "senha",
  "token",
  "apiKey",
  "clientSecret",
  "authorization",
]);

/** Remove qualquer campo sensível antes de entregar a concessão à UI. */
function normalizarConcessao(raw: unknown): ConcessaoFerramentaView | null {
  if (!isRecord(raw)) return null;
  const id = asString(raw.id);
  const organizationId = asString(raw.organizationId);
  const toolKey = asString(raw.toolKey);
  const nome = asString(raw.nome);
  const tipo = raw.tipo;
  const modo = raw.modo;
  const tiposValidos = [
    "mcp_http",
    "mcp_stdio",
    "open_finance_pluggy",
    "rest_api",
    "ingestion_pipeline",
    "deterministic",
  ];
  if (
    !id ||
    !organizationId ||
    !toolKey ||
    !nome ||
    typeof tipo !== "string" ||
    !tiposValidos.includes(tipo) ||
    (modo !== "leitura" && modo !== "escrita_hitl")
  ) {
    return null;
  }
  const minNivelRaw = raw.minNivelPermissao;
  const minNivelPermissao: NivelPermissao =
    minNivelRaw === 0 ||
    minNivelRaw === 1 ||
    minNivelRaw === 2 ||
    minNivelRaw === 3 ||
    minNivelRaw === 4
      ? minNivelRaw
      : 0;
  const configOrigem = isRecord(raw.config) ? raw.config : {};
  const config: Record<string, unknown> = {};
  for (const [chave, valor] of Object.entries(configOrigem)) {
    if (CHAVES_SENSIVEIS_CONFIG.has(chave)) continue;
    config[chave] = valor;
  }
  const endpointUrl = asString(raw.endpointUrl);
  return {
    id,
    organizationId,
    agentId: asString(raw.agentId) ?? null,
    toolKey,
    nome,
    tipo: tipo as ConcessaoFerramentaView["tipo"],
    modo,
    minNivelPermissao,
    ...(endpointUrl ? { endpointUrl } : {}),
    capabilities: asStringArray(raw.capabilities) ?? [],
    config,
    ativa: asBoolean(raw.ativa) ?? true,
    ...(asBoolean(raw.hasSecret) !== undefined ? { hasSecret: asBoolean(raw.hasSecret) } : {}),
  };
}

function normalizarStatusWaha(rawStatus: unknown): WahaSessionStatus {
  const valor = typeof rawStatus === "string" ? rawStatus.toUpperCase() : "";
  switch (valor) {
    case "WORKING":
    case "CONNECTED":
    case "ONLINE":
      return "WORKING";
    case "SCAN_QR_CODE":
    case "SCAN_QR":
    case "QR":
      return "SCAN_QR_CODE";
    case "STARTING":
    case "INITIALIZING":
      return "STARTING";
    case "FAILED":
    case "ERROR":
      return "FAILED";
    default:
      return valor === "STOPPED" || valor === "DISCONNECTED" ? "STOPPED" : "STOPPED";
  }
}

const PACING_FALLBACK: Record<SessionRiskProfile, { pacingMs: number; hourlyLimit: number }> = {
  internal: { pacingMs: 1800, hourlyLimit: 120 },
  farm: { pacingMs: 2600, hourlyLimit: 90 },
  commercial: { pacingMs: 3200, hourlyLimit: 60 },
};

function normalizarSessaoWaha(
  raw: unknown,
  organizationId: string,
  indice: number,
): WahaSession | null {
  if (!isRecord(raw)) return null;
  const sessionName =
    asString(raw.sessionName) ?? asString(raw.sessionId) ?? asString(raw.name);
  if (!sessionName) return null;
  const riskRaw = raw.riskProfile;
  const riskProfile: SessionRiskProfile =
    riskRaw === "internal" || riskRaw === "farm" || riskRaw === "commercial"
      ? riskRaw
      : "internal";
  const pacing = PACING_FALLBACK[riskProfile];
  const pacingObj = isRecord(raw.pacing) ? raw.pacing : {};
  const filaObj = isRecord(raw.filaPacing) ? raw.filaPacing : {};
  const id = asString(raw.id) ?? gerarIdPreview(`${organizationId}:${sessionName}:${indice}`);
  const status = normalizarStatusWaha(raw.status);
  const qrPayload =
    asString(raw.qrPayload) ?? asString(raw.qrCode) ?? (status === "SCAN_QR_CODE" ? gerarQrPayloadPreview(sessionName) : undefined);
  const driverRaw = asString(raw.driver);
  const driver: "evolution" | "waha" = driverRaw === "evolution" ? "evolution" : "waha";
  return {
    id,
    organizationId: asString(raw.organizationId) ?? organizationId,
    sessionName,
    riskProfile,
    status,
    engine: driverRaw === "evolution" ? "EVOLUTION" : "GOWS",
    driver,
    phoneNumber: asString(raw.phoneNumber) ?? asString(raw.phone) ?? null,
    pushName: asString(raw.pushName) ?? null,
    lastError: asString(raw.lastError) ?? null,
    queueDepth:
      asNumber(raw.queueDepth) ??
      asNumber(raw.filaPendente) ??
      asNumber(pacingObj.queueDepth) ??
      asNumber(filaObj.queueDepth) ??
      0,
    pacingMs:
      asNumber(raw.pacingMs) ??
      asNumber(raw.pacingIntervalMs) ??
      asNumber(pacingObj.pacingMs) ??
      asNumber(filaObj.pacingMs) ??
      pacing.pacingMs,
    sentLastHour:
      asNumber(raw.sentLastHour) ??
      asNumber(raw.enviadasUltimaHora) ??
      asNumber(pacingObj.sentLastHour) ??
      0,
    hourlyLimit:
      asNumber(raw.hourlyLimit) ??
      asNumber(pacingObj.hourlyLimit) ??
      asNumber(filaObj.hourlyLimit) ??
      pacing.hourlyLimit,
    ultimoPing:
      asString(raw.ultimoPing) ?? asString(raw.ultimoEventoEm) ?? asString(raw.updatedAt) ?? null,
    ...(qrPayload ? { qrPayload } : {}),
  };
}

function normalizarTelaVermelha(raw: unknown): TelaVermelha | null {
  if (!isRecord(raw)) return null;
  const id = asString(raw.id);
  const organizationId = asString(raw.organizationId);
  const workflowRunId = asString(raw.workflowRunId);
  const agentId = asString(raw.agentId);
  const resumo = asString(raw.resumo);
  const motivosValidos = [
    "divergencia_cross_model",
    "violacao_regra_deterministica",
    "acao_irreversivel_hitl",
    "violacao_margem_minima",
    "dupla_aprovacao_b2b",
    "aprovacao_agente_sandbox",
  ];
  const motivo = raw.motivo;
  if (
    !id ||
    !organizationId ||
    !workflowRunId ||
    !agentId ||
    !resumo ||
    typeof motivo !== "string" ||
    !motivosValidos.includes(motivo)
  ) {
    return null;
  }
  const statusRaw = raw.status;
  const status: TelaVermelhaStatus =
    statusRaw === "aprovada" ||
    statusRaw === "rejeitada" ||
    statusRaw === "expirada" ||
    statusRaw === "substituida" ||
    statusRaw === "aberta"
      ? (statusRaw as TelaVermelhaStatus)
      : "aberta";
  const minNivelRaw = raw.minNivelAprovador;
  const minNivelAprovador: NivelPermissao =
    minNivelRaw === 0 ||
    minNivelRaw === 1 ||
    minNivelRaw === 2 ||
    minNivelRaw === 3 ||
    minNivelRaw === 4
      ? minNivelRaw
      : 4;
  const aprovacoes = Array.isArray(raw.aprovacoes)
    ? raw.aprovacoes
        .filter(isRecord)
        .map((aprovacao) => ({
          userId: asString(aprovacao.userId) ?? "",
          organizationId: asString(aprovacao.organizationId) ?? "",
          decisao: aprovacao.decisao === "rejeitada" ? ("rejeitada" as const) : ("aprovada" as const),
          ...(asString(aprovacao.justificativa)
            ? { justificativa: asString(aprovacao.justificativa) }
            : {}),
          decididoEm: asString(aprovacao.decididoEm) ?? new Date(0).toISOString(),
        }))
        .filter((aprovacao) => aprovacao.userId.length > 0)
    : [];
  return {
    id,
    organizationId,
    workflowRunId,
    agentId,
    sopId: asString(raw.sopId) ?? null,
    motivo: motivo as TelaVermelha["motivo"],
    acaoIrreversivel:
      (asString(raw.acaoIrreversivel) as TelaVermelha["acaoIrreversivel"]) ?? null,
    resumo,
    payloadExecutor: raw.payloadExecutor ?? null,
    parecerAuditor: asString(raw.parecerAuditor) ?? null,
    status,
    requiredApprovers: asNumber(raw.requiredApprovers) ?? 1,
    minNivelAprovador,
    aprovacoes,
    criadoEm: asString(raw.criadoEm) ?? new Date(0).toISOString(),
  };
}

function normalizarSkillPop(raw: unknown): SkillPopDocument | undefined {
  if (!isRecord(raw)) return undefined;
  if (!isRecord(raw.frontmatter) || typeof raw.instructions !== "string") return undefined;
  const frontmatterRaw = raw.frontmatter;
  const frontRaw = frontmatterRaw.front;
  const front: AgentFront =
    frontRaw === "estrutural" ||
    frontRaw === "interna" ||
    frontRaw === "cliente" ||
    frontRaw === "ponte_b2b"
      ? frontRaw
      : "interna";
  const minNivelRaw = frontmatterRaw.minNivelPermissao;
  const minNivel: NivelPermissao =
    minNivelRaw === 0 ||
    minNivelRaw === 1 ||
    minNivelRaw === 2 ||
    minNivelRaw === 3 ||
    minNivelRaw === 4
      ? minNivelRaw
      : 0;
  const references: Record<string, string> = {};
  if (isRecord(raw.references)) {
    for (const [chave, valor] of Object.entries(raw.references)) {
      if (typeof valor === "string") references[chave] = valor;
    }
  }
  return {
    frontmatter: {
      name: asString(frontmatterRaw.name) ?? "pop-sandbox",
      description:
        asString(frontmatterRaw.description) ?? "POP em sandbox gerado pelo arquiteto-agentes.",
      agentId: asString(frontmatterRaw.agentId) ?? "sandbox",
      directorId: asString(frontmatterRaw.directorId) ?? "estrutural",
      front,
      minNivelPermissao: minNivel,
      triggers: asStringArray(frontmatterRaw.triggers) ?? [],
      requiredDeterministicTools: asStringArray(frontmatterRaw.requiredDeterministicTools) ?? [],
      requiredExternalCapabilities: asStringArray(frontmatterRaw.requiredExternalCapabilities) ?? [],
      requiresCrossModelAudit: asBoolean(frontmatterRaw.requiresCrossModelAudit) ?? false,
      requiresHitl: asBoolean(frontmatterRaw.requiresHitl) ?? false,
      irreversibleAction:
        (asString(frontmatterRaw.irreversibleAction) as
          | SkillPopDocument["frontmatter"]["irreversibleAction"]
          | undefined) ?? null,
      version: asString(frontmatterRaw.version) ?? "0.1.0-sandbox",
    },
    instructions: raw.instructions,
    references,
    source: "architect_sandbox",
  };
}

function normalizarAgenteDinamico(
  raw: unknown,
  organizationId: string,
  agoraIso: string,
  skillExterna?: unknown,
): AgenteDinamicoRascunho | null {
  if (!isRecord(raw)) return null;
  const definition = isRecord(raw.definition) ? raw.definition : {};
  const skillBruta =
    raw.skillPop ?? raw.skill ?? raw.pop ?? (isRecord(skillExterna) ? { ...skillExterna } : undefined);
  const skillPop = normalizarSkillPop(skillBruta);
  const id = asString(raw.id) ?? asString(definition.id);
  if (!id) return null;
  const frontRaw = raw.front ?? definition.front;
  const front: AgentFront =
    frontRaw === "estrutural" ||
    frontRaw === "interna" ||
    frontRaw === "cliente" ||
    frontRaw === "ponte_b2b"
      ? frontRaw
      : "interna";
  const statusRaw = raw.status;
  const status: AgenteDinamicoRascunho["status"] =
    statusRaw === "ativo" || statusRaw === "inativo" ? statusRaw : "sandbox";
  const caminhoSkill =
    asString(raw.caminhoSkill) ??
    skillPop?.references?.["caminhoCanonico"] ??
    skillPop?.references?.caminhoCanonico;
  return {
    id,
    organizationId: asString(raw.organizationId) ?? organizationId,
    nome:
      asString(raw.nome) ??
      asString(definition.nome) ??
      asString(raw.agentId) ??
      "Agente sandbox",
    descricao:
      asString(raw.descricao) ??
      asString(definition.descricao) ??
      "Rascunho gerado pelo arquiteto-agentes em modo sandbox.",
    front,
    parentDirectorId:
      asString(raw.parentDirectorId) ?? asString(definition.parentDirectorId) ?? null,
    status,
    ...(asString(raw.demandaOriginal) ? { demandaOriginal: asString(raw.demandaOriginal) } : {}),
    ...(skillPop ? { skillPop } : {}),
    ...(caminhoSkill ? { caminhoSkill } : {}),
    capacidadesExternas:
      asStringArray(raw.capacidadesExternas) ??
      asStringArray(definition.requiredExternalCapabilities) ??
      [],
    ferramentasDeterministicasFaltantes:
      asStringArray(raw.ferramentasDeterministicasFaltantes) ??
      asStringArray(raw.deterministicToolsFaltantes) ??
      [],
    requerAprovacaoNivel: 4,
    criadoEm: asString(raw.criadoEm) ?? agoraIso,
    solicitante: asString(raw.solicitante) ?? asString(raw.criadoPor) ?? "Diretoria Executiva",
  };
}

function normalizarHealth(payload: unknown, timestamp: string): HealthStatus {
  const defaults: HealthBlock[] = [
    {
      id: "whatsapp",
      bloco: "Bloco 1",
      nome: "WhatsApp Gateway — WAHA Plus (GOWS)",
      status: "ok",
      detalhe: "Sessões isoladas por perfil de risco e fila de pacing",
    },
    {
      id: "mastra",
      bloco: "Bloco 2",
      nome: "App Mastra + Hono + Admin Web",
      status: "ok",
      detalhe: "mastra-server respondeu em /health",
    },
    {
      id: "supabase",
      bloco: "Bloco 3",
      nome: "Supabase PostgreSQL",
      status: "ok",
      detalhe: "Governança RLS, cofre de credenciais e memória",
    },
  ];

  if (!isRecord(payload)) {
    return { status: "ok", blocks: defaults, consultadoEm: timestamp };
  }

  const statusGlobalRaw = asString(payload.status);
  const statusGlobal: HealthStatus["status"] =
    statusGlobalRaw === "degraded" || statusGlobalRaw === "offline" ? statusGlobalRaw : "ok";

  if (Array.isArray(payload.blocks)) {
    const blocks = defaults.map((padrao) => {
      const encontrado = payload.blocks as unknown[];
      const item = encontrado.find(
        (bloco) => isRecord(bloco) && (bloco.id === padrao.id || bloco.bloco === padrao.bloco),
      );
      if (!isRecord(item)) return padrao;
      const itemStatus = asString(item.status);
      return {
        ...padrao,
        nome: asString(item.nome) ?? padrao.nome,
        detalhe: asString(item.detalhe) ?? asString(item.detail) ?? padrao.detalhe,
        status:
          itemStatus === "degraded" || itemStatus === "offline"
            ? itemStatus
            : itemStatus === "ok"
              ? "ok"
              : padrao.status,
      };
    });
    return { status: statusGlobal, blocks, consultadoEm: timestamp };
  }

  const servicos = isRecord(payload.services)
    ? payload.services
    : isRecord(payload.checks)
      ? payload.checks
      : isRecord(payload.components)
        ? payload.components
        : null;

  if (servicos) {
    const blocks = defaults.map((padrao) => {
      const aliases: Record<HealthBlock["id"], string[]> = {
        whatsapp: ["whatsapp", "waha", "waha_gows", "gateway"],
        mastra: ["mastra", "server", "app", "api"],
        supabase: ["supabase", "database", "db", "postgres"],
      };
      const chave = Object.keys(servicos).find((k) =>
        aliases[padrao.id].includes(k.toLowerCase()),
      );
      if (!chave) return padrao;
      const valor = servicos[chave];
      if (isRecord(valor)) {
        const rawStatus = asString(valor.status);
        return {
          ...padrao,
          detalhe: asString(valor.detalhe) ?? asString(valor.detail) ?? padrao.detalhe,
          status:
            rawStatus === "degraded" || rawStatus === "offline"
              ? rawStatus
              : "ok",
        } as HealthBlock;
      }
      if (valor === false || valor === "down" || valor === "offline") {
        return { ...padrao, status: "offline" as const };
      }
      return padrao;
    });
    return { status: statusGlobal, blocks, consultadoEm: timestamp };
  }

  return {
    status: statusGlobal,
    blocks: defaults.map((bloco) =>
      bloco.id === "mastra"
        ? {
            ...bloco,
            detalhe: `mastra-server respondeu /health${statusGlobalRaw ? ` (${statusGlobalRaw})` : ""}`,
          }
        : bloco,
    ),
    consultadoEm: timestamp,
  };
}

// ---------------------------------------------------------------------------
// Máxima Agent Studio — normalizadores e mapeamento de erros
// ---------------------------------------------------------------------------

const MENSAGENS_ERRO_PADRAO: Record<string, string> = {
  ENTRADA_INVALIDA: "Entrada inválida para o mastra-server.",
  NAO_ENCONTRADO: "Registro não encontrado nesta Organização.",
  CONFLITO: "Conflito com o estado atual da Organização.",
  NIVEL_INSUFICIENTE: "Nenhum usuário com Nível de Permissão 4 disponível para aprovar esta alteração.",
  AGENTE_ESTRUTURAL_PROTEGIDO: "Agente estrutural de Nível 0 não pode ser apagado.",
  INDEPENDENCIA_CROSS_MODEL: "Executor e Auditor Cross-Model não podem pertencer à mesma família de modelo.",
  NAO_AUTENTICADO: "Token de administração ausente ou inválido.",
  SESSAO_EXPIRADA: "Sessão ausente ou expirada. Entre novamente.",
  ORGANIZACAO_INTERNA_PROTEGIDA: "A Organização interna Máxima é protegida: não pode ser apagada nem desativada.",
  ORGANIZACAO_INTERNA_UNICA: "A Máxima já é a Organização interna da plataforma: toda Organização nova é cliente.",
  COFRE_SEM_CHAVE_MESTRA:
    "O servidor está sem a chave-mestra do cofre (CREDENTIALS_ENCRYPTION_KEY): uma chave salva agora ficaria ilegível depois de reiniciar.",
};

const CHAVES_REMOCAO_ORGANIZACAO = [
  "unidades",
  "papeis",
  "concessoes",
  "provedoresLlm",
  "agendamentos",
  "agentesDinamicos",
  "skillsDinamicas",
] as const satisfies ReadonlyArray<keyof ContagemRemocaoOrganizacao>;

/** Normaliza `{ ok, organizationId, slug, removidos }` (contagens ausentes viram 0). */
function normalizarExclusaoOrganizacao(raw: unknown, orgId: string): ResultadoExcluirOrganizacao {
  const registro = isRecord(raw) ? raw : {};
  const removidosRaw = isRecord(registro.removidos) ? registro.removidos : {};
  const removidos = {} as ContagemRemocaoOrganizacao;
  for (const chave of CHAVES_REMOCAO_ORGANIZACAO) {
    const valor = asNumber(removidosRaw[chave]);
    removidos[chave] = valor === undefined ? 0 : Math.max(0, Math.round(valor));
  }
  return {
    organizationId: asString(registro.organizationId) ?? orgId,
    slug: asString(registro.slug) ?? "",
    removidos,
  };
}

/** Copia só os campos definidos do patch (o servidor usa `.strict()` e exige ≥ 1 campo). */
function corpoPatch<T extends object>(input: T): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  for (const [chave, valor] of Object.entries(input)) {
    if (valor === undefined) continue;
    body[chave] = chave === "nome" && typeof valor === "string" ? valor.trim() : valor;
  }
  return body;
}

/** Converte uma falha HTTP/rede no erro exibível do Studio (inclui `mensagem` do envelope). */
export function mapearErroApi(
  falha: { reason: string; status: number | null; body: unknown },
  contexto: "escrita" | "leitura" = "escrita",
): ApiErrorInfo {
  const leitura = contexto === "leitura";
  if (falha.status === null) {
    return {
      status: null,
      code: "OFFLINE",
      offline: true,
      mensagem: leitura
        ? `mastra-server inacessível (${falha.reason}). Os dados não puderam ser carregados.`
        : `mastra-server inacessível (${falha.reason}). ${PREVIEW_AVISO} — a alteração não foi persistida.`,
    };
  }
  const corpo = isRecord(falha.body) ? falha.body : {};
  const code = asString(corpo.error) ?? asString(corpo.code) ?? `HTTP_${falha.status}`;
  if (CODIGOS_PROXY_OFFLINE.has(code)) {
    return {
      status: falha.status,
      code,
      offline: true,
      mensagem: `${asString(corpo.mensagem) ?? "mastra-server inacessível."} ${
        leitura ? "Os dados não puderam ser carregados." : "A alteração não foi persistida."
      }`,
    };
  }
  if (leitura && falha.status === 404 && !asString(corpo.error) && !asString(corpo.code)) {
    return {
      status: 404,
      code,
      offline: false,
      mensagem: "Endpoint ainda não disponível nesta versão do mastra-server.",
    };
  }
  const issues = Array.isArray(corpo.issues)
    ? corpo.issues.filter(isRecord).map((issue) => ({
        path: Array.isArray(issue.path)
          ? issue.path.map(String).join(".")
          : (asString(issue.path) ?? asString(issue.field) ?? asString(issue.code) ?? ""),
        message: asString(issue.message) ?? "valor inválido",
      }))
    : asStringArray(corpo.impedimentos)?.map((message) => ({ path: "", message }));
  let mensagem =
    asString(corpo.mensagem) ??
    asString(corpo.message) ??
    (typeof falha.body === "string" && falha.body.trim().length > 0 ? falha.body.slice(0, 240) : undefined);
  if (!mensagem && issues && issues.length > 0) {
    mensagem = `Entrada inválida: ${issues
      .slice(0, 3)
      .map((issue) => (issue.path ? `${issue.path}: ${issue.message}` : issue.message))
      .join("; ")}`;
  }
  return {
    status: falha.status,
    code,
    offline: false,
    mensagem: mensagem ?? MENSAGENS_ERRO_PADRAO[code] ?? `Erro HTTP ${falha.status} do mastra-server.`,
    ...(issues && issues.length > 0 ? { issues } : {}),
  };
}

function normalizarTreinamentoRaw(raw: unknown): AgentTrainingConfig {
  const parsed = AgentTrainingConfigSchema.safeParse(raw ?? {});
  return parsed.success ? parsed.data : emptyTrainingConfig();
}

export function normalizarAgenteEfetivo(raw: unknown): EffectiveAgent | null {
  const parsed = EffectiveAgentSchema.safeParse(raw);
  if (parsed.success) return parsed.data;
  const base = normalizarAgente(raw);
  if (!base || !isRecord(raw)) return null;
  const sourceParsed = AgentSourceSchema.safeParse(raw.source);
  const isStructural = asBoolean(raw.isStructural) ?? isStructuralAgentId(base.id);
  return {
    ...base,
    trainingConfig: normalizarTreinamentoRaw(raw.trainingConfig),
    source: sourceParsed.success ? sourceParsed.data : "canonical",
    isStructural,
    deletable: asBoolean(raw.deletable) ?? !isStructural,
    irreversibleActions: asStringArray(raw.irreversibleActions) ?? [],
    dynamicRecordId: asString(raw.dynamicRecordId) ?? null,
    atualizadoEm: asString(raw.atualizadoEm) ?? null,
  };
}

function normalizarSkillEntry(raw: unknown): SkillCatalogEntry | null {
  const parsed = SkillCatalogEntrySchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

function normalizarSkillVersao(raw: unknown): SkillVersionRecord | null {
  const parsed = SkillVersionRecordSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

function normalizarPersona(raw: unknown): PlaygroundPersona | null {
  const parsed = PlaygroundPersonaSchema.safeParse(raw);
  if (parsed.success) return parsed.data;
  if (!isRecord(raw)) return null;
  const userId = asString(raw.userId) ?? asString(raw.id);
  const organizationId = asString(raw.organizationId);
  const nome = asString(raw.nome);
  const telefoneWhatsapp = asString(raw.telefoneWhatsapp) ?? asString(raw.telefone);
  if (!userId || !organizationId || !nome || !telefoneWhatsapp) return null;
  const nivel = raw.maxNivelPermissao;
  const papeis = Array.isArray(raw.papeis)
    ? raw.papeis
        .map((papel) => (typeof papel === "string" ? papel : isRecord(papel) ? asString(papel.nome) : undefined))
        .filter((papel): papel is string => Boolean(papel))
    : [];
  const carteira = Array.isArray(raw.carteira)
    ? raw.carteira.map((item) => normalizarCarteira(item)).filter((item): item is CarteiraEntry => item !== null)
    : [];
  const grupos = Array.isArray(raw.grupos)
    ? raw.grupos
        .filter(isRecord)
        .map((grupo) => ({ wahaGroupId: asString(grupo.wahaGroupId) ?? "", nome: asString(grupo.nome) ?? "Grupo WhatsApp" }))
        .filter((grupo) => grupo.wahaGroupId.length > 0)
    : [];
  return {
    userId,
    organizationId,
    nome,
    telefoneWhatsapp,
    maxNivelPermissao: nivel === 1 || nivel === 2 || nivel === 3 || nivel === 4 ? nivel : 0,
    papeis,
    carteira,
    grupos,
  };
}

const STATUS_SIMULACAO = new Set<PlaygroundSimulateResponse["status"]>([
  "respondido",
  "negado",
  "desambiguacao",
  "bloqueado",
  "nao_autorizado",
  "aguardando_aprovacao",
  "erro",
]);

function arrayDe<T>(valor: unknown, mapear: (item: Record<string, unknown>) => T | null): T[] {
  if (!Array.isArray(valor)) return [];
  return valor.filter(isRecord).map(mapear).filter((item): item is T => item !== null);
}

function tipoFerramenta(valor: unknown): "deterministica" | "externa" {
  return valor === "deterministica" ? "deterministica" : "externa";
}

/** Normaliza o Raio-X de `POST /api/chat/simulate` com defaults tolerantes. */
export function normalizarSimulacao(raw: unknown, req: PlaygroundSimulateRequest): PlaygroundSimulateResponse | null {
  const parsed = PlaygroundSimulateResponseSchema.safeParse(raw);
  if (parsed.success) return parsed.data;
  if (!isRecord(raw)) return null;
  const statusRaw = raw.status as PlaygroundSimulateResponse["status"];
  const resposta = asString(raw.resposta) ?? asString(raw.reply) ?? asString(raw.text);
  if (!STATUS_SIMULACAO.has(statusRaw) && resposta === undefined) return null;
  const alvo = asString(raw.targetAgentId) ?? req.targetAgentId ?? "orquestrador";
  const routingRaw = isRecord(raw.routing) ? raw.routing : null;
  return {
    correlationId: asString(raw.correlationId) ?? "sem-correlation-id",
    status: STATUS_SIMULACAO.has(statusRaw) ? statusRaw : "respondido",
    resposta: resposta ?? "",
    chatId: asString(raw.chatId) ?? req.chatId ?? `${req.senderPhone}@c.us`,
    sessionId: asString(raw.sessionId) ?? req.sessionId ?? "",
    organizationId: asString(raw.organizationId) ?? null,
    effectiveOrganizationId: asString(raw.effectiveOrganizationId) ?? null,
    routing: routingRaw
      ? {
          directorId: asString(routingRaw.directorId) ?? null,
          specialistId: asString(routingRaw.specialistId) ?? null,
          architect: asBoolean(routingRaw.architect) ?? false,
          score: asNumber(routingRaw.score) ?? 0,
          motivo: asString(routingRaw.motivo) ?? "",
        }
      : null,
    trail: asStringArray(raw.trail) ?? [],
    loadedSkills: arrayDe(raw.loadedSkills, (item) => {
      const name = asString(item.name);
      if (!name) return null;
      const source = item.source;
      return {
        name,
        agentId: asString(item.agentId) ?? "",
        version: asString(item.version) ?? "—",
        source:
          source === "organization_override" || source === "architect_sandbox" ? source : ("canonical_git" as const),
      };
    }),
    toolLog: arrayDe(raw.toolLog, (item) => {
      const toolId = asString(item.toolId);
      if (!toolId) return null;
      return {
        agentId: asString(item.agentId) ?? "",
        toolId,
        input: item.input,
        output: item.output,
        organizationId: asString(item.organizationId) ?? "",
        at: asString(item.at) ?? "",
        ...(asString(item.error) ? { error: asString(item.error) } : {}),
        kind: tipoFerramenta(item.kind),
      };
    }),
    toolCalls: arrayDe(raw.toolCalls, (item) => {
      const toolId = asString(item.toolId);
      if (!toolId) return null;
      return { agentId: asString(item.agentId) ?? "", toolId, input: item.input, kind: tipoFerramenta(item.kind) };
    }),
    toolResults: arrayDe(raw.toolResults, (item) => {
      const toolId = asString(item.toolId);
      if (!toolId) return null;
      return {
        agentId: asString(item.agentId) ?? "",
        toolId,
        output: item.output,
        ...(asString(item.error) ? { error: asString(item.error) } : {}),
      };
    }),
    toolResolutions: arrayDe(raw.toolResolutions, (item) => ({
      agentId: asString(item.agentId) ?? "",
      organizationId: asString(item.organizationId) ?? "",
      toolIds: asStringArray(item.toolIds) ?? [],
      missing: asStringArray(item.missing) ?? [],
    })),
    guardrailEvents: arrayDe(raw.guardrailEvents, (item) => ({
      guard: asString(item.guard) ?? "guardrail",
      agentId: asString(item.agentId) ?? "",
      motivo: asString(item.motivo) ?? "",
    })),
    telaVermelhaId: asString(raw.telaVermelhaId) ?? null,
    workflowRunId: asString(raw.workflowRunId) ?? null,
    delivered: asBoolean(raw.delivered) ?? false,
    latencyMs: asNumber(raw.latencyMs) ?? 0,
    modelUsed: asString(raw.modelUsed) ?? null,
    targetAgentId: alvo,
    mode: raw.mode === "direto" ? "direto" : alvo === "orquestrador" ? "orquestrador" : "direto",
  };
}

function extrairDecisaoTela(
  data: unknown,
  telaId: string,
  decisao: "aprovada" | "rejeitada",
  justificativa: string,
  agoraIso: string,
): DecisaoTelaResponse {
  const registro =
    extrairRegistro(data, ["tela", "telaVermelha"]) ?? (isRecord(data) ? data : {});
  const statusRaw = asString(registro.status);
  const status: TelaVermelhaStatus | undefined =
    statusRaw === "aberta" || statusRaw === "aprovada" || statusRaw === "rejeitada" || statusRaw === "expirada"
      ? statusRaw
      : undefined;
  const aprovacoes = Array.isArray(registro.aprovacoes)
    ? (normalizarTelaVermelha(registro)?.aprovacoes ?? undefined)
    : undefined;
  return {
    telaId,
    decisao,
    justificativa,
    registradaEm: asString(registro.atualizadoEm) ?? asString(registro.decididoEm) ?? agoraIso,
    ...(status ? { status } : {}),
    ...(aprovacoes ? { aprovacoes } : {}),
  };
}

// ---------------------------------------------------------------------------
// Playground ao vivo — NDJSON
// ---------------------------------------------------------------------------

/** Código do resultado quando o operador clica em "Parar". */
export const CODIGO_EXECUCAO_INTERROMPIDA = "INTERROMPIDO";

/**
 * Acrescenta `chunk` ao `resto` pendente e devolve as linhas completas (sem `\r`,
 * sem vazias) e o novo resto — a última linha só sai quando chega o seu `\n`.
 */
export function separarLinhasNdjson(resto: string, chunk: string): { linhas: string[]; resto: string } {
  const partes = (resto + chunk).split("\n");
  const novoResto = partes.pop() ?? "";
  const linhas = partes.map((linha) => linha.replace(/\r$/, "").trim()).filter((linha) => linha.length > 0);
  return { linhas, resto: novoResto };
}

/** Interpreta uma linha NDJSON (ou `data:` de SSE); ignora JSON inválido e eventos desconhecidos. */
export function interpretarLinhaStream(linha: string): PlaygroundStreamEvent | null {
  let conteudo = linha.trim();
  if (conteudo.startsWith("data:")) conteudo = conteudo.slice(5).trim();
  if (!conteudo || conteudo.startsWith(":")) return null;
  let json: unknown;
  try {
    json = JSON.parse(conteudo) as unknown;
  } catch {
    return null;
  }
  const parsed = PlaygroundStreamEventSchema.safeParse(json);
  return parsed.success ? parsed.data : null;
}

function ehConversaResumo(valor: unknown): valor is PlaygroundConversaResumo {
  if (!isRecord(valor)) return false;
  return (
    typeof valor.id === "string" &&
    typeof valor.titulo === "string" &&
    typeof valor.atualizadoEm === "string" &&
    (valor.canal === "whatsapp_dm" || valor.canal === "whatsapp_group")
  );
}

function conforme<T>(schema: z.ZodType<T>): (data: unknown) => T | null {
  return (data) => {
    const lido = schema.safeParse(data);
    return lido.success ? lido.data : null;
  };
}

export class AdminApiClient {
  private readonly baseUrl: string;
  private readonly adminToken: string | null;
  private readonly fetchImpl: FetchLike;
  private readonly timeoutMs: number;
  /** Prévia, simulação e execução rodam o agente inteiro: o proxy espera 290 s, o navegador um pouco mais. */
  private readonly timeoutRotinaMs: number;
  private readonly now: () => Date;

  constructor(options: ApiClientOptions = {}) {
    this.baseUrl = resolveMastraServerUrl(options.baseUrl);
    // Bearer: nunca no navegador nem via proxy (o Route Handler injeta server-side).
    // Fora do navegador, chamando o mastra-server direto (testes/SSR), usa o token do servidor.
    this.adminToken = usaProxyStudio(this.baseUrl)
      ? null
      : (options.adminToken ?? (noNavegador() ? null : (process.env.MASTRA_ADMIN_API_TOKEN ?? "dev-admin-token")));
    this.fetchImpl =
      options.fetchImpl ??
      ((input, init) => {
        if (typeof fetch !== "function") {
          return Promise.reject(new Error("fetch indisponível neste ambiente"));
        }
        return fetch(input, init);
      });
    this.timeoutMs = options.timeoutMs ?? 95_000;
    this.timeoutRotinaMs = options.timeoutMs ?? 295_000;
    this.now = options.now ?? (() => new Date());
  }

  private async rawRequest(path: string, init?: RequestInit, timeoutMs = this.timeoutMs): Promise<RawResult> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const headers: Record<string, string> = { Accept: "application/json" };
      if (path.startsWith("/api/") && this.adminToken) {
        headers["Authorization"] = `Bearer ${this.adminToken}`;
      }
      if (init?.body !== undefined) headers["Content-Type"] = "application/json";
      if (init?.headers) {
        for (const [chave, valor] of Object.entries(init.headers as Record<string, string>)) {
          headers[chave] = valor;
        }
      }
      const response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        ...init,
        headers,
        cache: "no-store",
        signal: controller.signal,
      });
      if (!response.ok) return await this.falhaHttp(response);
      if (response.status === 204) return { ok: true, data: null, status: 204 };
      try {
        const data = (await response.json()) as unknown;
        return { ok: true, data, status: response.status };
      } catch {
        return { ok: false, reason: "Resposta JSON inválida do mastra-server", status: response.status, body: null };
      }
    } catch (erro) {
      return { ok: false, reason: formatarErro(erro), status: null, body: null };
    } finally {
      clearTimeout(timer);
    }
  }

  /** Lê o corpo de uma resposta não-2xx e trata a sessão expirada (redireciona ao login). */
  private async falhaHttp(response: Response): Promise<Extract<RawResult, { ok: false }>> {
    let detalhe = "";
    let body: unknown = null;
    try {
      const texto = await response.text();
      if (texto) {
        detalhe = `: ${texto.slice(0, 140)}`;
        try {
          body = JSON.parse(texto) as unknown;
        } catch {
          body = texto;
        }
      }
    } catch {
      // corpo indisponível — mantém apenas o status HTTP
    }
    if (
      response.status === 401 &&
      noNavegador() &&
      usaProxyStudio(this.baseUrl) &&
      isRecord(body) &&
      body.error === CODIGO_SESSAO_EXPIRADA
    ) {
      // Sessão do operador expirou: volta ao login preservando a tela atual.
      window.location.assign(urlLogin(`${window.location.pathname}${window.location.search}`));
    }
    return { ok: false, reason: `HTTP ${response.status}${detalhe}`, status: response.status, body };
  }

  private orgPath(orgId: string): string {
    return `/api/admin/organizacoes/${encodeURIComponent(orgId)}`;
  }

  async getHealth(): Promise<ApiResult<HealthStatus>> {
    const res = await this.rawRequest("/health");
    if (!res.ok) return previewResult(getPreviewHealth(), res.reason);
    const base = normalizarHealth(res.data, this.now().toISOString());
    const raw = isRecord(res.data) ? res.data : {};
    const sessoes = asStringArray(raw.sessoesWhatsapp);
    return liveResult({
      ...base,
      ...(asNumber(raw.agentes) !== undefined ? { agentes: asNumber(raw.agentes) } : {}),
      ...(asNumber(raw.skills) !== undefined ? { skills: asNumber(raw.skills) } : {}),
      ...(asString(raw.governanceStore) ? { governanceStore: asString(raw.governanceStore) } : {}),
      ...(asString(raw.memoria) ? { memoria: asString(raw.memoria) } : {}),
      ...(sessoes ? { sessoesWhatsapp: sessoes } : {}),
    });
  }

  async getHierarchy(): Promise<ApiResult<AgentDefinition[]>> {
    const res = await this.rawRequest("/api/admin/hierarchy");
    if (!res.ok) return previewResult([...PREVIEW_AGENTS], res.reason);
    const lista = extrairArray<unknown>(res.data, ["agents", "agentes", "hierarchy", "nodes"]);
    if (!lista) return previewResult([...PREVIEW_AGENTS], "Resposta sem lista de agentes");
    const agentes = lista
      .map((item) => normalizarAgente(item))
      .filter((item): item is AgentDefinition => item !== null);
    if (lista.length > 0 && agentes.length === 0) {
      return previewResult([...PREVIEW_AGENTS], "Agentes em formato inesperado");
    }
    return liveResult(agentes);
  }

  async listOrganizacoes(): Promise<ApiResult<Organizacao[]>> {
    const res = await this.rawRequest("/api/admin/organizacoes");
    if (!res.ok) {
      return previewResult(getPreviewOrganizacoesCopia(), res.reason);
    }
    const lista = extrairArray<unknown>(res.data, ["organizacoes", "organizations", "items"]);
    if (!lista) {
      return previewResult(getPreviewOrganizacoesCopia(), "Resposta sem lista de Organizações");
    }
    const organizacoes = lista
      .map((item, indice) => normalizarOrganizacao(item, indice))
      .filter((item): item is Organizacao => item !== null);
    if (lista.length > 0 && organizacoes.length === 0) {
      return previewResult(getPreviewOrganizacoesCopia(), "Organizações em formato inesperado");
    }
    return liveResult(organizacoes);
  }

  /** Mutação: nunca simula sucesso — erros reais do servidor chegam à UI. */
  async createOrganizacao(input: NovaOrganizacaoInput): Promise<StudioResult<Organizacao>> {
    const body = { nome: input.nome, slug: input.slug, tipo: input.tipo };
    return this.escrita("/api/admin/organizacoes", "POST", body, (data) => {
      const registro = extrairRegistro(data, ["organizacao", "organization"]);
      return registro ? normalizarOrganizacao(registro, 0) : null;
    });
  }

  async listUnidades(orgId: string): Promise<ApiResult<Unidade[]>> {
    const res = await this.rawRequest(`${this.orgPath(orgId)}/unidades`);
    if (!res.ok) return previewResult(getPreviewUnidades(orgId), res.reason);
    const lista = extrairArray<unknown>(res.data, ["unidades", "units", "items"]);
    if (!lista) return previewResult(getPreviewUnidades(orgId), "Resposta sem lista de Unidades");
    const unidades = lista
      .map((item) => normalizarUnidade(item))
      .filter((item): item is Unidade => item !== null);
    if (lista.length > 0 && unidades.length === 0) {
      return previewResult(getPreviewUnidades(orgId), "Unidades em formato inesperado");
    }
    return liveResult(unidades);
  }

  async listCarteiras(orgId: string): Promise<ApiResult<CarteiraEntry[]>> {
    const res = await this.rawRequest(`${this.orgPath(orgId)}/carteiras`);
    if (!res.ok) return previewResult(getPreviewCarteiras(orgId), res.reason);
    const lista = extrairArray<unknown>(res.data, ["carteira", "carteiras", "items"]);
    if (!lista) return previewResult(getPreviewCarteiras(orgId), "Resposta sem Carteira");
    const carteiras = lista
      .map((item) => normalizarCarteira(item))
      .filter((item): item is CarteiraEntry => item !== null);
    if (lista.length > 0 && carteiras.length === 0) {
      return previewResult(getPreviewCarteiras(orgId), "Carteira em formato inesperado");
    }
    return liveResult(carteiras);
  }

  async listConcessoes(orgId: string): Promise<ApiResult<ConcessaoFerramentaView[]>> {
    const res = await this.rawRequest(`${this.orgPath(orgId)}/concessoes`);
    if (!res.ok) return previewResult(getPreviewConcessoes(orgId), res.reason);
    const lista = extrairArray<unknown>(res.data, ["concessoes", "grants", "items"]);
    if (!lista) {
      return previewResult(getPreviewConcessoes(orgId), "Resposta sem lista de Concessões");
    }
    const concessoes = lista
      .map((item) => normalizarConcessao(item))
      .filter((item): item is ConcessaoFerramentaView => item !== null);
    if (lista.length > 0 && concessoes.length === 0) {
      return previewResult(getPreviewConcessoes(orgId), "Concessões em formato inesperado");
    }
    return liveResult(concessoes);
  }

  /** Chamadas recusadas nas últimas 24 h e configuração inválida, por concessão. Sem resposta, nenhum aviso. */
  async listAvisosDeConcessao(orgId: string): Promise<AvisoDeConcessao[]> {
    const res = await this.rawRequest(`${this.orgPath(orgId)}/concessoes/avisos`);
    const lista = res.ok ? extrairArray<unknown>(res.data, ["avisos"]) : null;
    return (lista ?? []).map(normalizarAvisoDeConcessao).filter((aviso): aviso is AvisoDeConcessao => aviso !== null);
  }

  /** Mutação: o segredo segue só na criação e nunca volta (apenas `hasSecret`). */
  async createConcessao(orgId: string, input: NovaConcessaoInput): Promise<StudioResult<ConcessaoFerramentaView>> {
    const body: Record<string, unknown> = {
      agentId: input.agentId ?? null,
      toolKey: input.toolKey,
      nome: input.nome,
      tipo: input.tipo,
      modo: input.modo,
      minNivelPermissao: input.minNivelPermissao,
      capabilities: input.capabilities,
      config: input.config ?? {},
    };
    if (input.endpointUrl) body.endpointUrl = input.endpointUrl;
    if (input.secret && input.secret.trim().length > 0) body.secret = input.secret;
    return this.escrita(`${this.orgPath(orgId)}/concessoes`, "POST", body, (data) => {
      const registro = extrairRegistro(data, ["concessao", "grant"]);
      return registro ? normalizarConcessao(registro) : null;
    });
  }

  async listSessoesWaha(orgId: string, options?: { sync?: boolean }): Promise<ApiResult<WahaSession[]>> {
    const query = options?.sync === false ? "?sync=false" : "";
    const res = await this.rawRequest(`${this.orgPath(orgId)}/sessoes-waha${query}`);
    if (!res.ok) return previewResult(getPreviewSessoesWaha(orgId), res.reason);
    const lista = extrairArray<unknown>(res.data, ["sessoes", "sessions", "items"]);
    if (!lista) return previewResult(getPreviewSessoesWaha(orgId), "Resposta sem sessões WAHA");
    const sessoes = lista
      .map((item, indice) => normalizarSessaoWaha(item, orgId, indice))
      .filter((item): item is WahaSession => item !== null);
    if (lista.length > 0 && sessoes.length === 0) {
      return previewResult(getPreviewSessoesWaha(orgId), "Sessões WAHA em formato inesperado");
    }
    return liveResult(sessoes);
  }

  /** `POST /sessoes-waha/:sessionName/qr` — QR de pareamento real (aceita `qrPayload` ou `alreadyConnected`). */
  async requestWahaQr(orgId: string, sessionName: string): Promise<StudioResult<WahaQrResponse>> {
    const agora = this.now();
    return this.escrita(
      `${this.orgPath(orgId)}/sessoes-waha/${encodeURIComponent(sessionName)}/qr`,
      "POST",
      undefined,
      (data) => {
        const registro = extrairRegistro(data, ["qr", "resultado", "pairing"]);
        const raiz = isRecord(data) ? data : {};
        const alreadyConnected = asBoolean(raiz.alreadyConnected) === true || asString(raiz.status) === "WORKING";
        const qrCode =
          asString(raiz.qrCode) ??
          asString(raiz.qrPayload) ??
          asString(raiz.qr) ??
          asString(raiz.dataUrl) ??
          asString(raiz.base64) ??
          asString(registro?.qrCode) ??
          asString(registro?.qrPayload) ??
          asString(registro?.qr) ??
          asString(registro?.dataUrl) ??
          asString(registro?.base64) ??
          null;
        if (!qrCode && !alreadyConnected) return null;
        const expiraEm = asNumber(raiz.expiraEmSegundos);
        const expiresAt =
          asString(raiz.expiresAt) ??
          asString(registro?.expiresAt) ??
          new Date(agora.getTime() + (expiraEm ?? 45) * 1000).toISOString();
        return {
          sessionName: asString(raiz.sessionName) ?? asString(registro?.sessionName) ?? sessionName,
          qrCode,
          expiresAt,
          ...(alreadyConnected ? { alreadyConnected: true } : {}),
          ...(asString(raiz.phoneNumber) ? { phoneNumber: asString(raiz.phoneNumber) } : {}),
          ...(asString(raiz.pushName) ? { pushName: asString(raiz.pushName) } : {}),
        };
      },
    );
  }

  /** `POST /sessoes-waha/:sessionName/pairing-code` — pareamento por código numérico de 8 dígitos. */
  async requestPairingCode(
    orgId: string,
    sessionName: string,
    phoneNumber: string,
  ): Promise<StudioResult<WahaPairingCodeResponse>> {
    const agora = this.now();
    return this.escrita(
      `${this.sessaoWahaPath(orgId, sessionName)}/pairing-code`,
      "POST",
      { phoneNumber: phoneNumber.trim() },
      (data) => {
        const raiz = isRecord(data) ? data : {};
        const pairingCode = asString(raiz.pairingCode);
        if (!pairingCode) return null;
        const expiraEm = asNumber(raiz.expiraEmSegundos) ?? 60;
        return {
          sessionName: asString(raiz.sessionName) ?? sessionName,
          pairingCode,
          phoneNumber: asString(raiz.phoneNumber) ?? phoneNumber.replace(/\D/g, ""),
          expiresAt: new Date(agora.getTime() + expiraEm * 1000).toISOString(),
        };
      },
    );
  }

  /** `POST /sessoes-waha/:sessionName/desconectar` — faz logout do número na instância. */
  desconectarSessaoWaha(orgId: string, sessionName: string): Promise<StudioResult<WahaSession | null>> {
    return this.mutacao(`${this.sessaoWahaPath(orgId, sessionName)}/desconectar`, "POST", undefined, (data) => {
      const registro = registroDe(data, ["sessao", "session"]);
      return registro ? normalizarSessaoWaha(registro, orgId, 0) : null;
    });
  }

  /** `POST /sessoes-waha/:sessionName/reiniciar` — reinicia instância e reconfigura webhook. */
  reiniciarSessaoWaha(orgId: string, sessionName: string): Promise<StudioResult<WahaSession | null>> {
    return this.mutacao(`${this.sessaoWahaPath(orgId, sessionName)}/reiniciar`, "POST", undefined, (data) => {
      const registro = registroDe(data, ["sessao", "session"]);
      return registro ? normalizarSessaoWaha(registro, orgId, 0) : null;
    });
  }

  /** `GET /sessoes-waha/:sessionName/grupos-disponiveis` — auto-descoberta de grupos da sessão. */
  listarGruposDisponiveis(orgId: string, sessionName: string): Promise<StudioResult<GrupoDisponivelWhatsappView[]>> {
    return this.leitura(`${this.sessaoWahaPath(orgId, sessionName)}/grupos-disponiveis`, (data) => {
      const lista = listaDe(data, ["grupos", "groups"]);
      if (!lista) return [];
      return lista
        .filter(isRecord)
        .map((item) => ({
          wahaGroupId: asString(item.wahaGroupId) ?? asString(item.id) ?? "",
          nome: asString(item.nome) ?? asString(item.subject) ?? "",
          participantes: asNumber(item.participantes) ?? asNumber(item.size) ?? 0,
          jaVinculado: asBoolean(item.jaVinculado) ?? false,
        }))
        .filter((g) => g.wahaGroupId.endsWith("@g.us"));
    });
  }

  /** `POST /sessoes-waha/:sessionName/testar-envio` — envia mensagem de teste real pelo WhatsApp. */
  testarEnvioWhatsapp(
    orgId: string,
    sessionName: string,
    input: { destino: string; texto?: string },
  ): Promise<StudioResult<TestarEnvioWhatsappResponse>> {
    return this.escrita(
      `${this.sessaoWahaPath(orgId, sessionName)}/testar-envio`,
      "POST",
      {
        destino: input.destino.trim(),
        ...(input.texto?.trim() ? { texto: input.texto.trim() } : {}),
      },
      (data) => {
        const raiz = isRecord(data) ? data : {};
        return {
          ok: asBoolean(raiz.ok) ?? true,
          sessionName: asString(raiz.sessionName) ?? sessionName,
          chatId: asString(raiz.chatId) ?? input.destino.trim(),
          providerMessageId: asString(raiz.providerMessageId) ?? "",
          enviadoEm: asString(raiz.enviadoEm) ?? new Date().toISOString(),
        };
      },
    );
  }

  async listTelasVermelhas(orgId: string): Promise<ApiResult<TelaVermelha[]>> {
    const res = await this.rawRequest(`${this.orgPath(orgId)}/telas-vermelhas`);
    if (!res.ok) return semAcessoResult<TelaVermelha>(res) ?? previewResult(getPreviewTelasVermelhas(orgId), res.reason);
    const lista = extrairArray<unknown>(res.data, ["telasVermelhas", "telas", "items"]);
    if (!lista) {
      return previewResult(getPreviewTelasVermelhas(orgId), "Resposta sem Telas Vermelhas");
    }
    const telas = lista
      .map((item) => normalizarTelaVermelha(item))
      .filter((item): item is TelaVermelha => item !== null);
    if (lista.length > 0 && telas.length === 0) {
      return previewResult(
        getPreviewTelasVermelhas(orgId),
        "Telas Vermelhas em formato inesperado",
      );
    }
    return liveResult(telas);
  }

  /**
   * `POST /telas-vermelhas/:id/decidir` — Aprovação Humana. Corpo simplificado
   * `{ decisao, justificativa?, aprovadorUserId? }`; o servidor resolve o aprovador Nível 4.
   * Nunca simula a decisão: erros (403 NIVEL_INSUFICIENTE, 409 já decidida…) chegam à UI.
   */
  async decidirTelaVermelha(
    orgId: string,
    telaId: string,
    input: DecidirTelaInput,
  ): Promise<StudioResult<DecisaoTelaResponse>> {
    return this.decidirTela(orgId, telaId, {
      decisao: input.decisao,
      justificativa: input.justificativa,
      ...(input.aprovadorId ? { aprovadorUserId: input.aprovadorId } : {}),
    });
  }

  async listAgentesDinamicos(orgId: string): Promise<ApiResult<AgenteDinamicoRascunho[]>> {
    const res = await this.rawRequest(`${this.orgPath(orgId)}/agentes-dinamicos`);
    const agoraIso = this.now().toISOString();
    if (!res.ok) return previewResult(getPreviewAgentesDinamicos(orgId), res.reason);
    const lista = extrairArray<unknown>(res.data, [
      "agentes",
      "agentesDinamicos",
      "rascunhos",
      "items",
    ]);
    if (!lista) {
      return previewResult(getPreviewAgentesDinamicos(orgId), "Resposta sem agentes dinâmicos");
    }
    const agentes = lista
      .map((item) => normalizarAgenteDinamico(item, orgId, agoraIso))
      .filter((item): item is AgenteDinamicoRascunho => item !== null);
    if (lista.length > 0 && agentes.length === 0) {
      return previewResult(
        getPreviewAgentesDinamicos(orgId),
        "Agentes dinâmicos em formato inesperado",
      );
    }
    return liveResult(agentes);
  }

  /**
   * `POST /arquiteto/propor[?escopo=]` — rascunho sandbox real do arquiteto-agentes (sem simulação local),
   * na camada atual do Studio: Máxima, Modelo Fazenda ou fazenda (exclusivo dela).
   */
  async proporNovoAgente(
    orgId: string,
    input: ProporArquitetoInput,
    escopo?: EscopoRegistro,
  ): Promise<StudioResult<AgenteDinamicoRascunho>> {
    const body = { demanda: input.demanda, solicitante: input.solicitante ?? "Diretoria Executiva" };
    const agoraIso = this.now().toISOString();
    return this.escrita(comEscopo(`${this.orgPath(orgId)}/arquiteto/propor`, escopo), "POST", body, (payload) => {
      const registroRaw = isRecord(payload)
        ? payload.agente ?? payload.agenteDinamico ?? payload.rascunho ?? payload.draft ?? payload
        : null;
      const skillExterna = isRecord(payload) ? payload.skill ?? payload.skillDinamica ?? payload.skillPop : undefined;
      return normalizarAgenteDinamico(registroRaw, orgId, agoraIso, skillExterna);
    });
  }

  // -------------------------------------------------------------------------
  // Máxima Agent Studio
  // -------------------------------------------------------------------------

  private async escrita<T>(
    path: string,
    method: "POST" | "PUT" | "PATCH" | "DELETE",
    body: unknown,
    parse: (data: unknown) => T | null,
    timeoutMs?: number,
  ): Promise<StudioResult<T>> {
    const res = await this.rawRequest(
      path,
      {
        method,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      },
      timeoutMs,
    );
    if (res.ok) {
      const data = parse(res.data);
      if (data === null) {
        return {
          ok: false,
          error: {
            status: res.status,
            code: "RESPOSTA_INVALIDA",
            offline: false,
            mensagem: "O mastra-server respondeu em formato inesperado.",
          },
        };
      }
      return { ok: true, data, source: "live" };
    }
    // Mutações NUNCA caem para dados de preview: o erro real (400/403/409/422/500/offline) vai à UI.
    return { ok: false, error: mapearErroApi(res) };
  }

  private agentesPath(orgId: string, agentId?: string): string {
    return `${this.orgPath(orgId)}/agentes${agentId ? `/${encodeURIComponent(agentId)}` : ""}`;
  }

  private skillsPath(orgId: string, skillName?: string): string {
    return `${this.orgPath(orgId)}/skills${skillName ? `/${encodeURIComponent(skillName)}` : ""}`;
  }

  /** Catálogo efetivo da camada: a Organização (padrão) ou, na Máxima, o Modelo Fazenda. */
  async listAgentes(orgId: string, escopo?: EscopoRegistro): Promise<ApiResult<ListaAgentesEfetivos>> {
    const preview = (): ListaAgentesEfetivos => ({ agentes: getPreviewAgentesEfetivos(orgId), ocultos: [] });
    const res = await this.rawRequest(comEscopo(this.agentesPath(orgId), escopo));
    if (!res.ok) return previewResult(preview(), res.reason);
    const lista = extrairArray<unknown>(res.data, ["agentes", "agents", "items"]);
    if (!lista) return previewResult(preview(), "Resposta sem lista de agentes efetivos");
    const agentes = lista
      .map((item) => normalizarAgenteEfetivo(item))
      .filter((item): item is EffectiveAgent => item !== null);
    if (lista.length > 0 && agentes.length === 0) {
      return previewResult(preview(), "Agentes efetivos em formato inesperado");
    }
    const ocultos = isRecord(res.data) ? (asStringArray(res.data.ocultos) ?? []) : [];
    const ocultosDetalhe = isRecord(res.data) ? normalizarOcultos(res.data.ocultosDetalhe) : undefined;
    const equipe = isRecord(res.data) ? EquipeSchema.safeParse(res.data.equipe) : null;
    return liveResult({
      agentes,
      ocultos,
      ...(ocultosDetalhe ? { ocultosDetalhe } : {}),
      ...(equipe?.success ? { equipe: equipe.data } : {}),
    });
  }

  async getAgente(orgId: string, agentId: string, escopo?: EscopoRegistro): Promise<ApiResult<EffectiveAgent | null>> {
    const preview = () => getPreviewAgentesEfetivos(orgId).find((agente) => agente.id === agentId) ?? null;
    const res = await this.rawRequest(comEscopo(this.agentesPath(orgId, agentId), escopo));
    if (!res.ok) {
      if (res.status === 404 && isRecord(res.body) && res.body.error === "NAO_ENCONTRADO") {
        return { data: null, source: "live", fallbackReason: mapearErroApi(res).mensagem };
      }
      return previewResult(preview(), res.reason);
    }
    const registro = extrairRegistro(res.data, ["agente", "agent"]);
    const agente = normalizarAgenteEfetivo(registro);
    if (!agente) return previewResult(preview(), "Agente efetivo em formato inesperado");
    return liveResult(agente);
  }

  async criarAgente(orgId: string, input: CreateAgentRequest, escopo?: EscopoRegistro): Promise<StudioResult<EffectiveAgent>> {
    return this.escrita(comEscopo(this.agentesPath(orgId), escopo), "POST", input, (data) =>
      normalizarAgenteEfetivo(extrairRegistro(data, ["agente", "agent"])),
    );
  }

  /**
   * `PUT /agentes/:agentId[?escopo=]` — o servidor grava só o que difere da camada de cima.
   * No Modelo Fazenda, `aplicarEmTodas` apaga o ajuste das fazendas nas partes alteradas.
   */
  async atualizarAgente(
    orgId: string,
    agentId: string,
    input: UpdateAgentRequest,
    escopo?: EscopoRegistro,
  ): Promise<StudioResult<EffectiveAgent>> {
    return this.escrita(comEscopo(this.agentesPath(orgId, agentId), escopo), "PUT", input, (data) =>
      normalizarAgenteEfetivo(extrairRegistro(data, ["agente", "agent"])),
    );
  }

  /** `POST /agentes/:agentId/impacto` — prévia de uma mudança no Modelo Fazenda (nada é gravado). */
  async impactoAgente(orgId: string, agentId: string, input: UpdateAgentRequest): Promise<StudioResult<ImpactoModelo>> {
    return this.escrita(comEscopo(`${this.agentesPath(orgId, agentId)}/impacto`, "modelo_fazenda"), "POST", input, (data) => {
      const parsed = ImpactoModeloSchema.safeParse(data);
      return parsed.success ? parsed.data : null;
    });
  }

  /** `POST /agentes/:agentId/voltar-ao-padrao[?escopo=]` — desfaz campos, seções, status ou o ajuste inteiro. */
  async voltarAoPadrao(
    orgId: string,
    agentId: string,
    input: VoltarAoPadraoRequest,
    escopo?: EscopoRegistro,
  ): Promise<StudioResult<EffectiveAgent>> {
    return this.escrita(comEscopo(`${this.agentesPath(orgId, agentId)}/voltar-ao-padrao`, escopo), "POST", input, (data) =>
      normalizarAgenteEfetivo(extrairRegistro(data, ["agente", "agent"])),
    );
  }

  /** `POST /agentes/:agentId/restaurar[?escopo=]` — volta a exibir um agente oculto nesta camada. */
  async restaurarAgente(orgId: string, agentId: string, escopo?: EscopoRegistro): Promise<StudioResult<EffectiveAgent>> {
    return this.escrita(comEscopo(`${this.agentesPath(orgId, agentId)}/restaurar`, escopo), "POST", {}, (data) =>
      normalizarAgenteEfetivo(extrairRegistro(data, ["agente", "agent"])),
    );
  }

  /** `POST /agentes/:agentId/promover` — agente exclusivo da fazenda passa para o Modelo Fazenda. */
  async promoverAgente(orgId: string, agentId: string): Promise<StudioResult<ResultadoPromocao>> {
    return this.escrita(`${this.agentesPath(orgId, agentId)}/promover`, "POST", {}, (data) => {
      if (!isRecord(data)) return null;
      const agente = normalizarAgenteEfetivo(data.agente);
      if (!agente) return null;
      return { agentes: asStringArray(data.agentes) ?? [agentId], pops: asStringArray(data.pops) ?? [], agente };
    });
  }

  async clonarAgente(
    orgId: string,
    agentId: string,
    input: CloneAgentRequest,
    escopo?: EscopoRegistro,
  ): Promise<StudioResult<EffectiveAgent>> {
    return this.escrita(comEscopo(`${this.agentesPath(orgId, agentId)}/clonar`, escopo), "POST", input, (data) =>
      normalizarAgenteEfetivo(extrairRegistro(data, ["agente", "agent"])),
    );
  }

  async apagarAgente(orgId: string, agentId: string, escopo?: EscopoRegistro): Promise<StudioResult<DeleteAgentResult>> {
    return this.escrita(comEscopo(this.agentesPath(orgId, agentId), escopo), "DELETE", undefined, (data) => {
      const registro = isRecord(data) ? data : {};
      const modo = registro.modo === "tombstone" ? "tombstone" : registro.modo === "hard_delete" ? "hard_delete" : null;
      return { agentId: asString(registro.agentId) ?? agentId, modo: modo ?? "hard_delete" };
    });
  }

  async listSkills(orgId: string, escopo?: EscopoRegistro): Promise<ApiResult<SkillCatalogEntry[]>> {
    const res = await this.rawRequest(comEscopo(this.skillsPath(orgId), escopo));
    if (!res.ok) return previewResult(getPreviewSkills(orgId), res.reason);
    const lista = extrairArray<unknown>(res.data, ["skills", "pops", "items"]);
    if (!lista) return previewResult(getPreviewSkills(orgId), "Resposta sem catálogo de POPs");
    const skills = lista
      .map((item) => normalizarSkillEntry(item))
      .filter((item): item is SkillCatalogEntry => item !== null);
    if (lista.length > 0 && skills.length === 0) {
      return previewResult(getPreviewSkills(orgId), "POPs em formato inesperado");
    }
    return liveResult(skills);
  }

  async listSkillVersoes(orgId: string, skillName: string, escopo?: EscopoRegistro): Promise<ApiResult<SkillVersionRecord[]>> {
    const res = await this.rawRequest(comEscopo(`${this.skillsPath(orgId, skillName)}/versoes`, escopo));
    if (!res.ok) return previewResult(getPreviewSkillVersoes(orgId, skillName), res.reason);
    const lista = extrairArray<unknown>(res.data, ["versoes", "versions", "items"]);
    if (!lista) return previewResult(getPreviewSkillVersoes(orgId, skillName), "Resposta sem histórico de versões");
    const versoes = lista
      .map((item) => normalizarSkillVersao(item))
      .filter((item): item is SkillVersionRecord => item !== null)
      .sort((a, b) => b.versao - a.versao);
    return liveResult(versoes);
  }

  async criarSkill(orgId: string, input: UpsertSkillRequest, escopo?: EscopoRegistro): Promise<StudioResult<SkillVersionRecord>> {
    return this.escrita(comEscopo(this.skillsPath(orgId), escopo), "POST", input, (data) =>
      normalizarSkillVersao(extrairRegistro(data, ["versao", "skill"])),
    );
  }

  async atualizarSkill(
    orgId: string,
    skillName: string,
    input: UpsertSkillRequest,
    escopo?: EscopoRegistro,
  ): Promise<StudioResult<SkillVersionRecord>> {
    return this.escrita(comEscopo(this.skillsPath(orgId, skillName), escopo), "PUT", input, (data) =>
      normalizarSkillVersao(extrairRegistro(data, ["versao", "skill"])),
    );
  }

  /** `POST /skills/:skillName/impacto` — prévia de uma nova versão do POP no Modelo Fazenda. */
  async impactoSkill(orgId: string, skillName: string): Promise<StudioResult<ImpactoModelo>> {
    return this.escrita(comEscopo(`${this.skillsPath(orgId, skillName)}/impacto`, "modelo_fazenda"), "POST", {}, (data) => {
      const parsed = ImpactoModeloSchema.safeParse(data);
      return parsed.success ? parsed.data : null;
    });
  }

  async apagarSkill(orgId: string, skillName: string, escopo?: EscopoRegistro): Promise<StudioResult<ResultadoApagarSkill>> {
    return this.escrita(comEscopo(this.skillsPath(orgId, skillName), escopo), "DELETE", undefined, (data) => {
      const registro = isRecord(data) ? data : {};
      return {
        skillName: asString(registro.skillName) ?? skillName,
        versoesAfetadas: asNumber(registro.versoesAfetadas) ?? 0,
      };
    });
  }

  async listPersonas(orgId: string): Promise<ApiResult<PlaygroundPersona[]>> {
    const res = await this.rawRequest(`${this.orgPath(orgId)}/personas`);
    if (!res.ok) return semAcessoResult<PlaygroundPersona>(res) ?? previewResult(getPreviewPersonas(orgId), res.reason);
    const lista = extrairArray<unknown>(res.data, ["personas", "usuarios", "items"]);
    if (!lista) return previewResult(getPreviewPersonas(orgId), "Resposta sem personas");
    const personas = lista
      .map((item) => normalizarPersona(item))
      .filter((item): item is PlaygroundPersona => item !== null);
    if (lista.length > 0 && personas.length === 0) {
      return previewResult(getPreviewPersonas(orgId), "Personas em formato inesperado");
    }
    return liveResult(personas);
  }

  // ---- Conversas do Playground (histórico do operador logado) -------------
  // O dono (`x-operator-id`) é definido pelo proxy server-side; sem dados de preview.
  private conversasPath(orgId: string, conversaId?: string): string {
    const base = `/api/chat/conversas${conversaId ? `/${encodeURIComponent(conversaId)}` : ""}`;
    return `${base}?organizationId=${encodeURIComponent(orgId)}`;
  }

  async listConversasPlayground(orgId: string): Promise<StudioResult<PlaygroundConversaResumo[]>> {
    return this.leitura(this.conversasPath(orgId), (data) => {
      const lista = extrairArray<unknown>(data, ["conversas"]);
      return lista ? lista.filter(ehConversaResumo) : null;
    });
  }

  async getConversaPlayground(orgId: string, conversaId: string): Promise<StudioResult<PlaygroundConversaDetalhe>> {
    return this.leitura(this.conversasPath(orgId, conversaId), (data) =>
      ehConversaResumo(data) && Array.isArray((data as { turnos?: unknown }).turnos) ? (data as PlaygroundConversaDetalhe) : null,
    );
  }

  async renomearConversaPlayground(
    orgId: string,
    conversaId: string,
    titulo: string,
  ): Promise<StudioResult<PlaygroundConversaResumo>> {
    return this.escrita(this.conversasPath(orgId, conversaId), "PATCH", { titulo }, (data) =>
      ehConversaResumo(data) ? data : null,
    );
  }

  async excluirConversaPlayground(orgId: string, conversaId: string): Promise<StudioResult<true>> {
    return this.escrita(this.conversasPath(orgId, conversaId), "DELETE", undefined, () => true as const);
  }

  async simularChat(input: PlaygroundSimulateRequest): Promise<StudioResult<PlaygroundSimulateResponse>> {
    return this.escrita(
      "/api/chat/simulate",
      "POST",
      input,
      (data) => normalizarSimulacao(data, input),
    );
  }

  /**
   * `POST /api/chat/simulate/stream` — Playground ao vivo (NDJSON, um evento por linha).
   *
   * Cada evento válido vai para `onEvent` assim que chega; o resultado vem do evento
   * `final` (fonte da verdade). `error` no stream, stream sem `final` ou falha de rede
   * viram `{ ok: false }`; abortar via `signal` devolve o código {@link CODIGO_EXECUCAO_INTERROMPIDA}.
   * Servidor antigo (404/405) ou resposta que não é NDJSON → cai para `simularChat`.
   */
  async simularChatStream(
    input: PlaygroundSimulateRequest,
    opcoes: { onEvent?: (evento: PlaygroundStreamEvent) => void; signal?: AbortSignal } = {},
  ): Promise<StudioResult<PlaygroundSimulateResponse>> {
    const { onEvent, signal } = opcoes;
    const interrompido = (): StudioResult<PlaygroundSimulateResponse> => ({
      ok: false,
      error: {
        status: null,
        code: CODIGO_EXECUCAO_INTERROMPIDA,
        offline: false,
        mensagem: "Execução interrompida pelo operador.",
      },
    });
    if (signal?.aborted) return interrompido();

    const controller = new AbortController();
    let motivoAbort: "usuario" | "tempo" | null = null;
    const abortar = (motivo: "usuario" | "tempo") => {
      if (motivoAbort) return;
      motivoAbort = motivo;
      controller.abort();
    };
    const onAbortExterno = () => abortar("usuario");
    signal?.addEventListener("abort", onAbortExterno, { once: true });
    // Até os cabeçalhos: mesmo teto das demais chamadas. Depois: inatividade (o servidor manda `ping`).
    let timer: ReturnType<typeof setTimeout> = setTimeout(() => abortar("tempo"), this.timeoutMs);
    const rearmar = () => {
      clearTimeout(timer);
      timer = setTimeout(() => abortar("tempo"), this.timeoutMs);
    };
    const falhaRede = (erro: unknown): StudioResult<PlaygroundSimulateResponse> => {
      if (motivoAbort === "usuario") return interrompido();
      const reason =
        motivoAbort === "tempo" ? "Tempo esgotado aguardando o mastra-server" : formatarErro(erro);
      return { ok: false, error: mapearErroApi({ reason, status: null, body: null }) };
    };

    try {
      const headers: Record<string, string> = {
        Accept: `${PLAYGROUND_STREAM_CONTENT_TYPE}, application/json`,
        "Content-Type": "application/json",
      };
      if (this.adminToken) headers["Authorization"] = `Bearer ${this.adminToken}`;
      let response: Response;
      try {
        response = await this.fetchImpl(`${this.baseUrl}/api/chat/simulate/stream`, {
          method: "POST",
          headers,
          body: JSON.stringify(input),
          cache: "no-store",
          signal: controller.signal,
        });
      } catch (erro) {
        return falhaRede(erro);
      }

      if (!response.ok) {
        // Servidor sem a rota de streaming (versão anterior): usa o endpoint clássico.
        if (response.status === 404 || response.status === 405) {
          await response.body?.cancel().catch(() => undefined);
          return motivoAbort === "usuario" ? interrompido() : await this.simularChat(input);
        }
        return { ok: false, error: mapearErroApi(await this.falhaHttp(response)) };
      }

      const tipo = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
      const ehStream = tipo === PLAYGROUND_STREAM_CONTENT_TYPE || tipo === "text/event-stream";
      if (!ehStream || !response.body) {
        // Servidor respondeu o JSON completo (sem streaming): aproveita se for um Raio-X válido.
        let data: unknown = null;
        try {
          data = (await response.json()) as unknown;
        } catch {
          data = null;
        }
        const normalizada = data === null ? null : normalizarSimulacao(data, input);
        if (normalizada) return { ok: true, data: normalizada, source: "live" };
        return motivoAbort === "usuario" ? interrompido() : await this.simularChat(input);
      }

      rearmar();
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let resto = "";
      let final: PlaygroundSimulateResponse | null = null;
      let erroStream: { code: string; message: string } | null = null;
      const processar = (linhas: string[]) => {
        for (const linha of linhas) {
          const evento = interpretarLinhaStream(linha);
          if (!evento) continue;
          if (evento.type === "final") {
            final = normalizarSimulacao(evento.response, input) ?? evento.response;
          } else if (evento.type === "error") {
            erroStream = { code: evento.code, message: evento.message };
          }
          try {
            onEvent?.(evento);
          } catch {
            // erro no consumidor não derruba a leitura do stream
          }
        }
      };
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          rearmar();
          const partes = separarLinhasNdjson(resto, decoder.decode(value, { stream: true }));
          resto = partes.resto;
          processar(partes.linhas);
        }
        const ultimas = separarLinhasNdjson(resto, `${decoder.decode()}\n`);
        processar(ultimas.linhas);
      } catch (erro) {
        if (final) return { ok: true, data: final, source: "live" };
        return falhaRede(erro);
      } finally {
        reader.releaseLock?.();
      }

      if (final) return { ok: true, data: final, source: "live" };
      const erroFinal = erroStream as { code: string; message: string } | null;
      if (erroFinal) {
        return {
          ok: false,
          error: { status: response.status, code: erroFinal.code, offline: false, mensagem: erroFinal.message },
        };
      }
      if (motivoAbort === "usuario") return interrompido();
      return {
        ok: false,
        error: {
          status: response.status,
          code: "STREAM_INCOMPLETO",
          offline: false,
          mensagem: "A conexão com o mastra-server terminou antes da resposta final.",
        },
      };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbortExterno);
    }
  }

  /** `POST /telas-vermelhas/:id/decidir` com corpo simplificado (servidor resolve o Nível 4). */
  async decidirTela(
    orgId: string,
    telaId: string,
    input: DecidirTelaSimplificadaInput,
  ): Promise<StudioResult<DecisaoTelaResponse>> {
    const body: Record<string, unknown> = { decisao: input.decisao };
    const justificativa = input.justificativa?.trim() ?? "";
    if (justificativa) body.justificativa = justificativa;
    if (input.aprovadorUserId) body.aprovadorUserId = input.aprovadorUserId;
    const agoraIso = this.now().toISOString();
    return this.escrita<DecisaoTelaResponse>(
      `${this.orgPath(orgId)}/telas-vermelhas/${encodeURIComponent(telaId)}/decidir`,
      "POST",
      body,
      (data) => extrairDecisaoTela(data, telaId, input.decisao, justificativa, agoraIso),
    );
  }

  // -------------------------------------------------------------------------
  // API de Administração completa (migration 0003)
  // Leituras novas devolvem `StudioResult`: sem dados de demonstração, o erro real
  // (offline, 404 de endpoint ainda não publicado, 403…) é exibido via ErrorAlert.
  // -------------------------------------------------------------------------

  private async leitura<T>(path: string, parse: (data: unknown) => T | null, timeoutMs?: number): Promise<StudioResult<T>> {
    const res = await this.rawRequest(path, undefined, timeoutMs);
    if (!res.ok) return { ok: false, error: mapearErroApi(res, "leitura") };
    const data = parse(res.data);
    if (data === null) {
      return {
        ok: false,
        error: {
          status: res.status,
          code: "RESPOSTA_INVALIDA",
          offline: false,
          mensagem: "O mastra-server respondeu em formato inesperado.",
        },
      };
    }
    return { ok: true, data, source: "live" };
  }

  /**
   * Mutação tolerante: o sucesso HTTP é a verdade (a UI recarrega a lista em seguida);
   * `data` é `null` quando o corpo não traz o registro no formato esperado.
   * Nunca simula sucesso: qualquer falha volta como `{ ok: false, error }`.
   */
  private async mutacao<T>(
    path: string,
    method: "POST" | "PUT" | "PATCH" | "DELETE",
    body: unknown,
    parse: (data: unknown) => T | null,
  ): Promise<StudioResult<T | null>> {
    const res = await this.rawRequest(path, {
      method,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    if (!res.ok) return { ok: false, error: mapearErroApi(res) };
    return { ok: true, data: parse(res.data), source: "live" };
  }

  private listaNormalizada<T>(chaves: readonly string[], normalizar: (item: unknown) => T | null) {
    return (data: unknown): T[] | null => {
      const lista = listaDe(data, chaves);
      if (!lista) return null;
      const itens = mapearLista(lista, normalizar);
      return lista.length > 0 && itens.length === 0 ? null : itens;
    };
  }

  // Unidades ------------------------------------------------------------------

  criarUnidade(orgId: string, input: { nome: string; tipo: Unidade["tipo"] }): Promise<StudioResult<Unidade | null>> {
    return this.mutacao(`${this.orgPath(orgId)}/unidades`, "POST", { nome: input.nome.trim(), tipo: input.tipo }, (data) =>
      normalizarUnidade(registroDe(data, ["unidade"])),
    );
  }

  // Usuários & Papéis ---------------------------------------------------------

  /** `GET /organizacoes/:orgId/usuarios` → `{ usuarios: UsuarioComPapeis[] }`. */
  listUsuarios(orgId: string): Promise<StudioResult<UsuarioComPapeis[]>> {
    return this.leitura(
      `${this.orgPath(orgId)}/usuarios`,
      this.listaNormalizada(["usuarios", "users", "items"], normalizarUsuarioComPapeis),
    );
  }

  criarUsuario(orgId: string, input: CreateUsuarioRequest): Promise<StudioResult<UsuarioResponse | null>> {
    const body: Record<string, unknown> = { nome: input.nome.trim(), telefoneWhatsapp: input.telefoneWhatsapp.trim() };
    const email = typeof input.email === "string" ? input.email.trim() : "";
    if (email) body.email = email;
    if (input.ativo !== undefined) body.ativo = input.ativo;
    return this.mutacao(`${this.orgPath(orgId)}/usuarios`, "POST", body, (data) =>
      normalizarUsuario(registroDe(data, ["usuario", "user"])),
    );
  }

  atualizarUsuario(
    orgId: string,
    userId: string,
    input: UpdateUsuarioRequest,
  ): Promise<StudioResult<UsuarioResponse | null>> {
    return this.mutacao(
      `${this.orgPath(orgId)}/usuarios/${encodeURIComponent(userId)}`,
      "PUT",
      input,
      (data) => normalizarUsuario(registroDe(data, ["usuario", "user"])),
    );
  }

  /** `GET /organizacoes/:orgId/papeis` → `{ papeis }`. */
  listPapeis(orgId: string): Promise<StudioResult<PapelResponse[]>> {
    return this.leitura(`${this.orgPath(orgId)}/papeis`, this.listaNormalizada(["papeis", "roles", "items"], normalizarPapel));
  }

  criarPapel(orgId: string, input: CreatePapelRequest): Promise<StudioResult<PapelResponse | null>> {
    const body: Record<string, unknown> = { nome: input.nome.trim(), nivelPermissao: input.nivelPermissao };
    if (input.unidadeIds && input.unidadeIds.length > 0) body.unidadeIds = input.unidadeIds;
    if (input.centroCustoIds && input.centroCustoIds.length > 0) body.centroCustoIds = input.centroCustoIds;
    return this.mutacao(`${this.orgPath(orgId)}/papeis`, "POST", body, (data) =>
      normalizarPapel(registroDe(data, ["papel", "role"])),
    );
  }

  atribuirPapel(orgId: string, userId: string, papelId: string): Promise<StudioResult<null>> {
    const body: AtribuirPapelRequest = { papelId };
    return this.mutacao(`${this.orgPath(orgId)}/usuarios/${encodeURIComponent(userId)}/papeis`, "POST", body, () => null);
  }

  revogarPapel(orgId: string, userId: string, papelId: string): Promise<StudioResult<null>> {
    return this.mutacao(
      `${this.orgPath(orgId)}/usuarios/${encodeURIComponent(userId)}/papeis/${encodeURIComponent(papelId)}`,
      "DELETE",
      undefined,
      () => null,
    );
  }

  // Carteiras ---------------------------------------------------------------

  /** `GET /organizacoes/:orgId/carteiras` → `{ carteiras: CarteiraDetalhada[] }` (orgId = interna). */
  listCarteirasDetalhadas(orgId: string): Promise<StudioResult<CarteiraDetalhada[]>> {
    return this.leitura(
      `${this.orgPath(orgId)}/carteiras`,
      this.listaNormalizada(["carteiras", "carteira", "items"], normalizarCarteiraDetalhada),
    );
  }

  criarCarteira(orgId: string, input: CreateCarteiraRequest): Promise<StudioResult<CarteiraDetalhada | null>> {
    return this.mutacao(`${this.orgPath(orgId)}/carteiras`, "POST", input, (data) =>
      normalizarCarteiraDetalhada(registroDe(data, ["carteira"])),
    );
  }

  removerCarteira(orgId: string, carteiraId: string): Promise<StudioResult<null>> {
    return this.mutacao(`${this.orgPath(orgId)}/carteiras/${encodeURIComponent(carteiraId)}`, "DELETE", undefined, () => null);
  }

  // Grupos WhatsApp e Sessões WAHA -----------------------------------------------

  listGrupos(orgId: string): Promise<StudioResult<GrupoWhatsappView[]>> {
    return this.leitura(
      `${this.orgPath(orgId)}/grupos`,
      this.listaNormalizada(["grupos", "groups", "items"], normalizarGrupoWhatsapp),
    );
  }

  criarGrupo(orgId: string, input: NovoGrupoWhatsappInput): Promise<StudioResult<GrupoWhatsappView | null>> {
    const body: Record<string, unknown> = {
      wahaGroupId: input.wahaGroupId.trim(),
      nome: input.nome.trim(),
      sessionId: input.sessionId,
    };
    if (input.unidadeId) body.unidadeId = input.unidadeId;
    return this.mutacao(`${this.orgPath(orgId)}/grupos`, "POST", body, (data) =>
      normalizarGrupoWhatsapp(registroDe(data, ["grupo", "group"])),
    );
  }

  removerGrupo(orgId: string, grupoId: string): Promise<StudioResult<null>> {
    return this.mutacao(`${this.orgPath(orgId)}/grupos/${encodeURIComponent(grupoId)}`, "DELETE", undefined, () => null);
  }

  criarSessaoWaha(orgId: string, input: CreateSessaoWahaRequest): Promise<StudioResult<WahaSession | null>> {
    const body = { sessionName: input.sessionName.trim(), riskProfile: input.riskProfile };
    return this.mutacao(`${this.orgPath(orgId)}/sessoes-waha`, "POST", body, (data) =>
      normalizarSessaoWaha(registroDe(data, ["sessao", "session"]), orgId, 0),
    );
  }

  // Concessões de Ferramenta -------------------------------------------------------

  /** `PUT /concessoes/:id` — `secret` só segue quando preenchido (rotação write-only). */
  atualizarConcessao(
    orgId: string,
    concessaoId: string,
    input: UpdateConcessaoRequest,
  ): Promise<StudioResult<ConcessaoFerramentaView | null>> {
    const body: Record<string, unknown> = {};
    for (const [chave, valor] of Object.entries(input)) {
      if (valor === undefined) continue;
      if (chave === "secret" && (typeof valor !== "string" || valor.trim().length === 0)) continue;
      body[chave] = valor;
    }
    return this.mutacao(
      `${this.orgPath(orgId)}/concessoes/${encodeURIComponent(concessaoId)}`,
      "PUT",
      body,
      (data) => normalizarConcessao(registroDe(data, ["concessao", "grant"])),
    );
  }

  apagarConcessao(orgId: string, concessaoId: string): Promise<StudioResult<null>> {
    return this.mutacao(`${this.orgPath(orgId)}/concessoes/${encodeURIComponent(concessaoId)}`, "DELETE", undefined, () => null);
  }

  testarConcessao(orgId: string, concessaoId: string): Promise<StudioResult<TestarConexaoResponse>> {
    const agoraIso = this.now().toISOString();
    return this.escrita(
      `${this.orgPath(orgId)}/concessoes/${encodeURIComponent(concessaoId)}/testar`,
      "POST",
      undefined,
      (data) => normalizarTesteConexao(data, agoraIso),
    );
  }

  iniciarOAuthConcessao(
    orgId: string,
    concessaoId: string,
    input: McpOAuthStartRequest,
  ): Promise<StudioResult<McpOAuthStartResponse>> {
    return this.escrita(
      `${this.orgPath(orgId)}/concessoes/${encodeURIComponent(concessaoId)}/oauth/start`,
      "POST",
      input,
      (data) => {
        if (!isRecord(data) || typeof data.authorizeUrl !== "string" || !isRecord(data.discovered)) return null;
        return data as unknown as McpOAuthStartResponse;
      },
    );
  }

  desconectarOAuthConcessao(orgId: string, concessaoId: string): Promise<StudioResult<ConcessaoFerramentaView | null>> {
    return this.mutacao(
      `${this.orgPath(orgId)}/concessoes/${encodeURIComponent(concessaoId)}/oauth/disconnect`,
      "POST",
      undefined,
      (data) => normalizarConcessao(registroDe(data, ["concessao", "grant"])),
    );
  }

  // Central de IA (ADR-0014) -----------------------------------------------------------
  // Só Nível 4 da Máxima. As respostas passam pelos schemas de `@maxima/shared-types`;
  // nenhuma traz chave (só `hasKey`/`keyHint`).

  private iaConexaoPath(conexaoId: string): string {
    return `/api/admin/ia/conexoes/${encodeURIComponent(conexaoId)}`;
  }

  getCentralIa(): Promise<StudioResult<CentralIaResponse>> {
    return this.leitura("/api/admin/ia", (data) => {
      const parsed = CentralIaResponseSchema.safeParse(data);
      return parsed.success ? parsed.data : null;
    });
  }

  /** Cria a conexão e já devolve o primeiro teste. A chave é só de escrita. */
  criarConexaoIa(input: CreateConexaoIaRequest): Promise<StudioResult<SalvarConexaoIaResponse>> {
    return this.escrita("/api/admin/ia/conexoes", "POST", input, (data) => {
      const parsed = SalvarConexaoIaResponseSchema.safeParse(data);
      return parsed.success ? parsed.data : null;
    });
  }

  /** Muda nome, endpoint, situação ou chave (só quando enviada). Chave ou endpoint novos são testados na hora. */
  atualizarConexaoIa(conexaoId: string, patch: UpdateConexaoIaRequest): Promise<StudioResult<SalvarConexaoIaResponse>> {
    return this.escrita(this.iaConexaoPath(conexaoId), "PUT", patch, (data) => {
      const parsed = SalvarConexaoIaResponseSchema.safeParse(data);
      return parsed.success ? parsed.data : null;
    });
  }

  removerConexaoIa(conexaoId: string): Promise<StudioResult<null>> {
    return this.mutacao(this.iaConexaoPath(conexaoId), "DELETE", undefined, () => null);
  }

  testarConexaoIa(conexaoId: string): Promise<StudioResult<TestarConexaoIaResponse>> {
    return this.escrita(`${this.iaConexaoPath(conexaoId)}/testar`, "POST", undefined, (data) => {
      const parsed = TestarConexaoIaResponseSchema.safeParse(data);
      return parsed.success ? parsed.data : null;
    });
  }

  /** Principal e reserva de uma Função de IA. O servidor recusa Executor e Auditor da mesma família. */
  atualizarIaFuncao(funcao: IaFuncao, input: UpdateIaFuncaoRequest): Promise<StudioResult<IaFuncaoEstado>> {
    return this.escrita(`/api/admin/ia/funcoes/${encodeURIComponent(funcao)}`, "PUT", input, (data) => {
      const parsed = IaFuncaoEstadoSchema.safeParse(data);
      return parsed.success ? parsed.data : null;
    });
  }

  /** Uma chamada mínima pela cadeia da função (principal → reserva → variável do servidor). */
  testarIaFuncao(funcao: IaFuncao): Promise<StudioResult<TestarIaFuncaoResponse>> {
    return this.escrita(`/api/admin/ia/funcoes/${encodeURIComponent(funcao)}/testar`, "POST", undefined, (data) => {
      const parsed = TestarIaFuncaoResponseSchema.safeParse(data);
      return parsed.success ? parsed.data : null;
    });
  }

  /** Modelos das conexões ativas para o seletor do Studio e o que o "Padrão da plataforma" usa agora. */
  getStudioModelos(orgId: string): Promise<StudioResult<StudioModelosResponse>> {
    return this.leitura(`${this.orgPath(orgId)}/studio/modelos`, (data) => {
      const parsed = StudioModelosResponseSchema.safeParse(data);
      return parsed.success ? parsed.data : null;
    });
  }

  // Rotinas (agendamentos) ------------------------------------------------------

  listAgendamentos(orgId: string): Promise<StudioResult<AgendamentoResponse[]>> {
    return this.leitura(
      `${this.orgPath(orgId)}/agendamentos`,
      this.listaNormalizada(["agendamentos", "rotinas", "items"], normalizarAgendamento),
    );
  }

  criarAgendamento(orgId: string, input: CreateAgendamentoRequest): Promise<StudioResult<AgendamentoResponse | null>> {
    const body: Record<string, unknown> = {
      agentId: input.agentId,
      cronExpr: input.cronExpr.trim(),
      timezone: input.timezone ?? "America/Sao_Paulo",
    };
    if (input.sopId) body.sopId = input.sopId;
    if (input.payload) body.payload = input.payload;
    if (input.ativo !== undefined) body.ativo = input.ativo;
    return this.mutacao(`${this.orgPath(orgId)}/agendamentos`, "POST", body, (data) =>
      normalizarAgendamento(registroDe(data, ["agendamento", "rotina"])),
    );
  }

  atualizarAgendamento(
    orgId: string,
    agendamentoId: string,
    input: UpdateAgendamentoRequest,
  ): Promise<StudioResult<AgendamentoResponse | null>> {
    return this.mutacao(
      `${this.orgPath(orgId)}/agendamentos/${encodeURIComponent(agendamentoId)}`,
      "PUT",
      input,
      (data) => normalizarAgendamento(registroDe(data, ["agendamento", "rotina"])),
    );
  }

  apagarAgendamento(orgId: string, agendamentoId: string): Promise<StudioResult<null>> {
    return this.mutacao(
      `${this.orgPath(orgId)}/agendamentos/${encodeURIComponent(agendamentoId)}`,
      "DELETE",
      undefined,
      () => null,
    );
  }

  /** Bloquear não pede versão; liberar e simular levam a versão da prévia vista. */
  mudarModoEnvioAgendamento(
    orgId: string,
    agendamentoId: string,
    pedido: PedidoModoEnvio,
  ): Promise<StudioResult<AgendamentoResponse | null>> {
    return this.mutacao(
      `${this.orgPath(orgId)}/agendamentos/${encodeURIComponent(agendamentoId)}/modo-envio`,
      "PUT",
      pedido,
      (data) => normalizarAgendamento(registroDe(data, ["agendamento", "rotina"])),
    );
  }

  /** Monta as mensagens sem enviar. O texto só existe nesta resposta: não guarde em cache nem em log. */
  previaAgendamento(orgId: string, agendamentoId: string): Promise<StudioResult<PreviaAgendamentoResponse>> {
    return this.rodarRotina(orgId, agendamentoId, "previa", normalizarPrevia);
  }

  /** Percorre o caminho inteiro com envio falso e devolve só contagens. */
  simularAgendamento(orgId: string, agendamentoId: string): Promise<StudioResult<SimularAgendamentoResponse>> {
    return this.rodarRotina(orgId, agendamentoId, "simular", normalizarSimulacaoRotina);
  }

  /** Execução imediata: envia de verdade (pode levar minutos). */
  executarAgendamento(
    orgId: string,
    agendamento: AgendamentoResponse,
  ): Promise<StudioResult<ExecutarAgendamentoResponse>> {
    const agoraIso = this.now().toISOString();
    const pedido: ExecutarAgendamentoRequest = { versao: agendamento.versao };
    return this.rodarRotina(orgId, agendamento.id, "executar", (data) => normalizarExecucao(data, agendamento, agoraIso), pedido);
  }

  private rodarRotina<T>(
    orgId: string,
    agendamentoId: string,
    acao: "previa" | "simular" | "executar",
    parse: (data: unknown) => T | null,
    pedido?: ExecutarAgendamentoRequest,
  ): Promise<StudioResult<T>> {
    const path = `${this.orgPath(orgId)}/agendamentos/${encodeURIComponent(agendamentoId)}/${acao}`;
    return this.escrita(path, "POST", pedido, parse, this.timeoutRotinaMs);
  }

  // Auditoria ----------------------------------------------------------------------

  /** `GET /audit-logs?limit=&eventType=&agentId=&q=` (filtros aplicados no servidor). */
  listAuditLogs(orgId: string, filtro: AuditLogFiltro = {}): Promise<StudioResult<AuditLogView[]>> {
    const params = new URLSearchParams();
    if (filtro.limit !== undefined) params.set("limit", String(filtro.limit));
    if (filtro.eventType) params.set("eventType", filtro.eventType);
    if (filtro.agentId) params.set("agentId", filtro.agentId);
    if (filtro.q && filtro.q.trim()) params.set("q", filtro.q.trim());
    const query = params.toString();
    return this.leitura(
      `${this.orgPath(orgId)}/audit-logs${query ? `?${query}` : ""}`,
      this.listaNormalizada(["auditLogs", "logs", "items"], normalizarAuditLog),
    );
  }

  getMetricasAuditoria(orgId: string): Promise<StudioResult<MetricasAuditoriaResponse>> {
    const agoraIso = this.now().toISOString();
    return this.leitura(`${this.orgPath(orgId)}/metricas-auditoria`, (data) => normalizarMetricasAuditoria(data, agoraIso));
  }

  // -------------------------------------------------------------------------
  // CRUD completo (migration 0004): edição e exclusão de estrutura e canal.
  // Como as demais mutações, nunca simulam sucesso: offline/preview, 404, 409
  // CONFLITO e 422 ORGANIZACAO_INTERNA_PROTEGIDA chegam à UI com a `mensagem` real.
  // -------------------------------------------------------------------------

  /** `PUT /organizacoes/:orgId` — `parametrosMetodologia` substitui o objeto inteiro. */
  atualizarOrganizacao(orgId: string, input: UpdateOrganizacaoRequest): Promise<StudioResult<Organizacao | null>> {
    return this.mutacao(this.orgPath(orgId), "PUT", corpoPatch(input), (data) => {
      const registro = registroDe(data, ["organizacao", "organization"]);
      return registro ? normalizarOrganizacao(registro, 0) : null;
    });
  }

  /** `DELETE /organizacoes/:orgId` — só Organizações cliente sem histórico; devolve a cascata removida. */
  excluirOrganizacao(orgId: string): Promise<StudioResult<ResultadoExcluirOrganizacao | null>> {
    return this.mutacao(this.orgPath(orgId), "DELETE", undefined, (data) => normalizarExclusaoOrganizacao(data, orgId));
  }

  private unidadePath(orgId: string, unidadeId: string): string {
    return `${this.orgPath(orgId)}/unidades/${encodeURIComponent(unidadeId)}`;
  }

  atualizarUnidade(orgId: string, unidadeId: string, input: UpdateUnidadeRequest): Promise<StudioResult<Unidade | null>> {
    return this.mutacao(this.unidadePath(orgId, unidadeId), "PUT", corpoPatch(input), (data) =>
      normalizarUnidade(registroDe(data, ["unidade"])),
    );
  }

  /** 409 CONFLITO quando a Unidade ainda é referenciada por grupo WhatsApp ou escopo de Papel. */
  excluirUnidade(orgId: string, unidadeId: string): Promise<StudioResult<null>> {
    return this.mutacao(this.unidadePath(orgId, unidadeId), "DELETE", undefined, () => null);
  }

  /** Remove o Usuário junto com seus Papéis atribuídos e Carteiras. */
  excluirUsuario(orgId: string, userId: string): Promise<StudioResult<null>> {
    return this.mutacao(`${this.orgPath(orgId)}/usuarios/${encodeURIComponent(userId)}`, "DELETE", undefined, () => null);
  }

  private papelPath(orgId: string, papelId: string): string {
    return `${this.orgPath(orgId)}/papeis/${encodeURIComponent(papelId)}`;
  }

  /** `unidadeIds`/`centroCustoIds` substituem a lista inteira; omitidos, ficam como estão. */
  atualizarPapel(orgId: string, papelId: string, input: UpdatePapelRequest): Promise<StudioResult<PapelResponse | null>> {
    return this.mutacao(this.papelPath(orgId, papelId), "PUT", corpoPatch(input), (data) =>
      normalizarPapel(registroDe(data, ["papel", "role"])),
    );
  }

  /** Remove o Papel e o desatribui de todos os Usuários. */
  excluirPapel(orgId: string, papelId: string): Promise<StudioResult<null>> {
    return this.mutacao(this.papelPath(orgId, papelId), "DELETE", undefined, () => null);
  }

  /** `PUT /carteiras/:carteiraId` — muda só o Nível de Permissão (orgId = interna). */
  atualizarCarteira(
    orgId: string,
    carteiraId: string,
    nivelPermissao: NivelPermissao,
  ): Promise<StudioResult<CarteiraDetalhada | null>> {
    const body: UpdateCarteiraRequest = { nivelPermissao };
    return this.mutacao(`${this.orgPath(orgId)}/carteiras/${encodeURIComponent(carteiraId)}`, "PUT", body, (data) =>
      normalizarCarteiraDetalhada(registroDe(data, ["carteira"])),
    );
  }

  /** `PUT /grupos/:grupoId` — `unidadeId: null` vincula o grupo à Organização inteira. */
  atualizarGrupoWhatsapp(
    orgId: string,
    grupoId: string,
    input: UpdateGrupoWhatsappRequest,
  ): Promise<StudioResult<GrupoWhatsappView | null>> {
    return this.mutacao(`${this.orgPath(orgId)}/grupos/${encodeURIComponent(grupoId)}`, "PUT", corpoPatch(input), (data) =>
      normalizarGrupoWhatsapp(registroDe(data, ["grupo", "group"])),
    );
  }

  private sessaoWahaPath(orgId: string, sessionName: string): string {
    return `${this.orgPath(orgId)}/sessoes-waha/${encodeURIComponent(sessionName)}`;
  }

  /** `PUT /sessoes-waha/:sessionName` — responde a sessão + `registradoNoCanal`. */
  atualizarSessaoWaha(
    orgId: string,
    sessionName: string,
    input: UpdateSessaoWahaRequest,
  ): Promise<StudioResult<SessaoWahaAtualizada | null>> {
    return this.mutacao(this.sessaoWahaPath(orgId, sessionName), "PUT", corpoPatch(input), (data) => {
      const registro = registroDe(data, ["sessao", "session"]);
      const sessao = normalizarSessaoWaha(registro, orgId, 0);
      if (!sessao) return null;
      const raiz = isRecord(data) ? data : {};
      return { ...sessao, registradoNoCanal: asBoolean(raiz.registradoNoCanal) ?? asBoolean(registro?.registradoNoCanal) ?? null };
    });
  }

  /** 409 CONFLITO quando a sessão ainda atende grupos WhatsApp. */
  excluirSessaoWaha(orgId: string, sessionName: string): Promise<StudioResult<null>> {
    return this.mutacao(this.sessaoWahaPath(orgId, sessionName), "DELETE", undefined, () => null);
  }

  // -------------------------------------------------------------------------
  // Número da Máxima e Grupos de Área (ADR-0015)
  // Leituras e escritas devolvem `StudioResult`: sem dados de demonstração; 403
  // (NIVEL_INSUFICIENTE / NAO_AUTORIZADO), 404, 409 e 422 chegam à UI com a mensagem do servidor.
  // -------------------------------------------------------------------------
  private gruposAreaPath(orgId: string, grupoId?: string): string {
    return `${this.orgPath(orgId)}/whatsapp/grupos${grupoId ? `/${encodeURIComponent(grupoId)}` : ""}`;
  }

  /** `GET /whatsapp/visao-geral` — número, grupos visíveis ao operador, aguardando, kits e permissões. */
  getWhatsappVisaoGeral(): Promise<StudioResult<GruposWhatsappVisaoGeral>> {
    return this.leitura("/api/admin/whatsapp/visao-geral", (data) =>
      normalizarVisaoGeral(registroDe(data, ["visaoGeral"])),
    );
  }

  /** `GET /whatsapp/numero` — situação ao vivo do Número da Máxima (banner global). */
  getNumeroMaxima(): Promise<StudioResult<NumeroMaxima>> {
    return this.leitura("/api/admin/whatsapp/numero", (data) => normalizarNumeroMaxima(registroDe(data, ["numero"])));
  }

  /** `PUT /whatsapp/numero/perfil` — nome (2 a 25) e foto por URL do perfil do número (Nível 4). */
  atualizarPerfilNumero(input: PerfilNumeroRequest): Promise<StudioResult<NumeroMaxima>> {
    const fotoUrl = input.fotoUrl?.trim();
    const body: PerfilNumeroRequest = { nome: input.nome.trim(), ...(fotoUrl ? { fotoUrl } : {}) };
    return this.escrita("/api/admin/whatsapp/numero/perfil", "PUT", body, (data) =>
      normalizarNumeroMaxima(registroDe(data, ["numero"])),
    );
  }

  /** `POST /whatsapp/numero/registrar` — registra a sessão do número na Organização interna (Nível 4). */
  registrarNumeroMaxima(): Promise<StudioResult<NumeroMaxima>> {
    return this.escrita("/api/admin/whatsapp/numero/registrar", "POST", undefined, (data) =>
      normalizarNumeroMaxima(registroDe(data, ["numero"])),
    );
  }

  /** `PUT /whatsapp/grupos/:wahaGroupId` — configura (ou reconfigura) um Grupo de Área. */
  configurarGrupoArea(wahaGroupId: string, input: GrupoAreaConfigRequest): Promise<StudioResult<GrupoAreaResumo>> {
    return this.escrita(`/api/admin/whatsapp/grupos/${encodeURIComponent(wahaGroupId)}`, "PUT", input, (data) =>
      normalizarGrupoArea(registroDe(data, ["grupo"])),
    );
  }

  /** `GET /organizacoes/:orgId/whatsapp/grupos` → `{ grupos }`. */
  listGruposArea(orgId: string): Promise<StudioResult<GrupoAreaResumo[]>> {
    return this.leitura(this.gruposAreaPath(orgId), this.listaNormalizada(["grupos", "items"], normalizarGrupoArea));
  }

  /** `GET /organizacoes/:orgId/whatsapp/grupos/:grupoId` — grupo, participantes e conversa. */
  getGrupoArea(orgId: string, grupoId: string): Promise<StudioResult<GrupoAreaDetalhe>> {
    return this.leitura(this.gruposAreaPath(orgId, grupoId), (data) =>
      normalizarDetalheGrupo(registroDe(data, ["detalhe"])),
    );
  }

  /** `POST …/grupos/:grupoId/sincronizar` — relê os participantes no WhatsApp. */
  sincronizarGrupoArea(orgId: string, grupoId: string): Promise<StudioResult<GrupoAreaDetalhe>> {
    return this.escrita(`${this.gruposAreaPath(orgId, grupoId)}/sincronizar`, "POST", undefined, (data) =>
      normalizarDetalheGrupo(registroDe(data, ["detalhe"])),
    );
  }

  /** `PATCH …/grupos/:grupoId` — pausa/retoma o Max (`ativo`) ou renomeia na plataforma. */
  atualizarGrupoArea(
    orgId: string,
    grupoId: string,
    input: AtualizarGrupoAreaRequest,
  ): Promise<StudioResult<GrupoAreaResumo>> {
    return this.escrita(this.gruposAreaPath(orgId, grupoId), "PATCH", input, (data) =>
      normalizarGrupoArea(registroDe(data, ["grupo"])),
    );
  }

  /** `DELETE …/grupos/:grupoId` — tira a configuração: o Max se cala e o grupo continua no WhatsApp. */
  removerConfiguracaoGrupo(orgId: string, grupoId: string): Promise<StudioResult<null>> {
    return this.mutacao(this.gruposAreaPath(orgId, grupoId), "DELETE", undefined, () => null);
  }

  /** `POST …/grupos/:grupoId/membros` — 409 quando o Número da Máxima não é administrador. */
  atualizarMembrosGrupo(
    orgId: string,
    grupoId: string,
    input: { adicionar: string[]; remover: string[] },
  ): Promise<StudioResult<AtualizarMembrosResultado>> {
    return this.escrita(
      `${this.gruposAreaPath(orgId, grupoId)}/membros`,
      "POST",
      { adicionar: input.adicionar, remover: input.remover },
      (data) => normalizarResultadoMembros(registroDe(data, ["resultado"])),
    );
  }

  /** `GET …/grupos/:grupoId/convite` → `{ conviteUrl }`. */
  getConviteGrupo(orgId: string, grupoId: string): Promise<StudioResult<string>> {
    return this.leitura(`${this.gruposAreaPath(orgId, grupoId)}/convite`, (data) => {
      const registro = registroDe(data, ["convite"]);
      return asString(registro?.conviteUrl) ?? null;
    });
  }

  /** `GET /organizacoes/:orgId/whatsapp/areas` — Áreas (Diretores) que um grupo pode atender. */
  listAreasGrupo(orgId: string): Promise<StudioResult<AreaGrupo[]>> {
    return this.leitura(
      `${this.orgPath(orgId)}/whatsapp/areas`,
      this.listaNormalizada(["areas", "items"], normalizarAreaGrupo),
    );
  }

  /** `GET /organizacoes/:orgId/whatsapp/kit/sugestao[?unidadeId=]` — kit sugerido de grupos. */
  getSugestaoKit(orgId: string, unidadeId?: string | null): Promise<StudioResult<SugestaoKit>> {
    const query = unidadeId ? `?unidadeId=${encodeURIComponent(unidadeId)}` : "";
    return this.leitura(`${this.orgPath(orgId)}/whatsapp/kit/sugestao${query}`, (data) =>
      normalizarSugestaoKit(registroDe(data, ["sugestao"])),
    );
  }

  /** `POST /organizacoes/:orgId/whatsapp/kits` — começa a criar os grupos em segundo plano (201). */
  criarKitWhatsapp(orgId: string, input: CriarKitRequest): Promise<StudioResult<KitWhatsapp>> {
    return this.escrita(`${this.orgPath(orgId)}/whatsapp/kits`, "POST", input, (data) =>
      normalizarKit(registroDe(data, ["kit"])),
    );
  }

  /** `GET /organizacoes/:orgId/whatsapp/kits/:kitId` — cada consulta também avança o kit. */
  getKitWhatsapp(orgId: string, kitId: string): Promise<StudioResult<KitWhatsapp>> {
    return this.leitura(`${this.orgPath(orgId)}/whatsapp/kits/${encodeURIComponent(kitId)}`, (data) =>
      normalizarKit(registroDe(data, ["kit"])),
    );
  }

  /** `GET /organizacoes/:orgId/usuarios/:usuarioId/grupos-whatsapp` — grupos em que a pessoa está. */
  listGruposDaPessoa(orgId: string, usuarioId: string): Promise<StudioResult<GrupoDaPessoa[]>> {
    return this.leitura(
      `${this.orgPath(orgId)}/usuarios/${encodeURIComponent(usuarioId)}/grupos-whatsapp`,
      this.listaNormalizada(["grupos", "items"], normalizarGrupoDaPessoa),
    );
  }

  /** `POST /organizacoes/:orgId/usuarios/:usuarioId/remover-dos-grupos`. */
  removerDosGrupos(
    orgId: string,
    usuarioId: string,
    input: RemoverDosGruposRequest,
  ): Promise<StudioResult<RemoverDosGruposResultado>> {
    return this.escrita(
      `${this.orgPath(orgId)}/usuarios/${encodeURIComponent(usuarioId)}/remover-dos-grupos`,
      "POST",
      input,
      (data) => normalizarResultadoRemocao(registroDe(data, ["resultado"])),
    );
  }

  // -------------------------------------------------------------------------
  // Histórico completo e observabilidade de conversas reais de WhatsApp
  // -------------------------------------------------------------------------
  private whatsappConversasPath(orgId: string, conversaId?: string): string {
    return `${this.orgPath(orgId)}/whatsapp-conversas${conversaId ? `/${encodeURIComponent(conversaId)}` : ""}`;
  }

  listWhatsappConversas(
    orgId: string,
    filtro: {
      q?: string;
      canal?: PlaygroundChannel;
      sessionName?: string;
      status?: string;
      agenteId?: string;
      somenteComAlerta?: boolean;
      somentePausadas?: boolean;
      limit?: number;
      offset?: number;
    } = {},
  ): Promise<StudioResult<WhatsappConversasListResponse>> {
    const params = new URLSearchParams();
    if (filtro.q?.trim()) params.set("q", filtro.q.trim());
    if (filtro.canal) params.set("canal", filtro.canal);
    if (filtro.sessionName) params.set("sessionName", filtro.sessionName);
    if (filtro.status) params.set("status", filtro.status);
    if (filtro.agenteId) params.set("agenteId", filtro.agenteId);
    if (filtro.somenteComAlerta) params.set("somenteComAlerta", "true");
    if (filtro.somentePausadas) params.set("somentePausadas", "true");
    if (filtro.limit !== undefined) params.set("limit", String(filtro.limit));
    if (filtro.offset !== undefined) params.set("offset", String(filtro.offset));
    const qs = params.toString();
    const path = `${this.whatsappConversasPath(orgId)}${qs ? `?${qs}` : ""}`;
    return this.leitura(path, (data) => {
      const parsed = WhatsappConversasListResponseSchema.safeParse(data);
      return parsed.success ? parsed.data : null;
    });
  }

  /** `GET /organizacoes/:orgId/escritorio`: o que os agentes fazem agora e fizeram desde `desde` (padrão: 24 h). */
  lerEscritorio(orgId: string, desde?: string): Promise<StudioResult<EscritorioResponse>> {
    const qs = desde ? `?desde=${encodeURIComponent(desde)}` : "";
    return this.leitura(`${this.orgPath(orgId)}/escritorio${qs}`, (data) => {
      const parsed = EscritorioResponseSchema.safeParse(data);
      return parsed.success ? parsed.data : null;
    });
  }

  getWhatsappConversa(
    orgId: string,
    conversaId: string,
    opts: { limit?: number } = {},
  ): Promise<StudioResult<WhatsappConversaDetalhe>> {
    const qs = opts.limit ? `?limit=${opts.limit}` : "";
    return this.leitura(`${this.whatsappConversasPath(orgId, conversaId)}${qs}`, (data) => {
      const parsed = WhatsappConversaDetalheSchema.safeParse(data);
      return parsed.success ? parsed.data : null;
    });
  }

  atualizarWhatsappConversa(
    orgId: string,
    conversaId: string,
    input: AtualizarWhatsappConversaRequest,
  ): Promise<StudioResult<WhatsappConversaResumo>> {
    return this.escrita(this.whatsappConversasPath(orgId, conversaId), "PATCH", input, (data) => {
      const parsed = WhatsappConversaResumoSchema.safeParse(data);
      return parsed.success ? parsed.data : null;
    });
  }

  responderWhatsappConversa(
    orgId: string,
    conversaId: string,
    input: ResponderWhatsappConversaRequest,
  ): Promise<StudioResult<{ ok: true; conversa: WhatsappConversaResumo; mensagem: WhatsappMensagemSalva }>> {
    return this.escrita(`${this.whatsappConversasPath(orgId, conversaId)}/responder`, "POST", input, (data) => {
      if (!isRecord(data)) return null;
      const conv = WhatsappConversaResumoSchema.safeParse(data.conversa);
      const msg = WhatsappMensagemSalvaSchema.safeParse(data.mensagem);
      if (!conv.success || !msg.success) return null;
      return { ok: true as const, conversa: conv.data, mensagem: msg.data };
    });
  }

  exportWhatsappConversaUrl(orgId: string, conversaId: string, formato: "json" | "md" = "json"): string {
    return `${this.baseUrl}${this.whatsappConversasPath(orgId, conversaId)}/exportar?formato=${formato}`;
  }

  // -------------------------------------------------------------------------
  // Nomes canônicos do contrato Studio ↔ `apps/mastra-server/src/app.ts`
  // -------------------------------------------------------------------------

  /** `GET /api/admin/organizacoes/:orgId/agentes[?escopo=modelo_fazenda]`. */
  listarAgentes(orgId: string, escopo?: EscopoRegistro): Promise<ApiResult<ListaAgentesEfetivos>> {
    return this.listAgentes(orgId, escopo);
  }

  /** `GET /api/admin/organizacoes/:orgId/agentes/:agentId[?escopo=modelo_fazenda]`. */
  obterAgente(orgId: string, agentId: string, escopo?: EscopoRegistro): Promise<ApiResult<EffectiveAgent | null>> {
    return this.getAgente(orgId, agentId, escopo);
  }

  /** `GET /api/admin/organizacoes/:orgId/skills[?escopo=modelo_fazenda]`. */
  listarSkills(orgId: string, escopo?: EscopoRegistro): Promise<ApiResult<SkillCatalogEntry[]>> {
    return this.listSkills(orgId, escopo);
  }

  /** `POST /skills` (novo) ou `PUT /skills/:skillName` (nova versão), na camada indicada. */
  salvarSkill(
    orgId: string,
    input: UpsertSkillRequest,
    skillName?: string,
    escopo?: EscopoRegistro,
  ): Promise<StudioResult<SkillVersionRecord>> {
    return skillName ? this.atualizarSkill(orgId, skillName, input, escopo) : this.criarSkill(orgId, input, escopo);
  }

  /** `GET /api/admin/organizacoes/:orgId/skills/:skillName/versoes[?escopo=modelo_fazenda]`. */
  listarVersoesSkill(orgId: string, skillName: string, escopo?: EscopoRegistro): Promise<ApiResult<SkillVersionRecord[]>> {
    return this.listSkillVersoes(orgId, skillName, escopo);
  }

  // -------------------------------------------------------------------------
  // Pedidos das fazendas (ADR-0012)
  // -------------------------------------------------------------------------

  /** `GET /api/admin/pedidos-agente[?status=]` — fila de todas as fazendas que o operador enxerga. */
  listPedidosAgente(filtro: { status?: PedidoAgenteStatus } = {}): Promise<StudioResult<PedidoAgente[]>> {
    const query = filtro.status ? `?status=${encodeURIComponent(filtro.status)}` : "";
    return this.leitura(`/api/admin/pedidos-agente${query}`, (data) => {
      const lista = extrairArray<unknown>(data, ["pedidos", "items"]);
      if (!lista) return null;
      return lista.map(normalizarPedido).filter((pedido): pedido is PedidoAgente => pedido !== null);
    });
  }

  /** `PUT /organizacoes/:orgId/pedidos-agente/:pedidoId` — muda o status (atender/recusar avisa quem pediu). */
  atualizarPedidoAgente(
    orgId: string,
    pedidoId: string,
    input: AtualizarPedidoAgenteRequest,
  ): Promise<StudioResult<AtualizarPedidoAgenteResponse>> {
    return this.escrita(`${this.orgPath(orgId)}/pedidos-agente/${encodeURIComponent(pedidoId)}`, "PUT", input, (data) => {
      const parsed = AtualizarPedidoAgenteResponseSchema.safeParse(data);
      return parsed.success ? parsed.data : null;
    });
  }

  /** `POST /organizacoes/:orgId/pedidos-agente/:pedidoId/avisar` — "Avisar de novo" quem pediu. */
  avisarPedidoAgente(orgId: string, pedidoId: string): Promise<StudioResult<AtualizarPedidoAgenteResponse>> {
    return this.escrita(`${this.orgPath(orgId)}/pedidos-agente/${encodeURIComponent(pedidoId)}/avisar`, "POST", {}, (data) => {
      const parsed = AtualizarPedidoAgenteResponseSchema.safeParse(data);
      return parsed.success ? parsed.data : null;
    });
  }

  // -------------------------------------------------------------------------
  // Pedidos de liberação, envios e mudanças de cadastro (SAA-257): contratos em
  // `@maxima/shared-types/operacao`. Sem dados de demonstração.
  // -------------------------------------------------------------------------

  /** `GET /liberacoes`: todas as situações, filtradas na tela. */
  listLiberacoes(orgId: string): Promise<StudioResult<LiberacoesResposta>> {
    return this.leitura(`${this.orgPath(orgId)}/liberacoes`, conforme(LiberacoesRespostaSchema));
  }

  getLiberacao(orgId: string, id: string): Promise<StudioResult<LiberacaoDetalhe>> {
    return this.leitura(`${this.orgPath(orgId)}/liberacoes/${encodeURIComponent(id)}`, conforme(LiberacaoDetalheSchema));
  }

  /** O contrato não define o corpo da resposta: a tela relê o pedido em seguida. */
  decidirLiberacao(orgId: string, id: string, input: z.input<typeof DecidirLiberacaoSchema>): Promise<StudioResult<null>> {
    return this.mutacao(`${this.orgPath(orgId)}/liberacoes/${encodeURIComponent(id)}/decidir`, "POST", input, () => null);
  }

  reenviarAvisoLiberacao(orgId: string, id: string): Promise<StudioResult<null>> {
    return this.mutacao(`${this.orgPath(orgId)}/liberacoes/${encodeURIComponent(id)}/reenviar-aviso`, "POST", undefined, () => null);
  }

  getConfiguracaoLiberacao(orgId: string): Promise<StudioResult<ConfiguracaoLiberacaoResposta>> {
    return this.leitura(`${this.orgPath(orgId)}/liberacao/configuracao`, conforme(ConfiguracaoLiberacaoRespostaSchema));
  }

  mudarChaveLiberacao(orgId: string, ligada: boolean): Promise<StudioResult<null>> {
    return this.mutacao(`${this.orgPath(orgId)}/liberacao/chave`, "PUT", { ligada }, () => null);
  }

  listMudancas(orgId: string): Promise<StudioResult<MudancaResumo[]>> {
    return this.leitura(`${this.orgPath(orgId)}/mudancas`, (data) =>
      conforme(z.array(MudancaResumoSchema))(extrairArray(data, ["mudancas"])),
    );
  }

  proporMudanca(orgId: string, input: NovaMudancaEntrada): Promise<StudioResult<null>> {
    return this.mutacao(`${this.orgPath(orgId)}/mudancas`, "POST", input, () => null);
  }

  /** O código de posse só vem nesta resposta: quem chama mostra uma vez e descarta. */
  confirmarMudanca(orgId: string, id: string): Promise<StudioResult<ConfirmacaoMudancaResposta>> {
    return this.escrita(
      `${this.orgPath(orgId)}/mudancas/${encodeURIComponent(id)}/confirmar`,
      "POST",
      undefined,
      conforme(ConfirmacaoMudancaRespostaSchema),
    );
  }

  cancelarMudanca(orgId: string, id: string): Promise<StudioResult<null>> {
    return this.mutacao(`${this.orgPath(orgId)}/mudancas/${encodeURIComponent(id)}/cancelar`, "POST", undefined, () => null);
  }

  listEnviosRecentes(orgId: string): Promise<StudioResult<EnvioResumo[]>> {
    return this.leitura(`${this.orgPath(orgId)}/envios?aba=recentes`, (data) => conforme(EnviosRespostaSchema)(data)?.envios ?? null);
  }

  listEnviosIncertos(orgId: string): Promise<StudioResult<EnvioResumo[]>> {
    return this.leitura(`${this.orgPath(orgId)}/envios?aba=incertos`, (data) => conforme(EnviosRespostaSchema)(data)?.envios ?? null);
  }

  listEnviosSemDestino(orgId: string): Promise<StudioResult<ExcecaoCobranca[]>> {
    return this.leitura(`${this.orgPath(orgId)}/envios?aba=sem_destino`, (data) => conforme(ExcecoesRespostaSchema)(data)?.excecoes ?? null);
  }

  getVolumeEnvios(orgId: string): Promise<StudioResult<VolumeResposta>> {
    return this.leitura(`${this.orgPath(orgId)}/envios/volume`, conforme(VolumeRespostaSchema));
  }

  getConfiguracaoEnvio(orgId: string): Promise<StudioResult<ConfiguracaoEnvioResposta>> {
    return this.leitura(`${this.orgPath(orgId)}/envio/configuracao`, conforme(ConfiguracaoEnvioRespostaSchema));
  }

  mudarConfiguracaoEnvio(orgId: string, input: z.input<typeof ConfiguracaoEnvioEntradaSchema>): Promise<StudioResult<null>> {
    return this.mutacao(`${this.orgPath(orgId)}/envio/configuracao`, "PUT", input, () => null);
  }

  /** Espera curta: a janela de "Executar agora" fica parada até a resposta. */
  destinatariosAgendamento(orgId: string, agendamentoId: string): Promise<StudioResult<DestinatariosResposta>> {
    return this.leitura(
      `${this.orgPath(orgId)}/agendamentos/${encodeURIComponent(agendamentoId)}/destinatarios`,
      conforme(DestinatariosRespostaSchema),
      10_000,
    );
  }

  /** `GET /api/admin/organizacoes/:orgId/personas`. */
  listarPersonas(orgId: string): Promise<ApiResult<PlaygroundPersona[]>> {
    return this.listPersonas(orgId);
  }

  /** `POST /api/chat/simulate` — Playground Multi-Persona com Raio-X. */
  simularPlayground(input: PlaygroundSimulateRequest): Promise<StudioResult<PlaygroundSimulateResponse>> {
    return this.simularChat(input);
  }
}


export function createApiClient(options: ApiClientOptions = {}): AdminApiClient {
  return new AdminApiClient(options);
}

function getPreviewOrganizacoesCopia(): Organizacao[] {
  return PREVIEW_ORGANIZACOES.map((org) => ({
    ...org,
    parametrosMetodologia: { ...org.parametrosMetodologia },
  }));
}

export const api = createApiClient();
export { PREVIEW_AVISO };
