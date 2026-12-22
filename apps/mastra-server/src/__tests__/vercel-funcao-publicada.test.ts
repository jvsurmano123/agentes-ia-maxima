/**
 * O build grava o bundle e `api/index.js` importa esse arquivo: os dois repetem o mesmo caminho. Se
 * divergirem, a Vercel publica com sucesso e a API inteira cai com `ERR_MODULE_NOT_FOUND`.
 * Build e import rodam no Node puro, como na função publicada, e sem nenhuma credencial no ambiente.
 */
import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

const app = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const METODOS = ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"];

function node(...args: string[]) {
  const { PATH } = process.env;
  const { status, stdout, stderr } = spawnSync(process.execPath, args, {
    cwd: app,
    encoding: "utf8",
    env: { PATH, NODE_ENV: "production" },
    timeout: 50_000,
  });
  return { status, stdout, stderr };
}

describe("função publicada na Vercel", () => {
  it("o build gera o bundle que api/index.js importa, com todos os métodos HTTP e o tick fechado", () => {
    // Um bundle antigo esconderia o build que grava em outro lugar.
    rmSync(path.join(app, "dist/vercel-entry.mjs"), { force: true });

    const build = node("scripts/build-vercel.mjs");
    expect(build.status, build.stderr).toBe(0);

    const funcao = pathToFileURL(path.join(app, "api/index.js")).href;
    const script = `const m = await import(${JSON.stringify(funcao)});
      const tipos = Object.fromEntries(${JSON.stringify(METODOS)}.map((k) => [k, typeof m[k]]));
      const tick = () => m.GET(new Request("https://max.test/internal/agendador/tick", { headers: { authorization: "Bearer errado" } }));
      const semSegredo = (await tick()).status;
      process.env.CRON_SECRET = "segredo-so-deste-teste";
      const segredoErrado = (await tick()).status;
      process.stdout.write(JSON.stringify({ ...tipos, fetch: typeof m.default?.fetch, semSegredo, segredoErrado }), () => process.exit(0));`;
    const carga = node("--input-type=module", "--eval", script);
    expect(carga.status, carga.stderr).toBe(0);

    const esperado = Object.fromEntries([...METODOS, "fetch"].map((nome) => [nome, "function"]));
    // Sem banco nem chaves no ambiente: o tick recusa o pedido antes de ler qualquer configuração.
    expect(JSON.parse(carga.stdout)).toEqual({ ...esperado, semSegredo: 503, segredoErrado: 401 });
  }, 120_000);
});
