/**
 * Runner de migrations SQL do `@maxima/governance-db`.
 *
 * - Aplica, em ordem lexicográfica, os arquivos `drizzle/*.sql` ainda não aplicados.
 * - Cada arquivo roda em sua própria transação; falha => ROLLBACK e abort.
 * - Registra nome + SHA-256 em `app.governance_migrations`; um arquivo já aplicado cujo
 *   conteúdo mudou aborta a execução (migrations são imutáveis — crie uma nova).
 * - `pg_advisory_xact_lock` impede execuções concorrentes (ex.: várias réplicas subindo).
 *
 * Uso: `DATABASE_URL=postgres://... pnpm --filter @maxima/governance-db db:migrate`
 * Deve rodar com um usuário privilegiado (dono do schema), nunca com `maxima_app`.
 */
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import pg from "pg";

export const DEFAULT_MIGRATIONS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../drizzle");
const ADVISORY_LOCK_KEY = 7_204_610_001; // chave fixa do governance-db

export interface MigrationFile {
  name: string;
  sql: string;
  checksum: string;
}

export interface MigrateResult {
  applied: string[];
  skipped: string[];
}

export async function loadMigrationFiles(dir: string = DEFAULT_MIGRATIONS_DIR): Promise<MigrationFile[]> {
  const names = (await readdir(dir)).filter((f) => /^\d{4}_[a-z0-9_]+\.sql$/.test(f)).sort();
  return Promise.all(
    names.map(async (name) => {
      const sql = await readFile(join(dir, name), "utf8");
      return { name, sql, checksum: createHash("sha256").update(sql).digest("hex") };
    }),
  );
}

export async function runMigrations(
  client: pg.ClientBase,
  options: { dir?: string; log?: (msg: string) => void } = {},
): Promise<MigrateResult> {
  const log = options.log ?? (() => {});
  const files = await loadMigrationFiles(options.dir);
  const result: MigrateResult = { applied: [], skipped: [] };

  // Bootstrap sob o mesmo advisory lock: execuções concorrentes (réplicas, suítes de teste em
  // paralelo) não disputam o CREATE ... IF NOT EXISTS do catálogo.
  await client.query("BEGIN");
  try {
    await client.query("SELECT pg_advisory_xact_lock($1)", [ADVISORY_LOCK_KEY]);
    await client.query("CREATE SCHEMA IF NOT EXISTS app");
    await client.query(`
      CREATE TABLE IF NOT EXISTS app.governance_migrations (
        name        text PRIMARY KEY,
        checksum    text NOT NULL,
        applied_at  timestamptz NOT NULL DEFAULT now()
      )
    `);
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  }

  for (const file of files) {
    await client.query("BEGIN");
    try {
      await client.query("SELECT pg_advisory_xact_lock($1)", [ADVISORY_LOCK_KEY]);
      const { rows } = await client.query<{ checksum: string }>(
        "SELECT checksum FROM app.governance_migrations WHERE name = $1",
        [file.name],
      );
      if (rows[0]) {
        if (rows[0].checksum !== file.checksum) {
          throw new Error(
            `Migration ${file.name} já aplicada com checksum diferente (${rows[0].checksum.slice(0, 12)}…). ` +
              "Migrations são imutáveis: crie um novo arquivo.",
          );
        }
        await client.query("COMMIT");
        result.skipped.push(file.name);
        log(`= ${file.name} (já aplicada)`);
        continue;
      }
      await client.query(file.sql);
      await client.query("INSERT INTO app.governance_migrations (name, checksum) VALUES ($1, $2)", [
        file.name,
        file.checksum,
      ]);
      await client.query("COMMIT");
      result.applied.push(file.name);
      log(`+ ${file.name}`);
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    }
  }
  return result;
}

async function main(): Promise<void> {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    console.error("DATABASE_URL não definida.");
    process.exit(1);
  }
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    const { applied, skipped } = await runMigrations(client, { log: (m) => console.log(m) });
    console.log(`governance-db: ${applied.length} aplicada(s), ${skipped.length} já existente(s).`);
  } finally {
    await client.end();
  }
}

const invokedDirectly = process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (invokedDirectly) {
  main().catch((err: unknown) => {
    console.error("governance-db: falha na migration:", err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
