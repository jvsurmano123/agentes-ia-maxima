/**
 * Configuração validada (Zod) do `@maxima/mastra-server`.
 *
 * - Lê as variáveis documentadas em `.env.example` (raiz do monorepo).
 * - Garante que o Auditor Cross-Model rode em uma FAMÍLIA de modelo diferente do
 *   Executor (ADR-0007 / ADR-0009) — falha na inicialização caso contrário.
 * - Possui defaults seguros para modo local/teste: sem `DATABASE_URL` tudo roda em
 *   memória e a chave do cofre é gerada de forma efêmera (nunca em produção).
 */
import { randomBytes } from "node:crypto";
import { familiaDoValorDeModelo, type SessionRiskProfile } from "@maxima/shared-types";
import { z } from "zod";
import { ROTINAS_MODOS, type RotinasModo } from "./scheduler/modo-envio.js";

export const DEFAULT_EXECUTOR_MODEL = "anthropic/claude-sonnet-5-5";
export const DEFAULT_EXECUTOR_FALLBACK_MODEL = "openai/gpt-5.2";
export const DEFAULT_AUDITOR_MODEL = "google/gemini-3.1-pro-preview";
export const DEFAULT_AUDITOR_FALLBACK_MODEL = "openai/gpt-5.2";
export const DEFAULT_ROUTER_MODEL = "anthropic/claude-haiku-5-5";

/** Família de modelo (provedor) usada para garantir auditoria realmente independente. */
export type ModelFamily = "anthropic" | "google" | "openai" | "xai" | "deepseek" | "mistral" | "meta" | "scripted" | string;

/**
 * Família de um modelo: id do Mastra Model Router (`provider/model`, com gateways como
 * `openrouter/google/...` desembrulhados) ou referência da Central de IA
 * (`conexao:<id>/<modelo>`). O nome do modelo manda (`groq/llama-3.3-70b` → `meta`).
 */
export function modelFamily(modelId: string): ModelFamily {
  return familiaDoValorDeModelo(modelId) || "desconhecida";
}

const SessionsSchema = z
  .string()
  .default("maxima-interno:internal,maxima-fazendas:farm,maxima-comercial:commercial")
  .transform((raw, ctx) => {
    const out: Record<string, SessionRiskProfile> = {};
    for (const item of raw.split(",").map((s) => s.trim()).filter(Boolean)) {
      const [name, profile] = item.split(":").map((s) => s.trim());
      if (!name || (profile !== "internal" && profile !== "farm" && profile !== "commercial")) {
        ctx.addIssue({ code: "custom", message: `Sessão WAHA inválida: "${item}" (use nome:internal|farm|commercial).` });
        continue;
      }
      out[name] = profile;
    }
    return out;
  });

const OptionalString = z
  .string()
  .optional()
  .transform((v) => (v && v.trim().length > 0 ? v.trim() : undefined));

export const MaximaEnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  MASTRA_SERVER_PORT: z.coerce.number().int().min(1).max(65535).default(4111),
  MASTRA_SERVER_HOST: z.string().default("127.0.0.1"),
  DATABASE_URL: OptionalString,
  CREDENTIALS_ENCRYPTION_KEY: OptionalString,
  MASTRA_ADMIN_API_TOKEN: OptionalString,
  DEFAULT_EXECUTOR_MODEL: z.string().default(DEFAULT_EXECUTOR_MODEL),
  DEFAULT_EXECUTOR_FALLBACK_MODEL: z.string().default(DEFAULT_EXECUTOR_FALLBACK_MODEL),
  DEFAULT_AUDITOR_MODEL: z.string().default(DEFAULT_AUDITOR_MODEL),
  DEFAULT_AUDITOR_FALLBACK_MODEL: z.string().default(DEFAULT_AUDITOR_FALLBACK_MODEL),
  DEFAULT_ROUTER_MODEL: z.string().default(DEFAULT_ROUTER_MODEL),
  WAHA_BASE_URL: z.string().url().default("http://localhost:3000"),
  WAHA_API_KEY: OptionalString,
  WAHA_WEBHOOK_SECRET: OptionalString,
  WAHA_SESSIONS: SessionsSchema,
  WHATSAPP_DRIVER: z.enum(["auto", "evolution", "waha", "in-memory"]).default("auto"),
  EVOLUTION_BASE_URL: OptionalString,
  EVOLUTION_API_KEY: OptionalString,
  WHATSAPP_WEBHOOK_SECRET: OptionalString,
  WHATSAPP_WEBHOOK_ALLOW_UNSIGNED: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
  WHATSAPP_WEBHOOK_PUBLIC_URL: OptionalString,
  /** Logo da Máxima (URL pública https, PNG ou JPG): foto dos grupos criados pelo kit (ADR-0015). */
  WHATSAPP_LOGO_URL: OptionalString,
  WHATSAPP_QUEUE_MODE: z.enum(["auto", "direct", "pg-boss"]).default("auto"),
  /** Guarda das provas de ação: bucket privado do Supabase. As três juntas, ou nenhum arquivo é guardado em produção. */
  SUPABASE_URL: OptionalString,
  SUPABASE_SERVICE_ROLE_KEY: OptionalString,
  PROVAS_BUCKET: OptionalString,
  WHISPER_BASE_URL: OptionalString,
  WHISPER_API_KEY: OptionalString,
  WHISPER_MODEL: z.string().default("Systran/faster-whisper-small"),
  OPENAI_API_KEY: OptionalString,
  VERCEL: OptionalString,
  MAXIMA_OBSERVATIONAL_MEMORY: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
  MAXIMA_CRON_TICK_MS: z.coerce.number().int().min(1000).default(60_000),
  /** Trava geral das rotinas automáticas (ADR-0024 §2). Ausente ou inválida = `desligado`. */
  MAXIMA_ROTINAS_MODO: z.enum(ROTINAS_MODOS).catch("desligado"),
  /** E-mail do primeiro operador (Supabase Auth) vinculado ao Nível 4 da Organização interna. */
  MAXIMA_BOOTSTRAP_ADMIN_EMAIL: OptionalString,
  /** Schema dedicado (fora do `public` exposto pelo PostgREST) para as tabelas do Mastra. */
  MASTRA_STORAGE_SCHEMA: z
    .string()
    .regex(/^[a-z_][a-z0-9_]{0,62}$/, "MASTRA_STORAGE_SCHEMA deve ser um identificador Postgres simples.")
    .refine((v) => v !== "public", "MASTRA_STORAGE_SCHEMA não pode ser 'public' (exposto pelo PostgREST).")
    .default("mastra"),
});
export type MaximaEnv = z.infer<typeof MaximaEnvSchema>;

export interface ModelConfig {
  executor: string;
  executorFallback: string;
  auditor: string;
  auditorFallback: string;
  router: string;
}

export interface MaximaServerConfig {
  env: MaximaEnv["NODE_ENV"];
  port: number;
  host: string;
  databaseUrl: string | undefined;
  /** 64 caracteres hex (32 bytes) — chave mestra do cofre AES-256-GCM. */
  encryptionKey: string;
  /** `true` quando a chave foi gerada efemeramente (apenas local/teste). */
  encryptionKeyEphemeral: boolean;
  adminToken: string;
  models: ModelConfig;
  waha: {
    baseUrl: string;
    apiKey: string | undefined;
    webhookSecret: string | undefined;
    sessions: Record<string, SessionRiskProfile>;
  };
  whatsapp: {
    driver: "auto" | "evolution" | "waha" | "in-memory";
    evolutionBaseUrl: string | undefined;
    evolutionApiKey: string | undefined;
    webhookSecret: string | undefined;
    /** Aceita webhook sem assinatura só em dev/teste (nunca em produção). */
    allowUnsignedWebhooks?: boolean;
    webhookPublicUrl: string | undefined;
    queueMode: "auto" | "direct" | "pg-boss";
    isVercel: boolean;
    /** Foto dos grupos criados pelo kit (`WHATSAPP_LOGO_URL`); sem ela, os grupos ficam sem foto. */
    logoUrl?: string;
  };
  /** Sem uma delas, a guarda de provas recusa em produção e fica em memória no resto (`guardaDeProvasDe`). */
  provas: {
    endereco: string | undefined;
    chave: string | undefined;
    bucket: string | undefined;
  };
  whisper: {
    baseUrl: string | undefined;
    apiKey: string | undefined;
    model: string;
  };
  observationalMemory: boolean;
  cronTickMs: number;
  rotinasModo: RotinasModo;
  /** E-mail do operador bootstrap (vínculo inicial do Supabase Auth). */
  bootstrapAdminEmail: string | undefined;
  /** Schema Postgres das tabelas do Mastra (nunca `public`). */
  mastraStorageSchema: string;
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

/** Garante que o Auditor Cross-Model esteja em família distinta do Executor (inclusive nos fallbacks). */
export function assertCrossModelIndependence(models: Pick<ModelConfig, "executor" | "auditor"> & Partial<ModelConfig>): void {
  const exec = modelFamily(models.executor);
  const aud = modelFamily(models.auditor);
  if (exec === aud) {
    throw new ConfigError(
      `Auditor Cross-Model (${models.auditor}) deve usar família de modelo diferente do Executor (${models.executor}).`,
    );
  }
  if (models.auditorFallback && modelFamily(models.auditorFallback) === exec) {
    throw new ConfigError(
      `Fallback do Auditor (${models.auditorFallback}) não pode pertencer à família do Executor (${exec}).`,
    );
  }
}

/**
 * Carrega e valida a configuração. Em `production`, exige `DATABASE_URL`,
 * `CREDENTIALS_ENCRYPTION_KEY`, `MASTRA_ADMIN_API_TOKEN` e o segredo do
 * webhook WhatsApp (`WHATSAPP_WEBHOOK_SECRET` ou `WAHA_WEBHOOK_SECRET`).
 */
export function loadConfig(env: Record<string, string | undefined> = process.env): MaximaServerConfig {
  const parsed = MaximaEnvSchema.safeParse(env);
  if (!parsed.success) {
    const detalhes = parsed.error.issues.map((i) => `${i.path.join(".") || "<env>"}: ${i.message}`).join("; ");
    throw new ConfigError(`Configuração inválida: ${detalhes}`);
  }
  const e = parsed.data;
  const production = e.NODE_ENV === "production";
  const resolvedWebhookSecret = e.WHATSAPP_WEBHOOK_SECRET ?? e.WAHA_WEBHOOK_SECRET;

  if (production) {
    const faltando = [
      !e.DATABASE_URL && "DATABASE_URL",
      !e.CREDENTIALS_ENCRYPTION_KEY && "CREDENTIALS_ENCRYPTION_KEY",
      !e.MASTRA_ADMIN_API_TOKEN && "MASTRA_ADMIN_API_TOKEN",
      !resolvedWebhookSecret && "WHATSAPP_WEBHOOK_SECRET (ou WAHA_WEBHOOK_SECRET)",
    ].filter(Boolean);
    if (faltando.length > 0) {
      throw new ConfigError(`Em produção é obrigatório definir: ${faltando.join(", ")}.`);
    }
    if (e.MASTRA_ADMIN_API_TOKEN === "dev-admin-token" || (e.MASTRA_ADMIN_API_TOKEN?.length ?? 0) < 24) {
      throw new ConfigError("MASTRA_ADMIN_API_TOKEN de produção deve ter ao menos 24 caracteres e não ser o default.");
    }
  }

  if (e.CREDENTIALS_ENCRYPTION_KEY && !/^[0-9a-fA-F]{64}$/.test(e.CREDENTIALS_ENCRYPTION_KEY)) {
    throw new ConfigError("CREDENTIALS_ENCRYPTION_KEY deve ter 64 caracteres hexadecimais (32 bytes).");
  }

  const models: ModelConfig = {
    executor: e.DEFAULT_EXECUTOR_MODEL,
    executorFallback: e.DEFAULT_EXECUTOR_FALLBACK_MODEL,
    auditor: e.DEFAULT_AUDITOR_MODEL,
    auditorFallback: e.DEFAULT_AUDITOR_FALLBACK_MODEL,
    router: e.DEFAULT_ROUTER_MODEL,
  };
  assertCrossModelIndependence(models);

  const encryptionKey = e.CREDENTIALS_ENCRYPTION_KEY ?? randomBytes(32).toString("hex");

  const whisperBaseUrl = e.WHISPER_BASE_URL ?? (e.OPENAI_API_KEY ? "https://api.openai.com/v1" : undefined);
  const whisperApiKey = e.WHISPER_BASE_URL ? e.WHISPER_API_KEY : e.OPENAI_API_KEY;
  const whisperModel = e.WHISPER_BASE_URL ? e.WHISPER_MODEL : "whisper-1";

  return {
    env: e.NODE_ENV,
    port: e.MASTRA_SERVER_PORT,
    host: e.MASTRA_SERVER_HOST,
    databaseUrl: e.DATABASE_URL,
    encryptionKey,
    encryptionKeyEphemeral: !e.CREDENTIALS_ENCRYPTION_KEY,
    adminToken: e.MASTRA_ADMIN_API_TOKEN ?? "dev-admin-token",
    models,
    waha: {
      baseUrl: e.WAHA_BASE_URL,
      apiKey: e.WAHA_API_KEY,
      webhookSecret: resolvedWebhookSecret,
      sessions: e.WAHA_SESSIONS,
    },
    whatsapp: {
      driver: e.WHATSAPP_DRIVER,
      evolutionBaseUrl: e.EVOLUTION_BASE_URL,
      evolutionApiKey: e.EVOLUTION_API_KEY,
      webhookSecret: resolvedWebhookSecret,
      allowUnsignedWebhooks: !production && e.WHATSAPP_WEBHOOK_ALLOW_UNSIGNED,
      webhookPublicUrl: e.WHATSAPP_WEBHOOK_PUBLIC_URL,
      queueMode: e.WHATSAPP_QUEUE_MODE,
      isVercel: e.VERCEL === "1" || e.VERCEL === "true",
      ...(e.WHATSAPP_LOGO_URL ? { logoUrl: e.WHATSAPP_LOGO_URL } : {}),
    },
    provas: { endereco: e.SUPABASE_URL, chave: e.SUPABASE_SERVICE_ROLE_KEY, bucket: e.PROVAS_BUCKET },
    whisper: {
      baseUrl: whisperBaseUrl,
      apiKey: whisperApiKey,
      model: whisperModel,
    },
    observationalMemory: e.MAXIMA_OBSERVATIONAL_MEMORY,
    cronTickMs: e.MAXIMA_CRON_TICK_MS,
    rotinasModo: e.MAXIMA_ROTINAS_MODO,
    bootstrapAdminEmail: e.MAXIMA_BOOTSTRAP_ADMIN_EMAIL?.toLowerCase(),
    mastraStorageSchema: e.MASTRA_STORAGE_SCHEMA,
  };
}

/** Configuração pronta para testes (sem banco, chave efêmera, token fixo). */
export function createTestConfig(overrides: Partial<MaximaServerConfig> = {}): MaximaServerConfig {
  const base = loadConfig({
    NODE_ENV: "test",
    MASTRA_ADMIN_API_TOKEN: "test-admin-token",
    CREDENTIALS_ENCRYPTION_KEY: randomBytes(32).toString("hex"),
  });
  return { ...base, ...overrides, models: { ...base.models, ...(overrides.models ?? {}) } };
}
