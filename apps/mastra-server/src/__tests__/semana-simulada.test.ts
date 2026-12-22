/**
 * Prova final (SAA-257): uma semana de uma fazenda fictícia, com relógio controlado, duas instâncias e provedor
 * falso. Em memória e, com GOVERNANCE_DB_TEST_URL, no Postgres. Ao fim, cada mensagem e cada execução aparece
 * uma única vez.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { criarPlano, listarPlanos } from "../metodologia/index.js";
import { jpeg } from "./acoes-cenario.js";
import { emCadaStore } from "./autorizacao-harness.js";
import { as, codigoEm, montarSemana, now, recibo, type Saida, type Semana } from "./semana-harness.js";

const PEDIR = (titulo: string, valor: string) => `Max, conta a pagar da fazenda: pagar o título ${titulo} de R$ ${valor} para Fornecedor Exemplo.`;

emCadaStore(
  "semana simulada",
  (novoAmbiente) => {
    let s: Semana;
    let logs: string[];
    /** Saídas já explicadas por uma cena. O que sobrar no livro é mensagem a mais. */
    let explicadas: Saida[];

    beforeEach(async () => {
      logs = [];
      explicadas = [];
      for (const nivel of ["log", "info", "warn", "error"] as const) {
        vi.spyOn(console, nivel).mockImplementation((...partes: unknown[]) => void logs.push(partes.map((p) => (p instanceof Error ? (p.stack ?? "") : typeof p === "string" ? p : JSON.stringify(p))).join(" ")));
      }
      as("2027-02-25", "09:00");
      const { stores } = await novoAmbiente();
      s = await montarSemana(stores);
    });
    afterEach(async () => {
      vi.restoreAllMocks();
      await s.parar();
    });

    const pessoas = () => [s.dono, s.socia, s.gerente, s.escritorio, s.vaqueiro, s.tratador, s.operador1, s.operador2];
    const quem = (saida: Saida) => pessoas().find((p) => p.telefone === saida.para)?.nome.split(" ")[0] ?? "número solto";
    /** `Otto: Pedido de liberação ####`: destino e primeira linha, sem depender da ordem entre pessoas. */
    const linhas = (saidas: Saida[]): string[] => {
      explicadas.push(...saidas);
      return saidas.map((x) => `${quem(x)}: ${x.texto.split("\n")[0]!.replace(/\*/g, "").replace(/\b(?=[2-9A-Z]*\d)(?=[2-9A-Z]*[A-Z])[2-9A-HJKMNP-Z]{4}\b/g, "####")}`).sort();
    };
    const durante = async (fazer: () => Promise<unknown>): Promise<Saida[]> => {
      const antes = s.livro.length;
      await fazer();
      return s.livro.slice(antes);
    };
    const para = (saidas: Saida[], nome: string) => saidas.find((x) => quem(x) === nome);
    const eventos = async (tipo: string) => (await s.store.listAuditLogs(s.org, { eventType: tipo, limit: 500 })).map((l) => l.payload);
    const acoes = async () => (await listarPlanos(s.store, s.org)).flatMap((p) => p.acoes);

    it("cada mensagem e cada execução acontece uma vez, e toda recusa fica explicada", async () => {
      // ---- Antes da semana: cadastro com dois operadores, prova de posse e 24 h de espera.
      for (const p of [s.dono, s.socia, s.gerente, s.operador1]) linhas(await durante(() => s.verificar(p)));
      as("2027-02-26", "10:00");
      await s.configurarResponsaveis();
      await s.ligarLiberacao();
      await s.ligarEnvio();
      expect(s.livro.filter((x) => /Pedido de liberação/.test(x.texto))).toEqual([]);

      // ---- Segunda, 8h: R$ 50.000,01. Duas pessoas liberam ao mesmo tempo, uma em cada instância.
      as("2027-03-01", "08:00");
      let saiu = await s.diz(s.escritorio, PEDIR("TIT-1", "50.000,01"));
      expect(linhas(saiu)).toEqual([
        "Marta: Essa ação precisa de liberação. Chamei os responsáveis no privado.",
        "Otto: Pedido de liberação ####",
        "Sílvia: Pedido de liberação ####",
      ]);
      const primeiro = codigoEm(para(saiu, "Otto"));
      expect(para(saiu, "Otto")!.texto).toContain("R$ 50.000,01");
      expect(linhas(await s.diz(s.dono, `DETALHES ${primeiro}`))).toEqual([expect.stringMatching(/^Otto: .*\.pdf\|Detalhes do pedido/)]);
      // Quem não decide recebe a resposta genérica.
      expect(linhas(await s.diz(s.vaqueiro, `LIBERA ${primeiro}`))).toEqual([expect.stringMatching(/^Bento: Não achei pedido aberto/)]);
      expect(linhas(await s.diz(s.dono, `LIBERA ${primeiro}`))).toEqual(["Otto: Você vai liberar o pedido ####:"]);
      expect(linhas(await s.diz(s.socia, `LIBERA ${primeiro}`, { em: s.b }))).toEqual(["Sílvia: Você vai liberar o pedido ####:"]);
      expect(s.erp.chamadas).toEqual([]);
      linhas(await durante(() => Promise.all([s.diz(s.dono, "SIM"), s.diz(s.socia, "SIM", { em: s.b })])));
      expect(s.erp.chamadas).toEqual([{ titulo: "TIT-1", valor: 50_000.01, favorecido: "Fornecedor Exemplo" }]);
      const resultados = s.livro.filter((x) => x.texto.includes(primeiro) && /conclu[ií]d/.test(x.texto));
      expect(resultados.map(quem).sort()).toEqual(["Marta", "Otto", "Sílvia"]);

      // ---- Segunda, 10h: negada. Quem pediu fica sabendo.
      as("2027-03-01", "10:00");
      saiu = await s.diz(s.escritorio, PEDIR("TIT-2", "900,00"));
      expect(linhas(saiu)).toEqual(["Marta: Essa ação precisa de liberação. Chamei Otto Prado no privado.", "Otto: Pedido de liberação ####"]);
      expect(linhas(await s.diz(s.dono, `NEGA ${codigoEm(para(saiu, "Otto"))}`, { em: s.b }))).toEqual(["Otto: Pedido #### negado. Nada foi feito."]);
      saiu = await s.diz(s.dono, "Fornecedor errado", { em: s.b });
      expect(para(saiu, "Marta")!.texto).toContain("Motivo: Fornecedor errado");
      expect(linhas(saiu)).toEqual(["Marta: Otto Prado negou o pedido ####. Nada foi feito.", "Otto: Anotado. Passei o motivo para Marta Reis."]);

      // ---- Segunda, 14h: o conteúdo muda depois do primeiro LIBERA. O código velho não vale.
      as("2027-03-01", "14:00");
      saiu = await s.diz(s.escritorio, PEDIR("TIT-3", "1.200,00"));
      linhas(saiu);
      const velho = codigoEm(para(saiu, "Otto"));
      linhas(await s.diz(s.dono, `LIBERA ${velho}`));
      as("2027-03-01", "14:05");
      saiu = await s.diz(s.escritorio, PEDIR("TIT-3", "1.900,00"));
      expect(linhas(saiu)).toEqual([
        "Marta: Essa ação precisa de liberação. Chamei Otto Prado no privado.",
        "Otto: O pedido #### mudou e não vale mais. Nada foi feito. Confira o novo pedido abaixo.",
        "Otto: Pedido de liberação ####",
      ]);
      const novo = codigoEm(saiu.find((x) => /Pedido de liberação/.test(x.texto)));
      expect(novo).not.toBe(velho);
      linhas(await s.diz(s.dono, `SIM ${velho}`));
      expect(s.erp.chamadas).toHaveLength(1);
      linhas(await s.diz(s.dono, `NEGA ${novo}`));
      // Sem motivo: o relógio avisa quem pediu, uma vez.
      as("2027-03-01", "14:30");
      expect(linhas(await durante(s.ticks))).toEqual(["Marta: Otto Prado negou o pedido ####. Nada foi feito."]);

      // ---- Terça, 7h: cobrança ao vaqueiro, entregue e lida. Ele manda a foto citando.
      as("2027-03-02", "06:30");
      await criarPlano(
        s.store,
        s.org,
        {
          titulo: "Rotina do retiro",
          problema: "Meta não atingida",
          acoes: [
            { oQue: "Lavar os bebedouros", quem: { nome: s.vaqueiro.nome, usuarioId: s.vaqueiro.id }, quando: "2027-03-02", prioridade: "alta", evidenciaEsperada: "foto do bebedouro limpo" },
            { oQue: "Consertar a cerca", quem: { nome: s.vaqueiro.nome, usuarioId: s.vaqueiro.id }, quando: "2027-03-08", prioridade: "media" },
            { oQue: "Conferir o cocho", quem: { nome: s.tratador.nome, usuarioId: s.tratador.id }, quando: "2027-03-03", prioridade: "alta" },
          ],
        },
        { correlationId: "semana", userId: s.gerente.id, agentId: null, nome: s.gerente.nome },
        now(),
      );
      await s.ligarCobranca();
      as("2027-03-02", "07:02");
      saiu = await durante(s.ticks);
      expect(saiu.map(quem)).toEqual(["Bento"]);
      linhas(saiu);
      const cobranca = saiu[0]!;
      expect(cobranca.texto).toContain("Lavar os bebedouros");
      for (const status of ["READ", "DELIVERY_ACK"] as const) await s.b.webhook(recibo(cobranca, status));
      expect(await s.store.acoes.listarCobrancas(s.org, {})).toMatchObject([{ resultado: "aceita" }]);
      const listados = (await s.ok(s.a.admin(s.operador1, "GET", s.naOrg("/envios")))).envios as { destinatario: string; situacao: string }[];
      expect(listados.find((e) => e.destinatario === s.vaqueiro.nome)?.situacao).toBe("lido");
      as("2027-03-02", "09:00");
      expect(linhas(await s.diz(s.vaqueiro, "", { foto: jpeg("bebedouro"), citando: cobranca.id }))).toEqual(["Bento: A1 concluída: Lavar os bebedouros."]);
      expect((await acoes()).map((a) => a.status)).toEqual(["concluida", "aberta", "aberta"]);
      const depoisDaFoto = (await s.ok(s.b.admin(s.operador1, "GET", s.naOrg("/envios?aba=recentes")))).envios as { destinatario: string }[];
      expect(depoisDaFoto.find((e) => e.destinatario === s.vaqueiro.nome)).toMatchObject({ situacao: "respondido", confirmacao: null, respostas: { respondidas: 1, total: 1 } });

      // ---- Terça, 15h: pede prazo em outra ação. Só muda quando a gerente aceita.
      as("2027-03-02", "15:00");
      expect(linhas(await s.diz(s.vaqueiro, "prazo A2 10/03"))).toEqual([
        "Bento: Pedi para Carla Souza: novo prazo 10/03, na A2. Até a resposta, nada muda.",
        "Carla: Pedido P1 de Bento Lima",
      ]);
      expect((await acoes())[1]!.quando).toBe("2027-03-08");
      expect(linhas(await s.diz(s.gerente, "ACEITA P1", { em: s.b }))).toEqual([
        "Bento: Carla Souza aceitou seu pedido na A2: novo prazo 10/03.",
        "Carla: Pedido P1 aceito. Já avisei Bento Lima.",
      ]);
      expect((await acoes())[1]!.quando).toBe("2027-03-10");

      // ---- Quarta: o tratador pede para parar. A cobrança seguinte sobe à gerente.
      as("2027-03-03", "06:50");
      expect(linhas(await s.diz(s.tratador, "parar"))).toEqual(["Nico: Certo, parei de te mandar mensagem por conta própria."]);
      as("2027-03-03", "07:02");
      saiu = await durante(s.ticks);
      expect(saiu.map(quem)).toEqual(["Carla"]);
      expect(saiu[0]!.texto).toContain("Conferir o cocho");
      linhas(saiu);
      const semDestino = (await s.ok(s.a.admin(s.operador1, "GET", s.naOrg("/envios?aba=sem_destino")))).excecoes;
      expect(semDestino).toMatchObject([{ motivo: "pediu_parar", subiuPara: s.gerente.nome }]);

      // ---- Quarta, 20h: fora do horário. Sai às 7h de quinta, uma vez, com as duas instâncias no ar.
      as("2027-03-03", "20:00");
      const recado = { organizationId: s.org, classe: "aviso_sistema" as const, destino: { tipo: "pessoa" as const, usuarioId: s.vaqueiro.id }, conteudo: { texto: "O caminhão de sal chega na quinta cedo." }, sensivel: false, nivelMinimo: 0 as const, chaveIdempotencia: "semana:recado", origem: "aviso:semana", correlationId: "semana-recado" };
      expect(await durante(async () => expect((await s.a.runtime.operacao.porteiro.enviar(recado)).tipo).toBe("adiado"))).toEqual([]);
      const paraQuemParou = { ...recado, destino: { tipo: "pessoa" as const, usuarioId: s.tratador.id }, chaveIdempotencia: "semana:parado", correlationId: "semana-parado" };
      expect(await durante(async () => expect((await s.b.runtime.operacao.porteiro.enviar(paraQuemParou)).tipo).toBe("bloqueado"))).toEqual([]);
      expect(await durante(s.ticks)).toEqual([]);
      as("2027-03-04", "07:01");
      saiu = await durante(s.ticks);
      const sal = saiu.filter((x) => x.texto.includes("caminhão de sal"));
      expect(sal.map(quem)).toEqual(["Bento"]);
      linhas(saiu);

      // ---- Quinta, 13h: ninguém responde. Lembrete em 1 h e em 3 h (o dono não tem superior); vence de madrugada; aviso só às 7h.
      as("2027-03-04", "13:00");
      saiu = await s.diz(s.escritorio, PEDIR("TIT-4", "3.000,00"));
      linhas(saiu);
      const calado = codigoEm(para(saiu, "Otto"));
      as("2027-03-04", "14:01");
      expect(linhas(await durante(s.ticks))).toEqual([expect.stringMatching(/^Otto: Lembrete: o pedido ####/)]);
      as("2027-03-04", "16:01");
      expect(linhas(await durante(s.ticks))).toEqual([expect.stringMatching(/^Otto: Lembrete: o pedido ####/)]);

      // ---- Quinta, 19h30: vence às 7h30 de sexta. O SIM das 7h31 não vale, mesmo sem o relógio ter rodado.
      as("2027-03-04", "19:30");
      saiu = await s.diz(s.escritorio, PEDIR("TIT-5", "700,00"));
      linhas(saiu);
      const tarde = codigoEm(para(saiu, "Otto"));
      as("2027-03-05", "01:15");
      expect(await durante(s.ticks)).toEqual([]);
      as("2027-03-05", "07:00");
      saiu = await durante(s.ticks);
      expect(saiu.filter((x) => x.texto.includes(calado) && x.texto.includes("expirou")).map(quem).sort()).toEqual(["Marta", "Otto"]);
      linhas(saiu);
      linhas(await s.diz(s.dono, `LIBERA ${tarde}`));
      as("2027-03-05", "07:31");
      linhas(await s.diz(s.dono, "SIM"));
      expect(s.erp.chamadas).toHaveLength(1);
      as("2027-03-05", "07:45");
      linhas(await durante(s.ticks));

      // ---- Sexta, 9h: o provedor não responde. Fica incerto e o relógio não repete.
      as("2027-03-05", "09:00");
      s.provedor.falhar("sem_resposta");
      const incerto = { ...recado, chaveIdempotencia: "semana:incerto", correlationId: "semana-incerto", conteudo: { texto: "Reunião do curral às 10h." } };
      linhas(await durante(async () => expect((await s.b.runtime.operacao.porteiro.enviar(incerto)).tipo).toBe("incerto")));
      as("2027-03-05", "09:30");
      expect(await durante(s.ticks)).toEqual([]);
      expect(((await s.ok(s.a.admin(s.operador1, "GET", s.naOrg("/envios?aba=incertos")))).envios as unknown[]).length).toBe(1);

      // ---- Sexta, 10h: no Admin. Com a liberação ligada ninguém decide ali; reenviar avisa uma vez.
      as("2027-03-05", "10:00");
      saiu = await s.diz(s.escritorio, PEDIR("TIT-6", "450,00"));
      linhas(saiu);
      const { pedidos } = (await s.ok(s.a.admin(s.operador1, "GET", s.naOrg("/liberacoes?situacao=aguardando")))) as { pedidos: { id: string }[] };
      const [aberto] = pedidos;
      expect(pedidos).toHaveLength(1);
      expect((await s.a.admin(s.operador1, "POST", s.naOrg(`/liberacoes/${aberto!.id}/decidir`), { decisao: "aprovada" })).status).toBe(409);
      expect((await s.a.admin(s.operador1, "GET", `/organizacoes/${s.alheia}/liberacoes/${aberto!.id}`)).status).toBe(404);
      as("2027-03-05", "10:20");
      saiu = await durante(() => Promise.all([s.a, s.b].map((x) => x.admin(s.operador1, "POST", s.naOrg(`/liberacoes/${aberto!.id}/reenviar-aviso`)))));
      expect(saiu.map(quem)).toEqual(["Otto"]);
      linhas(saiu);
      linhas(await s.diz(s.dono, `NEGA ${codigoEm(saiu[0])}`));

      // ---- Fechamento
      expect(s.livro.filter((x) => !explicadas.includes(x)).map((x) => `${x.em} ${quem(x)}: ${x.texto}`)).toEqual([]);
      expect(s.livro.map(quem)).not.toContain("número solto");
      // Nenhum texto igual para a mesma pessoa no mesmo instante.
      const chaves = s.livro.map((x) => `${x.em}|${quem(x)}|${x.tipo}|${x.texto}`);
      expect(chaves.filter((c, i) => chaves.indexOf(c) !== i)).toEqual([]);
      expect(s.erp.chamadas).toHaveLength(1);
      expect(s.provedor.proibidas).toEqual([]);
      expect(await s.store.envios.trabalhoDeEnvio(s.org, now())).toEqual({ vencidas: 0, adiadas: [], aRepetir: [] });
      // Toda recusa está explicada: a de quem escreveu, a da porta e o fim de cada pedido.
      expect((await eventos("liberacao.comando_recusado")).map((p) => (p as { motivo?: unknown }).motivo)).toEqual(["nao_responsavel"]);
      const barrados = (await s.store.envios.listarEnvios(s.org, {})).filter((e) => e.decisao === "bloquear");
      expect(barrados.map((e) => `${e.classe}: ${e.motivo}`).sort()).toEqual(["aviso_sistema: pessoa_pediu_parar"]);
      const encerrados = (await s.store.liberacao.listarPedidos(s.org)).map(({ pedido }) => `${pedido.status}: ${pedido.motivoEncerramento ?? "decidido"}`).sort();
      expect(encerrados).toEqual([
        "aprovada: decidido",
        "expirada: prazo",
        "expirada: prazo",
        "rejeitada: decidido",
        "rejeitada: decidido",
        "rejeitada: decidido",
        "substituida: conteudo_mudou",
      ]);

      const codigos = [...new Set(s.livro.flatMap((x) => x.texto.match(/(?<=LIBERA )[2-9A-Z]{4}/g) ?? []))];
      expect(codigos.length).toBeGreaterThanOrEqual(7);
      const auditoria = JSON.stringify([...(await s.store.listAuditLogs(s.org, { limit: 1000 })), ...(await s.store.listAuditLogs(s.maxima, { limit: 1000 }))]);
      const historico = JSON.stringify(
        await Promise.all([s.org, s.maxima].flatMap((org) => pessoas().map((p) => s.store.listMensagensRecentesWhatsapp(org, "maxima", `${p.telefone}@s.whatsapp.net`, { limit: 200 })))),
      );
      const registro = logs.join("\n");
      for (const codigo of codigos) {
        for (const [onde, conteudo] of Object.entries({ registro, auditoria, historico })) expect(conteudo.includes(codigo), `código de pedido em ${onde}`).toBe(false);
      }
      for (const p of pessoas()) {
        expect(registro.includes(p.telefone), "telefone em log").toBe(false);
        expect(auditoria.includes(p.telefone), "telefone na auditoria").toBe(false);
      }
    }, 180_000);
  },
  { now },
);
