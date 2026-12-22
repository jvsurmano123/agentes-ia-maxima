/** Contas de horário das rotinas (ADR-0024 §3): janela, faixa do dia, horário liberável e fuso. */
import type { AgendamentoOrgRecord } from "@maxima/governance-db";
import { describe, expect, it } from "vitest";
import { dentroDaFaixaDeEnvio, horarioForaDaFaixaLiberavel, ocorrenciaDoClique, ocorrenciasEntre, planejarRotina } from "../scheduler/ocorrencias.js";

const SP = "America/Sao_Paulo";
const em = (hora: string, dia = 17) => new Date(`2026-12-${dia}T${hora}:00-03:00`);
const rotina = (dados: Partial<AgendamentoOrgRecord> = {}) =>
  ({
    cronExpr: "0 9 * * *",
    timezone: SP,
    ativo: true,
    modoEnvio: "real",
    modoAlteradoEm: em("08:00").toISOString(),
    religadaEm: null,
    ocorrenciasAte: null,
    ...dados,
  }) as AgendamentoOrgRecord;

it("fuso adiantado: só libera horário que algum ciclo do relógio alcança", () => {
  const noronha = "America/Noronha";
  const fora = (cron: string) => horarioForaDaFaixaLiberavel(cron, noronha, noronha, em("12:00"));
  expect(["0 7 * * *", "14 7 * * *", "15 7 * * *", "15 18 * * *"].map(fora)).toEqual([true, true, false, false]);
  expect(horarioForaDaFaixaLiberavel("15 18 * * *", "America/Rio_Branco", "America/Rio_Branco", em("12:00"))).toBe(false);
});

describe("ocorrenciasEntre", () => {
  it("exclui o começo, inclui o fim e respeita dia da semana", () => {
    expect(ocorrenciasEntre("0 9 * * *", SP, em("09:00"), em("09:00", 18))).toEqual([em("09:00", 18)]);
    // 19 e 20/12/2026 são sábado e domingo.
    expect(ocorrenciasEntre("0 9 * * 1-5", SP, em("10:00", 18), em("10:00", 21))).toEqual([em("09:00", 21)]);
  });

  it("fuso com 45 min de diferença não perde ocorrência", () => {
    const dia = ocorrenciasEntre("0 9 * * *", "Asia/Kathmandu", new Date("2026-12-17T00:00:00Z"), new Date("2026-12-18T00:00:00Z"));
    expect(dia).toEqual([new Date("2026-12-17T03:15:00Z")]);
  });
});

describe("planejarRotina", () => {
  it.each([
    ["08:59", null, 0],
    ["09:00", "09:00", 0],
    ["09:45", "09:00", 0],
    ["09:46", null, 1],
  ])("às %s: envia %s, perdidas %i", (hora, enviar, perdidas) => {
    const plano = planejarRotina(rotina(), em(hora), SP);
    expect(plano.enviar).toEqual(enviar ? em(enviar) : null);
    expect(plano.perdidas?.quantidade ?? 0).toBe(perdidas);
  });

  it("depois de uma parada, só a mais recente sai; as outras viram perdidas", () => {
    const plano = planejarRotina(rotina({ cronExpr: "*/15 * * * *" }), em("09:05"), SP);
    expect(plano.enviar).toEqual(em("09:00"));
    expect(plano.perdidas).toMatchObject({ primeira: em("08:15"), ultima: em("08:45"), quantidade: 3 });
  });

  it("fora das 7h às 19h da Organização, espera sem enviar", () => {
    const seis = rotina({ cronExpr: "50 6 * * *", modoAlteradoEm: em("06:00").toISOString() });
    expect(planejarRotina(seis, em("06:55"), SP)).toEqual({ enviar: null, perdidas: null });
    expect(planejarRotina(seis, em("07:05"), SP).enviar).toEqual(em("06:50"));
  });

  it.each([
    ["pausada", { ativo: false }],
    ["bloqueada", { modoEnvio: "bloqueada" as const }],
    ["nunca liberada", { modoAlteradoEm: null }],
    ["já tratada", { ocorrenciasAte: em("09:00").toISOString() }],
    ["religada depois da hora", { religadaEm: em("09:01").toISOString() }],
  ])("%s: nada a fazer", (_nome, dados) => {
    expect(planejarRotina(rotina(dados), em("09:10"), SP)).toEqual({ enviar: null, perdidas: null });
  });
});

describe("clique manual", () => {
  it("atende a pendente na janela ou a próxima do mesmo dia, nunca a de amanhã", () => {
    expect(ocorrenciaDoClique(rotina(), em("08:30"))).toEqual(em("09:00"));
    expect(ocorrenciaDoClique(rotina(), em("09:30"))).toEqual(em("09:00"));
    expect(ocorrenciaDoClique(rotina(), em("10:30"))).toBeNull();
    expect(ocorrenciaDoClique(rotina({ modoEnvio: "bloqueada" }), em("08:30"))).toBeNull();
  });
});

describe("faixas", () => {
  it("envio das 7h00 às 18h59", () => {
    expect(["06:59", "07:00", "18:59", "19:00"].map((h) => dentroDaFaixaDeEnvio(em(h), SP))).toEqual([false, true, true, false]);
  });

  it.each([
    ["0 7 * * *", SP, false],
    ["15 18 * * *", SP, false],
    ["16 18 * * *", SP, true],
    ["0 6 * * *", SP, true],
    ["0 7,20 * * *", SP, true],
    ["* * * * *", SP, true],
    // 6h em Cuiabá = 7h em São Paulo.
    ["0 6 * * *", "America/Cuiaba", false],
    ["0 18 * * *", "America/Cuiaba", true],
    // Nova York tem horário de verão: 17h lá passa das 18h15 daqui em parte do ano.
    ["0 17 * * *", "America/New_York", true],
  ])("%s em %s fora da faixa liberável: %s", (cron, fuso, fora) => {
    expect(horarioForaDaFaixaLiberavel(cron, fuso, SP, em("12:00"))).toBe(fora);
  });
});
