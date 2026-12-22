/**
 * Entrypoint Vercel Serverless (Web Fetch API nativo) para o `@maxima/mastra-server`.
 */
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PostgresGovernanceStore, type GovernanceStore } from "@maxima/governance-db";
import type { Hono } from "hono";
import { createApp } from "./app.js";
import { loadConfig } from "./config.js";
import { bootstrapOrganizations } from "./dev-seed.js";
import { createMaximaRuntime, type MaximaRuntime } from "./runtime.js";
import { criarTickHandler, ROTA_TICK } from "./scheduler/tick.js";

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

/** Tempo do ciclo de rotinas antes de deixar o resto para o próximo; a função dura até 300 s (vercel.json). */
const LIMITE_CICLO_ROTINAS_MS = 180_000;
/** Depois disto nenhum envio novo começa: o último ainda tem 60 s para terminar e ser registrado. */
const LIMITE_ENVIO_ROTINAS_MS = 240_000;

let appPromise: Promise<{ app: Hono; runtime: MaximaRuntime }> | null = null;

async function getApp(): Promise<{ app: Hono; runtime: MaximaRuntime }> {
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
        limiteCicloRotinasMs: LIMITE_CICLO_ROTINAS_MS,
        limiteEnvioRotinasMs: LIMITE_ENVIO_ROTINAS_MS,
      });
      await runtime.initStorage();
      await bootstrapOrganizations(runtime);
      // Liga os consumidores do canal (fila direta em memória) sem iniciar o loop de CronDispatcher.
      await runtime.channel.start();
      return { app: createApp(runtime), runtime };
    })().catch((err) => {
      appPromise = null;
      throw err;
    });
  }
  return appPromise;
}

let storeDoTick: GovernanceStore | null = null;

/** Disparo agendado: autentica e confere o banco antes de decidir se precisa do runtime. */
const tick = criarTickHandler({
  segredo: () => process.env.CRON_SECRET,
  config: loadConfig,
  store: (config) => {
    if (!config.databaseUrl) throw new Error("DATABASE_URL ausente: o agendador não tem de onde ler as rotinas.");
    return (storeDoTick ??= new PostgresGovernanceStore({ connectionString: config.databaseUrl, vaultKey: config.encryptionKey }));
  },
  runtime: async () => (await getApp()).runtime,
});

async function dispatch(request: Request): Promise<Response> {
  if (request.method === "GET" && new URL(request.url).pathname === ROTA_TICK) return tick(request);
  const { app } = await getApp();
  return app.fetch(request);
}

export const GET = dispatch;
export const POST = dispatch;
export const PUT = dispatch;
export const PATCH = dispatch;
export const DELETE = dispatch;
export const OPTIONS = dispatch;
export default { fetch: dispatch };
