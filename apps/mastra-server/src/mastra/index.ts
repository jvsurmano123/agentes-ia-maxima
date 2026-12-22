/**
 * Entrypoint oficial para o **Mastra Studio** (`pnpm --filter @maxima/mastra-server studio`).
 * Expõe todos os 32 agentes canônicos da hierarquia em 3 níveis, os 3 Mastra Workflows
 * (Auditoria 3 Camadas, Sandbox do Arquiteto e Follow-up) e a Observabilidade nativa.
 *
 * Em modo Studio local, um middleware injeta automaticamente um `RequestContext`
 * de desenvolvimento (Diretor Máxima Nível 4 com Carteira completa) quando o
 * Playground envia mensagens sem contexto explícito. Em produção (`src/server.ts`),
 * nenhum contexto default é jamais injetado.
 */
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Mastra } from "@mastra/core";
import type { RequestContextData } from "@maxima/shared-types";
import { loadConfig } from "../config.js";
import { createRunState, MAXIMA_CTX_KEY, MAXIMA_RUN_STATE_KEY } from "../context.js";
import { bootstrapOrganizations } from "../dev-seed.js";
import { createMaximaRuntime } from "../runtime.js";

function resolveSopsDir(): string {
  const roots = [process.cwd(), dirname(fileURLToPath(import.meta.url))];
  for (const start of roots) {
    let dir = start;
    for (let i = 0; i < 8; i++) {
      const candidate = resolve(dir, "sops");
      if (existsSync(candidate)) return candidate;
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  return resolve(process.cwd(), "sops");
}

const config = loadConfig({
  ...process.env,
  NODE_ENV: process.env.MASTRA_STUDIO_ENV ?? "development",
});

const runtime = await createMaximaRuntime({
  config,
  sopsDir: resolveSopsDir(),
  enableMemory: true,
  enableObservability: true,
});

// Bootstrap idempotente: seed inicial apenas quando o GovernanceStore está vazio.
await runtime.initStorage();
await bootstrapOrganizations(runtime);

async function buildStudioDefaultContext(): Promise<RequestContextData | null> {
  const resolved = await runtime.store.resolveRequestContext({
    correlationId: "studio-playground",
    senderPhone: "+5562999990001", // Marcelo — Diretor Executivo Máxima (Nível 4)
    channelType: "whatsapp_dm",
  });
  if (resolved.ok) return resolved.context;
  console.warn("[maxima-studio] fallback context:", resolved.code);
  return null;
}

const studioDefaultContext = await buildStudioDefaultContext();
console.log("[maxima-studio] default RequestContext pronto:", Boolean(studioDefaultContext), studioDefaultContext?.organizationSlug);

export const mastra = new Mastra({
  agents: runtime.agents.all,
  workflows: runtime.workflows,
  server: {
    port: Number(process.env.MASTRA_STUDIO_PORT ?? 4112),
    // Loopback por padrão: o Mastra Studio nunca fica exposto publicamente.
    host: process.env.MASTRA_STUDIO_HOST ?? "127.0.0.1",
    middleware: [
      {
        path: "/api/*",
        handler: async (c, next) => {
          const rc = c.get("requestContext") as
            | { get(key: string): unknown; set(key: string, value: unknown): void }
            | undefined;
          if (rc && !rc.get(MAXIMA_CTX_KEY) && studioDefaultContext) {
            const correlationId = `studio:${Date.now()}`;
            rc.set(MAXIMA_CTX_KEY, { ...studioDefaultContext, correlationId });
            rc.set(MAXIMA_RUN_STATE_KEY, createRunState(correlationId));
          }
          await next();
        },
      },
    ],
  },
});

export { runtime };
