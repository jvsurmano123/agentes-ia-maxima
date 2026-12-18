/**
 * Regenera os docs gerados do catálogo de agentes (`pnpm docs:catalogo`):
 * docs/03-catalogo-agentes-e-pops.md e a seção 5 do docs/01-arquitetura-ecossistema-ia.md.
 * Rode sempre que mudar `src/hierarchy/catalog.ts` ou a pasta `sops/`.
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AGENT_CATALOG } from "../src/hierarchy/catalog.js";
import { atualizarSecaoCatalogoDoc01, mapearPastasDosPops, renderCatalogoAgentes } from "../src/hierarchy/docs-catalogo.js";

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const doc03 = path.join(raiz, "docs/03-catalogo-agentes-e-pops.md");
const doc01 = path.join(raiz, "docs/01-arquitetura-ecossistema-ia.md");

writeFileSync(doc03, renderCatalogoAgentes(AGENT_CATALOG, mapearPastasDosPops(path.join(raiz, "sops"))));
writeFileSync(doc01, atualizarSecaoCatalogoDoc01(readFileSync(doc01, "utf8"), AGENT_CATALOG));
console.log(`[docs:catalogo] ${AGENT_CATALOG.length} agentes: docs/03 e a seção 5 do docs/01 atualizados.`);
