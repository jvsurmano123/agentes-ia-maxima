/**
 * Entrypoint HTTP do `@maxima/mastra-server` (Hono + @hono/node-server).
 *
 * Boot: `.env` (app e raiz, sem sobrescrever o ambiente) → configuração validada →
 * runtime → storage do Mastra (schema dedicado) → bootstrap das Organizações (seed
 * inicial UMA vez quando o GovernanceStore está vazio) → canal + cron → HTTP em loopback.
 */
import { serve } from "@hono/node-server";
import { createApp } from "./app.js";
import { ConfigError, loadConfig } from "./config.js";
import { bootstrapOrganizations } from "./dev-seed.js";
import { loadEnvFiles, redactSecrets } from "./env.js";
import { createMaximaRuntime } from "./runtime.js";

async function main(): Promise<void> {
  const envFiles = loadEnvFiles();
  if (envFiles.arquivos.length > 0) {
    console.log(`[maxima] .env carregado (${envFiles.arquivos.length} arquivo(s), ${envFiles.aplicadas} variável(is) aplicada(s)).`);
  }
  const config = loadConfig();
  if (config.encryptionKeyEphemeral) {
    console.warn(
      config.databaseUrl
        ? "[maxima] CREDENTIALS_ENCRYPTION_KEY ausente com banco persistente: a Central de IA recusa gravar chaves (ficariam ilegíveis ao reiniciar)."
        : "[maxima] CREDENTIALS_ENCRYPTION_KEY ausente: usando chave efêmera (apenas desenvolvimento).",
    );
  }
  const runtime = await createMaximaRuntime({ config });

  const storage = await runtime.initStorage();
  if (storage.erro) {
    console.error(`[maxima] falha ao inicializar o storage do Mastra (${storage.kind}${storage.schema ? `, schema "${storage.schema}"` : ""}): ${storage.erro}`);
  } else {
    console.log(`[maxima] storage do Mastra pronto (${storage.kind}${storage.schema ? `, schema "${storage.schema}"` : ""}).`);
  }

  const boot = await bootstrapOrganizations(runtime);
  console.log(
    boot.seeded
      ? `[maxima] GovernanceStore vazio: seed inicial aplicado (${boot.organizacoes.length} Organizações).`
      : `[maxima] ${boot.organizacoes.length} Organização(ões) carregada(s) do GovernanceStore (${runtime.store.kind}).`,
  );

  await runtime.start();
  const app = createApp(runtime);
  const server = serve({ fetch: app.fetch, port: config.port, hostname: config.host }, (info) => {
    console.log(`[maxima] mastra-server ouvindo em http://${info.address}:${info.port} (${config.env})`);
  });

  const shutdown = async (signal: string) => {
    console.log(`[maxima] ${signal} recebido, encerrando...`);
    server.close();
    await runtime.stop().catch((error) => console.error(`[maxima] erro ao encerrar runtime: ${redactSecrets(String(error))}`));
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

main().catch((error) => {
  if (error instanceof ConfigError) {
    console.error(`[maxima] configuração inválida: ${error.message}`);
  } else {
    const detalhe = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    console.error(`[maxima] falha ao iniciar: ${redactSecrets(detalhe)}`);
  }
  process.exit(1);
});
