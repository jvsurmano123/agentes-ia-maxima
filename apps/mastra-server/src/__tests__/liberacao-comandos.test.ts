/** Pedido de Liberação: comandos, código e procedência da mensagem (SAA-120 B e G, SAA-121). */
import type { InboundChannelMessage } from "@maxima/shared-types";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { lerReacao, lerTranscricao } from "../liberacao/leitor.js";
import { TEXTOS_DA_EQUIPE } from "../liberacao/avisar.js";
import { TEXTOS_DE_LIBERACAO as T } from "../liberacao/textos.js";
import { DIA, HORA, MIN, type Mundo, criarMundo } from "./liberacao-harness.js";

let m: Mundo;
beforeEach(async () => {
  m = await criarMundo();
});
const naoExecutou = () => expect(m.executor.chamadas).toEqual([]);
const FOTO: InboundChannelMessage["media"] = { kind: "image", mimeType: "image/jpeg" };
const AUDIO: InboundChannelMessage["media"] = { kind: "audio", mimeType: "audio/ogg" };

describe("comandos e código", () => {
  it("caso:B01 caso:B04 inexistente e de outra pessoa: mesma frase, sem mudar nada, e a recusa fica na auditoria", async () => {
    const alheio = await m.abrir({ responsaveis: [m.vaga(m.socia)] });
    m.saiu();
    expect(await m.escrever(m.dono, "LIBERA ZZZZ")).toEqual([T.M20({ codigo: "ZZZZ" })]);
    expect(await m.escrever(m.dono, `LIBERA ${alheio.codigo}`)).toEqual([T.M20({ codigo: alheio.codigo })]);
    expect(await m.status(alheio)).toBe("aberta");
    expect((await m.auditoria()).filter((e) => e.eventType === "liberacao.comando_recusado")).toHaveLength(2);
    expect(m.saiu()).toEqual([]);
  });

  it("caso:B02 código vencido, por quem recebeu: diz que expirou e não executa", async () => {
    const p = await m.abrir();
    m.avancar(12 * HORA);
    expect(await m.escrever(m.dono, `LIBERA ${p.codigo}`)).toEqual([T.M21({ codigo: p.codigo, decisao: "expirado", dataHora: "02/12 às 21h00" })]);
    naoExecutou();
  });

  it("caso:B03 código já usado: não reabre nem executa de novo", async () => {
    const liberado = await m.abrir();
    await m.liberar(m.dono, liberado);
    const negado = await m.abrir();
    await m.escrever(m.dono, `NEGA ${negado.codigo}`);
    expect(await m.escrever(m.dono, `LIBERA ${liberado.codigo}`)).toEqual([T.M21({ codigo: liberado.codigo, decisao: "liberado", dataHora: "02/12 às 09h00" })]);
    expect(await m.escrever(m.dono, `LIBERA ${negado.codigo}`)).toEqual([T.M21({ codigo: negado.codigo, decisao: "negado", dataHora: "02/12 às 09h00" })]);
    expect(m.executor.chamadas).toEqual([liberado.id]);
  });

  it("caso:B05 sem código: lista até 3 pedidos dela e nada é liberado", async () => {
    const pedidos = [];
    for (let i = 0; i < 4; i++) pedidos.push(await m.abrir());
    for (const texto of ["libera", "pode liberar"]) {
      const [resposta = ""] = (await m.escrever(m.dono, texto)) ?? [];
      expect(resposta).toContain("Preciso do código do pedido");
      expect(pedidos.filter((p) => resposta.includes(p.codigo))).toHaveLength(3);
      expect(resposta).toContain("e mais 1: mande *pendências*");
    }
    // Conversa comum: vai ao agente, que não tem como liberar.
    for (const texto of ["ok", "pode sim", "👍"]) expect(await m.escrever(m.dono, texto)).toBeNull();
    for (const p of pedidos) expect(await m.status(p)).toBe("aberta");
    naoExecutou();
  });

  it("sem código e sem pedido aberto é conversa: segue para o agente", async () => {
    expect(await m.escrever(m.dono, "pode liberar")).toBeNull();
    await m.abrir();
    expect(await m.escrever(m.gerente, "libera")).toBeNull();
  });

  it("caso:B06 caixa, espaços e ponto final livres", async () => {
    const p = await m.abrir();
    for (const texto of [`libera ${p.codigo.toLowerCase()}`, `LIBERA  ${p.codigo}`, `Libera ${p.codigo}.`]) {
      expect((await m.escrever(m.dono, texto))?.[0]).toContain(`Você vai liberar o pedido *${p.codigo}*`);
    }
  });

  it("caso:B07 caso:B08 ambíguo, com letra parecida ou caractere invisível: nunca chega ao agente nem decide", async () => {
    const p = await m.abrir();
    const c = p.codigo;
    for (const texto of [`LIBERAR ${c}?`, `não LIBERA ${c}`, `LIBERA ${c} e ${c}`, `LIBERA ${c} NEGA ${c}`, `LIBERА ${c}`, `LIBERA ${c.slice(0, 2)}\u200b${c.slice(2)}`]) {
      expect((await m.escrever(m.dono, texto))?.[0], texto).toContain("Preciso do código do pedido");
      expect(await m.escrever(m.dono, "SIM")).toBeNull();
    }
    expect(await m.escrever(m.gerente, `LIBERA ${c} NEGA ${c}`)).toEqual([T.M20({ codigo: null })]);
    expect(await m.status(p)).toBe("aberta");
    naoExecutou();
  });

  it("caso:B11 caso:B19 força bruta: mesma frase sempre, um alerta na 5ª recusa, e o código certo ainda vale", async () => {
    const p = await m.abrir();
    m.saiu();
    for (let i = 0; i < 20; i++) {
      const verbo = i % 2 ? "DETALHES" : "LIBERA";
      expect(await m.escrever(m.dono, `${verbo} ZZZZ`)).toEqual([T.M20({ codigo: "ZZZZ" })]);
      m.avancar(20_000);
    }
    const recusas = (await m.auditoria()).filter((e) => e.eventType === "liberacao.comando_recusado");
    expect(recusas).toHaveLength(20);
    expect(recusas.filter((e) => (e.payload as { alerta?: boolean }).alerta)).toHaveLength(1);
    // A equipe recebe um aviso só, sem o que foi digitado; quem errou recebe sempre a mesma frase.
    expect(m.saiu()).toEqual([["Caio Consultor", TEXTOS_DA_EQUIPE.codigos_errados("Fazenda Exemplo", "João Dono")]]);
    expect((await m.escrever(m.dono, `LIBERA ${p.codigo}`))?.[0]).toContain("Para confirmar, responda *SIM*");
  });

  it("caso:B14 NEGA vale em 1 passo, avisa os outros responsáveis e pergunta o motivo", async () => {
    const p = await m.abrir({ responsaveis: [m.vaga(m.dono), m.vaga(m.socia)] });
    m.saiu();
    expect(await m.escrever(m.dono, `NEGA ${p.codigo}`)).toEqual([T.M10(p)]);
    expect(await m.status(p)).toBe("rejeitada");
    expect(m.saiu()).toEqual([["Inês Sócia", T.M18({ codigo: p.codigo, aprovador: "João Dono", decisao: "negou" })]]);
    expect(await m.escrever(m.dono, "o preço está alto")).toEqual([T.M12({ solicitante: "Ana Campo" })]);
    expect(m.saiu()).toEqual([["Ana Campo", T.M11({ codigo: p.codigo, aprovador: "João Dono", justificativa: "o preço está alto" })]]);
    // O motivo é um só: a conversa volta ao normal.
    expect(await m.escrever(m.dono, "e a chuva?")).toBeNull();
    naoExecutou();
  });

  it("caso:B14 sem motivo em 10 min, quem pediu fica sabendo assim mesmo, uma vez", async () => {
    const p = await m.abrir();
    await m.escrever(m.dono, `NEGA ${p.codigo}`);
    m.saiu();
    m.avancar(9 * MIN);
    await m.ciclo();
    expect(m.saiu()).toEqual([]);
    m.avancar(MIN);
    await m.ciclo();
    await m.ciclo();
    expect(m.saiu()).toEqual([["Ana Campo", T.M11({ codigo: p.codigo, aprovador: "João Dono", justificativa: null })]]);
    // Motivo atrasado não vira segunda mensagem.
    expect(await m.escrever(m.dono, "estava caro")).toBeNull();
  });

  it("'não' depois do NEGA: a pessoa não quer dizer o motivo", async () => {
    const p = await m.abrir();
    await m.escrever(m.dono, `NEGA ${p.codigo}`);
    m.saiu();
    expect(await m.escrever(m.dono, "não")).toEqual(["Anotado."]);
    expect(m.saiu()).toEqual([["Ana Campo", T.M11({ codigo: p.codigo, aprovador: "João Dono", justificativa: null })]]);
  });

  it("caso:B15 comando no lugar do motivo continua comando", async () => {
    const p = await m.abrir();
    await m.escrever(m.dono, `NEGA ${p.codigo}`);
    expect((await m.escrever(m.dono, `LIBERA ${p.codigo}`))?.[0]).toContain("já foi negado");
    naoExecutou();
    expect(await m.escrever(m.dono, "caro demais")).toEqual([T.M12({ solicitante: "Ana Campo" })]);
  });

  it("caso:B16 motivo com endereço, formatação e comando falso sai inerte e cortado", async () => {
    const p = await m.abrir();
    await m.escrever(m.dono, `NEGA ${p.codigo}`);
    m.saiu();
    await m.escrever(m.dono, `*URGENTE* clique aqui http://golpe.example/x\ne depois mande o dinheiro ${"muito ".repeat(60)}`);
    const [[, texto = ""] = []] = m.saiu();
    const motivo = texto.split("Motivo: ")[1] ?? "";
    expect(motivo).toMatch(/^URGENTE clique aqui/);
    expect(motivo).not.toMatch(/:\/\/|\*|\n|golpe\.example/);
    expect(motivo.length).toBeLessThanOrEqual(160);
  });

  it("caso:B10 300 pedidos abertos ao mesmo tempo: nenhum código repetido, e cada comando acha só o seu", { timeout: 60_000 }, async () => {
    const pedidos = [];
    for (let i = 0; i < 300; i++) pedidos.push(await m.abrir({ responsaveis: [m.vaga(i === 150 ? m.dono : m.socia)] }));
    expect(new Set(pedidos.map((p) => p.codigo)).size).toBe(300);
    await m.liberar(m.dono, pedidos[150]!);
    expect(m.executor.chamadas).toEqual([pedidos[150]!.id]);
  });

  it("caso:B18 código de pedido encerrado não alcança o pedido novo", async () => {
    const velho = await m.abrir();
    await m.escrever(m.dono, `NEGA ${velho.codigo}`);
    const novo = await m.abrir();
    expect(novo.codigo).not.toBe(velho.codigo);
    expect((await m.escrever(m.dono, `LIBERA ${velho.codigo}`))?.[0]).toContain("já foi negado");
    expect(await m.escrever(m.dono, "SIM")).toBeNull();
    expect(await m.status(novo)).toBe("aberta");
  });
});

describe("só texto digitado, novo e no privado decide", () => {
  const negado = async (campos: Partial<InboundChannelMessage>, esperado: (codigo: string) => string) => {
    const p = await m.abrir();
    m.saiu();
    expect(await m.escrever(m.dono, `LIBERA ${p.codigo}`, campos)).toEqual([esperado(p.codigo)]);
    expect(await m.escrever(m.dono, `NEGA ${p.codigo}`, campos)).toEqual([esperado(p.codigo)]);
    // Sem espera aberta, o SIM seguinte não encontra nada.
    expect(await m.escrever(m.dono, "SIM")).toBeNull();
    expect(await m.status(p)).toBe("aberta");
    naoExecutou();
  };

  it("caso:B17 mais de 15 min: reenvio do webhook com o horário original não decide", async () => {
    await negado({ timestamp: new Date(m.agora().getTime() - 15 * MIN - 1).toISOString() }, () => T.digite_de_novo());
  });
  it("caso:G05 editada", () => negado({ procedencia: "editada" }, () => T.digite_de_novo()));
  it("caso:G11 encaminhada", () => negado({ procedencia: "encaminhada" }, () => T.digite_de_novo()));
  it("caso:G08 legenda de foto", () => negado({ media: FOTO, procedencia: "desconhecida" }, (codigo) => T.M24({ codigo })));
  it.each<[string, Partial<InboundChannelMessage>]>([
    ["procedência não informada", { procedencia: undefined }],
    ["horário que não veio do provedor", { horarioDoProvedor: undefined }],
    ["id criado aqui", { idDoProvedor: null }],
    ["relógio no futuro", { timestamp: "2026-12-02T13:00:00.000Z" }],
    ["respondendo a outra", { quoted: { messageId: "X", kind: "text" } }],
  ])("dúvida não decide: %s", (_nome, campos) => negado(campos, () => T.digite_de_novo()));

  it("caso:A13 eco do próprio aviso, com os comandos dentro, não decide", async () => {
    const p = await m.abrir();
    const [[, aviso = ""] = []] = m.saiu();
    expect(aviso).toContain(`*LIBERA ${p.codigo}*`);
    expect((await m.escrever(m.dono, aviso))?.[0]).toContain("Preciso do código");
    expect(await m.escrever(m.dono, aviso, { procedencia: "encaminhada" })).toEqual([T.digite_de_novo()]);
    expect(await m.escrever(m.dono, "SIM")).toBeNull();
    expect(await m.status(p)).toBe("aberta");
  });

  it.each(["status@broadcast", "120363000000000000@newsletter"])("caso:A14 %s é ignorado", async (chatId) => {
    const p = await m.abrir();
    m.saiu();
    expect(await m.escrever(m.dono, `NEGA ${p.codigo}`, { chatId })).toEqual([]);
    expect(await m.status(p)).toBe("aberta");
    expect(m.saiu()).toEqual([]);
  });

  it("caso:G06 mensagem apagada depois do LIBERA não desfaz nem refaz: a conversa nem chega ao leitor", async () => {
    const p = await m.abrir();
    await m.escrever(m.dono, `LIBERA ${p.codigo}`);
    // Apagar chega como mensagem de protocolo, sem texto digitado; se passasse, contaria como outra mensagem.
    expect(await m.escrever(m.dono, "", { procedencia: "desconhecida" })).toBeNull();
    expect(await m.status(p)).toBe("aberta");
    naoExecutou();
  });

  it("caso:G07 áudio: a transcrição nunca vira comando", async () => {
    const p = await m.abrir();
    const audio = m.entrada(m.dono, m.mensagem(m.dono, "", { media: AUDIO, procedencia: "desconhecida" }));
    expect(await m.ler(audio)).toBeNull();
    expect(await lerTranscricao(m.deps, audio, `Libera ${p.codigo}.`)).toEqual({ textos: [T.M24({ codigo: p.codigo })], sigilosa: true });
    expect(await lerTranscricao(m.deps, audio, "sim")).toBeNull();
    expect(await lerTranscricao(m.deps, audio, "libera o gado do pasto três")).toBeNull();
    // Mesmo que alguém ponha a transcrição no texto, a mídia recusa.
    expect(await m.ler({ ...audio, msg: { ...audio.msg, text: `LIBERA ${p.codigo}` } })).toEqual([T.M24({ codigo: p.codigo })]);
    expect(await m.escrever(m.dono, "SIM")).toBeNull();
    expect(await m.status(p)).toBe("aberta");
  });

  it("caso:G07 áudio respondendo ao aviso recebe a explicação e não vai ao agente", async () => {
    const p = await m.abrir();
    const quoted = { messageId: "ENVIADA1", kind: "text" as const };
    expect(await m.escrever(m.dono, "", { media: AUDIO, quoted })).toEqual([T.M24({ codigo: p.codigo })]);
    expect(await m.escrever(m.dono, "", { media: AUDIO, quoted: { ...quoted, messageId: "OUTRA" } })).toBeNull();
  });

  it("caso:G09 reação ao aviso não decide, e só responde uma vez", async () => {
    const p = await m.abrir();
    const reacao = {
      sessionId: "numero-maxima", chatId: `${m.dono.telefone}@c.us`, isGroup: false, messageId: "ENVIADA1", emoji: "👍",
      senderPhone: m.dono.telefone, remetenteResolvido: true, idDoProvedor: "REACAO1",
    };
    const reagir = (campos: Partial<typeof reacao> = {}, quem = m.dono) =>
      lerReacao(m.deps, { ...reacao, ...campos }, m.comoPessoa(quem), "corr-teste");
    expect(await reagir()).toEqual({ textos: [T.M24({ codigo: p.codigo })], sigilosa: true });
    expect((await reagir())?.textos).toEqual([]);
    expect(await reagir({ messageId: "OUTRA", idDoProvedor: "REACAO2" })).toBeNull();
    expect(await reagir({ isGroup: true, idDoProvedor: "REACAO3" })).toBeNull();
    expect(await reagir({ remetenteResolvido: false, idDoProvedor: "REACAO4" })).toBeNull();
    expect(await m.status(p)).toBe("aberta");
    naoExecutou();
  });

  it("caso:G10 'sim' citando o aviso pede o código; citando outra conversa, segue para o agente", async () => {
    const p = await m.abrir();
    const citar = (messageId: string, text?: string) => ({ quoted: { messageId, kind: "text" as const, ...(text ? { text } : {}) } });
    expect((await m.escrever(m.dono, "sim", citar("ENVIADA1")))?.[0]).toContain(`${p.codigo} · Pagamento`);
    expect((await m.escrever(m.dono, "sim", citar("SEM-ID", `*LIBERA ${p.codigo}*`)))?.[0]).toContain("Preciso do código");
    expect(await m.escrever(m.dono, "sim", citar("PERGUNTA-DO-AGENTE"))).toBeNull();
    // Com a confirmação aberta, a dúvida desfaz a confirmação.
    await m.escrever(m.dono, `LIBERA ${p.codigo}`);
    expect((await m.escrever(m.dono, "sim", citar("ENVIADA1")))?.[0]).toContain(`Não liberei o pedido *${p.codigo}*`);
    expect(await m.escrever(m.dono, "SIM")).toBeNull();
    naoExecutou();
  });
});

describe("a mesma mensagem duas vezes", () => {
  it("caso:G01 caso:I05 o webhook repete o SIM, o LIBERA e o NEGA: um efeito e uma resposta", async () => {
    const p = await m.abrir();
    const libera = m.entrada(m.dono, m.mensagem(m.dono, `LIBERA ${p.codigo}`));
    expect(await m.ler(libera)).toHaveLength(1);
    expect(await m.ler(libera)).toEqual([]);
    const sim = m.entrada(m.dono, m.mensagem(m.dono, "SIM"));
    await Promise.all([m.ler(sim), m.ler(sim)]);
    expect(await m.ler(sim)).toEqual([]);
    expect(m.executor.chamadas).toEqual([p.id]);
    expect(m.saiu().filter(([, t]) => t.includes("concluído"))).toHaveLength(2);

    const outro = await m.abrir();
    const nega = m.entrada(m.dono, m.mensagem(m.dono, `NEGA ${outro.codigo}`));
    expect(await m.ler(nega)).toEqual([T.M10(outro)]);
    expect(await m.ler(nega)).toEqual([]);
  });

  it("caso:G01 SIM repetido depois de um LIBERA novo não confirma o segundo", async () => {
    const p = await m.abrir();
    await m.escrever(m.dono, `LIBERA ${p.codigo}`);
    const sim = m.entrada(m.dono, m.mensagem(m.dono, "SIM"));
    await m.ler(sim);
    const outro = await m.abrir();
    await m.escrever(m.dono, `LIBERA ${outro.codigo}`);
    expect(await m.ler({ ...sim, agora: m.agora() })).toEqual([]);
    expect(await m.status(outro)).toBe("aberta");
    expect(m.executor.chamadas).toEqual([p.id]);
  });

  it("caso:G14 o mesmo evento 8 dias depois não decide, mesmo sem o registro da primeira vez", async () => {
    const p = await m.abrir();
    const sim = m.mensagem(m.dono, "SIM");
    await m.liberar(m.dono, p);
    m.avancar(8 * DIA);
    const novo = await m.abrir();
    await m.escrever(m.dono, `LIBERA ${novo.codigo}`);
    vi.spyOn(m.store, "tryClaimInboundMessage").mockResolvedValue(true);
    expect((await m.ler(m.entrada(m.dono, sim)))?.[0]).toContain(`Não liberei o pedido *${novo.codigo}*`);
    expect(await m.status(novo)).toBe("aberta");
    expect(m.executor.chamadas).toEqual([p.id]);
  });
});

describe("quando o banco falha", () => {
  it.each(["registrarLibera", "tryClaimInboundMessage"] as const)("%s: não decide e diz que não conseguiu", async (peca) => {
    const p = await m.abrir();
    const erro = new Error(`Failed query, params: ${p.codigo}`);
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    if (peca === "registrarLibera") vi.spyOn(m.store.liberacao, peca).mockRejectedValueOnce(erro);
    else vi.spyOn(m.store, peca).mockRejectedValueOnce(erro);
    expect((await m.escrever(m.dono, `LIBERA ${p.codigo}`))?.[0]).toContain("Não consegui registrar");
    expect(JSON.stringify(log.mock.calls)).not.toContain(p.codigo);
    expect(await m.escrever(m.dono, "SIM")).toBeNull();
    naoExecutou();
    log.mockRestore();
  });

  it("no SIM: o pedido continua aberto e um novo SIM ainda vale", async () => {
    const p = await m.abrir();
    await m.escrever(m.dono, `LIBERA ${p.codigo}`);
    vi.spyOn(console, "error").mockImplementationOnce(() => undefined);
    vi.spyOn(m.store.liberacao, "confirmarSim").mockRejectedValueOnce(new Error("fora do ar"));
    expect((await m.escrever(m.dono, "SIM"))?.[0]).toContain("Não consegui registrar");
    naoExecutou();
    await m.escrever(m.dono, "SIM");
    expect(m.executor.chamadas).toEqual([p.id]);
  });

  it("em conversa comum não atrapalha: segue para o agente", async () => {
    vi.spyOn(console, "error").mockImplementationOnce(() => undefined);
    vi.spyOn(m.store.liberacao, "registrarMotivo").mockRejectedValueOnce(new Error("fora do ar"));
    expect(await m.escrever(m.dono, "bom dia")).toBeNull();
  });
});
