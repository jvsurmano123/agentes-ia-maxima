/** A resposta à cobrança cai na ação certa (SAA-257, item 26). */
import type { InboundChannelMessage } from "@maxima/shared-types";
import { beforeEach, describe, expect, it } from "vitest";
import { situacaoDasCobrancas } from "../acoes/recibos.js";
import { acoesDaCitacao, contextoDaResposta, lerRespostaDeCobranca, marcarRespondida } from "../acoes/resposta.js";
import { lerContexto } from "../acoes/pendencias.js";
import type { EntradaDaConversa } from "../conversa/contrato.js";
import { atualizarAcao, listarPlanos } from "../metodologia/index.js";
import { emCadaStore } from "./autorizacao-harness.js";
import { autor, cenario, dia, now, type Cenario } from "./cobranca-cenario.js";
import { SESSAO } from "./cobranca-porta.js";

emCadaStore("resposta à cobrança", (novoAmbiente) => {
  let c: Cenario;
  let sequencia = 0;
  beforeEach(async () => {
    c = await cenario((await novoAmbiente()).stores[0]);
  });
  const criar = (n: number) => c.criar(Array.from({ length: n }, (_, i) => ({ oQue: `Tarefa ${i + 1}`, quem: c.doBento })));
  const entrada = (text: string, extra: Partial<InboundChannelMessage> & { de?: string; citando?: string } = {}): EntradaDaConversa => {
    const { de = c.bento, citando, ...msg } = extra;
    return {
      msg: {
        messageId: `in-${++sequencia}`, sessionId: SESSAO, riskProfile: "internal", chatId: "x@c.us", isGroup: false, senderPhone: "5500000000003", text, mentionsBot: false,
        isReplyToBot: false, timestamp: c.agora().toISOString(), ...(citando ? { quoted: { messageId: citando, kind: "text" as const } } : {}), ...msg,
      },
      pessoa: { usuarioId: de, organizationId: c.org, nome: "Bento Vaqueiro", telefone: "5500000000003", nivel: 1 },
      organizationId: c.org, correlationId: "c", agora: c.agora(),
    };
  };
  const ler = (...a: Parameters<typeof entrada>) => lerRespostaDeCobranca(c.store, entrada(...a));
  const respondidas = async () => (await situacaoDasCobrancas(c.store, c.org, {})).filter((s) => s.estado === "respondida").map((s) => s.cobranca.acaoId);
  const abertas = () => c.store.acoes.interacoesAbertas(c.org, c.bento, c.agora());

  describe("de qual ação é a resposta", () => {
    it("código no meio do texto vence a citação e marca só aquela, sem concluir", async () => {
      await criar(3);
      await c.cobrar();
      const r = await ler("a a2 eu terminei ontem", { citando: "msg-1" });
      expect(r).toMatchObject({ tipo: "acao", como: "codigo", acao: { codigo: 2, acaoId: "A2", descricao: "Tarefa 2" }, original: null });
      expect(await respondidas()).toEqual(["A2"]);
      expect((await listarPlanos(c.store, c.org))[0]!.acoes.map((a) => a.status)).toEqual(["aberta", "aberta", "aberta"]);
    });

    it("código de ação de outra pessoa ou inexistente não cai na única ação cobrada", async () => {
      await c.criar([{ oQue: "Tarefa da Carla", quem: { nome: "Carla Gerente", usuarioId: c.carla } }, { oQue: "Tarefa do Bento", quem: c.doBento }]);
      await c.cobrar();
      for (const texto of ["fiz a A1", "fiz a A99", "fiz a A2 e a A1"]) expect(await ler(texto)).toEqual({ tipo: "nenhuma" });
      expect(await respondidas()).toEqual([]);
    });

    it("citação acha a cobrança daquela mensagem, mesmo com outra ação cobrada depois", async () => {
      await criar(1);
      await c.cobrar();
      c.as(dia(18, 14));
      await c.criar([{ oQue: "Outra tarefa", quem: c.doBento }]);
      await c.cobrar();
      expect(c.enviadas).toHaveLength(2);
      expect(await ler("pronto", { citando: "msg-2" })).toMatchObject({ tipo: "acao", como: "citacao", acao: { descricao: "Outra tarefa" } });
      expect(await ler("esse não deu", { citando: "msg-1" })).toMatchObject({ tipo: "acao", como: "citacao", acao: { descricao: "Tarefa 1" } });
    });

    it("citação de mensagem que não é cobrança, ou de outro número, não é resposta à cobrança", async () => {
      await criar(1);
      await c.cobrar();
      expect(await ler("ok", { citando: "conversa-antiga" })).toEqual({ tipo: "nenhuma" });
      expect(await ler("ok", { citando: "msg-1", sessionId: "outro-numero" })).toEqual({ tipo: "nenhuma" });
    });

    it("cita mensagem com várias: pergunta qual; o código fecha a pergunta e devolve o que ela tinha dito", async () => {
      await criar(3);
      await c.cobrar();
      const r = await ler("já fiz", { citando: "msg-1" });
      expect(r).toMatchObject({ tipo: "perguntar", resposta: { sigilosa: false, textos: [expect.stringContaining("A3 · Tarefa 3")] } });
      expect(await respondidas()).toEqual([]);
      const [pergunta] = await abertas();
      // Mesma forma que `atender.ts` lê; sem `mensagem`, o texto livre não vira prova da escolhida.
      expect(pergunta).toMatchObject({ tipo: "escolher_acao" });
      expect(lerContexto(pergunta!)).toEqual({ acoes: [1, 2, 3], correlationId: "c" });
      const escolha = await ler("a2");
      expect(escolha).toMatchObject({ tipo: "acao", como: "codigo", acao: { codigo: 2 }, original: { texto: "já fiz" } });
      if (escolha.tipo === "acao") expect(contextoDaResposta(escolha)).toMatch(/A2 .*segue aberta.*já fiz/);
      expect(await abertas()).toEqual([]);
      expect(await respondidas()).toEqual(["A2"]);
    });

    it("sem citar, com várias abertas: pergunta uma vez e não insiste; pergunta da pessoa segue para o agente", async () => {
      await criar(2);
      await c.cobrar();
      expect(await ler("qual o preço do boi hoje?")).toEqual({ tipo: "nenhuma" });
      expect((await ler("terminei")).tipo).toBe("perguntar");
      expect(await ler("bom dia")).toEqual({ tipo: "nenhuma" });
    });

    it("a mesma mensagem reenviada pelo canal não abre outra pergunta", async () => {
      await criar(2);
      await c.cobrar();
      const e = entrada("terminei", { citando: "msg-1" });
      await lerRespostaDeCobranca(c.store, e);
      const [primeira] = await abertas();
      await lerRespostaDeCobranca(c.store, e);
      expect(await abertas()).toEqual([primeira]);
    });

    it("única cobrada e aberta; concluída as outras, a dúvida acaba", async () => {
      const plano = await criar(2);
      await c.cobrar();
      await atualizarAcao(c.store, c.org, plano.id, "A1", { status: "concluida" }, autor, dia(18, 13));
      expect(await ler("tá feito")).toMatchObject({ tipo: "acao", como: "unica", acao: { acaoId: "A2" } });
      expect(await respondidas()).toEqual(["A2"]);
    });

    it("pergunta em aberto sobre uma ação decide antes da regra da única", async () => {
      const plano = await criar(2);
      await c.cobrar();
      await c.store.acoes.abrirInteracao(
        c.org,
        { usuarioId: c.bento, sessao: SESSAO, tipo: "aguardar_prova", contexto: { acao: { planoId: plano.id, acaoId: "A2", codigo: 2 } }, expiraEm: dia(18, 14) },
        c.agora(),
      );
      expect(await ler("segue a foto")).toMatchObject({ tipo: "acao", como: "interacao", acao: { acaoId: "A2" } });
    });

    it("superior responde pela ação que subiu a ele", async () => {
      await c.store.envios.aplicarPreferencia(c.org, c.bento, "parar", dia(17));
      await criar(1);
      await c.cobrar();
      expect(await ler("falei com ele, sai hoje", { de: c.carla, citando: "msg-1" })).toMatchObject({ tipo: "acao", acao: { acaoId: "A1" } });
      expect(await ler("não sei de nada", { de: c.otto })).toEqual({ tipo: "nenhuma" });
    });

    it("mensagem que esperou o horário também recebe resposta por citação", async () => {
      await criar(1);
      c.as(dia(18, 23));
      await c.cobrar();
      c.as(dia(19, 10));
      await c.porta.sairAdiadas(c.org);
      expect(await ler("feito", { citando: "msg-1" })).toMatchObject({ tipo: "acao", como: "citacao" });
      expect(await respondidas()).toEqual(["A1"]);
    });

    it("não vale em grupo, sem cadastro, sem cobrança nem para pessoa de outra Organização", async () => {
      await criar(1);
      expect(await ler("feito")).toEqual({ tipo: "nenhuma" });
      await c.cobrar();
      expect(await ler("feito", { isGroup: true })).toEqual({ tipo: "nenhuma" });
      expect(await lerRespostaDeCobranca(c.store, { ...entrada("feito"), pessoa: null })).toEqual({ tipo: "nenhuma" });
      const e = entrada("feito");
      const outra = (await c.store.createOrganizacao({ slug: "outra", nome: "Outra", tipo: "cliente" })).id;
      expect(await lerRespostaDeCobranca(c.store, { ...e, organizationId: outra })).toEqual({ tipo: "nenhuma" });
      expect(await respondidas()).toEqual([]);
    });

    it("citação para quem trata a prova: só as ações daquela mensagem e daquela pessoa", async () => {
      const plano = await criar(2);
      await c.cobrar();
      const citar = (usuarioId: string, citando?: string) => acoesDaCitacao({ store: c.store, now: c.agora }, c.org, usuarioId, entrada("", { citando }).msg);
      expect(await citar(c.bento, "msg-1")).toEqual([{ planoId: plano.id, acaoId: "A1" }, { planoId: plano.id, acaoId: "A2" }]);
      for (const nada of [await citar(c.bento), await citar(c.bento, "outra"), await citar(c.carla, "msg-1")]) expect(nada).toEqual([]);
    });

    it("comando que o servidor trata também marca a resposta, sem palpite; vale a primeira", async () => {
      await criar(2);
      await c.cobrar();
      for (const texto of ["pendências", "feito", "feito A9", "bom dia"]) await marcarRespondida(c.store, entrada(texto));
      expect(await respondidas()).toEqual([]);
      const primeira = entrada("feito A1");
      await marcarRespondida(c.store, primeira);
      await marcarRespondida(c.store, entrada("prazo A1 25/12"));
      expect(Object.fromEntries((await c.cobrancas()).map((x) => [x.acaoId, x.respostaMessageId]))).toEqual({ A1: primeira.msg.messageId, A2: null });
    });

    it("'feito' sozinho marca quando só uma foi cobrada; 'pendências' nunca marca", async () => {
      await criar(1);
      await c.cobrar();
      for (const texto of ["pendências", "bom dia"]) await marcarRespondida(c.store, entrada(texto));
      expect(await respondidas()).toEqual([]);
      await marcarRespondida(c.store, entrada("feito"));
      expect(await respondidas()).toEqual(["A1"]);
    });
  });
}, { now });
