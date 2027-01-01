import { describe, expect, it } from "vitest";
import {
  loadCanonicalSkills,
  serializeSkillMarkdown,
  termosProibidosAoCliente,
  termosProibidosNoNomeDeArquivo,
  validateSkillPopMarkdown,
} from "../index.js";

const termos = (texto: string) => termosProibidosAoCliente(texto).map((t) => t.termo);

describe("vocabulário do cliente", () => {
  it.each([
    ["Abri a Tela Vermelha para o gerente.", "tela"],
    ["Veja nas TELAS do sistema", "tela"],
    ["Acesse pelo link abaixo", "link"],
    ["Está em https://exemplo.test/x", "endereço de página"],
    ["Confira no painel", "painel"],
    ["Os painéis mostram", "painel"],
    ["Os paineis mostram", "painel"],
    ["Peça ao Admin", "Admin"],
    ["Entre no portal", "portal"],
    ["Manda o GPS do cocho", "GPS"],
    ["Informe as coordenadas do pasto", "GPS"],
    ["Manda a foto com a localização ligada", "localização da pessoa"],
    ["Compartilha comigo a sua localizacao", "localização da pessoa"],
  ])("acusa %j", (texto, termo) => {
    expect(termos(texto)).toContain(termo);
  });

  it.each([
    "Abri o pedido de liberação para o gerente.",
    "Vamos telar o viveiro e revisar a estrela do lote.",
    "`dispararTelaVermelha` = true na tabela telas_vermelhas",
    "O administrativo e o administrador conferem.",
    "Fazendas com área, rebanho e localização, com fonte e data.",
    "A ação foi coordenada pelo gerente.",
  ])("não acusa %j", (texto) => {
    expect(termosProibidosAoCliente(texto)).toEqual([]);
  });

  it("nome de arquivo: enxerga as palavras coladas", () => {
    expect(termosProibidosNoNomeDeArquivo("Max_TelaVermelha_BoaVista_20261222_v1.pdf").map((t) => t.termo)).toEqual(["tela"]);
    expect(termosProibidosNoNomeDeArquivo("Max_DetalhesDoPedido_BoaVista_20261222_v1.pdf")).toEqual([]);
  });
});

describe("título da seção de aprovação do POP", () => {
  const NOVO = "## Aprovação Humana e Pedido de Liberação";
  const pop = loadCanonicalSkills({ forceReload: true })[0]!;
  const base = serializeSkillMarkdown(pop.frontmatter, pop.instructions);
  const semSecao = (markdown: string) =>
    validateSkillPopMarkdown(markdown).warnings.filter((w) => w.code === "MISSING_POP_SECTION" && w.message.includes("Aprovação"));

  it.each([NOVO, "## Aprovação Humana e Tela Vermelha", "## Pedido de Liberação", "## Tela Vermelha"])("aceita %j", (titulo) => {
    expect(base).toContain(NOVO);
    const markdown = base.replace(NOVO, titulo);
    expect(validateSkillPopMarkdown(markdown)).toMatchObject({ valid: true, errors: [] });
    expect(semSecao(markdown)).toEqual([]);
  });

  it("avisa quando a seção falta", () => {
    expect(semSecao(base.replace(NOVO, "## Observações"))).toHaveLength(1);
  });
});
