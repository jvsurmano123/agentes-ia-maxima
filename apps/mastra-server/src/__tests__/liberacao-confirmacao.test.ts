/** Pedido de Liberação: a confirmação `SIM`, o que vem depois dela e o resultado real (SAA-120 C e G). */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { arbitrar, textoDaPergunta } from "../conversa/arbitro.js";
import { AGUARDANDO_BANCO, TEXTOS_DA_EQUIPE } from "../liberacao/avisar.js";
import { PACIENCIA_MS, TEXTOS_DO_LEITOR, responderConfirmacao } from "../liberacao/leitor.js";
import { TEXTOS_DE_LIBERACAO as T } from "../liberacao/textos.js";
import { HORA, MIN, type Mundo, criarMundo, ref } from "./liberacao-harness.js";

let m: Mundo;
beforeEach(async () => {
  m = await criarMundo();
});
afterEach(() => void vi.useRealTimers());
const naoExecutou = () => expect(m.executor.chamadas).toEqual([]);
const naoLiberei = (codigo: string) => T.M06({ codigo, prazo: "hoje às 21h00" });

describe("SIM", () => {
  it("caso:C13 repete ação, valor e destino do aviso antes de pedir o SIM, e só então executa", async () => {
    const p = await m.abrir();
    const [[para, aviso = ""] = []] = m.saiu();
    const [resumo = ""] = (await m.escrever(m.dono, `LIBERA ${p.codigo}`)) ?? [];
    expect(para).toBe("João Dono");
    for (const trecho of ["Pagamento: *R$ 12.400,00*", "Para: Fornecedor Exemplo"]) {
      expect(aviso).toContain(trecho);
      expect(resumo).toContain(trecho);
    }
    naoExecutou();
    // O resultado chega pelo porteiro; a resposta não repete.
    expect(await m.escrever(m.dono, "SIM")).toEqual([]);
    expect(m.executor.chamadas).toEqual([p.id]);
    const visto = { codigo: p.codigo, acao: "Pagamento", valor: { situacao: "legivel", centavos: 1_240_000n } as const, destino: "Fornecedor Exemplo", protocolo: "PROT-77" };
    expect(m.saiu()).toEqual([
      ["João Dono", T.M07(visto)],
      ["Ana Campo", T.M09({ ...visto, aprovador: "João Dono" })],
    ]);
  });

  it("caso:C01 LIBERA sem SIM não executa, e em 10 min a confirmação deixa de valer", async () => {
    const p = await m.abrir();
    await m.escrever(m.dono, `LIBERA ${p.codigo}`);
    m.avancar(10 * MIN);
    await m.ciclo();
    expect(await m.status(p)).toBe("aberta");
    expect(await m.escrever(m.dono, "SIM")).toEqual([naoLiberei(p.codigo)]);
    naoExecutou();
  });

  it("caso:C02 10 min e 1 s depois não vale; antes disso, vale", async () => {
    const p = await m.abrir();
    await m.escrever(m.dono, `LIBERA ${p.codigo}`);
    m.avancar(10 * MIN + 1000);
    expect(await m.escrever(m.dono, "SIM")).toEqual([naoLiberei(p.codigo)]);
    naoExecutou();
    await m.escrever(m.dono, `LIBERA ${p.codigo}`);
    m.avancar(10 * MIN - 1000);
    await m.escrever(m.dono, "SIM");
    expect(m.executor.chamadas).toEqual([p.id]);
  });

  it("caso:C03 caso:C04 com duas abertas o SIM solto pergunta qual, e o SIM com código decide só aquele", async () => {
    const [a, b] = [await m.abrir(), await m.abrir()];
    await m.escrever(m.dono, `LIBERA ${a.codigo}`);
    await m.escrever(m.dono, `LIBERA ${b.codigo}`);
    const [pergunta = ""] = (await m.escrever(m.dono, "SIM")) ?? [];
    expect(pergunta).toContain(`*SIM ${a.codigo}*`);
    expect(pergunta).toContain(`*SIM ${b.codigo}*`);
    naoExecutou();
    await m.escrever(m.dono, `SIM ${b.codigo}`);
    expect(m.executor.chamadas).toEqual([b.id]);
    expect(await m.status(a)).toBe("aberta");
  });

  it("caso:C05 SIM de outra pessoa não executa nada", async () => {
    const p = await m.abrir({ responsaveis: [m.vaga(m.dono), m.vaga(m.socia)] });
    await m.escrever(m.dono, `LIBERA ${p.codigo}`);
    expect(await m.escrever(m.socia, "SIM")).toBeNull();
    expect(await m.escrever(m.gerente, `SIM ${p.codigo}`)).toEqual([T.M20({ codigo: p.codigo })]);
    expect(await m.escrever(m.socia, `SIM ${p.codigo}`)).toEqual([naoLiberei(p.codigo)]);
    naoExecutou();
  });

  it("caso:C06 SIM e NÃO sem LIBERA antes são conversa; com código, explicam o que falta", async () => {
    const p = await m.abrir();
    for (const texto of ["SIM", "não"]) expect(await m.escrever(m.dono, texto)).toBeNull();
    for (const verbo of ["SIM", "NÃO"]) {
      expect(await m.escrever(m.dono, `${verbo} ${p.codigo}`)).toEqual([naoLiberei(p.codigo)]);
      expect(await m.escrever(m.dono, `${verbo} ZZZ2`)).toEqual([T.M20({ codigo: "ZZZ2" })]);
    }
    naoExecutou();
  });

  it("caso:C07 só 'sim' escrito vale: 's', 'ok', 'claro' e emoji desfazem a confirmação e seguem", async () => {
    const p = await m.abrir();
    for (const texto of ["s", "👍", "ok", "claro", "pode sim", "1"]) {
      await m.escrever(m.dono, `LIBERA ${p.codigo}`);
      m.saiu();
      expect(await m.escrever(m.dono, texto), texto).toBeNull();
      expect(m.saiu()).toEqual([["João Dono", naoLiberei(p.codigo)]]);
      expect(await m.escrever(m.dono, "SIM"), texto).toBeNull();
    }
    naoExecutou();
    await m.escrever(m.dono, `LIBERA ${p.codigo}`);
    await m.escrever(m.dono, "Sim!");
    expect(m.executor.chamadas).toEqual([p.id]);
  });

  it("caso:C08 NÃO e outra mensagem cancelam só a confirmação; o pedido continua aberto", async () => {
    const p = await m.abrir();
    await m.escrever(m.dono, `LIBERA ${p.codigo}`);
    expect(await m.escrever(m.dono, "NÃO")).toEqual([naoLiberei(p.codigo)]);
    await m.escrever(m.dono, `LIBERA ${p.codigo}`);
    expect(await m.escrever(m.dono, "quanto choveu ontem?")).toBeNull();
    expect(await m.escrever(m.dono, "SIM")).toBeNull();
    expect(await m.status(p)).toBe("aberta");
    naoExecutou();
  });

  it("caso:C09 NEGA com a confirmação aberta nega", async () => {
    const p = await m.abrir();
    await m.escrever(m.dono, `LIBERA ${p.codigo}`);
    expect(await m.escrever(m.dono, `NEGA ${p.codigo}`)).toEqual([T.M10(p)]);
    // O SIM seguinte não é motivo nem libera.
    expect(await m.escrever(m.dono, "SIM")).toBeNull();
    expect(await m.status(p)).toBe("rejeitada");
    naoExecutou();
  });

  it("DETALHES no meio da confirmação não a desfaz", async () => {
    const p = await m.abrir();
    await m.escrever(m.dono, `LIBERA ${p.codigo}`);
    await m.escrever(m.dono, `DETALHES ${p.codigo}`);
    await m.escrever(m.dono, "SIM");
    expect(m.executor.chamadas).toEqual([p.id]);
  });

  it("caso:C10 LIBERA às 11h58 e SIM às 12h01 do prazo: expirou", async () => {
    const p = await m.abrir();
    m.avancar(12 * HORA - 2 * MIN);
    await m.escrever(m.dono, `LIBERA ${p.codigo}`);
    m.avancar(3 * MIN);
    expect((await m.escrever(m.dono, "SIM"))?.[0]).toContain("já foi expirado");
    expect(await m.status(p)).toBe("expirada");
    naoExecutou();
  });

  it("caso:C11 desativado ou sem nível entre LIBERA e SIM: recusa e a espera cai", async () => {
    const [a, b] = [await m.abrir(), await m.abrir({ responsaveis: [m.vaga(m.socia, { nivelMinimo: 4 })] })];
    await m.escrever(m.dono, `LIBERA ${a.codigo}`);
    await m.escrever(m.socia, `LIBERA ${b.codigo}`);
    await m.store.updateUsuario(m.org, m.dono.usuarioId, { ativo: false });
    await m.store.revogarPapel(m.org, m.socia.usuarioId, m.papeis.dono);
    expect(await m.escrever(m.dono, "SIM")).toEqual([T.M20({ codigo: null })]);
    expect(await m.escrever(m.socia, "SIM")).toEqual([T.M20({ codigo: null })]);
    await m.store.updateUsuario(m.org, m.dono.usuarioId, { ativo: true });
    expect(await m.escrever(m.dono, "SIM")).toBeNull();
    naoExecutou();
  });

  it("caso:C12 com outra confirmação aberta o SIM solto pergunta; SIM com o código resolve", async () => {
    const p = await m.abrir();
    const esperas = { liberacoes: [p.codigo], interacoes: [{ id: "prova", tipo: "confirmacao", referencia: "A17", paraQue: "confirmar a prova da A17", recente: true }], escolhaDeFazenda: false } as const;
    // O integrador liga assim: o árbitro diz de quem é a resposta solta.
    m.deps.arbitrarResposta = async ({ msg }) => {
      const dono = arbitrar(msg.text, esperas);
      if (dono?.dono === "perguntar") return { textos: [textoDaPergunta(esperas)], sigilosa: true };
      return dono?.dono === "liberacao" ? "liberacao" : "outra_frente";
    };
    await m.escrever(m.dono, `LIBERA ${p.codigo}`);
    const [pergunta = ""] = (await m.escrever(m.dono, "SIM")) ?? [];
    expect(pergunta).toContain(`*SIM ${p.codigo}*`);
    expect(pergunta).toContain("confirmar a prova da A17");
    naoExecutou();
    await m.escrever(m.dono, `SIM ${p.codigo}`);
    expect(m.executor.chamadas).toEqual([p.id]);
  });

  it("caso:C12 resposta que o árbitro deu a outra frente não mexe na liberação", async () => {
    const p = await m.abrir();
    m.deps.arbitrarResposta = async () => "outra_frente";
    await m.escrever(m.dono, `LIBERA ${p.codigo}`);
    expect(await m.escrever(m.dono, "SIM")).toBeNull();
    expect(await m.escrever(m.dono, "SIM A234")).toBeNull();
    naoExecutou();
    m.deps.arbitrarResposta = undefined;
    await m.escrever(m.dono, "SIM");
    expect(m.executor.chamadas).toEqual([p.id]);
  });

  it("responderConfirmacao decide o que o árbitro atribuiu, sem pular a procedência", async () => {
    const p = await m.abrir();
    await m.escrever(m.dono, `LIBERA ${p.codigo}`);
    const sim = { resposta: "sim", codigo: null } as const;
    const encaminhada = m.entrada(m.dono, m.mensagem(m.dono, "SIM", { procedencia: "encaminhada" }));
    expect(await responderConfirmacao(m.deps, encaminhada, sim)).toBeNull();
    expect(await responderConfirmacao(m.deps, m.entrada(m.dono, m.mensagem(m.dono, "SIM"), { pessoa: null }), sim)).toBeNull();
    naoExecutou();
    expect(await responderConfirmacao(m.deps, m.entrada(m.dono, m.mensagem(m.dono, "SIM")), sim)).toEqual({ textos: [], sigilosa: true });
    expect(m.executor.chamadas).toEqual([p.id]);
  });
});

describe("duas pessoas e auditor", () => {
  it("acima do limite: a 1ª registra e chama a 2ª; a mesma pessoa não conta de novo; a 2ª executa", async () => {
    const p = await m.abrir({ payload: { valor: 50_000.01 }, responsaveis: [m.vaga(m.dono), m.vaga(m.socia)] });
    expect(m.saiu().every(([, t]) => t.includes("Acima de R$ 50 mil: precisa de *2 pessoas*."))).toBe(true);
    const falta = T.M17_registrada({ codigo: p.codigo, falta: { tipo: "pessoa", nome: "Inês Sócia" } });
    expect(await m.liberar(m.dono, p)).toEqual([falta]);
    const [[quem, texto = ""] = [], ...resto] = m.saiu();
    expect([quem, resto]).toEqual(["Inês Sócia", []]);
    expect(texto).toContain(`João Dono já liberou o pedido *${p.codigo}*. Falta você.`);
    expect(await m.escrever(m.dono, `LIBERA ${p.codigo}`)).toEqual([falta]);
    expect(m.saiu()).toEqual([]);
    naoExecutou();
    await m.liberar(m.socia, p);
    expect(m.executor.chamadas).toEqual([p.id]);
    expect(m.saiu().map(([nome, t]) => [nome, t.split("\n")[0]])).toEqual([
      ["João Dono", `*Pedido ${p.codigo} liberado e concluído*`],
      ["Inês Sócia", `*Pedido ${p.codigo} liberado e concluído*`],
      ["Ana Campo", `Inês Sócia liberou o pedido *${p.codigo}*.`],
    ]);
  });

  it("entre fazenda e fábrica: diz de que lado falta", async () => {
    const p = await m.abrir({
      motivo: "dupla_aprovacao_b2b", acaoIrreversivel: "confirmacao_pedido_b2b",
      responsaveis: [m.vaga(m.dono), m.vaga(m.socia), m.vaga(m.consultor)],
    });
    m.saiu();
    expect(await m.liberar(m.dono, p)).toEqual([T.M17_registrada({ codigo: p.codigo, falta: { tipo: "responsavel_da_organizacao", nome: "Máxima de teste" } })]);
    expect(m.saiu().map(([nome]) => nome)).toEqual(["Caio Consultor"]);
    await m.liberar(m.consultor, p);
    expect(m.executor.chamadas).toEqual([p.id]);
  });

  it("auditor discordou: a Máxima confere, nada executa e nasce o pedido do cliente, avisado na hora", async () => {
    const p = await m.abrir({ auditorDivergiu: true, responsaveis: [m.vaga(m.consultor, { fase: "auditor" }), m.vaga(m.dono)] });
    expect(p.resposta).toBe(T.auditor_discordou());
    const [[quem, aviso = ""] = [], ...outros] = m.saiu();
    expect([quem, outros]).toEqual(["Caio Consultor", []]);
    expect(aviso).toContain("Por que travou: auditor discordou");
    expect(await m.liberar(m.consultor, p)).toEqual([TEXTOS_DO_LEITOR.conferencia_registrada(p)]);
    naoExecutou();
    const [proximo] = await m.store.liberacao.listarPedidos(m.org, { status: "aberta" });
    const { codigo } = proximo!.pedido;
    const saidas = m.saiu();
    expect(saidas.map(([nome]) => nome)).toEqual(["João Dono", "Ana Campo"]);
    expect(saidas[0]?.[1]).toContain(`*Pedido de liberação ${codigo}*`);
    expect(saidas[0]?.[1]).not.toContain("auditor");
    expect(saidas[1]?.[1]).toBe(T.M03({ codigo, aprovador: "João Dono" }));
    await m.liberar(m.dono, proximo!.pedido);
    expect(m.executor.chamadas).toEqual([proximo!.pedido.id]);
  });
});

describe("depois de liberar, o resultado real", () => {
  const resultado = async (ferramenta: Mundo["executor"]["estado"]["ferramenta"], equipe: string[] = []) => {
    const p = await m.abrir({ apresentacao: { acao: "Pagamento", destino: "Fornecedor Exemplo", origem: "ERP", onde: "no ERP" } });
    m.saiu();
    m.executor.estado.ferramenta = ferramenta;
    expect(await m.liberar(m.dono, p)).toEqual([]);
    const saidas = m.saiu();
    expect(saidas.map(([nome]) => nome)).toEqual([...equipe, "João Dono", "Ana Campo"]);
    // Nem o relógio repete a ação ou o aviso.
    await m.ciclo();
    m.avancar(HORA);
    await m.ciclo();
    expect(m.saiu()).toEqual([]);
    expect(m.executor.chamadas).toEqual([p.id]);
    return { p, textos: saidas.map(([, t]) => t) };
  };

  it("caso:G03 falhou: diz que não concluiu e não tenta de novo", async () => {
    const { p, textos } = await resultado(async () => ({ situacao: "falhou", resultado: "saldo insuficiente" }));
    expect(textos).toEqual(Array(2).fill(T.M08_falhou({ codigo: p.codigo, erro: "saldo insuficiente" })));
  });
  it("caso:G03 código técnico do erro não chega à pessoa", async () => {
    const { textos } = await resultado(async () => ({ situacao: "falhou", resultado: "ESCRITA_NAO_CONCEDIDA" }));
    expect(textos[0]).toContain("*não consegui concluir*: o sistema recusou a ação.");
  });
  it("caso:G04 sem resposta: diz que não sabe e não repete", async () => {
    const { p, textos } = await resultado(async () => ({ situacao: "incerto" }), ["Caio Consultor"]);
    const [equipe, ...pessoas] = textos;
    expect(equipe).toBe(TEXTOS_DA_EQUIPE.resultado_incerto("Fazenda Exemplo"));
    expect(equipe).not.toContain(p.codigo);
    expect(pessoas).toEqual(Array(2).fill(T.M08_incerto({ codigo: p.codigo, onde: "no ERP", equipe: "avisada" })));
    expect(textos.join()).not.toMatch(/concluído/);
  });
  it("aguardando o banco: nunca diz que pagou", async () => {
    const confirmacao = { solicitacao: "pr-1", endereco: "https://banco.test/x" };
    const { p, textos } = await resultado(async () => ({ situacao: "incerto", resultado: AGUARDANDO_BANCO, confirmacao }));
    expect(textos).toEqual(Array(2).fill(T.aguardando_banco(p)));
    expect(textos[0]).toContain("a solicitação de pagamento foi criada. *Ainda não foi pago.*\nFalta confirmar no aplicativo do banco.");
    expect(textos.join()).not.toMatch(/pr-1|banco\.test|enviado/);
  });

  it("sem ação automática por trás: diz isso, nunca 'concluído'", async () => {
    const p = await m.abrir({ motivo: "violacao_regra_deterministica", acaoIrreversivel: null, ferramenta: null });
    m.saiu();
    await m.liberar(m.dono, p);
    const saidas = m.saiu();
    expect(saidas).toEqual([["João Dono", T.sem_acao(p)], ["Ana Campo", T.sem_acao(p)]]);
    expect(saidas.join()).not.toMatch(/concluído/);
    naoExecutou();
  });

  it("quem libera o próprio pedido recebe uma mensagem só", async () => {
    const p = await m.abrir({ solicitante: ref(m.dono) });
    m.saiu();
    await m.liberar(m.dono, p);
    expect(m.saiu().map(([nome]) => nome)).toEqual(["João Dono"]);
  });

  it("execução demorada: a pessoa recebe a confirmação sem esperar, e o resultado depois", async () => {
    const p = await m.abrir();
    await m.escrever(m.dono, `LIBERA ${p.codigo}`);
    m.saiu();
    const tarefas: Promise<unknown>[] = [];
    m.deps.emSegundoPlano = (t) => void tarefas.push(t);
    let terminar = () => {};
    m.executor.estado.ferramenta = () => new Promise((ok) => { terminar = () => ok({ situacao: "concluido", resultado: "PROT-9" }); });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const resposta = m.escrever(m.dono, "SIM");
    await vi.advanceTimersByTimeAsync(PACIENCIA_MS);
    expect(await resposta).toEqual([TEXTOS_DO_LEITOR.registrada(p)]);
    expect(m.saiu()).toEqual([]);
    terminar();
    await Promise.all(tarefas);
    expect(m.saiu().map(([nome]) => nome)).toEqual(["João Dono", "Ana Campo"]);
  });

  it("execução rápida em segundo plano: vai direto o resultado", async () => {
    const p = await m.abrir();
    m.deps.emSegundoPlano = () => {};
    expect(await m.liberar(m.dono, p)).toEqual([]);

  });

  it("o executor quebrou: a liberação está registrada, e o relógio termina o trabalho uma vez", async () => {
    const p = await m.abrir();
    vi.spyOn(console, "error").mockImplementationOnce(() => undefined);
    vi.spyOn(m.deps.executor, "executar").mockRejectedValueOnce(new Error("caiu"));
    expect(await m.liberar(m.dono, p)).toEqual([TEXTOS_DO_LEITOR.registrada(p)]);
    naoExecutou();
    m.saiu();
    await m.ciclo();
    await m.ciclo();
    expect(m.executor.chamadas).toEqual([p.id]);
    expect(m.saiu().map(([nome]) => nome)).toEqual(["João Dono", "Ana Campo"]);
  });
});
