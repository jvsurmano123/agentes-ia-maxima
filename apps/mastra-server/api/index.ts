/**
 * Entrypoint Vercel Serverless para o `@maxima/mastra-server` (Hono).
 *
 * Inicializa o runtime + storage + bootstrap de Organizações uma única vez por
 * instância aquecida (sem iniciar cron em loop infinito em serverless) e delega
 * cada requisição HTTP ao `app.fetch` do Hono.
 */
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Hono } from "hono";
import { handle } from "hono/vercel";
import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { bootstrapOrganizations } from "../src/dev-seed.js";
import { createMaximaRuntime } from "../src/runtime.js";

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
      const runtime = await createMaximaRuntime({
        config,
        sopsDir: resolveSopsDir(),
      });
      await runtime.initStorage();
      await bootstrapOrganizations(runtime);
      return createApp(runtime);
    })().catch((err) => {
      appPromise = null;
      throw err;
    });
  }
  return appPromise;
}

const gateway = new Hono();
gateway.all("*", async (c) => {
  const inner = await getApp();
  return inner.fetch(c.req.raw);
});

const vercelHandler = handle(gateway);

export const GET = vercelHandler;
export const POST = vercelHandler;
export const PUT = vercelHandler;
export const PATCH = vercelHandler;
export const DELETE = vercelHandler;
export const OPTIONS = vercelHandler;
export default vercelHandler;
