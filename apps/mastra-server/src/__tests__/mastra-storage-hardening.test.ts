import { describe, expect, it } from "vitest";
import { hardenMastraStorageFunctions } from "../memory/memory.js";

function fakePool(existentes: string[]) {
  const sqls: string[] = [];
  return {
    sqls,
    pool: {
      async query(sql: string, params?: unknown[]) {
        sqls.push(sql);
        if (sql.startsWith("SELECT to_regprocedure")) return { rows: [{ existe: existentes.includes(String(params?.[0])) }] };
        return { rows: [] };
      },
    },
  };
}

describe("hardenMastraStorageFunctions (Supabase Security Advisor)", () => {
  it("fixa search_path vazio na função de timestamps do schema do Mastra", async () => {
    const { pool, sqls } = fakePool(["mastra.trigger_set_timestamps()"]);
    const out = await hardenMastraStorageFunctions({ pool }, "mastra");
    expect(out).toEqual(["mastra.trigger_set_timestamps()"]);
    expect(sqls).toContain(`ALTER FUNCTION "mastra".trigger_set_timestamps() SET search_path = ''`);
  });

  it("é no-op quando a função não existe, sem pool (in-memory) ou com schema inválido", async () => {
    const { pool, sqls } = fakePool([]);
    expect(await hardenMastraStorageFunctions({ pool }, "mastra")).toEqual([]);
    expect(sqls.some((s) => s.startsWith("ALTER"))).toBe(false);
    expect(await hardenMastraStorageFunctions({}, "mastra")).toEqual([]);
    expect(await hardenMastraStorageFunctions(undefined, "mastra")).toEqual([]);
    expect(await hardenMastraStorageFunctions({ pool }, 'x"; DROP TABLE y; --')).toEqual([]);
  });
});
