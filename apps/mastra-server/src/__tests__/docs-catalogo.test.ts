/**
 * Os docs gerados do catálogo acompanham o código. Se este teste falhar depois de mudar o
 * catálogo ou a pasta `sops/`, rode `pnpm docs:catalogo` e commite os docs.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { AGENT_CATALOG } from "../hierarchy/catalog.js";
import { atualizarSecaoCatalogoDoc01, mapearPastasDosPops, renderCatalogoAgentes } from "../hierarchy/docs-catalogo.js";

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const ler = (relativo: string) => readFileSync(path.join(raiz, relativo), "utf8");

describe("docs gerados do catálogo (regenere com `pnpm docs:catalogo`)", () => {
  it("todo especialista tem o POP numa pasta sops/<frente>/<área>/", () => {
    const pastas = mapearPastasDosPops(path.join(raiz, "sops"));
    const semPasta = AGENT_CATALOG.filter((a) => a.tier === 2 && !pastas.has(a.skillIds[0] ?? "")).map((a) => a.id);
    expect(semPasta).toEqual([]);
  });

  it("docs/03 está em dia com o catálogo", () => {
    const gerado = renderCatalogoAgentes(AGENT_CATALOG, mapearPastasDosPops(path.join(raiz, "sops")));
    expect(ler("docs/03-catalogo-agentes-e-pops.md")).toBe(gerado);
  });

  it("a seção 5 do docs/01 está em dia com o catálogo", () => {
    const atual = ler("docs/01-arquitetura-ecossistema-ia.md");
    expect(atual).toBe(atualizarSecaoCatalogoDoc01(atual, AGENT_CATALOG));
  });
});
