import { describe, expect, it, vi } from "vitest";
import type { PlaygroundSimulateResponse, PlaygroundStreamEvent, PlaygroundTurnoSalvo } from "@maxima/shared-types";
import {
  CODIGO_EXECUCAO_INTERROMPIDA,
  createApiClient,
  interpretarLinhaStream,
  separarLinhasNdjson,
} from "../lib/api";
import {
  aplicarEventoStream,
  encerrarExecucao,
  etapaAtual,
  execucaoInicial,
  formatarDuracaoCurta,
  novoIdConversa,
  raioXParcial,
  reconstruirExecucao,
  rotuloQuando,
  rotuloPassos,
  type ExecucaoAoVivo,
} from "../lib/playground";
import * as preview from "../lib/preview-data";

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

const BASE = "http://mastra.local:4111";
const REQUISICAO = {
  senderPhone: "5565999220001",
  text: "Calcula o GMD do lote 12",
  channel: "whatsapp_dm" as const,
};

function respostaFinal(extra: Partial<PlaygroundSimulateResponse> = {}): PlaygroundSimulateResponse {
  return { ...preview.simularChatPreview(REQUISICAO), ...extra };
}

/** Sequência realista de uma execução comum (orquestrador → diretor → especialista). */
function eventosNormais(final: PlaygroundSimulateResponse): PlaygroundStreamEvent[] {
  return [
    { type: "start", correlationId: "corr-1", targetAgentId: "orquestrador", mode: "orquestrador", modelUsed: null },
    { type: "agent", agentId: "orquestrador" },
    {
      type: "routing",
      routing: { directorId: "dir-pecuaria", specialistId: "fazenda-confinamento", architect: false, score: 0.82, motivo: "GMD" },
    },
    { type: "agent", agentId: "dir-pecuaria" },
    { type: "agent", agentId: "fazenda-confinamento" },
    {
      type: "skills",
      agentId: "fazenda-confinamento",
      skills: [{ name: "pop-confinamento", agentId: "fazenda-confinamento", version: "1.0.0", source: "canonical_git" }],
    },
    { type: "tool-resolution", agentId: "fazenda-confinamento", toolIds: ["calcularGMD"], missing: ["erp.consultarLote"] },
    { type: "tool-start", id: "t1", agentId: "fazenda-confinamento", toolId: "calcularGMD", input: { pesoInicial: 382 }, kind: "deterministica" },
    { type: "ping" },
    { type: "tool-end", id: "t1", output: { gmd: 1.15 }, durationMs: 12 },
    { type: "guardrail", guard: "anti-alucinacao", agentId: "fazenda-confinamento", motivo: "Número conferido" },
    { type: "text-delta", delta: "O GMD " },
    { type: "text-delta", delta: "foi 1,15 kg/dia." },
    { type: "final", response: final },
  ];
}

function reduzir(eventos: PlaygroundStreamEvent[], inicio = 1_000): ExecucaoAoVivo {
  return eventos.reduce((estado, evento, indice) => aplicarEventoStream(estado, evento, inicio + (indice + 1) * 100), execucaoInicial(inicio));
}

function ndjson(eventos: unknown[]): string {
  return eventos.map((evento) => JSON.stringify(evento)).join("\n") + "\n";
}

/** ReadableStream que entrega os pedaços (cortados em qualquer ponto) um por vez. */
function corpoEmPedacos(pedacos: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  let indice = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      const pedaco = pedacos[indice++];
      if (pedaco === undefined) controller.close();
      else controller.enqueue(encoder.encode(pedaco));
    },
  });
}

function respostaStream(pedacos: string[], status = 200): Response {
  return new Response(corpoEmPedacos(pedacos), { status, headers: { "content-type": "application/x-ndjson" } });
}

function cliente(handler: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  const mock = vi.fn(async (url: string, init?: RequestInit) => handler(url, init));
  return { mock, client: createApiClient({ baseUrl: BASE, fetchImpl: mock as unknown as FetchLike, timeoutMs: 2_000 }) };
}

describe("separarLinhasNdjson / interpretarLinhaStream", () => {
  it("junta linhas cortadas no meio entre chunks e separa várias linhas num mesmo chunk", () => {
    const texto = ndjson([{ type: "ping" }, { type: "text-delta", delta: "olá, mundo" }, { type: "agent", agentId: "a" }]);
    // Corta em pontos arbitrários, inclusive dentro de uma string JSON e de um caractere multibyte.
    const cortes = [3, 17, 18, 40, texto.length];
    let resto = "";
    let anterior = 0;
    const linhas: string[] = [];
    for (const corte of cortes) {
      const partes = separarLinhasNdjson(resto, texto.slice(anterior, corte));
      resto = partes.resto;
      linhas.push(...partes.linhas);
      anterior = corte;
    }
    expect(resto).toBe("");
    expect(linhas.map((linha) => interpretarLinhaStream(linha))).toEqual([
      { type: "ping" },
      { type: "text-delta", delta: "olá, mundo" },
      { type: "agent", agentId: "a" },
    ]);
  });

  it("guarda a linha incompleta no resto, ignora CRLF e linhas vazias", () => {
    const { linhas, resto } = separarLinhasNdjson("", '{"type":"ping"}\r\n\n{"type":"agent","age');
    expect(linhas).toEqual(['{"type":"ping"}']);
    expect(resto).toBe('{"type":"agent","age');
    const segunda = separarLinhasNdjson(resto, 'ntId":"x"}\n');
    expect(segunda.linhas.map(interpretarLinhaStream)).toEqual([{ type: "agent", agentId: "x" }]);
  });

  it("ignora JSON inválido e eventos desconhecidos; aceita prefixo data: de SSE", () => {
    expect(interpretarLinhaStream("{lixo")).toBeNull();
    expect(interpretarLinhaStream('{"type":"desconhecido"}')).toBeNull();
    expect(interpretarLinhaStream('{"type":"tool-end","id":"x"}')).toBeNull();
    expect(interpretarLinhaStream('data: {"type":"ping"}')).toEqual({ type: "ping" });
  });
});

describe("aplicarEventoStream (reducer da execução ao vivo)", () => {
  it("monta trilha, roteamento, POPs, ferramenta com duração, guardrail e texto parcial", () => {
    const final = respostaFinal({ resposta: "GMD oficial: 1,15 kg/dia." });
    const semFinal = reduzir(eventosNormais(final).slice(0, -1));
    expect(semFinal.fase).toBe("executando");
    expect(semFinal.correlationId).toBe("corr-1");
    expect(semFinal.trilha).toEqual(["orquestrador", "dir-pecuaria", "fazenda-confinamento"]);
    expect(semFinal.texto).toBe("O GMD foi 1,15 kg/dia.");
    expect(semFinal.passos.map((passo) => passo.tipo)).toEqual([
      "agente",
      "roteamento",
      "agente",
      "agente",
      "skill",
      "ferramenta",
      "guardrail",
    ]);
    const agentes = semFinal.passos.filter((passo) => passo.tipo === "agente");
    expect(agentes.map((passo) => passo.tipo === "agente" && passo.delegacao)).toEqual([false, true, true]);
    const ferramenta = semFinal.passos.find((passo) => passo.tipo === "ferramenta");
    expect(ferramenta).toMatchObject({ estado: "ok", durationMs: 12, output: { gmd: 1.15 }, tipoFerramenta: "deterministica" });
    expect(rotuloPassos(semFinal.passos.length)).toBe("7 passos");

    const parcial = raioXParcial(semFinal);
    expect(parcial.ferramentasDeterministicas).toHaveLength(1);
    expect(parcial.ferramentasDeterministicas[0]?.estado).toBe("ok");
    expect(parcial.capacidadesFaltantes).toEqual([{ agentId: "fazenda-confinamento", capacidade: "erp.consultarLote" }]);
    expect(parcial.skills.map((skill) => skill.name)).toEqual(["pop-confinamento"]);
    expect(parcial.etapas).toEqual([]);

    // `final` é a fonte da verdade: substitui o texto parcial (anti-alucinação pode reescrever).
    const concluido = aplicarEventoStream(semFinal, { type: "final", response: final }, 5_000);
    expect(concluido.fase).toBe("concluido");
    expect(concluido.texto).toBe("GMD oficial: 1,15 kg/dia.");
    expect(concluido.fimMs).toBe(5_000);
    // Eventos após o fim são ignorados.
    expect(aplicarEventoStream(concluido, { type: "text-delta", delta: "x" })).toBe(concluido);
  });

  it("ferramenta em execução aparece como running e com erro quando tool-end traz error", () => {
    const rodando = reduzir([
      { type: "tool-start", id: "t9", agentId: "a", toolId: "erp.consultar", input: {}, kind: "externa" },
    ]);
    expect(raioXParcial(rodando).ferramentasExternas[0]?.estado).toBe("running");
    const falhou = aplicarEventoStream(rodando, { type: "tool-end", id: "t9", error: "timeout", durationMs: 3000 });
    expect(falhou.passos[0]).toMatchObject({ estado: "erro", erro: "timeout", durationMs: 3000 });
  });

  it("workflow crítico: etapas ao vivo, sem texto até o final", () => {
    const final = respostaFinal({ status: "aguardando_aprovacao", resposta: "Proposta enviada para Aprovação Humana." });
    const eventos: PlaygroundStreamEvent[] = [
      { type: "start", correlationId: "c2", targetAgentId: "orquestrador", mode: "orquestrador", modelUsed: null, critico: true },
      { type: "agent", agentId: "orquestrador" },
      { type: "stage", stage: "executor", state: "running" },
      { type: "tool-start", id: "t1", agentId: "comercial", toolId: "calcularMargem", input: {}, kind: "deterministica" },
      { type: "tool-end", id: "t1", output: { margem: 0.12 }, durationMs: 4 },
      { type: "stage", stage: "executor", state: "done" },
      { type: "stage", stage: "auditor", state: "running" },
    ];
    const rodando = reduzir(eventos);
    expect(rodando.critico).toBe(true);
    expect(rodando.texto).toBe("");
    expect(etapaAtual(rodando)).toBe("auditor");
    expect(raioXParcial(rodando).etapas.map((etapa) => `${etapa.stage}:${etapa.estado}`)).toEqual([
      "executor:ok",
      "auditor:running",
      "aprovacao_humana:pendente",
      "finalizacao:pendente",
    ]);
    const etapaExecutor = rodando.passos.find((passo) => passo.tipo === "etapa" && passo.stage === "executor");
    expect(etapaExecutor).toMatchObject({ estado: "ok" });

    const comAprovacao = aplicarEventoStream(rodando, { type: "stage", stage: "aprovacao_humana", state: "running" });
    expect(etapaAtual(comAprovacao)).toBe("aprovacao_humana");
    const concluido = aplicarEventoStream(comAprovacao, { type: "final", response: final });
    expect(concluido.texto).toBe("Proposta enviada para Aprovação Humana.");
    expect(etapaAtual(concluido)).toBeNull();
    expect(concluido.passos.every((passo) => passo.tipo !== "etapa" || passo.estado === "ok")).toBe(true);
  });

  it("erro e interrupção fecham passos pendentes como cancelados", () => {
    const rodando = reduzir([
      { type: "tool-start", id: "t1", agentId: "a", toolId: "calcularGMD", input: {}, kind: "deterministica" },
    ]);
    const erro = aplicarEventoStream(rodando, { type: "error", code: "LLM_FALHOU", message: "Provedor indisponível" }, 9_000);
    expect(erro.fase).toBe("erro");
    expect(erro.erro).toEqual({ code: "LLM_FALHOU", message: "Provedor indisponível" });
    expect(erro.passos[0]).toMatchObject({ estado: "cancelado" });
    const interrompido = encerrarExecucao(rodando, "interrompido", 9_000);
    expect(interrompido.fase).toBe("interrompido");
    expect(interrompido.passos[0]).toMatchObject({ estado: "cancelado" });
  });

  it("formata a duração curta em pt-BR", () => {
    expect(formatarDuracaoCurta(4_210)).toBe("4,2 s");
    expect(formatarDuracaoCurta(320)).toBe("320 ms");
  });
});

describe("simularChatStream", () => {
  it("entrega eventos conforme chegam e devolve o final (mesmo com linhas cortadas entre chunks)", async () => {
    const final = respostaFinal();
    const texto = ndjson(eventosNormais(final));
    const pedacos = [texto.slice(0, 50), texto.slice(50, 51), texto.slice(51, 400), texto.slice(400)];
    const { client, mock } = cliente(() => respostaStream(pedacos));
    const recebidos: PlaygroundStreamEvent[] = [];
    const resultado = await client.simularChatStream(REQUISICAO, { onEvent: (evento) => recebidos.push(evento) });
    expect(resultado.ok).toBe(true);
    if (resultado.ok) {
      expect(resultado.data.correlationId).toBe(final.correlationId);
      expect(resultado.source).toBe("live");
    }
    expect(recebidos.map((evento) => evento.type)).toEqual(eventosNormais(final).map((evento) => evento.type));
    const [url, init] = mock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${BASE}/api/chat/simulate/stream`);
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual(REQUISICAO);
    expect((init.headers as Record<string, string>).Accept).toContain("application/x-ndjson");
  });

  it("evento error vira resultado de erro com o código do servidor", async () => {
    const { client } = cliente(() =>
      respostaStream([ndjson([{ type: "agent", agentId: "orquestrador" }, { type: "error", code: "LLM_FALHOU", message: "Provedor fora do ar" }])]),
    );
    const resultado = await client.simularChatStream(REQUISICAO);
    expect(resultado.ok).toBe(false);
    if (!resultado.ok) {
      expect(resultado.error.code).toBe("LLM_FALHOU");
      expect(resultado.error.mensagem).toBe("Provedor fora do ar");
    }
  });

  it("stream que termina sem final é erro STREAM_INCOMPLETO", async () => {
    const { client } = cliente(() => respostaStream([ndjson([{ type: "agent", agentId: "a" }])]));
    const resultado = await client.simularChatStream(REQUISICAO);
    expect(!resultado.ok && resultado.error.code).toBe("STREAM_INCOMPLETO");
  });

  it("servidor sem a rota de streaming (404) cai para POST /api/chat/simulate", async () => {
    const final = respostaFinal();
    const { client, mock } = cliente((url) =>
      url.endsWith("/stream")
        ? new Response("Not Found", { status: 404 })
        : new Response(JSON.stringify(final), { status: 200, headers: { "content-type": "application/json" } }),
    );
    const eventos: PlaygroundStreamEvent[] = [];
    const resultado = await client.simularChatStream(REQUISICAO, { onEvent: (evento) => eventos.push(evento) });
    expect(resultado.ok && resultado.data.correlationId).toBe(final.correlationId);
    expect(mock.mock.calls.map(([url]) => url)).toEqual([`${BASE}/api/chat/simulate/stream`, `${BASE}/api/chat/simulate`]);
    expect(eventos).toEqual([]);
  });

  it("resposta JSON completa (sem NDJSON) é aproveitada sem nova chamada", async () => {
    const final = respostaFinal();
    const { client, mock } = cliente(
      () => new Response(JSON.stringify(final), { status: 200, headers: { "content-type": "application/json" } }),
    );
    const resultado = await client.simularChatStream(REQUISICAO);
    expect(resultado.ok && resultado.data.resposta).toBe(final.resposta);
    expect(mock).toHaveBeenCalledTimes(1);
  });

  it("erros de autenticação/validação chegam como JSON não-2xx antes do stream", async () => {
    const { client, mock } = cliente(
      () =>
        new Response(JSON.stringify({ error: "ENTRADA_INVALIDA", mensagem: "senderPhone inválido" }), {
          status: 400,
          headers: { "content-type": "application/json" },
        }),
    );
    const resultado = await client.simularChatStream(REQUISICAO);
    expect(resultado.ok).toBe(false);
    if (!resultado.ok) {
      expect(resultado.error.code).toBe("ENTRADA_INVALIDA");
      expect(resultado.error.mensagem).toBe("senderPhone inválido");
    }
    expect(mock).toHaveBeenCalledTimes(1);
  });

  it("abortar devolve o código INTERROMPIDO", async () => {
    const controller = new AbortController();
    const encoder = new TextEncoder();
    const { client } = cliente(
      (_url, init) =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(stream) {
              stream.enqueue(encoder.encode(ndjson([{ type: "agent", agentId: "orquestrador" }])));
              init?.signal?.addEventListener("abort", () => stream.error(new DOMException("Abortado", "AbortError")));
            },
          }),
          { status: 200, headers: { "content-type": "application/x-ndjson" } },
        ),
    );
    const resultado = client.simularChatStream(REQUISICAO, {
      signal: controller.signal,
      onEvent: () => controller.abort(),
    });
    const final = await resultado;
    expect(!final.ok && final.error.code).toBe(CODIGO_EXECUCAO_INTERROMPIDA);
  });

  it("offline vira erro OFFLINE", async () => {
    const { client } = cliente(() => {
      throw new Error("ECONNREFUSED");
    });
    const resultado = await client.simularChatStream(REQUISICAO);
    expect(!resultado.ok && resultado.error.code).toBe("OFFLINE");
  });
});

describe("Conversas do Playground salvas", () => {
  const ENVIO = "2026-12-18T12:00:00.000Z";
  const T0 = Date.parse(ENVIO);

  /** Simula o que o servidor grava: sem ping/text-delta/final, com instante relativo. */
  function gravar(eventos: PlaygroundStreamEvent[], passoMs = 100) {
    return eventos
      .map((evento, indice) => ({ t: indice * passoMs, evento }))
      .filter(({ evento }) => evento.type !== "ping" && evento.type !== "text-delta" && evento.type !== "final");
  }

  function aoVivo(eventos: PlaygroundStreamEvent[], passoMs = 100): ExecucaoAoVivo {
    let estado = execucaoInicial(T0, { targetAgentId: "orquestrador" });
    eventos.forEach((evento, indice) => {
      estado = aplicarEventoStream(estado, evento, T0 + indice * passoMs);
    });
    return estado;
  }

  function salvo(extra: Partial<PlaygroundTurnoSalvo>): PlaygroundTurnoSalvo {
    return {
      id: "t-1",
      ordem: 0,
      personaNome: "Ana",
      canal: "whatsapp_dm",
      alvo: "orquestrador",
      texto: REQUISICAO.text,
      enviadoEm: ENVIO,
      estado: "ok",
      resposta: null,
      erro: null,
      eventos: [],
      duracaoMs: null,
      ...extra,
    };
  }

  it("reconstrói a mesma timeline e Raio-X da execução ao vivo concluída", () => {
    const final = respostaFinal();
    const eventos = eventosNormais(final);
    const vivo = aoVivo(eventos);
    const reconstruido = reconstruirExecucao(
      salvo({ resposta: final, eventos: gravar(eventos), duracaoMs: (eventos.length - 1) * 100 }),
    );
    expect(reconstruido.fase).toBe("concluido");
    expect(reconstruido.passos).toEqual(vivo.passos);
    expect(reconstruido.texto).toBe(final.resposta);
    expect(reconstruido.trilha).toEqual(vivo.trilha);
    expect(reconstruido.fimMs).toBe(vivo.fimMs);
    expect(raioXParcial(reconstruido)).toEqual(raioXParcial(vivo));
  });

  it("turno interrompido fecha os passos pendentes como cancelados", () => {
    const eventos = eventosNormais(respostaFinal()).slice(0, 8); // para no tool-start
    const reconstruido = reconstruirExecucao(
      salvo({
        estado: "interrompido",
        erro: { code: CODIGO_EXECUCAO_INTERROMPIDA, message: "Execução interrompida pelo operador." },
        eventos: gravar(eventos),
        duracaoMs: 2_000,
      }),
    );
    expect(reconstruido.fase).toBe("interrompido");
    expect(reconstruido.fimMs).toBe(T0 + 2_000);
    const ferramenta = reconstruido.passos.find((passo) => passo.tipo === "ferramenta");
    expect(ferramenta).toMatchObject({ estado: "cancelado" });
  });

  it("turno com erro do servidor mantém o código do evento error", () => {
    const eventos: PlaygroundStreamEvent[] = [
      { type: "start", correlationId: "c", targetAgentId: "orquestrador", mode: "orquestrador", modelUsed: null },
      { type: "error", code: "ERRO_INTERNO", message: "Erro interno." },
    ];
    const reconstruido = reconstruirExecucao(
      salvo({ estado: "erro", erro: { code: "ERRO_INTERNO", message: "Erro interno." }, eventos: gravar(eventos) }),
    );
    expect(reconstruido.fase).toBe("erro");
    expect(reconstruido.erro).toEqual({ code: "ERRO_INTERNO", message: "Erro interno." });
  });

  it("novoIdConversa sempre gera UUID v4 (mesmo sem crypto.randomUUID)", () => {
    expect(novoIdConversa()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    vi.stubGlobal("crypto", { getRandomValues: (b: Uint8Array) => b.fill(7) });
    try {
      expect(novoIdConversa()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("rotuloQuando usa rótulos curtos em pt-BR", () => {
    const agora = Date.parse("2026-12-18T15:00:00.000Z");
    expect(rotuloQuando("2026-12-18T14:59:40.000Z", agora)).toBe("agora");
    expect(rotuloQuando("2026-12-18T14:45:00.000Z", agora)).toBe("há 15 min");
    expect(rotuloQuando("2026-12-18T12:00:00.000Z", agora)).toBe("há 3 h");
    expect(rotuloQuando("2026-12-17T12:00:00.000Z", agora)).toBe("ontem");
    expect(rotuloQuando("2026-12-01T12:00:00.000Z", agora)).toBe("01/12");
  });
});
