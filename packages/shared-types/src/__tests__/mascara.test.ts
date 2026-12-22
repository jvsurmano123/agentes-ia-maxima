import { describe, expect, it } from "vitest";
import { ehChatDeGrupo, mascararContato, mascararIdDeMensagem, mascararTexto } from "../index.js";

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
    ["ligar (65) 9 9999-0000 hoje", "ligar ***0000 hoje"],
    ["65 99999.0000", "***0000"],
    ["+55 (65) 9 9999 0000", "***0000"],
    ["55 65 9 9999 0000, 65 999990000 e (65)3333.4444", "***0000, ***0000 e ***4444"],
    ["tel,65 99999-0000/66 98888-1111", "tel,***0000/***1111"],
    ["a mensagem 3EB0C767D097B7C7C5A1 falhou", "a mensagem ***C5A1 falhou"],
    // Continua legível
    ["21/12/2026 14:30, 2026-12-21 08:15 e 21.12.2026", "21/12/2026 14:30, 2026-12-21 08:15 e 21.12.2026"],
    ["safra 25 2026-2027 e 12/2026 2027", "safra 25 2026-2027 e 12/2026 2027"],
    ["R$ 1.234.567,89, R$ 12.345.678,90, 10 1500,00 e R$ 99.999,0000", "R$ 1.234.567,89, R$ 12.345.678,90, 10 1500,00 e R$ 99.999,0000"],
    ["CEP 78000-000 e 78.000-000", "CEP 78000-000 e 78.000-000"],
    ["CNPJ 12.345.678/0001-90 e CPF 123.456.789-00", "CNPJ 12.345.678/0001-90 e CPF 123.456.789-00"],
    ["id 55123456-1234-4123-8123-123456789012", "id 55123456-1234-4123-8123-123456789012"],
    ["lote 12 20261221, peso 1234.5678 1234", "lote 12 20261221, peso 1234.5678 1234"],
    ["commit 2bf618bdeadbeef00112233 no ar", "commit 2bf618bdeadbeef00112233 no ar"],
    ["HTTP 404 em 2026-12-21T10:30:00.000Z, lote 123456789", "HTTP 404 em 2026-12-21T10:30:00.000Z, lote 123456789"],
    [`atendimento ${CORRELACAO}`, `atendimento ${CORRELACAO}`],
  ])("texto %j vira %j", (entrada, saida) => {
    expect(mascararTexto(entrada)).toBe(saida);
    expect(mascararTexto(saida)).toBe(saida);
  });

  it.each([
    ["3EB0C767D097B7C7C5A1", "***C5A1"],
    ["false_5565999990000@c.us_3EB0C0FFEE", "***FFEE"],
    ["true_120363025000111222@g.us_3EB0C0FFEE_5565999990000@c.us", "***0000"],
    ["OUT", "***"],
    [null, "***"],
  ])("id de mensagem %j vira %j", (entrada, saida) => {
    expect(mascararIdDeMensagem(entrada)).toBe(saida);
  });

  it("texto longo não trava", () => {
    const inicio = Date.now();
    mascararTexto("a1_".repeat(200_000));
    mascararTexto("55 ".repeat(100_000));
    mascararTexto("55".concat(" ".repeat(20_000)).repeat(3));
    expect(Date.now() - inicio).toBeLessThan(5_000);
  });

  it("reconhece grupo pelo id do chat", () => {
    expect(ehChatDeGrupo(" 120363025000111222@g.us ")).toBe(true);
    expect(ehChatDeGrupo("5565999990000@c.us")).toBe(false);
    expect(ehChatDeGrupo("195018090410092@lid")).toBe(false);
  });
});
