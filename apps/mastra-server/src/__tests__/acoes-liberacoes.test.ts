/** Liberações, confirmações e ações na mesma lista (SAA-257, itens 19 e 09). O relógio do Pedido é injetado. */
import { randomUUID } from "node:crypto";
import { beforeEach, expect, it } from "vitest";
import { AGORA, cenario, depois, jpeg, type Cenario, type Pessoa } from "./acoes-cenario.js";
import { emCadaStore } from "./autorizacao-harness.js";

let relogio: Date;
const ref = (p: Pessoa) => ({ organizationId: p.organizationId, usuarioId: p.usuarioId });

emCadaStore("pendências com liberação", (novoAmbiente) => {
  let c: Cenario;
  let operador: Pessoa;
  let conferente: Pessoa;

  const mudar = async (org: string, campos: object) => {
    const autoria = { operador: operador.usuarioId, organizacaoDoOperador: c.maxima, justificativa: "preparo do teste" };
    const { id } = await c.store.liberacao.proporMudanca(org, { ...campos, ...autoria } as Parameters<typeof c.store.liberacao.proporMudanca>[1]);
    const r = await c.store.liberacao.confirmarMudanca(org, id, ref(conferente));
    if (!r.ok) throw new Error("preparo recusado");
    return r;
  };
  const provar = async (p: Pessoa) => {
    const r = await mudar(p.organizationId, { tipo: "telefone", usuarioId: p.usuarioId, telefoneNovo: p.telefone });
    expect(await c.store.liberacao.provarPosse({ telefone: p.telefone, codigo: r.codigoDePosse! })).not.toBeNull();
  };
  const abrir = async (valor = 12_400) =>
    (
      await c.store.liberacao.abrirPedido(c.org, {
        workflowRunId: randomUUID(),
        agentId: "agente-teste",
        motivo: "acao_irreversivel_hitl",
        acaoIrreversivel: "pagamento_bancario",
        resumo: "Pagar título de teste",
        ferramenta: "pagar_titulo",
        payload: { valor, titulo: randomUUID() },
        campoValor: "valor",
        referencia: randomUUID(),
        auditorDivergiu: false,
        responsaveis: [{ ...ref(c.rui), fase: "cliente", nivelMinimo: 2, superior: false }],
        apresentacao: { acao: "Pagar título", destino: "Fornecedor Exemplo" },
        solicitante: ref(c.dudu),
        origem: "privado",
      })
    ).pedido;

  beforeEach(async () => {
    relogio = new Date(AGORA.getTime() - 48 * 3_600_000);
    c = await cenario(...(await novoAmbiente()).stores);
    [operador, conferente] = [await c.pessoa("Operador Um", 4, c.maxima), await c.pessoa("Operador Dois", 4, c.maxima)];
    for (const p of [operador, conferente]) {
      await c.store.createCarteira(c.maxima, { usuarioId: p.usuarioId, targetOrganizationId: c.org, nivelPermissao: 4 });
    }
    c.rui = await c.pessoa("Dona Exemplo", 4);
    for (const p of [c.rui, conferente]) await provar(p);
    relogio = new Date(AGORA.getTime() - 3_600_000);
    await mudar(c.org, { tipo: "configuracao", configuracao: { responsaveis: { dono: [ref(c.rui)], equipe_maxima: [ref(conferente)] } } });
    expect(await c.store.liberacao.definirChave(c.org, { ligada: true, operador: ref(operador) })).toMatchObject({ ok: true });
    relogio = AGORA;
  });

  it("os três tipos separados, só de quem responde, e o filtro mostra um", async () => {
    const pedido = await abrir();
    const [a] = await c.plano({ de: c.rui, prova: "foto" });
    await c.cobrar(c.rui, a!.ref);
    await c.foto(c.rui, jpeg("x"));
    const lista = (await c.manda(c.rui, "pendências"))!;
    expect(lista).toContain("(3)");
    expect(lista).toContain(`Responda *LIBERA ${pedido.codigo}*`);
    expect(["*Liberar*", "*Confirmar*", "*Fazer*"].map((t) => lista.indexOf(t)).every((n, i, v) => n >= 0 && (i === 0 || n > v[i - 1]!))).toBe(true);
    // A outra instância lê a mesma lista.
    expect(await c.manda(c.rui, "pendências", { em: c.outra })).toBe(lista);
    const so = (await c.manda(c.rui, "pendências liberar"))!;
    expect(so).toContain(pedido.codigo);
    expect(so).not.toContain("A1");
    for (const p of [c.dudu, c.carla]) expect(await c.manda(p, "pendências")).not.toContain(pedido.codigo);
    expect(await c.manda(c.rui, "pendências", { isGroup: true })).not.toContain(pedido.codigo);
  });

  it("`1` responde só à pergunta aberta e nunca libera", async () => {
    const pedido = await abrir();
    expect(await c.manda(c.rui, "1")).toBeNull();
    const [a] = await c.plano({ de: c.rui, prova: "foto" });
    await c.cobrar(c.rui, a!.ref);
    await c.foto(c.rui, jpeg("x"));
    expect(await c.manda(c.rui, "1", { agora: depois(2) })).toContain("concluída");
    expect((await c.store.liberacao.obterPedido(c.org, pedido.id))!.pedido.status).toBe("aberta");
  });

  it("muitas de cada tipo cabem numa mensagem, com o que falta contado", async () => {
    for (let i = 0; i < 5; i += 1) await abrir(1000 + i);
    await c.plano(...Array.from({ length: 5 }, () => ({ de: c.rui, oQue: "Conferir o estoque de sal mineral do retiro ".repeat(3) })));
    const lista = (await c.manda(c.rui, "pendências"))!;
    expect(lista.match(/e mais 2/g)).toHaveLength(2);
    expect(lista.length).toBeLessThanOrEqual(1200);
  });
}, { now: () => relogio });
