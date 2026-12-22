/** Adiadas e repetições (SAA-257, itens 3 e 5): reavaliadas antes de sair, juntas e sempre com tempo. */
import { beforeEach, expect, it } from "vitest";
import type { EnvioRecord } from "@maxima/governance-db";
import { emCadaStore } from "./autorizacao-harness.js";
import { criarAmbiente, erroHttp, MEIO_DIA, MIN, NOITE, SETE_DA_MANHA, sempre, type AmbienteDaPorta } from "./porteiro-ambiente.js";
import { marcar } from "../porteiro/contexto.js";
import type { PedidoDeEnvio } from "../porteiro/contrato.js";

const LINHA = "\n\n———————\n\n";
const NADA = { enviadas: 0, falhas: 0, bloqueadas: 0, restantes: 0 };
const DIA = 24 * 60 * MIN;

emCadaStore("saída das adiadas", (novoAmbiente) => {
  let f: AmbienteDaPorta;
  beforeEach(async () => {
    f = await criarAmbiente((await novoAmbiente()).stores);
    await f.aplicar();
    f.relogio.agora = NOITE;
  });
  const adiar = async (assunto: string, extra: Partial<PedidoDeEnvio> = {}) => {
    const r = await f.porta.enviar(f.pedido({ conteudo: { texto: `Texto de ${assunto}`, assunto }, ...extra }));
    expect(r.tipo).toBe("adiado");
    // Empate de valor sai na ordem de chegada.
    f.relogio.agora = new Date(f.relogio.agora.getTime() + 1_000);
  };
  /** Guarda uma adiada de ontem à noite, já vencida a espera. */
  const adiarDeNovo = async (assunto: string) => {
    const { agora } = f.relogio;
    f.relogio.agora = new Date("2026-12-22T23:00:00Z");
    await adiar(assunto);
    f.relogio.agora = agora;
  };
  const sair = (porta = f.porta, haTempo = sempre) => porta.sairAdiadas(f.org.id, haTempo);
  const textos = () => f.enviadas().map((m) => m.text);

  it("a mensagem das 20h sai às 7h, inteira e uma vez, mesmo com duas instâncias", async () => {
    await adiar("Nota");
    f.relogio.agora = new Date(SETE_DA_MANHA.getTime() - MIN);
    expect(await sair()).toEqual(NADA);
    f.relogio.agora = SETE_DA_MANHA;
    const [a, b] = await Promise.all([sair(f.porta), sair(f.porta2)]);
    expect(a.enviadas + b.enviadas).toBe(1);
    expect(textos()).toEqual(["Texto de Nota"]);
    expect(f.historico).toHaveLength(1);
    expect((await f.store.envios.trabalhoDeEnvio(f.org.id, f.relogio.agora)).adiadas).toEqual([]);
  });

  it("junta o texto inteiro de até 3, do maior valor para o menor; as outras saem no ciclo seguinte", async () => {
    await adiar("Sem valor");
    await adiar("Diesel", { valorReais: 900 });
    await adiar("Trator", { valorReais: 90_000, conteudo: { texto: "Trator 5\nTroca de óleo na sexta.\nLevar ao galpão.", assunto: "Trator" } });
    await adiar("Sal", { valorReais: 4_000 });
    await adiar("Arame", { valorReais: 100 });
    f.relogio.agora = SETE_DA_MANHA;
    expect(await sair()).toEqual({ ...NADA, enviadas: 1 });
    expect(textos()).toEqual([
      ["Juntei 3 mensagens que estavam esperando o horário:\n\nTrator 5\nTroca de óleo na sexta.\nLevar ao galpão.", "Texto de Sal", "Texto de Diesel", "E mais 2, que mando em seguida."].join(LINHA),
    ]);
    expect(await sair()).toEqual({ ...NADA, enviadas: 1 });
    expect(textos()[1]).toBe(["Juntei 2 mensagens que estavam esperando o horário:\n\nTexto de Arame", "Texto de Sem valor"].join(LINHA));
    expect(await sair()).toEqual(NADA);
  });

  it("no limite do WhatsApp vão menos, e nenhum texto é cortado", async () => {
    const texto = (letra: string, n: number) => letra.repeat(n);
    for (const [i, [letra, n]] of ([["a", 1900], ["b", 1900], ["c", 4096], ["d", 10]] as const).entries()) {
      await adiar("", { conteudo: { texto: texto(letra, n) }, valorReais: 100 - i });
    }
    f.relogio.agora = SETE_DA_MANHA;
    for (const enviadas of [1, 1, 1, 0]) expect(await sair()).toEqual({ ...NADA, enviadas });
    expect(textos()[0]).toMatch(/^Juntei 2 .*\n\na{1900}\n\n—+\n\nb{1900}\n\n—+\n\nE mais 2, que mando em seguida\.$/);
    expect(textos().slice(1)).toEqual([texto("c", 4096), texto("d", 10)]);
    expect(Math.max(...textos().map((t) => t.length))).toBeLessThanOrEqual(4096);
  });

  it("a que ficou para depois ainda expira em 7 dias", async () => {
    for (const nome of ["A", "B", "C", "D"]) await adiar(nome);
    f.relogio.agora = SETE_DA_MANHA;
    await sair();
    f.relogio.agora = new Date(NOITE.getTime() + 7 * DIA + MIN);
    expect(await sair()).toEqual(NADA);
    expect(await f.store.envios.expirarAdiadas(f.org.id, f.relogio.agora)).toBe(1);
    expect(textos()).toHaveLength(1);
  });

  it("anexo sai sozinho, no mesmo ciclo", async () => {
    await adiar("Um");
    await adiar("Outro");
    await adiar("Foto", { conteudo: { texto: "Veja a foto", mediaUrl: "https://exemplo.com.br/foto.jpg" }, valorReais: 10 });
    await adiar("Nota", { conteudo: { texto: "Veja a nota", mediaUrl: "https://exemplo.com.br/nota.jpg" } });
    f.relogio.agora = SETE_DA_MANHA;
    expect(await sair()).toEqual({ ...NADA, enviadas: 3 });
    expect(textos()).toEqual(["Veja a foto", ["Juntei 2 mensagens que estavam esperando o horário:\n\nTexto de Um", "Texto de Outro"].join(LINHA), "Veja a nota"]);
  });

  it("horário que fecha durante o ritmo: a conjunta volta para a fila e sai inteira no dia seguinte", async () => {
    await adiar("Um");
    await adiar("Dois");
    f.relogio.agora = new Date("2026-12-22T21:59:00Z");
    const lenta = f.abrirPorta(f.store, {
      canal: {
        sendNow: async (m, o) => {
          f.relogio.agora = new Date("2026-12-22T22:00:30Z");
          await o?.antesDeEnviar?.();
          return f.driver.sendMessage(m);
        },
      },
    });
    expect(await sair(lenta)).toEqual(NADA);
    f.relogio.agora = new Date("2026-12-23T10:00:00Z");
    await adiarDeNovo("Novo");
    const porta = f.abrirPorta(f.store, { aindaVale: async (e: EnvioRecord) => e.origem !== "adiadas" });
    expect(await sair(porta)).toEqual({ ...NADA, enviadas: 1 });
    expect(textos()).toEqual([["Juntei 2 mensagens que estavam esperando o horário:\n\nTexto de Um", "Texto de Dois"].join(LINHA)]);
    expect(await sair(porta)).toEqual({ ...NADA, enviadas: 1 });
    expect(textos()[1]).toBe("Texto de Novo");
  });

  it("reavalia antes de sair: parar, nível, validade da rotina e 7 dias", async () => {
    const bia = await f.pessoa("Bia");
    const caio = await f.pessoa("Caio", 1);
    await adiar("Da Ana");
    await adiar("Da Bia", { destino: { tipo: "pessoa", usuarioId: bia.id }, referencia: { velha: true } });
    await adiar("Do Caio", { destino: { tipo: "pessoa", usuarioId: caio.id }, nivelMinimo: 1 });
    await f.store.envios.aplicarPreferencia(f.org.id, f.ana.id, "parar", NOITE);
    const papel = (await f.store.listPapeisDoUsuario(f.org.id, caio.id))[0]!;
    await f.store.updatePapel(f.org.id, papel.id, { nivelPermissao: 0 });
    f.relogio.agora = SETE_DA_MANHA;
    const porta = f.abrirPorta(f.store, { aindaVale: async (e: EnvioRecord) => !e.referencia?.velha });
    expect(await sair(porta)).toEqual({ ...NADA, bloqueadas: 2 });
    expect(textos()).toEqual([]);
    expect((await f.linhas()).map((l) => l.motivo).sort()).toEqual(["deixou_de_valer", "pessoa_pediu_parar", "sem_permissao"]);
    f.relogio.agora = NOITE;
    await adiar("Antiga", { destino: { tipo: "pessoa", usuarioId: bia.id } });
    f.relogio.agora = new Date(NOITE.getTime() + 7 * DIA);
    expect(await sair()).toEqual(NADA);
    expect(textos()).toEqual([]);
  });

  it("rotina espera com as rotinas desligadas no servidor; aviso sai; em registrar nada sai", async () => {
    await adiar("Rotina");
    await adiar("Aviso", { classe: "aviso_sistema", origem: "pedido-agente:1" });
    f.relogio.agora = SETE_DA_MANHA;
    expect(await sair(f.abrirPorta(f.store, { rotinasLigadas: () => false }))).toEqual({ ...NADA, enviadas: 1 });
    expect(textos()).toEqual(["Texto de Aviso"]);
    await f.store.envios.definirConfiguracaoEnvio(f.org.id, { modo: "registrar" }, f.operadorId);
    expect(await sair()).toEqual(NADA);
    await f.aplicar();
    expect(await sair()).toEqual({ ...NADA, enviadas: 1 });
    expect(textos()).toEqual(["Texto de Aviso", "Texto de Rotina"]);
  });

  it("sem tempo, para entre um destino e outro e diz quantas ficaram", async () => {
    const bia = await f.pessoa("Bia");
    await adiar("Da Ana");
    await adiar("Da Bia", { destino: { tipo: "pessoa", usuarioId: bia.id } });
    f.relogio.agora = SETE_DA_MANHA;
    expect(await sair(f.porta, () => false)).toEqual({ ...NADA, restantes: 2 });
    expect(await sair(f.porta, () => f.enviadas().length === 0)).toEqual({ ...NADA, enviadas: 1, restantes: 1 });
    expect(await sair()).toEqual({ ...NADA, enviadas: 1 });
  });

  it("sensível adiado não escapa para grupo se o cadastro da pessoa virar chat de grupo", async () => {
    await adiar("Salário", { sensivel: true });
    const g = await f.grupo();
    f.relogio.agora = SETE_DA_MANHA;
    const porta = f.abrirPorta(f.store, { enderecoPrivado: async () => ({ sessao: f.sessao, chatId: g.wahaGroupId }) });
    expect(await sair(porta)).toEqual({ ...NADA, bloqueadas: 1 });
    expect(textos()).toEqual([]);
  });

  it("a mensagem conjunta recusada volta como ela mesma, sem a que deixou de valer", async () => {
    await adiar("Um", { referencia: { n: 1 } });
    await adiar("Dois", { referencia: { n: 2 } });
    f.relogio.agora = SETE_DA_MANHA;
    f.driver.failNextSend(erroHttp(422));
    expect(await sair()).toEqual({ ...NADA, falhas: 1 });
    expect(await f.porta.repetirRecusadas(f.org.id, sempre)).toEqual(NADA);
    f.relogio.agora = new Date(SETE_DA_MANHA.getTime() + 5 * MIN);
    f.driver.failNextSend(erroHttp(422));
    expect(await f.porta.repetirRecusadas(f.org.id, sempre)).toEqual({ ...NADA, falhas: 1 });
    f.relogio.agora = new Date(SETE_DA_MANHA.getTime() + 10 * MIN);
    const porta = f.abrirPorta(f.store, { aindaVale: async (e: EnvioRecord) => e.referencia?.n !== 2 });
    expect(await porta.repetirRecusadas(f.org.id, sempre)).toEqual({ ...NADA, enviadas: 1 });
    expect(textos()).toEqual(["Texto de Um"]);
    const linhas = await f.linhas();
    expect(linhas.find((l) => l.referencia?.n === 2)).toMatchObject({ decisao: "bloquear", motivo: "deixou_de_valer", agrupadaEm: null });
    expect(linhas.find((l) => l.referencia?.n === 1)).toMatchObject({ decisao: "enviar", agrupadaEm: expect.any(String) });
  });

  it("no grupo, a parte retirada leva a marcação dela", async () => {
    const g = await f.grupo();
    const bia = await f.pessoa("Bia");
    for (const p of [f.ana, bia]) {
      await adiar("", { destino: { tipo: "grupo", grupoId: g.id }, conteudo: { texto: `${marcar(p.id)}, falta a nota.` }, mencionados: [p.id], referencia: { de: p.id } });
    }
    f.relogio.agora = SETE_DA_MANHA;
    let saiu = "";
    const porta = f.abrirPorta(f.store, {
      aindaVale: async (e: EnvioRecord) => e.referencia?.de !== saiu,
      canal: { sendNow: async (m, o) => ((saiu = bia.id), await o?.antesDeEnviar?.(), f.driver.sendMessage(m)) },
    });
    expect(await sair(porta)).toEqual({ ...NADA, enviadas: 1 });
    expect(f.enviadas()).toMatchObject([{ text: `@${f.ana.telefone}, falta a nota.`, mentions: [f.ana.telefone] }]);
  });

  it("nenhuma parte vale: a conjunta não sai", async () => {
    await adiar("Um");
    await adiar("Dois");
    f.relogio.agora = SETE_DA_MANHA;
    let vale = true;
    const porta = f.abrirPorta(f.store, {
      aindaVale: async () => vale,
      canal: { sendNow: async (m, o) => ((vale = false), await o?.antesDeEnviar?.(), f.driver.sendMessage(m)) },
    });
    expect(await sair(porta)).toEqual({ ...NADA, bloqueadas: 1 });
    expect(textos()).toEqual([]);
  });

  it("repetição: uma vez entre instâncias, com o texto original, e o veto é o de agora", async () => {
    f.relogio.agora = MEIO_DIA;
    const recusar = async (extra: Partial<PedidoDeEnvio> = {}) => {
      f.driver.failNextSend(erroHttp(422));
      expect((await f.porta.enviar(f.pedido(extra))).tipo).toBe("falhou");
    };
    await recusar();
    f.relogio.agora = new Date(MEIO_DIA.getTime() + 5 * MIN);
    expect(await f.porta.repetirRecusadas(f.org.id, () => false)).toEqual({ ...NADA, restantes: 1 });
    const [a, b] = await Promise.all([f.porta, f.porta2].map((p) => p.repetirRecusadas(f.org.id, sempre)));
    expect(a!.enviadas + b!.enviadas).toBe(1);
    expect(textos()).toEqual(["Bom dia"]);

    // Fora do horário espera; parar cancela.
    const fimDaTarde = new Date("2026-12-21T21:58:00Z");
    f.relogio.agora = fimDaTarde;
    await recusar();
    f.relogio.agora = new Date(fimDaTarde.getTime() + 5 * MIN);
    expect(await f.porta.repetirRecusadas(f.org.id, sempre)).toEqual(NADA);
    expect((await f.linhas())[0]).toMatchObject({ entrega: "falhou", tentativas: 1 });
    await f.store.envios.aplicarPreferencia(f.org.id, f.ana.id, "parar", f.relogio.agora);
    expect((await f.linhas())[0]).toMatchObject({ entrega: "cancelada", motivo: "pessoa_pediu_parar" });
    expect(textos()).toHaveLength(1);
  });
});
