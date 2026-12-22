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
/** `skipIf` e `runIf` contam: são a parte do Postgres, que roda no CI. */
const DESLIGADO = /^(\s*)(?:it|test|describe)(?:\.\w+(?:\([^)]*\))?)*(?:\.(?:skip|todo)\b|\(.*\{[^{}]*\b(?:skip|todo):\s*true)/;

/** Sem os testes desligados e sem o que há dentro deles, que vai até a linha que fecha no mesmo recuo. */
function semDesligados(fonte: string): string {
  const linhas = fonte.split("\n");
  const valem: string[] = [];
  for (let i = 0; i < linhas.length; i++) {
    const recuo = DESLIGADO.exec(linhas[i]!)?.[1];
    if (recuo === undefined) valem.push(linhas[i]!);
    else if (!/\);?\s*$/.test(linhas[i]!)) while (++i < linhas.length && !(linhas[i]!.startsWith(recuo) && /^[)}\]]/.test(linhas[i]!.slice(recuo.length))));
  }
  return valem.join("\n");
}
const casosDaFonte = (fonte: string): string[] => [...semDesligados(fonte).matchAll(TITULO)].flatMap(([, , titulo]) => casosDoTitulo(titulo!));

/** `caso:C10`, `K01 e K02` ou `B14 a B16` no nome do teste. Texto da mensagem (`texto:M01`) não conta. */
function casosDoTitulo(titulo: string): string[] {
  return [...titulo.replace(/texto:M\d\d/g, "").matchAll(/\b([A-M])(\d\d)(?: a (?:\1)?(\d\d))?(?!\d)/g)].flatMap(([, grupo, de, ate]) =>
    Array.from({ length: Number(ate ?? de) - Number(de) + 1 }, (_, i) => `${grupo}${String(Number(de) + i).padStart(2, "0")}`),
  );
}

describe("casos obrigatórios da liberação", () => {
  const provas = new Map<string, Set<string>>(CASOS.map((c) => [c, new Set()]));
  for (const arquivo of ONDE.flatMap((padrao) => globSync(padrao, { cwd: RAIZ }))) {
    for (const caso of casosDaFonte(readFileSync(`${RAIZ}${arquivo}`, "utf8"))) provas.get(caso)?.add(arquivo.split("/").at(-1)!);
  }

  it("são 132, e cada um tem ao menos um teste", () => {
    expect(CASOS).toHaveLength(132);
    expect(CASOS.filter((c) => provas.get(c)!.size === 0)).toEqual([]);
  });

  it("teste desligado não conta, nem o que está dentro dele; condicional conta", () => {
    const fonte = [
      'it("A01 vale", () => {});',
      'it.skip("A02", () => {});',
      'it.todo("A03");',
      'describe.skip("A04", () => {',
      '  it("A05", () => {',
      "  });",
      '  it.each([1])("A06", () => {});',
      "});",
      'it.each([1, 2]).skip("A07", () => {});',
      'it("A08", { skip: true }, () => {',
      "});",
      'describe.skipIf(!PG)("A09", () => {',
      '  it.runIf(PG)("A10", () => {});',
      "});",
    ].join("\n");
    expect(casosDaFonte(fonte)).toEqual(["A01", "A09", "A10"]);
  });

  it("no CI, a parte do Postgres roda de verdade", () => {
    if (process.env.CI) expect(process.env.GOVERNANCE_DB_TEST_URL, "sem banco, os testes do Postgres seriam pulados").toBeTruthy();
  });
});
