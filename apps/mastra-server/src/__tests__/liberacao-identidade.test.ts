/** Pedido de Liberação: quem pode decidir e quem é avisado (SAA-120 A, SAA-121 A15 e A16). */
import { beforeEach, describe, expect, it } from "vitest";
import { TEXTOS_DE_LIBERACAO as T } from "../liberacao/textos.js";
import { TEXTOS_DA_EQUIPE, TEXTOS_DO_AVISO } from "../liberacao/avisar.js";
import { HORA, type Mundo, criarMundo, ref } from "./liberacao-harness.js";

let m: Mundo;
beforeEach(async () => {
  m = await criarMundo();
});
const naoExecutou = () => expect(m.executor.chamadas).toEqual([]);

describe("quem decide", () => {
  it("caso:A01 número sem cadastro: frase neutra, pedido aberto e tentativa na auditoria", async () => {
    const p = await m.abrir();
    const estranho = { ...m.dono, telefone: m.novoTelefone() };
    for (const verbo of ["LIBERA", "NEGA", "DETALHES", "SIM"]) {
      const e = m.entrada(estranho, m.mensagem(estranho, `${verbo} ${p.codigo}`), { pessoa: null, organizationId: m.org });
      expect(await m.ler(e)).toEqual([T.M20({ codigo: p.codigo })]);
    }
    const recusas = (await m.auditoria()).filter((e) => e.eventType === "liberacao.comando_recusado");
    expect(recusas.map((e) => e.payload)).toEqual(Array(4).fill({ motivo: "sem_cadastro" }));
    // Sem Organização conhecida também responde; conversa comum segue o caminho de sempre.
    expect(await m.ler(m.entrada(estranho, m.mensagem(estranho, `LIBERA ${p.codigo}`), { pessoa: null, organizationId: null }))).toHaveLength(1);
    expect(await m.ler(m.entrada(estranho, m.mensagem(estranho, "libera"), { pessoa: null }))).toBeNull();
    expect(await m.status(p)).toBe("aberta");
    naoExecutou();
  });

  it("caso:A02 caso:A03 caso:A05 nível abaixo, outra Organização e nome igual ao do dono: resposta idêntica à do inexistente", async () => {
    const p = await m.abrir({ responsaveis: [m.vaga(m.dono), m.vaga(m.vaqueiro)] });
    const sem = (texto: string) => texto.replace(/código \S+/, "código");
    const [inexistente = ""] = (await m.escrever(m.dono, "LIBERA ZZZZ")) ?? [];
    for (const quem of [m.vaqueiro, m.donoDaOutra, m.gerente]) {
      const resposta = await m.escrever(quem, `LIBERA ${p.codigo}`, { senderName: "João Dono" });
      expect(resposta?.map(sem)).toEqual([sem(inexistente)]);
    }
    expect(await m.status(p)).toBe("aberta");
    naoExecutou();
  });

  it("caso:A04 o nome do perfil não muda nada para o número cadastrado", async () => {
    const p = await m.abrir();
    await m.escrever(m.dono, `LIBERA ${p.codigo}`, { senderName: "Outro Nome" });
    await m.escrever(m.dono, "SIM", { senderName: "Mais Um" });
    expect(m.executor.chamadas).toEqual([p.id]);
  });

  it("caso:A05 a pessoa reconhecida com outro número remetente não decide", async () => {
    const p = await m.abrir();
    expect(await m.escrever(m.dono, `LIBERA ${p.codigo}`, { senderPhone: m.vaqueiro.telefone })).toEqual([T.M20({ codigo: p.codigo })]);
    naoExecutou();
  });

  it("caso:A06 caso:A15 @lid sem telefone não decide, mesmo com os dígitos iguais aos do dono", async () => {
    const p = await m.abrir();
    const lid = { remetenteResolvido: false, senderLid: `${m.dono.telefone}@lid`, chatId: `${m.dono.telefone}@lid` };
    for (const comando of [`LIBERA ${p.codigo}`, `NEGA ${p.codigo}`]) {
      expect(await m.escrever(m.dono, comando, lid)).toEqual([T.M20({ codigo: p.codigo })]);
      expect(await m.escrever(m.dono, comando, { ...lid, remetenteResolvido: undefined })).toEqual([T.M20({ codigo: p.codigo })]);
    }
    // Na auditoria, a tentativa não é atribuída à pessoa cadastrada.
    const recusas = (await m.auditoria()).filter((e) => e.eventType === "liberacao.comando_recusado");
    expect(recusas.map((e) => [e.userId, e.payload])).toEqual(Array(4).fill([null, { motivo: "remetente_nao_resolvido" }]));
    await m.escrever(m.dono, `LIBERA ${p.codigo}`);
    expect(await m.escrever(m.dono, "SIM", lid)).toBeNull();
    expect(await m.status(p)).toBe("aberta");
    naoExecutou();
  });

  it("caso:A07 o mesmo celular sem o 9º dígito é a mesma pessoa; um dígito diferente, não", async () => {
    await m.trocarNumero(m.dono, "5599980000001");
    const p = await m.abrir();
    const de = (senderPhone: string) => m.escrever({ ...m.dono, telefone: senderPhone }, `LIBERA ${p.codigo}`);
    expect(await de("5599980000002")).toEqual([T.M20({ codigo: p.codigo })]);
    expect((await de("559980000001"))?.[0]).toContain("Para confirmar");
  });

  it("caso:A08 comando em grupo pelo responsável: só ele recebe, no privado, e nada muda", async () => {
    const p = await m.abrir();
    m.saiu();
    const grupo = { isGroup: true, chatId: "120363000000000001@g.us" };
    for (const verbo of ["LIBERA", "NEGA", "DETALHES"]) {
      // A resposta deste leitor vai sempre ao privado de quem escreveu.
      expect(await m.escrever(m.dono, `${verbo} ${p.codigo}`, grupo)).toEqual([T.M25({ codigo: p.codigo })]);
    }
    expect(await m.escrever(m.dono, `NEGA ${p.codigo}`, { chatId: grupo.chatId })).toEqual([T.M25({ codigo: p.codigo })]);
    expect(m.saiu()).toEqual([]);
    expect(await m.status(p)).toBe("aberta");
    // "sim" e "libera" soltos num grupo são conversa.
    await m.escrever(m.dono, `LIBERA ${p.codigo}`);
    for (const texto of ["sim", "libera"]) expect(await m.escrever(m.dono, texto, grupo)).toBeNull();
    naoExecutou();
  });

  it("caso:A09 comando em grupo por quem não é responsável: silêncio, só auditoria", async () => {
    const p = await m.abrir();
    m.saiu();
    const grupo = { isGroup: true, chatId: "120363000000000001@g.us" };
    expect(await m.escrever(m.gerente, `LIBERA ${p.codigo}`, grupo)).toEqual([]);
    expect(await m.escrever(m.dono, "LIBERA ZZZZ", grupo)).toEqual([]);
    expect(await m.ler(m.entrada(m.gerente, m.mensagem(m.gerente, `LIBERA ${p.codigo}`, grupo), { pessoa: null }))).toEqual([]);
    expect(m.saiu()).toEqual([]);
    expect((await m.auditoria()).filter((e) => (e.payload as { motivo?: string }).motivo === "grupo")).toHaveLength(3);
  });

  it("caso:A16 o cadastro recusa a segunda conta com o mesmo número, com ou sem o 9º dígito", async () => {
    await m.store.createUsuario(m.org, { nome: "Primeira conta", telefoneWhatsapp: "5599980000001" });
    for (const telefoneNovo of ["5599980000001", "559980000001", m.dono.telefone]) {
      const troca = { tipo: "telefone", usuarioId: m.donoDaOutra.usuarioId, telefoneNovo, operador: m.operador.usuarioId, organizacaoDoOperador: m.maxima, justificativa: "número repetido" } as const;
      await expect(m.store.liberacao.proporMudanca(m.outraOrg, troca)).rejects.toMatchObject({ code: "CONFLITO" });
    }
  });

  it("chave desligada: ninguém decide por aqui, com a mesma frase neutra", async () => {
    const p = await m.abrir();
    const r = await m.chave(false);
    if (!r.ok) throw new Error("recusada");
    for (const codigo of [p.codigo, r.caidos[0]!.novo!.codigo]) expect(await m.escrever(m.dono, `LIBERA ${codigo}`)).toEqual([T.M20({ codigo })]);
    expect(await m.escrever(m.dono, "libera")).toBeNull();
    naoExecutou();
  });
});

describe("quem é avisado", () => {
  it("privado: o responsável recebe o aviso e quem pediu sabe quem foi chamado", async () => {
    const p = await m.abrir();
    expect(p.resposta).toBe(T.M03({ codigo: p.codigo, aprovador: "João Dono" }));
    const [saida, ...resto] = m.porteiro.saidas;
    expect(resto).toEqual([]);
    expect(saida?.pedido).toMatchObject({
      classe: "liberacao", sensivel: true, nivelMinimo: 2, destino: { tipo: "pessoa", usuarioId: m.dono.usuarioId }, referencia: { pedidoId: p.id }, valeAte: p.expiraEm,
    });
    expect(saida?.texto).toContain("Vale até hoje às 21h00");
  });

  it("caso:A10 o porteiro recusou o destino do responsável: quem pediu é avisado", async () => {
    m.porteiro.enviar = async () => ({ tipo: "bloqueado", envioId: null, motivo: "sensivel_em_grupo" });
    const p = await m.abrir();
    expect(p.resposta).toBe(T.M22({ equipe: "sem_aviso" }));
    expect(p.resposta).not.toMatch(/avisei a equipe/i);
    expect(await m.status(p)).toBe("aberta");
  });

  it("caso:K07 do começo ao fim, o grupo só recebe a frase genérica; aviso, confirmação e detalhes ficam no privado", async () => {
    const doGrupo = { isGroup: true, chatId: "120363000000000001@g.us" };
    const p = await m.abrir({ origem: "grupo" });
    expect(p.resposta).toBe(T.M04());
    const detalhe = [p.codigo, "Fornecedor Exemplo", "12.400", "Pagamento"];
    for (const trecho of detalhe) expect(p.resposta).not.toContain(trecho);
    // M01: só para o responsável, como pessoa, nunca para o chat do grupo.
    const [aviso, ...outros] = m.porteiro.saidas;
    expect(outros).toEqual([]);
    expect(aviso).toMatchObject({ para: m.dono.nome, pedido: { destino: { tipo: "pessoa", usuarioId: m.dono.usuarioId } } });
    for (const trecho of detalhe) expect(aviso!.texto).toContain(trecho);
    m.saiu();
    // M05 e M23 pedidos no grupo não saem: a resposta é a de "só vale no privado", sem o conteúdo.
    for (const comando of ["LIBERA", "DETALHES"]) {
      const resposta = await m.escrever(m.dono, `${comando} ${p.codigo}`, doGrupo);
      expect(resposta).toEqual([T.M25({ codigo: p.codigo })]);
      expect(resposta!.join()).not.toMatch(/Fornecedor Exemplo|12\.400/);
    }
    expect((await m.escrever(m.dono, `LIBERA ${p.codigo}`))!.join()).toContain("Fornecedor Exemplo");
    await m.escrever(m.dono, "SIM");
    expect(await m.status(p)).toBe("aprovada");
    for (const s of m.porteiro.saidas) expect(s.pedido.destino.tipo).toBe("pessoa");
  });

  it("caso:A11 pedido nascido em grupo: o grupo recebe a frase genérica, sem valor, código nem destino", async () => {
    const p = await m.abrir({ origem: "grupo" });
    expect(p.resposta).toBe(T.M04());
    for (const segredo of [p.codigo, "12.400", "Fornecedor", "João"]) expect(p.resposta).not.toContain(segredo);
    expect(m.saiu().map(([nome]) => nome)).toEqual(["João Dono"]);
  });

  it("caso:A12 sem responsável, ou com número sem prova de posse: quem pediu sabe, e só a equipe é avisada", async () => {
    const semNinguem = await m.abrir({ responsaveis: [] });
    const semPosse = await m.abrir({ responsaveis: [m.vaga(m.operador)] });
    expect([semNinguem.resposta, semPosse.resposta]).toEqual(Array(2).fill(T.M22({ equipe: "avisada" })));
    expect(m.porteiro.saidas[0]!.pedido).toMatchObject({ classe: "aviso_sistema", sensivel: true, destino: { usuarioId: m.consultor.usuarioId } });
    // Um aviso por pedido, sem código.
    const avisos = m.saiu();
    expect(avisos).toEqual(Array(2).fill(["Caio Consultor", TEXTOS_DA_EQUIPE.sem_responsavel("Fazenda Exemplo")]));
    await m.ciclo();
    expect(m.saiu()).toEqual([]);
    naoExecutou();
  });

  it("sem responsável fora do horário de avisos, ou com o canal fora: a resposta não diz que avisou", async () => {
    m.porteiro.canal.push("falhou");
    expect((await m.abrir({ responsaveis: [] })).resposta).toBe(T.M22({ equipe: "sem_aviso" }));
    m.irPara("2026-12-03T02:00:00.000Z");
    expect((await m.abrir({ responsaveis: [] })).resposta).toBe(T.M22({ equipe: "na_fila" }));
    expect(m.saiu()).toEqual([]);
    for (const equipe of ["sem_aviso", "na_fila"] as const) expect(T.M22({ equipe })).not.toMatch(/avisei a equipe/i);
  });

  it("canal fora do ar: não diz que chamou, e o relógio avisa depois, uma vez", async () => {
    m.porteiro.canal.push("falhou");
    const p = await m.abrir();
    expect(p.resposta).toBe(TEXTOS_DO_AVISO.ainda_nao_avisei());
    m.avancar(HORA / 4);
    await m.ciclo();
    await m.ciclo();
    expect(m.saiu().map(([nome, t]) => [nome, t.split("\n")[0]])).toEqual([["João Dono", `*Pedido de liberação ${p.codigo}*`]]);
  });

  it("chave desligada: nada sai e quem pediu sabe que a equipe decide", async () => {
    await m.chave(false);
    const p = await m.abrir();
    expect(p.resposta).toBe(TEXTOS_DO_AVISO.decide_a_equipe());
    await m.avisos.decisao(m.org, { ...p, status: "aprovada" }, ref(m.dono));
    expect(await m.avisos.reenviar(m.org, p.id, m.operador.usuarioId)).toBe(false);
    m.avancar(4 * HORA);
    await m.ciclo();
    expect(m.saiu()).toEqual([]);
  });

  it("chave desligada no caminho entre a decisão e o canal: o veto segura a mensagem", async () => {
    const abertura = await m.abrir({ responsaveis: [] });
    m.saiu();
    const enviar = m.porteiro.enviar;
    m.porteiro.enviar = async (pedido, ganchos) => {
      await m.chave(false);
      return enviar(pedido, ganchos);
    };
    await m.avisos.confirmacaoCancelada(abertura, ref(m.dono), "MSG");
    expect(m.saiu()).toEqual([]);
    await m.chave(true);
    await m.avisos.codigosErrados(ref(m.dono), [m.org]);
    expect(m.saiu()).toEqual([]);
  });

  it("a ação mudou: quem recebeu o antigo sabe que caiu, e o novo vem em seguida", async () => {
    const velho = await m.abrir({ referencia: "titulo-1", payload: { valor: 12_400 } });
    m.saiu();
    const novo = await m.abrir({ referencia: "titulo-1", payload: { valor: 14_200 } });
    const saidas = m.saiu();
    expect(saidas[0]).toEqual(["João Dono", T.M26(velho)]);
    expect(saidas[1]?.[1]).toContain(`*Pedido de liberação ${novo.codigo}*`);
    expect(saidas).toHaveLength(2);
    expect((await m.escrever(m.dono, `LIBERA ${velho.codigo}`))?.[0]).toContain("já foi substituído");
  });

  it("duas pessoas pedem a mesma coisa: a segunda ouve que o resultado vai para a primeira", async () => {
    const igual = { referencia: "titulo-1", payload: { valor: 100 } };
    const p = await m.abrir(igual);
    expect(p.resposta).toContain("Te aviso aqui");
    const outra = await m.abrir({ ...igual, solicitante: ref(m.gerente) });
    expect(outra).toMatchObject({ id: p.id, resposta: TEXTOS_DO_AVISO.ja_pedido() });
    expect((await m.abrir(igual)).resposta).toBe(p.resposta);
    // Trocado pelo pedido de outra pessoa: quem pediu primeiro não fica esperando.
    m.saiu();
    await m.abrir({ ...igual, payload: { valor: 120 }, solicitante: ref(m.gerente) });
    expect(m.saiu()).toContainEqual([m.vaqueiro.nome, TEXTOS_DO_AVISO.peca_de_novo(p)]);
  });

  it("caiu sem pedido novo: responsáveis e quem pediu ficam sabendo, uma vez", async () => {
    const p = await m.abrir({ responsaveis: [m.vaga(m.dono), m.vaga(m.socia)] });
    m.saiu();
    const caidos = await m.store.liberacao.invalidarPorPessoa(ref(m.socia));
    await m.avisos.caidos(m.org, caidos);
    await m.avisos.caidos(m.org, caidos);
    await m.ciclo();
    expect(m.saiu()).toEqual([
      ["João Dono", TEXTOS_DO_AVISO.perdeu_a_validade(p)],
      ["Inês Sócia", TEXTOS_DO_AVISO.perdeu_a_validade(p)],
      ["Ana Campo", TEXTOS_DO_AVISO.peca_de_novo(p)],
    ]);
  });

  it("ligar a chave avisa os pedidos que esperavam", async () => {
    await m.chave(false);
    await m.abrir();
    const r = await m.chave(true);
    if (!r.ok) throw new Error("recusada");
    await m.avisos.caidos(m.org, r.caidos);
    expect(m.saiu().map(([nome, t]) => [nome, t.split("\n")[0]])).toEqual([["João Dono", `*Pedido de liberação ${r.caidos[0]!.novo!.codigo}*`]]);
  });

  it("reenvio pela equipe: manda de novo, no máximo um a cada 10 min", async () => {
    const p = await m.abrir();
    m.saiu();
    const reenviar = () => m.avisos.reenviar(m.org, p.id, m.operador.usuarioId);
    expect(await reenviar()).toBe(true);
    expect(await reenviar()).toBe(false);
    expect(m.saiu().map(([nome]) => nome)).toEqual(["João Dono"]);
    await m.escrever(m.dono, `NEGA ${p.codigo}`);
    m.avancar(HORA);
    expect(await reenviar()).toBe(false);
  });
});
