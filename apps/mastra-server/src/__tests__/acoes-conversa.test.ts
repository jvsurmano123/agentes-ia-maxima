/** A pessoa e as próprias ações pela conversa, sem modelo (SAA-257, itens 19 a 23). Memória e, no CI, Postgres. */
import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { InMemoryChannelDriver, InMemoryMessageQueue, WhatsAppChannelAdapter } from "@maxima/channel-whatsapp";
import { termosProibidosAoCliente } from "@maxima/sop-engine";
import { TEXTOS_DA_CONVERSA } from "../acoes/atender.js";
import { avisoPeloPorteiro, concluirComProva, passarAdiante, pedirPrazo, type ResultadoDoAviso } from "../acoes/servico.js";
import type { PedidoDeEnvio } from "../porteiro/contrato.js";
import { PedidoDeEnvioSchema } from "../porteiro/contrato.js";
import type { ResultadoDoPorteiro } from "../porteiro/porta.js";
import { segredoDeTesteDe } from "../porteiro/contexto.js";
import { criarPorteiro } from "../porteiro/porteiro.js";
import { AGORA, cenario, depois, HOJE, jpeg, type Cenario } from "./acoes-cenario.js";
import { emCadaStore } from "./autorizacao-harness.js";

emCadaStore("ações pela conversa", (novoAmbiente) => {
  let c: Cenario;
  beforeEach(async () => {
    const { stores } = await novoAmbiente();
    c = await cenario(...stores);
  });
  const eventos = async (tipo: string) => (await c.store.listAuditLogs(c.org, { eventType: tipo, limit: 200 })).length;

  describe("item 19: pendências", () => {
    it("lista só o que é da pessoa, com a mais atrasada antes", async () => {
      await c.plano({ quando: "2026-12-20" }, { oQue: "Conferir o cocho", quando: "2026-12-17" }, { oQue: "Fazer o cardápio", de: c.ana });
      const lista = (await c.manda(c.dudu, "Pendências"))!;
      expect(lista).toContain("*Esperando você* (2)");
      expect(lista.indexOf("Conferir o cocho, venceu 17/12")).toBeLessThan(lista.indexOf("Lavar os bebedouros, até 20/12"));
      expect(lista).not.toContain("cardápio");
      for (const texto of ["pendencias", "minhas ações", "o que falta", "pendências fazer"]) expect(await c.manda(c.dudu, texto)).toBe(lista);
      expect(await c.manda(c.dudu, "pendências liberar")).toBe("Nada pendente com você agora.");
      expect(await c.manda(c.rui, "pendências")).toBe("Nada pendente com você agora.");
    });

    it("mostra 3 ações e diz quantas faltam; concluída some", async () => {
      const [a] = await c.plano({}, {}, {}, {}, {});
      expect(await c.manda(c.dudu, "pendências")).toContain("e mais 2: mande *pendências fazer*");
      await c.manda(c.dudu, `feito ${a!.codigo} lavei tudo`);
      expect(await c.manda(c.dudu, "pendências")).toContain("(4)");
    });

    it("confirmação e pedido ao gestor aparecem, e `mostrar` repete o texto inteiro", async () => {
      const [a] = await c.plano({ prova: "foto do bebedouro" });
      expect(await c.manda(c.dudu, "mostrar")).toBe("Não tem nada esperando sua confirmação agora.");
      await c.manda(c.dudu, `prazo ${a!.codigo} 28/12`);
      const lista = await c.manda(c.carla, "pendências");
      expect(lista).toContain("*Confirmar*\nPedido P1, sobre a A1");
      expect(await c.manda(c.carla, "mostrar")).toBe(c.avisos[0]!.texto);
      expect(await c.manda(c.rui, "pendências")).toBe("Nada pendente com você agora.");
      await c.cobrar(c.dudu, a!.ref);
      await c.foto(c.dudu, jpeg("x"));
      expect(await c.manda(c.dudu, "mostrar")).toContain("Isso é a prova da *A1*");
    });

    it("no grupo, a lista vai no privado; outro comando é recusado e conversa comum segue", async () => {
      const [a] = await c.plano({});
      expect(await c.manda(c.dudu, "pendências", { isGroup: true })).toBe("Te mandei suas pendências no privado.");
      expect(c.noPrivado).toEqual([[await c.manda(c.dudu, "pendências")]]);
      expect(await c.manda(c.dudu, `feito ${a!.codigo} pronto`, { isGroup: true })).toBe(TEXTOS_DA_CONVERSA.so_no_privado());
      expect((await c.estado(a!.ref)).status).toBe("aberta");
      expect(await c.manda(c.dudu, "bom dia", { isGroup: true })).toBeNull();
      c.deps.responderNoPrivado = async () => false;
      expect(await c.manda(c.dudu, "pendências", { isGroup: true })).toContain("Não consegui te mandar no privado");
    });

    it("sem cadastro, nada é respondido aqui", async () => {
      const { atenderAcoes } = await import("../acoes/atender.js");
      const msg = c.mensagem(c.dudu, "pendências");
      expect(await atenderAcoes(c.deps, { msg, pessoa: null, organizationId: c.org, correlationId: "c", agora: AGORA })).toBeNull();
    });

    it("duas coisas esperando: `1` pergunta qual, e cada saída oferecida funciona", async () => {
      const [a] = await c.plano({ prova: "foto" });
      await c.cobrar(c.dudu, a!.ref);
      await c.foto(c.dudu, jpeg("x"));
      await c.store.acoes.abrirInteracao(c.org, { usuarioId: c.dudu.usuarioId, sessao: "s", tipo: "aviso", contexto: {}, expiraEm: depois(60) }, depois(1));
      expect(await c.manda(c.dudu, "1")).toContain("Há mais de uma coisa esperando você");
      expect((await c.estado(a!.ref)).status).toBe("aberta");
      expect(await c.manda(c.dudu, "sim aviso")).toBe("aviso:confirmar");
      expect(await c.manda(c.dudu, "SIM A1")).toContain("*A1* concluída");
    });
  });

  describe("item 20: concluir, prazo e repasse", () => {
    it("`feito` pede a prova; a foto seguinte conclui, sem o modelo", async () => {
      const [a] = await c.plano({ prova: "foto do bebedouro limpo" });
      expect(await c.manda(c.dudu, "feito a1")).toContain("me mande a prova combinada: foto do bebedouro limpo");
      expect((await c.estado(a!.ref)).status).toBe("aberta");
      expect(await c.foto(c.dudu, jpeg("x", true))).toBe("*A1* concluída: Lavar os bebedouros.\nGuardei a prova que você mandou.");
      expect(await c.estado(a!.ref)).toMatchObject({ status: "concluida", evidencias: [{ descricao: "foto de 18/12 às 16h01" }] });
      const [prova] = await c.provas(a!.ref);
      expect(prova).toMatchObject({ situacao: "aceita", tipo: "foto", usuarioId: c.dudu.usuarioId, arquivoStatus: "guardado", duvidas: [] });
      expect(Buffer.from((await c.guarda.ler(prova!.arquivoChave!))!)).toEqual(Buffer.from(jpeg("x")));
      expect(c.avisos).toEqual([]);
    });

    it("sem poder decidir: vira pedido ao gestor, e nada muda até a resposta", async () => {
      const [a] = await c.plano({});
      expect(await c.manda(c.dudu, "prazo A1 28/12")).toBe("Pedi para Carla Souza: novo prazo 28/12, na *A1*. Até a resposta, nada muda.");
      expect(await c.manda(c.dudu, "passar A1 Ana")).toBe("Pedi para Carla Souza: passar para Ana Reis, na *A1*. Até a resposta, nada muda.");
      expect(await c.estado(a!.ref)).toMatchObject({ quando: HOJE, quem: { usuarioId: c.dudu.usuarioId } });
      expect(c.avisos.map((x) => x.usuarioId)).toEqual([c.carla.usuarioId, c.carla.usuarioId]);
      expect(c.avisos[0]!.texto).toContain("Responda *ACEITA P1* ou *RECUSA P1 motivo*.");
      // Sexta às 16h: a escalada volta na segunda às 16h.
      expect((await c.pedidos()).find((p) => p.tipo === "prazo")?.suspendeAte).toBe("2026-12-21T19:01:00.000Z");

      expect(await c.manda(c.carla, "ACEITA P1", { agora: depois(5) })).toBe("Pedido *P1* aceito. Já avisei Dudu Lima.");
      expect(await c.estado(a!.ref)).toMatchObject({ quando: "2026-12-28", cobrancaDesde: depois(5).toISOString() });
      expect(c.avisos.at(-1)).toMatchObject({ usuarioId: c.dudu.usuarioId, texto: "Carla Souza aceitou seu pedido na *A1*: novo prazo 28/12." });

      expect(await c.manda(c.carla, "aceita p2")).toContain("aceito");
      expect(c.avisos.slice(-2).map((x) => [x.usuarioId, x.texto.split("\n")[0]])).toEqual([
        [c.dudu.usuarioId, "Carla Souza aceitou seu pedido na *A1*: passar para Ana Reis."],
        [c.ana.usuarioId, "Dudu Lima passou uma ação para você."],
      ]);
      expect(await c.manda(c.ana, "pendências")).toContain("A1 · Lavar os bebedouros, até 28/12");
      expect(await c.manda(c.dudu, "pendências")).toBe("Nada pendente com você agora.");
    });

    it("recusa: a ação fica como estava e o motivo chega a quem pediu", async () => {
      const [a] = await c.plano({});
      await c.manda(c.dudu, "prazo A1 28/12");
      expect(await c.manda(c.carla, "RECUSA P1 precisa ser hoje")).toBe("Pedido *P1* recusado. Já avisei Dudu Lima.");
      expect((await c.estado(a!.ref)).quando).toBe(HOJE);
      expect(c.avisos.at(-1)!.texto).toContain("Motivo: precisa ser hoje");
      expect(await c.manda(c.carla, "ACEITA P1")).toBe("O pedido *P1* já foi respondido ou não vale mais. Nada mudou.");
    });

    it("quem tem Nível 2 decide na hora prazo e repasse, e quem recebe é avisado", async () => {
      const [a] = await c.plano({ de: c.carla });
      expect(await c.manda(c.carla, "prazo A1 26/12/2026")).toBe("Novo prazo da *A1*: 26/12.");
      expect(await c.manda(c.carla, "passar A1 para o Dudu")).toBe("A *A1* agora é de Dudu Lima. Já avisei.");
      expect(await c.estado(a!.ref)).toMatchObject({ quando: "2026-12-26", quem: { usuarioId: c.dudu.usuarioId, cargo: "Vaqueiro" } });
      expect(c.avisos).toMatchObject([{ usuarioId: c.dudu.usuarioId, texto: expect.stringContaining("Carla Souza passou uma ação para você.") }]);
      expect(await c.pedidos()).toEqual([]);
    });

    it("o nível é relido do banco: o da mensagem não vale", async () => {
      const [a] = await c.plano({});
      await c.manda({ ...c.dudu, nivel: 4 }, "prazo A1 28/12");
      expect((await c.estado(a!.ref)).quando).toBe(HOJE);
      const nivel2 = (await c.store.listPapeisDoUsuario(c.org, c.carla.usuarioId))[0]!;
      await c.store.revogarPapel(c.org, c.carla.usuarioId, nivel2.id);
      expect(await c.manda(c.carla, "ACEITA P1")).toContain("Não achei pedido esperando você");
      expect((await c.estado(a!.ref)).quando).toBe(HOJE);
    });

    it("pedido só é respondido pelo gestor dele: outro gestor, o próprio dono e código errado têm a mesma resposta", async () => {
      await c.plano({});
      await c.manda(c.dudu, "prazo A1 28/12");
      const semPedido = (n: number) => `Não achei pedido esperando você com o código P${n}. Nada mudou.`;
      for (const p of [c.rui, c.dudu, c.ana, c.consultor]) expect(await c.manda(p, "ACEITA P1")).toBe(semPedido(1));
      expect(await c.manda(c.carla, "ACEITA P7")).toBe(semPedido(7));
      expect((await c.pedidos())[0]!.status).toBe("aberto");
    });

    it("sem gestor vira exceção da equipe Máxima, que responde atendendo a fazenda", async () => {
      await c.organograma(c.linha(c.dudu, "Vaqueiro", "Capataz"), c.linha(c.carla, "Gerente"));
      const [a] = await c.plano({});
      expect(await c.manda(c.dudu, "prazo A1 28/12")).toContain("Não achei um gestor cadastrado");
      expect(await c.pedidos()).toMatchObject([{ gestorId: null, status: "aberto" }]);
      expect(c.avisos).toEqual([]);
      expect(await c.manda(c.carla, "ACEITA P1")).toContain("Não achei pedido esperando você");
      expect(await c.manda(c.consultor, "ACEITA P1")).toContain("Não achei pedido esperando você");
      expect((await c.estado(a!.ref)).quando).toBe(HOJE);
      expect(await c.manda(c.consultor, "ACEITA P1", { organizationId: c.org })).toContain("aceito");
      expect((await c.estado(a!.ref)).quando).toBe("2026-12-28");
    });

    it("aceitar e recusar juntos, em duas instâncias: um vence", async () => {
      const [a] = await c.plano({});
      await c.manda(c.dudu, "prazo A1 28/12");
      const [x, y] = await Promise.all([c.manda(c.carla, "ACEITA P1"), c.manda(c.carla, "RECUSA P1 não dá", { em: c.outra })]);
      expect([x, y].filter((r) => r!.includes("já foi respondido"))).toHaveLength(1);
      const aceito = (await c.pedidos())[0]!.status === "aceito";
      expect((await c.estado(a!.ref)).quando).toBe(aceito ? "2026-12-28" : HOJE);
      expect(c.avisos.filter((v) => v.usuarioId === c.dudu.usuarioId)).toHaveLength(1);
    });

    it("a ação mudou antes da resposta: o pedido cai, e quem pediu fica sabendo", async () => {
      const [a] = await c.plano({ prova: "foto" });
      await c.manda(c.dudu, "prazo A1 28/12");
      await c.foto(c.dudu, jpeg("x"), "feito A1");
      expect(await c.manda(c.carla, "ACEITA P1")).toContain("não vale mais");
      expect(await c.estado(a!.ref)).toMatchObject({ status: "concluida", quando: HOJE });
      expect(c.avisos.at(-1)).toMatchObject({ usuarioId: c.dudu.usuarioId, texto: expect.stringContaining("não vale mais: a ação mudou") });
    });

    it("data ruim, passada ou ausente e pessoa desconhecida ou de outra Organização: nada muda", async () => {
      await c.plano({});
      expect(await c.manda(c.dudu, "prazo A1")).toContain("Qual o novo prazo");
      expect(await c.manda(c.dudu, "prazo A1 semana que vem")).toContain("Qual o novo prazo");
      expect(await c.manda(c.dudu, "prazo A1 17/12/2026")).toContain("Essa data já passou");
      expect(await c.manda(c.dudu, "passar A1")).toContain("Para quem vai");
      for (const nome of ["Fulano", "Téo Consultor"]) expect(await c.manda(c.dudu, `passar A1 ${nome}`)).toContain("Não achei");
      expect(await c.manda(c.dudu, "passar A1 Dudu")).toContain("já está com você");
      expect(await c.manda(c.dudu, "feito A1 A2")).toContain("Um código por mensagem");
      expect(await c.pedidos()).toEqual([]);
    });

    it("o fuso da Organização diz que dia é hoje", async () => {
      await c.plano({});
      const noite = new Date("2026-12-19T01:30:00.000Z"); // 22h30 de 18/12 em São Paulo
      expect(await c.manda(c.dudu, "prazo A1 18/12", { agora: noite })).toBe("Novo prazo da *A1*: 18/12.");
    });

    it("aviso que não sai: a resposta não diz que avisou, e o pedido continua valendo", async () => {
      c.deps.avisar = async () => ({ tipo: "nao_saiu" });
      await c.plano({}, { de: c.carla });
      expect(await c.manda(c.dudu, "prazo A1 28/12")).toContain("Ainda não consegui avisar Carla Souza");
      expect(await c.manda(c.carla, "ACEITA P1")).toBe("Pedido *P1* aceito. Ainda não consegui avisar Dudu Lima.");
      expect(await c.manda(c.carla, "passar A2 Ana")).toContain("Ainda não consegui avisar");
      c.deps.avisar = async () => Promise.reject(new Error("canal fora"));
      expect(await c.manda(c.dudu, "prazo A1 29/12")).toContain("está registrado");
    });
  });

  describe("item 21: dono por usuário cadastrado", () => {
    it("ação de outra pessoa responde igual a código que não existe, em todos os comandos", async () => {
      const [a] = await c.plano({ de: c.ana });
      for (const comando of ["feito", "prazo", "passar"]) {
        expect(await c.manda(c.dudu, `${comando} A1`)).toBe((await c.manda(c.dudu, `${comando} A99`))!.replace("A99", "A1"));
      }
      expect(await c.manda(c.dudu, "A1")).toContain("Não achei ação aberta sua");
      expect(await c.foto(c.dudu, jpeg("x"), "feito A1")).toContain("Não achei ação aberta sua");
      expect(await c.manda(c.carla, "prazo A1 28/12")).toContain("Não achei ação aberta sua");
      expect(c.baixadas).toEqual([]);
      expect(await c.estado(a!.ref)).toMatchObject({ status: "aberta", quando: HOJE });
    });

    it("homônimos: um nunca vê nem altera a ação do outro", async () => {
      const dudu2 = await c.pessoa("dudu  LIMA", 1);
      const [a] = await c.plano({});
      expect(await c.manda(dudu2, "pendências")).toBe("Nada pendente com você agora.");
      for (const t of ["feito A1 pronto", "prazo A1 28/12", "passar A1 Ana"]) expect(await c.manda(dudu2, t)).toContain("Não achei ação aberta sua");
      expect(await c.manda(c.dudu, "pendências")).toContain("A1");
      expect((await c.estado(a!.ref)).status).toBe("aberta");
    });

    it("plano antigo com homônimo fica sem dono; o gestor diz de quem é e resolve", async () => {
      const { criarPlano } = await import("../metodologia/plano-acao.js");
      const dudu2 = await c.pessoa("Dudu Lima", 1);
      await c.organograma(c.linha(c.dudu, "Vaqueiro", "Gerente"), c.linha(dudu2, "Tratorista", "Gerente"), c.linha(c.carla, "Gerente", "Dono"));
      await criarPlano(c.store, c.org, { titulo: "Plano antigo", problema: "Desvio", acoes: [{ oQue: "Conferir a cerca", quem: { nome: "Dudu Lima", usuarioId: c.dudu.usuarioId }, quando: HOJE, prioridade: "alta" }] }, c.autor, AGORA);
      for (const p of [c.dudu, dudu2]) {
        expect(await c.manda(p, "pendências")).toBe("Nada pendente com você agora.");
        expect(await c.manda(p, "passar A1 Ana")).toContain("Não achei ação aberta sua");
      }
      expect(await c.manda(c.carla, "pendências")).toContain("De quem é a A1?");
      expect(await c.manda(c.carla, "mostrar")).toContain("Responda *passar A1* com nome e cargo.");
      expect(await c.manda(c.rui, "passar A1 Dudu tratorista")).toContain("agora é de Dudu Lima");
      expect(await c.manda(dudu2, "pendências")).toContain("A1 · Conferir a cerca");
      expect(await c.manda(c.dudu, "pendências")).toBe("Nada pendente com você agora.");
      expect(c.avisos.at(-1)!.usuarioId).toBe(dudu2.usuarioId);
    });

    it("passar para homônimo pergunta com nome e cargo; número, nome completo ou código seguem", async () => {
      const m1 = await c.pessoa("Maria Alves", 1);
      const m2 = await c.pessoa("Maria Alves", 1);
      await c.organograma(c.linha(m1, "Vaqueira", "Gerente"), c.linha(m2, "Tratorista", "Gerente"), c.linha(c.carla, "Gerente"));
      const [a, b] = await c.plano({ de: c.carla }, { de: c.carla });
      const pergunta = await c.manda(c.carla, "passar A1 Maria");
      expect(pergunta).toContain("1. Maria Alves, Vaqueira\n2. Maria Alves, Tratorista");
      expect((await c.estado(a!.ref)).quem.usuarioId).toBe(c.carla.usuarioId);
      expect(await c.manda(c.carla, "3")).toBe(pergunta);
      expect(await c.manda(c.carla, "A1")).toBe(pergunta);
      expect(await c.manda(c.carla, "bom dia")).toBeNull();
      expect(await c.manda(c.carla, "2")).toContain("agora é de Maria Alves");
      expect((await c.estado(a!.ref)).quem.usuarioId).toBe(m2.usuarioId);
      expect(await c.manda(m2, "pendências")).toContain("A1");
      expect(await c.manda(c.carla, "1")).toBeNull();

      await c.manda(c.carla, "passar A2 Maria");
      expect(await c.manda(c.carla, "a vaqueira")).toContain("agora é de Maria Alves");
      expect((await c.estado(b!.ref)).quem.usuarioId).toBe(m1.usuarioId);
    });

    it("homônimos iguais até no cargo: ninguém é escolhido", async () => {
      await c.pessoa("Maria Alves", 1);
      await c.pessoa("Maria Alves", 1);
      const [a] = await c.plano({ de: c.carla });
      expect(await c.manda(c.carla, "passar A1 Maria Alves")).toContain("acertar o cadastro");
      expect((await c.estado(a!.ref)).quem.usuarioId).toBe(c.carla.usuarioId);
    });

    it("dono desativado perde a ação; ela não vai para ninguém sozinha", async () => {
      await c.plano({});
      await c.store.updateUsuario(c.org, c.dudu.usuarioId, { ativo: false });
      expect(await c.manda(c.dudu, "feito A1 pronto")).toContain("Não achei ação aberta sua");
    });
  });

  describe("a mudança confere de novo, com o estado relido", () => {
    const quemE = (p: typeof c.dudu) => ({ organizationId: c.org, organizacaoDaPessoa: c.org, usuarioId: p.usuarioId, nome: p.nome, correlationId: "c", agora: depois(1) });
    it("a ação trocou de dono depois de lida: prazo, repasse e prova não entram", async () => {
      const [a] = await c.plano({});
      const alvo = { ref: a!.ref, codigo: 1, acao: await c.estado(a!.ref) };
      for (const p of [c.ana, c.carla]) {
        expect(await pedirPrazo(c.deps, quemE(p), alvo, "2026-12-28")).toEqual({ tipo: "nao_encontrada" });
        expect(await passarAdiante(c.deps, quemE(p), alvo, c.rui.usuarioId)).toEqual({ tipo: "nao_encontrada" });
        expect(await concluirComProva(c.deps, quemE(p), alvo, { msg: c.mensagem(p, "pronto"), texto: "pronto" })).toEqual({ tipo: "nao_encontrada" });
      }
      expect(await c.estado(a!.ref)).toMatchObject({ status: "aberta", quando: HOJE, quem: { usuarioId: c.dudu.usuarioId } });
      expect([await c.pedidos(), await c.provas(a!.ref), c.avisos]).toEqual([[], [], []]);
    });

    it("a mesma mensagem em duas ações: a segunda é repetida e vai ao gestor", async () => {
      const [a, b] = await c.plano({}, {});
      const original = { msg: c.mensagem(c.dudu, "pronto"), texto: "pronto" };
      const usar = async (x: typeof a, codigo: number) => concluirComProva(c.deps, quemE(c.dudu), { ref: x!.ref, codigo, acao: await c.estado(x!.ref) }, original);
      expect(await usar(a, 1)).toEqual({ tipo: "concluida" });
      expect(await usar(b, 2)).toMatchObject({ tipo: "pedido", gestor: "Carla Souza" });
      expect((await c.estado(b!.ref)).status).toBe("aberta");
    });
  });

  describe("item 22: prova", () => {
    const enviaFoto = (semente = "x") => c.foto(c.dudu, jpeg(semente), "feito A1");
    const texto = (t: string) => c.manda(c.dudu, `feito A1 ${t}`);
    it.each([
      ["foto do cocho", () => enviaFoto(), "foto"],
      ["nota fiscal", () => c.manda(c.dudu, "feito A1", { messageId: "doc", media: { kind: "document", mimeType: "application/pdf" } }), "documento"],
      ["áudio contando", () => c.manda(c.dudu, "feito A1", { messageId: "voz", media: { kind: "audio", mimeType: "audio/ogg" } }), "audio"],
      ["quantidade em kg", () => texto("350 kg"), "numero"],
      ["relato", () => texto("lavei todos"), "texto"],
      [undefined, () => texto("lavei todos"), "texto"],
    ] as const)("combinado %s: a prova certa conclui", async (prova, mandar, tipo) => {
      const [a] = await c.plano({ ...(prova ? { prova } : {}) });
      const bytes = new Uint8Array(Buffer.from("arquivo"));
      c.midias.set("doc", { bytes, mimeType: "application/pdf" }).set("voz", { bytes, mimeType: "audio/ogg" });
      expect(await mandar()).toContain("*A1* concluída");
      expect(await c.provas(a!.ref)).toMatchObject([{ tipo, situacao: "aceita" }]);
    });

    it("tipo diferente do combinado: vai ao gestor, a ação segue aberta e o aceite conclui", async () => {
      const [a] = await c.plano({ prova: "foto do cocho" });
      expect(await texto("já limpei tudo")).toBe("Recebi a prova da *A1* e pedi para Carla Souza conferir. A ação segue aberta até a resposta.");
      expect((await c.estado(a!.ref)).status).toBe("aberta");
      expect(c.avisos[0]!.texto).toContain("Dúvida: não é o tipo de prova combinado");
      expect(c.avisos[0]!.texto).toContain('Prova: texto de 18/12 às 16h01: "já limpei tudo"');
      expect(await c.manda(c.carla, "ACEITA P1")).toContain("aceito");
      expect((await c.estado(a!.ref)).status).toBe("concluida");
      expect((await c.provas(a!.ref))[0]!.situacao).toBe("aceita");
      expect(c.avisos.at(-1)!.texto).toContain("prova conferida, ação concluída");
    });

    it("recusada: a ação segue aberta e aceita outra prova; a mesma mensagem não volta", async () => {
      const [a] = await c.plano({ prova: "foto do cocho" });
      const messageId = randomUUID();
      const mandar = () => c.manda(c.dudu, "feito A1 já limpei", { messageId });
      await mandar();
      await c.manda(c.carla, "RECUSA P1 mande a foto");
      expect(await mandar()).toContain("Essa prova já foi recusada");
      expect((await c.estado(a!.ref)).status).toBe("aberta");
      expect(await enviaFoto()).toContain("concluída");
    });

    it("mesmo arquivo em outra ação é repetida, mesmo com localização diferente", async () => {
      const [, b] = await c.plano({ prova: "foto" }, { prova: "foto" });
      await enviaFoto("igual");
      expect(await c.foto(c.dudu, jpeg("igual", true), "feito A2")).toContain("pedi para Carla Souza conferir");
      expect((await c.provas(b!.ref)).find((p) => p.acaoId === b!.ref.acaoId)?.duvidas).toEqual(["repetida"]);
    });

    it("anterior à criação da ação é duvidosa, com a fronteira no segundo exato", async () => {
      const [a, b] = await c.plano({ prova: "foto" }, { prova: "foto" });
      expect(await c.foto(c.dudu, jpeg("1"), "feito A1", { timestamp: AGORA.toISOString() })).toContain("concluída");
      expect(await c.foto(c.dudu, jpeg("2"), "feito A2", { timestamp: new Date(AGORA.getTime() - 1000).toISOString() })).toContain("conferir");
      expect((await c.provas(a!.ref)).map((p) => [p.acaoId, p.duvidas]).sort()).toEqual([[a!.ref.acaoId, []], [b!.ref.acaoId, ["anterior"]]]);
    });

    it("o modelo só acrescenta dúvida: não reprova, não conclui e não vê telefone", async () => {
      const [a] = await c.plano({ prova: "foto do cocho" }, { prova: "foto do cocho" });
      const vistas: unknown[] = [];
      c.deps.duvidaDoModelo = async (p) => vistas.push(p) > 0;
      expect(await enviaFoto()).toContain("conferir");
      expect((await c.provas(a!.ref))[0]).toMatchObject({ duvidas: ["modelo"], situacao: "em_analise" });
      expect(vistas).toMatchObject([{ acao: "Lavar os bebedouros", combinado: "foto do cocho", tipo: "foto" }]);
      expect(JSON.stringify(vistas)).not.toContain(c.dudu.telefone);
      c.deps.duvidaDoModelo = async () => Promise.reject(new Error("fora do ar"));
      expect(await c.foto(c.dudu, jpeg("y"), "feito A2")).toContain("concluída");
    });

    it("ninguém confere a própria prova: a do gestor vai a quem está acima; a do dono vira exceção", async () => {
      const [a, b] = await c.plano({ de: c.carla, prova: "foto" }, { de: c.rui, prova: "foto" });
      expect(await c.manda(c.carla, "feito A1 pronto")).toContain("pedi para Rui Prado conferir");
      expect(await c.manda(c.carla, "ACEITA P1")).toContain("Não achei pedido esperando você");
      expect(await c.manda(c.rui, "feito A2 pronto")).toContain("Não achei um gestor cadastrado");
      expect(await c.manda(c.rui, "ACEITA P2")).toContain("Não achei pedido esperando você");
      for (const x of [a, b]) expect((await c.estado(x!.ref)).status).toBe("aberta");
    });

    it("arquivo que não baixa ou não é guardado: não conclui, avisa, e a próxima foto já cai na ação", async () => {
      const [a] = await c.plano({ prova: "foto" });
      expect(await c.foto(c.dudu, null, "feito A1")).toBe("Não consegui receber o arquivo. A *A1* continua aberta.\nMande de novo.");
      const salvar = c.guarda.salvar;
      c.guarda.salvar = async () => Promise.reject(new Error("fora do ar"));
      expect(await enviaFoto()).toContain("Não consegui guardar o arquivo. A *A1* continua aberta.");
      expect(await c.provas(a!.ref)).toEqual([]);
      expect((await c.estado(a!.ref)).status).toBe("aberta");
      c.guarda.salvar = salvar;
      expect(await c.foto(c.dudu, new Uint8Array(Buffer.from("\0\0\0\x18ftypheic")))).toContain("Não consegui tirar a localização");
      expect(await c.foto(c.dudu, jpeg("z"))).toContain("*A1* concluída");
    });

    it("o mesmo webhook de novo, junto ou depois, não duplica prova, evento nem aviso", async () => {
      const [a] = await c.plano({ prova: "foto" }, { prova: "foto" });
      const messageId = randomUUID();
      const juntas = await Promise.all([c.foto(c.dudu, jpeg("x"), "feito A1", { messageId }), c.foto(c.dudu, jpeg("x"), "feito A1", { messageId, em: c.outra })]);
      expect(juntas.map((r) => r!.includes("Não achei") || r!.includes("concluída"))).toEqual([true, true]);
      expect(await eventos("acao.prova_recebida")).toBe(1);
      expect(await eventos("plano_acao.evento")).toBe(2);
      expect(await c.provas(a!.ref)).toHaveLength(1);

      const duvidosa = randomUUID();
      const baixadas = c.baixadas.length;
      for (let i = 0; i < 2; i += 1) expect(await c.foto(c.dudu, jpeg("x"), "feito A2", { messageId: duvidosa })).toContain("conferir");
      expect(c.baixadas).toHaveLength(baixadas + 1);
      const prazo = randomUUID();
      for (let i = 0; i < 2; i += 1) await c.manda(c.dudu, "prazo A2 28/12", { messageId: prazo });
      expect((await c.pedidos()).map((p) => p.tipo).sort()).toEqual(["prazo", "prova"]);
      expect(c.avisos).toHaveLength(2);
    });

    it("aceite reenviado não muda de novo; pergunta reenviada não derruba a de agora", async () => {
      await c.plano({}, { prova: "foto" });
      await c.manda(c.dudu, "prazo A1 28/12");
      const messageId = randomUUID();
      await c.manda(c.carla, "ACEITA P1", { messageId });
      const antes = await eventos("plano_acao.evento");
      expect(await c.manda(c.carla, "ACEITA P1", { messageId })).toContain("já foi respondido");
      expect(await eventos("plano_acao.evento")).toBe(antes);

      const velha = randomUUID();
      await c.manda(c.dudu, "feito A1", { messageId: velha });
      await c.manda(c.dudu, "feito A2");
      await c.manda(c.dudu, "feito A1", { messageId: velha });
      expect(await c.foto(c.dudu, jpeg("x"))).toContain("*A2* concluída");
    });
  });

  describe("prova sem código", () => {
    it("uma ação cobrada: pergunta antes, `1` conclui com a mensagem original e `3` descarta", async () => {
      const [a, b] = await c.plano({ prova: "foto" }, { prova: "foto" });
      expect(await c.foto(c.dudu, jpeg("solta"))).toBeNull(); // nada cobrado: a foto é do agente
      await c.cobrar(c.dudu, a!.ref);
      expect(await c.foto(c.dudu, jpeg("x"), "", { agora: depois(3) })).toContain("Isso é a prova da *A1*");
      expect((await c.estado(a!.ref)).status).toBe("aberta");
      expect(await c.manda(c.dudu, "7")).toContain("Não entendi");
      expect(await c.manda(c.dudu, "3")).toBe("Descartado. Nada foi registrado.");
      expect(await c.manda(c.dudu, "1")).toBeNull();

      const messageId = randomUUID();
      await c.foto(c.dudu, jpeg("x"), "", { agora: depois(3), messageId });
      expect(await c.manda(c.dudu, "sim", { agora: depois(9) })).toContain("*A1* concluída");
      expect((await c.provas(a!.ref))[0]).toMatchObject({ providerMessageId: messageId, mensagemEm: depois(3).toISOString() });
      expect(b && (await c.estado(b.ref)).status).toBe("aberta");
    });

    it("a pergunta não guarda telefone", async () => {
      const [a] = await c.plano({ prova: "foto" });
      await c.cobrar(c.dudu, a!.ref);
      const messageId = `false_${c.dudu.telefone}@c.us_ABC`;
      await c.foto(c.dudu, jpeg("x"), "", { messageId, idDoProvedor: "ABC", media: { kind: "image", mimeType: "image/jpeg", mediaMessageId: "ABC" } });
      const abertas = await c.store.acoes.interacoesAbertas(c.org, c.dudu.usuarioId, depois(2));
      expect(abertas).toHaveLength(1);
      expect(JSON.stringify(abertas)).not.toContain(c.dudu.telefone);
      c.midias.set("ABC", { bytes: jpeg("x"), mimeType: "image/jpeg" });
      expect(await c.manda(c.dudu, "sim", { agora: depois(2) })).toContain("*A1* concluída");
      expect((await c.provas(a!.ref))[0]!.providerMessageId).toBe("ABC");
    });

    it("mais de uma cobrada: pergunta qual, e o código ou o número liga a foto", async () => {
      const [a, b] = await c.plano({ prova: "foto" }, { oQue: "Conferir o cocho", prova: "foto" });
      await c.cobrar(c.dudu, a!.ref, b!.ref);
      expect(await c.foto(c.dudu, jpeg("x"))).toContain("Sobre qual ação você está falando?");
      expect(await c.manda(c.dudu, "a2")).toContain("*A2* concluída");
      expect((await c.estado(a!.ref)).status).toBe("aberta");
      expect(await c.manda(c.dudu, "feito")).toContain("me mande a prova combinada");
      expect(await c.foto(c.dudu, jpeg("y"))).toContain("*A1* concluída");
    });

    it("`feito` sozinho com várias cobradas pergunta; sem cobrança, segue para o agente", async () => {
      const [a, b] = await c.plano({}, {});
      expect(await c.manda(c.dudu, "feito")).toBeNull();
      await c.cobrar(c.dudu, a!.ref, b!.ref);
      expect(await c.manda(c.dudu, "feito")).toContain("Sobre qual ação");
      expect(await c.manda(c.dudu, "2")).toContain("*A2*");
    });

    it("foto que cita a cobrança de uma ação conclui; de várias, pergunta", async () => {
      const [a, b] = await c.plano({ prova: "foto" }, { prova: "foto" }, { prova: "foto" });
      const quoted = { messageId: "cobranca", kind: "text" as const };
      c.citadas.push(a!.ref);
      expect(await c.foto(c.dudu, jpeg("x"), "", { quoted })).toContain("*A1* concluída");
      c.citadas.splice(0, 1, b!.ref, { planoId: b!.ref.planoId, acaoId: "A3" });
      expect(await c.foto(c.dudu, jpeg("y"), "", { quoted })).toContain("Sobre qual ação");
    });

    it("áudio só é prova quando foi combinado; texto livre só logo depois do pedido", async () => {
      const voz = { media: { kind: "audio" as const, mimeType: "audio/ogg" } };
      const [a] = await c.plano({ prova: "foto" }, {}, { prova: "pesagem em kg do lote: número" });
      await c.cobrar(c.dudu, a!.ref);
      await c.manda(c.dudu, "feito A1");
      expect(await c.manda(c.dudu, "", voz)).toBeNull();
      expect(await c.manda(c.dudu, "choveu demais ontem")).toBeNull();
      expect(await c.manda(c.dudu, "5")).toContain("me mande a prova combinada: foto");

      await c.manda(c.dudu, "feito A2");
      expect(await c.manda(c.dudu, "qual o preço do sal?")).toBeNull();
      expect(await c.manda(c.dudu, "lavei todos", { agora: depois(40) })).toBeNull();
      expect(await c.manda(c.dudu, "lavei todos", { agora: depois(20) })).toContain("Isso é a prova da *A2*");
      expect(await c.manda(c.dudu, "sim", { agora: depois(21) })).toContain("*A2* concluída");

      await c.manda(c.dudu, "feito A3");
      expect(await c.manda(c.dudu, "42")).toContain("*A3* concluída");
    });

    it("código solto diz o que dá para fazer com a ação", async () => {
      await c.plano({});
      expect(await c.manda(c.dudu, "a1")).toBe("*A1* · Lavar os bebedouros, até 18/12\nResponda *feito A1*, *prazo A1 25/12* ou *passar A1 Maria*.");
    });

    it("a pergunta vence em 24 h, e a de outra pessoa não se responde", async () => {
      const [a] = await c.plano({ prova: "foto" });
      await c.cobrar(c.dudu, a!.ref);
      await c.foto(c.dudu, jpeg("x"));
      const [i] = await c.store.acoes.interacoesAbertas(c.org, c.dudu.usuarioId, depois(2));
      const { responderInteracao } = await import("../acoes/atender.js");
      const alheia = { msg: c.mensagem(c.ana, "1"), pessoa: c.ana, organizationId: c.org, correlationId: "c", agora: depois(2) };
      expect((await responderInteracao(c.deps, alheia, { dono: "interacao", id: i!.id, resposta: "confirmar" })).textos).toEqual([TEXTOS_DA_CONVERSA.pergunta_encerrada()]);
      expect(await c.manda(c.dudu, "1", { agora: depois(24 * 60 + 2) })).toBeNull();
      expect((await c.estado(a!.ref)).status).toBe("aberta");
    });
  });

  describe("item 23: volume e duas instâncias", () => {
    it("1.200 eventos depois, a ação antiga aparece e é concluída", { timeout: 120_000 }, async () => {
      const [a] = await c.plano({ prova: "foto" });
      const [b] = await c.plano({ de: c.ana });
      const [movimentado] = await c.store.acoes.listarRetratos(c.org, { planoId: b!.ref.planoId });
      const { versao: _versao, ...plano } = movimentado!;
      for (let versao = 2; versao <= 1201; versao += 1) {
        await c.store.appendAuditLog(c.org, { correlationId: "volume", eventType: "plano_acao.evento", payload: { tipo: "acao_atualizada", planoId: plano.id, versao, plano } });
      }
      expect(await c.manda(c.dudu, "pendências")).toContain("A1 · Lavar os bebedouros");
      expect(await c.foto(c.dudu, jpeg("x"), "feito A1")).toContain("concluída");
      expect((await c.estado(a!.ref)).status).toBe("concluida");
    });

    it("duas instâncias mudando o mesmo plano juntas não perdem nada", async () => {
      const acoes = await c.plano(...Array.from({ length: 10 }, () => ({ prova: "foto" })));
      const respostas = await Promise.all(acoes.map((a, i) => c.foto(c.dudu, jpeg(`foto ${i}`), `feito ${a.codigo}`, { em: i % 2 ? c.store : c.outra })));
      expect(respostas.every((r) => r!.includes("concluída"))).toBe(true);
      const [p] = await c.store.acoes.listarRetratos(c.org);
      expect(p).toMatchObject({ versao: 11 });
      expect(p!.acoes.every((a) => a.status === "concluida")).toBe(true);
    });
  });

  it("pela porta de verdade, os três avisos saem para a pessoa certa", async () => {
    const sessao = `numero-${randomUUID().slice(0, 8)}`;
    const sessions = { [sessao]: "internal" as const };
    await c.store.registrarSessaoWaha(c.maxima, { sessionName: sessao, riskProfile: "internal" });
    const driver = new InMemoryChannelDriver({ sessions });
    c.deps.avisar = avisoPeloPorteiro(
      criarPorteiro({
        store: c.store,
        canal: new WhatsAppChannelAdapter({ driver, queue: new InMemoryMessageQueue(), sessions }),
        now: () => AGORA,
        espacar: false,
        rotinasLigadas: () => false,
        registrarNoHistorico: async () => undefined,
        enderecoPrivado: async (_, telefone) => ({ sessao, chatId: `${telefone}@c.us` }),
        segredoDeTeste: segredoDeTesteDe("ab".repeat(32)),
      }),
    );
    await c.plano({});
    expect(await c.manda(c.dudu, "passar A1 Ana")).toContain("Pedi para Carla Souza");
    expect(await c.manda(c.carla, "ACEITA P1")).toContain("Já avisei Dudu Lima");
    expect(driver.getSentMessages().map((m) => m.chatId)).toEqual([c.carla, c.dudu, c.ana].map((p) => `${p.telefone}@c.us`));
  });

  it("outra Organização não alcança a ação nem o pedido pelo mesmo código", async () => {
    await c.plano({});
    await c.manda(c.dudu, "prazo A1 28/12");
    for (const t of ["feito A1 pronto", "ACEITA P1"]) expect(await c.manda(c.consultor, t)).toContain("Não achei");
  });

  it("nem auditoria nem plano guardam telefone ou o comando escrito", async () => {
    await c.plano({ prova: "foto" });
    await c.foto(c.dudu, jpeg("x"), "feito A1 trabalho-escrito-na-legenda");
    const tudo = JSON.stringify(await c.store.listAuditLogs(c.org, { limit: 200 }));
    expect(tudo).toContain("acao.prova_recebida");
    for (const p of [c.dudu, c.carla]) expect(tudo).not.toContain(p.telefone);
    expect(tudo).not.toContain("trabalho-escrito-na-legenda");
  });
});

describe("aviso pelo porteiro", () => {
  const base = { envioId: randomUUID() };
  it.each<[ResultadoDoAviso, ResultadoDoPorteiro]>([
    [{ tipo: "enviado" }, { tipo: "enviado", ...base, sessao: "s", providerMessageId: null }],
    [{ tipo: "adiado", ate: AGORA }, { tipo: "adiado", ...base, ate: AGORA, motivo: "fora_do_horario" }],
    [{ tipo: "enviado" }, { tipo: "duplicado", ...base, entrega: "aceita" }],
    [{ tipo: "adiado", ate: null }, { tipo: "duplicado", ...base, entrega: null }],
    [{ tipo: "nao_saiu" }, { tipo: "duplicado", ...base, entrega: "falhou" }],
    [{ tipo: "nao_saiu" }, { tipo: "bloqueado", ...base, motivo: "pessoa_pediu_parar" }],
    [{ tipo: "nao_saiu" }, { tipo: "registrado", ...base }],
    [{ tipo: "nao_saiu" }, { tipo: "falhou", ...base, erro: "x" }],
    [{ tipo: "incerto" }, { tipo: "incerto", ...base }],
  ])("%o para %o", async (esperado, resultado) => {
    const pedidos: PedidoDeEnvio[] = [];
    const avisar = avisoPeloPorteiro({ enviar: async (p) => (pedidos.push(p), resultado) });
    const aviso = { organizationId: randomUUID(), usuarioId: randomUUID(), acao: { planoId: randomUUID(), acaoId: "A1" }, texto: "oi", assunto: "assunto", chave: "k", correlationId: "c" };
    expect(await avisar(aviso)).toEqual(esperado);
    expect(PedidoDeEnvioSchema.parse(pedidos[0])).toMatchObject({ classe: "aviso_sistema", destino: { tipo: "pessoa", usuarioId: aviso.usuarioId }, chaveIdempotencia: "k" });
  });
});

it("textos próprios desta conversa não citam lugar que a pessoa não usa e cabem na mensagem", () => {
  const T = TEXTOS_DA_CONVERSA;
  const falhas = (["nao_baixou", "nao_guardou", "grande", "formato", "localizacao"] as const).map((m) => T.arquivo_falhou(17, m));
  const textos = [
    ...falhas, T.so_no_privado(), T.privado_falhou(), T.prova_recusada(17), T.sobre_a_acao(17, "x".repeat(400), HOJE), T.ja_e_sua(17), T.ficou_sua(17), T.nomes_iguais(17),
    T.ou_nome_e_cargo(17), T.pergunta_encerrada(), T.opcao_invalida(),
  ];
  for (const t of textos) {
    expect(termosProibidosAoCliente(t)).toEqual([]);
    expect(t.length).toBeLessThanOrEqual(600);
  }
});
