/** Valor e duas pessoas, da concessão até a execução (casos F e M03). */
import { beforeEach, expect, it } from "vitest";
import { avancar, contrato, HORA, PAGAR, ref, TITULO, type Cenario } from "./execucao-harness.js";

contrato("Valor e duas pessoas", (obter) => {
  let c: Cenario;
  beforeEach(async () => {
    c = await obter();
  });
  const pagar = (valor: unknown, campos = {}) => c.travar({ ...TITULO, valor }, campos);

  it("caso:F03 caso:F04 R$ 50.000,00 pede uma pessoa; um centavo a mais, duas", async () => {
    expect((await pagar(50_000)).liberacoesExigidas).toBe(1);
    expect((await c.travar({ ...TITULO, titulo: "B", valor: 50_000.01 })).liberacoesExigidas).toBe(2);
  });

  it("caso:F05 o valor vira centavos inteiros, sem arredondar para baixo", async () =>
    expect((await pagar(49_999.99)).valor).toEqual({ situacao: "legivel", centavos: 4_999_999 }));

  it("caso:F13 concessão antiga, sem dizer onde está o valor: duas pessoas", async () => {
    const { liberacao: _, ...antiga } = c.concessao.config as Record<string, unknown>;
    await c.store.updateConcessao(c.org, c.concessao.id, { config: antiga });
    const pedido = await pagar(10);
    expect(pedido).toMatchObject({ valor: { situacao: "ilegivel" }, liberacoesExigidas: 2, referencia: null });
    expect(pedido.responsaveis.map((r) => r.usuarioId)).toEqual([c.dono.usuarioId, c.socio.usuarioId]);
  });

  it("caso:F01 caso:M03 quem pediu e é o responsável conta uma vez, mesmo repetindo", async () => {
    const pedido = await pagar(80_000, { contexto: c.contexto(c.dono) });
    expect((await c.liberar(c.dono, pedido)).tipo).toBe("falta_outra");
    expect((await c.liberar(c.dono, pedido)).tipo).toBe("falta_outra");
    expect(await c.executar(pedido)).toBeNull();
    expect((await c.liberar(c.socio, pedido)).tipo).toBe("liberado");
    await c.executar(pedido);
    expect(c.erp.chamadas).toHaveLength(1);
  });

  it("caso:F12 abaixo do limite, quem pediu e é o responsável libera sozinho", async () => {
    const pedido = await pagar(100, { contexto: c.contexto(c.dono) });
    expect((await c.liberar(c.dono, pedido)).tipo).toBe("liberado");
    expect((await c.executar(pedido))!.execucao.situacao).toBe("concluido");
  });

  it("caso:F02 a mesma pessoa em dois papéis entra uma vez e não completa sozinha", async () => {
    await c.configurar({ responsaveis: { dono: [ref(c.dono)], segunda_pessoa: [ref(c.dono), ref(c.socio)], equipe_maxima: [ref(c.consultor)] } });
    const pedido = await pagar(80_000);
    expect(pedido.responsaveis.map((r) => r.usuarioId)).toEqual([c.dono.usuarioId, c.socio.usuarioId]);
  });

  it("caso:F06 uma libera e a outra nega: nada executa", async () => {
    const pedido = await pagar(80_000);
    await c.liberar(c.dono, pedido);
    await c.store.liberacao.negar({ pessoa: ref(c.socio), telefone: c.socio.telefone, codigo: pedido.codigo });
    expect(await c.executar(pedido)).toBeNull();
    expect(c.erp.chamadas).toEqual([]);
  });

  it("caso:F07 a segunda não responde em 12 h: a primeira sozinha não executa", async () => {
    const pedido = await pagar(80_000);
    await c.liberar(c.dono, pedido);
    avancar(12 * HORA);
    expect((await c.store.liberacao.trabalhoDoRelogio(c.org)).filter((t) => t.tipo === "executar")).toEqual([]);
    expect(await c.executar(pedido)).toBeNull();
    expect(c.erp.chamadas).toEqual([]);
  });

  it("caso:F08 os dois SIM juntos, com cada instância tentando executar: um disparo", async () => {
    const pedido = await pagar(80_000);
    await Promise.all([c.liberar(c.dono, pedido), c.liberar(c.socio, pedido)]);
    await Promise.all([c.executor(c.store), c.executor(c.outraInstancia)].map((e) => e.executar(c.org, pedido.id)));
    expect(c.erp.chamadas).toHaveLength(1);
  });

  it("caso:F09 caso:F10 caso:F11 B2B: um da fazenda e um da Máxima, também acima do limite", async () => {
    const [aberta] = await c.abrir([await c.chamarPeloAgente(PAGAR, { ...TITULO, valor: 80_000 })], { duplaAprovacao: true });
    const { pedido } = aberta!;
    expect(pedido).toMatchObject({ motivo: "dupla_aprovacao_b2b", liberacoesExigidas: 2 });
    expect(pedido.responsaveis.map((r) => r.usuarioId)).toEqual([c.dono.usuarioId, c.consultor.usuarioId]);
    expect((await c.liberar(c.dono, pedido)).tipo).toBe("falta_outra");
    expect((await c.liberar(c.socio, pedido)).tipo).not.toBe("liberado");
    expect(await c.executar(pedido)).toBeNull();
    expect((await c.liberar(c.consultor, pedido)).tipo).toBe("liberado");
    expect((await c.executar(pedido))!.execucao.situacao).toBe("concluido");
    expect(c.erp.chamadas).toHaveLength(1);
  });
});
