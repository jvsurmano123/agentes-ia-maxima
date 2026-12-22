/** Os 132 casos obrigatórios da liberação (SAA-120 e SAA-121 §8): nenhum pode ficar sem teste com o código no nome. */
import { globSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const RAIZ = fileURLToPath(new URL("../../../../", import.meta.url));
const POR_GRUPO = { A: 16, B: 19, C: 13, D: 9, E: 14, F: 13, G: 14, H: 7, I: 5, J: 5, K: 8, L: 5, M: 4 };
const CASOS = Object.entries(POR_GRUPO).flatMap(([grupo, total]) => Array.from({ length: total }, (_, i) => `${grupo}${String(i + 1).padStart(2, "0")}`));
const ONDE = [
  "apps/mastra-server/src/__tests__/{liberacao*,conversa-runtime}.test.ts",
  "apps/admin-web/src/__tests__/{liberacao*,design-aa}.test.ts*",
  "packages/governance-db/src/__tests__/{liberacao*,cadastro-protegido}.test.ts",
  "packages/channel-whatsapp/src/__tests__/*.test.ts",
  "packages/evals/src/*.test.ts",
];
const TITULO = /\b(?:it|test|describe)(?:\.\w+(?:\([^)]*\))?)*\(\s*(["'`])(.*?)\1/g;

/** `caso:C10`, `K01 e K02` ou `B14 a B16` no nome do teste. Texto da mensagem (`texto:M01`) não conta. */
function casosDoTitulo(titulo: string): string[] {
  return [...titulo.replace(/texto:M\d\d/g, "").matchAll(/\b([A-M])(\d\d)(?: a (?:\1)?(\d\d))?(?!\d)/g)].flatMap(([, grupo, de, ate]) =>
    Array.from({ length: Number(ate ?? de) - Number(de) + 1 }, (_, i) => `${grupo}${String(Number(de) + i).padStart(2, "0")}`),
  );
}

describe("casos obrigatórios da liberação", () => {
  const provas = new Map<string, Set<string>>(CASOS.map((c) => [c, new Set()]));
  for (const arquivo of ONDE.flatMap((padrao) => globSync(padrao, { cwd: RAIZ }))) {
    for (const [, , titulo] of readFileSync(`${RAIZ}${arquivo}`, "utf8").matchAll(TITULO)) {
      for (const caso of casosDoTitulo(titulo!)) provas.get(caso)?.add(arquivo.split("/").at(-1)!);
    }
  }

  it("são 132, e cada um tem ao menos um teste", () => {
    expect(CASOS).toHaveLength(132);
    expect(CASOS.filter((c) => provas.get(c)!.size === 0)).toEqual([]);
  });

  it("no CI, a parte do Postgres roda de verdade", () => {
    if (process.env.CI) expect(process.env.GOVERNANCE_DB_TEST_URL, "sem banco, os testes do Postgres seriam pulados").toBeTruthy();
  });
});
