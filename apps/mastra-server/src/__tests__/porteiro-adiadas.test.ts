/** Adiadas e repetições (SAA-257, itens 3 e 5): reavaliadas antes de sair, juntas e sempre com tempo. */
import { beforeEach, expect, it } from "vitest";
import type { EnvioRecord } from "@maxima/governance-db";
import { emCadaStore } from "./autorizacao-harness.js";
import { criarAmbiente, erroHttp, MEIO_DIA, MIN, NOITE, SETE_DA_MANHA, sempre, type AmbienteDaPorta } from "./porteiro-ambiente.js";
import type { PedidoDeEnvio } from "../porteiro/contrato.js";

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

  it("junta até 3 assuntos do maior valor para o menor e conta o resto", async () => {
    await adiar("Sem valor");
    await adiar("Diesel", { valorReais: 900 });
    await adiar("Trator", { valorReais: 90_000 });
    await adiar("Sal", { valorReais: 4_000 });
    await adiar("Arame", { valorReais: 100 });
    f.relogio.agora = SETE_DA_MANHA;
    expect(await sair()).toEqual({ ...NADA, enviadas: 1 });
    expect(textos()).toEqual(["Juntei 5 assuntos que estavam esperando o horário:\n• Trator\n• Sal\n• Diesel\ne mais 2."]);
    expect(await sair()).toEqual(NADA);
  });

  it("sem assunto usa a primeira linha; anexo sai sozinho", async () => {
    await adiar("", { conteudo: { texto: "\nPrimeira linha\nsegunda" } });
    await adiar("Outro");
    await adiar("Foto", { conteudo: { texto: "Veja a foto", mediaUrl: "https://exemplo.com.br/foto.jpg" }, valorReais: 10 });
    f.relogio.agora = SETE_DA_MANHA;
    expect(await sair()).toEqual({ ...NADA, enviadas: 2 });
    expect(textos()).toEqual(["Veja a foto", "Juntei 2 assuntos que estavam esperando o horário:\n• Primeira linha\n• Outro"]);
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

  it("a mensagem conjunta recusada volta como ela mesma, e só se todas ainda valerem", async () => {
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
    expect(await porta.repetirRecusadas(f.org.id, sempre)).toEqual({ ...NADA, bloqueadas: 1 });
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
