/** Pedido de Liberação: `DETALHES` manda o PDF só ao responsável, no privado (SAA-120 B12, B13, J03). */
import { randomUUID } from "node:crypto";
import { type DetalhesDoPedido, DetalhesDoPedidoSchema, gerarDetalhesDoPedido } from "@maxima/pdf-reports";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TEXTOS_DE_LIBERACAO as T } from "../liberacao/textos.js";
import { HORA, type Mundo, criarMundo } from "./liberacao-harness.js";

let m: Mundo;
let dados: DetalhesDoPedido[];
beforeEach(async () => {
  m = await criarMundo();
  dados = [];
  m.deps.gerarPdf = async (d, em) => {
    dados.push(d);
    return gerarDetalhesDoPedido(d, em);
  };
});
const semPdf = (codigo: string) =>
  T.M23_sem_pdf({
    codigo, acao: "Pagamento", valor: { situacao: "legivel", centavos: 1_240_000n }, destino: "Fornecedor Exemplo",
    motivo: "acao_irreversivel_hitl", origem: "ERP, 02/12/2026", prazo: "hoje às 21h00",
  });

describe("DETALHES", () => {
  it("caso:B12 caso:J03 manda o documento em bytes, com o nome certo, sem mudar prazo nem situação", async () => {
    const p = await m.abrir();
    m.saiu();
    m.avancar(HORA);
    expect(await m.escrever(m.dono, `DETALHES ${p.codigo}`)).toEqual([]);
    const [saida, ...resto] = m.porteiro.saidas;
    expect(resto).toEqual([]);
    expect(saida).toMatchObject({ para: "João Dono", texto: T.M23({ codigo: p.codigo }) });
    const { documento, mediaUrl } = saida!.pedido.conteudo;
    expect(documento?.nomeArquivo).toBe("Max_DetalhesDoPedido_FazendaExemplo_20261202_v1.pdf");
    expect(new TextDecoder().decode(documento?.bytes.slice(0, 5))).toBe("%PDF-");
    expect(mediaUrl).toBeUndefined();
    expect((await m.store.liberacao.obterPedido(m.org, p.id))!.pedido).toMatchObject({ status: "aberta", expiraEm: p.expiraEm });
    expect(dados[0]).toMatchObject({
      organizacao: "Fazenda Exemplo", acao: "Pagamento", destino: "Fornecedor Exemplo", solicitante: "Ana Campo",
      valor: { valor: 12_400, unidade: "R$" }, responsaveis: [{ nome: "João Dono", papel: "Dono" }],
      liberacoesNecessarias: 1, liberacoesQueFaltam: 1, abertoEm: "2026-12-02T09:00", prazo: "2026-12-02T21:00", historico: [],
    });
  });

  it("caso:B13 quem não é responsável: frase neutra e nenhum PDF", async () => {
    const p = await m.abrir({ responsaveis: [m.vaga(m.gerente), m.vaga(m.dono, { superior: true })] });
    m.saiu();
    for (const quem of [m.socia, m.vaqueiro, m.consultor, m.donoDaOutra, m.dono]) {
      expect(await m.escrever(quem, `DETALHES ${p.codigo}`)).toEqual([T.M20({ codigo: p.codigo })]);
    }
    expect(await m.escrever(m.gerente, `DETALHES ${p.codigo}`, { isGroup: true, chatId: "120363000000000001@g.us" })).toEqual([T.M25({ codigo: p.codigo })]);
    expect(m.saiu()).toEqual([]);
    expect(dados).toEqual([]);
  });

  it("pedido vencido ou decidido: diz a situação, sem PDF", async () => {
    const [a, b] = [await m.abrir(), await m.abrir()];
    await m.escrever(m.dono, `NEGA ${a.codigo}`);
    m.saiu();
    expect((await m.escrever(m.dono, `DETALHES ${a.codigo}`))?.[0]).toContain("já foi negado");
    m.avancar(12 * HORA);
    expect((await m.escrever(m.dono, `DETALHES ${b.codigo}`))?.[0]).toContain("já foi expirado");
    expect(dados).toEqual([]);
  });

  it("caso:B12 o PDF não pôde ser gerado: vai o resumo, uma vez, e o prazo não muda", async () => {
    const p = await m.abrir();
    m.saiu();
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    m.deps.gerarPdf = async () => {
      throw new Error(`não pode conter ${p.codigo}`);
    };
    const pedido = m.entrada(m.dono, m.mensagem(m.dono, `DETALHES ${p.codigo}`));
    expect(await m.ler(pedido)).toEqual([semPdf(p.codigo)]);
    expect(await m.ler(pedido)).toEqual([]);
    expect(m.saiu()).toEqual([]);
    expect(JSON.stringify(log.mock.calls)).not.toContain(p.codigo);
    expect((await m.store.liberacao.obterPedido(m.org, p.id))!.pedido.expiraEm).toEqual(p.expiraEm);
    log.mockRestore();
  });

  it("o canal recusou com certeza: vai o resumo; na dúvida, não manda mais nada", async () => {
    const p = await m.abrir();
    m.saiu();
    m.porteiro.canal.push("falhou");
    expect(await m.escrever(m.dono, `DETALHES ${p.codigo}`)).toEqual([semPdf(p.codigo)]);
    m.porteiro.canal.push("incerta");
    expect(await m.escrever(m.dono, `DETALHES ${p.codigo}`)).toEqual([]);
    vi.spyOn(console, "error").mockImplementationOnce(() => undefined);
    m.porteiro.quedas.push("depois");
    expect(await m.escrever(m.dono, `DETALHES ${p.codigo}`)).toEqual([]);
  });

  it("deixou de ser responsável enquanto o arquivo era gerado: nada sai", async () => {
    const p = await m.abrir();
    m.saiu();
    m.deps.gerarPdf = async (d, em) => {
      await m.store.updateUsuario(m.org, m.dono.usuarioId, { ativo: false });
      return gerarDetalhesDoPedido(d, em);
    };
    const [resposta = ""] = (await m.escrever(m.dono, `DETALHES ${p.codigo}`)) ?? [];
    expect(m.saiu()).toEqual([]);
    expect(resposta).not.toContain("12.400");
  });

  it("negado enquanto o arquivo era gerado: diz que já foi resolvido", async () => {
    const p = await m.abrir({ responsaveis: [m.vaga(m.dono), m.vaga(m.socia)] });
    m.saiu();
    m.deps.gerarPdf = async (d, em) => {
      await m.store.liberacao.negar({ pessoa: m.socia, telefone: m.socia.telefone, codigo: p.codigo });
      return gerarDetalhesDoPedido(d, em);
    };
    expect((await m.escrever(m.dono, `DETALHES ${p.codigo}`))?.[0]).toContain("já foi negado");
    expect(m.saiu()).toEqual([]);
  });
});

describe("o que entra no documento", () => {
  const pedir = async (campos: Parameters<Mundo["abrir"]>[0], quem = m.dono) => {
    const p = await m.abrir(campos);
    await m.escrever(quem, `DETALHES ${p.codigo}`);
    expect(dados).toHaveLength(1);
    expect(() => DetalhesDoPedidoSchema.parse(dados[0])).not.toThrow();
    return { p, texto: JSON.stringify(dados[0]) };
  };

  it("caso:J01 sem conta, CPF, Pix, telefone nem código, venham de onde vierem", async () => {
    const pix = randomUUID();
    const { p, texto } = await pedir({
      auditorDivergiu: true,
      responsaveis: [m.vaga(m.consultor, { fase: "auditor" }), m.vaga(m.dono)],
      parecerAuditor: "Total não bate: 12.400,00 contra 11.900,00. Contato (65) 99999-1234, tel 3333-4444, CPF 123.456.789-09.",
      payload: { valor: 12_400, conta: "98765-4", cpf: "123.456.789-09" },
      apresentacao: { acao: "Pagamento via Pix", destino: `Fornecedor Exemplo, chave ${pix}`, origem: "ERP, conta corrente 98765-4", processo: "Contas a pagar, zap 5565999991234" },
    }, m.consultor);
    for (const segredo of [p.codigo, pix, "98765", "456.789", "99999", "3333", "1234", m.dono.telefone]) expect(texto).not.toContain(segredo);
    expect(dados[0]).toMatchObject({
      responsaveis: [{ nome: "Caio Consultor", papel: "Equipe Máxima" }],
      motivo: { texto: "O auditor discordou: os números não bateram na conferência." },
    });
    expect(dados[0]?.divergenciaDoAuditor?.texto).toContain("Total não bate: 12.400,00 contra 11.900,00");
    expect(m.porteiro.saidas.at(-1)?.pedido.conteudo.documento).toBeDefined();
  });

  it("dados relidos: a 1ª liberação já aparece, com quantas faltam", async () => {
    const p = await m.abrir({ payload: { valor: 60_000 }, responsaveis: [m.vaga(m.dono), m.vaga(m.socia)] });
    await m.liberar(m.dono, p);
    await m.escrever(m.socia, `DETALHES ${p.codigo}`);
    expect(dados[0]).toMatchObject({ liberacoesNecessarias: 2, liberacoesQueFaltam: 1, historico: [{ nome: "João Dono", decisao: "liberou", em: "2026-12-02T09:00" }] });
  });

  it("valor que não dá para ler é dito assim, e ação sem valor não mostra valor", async () => {
    await pedir({ payload: { valor: "50 mil" } });
    expect(dados[0]?.valor).toEqual({ valor: null, origem: { tipo: "sem_acesso", fonte: "valor da ação" } });
    dados.length = 0;
    await pedir({ acaoIrreversivel: "publicacao_marketing", solicitante: null, origem: "rotina", apresentacao: {} });
    expect(dados[0]).not.toHaveProperty("valor");
    expect(dados[0]).toMatchObject({ acao: "Publicação", processoDeOrigem: "Rotina automática" });
    expect(dados[0]).not.toHaveProperty("solicitante");
  });
});
