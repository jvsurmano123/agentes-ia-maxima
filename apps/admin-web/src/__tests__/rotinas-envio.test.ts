import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";
import { PreviaAgendamentoResponseSchema, ROTINA_COBRANCA_PLANO_ACAO, type PreviaAgendamentoResponse } from "@maxima/shared-types";
import { POST } from "../app/api/studio/[...path]/route";
import { ConteudoPrevia } from "../components/rotinas/ConteudoPrevia";
import { createApiClient } from "../lib/api";
import { normalizarAgendamento, normalizarExecucao, normalizarPrevia, normalizarSimulacaoRotina } from "../lib/normalizadores-admin";
import {
  ESTADOS_ENVIO,
  avisoEnsaio,
  avisoExecucao,
  avisoModoEnvio,
  avisoOcorrencia,
  contarMensagens,
  efeitoNoHorario,
  prepararLiberacao,
  quemRecebe,
  resumoContagens,
  rotuloDestinatario,
  situacaoExecucao,
  situacaoPrevia,
} from "../lib/rotinas-envio";
import type { ApiErrorInfo, FetchLike } from "../lib/types";

const BRUTA = { id: "a-1", agentId: "fazenda-pdca-resultado", cronExpr: "0 8 * * *" };
const MENSAGEM = { para: "***1234", titulo: "Pessoa Exemplo", canal: "privado" as const, texto: "Bom dia." };

function previa(parcial: Partial<PreviaAgendamentoResponse> = {}): PreviaAgendamentoResponse {
  return { ok: true, versao: "v-1", correlationId: "c-1", mensagens: [MENSAGEM], resumo: null, ...parcial };
}

function erro(status: number | null, mensagem = "Mensagem do servidor."): ApiErrorInfo {
  return { status, code: "X", mensagem, offline: status === null };
}

describe("Rotinas · normalização falha fechada", () => {
  it("modo de envio ausente ou desconhecido vira bloqueada", () => {
    for (const modoEnvio of [undefined, null, "", "REAL", "liberada", true]) {
      expect(normalizarAgendamento({ ...BRUTA, modoEnvio })?.modoEnvio, String(modoEnvio)).toBe("bloqueada");
    }
    expect(normalizarAgendamento({ ...BRUTA, modoEnvio: "simulacao" })?.modoEnvio).toBe("simulacao");
    expect(normalizarAgendamento({ ...BRUTA, modoEnvio: "real" })?.modoEnvio).toBe("real");
  });

  it("sem versão na lista ou na prévia, não dá para liberar", () => {
    const semVersao = normalizarAgendamento(BRUTA)!;
    expect(semVersao.versao).toBe("");
    expect(prepararLiberacao(semVersao, previa(), "real")).toMatchObject({ ok: false, motivo: "sem_versao" });
    const previaSemVersao = normalizarPrevia({ ok: true, mensagens: [MENSAGEM], versao: 7 })!;
    expect(prepararLiberacao({ versao: "v-1" }, previaSemVersao, "simulacao")).toMatchObject({ ok: false, motivo: "sem_versao" });
    expect(prepararLiberacao({ versao: "" }, previa({ versao: "" }), "real").ok).toBe(false);
  });

  it("prévia com uma mensagem fora do formato é recusada inteira", () => {
    expect(normalizarPrevia({ ...previa(), mensagens: [MENSAGEM, { ...MENSAGEM, texto: undefined }] })).toBeNull();
    expect(normalizarPrevia({ ...previa(), mensagens: [{ ...MENSAGEM, canal: "email" }] })).toBeNull();
    expect(normalizarPrevia({ ...previa(), mensagens: [{ ...MENSAGEM, para: "" }] })).toBeNull();
    expect(normalizarPrevia({ ...previa(), mensagens: undefined })).toBeNull();
    expect(normalizarPrevia({ ...previa(), ok: undefined })).toBeNull();
    expect(normalizarPrevia(previa())).toEqual(previa());
  });

  it("contato que chegar sem máscara é mascarado antes da tela", () => {
    const lida = normalizarPrevia({ ...previa(), mensagens: [{ ...MENSAGEM, para: "5500900001234@c.us" }] });
    expect(lida?.mensagens[0]?.para).toBe("***1234");
  });

  it("simulação fica só com contagens, mesmo que venha texto junto", () => {
    const lida = normalizarSimulacaoRotina({ ok: true, versao: "v-1", correlationId: "c", mensagens: 2, caracteres: 90, texto: "conteúdo" });
    expect(lida).toEqual({ ok: true, versao: "v-1", correlationId: "c", mensagens: 2, caracteres: 90 });
    expect(normalizarSimulacaoRotina({ ok: true, mensagens: [MENSAGEM], caracteres: 1 })).toBeNull();
  });
});

describe("Rotinas · quem não recebe", () => {
  const AVISO = 'Sem mensagem para Pessoa Exemplo. O grupo "Retiro" usa um número de WhatsApp que não atende esta Organização.';

  it("o aviso do servidor aparece na prévia, com telefone mascarado", () => {
    const lida = normalizarPrevia({ ...previa(), avisos: [AVISO, "Ligar para 5565900001234"] })!;
    expect(lida.avisos?.[0]).toBe(AVISO);
    expect(lida.avisos?.[1]).not.toContain("5565900001234");
    const html = renderToStaticMarkup(createElement(ConteudoPrevia, { previa: lida, impedimento: null }));
    expect(html).toContain("Sem mensagem para Pessoa Exemplo.");
    expect(html).toContain(MENSAGEM.texto);
  });

  it("sem aviso nada muda; aviso ilegível invalida a prévia", () => {
    expect(normalizarPrevia({ ...previa(), avisos: [] })).toEqual(previa());
    for (const avisos of ["texto", {}, [1], [null]]) expect(normalizarPrevia({ ...previa(), avisos }), JSON.stringify(avisos)).toBeNull();
  });
});

describe("Rotinas · quem fica para o próximo horário", () => {
  /** Corpo da rota `/previa`, como `rotinas-routes.ts` monta: `adiadas` vai sempre, mesmo zero. */
  const doServidor = (adiadas: number, mensagens = [MENSAGEM]) =>
    PreviaAgendamentoResponseSchema.parse({ ok: true, versao: "v-1", correlationId: "cron-previa:a-1:c", mensagens, adiadas, resumo: null });
  const tela = async (corpo: PreviaAgendamentoResponse) => {
    const fetchImpl = (async () => new Response(JSON.stringify(corpo))) as unknown as FetchLike;
    const resposta = await createApiClient({ baseUrl: "http://mastra.local:4111", adminToken: "t", fetchImpl }).previaAgendamento("org", "a-1");
    if (!resposta.ok) throw new Error(resposta.error.mensagem);
    return renderToStaticMarkup(createElement(ConteudoPrevia, { previa: resposta.data, impedimento: null }));
  };

  it("a contagem do servidor é mantida", () => {
    for (const adiadas of [0, 1, 7]) expect(normalizarPrevia(doServidor(adiadas))).toEqual(doServidor(adiadas));
    expect(normalizarPrevia(previa())).not.toHaveProperty("adiadas");
  });

  it("contagem ilegível invalida a prévia", () => {
    for (const adiadas of [-1, 1.5, "3", true, Number.NaN, [2], {}]) expect(normalizarPrevia({ ...doServidor(0), adiadas }), String(adiadas)).toBeNull();
  });

  it("a tela avisa quantas pessoas ficaram de fora", async () => {
    expect(await tela(doServidor(7))).toContain("Mais 7 pessoas ficam para o próximo horário.");
    const uma = await tela(doServidor(1));
    expect(uma).toContain("Mais 1 pessoa fica para o próximo horário.");
    expect(uma).toContain(MENSAGEM.texto);
    expect(await tela(doServidor(0))).not.toContain("próximo horário");
    expect(await tela(previa())).not.toContain("próximo horário");
  });

  it("avisa também quando nenhuma mensagem sairia agora", async () => {
    const html = await tela(doServidor(2, []));
    expect(html).toContain("Nada a enviar agora");
    expect(html).toContain(">2 pessoas ficam para o próximo horário.");
  });
});

describe("Rotinas · liberação a partir da prévia", () => {
  it("o pedido leva a versão da prévia", () => {
    expect(prepararLiberacao({ versao: "v-9" }, previa({ versao: "v-9" }), "real")).toEqual({
      ok: true,
      pedido: { modoEnvio: "real", versao: "v-9" },
    });
  });

  it("lista e prévia com versões diferentes não liberam: a confirmação mostraria outro horário ou destino", () => {
    expect(prepararLiberacao({ versao: "v-2" }, previa({ versao: "v-1" }), "real")).toMatchObject({ ok: false, motivo: "mudou" });
  });

  it("prévia com erro não libera, mesmo com mensagens e versão certas", () => {
    expect(prepararLiberacao({ versao: "v-1" }, previa({ ok: false, erro: "falhou" }), "real")).toMatchObject({
      ok: false,
      motivo: "previa_com_erro",
    });
    expect(situacaoPrevia(previa({ ok: false }))).toBe("erro");
  });

  it("prévia vazia é uma situação própria e pode ser liberada (dia sem cobrança)", () => {
    expect(situacaoPrevia(previa({ mensagens: [] }))).toBe("vazia");
    expect(situacaoPrevia(previa())).toBe("com_mensagens");
    expect(prepararLiberacao({ versao: "v-1" }, previa({ mensagens: [] }), "real").ok).toBe(true);
  });
});

describe("Rotinas · cliente da API", () => {
  const ROTA = "http://mastra.local:4111/api/admin/organizacoes/org/agendamentos/a-1";
  function cliente(status: number, corpo: unknown) {
    const mock = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify(corpo), { status }));
    return { mock, client: createApiClient({ baseUrl: "http://mastra.local:4111", adminToken: "t", fetchImpl: mock as unknown as FetchLike }) };
  }

  it("liberar envia a versão da prévia; bloquear não envia versão", async () => {
    const { client, mock } = cliente(200, { ...BRUTA, modoEnvio: "real", versao: "v-1" });
    const revisao = prepararLiberacao({ versao: "v-1" }, previa(), "real");
    if (!revisao.ok) throw new Error(revisao.mensagem);
    const resposta = await client.mudarModoEnvioAgendamento("org", "a-1", revisao.pedido);
    expect(resposta.ok && resposta.data?.modoEnvio).toBe("real");
    await client.mudarModoEnvioAgendamento("org", "a-1", { modoEnvio: "bloqueada" });
    expect(mock.mock.calls.map(([url, init]) => [url, init?.method, JSON.parse(String(init?.body))])).toEqual([
      [`${ROTA}/modo-envio`, "PUT", { modoEnvio: "real", versao: "v-1" }],
      [`${ROTA}/modo-envio`, "PUT", { modoEnvio: "bloqueada" }],
    ]);
  });

  it("prévia e simulação usam POST sem cache nas rotas próprias", async () => {
    const p = cliente(200, previa());
    expect(await p.client.previaAgendamento("org", "a-1")).toMatchObject({ ok: true, data: previa() });
    expect(p.mock.mock.calls[0]).toMatchObject([`${ROTA}/previa`, { method: "POST", cache: "no-store" }]);
    const s = cliente(200, { ok: true, versao: "v-1", correlationId: "c", mensagens: 0, caracteres: 0 });
    expect(await s.client.simularAgendamento("org", "a-1")).toMatchObject({ ok: true, data: { mensagens: 0 } });
    expect(s.mock.mock.calls[0]).toMatchObject([`${ROTA}/simular`, { method: "POST", cache: "no-store" }]);
  });

  it("409 ao executar chega à tela com a mensagem do servidor", async () => {
    const mensagem = "Esta rotina já está em execução. Espere terminar antes de executar de novo.";
    const { client } = cliente(409, { error: "CONFLITO", mensagem });
    const resposta = await client.executarAgendamento("org", { ...normalizarAgendamento(BRUTA)! });
    if (resposta.ok) throw new Error("deveria falhar");
    expect(avisoExecucao(resposta.error)).toEqual({ titulo: "A rotina não foi executada", mensagem });
  });
});

describe("Rotinas · resultado das execuções", () => {
  const CONTAGENS = { enviadas: 8, falhas: 1, incertas: 1, adiadas: 2, excecoes: 0 };

  it("execução com parte das mensagens sem sair não aparece como concluída", () => {
    expect(situacaoExecucao({ ok: true })).toEqual({ rotulo: "Concluída", tom: "is-green" });
    expect(situacaoExecucao({ ok: false, contagens: CONTAGENS }).rotulo).toBe("Concluída com falhas");
    expect(situacaoExecucao({ ok: false, contagens: { ...CONTAGENS, enviadas: 0 } }).rotulo).toBe("Falhou");
    expect(situacaoExecucao({ ok: false }).rotulo).toBe("Falhou");
  });

  it("contagens: enviadas sempre; o resto só quando houver", () => {
    expect(resumoContagens(CONTAGENS)).toBe("8 enviadas · 1 com falha · 1 sem confirmação · 2 adiadas");
    expect(resumoContagens({ enviadas: 1, falhas: 0, incertas: 0, adiadas: 0, excecoes: 1 })).toBe("1 enviada · 1 exceção");
  });

  it("a linha avisa a ocorrência recusada com o motivo e não avisa a que deu certo", () => {
    const ultima = { em: "2099-12-17T12:00:00.000Z", origem: "automatica" as const, motivo: "Confira o destino." };
    expect(avisoOcorrencia({ ...ultima, situacao: "nao_executada" })).toEqual({ rotulo: "Não saiu", tom: "is-red", detalhe: "Confira o destino." });
    expect(avisoOcorrencia({ ...ultima, situacao: "com_falhas", motivo: null, contagens: CONTAGENS })?.detalhe).toBe(resumoContagens(CONTAGENS));
    for (const situacao of ["concluida", "simulada"] as const) expect(avisoOcorrencia({ ...ultima, situacao })).toBeNull();
    expect(avisoOcorrencia(undefined)).toBeNull();
  });

  it("servidor antigo ou campo ilegível não derruba a lista nem o resultado", () => {
    const ultimaOcorrencia = { em: "2099-12-17T12:00:00.000Z", origem: "automatica", situacao: "perdida", motivo: null };
    expect(normalizarAgendamento({ ...BRUTA, ultimaOcorrencia })?.ultimaOcorrencia).toEqual(ultimaOcorrencia);
    expect(normalizarAgendamento({ ...BRUTA, ultimaOcorrencia: { situacao: "x" } })).not.toHaveProperty("ultimaOcorrencia");
    expect(normalizarExecucao({ ok: false, agendamento: BRUTA, contagens: CONTAGENS }, undefined, "")).toMatchObject({ ok: false, contagens: CONTAGENS });
    expect(normalizarExecucao({ ok: true, agendamento: BRUTA }, undefined, "")).not.toHaveProperty("contagens");
  });
});

describe("Rotinas · mensagens de erro", () => {
  it("409 ao liberar pede nova prévia; 400 e 403 mostram o motivo do servidor", () => {
    expect(avisoModoEnvio(erro(409), "real")).toMatchObject({ pedirNovaPrevia: true, mensagem: expect.stringContaining("Nada foi liberado") });
    for (const status of [400, 403]) {
      expect(avisoModoEnvio(erro(status), "real")).toMatchObject({ pedirNovaPrevia: false, mensagem: "Mensagem do servidor." });
    }
    expect(avisoModoEnvio(erro(403), "bloqueada").titulo).toBe("O envio não foi bloqueado");
  });

  it("sem resposta clara, a execução avisa que as mensagens podem ter saído", () => {
    for (const status of [null, 200, 408, 499, 500, 502, 504]) {
      const { titulo, mensagem } = avisoExecucao(erro(status, "A alteração não foi persistida."));
      expect(titulo, String(status)).toBe("Não deu para confirmar a execução");
      expect(mensagem).toContain("podem ter saído");
      expect(mensagem).not.toContain("não foi persistida");
    }
  });

  it("sem resposta clara, liberar e bloquear não afirmam que nada mudou", () => {
    for (const modo of ["real", "bloqueada"] as const) expect(avisoModoEnvio(erro(504), modo).titulo).toBe("Não deu para confirmar a mudança");
  });

  it("prévia e simulação sempre dizem que nada foi enviado", () => {
    for (const ensaio of ["previa", "simulacao"] as const) {
      for (const status of [null, 403, 504]) expect(avisoEnsaio(erro(status), ensaio).mensagem).toContain("Nada foi enviado");
    }
  });
});

describe("Rotinas · textos da tela", () => {
  it("o estado de envio não usa as palavras de ativo e pausado", () => {
    expect(Object.values(ESTADOS_ENVIO).map((estado) => estado.rotulo)).toEqual(["Envio bloqueado", "Só simulação", "Envio liberado"]);
  });

  it("rotina pausada não promete envio, mesmo liberada", () => {
    expect(efeitoNoHorario({ ativo: false, modoEnvio: "real" })).toContain("pausada");
    expect(efeitoNoHorario({ ativo: true, modoEnvio: "real" })).toBe("Pode enviar sozinha no horário.");
    expect(efeitoNoHorario({ ativo: true, modoEnvio: "bloqueada" })).toBe("Não envia sozinha.");
  });

  it("destinatário, contagem e quem recebe", () => {
    expect(rotuloDestinatario({ para: "grupo:***1234", canal: "grupo" })).toBe("Grupo com final 1234");
    expect(rotuloDestinatario({ para: "***", canal: "privado" })).toBe("Privado, contato oculto");
    expect([0, 1, 3].map(contarMensagens)).toEqual(["Nenhuma mensagem", "1 mensagem", "3 mensagens"]);
    expect(quemRecebe({ payload: { rotina: ROTINA_COBRANCA_PLANO_ACAO } }, null)).toContain("Cada responsável");
    expect(quemRecebe({ payload: {} }, "Grupo Pecuária")).toBe("Grupo Pecuária");
  });
});

describe("proxy do Admin · tempo de espera das Rotinas", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubEnv("MASTRA_SERVER_INTERNAL_URL", "http://127.0.0.1:4999/");
    vi.stubEnv("MASTRA_ADMIN_API_TOKEN", "token-de-teste");
    vi.stubEnv("ADMIN_WEB_AUTH_DISABLED", "true");
    vi.stubGlobal(
      "fetch",
      (_url: string, init: RequestInit) =>
        new Promise((_, rejeitar) => init.signal?.addEventListener("abort", () => rejeitar(new DOMException("Abortado", "AbortError")))),
    );
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  async function esperaMs(...path: string[]): Promise<number> {
    const inicio = Date.now();
    const req = { method: "POST", headers: new Headers(), nextUrl: new URL("http://admin.local/"), text: async () => "" } as unknown as NextRequest;
    const resposta = POST(req, { params: Promise.resolve({ path }) }).then((r) => [r.status, Date.now() - inicio] as const);
    await vi.advanceTimersByTimeAsync(300_000);
    const [status, ms] = await resposta;
    expect(status).toBe(504);
    return ms;
  }

  it("prévia, simulação e execução esperam 290 s; as demais rotas seguem com 90 s", async () => {
    const base = ["api", "admin", "organizacoes", "org", "agendamentos", "a-1"];
    for (const acao of ["previa", "simular", "executar"]) expect(await esperaMs(...base, acao), acao).toBe(290_000);
    expect(await esperaMs(...base, "modo-envio")).toBe(90_000);
    expect(await esperaMs("api", "admin", "organizacoes")).toBe(90_000);
  });
});
