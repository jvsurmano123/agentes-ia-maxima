/**
 * Detecção de pedido EXPLÍCITO de Ação Irreversível no roteador. A trava real fica na
 * ferramenta de escrita (`HITL_REQUIRED` sem aprovação); a detecção é o que abre a Tela
 * Vermelha já no pedido — se falhar, o pedido para em "precisa de aprovação" sem tela aberta.
 */
import { describe, expect, it } from "vitest";
import { detectIrreversibleAction } from "../hierarchy/router.js";

describe("detectIrreversibleAction", () => {
  it.each([
    ["emite a nota do pedido 4512", "emissao_fiscal"],
    ["emite a NF do pedido 4512", "emissao_fiscal"],
    ["pode emitir as notas da carga de hoje", "emissao_fiscal"],
  ])("expedição: '%s' → %s", (texto, acao) => {
    expect(detectIrreversibleAction(texto, "max-expedicao-logistica")).toBe(acao);
  });

  it.each(["a nota fiscal do pedido 4512 já foi emitida?", "qual nota saiu ontem?", "me manda a nota do pedido 4512"])(
    "expedição: consulta '%s' não abre a trava",
    (texto) => {
      expect(detectIrreversibleAction(texto, "max-expedicao-logistica")).toBeNull();
    },
  );

  it.each([
    ["max-compras-materia-prima", "fecha com o fornecedor de milho"],
    ["max-compras-materia-prima", "fecha a compra do milho"],
    ["fazenda-compras-cotacoes", "pode fechar com o fornecedor do sal"],
    ["fazenda-compras-cotacoes", "aprova a cotação do diesel"],
  ])("%s: '%s' → fechamento_compra", (agente, texto) => {
    expect(detectIrreversibleAction(texto, agente)).toBe("fechamento_compra");
  });

  it.each(["confirma com o fornecedor o prazo de entrega", "como está a cotação do milho?", "devo comprar milho agora?"])(
    "compras: '%s' não abre a trava",
    (texto) => {
      expect(detectIrreversibleAction(texto, "max-compras-materia-prima")).toBeNull();
    },
  );

  it("agente sem a Ação Irreversível no catálogo nunca dispara", () => {
    expect(detectIrreversibleAction("emite a nota do pedido 4512", "fazenda-confinamento")).toBeNull();
    expect(detectIrreversibleAction("fecha com o fornecedor", "max-expedicao-logistica")).toBeNull();
  });
});
