import { PDFDocument, PDFName, PDFString } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { type DetalhesDoPedido, DetalhesDoPedidoSchema, gerarDetalhesDoPedido } from "../index.js";
import { CHEIO, COMPRA, PAGAMENTO, encher } from "./exemplos.js";
import { textosDasPaginas } from "./texto-do-pdf.js";

async function abrir(dados: DetalhesDoPedido, geradoEm = "2026-12-19T08:30") {
  const pdf = await gerarDetalhesDoPedido(dados, geradoEm);
  const documento = await PDFDocument.load(pdf.bytes, { updateMetadata: false });
  const paginas = textosDasPaginas(documento);
  return { pdf, documento, paginas, texto: paginas.join(" ") };
}

describe("gerarDetalhesDoPedido", () => {
  it("entrega um PDF A4 com nome, título e idioma, e a mesma entrada dá os mesmos bytes", async () => {
    const { pdf, documento } = await abrir(PAGAMENTO, "2026-12-12T23:59");
    expect(pdf.nomeArquivo).toBe("Max_DetalhesDoPedido_FazendaExemploSaoJoao_20261212_v1.pdf");
    expect(pdf.mimeType).toBe("application/pdf");
    expect(new TextDecoder().decode(pdf.bytes.slice(0, 5))).toBe("%PDF-");
    expect(documento.getTitle()).toBe("Detalhes do pedido · Pagamento da ração de dezembro · Fazenda Exemplo São João");
    expect(documento.catalog.lookup(PDFName.of("Lang"), PDFString).asString()).toBe("pt-BR");
    for (const pagina of documento.getPages()) expect(pagina.getSize()).toEqual({ width: 595.28, height: 841.89 });
    expect((await gerarDetalhesDoPedido(PAGAMENTO, "2026-12-12T23:59")).bytes).toEqual(pdf.bytes);
  });

  it("traz a faixa em toda página e os 8 blocos em ordem, com acentos", async () => {
    const { paginas, texto } = await abrir(COMPRA);
    expect(paginas).toHaveLength(2);
    paginas.forEach((pagina, i) => {
      expect(pagina).toContain("PEDIDO DE LIBERAÇÃO · NADA FOI FEITO");
      expect(pagina).toContain(`página ${i + 1} de 2`);
    });
    const blocos = ["Compra de milho", "Identificação", "Por que travou", "Evidências", "Risco dos dois lados", "Quem pode decidir", "Como responder", "Histórico"];
    const posicoes = blocos.map((bloco) => texto.indexOf(bloco));
    expect(posicoes).not.toContain(-1);
    expect(posicoes).toEqual([...posicoes].sort((a, b) => a - b));
    expect(texto).not.toMatch(/[?\ufffd]/);
  });

  it("mostra valor, origem, prazo, quantas liberações faltam e o que já foi decidido", async () => {
    const { texto } = await abrir(COMPRA);
    for (const trecho of [
      "R$ 1.234.567,89", "Fonte: cotação do Fornecedor Modelo, 18/12/2026", "R$ 66,73/sc", "R$ 62,00/sc", "3%", "sem dado",
      "Sem acesso: medição do silo; valor não estimado", "O auditor discordou", "Informado por Conceição Exemplo em 18/12/2026, não",
      "João Exemplo · Dono", "Falta 1 de 2 liberações, de pessoas diferentes.", "Vale até 19/12/2026 às 19h05.",
      "18/12/2026 às 16h20", "Negou Motivo: Na versão anterior faltava a segunda cotação.", "Versão 2 deste documento, gerada em 19/12/2026 às 08h30.",
    ]) expect(texto).toContain(trecho);
    const simples = (await abrir(PAGAMENTO)).texto;
    expect(simples).toContain("Falta 1 liberação.");
    expect(simples).toContain("Nenhuma liberação ou negação registrada até agora.");
  });

  it("diz quando não há valor lido, quem pediu, evidência nem dado de risco", async () => {
    const { texto } = await abrir({
      ...PAGAMENTO, valor: { valor: null, origem: { tipo: "sem_acesso", fonte: "valor da nota" } },
      solicitante: undefined, evidencias: [], riscoSeFizer: [], riscoSeNaoFizer: [],
    });
    for (const trecho of ["Valor não identificado", "Rotina automática do Max", "Nenhuma evidência foi anexada", "Sem dado registrado."]) {
      expect(texto).toContain(trecho);
    }
    expect((await abrir({ ...PAGAMENTO, valor: undefined })).texto).not.toContain("Valor não identificado");
  });

  it("com tudo no limite, cabe em 2 páginas sem cortar texto nem partir número", async () => {
    const { paginas, texto } = await abrir(CHEIO);
    expect(paginas.length).toBeLessThanOrEqual(2);
    const semEspaco = (t: string) => t.replace(/\s/g, "");
    const vezes = (tamanho: number) => semEspaco(texto).split(semEspaco(encher(tamanho))).length - 1;
    // Ação; motivo e auditor; 4 riscos; 3 motivos do histórico, destino, solicitante, processo, regra e organização.
    expect([vezes(160), vezes(220), vezes(120), vezes(80)]).toEqual([1, 2, 4, 8]);
    expect(texto.split("R$ 98.765.432.109,87").length - 1).toBe(1 + 2 * 3 + 3);
  });

  it("diminui a letra em vez de partir um número largo na tabela", async () => {
    const valor = { valor: 98765432109.87, unidade: "R$/cabeça", origem: { tipo: "ferramenta_externa" as const, fonte: "ERP" } };
    const { texto } = await abrir({ ...PAGAMENTO, limites: [{ indicador: "Custo", valor, meta: valor }] });
    expect(texto.split("R$ 98.765.432.109,87/cabeça").length - 1).toBe(2);
  });

  it("quebra palavra sem espaço e troca o que a fonte não desenha, sem perder o sentido", async () => {
    const { texto } = await abrir({ ...PAGAMENTO, acao: `Comprar ${"x".repeat(140)}`, processoDeOrigem: "Peso ≥ meta 🐄 no lote\nda ração" });
    expect(texto.replace(/ /g, "")).toContain("x".repeat(140));
    expect(texto).toContain("Peso >= meta no lote da ração");
  });

  it("o nome do arquivo aceita S/A, ponto e acento", async () => {
    expect((await gerarDetalhesDoPedido({ ...PAGAMENTO, organizacao: "Agropecuária Água Boa S/A Ltda." }, "2026-12-12T10:00")).nomeArquivo)
      .toBe("Max_DetalhesDoPedido_AgropecuariaAguaBoaSALtda_20261212_v1.pdf");
  });

  it.each(["2026-12-12", "2026-02-30T10:00", "2026-12-12T24:00", "2026-12-12T10:00Z"])("recusa a data local %s", async (data) => {
    await expect(gerarDetalhesDoPedido(PAGAMENTO, data)).rejects.toThrow();
  });
});

describe("dados que não entram no documento", () => {
  const recusa = (acao: string) => DetalhesDoPedidoSchema.safeParse({ ...PAGAMENTO, acao });

  it.each([
    "Pagar CPF 000.111.222-33", "Pagar para 00011122233", "CNPJ 00.111.222/0001-33", "Chave fulano@exemplo.com",
    "Chave 123e4567-e89b-12d3-a456-426614174000", "Ligar (55) 90000-1234", "Falar com 55 90000 1234", "+55 55 90000-1234", "Tel. 3000-1234",
    "Ligar 9\u200b0000-1234", "Falar ９００００-１２３４", "Conta corrente 12345-6", "c/c 1234", "Ag. 1234", "agência nº 0123", "conta 12345-x",
    "Boleto 00190.00009 01234.567891 01234.567891 1 00000000012345", "Pedido K7Q2", "LIBERA K7Q2", "responda libera K7Q2", "NEGA GADX", "código: 7K2Q",
    "Abrir https://exemplo.com", "www.exemplo.com",
  ])("recusa %s sem repetir o dado no erro", (acao) => {
    const r = recusa(acao);
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]?.message).toMatch(/^não pode conter /);
    expect(JSON.stringify(r.error?.issues)).not.toContain(acao);
  });

  it.each([
    "Pagar R$ 12.400.000,00 em 12/12/2026", "Comprar de 1200-1500 kg por lote", "Safra 2026/2027 e 2026-2027", "Pagamento via Pix ao fornecedor",
    "Levar em conta 1.200 cabeças", "Conta de luz da sede", "Pedido 4532 da fábrica", "Pedido para a fábrica", "Pedido 45kg por cabeça",
    "Nota fiscal 12345678", "PEDIDO PARA A FÁBRICA", "Detalhes da compra", "Lote 7 com 1.234.567 kg",
  ])("aceita %s", (acao) => {
    expect(recusa(acao).error?.issues ?? []).toEqual([]);
  });

  it("não há campo para eles, e a conferência alcança todo texto, inclusive a fonte", () => {
    for (const campo of ["codigo", "conta", "cpf", "chavePix", "telefone"]) {
      expect(DetalhesDoPedidoSchema.safeParse({ ...PAGAMENTO, [campo]: "x" }).success).toBe(false);
    }
    const sensivel = "Conta corrente 12345-6";
    const variantes: Array<Partial<DetalhesDoPedido>> = [
      { organizacao: sensivel }, { responsaveis: [{ nome: "João", papel: sensivel }] }, { evidencias: [{ tipo: "Foto", descricao: sensivel, data: "2026-12-12" }] },
      { motivo: { texto: "Regra", origem: { tipo: "ferramenta_externa", fonte: sensivel } } },
      { valor: { valor: 1, unidade: "R$", origem: { tipo: "ferramenta_externa", fonte: sensivel } } },
      { historico: [{ em: "2026-12-12T10:00", nome: "João", decisao: "negou", motivo: sensivel }] },
    ];
    for (const variante of variantes) expect(DetalhesDoPedidoSchema.safeParse({ ...PAGAMENTO, ...variante }).success).toBe(false);
  });

  it("recusa número sem origem no risco e contagem impossível de liberações", () => {
    expect(DetalhesDoPedidoSchema.safeParse({ ...PAGAMENTO, riscoSeFizer: [{ texto: "Custa 2% a mais" }] }).success).toBe(false);
    expect(DetalhesDoPedidoSchema.safeParse({ ...PAGAMENTO, liberacoesQueFaltam: 2 }).success).toBe(false);
  });
});
