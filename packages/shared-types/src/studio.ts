/**
 * Contratos do Máxima Agent Studio (CRUD em tempo real de Agentes e POPs + Playground).
 *
 * Fonte única dos formatos trocados entre `@maxima/governance-db`, `@maxima/mastra-server`
 * (REST `/api/admin/organizacoes/:orgId/agentes|skills` e `POST /api/chat/simulate`) e
 * `@maxima/admin-web`. Termos canônicos em português conforme `GLOSSARY.md`.
 */
import { z } from "zod";
import { CarteiraEntrySchema, NivelPermissaoSchema } from "./domain.js";
import { AgentDefinitionSchema, AgentFrontSchema, CANONICAL_AGENT_IDS } from "./hierarchy.js";
import { SkillPopFrontmatterSchema } from "./governance.js";
import { familiaDoValorDeModelo } from "./modelos.js";

// ---------------------------------------------------------------------------
// Agentes estruturais (Nível 0) — nunca podem ser apagados (ADR-0010)
// ---------------------------------------------------------------------------
export const STRUCTURAL_AGENT_IDS = [
  CANONICAL_AGENT_IDS.ORQUESTRADOR,
  CANONICAL_AGENT_IDS.AUDITOR_CROSS_MODEL,
  CANONICAL_AGENT_IDS.ARQUITETO_AGENTES,
] as const;
export type StructuralAgentId = (typeof STRUCTURAL_AGENT_IDS)[number];

export function isStructuralAgentId(agentId: string): agentId is StructuralAgentId {
  return (STRUCTURAL_AGENT_IDS as readonly string[]).includes(agentId);
}

const CANONICAL_ID_SET = new Set<string>(Object.values(CANONICAL_AGENT_IDS));
export function isCanonicalAgentId(agentId: string): boolean {
  return CANONICAL_ID_SET.has(agentId);
}

/** Slug de id de agente customizado: minúsculas, dígitos e hífens (ex.: `fazenda-sanidade-lote`). */
export const AgentIdSlugSchema = z
  .string()
  .min(3)
  .max(64)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "Use apenas letras minúsculas, números e hífens.");

// ---------------------------------------------------------------------------
// Família de modelo (independência cross-model do Auditor)
// ---------------------------------------------------------------------------
/**
 * Família do modelo do agente: id do Model Router (`anthropic/claude-sonnet-5-5` → `anthropic`)
 * ou referência da Central de IA (`conexao:<id>/llama-3.3-70b` → `meta`). Ver `modelos.ts`.
 */
export function modelFamilyOf(modelId: string): string {
  return familiaDoValorDeModelo(modelId);
}

/** `true` quando executor e auditor pertencem a famílias DIFERENTES (exigência do ADR-0007). */
export function isCrossModelIndependent(executorModel: string, auditorModel: string): boolean {
  return modelFamilyOf(executorModel) !== modelFamilyOf(auditorModel);
}

/** Catálogo de modelos oferecido no Studio (strings do Mastra Model Router). */
export const STUDIO_MODEL_OPTIONS = [
  { id: "anthropic/claude-sonnet-5-5", label: "Claude Sonnet 5.5", family: "anthropic" },
  { id: "anthropic/claude-haiku-5-5", label: "Claude Haiku 5.5", family: "anthropic" },
  { id: "anthropic/claude-opus-5-5", label: "Claude Opus 5.5", family: "anthropic" },
  { id: "google/gemini-3.1-pro-preview", label: "Gemini 3.1 Pro", family: "google" },
  { id: "openai/gpt-5.2", label: "GPT-5.2", family: "openai" },
] as const;

// ---------------------------------------------------------------------------
// Treinamento do agente
// ---------------------------------------------------------------------------
export const FewShotExampleSchema = z.object({
  /** Mensagem do usuário exatamente como chega no WhatsApp. */
  userMessage: z.string().min(1),
  /** Comportamento esperado (ex.: "pergunta o lote antes de calcular"). */
  expectedBehavior: z.string().min(1),
  /** Resposta padrão-ouro, concisa, no tom Máxima. */
  idealResponse: z.string().min(1),
});
export type FewShotExample = z.infer<typeof FewShotExampleSchema>;

export const AgentTrainingConfigSchema = z.object({
  systemInstructions: z.string().default(""),
  toneRules: z.array(z.string().min(1)).default([]),
  antiOverflowRules: z.array(z.string().min(1)).default([]),
  fewShotExamples: z.array(FewShotExampleSchema).default([]),
  customParameters: z.record(z.string(), z.unknown()).default({}),
});
export type AgentTrainingConfig = z.infer<typeof AgentTrainingConfigSchema>;

export function emptyTrainingConfig(): AgentTrainingConfig {
  return { systemInstructions: "", toneRules: [], antiOverflowRules: [], fewShotExamples: [], customParameters: {} };
}

// ---------------------------------------------------------------------------
// Origem e visão efetiva do agente
// ---------------------------------------------------------------------------
/**
 * Origem persistida no GovernanceStore (`agentes_dinamicos.origin`):
 * - `canonical_override`: ajuste de um agente canônico (Git) nesta camada;
 * - `modelo_override`: ajuste, numa fazenda, de um agente criado no Modelo Fazenda (ADR-0012);
 * - `custom`: agente criado nesta camada (exclusivo dela);
 * - `architect_sandbox`: proposto pelo Arquiteto.
 */
export const AgentOriginSchema = z.enum(["canonical_override", "modelo_override", "custom", "architect_sandbox"]);
export type AgentOrigin = z.infer<typeof AgentOriginSchema>;

/** Origens que são AJUSTE de um agente herdado (definição parcial; status `null` = herda). */
export const ORIGENS_DE_AJUSTE: readonly AgentOrigin[] = ["canonical_override", "modelo_override"];
export function ehOrigemDeAjuste(origin: AgentOrigin): boolean {
  return ORIGENS_DE_AJUSTE.includes(origin);
}

/** Origem exibida no Studio: `canonical` = template do Git sem override na Organização. */
export const AgentSourceSchema = z.enum(["canonical", "canonical_override", "modelo_override", "custom", "architect_sandbox"]);
export type AgentSource = z.infer<typeof AgentSourceSchema>;

export const AgentStatusSchema = z.enum(["ativo", "sandbox", "inativo"]);
export type AgentStatus = z.infer<typeof AgentStatusSchema>;

/**
 * Diretoria do organograma da Máxima a que o agente pertence (ADR-0011). Vem da identidade
 * canônica; customizados herdam a do seu Diretor e, sem ela, caem em `Outros`.
 */
export const DiretoriaAgenteSchema = z.enum([
  "Estrutural",
  "Máxima — Diretoria de Operações",
  "Máxima — Diretoria de Expansão",
  "Fazenda",
  "Ponte B2B",
  "Outros",
]);
export type DiretoriaAgente = z.infer<typeof DiretoriaAgenteSchema>;

// ---------------------------------------------------------------------------
// Herança (selos do Studio)
// ---------------------------------------------------------------------------
/** Camada onde o agente nasce. */
export const CamadaOrigemSchema = z.enum(["padrao", "modelo_fazenda", "organizacao"]);
export type CamadaOrigem = z.infer<typeof CamadaOrigemSchema>;

/**
 * Estado do agente no catálogo exibido:
 * - `padrao`: como veio da camada de cima (Git, ou Modelo quando o catálogo é uma fazenda), sem ajuste aqui;
 * - `ajustado`: herdado, com ajuste nesta camada;
 * - `exclusivo`: criado nesta camada (não existe na camada de cima).
 */
export const EstadoHerancaSchema = z.enum(["padrao", "ajustado", "exclusivo"]);
export type EstadoHeranca = z.infer<typeof EstadoHerancaSchema>;

export const HerancaAgenteSchema = z.object({
  origem: CamadaOrigemSchema,
  estado: EstadoHerancaSchema,
  /** Campos da definição ajustados nesta camada. */
  camposAjustados: z.array(z.string()).default([]),
  /** Seções do treinamento ajustadas nesta camada. */
  secoesAjustadas: z.array(z.string()).default([]),
  /** O status foi ajustado nesta camada (`false` = herda). */
  statusAjustado: z.boolean().default(false),
  /** Na fazenda: o Modelo também ajustou este agente (algo veio do Modelo, não do Git). */
  ajustadoNoModelo: z.boolean().default(false),
});
export type HerancaAgente = z.infer<typeof HerancaAgenteSchema>;

/** Agente oculto no catálogo (painel "Agentes ocultos"). */
export const AgenteOcultoSchema = z.object({
  agentId: z.string(),
  nome: z.string(),
  /** Onde foi ocultado: nesta camada (pode restaurar aqui) ou no Modelo (só o Modelo restaura). */
  ocultoEm: z.enum(["organizacao", "modelo_fazenda"]),
  podeRestaurar: z.boolean(),
});
export type AgenteOculto = z.infer<typeof AgenteOcultoSchema>;

/** Agente efetivo de uma Organização (catálogo canônico ⊕ overrides/customizados − tombstones). */
export const EffectiveAgentSchema = AgentDefinitionSchema.extend({
  trainingConfig: AgentTrainingConfigSchema,
  source: AgentSourceSchema,
  /** Nível 0 estrutural: treinamento editável, exclusão proibida. */
  isStructural: z.boolean(),
  /** Pode ser apagado (custom/arquiteto: hard delete; canônico: tombstone na Organização). */
  deletable: z.boolean(),
  irreversibleActions: z.array(z.string()).default([]),
  dynamicRecordId: z.string().nullable().default(null),
  atualizadoEm: z.string().nullable().default(null),
  /** Ausente em respostas antigas/preview offline: o Admin Web herda do Diretor ou usa "Outros". */
  diretoria: DiretoriaAgenteSchema.optional(),
  /** Herança por camada (ADR-0012): de onde vem e o que foi ajustado nesta camada. */
  heranca: HerancaAgenteSchema.optional(),
  /**
   * Central de IA (ADR-0014): valor de `defaultModel` que significa "Padrão da plataforma".
   * Com ele, quem escolhe o modelo é a Função de IA do agente (`funcaoIa`).
   */
  modeloPadrao: z.string().optional(),
  /** Função de IA que atende o agente quando ele segue o padrão da plataforma. */
  funcaoIa: z.enum(["roteador", "executor", "auditor"]).optional(),
});
export type EffectiveAgent = z.infer<typeof EffectiveAgentSchema>;

/** `GET /api/admin/organizacoes/:orgId/agentes[?escopo=modelo_fazenda]`. */
export interface ListaAgentesEfetivosResponse {
  total: number;
  agentes: EffectiveAgent[];
  /** Ids ocultos (compatibilidade). */
  ocultos: string[];
  /** Ocultos com nome e se esta camada pode restaurar. */
  ocultosDetalhe?: AgenteOculto[];
  /** Equipe exibida: `maxima`, `modelo_fazenda` ou `fazenda`. */
  equipe?: "maxima" | "modelo_fazenda" | "fazenda";
}

// ---------------------------------------------------------------------------
// Requests REST do Studio — Agentes
// ---------------------------------------------------------------------------
/** Identidade de quem aprova/atua (Nível efetivo sempre recalculado pelo GovernanceStore). */
export const AtorRefSchema = z.object({ userId: z.string().uuid(), organizationId: z.string().uuid() });
export type AtorRef = z.infer<typeof AtorRefSchema>;

const EditableAgentFields = {
  nome: z.string().min(2),
  descricao: z.string().min(5),
  front: AgentFrontSchema,
  parentDirectorId: z.string().nullable(),
  minNivelPermissao: NivelPermissaoSchema,
  defaultModel: z.string().min(3),
  auditorModel: z.string().min(3).optional(),
  deterministicToolIds: z.array(z.string()),
  requiredExternalCapabilities: z.array(z.string()),
  skillIds: z.array(z.string()),
  requiresCrossModelAudit: z.boolean(),
  hasIrreversibleActions: z.boolean(),
  status: AgentStatusSchema,
};

/** `POST /api/admin/organizacoes/:orgId/agentes` — cria agente customizado (Nível 1 ou 2). */
export const CreateAgentRequestSchema = z.object({
  id: AgentIdSlugSchema,
  nome: EditableAgentFields.nome,
  descricao: EditableAgentFields.descricao,
  tier: z.union([z.literal(1), z.literal(2)]),
  front: AgentFrontSchema.exclude(["estrutural"]),
  parentDirectorId: z.string().nullable().default(null),
  minNivelPermissao: NivelPermissaoSchema.default(0),
  defaultModel: z.string().min(3).optional(),
  auditorModel: z.string().min(3).optional(),
  deterministicToolIds: z.array(z.string()).default([]),
  requiredExternalCapabilities: z.array(z.string()).default([]),
  skillIds: z.array(z.string()).default([]),
  requiresCrossModelAudit: z.boolean().default(false),
  hasIrreversibleActions: z.boolean().default(false),
  /** `ativo` = publicação imediata (exige Nível 4 do ator); `sandbox` = padrão seguro. */
  status: AgentStatusSchema.default("sandbox"),
  trainingConfig: AgentTrainingConfigSchema.optional(),
  ator: AtorRefSchema.optional(),
});
export type CreateAgentRequest = z.input<typeof CreateAgentRequestSchema>;

/** `PUT /api/admin/organizacoes/:orgId/agentes/:agentId` — patch parcial. */
export const UpdateAgentRequestSchema = z
  .object({ ...EditableAgentFields, trainingConfig: AgentTrainingConfigSchema })
  .partial()
  .extend({
    ator: AtorRefSchema.optional(),
    /**
     * Só no Modelo Fazenda: aplica também nas fazendas com ajuste próprio nas partes
     * alteradas (apaga o ajuste daquela parte nelas). Padrão: respeita os ajustes.
     */
    aplicarEmTodas: z.boolean().optional(),
  });
export type UpdateAgentRequest = z.input<typeof UpdateAgentRequestSchema>;

/** `POST /api/admin/organizacoes/:orgId/agentes/:agentId/clonar`. */
export const CloneAgentRequestSchema = z.object({
  novoAgentId: AgentIdSlugSchema,
  novoNome: z.string().min(2),
  parentDirectorId: z.string().nullable().optional(),
  status: AgentStatusSchema.default("sandbox"),
  ator: AtorRefSchema.optional(),
});
export type CloneAgentRequest = z.input<typeof CloneAgentRequestSchema>;

export const DeleteAgentResultSchema = z.object({
  agentId: z.string(),
  /** `hard_delete` (custom/arquiteto) ou `tombstone` (template canônico oculto nesta Organização). */
  modo: z.enum(["hard_delete", "tombstone"]),
});
export type DeleteAgentResult = z.infer<typeof DeleteAgentResultSchema>;

// ---------------------------------------------------------------------------
// POPs / Skills (`SKILL.md`) com histórico de versões
// ---------------------------------------------------------------------------
/**
 * Origem do POP exibido: `canonical_git` (só Git), `modelo_fazenda` (versão do Modelo Fazenda,
 * herdada pela fazenda), `organization_override` (versão desta camada sobre um POP herdado) e
 * `custom` (POP criado nesta camada).
 */
export const SkillSourceSchema = z.enum(["canonical_git", "modelo_fazenda", "organization_override", "custom"]);
export type SkillSource = z.infer<typeof SkillSourceSchema>;

/** Snapshot imutável de uma versão de POP da Organização (`skills_dinamicas`). */
export const SkillVersionRecordSchema = z.object({
  id: z.string(),
  organizationId: z.string(),
  skillName: z.string(),
  agentId: z.string(),
  versao: z.number().int().min(1),
  status: AgentStatusSchema,
  frontmatter: SkillPopFrontmatterSchema,
  instructions: z.string(),
  references: z.record(z.string(), z.string()).default({}),
  notaVersao: z.string().nullable().default(null),
  criadoPor: z.string().nullable().default(null),
  criadoEm: z.string(),
  deletedAt: z.string().nullable().default(null),
});
export type SkillVersionRecord = z.infer<typeof SkillVersionRecordSchema>;

/**
 * Baseline canônico do Git para permitir diff já no 1º override da Organização (SAA-31a/S4).
 * `rawMarkdown` é a serialização canônica (`serializeSkillMarkdown` do `@maxima/sop-engine`):
 * frontmatter YAML + corpo Markdown do POP no Git.
 */
export const SkillBaselineCanonicoSchema = z.object({
  origem: z.literal("canonical_git"),
  skillName: z.string(),
  frontmatter: SkillPopFrontmatterSchema,
  instructions: z.string(),
  references: z.record(z.string(), z.string()).default({}),
  rawMarkdown: z.string(),
});
export type SkillBaselineCanonico = z.infer<typeof SkillBaselineCanonicoSchema>;

/**
 * Resposta de `GET /api/admin/organizacoes/:orgId/skills/:skillName/versoes`:
 * `versoes` mantém o contrato anterior (mais recente primeiro) e `canonico` traz o baseline
 * do Git (`null` para POP exclusivo de Organização/Modelo, sem equivalente no Git).
 */
export const SkillVersionsResponseSchema = z.object({
  skillName: z.string(),
  versoes: z.array(SkillVersionRecordSchema),
  canonico: SkillBaselineCanonicoSchema.nullable().default(null),
});
export type SkillVersionsResponse = z.infer<typeof SkillVersionsResponseSchema>;

/** Entrada da listagem `GET /api/admin/organizacoes/:orgId/skills`. */
export const SkillCatalogEntrySchema = z.object({
  name: z.string(),
  agentId: z.string(),
  directorId: z.string(),
  description: z.string(),
  source: SkillSourceSchema,
  status: AgentStatusSchema,
  /** Versão semântica do frontmatter (`version`). */
  version: z.string(),
  /** Número da versão na Organização (null = apenas Git). */
  versao: z.number().int().nullable(),
  /** Existe versão da Organização sobrepondo o POP canônico do Git. */
  hasOverride: z.boolean(),
  deletable: z.boolean(),
  frontmatter: SkillPopFrontmatterSchema,
  instructions: z.string(),
  references: z.record(z.string(), z.string()).default({}),
  atualizadoEm: z.string().nullable().default(null),
  /** Herança por camada (ADR-0012): POP herdado (Git/Modelo), ajustado aqui ou exclusivo desta camada. */
  heranca: z
    .object({
      origem: CamadaOrigemSchema,
      estado: EstadoHerancaSchema,
      /** Na fazenda: o Modelo tem versão própria deste POP. */
      ajustadoNoModelo: z.boolean().default(false),
    })
    .optional(),
});
export type SkillCatalogEntry = z.infer<typeof SkillCatalogEntrySchema>;

/**
 * `POST /skills` e `PUT /skills/:skillName`. Aceita o `SKILL.md` bruto (`skillMarkdown`)
 * OU o par estruturado (`frontmatter` + `instructions`). Sempre validado por
 * `validateSkillPopDocument` do `@maxima/sop-engine` antes de persistir.
 */
export const UpsertSkillRequestSchema = z.object({
  skillMarkdown: z.string().min(20).optional(),
  frontmatter: SkillPopFrontmatterSchema.optional(),
  instructions: z.string().min(20).optional(),
  references: z.record(z.string(), z.string()).optional(),
  status: AgentStatusSchema.optional(),
  notaVersao: z.string().max(500).optional(),
  ator: AtorRefSchema.optional(),
  /** Só no Modelo Fazenda: apaga as versões próprias das fazendas deste POP (passam a seguir o Modelo). */
  aplicarEmTodas: z.boolean().optional(),
});
export type UpsertSkillRequest = z.input<typeof UpsertSkillRequestSchema>;

// ---------------------------------------------------------------------------
// Playground Multi-Persona (`POST /api/chat/simulate`)
// ---------------------------------------------------------------------------
export const PlaygroundChannelSchema = z.enum(["whatsapp_dm", "whatsapp_group"]);
export type PlaygroundChannel = z.infer<typeof PlaygroundChannelSchema>;

export const PlaygroundSimulateRequestSchema = z.object({
  senderPhone: z.string().min(8),
  text: z.string().min(1),
  sessionId: z.string().optional(),
  chatId: z.string().optional(),
  isGroup: z.boolean().optional(),
  /** Atalho para `isGroup` (o Playground envia `channel`). */
  channel: PlaygroundChannelSchema.optional(),
  mentionsBot: z.boolean().optional(),
  senderName: z.string().optional(),
  deliver: z.boolean().optional(),
  /** `orquestrador` (padrão, Ponto Único com roteamento) ou id de um agente específico (teste direto). */
  targetAgentId: z.string().optional(),
  /** Organização cliente alvo da Carteira (pula a desambiguação). */
  targetOrganizationId: z.string().uuid().optional(),
  /** Identificador da conversa no Playground (isola a memória por sessão e rotaciona em "Limpar conversa"). */
  sessionThreadId: z.string().min(1).max(160).optional(),
  /**
   * Quando presente (junto com `sessionThreadId` UUID), o turno é salvo como Conversa do
   * Playground do operador (`x-operator-id`, injetado pelo proxy do Admin Web).
   */
  playgroundConversa: z
    .object({
      organizationId: z.string().uuid(),
      personaUserId: z.string().uuid().nullable().optional(),
      personaNome: z.string().max(200).optional(),
      alvo: z.string().min(1).max(120),
      targetOrganizationId: z.string().uuid().nullable().optional(),
    })
    .optional(),
});
export type PlaygroundSimulateRequest = z.input<typeof PlaygroundSimulateRequestSchema>;

export const PlaygroundToolCallSchema = z.object({
  agentId: z.string(),
  toolId: z.string(),
  input: z.unknown(),
  output: z.unknown(),
  organizationId: z.string(),
  at: z.string(),
  error: z.string().optional(),
  /** `deterministica` (função pura TS) ou `externa` (Concessão de Ferramenta / MCP / HTTP). */
  kind: z.enum(["deterministica", "externa"]),
});
export type PlaygroundToolCall = z.infer<typeof PlaygroundToolCallSchema>;

export const PlaygroundLoadedSkillSchema = z.object({
  name: z.string(),
  agentId: z.string(),
  version: z.string(),
  source: z.enum(["canonical_git", "organization_override", "architect_sandbox"]),
});
export type PlaygroundLoadedSkill = z.infer<typeof PlaygroundLoadedSkillSchema>;

export const PlaygroundGuardrailEventSchema = z.object({
  guard: z.string(),
  agentId: z.string(),
  motivo: z.string(),
});
export type PlaygroundGuardrailEvent = z.infer<typeof PlaygroundGuardrailEventSchema>;

export const PlaygroundRoutingSchema = z.object({
  directorId: z.string().nullable(),
  specialistId: z.string().nullable(),
  architect: z.boolean(),
  score: z.number(),
  motivo: z.string(),
});

export const PlaygroundSimulateResponseSchema = z.object({
  correlationId: z.string(),
  status: z.enum([
    "respondido",
    "negado",
    "desambiguacao",
    "bloqueado",
    "nao_autorizado",
    "aguardando_aprovacao",
    "erro",
  ]),
  resposta: z.string(),
  chatId: z.string(),
  sessionId: z.string(),
  organizationId: z.string().nullable(),
  effectiveOrganizationId: z.string().nullable(),
  routing: PlaygroundRoutingSchema.nullable(),
  /** Trilha de delegação (ex.: orquestrador → dir-negocios-pecuaria → fazenda-confinamento). */
  trail: z.array(z.string()),
  loadedSkills: z.array(PlaygroundLoadedSkillSchema),
  /** Registro completo (input + output) de cada Ferramenta Determinística/Externa executada. */
  toolLog: z.array(PlaygroundToolCallSchema),
  toolCalls: z.array(z.object({ agentId: z.string(), toolId: z.string(), input: z.unknown(), kind: z.enum(["deterministica", "externa"]) })),
  toolResults: z.array(z.object({ agentId: z.string(), toolId: z.string(), output: z.unknown(), error: z.string().optional() })),
  toolResolutions: z.array(
    z.object({ agentId: z.string(), organizationId: z.string(), toolIds: z.array(z.string()), missing: z.array(z.string()) }),
  ),
  guardrailEvents: z.array(PlaygroundGuardrailEventSchema),
  telaVermelhaId: z.string().nullable(),
  workflowRunId: z.string().nullable(),
  delivered: z.boolean(),
  latencyMs: z.number().nonnegative(),
  modelUsed: z.string().nullable(),
  targetAgentId: z.string(),
  mode: z.enum(["orquestrador", "direto"]),
});
export type PlaygroundSimulateResponse = z.infer<typeof PlaygroundSimulateResponseSchema>;

// ---------------------------------------------------------------------------
// Playground ao vivo (`POST /api/chat/simulate/stream`) — NDJSON, um evento por linha
// ---------------------------------------------------------------------------
export const PLAYGROUND_STREAM_CONTENT_TYPE = "application/x-ndjson";

/** Etapas do Workflow Crítico (auditoria de 3 camadas) exibidas ao vivo. */
export const PlaygroundStreamStageSchema = z.enum(["executor", "auditor", "aprovacao_humana", "finalizacao"]);
export type PlaygroundStreamStage = z.infer<typeof PlaygroundStreamStageSchema>;

const ToolKindSchema = z.enum(["deterministica", "externa"]);

export const PlaygroundStreamEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("start"),
    correlationId: z.string(),
    targetAgentId: z.string(),
    mode: z.enum(["orquestrador", "direto"]),
    modelUsed: z.string().nullable(),
    critico: z.boolean().optional(),
  }),
  z.object({ type: z.literal("routing"), routing: PlaygroundRoutingSchema }),
  /** Um agente começou a trabalhar (hop de delegação). */
  z.object({
    type: z.literal("agent"),
    agentId: z.string(),
    /** Agente que delegou (ausente quando o pedido veio de fora). */
    de: z.string().optional(),
    /** O que o delegante pediu, cortado. */
    mensagem: z.string().optional(),
    /** `fim`: o agente entregou a parte dele, com `resposta` cortada. Ausente = começou. */
    fase: z.literal("fim").optional(),
    resposta: z.string().optional(),
  }),
  z.object({ type: z.literal("skills"), agentId: z.string(), skills: z.array(PlaygroundLoadedSkillSchema) }),
  z.object({
    type: z.literal("tool-resolution"),
    agentId: z.string(),
    toolIds: z.array(z.string()),
    missing: z.array(z.string()),
  }),
  z.object({
    type: z.literal("tool-start"),
    id: z.string(),
    agentId: z.string(),
    toolId: z.string(),
    input: z.unknown(),
    kind: ToolKindSchema,
  }),
  z.object({
    type: z.literal("tool-end"),
    id: z.string(),
    output: z.unknown().optional(),
    error: z.string().optional(),
    durationMs: z.number().nonnegative(),
  }),
  z.object({ type: z.literal("guardrail"), guard: z.string(), agentId: z.string(), motivo: z.string() }),
  z.object({ type: z.literal("stage"), stage: PlaygroundStreamStageSchema, state: z.enum(["running", "done"]) }),
  /** Delta do texto final (somente agente de topo; nunca no Workflow Crítico). */
  z.object({ type: z.literal("text-delta"), delta: z.string() }),
  /** Fonte da verdade: substitui todo texto parcial acumulado. */
  z.object({ type: z.literal("final"), response: PlaygroundSimulateResponseSchema }),
  z.object({ type: z.literal("error"), code: z.string(), message: z.string() }),
  z.object({ type: z.literal("ping") }),
]);
export type PlaygroundStreamEvent = z.infer<typeof PlaygroundStreamEventSchema>;
/** Eventos emitidos pelo runtime (sem `final`/`ping`, que são do transporte). */
export type PlaygroundRunEvent = Exclude<PlaygroundStreamEvent, { type: "final" | "ping" | "error" }>;

/** Persona selecionável no Playground (`GET /api/admin/organizacoes/:orgId/personas`). */
export const PlaygroundPersonaSchema = z.object({
  userId: z.string(),
  organizationId: z.string(),
  nome: z.string(),
  telefoneWhatsapp: z.string(),
  maxNivelPermissao: NivelPermissaoSchema,
  papeis: z.array(z.string()),
  carteira: z.array(CarteiraEntrySchema),
  grupos: z.array(z.object({ wahaGroupId: z.string(), nome: z.string() })),
});
export type PlaygroundPersona = z.infer<typeof PlaygroundPersonaSchema>;

// ---------------------------------------------------------------------------
// Conversas do Playground (histórico salvo por operador — `/api/chat/conversas`)
// ---------------------------------------------------------------------------
export const PlaygroundTurnoEstadoSchema = z.enum(["ok", "erro", "interrompido"]);
export type PlaygroundTurnoEstado = z.infer<typeof PlaygroundTurnoEstadoSchema>;

/** Evento do stream gravado com o instante relativo (ms desde o envio) — reconstrói a timeline. */
export const PlaygroundEventoGravadoSchema = z.object({
  t: z.number().int().nonnegative(),
  evento: PlaygroundStreamEventSchema,
});
export type PlaygroundEventoGravado = z.infer<typeof PlaygroundEventoGravadoSchema>;

export interface PlaygroundTurnoSalvo {
  id: string;
  ordem: number;
  personaNome: string;
  canal: PlaygroundChannel;
  alvo: string;
  texto: string;
  enviadoEm: string;
  estado: PlaygroundTurnoEstado;
  resposta: PlaygroundSimulateResponse | null;
  /** `organizacoes`: as que o turno sem resposta usou; só o servidor lê, para decidir quem abre a conversa. */
  erro: { code: string; message: string; organizacoes?: string[] } | null;
  eventos: PlaygroundEventoGravado[];
  duracaoMs: number | null;
}

export interface PlaygroundConversaResumo {
  id: string;
  organizationId: string;
  titulo: string;
  personaUserId: string | null;
  personaNome: string | null;
  canal: PlaygroundChannel;
  alvo: string;
  targetOrganizationId: string | null;
  /** `persona:canal` → sessão WAHA usada na conversa. */
  sessoes: Record<string, string>;
  totalTurnos: number;
  criadoEm: string;
  atualizadoEm: string;
}

export interface PlaygroundConversaDetalhe extends PlaygroundConversaResumo {
  turnos: PlaygroundTurnoSalvo[];
}

export const RenomearPlaygroundConversaSchema = z.object({ titulo: z.string().trim().min(1).max(120) });
