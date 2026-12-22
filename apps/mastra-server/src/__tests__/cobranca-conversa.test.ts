/** Cobrança e "avisa o Fulano" pelo caminho inteiro: webhook, agente, confirmação, porta, provedor e Envios do Admin. */
import { EnviosRespostaSchema } from "@maxima/shared-types";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { criarPlano, listarPlanos } from "../metodologia/index.js";
import { emCadaStore } from "./autorizacao-harness.js";
import { as, montarSemana, now, recibo, type Pessoa, type Saida, type Semana } from "./semana-harness.js";

emCadaStore(
  "cobrança e aviso pela conversa",
  (novoAmbiente) => {
    let s: Semana;
    beforeEach(async () => {
      for (const nivel of ["log", "info", "warn", "error"] as const) vi.spyOn(console, nivel).mockImplementation(() => undefined);
      as("2027-03-02", "06:30");
      s = await montarSemana((await novoAmbiente()).stores);
      await s.ligarEnvio();
    });
    afterEach(async () => {
      vi.restoreAllMocks();
      await s.parar();
    });

    const textos = (saidas: Saida[]) => saidas.map((x) => [x.para, x.texto]);
    const para = (p: Pessoa) => s.livro.filter((x) => x.para === p.telefone);
    const envios = async () => EnviosRespostaSchema.parse(await s.ok(s.b.admin(s.operador1, "GET", s.naOrg("/envios?aba=recentes")))).envios;

    it("avisa o Fulano: prévia com texto e destinatário, confirmação e uma mensagem só, com quem pediu", async () => {
      as("2027-03-02", "09:00");
      expect(textos(await s.diz(s.escritorio, "Max, avisa o Bento que o caminhão chega às 14h"))).toEqual([
        [s.escritorio.telefone, 'Vou mandar para Bento Lima:\n"o caminhão chega às 14h"\n*1* Enviar  *3* Não enviar'],
      ]);
      expect(await envios()).toEqual([]);
      // Outra pessoa responder não confirma.
      await s.diz(s.gerente, "1");
      expect(para(s.vaqueiro)).toEqual([]);

      const saiu = textos(await s.diz(s.escritorio, "1", { em: s.b }));
      expect(saiu).toHaveLength(2);
      expect(saiu).toEqual(expect.arrayContaining([
        [s.vaqueiro.telefone, "Marta Reis pediu para te avisar:\no caminhão chega às 14h"],
        [s.escritorio.telefone, "Pronto, avisei Bento Lima."],
      ]));
      await s.diz(s.escritorio, "1");
      expect(para(s.vaqueiro)).toHaveLength(1);
      expect(await envios()).toMatchObject([{ tipo: "Aviso", destinatario: "Bento Lima", situacao: "enviado", respostas: null }]);
      const [envio] = await s.store.envios.listarEnvios(s.org);
      expect(envio).toMatchObject({ classe: "aviso_sistema", referencia: { deUsuarioId: s.escritorio.id } });
    });

    it("agente que muda a prévia não muda o que a pessoa lê e confirma", async () => {
      as("2027-03-02", "09:00");
      const [previa] = await s.diz(s.escritorio, "avisa o Bento que resumindo, chega às 14h");
      await s.diz(s.escritorio, "1");
      const mostrado = /"([\s\S]*)"/.exec(previa!.texto)![1];
      expect(para(s.vaqueiro)[0]!.texto).toBe(`Marta Reis pediu para te avisar:\n${mostrado}`);
    });

    it("confirmar mudando o texto não envia; o pedido novo tem outra prévia, e só ela sai", async () => {
      as("2027-03-02", "09:00");
      await s.diz(s.escritorio, "avisa o Bento que o caminhão chega às 14h");
      await s.diz(s.escritorio, "1, mas diz que é às 16h");
      expect(para(s.vaqueiro)).toEqual([]);
      const [previa] = await s.diz(s.escritorio, "avisa o Bento que o caminhão chega às 16h");
      expect(previa!.texto).toContain('"o caminhão chega às 16h"');
      await s.diz(s.escritorio, "1");
      expect(para(s.vaqueiro).map((x) => x.texto)).toEqual(["Marta Reis pediu para te avisar:\no caminhão chega às 16h"]);
    });

    it("não prepara aviso para outra Organização, para quem não tem cadastro nem a pedido de quem não tem; 3 desiste", async () => {
      as("2027-03-02", "09:00");
      const criarFora = async (nome: string, telefone: string): Promise<Pessoa> => ({ ...(await s.store.createUsuario(s.alheia, { nome, telefoneWhatsapp: telefone })), org: s.alheia, nome, telefone });
      const deFora = await criarFora("Pessoa De Fora", `${s.dono.telefone.slice(0, 10)}991`);
      const semCadastro: Pessoa = { id: "", org: "", nome: "Contato", telefone: `${s.dono.telefone.slice(0, 10)}992` };
      for (const nome of ["Pessoa De Fora", "Fulano Sem Cadastro"]) {
        expect(textos(await s.diz(s.escritorio, `avisa o ${nome} que o caminhão chegou`))).toEqual([
          [s.escritorio.telefone, `Não achei ${nome} no cadastro da Organização. Nada foi enviado.`],
        ]);
        await s.diz(s.escritorio, "1");
      }
      for (const quem of [deFora, semCadastro]) {
        await s.diz(quem, "avisa o Bento que o caminhão chegou");
        await s.diz(quem, "1");
      }
      await s.diz(s.escritorio, "avisa o Bento que o caminhão chegou");
      expect((await s.diz(s.escritorio, "3")).map((x) => x.texto)).toEqual(["Certo, não mandei nada."]);
      await s.diz(s.escritorio, "1");
      expect(para(s.vaqueiro)).toEqual([]);
      expect(s.livro.filter((x) => x.texto.includes("pediu para te avisar"))).toEqual([]);
      expect(await envios()).toEqual([]);
    });

    it("resposta em texto livre cai na ação citada; Envios mostra respondida sem afirmar leitura", async () => {
      const acao = (oQue: string, p: Pessoa) => ({ oQue, quem: { nome: p.nome, usuarioId: p.id }, quando: "2027-03-02", prioridade: "alta" as const });
      await criarPlano(
        s.store,
        s.org,
        { titulo: "Rotina do retiro", problema: "Meta não atingida", acoes: [acao("Lavar os bebedouros", s.vaqueiro), acao("Consertar a cerca", s.vaqueiro), acao("Conferir o cocho", s.tratador)] },
        { correlationId: "conversa", userId: s.gerente.id, agentId: null, nome: s.gerente.nome },
        now(),
      );
      await s.ligarCobranca();
      as("2027-03-02", "07:02");
      await s.ticks();
      const [cobranca] = para(s.vaqueiro);
      const doVaqueiro = async () => (await envios()).filter((e) => e.pessoaId === s.vaqueiro.id);
      expect(await doVaqueiro()).toMatchObject([{ situacao: "enviado", confirmacao: "sem confirmação", respostas: { respondidas: 0, total: 2 } }]);

      as("2027-03-02", "09:00");
      await s.diz(s.vaqueiro, "a A2 ficou pronta ontem à tarde", { citando: cobranca!.id });
      const respondida = { situacao: "respondido", respostas: { respondidas: 1, total: 2 } };
      expect(await doVaqueiro()).toMatchObject([{ ...respondida, confirmacao: "sem confirmação de leitura" }]);
      expect((await listarPlanos(s.store, s.org))[0]!.acoes.map((a) => a.status)).toEqual(["aberta", "aberta", "aberta"]);
      expect((await envios()).filter((e) => e.pessoaId === s.tratador.id)).toMatchObject([{ situacao: "enviado", respostas: { respondidas: 0, total: 1 } }]);

      await s.a.webhook(recibo(cobranca!, "READ"));
      expect(await doVaqueiro()).toMatchObject([{ ...respondida, confirmacao: null }]);
    });
  },
  { now },
);
