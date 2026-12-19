/**
 * Contratos (Zod) da API de Administração completa do Ecossistema Máxima IA
 * (migration 0003): Usuários & Papéis, Carteiras, Grupos WhatsApp, Sessões WAHA,
 * Concessões (edição/teste), Provedores de IA (cofre Cross-Model), Rotinas (agendamentos),
 * Auditoria (métricas) e perfil do operador autenticado (Supabase Auth).
 *
 * Regra de ouro: NENHUM schema de resposta carrega segredo em texto puro — chaves de
 * provedores e credenciais de Ferramentas Externas saem apenas como `hasKey`/`keyHint`.
 */
import { z } from "zod";
import { NivelPermissaoSchema, OrganizacaoTipoSchema } from "./domain.js";
import { ConcessaoModoSchema, ConcessaoTipoSchema } from "./tools.js";
import { SessionRiskProfileSchema } from "./channel.js";

const Uuid = z.string().uuid();
const IsoDate = z.string();
/** E-mail opcional: string vazia (campo limpo no formulário) vira `null`. */
const EmailOpcional = z
  .union([z.literal("").transform(() => null), z.string().trim().email()])
  .nullable()
  .optional();
/** URL base de gateway/proxy: somente http(s). */
const HttpUrl = z
  .string()
  .trim()
  .url()
  .refine((u) => /^https?:\/\//i.test(u), { message: "Use uma URL http(s)." });

// ---------------------------------------------------------------------------
// Usuários & Papéis
// ---------------------------------------------------------------------------
export const CreateUsuarioRequestSchema = z.object({
  nome: z.string().trim().min(2).max(120),
  telefoneWhatsapp: z.string().trim().min(10).max(24),
  email: EmailOpcional,
  ativo: z.boolean().optional(),
});
export type CreateUsuarioRequest = z.input<typeof CreateUsuarioRequestSchema>;

export const UpdateUsuarioRequestSchema = z
  .object({
    nome: z.string().trim().min(2).max(120).optional(),
    telefoneWhatsapp: z.string().trim().min(10).max(24).optional(),
    email: EmailOpcional,
    ativo: z.boolean().optional(),
    authUserId: Uuid.nullable().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: "Informe ao menos um campo para atualizar." });
export type UpdateUsuarioRequest = z.input<typeof UpdateUsuarioRequestSchema>;

export const UsuarioResponseSchema = z.object({
  id: Uuid,
  organizationId: Uuid,
  nome: z.string(),
  telefoneWhatsapp: z.string(),
  email: z.string().nullable(),
  ativo: z.boolean(),
  authUserId: Uuid.nullable(),
  criadoEm: IsoDate,
});
export type UsuarioResponse = z.infer<typeof UsuarioResponseSchema>;

export const PapelResponseSchema = z.object({
  id: Uuid,
  organizationId: Uuid,
  nome: z.string(),
  nivelPermissao: NivelPermissaoSchema,
  unidadeIds: z.array(z.string()),
  centroCustoIds: z.array(z.string()),
});
export type PapelResponse = z.infer<typeof PapelResponseSchema>;

export const CreatePapelRequestSchema = z.object({
  nome: z.string().trim().min(2).max(120),
  nivelPermissao: NivelPermissaoSchema,
  unidadeIds: z.array(Uuid).optional(),
  centroCustoIds: z.array(Uuid).optional(),
});
export type CreatePapelRequest = z.input<typeof CreatePapelRequestSchema>;

/** `GET /organizacoes/:orgId/usuarios` — cada usuário com seus Papéis. */
export const UsuarioComPapeisSchema = UsuarioResponseSchema.extend({
  papeis: z.array(PapelResponseSchema),
  maxNivelPermissao: NivelPermissaoSchema.nullable(),
});
export type UsuarioComPapeis = z.infer<typeof UsuarioComPapeisSchema>;

export const AtribuirPapelRequestSchema = z.object({ papelId: Uuid });
export type AtribuirPapelRequest = z.input<typeof AtribuirPapelRequestSchema>;

// ---------------------------------------------------------------------------
// Carteiras (orgId = Organização interna)
// ---------------------------------------------------------------------------
export const CreateCarteiraRequestSchema = z.object({
  usuarioId: Uuid,
  targetOrganizationId: Uuid,
  nivelPermissao: NivelPermissaoSchema,
});
export type CreateCarteiraRequest = z.input<typeof CreateCarteiraRequestSchema>;

export const CarteiraDetalhadaSchema = z.object({
  id: Uuid,
  organizationId: Uuid,
  usuarioId: Uuid,
  usuarioNome: z.string(),
  targetOrganizationId: Uuid,
  targetOrganizationNome: z.string(),
  targetOrganizationSlug: z.string(),
  nivelPermissao: NivelPermissaoSchema,
});
export type CarteiraDetalhada = z.infer<typeof CarteiraDetalhadaSchema>;

// ---------------------------------------------------------------------------
// Grupos WhatsApp e Sessões WAHA
// ---------------------------------------------------------------------------
export const CreateGrupoWhatsappRequestSchema = z.object({
  wahaGroupId: z
    .string()
    .trim()
    .regex(/^[0-9A-Za-z-]+@g\.us$/, "O id do grupo WAHA deve terminar em @g.us."),
  nome: z.string().trim().min(2).max(160),
  sessionId: z.string().trim().min(1),
  unidadeId: Uuid.nullable().optional(),
});
export type CreateGrupoWhatsappRequest = z.input<typeof CreateGrupoWhatsappRequestSchema>;

export const WhatsappDriverKindSchema = z.enum(["evolution", "waha"]);
export type WhatsappDriverKind = z.infer<typeof WhatsappDriverKindSchema>;

export const SessaoWahaStatusSchema = z.enum(["STOPPED", "STARTING", "SCAN_QR_CODE", "WORKING", "FAILED"]);
export type SessaoWahaStatusValue = z.infer<typeof SessaoWahaStatusSchema>;

export const CreateSessaoWahaRequestSchema = z.object({
  sessionName: z
    .string()
    .trim()
    .regex(/^[a-z0-9][a-z0-9_-]{1,62}$/, "Use letras minúsculas, números, '-' ou '_' (2–63 caracteres)."),
  riskProfile: SessionRiskProfileSchema,
});
export type CreateSessaoWahaRequest = z.input<typeof CreateSessaoWahaRequestSchema>;

export const SessaoWahaResponseSchema = z.object({
  id: Uuid,
  organizationId: Uuid,
  sessionName: z.string(),
  riskProfile: SessionRiskProfileSchema,
  status: SessaoWahaStatusSchema,
  ultimoEventoEm: IsoDate.nullable(),
  phoneNumber: z.string().nullable().optional(),
  pushName: z.string().nullable().optional(),
  driver: WhatsappDriverKindSchema.optional(),
  lastError: z.string().nullable().optional(),
  registradoNoCanal: z.boolean().optional(),
});
export type SessaoWahaResponse = z.infer<typeof SessaoWahaResponseSchema>;

export const RequestPairingCodeRequestSchema = z.object({
  phoneNumber: z.string().trim().min(10).max(24),
});
export type RequestPairingCodeRequest = z.input<typeof RequestPairingCodeRequestSchema>;

export const TestarEnvioWhatsappRequestSchema = z.object({
  destino: z.string().trim().min(8).max(120),
  texto: z.string().trim().min(1).max(2000).optional(),
});
export type TestarEnvioWhatsappRequest = z.input<typeof TestarEnvioWhatsappRequestSchema>;

export const GrupoDisponivelWhatsappSchema = z.object({
  wahaGroupId: z.string(),
  nome: z.string(),
  participantes: z.number().int().nonnegative(),
  jaVinculado: z.boolean(),
});
export type GrupoDisponivelWhatsapp = z.infer<typeof GrupoDisponivelWhatsappSchema>;

// ---------------------------------------------------------------------------
// CRUD completo (migration 0004): Organizações, Unidades, Papéis, Carteiras,
// Grupos WhatsApp e Sessões WAHA — edição e exclusão.
// ---------------------------------------------------------------------------
const AoMenosUmCampo = { message: "Informe ao menos um campo para atualizar." };

/** Limite do JSON de `parametrosMetodologia` (inclui a Ficha: metas, organograma, estilo, fontes). */
export const PARAMETROS_METODOLOGIA_MAX_BYTES = 65_536;

/**
 * Parâmetros da Metodologia Máxima por Organização (JSON livre, chaves conhecidas tipadas).
 * Ex.: `margemMinimaPct`, `toleranciaBalancaKg`, `metaConsumoPctPv`, `horarioBriefing` (HH:MM).
 * As chaves `metas`, `organograma`, `estiloComunicacao` e `fontesDados` formam a Ficha da
 * Organização (`FichaOrganizacaoSchema`, em `metodologia.ts`).
 */
export const ParametrosMetodologiaSchema = z
  .object({
    margemMinimaPct: z.number().min(0).max(100).optional(),
    toleranciaBalancaKg: z.number().min(0).max(100_000).optional(),
    metaConsumoPctPv: z.number().min(0).max(100).optional(),
    horarioBriefing: z
      .string()
      .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use o formato HH:MM (24h).")
      .optional(),
  })
  .catchall(z.unknown())
  .refine((v) => JSON.stringify(v).length <= PARAMETROS_METODOLOGIA_MAX_BYTES, {
    message: "parametrosMetodologia excede 64 KB.",
  });
export type ParametrosMetodologia = z.infer<typeof ParametrosMetodologiaSchema>;

/** `PUT /organizacoes/:orgId` — `slug` e `tipo` são imutáveis. `parametrosMetodologia` substitui o objeto inteiro. */
export const UpdateOrganizacaoRequestSchema = z
  .object({
    nome: z.string().trim().min(2).max(160).optional(),
    ativa: z.boolean().optional(),
    parametrosMetodologia: ParametrosMetodologiaSchema.optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, AoMenosUmCampo);
export type UpdateOrganizacaoRequest = z.input<typeof UpdateOrganizacaoRequestSchema>;

export const UnidadeTipoSchema = z.enum(["fazenda", "fabrica", "filial", "holding"]);
export type UnidadeTipoValue = z.infer<typeof UnidadeTipoSchema>;

/** `PUT /organizacoes/:orgId/unidades/:unidadeId`. */
export const UpdateUnidadeRequestSchema = z
  .object({
    nome: z.string().trim().min(2).max(160).optional(),
    tipo: UnidadeTipoSchema.optional(),
    ativa: z.boolean().optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, AoMenosUmCampo);
export type UpdateUnidadeRequest = z.input<typeof UpdateUnidadeRequestSchema>;

/** `PUT /organizacoes/:orgId/papeis/:papelId` — `unidadeIds`/`centroCustoIds` substituem a lista inteira. */
export const UpdatePapelRequestSchema = z
  .object({
    nome: z.string().trim().min(2).max(120).optional(),
    nivelPermissao: NivelPermissaoSchema.optional(),
    unidadeIds: z.array(Uuid).optional(),
    centroCustoIds: z.array(Uuid).optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, AoMenosUmCampo);
export type UpdatePapelRequest = z.input<typeof UpdatePapelRequestSchema>;

/** `PUT /organizacoes/:orgId/carteiras/:carteiraId` — muda o Nível sem recriar a Carteira. */
export const UpdateCarteiraRequestSchema = z.object({ nivelPermissao: NivelPermissaoSchema }).strict();
export type UpdateCarteiraRequest = z.input<typeof UpdateCarteiraRequestSchema>;

/** `PUT /organizacoes/:orgId/grupos/:grupoId` — `wahaGroupId` é imutável (identidade do grupo). */
export const UpdateGrupoWhatsappRequestSchema = z
  .object({
    nome: z.string().trim().min(2).max(160).optional(),
    unidadeId: Uuid.nullable().optional(),
    sessionId: z.string().trim().min(1).optional(),
    ativo: z.boolean().optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, AoMenosUmCampo);
export type UpdateGrupoWhatsappRequest = z.input<typeof UpdateGrupoWhatsappRequestSchema>;

/** `PUT /organizacoes/:orgId/sessoes-waha/:sessionName` — `sessionName` é imutável. */
export const UpdateSessaoWahaRequestSchema = z
  .object({
    riskProfile: SessionRiskProfileSchema.optional(),
    status: SessaoWahaStatusSchema.optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, AoMenosUmCampo);
export type UpdateSessaoWahaRequest = z.input<typeof UpdateSessaoWahaRequestSchema>;

// ---------------------------------------------------------------------------
// Concessões de Ferramenta — edição, exclusão e teste de conexão
// ---------------------------------------------------------------------------
export const UpdateConcessaoRequestSchema = z
  .object({
    nome: z.string().trim().min(2).max(160).optional(),
    modo: ConcessaoModoSchema.optional(),
    tipo: ConcessaoTipoSchema.optional(),
    agentId: z.string().nullable().optional(),
    minNivelPermissao: NivelPermissaoSchema.optional(),
    endpointUrl: z.string().url().nullable().optional(),
    capabilities: z.array(z.string()).optional(),
    config: z.record(z.string(), z.unknown()).optional(),
    ativa: z.boolean().optional(),
    /** Rotação de segredo (cifrado pelo store; nunca retorna). */
    secret: z.string().min(1).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: "Informe ao menos um campo para atualizar." });
export type UpdateConcessaoRequest = z.input<typeof UpdateConcessaoRequestSchema>;

export const TestarConexaoResponseSchema = z.object({
  ok: z.boolean(),
  latencyMs: z.number().int().nonnegative(),
  statusCode: z.number().int().nullable(),
  mensagem: z.string(),
  testadoEm: IsoDate,
  /** `true` quando o servidor respondeu 401 indicando autenticação OAuth (RFC 9728 / WWW-Authenticate). */
  requiresOAuth: z.boolean().optional(),
});
export type TestarConexaoResponse = z.infer<typeof TestarConexaoResponseSchema>;

// ---------------------------------------------------------------------------
// OAuth 2.1 para Concessões MCP / HTTP (RFC 9728 + RFC 8414 + RFC 7591 + PKCE)
// ---------------------------------------------------------------------------
export const McpOAuthStatusSchema = z.object({
  conectado: z.boolean(),
  conectadoEm: IsoDate.nullable().optional(),
  expiresAt: IsoDate.nullable().optional(),
  scope: z.string().nullable().optional(),
  issuer: z.string().nullable().optional(),
  clientId: z.string().nullable().optional(),
  hasRefreshToken: z.boolean().optional(),
});
export type McpOAuthStatus = z.infer<typeof McpOAuthStatusSchema>;

export const McpOAuthStartRequestSchema = z.object({
  redirectUri: HttpUrl,
  /** URL pública do Client ID Metadata Document (SEP-991), usado se não houver clientId nem DCR. */
  clientMetadataUrl: HttpUrl.optional(),
  /** Escopos adicionais/override para esta autorização. */
  scopes: z.array(z.string().trim().min(1)).optional(),
});
export type McpOAuthStartRequest = z.input<typeof McpOAuthStartRequestSchema>;

export const McpOAuthStartResponseSchema = z.object({
  authorizeUrl: z.string().url(),
  discovered: z.object({
    issuer: z.string().nullable(),
    authorizationEndpoint: z.string().url(),
    tokenEndpoint: z.string().url(),
    registrationEndpoint: z.string().url().nullable(),
    clientId: z.string().min(1),
    scopes: z.array(z.string()),
    registrationMode: z.enum(["manual", "dcr", "client_metadata_url"]),
  }),
});
export type McpOAuthStartResponse = z.infer<typeof McpOAuthStartResponseSchema>;

export const McpOAuthCallbackRequestSchema = z.object({
  code: z.string().min(1).optional(),
  state: z.string().min(1),
  error: z.string().optional(),
  errorDescription: z.string().optional(),
});
export type McpOAuthCallbackRequest = z.input<typeof McpOAuthCallbackRequestSchema>;

export const McpOAuthCallbackResponseSchema = z.object({
  ok: z.boolean(),
  organizationId: Uuid,
  concessaoId: Uuid,
  concessaoNome: z.string(),
  scope: z.string().nullable(),
  expiresAt: IsoDate.nullable(),
  mensagem: z.string(),
});
export type McpOAuthCallbackResponse = z.infer<typeof McpOAuthCallbackResponseSchema>;

// ---------------------------------------------------------------------------
// Provedores de IA (cofre Cross-Model)
// ---------------------------------------------------------------------------
export const LLM_PROVIDERS = ["anthropic", "google", "openai", "deepseek"] as const;
export const LlmProviderSchema = z.enum(LLM_PROVIDERS);
export type LlmProvider = z.infer<typeof LlmProviderSchema>;

export const LLM_PROVIDER_LABELS: Record<LlmProvider, string> = {
  anthropic: "Anthropic (Claude)",
  google: "Google Gemini",
  openai: "OpenAI",
  deepseek: "DeepSeek",
};

/** Variável de ambiente de fallback de cada provedor. */
export const LLM_PROVIDER_ENV_KEYS: Record<LlmProvider, string> = {
  anthropic: "ANTHROPIC_API_KEY",
  google: "GOOGLE_GENERATIVE_AI_API_KEY",
  openai: "OPENAI_API_KEY",
  deepseek: "DEEPSEEK_API_KEY",
};

export const UpsertProvedorLlmRequestSchema = z.object({
  provider: LlmProviderSchema,
  nome: z.string().trim().min(2).max(120).optional(),
  /** Obrigatória na criação; opcional na edição (mantém a chave atual). Nunca retorna. */
  apiKey: z
    .string()
    .trim()
    .min(8)
    .max(512)
    .regex(/^\S+$/, "A chave de API não pode conter espaços.")
    .optional(),
  baseUrl: HttpUrl.nullable().optional(),
  ativo: z.boolean().optional(),
});
export type UpsertProvedorLlmRequest = z.input<typeof UpsertProvedorLlmRequestSchema>;

export const ProvedorLlmTesteStatusSchema = z.enum(["ok", "falha"]);

export const ProvedorLlmResponseSchema = z.object({
  id: Uuid,
  organizationId: Uuid,
  provider: LlmProviderSchema,
  nome: z.string(),
  baseUrl: z.string().nullable(),
  ativo: z.boolean(),
  /** Sempre `true` quando há chave no cofre — o texto puro nunca sai do servidor. */
  hasKey: z.boolean(),
  /** Dica mascarada, ex.: `sk-ant-…a1b2`. */
  keyHint: z.string().nullable(),
  ultimoTesteEm: IsoDate.nullable(),
  ultimoTesteStatus: z.string().nullable(),
  criadoEm: IsoDate,
  atualizadoEm: IsoDate,
});
export type ProvedorLlmResponse = z.infer<typeof ProvedorLlmResponseSchema>;

/** Estado consolidado de um provedor (cofre da Organização OU variável de ambiente). */
export const ProvedorLlmStatusSchema = z.object({
  provider: LlmProviderSchema,
  label: z.string(),
  origem: z.enum(["cofre", "ambiente", "ausente"]),
  configurado: z.boolean(),
  ativo: z.boolean(),
  registro: ProvedorLlmResponseSchema.nullable(),
});
export type ProvedorLlmStatus = z.infer<typeof ProvedorLlmStatusSchema>;

/** `GET /organizacoes/:orgId/provedores-llm`. */
export const ListProvedoresLlmResponseSchema = z.object({
  provedores: z.array(ProvedorLlmStatusSchema),
  /** Famílias de modelo independentes disponíveis (ativas, com chave). */
  familiasAtivas: z.array(LlmProviderSchema),
  /** `true` quando há ≥ 2 famílias independentes (Executor ≠ Auditor). */
  auditoriaCrossModelPronta: z.boolean(),
  executorModel: z.string(),
  auditorModel: z.string(),
});
export type ListProvedoresLlmResponse = z.infer<typeof ListProvedoresLlmResponseSchema>;

export const TestarProvedorLlmResponseSchema = z.object({
  ok: z.boolean(),
  provider: LlmProviderSchema,
  origem: z.enum(["cofre", "ambiente", "ausente"]),
  latencyMs: z.number().int().nonnegative(),
  statusCode: z.number().int().nullable(),
  modelsSample: z.array(z.string()).optional(),
  mensagem: z.string(),
  testadoEm: IsoDate,
});
export type TestarProvedorLlmResponse = z.infer<typeof TestarProvedorLlmResponseSchema>;

// ---------------------------------------------------------------------------
// Rotinas (agendamentos_org)
// ---------------------------------------------------------------------------
const CronExprSchema = z
  .string()
  .trim()
  .regex(/^(\S+\s+){4}\S+$/, "Expressão cron deve ter 5 campos (min hora dia mês dia-semana).");

export const CreateAgendamentoRequestSchema = z.object({
  agentId: z.string().trim().min(2),
  sopId: z.string().trim().min(1).nullable().optional(),
  cronExpr: CronExprSchema,
  timezone: z.string().trim().min(3).default("America/Sao_Paulo"),
  payload: z.record(z.string(), z.unknown()).optional(),
  ativo: z.boolean().optional(),
});
export type CreateAgendamentoRequest = z.input<typeof CreateAgendamentoRequestSchema>;

export const UpdateAgendamentoRequestSchema = z
  .object({
    agentId: z.string().trim().min(2).optional(),
    sopId: z.string().trim().min(1).nullable().optional(),
    cronExpr: CronExprSchema.optional(),
    timezone: z.string().trim().min(3).optional(),
    payload: z.record(z.string(), z.unknown()).optional(),
    ativo: z.boolean().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: "Informe ao menos um campo para atualizar." });
export type UpdateAgendamentoRequest = z.input<typeof UpdateAgendamentoRequestSchema>;

export const AgendamentoResponseSchema = z.object({
  id: Uuid,
  organizationId: Uuid,
  agentId: z.string(),
  sopId: z.string().nullable(),
  cronExpr: z.string(),
  timezone: z.string(),
  payload: z.record(z.string(), z.unknown()),
  ativo: z.boolean(),
  ultimaExecucaoEm: IsoDate.nullable(),
});
export type AgendamentoResponse = z.infer<typeof AgendamentoResponseSchema>;

export const ExecutarAgendamentoResponseSchema = z.object({
  ok: z.boolean(),
  agendamento: AgendamentoResponseSchema,
  correlationId: z.string(),
  texto: z.string(),
  latencyMs: z.number().int().nonnegative(),
  executadoEm: IsoDate,
  erro: z.string().optional(),
});
export type ExecutarAgendamentoResponse = z.infer<typeof ExecutarAgendamentoResponseSchema>;

// ---------------------------------------------------------------------------
// Auditoria — métricas
// ---------------------------------------------------------------------------
export const MetricasAuditoriaResponseSchema = z.object({
  organizationId: Uuid,
  totalEventos: z.number().int().nonnegative(),
  porEventType: z.array(z.object({ eventType: z.string(), total: z.number().int().nonnegative() })),
  porAgente: z.array(z.object({ agentId: z.string(), total: z.number().int().nonnegative() })),
  guardrails: z.object({
    total: z.number().int().nonnegative(),
    porTipo: z.array(z.object({ eventType: z.string(), total: z.number().int().nonnegative() })),
  }),
  telasVermelhas: z.object({
    abertas: z.number().int().nonnegative(),
    aprovadas: z.number().int().nonnegative(),
    rejeitadas: z.number().int().nonnegative(),
  }),
  /** Últimos 7 dias (YYYY-MM-DD, fuso America/Sao_Paulo), do mais antigo ao mais recente. */
  ultimos7Dias: z.array(z.object({ dia: z.string(), total: z.number().int().nonnegative() })),
  geradoEm: IsoDate,
});
export type MetricasAuditoriaResponse = z.infer<typeof MetricasAuditoriaResponseSchema>;

// ---------------------------------------------------------------------------
// Perfil do operador autenticado (Supabase Auth -> usuarios)
// ---------------------------------------------------------------------------
export const AuthMeQuerySchema = z.object({
  authUserId: Uuid,
  email: z.string().email().optional(),
});
export type AuthMeQuery = z.infer<typeof AuthMeQuerySchema>;

export const AuthMeResponseSchema = z.object({
  authUserId: Uuid,
  email: z.string().nullable(),
  /** `null` quando o operador autenticado ainda não está vinculado a um `usuarios`. */
  usuario: UsuarioResponseSchema.nullable(),
  organizacoes: z.array(
    z.object({
      id: Uuid,
      slug: z.string(),
      nome: z.string(),
      tipo: OrganizacaoTipoSchema,
      nivelPermissao: NivelPermissaoSchema,
      /** `nivel4`: Nível 4 da Organização interna enxerga todas as fazendas (ADR-0012). */
      via: z.enum(["propria", "carteira", "nivel4"]),
    }),
  ),
  maxNivelPermissao: NivelPermissaoSchema.nullable(),
  /** `true` quando o vínculo `auth_user_id` foi criado nesta chamada. */
  vinculadoAgora: z.boolean(),
  /** O Admin é só da equipe Máxima: `false` para usuários de fazenda (e não vinculados). */
  acessoAdmin: z.boolean().default(false),
});
export type AuthMeResponse = z.infer<typeof AuthMeResponseSchema>;
