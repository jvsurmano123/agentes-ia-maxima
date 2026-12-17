import { defineConfig } from "drizzle-kit";

/**
 * Drizzle Kit do banco de governança.
 *
 * As migrations versionadas em `drizzle/` são SQL escrito e revisado à mão (RLS, FORCE RLS,
 * triggers append-only, papel `maxima_app`) e aplicadas por `src/migrate.ts`.
 * Use `pnpm db:generate` apenas para gerar um rascunho de DDL a partir de `src/schema.ts`,
 * revisá-lo e incorporá-lo a uma NOVA migration manual `drizzle/NNNN_<nome>.sql`.
 */
export default defineConfig({
  dialect: "postgresql",
  schema: "./src/schema.ts",
  out: "./drizzle",
  dbCredentials: {
    url: process.env.DATABASE_URL ?? "postgresql://postgres:postgres@localhost:54322/postgres",
  },
  migrations: {
    schema: "app",
    table: "governance_migrations",
  },
  strict: true,
  verbose: true,
});
