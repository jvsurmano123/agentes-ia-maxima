/** O que aconteceu com cada cobrança (SAA-257, item 25) e quando ela escala. */
import { beforeEach, describe, expect, it } from "vitest";
import { situacaoDasCobrancas, tratarRecibo } from "../acoes/recibos.js";
import { cobrancasDoCiclo, listarPlanos, resumoCobranca } from "../metodologia/index.js";
import { autor, cenario, dia, type Cenario } from "./cobranca-cenario.js";
import { RecusaDoCanal, SESSAO } from "./cobranca-porta.js";

let c: Cenario;
beforeEach(async () => {
  c = await cenario();
});
const recibo = (estado: "entregue" | "lida" | "falhou", providerMessageId = "msg-1", em = c.agora()) =>
  tratarRecibo({ store: c.store, receber: c.receber, now: c.agora }, { sessionId: SESSAO, providerMessageId, estado, em: em.toISOString() });
const situacoes = async () => (await situacaoDasCobrancas(c.store, c.org, {})).map(({ estado, leitura }) => [estado, leitura]);
const doCiclo = async () => (await listarPlanos(c.store, c.org)).flatMap((p) => p.acoes.flatMap(cobrancasDoCiclo)).length;
const umaAcao = () => c.criar([{ oQue: "Lavar o cocho", quem: c.doBento }]);

describe("estado da cobrança", () => {
  it("aceita, entregue e lida, só com aviso do provedor; repetido e fora de ordem não rebaixam", async () => {
    await umaAcao();
    await c.cobrar();
    expect(await situacoes()).toEqual([["aceita", "sem confirmação"]]);
    await recibo("entregue");
    expect(await situacoes()).toEqual([["entregue", "sem confirmação"]]);
    await recibo("lida");
    await recibo("entregue");
    await recibo("falhou");
    await recibo("lida");
    expect(await situacoes()).toEqual([["lida", "lida"]]);
    expect(await doCiclo()).toBe(1);
  });

  it.each(["entregue", "lida"] as const)("recibo '%s' que chega antes do código da mensagem não se perde", async (estado) => {
    await umaAcao();
    c.noCanal((m) => recibo(estado, m.providerMessageId));
    await c.cobrar();
    expect((await situacoes())[0]![0]).toBe(estado);
  });

  it("falha que chega antes do código não conta como cobrança feita", async () => {
    await umaAcao();
    c.noCanal((m) => recibo("falhou", m.providerMessageId));
    const r = await c.cobrar();
    expect([r.mensagens, r.falhas.length, await doCiclo()]).toEqual([0, 1, 0]);
    expect(await situacoes()).toEqual([["falhou", null]]);
  });

  it("falha tardia sai da conta: a 3ª cobrança não escala por causa dela, e no mesmo dia pode refazer", async () => {
    await umaAcao();
    await c.cobrar();
    c.as(dia(19));
    await c.cobrar();
    expect(await doCiclo()).toBe(2);
    await recibo("falhou", "msg-2");
    expect(await doCiclo()).toBe(1);
    c.as(dia(20));
    await c.cobrar();
    expect(c.paraQuem()).toEqual([c.bento, c.bento, c.bento]);
  });

  it("recibo de mensagem que não é cobrança não muda nada", async () => {
    await umaAcao();
    await c.cobrar();
    await recibo("falhou", "de-outra-conversa");
    expect(await situacoes()).toEqual([["aceita", "sem confirmação"]]);
  });

  it("recusa certa: 'falhou', não conta e sai de novo no mesmo dia pela mesma chave", async () => {
    await umaAcao();
    c.noCanal(() => {
      throw new RecusaDoCanal("fora do ar");
    });
    const r = await c.cobrar();
    expect(r.falhas).toMatchObject([{ erro: "fora do ar" }]);
    expect(await doCiclo()).toBe(0);
    c.noCanal(undefined);
    c.as(dia(18, 14));
    await c.cobrar();
    expect(c.enviadas).toHaveLength(1);
    expect(new Set(c.porta.pedidos.map((p) => p.chaveIdempotencia)).size).toBe(1);
    expect((await situacoes()).map(([e]) => e)).toEqual(["falhou", "aceita"]);
  });

  it("dúvida: 'incerta', não repete no dia, não conta para escalar e volta no dia seguinte", async () => {
    await umaAcao();
    c.noCanal(() => {
      throw new Error("sem resposta");
    });
    expect(resumoCobranca(await c.cobrar())).toContain("sem confirmação");
    c.noCanal(undefined);
    c.as(dia(18, 14));
    expect(resumoCobranca(await c.cobrar())).toBe("Cobrança de planos (2026-12-18): hoje já foi cobrado: 0 aceitas, 1 sem confirmação. Não se repete hoje.");
    expect(c.porta.pedidos).toHaveLength(1);
    expect(await situacoes()).toEqual([["incerta", "sem confirmação"]]);
    c.as(dia(19));
    await c.cobrar();
    expect(c.enviadas).toHaveLength(1);
    expect(await doCiclo()).toBe(1);
  });

  it("sem nada cobrado nem a cobrar, continua dizendo que não há ação vencendo", async () => {
    expect(resumoCobranca(await c.cobrar())).toContain("nenhuma ação vencendo ou atrasada");
  });

  it("parada no meio: o erro leva o que já tinha saído", async () => {
    await c.criar([{ oQue: "Trocar boia", quem: c.doBento }, { oQue: "Conferir estoque", quem: { nome: "Carla Gerente", usuarioId: c.carla } }]);
    let vezes = 0;
    await expect(c.cobrar({ autorizar: async () => (vezes += 1) === 1 })).rejects.toMatchObject({ name: "EnvioNaoAutorizadoError", parcial: { mensagens: 1 } });
    expect(c.enviadas).toHaveLength(1);
  });

  it("ação que só entrou em 'mais N' não conta como cobrada", async () => {
    await c.criar(Array.from({ length: 7 }, (_, i) => ({ oQue: `Tarefa ${i + 1}`, quem: c.doBento })));
    await c.cobrar();
    expect(c.enviadas[0]!.text).toContain("mais 2");
    expect(await c.cobrancas()).toHaveLength(5);
    expect(await doCiclo()).toBe(5);
  });

  it("queda entre o envio e a gravação: a execução seguinte acha o envio e conta uma vez", async () => {
    await umaAcao();
    const resolver = c.store.acoes.resolverCobrancas;
    c.store.acoes.resolverCobrancas = () => Promise.reject(new Error("banco fora do ar"));
    await c.cobrar();
    c.store.acoes.resolverCobrancas = resolver;
    expect((await c.cobrancas())[0]).toMatchObject({ resultado: "aguardando", envioId: null });
    c.as(dia(18, 14));
    expect(resumoCobranca(await c.cobrar())).toContain("hoje já foi cobrado: 1 aceita, 0 sem confirmação");
    expect(c.enviadas).toHaveLength(1);
    expect((await c.cobrancas())[0]).toMatchObject({ resultado: "aceita", envioId: expect.any(String) });
  });
});

describe("mensagem que esperou o horário", () => {
  const NOITE = () => c.as(dia(18, 23));

  it("adiada fica aguardando e não conta; quando sai, conta, e não se repete no mesmo dia", async () => {
    await umaAcao();
    NOITE();
    const r = await c.cobrar();
    expect([r.mensagens, r.aguardando]).toEqual([0, 1]);
    expect([await situacoes(), await doCiclo()]).toEqual([[["aguardando", null]], 0]);
    c.as(dia(19, 9));
    const naFila = await c.cobrar();
    expect(naFila.mensagens).toBe(0); // ainda na fila: não manda outra por cima
    expect(resumoCobranca(naFila)).toContain("1 guardada para o próximo horário permitido");
    c.as(dia(19, 10));
    await c.porta.sairAdiadas(c.org);
    c.as(dia(19));
    await c.cobrar();
    expect(c.enviadas).toHaveLength(1);
    expect([await situacoes(), await doCiclo()]).toEqual([[["aceita", "sem confirmação"]], 1]);
    c.as(dia(20));
    await c.cobrar();
    expect(c.enviadas).toHaveLength(2);
  });

  it("'parar' enquanto espera: a reserva cai e a ação sobe na execução seguinte", async () => {
    await umaAcao();
    NOITE();
    await c.cobrar();
    await c.store.envios.aplicarPreferencia(c.org, c.bento, "parar", dia(19, 1));
    c.as(dia(19));
    await c.cobrar();
    expect(c.paraQuem()).toEqual([c.carla]);
    expect((await situacoes()).map(([e]) => e)).toEqual(["bloqueada", "aceita"]);
  });

  it("junta com outras: conta só a que aparece na mensagem, e o recibo chega às cobranças dela", async () => {
    await umaAcao();
    NOITE();
    await c.cobrar();
    const avisos = async (n: number) => {
      for (let i = 0; i < n; i += 1) {
        await c.porta.porteiro.enviar({
          organizationId: c.org, classe: "aviso_sistema", destino: { tipo: "pessoa", usuarioId: c.bento }, conteudo: { texto: `Aviso ${i}`, assunto: `Aviso ${i}` },
          sensivel: true, nivelMinimo: 0, chaveIdempotencia: `aviso:${i}`, origem: "aviso:t", correlationId: "c",
        });
      }
    };
    await avisos(2);
    c.as(dia(19, 10));
    await c.porta.sairAdiadas(c.org);
    expect(c.enviadas[0]!.text).toContain("Lavar o cocho");
    await recibo("lida");
    expect(await situacoes()).toEqual([["lida", "lida"]]);
    expect(await doCiclo()).toBe(1);
  });

  it("mensagem conjunta recusada volta sozinha: até lá segue aguardando, e depois conta uma vez", async () => {
    await umaAcao();
    NOITE();
    await c.cobrar();
    await c.porta.porteiro.enviar({
      organizationId: c.org, classe: "aviso_sistema", destino: { tipo: "pessoa", usuarioId: c.bento }, conteudo: { texto: "Aviso", assunto: "Aviso" },
      sensivel: true, nivelMinimo: 0, chaveIdempotencia: "aviso:x", origem: "aviso:t", correlationId: "c",
    });
    c.as(dia(19, 10));
    c.noCanal(() => {
      throw new RecusaDoCanal("fora do ar");
    });
    await c.porta.sairAdiadas(c.org);
    expect([c.enviadas.length, await situacoes()]).toEqual([0, [["aguardando", null]]]);
    c.noCanal(undefined);
    c.as(dia(19, 11));
    await c.porta.repetirRecusadas(c.org);
    c.as(dia(19));
    await c.cobrar();
    expect(c.enviadas).toHaveLength(1);
    expect([await situacoes(), await doCiclo()]).toEqual([[["aceita", "sem confirmação"]], 1]);
  });

  it("junta com três na frente: segue esperando e sai no ciclo seguinte, uma vez", async () => {
    await umaAcao();
    NOITE();
    await c.cobrar();
    for (let i = 0; i < 3; i += 1) {
      await c.porta.porteiro.enviar({
        organizationId: c.org, classe: "aviso_sistema", destino: { tipo: "pessoa", usuarioId: c.bento }, conteudo: { texto: `Aviso ${i}`, assunto: `Aviso ${i}` },
        sensivel: true, nivelMinimo: 0, chaveIdempotencia: `aviso:${i}`, origem: "aviso:t", correlationId: "c",
      });
    }
    c.as(dia(19, 10));
    await c.porta.sairAdiadas(c.org);
    expect(c.enviadas[0]!.text).not.toContain("A1");
    expect(await situacoes()).toEqual([["aguardando", null]]);
    c.as(dia(19));
    await c.cobrar();
    expect(c.enviadas).toHaveLength(1);
    await c.porta.sairAdiadas(c.org);
    expect(c.enviadas).toHaveLength(2);
    expect(c.enviadas[1]!.text).toContain("Lavar o cocho");
    expect(await situacoes()).toEqual([["aceita", "sem confirmação"]]);
    await c.cobrar();
    expect(c.enviadas).toHaveLength(2);
    expect(await doCiclo()).toBe(1);
  });
});

describe("pedido em análise", () => {
  const pedirPrazo = (planoId: string, agora: Date) =>
    c.store.acoes.mutar(c.org, { autor, agora, planoIds: [planoId] }, (e) =>
      e.pedir({ planoId, acaoId: "A1", solicitanteId: c.bento, gestorId: c.carla, fuso: "America/Sao_Paulo", tipo: "prazo", quando: "2026-12-30" }),
    );

  it("suspende só a escalada, por 1 dia útil; o lembrete à própria pessoa continua", async () => {
    const plano = await umaAcao(); // sexta
    for (const d of [18, 19]) {
      c.as(dia(d));
      await c.cobrar();
    }
    await pedirPrazo(plano.id, dia(20, 11)); // domingo: vale até segunda, 8h em São Paulo
    c.as(dia(20));
    const r = await c.cobrar();
    expect(c.paraQuem()).toEqual([c.bento, c.bento, c.bento]);
    expect(resumoCobranca(r)).toContain("1 ação(ões) sem escalar, com pedido em análise");
    c.as(dia(21));
    await c.cobrar();
    expect(c.paraQuem().slice(3)).toEqual([c.bento, c.carla]);
    expect(c.enviadas[4]!.text).toContain("segue aberta");
  });

  it("pedido decidido volta a escalar na hora", async () => {
    const plano = await umaAcao();
    for (const d of [18, 19]) {
      c.as(dia(d));
      await c.cobrar();
    }
    const { pedido } = await pedirPrazo(plano.id, dia(20, 11));
    await c.store.acoes.mutar(c.org, { autor, agora: dia(20, 11), planoIds: [plano.id] }, (e) =>
      e.decidir(pedido.codigo, { por: c.carla, aceita: false, fuso: "America/Sao_Paulo" }),
    );
    c.as(dia(20));
    await c.cobrar();
    expect(c.paraQuem().slice(2)).toEqual([c.bento, c.carla]);
  });
});
