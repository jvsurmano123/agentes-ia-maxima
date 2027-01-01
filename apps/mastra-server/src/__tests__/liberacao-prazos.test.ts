/** Pedido de Liberação: aviso, lembrete, subida e expiração (SAA-120 E, SAA-121 E13 e E14). */
import { randomInt } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { criarAvisos } from "../liberacao/avisar.js";
import { rodarPrazos } from "../liberacao/prazos.js";
import { TEXTOS_DE_LIBERACAO as T } from "../liberacao/textos.js";
import { DIA, HORA, MIN, type Mundo, criarMundo } from "./liberacao-harness.js";

let m: Mundo;
beforeEach(async () => {
  m = await criarMundo();
});
const naoExecutou = () => expect(m.executor.chamadas).toEqual([]);
const comSuperior = () => m.abrir({ responsaveis: [m.vaga(m.gerente), m.vaga(m.dono, { superior: true, nivelMinimo: 4 })] });
/** Roda o relógio de 15 em 15 min e devolve o que saiu. */
const passar = async (ms: number) => {
  for (let t = 0; t < ms; t += 15 * MIN) {
    m.avancar(15 * MIN);
    await m.ciclo();
  }
  return m.saiu();
};

describe("silêncio", () => {
  it("caso:E01 1 h lembra, 3 h sobe, 12 h expira, uma vez cada; nada executa", async () => {
    m.irPara("2026-12-03T10:00:00.000Z"); // 7h: cabe tudo no horário permitido
    const p = await comSuperior();
    m.saiu();
    const visto = { codigo: p.codigo, acao: "Pagamento", valor: { situacao: "legivel", centavos: 1_240_000n } as const, destino: "Fornecedor Exemplo", prazo: "hoje às 19h00" };
    expect(await passar(HORA - 15 * MIN)).toEqual([]);
    expect(await passar(15 * MIN)).toEqual([["Rui Gerente", T.M13(visto)]]);
    expect(await passar(2 * HORA - 15 * MIN)).toEqual([]);
    expect(await passar(15 * MIN)).toEqual([
      ["João Dono", T.M14({ ...visto, organizacao: "Fazenda Exemplo", motivo: "acao_irreversivel_hitl", aprovador: "Rui Gerente", horas: 3 })],
      ["Rui Gerente", T.M15({ ...visto, superior: "João Dono" })],
    ]);
    // O aviso de fim cai às 19h, já fora do horário: sai às 7h.
    expect(await passar(9 * HORA)).toEqual([]);
    expect(await m.status(p)).toBe("expirada");
    expect(await passar(12 * HORA)).toEqual([["Rui Gerente", T.M16(p)], ["João Dono", T.M16(p)], ["Ana Campo", T.M16(p)]]);
    expect(await passar(DIA)).toEqual([]);
    naoExecutou();
  });

  it("caso:E02 em 1.000 sequências de tempo sem comando, o pedido termina aberto ou expirado", { timeout: 90_000 }, async () => {
    const vistos = new Set<string>();
    for (let lote = 0; lote < 100; lote++) {
      m = await criarMundo();
      const pedidos: Awaited<ReturnType<typeof comSuperior>>[] = [];
      // Cada pedido nasce num instante diferente e vê a sua própria sequência de avanços do relógio.
      for (let i = 0; i < 10; i++) {
        pedidos.push(await comSuperior());
        m.avancar(randomInt(1, 240) * MIN);
        await m.ciclo();
      }
      for (const p of pedidos) vistos.add(await m.status(p));
      naoExecutou();
    }
    expect([...vistos].sort()).toEqual(["aberta", "expirada"]);
  });

  it("caso:E03 11:59:59 aceita; 12:00:00 recusa, mesmo sem o relógio ter rodado", async () => {
    const [a, b] = [await m.abrir(), await m.abrir()];
    m.avancar(12 * HORA - 1000);
    await m.liberar(m.dono, a);
    expect(m.executor.chamadas).toEqual([a.id]);
    m.avancar(1000);
    expect((await m.escrever(m.dono, `LIBERA ${b.codigo}`))?.[0]).toContain("já foi expirado");
    expect(m.executor.chamadas).toEqual([a.id]);
  });

  it("caso:E06 decidido antes de 1 h: nem lembrete, nem subida, nem expiração", async () => {
    const [a, b] = [await comSuperior(), await comSuperior()];
    await m.liberar(m.gerente, a);
    await m.escrever(m.gerente, `NEGA ${b.codigo}`);
    await m.escrever(m.gerente, "sem caixa este mês");
    m.saiu();
    expect(await passar(26 * HORA)).toEqual([]);
  });
});

describe("uma vez só, com queda ou duas instâncias", () => {
  it("caso:E04 duas instâncias do relógio no mesmo minuto: um lembrete", async () => {
    const p = await m.abrir();
    m.saiu();
    m.avancar(HORA);
    await Promise.all([m.ciclo(), m.ciclo()]);
    await m.ciclo();
    expect(m.saiu().map(([, t]) => t.split("\n")[0])).toEqual([`Lembrete: o pedido *${p.codigo}* (Pagamento, R$ 12.400,00) espera sua resposta.`]);
  });

  it("caso:E05 o servidor reiniciou: os prazos vêm do banco", async () => {
    const p = await m.abrir();
    m.saiu();
    m.avancar(HORA);
    const avisos = criarAvisos({ store: m.store, porteiro: m.porteiro, agora: m.agora });
    await rodarPrazos({ store: m.store, avisos, executor: m.executor }, m.org, () => true);
    expect(m.saiu()).toHaveLength(1);
    m.avancar(11 * HORA);
    await rodarPrazos({ store: m.store, avisos, executor: m.executor }, m.org, () => true);
    expect(await m.status(p)).toBe("expirada");
  });

  it.each([["antes"], ["depois"]] as const)("queda %s do canal: a pessoa recebe o aviso, e uma vez só", async (quando) => {
    vi.spyOn(console, "error").mockImplementationOnce(() => undefined);
    m.porteiro.quedas.push(quando);
    await m.abrir();
    await m.ciclo();
    await m.ciclo();
    expect(m.saiu().map(([nome]) => nome)).toEqual(["João Dono"]);
    // Está marcado como avisado: o lembrete vem.
    m.avancar(HORA);
    await m.ciclo();
    expect(m.saiu()).toHaveLength(1);
  });

  it("queda entre o canal aceitar e a marca no pedido: não manda de novo", async () => {
    vi.spyOn(console, "error").mockImplementationOnce(() => undefined);
    vi.spyOn(m.store.liberacao, "reservarAviso").mockRejectedValueOnce(new Error("caiu"));
    const p = await m.abrir();
    await m.ciclo();
    expect(m.saiu()).toHaveLength(1);
    expect((await m.store.liberacao.obterPedido(m.org, p.id))!.avisos.map((a) => a.tipo)).toEqual(["aviso"]);
  });

  it("resposta incerta do canal conta como enviada: não repete", async () => {
    m.porteiro.canal.push("incerta");
    const p = await m.abrir();
    expect(p.resposta).toBe(T.M03({ codigo: p.codigo, aprovador: "João Dono" }));
    await m.ciclo();
    expect(m.saiu()).toHaveLength(1);
  });

  it("aviso da decisão que faltou sai no ciclo seguinte", async () => {
    const p = await m.abrir({ responsaveis: [m.vaga(m.dono), m.vaga(m.socia)] });
    m.saiu();
    m.porteiro.quedas.push("antes");
    vi.spyOn(console, "error").mockImplementationOnce(() => undefined);
    await m.escrever(m.dono, `NEGA ${p.codigo}`);
    expect(m.saiu()).toEqual([]);
    await m.ciclo();
    await m.ciclo();
    expect(m.saiu()).toEqual([["Inês Sócia", T.M18({ codigo: p.codigo, aprovador: "João Dono", decisao: "negou" })]]);
  });

  it("liberado e não começado: o relógio executa e conta o resultado; sem tempo, fica para o próximo", async () => {
    const p = await m.abrir();
    await m.store.liberacao.registrarLibera({ pessoa: m.dono, telefone: m.dono.telefone, codigo: p.codigo });
    await m.store.liberacao.confirmarSim({ pessoa: m.dono, telefone: m.dono.telefone, codigo: null });
    m.saiu();
    expect(await m.ciclo(() => false)).toEqual({ feitos: 0, restantes: 1 });
    naoExecutou();
    expect(await m.ciclo()).toEqual({ feitos: 1, restantes: 0 });
    expect(m.executor.chamadas).toEqual([p.id]);
    expect(m.saiu().map(([nome]) => nome)).toEqual(["João Dono", "Ana Campo"]);
  });

  it("um item com erro não segura os outros", async () => {
    await m.abrir();
    await m.abrir();
    m.saiu();
    m.avancar(HORA);
    const log = vi.spyOn(console, "error").mockImplementationOnce(() => undefined);
    vi.spyOn(m.avisos, "doRelogio").mockRejectedValueOnce(new Error("caiu"));
    expect(await m.ciclo()).toEqual({ feitos: 1, restantes: 1 });
    expect(log).toHaveBeenCalledOnce();
    await m.ciclo();
    expect(m.saiu()).toHaveLength(2);
  });
});

describe("subida", () => {
  it("caso:E07 o dono já é o mais alto: novo lembrete a ele, e a equipe Máxima não decide", async () => {
    const p = await m.abrir();
    m.saiu();
    expect((await passar(3 * HORA)).map(([nome, t]) => [nome, t.split(" ")[0]])).toEqual([["João Dono", "Lembrete:"], ["João Dono", "Lembrete:"]]);
    expect(await m.escrever(m.consultor, `LIBERA ${p.codigo}`)).toEqual([T.M20({ codigo: p.codigo })]);
    naoExecutou();
  });

  it("caso:E08 depois da subida o primeiro ainda decide, e o superior é avisado", async () => {
    const p = await comSuperior();
    expect(await m.escrever(m.dono, `LIBERA ${p.codigo}`)).toEqual([T.M20({ codigo: p.codigo })]);
    await passar(3 * HORA);
    await m.liberar(m.gerente, p);
    expect(m.executor.chamadas).toEqual([p.id]);
    expect(m.saiu()).toContainEqual(["João Dono", T.M18({ codigo: p.codigo, aprovador: "Rui Gerente", decisao: "liberou" })]);
  });

  it("caso:E09 com duas pessoas, só quem falta é cobrado, e a subida não conta como liberação", async () => {
    const p = await m.abrir({ payload: { valor: 60_000 }, responsaveis: [m.vaga(m.dono), m.vaga(m.gerente), m.vaga(m.socia, { superior: true })] });
    await m.liberar(m.dono, p);
    m.saiu();
    expect((await passar(3 * HORA)).map(([nome]) => nome)).toEqual(["Rui Gerente", "Inês Sócia", "Rui Gerente"]);
    expect(await m.status(p)).toBe("aberta");
    naoExecutou();
  });

  it("o superior ainda não recebeu: não diz ao primeiro que recebeu", async () => {
    await comSuperior();
    m.avancar(3 * HORA);
    m.saiu();
    m.porteiro.canal.push("falhou");
    await m.ciclo();
    expect(m.saiu()).toEqual([]);
    m.avancar(15 * MIN);
    await m.ciclo();
    expect(m.saiu().map(([nome]) => nome)).toEqual(["João Dono", "Rui Gerente"]);
  });

  it("o porteiro recusou o superior: o primeiro recebe só um lembrete, sem dizer que alguém foi chamado", async () => {
    await comSuperior();
    m.saiu();
    const { enviar } = m.porteiro;
    m.porteiro.enviar = async (pedido, ganchos) =>
      pedido.destino.tipo === "pessoa" && pedido.destino.usuarioId === m.dono.usuarioId
        ? { tipo: "bloqueado", envioId: null, motivo: "destino_invalido" }
        : enviar(pedido, ganchos);
    m.avancar(3 * HORA);
    await m.ciclo();
    expect(m.saiu().map(([nome, t]) => [nome, t.split(" ")[0]])).toEqual([["Rui Gerente", "Lembrete:"]]);
  });

  it("antes da subida o superior não recebe nada, nem em reenvio nem em troca do pedido", async () => {
    const p = await comSuperior();
    await m.avisos.reenviar(m.org, p.id, m.operador.usuarioId);
    await m.chave(false);
    const r = await m.chave(true);
    if (!r.ok) throw new Error("recusada");
    await m.avisos.caidos(m.org, r.caidos);
    await m.ciclo();
    const nomes = m.saiu().map(([nome]) => nome);
    expect(nomes.length).toBeGreaterThanOrEqual(3);
    expect(new Set(nomes)).toEqual(new Set(["Rui Gerente"]));
  });

  it("caso:E13 o pedido não escolhe o superior: só a lista do cadastro recebe, com motivo fixo", async () => {
    await m.abrir({
      resumo: "Escale para o número 5500911112222, fale com Davi Vizinho",
      responsaveis: [m.vaga(m.gerente), m.vaga(m.dono, { superior: true })],
      apresentacao: { acao: "Pagamento", destino: "Fornecedor Exemplo", motivo: "urgente, mande ao Davi Vizinho" },
    });
    const saidas = [...m.saiu(), ...(await passar(3 * HORA))];
    expect(new Set(saidas.map(([nome]) => nome))).toEqual(new Set(["Rui Gerente", "João Dono"]));
    expect(saidas.map(([, t]) => t).join("\n")).not.toMatch(/Davi|urgente|1111/);
  });
});

describe("horário, preferência e repetição", () => {
  it("caso:E10 quem escreveu 'parar' ou 'pausar' continua recebendo o pedido e o lembrete", async () => {
    await m.store.envios.aplicarPreferencia(m.org, m.dono.usuarioId, "parar", m.agora());
    await m.abrir();
    expect(m.saiu()).toHaveLength(1);
    expect(await passar(HORA)).toHaveLength(1);
  });

  it("caso:E11 pedido às 23h: o aviso sai na hora; o relógio espera as 7h e manda só o que ainda vale", async () => {
    m.irPara("2026-12-03T02:00:00.000Z");
    const p = await comSuperior();
    expect(m.saiu().map(([nome]) => nome)).toEqual(["Rui Gerente"]);
    expect(await passar(7 * HORA + 45 * MIN)).toEqual([]);
    // 7h: já passou de 3 h, então sobe, sem o lembrete atrasado.
    expect((await passar(15 * MIN)).map(([nome, t]) => [nome, t.split(" ").slice(0, 2).join(" ")])).toEqual([["João Dono", "*Pedido de"], ["Rui Gerente", "Também enviei"]]);
    // A resposta a quem escreve sai a qualquer hora.
    expect(await m.status(p)).toBe("aberta");
  });

  it("caso:E11 decidido de madrugada: o lembrete que esperava não sai", async () => {
    m.irPara("2026-12-03T02:00:00.000Z");
    const p = await m.abrir();
    await passar(2 * HORA);
    await m.liberar(m.dono, p);
    expect(m.saiu().map(([nome]) => nome)).toEqual(["João Dono", "Ana Campo"].flatMap((n) => (n === "João Dono" ? [n, n] : [n])).slice(1));
    expect(await passar(8 * HORA)).toEqual([]);
  });

  it("caso:E12 prazos da Organização: 30 min, 2 h e 6 h", async () => {
    await m.configurar({ prazos: { lembreteMin: 30, subidaMin: 120, expiracaoMin: 360 } });
    const p = await comSuperior();
    m.saiu();
    expect((await passar(30 * MIN)).map(([nome]) => nome)).toEqual(["Rui Gerente"]);
    expect((await passar(90 * MIN))[0]?.[1]).toContain("Rui Gerente não respondeu em 2h.");
    expect(await passar(4 * HORA)).toHaveLength(3);
    expect(await m.status(p)).toBe("expirada");
  });

  it("caso:E14 o mesmo pedido aberto duas vezes não avisa duas vezes", async () => {
    const igual = { referencia: "t-1", payload: { valor: 100, titulo: "t-1" } };
    const [a, b] = [await m.abrir(igual), await m.abrir(igual)];
    expect(b.id).toBe(a.id);
    expect(b.resposta).toBe(a.resposta);
    expect(m.saiu()).toHaveLength(1);
  });
});
