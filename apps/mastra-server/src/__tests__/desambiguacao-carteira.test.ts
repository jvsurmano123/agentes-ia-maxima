/**
 * Resposta do usuário a uma desambiguação de Carteira pendente: número da lista, ordinal,
 * nome/slug exato e menção aproximada única (erro de digitação) — sem falsos positivos.
 */
import { describe, expect, it } from "vitest";
import type { CarteiraEntry } from "@maxima/shared-types";
import { buildDisambiguationPrompt, resolverEscolhaDesambiguacao } from "../processors/guardrails.js";

const opcao = (id: string, slug: string, nome: string): CarteiraEntry => ({
  targetOrganizationId: id,
  targetOrganizationSlug: slug,
  targetOrganizationNome: nome,
  nivelPermissao: 3,
});
const AGUA = opcao("11111111-1111-4111-8111-111111111111", "fazenda-agua-chapada", "Fazenda Água Chapada");
const LUZIA = opcao("22222222-2222-4222-8222-222222222222", "fazenda-santa-luzia", "Fazenda Santa Luzia");
const OPCOES = [AGUA, LUZIA];

function escolhida(text: string) {
  const r = resolverEscolhaDesambiguacao(text, OPCOES);
  return r.status === "escolhida" ? r : null;
}

describe("resolverEscolhaDesambiguacao", () => {
  it.each(["1", "1.", "1)", " 1 ", "opção 1", "a 1", "número 1", "a primeira", "primeira opção", "quero a primeira"])(
    "'%s' escolhe a opção 1 como resposta pura",
    (text) => {
      const r = escolhida(text);
      expect(r?.entry).toBe(AGUA);
      expect(r?.via).toBe("numero");
      expect(r?.somenteEscolha).toBe(true);
    },
  );

  it.each(["2", "2.", "segunda", "a segunda", "opcao 2"])("'%s' escolhe a opção 2", (text) => {
    expect(escolhida(text)?.entry).toBe(LUZIA);
  });

  it("número fora da lista é sinalizado (para perguntar de novo)", () => {
    expect(resolverEscolhaDesambiguacao("3", OPCOES)).toEqual({ status: "fora_da_lista", numero: 3 });
    expect(resolverEscolhaDesambiguacao("0", OPCOES)).toEqual({ status: "fora_da_lista", numero: 0 });
    expect(resolverEscolhaDesambiguacao("terceira", OPCOES)).toEqual({ status: "fora_da_lista", numero: 3 });
  });

  it.each(["Fazenda Santa Luzia", "santa luzia", "fazenda-santa-luzia", "é da Santa Luzia"])("nome/slug exato: '%s'", (text) => {
    const r = escolhida(text);
    expect(r?.entry).toBe(LUZIA);
    expect(r?.via).toBe("mencao");
    expect(r?.somenteEscolha).toBe(true);
  });

  it.each(["QUero da grachapada", "agua chapada", "aguachapada", "chapada", "da luzia"])(
    "menção aproximada única: '%s'",
    (text) => {
      const r = escolhida(text);
      expect(r).not.toBeNull();
      expect(r?.via === "aproximada" || r?.via === "mencao").toBe(true);
      expect(r?.somenteEscolha).toBe(true);
    },
  );

  it("'grachapada' resolve para Água Chapada (caso real do Playground)", () => {
    expect(escolhida("QUero da grachapada")?.entry).toBe(AGUA);
  });

  it("pedido novo junto com a escolha NÃO é tratado como resposta pura", () => {
    const r = escolhida("e qual foi o GMD do último lote na Santa Luzia este mês?");
    expect(r?.entry).toBe(LUZIA);
    expect(r?.somenteEscolha).toBe(false);
  });

  it("não reconhece mensagens sem relação, termos genéricos ou ambíguos", () => {
    for (const text of ["oi", "fazenda", "obrigado", "qual o preço da arroba hoje?", "1 e 2", ""]) {
      expect(resolverEscolhaDesambiguacao(text, OPCOES).status).toBe("nao_reconhecida");
    }
    const ambos = [opcao("33333333-3333-4333-8333-333333333333", "santa-rita", "Fazenda Santa Rita"), LUZIA];
    expect(resolverEscolhaDesambiguacao("santa", ambos).status).toBe("nao_reconhecida");
  });
});

describe("buildDisambiguationPrompt", () => {
  it("numera as opções e orienta a responder com número ou nome", () => {
    const prompt = buildDisambiguationPrompt(OPCOES, "Marcelo");
    expect(prompt).toContain("1. Fazenda Água Chapada (fazenda-agua-chapada)");
    expect(prompt).toContain("2. Fazenda Santa Luzia (fazenda-santa-luzia)");
    expect(prompt).toContain("Responda com o número ou o nome da Organização.");
  });
});
