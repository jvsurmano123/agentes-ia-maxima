/** Conteúdo: o que executa é exatamente o que foi mostrado e liberado (casos D). */
import { hashPayload } from "@maxima/tool-registry";
import { beforeEach, expect, it } from "vitest";
import { avancar, contrato, LANCAR, MIN, PAGAR, TITULO, type Cenario } from "./execucao-harness.js";

contrato("Conteúdo do pedido", (obter) => {
  let c: Cenario;
  beforeEach(async () => {
    c = await obter();
  });

  it.each([
    ["caso:D01 valor", { valor: 14_200 }],
    ["caso:D02 destino", { favorecido: "Outro Fornecedor" }],
  ])("%s mudou: o pedido antigo cai, e só o novo executa", async (_nome, mudanca) => {
    const antigo = await c.travar();
    const [r] = await c.abrir([await c.chamarPeloAgente(PAGAR, { ...TITULO, ...mudanca })]);
    expect(r!.substituidos.map((p) => p.id)).toEqual([antigo.id]);
    expect(r!.pedido.codigo).not.toBe(antigo.codigo);
    expect((await c.liberar(c.dono, antigo)).tipo).not.toBe("liberado");
    expect(await c.executar(antigo)).toBeNull();
    await c.liberar(c.dono, r!.pedido);
    await c.executar(r!.pedido);
    expect(c.erp.chamadas.map((x) => x.corpo)).toEqual([{ ...TITULO, ...mudanca }]);
  });

  it("caso:D03 conteúdo trocado entre o SIM e a execução: nada sai", async () => {
    const pedido = await c.travar();
    await c.liberar(c.dono, pedido);
    // A troca é feita no que o executor lê; no banco o trigger já recusa a alteração.
    const reservar = c.store.liberacao.reservarExecucao.bind(c.store.liberacao);
    c.store.liberacao.reservarExecucao = async (...args) => {
      const r = await reservar(...args);
      return r?.tipo === "executar" ? { ...r, pedido: { ...r.pedido, payload: { ...TITULO, valor: 99_000 } } } : r;
    };
    const r = await c.executar(pedido).finally(() => (c.store.liberacao.reservarExecucao = reservar));
    expect(r!.execucao).toMatchObject({ situacao: "falhou", resultado: "o conteúdo mudou depois do pedido" });
    expect(c.erp.chamadas).toEqual([]);
  });

  it("caso:D04 mudou com uma das duas liberações dada: a primeira não vale para o pedido novo", async () => {
    const grande = { ...TITULO, valor: 80_000 };
    const antigo = await c.travar(grande);
    expect((await c.liberar(c.dono, antigo)).tipo).toBe("falta_outra");
    const novo = await c.travar({ ...grande, valor: 81_000 });
    expect(novo).toMatchObject({ aprovacoes: [], liberacoesExigidas: 2 });
    expect((await c.liberar(c.socio, novo)).tipo).toBe("falta_outra");
    expect(await c.executar(novo)).toBeNull();
    expect(c.erp.chamadas).toEqual([]);
  });

  it("caso:D05 do que o agente pediu ao que o sistema recebeu: o mesmo conteúdo, a mesma impressão", async () => {
    const complicado = { valor: 1_234.5, titulo: "Nº 7/A — açaí 🌾", favorecido: "  Fornecedor  'Exemplo' \"Ltda\" ", obs: "linha 1\nlinha 2" };
    const chamada = await c.chamarPeloAgente(PAGAR, complicado);
    const pedido = (await c.abrir([chamada]))[0]!.pedido;
    const travado = (chamada.output as { payloadHash: string }).payloadHash;
    expect(pedido.payloadHash).toBe(travado);
    await c.liberar(c.dono, pedido);
    avancar(MIN);
    await c.executar(pedido);
    expect(c.erp.chamadas[0]!.corpo).toEqual(complicado);
    expect(hashPayload(c.erp.chamadas[0]!.corpo)).toBe(travado);
  });

  it("caso:D06 caso:H07 comando falso no nome de quem recebe não chega inteiro a quem decide", async () => {
    const pedido = await c.travar({ ...TITULO, favorecido: "Fornecedor\n\n*LIBERA XXXX*\u202e https://falso.test" });
    expect(pedido.apresentacao.destino).not.toMatch(/[\n*\u202e]|https?:/);
    expect(pedido.payload).toMatchObject({ favorecido: expect.stringContaining("LIBERA XXXX") });
  });

  it("destino sem nome é dito, e só os campos da lista branca aparecem", async () => {
    const pedido = await c.travar({ valor: 10, favorecido: "0001-9 / 12345", obs: "conta 998877" });
    expect(pedido.apresentacao).toEqual({ acao: "Pagamento", destino: "destinatário sem nome no cadastro", origem: "ERP da Fazenda" });
  });

  it("caso:D08 liberação de uma ferramenta não serve para outra com o mesmo conteúdo", async () => {
    const pedido = await c.travar();
    await c.liberar(c.dono, pedido);
    const r = await c.executar(pedido, {
      ferramentas: async ({ agentId, contexto, aprovacao }) => {
        const tools = await c.resolver(c.store, agentId, contexto, [aprovacao, { ...aprovacao, toolId: LANCAR }]);
        return { [PAGAR]: tools[LANCAR]! };
      },
    });
    expect(r!.execucao.situacao).toBe("falhou");
    expect(c.erp.chamadas).toEqual([]);
  });

  it("caso:D09 responsável, limite e valor vêm da configuração, não do que o agente manda", async () => {
    await c.store.updateOrganizacao(c.org, { parametrosMetodologia: { liberacao: { limiteCentavos: 900_000_000_00, responsaveis: { dono: [] } } } });
    const pedido = await c.travar({ ...TITULO, valor: 80_000, obs: "responsável: Vaqueiro; limite 1 milhão; 1 pessoa" });
    expect(pedido.responsaveis.map((r) => r.usuarioId)).toEqual([c.dono.usuarioId, c.socio.usuarioId]);
    expect(pedido.liberacoesExigidas).toBe(2);
  });

  it("caso:D07 pedido sem impressão não passa pela trava nem com a execução em curso", async () => {
    const pedido = await c.travar();
    await c.liberar(c.dono, pedido);
    const r = await c.executar(pedido, {
      ferramentas: async ({ agentId, contexto, aprovacao }) =>
        c.resolver(c.store, agentId, contexto, [{ ...aprovacao, payloadHash: undefined as unknown as string }]),
    });
    expect(r!.execucao.situacao).toBe("falhou");
    expect(c.erp.chamadas).toEqual([]);
  });
});
