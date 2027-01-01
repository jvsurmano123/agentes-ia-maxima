/** Regras puras do Pedido de Liberação (SAA-257). */
import { describe, expect, it } from "vitest";
import { type ConfigLiberacao, CONFIG_PADRAO, gerarCodigo, hashDoConteudo, lerValorCentavos, liberacoesExigidas, telefoneCanonico } from "../index.js";
import {
  ehOperadorPleno,
  gerarCodigoDePosse,
  impedimentos,
  lerConfig,
  liberacaoCompleta,
  limparMotivo,
  podeDecidirPeloAdmin,
  recusaDoCadastro,
  valorDoPedido,
} from "../liberacao/regras.js";
import type { Pedido, PessoaRelida } from "../liberacao/tipos.js";

const LIMITE = CONFIG_PADRAO.limiteCentavos;
const pessoasPara = (valor: unknown) => liberacoesExigidas(lerValorCentavos({ valor }, "valor"), false, LIMITE);

describe("valor e quantas pessoas", () => {
  it("F03: R$ 50.000,00 pede 1 pessoa", () => expect(pessoasPara(50_000)).toBe(1));
  it("F04: R$ 50.000,01 pede 2 pessoas", () => expect(pessoasPara(50_000.01)).toBe(2));

  it("F05: centavos inteiros, sem erro de ponto flutuante nem arredondamento", () => {
    expect(lerValorCentavos({ valor: 1.15 }, "valor")).toEqual({ situacao: "legivel", centavos: 115 });
    expect(lerValorCentavos({ valor: 8.2 }, "valor").centavos).toBe(820);
    expect(lerValorCentavos({ valor: 1234567.89 }, "valor").centavos).toBe(123456789);
    expect(pessoasPara(49_999.995)).toBe(2);
  });

  it.each([undefined, null, "50", "R$ 50 mil", Number.NaN, Number.POSITIVE_INFINITY, 0, -1, 1e21, [10], { valor: 1 }])(
    "F13: valor ilegível (%s) pede 2 pessoas",
    (valor) => {
      expect(lerValorCentavos({ valor }, "valor")).toEqual({ situacao: "ilegivel", centavos: null });
      expect(pessoasPara(valor)).toBe(2);
    },
  );

  it("F13: sem campo configurado, campo herdado ou caminho quebrado também é ilegível", () => {
    expect(lerValorCentavos({ valor: 10 }, null).situacao).toBe("ilegivel");
    expect(lerValorCentavos({ a: "x" }, "a.length").situacao).toBe("ilegivel");
    expect(lerValorCentavos(Object.create({ valor: 10 }), "valor").situacao).toBe("ilegivel");
    expect(lerValorCentavos({ dados: { total: 10.5 } }, "dados.total").centavos).toBe(1050);
  });

  it("só ação que por natureza não tem valor dispensa o valor", () => {
    const base = { ferramenta: "x", payload: {}, campoValor: null };
    expect(valorDoPedido({ ...base, acaoIrreversivel: "publicacao_marketing" }).situacao).toBe("nao_se_aplica");
    expect(valorDoPedido({ ...base, ferramenta: null }).situacao).toBe("nao_se_aplica");
    expect(valorDoPedido({ ...base, acaoIrreversivel: "pagamento_bancario" }).situacao).toBe("ilegivel");
    expect(valorDoPedido(base).situacao).toBe("ilegivel");
  });

  it("F11: B2B pede 2 em qualquer valor, e não mais que 2", () => {
    expect(liberacoesExigidas({ situacao: "legivel", centavos: 1 }, true, LIMITE)).toBe(2);
    expect(liberacoesExigidas({ situacao: "legivel", centavos: LIMITE * 100 }, true, LIMITE)).toBe(2);
  });
});

describe("código, conteúdo e textos", () => {
  it("B09: o código nunca traz 0, 1, I, L ou O; o de posse tem outro tamanho", () => {
    for (let i = 0; i < 2_000; i++) expect(gerarCodigo()).toMatch(/^[2-9A-HJKMNP-Z]{4}$/);
    expect(gerarCodigoDePosse()).toMatch(/^[2-9A-HJKMNP-Z]{6}$/);
  });

  it("D05: a impressão não depende da ordem das chaves e muda com qualquer campo", () => {
    expect(hashDoConteudo({ a: 1, b: { c: [1, 2], d: "x" } })).toBe(hashDoConteudo({ b: { d: "x", c: [1, 2] }, a: 1 }));
    expect(hashDoConteudo({ a: 1 })).not.toBe(hashDoConteudo({ a: 2 }));
    // Vetor fixo: o mesmo cálculo de `hashPayload` do tool-registry.
    expect(hashDoConteudo({ b: 1, a: "x" })).toBe("cdab067e9f3beb32d1252cfd63e492592fecbf591b0d08cadb24bb17f3864246");
  });

  it("B16: motivo sai em uma linha, sem endereço nem formatação, com até 160 caracteres", () => {
    expect(limparMotivo("*URGENTE*\n\nveja http://exemplo.test/x agora\u200b já")).toBe("URGENTE veja agora já");
    expect(limparMotivo("a".repeat(400))).toHaveLength(160);
  });

  it("A07: com e sem o 9º dígito é o mesmo número; formato inválido é erro", () => {
    expect(telefoneCanonico("+55 (99) 8000-0001")).toBe("5599980000001");
    expect(telefoneCanonico("5599980000001")).toBe("5599980000001");
    expect(() => telefoneCanonico("123")).toThrow();
  });

  it("configuração ausente, inválida ou com prazos fora de ordem vale como desligada", () => {
    const ligada: ConfigLiberacao = { ...CONFIG_PADRAO, ligada: true };
    expect(lerConfig({ liberacao: ligada })).toEqual(ligada);
    for (const liberacao of [undefined, { ligada: true }, { ...ligada, prazos: { lembreteMin: 60, subidaMin: 30, expiracaoMin: 720 } }]) {
      expect(lerConfig({ liberacao })).toEqual(CONFIG_PADRAO);
    }
  });
});

describe("quem decide", () => {
  const agora = new Date("2026-12-01T12:00:00.000Z");
  const pessoa = (campos: Partial<PessoaRelida> = {}): PessoaRelida => ({
    organizationId: "maxima",
    usuarioId: "p1",
    ativa: true,
    interna: true,
    nivel: 4,
    nivelProprio: 4,
    telefone: "5500000000001",
    telefoneVerificado: "5500000000001",
    elegivelEm: agora,
    ...campos,
  });

  it("cadastro sem nível nesta Organização não decide", () => {
    expect(recusaDoCadastro(pessoa(), agora)).toBeNull();
    expect(recusaDoCadastro(pessoa({ nivel: null }), agora)).toBe("pessoa_inativa");
  });

  it("no Admin decide só pessoa ativa da Máxima com Nível 4 na fazenda; o cadastro pede Nível 4 na Máxima", () => {
    expect([podeDecidirPeloAdmin(pessoa()), ehOperadorPleno(pessoa())]).toEqual([true, true]);
    for (const campos of [{ ativa: false }, { interna: false }]) {
      expect([podeDecidirPeloAdmin(pessoa(campos)), ehOperadorPleno(pessoa(campos))]).toEqual([false, false]);
    }
    expect([podeDecidirPeloAdmin(pessoa({ nivel: 3 })), ehOperadorPleno(pessoa({ nivel: 3 }))]).toEqual([false, true]);
    expect([podeDecidirPeloAdmin(pessoa({ nivelProprio: 3 })), ehOperadorPleno(pessoa({ nivelProprio: 3 }))]).toEqual([true, false]);
  });

  it("para ligar, cada papel exige o lado certo e o nível mínimo", () => {
    const pessoas = [
      pessoa({ organizationId: "fazenda", usuarioId: "dono", interna: false }),
      pessoa({ organizationId: "fazenda", usuarioId: "gerente", interna: false, nivel: 3 }),
      pessoa({ usuarioId: "consultor", nivel: 2 }),
    ];
    const ref = (usuarioId: string) => {
      const { organizationId } = pessoas.find((p) => p.usuarioId === usuarioId)!;
      return { organizationId, usuarioId };
    };
    const faltam = (dono: string, equipe: string) =>
      impedimentos(
        "fazenda",
        { responsaveis: { dono: [ref(dono)], equipe_maxima: [ref(equipe)] } },
        (r) => pessoas.find((p) => p.usuarioId === r.usuarioId),
        agora,
      ).map((i) => i.papel);
    expect(faltam("dono", "consultor")).toEqual([]);
    expect(faltam("gerente", "consultor")).toEqual(["dono"]);
    expect(faltam("dono", "dono")).toEqual(["equipe_maxima"]);
    pessoas.push(pessoa({ usuarioId: "operador" }));
    expect(faltam("operador", "consultor")).toEqual(["dono"]);
  });

  it("F01 e F10: completa com pessoas diferentes; no B2B, uma de cada lado", () => {
    const pedido = (motivo: Pedido["motivo"], ...quem: [string, string][]) =>
      ({
        organizationId: "fazenda",
        motivo,
        acaoIrreversivel: null,
        fase: "cliente",
        liberacoesExigidas: 2,
        aprovacoes: quem.map(([organizationId, userId]) => ({ organizationId, userId, decisao: "aprovada" })),
      }) as unknown as Pedido;
    expect(liberacaoCompleta(pedido("acao_irreversivel_hitl", ["fazenda", "a"], ["fazenda", "a"]))).toBe(false);
    expect(liberacaoCompleta(pedido("acao_irreversivel_hitl", ["fazenda", "a"], ["fazenda", "b"]))).toBe(true);
    expect(liberacaoCompleta(pedido("dupla_aprovacao_b2b", ["fazenda", "a"], ["fazenda", "b"]))).toBe(false);
    expect(liberacaoCompleta(pedido("dupla_aprovacao_b2b", ["fazenda", "a"], ["maxima", "c"]))).toBe(true);
  });
});
