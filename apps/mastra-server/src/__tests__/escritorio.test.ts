/** Escritório 3D: andamento ao vivo, histórico enxuto, máscara e quem pode ver. */
import { type EscritorioResponse, EscritorioResponseSchema, type PlaygroundEventoGravado } from "@maxima/shared-types";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { criarAndamento } from "../admin/andamento.js";
import { compactarEventos, enxugarParaAndamento, resumirDados } from "../admin/escritorio.js";
import type { ModelResolver } from "../models/model-resolver.js";
import { createScriptedModel } from "../models/scripted-model.js";
import {
  type Ambiente,
  criarInstancia,
  criarOperador,
  emCadaStore,
  type Instancia,
  pedir,
  semearOrganizacoes,
} from "./autorizacao-harness.js";

const ferramenta = (id: string, input: unknown, output: unknown): PlaygroundEventoGravado[] => [
  {
    t: 10,
    evento: {
      type: "tool-start",
      id,
      agentId: "fazenda-sanidade",
      toolId: "maxsync_sanidade",
      input,
      kind: "externa",
    },
  },
  { t: 40, evento: { type: "tool-end", id, output, durationMs: 30 } },
];

describe("Escritório 3D — resumo dos dados", () => {
  it("mostra campos legíveis e deixa de fora segredo, id interno e telefone", () => {
    const dados = resumirDados({
      lote: "Lote 7",
      apiKey: "nao-pode-sair",
      unidadeId: "0a1b2c3d-0000-4000-8000-000000000000",
      contato: "falar com 5565999990000",
      periodo: { inicio: "2026-12-01", fim: "2026-12-31" },
      animais: [1, 2, 3],
    });
    expect(dados).toEqual([
      { campo: "lote", valor: "Lote 7" },
      { campo: "contato", valor: "falar com ***0000" },
      { campo: "inicio", valor: "2026-12-01" },
      { campo: "fim", valor: "2026-12-31" },
      { campo: "animais", valor: "3 itens" },
    ]);
    expect(resumirDados([1, 2])).toEqual([{ campo: "itens", valor: "2" }]);
    expect(resumirDados(null)).toEqual([]);
  });

  it("traduz delegação, ferramenta e falha; o andamento gravado dá o mesmo resultado da lista completa", () => {
    const eventos: PlaygroundEventoGravado[] = [
      { t: 0, evento: { type: "agent", agentId: "orquestrador" } },
      {
        t: 5,
        evento: {
          type: "agent",
          agentId: "dir-pecuaria",
          de: "orquestrador",
          mensagem: "Veja a sanidade do lote 7",
        },
      },
      ...ferramenta("a", { lote: "7" }, { linhas: Array.from({ length: 500 }, (_, i) => ({ i })) }),
      ...ferramenta("b", { lote: "7" }, { status: "FERRAMENTA_NAO_CONCEDIDA" }),
      {
        t: 90,
        evento: {
          type: "agent",
          agentId: "dir-pecuaria",
          de: "orquestrador",
          fase: "fim",
          resposta: "Tudo em dia.",
        },
      },
    ];
    const compactos = compactarEventos(eventos);
    expect(compactos).toMatchObject([
      { tipo: "agente", fase: "inicio", de: null, texto: null },
      {
        tipo: "agente",
        fase: "inicio",
        de: "orquestrador",
        texto: "Veja a sanidade do lote 7",
      },
      { tipo: "ferramenta", enviados: [{ campo: "lote", valor: "7" }] },
      {
        tipo: "ferramenta_fim",
        erro: false,
        recebidos: [{ campo: "linhas", valor: "500 itens" }],
      },
      { tipo: "ferramenta" },
      { tipo: "ferramenta_fim", erro: true },
      {
        tipo: "agente",
        fase: "fim",
        de: "orquestrador",
        texto: "Tudo em dia.",
      },
    ]);
    const leve = enxugarParaAndamento(eventos);
    expect(compactarEventos(leve)).toEqual(compactos);
    expect(JSON.stringify(leve).length).toBeLessThan(JSON.stringify(eventos).length / 2);
  });
});

describe("Escritório 3D — andamento", () => {
  const um: PlaygroundEventoGravado[] = [{ t: 0, evento: { type: "agent", agentId: "orquestrador" } }];

  it("junta avisos próximos numa gravação e apaga o rascunho no fim", async () => {
    vi.useFakeTimers();
    try {
      const gravar = vi.fn(async () => true);
      const andamento = criarAndamento(gravar, 100);
      andamento.avisar(um);
      andamento.avisar([...um, ...um]);
      await vi.advanceTimersByTimeAsync(100);
      expect(gravar).toHaveBeenCalledTimes(1);
      await andamento.encerrar();
      expect(gravar).toHaveBeenLastCalledWith([]);
      andamento.avisar(um);
      await vi.advanceTimersByTimeAsync(500);
      expect(gravar).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("falha ao gravar não chega ao atendimento; resposta rápida não grava nada", async () => {
    const quebrado = criarAndamento(async () => Promise.reject(new Error("banco fora")), 0);
    quebrado.avisar(um);
    await new Promise((r) => setTimeout(r, 5));
    await expect(quebrado.encerrar()).resolves.toBeUndefined();

    const gravar = vi.fn(async () => true);
    const rapido = criarAndamento(gravar, 1000);
    rapido.avisar(um);
    await rapido.encerrar();
    expect(gravar).not.toHaveBeenCalled();
  });
});

emCadaStore("Escritório 3D — rota", (novoAmbiente) => {
  const TELEFONE = "5500099998888";
  let ambiente: Ambiente;
  let inst: Instancia;
  let orgs: Awaited<ReturnType<typeof semearOrganizacoes>>;
  let liberar: () => void;
  let chamadas: number;

  beforeEach(async () => {
    ambiente = await novoAmbiente();
    chamadas = 0;
    const espera = new Promise<void>((r) => {
      liberar = r;
    });
    const roteirizado = createScriptedModel({
      modelId: "scripted/escritorio",
      respond: async () => {
        chamadas += 1;
        await espera;
        return { text: `Pronto. Ligue para ${TELEFONE} se precisar.` };
      },
    });
    const modelResolver: ModelResolver = {
      resolve: () => roteirizado.model,
      describe: (req) =>
        req.role === "auditor"
          ? { modelId: "google/gemini-2.5-pro", family: "google" }
          : { modelId: "anthropic/claude-sonnet-4-6", family: "anthropic" },
    };
    inst = await criarInstancia(ambiente.stores[0], { modelResolver });
    orgs = await semearOrganizacoes(inst, ambiente.stores[0]);
  });

  const ver = async (login: string, orgId: string, query = "") => {
    const r = await pedir(inst.app, login, "GET", `/api/admin/organizacoes/${orgId}/escritorio${query}`);
    return { status: r.status, corpo: r.body as unknown as EscritorioResponse };
  };

  it("mostra o atendimento enquanto os agentes trabalham e depois com a resposta, sem telefone", async () => {
    const store = ambiente.stores[0];
    const equipe = await criarOperador(store, orgs.maxima, 4);
    const pessoa = await store.createUsuario(orgs.agua, {
      nome: "Pessoa de Teste",
      telefoneWhatsapp: TELEFONE,
    });
    const papel = await store.createPapel(orgs.agua, {
      nome: "Gestor de teste",
      nivelPermissao: 3,
    });
    await store.atribuirPapel(orgs.agua, pessoa.id, papel.id);
    const sessao = Object.keys(inst.runtime.config.waha.sessions)[0]!;
    const atendimento = inst.runtime.handleInboundMessage(
      {
        messageId: "wa-escritorio-1",
        sessionId: sessao,
        riskProfile: "farm",
        chatId: `${TELEFONE}@s.whatsapp.net`,
        isGroup: false,
        senderPhone: TELEFONE,
        senderName: "Pessoa de Teste",
        text: `Oi Max, meu número é ${TELEFONE}`,
        mentionsBot: false,
        isReplyToBot: false,
        timestamp: new Date().toISOString(),
      },
      { deliver: false },
    );
    await vi.waitFor(async () => expect((await ver(equipe.login, orgs.agua)).corpo.atendimentos).toHaveLength(1), {
      timeout: 10_000,
      interval: 100,
    });
    const aoVivo = await ver(equipe.login, orgs.agua);
    expect(EscritorioResponseSchema.parse(aoVivo.corpo)).toEqual(aoVivo.corpo);
    expect(aoVivo.corpo.atendimentos[0]).toMatchObject({
      estado: "em_andamento",
      resposta: null,
      origem: "whatsapp",
      solicitante: "Pessoa de Teste",
    });
    expect(aoVivo.corpo.atendimentos[0]!.eventos).toContainEqual(
      expect.objectContaining({
        tipo: "agente",
        agenteId: "orquestrador",
        fase: "inicio",
      }),
    );

    liberar();
    const feito = await atendimento;
    expect(feito.status).toBe("respondido");
    expect(chamadas).toBeGreaterThan(0);
    const depois = await ver(equipe.login, orgs.agua);
    expect(depois.corpo.atendimentos).toHaveLength(1);
    expect(depois.corpo.atendimentos[0]).toMatchObject({
      id: feito.correlationId,
      estado: "concluido",
      resposta: expect.stringContaining("Pronto."),
    });
    expect(JSON.stringify(depois.corpo)).not.toContain(TELEFONE);
    // O rascunho do andamento sai da mensagem recebida quando a resposta é gravada.
    const [conversa] = (await store.listWhatsappConversas(orgs.agua, {})).conversas;
    const detalhe = await store.getWhatsappConversa(orgs.agua, conversa!.id);
    expect(detalhe!.mensagens.map((m) => m.direcao)).toEqual(["inbound", "outbound_agente"]);
    expect(detalhe!.mensagens.find((m) => m.direcao === "inbound")!.eventos).toEqual([]);
    // Janela: o que é anterior a `desde` não volta; outra Organização não vê.
    expect(
      (await ver(equipe.login, orgs.agua, `?desde=${new Date(Date.now() + 60_000).toISOString()}`)).corpo.atendimentos,
    ).toEqual([]);
    expect((await ver(equipe.login, orgs.luzia)).corpo.atendimentos).toEqual([]);
  }, 15_000);

  it("Nível 1 não vê; data inválida é recusada", async () => {
    liberar();
    const leitor = await criarOperador(ambiente.stores[0], orgs.maxima, 1, {
      [orgs.agua]: 1,
    });
    expect((await ver(leitor.login, orgs.agua)).status).toBe(403);
    const atende = await criarOperador(ambiente.stores[0], orgs.maxima, 2, {
      [orgs.agua]: 2,
    });
    expect((await ver(atende.login, orgs.agua)).status).toBe(200);
    expect((await ver(atende.login, orgs.agua, "?desde=ontem")).status).toBe(400);
  });
});
