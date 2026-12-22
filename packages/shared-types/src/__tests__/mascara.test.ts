import { describe, expect, it } from "vitest";
import { ehChatDeGrupo, mascararContato, mascararTexto } from "../index.js";

const CORRELACAO = "00000000-0000-4000-8000-123456789012";

describe("máscara de contato", () => {
  it.each([
    ["5565999990000", "***0000"],
    ["+55 (65) 99999-0000", "***0000"],
    ["5565999990000@c.us", "***0000"],
    ["5565999990000@s.whatsapp.net", "***0000"],
    ["195018090410092@lid", "***0092"],
    ["120363025000111222@g.us", "grupo:***1222"],
    ["5565999990000-1500001234@g.us", "grupo:***1234"],
    ["120363025000111222@G.US", "grupo:***1222"],
    ["1234", "***"],
    ["12345", "***2345"],
    ["123@g.us", "grupo:***"],
    ["", "***"],
    [null, "***"],
    [undefined, "***"],
  ])("contato %j vira %j", (entrada, saida) => {
    expect(mascararContato(entrada)).toBe(saida);
  });

  it.each([
    ["falha em 5565999990000@s.whatsapp.net: 404", "falha em ***0000: 404"],
    ["grupo 120363025000111222@g.us sumiu", "grupo grupo:***1222 sumiu"],
    ["false_5565999990000@c.us_3EB0ABC", "***0000_3EB0ABC"],
    ["true_120363025000111222@g.us_3EB0_5565999990000@c.us", "grupo:***1222***0000"],
    ["?groupJid=120363025000111222%40g.us&number=5565999990000", "?groupJid=grupo:***1222&number=***0000"],
    ["curto 12345@lid", "curto ***2345"],
    ["número 5565999990000 sem WhatsApp", "número ***0000 sem WhatsApp"],
    ["ligar para +55 (65) 99999-0000 ou 65 3333-4444", "ligar para ***0000 ou ***4444"],
    ['{"jid":"5565999990000@s.whatsapp.net","exists":false}', '{"jid":"***0000","exists":false}'],
    // Continua legível
    ["HTTP 404 em 2026-12-21T10:30:00.000Z, lote 123456789", "HTTP 404 em 2026-12-21T10:30:00.000Z, lote 123456789"],
    [`atendimento ${CORRELACAO}`, `atendimento ${CORRELACAO}`],
  ])("texto %j vira %j", (entrada, saida) => {
    expect(mascararTexto(entrada)).toBe(saida);
    expect(mascararTexto(saida)).toBe(saida);
  });

  it("texto longo não trava", () => {
    const inicio = Date.now();
    mascararTexto("a1_".repeat(200_000));
    expect(Date.now() - inicio).toBeLessThan(5_000);
  });

  it("reconhece grupo pelo id do chat", () => {
    expect(ehChatDeGrupo(" 120363025000111222@g.us ")).toBe(true);
    expect(ehChatDeGrupo("5565999990000@c.us")).toBe(false);
    expect(ehChatDeGrupo("195018090410092@lid")).toBe(false);
  });
});
