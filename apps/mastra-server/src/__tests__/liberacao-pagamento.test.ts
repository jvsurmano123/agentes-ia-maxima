/** Pagamento pelo Open Finance, do pedido do agente à solicitação criada. */
import { lerResultado } from "@maxima/governance-db";
import { RECEBEDOR_SEM_NOME } from "@maxima/tool-registry";
import { beforeEach, expect, it } from "vitest";
import { abrirPedidosDasFerramentas, PAGAMENTO_SEM_NOME, porQueNaoAbriu } from "../liberacao/abrir.js";
import { RESULTADO_AGUARDA_BANCO } from "../liberacao/execucao.js";
import { AGENTE, contrato, json, type Cenario } from "./execucao-harness.js";

const FERRAMENTA = "pluggy_iniciar_pagamento";
const ORDEM = { valor: 900, descricao: "Ração", recipientId: "rec-1", justificativa: "Ração do lote 7" };

contrato("Pagamento pelo Open Finance", (obter) => {
  let c: Cenario;
  let nomes: Record<string, string | undefined>;
  beforeEach(async () => {
    c = await obter();
    nomes = { "rec-1": "Fornecedor Exemplo Ltda", "rec-2": "Outro Fornecedor" };
    await c.store.createConcessao(c.org, {
      agentId: AGENTE, toolKey: "pluggy", nome: "Open Finance", tipo: "open_finance_pluggy", modo: "escrita_hitl", minNivelPermissao: 3, config: { itemIds: ["item-1"] },
    });
    c.erp.responder = () => {
      const { url } = c.erp.chamadas.at(-1)!;
      if (url.endsWith("/payments/requests")) return json({ id: "pr-1", paymentUrl: "https://banco.test/confirmar", status: "CREATED" });
      const name = nomes[url.split("/").at(-1)!];
      return name ? json({ name }) : json({}, 404);
    };
  });
  // Quem pede precisa do nível da concessão também na hora de executar.
  const travar = (campos: Partial<typeof ORDEM> = {}) => c.travar({ ...ORDEM, ...campos }, { contexto: c.contexto(c.socio) }, FERRAMENTA);
  const criados = () => c.erp.chamadas.filter((x) => x.url.endsWith("/payments/requests")).map((x) => x.corpo);
  const situacao = async (id: string) => (await c.store.liberacao.obterPedido(c.org, id))!.pedido.status;

  it("quem decide vê o nome de quem recebe, e a mesma ordem é um pedido só", async () => {
    const pedido = await travar();
    expect(pedido).toMatchObject({ referencia: "rec-1", liberacoesExigidas: 1, apresentacao: { destino: "Fornecedor Exemplo Ltda", origem: "Open Finance" } });
    expect((await travar({ justificativa: "Outra explicação", descricao: "Compra de ração" })).id).toBe(pedido.id);
    const maior = await travar({ valor: 950 });
    expect(await situacao(pedido.id)).toBe("substituida");
    const deOutro = await travar({ recipientId: "rec-2" });
    expect([await situacao(maior.id), await situacao(deOutro.id)]).toEqual(["aberta", "aberta"]);
    expect(criados()).toEqual([]);
  });

  it("sem o nome no cadastro do banco: nenhum pedido, e há um motivo para dizer", async () => {
    nomes = {};
    const registro = await c.chamarPeloAgente(FERRAMENTA, ORDEM);
    expect(registro.output).toMatchObject({ code: RECEBEDOR_SEM_NOME });
    const turno = { contexto: c.contexto(), runId: "turno-1", agentId: AGENTE, executorText: "texto", toolLog: [registro] };
    expect(await abrirPedidosDasFerramentas(c.store, turno)).toEqual([]);
    expect(porQueNaoAbriu([registro])).toBe(PAGAMENTO_SEM_NOME);
    // Na segunda tentativa o nome veio: o pedido existe e não há o que explicar.
    nomes = { "rec-1": "Fornecedor Exemplo Ltda" };
    expect(porQueNaoAbriu([registro, await c.chamarPeloAgente(FERRAMENTA, ORDEM)])).toBeNull();
  });

  it("liberado: cria uma solicitação e guarda onde confirmar, sem pôr na auditoria", async () => {
    const pedido = await travar();
    await c.liberar(c.dono, pedido);
    const r = await c.executar(pedido);
    expect(r!.execucao.situacao).toBe("incerto");
    expect(lerResultado(r!.execucao.resultado)).toEqual({
      texto: RESULTADO_AGUARDA_BANCO,
      confirmacao: { solicitacao: "pr-1", endereco: "https://banco.test/confirmar" },
    });
    expect(criados()).toEqual([{ amount: 900, description: "Ração", recipientId: "rec-1" }]);
    expect(JSON.stringify(await c.store.listAuditLogs(c.org))).not.toMatch(/pr-1|banco\.test/);
  });
});
