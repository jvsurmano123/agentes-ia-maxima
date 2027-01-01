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
    // Agrupamentos fora do comum, com e sem DDD, e vizinhos sem o `+`
    ["retorno de 66 9876 54321 falhou", "retorno de ***4321 falhou"],
    ["66 987 65 4321", "***4321"],
    ["66 98 765 43 21", "***4321"],
    ["recado 9876-5432 na fila", "recado ***5432 na fila"],
    ["Paraguai 595 971 654321", "Paraguai ***4321"],
    ["591 71 234 567 sem resposta", "***4567 sem resposta"],
    ["safra 2026-2027, faixa 8500-9000, lote 9876-5432 e 66 987 cabeças", "safra 2026-2027, faixa 8500-9000, lote 9876-5432 e 66 987 cabeças"],
    ["591 cabeças, 598 120 kg e 66 9876 kg", "591 cabeças, 598 120 kg e 66 9876 kg"],
    // Sem DDD
    ["ligar 99999-0000 hoje", "ligar ***0000 hoje"],
    ["o 99999-0000 e o 98888.1111 caíram", "o ***0000 e o ***1111 caíram"],
    ["99999 0000", "***0000"],
    ["99999-0000,98888-1111 e 65/99999-0000,65/98888-1111", "***0000,***1111 e ***0000,***1111"],
    ["9 9999-0000", "***0000"],
    ["99999-0000/98888-1111", "***0000/***1111"],
    ['{"numero":"99999-0000"}', '{"numero":"***0000"}'],
    ["tel. 3333-4444", "tel. ***4444"],
    ["Telefone: 3333 4444, 10/12/2026", "Telefone: ***4444, 10/12/2026"],
    ['{"phone":"99990000"}', '{"phone":"***0000"}'],
    ["celular 999990000", "celular ***0000"],
    // Barra, zero na frente, parênteses
    ["65/99999-0000", "***0000"],
    ["99999-0000,65 98888-1111", "***0000,***1111"],
    ["65/3333-4444 ou 65/999990000", "***4444 ou ***0000"],
    ["065 99999-0000", "***0000"],
    ["065 3333-4444, 065-999990000", "***4444, ***0000"],
    ["(065) 99999-0000 e (065)3333-4444", "***0000 e ***4444"],
    ["( 65 ) 99999-0000", "***0000"],
    ["(65) 99990000", "***0000"],
    ["(65) 3333 - 4444", "***4444"],
    ["(+55) (65) 99999-0000", "(+55) ***0000"],
    ["65 - 99999 - 0000", "***0000"],
    // 55 colado, sem o nono dígito
    ["5565 99990000", "***0000"],
    ["5565 9999-0000 e 5565-99990000", "***0000 e ***0000"],
    ["55 65 99990000", "***0000"],
    ["55 (65) 33334444", "***4444"],
    ["+5565 99990000", "***0000"],
    ["65 99990000", "***0000"],
    // Internacional
    ["+595 981 123456", "***3456"],
    ["fone +595 (981) 123-456.", "fone ***3456."],
    ["+595-981-123-456", "***3456"],
    ["+1 (415) 555-0100", "***0100"],
    ["+34 612 345 678", "***5678"],
    ["+44 20 7946 0958", "+44 ***0958"],
    ["+595.981123456", "***3456"],
    ["00 595 981 123456", "***3456"],
    ["+591 71234567", "***4567"],
    // Separadores Unicode e caracteres invisíveis
    ["65 99999\u20130000", "***0000"],
    ["65\u00a099999\u20110000", "***0000"],
    ["(65)\u200999999\u20140000", "***0000"],
    ["65\u202f3333\u22124444", "***4444"],
    ["65\u00b799999\u00b70000", "***0000"],
    ["99999\u20130000", "***0000"],
    ["\u202a+55 65 99999\u20600000\u202c", "***0000"],
    ["556599\u200b9990000", "***0000"],
    // Junto, com separador raro ou outro dígito
    ["999990000", "***0000"],
    ["fone999990000 e joao999990000", "fone***0000 e joao***0000"],
    ['{"numero":"999990000"}', '{"numero":"***0000"}'],
    ["65_99999_0000", "***0000"],
    ["65+99999+0000", "***0000"],
    ["65%2099999%200000", "***0000"],
    ["(65)99999_0000 e 65|99999|0000", "***0000 e ***0000"],
    ["65 999 990 000", "***0000"],
    ["3333-4444", "***4444"],
    ["avisar 3333-4444 ou 2101\u20131234.", "avisar ***4444 ou ***1234."],
    ["\uff16\uff15\uff19\uff19\uff19\uff19\uff19\uff10\uff10\uff10\uff10", "***0000"],
    ["\uff16\uff15 \uff19\uff19\uff19\uff19\uff19-\uff10\uff10\uff10\uff10", "***0000"],
    ["\u0666\u0665\u0669\u0669\u0669\u0669\u0669\u0660\u0660\u0660\u0660", "***0000"],
    // Id de mensagem e JID
    ["a mensagem 3eb0c767d097b7c7c5a1 falhou", "a mensagem ***c5a1 falhou"],
    ["id=3eb0c767d097b7c7c5a1&x=1", "id=***c5a1&x=1"],
    ["bae5c767d097b7c7 e 3a5bc767d097b7c7c5a1", "***b7c7 e ***c5a1"],
    ['{"messageId":"ac0123456789abcdefac0123456789ab"}', '{"messageId":"***89ab"}'],
    ["12345678:12@lid e 5565999990000:3@s.whatsapp.net", "***7812 e ***0003"],
    ["5565999990000%2540c.us", "***0000"],
    ["123456@hosted.lid", "***3456"],
  ])("outra escrita %j vira %j", (entrada, saida) => {
    expect(mascararTexto(entrada)).toBe(saida);
    expect(mascararTexto(saida)).toBe(saida);
  });

  it.each([
    "safra 2024-2025, 2024/2025, 2024\u20132025 e 12/2026 0800",
    "10/12/2026, 10-12-2026, 10.12.2026 e 2026/12/10 08:30:15",
    "2026-12-21T10:30:00-04:00 e 2026-12-21T10:30:00+0300",
    "prazo +3 2026-12-21",
    "faixa 1000-2000, 1000\u20132000, 2500 - 3000 e 90000-95000",
    "10 2500\u20133000 kg e 12/2500-3000",
    "R$ 95.000,00, R$ 95000.0000, R$ 1.234.567,89 e R$ 0,99",
    "peso 512,5 kg, 95000 1500 kg, 98765.4321 kg e 30 @",
    "preço 9 1500 2000 e 65 90000000 ms",
    "GMD +1.250 kg, +12.250.000 e variação +2,5%",
    "NCM 0102.29.90, NCM 90189099 e 01022990",
    "lote 99999-0000, lote nº 12 98765432 e LOTE-99999-0000",
    "NF 99999-0000, nota fiscal 123456789, NF-e 12/987654321 e série 1",
    "brinco 99999-0000, brinco 076000123 e brinco 4521",
    "NF 987654321, pedido 999990000, R$ 999990000 e 999990000 kg",
    "faixa 2510-2630, 4500-5000 e 3120-3350",
    "pesagem 3333-4444 kg e lote 3333-4444",
    "Total 12 3400-3900 cabeças",
    "abc3333-4444, 2026-1234 e 4444-5555-6666",
    "SISBOV 105560000000001 e brinco: 982000411111111",
    "chave 51261212345678000190550010000012341000012345",
    "commit a999990000bcdef e v1_2_3",
    "CEP 99999-000, 78000-000 e CEP: 78.000-000",
    "às 08:30, 14h30 e das 07:00-19:00",
    "-15.601410, -56.097891 e +15.601410 -56.097891",
    "lat -12.98765432 lng -56.09789112",
    "CNPJ 12.345.678/0001-90, CPF 123.456.789-00",
    "0800 123 4567",
    "commit 2bf618bdeadbeef00112233aabbccddeeff00112 e trace 4bf92f3577b34da6a3ce929d0e0e4736",
    "[correlationId=9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d] status 500 em 1200 ms",
    "id 99999999-9999-4999-8999-999999999999",
    "WhatsApp fora do ar em 2026-12-21, whatsapp 21/12/2026",
    "família \u{1F468}\u200d\u{1F469}\u200d\u{1F467} e 3 bezerros",
  ])("não é contato e fica igual: %j", (texto) => {
    expect(mascararTexto(texto)).toBe(texto);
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

  it.each(["65 3400-3900", "(65) 3400-3900 cabeças", "+55 65 3400-3900 kg", "65 3333-4444 kg", "65 99999-0000 kg"])("com unidade ou faixa, telefone completo ainda é mascarado: %j", (texto) => {
    expect(mascararTexto(texto)).toMatch(/^\*\*\*\d{4}( kg| cabeças)?$/);
  });

  it("texto longo não trava", () => {
    const inicio = Date.now();
    mascararTexto("a1_".repeat(200_000));
    mascararTexto("55 ".repeat(100_000));
    mascararTexto("55".concat(" ".repeat(20_000)).repeat(3));
    expect(Date.now() - inicio).toBeLessThan(5_000);
  });

  it.each(["9", "99999-", "65 ", "+5 ", "+595 981 ", "(65) ", "\u200b", "0\u200b", "tel ", "tel: 3333-", "65_99999_", "%20", "65 999 ", "3333-", "brinco ", "abcdefghij", "\uff19", "%40", "3eb0", "true_a_", "a@", "lote 9", "00 ", "-", "\\/"])(
    "repetição longa de %j tem custo proporcional ao texto",
    (pedaco) => {
      const inicio = Date.now();
      mascararTexto(pedaco.repeat(Math.ceil(300_000 / pedaco.length)));
      expect(Date.now() - inicio).toBeLessThan(3_000);
    },
  );

  it("reconhece grupo pelo id do chat", () => {
    expect(ehChatDeGrupo(" 120363025000111222@g.us ")).toBe(true);
    expect(ehChatDeGrupo("5565999990000@c.us")).toBe(false);
    expect(ehChatDeGrupo("195018090410092@lid")).toBe(false);
  });
});
