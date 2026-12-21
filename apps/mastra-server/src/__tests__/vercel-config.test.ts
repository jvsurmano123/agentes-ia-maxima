/**
 * A Vercel confere as chaves de `functions` antes de instalar e compilar. Se uma delas apontar
 * para arquivo gerado no build, o deploy a partir de um SHA da `main` para em `unused_function`.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const app = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const config = JSON.parse(readFileSync(path.join(app, "vercel.json"), "utf8")) as {
  functions: Record<string, unknown>;
};
const versionados = (caminho: string) =>
  execFileSync("git", ["ls-files", "--", caminho], { cwd: app, encoding: "utf8" }).split("\n").filter(Boolean);

describe("vercel.json publica direto de um SHA do Git", () => {
  const funcoes = Object.keys(config.functions);

  it("declara ao menos uma função", () => {
    expect(funcoes).not.toEqual([]);
  });

  it.each(funcoes)("a função %s é um arquivo versionado", (funcao) => {
    expect(versionados(funcao)).toEqual([funcao]);
  });
});
