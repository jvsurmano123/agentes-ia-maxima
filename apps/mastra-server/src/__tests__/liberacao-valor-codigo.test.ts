import { describe, expect, it } from "vitest";
import { ALFABETO_DO_CODIGO, ehCodigo, gerarCodigo } from "../liberacao/codigo.js";
import { lerComandoDeLiberacao } from "../liberacao/gramatica.js";
import { formatarReais, lerValorCentavos, liberacoesExigidas, SEM_VALOR, VALOR_ILEGIVEL, valorDaAcao } from "../liberacao/valor.js";

const ler = (valor: unknown) => lerValorCentavos({ valor }, "valor");
const pessoas = (valor: unknown) => liberacoesExigidas(ler(valor), false);

describe("valor", () => {
  it("caso:F03 R$ 50.000,00 pede 1", () => expect(pessoas(50000)).toBe(1));
  it("caso:F04 R$ 50.000,01 pede 2", () => expect(pessoas(50000.01)).toBe(2));
  it("caso:F05 centavos inteiros, sem arredondar", () => {
    expect(ler(49999.995)).toEqual(VALOR_ILEGIVEL);
    expect(ler(0.1 + 0.2)).toEqual(VALOR_ILEGIVEL);
    for (const [reais, centavos] of [[0.29, 29n], [1.1, 110n], [4.35, 435n], [12400, 1240000n], [8191.99, 819199n]] as const) {
      expect(ler(reais)).toEqual({ situacao: "legivel", centavos });
    }
  });
  it.each([undefined, null, "", "R$ 50 mil", "100", Number.NaN, Number.POSITIVE_INFINITY, -1, 0, 1e21, 2 ** 53, 1e-7, true, [10], { reais: 10 }])(
    "caso:F13 valor ilegível (%s) pede 2", (v) => {
      expect(ler(v)).toEqual(VALOR_ILEGIVEL);
      expect(pessoas(v)).toBe(2);
    });
  it("caso:F13 sem campo configurado, ou com campo herdado, é ilegível", () => {
    expect(lerValorCentavos({ valor: 10 }, null)).toEqual(VALOR_ILEGIVEL);
    expect(lerValorCentavos(null, "valor")).toEqual(VALOR_ILEGIVEL);
    expect(lerValorCentavos(Object.create({ valor: 10 }), "valor")).toEqual(VALOR_ILEGIVEL);
    expect(lerValorCentavos({ pagamento: { valor: 10 } }, "pagamento.valor")).toEqual({ situacao: "legivel", centavos: 1000n });
  });
  it("caso:F11 B2B pede 2 em qualquer valor", () => {
    for (const v of [1, 50000, 90000]) expect(liberacoesExigidas(ler(v), true)).toBe(2);
    expect(liberacoesExigidas(SEM_VALOR, true)).toBe(2);
  });
  it("só a lista fixa de ações dispensa valor", () => {
    expect(valorDaAcao("publicacao_marketing", {}, null)).toEqual(SEM_VALOR);
    expect(liberacoesExigidas(SEM_VALOR, false)).toBe(1);
    expect(valorDaAcao("pagamento_bancario", {}, null)).toEqual(VALOR_ILEGIVEL);
    expect(valorDaAcao("envio_proposta_abaixo_margem", {}, null)).toEqual(VALOR_ILEGIVEL);
  });
  it("limite da Organização substitui o padrão", () => expect(liberacoesExigidas(ler(10000.01), false, 1_000_000n)).toBe(2));
  it.each([[5n, "R$ 0,05"], [1240000n, "R$ 12.400,00"], [100000000n, "R$ 1.000.000,00"], [99999n, "R$ 999,99"]] as const)(
    "%s centavos = %s", (c, t) => expect(formatarReais(c)).toBe(t));
});

describe("código", () => {
  const sorteados = Array.from({ length: 10_000 }, () => gerarCodigo());

  it("caso:B09 o gerador nunca usa 0 O 1 I L e o leitor recusa", () => {
    expect(sorteados.join("")).not.toMatch(/[^2-9A-HJKMNP-Z]/);
    expect(ALFABETO_DO_CODIGO).toHaveLength(31);
    for (const letra of "0O1IL") expect(ehCodigo(`K7Q${letra}`)).toBe(false);
  });
  it("caso:B10 dez mil sorteios quase não repetem e usam o alfabeto todo", () => {
    // Esperado: cerca de 80 repetições. A unicidade entre os abertos é garantida pelo banco.
    expect(new Set(sorteados).size).toBeGreaterThan(9_800);
    expect(new Set(sorteados.join("")).size).toBe(31);
  });
  it("todo código sorteado é lido de volta, também em minúscula", () => {
    for (const codigo of sorteados.slice(0, 500)) {
      expect(lerComandoDeLiberacao(`libera ${codigo.toLowerCase()}`)).toEqual({ tipo: "libera", codigo });
      expect(lerComandoDeLiberacao(`SIM ${codigo}`)).toEqual({ tipo: "sim", codigo });
    }
  });
  it("não sorteia palavra, número, código de ação (A234) nem de pedido (P234)", () => {
    for (const codigo of sorteados) expect(codigo).not.toMatch(/^(\D+|\d+|[AP]\d+)$/);
  });
  it("descarta o byte que daria vantagem a um símbolo", () => {
    const bytes = [[255, 248, 250, 249], [0, 8, 1, 9]].map((b) => Uint8Array.from(b));
    expect(gerarCodigo(() => bytes.shift() ?? new Uint8Array(4))).toBe("2A3B");
  });
});
