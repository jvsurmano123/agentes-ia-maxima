import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { vestir } from "../components/escritorio/cena/aparencia";
import { ID_ARQUITETO, ID_AUDITOR, ID_MAX } from "../lib/escritorio/planta";

/** Lê só o índice do arquivo: nomes das peças e os dados da cena. */
function indice(nome: string) {
  const b = gunzipSync(readFileSync(fileURLToPath(new URL(`../../public/escritorio/${nome}.glb.gz`, import.meta.url))));
  const doc = JSON.parse(b.subarray(20, 20 + b.readUInt32LE(12)).toString("utf8"));
  return { pecas: new Set<string>(doc.nodes.map((n: { name: string }) => n.name)), extras: doc.scenes[0].extras };
}

describe("Modelos do escritório", () => {
  it("toda roupa, cabelo e acessório que um agente pode receber existe no arquivo", () => {
    const { pecas, extras } = indice("bonecos");
    const pessoas = [
      { agenteId: ID_MAX, papel: "max" as const },
      { agenteId: ID_AUDITOR, papel: "auditor" as const },
      { agenteId: ID_ARQUITETO, papel: "arquiteto" as const },
      ...Array.from({ length: 600 }, (_, i) => ({
        agenteId: `agente-${i}`,
        papel: i % 6 ? ("especialista" as const) : ("diretor" as const),
      })),
    ];
    const faltando = new Set(pessoas.flatMap((p) => vestir(p).map((v) => v.peca)).filter((p) => !pecas.has(p)));
    expect([...faltando]).toEqual([]);
    expect(extras.ossos.map((o: { nome: string }) => o.nome)).toEqual(
      expect.arrayContaining(["quadril", "cabeca", "maoE", "peD", "olhos", "boca"]),
    );
  });

  it("todo móvel que o cenário usa existe no arquivo", () => {
    const { pecas } = indice("moveis");
    const fonte = readFileSync(fileURLToPath(new URL("../components/escritorio/cena/cenario.ts", import.meta.url)), "utf8");
    const usados = [
      ...fonte.matchAll(/\.(?:por|porMatriz)\(\s*"([a-z_]+)"/g),
      ...fonte.matchAll(/moveis\.get\("([a-z_]+)"\)/g),
    ].map((m) => m[1]!);
    expect(usados.length).toBeGreaterThan(30);
    expect([...new Set(usados)].filter((u) => !pecas.has(u))).toEqual([]);
  });

  it("a aparência de um agente não muda entre uma abertura e outra", () => {
    const quem = { agenteId: "confinamento", papel: "especialista" as const };
    expect(vestir(quem)).toEqual(vestir(quem));
  });
});
