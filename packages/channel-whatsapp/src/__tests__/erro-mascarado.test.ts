import { inspect } from "node:util";
import { describe, expect, it } from "vitest";
import {
  EvolutionApiDriver,
  InMemoryMessageQueue,
  WahaGowsDriver,
  WhatsAppChannelAdapter,
  mascararErro,
  type FetchLike,
} from "../index.js";

const FONE = "5565999990003";
const GRUPO = "120363000000000111@g.us";
const CORRELACAO = "00000000-0000-4000-8000-123456789012";
const sessions = { maxima: "internal" } as const;

const recusa: FetchLike = async () => new Response(`{"erro":"${FONE}@s.whatsapp.net fora de ${GRUPO}"}`, { status: 500 });
const queda: FetchLike = async (url) => {
  throw new Error(`falha em ${url} para ${FONE}`, { cause: new Error(`socket de ${GRUPO}`) });
};
/** `AbortSignal.timeout` devolve `DOMException`, cuja mensagem não aceita atribuição. */
const demora: FetchLike = async () => {
  throw new DOMException(`tempo esgotado para ${FONE}`, "TimeoutError");
};

const evolution = (fetch: FetchLike) => new EvolutionApiDriver({ baseUrl: "https://evolution.exemplo.com", apiKey: "k", sessions, fetch });
const waha = (fetch: FetchLike) => new WahaGowsDriver({ baseUrl: "https://waha.exemplo.com", apiKey: "k", sessions, fetch });
const envio = (chatId: string) => ({ sessionId: "maxima", chatId, text: "oi", replyToMessageId: `false_${chatId}_3EB0` });

const OPERACOES: Array<[string, (fetch: FetchLike) => Promise<unknown>]> = [
  ["Evolution: envio no privado", (f) => evolution(f).sendMessage(envio(`${FONE}@s.whatsapp.net`))],
  ["Evolution: envio em grupo", (f) => evolution(f).sendMessage(envio(GRUPO))],
  ["Evolution: reação", (f) => evolution(f).sendReaction("maxima", { chatId: GRUPO, messageId: `3EB0${FONE}` }, "👍")],
  ["Evolution: link do grupo", (f) => evolution(f).getGroupInviteLink("maxima", GRUPO)],
  ["Evolution: grupo", (f) => evolution(f).getGroupInfo("maxima", GRUPO)],
  ["Evolution: código de pareamento", (f) => evolution(f).requestPairingCode("maxima", FONE)],
  ["Evolution: sessão com nome de telefone", (f) => evolution(f).getSessionStatus(FONE)],
  ["WAHA: envio no privado", (f) => waha(f).sendMessage(envio(`${FONE}@c.us`))],
  ["WAHA: envio em grupo", (f) => waha(f).sendMessage(envio(GRUPO))],
  ["WAHA: sessão com nome de telefone", (f) => waha(f).getSessionStatus(FONE)],
];

/** Tudo que um log ou a fila grava de um erro: mensagem, pilha, campos próprios e causa. */
function textoDoErro(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  return [error.message, error.stack, JSON.stringify(error), error.cause ? textoDoErro(error.cause) : ""].join("\n");
}
function semNumero(texto: string): void {
  const semIds = texto.replaceAll(CORRELACAO, "").replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, "");
  expect(semIds).not.toMatch(/\d{10,}/);
  expect(semIds).not.toMatch(/(@|%40)(c\.us|s\.whatsapp\.net|lid|g\.us)/);
}

describe.each([["resposta de erro", recusa], ["queda de rede", queda], ["tempo esgotado", demora]] as const)("erro do provedor: %s", (_nome, fetch) => {
  it.each(OPERACOES)("%s", async (_operacao, executar) => {
    const erro = await executar(fetch).then(() => null, (e: unknown) => e);
    expect(erro).toBeInstanceOf(Error);
    semNumero(textoDoErro(erro));
  });

  it("verificação de saúde", async () => {
    semNumero(JSON.stringify([await evolution(fetch).checkHealth(), await waha(fetch).checkHealth()]));
  });
});

describe("entrega pela fila", () => {
  const entregar = async (criar: typeof evolution | typeof waha, chatId: string, correlationId?: string) => {
    const canal = new WhatsAppChannelAdapter({ driver: criar(recusa), queue: new InMemoryMessageQueue(), sessions });
    await canal.start();
    return canal.sendMessage({ ...envio(chatId), ...(correlationId ? { correlationId } : {}) }).then(() => null, (e: Error & { correlationId?: string }) => e);
  };

  it.each([
    [evolution, `${FONE}@s.whatsapp.net`], [evolution, GRUPO], [waha, `${FONE}@c.us`], [waha, GRUPO],
  ] as const)("o erro leva o correlationId intacto, ou um novo", async (criar, chatId) => {
    const erro = await entregar(criar, chatId, CORRELACAO);
    expect(erro?.correlationId).toBe(CORRELACAO);
    semNumero(textoDoErro(erro));
    expect((await entregar(criar, chatId))?.correlationId).toMatch(/^[0-9a-f-]{36}$/);
  });
});

it("mascararErro mantém o objeto, a classe e o código", () => {
  const original = Object.assign(new TypeError(`falha em ${FONE}`), { code: "ECONNRESET" });
  const erro = mascararErro(original, CORRELACAO);
  expect(erro).toBe(original);
  expect(erro).toMatchObject({ name: "TypeError", code: "ECONNRESET", message: "falha em ***0003", correlationId: CORRELACAO });
  expect(mascararErro(`falha em ${GRUPO}`)).toBe("falha em grupo:***0111");
});

describe("mascararErro alcança tudo que o erro carrega", () => {
  const tudo = (valor: unknown) => inspect(valor, { depth: 20, showHidden: true });

  it("causa que não é erro, objeto, lista e erros agrupados", () => {
    const pedido = { url: `/enviar/${FONE}`, para: [{ numero: FONE, bruto: Number(FONE) }], [FONE]: 1 };
    const erro = Object.assign(new Error("falhou", { cause: { para: FONE, texto: `x ${GRUPO}` } }), { pedido });
    const grupo = new AggregateError([erro, `sem rota para ${FONE}`, new Error(GRUPO, { cause: FONE })], "todas falharam");
    expect(mascararErro(grupo, CORRELACAO)).toBe(grupo);
    expect(tudo(grupo)).not.toContain(FONE);
    expect(tudo(grupo)).not.toContain(GRUPO);
    expect(grupo.errors[0]).toBe(erro);
    expect(pedido.url, "o objeto de quem chamou continua igual").toContain(FONE);
  });

  it("erro congelado vira cópia da mesma classe, sem esconder o original", () => {
    const congelado = Object.freeze(Object.assign(new TypeError(`falha em ${FONE}`), { code: "E1", dados: { fone: FONE } }));
    const limpo = mascararErro(congelado, CORRELACAO);
    expect(limpo).toBeInstanceOf(TypeError);
    expect(limpo).toMatchObject({ name: "TypeError", message: "falha em ***0003", code: "E1", correlationId: CORRELACAO, dados: { fone: "***0003" } });
    expect(tudo(limpo)).not.toContain(FONE);
    for (const travar of [Object.seal, Object.preventExtensions]) expect(tudo(mascararErro(travar(new Error(FONE))))).not.toContain(FONE);
  });

  it("referência circular termina e objeto lançado no lugar do erro também é limpo", () => {
    const ciclo = Object.assign(new Error(FONE), { eu: null as unknown });
    ciclo.eu = { volta: ciclo };
    expect(tudo(mascararErro(ciclo))).not.toContain(FONE);
    expect(mascararErro({ para: FONE })).toEqual({ para: "***0003" });
  });
});
