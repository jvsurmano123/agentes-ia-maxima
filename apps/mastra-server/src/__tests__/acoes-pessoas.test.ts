/** Quem é a pessoa e quem está acima dela (SAA-257, itens 20, 21 e 24). */
import { describe, expect, it } from "vitest";
import { gestorDe, opcoesDePessoa, resolverPessoa, superiorDe, superioresDe } from "../acoes/pessoas.js";

const pessoa = (id: string, nome: string, nivel = 1, ativo = true) => ({ id, nome, nivel, ativo });
const linha = (usuarioId: string | undefined, cargo: string, reportaA?: string, nome = "Fulano") => ({
  nome, cargo, responsabilidades: [], falaComIa: true, ...(usuarioId ? { usuarioId } : {}), ...(reportaA ? { reportaA } : {}),
});
const ficha = (...organograma: ReturnType<typeof linha>[]) => ({ organograma });

describe("resolverPessoa", () => {
  const usuarios = [pessoa("1", "Maria Silva"), pessoa("2", "Maria Souza"), pessoa("3", "José da Costa"), pessoa("4", "Ana Lima", 1, false), pessoa("5", "Eduardo Reis")];
  const f = ficha(linha("1", "Vaqueira"), linha("2", "Cozinheira"), linha("5", "Tratorista", undefined, "Dudu"));
  it.each([
    ["jose costa", { tipo: "uma", id: "3" }],
    ["JOSÉ", { tipo: "uma", id: "3" }],
    ["Maria", { tipo: "varias", ids: ["1", "2"] }],
    ["Maria vaqueira", { tipo: "uma", id: "1" }],
    ["Dudu", { tipo: "uma", id: "5" }],
    ["o tratorista", { tipo: "uma", id: "5" }],
    ["Mari", { tipo: "nenhuma" }],
    ["Ana Lima", { tipo: "nenhuma" }],
    ["de", { tipo: "nenhuma" }],
    ["…", { tipo: "nenhuma" }],
  ])("%s", (dito, esperado) => expect(resolverPessoa(dito, usuarios, f)).toEqual(esperado));

  it("nome inteiro igual ao começo do outro também pergunta", () =>
    expect(resolverPessoa("Maria Silva", [...usuarios, pessoa("6", "Maria Silva Neta")])).toEqual({ tipo: "varias", ids: ["1", "6"] }));

  it("mostra nome e cargo; se dois ficam iguais, não há o que escolher", () => {
    expect(opcoesDePessoa(["1", "2"], usuarios, f)).toEqual(["Maria Silva, Vaqueira", "Maria Souza, Cozinheira"]);
    const iguais = [pessoa("1", "Maria Silva"), pessoa("2", "maria silva")];
    expect(opcoesDePessoa(["1", "2"], iguais, null)).toBeNull();
    expect(opcoesDePessoa(["1", "2"], iguais, f)).toHaveLength(2);
  });
});

describe("superior e gestor", () => {
  const vaqueiro = pessoa("v", "Dudu", 1);
  const capataz = pessoa("c", "Beto", 1);
  const gerente = pessoa("g", "Carla", 2);
  const dono = pessoa("d", "Rui", 3);
  const todos = [vaqueiro, capataz, gerente, dono];
  const cadeia = ficha(linha("v", "Vaqueiro", "capataz"), linha("c", "Capataz", "Gerente"), linha("g", "Gerente", "Dono"), linha("d", "Dono"));

  it("superior é o imediato; gestor é o primeiro com Nível 2", () => {
    expect(superiorDe("v", cadeia, todos)).toBe("c");
    expect(gestorDe("v", cadeia, todos)).toBe("g");
    expect(gestorDe("g", cadeia, todos)).toBe("d");
    expect(gestorDe("d", cadeia, todos)).toBeNull();
    expect(superioresDe("v", cadeia, todos)).toEqual(["c", "g", "d"]);
  });
  it("superior inativo, sem cadastro ou fora do organograma não vale", () => {
    expect(superiorDe("v", cadeia, [vaqueiro, { ...capataz, ativo: false }, gerente])).toBeNull();
    expect(superiorDe("v", ficha(linha("v", "Vaqueiro", "Capataz"), linha(undefined, "Capataz")), todos)).toBeNull();
    expect(superiorDe("v", null, todos)).toBeNull();
    expect(gestorDe("v", ficha(linha("c", "Capataz", "Gerente")), todos)).toBeNull();
  });
  it("duas pessoas no cargo de cima: ninguém é escolhido; o inativo não conta", () => {
    const f = ficha(linha("v", "Vaqueiro", "Gerente"), linha("g", "Gerente"), linha("d", "Gerente"));
    expect(superiorDe("v", f, todos)).toBeNull();
    expect(superiorDe("v", f, [vaqueiro, gerente, { ...dono, ativo: false }])).toBe("g");
  });
  it("ciclo termina e ninguém é gestor de si mesmo", () => {
    const f = ficha(linha("v", "Vaqueiro", "Capataz"), linha("c", "Capataz", "Vaqueiro"));
    expect(superioresDe("v", f, todos)).toEqual(["c"]);
    expect(gestorDe("v", f, [{ ...vaqueiro, nivel: 3 }, capataz])).toBeNull();
    expect(superiorDe("g", ficha(linha("g", "Gerente", "gerente")), todos)).toBeNull();
  });
  it("quem acumula dois cargos responde a quem está acima do mais alto", () => {
    const f = ficha(linha("g", "Vaqueiro", "Gerente"), linha("g", "Gerente", "Dono"), linha("d", "Dono"));
    expect(superiorDe("g", f, todos)).toBe("d");
    expect(superiorDe("v", ficha(linha("v", "Vaqueiro", "Capataz"), linha("v", "Peão", "Gerente"), linha("c", "Capataz"), linha("g", "Gerente")), todos)).toBeNull();
  });
});
