/**
 * Entrypoint Vercel Serverless (Web Fetch API nativo) para o `@maxima/mastra-server`.
 */
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Hono } from "hono";
import { createApp } from "./app.js";
import { loadConfig } from "./config.js";
import { bootstrapOrganizations } from "./dev-seed.js";
import { createMaximaRuntime } from "./runtime.js";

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

let appPromise: Promise<Hono> | null = null;

async function getApp(): Promise<Hono> {
  if (!appPromise) {
    appPromise = (async () => {
      const config = loadConfig();
      if (config.encryptionKeyEphemeral) {
        // Sem a chave-mestra, a Central de IA recusa gravar chaves: elas ficariam ilegíveis no próximo cold start.
        console.warn("[maxima] CREDENTIALS_ENCRYPTION_KEY ausente: chaves da Central de IA não podem ser gravadas.");
      }
      const runtime = await createMaximaRuntime({
        config,
        sopsDir: resolveSopsDir(),
      });
      await runtime.initStorage();
      await bootstrapOrganizations(runtime);
      // Liga os consumidores do canal (fila direta em memória) sem iniciar o loop de CronDispatcher.
      await runtime.channel.start();
      return createApp(runtime);
    })().catch((err) => {
      appPromise = null;
      throw err;
    });
  }
  return appPromise;
}

async function dispatch(request: Request): Promise<Response> {
  const inner = await getApp();
  return inner.fetch(request);
}

export const GET = dispatch;
export const POST = dispatch;
export const PUT = dispatch;
export const PATCH = dispatch;
export const DELETE = dispatch;
export const OPTIONS = dispatch;
export default { fetch: dispatch };
