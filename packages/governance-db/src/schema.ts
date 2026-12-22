/**
 * Schema Drizzle do banco de GOVERNANÇA da plataforma Ecossistema Máxima IA.
 *
 * REGRA ABSOLUTA (ADR-0002 / ADR-0008): este banco NUNCA armazena dados
 * transacionais ou operacionais de negócio (gado, custos, extratos bancários,
 * notas fiscais, estoque, pedidos). Apenas:
 *   - estrutura multi-tenant (Organizações, Unidades),
 *   - RBAC (Usuários, Papéis, atribuições) e Carteiras,
 *   - Concessões de Ferramenta + cofre de credenciais cifradas,
 *   - Provedores de IA da Organização (chaves cifradas no cofre),
 *   - definições dinâmicas de agentes/skills (arquiteto-agentes, sandbox, Modelo Fazenda),
 *   - Pedidos de Agente das fazendas (tabela `solicitacoes_agente`),
 *   - Telas Vermelhas / Aprovações Humanas,
 *   - agendamentos por Organização (cron),
 *   - registro de sessões/grupos WAHA,
 *   - Conversas do Playground (simulações salvas por operador do Admin Web),
 *   - audit log imutável (append-only).
 *
 * Toda tabela tenant-scoped possui `organization_id uuid NOT NULL`, índices com
 * `organization_id` na liderança e RLS com FORCE (ver drizzle/0001_*.sql, 0002_*.sql e 0003_*.sql).
 * Chaves estrangeiras compostas `(organization_id, <fk>)` impedem que uma linha
 * de uma Organização referencie uma linha de outra Organização.
 */
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { NOMES_ACOES, tabelasAcoes } from "./acoes/schema.js";
import { NOMES_ENVIOS, tabelasEnvios } from "./envios/schema.js";
import { NOMES_LIBERACAO, tabelasLiberacao } from "./liberacao/schema.js";
import type { Responsavel } from "./liberacao/tipos.js";
import type {
  AgentDefinition,
  AgentOrigin,
  AgentTrainingConfig,
  KitItem,
  PlaygroundEventoGravado,
  PlaygroundSimulateResponse,
  SkillPopFrontmatter,
  WhatsappDirecaoMensagem,
  WhatsappMidiaResumo,
  WhatsappStatusEntrega,
} from "@maxima/shared-types";

const tstz = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });

/** Registro de uma Aprovação Humana dentro de `telas_vermelhas.aprovacoes`. */
export interface AprovacaoJson {
  userId: string;
  organizationId: string;
  decisao: "aprovada" | "rejeitada";
  justificativa?: string;
  nivelPermissaoEfetivo: number;
  decididoEm: string;
  /** Caminho da decisão do Pedido de Liberação; o banco recusa aprovação de pedido sem ele (0015). */
  via?: "whatsapp" | "admin";
}

// ---------------------------------------------------------------------------
// Organizações (raiz do isolamento: `id` É o organization_id)
// ---------------------------------------------------------------------------
export const organizacoes = pgTable(
  "organizacoes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    slug: text("slug").notNull(),
    nome: text("nome").notNull(),
    tipo: text("tipo", { enum: ["interna", "cliente"] }).notNull(),
    ativa: boolean("ativa").notNull().default(true),
    parametrosMetodologia: jsonb("parametros_metodologia")
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    criadoEm: tstz("criado_em").notNull().defaultNow(),
  },
  (t) => [
    unique("organizacoes_slug_key").on(t.slug),
    check("organizacoes_tipo_check", sql`${t.tipo} in ('interna', 'cliente')`),
    check("organizacoes_slug_format_check", sql`${t.slug} ~ '^[a-z0-9][a-z0-9-]{1,62}$'`),
  ],
);

// ---------------------------------------------------------------------------
// Unidades
// ---------------------------------------------------------------------------
export const unidades = pgTable(
  "unidades",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizacoes.id, { onDelete: "cascade" }),
    nome: text("nome").notNull(),
    tipo: text("tipo", { enum: ["fazenda", "fabrica", "filial", "holding"] }).notNull(),
    ativa: boolean("ativa").notNull().default(true),
    criadoEm: tstz("criado_em").notNull().defaultNow(),
  },
  (t) => [
    unique("unidades_org_id_key").on(t.organizationId, t.id),
    index("unidades_org_ativa_idx").on(t.organizationId, t.ativa),
    check("unidades_tipo_check", sql`${t.tipo} in ('fazenda', 'fabrica', 'filial', 'holding')`),
  ],
);

// ---------------------------------------------------------------------------
// Usuários (identidade por telefone WhatsApp — único em toda a plataforma)
// ---------------------------------------------------------------------------
export const usuarios = pgTable(
  "usuarios",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizacoes.id, { onDelete: "cascade" }),
    nome: text("nome").notNull(),
    telefoneWhatsapp: text("telefone_whatsapp").notNull(),
    email: text("email"),
    ativo: boolean("ativo").notNull().default(true),
    criadoEm: tstz("criado_em").notNull().defaultNow(),
    /** Vínculo com `auth.users.id` do Supabase Auth (migration 0003). Único quando presente. */
    authUserId: uuid("auth_user_id"),
    /** Número que provou posse (migration 0015). Se o cadastro mudar por outro caminho, deixa de coincidir e não decide. */
    telefoneVerificado: text("telefone_verificado"),
    telefoneVerificadoEm: tstz("telefone_verificado_em"),
    /** A partir de quando a pessoa decide pedidos com este número. */
    elegivelEm: tstz("elegivel_em"),
  },
  (t) => [
    unique("usuarios_telefone_whatsapp_key").on(t.telefoneWhatsapp),
    unique("usuarios_org_id_key").on(t.organizationId, t.id),
    unique("usuarios_auth_user_id_key").on(t.authUserId),
    index("usuarios_org_ativo_idx").on(t.organizationId, t.ativo),
    index("usuarios_org_auth_user_idx").on(t.organizationId, t.authUserId),
    check("usuarios_telefone_format_check", sql`${t.telefoneWhatsapp} ~ '^[0-9]{10,15}$'`),
  ],
);

// ---------------------------------------------------------------------------
// Papéis (RBAC 0..4 com escopo de Unidade e Centro de Custo)
// ---------------------------------------------------------------------------
export const papeis = pgTable(
  "papeis",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizacoes.id, { onDelete: "cascade" }),
    nome: text("nome").notNull(),
    nivelPermissao: smallint("nivel_permissao").notNull(),
    unidadeIds: jsonb("unidade_ids").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    centroCustoIds: jsonb("centro_custo_ids").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
  },
  (t) => [
    unique("papeis_org_id_key").on(t.organizationId, t.id),
    unique("papeis_org_nome_key").on(t.organizationId, t.nome),
    check("papeis_nivel_permissao_check", sql`${t.nivelPermissao} between 0 and 4`),
    check("papeis_unidade_ids_array_check", sql`jsonb_typeof(${t.unidadeIds}) = 'array'`),
    check("papeis_centro_custo_ids_array_check", sql`jsonb_typeof(${t.centroCustoIds}) = 'array'`),
  ],
);

export const usuarioPapeis = pgTable(
  "usuario_papeis",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizacoes.id, { onDelete: "cascade" }),
    usuarioId: uuid("usuario_id").notNull(),
    papelId: uuid("papel_id").notNull(),
  },
  (t) => [
    unique("usuario_papeis_org_usuario_papel_key").on(t.organizationId, t.usuarioId, t.papelId),
    index("usuario_papeis_org_papel_idx").on(t.organizationId, t.papelId),
    foreignKey({
      name: "usuario_papeis_usuario_fk",
      columns: [t.organizationId, t.usuarioId],
      foreignColumns: [usuarios.organizationId, usuarios.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "usuario_papeis_papel_fk",
      columns: [t.organizationId, t.papelId],
      foreignColumns: [papeis.organizationId, papeis.id],
    }).onDelete("cascade"),
  ],
);

// ---------------------------------------------------------------------------
// Carteiras (usuário da Organização interna -> Organização cliente atendida)
// ---------------------------------------------------------------------------
export const carteiras = pgTable(
  "carteiras",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** Sempre a Organização interna (Máxima) dona do usuário. */
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizacoes.id, { onDelete: "cascade" }),
    usuarioId: uuid("usuario_id").notNull(),
    targetOrganizationId: uuid("target_organization_id")
      .notNull()
      .references(() => organizacoes.id, { onDelete: "cascade" }),
    nivelPermissao: smallint("nivel_permissao").notNull(),
  },
  (t) => [
    unique("carteiras_org_usuario_target_key").on(t.organizationId, t.usuarioId, t.targetOrganizationId),
    index("carteiras_org_target_idx").on(t.organizationId, t.targetOrganizationId),
    foreignKey({
      name: "carteiras_usuario_fk",
      columns: [t.organizationId, t.usuarioId],
      foreignColumns: [usuarios.organizationId, usuarios.id],
    }).onDelete("cascade"),
    check("carteiras_nivel_permissao_check", sql`${t.nivelPermissao} between 0 and 4`),
    check("carteiras_target_distinct_check", sql`${t.targetOrganizationId} <> ${t.organizationId}`),
  ],
);

// ---------------------------------------------------------------------------
// WAHA: sessões e grupos de WhatsApp
// ---------------------------------------------------------------------------
export const sessoesWaha = pgTable(
  "sessoes_waha",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizacoes.id, { onDelete: "cascade" }),
    sessionName: text("session_name").notNull(),
    riskProfile: text("risk_profile", { enum: ["internal", "farm", "commercial"] }).notNull(),
    status: text("status", {
      enum: ["STOPPED", "STARTING", "SCAN_QR_CODE", "WORKING", "FAILED"],
    })
      .notNull()
      .default("STOPPED"),
    ultimoEventoEm: tstz("ultimo_evento_em"),
    /** Número WhatsApp pareado em dígitos E.164 sem `+` (migration 0007). */
    phoneNumber: text("phone_number"),
    /** Nome de exibição do perfil WhatsApp pareado (migration 0007). */
    pushName: text("push_name"),
    /** Driver ativo do gateway (`evolution` | `waha`, migration 0007). */
    driver: text("driver", { enum: ["evolution", "waha"] }).notNull().default("evolution"),
    /** Último erro operacional da sessão, truncado a 500 caracteres (migration 0007). */
    lastError: text("last_error"),
    /** Identidade `@lid` do número pareado, para reconhecer menções em grupos (migration 0011). */
    lid: text("lid"),
  },
  (t) => [
    unique("sessoes_waha_session_name_key").on(t.sessionName),
    index("sessoes_waha_org_status_idx").on(t.organizationId, t.status),
    check("sessoes_waha_risk_profile_check", sql`${t.riskProfile} in ('internal', 'farm', 'commercial')`),
    check(
      "sessoes_waha_status_check",
      sql`${t.status} in ('STOPPED', 'STARTING', 'SCAN_QR_CODE', 'WORKING', 'FAILED')`,
    ),
    check("sessoes_waha_driver_check", sql`${t.driver} in ('evolution', 'waha')`),
    check("sessoes_waha_last_error_len_check", sql`${t.lastError} is null or char_length(${t.lastError}) <= 500`),
  ],
);

export const whatsappInboundDedup = pgTable(
  "whatsapp_inbound_dedup",
  {
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizacoes.id, { onDelete: "cascade" }),
    sessionName: text("session_name").notNull(),
    messageId: text("message_id").notNull(),
    receivedAt: tstz("received_at").notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: "whatsapp_inbound_dedup_pkey", columns: [t.organizationId, t.sessionName, t.messageId] }),
    index("whatsapp_inbound_dedup_org_received_at_idx").on(t.organizationId, t.receivedAt),
  ],
);

export const gruposWhatsapp = pgTable(
  "grupos_whatsapp",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizacoes.id, { onDelete: "cascade" }),
    unidadeId: uuid("unidade_id"),
    wahaGroupId: text("waha_group_id").notNull(),
    nome: text("nome").notNull(),
    /** Nome da sessão WAHA (`sessoes_waha.session_name`) que atende o grupo. */
    sessionId: text("session_id").notNull(),
    /** `false` = Max pausado no grupo. */
    ativo: boolean("ativo").notNull().default(true),
    // Grupo de Área (migration 0011, ADR-0015) --------------------------------------
    /** Ids dos Diretores (Áreas) da Equipe da Organização que o grupo atende. */
    areas: text("areas").array().notNull().default(sql`'{}'::text[]`),
    todasAreas: boolean("todas_areas").notNull().default(false),
    /** Nível (0 a 2) de quem fala no grupo sem cadastro. */
    nivelNaoCadastrado: smallint("nivel_nao_cadastrado").notNull().default(0),
    /** O Número da Máxima é administrador do grupo (pode adicionar/remover membros). */
    numeroEAdmin: boolean("numero_e_admin").notNull().default(false),
    configuradoPor: text("configurado_por"),
    /** `null` = grupo sem configuração: o Max fica em silêncio. */
    configuradoEm: tstz("configurado_em"),
    apresentacaoEnviadaEm: tstz("apresentacao_enviada_em"),
    participantesAtualizadosEm: tstz("participantes_atualizados_em"),
    criadoEm: tstz("criado_em").notNull().defaultNow(),
  },
  (t) => [
    unique("grupos_whatsapp_waha_group_id_key").on(t.wahaGroupId),
    unique("grupos_whatsapp_org_id_key").on(t.organizationId, t.id),
    index("grupos_whatsapp_org_ativo_idx").on(t.organizationId, t.ativo),
    index("grupos_whatsapp_org_session_idx").on(t.organizationId, t.sessionId),
    foreignKey({
      name: "grupos_whatsapp_unidade_fk",
      columns: [t.organizationId, t.unidadeId],
      foreignColumns: [unidades.organizationId, unidades.id],
    }).onDelete("cascade"),
    check("grupos_whatsapp_waha_group_id_format_check", sql`${t.wahaGroupId} like '%@g.us'`),
    check("grupos_whatsapp_nivel_nao_cadastrado_check", sql`${t.nivelNaoCadastrado} between 0 and 2`),
    check("grupos_whatsapp_areas_len_check", sql`cardinality(${t.areas}) <= 50`),
    check(
      "grupos_whatsapp_configurado_por_len_check",
      sql`${t.configuradoPor} is null or char_length(${t.configuradoPor}) <= 200`,
    ),
    check(
      "grupos_whatsapp_configuracao_check",
      sql`${t.configuradoEm} is null or ${t.todasAreas} or cardinality(${t.areas}) > 0`,
    ),
  ],
);

/** Quem está em cada Grupo de Área (migration 0011): o cruzamento com o cadastro é na leitura. */
export const whatsappParticipantes = pgTable(
  "whatsapp_participantes",
  {
    organizationId: uuid("organization_id").notNull(),
    grupoId: uuid("grupo_id").notNull(),
    /** Identidade no WhatsApp: JID (`@s.whatsapp.net`) ou LID (`@lid`). */
    participante: text("participante").notNull(),
    /** Dígitos E.164 quando conhecidos. */
    telefone: text("telefone"),
    nome: text("nome"),
    papel: text("papel", { enum: ["membro", "admin", "superadmin"] }).notNull().default("membro"),
    atualizadoEm: tstz("atualizado_em").notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: "whatsapp_participantes_pkey", columns: [t.organizationId, t.grupoId, t.participante] }),
    foreignKey({
      name: "whatsapp_participantes_grupo_fk",
      columns: [t.organizationId, t.grupoId],
      foreignColumns: [gruposWhatsapp.organizationId, gruposWhatsapp.id],
    }).onDelete("cascade"),
    index("whatsapp_participantes_org_telefone_idx").on(t.organizationId, t.telefone),
    check("whatsapp_participantes_papel_check", sql`${t.papel} in ('membro', 'admin', 'superadmin')`),
    check("whatsapp_participantes_telefone_check", sql`${t.telefone} is null or ${t.telefone} ~ '^[0-9]{8,15}$'`),
    check("whatsapp_participantes_nome_len_check", sql`${t.nome} is null or char_length(${t.nome}) <= 120`),
  ],
);

/** Kit sugerido de Grupos de Área, criado pelo Número da Máxima em segundo plano (migration 0011). */
export const whatsappKits = pgTable(
  "whatsapp_kits",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizacoes.id, { onDelete: "cascade" }),
    unidadeId: uuid("unidade_id"),
    nivelNaoCadastrado: smallint("nivel_nao_cadastrado").notNull().default(0),
    administradores: text("administradores").array().notNull().default(sql`'{}'::text[]`),
    status: text("status", { enum: ["em_andamento", "concluido", "concluido_com_falhas", "falhou"] })
      .notNull()
      .default("em_andamento"),
    itens: jsonb("itens").$type<KitItem[]>().notNull().default(sql`'[]'::jsonb`),
    solicitadoPor: text("solicitado_por"),
    /** Quando o próximo grupo pode ser criado (intervalo contra banimento). */
    proximoEm: tstz("proximo_em"),
    /** Trava de processamento: ninguém mais processa o kit até este instante. */
    processandoAte: tstz("processando_ate"),
    criadoEm: tstz("criado_em").notNull().defaultNow(),
    atualizadoEm: tstz("atualizado_em").notNull().defaultNow(),
  },
  (t) => [
    index("whatsapp_kits_org_criado_idx").on(t.organizationId, t.criadoEm),
    check(
      "whatsapp_kits_status_check",
      sql`${t.status} in ('em_andamento', 'concluido', 'concluido_com_falhas', 'falhou')`,
    ),
    check("whatsapp_kits_itens_check", sql`jsonb_typeof(${t.itens}) = 'array'`),
    check("whatsapp_kits_nivel_check", sql`${t.nivelNaoCadastrado} between 0 and 2`),
    check("whatsapp_kits_administradores_len_check", sql`cardinality(${t.administradores}) <= 10`),
    check(
      "whatsapp_kits_solicitado_por_len_check",
      sql`${t.solicitadoPor} is null or char_length(${t.solicitadoPor}) <= 200`,
    ),
  ],
);

// ---------------------------------------------------------------------------
// Concessões de Ferramenta + cofre de credenciais (AES-256-GCM, ver vault.ts)
// ---------------------------------------------------------------------------
export const concessoesFerramenta = pgTable(
  "concessoes_ferramenta",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizacoes.id, { onDelete: "cascade" }),
    /** null = disponível para todos os agentes permitidos da Organização. */
    agentId: text("agent_id"),
    toolKey: text("tool_key").notNull(),
    nome: text("nome").notNull(),
    tipo: text("tipo", {
      enum: ["mcp_http", "mcp_stdio", "open_finance_pluggy", "rest_api", "ingestion_pipeline", "deterministic"],
    }).notNull(),
    modo: text("modo", { enum: ["leitura", "escrita_hitl"] }).notNull(),
    minNivelPermissao: smallint("min_nivel_permissao").notNull().default(0),
    endpointUrl: text("endpoint_url"),
    capabilities: jsonb("capabilities").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    config: jsonb("config").$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
    /** Envelope `v1:<iv>:<tag>:<ciphertext>` gerado por `encryptSecret`. Nunca texto puro. */
    encryptedSecret: text("encrypted_secret"),
    ativa: boolean("ativa").notNull().default(true),
  },
  (t) => [
    unique("concessoes_ferramenta_org_tool_agent_key")
      .on(t.organizationId, t.toolKey, t.agentId)
      .nullsNotDistinct(),
    index("concessoes_ferramenta_org_agent_ativa_idx").on(t.organizationId, t.agentId, t.ativa),
    check(
      "concessoes_ferramenta_tipo_check",
      sql`${t.tipo} in ('mcp_http', 'mcp_stdio', 'open_finance_pluggy', 'rest_api', 'ingestion_pipeline', 'deterministic')`,
    ),
    check("concessoes_ferramenta_modo_check", sql`${t.modo} in ('leitura', 'escrita_hitl')`),
    check("concessoes_ferramenta_min_nivel_check", sql`${t.minNivelPermissao} between 0 and 4`),
    check("concessoes_ferramenta_capabilities_array_check", sql`jsonb_typeof(${t.capabilities}) = 'array'`),
    check(
      "concessoes_ferramenta_secret_envelope_check",
      sql`${t.encryptedSecret} is null or ${t.encryptedSecret} like 'v1:%'`,
    ),
  ],
);

// ---------------------------------------------------------------------------
// Agentes e Skills dinâmicos (arquiteto-agentes, sempre nascem em sandbox)
// ---------------------------------------------------------------------------
export const agentesDinamicos = pgTable(
  "agentes_dinamicos",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizacoes.id, { onDelete: "cascade" }),
    agentId: text("agent_id").notNull(),
    nome: text("nome").notNull(),
    tier: smallint("tier").notNull(),
    front: text("front", { enum: ["estrutural", "interna", "cliente", "ponte_b2b"] }).notNull(),
    parentDirectorId: text("parent_director_id"),
    /**
     * Agente criado nesta camada: definição completa. Ajuste (`canonical_override` /
     * `modelo_override`): só os campos que diferem da camada de cima (migration 0008).
     */
    definition: jsonb("definition").$type<Partial<AgentDefinition> & { id: string }>().notNull(),
    /** null = herda o status da camada de cima (só em ajustes — migration 0008). */
    status: text("status", { enum: ["sandbox", "ativo", "inativo"] }).default("sandbox"),
    criadoPor: uuid("criado_por"),
    aprovadoPor: uuid("aprovado_por"),
    criadoEm: tstz("criado_em").notNull().defaultNow(),
    // ---- Agent Studio (migration 0002) ----
    /** Treinamento por seção (seção ausente = herda). Nunca dados de negócio. */
    trainingConfig: jsonb("training_config")
      .$type<Partial<AgentTrainingConfig>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    origin: text("origin", { enum: ["canonical_override", "modelo_override", "custom", "architect_sandbox"] })
      .$type<AgentOrigin>()
      .notNull()
      .default("architect_sandbox"),
    /** Tombstone de agente herdado oculto nesta camada (null = vigente). */
    deletedAt: tstz("deleted_at"),
    atualizadoEm: tstz("atualizado_em").notNull().defaultNow(),
    atualizadoPor: uuid("atualizado_por"),
    // ---- Equipes e Modelo Fazenda (migration 0008) ----
    /** 'modelo_fazenda' = registro do Modelo Fazenda (só na Organização interna). */
    escopo: text("escopo", { enum: ["organizacao", "modelo_fazenda"] }).notNull().default("organizacao"),
  },
  (t) => [
    unique("agentes_dinamicos_org_escopo_agent_key").on(t.organizationId, t.escopo, t.agentId),
    check("agentes_dinamicos_escopo_check", sql`${t.escopo} in ('organizacao', 'modelo_fazenda')`),
    check(
      "agentes_dinamicos_status_herdado_check",
      sql`${t.status} is not null or ${t.origin} in ('canonical_override', 'modelo_override')`,
    ),
    index("agentes_dinamicos_org_status_idx").on(t.organizationId, t.status),
    index("agentes_dinamicos_org_vigentes_idx").on(t.organizationId, t.agentId).where(sql`${t.deletedAt} is null`),
    index("agentes_dinamicos_org_parent_idx")
      .on(t.organizationId, t.parentDirectorId)
      .where(sql`${t.deletedAt} is null`),
    check(
      "agentes_dinamicos_origin_check",
      sql`${t.origin} in ('canonical_override', 'modelo_override', 'custom', 'architect_sandbox')`,
    ),
    check("agentes_dinamicos_training_config_object_check", sql`jsonb_typeof(${t.trainingConfig}) = 'object'`),
    check(
      "agentes_dinamicos_tombstone_check",
      sql`${t.deletedAt} is null or (${t.origin} in ('canonical_override', 'modelo_override') and ${t.status} = 'inativo')`,
    ),
    check(
      "agentes_dinamicos_parent_distinct_check",
      sql`${t.parentDirectorId} is null or ${t.parentDirectorId} <> ${t.agentId}`,
    ),
    check("agentes_dinamicos_tier_check", sql`${t.tier} between 0 and 2`),
    check(
      "agentes_dinamicos_front_check",
      sql`${t.front} in ('estrutural', 'interna', 'cliente', 'ponte_b2b')`,
    ),
    check("agentes_dinamicos_status_check", sql`${t.status} in ('sandbox', 'ativo', 'inativo')`),
    check(
      "agentes_dinamicos_ativo_requer_aprovacao_check",
      sql`${t.status} <> 'ativo' or ${t.aprovadoPor} is not null`,
    ),
  ],
);

export const skillsDinamicas = pgTable(
  "skills_dinamicas",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizacoes.id, { onDelete: "cascade" }),
    skillName: text("skill_name").notNull(),
    agentId: text("agent_id").notNull(),
    frontmatter: jsonb("frontmatter").$type<SkillPopFrontmatter>().notNull(),
    instructions: text("instructions").notNull(),
    referencesJson: jsonb("references_json")
      .$type<Record<string, string>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    status: text("status", { enum: ["sandbox", "ativo", "inativo"] }).notNull().default("sandbox"),
    versao: integer("versao").notNull().default(1),
    criadoEm: tstz("criado_em").notNull().defaultNow(),
    // ---- Agent Studio (migration 0002) ----
    criadoPor: uuid("criado_por"),
    notaVersao: text("nota_versao"),
    /** Soft-delete do POP na Organização (todas as versões recebem o mesmo carimbo). */
    deletedAt: tstz("deleted_at"),
    // ---- Equipes e Modelo Fazenda (migration 0008) ----
    /** 'modelo_fazenda' = POP do Modelo Fazenda (só na Organização interna). */
    escopo: text("escopo", { enum: ["organizacao", "modelo_fazenda"] }).notNull().default("organizacao"),
  },
  (t) => [
    unique("skills_dinamicas_org_escopo_skill_versao_key").on(t.organizationId, t.escopo, t.skillName, t.versao),
    check("skills_dinamicas_escopo_check", sql`${t.escopo} in ('organizacao', 'modelo_fazenda')`),
    index("skills_dinamicas_org_skill_vigentes_idx")
      .on(t.organizationId, t.skillName, t.versao)
      .where(sql`${t.deletedAt} is null`),
    check("skills_dinamicas_excluida_inativa_check", sql`${t.deletedAt} is null or ${t.status} = 'inativo'`),
    check(
      "skills_dinamicas_nota_versao_len_check",
      sql`${t.notaVersao} is null or char_length(${t.notaVersao}) <= 500`,
    ),
    index("skills_dinamicas_org_agent_status_idx").on(t.organizationId, t.agentId, t.status),
    // No máximo uma versão ativa por skill, Organização e escopo.
    uniqueIndex("skills_dinamicas_org_escopo_skill_ativa_uidx")
      .on(t.organizationId, t.escopo, t.skillName)
      .where(sql`${t.status} = 'ativo'`),
    check("skills_dinamicas_status_check", sql`${t.status} in ('sandbox', 'ativo', 'inativo')`),
    check("skills_dinamicas_versao_check", sql`${t.versao} >= 1`),
  ],
);

// ---------------------------------------------------------------------------
// Telas Vermelhas & Aprovações Humanas
// ---------------------------------------------------------------------------
export const telasVermelhas = pgTable(
  "telas_vermelhas",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizacoes.id, { onDelete: "cascade" }),
    workflowRunId: text("workflow_run_id").notNull(),
    agentId: text("agent_id").notNull(),
    sopId: text("sop_id"),
    motivo: text("motivo", {
      enum: [
        "divergencia_cross_model",
        "violacao_regra_deterministica",
        "acao_irreversivel_hitl",
        "violacao_margem_minima",
        "dupla_aprovacao_b2b",
        "aprovacao_agente_sandbox",
      ],
    }).notNull(),
    acaoIrreversivel: text("acao_irreversivel"),
    resumo: text("resumo").notNull(),
    payloadExecutor: jsonb("payload_executor").$type<unknown>(),
    parecerAuditor: text("parecer_auditor"),
    status: text("status", { enum: ["aberta", "aprovada", "rejeitada", "expirada", "substituida"] })
      .notNull()
      .default("aberta"),
    requiredApprovers: smallint("required_approvers").notNull().default(1),
    minNivelAprovador: smallint("min_nivel_aprovador").notNull().default(4),
    aprovacoes: jsonb("aprovacoes").$type<AprovacaoJson[]>().notNull().default(sql`'[]'::jsonb`),
    criadoEm: tstz("criado_em").notNull().defaultNow(),
    atualizadoEm: tstz("atualizado_em").notNull().defaultNow(),
    // Pedido de Liberação (migration 0015). Nulas na trava antiga, que não tem `payload_hash` e nunca executa por aqui.
    // O código é único entre os pedidos abertos de todas as Organizações: `telas_vermelhas_codigo_aberto_excl`, só no SQL.
    codigo: text("codigo"),
    payloadHash: text("payload_hash"),
    ferramenta: text("ferramenta"),
    referencia: text("referencia"),
    valorCentavos: bigint("valor_centavos", { mode: "number" }),
    valorSituacao: text("valor_situacao", { enum: ["legivel", "ilegivel", "nao_se_aplica"] }),
    solicitanteUsuarioId: uuid("solicitante_usuario_id"),
    solicitanteOrganizationId: uuid("solicitante_organization_id"),
    origem: text("origem", { enum: ["privado", "grupo", "rotina"] }),
    auditorDivergiu: boolean("auditor_divergiu"),
    fase: text("fase", { enum: ["auditor", "cliente"] }),
    pedidoAnteriorId: uuid("pedido_anterior_id"),
    substituidaPor: uuid("substituida_por"),
    responsaveis: jsonb("responsaveis").$type<Responsavel[]>(),
    apresentacao: jsonb("apresentacao").$type<Record<string, string>>(),
    lembreteEm: tstz("lembrete_em"),
    subidaEm: tstz("subida_em"),
    expiraEm: tstz("expira_em"),
    motivoEncerramento: text("motivo_encerramento"),
  },
  (t) => [
    unique("telas_vermelhas_org_id_key").on(t.organizationId, t.id),
    index("telas_vermelhas_org_codigo_idx").on(t.organizationId, t.codigo),
    check(
      "telas_vermelhas_pedido_completo_check",
      sql`(${t.codigo} is null) = (${t.payloadHash} is null) and (${t.codigo} is null or (${t.codigo} ~ '^[2-9A-HJKMNP-Z]{4}$' and ${t.valorSituacao} is not null and (${t.valorSituacao} = 'legivel') = (${t.valorCentavos} is not null) and ${t.fase} is not null and ${t.responsaveis} is not null and ${t.lembreteEm} is not null and ${t.subidaEm} is not null and ${t.expiraEm} is not null))`,
    ),
    check("telas_vermelhas_valor_centavos_check", sql`${t.valorCentavos} is null or ${t.valorCentavos} >= 0`),
    check("telas_vermelhas_valor_situacao_check", sql`${t.valorSituacao} in ('legivel', 'ilegivel', 'nao_se_aplica')`),
    check("telas_vermelhas_origem_check", sql`${t.origem} in ('privado', 'grupo', 'rotina')`),
    check("telas_vermelhas_fase_check", sql`${t.fase} in ('auditor', 'cliente')`),
    index("telas_vermelhas_org_status_criado_idx").on(t.organizationId, t.status, t.criadoEm),
    index("telas_vermelhas_org_workflow_run_idx").on(t.organizationId, t.workflowRunId),
    check(
      "telas_vermelhas_motivo_check",
      sql`${t.motivo} in ('divergencia_cross_model', 'violacao_regra_deterministica', 'acao_irreversivel_hitl', 'violacao_margem_minima', 'dupla_aprovacao_b2b', 'aprovacao_agente_sandbox')`,
    ),
    check(
      "telas_vermelhas_status_check",
      sql`${t.status} in ('aberta', 'aprovada', 'rejeitada', 'expirada', 'substituida')`,
    ),
    check("telas_vermelhas_required_approvers_check", sql`${t.requiredApprovers} between 1 and 5`),
    check("telas_vermelhas_min_nivel_check", sql`${t.minNivelAprovador} between 0 and 4`),
    check("telas_vermelhas_aprovacoes_array_check", sql`jsonb_typeof(${t.aprovacoes}) = 'array'`),
  ],
);

// ---------------------------------------------------------------------------
// Agendamentos por Organização (dispatcher cron único no Mastra)
// ---------------------------------------------------------------------------
export const agendamentosOrg = pgTable(
  "agendamentos_org",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizacoes.id, { onDelete: "cascade" }),
    agentId: text("agent_id").notNull(),
    sopId: text("sop_id"),
    cronExpr: text("cron_expr").notNull(),
    timezone: text("timezone").notNull().default("America/Sao_Paulo"),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
    ativo: boolean("ativo").notNull().default(true),
    ultimaExecucaoEm: tstz("ultima_execucao_em"),
    modoEnvio: text("modo_envio").$type<"bloqueada" | "simulacao" | "real">().notNull().default("bloqueada"),
    modoAlteradoEm: tstz("modo_alterado_em"),
    modoAlteradoPor: text("modo_alterado_por"),
    versaoLiberada: text("versao_liberada"),
    areaLiberada: text("area_liberada"),
    religadaEm: tstz("religada_em"),
    ocorrenciasAte: tstz("ocorrencias_ate"),
  },
  (t) => [
    index("agendamentos_org_org_ativo_idx").on(t.organizationId, t.ativo),
    check("agendamentos_org_modo_envio_check", sql`${t.modoEnvio} in ('bloqueada', 'simulacao', 'real')`),
    check(
      "agendamentos_org_cron_expr_check",
      sql`array_length(regexp_split_to_array(btrim(${t.cronExpr}), '\\s+'), 1) between 5 and 6`,
    ),
  ],
);

/** Execuções de rotina (migration 0013, ADR-0024): reserva única por ocorrência. */
export const execucoesRotina = pgTable(
  "execucoes_rotina",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull(),
    agendamentoId: uuid("agendamento_id").notNull(),
    origem: text("origem", { enum: ["automatica", "manual"] }).notNull(),
    modo: text("modo", { enum: ["simulacao", "real"] }).notNull(),
    previstaEm: tstz("prevista_em"),
    status: text("status", { enum: ["reservada", "concluida", "simulada", "falhou", "interrompida"] })
      .notNull()
      .default("reservada"),
    envios: integer("envios").notNull().default(0),
    correlationId: text("correlation_id").notNull(),
    versao: text("versao").notNull(),
    reservadaEm: tstz("reservada_em").notNull(),
    expiraEm: tstz("expira_em").notNull(),
    finalizadaEm: tstz("finalizada_em"),
  },
  (t) => [
    foreignKey({ name: "execucoes_rotina_org_fk", columns: [t.organizationId], foreignColumns: [organizacoes.id] }).onDelete("cascade"),
    foreignKey({ name: "execucoes_rotina_agendamento_fk", columns: [t.agendamentoId], foreignColumns: [agendamentosOrg.id] }).onDelete("cascade"),
    uniqueIndex("execucoes_rotina_em_curso_key").on(t.organizationId, t.agendamentoId).where(sql`${t.status} = 'reservada'`),
    uniqueIndex("execucoes_rotina_ocorrencia_key").on(t.organizationId, t.agendamentoId, t.previstaEm).where(sql`${t.origem} = 'automatica'`),
    index("execucoes_rotina_org_reservada_idx").on(t.organizationId, t.agendamentoId, t.reservadaEm),
    check("execucoes_rotina_origem_check", sql`${t.origem} in ('automatica', 'manual')`),
    check("execucoes_rotina_modo_check", sql`${t.modo} in ('simulacao', 'real')`),
    check("execucoes_rotina_envios_check", sql`${t.envios} >= 0`),
    check("execucoes_rotina_status_check", sql`${t.status} in ('reservada', 'concluida', 'simulada', 'falhou', 'interrompida')`),
  ],
);

// ---------------------------------------------------------------------------
// Pedidos de Agente (migration 0008): a fazenda pede ao Max um agente novo e a
// equipe Máxima atende ou recusa. O nome da tabela evita o termo "pedidos",
// reservado a dados de negócio, proibidos neste banco (ADR-0002).
// ---------------------------------------------------------------------------
export const SOLICITACAO_AGENTE_STATUS = ["novo", "em_analise", "atendido", "recusado"] as const;
export const SOLICITACAO_AGENTE_CANAIS = ["whatsapp_dm", "whatsapp_group", "admin_web"] as const;

export const solicitacoesAgente = pgTable(
  "solicitacoes_agente",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizacoes.id, { onDelete: "cascade" }),
    solicitanteUsuarioId: uuid("solicitante_usuario_id"),
    solicitanteNome: text("solicitante_nome"),
    solicitanteTelefone: text("solicitante_telefone"),
    canal: text("canal", { enum: SOLICITACAO_AGENTE_CANAIS }).notNull(),
    chatId: text("chat_id"),
    sessionId: text("session_id"),
    descricao: text("descricao").notNull(),
    status: text("status", { enum: SOLICITACAO_AGENTE_STATUS }).notNull().default("novo"),
    motivo: text("motivo"),
    agenteId: text("agente_id"),
    agenteEscopo: text("agente_escopo", { enum: ["organizacao", "modelo_fazenda"] }),
    avisoStatus: text("aviso_status", { enum: ["enviado", "pendente"] }),
    avisoEm: tstz("aviso_em"),
    correlationId: text("correlation_id"),
    criadoEm: tstz("criado_em").notNull().defaultNow(),
    atualizadoEm: tstz("atualizado_em").notNull().defaultNow(),
    atualizadoPor: uuid("atualizado_por"),
  },
  (t) => [
    index("solicitacoes_agente_org_status_idx").on(t.organizationId, t.status, t.criadoEm),
    check("solicitacoes_agente_canal_check", sql`${t.canal} in ('whatsapp_dm', 'whatsapp_group', 'admin_web')`),
    check(
      "solicitacoes_agente_status_check",
      sql`${t.status} in ('novo', 'em_analise', 'atendido', 'recusado')`,
    ),
    check("solicitacoes_agente_descricao_check", sql`char_length(btrim(${t.descricao})) between 3 and 2000`),
    check("solicitacoes_agente_motivo_len_check", sql`${t.motivo} is null or char_length(${t.motivo}) <= 1000`),
    check("solicitacoes_agente_recusa_motivo_check", sql`${t.status} <> 'recusado' or ${t.motivo} is not null`),
    check(
      "solicitacoes_agente_agente_escopo_check",
      sql`${t.agenteEscopo} is null or ${t.agenteEscopo} in ('organizacao', 'modelo_fazenda')`,
    ),
    check(
      "solicitacoes_agente_aviso_check",
      sql`${t.avisoStatus} is null or ${t.avisoStatus} in ('enviado', 'pendente')`,
    ),
  ],
);

// ---------------------------------------------------------------------------
// Audit log imutável (append-only: sem UPDATE/DELETE — policy + trigger + grants)
// ---------------------------------------------------------------------------
export const auditLogs = pgTable(
  "audit_logs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** UUID da Organização (sem FK RESTRICT para permitir exclusão de clientes preservando o histórico imutável). */
    organizationId: uuid("organization_id").notNull(),
    correlationId: text("correlation_id").notNull(),
    userId: uuid("user_id"),
    agentId: text("agent_id"),
    sopId: text("sop_id"),
    eventType: text("event_type").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
    criadoEm: tstz("criado_em").notNull().defaultNow(),
  },
  (t) => [
    index("audit_logs_org_criado_idx").on(t.organizationId, t.criadoEm),
    index("audit_logs_org_correlation_idx").on(t.organizationId, t.correlationId),
    index("audit_logs_org_event_type_idx").on(t.organizationId, t.eventType, t.criadoEm),
  ],
);

// ---------------------------------------------------------------------------
// Conexões de IA (cofre por Organização — migrations 0003 e 0010, ADR-0014)
// `encrypted_api_key` = envelope AES-256-GCM 'v1:<iv>:<tag>:<ct>' (AAD `llm:<org>:<provider>`).
// Várias conexões do mesmo tipo, únicas por nome dentro da Organização.
// ---------------------------------------------------------------------------
export const LLM_PROVIDER_IDS = ["anthropic", "google", "openai", "deepseek", "groq", "openai_compativel"] as const;

export const provedoresLlm = pgTable(
  "provedores_llm",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizacoes.id, { onDelete: "cascade" }),
    provider: text("provider", { enum: LLM_PROVIDER_IDS }).notNull(),
    nome: text("nome").notNull(),
    encryptedApiKey: text("encrypted_api_key").notNull(),
    keyHint: text("key_hint"),
    baseUrl: text("base_url"),
    ativo: boolean("ativo").notNull().default(true),
    ultimoTesteEm: tstz("ultimo_teste_em"),
    ultimoTesteStatus: text("ultimo_teste_status"),
    /** Resumo legível do último teste (nunca a chave). Migration 0010. */
    ultimoTesteMensagem: text("ultimo_teste_mensagem"),
    /** Modelos listados pelo provedor no último teste. Migration 0010. */
    modelos: text("modelos").array().notNull().default(sql`'{}'::text[]`),
    criadoEm: tstz("criado_em").notNull().defaultNow(),
    atualizadoEm: tstz("atualizado_em").notNull().defaultNow(),
  },
  (t) => [
    unique("provedores_llm_org_nome_key").on(t.organizationId, t.nome),
    unique("provedores_llm_org_id_key").on(t.organizationId, t.id),
    index("provedores_llm_org_ativo_idx").on(t.organizationId, t.ativo),
    index("provedores_llm_org_provider_idx").on(t.organizationId, t.provider, t.criadoEm),
    check(
      "provedores_llm_provider_check",
      sql`${t.provider} in ('anthropic', 'google', 'openai', 'deepseek', 'groq', 'openai_compativel')`,
    ),
    check("provedores_llm_compativel_base_url_check", sql`${t.provider} <> 'openai_compativel' or ${t.baseUrl} is not null`),
    check("provedores_llm_modelos_len_check", sql`cardinality(${t.modelos}) <= 500`),
    check(
      "provedores_llm_ultimo_teste_mensagem_len_check",
      sql`${t.ultimoTesteMensagem} is null or char_length(${t.ultimoTesteMensagem}) <= 300`,
    ),
    check("provedores_llm_nome_check", sql`char_length(btrim(${t.nome})) between 2 and 120`),
    check("provedores_llm_api_key_envelope_check", sql`${t.encryptedApiKey} like 'v1:%'`),
    check("provedores_llm_key_hint_len_check", sql`${t.keyHint} is null or char_length(${t.keyHint}) <= 11`),
    check("provedores_llm_base_url_check", sql`${t.baseUrl} is null or ${t.baseUrl} ~ '^https?://'`),
    check(
      "provedores_llm_ultimo_teste_status_len_check",
      sql`${t.ultimoTesteStatus} is null or char_length(${t.ultimoTesteStatus}) <= 500`,
    ),
  ],
);

// ---------------------------------------------------------------------------
// Funções de IA (migration 0010, ADR-0014): principal e reserva = conexão + modelo.
// ---------------------------------------------------------------------------
export const IA_FUNCAO_IDS = ["roteador", "executor", "auditor", "transcricao", "fala"] as const;

export const iaFuncoes = pgTable(
  "ia_funcoes",
  {
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizacoes.id, { onDelete: "cascade" }),
    funcao: text("funcao", { enum: IA_FUNCAO_IDS }).notNull(),
    principalConexaoId: uuid("principal_conexao_id"),
    principalModelo: text("principal_modelo"),
    reservaConexaoId: uuid("reserva_conexao_id"),
    reservaModelo: text("reserva_modelo"),
    parametros: jsonb("parametros").$type<Record<string, unknown>>().notNull().default({}),
    atualizadoPor: text("atualizado_por"),
    atualizadoEm: tstz("atualizado_em").notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: "ia_funcoes_pkey", columns: [t.organizationId, t.funcao] }),
    foreignKey({
      name: "ia_funcoes_principal_conexao_fk",
      columns: [t.organizationId, t.principalConexaoId],
      foreignColumns: [provedoresLlm.organizationId, provedoresLlm.id],
    }),
    foreignKey({
      name: "ia_funcoes_reserva_conexao_fk",
      columns: [t.organizationId, t.reservaConexaoId],
      foreignColumns: [provedoresLlm.organizationId, provedoresLlm.id],
    }),
    index("ia_funcoes_principal_conexao_idx").on(t.organizationId, t.principalConexaoId),
    index("ia_funcoes_reserva_conexao_idx").on(t.organizationId, t.reservaConexaoId),
    check("ia_funcoes_funcao_check", sql`${t.funcao} in ('roteador', 'executor', 'auditor', 'transcricao', 'fala')`),
    check("ia_funcoes_principal_par_check", sql`(${t.principalConexaoId} is null) = (${t.principalModelo} is null)`),
    check("ia_funcoes_reserva_par_check", sql`(${t.reservaConexaoId} is null) = (${t.reservaModelo} is null)`),
    check(
      "ia_funcoes_principal_modelo_check",
      sql`${t.principalModelo} is null or char_length(btrim(${t.principalModelo})) between 1 and 200`,
    ),
    check(
      "ia_funcoes_reserva_modelo_check",
      sql`${t.reservaModelo} is null or char_length(btrim(${t.reservaModelo})) between 1 and 200`,
    ),
    check("ia_funcoes_parametros_objeto_check", sql`jsonb_typeof(${t.parametros}) = 'object'`),
    check("ia_funcoes_atualizado_por_len_check", sql`${t.atualizadoPor} is null or char_length(${t.atualizadoPor}) <= 200`),
  ],
);

// ---------------------------------------------------------------------------
// Conversas do Playground (migration 0006): histórico de simulações por operador.
// `id` = `sessionThreadId` do Playground (o mesmo thread da memória do agente).
// ---------------------------------------------------------------------------
export const PLAYGROUND_CANAIS = ["whatsapp_dm", "whatsapp_group"] as const;
export const PLAYGROUND_TURNO_ESTADOS = ["ok", "erro", "interrompido"] as const;

export const playgroundConversas = pgTable(
  "playground_conversas",
  {
    id: uuid("id").primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizacoes.id, { onDelete: "cascade" }),
    operadorId: text("operador_id").notNull(),
    titulo: text("titulo").notNull(),
    personaUserId: uuid("persona_user_id"),
    personaNome: text("persona_nome"),
    canal: text("canal", { enum: PLAYGROUND_CANAIS }).notNull(),
    alvo: text("alvo").notNull(),
    targetOrganizationId: uuid("target_organization_id"),
    sessoes: jsonb("sessoes").$type<Record<string, string>>().notNull().default(sql`'{}'::jsonb`),
    totalTurnos: integer("total_turnos").notNull().default(0),
    criadoEm: tstz("criado_em").notNull().defaultNow(),
    atualizadoEm: tstz("atualizado_em").notNull().defaultNow(),
  },
  (t) => [
    unique("playground_conversas_org_id_key").on(t.organizationId, t.id),
    index("playground_conversas_org_operador_atualizado_idx").on(t.organizationId, t.operadorId, t.atualizadoEm),
    check("playground_conversas_canal_check", sql`${t.canal} in ('whatsapp_dm', 'whatsapp_group')`),
    check("playground_conversas_titulo_check", sql`char_length(btrim(${t.titulo})) between 1 and 120`),
    check("playground_conversas_operador_check", sql`char_length(${t.operadorId}) between 1 and 128`),
    check("playground_conversas_sessoes_check", sql`jsonb_typeof(${t.sessoes}) = 'object'`),
  ],
);

export const playgroundTurnos = pgTable(
  "playground_turnos",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull(),
    conversaId: uuid("conversa_id").notNull(),
    ordem: integer("ordem").notNull(),
    personaNome: text("persona_nome").notNull(),
    canal: text("canal", { enum: PLAYGROUND_CANAIS }).notNull(),
    alvo: text("alvo").notNull(),
    texto: text("texto").notNull(),
    enviadoEm: tstz("enviado_em").notNull(),
    estado: text("estado", { enum: PLAYGROUND_TURNO_ESTADOS }).notNull(),
    resposta: jsonb("resposta").$type<PlaygroundSimulateResponse | null>(),
    erro: jsonb("erro").$type<{ code: string; message: string } | null>(),
    eventos: jsonb("eventos").$type<PlaygroundEventoGravado[]>().notNull().default(sql`'[]'::jsonb`),
    duracaoMs: integer("duracao_ms"),
    criadoEm: tstz("criado_em").notNull().defaultNow(),
  },
  (t) => [
    unique("playground_turnos_conversa_ordem_key").on(t.organizationId, t.conversaId, t.ordem),
    foreignKey({
      name: "playground_turnos_conversa_fk",
      columns: [t.organizationId, t.conversaId],
      foreignColumns: [playgroundConversas.organizationId, playgroundConversas.id],
    }).onDelete("cascade"),
    check("playground_turnos_canal_check", sql`${t.canal} in ('whatsapp_dm', 'whatsapp_group')`),
    check("playground_turnos_estado_check", sql`${t.estado} in ('ok', 'erro', 'interrompido')`),
    check("playground_turnos_eventos_check", sql`jsonb_typeof(${t.eventos}) = 'array'`),
  ],
);

// ---------------------------------------------------------------------------
// Conversas reais de WhatsApp (migration 0009): histórico completo + observabilidade.
// ---------------------------------------------------------------------------
export const WHATSAPP_DIRECOES_MENSAGEM = [
  "inbound",
  "outbound_agente",
  "outbound_operador",
  "outbound_rotina",
] as const;

export const WHATSAPP_STATUS_ENTREGA = ["recebida", "enviada", "falha", "nao_enviada"] as const;

export const whatsappConversas = pgTable(
  "whatsapp_conversas",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizacoes.id, { onDelete: "cascade" }),
    sessionName: text("session_name").notNull(),
    chatId: text("chat_id").notNull(),
    canal: text("canal", { enum: PLAYGROUND_CANAIS }).notNull(),
    titulo: text("titulo").notNull(),
    contatoTelefone: text("contato_telefone"),
    contatoNome: text("contato_nome"),
    usuarioId: uuid("usuario_id"),
    grupoId: uuid("grupo_id"),
    riskProfile: text("risk_profile", { enum: ["internal", "farm", "commercial"] }).notNull().default("internal"),
    totalMensagens: integer("total_mensagens").notNull().default(0),
    totalTurnosAgente: integer("total_turnos_agente").notNull().default(0),
    totalErros: integer("total_erros").notNull().default(0),
    totalGuardrails: integer("total_guardrails").notNull().default(0),
    ultimaMensagemPreview: text("ultima_mensagem_preview"),
    ultimoStatus: text("ultimo_status"),
    ultimoAgenteId: text("ultimo_agente_id"),
    agentePausado: boolean("agente_pausado").notNull().default(false),
    observacoesOperador: text("observacoes_operador"),
    criadoEm: tstz("criado_em").notNull().defaultNow(),
    atualizadoEm: tstz("atualizado_em").notNull().defaultNow(),
  },
  (t) => [
    unique("whatsapp_conversas_org_id_key").on(t.organizationId, t.id),
    unique("whatsapp_conversas_org_session_chat_key").on(t.organizationId, t.sessionName, t.chatId),
    index("whatsapp_conversas_org_atualizado_idx").on(t.organizationId, t.atualizadoEm),
    index("whatsapp_conversas_org_session_atualizado_idx").on(t.organizationId, t.sessionName, t.atualizadoEm),
    index("whatsapp_conversas_org_canal_atualizado_idx").on(t.organizationId, t.canal, t.atualizadoEm),
    check("whatsapp_conversas_canal_check", sql`${t.canal} in ('whatsapp_dm', 'whatsapp_group')`),
    check("whatsapp_conversas_risk_profile_check", sql`${t.riskProfile} in ('internal', 'farm', 'commercial')`),
    check("whatsapp_conversas_titulo_check", sql`char_length(btrim(${t.titulo})) between 1 and 160`),
    check(
      "whatsapp_conversas_obs_len_check",
      sql`${t.observacoesOperador} is null or char_length(${t.observacoesOperador}) <= 4000`,
    ),
  ],
);

export const whatsappMensagens = pgTable(
  "whatsapp_mensagens",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull(),
    conversaId: uuid("conversa_id").notNull(),
    ordem: integer("ordem").notNull(),
    direcao: text("direcao", { enum: WHATSAPP_DIRECOES_MENSAGEM })
      .$type<WhatsappDirecaoMensagem>()
      .notNull(),
    providerMessageId: text("provider_message_id"),
    correlationId: text("correlation_id"),
    remetenteTelefone: text("remetente_telefone"),
    remetenteNome: text("remetente_nome"),
    remetenteUsuarioId: uuid("remetente_usuario_id"),
    texto: text("texto").notNull().default(""),
    textoTranscrito: text("texto_transcrito"),
    midia: jsonb("midia").$type<WhatsappMidiaResumo | null>(),
    statusExecucao: text("status_execucao"),
    statusEntrega: text("status_entrega", { enum: WHATSAPP_STATUS_ENTREGA }).$type<WhatsappStatusEntrega | null>(),
    erroEntrega: text("erro_entrega"),
    agenteId: text("agente_id"),
    modeloUsado: text("modelo_usado"),
    latenciaMs: integer("latencia_ms"),
    raioX: jsonb("raio_x").$type<PlaygroundSimulateResponse | null>(),
    eventos: jsonb("eventos").$type<PlaygroundEventoGravado[]>().notNull().default(sql`'[]'::jsonb`),
    enviadoEm: tstz("enviado_em").notNull().defaultNow(),
    criadoEm: tstz("criado_em").notNull().defaultNow(),
  },
  (t) => [
    unique("whatsapp_mensagens_conversa_ordem_key").on(t.organizationId, t.conversaId, t.ordem),
    index("whatsapp_mensagens_org_conversa_ordem_idx").on(t.organizationId, t.conversaId, t.ordem),
    index("whatsapp_mensagens_org_enviado_idx").on(t.organizationId, t.enviadoEm),
    index("whatsapp_mensagens_org_correlation_idx").on(t.organizationId, t.correlationId),
    foreignKey({
      name: "whatsapp_mensagens_conversa_fk",
      columns: [t.organizationId, t.conversaId],
      foreignColumns: [whatsappConversas.organizationId, whatsappConversas.id],
    }).onDelete("cascade"),
    check(
      "whatsapp_mensagens_direcao_check",
      sql`${t.direcao} in ('inbound', 'outbound_agente', 'outbound_operador', 'outbound_rotina')`,
    ),
    check(
      "whatsapp_mensagens_entrega_check",
      sql`${t.statusEntrega} is null or ${t.statusEntrega} in ('recebida', 'enviada', 'falha', 'nao_enviada')`,
    ),
    check("whatsapp_mensagens_eventos_check", sql`jsonb_typeof(${t.eventos}) = 'array'`),
  ],
);

/** Tabelas tenant-scoped (todas exceto `organizacoes`, cuja PK é o próprio organization_id). */
export const TENANT_TABLE_NAMES = [
  "unidades",
  "usuarios",
  "papeis",
  "usuario_papeis",
  "carteiras",
  "grupos_whatsapp",
  "sessoes_waha",
  "concessoes_ferramenta",
  "agentes_dinamicos",
  "skills_dinamicas",
  "telas_vermelhas",
  "agendamentos_org",
  "audit_logs",
  "provedores_llm",
  "playground_conversas",
  "playground_turnos",
  "whatsapp_inbound_dedup",
  "solicitacoes_agente",
  "whatsapp_conversas",
  "whatsapp_mensagens",
  "ia_funcoes",
  "whatsapp_participantes",
  "whatsapp_kits",
  "execucoes_rotina",
  ...NOMES_ENVIOS,
  ...NOMES_LIBERACAO,
  ...NOMES_ACOES,
] as const;

export const GOVERNANCE_TABLE_NAMES = ["organizacoes", ...TENANT_TABLE_NAMES] as const;
export type GovernanceTableName = (typeof GOVERNANCE_TABLE_NAMES)[number];

export const governanceSchema = {
  organizacoes,
  unidades,
  usuarios,
  papeis,
  usuarioPapeis,
  carteiras,
  sessoesWaha,
  gruposWhatsapp,
  concessoesFerramenta,
  agentesDinamicos,
  skillsDinamicas,
  telasVermelhas,
  agendamentosOrg,
  auditLogs,
  provedoresLlm,
  playgroundConversas,
  playgroundTurnos,
  whatsappInboundDedup,
  solicitacoesAgente,
  whatsappConversas,
  whatsappMensagens,
  iaFuncoes,
  whatsappParticipantes,
  whatsappKits,
  execucoesRotina,
  ...tabelasEnvios,
  ...tabelasLiberacao,
  ...tabelasAcoes,
};

export type OrganizacaoRow = typeof organizacoes.$inferSelect;
export type UnidadeRow = typeof unidades.$inferSelect;
export type UsuarioRow = typeof usuarios.$inferSelect;
export type PapelRow = typeof papeis.$inferSelect;
export type UsuarioPapelRow = typeof usuarioPapeis.$inferSelect;
export type CarteiraRow = typeof carteiras.$inferSelect;
export type SessaoWahaRow = typeof sessoesWaha.$inferSelect;
export type GrupoWhatsappRow = typeof gruposWhatsapp.$inferSelect;
export type ConcessaoFerramentaRow = typeof concessoesFerramenta.$inferSelect;
export type AgenteDinamicoRow = typeof agentesDinamicos.$inferSelect;
export type SkillDinamicaRow = typeof skillsDinamicas.$inferSelect;
export type TelaVermelhaRow = typeof telasVermelhas.$inferSelect;
export type AgendamentoOrgRow = typeof agendamentosOrg.$inferSelect;
export type ExecucaoRotinaRow = typeof execucoesRotina.$inferSelect;
export type AuditLogRow = typeof auditLogs.$inferSelect;
export type ProvedorLlmRow = typeof provedoresLlm.$inferSelect;
export type IaFuncaoRow = typeof iaFuncoes.$inferSelect;
export type PlaygroundConversaRow = typeof playgroundConversas.$inferSelect;
export type PlaygroundTurnoRow = typeof playgroundTurnos.$inferSelect;
export type SolicitacaoAgenteRow = typeof solicitacoesAgente.$inferSelect;
export type WhatsappConversaRow = typeof whatsappConversas.$inferSelect;
export type WhatsappMensagemRow = typeof whatsappMensagens.$inferSelect;
export type WhatsappParticipanteRow = typeof whatsappParticipantes.$inferSelect;
export type WhatsappKitRow = typeof whatsappKits.$inferSelect;
