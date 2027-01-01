/** Porta única (SAA-257, itens 2 a 4): em memória e, no CI, no Postgres com dois acessos ao mesmo banco. */
import { randomUUID } from "node:crypto";
import { CLASSES_ENVIO } from "@maxima/governance-db";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { emCadaStore } from "./autorizacao-harness.js";
import { criarAmbiente, erroHttp, MEIO_DIA, MIN, NOITE, sempre, type AmbienteDaPorta } from "./porteiro-ambiente.js";
import { marcar } from "../porteiro/contexto.js";
import { CLASSES_DE_ENVIO, type PedidoDeEnvio } from "../porteiro/contrato.js";
import { credencialDoOperador } from "../porteiro/credencial.js";
import type { CredencialOperador } from "../porteiro/porta.js";
import { criarRecibos, guardaDoBanco, type GuardaDeRecibos } from "../porteiro/recibos.js";

it("a porta e o banco conhecem as mesmas classes, na mesma ordem de prioridade", () => {
  expect(CLASSES_DE_ENVIO).toEqual(CLASSES_ENVIO);
});

emCadaStore("porta de envio", (novoAmbiente) => {
  let f: AmbienteDaPorta;
  beforeEach(async () => {
    f = await criarAmbiente((await novoAmbiente()).stores);
  });
  const manual = (extra: Partial<PedidoDeEnvio> = {}) => f.pedido({ classe: "operador_manual", origem: "admin:whatsapp-kit", ...extra });
  const aviso = (extra: Partial<PedidoDeEnvio> = {}) => f.pedido({ classe: "aviso_sistema", origem: "pedido-agente:1", ...extra });
  const liberacao = (extra: Partial<PedidoDeEnvio> = {}) => f.pedido({ classe: "liberacao", origem: "liberacao:1", ...extra });

  describe("mesma chave", () => {
    it("duas instâncias juntas: sai uma vez", async () => {
      await f.aplicar();
      const pedido = f.pedido();
      const rs = await Promise.all([f.porta, f.porta2, f.porta, f.porta2].map((p) => p.enviar(pedido)));
      expect(rs.map((r) => r.tipo).sort()).toEqual(["duplicado", "duplicado", "duplicado", "enviado"]);
      expect(f.enviadas()).toEqual([{ sessionId: f.sessao, chatId: f.ana.chat, text: "Bom dia", correlationId: "correlacao" }]);
      expect(await f.linhas()).toHaveLength(1);
      expect(f.historico).toHaveLength(1);
    });

    it("canal recusou: a mesma chave tenta de novo, sem nova decisão, até 3 vezes", async () => {
      await f.aplicar();
      const pedido = f.pedido();
      for (let i = 0; i < 3; i += 1) {
        f.driver.failNextSend(erroHttp(422));
        expect((await f.porta.enviar(pedido)).tipo).toBe("falhou");
        f.relogio.agora = new Date(f.relogio.agora.getTime() + 6 * MIN);
      }
      expect((await f.porta.enviar(pedido)).tipo).toBe("duplicado");
      expect(f.enviadas()).toEqual([]);
      expect(f.historico).toEqual([]);
      expect((await f.auditoria("porteiro.decisao")).filter((p) => p.decisao === "enviar")).toHaveLength(1);
    });

    it.each([408, 400, 500, 503, null])("resposta em dúvida (%s): fica incerta e nunca repete", async (status) => {
      await f.aplicar();
      const pedido = f.pedido();
      f.driver.failNextSend(status === null ? new Error("tempo esgotado") : erroHttp(status));
      const r = await f.porta.enviar(pedido);
      expect(r).toEqual({ tipo: "incerto", envioId: expect.any(String) });
      f.relogio.agora = new Date(MEIO_DIA.getTime() + 30 * MIN);
      expect(await f.porta2.enviar(pedido)).toMatchObject({ tipo: "duplicado", entrega: "incerta" });
      expect(await f.porta.repetirRecusadas(f.org.id, sempre)).toEqual({ enviadas: 0, falhas: 0, bloqueadas: 0, restantes: 0 });
      expect(f.enviadas()).toEqual([]);
    });

    it("erro antes da chamada é recusa certa e também gasta tentativa", async () => {
      await f.aplicar();
      const semCanal = f.abrirPorta(f.store, { canal: { sendNow: async () => { throw new Error("Unknown session"); } } });
      const r = await semCanal.enviar(f.pedido());
      expect(r).toMatchObject({ tipo: "falhou", erro: "Unknown session" });
      expect((await f.linhas())[0]).toMatchObject({ entrega: "falhou", tentativas: 1 });
    });
  });

  describe("origem, operador e contrato", () => {
    it.each([
      ["rotina", ""], ["rotina", "rotina:"], ["rotina", "cobranca:1"], ["cobranca", "rotina:1"], ["follow_up", "agente:1"], ["aviso_sistema", "qualquer"],
      ["liberacao", "rotina:1"], ["liberacao_relogio", "admin:1"],
    ] as const)("%s com origem '%s' é recusada e a recusa fica na auditoria", async (classe, origem) => {
      await f.aplicar();
      const r = await f.porta.enviar(f.pedido({ classe, origem }));
      expect(r).toEqual({ tipo: "bloqueado", envioId: null, motivo: origem ? "origem_invalida" : "conteudo_invalido" });
      expect(f.enviadas()).toEqual([]);
      expect(await f.auditoria("porteiro.decisao")).toMatchObject([{ classe, decisao: "bloquear" }]);
    });

    it("operador_manual só com credencial nascida de operador da equipe", async () => {
      expect(await f.porta.enviar(manual())).toMatchObject({ tipo: "bloqueado", motivo: "operador_nao_identificado" });
      const verdadeira = f.credencial();
      for (const falsa of [{}, { ...verdadeira }, structuredClone(verdadeira), Object.create(verdadeira) as object]) {
        expect(await f.porta.enviarComoOperador(falsa as CredencialOperador, manual())).toMatchObject({ tipo: "bloqueado", motivo: "operador_nao_identificado" });
      }
      // A credencial não abre outra classe.
      expect(await f.porta.enviarComoOperador(verdadeira, f.pedido())).toMatchObject({ tipo: "bloqueado" });
      expect(f.enviadas()).toEqual([]);
      for (const operador of [undefined, { tipo: "dev" }]) {
        expect(() => credencialDoOperador({ get: (() => operador) as never })).toThrow("operador identificado");
      }
      expect((await f.porta.enviarComoOperador(verdadeira, manual())).tipo).toBe("enviado");
      expect((await f.linhas())[0]).toMatchObject({ classe: "operador_manual", referencia: { operadorId: f.operadorId } });
    });

    it("telefone solto não é destino", async () => {
      await f.aplicar();
      expect(await f.porta.enviar(f.pedido({ destino: { tipo: "pessoa", usuarioId: "5500000000000" } }))).toMatchObject({ motivo: "conteudo_invalido" });
      expect(JSON.stringify(await f.auditoria("porteiro.decisao"))).not.toContain("5500000000000");
    });
  });

  describe("modo da Organização", () => {
    it.each(["rotina", "cobranca", "follow_up"] as const)("%s só sai em aplicar e com as rotinas ligadas", async (classe) => {
      const pedido = () => f.pedido({ classe, origem: `${classe}:1` });
      expect(await f.porta.aplicando(f.org.id)).toBe(false);
      const chave = pedido();
      expect((await f.porta.enviar(chave)).tipo).toBe("registrado");
      await f.aplicar();
      expect(await f.porta.aplicando(f.org.id)).toBe(true);
      expect((await f.abrirPorta(f.store, { rotinasLigadas: () => false }).enviar(pedido())).tipo).toBe("registrado");
      expect(f.enviadas()).toEqual([]);
      // A medição não fecha a chave.
      expect((await f.porta.enviar(chave)).tipo).toBe("enviado");
    });

    it("aviso_sistema em registrar sai fora do horário e mede a regra; em aplicar, espera", async () => {
      f.relogio.agora = NOITE;
      expect((await f.porta.enviar(aviso({ nivelMinimo: 4 }))).tipo).toBe("enviado");
      expect(await f.auditoria("porteiro.decisao")).toMatchObject([{ decisao: "enviar", calculada: { tipo: "bloquear", motivo: "sem_permissao" } }]);
      await f.aplicar();
      expect(await f.porta.enviar(aviso())).toMatchObject({ tipo: "adiado", motivo: "fora_do_horario", ate: new Date("2026-12-22T10:00:00Z") });
    });

    it("em registrar, aviso não passa por cima de quem pediu para parar nem de destino errado", async () => {
      await f.store.envios.aplicarPreferencia(f.org.id, f.ana.id, "parar", MEIO_DIA);
      expect(await f.porta.enviar(aviso({ nivelMinimo: 4 }))).toMatchObject({ tipo: "bloqueado", motivo: "pessoa_pediu_parar" });
      expect(await f.porta.enviar(aviso({ destino: { tipo: "pessoa", usuarioId: randomUUID() } }))).toMatchObject({ motivo: "destino_invalido" });
    });

    it("em registrar, só à tarde e pausar valem no aviso, e o adiado sai na hora", async () => {
      const MANHA = new Date("2026-12-21T12:00:00Z");
      f.relogio.agora = MANHA;
      await f.store.envios.aplicarPreferencia(f.org.id, f.ana.id, "so_tarde", MANHA);
      expect(await f.porta.enviar(aviso())).toMatchObject({ tipo: "adiado", motivo: "preferencia_pessoa", ate: MEIO_DIA });
      expect((await f.porta.enviar(liberacao())).tipo).toBe("enviado");
      expect((await f.porta.enviarComoOperador(f.credencial(), manual())).tipo).toBe("enviado");
      f.relogio.agora = MEIO_DIA;
      expect(await f.porta.sairAdiadas(f.org.id, sempre)).toMatchObject({ enviadas: 1 });
      expect((await f.porta.enviar(aviso())).tipo).toBe("enviado");
      f.relogio.agora = NOITE;
      expect(await f.porta.enviar(aviso())).toMatchObject({ tipo: "adiado", ate: new Date("2026-12-22T15:00:00Z") });
      await f.store.envios.aplicarPreferencia(f.org.id, f.ana.id, "pausar", NOITE);
      expect(await f.porta.enviar(aviso())).toMatchObject({ tipo: "bloqueado", motivo: "pessoa_pausou" });
    });

    it("operador e liberação saem em qualquer modo e horário, mesmo para quem parou", async () => {
      f.relogio.agora = NOITE;
      await f.store.envios.aplicarPreferencia(f.org.id, f.ana.id, "parar", MEIO_DIA);
      expect((await f.porta.enviarComoOperador(f.credencial(), manual())).tipo).toBe("enviado");
      expect((await f.porta.enviar(liberacao())).tipo).toBe("enviado");
      expect(await f.porta.enviar(liberacao({ classe: "liberacao_relogio" }))).toMatchObject({ tipo: "adiado" });
    });
  });

  describe("destino por cadastro", () => {
    it("pessoa da Máxima: só com Carteira, com o nível da Carteira e a preferência de casa", async () => {
      await f.aplicar();
      const consultor = await f.pessoa("Consultor", 4, f.interna);
      const destino = { tipo: "pessoa", usuarioId: consultor.id, organizacaoDaPessoa: f.interna.id } as const;
      expect(await f.porta.enviar(f.pedido({ destino }))).toMatchObject({ motivo: "destino_invalido" });
      await f.store.createCarteira(f.interna.id, { usuarioId: consultor.id, targetOrganizationId: f.org.id, nivelPermissao: 2 });
      expect(await f.porta.enviar(f.pedido({ destino, nivelMinimo: 3 }))).toMatchObject({ motivo: "sem_permissao" });
      expect((await f.porta.enviar(f.pedido({ destino, nivelMinimo: 2 }))).tipo).toBe("enviado");
      expect(f.enviadas()[0]!.chatId).toBe(consultor.chat);
      await f.store.envios.aplicarPreferencia(f.interna.id, consultor.id, "parar", MEIO_DIA);
      expect(await f.porta.enviar(f.pedido({ destino }))).toMatchObject({ motivo: "pessoa_pediu_parar" });
    });

    it("pessoa de outra fazenda, desativada, ou por número de outra Organização não recebe", async () => {
      await f.aplicar();
      const deFora = await f.pessoa("De fora", 4, f.outra);
      expect(await f.porta.enviar(f.pedido({ destino: { tipo: "pessoa", usuarioId: deFora.id } }))).toMatchObject({ motivo: "destino_invalido" });
      expect(await f.porta.enviar(f.pedido({ destino: { tipo: "pessoa", usuarioId: deFora.id, organizacaoDaPessoa: f.outra.id } }))).toMatchObject({ motivo: "destino_invalido" });
      const porOutroNumero = f.abrirPorta(f.store, { enderecoPrivado: async (_o, t) => ({ sessao: f.sessaoDaOutra, chatId: `${t}@c.us` }) });
      expect(await porOutroNumero.enviar(f.pedido())).toMatchObject({ motivo: "destino_invalido" });
      await f.store.updateUsuario(f.org.id, f.ana.id, { ativo: false });
      expect(await f.porta.enviar(f.pedido())).toMatchObject({ motivo: "destino_inativo" });
      expect(f.enviadas()).toEqual([]);
    });

    it("podeReceber segue cadastro, parar, pausa e volta", async () => {
      const ana = { usuarioId: f.ana.id };
      const pode = () => f.porta.podeReceber(f.org.id, ana);
      expect(await pode()).toBe(true);
      expect(await f.porta.podeReceber(f.org.id, { usuarioId: randomUUID() })).toBe(false);
      expect(await f.porta.podeReceber(f.org.id, { usuarioId: "5500000000000" })).toBe(false);
      await f.store.envios.aplicarPreferencia(f.org.id, f.ana.id, "pausar", MEIO_DIA);
      expect(await pode()).toBe(false);
      f.relogio.agora = new Date(MEIO_DIA.getTime() + 7 * 24 * 60 * MIN);
      expect(await pode()).toBe(true);
      await f.store.envios.aplicarPreferencia(f.org.id, f.ana.id, "parar", f.relogio.agora);
      expect(await pode()).toBe(false);
      await f.store.envios.aplicarPreferencia(f.org.id, f.ana.id, "voltar", f.relogio.agora);
      expect(await pode()).toBe(true);
    });
  });

  describe("grupo nunca recebe conteúdo sensível ou de liberação", () => {
    const conversaDoGrupo = async (chatId: string) =>
      (await f.store.registrarMensagemWhatsapp(f.org.id, { sessionName: f.sessao, chatId, canal: "whatsapp_group", direcao: "inbound", texto: "oi" })).conversa.id;

    it("por grupo, conversa, teste e cadastro com chat de grupo, em todas as classes", async () => {
      await f.aplicar();
      const g = await f.grupo();
      const sensivel = { sensivel: true };
      const destino = { tipo: "grupo", grupoId: g.id } as const;
      const recusado = { tipo: "bloqueado", motivo: "sensivel_em_grupo" };
      for (const [classe, origem] of [["rotina", "rotina:1"], ["cobranca", "cobranca:1"], ["follow_up", "follow_up:1"], ["aviso_sistema", "pedido-agente:1"]] as const) {
        expect(await f.porta.enviar(f.pedido({ classe, origem, destino, ...sensivel }))).toMatchObject(recusado);
      }
      for (const classe of ["liberacao", "liberacao_relogio"] as const) {
        expect(await f.porta.enviar(liberacao({ classe, destino }))).toMatchObject(recusado);
      }
      const credencial = f.credencial();
      const conversaId = await conversaDoGrupo(g.wahaGroupId);
      expect(await f.porta.enviarComoOperador(credencial, manual({ destino, ...sensivel }))).toMatchObject(recusado);
      expect(await f.porta.enviarComoOperador(credencial, manual({ destino: { tipo: "conversa", conversaId }, ...sensivel }))).toMatchObject(recusado);
      for (const chatId of [g.wahaGroupId, `${g.wahaGroupId.toUpperCase()} `, "120363@newsletter", "status@broadcast", "1203630000-1500000000"]) {
        const teste = manual({ origem: "admin:whatsapp-teste", destino: { tipo: "teste", sessionName: f.sessao, chatId }, ...sensivel });
        expect(await f.porta.enviarComoOperador(credencial, teste), chatId).toMatchObject(recusado);
      }
      const chatErrado = f.abrirPorta(f.store, { enderecoPrivado: async () => ({ sessao: f.sessao, chatId: g.wahaGroupId }) });
      expect(await chatErrado.enviar(f.pedido(sensivel))).toMatchObject(recusado);
      expect(await chatErrado.enviar(liberacao())).toMatchObject(recusado);
      expect(f.enviadas()).toEqual([]);
      // Quem chama esqueceu de marcar: a porta reconhece pelo texto.
      expect(await f.porta.enviar(f.pedido({ destino, conteudo: { texto: "A senha: porteira do sistema de balança." } }))).toMatchObject(recusado);
      // Sem ser sensível, o grupo recebe.
      expect((await f.porta.enviar(f.pedido({ destino }))).tipo).toBe("enviado");
    });

    it("o destino de teste não guarda o contato", async () => {
      const teste = manual({ origem: "admin:whatsapp-teste", destino: { tipo: "teste", sessionName: f.sessao, chatId: "5500099990000@c.us" } });
      expect((await f.porta.enviarComoOperador(f.credencial(), teste)).tipo).toBe("enviado");
      expect(JSON.stringify([await f.linhas(), await f.auditoria("porteiro.decisao")])).not.toContain("5500099990000");
      const semPrefixo = manual({ destino: { tipo: "teste", sessionName: f.sessao, chatId: "5500099990000@c.us" } });
      expect(await f.porta.enviarComoOperador(f.credencial(), semPrefixo)).toMatchObject({ motivo: "destino_invalido" });
    });

    it("grupo que passou para outra Organização não recebe pela conversa antiga", async () => {
      const chatId = "120363099999999@g.us";
      const conversaId = await conversaDoGrupo(chatId);
      await f.store.registrarGrupoWhatsapp(f.outra.id, { wahaGroupId: chatId, nome: "De outra", sessionId: f.sessaoDaOutra, todasAreas: true });
      const r = await f.porta.enviarComoOperador(f.credencial(), manual({ origem: "admin:whatsapp-responder", destino: { tipo: "conversa", conversaId } }));
      expect(r).toMatchObject({ motivo: "destino_invalido" });
    });

    it("marca só quem pode; quem pediu para parar aparece pelo nome", async () => {
      await f.aplicar();
      const g = await f.grupo();
      const bia = await f.pessoa("Bia");
      await f.store.envios.aplicarPreferencia(f.org.id, bia.id, "parar", MEIO_DIA);
      const texto = `${marcar(f.ana.id)} e ${marcar(bia.id)}: falta a nota.`;
      await f.porta.enviar(f.pedido({ destino: { tipo: "grupo", grupoId: g.id }, conteudo: { texto }, mencionados: [f.ana.id, bia.id] }));
      expect(f.enviadas()).toMatchObject([{ chatId: g.wahaGroupId, text: `@${f.ana.telefone} e Bia: falta a nota.`, mentions: [f.ana.telefone] }]);
      expect((await f.linhas())[0]!.mencionados).toEqual([{ id: f.ana.id, organizationId: f.org.id }]);
    });
  });

  describe("entre a reserva e o canal", () => {
    /** Canal em que algo acontece enquanto a mensagem espera o ritmo do número. */
    const comEspera = (durante: () => Promise<unknown>) =>
      f.abrirPorta(f.store, {
        canal: {
          sendNow: async (m, o) => {
            await durante();
            await o?.antesDeEnviar?.();
            return f.driver.sendMessage(m);
          },
        },
      });

    it.each<[string, () => Promise<unknown>]>([
      ["pessoa_pediu_parar", () => f.store.envios.aplicarPreferencia(f.org.id, f.ana.id, "parar", MEIO_DIA)],
      ["pessoa_pausou", () => f.store.envios.aplicarPreferencia(f.org.id, f.ana.id, "pausar", MEIO_DIA)],
      ["destino_mudou", () => f.store.updateUsuario(f.org.id, f.ana.id, { telefoneWhatsapp: "5500088887777" })],
      ["destino_inativo", () => f.store.updateUsuario(f.org.id, f.ana.id, { ativo: false })],
      ["envio_desligado", () => f.store.envios.definirConfiguracaoEnvio(f.org.id, { modo: "registrar" }, f.operadorId)],
    ])("%s cancela", async (motivo, durante) => {
      await f.aplicar();
      const pedido = f.pedido();
      expect(await comEspera(durante).enviar(pedido)).toMatchObject({ tipo: "cancelado", motivo });
      expect([f.enviadas(), f.historico]).toEqual([[], []]);
      expect((await f.linhas())[0]).toMatchObject({ entrega: "cancelada", motivo });
      expect(await f.porta.enviar(pedido)).toMatchObject({ tipo: "duplicado", entrega: "cancelada" });
    });

    it("o horário fecha na espera: volta para a fila e sai às 7h, uma vez", async () => {
      await f.aplicar();
      f.relogio.agora = new Date("2026-12-21T21:59:00Z");
      const porta = comEspera(async () => void (f.relogio.agora = new Date("2026-12-21T22:00:30Z")));
      const pedidos = [f.pedido({ classe: "cobranca", origem: "cobranca:1" }), liberacao({ classe: "liberacao_relogio" })];
      const abre = new Date("2026-12-22T10:00:00Z");
      for (const pedido of pedidos) {
        f.relogio.agora = new Date("2026-12-21T21:59:00Z");
        expect(await porta.enviar(pedido)).toMatchObject({ tipo: "adiado", motivo: "fora_do_horario", ate: abre });
      }
      expect(f.enviadas()).toEqual([]);
      f.relogio.agora = abre;
      expect(await f.porta.sairAdiadas(f.org.id, sempre)).toMatchObject({ enviadas: 1 });
      // O lembrete da liberação é refeito por quem o mandou, com a mesma chave.
      expect((await f.porta.enviar(pedidos[1]!)).tipo).toBe("enviado");
      expect(f.enviadas().map((m) => m.text)).toEqual(["Bom dia", "Bom dia"]);
    });

    it("quem para durante a espera deixa de ser marcado, e o grupo recebe", async () => {
      await f.aplicar();
      const g = await f.grupo();
      await comEspera(() => f.store.envios.aplicarPreferencia(f.org.id, f.ana.id, "parar", MEIO_DIA)).enviar(
        f.pedido({ destino: { tipo: "grupo", grupoId: g.id }, conteudo: { texto: `${marcar(f.ana.id)}, bom dia` }, mencionados: [f.ana.id] }),
      );
      expect(f.enviadas()).toEqual([{ sessionId: f.sessao, chatId: g.wahaGroupId, text: "Ana, bom dia", correlationId: "correlacao" }]);
    });

    it("ganchos: autorizar veta, aoComecar roda por último e, se lançar, nada sai", async () => {
      await f.aplicar();
      const ordem: string[] = [];
      const aoComecar = vi.fn(async () => void ordem.push("aoComecar"));
      expect(await f.porta.enviar(f.pedido(), { autorizar: async () => false, aoComecar })).toMatchObject({ tipo: "cancelado", motivo: "nao_autorizado" });
      expect(aoComecar).not.toHaveBeenCalled();
      const quebra = async () => { throw new Error("registro indisponível"); };
      expect(await f.porta.enviar(f.pedido(), { aoComecar: quebra })).toMatchObject({ tipo: "falhou" });
      expect(f.enviadas()).toEqual([]);
      const ok = await f.porta.enviar(f.pedido(), { autorizar: async () => (ordem.push("autorizar"), true), aoComecar });
      expect([ok.tipo, ordem]).toEqual(["enviado", ["autorizar", "aoComecar"]]);
    });

    it("prazo que acaba na espera cancela, e prazo vencido nem reserva", async () => {
      await f.aplicar();
      const r = await comEspera(async () => void (f.relogio.agora = new Date(MEIO_DIA.getTime() + 11 * MIN))).enviar(
        f.pedido({ valeAte: new Date(MEIO_DIA.getTime() + 10 * MIN) }),
      );
      expect(r).toMatchObject({ tipo: "cancelado", motivo: "sem_prazo" });
      expect(await f.porta.enviar(f.pedido({ valeAte: MEIO_DIA }))).toMatchObject({ tipo: "bloqueado", motivo: "expirado" });
      expect(f.enviadas()).toEqual([]);
    });
  });

  describe("fuso e horário", () => {
    const comFuso = (fusoHorario: unknown) => f.store.updateOrganizacao(f.org.id, { parametrosMetodologia: { fusoHorario } });

    it("inválido bloqueia quem depende de horário; ausente vale Brasília", async () => {
      await f.aplicar();
      for (const fuso of ["America/Nao_Existe", 3]) {
        await comFuso(fuso);
        expect(await f.porta.enviar(f.pedido())).toMatchObject({ tipo: "bloqueado", motivo: "fuso_invalido" });
        expect(await f.porta.enviar(aviso())).toMatchObject({ motivo: "fuso_invalido" });
      }
      expect((await f.porta.enviar(liberacao())).tipo).toBe("enviado");
      expect((await f.porta.enviarComoOperador(f.credencial(), manual())).tipo).toBe("enviado");
      await comFuso("");
      expect((await f.porta.enviar(f.pedido())).tipo).toBe("enviado");
    });

    it.each([
      ["antes de adiantar", "2026-03-07T12:00:00Z", null], // 7h, ainda -5
      ["noite da véspera", "2026-03-08T01:00:00Z", "2026-03-08T11:00:00Z"], // 7h já em -4
      ["6h59 no dia da virada", "2026-03-08T10:59:00Z", "2026-03-08T11:00:00Z"],
      ["7h no dia da virada", "2026-03-08T11:00:00Z", null],
      ["noite antes de atrasar", "2026-10-31T23:30:00Z", "2026-11-01T12:00:00Z"], // 7h já em -5
      ["6h59 no dia em que atrasa", "2026-11-01T11:59:00Z", "2026-11-01T12:00:00Z"],
      ["18h59 no dia em que atrasa", "2026-11-01T23:59:00Z", null],
      ["19h no dia em que atrasa", "2026-11-02T00:00:00Z", "2026-11-02T12:00:00Z"],
    ])("horário de verão, %s", async (_caso, agora, ate) => {
      await f.aplicar();
      await comFuso("America/New_York");
      f.relogio.agora = new Date(agora);
      expect(await f.porta.enviar(f.pedido())).toMatchObject(ate ? { tipo: "adiado", ate: new Date(ate) } : { tipo: "enviado" });
    });

    it("sem prazo informado, vale até o fim do dia da Organização", async () => {
      await f.aplicar();
      await comFuso("America/New_York");
      f.relogio.agora = new Date("2026-03-08T15:00:00Z");
      await f.porta.enviar(f.pedido());
      expect((await f.linhas())[0]!.valeAte).toEqual(new Date("2026-03-09T04:00:00Z"));
    });
  });

  describe("depois do canal", () => {
    it("o histórico recebe o que foi aceito, nunca a liberação", async () => {
      await f.aplicar();
      await f.porta.enviar(f.pedido({ referencia: { agendamentoId: "a1" } }));
      await f.porta.enviar(liberacao({ conteudo: { texto: "Responda LIBERA K7QP" } }));
      expect(f.historico).toMatchObject([{ classe: "rotina", texto: "Bom dia", sessao: f.sessao, chatId: f.ana.chat, canal: "whatsapp_dm", referencia: { agendamentoId: "a1" } }]);
      expect(JSON.stringify([await f.linhas(), await f.auditoria("porteiro.decisao"), await f.auditoria("porteiro.entrega")])).not.toMatch(/K7QP|55000\d{8}/);
    });

    it("falha do histórico ou do registro não transforma envio aceito em nova tentativa", async () => {
      await f.aplicar();
      const erro = vi.spyOn(console, "error").mockImplementation(() => undefined);
      const pedido = f.pedido();
      const porta = f.abrirPorta(f.store, { registrarNoHistorico: async () => { throw new Error("fora do ar"); } });
      expect((await porta.enviar(pedido)).tipo).toBe("enviado");
      const gravar = vi.spyOn(f.store.envios, "concluirEntrega").mockRejectedValueOnce(new Error("fora do ar"));
      const outro = f.pedido();
      expect((await f.porta.enviar(outro)).tipo).toBe("enviado");
      gravar.mockRestore();
      expect((await f.porta.enviar(outro)).tipo).toBe("duplicado");
      expect(f.enviadas()).toHaveLength(2);
      expect(JSON.stringify(erro.mock.calls)).not.toMatch(/55000\d{8}/);
      erro.mockRestore();
    });

    describe("recibo na corrida com o código, em outra instância", () => {
      const guarda = (store = f.stores[0]) => guardaDoBanco(store, () => f.relogio.agora);
      const lida = (providerMessageId: string) => ({ sessao: f.sessao, providerMessageId, estado: "lida" as const, em: MEIO_DIA });
      /** Porta que envia por uma instância e deixa algo acontecer com o código já no provedor e ainda fora do banco. */
      const portaCom = (antesDeGravar: (id: string) => Promise<unknown>) =>
        f.abrirPorta(f.stores[0], {
          aposConcluir: criarRecibos(f.stores[0], guarda()).aposConcluir,
          canal: {
            sendNow: async (m, o) => {
              await o?.antesDeEnviar?.();
              const r = await f.driver.sendMessage(m);
              await antesDeGravar(r.providerMessageId);
              return r;
            },
          },
        });
      const confirmada = async () => expect((await f.linhas())[0]).toMatchObject({ entrega: "aceita", entregueEm: MEIO_DIA, lidaEm: MEIO_DIA });

      it("chega antes: fica guardado e é aplicado depois da entrega, uma vez ou várias", async () => {
        await f.aplicar();
        const recibos = criarRecibos(f.stores[1], guarda(f.stores[1]));
        let id = "";
        await portaCom(async (codigo) => {
          id = codigo;
          expect(await recibos.receber(lida(codigo))).toBeNull();
          expect(await recibos.receber(lida(codigo))).toBeNull();
        }).enviar(f.pedido());
        await confirmada();
        const antes = await f.linhas();
        await recibos.aposConcluir({ sessao: f.sessao, providerMessageId: id });
        await recibos.receber(lida(id));
        expect(await f.linhas()).toEqual(antes);
      });

      it("chega no meio: o envio termina entre a primeira busca e a gravação do recibo", async () => {
        await f.aplicar();
        let terminar = () => {};
        let avisar = (_codigo: string) => {};
        const codigoSaiu = new Promise<string>((ok) => (avisar = ok));
        const envio = portaCom(async (codigo) => {
          const liberado = new Promise<void>((ok) => (terminar = ok));
          avisar(codigo);
          await liberado;
        }).enviar(f.pedido());
        const id = await codigoSaiu;
        const doBanco = guarda(f.stores[1]);
        const noMeio: GuardaDeRecibos = {
          ...doBanco,
          guardar: async (recibo) => {
            // Quem envia já gravou o código e não achou recibo guardado.
            terminar();
            await envio;
            expect((await f.linhas())[0]).toMatchObject({ entrega: "aceita", lidaEm: null });
            await doBanco.guardar(recibo);
          },
        };
        expect(await criarRecibos(f.stores[1], noMeio).receber(lida(id))).toMatchObject({ lidaEm: MEIO_DIA });
        await confirmada();
      });

      it("de sessão sem cadastro não é guardado nem quebra", async () => {
        const recibos = criarRecibos(f.stores[1], guarda(f.stores[1]));
        expect(await recibos.receber({ ...lida("MSG-X"), sessao: "sem-cadastro" })).toBeNull();
      });
    });
  });
});
