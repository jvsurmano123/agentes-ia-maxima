import { describe, expect, it } from "vitest";
import { HORARIO_PADRAO } from "../porteiro/contrato.js";
import { lerPreferencia, TEXTOS_DE_PREFERENCIA as T } from "../porteiro/preferencias.js";

describe("preferência de envio", () => {
  it.each([
    ["parar", "parar"], ["PARAR.", "parar"], [" Parar! ", "parar"], ["pausar", "pausar"], ["só à tarde", "so_tarde"],
    ["so a tarde", "so_tarde"], ["Só  de tarde", "so_tarde"], ["voltar", "voltar"],
  ])("%j = %s", (t, comando) => expect(lerPreferencia(t)).toBe(comando));

  it.each([
    "parar o lote 3", "pode parar", "vou pausar o trato", "parar?", "voltar o gado pro pasto 2", "só à tarde chove", "não parar",
    "p\u0430rar", "par\u200bar", "",
  ])("segue para o agente: %j", (t) => expect(lerPreferencia(t)).toBeNull());

  it("confirma o que mudou, como desfazer e o que continua chegando", () => {
    const pausar = T.pausar({ pausadoAte: new Date("2026-12-30T01:00:00Z"), fuso: "America/Sao_Paulo" });
    expect(pausar).toContain("por 7 dias, até 29/12");
    const tarde = T.so_tarde({ horario: { ...HORARIO_PADRAO, fecha: 18 * 60 + 30 } });
    expect(tarde).toContain("das 12h às 18h30");
    const cedo = T.so_tarde({ horario: { ...HORARIO_PADRAO, fecha: 11 * 60 } });
    expect(cedo).toContain("fecha às 11h, então só te mando das 10h às 11h");
    for (const t of [T.parar(), pausar, tarde]) {
      expect(t).toContain("*voltar*");
      expect(t).toContain("Pedido de liberação");
    }
    for (const t of [T.parar(), pausar, tarde, T.voltar()]) expect(t).not.toMatch(/\b(tela|link|painel|admin)\b/i);
  });
});
