/**
 * Contratos (Zod) da API de Administração completa do Ecossistema Máxima IA
 * (migration 0003): Usuários & Papéis, Carteiras, Grupos WhatsApp, Sessões WAHA,
 * Concessões (edição/teste), Central de IA (Conexões e Funções de IA), Rotinas (agendamentos),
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
// Central de IA — Conexões de IA e Funções de IA (ADR-0014, migration 0010)
// ---------------------------------------------------------------------------
/** Tipos de Conexão de IA. */
export const LLM_PROVIDERS = ["anthropic", "google", "openai", "deepseek", "groq", "openai_compativel"] as const;
export const LlmProviderSchema = z.enum(LLM_PROVIDERS);
export type LlmProvider = z.infer<typeof LlmProviderSchema>;

export const LLM_PROVIDER_LABELS: Record<LlmProvider, string> = {
  anthropic: "Anthropic (Claude)",
  google: "Google Gemini",
  openai: "OpenAI",
  deepseek: "DeepSeek",
  groq: "Groq",
  openai_compativel: "Compatível com OpenAI",
};

/** Variável do servidor usada como reserva de emergência de cada tipo (`null`: o tipo não tem). */
export const LLM_PROVIDER_ENV_KEYS: Record<LlmProvider, string | null> = {
  anthropic: "ANTHROPIC_API_KEY",
  google: "GOOGLE_GENERATIVE_AI_API_KEY",
  openai: "OPENAI_API_KEY",
  deepseek: "DEEPSEEK_API_KEY",
  groq: "GROQ_API_KEY",
  openai_compativel: null,
};

/** Endpoint padrão de cada tipo (`null`: é obrigatório informar). */
export const LLM_PROVIDER_ENDPOINT_PADRAO: Record<LlmProvider, string | null> = {
  anthropic: "https://api.anthropic.com/v1",
  google: "https://generativelanguage.googleapis.com/v1beta",
  openai: "https://api.openai.com/v1",
  deepseek: "https://api.deepseek.com",
  groq: "https://api.groq.com/openai/v1",
  openai_compativel: null,
};

/** Tipos que servem para Transcrição (API `/audio/transcriptions` no padrão OpenAI). */
export const LLM_PROVIDERS_TRANSCRICAO: readonly LlmProvider[] = ["groq", "openai", "openai_compativel"];

/** Endpoint em uso: o informado na conexão ou o padrão do tipo. */
export function endpointDaConexao(provider: LlmProvider, baseUrl: string | null | undefined): string | null {
  const informado = baseUrl?.trim();
  return informado ? informado : LLM_PROVIDER_ENDPOINT_PADRAO[provider];
}

/** Funções de IA da plataforma. */
export const IA_FUNCOES = ["roteador", "executor", "auditor", "transcricao", "fala"] as const;
export const IaFuncaoSchema = z.enum(IA_FUNCOES);
export type IaFuncao = z.infer<typeof IaFuncaoSchema>;

export const IA_FUNCAO_LABELS: Record<IaFuncao, string> = {
  roteador: "Roteador",
  executor: "Executor",
  auditor: "Auditor",
  transcricao: "Transcrição",
  fala: "Fala",
};

export const IA_FUNCAO_DESCRICOES: Record<IaFuncao, string> = {
  roteador: "O Max e os Diretores: entendem o pedido e chamam o especialista certo.",
  executor: "Os especialistas e o Arquiteto: fazem o trabalho e respondem.",
  auditor: "Confere a resposta do Executor. Precisa ser de outra família de modelo.",
  transcricao: "Transforma áudio em texto (mensagens de voz do WhatsApp).",
  fala: "Transforma texto em voz. Ainda não está disponível.",
};

/** Natureza da função: modelo de linguagem, transcrição de áudio ou fala. */
export type IaFuncaoNatureza = "llm" | "transcricao" | "fala";
export const IA_FUNCAO_NATUREZA: Record<IaFuncao, IaFuncaoNatureza> = {
  roteador: "llm",
  executor: "llm",
  auditor: "llm",
  transcricao: "transcricao",
  fala: "fala",
};

/** Funções ainda desligadas: o lugar fica pronto na tela, sem efeito na plataforma. */
export const IA_FUNCOES_DESLIGADAS: readonly IaFuncao[] = ["fala"];

/** Tipos de conexão que podem atender a função. */
export function tiposDeConexaoDaFuncao(funcao: IaFuncao): readonly LlmProvider[] {
  const natureza = IA_FUNCAO_NATUREZA[funcao];
  if (natureza === "llm") return LLM_PROVIDERS;
  if (natureza === "transcricao") return LLM_PROVIDERS_TRANSCRICAO;
  return [];
}

/** Modelos de áudio (transcrição) e modelos que não conversam (embeddings, imagem, voz…). */
const MODELO_DE_AUDIO = /whisper|transcri/;
const MODELO_SEM_CONVERSA = /(^|[-_/.])(tts|embed|embedding|embeddings|dall-e|moderation|image|imagen|veo|rerank|speech|lyria|aqa)([-_/.]|$)|guard/;

/** O modelo serve para a função? Filtra a lista de modelos da conexão na tela (o campo livre continua aceito). */
export function modeloServeParaFuncao(funcao: IaFuncao, modelo: string): boolean {
  const m = modelo.trim().toLowerCase();
  if (!m) return false;
  const natureza = IA_FUNCAO_NATUREZA[funcao];
  if (natureza === "transcricao") return MODELO_DE_AUDIO.test(m);
  if (natureza === "llm") return !MODELO_DE_AUDIO.test(m) && !MODELO_SEM_CONVERSA.test(m);
  return false;
}

const ChaveApiSchema = z
  .string()
  .trim()
  .min(8)
  .max(512)
  .regex(/^\S+$/, "A chave de API não pode conter espaços.");
const NomeConexaoSchema = z.string().trim().min(2).max(120);

/** `POST /api/admin/ia/conexoes` — a chave é só de escrita: nunca volta em nenhuma resposta. */
export const CreateConexaoIaRequestSchema = z
  .object({
    provider: LlmProviderSchema,
    nome: NomeConexaoSchema,
    apiKey: ChaveApiSchema,
    /** `null`/ausente: endpoint padrão do tipo. Obrigatório para "Compatível com OpenAI". */
    baseUrl: HttpUrl.nullable().optional(),
    ativo: z.boolean().optional(),
  })
  .refine((v) => v.provider !== "openai_compativel" || !!v.baseUrl, {
    path: ["baseUrl"],
    message: "Informe o endpoint: conexões compatíveis com OpenAI não têm endpoint padrão.",
  });
export type CreateConexaoIaRequest = z.input<typeof CreateConexaoIaRequestSchema>;

/** `PUT /api/admin/ia/conexoes/:id` — o tipo não muda; a chave só é trocada quando enviada. */
export const UpdateConexaoIaRequestSchema = z
  .object({
    nome: NomeConexaoSchema.optional(),
    apiKey: ChaveApiSchema.optional(),
    baseUrl: HttpUrl.nullable().optional(),
    ativo: z.boolean().optional(),
  })
  .refine((v) => v.nome !== undefined || v.apiKey !== undefined || v.baseUrl !== undefined || v.ativo !== undefined, {
    message: "Informe ao menos um campo para alterar.",
  });
export type UpdateConexaoIaRequest = z.input<typeof UpdateConexaoIaRequestSchema>;

/** Modelo escolhido para uma função: conexão + nome do modelo nessa conexão. */
export const ModeloRefSchema = z.object({
  conexaoId: Uuid,
  modelo: z.string().trim().min(1).max(200),
});
export type ModeloRef = z.infer<typeof ModeloRefSchema>;

/** `PUT /api/admin/ia/funcoes/:funcao`. */
export const UpdateIaFuncaoRequestSchema = z
  .object({
    principal: ModeloRefSchema.nullable(),
    reserva: ModeloRefSchema.nullable().optional(),
    /** Ex.: `{ "idioma": "pt" }` na Transcrição. */
    parametros: z.record(z.string(), z.unknown()).optional(),
  })
  .refine((v) => !(v.reserva && !v.principal), { path: ["reserva"], message: "Escolha o modelo principal antes do reserva." });
export type UpdateIaFuncaoRequest = z.input<typeof UpdateIaFuncaoRequestSchema>;

export const ConexaoIaTesteStatusSchema = z.enum(["ok", "falha"]);

export const ConexaoIaSchema = z.object({
  id: Uuid,
  organizationId: Uuid,
  provider: LlmProviderSchema,
  nome: z.string(),
  /** Endpoint informado (`null`: padrão do tipo). */
  baseUrl: z.string().nullable(),
  /** Endpoint em uso: o informado ou o padrão do tipo. */
  endpoint: z.string().nullable(),
  ativo: z.boolean(),
  /** `true` quando há chave no cofre — o texto puro nunca sai do servidor. */
  hasKey: z.boolean(),
  /** Dica mascarada, ex.: `sk-ant…a1b2`. */
  keyHint: z.string().nullable(),
  /** Modelos listados pelo último teste da conexão. */
  modelos: z.array(z.string()),
  ultimoTesteEm: IsoDate.nullable(),
  ultimoTesteStatus: ConexaoIaTesteStatusSchema.nullable(),
  ultimoTesteMensagem: z.string().nullable(),
  /** Onde a conexão é usada, ex.: "Executor (principal)". */
  emUso: z.array(z.string()),
  criadoEm: IsoDate,
  atualizadoEm: IsoDate,
});
export type ConexaoIa = z.infer<typeof ConexaoIaSchema>;

/** Situação de uma função: o que a plataforma usa de fato agora. */
export const IaFuncaoSituacaoSchema = z.enum(["ok", "reserva", "ambiente", "sem_modelo", "desligada"]);
export type IaFuncaoSituacao = z.infer<typeof IaFuncaoSituacaoSchema>;
export const IA_FUNCAO_SITUACAO_LABELS: Record<IaFuncaoSituacao, string> = {
  ok: "Pronta",
  reserva: "No reserva",
  ambiente: "Variável do servidor",
  sem_modelo: "Sem modelo",
  desligada: "Desligada",
};

export const IaCandidatoOrigemSchema = z.enum(["principal", "reserva", "ambiente"]);
export type IaCandidatoOrigem = z.infer<typeof IaCandidatoOrigemSchema>;

/** Um degrau da cadeia de uma função, na ordem em que é tentado. */
export const IaCandidatoSchema = z.object({
  origem: IaCandidatoOrigemSchema,
  provider: LlmProviderSchema.nullable(),
  conexaoId: Uuid.nullable(),
  conexaoNome: z.string().nullable(),
  modelo: z.string(),
  familia: z.string(),
  utilizavel: z.boolean(),
  /** Por que o degrau é pulado (conexão desativada, chave ilegível, sem chave…). */
  motivo: z.string().nullable(),
});
export type IaCandidato = z.infer<typeof IaCandidatoSchema>;

export const IaFuncaoEstadoSchema = z.object({
  funcao: IaFuncaoSchema,
  principal: ModeloRefSchema.nullable(),
  reserva: ModeloRefSchema.nullable(),
  parametros: z.record(z.string(), z.unknown()),
  cadeia: z.array(IaCandidatoSchema),
  situacao: IaFuncaoSituacaoSchema,
  mensagem: z.string(),
  atualizadoPor: z.string().nullable(),
  atualizadoEm: IsoDate.nullable(),
});
export type IaFuncaoEstado = z.infer<typeof IaFuncaoEstadoSchema>;

export const IaAlertaTipoSchema = z.enum([
  "principal_falhou",
  "conexao_desativada",
  "chave_ilegivel",
  "sem_modelo",
  "modelo_do_agente_indisponivel",
]);
export type IaAlertaTipo = z.infer<typeof IaAlertaTipoSchema>;

export const IaAlertaSchema = z.object({
  funcao: IaFuncaoSchema.nullable(),
  tipo: IaAlertaTipoSchema,
  mensagem: z.string(),
  em: IsoDate,
});
export type IaAlerta = z.infer<typeof IaAlertaSchema>;

/** `GET /api/admin/ia` — Central de IA. */
export const CentralIaResponseSchema = z.object({
  /** Organização dona das conexões (a Máxima): as chaves valem para todas as Organizações. */
  organizationId: Uuid,
  conexoes: z.array(ConexaoIaSchema),
  funcoes: z.array(IaFuncaoEstadoSchema),
  /** Alertas recentes (reserva em uso, conexão desativada, chave ilegível…), mais novo primeiro. */
  alertas: z.array(IaAlertaSchema),
  /** Variáveis do servidor que servem de reserva de emergência. */
  ambiente: z.array(z.object({ provider: LlmProviderSchema, variavel: z.string(), configurada: z.boolean() })),
  /** Regra Cross-Model entre o Executor e o Auditor efetivos. */
  crossModel: z.object({ ok: z.boolean(), mensagem: z.string() }),
  /** `true` quando o servidor está sem chave-mestra persistente: gravar chaves é recusado. */
  cofreEfemero: z.boolean(),
});
export type CentralIaResponse = z.infer<typeof CentralIaResponseSchema>;

/** `POST /api/admin/ia/conexoes/:id/testar`. */
export const TestarConexaoIaResponseSchema = z.object({
  ok: z.boolean(),
  conexaoId: Uuid,
  provider: LlmProviderSchema,
  latencyMs: z.number().int().nonnegative(),
  statusCode: z.number().int().nullable(),
  modelos: z.array(z.string()),
  mensagem: z.string(),
  testadoEm: IsoDate,
});
export type TestarConexaoIaResponse = z.infer<typeof TestarConexaoIaResponseSchema>;

/** `POST /api/admin/ia/conexoes` — a conexão salva e o resultado do primeiro teste. */
export const SalvarConexaoIaResponseSchema = z.object({
  conexao: ConexaoIaSchema,
  teste: TestarConexaoIaResponseSchema.nullable(),
});
export type SalvarConexaoIaResponse = z.infer<typeof SalvarConexaoIaResponseSchema>;

/** `POST /api/admin/ia/funcoes/:funcao/testar` — uma chamada mínima pela cadeia da função. */
export const TestarIaFuncaoResponseSchema = z.object({
  ok: z.boolean(),
  funcao: IaFuncaoSchema,
  /** Quem respondeu: o principal, o reserva ou a variável do servidor. */
  respondeu: IaCandidatoOrigemSchema.nullable(),
  modelo: z.string().nullable(),
  latencyMs: z.number().int().nonnegative(),
  /** Trecho da resposta (LLM) ou da transcrição. */
  amostra: z.string().nullable(),
  tentativas: z.array(
    z.object({
      origem: IaCandidatoOrigemSchema,
      modelo: z.string(),
      ok: z.boolean(),
      mensagem: z.string(),
      latencyMs: z.number().int().nonnegative(),
    }),
  ),
  mensagem: z.string(),
  testadoEm: IsoDate,
});
export type TestarIaFuncaoResponse = z.infer<typeof TestarIaFuncaoResponseSchema>;

/** Modelo oferecido no Studio: vem das conexões ativas da Central de IA. */
export const StudioModeloOpcaoSchema = z.object({
  /** Valor gravado no agente: `conexao:<id>/<modelo>`. */
  valor: z.string(),
  modelo: z.string(),
  conexaoId: Uuid,
  conexaoNome: z.string(),
  provider: LlmProviderSchema,
  familia: z.string(),
});
export type StudioModeloOpcao = z.infer<typeof StudioModeloOpcaoSchema>;

/** O que uma Função de IA usa agora, para quem segue o padrão da plataforma. */
export const StudioModeloPadraoSchema = z.object({
  /** Ex.: "gemini-3-pro · Google" ou "anthropic/claude-haiku-5-5 · variável do servidor". */
  rotulo: z.string(),
  /** Família do modelo (regra Cross-Model). */
  familia: z.string(),
});
export type StudioModeloPadrao = z.infer<typeof StudioModeloPadraoSchema>;

/** `GET /api/admin/organizacoes/:orgId/studio/modelos`. */
export const StudioModelosResponseSchema = z.object({
  /** Modelo que o agente usa quando segue o padrão da plataforma, por função. */
  padrao: z.object({ roteador: StudioModeloPadraoSchema, executor: StudioModeloPadraoSchema, auditor: StudioModeloPadraoSchema }),
  /** Valor de `defaultModel` que faz um agente novo seguir o padrão da plataforma. */
  padraoAgenteNovo: z.string(),
  opcoes: z.array(StudioModeloOpcaoSchema),
});
export type StudioModelosResponse = z.infer<typeof StudioModelosResponseSchema>;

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

export const ModoEnvioRotinaSchema = z.enum(["bloqueada", "simulacao", "real"]);
export type ModoEnvioRotina = z.infer<typeof ModoEnvioRotinaSchema>;

/**
 * Rota própria, só Nível 4: a edição comum da rotina não muda o modo de envio. Liberar exige a `versao`
 * que a pessoa revisou (a mesma da lista e da prévia); se a rotina ou o destino mudou, o servidor responde 409.
 */
export const AlterarModoEnvioRequestSchema = z
  .strictObject({ modoEnvio: ModoEnvioRotinaSchema, versao: z.string().min(1).optional() })
  .refine((v) => v.modoEnvio === "bloqueada" || v.versao !== undefined, {
    path: ["versao"],
    message: "Informe a versão revisada da rotina para liberar.",
  });
export type AlterarModoEnvioRequest = z.input<typeof AlterarModoEnvioRequestSchema>;

const Contagem = z.number().int().nonnegative();
/** Mensagens de uma execução. `excecoes` = ações que não puderam ir ao responsável. */
export const ContagensExecucaoSchema = z.object({ enviadas: Contagem, falhas: Contagem, incertas: Contagem, adiadas: Contagem, excecoes: Contagem });
export type ContagensExecucao = z.infer<typeof ContagensExecucaoSchema>;

/** O que houve por último com a rotina. `em` é a hora prevista, quando havia uma. */
export const UltimaOcorrenciaSchema = z.object({
  em: IsoDate,
  origem: z.enum(["automatica", "manual"]),
  situacao: z.enum(["concluida", "com_falhas", "falhou", "simulada", "nao_executada", "perdida", "interrompida", "bloqueada"]),
  motivo: z.string().nullable(),
  contagens: ContagensExecucaoSchema.optional(),
});
export type UltimaOcorrencia = z.infer<typeof UltimaOcorrenciaSchema>;

export const AgendamentoResponseSchema = z.object({
  id: Uuid,
  organizationId: Uuid,
  agentId: z.string(),
  sopId: z.string().nullable(),
  cronExpr: z.string(),
  timezone: z.string(),
  payload: z.record(z.string(), z.unknown()),
  ativo: z.boolean(),
  modoEnvio: ModoEnvioRotinaSchema,
  ultimaExecucaoEm: IsoDate.nullable(),
  /** Impressão do conteúdo, do horário e do destino: muda quando qualquer um deles muda. */
  versao: z.string(),
  ultimaOcorrencia: UltimaOcorrenciaSchema.optional(),
});
export type AgendamentoResponse = z.infer<typeof AgendamentoResponseSchema>;

/** "Executar agora" vale para a versão que a pessoa tinha na tela; se mudou, o servidor responde 409. */
export const ExecutarAgendamentoRequestSchema = z.strictObject({ versao: z.string().min(1) });
export type ExecutarAgendamentoRequest = z.input<typeof ExecutarAgendamentoRequestSchema>;

export const ExecutarAgendamentoResponseSchema = z.object({
  /** `false` também quando só parte das mensagens falhou ou ficou sem confirmação. */
  ok: z.boolean(),
  contagens: ContagensExecucaoSchema.optional(),
  agendamento: AgendamentoResponseSchema,
  correlationId: z.string(),
  texto: z.string(),
  latencyMs: z.number().int().nonnegative(),
  executadoEm: IsoDate,
  erro: z.string().optional(),
});
export type ExecutarAgendamentoResponse = z.infer<typeof ExecutarAgendamentoResponseSchema>;

/** Prévia: monta as mensagens com dados reais, sem enviar nem gravar o texto. */
export const PreviaAgendamentoResponseSchema = z.object({
  ok: z.boolean(),
  /** Versão da rotina que gerou esta prévia: é ela que a liberação confere. */
  versao: z.string(),
  correlationId: z.string(),
  mensagens: z.array(
    z.object({
      /** Contato mascarado (`***1234`, `grupo:***1234`). */
      para: z.string(),
      titulo: z.string().nullable(),
      canal: z.enum(["grupo", "privado"]),
      texto: z.string(),
    }),
  ),
  /** Pessoas fora do limite do horário: ficam para a próxima execução. "Executar agora" manda para todas. */
  adiadas: z.number().int().nonnegative().optional(),
  /** Quem não recebe e por quê, quando a rotina segue para os outros. */
  avisos: z.array(z.string()).optional(),
  /** O que a rotina disse ao terminar, quando nenhuma mensagem sairia. */
  resumo: z.string().nullable(),
  erro: z.string().optional(),
});
export type PreviaAgendamentoResponse = z.infer<typeof PreviaAgendamentoResponseSchema>;

/** Simulação: o caminho inteiro com envio falso. Só contagens, sem texto nem contato. */
export const SimularAgendamentoResponseSchema = z.object({
  ok: z.boolean(),
  versao: z.string(),
  correlationId: z.string(),
  mensagens: z.number().int().nonnegative(),
  caracteres: z.number().int().nonnegative(),
  erro: z.string().optional(),
});
export type SimularAgendamentoResponse = z.infer<typeof SimularAgendamentoResponseSchema>;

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
