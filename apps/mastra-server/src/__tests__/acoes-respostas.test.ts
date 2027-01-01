/** Resposta curta, prova solta, avisos e pedidos sem gestor: só vale o que a pessoa quis dizer, e o texto só diz o que houve (SAA-257). */
import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { legendaDaProva, numeroCombinado } from "../acoes/prova.js";
import { lerRespostaDeCobranca } from "../acoes/resposta.js";
import { reencaminharPedidos } from "../acoes/servico.js";
import { listarExcecoes } from "../metodologia/cobranca.js";
import { cenario, depois, jpeg, type Cenario } from "./acoes-cenario.js";
import { emCadaStore } from "./autorizacao-harness.js";

const EM_NUMERO = "pesagem em kg do lote: número";

emCadaStore("respostas nas ações", (novoAmbiente) => {
  let c: Cenario;
  beforeEach(async () => {
    const { stores } = await novoAmbiente();
    c = await cenario(...stores);
  });
  const situacao = async (a: { ref: { planoId: string; acaoId: string } } | undefined) => (await c.estado(a!.ref)).status;

  describe("prova em número", () => {
    it("número no meio de uma conversa não conclui: pergunta antes", async () => {
      const [a] = await c.plano({ prova: EM_NUMERO });
      for (const texto of ["só consigo terminar às 15h", "15h", "pesei 3 lotes e faltam 2", "42 cabeças"]) {
        await c.manda(c.dudu, "feito A1");
        expect(await c.manda(c.dudu, texto), texto).toContain("Isso é a prova da *A1*");
        expect(await situacao(a)).toBe("aberta");
      }
      expect(await c.provas(a!.ref)).toEqual([]);
    });

    it.each(["1.250,5 kg", "350", "350 quilos."])("%j conclui direto logo depois do pedido, e pergunta mais tarde", async (texto) => {
      const [a, b] = await c.plano({ prova: EM_NUMERO }, { prova: EM_NUMERO });
      await c.manda(c.dudu, "feito A1");
      expect(await c.manda(c.dudu, texto, { agora: depois(17) })).toContain("Isso é a prova da *A1*");
      expect(await situacao(a)).toBe("aberta");
      await c.manda(c.dudu, "feito A2");
      expect(await c.manda(c.dudu, texto, { agora: depois(15) })).toContain("*A2* concluída");
      expect(await situacao(b)).toBe("concluida");
    });
  });

  describe("resposta curta só vale para a última pergunta", () => {
    const perguntar = async () => {
      const [a] = await c.plano({ prova: "foto" });
      await c.cobrar(c.dudu, a!.ref);
      expect(await c.foto(c.dudu, jpeg("x"), "", { correlationId: "pergunta" })).toContain("Isso é a prova da *A1*");
      return a!;
    };

    it.each(["1", "sim"])("%j depois de 15 minutos pede o código; com ele, conclui", async (curta) => {
      const a = await perguntar();
      const tarde = { agora: depois(17) };
      expect(await c.manda(c.dudu, curta, tarde)).toContain("responda *SIM A1* ou *NÃO A1*");
      expect(await situacao(a)).toBe("aberta");
      expect(await c.manda(c.dudu, "SIM A1", tarde)).toContain("*A1* concluída");
    });

    it("o Max falou de outra coisa depois: `1` pede o código; se a última é a pergunta, vale", async () => {
      const a = await perguntar();
      await c.maxDisse(c.dudu, "antes", depois(0));
      await c.maxDisse(c.dudu, "pergunta", depois(1));
      await c.maxDisse(c.dudu, "outro assunto", depois(3));
      expect(await c.manda(c.dudu, "1", { agora: depois(4) })).toContain("preciso do código");
      expect(await situacao(a)).toBe("aberta");
      await c.foto(c.dudu, jpeg("y"), "", { correlationId: "de novo", agora: depois(5) });
      await c.maxDisse(c.dudu, "de novo", depois(5));
      expect(await c.manda(c.dudu, "1", { agora: depois(6) })).toContain("*A1* concluída");
    });

    it("mensagem que saiu pela porta também muda o assunto", async () => {
      const a = await perguntar();
      const pessoa = { id: c.dudu.usuarioId, organizationId: c.org };
      const { envio } = await c.store.envios.reservarEnvio(
        c.org,
        {
          chaveIdempotencia: randomUUID(), classe: "liberacao", origem: "liberacao:x", correlationId: "porta", destino: { tipo: "pessoa", id: pessoa.id }, pessoa,
          sensivel: false, nivelMinimo: 0, conteudo: { texto: "Pedido K7Q2" }, agora: depois(2), valeAte: depois(60),
        },
        () => ({ efetivo: true, decisao: { tipo: "enviar" } }),
      );
      await c.store.envios.iniciarEntrega(c.org, envio!.id, depois(2));
      await c.store.envios.concluirEntrega(c.org, envio!.id, { tipo: "aceita", sessao: "sessao", providerMessageId: "m" }, depois(2));
      expect(await c.manda(c.dudu, "1", { agora: depois(3) })).toContain("preciso do código");
      expect(await situacao(a)).toBe("aberta");
    });

    it("vale para o recado e para a escolha de pessoa, inclusive pelo nome", async () => {
      await c.store.acoes.abrirInteracao(c.org, { usuarioId: c.dudu.usuarioId, sessao: "s", tipo: "aviso", contexto: {}, expiraEm: depois(60) }, depois(1));
      expect(await c.manda(c.dudu, "sim", { agora: depois(20) })).toContain("*SIM AVISO*");
      expect(await c.manda(c.dudu, "sim", { agora: depois(10) })).toBe("aviso:confirmar");

      const [m1, m2] = [await c.pessoa("Maria Alves", 1), await c.pessoa("Maria Alves", 1)];
      await c.organograma(c.linha(m1, "Vaqueira"), c.linha(m2, "Tratorista"), c.linha(c.carla, "Gerente"));
      const [a] = await c.plano({ de: c.carla });
      const pergunta = await c.manda(c.carla, "passar A1 Maria");
      expect(await c.manda(c.carla, "1", { agora: depois(30) })).toContain("responda *A1*");
      expect(await c.manda(c.carla, "a vaqueira", { agora: depois(30) })).toBe(pergunta);
      expect((await c.estado(a!.ref)).quem.usuarioId).toBe(c.carla.usuarioId);
      expect(await c.manda(c.carla, "1", { agora: depois(31) })).toContain("agora é de Maria Alves");
    });

    it("`mostrar` e a resposta que não entendi oferecem o que vale a qualquer hora", async () => {
      await perguntar();
      for (const texto of ["mostrar", "7"]) {
        expect(await c.manda(c.dudu, texto)).toContain("*SIM A1*");
        expect(await c.manda(c.dudu, texto)).not.toContain("*1*");
      }
    });
  });

  describe("arquivo que o gestor não aceitou", () => {
    it("recusado ou em análise, volta com dúvida mesmo com o modelo fora do ar", async () => {
      const [a] = await c.plano({ prova: "foto" });
      c.deps.duvidaDoModelo = async () => true;
      expect(await c.foto(c.dudu, jpeg("igual"), "feito A1")).toContain("conferir");
      c.deps.duvidaDoModelo = async () => Promise.reject(new Error("fora do ar"));
      expect(await c.foto(c.dudu, jpeg("igual"), "feito A1")).toContain("conferir");
      const aberto = (await c.pedidos()).find((p) => p.status === "aberto")!;
      await c.manda(c.carla, `RECUSA P${aberto.codigo} não é essa`);
      expect(await c.foto(c.dudu, jpeg("igual"), "feito A1")).toContain("conferir");
      expect(await situacao(a)).toBe("aberta");
      expect((await c.provas(a!.ref)).map((p) => p.duvidas).sort()).toEqual([["modelo"], ["repetida"], ["repetida"]]);
      expect(c.avisos.at(-1)!.texto).toContain("já foi mandada antes");
      expect(await c.foto(c.dudu, jpeg("outra"), "feito A1")).toContain("concluída");
    });
  });

  describe("sem gestor", () => {
    const semGestor = () => c.organograma(c.linha(c.dudu, "Vaqueiro"), c.linha(c.carla, "Gerente"));

    it("sem equipe indicada: não diz que avisou, e o pedido aparece nas exceções com o código", async () => {
      await semGestor();
      const [a] = await c.plano({ oQue: "Lavar os bebedouros" });
      const r = (await c.manda(c.dudu, "prazo A1 28/12"))!;
      expect(r).toContain("Ainda não consegui avisar a equipe Máxima.");
      expect(r).not.toMatch(/já avisei/i);
      expect(c.avisos).toEqual([]);
      expect(await listarExcecoes(c, c.org)).toMatchObject([
        { acao: "P1 · A1 · Lavar os bebedouros", responsavel: "Dudu Lima", motivo: "pedido_sem_gestor", subiuPara: null, usuarioId: c.dudu.usuarioId },
      ]);
      await c.manda(c.consultor, "ACEITA P1", { organizationId: c.org });
      expect((await c.estado(a!.ref)).quando).toBe("2026-12-28");
      expect(await listarExcecoes(c, c.org)).toEqual([]);
    });

    it("com equipe indicada nas liberações: avisa cada pessoa dela, uma vez, e só então diz que avisou", async () => {
      await semGestor();
      const ler = c.store.liberacao.lerConfiguracao.bind(c.store.liberacao);
      c.store.liberacao.lerConfiguracao = async (org) => ({ ...(await ler(org)), responsaveis: { equipe_maxima: [{ organizationId: c.maxima, usuarioId: c.consultor.usuarioId }] } });
      await c.plano({});
      const messageId = randomUUID();
      for (let i = 0; i < 2; i += 1) expect(await c.manda(c.dudu, "prazo A1 28/12", { messageId })).toContain("Já avisei a equipe Máxima.");
      expect(c.avisos).toMatchObject([{ organizationId: c.org, usuarioId: c.consultor.usuarioId, organizacaoDaPessoa: c.maxima, assunto: "P1 sem gestor em Fazenda Exemplo" }]);
      expect(c.avisos[0]!.texto).toContain("*Fazenda Exemplo*");
      expect(c.avisos[0]!.texto).toContain("ACEITA P1");
    });
  });

  describe("gestor que saiu", () => {
    const quem = () => ({ organizationId: c.org, correlationId: "relogio", agora: depois(5) });

    it("o pedido vai ao superior, que é avisado uma vez e responde", async () => {
      const [a] = await c.plano({});
      await c.manda(c.dudu, "prazo A1 28/12");
      await reencaminharPedidos(c.deps, quem());
      expect((await c.pedidos())[0]!.gestorId).toBe(c.carla.usuarioId);
      await c.store.updateUsuario(c.org, c.carla.usuarioId, { ativo: false });
      await c.organograma(c.linha(c.dudu, "Vaqueiro", "Dono"), c.linha(c.rui, "Dono"));
      expect(await listarExcecoes(c, c.org)).toHaveLength(1);
      await reencaminharPedidos(c.deps, quem());
      await reencaminharPedidos(c.deps, quem());
      expect(c.avisos.map((x) => x.usuarioId)).toEqual([c.carla.usuarioId, c.rui.usuarioId]);
      expect(c.avisos[1]!.texto).toContain("*Pedido P1* de Dudu Lima");
      expect(await listarExcecoes(c, c.org)).toEqual([]);
      expect(await c.manda(c.rui, "ACEITA P1")).toContain("Pedido *P1* aceito");
      expect((await c.estado(a!.ref)).quando).toBe("2026-12-28");
    });

    it("sem superior, vira exceção, e a equipe Máxima responde", async () => {
      const [a] = await c.plano({});
      await c.manda(c.dudu, "prazo A1 28/12");
      await c.store.updateUsuario(c.org, c.carla.usuarioId, { ativo: false });
      expect(await c.manda(c.rui, "ACEITA P1")).toContain("Não achei pedido");
      expect((await c.pedidos())[0]).toMatchObject({ gestorId: null, status: "aberto" });
      expect(await listarExcecoes(c, c.org)).toMatchObject([{ motivo: "pedido_sem_gestor" }]);
      expect(await c.manda(c.consultor, "ACEITA P1", { organizationId: c.org })).toContain("aceito");
      expect((await c.estado(a!.ref)).quando).toBe("2026-12-28");
    });

    it("o superior acha o pedido nas pendências, sem ninguém dizer o código", async () => {
      await c.plano({});
      await c.manda(c.dudu, "prazo A1 28/12");
      await c.store.updateUsuario(c.org, c.carla.usuarioId, { ativo: false });
      await c.organograma(c.linha(c.dudu, "Vaqueiro", "Dono"), c.linha(c.rui, "Dono"));
      expect(await c.manda(c.rui, "pendências")).toContain("Pedido P1, sobre a A1");
    });
  });

  describe("foto solta depois do pedido", () => {
    const pedir = async () => {
      const [a] = await c.plano({ prova: "foto do bebedouro limpo" });
      await c.manda(c.dudu, "feito A1", { correlationId: "pedido" });
      return a!;
    };
    it.each([
      ["legenda de outro assunto", () => c.foto(c.dudu, jpeg("x"), "olha a cerca que caiu")],
      ["mais de 15 minutos", () => c.foto(c.dudu, jpeg("x"), "", { agora: depois(17) })],
      ["citando outra mensagem", () => c.foto(c.dudu, jpeg("x"), "", { quoted: { messageId: "outra", kind: "text" } })],
    ])("%s: pergunta antes de concluir", async (_, mandar) => {
      const a = await pedir();
      expect(await mandar()).toContain("Isso é a prova da *A1*");
      expect(await situacao(a)).toBe("aberta");
    });
    it.each([
      ["legenda que fala da ação", () => c.foto(c.dudu, jpeg("x"), "Segue a foto dos bebedouros limpos!")],
      ["citando a pergunta, horas depois", async () => {
        await c.maxDisse(c.dudu, "pedido", depois(1), "pergunta-do-max");
        return c.foto(c.dudu, jpeg("x"), "", { agora: depois(300), quoted: { messageId: "pergunta-do-max", kind: "text" } });
      }],
    ])("%s: conclui direto", async (_, mandar) => {
      const a = await pedir();
      expect(await mandar()).toContain("*A1* concluída");
      expect(await situacao(a)).toBe("concluida");
    });
  });

  describe("o texto só diz o que aconteceu com o aviso", () => {
    it("adiado: diz a hora; incerto: diz que não confirmou", async () => {
      await c.plano({}, { de: c.carla }, { prova: "foto" });
      c.deps.avisar = async () => ({ tipo: "adiado", ate: new Date("2026-12-19T10:00:00.000Z") });
      const textos = [
        await c.manda(c.dudu, "prazo A1 28/12"), await c.manda(c.carla, "passar A2 Ana"), await c.manda(c.dudu, "feito A3 pronto"), await c.manda(c.carla, "ACEITA P1"),
      ];
      for (const [i, nome] of ["Carla Souza", "Ana Reis", "Carla Souza", "Dudu Lima"].entries()) {
        expect(textos[i]).toContain(`${nome} recebe o aviso amanhã às 07h00.`);
        expect(textos[i]).not.toMatch(/já avisei|pedi para/i);
      }
      c.deps.avisar = async () => ({ tipo: "incerto" });
      expect(await c.manda(c.dudu, "prazo A1 29/12")).toContain("o WhatsApp não confirmou");
    });

    it("o assunto diz se aceitou ou recusou", async () => {
      await c.plano({}, {});
      await c.manda(c.dudu, "prazo A1 28/12");
      await c.manda(c.dudu, "prazo A2 28/12");
      await c.manda(c.carla, "ACEITA P1");
      await c.manda(c.carla, "RECUSA P2 hoje mesmo");
      expect(c.avisos.slice(-2).map((x) => x.assunto)).toEqual(["Carla Souza aceitou seu pedido na A1", "Carla Souza recusou seu pedido na A2"]);
    });
  });

  describe("cobrança respondida", () => {
    const respondidas = async () => (await c.store.acoes.listarCobrancas(c.org, { destinatarioId: c.dudu.usuarioId })).filter((x) => x.respondidaEm).length;
    const escreve = (texto: string, agora: Date) =>
      lerRespostaDeCobranca(c.store, { msg: c.mensagem(c.dudu, texto, { timestamp: agora.toISOString() }), pessoa: c.dudu, organizationId: c.org, correlationId: "c", agora });

    it("mensagem de outro dia sem citar nem dizer o código não conta; no mesmo dia, sim", async () => {
      const [a] = await c.plano({});
      await c.cobrar(c.dudu, a!.ref);
      // 00h30 do dia seguinte em São Paulo.
      expect(await escreve("bom dia, choveu muito", new Date("2026-12-19T03:30:00.000Z"))).toMatchObject({ tipo: "acao", como: "unica" });
      expect(await respondidas()).toBe(0);
      await escreve("vou fazer agora", new Date(hojeAinda));
      expect(await respondidas()).toBe(1);
    });

    it("dizer o código ou mandar a prova conta em qualquer dia", async () => {
      const [a, b] = await c.plano({ prova: "foto" }, { prova: "foto" });
      await c.cobrar(c.dudu, a!.ref);
      await c.cobrar(c.dudu, b!.ref);
      const outroDia = depois(3 * 24 * 60);
      await escreve("a A1 atrasou", outroDia);
      expect(await respondidas()).toBe(1);
      expect(await c.foto(c.dudu, jpeg("x"), "feito A2", { agora: outroDia })).toContain("concluída");
      expect(await respondidas()).toBe(2);
    });
  });
});

/** 23h30 de 18/12 em São Paulo: já é dia 19 em UTC. */
const hojeAinda = Date.parse("2026-12-19T02:30:00.000Z");

describe("o que é prova solta", () => {
  const acao = { acao: { oQue: "Contar o gado", evidenciaEsperada: "quantidade de cabeças" } };
  it("unidade precisa ser a do combinado", () => {
    for (const t of ["42", "42 cabeças", "42cab", " 1.200 cabeças. "]) expect(numeroCombinado(t, acao), t).toBe(true);
    for (const t of ["42 kg", "15h", "às 15", "42 cabeças hoje", "15:30", "10/12", "", "cabeças"]) expect(numeroCombinado(t, acao), t).toBe(false);
  });
  it("legenda com qualquer palavra de fora é outro assunto", () => {
    for (const t of [null, "", "pronto", "Segue a foto do gado"]) expect(legendaDaProva(t, acao), String(t)).toBe(true);
    for (const t of ["o gado fugiu", "não está pronto", "amanhã eu conto"]) expect(legendaDaProva(t, acao), t).toBe(false);
  });
});
