/**
 * A Vercel confere as chaves de `functions` antes de instalar e compilar. Se uma delas apontar
 * para arquivo gerado no build, o deploy a partir de um SHA da `main` para em `unused_function`.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { RESERVA_ROTINA_MS } from "@maxima/governance-db";
import { describe, expect, it } from "vitest";
import { ocorrenciasEntre } from "../scheduler/ocorrencias.js";
import { ROTA_TICK } from "../scheduler/tick.js";

const app = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const config = JSON.parse(readFileSync(path.join(app, "vercel.json"), "utf8")) as {
  functions: Record<string, { maxDuration: number }>;
  schedules: Record<string, { schedule: string; timezone: string; path: string; requestMethod: string }>;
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

describe("agendamento das rotinas (ADR-0024)", () => {
  const agendamentos = Object.values(config.schedules);
  const fuso = "America/Sao_Paulo";

  it("chama o tick por GET a cada 15 min, das 7h às 20h45 de São Paulo", () => {
    expect(agendamentos).toEqual([{ schedule: "*/15 7-20 * * *", timezone: fuso, path: ROTA_TICK, requestMethod: "GET" }]);
  });

  it("cabe no plano gratuito: intervalo de 15 min ou mais e menos de 5.000 disparos em 31 dias", () => {
    const inicio = new Date("2026-12-01T03:00:00Z");
    const disparos = ocorrenciasEntre(agendamentos[0]!.schedule, fuso, inicio, new Date(inicio.getTime() + 31 * 86_400_000));
    const menorIntervalo = Math.min(...disparos.slice(1).map((d, i) => d.getTime() - disparos[i]!.getTime()));
    expect(menorIntervalo).toBeGreaterThanOrEqual(15 * 60_000);
    expect(disparos.length).toBe(56 * 31);
    expect(disparos.length).toBeLessThan(5_000);
  });

  it("a reserva da rotina dura mais que a função: enquanto uma roda, outra não assume o lugar", () => {
    expect(RESERVA_ROTINA_MS).toBeGreaterThan(config.functions["api/index.js"]!.maxDuration * 1000);
  });
});
