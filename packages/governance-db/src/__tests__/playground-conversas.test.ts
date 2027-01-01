/**
 * Conversas do Playground (migration 0006): histórico por operador, isolado por
 * Organização, com turnos ordenados e cascata na exclusão da Organização.
 * Roda no store em memória e, com `GOVERNANCE_DB_TEST_URL`, também no Postgres real.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GovernanceError } from "../rules.js";
import {
  InMemoryGovernanceStore,
  PostgresGovernanceStore,
  tituloAutomaticoConversa,
  type GovernanceStore,
} from "../repository.js";
import { runMigrations } from "../migrate.js";
import type { RegistrarTurnoPlaygroundInput } from "../types.js";

const KEY_HEX = "0f1e2d3c4b5a69788796a5b4c3d2e1f00112233445566778899aabbccddeeff0";
const MIGRATION_0006_URL = new URL("../../drizzle/0006_playground_conversas.sql", import.meta.url);

async function expectGovErr(p: Promise<unknown>, code: GovernanceError["code"]): Promise<void> {
  await expect(p).rejects.toSatisfy((e: unknown) => e instanceof GovernanceError && e.code === code);
}

const sufixo = () => randomBytes(4).toString("hex");

function turno(conversaId: string, operadorId: string, extra: Partial<RegistrarTurnoPlaygroundInput> = {}): RegistrarTurnoPlaygroundInput {
  return {
    conversaId,
    operadorId,
    personaUserId: null,
    personaNome: "Ana Gerente",
    canal: "whatsapp_dm",
    alvo: "orquestrador",
    targetOrganizationId: null,
    sessoes: {},
    texto: "Calcula o GMD do lote 12",
    enviadoEm: "2026-12-18T12:00:00.000Z",
    estado: "ok",
    resposta: null,
    erro: null,
    eventos: [{ t: 0, evento: { type: "agent", agentId: "orquestrador" } }],
    duracaoMs: 1234,
    ...extra,
  };
}

function suite(nome: string, criar: () => Promise<GovernanceStore>) {
  describe(nome, () => {
    let store: GovernanceStore;
    beforeAll(async () => {
      store = await criar();
    });

    async function orgs() {
      const a = await store.createOrganizacao({ slug: `pg-a-${sufixo()}`, nome: "Org A", tipo: "cliente" });
      const b = await store.createOrganizacao({ slug: `pg-b-${sufixo()}`, nome: "Org B", tipo: "cliente" });
      return { a, b };
    }

    it("cria a conversa no 1º turno, ordena os turnos e mescla sessões e configuração", async () => {
      const { a } = await orgs();
      const id = randomUUID();
      const primeiro = await store.registrarTurnoPlayground(a.id, turno(id, "op-1", { sessoes: { "u:whatsapp_dm": "s1" } }));
      expect(primeiro.conversa).toMatchObject({
        id,
        operadorId: "op-1",
        titulo: "Calcula o GMD do lote 12",
        totalTurnos: 1,
        sessoes: { "u:whatsapp_dm": "s1" },
      });
      expect(primeiro.turno.ordem).toBe(0);
      const segundo = await store.registrarTurnoPlayground(
        a.id,
        turno(id, "op-1", {
          texto: "E o do lote 13?",
          canal: "whatsapp_group",
          alvo: "comercial",
          estado: "interrompido",
          erro: { code: "EXECUCAO_INTERROMPIDA", message: "parado" },
          sessoes: { "u:whatsapp_group": "s2" },
        }),
      );
      expect(segundo.turno.ordem).toBe(1);
      expect(segundo.conversa).toMatchObject({
        titulo: "Calcula o GMD do lote 12",
        canal: "whatsapp_group",
        alvo: "comercial",
        totalTurnos: 2,
        sessoes: { "u:whatsapp_dm": "s1", "u:whatsapp_group": "s2" },
      });
      const detalhe = await store.getConversaPlayground(a.id, "op-1", id);
      expect(detalhe?.turnos.map((t) => [t.ordem, t.texto, t.estado])).toEqual([
        [0, "Calcula o GMD do lote 12", "ok"],
        [1, "E o do lote 13?", "interrompido"],
      ]);
      expect(detalhe?.turnos[0]?.eventos).toEqual([{ t: 0, evento: { type: "agent", agentId: "orquestrador" } }]);
      expect(detalhe?.turnos[1]?.erro).toEqual({ code: "EXECUCAO_INTERROMPIDA", message: "parado" });
    });

    it("isola por operador e por Organização", async () => {
      const { a, b } = await orgs();
      const id = randomUUID();
      await store.registrarTurnoPlayground(a.id, turno(id, "op-1"));
      expect(await store.getConversaPlayground(a.id, "op-2", id)).toBeNull();
      expect(await store.getConversaPlayground(b.id, "op-1", id)).toBeNull();
      expect(await store.listConversasPlayground(a.id, "op-2")).toEqual([]);
      expect((await store.listConversasPlayground(a.id, "op-1")).map((c) => c.id)).toEqual([id]);
      await expectGovErr(store.registrarTurnoPlayground(a.id, turno(id, "op-2")), "CONFLITO");
      await expectGovErr(store.registrarTurnoPlayground(b.id, turno(id, "op-1")), "CONFLITO");
      await expectGovErr(store.renomearConversaPlayground(a.id, "op-2", id, "x"), "NAO_ENCONTRADO");
      await expectGovErr(store.deleteConversaPlayground(a.id, "op-2", id), "NAO_ENCONTRADO");
    });

    it("lista mais recentes primeiro, renomeia e exclui", async () => {
      const { a } = await orgs();
      const antiga = randomUUID();
      const nova = randomUUID();
      await store.registrarTurnoPlayground(a.id, turno(antiga, "op-1", { texto: "antiga" }));
      await new Promise((r) => setTimeout(r, 5));
      await store.registrarTurnoPlayground(a.id, turno(nova, "op-1", { texto: "nova" }));
      expect((await store.listConversasPlayground(a.id, "op-1")).map((c) => c.titulo)).toEqual(["nova", "antiga"]);
      const renomeada = await store.renomearConversaPlayground(a.id, "op-1", antiga, "  Teste do GMD  ");
      expect(renomeada.titulo).toBe("Teste do GMD");
      await expectGovErr(store.renomearConversaPlayground(a.id, "op-1", antiga, "   "), "ENTRADA_INVALIDA");
      await store.deleteConversaPlayground(a.id, "op-1", nova);
      expect(await store.getConversaPlayground(a.id, "op-1", nova)).toBeNull();
      expect((await store.listConversasPlayground(a.id, "op-1")).map((c) => c.id)).toEqual([antiga]);
    });

    it("exclusão da Organização remove as conversas (cascata)", async () => {
      const { a } = await orgs();
      const id = randomUUID();
      await store.registrarTurnoPlayground(a.id, turno(id, "op-1"));
      await store.deleteOrganizacao(a.id);
      expect(await store.listConversasPlayground(a.id, "op-1")).toEqual([]);
    });

    it("valida entradas", async () => {
      const { a } = await orgs();
      await expectGovErr(store.registrarTurnoPlayground(a.id, turno("nao-uuid", "op-1")), "ENTRADA_INVALIDA");
      await expectGovErr(store.registrarTurnoPlayground(a.id, turno(randomUUID(), "")), "ENTRADA_INVALIDA");
      await expectGovErr(store.registrarTurnoPlayground(a.id, turno(randomUUID(), "op-1", { texto: " " })), "ENTRADA_INVALIDA");
      await expectGovErr(
        store.registrarTurnoPlayground(a.id, turno(randomUUID(), "op-1", { estado: "talvez" as "ok" })),
        "ENTRADA_INVALIDA",
      );
    });
  });
}

describe("tituloAutomaticoConversa", () => {
  it("usa a primeira linha normalizada e trunca em 80 caracteres", () => {
    expect(tituloAutomaticoConversa("  Oi\n  tudo bem? ")).toBe("Oi tudo bem?");
    const longo = tituloAutomaticoConversa("a".repeat(200));
    expect(longo).toHaveLength(80);
    expect(longo.endsWith("…")).toBe(true);
    expect(tituloAutomaticoConversa("   ")).toBe("Conversa sem título");
  });
});

suite("Conversas do Playground — InMemoryGovernanceStore", async () => new InMemoryGovernanceStore({ vaultKey: KEY_HEX }));

const PG_URL = process.env.GOVERNANCE_DB_TEST_URL;
describe.skipIf(!PG_URL)("Conversas do Playground — Postgres real", () => {
  let pool: pg.Pool;
  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: PG_URL });
    const client = await pool.connect();
    try {
      await runMigrations(client);
    } finally {
      client.release();
    }
  });
  afterAll(async () => {
    await pool?.end();
  });
  suite("PostgresGovernanceStore", async () => new PostgresGovernanceStore({ pool, vaultKey: KEY_HEX, cadastroInicial: true }));
});

describe("migration 0006 — verificação estrutural", () => {
  const sql0006 = readFileSync(MIGRATION_0006_URL, "utf8").replace(/--.*$/gm, "");
  it("cria só as tabelas de conversa, com RLS FORCE e sem funções privilegiadas", () => {
    expect([...sql0006.matchAll(/CREATE TABLE public\.([a-z_]+)/g)].map((x) => x[1])).toEqual([
      "playground_conversas",
      "playground_turnos",
    ]);
    expect(sql0006).not.toMatch(/SECURITY DEFINER|CREATE (OR REPLACE )?FUNCTION|BYPASSRLS|USING\s*\(\s*true\s*\)/i);
    expect(sql0006).not.toMatch(/^\s*(BEGIN|COMMIT)\s*;/im);
    expect(sql0006).toMatch(/playground_turnos_conversa_fk[\s\S]*ON DELETE CASCADE/);
  });
});
