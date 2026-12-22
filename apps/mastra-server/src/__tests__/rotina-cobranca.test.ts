/**
 * Rotina de cobrança de planos pelo caminho de verdade (SAA-264): rotas do Admin e agendador, com
 * envio em memória. As regras da cobrança em si estão em `metodologia.test.ts`; aqui se prova a ligação.
 */
import { InMemoryChannelDriver, InMemoryMessageQueue } from "@maxima/channel-whatsapp";
import {
  AgendamentoResponseSchema,
  ExecutarAgendamentoResponseSchema,
  PreviaAgendamentoResponseSchema,
  ROTINA_COBRANCA_PLANO_ACAO,
  SimularAgendamentoResponseSchema,
} from "@maxima/shared-types";
import { ToolRegistry } from "@maxima/tool-registry";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { createApp } from "../app.js";
import { createTestConfig } from "../config.js";
import { criarPlano, listarPlanos } from "../metodologia/index.js";
import { createMaximaRuntime } from "../runtime.js";
import { criarTickHandler, ROTA_TICK } from "../scheduler/tick.js";
import { criarOperador, novoStore } from "./autorizacao-harness.js";

const SEGREDO = "segredo-do-agendador-de-teste";
const SESSAO = "sessao-cobranca";
const TOTAL = 12;
const LIMITE = 10;
/** A primeira pessoa tem mais ações do que cabem numa mensagem. */
const ACOES_DA_PRIMEIRA = 7;
const ACOES_POR_MENSAGEM = 5;
const doisDigitos = (n: number) => String(n).padStart(2, "0");
const pessoas = Array.from({ length: TOTAL }, (_, i) => ({ nome: `Pessoa${doisDigitos(i + 1)}`, telefone: `55659000002${doisDigitos(i)}` }));
const ListaSchema = z.object({ agendamentos: z.array(AgendamentoResponseSchema) });
/** Telefone escrito dentro do texto de uma ação. */
const TELEFONE_NO_TEXTO = "65999990000";

const as = (hora: string) => new Date(`2099-12-17T${hora}:00-03:00`);
const tarefasEm = (textos: readonly string[]) => textos.flatMap((t) => t.match(/Tarefa \d{2}-\d/g) ?? []).sort();

async function montar() {
  let relogio = as("08:00");
  const now = () => relogio;
  const store = novoStore();
  const { id: org } = await store.createOrganizacao({ slug: "fazenda-cobranca", nome: "Fazenda Cobrança", tipo: "cliente" });
  // O privado sai sempre pelo Número da Máxima, que é da Organização interna.
  const interna = await store.createOrganizacao({ slug: "equipe", nome: "Equipe", tipo: "interna" });
  await store.registrarSessaoWaha(interna.id, { sessionName: SESSAO, riskProfile: "internal" });
  const operador = await criarOperador(store, interna.id, 4, { [org]: 4 });
  const usuarios: string[] = [];
  for (const { nome, telefone } of pessoas) usuarios.push((await store.createUsuario(org, { nome, telefoneWhatsapp: telefone })).id);
  await store.envios.definirConfiguracaoEnvio(org, { modo: "aplicar" }, operador.id);
  await criarPlano(
    store,
    org,
    {
      titulo: "Rotina do retiro",
      problema: "Meta não atingida",
      acoes: pessoas.flatMap(({ nome }, i) =>
        Array.from({ length: i === 0 ? ACOES_DA_PRIMEIRA : 1 }, (_, n) => ({
          oQue: `Tarefa ${doisDigitos(i + 1)}-${n + 1}, dúvidas no ${TELEFONE_NO_TEXTO}`,
          quem: { nome, usuarioId: usuarios[i]! },
          quando: "2099-12-17",
          prioridade: "media" as const,
        })),
      ),
    },
    { correlationId: "teste", userId: null, agentId: null, nome: "Teste" },
    now(),
  );
  const config = createTestConfig({ cronTickMs: 0, rotinasModo: "real" });
  const driver = new InMemoryChannelDriver({ sessions: { [SESSAO]: "internal" } });
  const runtime = await createMaximaRuntime({
    config,
    store,
    now,
    toolRegistry: new ToolRegistry(),
    channel: { driver, queue: new InMemoryMessageQueue() },
    enableMemory: false,
    enableObservability: false,
    env: {},
  });
  const app = createApp(runtime, { now });
  const pedir = async (metodo: string, caminho: string, corpo?: unknown, login: string | null = operador.login) => {
    const res = await app.request(`/api/admin/organizacoes/${org}/agendamentos${caminho}`, {
      method: metodo,
      headers: { authorization: "Bearer test-admin-token", "content-type": "application/json", ...(login ? { "x-operator-id": login } : {}) },
      ...(corpo !== undefined ? { body: JSON.stringify(corpo) } : {}),
    });
    return { status: res.status, cache: res.headers.get("cache-control"), texto: await res.text() };
  };
  const criada = await pedir("POST", "", {
    agentId: "fazenda-pdca-resultado",
    cronExpr: "0 9 * * *",
    payload: { rotina: ROTINA_COBRANCA_PLANO_ACAO },
  });
  expect(criada.status).toBe(201);
  const rotina = AgendamentoResponseSchema.parse(JSON.parse(criada.texto));
  const tick = criarTickHandler({ segredo: () => SEGREDO, config: () => config, store: () => store, runtime: async () => runtime, now });
  return {
    runtime,
    store,
    org,
    ensaiar: (acao: "previa" | "simular" | "executar", versao = rotina.versao) => pedir("POST", `/${rotina.id}/${acao}`, acao === "executar" ? { versao } : undefined),
    executarSemOperador: () => pedir("POST", `/${rotina.id}/executar`, { versao: rotina.versao }, null),
    /** Libera a rotina no modo pedido e dispara o agendador na hora marcada. */
    dispararNaHora: async (modoEnvio: "real" | "simulacao") => {
      expect((await pedir("PUT", `/${rotina.id}/modo-envio`, { modoEnvio, versao: rotina.versao })).status).toBe(200);
      relogio = as("09:00");
      const res = await tick(new Request(`https://max.test${ROTA_TICK}`, { headers: { authorization: `Bearer ${SEGREDO}` } }));
      return (await res.json()) as Record<string, unknown>;
    },
    avancar: (hora: string) => void (relogio = as(hora)),
    /** O provedor recusa (`401`) ou não responde a quem estiver na lista. */
    comFalha: (falhas: Record<string, "recusa" | "sem_resposta">) => {
      const enviar = driver.sendMessage.bind(driver);
      vi.spyOn(driver, "sendMessage").mockImplementation(async (m) => {
        const falha = Object.entries(falhas).find(([telefone]) => m.chatId.startsWith(telefone))?.[1];
        if (falha) throw Object.assign(new Error("falha do provedor"), falha === "recusa" ? { status: 401 } : {});
        return enviar(m);
      });
    },
    naLista: async () => ListaSchema.parse(JSON.parse((await pedir("GET", "")).texto)).agendamentos.find((a) => a.id === rotina.id)!,
    enviadas: () => driver.getSentMessages(),
    /** Ações com cobrança registrada no plano. */
    cobradas: async () =>
      tarefasEm((await listarPlanos(store, org)).flatMap((p) => p.acoes.filter((a) => a.cobrancas.length > 0).map((a) => a.oQue))),
    eventos: async (eventType: string) => (await store.listAuditLogs(org, { eventType })).map((l) => l.payload),
  };
}

describe("rotina de cobrança pelo Admin e pelo agendador", () => {
  let t: Awaited<ReturnType<typeof montar>>;
  beforeEach(async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    t = await montar();
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await t.runtime.stop();
  });

  const nadaAconteceu = async () => {
    expect(t.enviadas()).toEqual([]);
    expect(await t.cobradas()).toEqual([]);
    expect(await t.eventos("plano_acao.evento")).toHaveLength(1); // só a criação do plano
  };

  it("prévia: mostra 10 pessoas, diz que 2 ficaram de fora, mascara telefone e não registra cobrança", async () => {
    const r = await t.ensaiar("previa");
    expect(r).toMatchObject({ status: 200, cache: "no-store" });
    const previa = PreviaAgendamentoResponseSchema.parse(JSON.parse(r.texto));
    expect(previa).toMatchObject({ ok: true, adiadas: TOTAL - LIMITE });
    expect(previa.mensagens).toHaveLength(LIMITE);
    expect(new Set(previa.mensagens.map((m) => m.para)).size).toBe(LIMITE);
    for (const m of previa.mensagens) {
      expect(m.canal).toBe("privado");
      expect(m.para).toMatch(/^\*\*\*\d{4}$/);
      expect(m.texto).toMatch(/Tarefa \d{2}-\d/);
    }
    for (const telefone of [...pessoas.map((p) => p.telefone), TELEFONE_NO_TEXTO]) expect(r.texto).not.toContain(telefone);
    await nadaAconteceu();
  });

  it("simulação: só contagens, no mesmo limite, e não registra cobrança", async () => {
    const r = await t.ensaiar("simular");
    expect(r).toMatchObject({ status: 200, cache: "no-store" });
    expect(SimularAgendamentoResponseSchema.parse(JSON.parse(r.texto))).toMatchObject({ ok: true, mensagens: LIMITE });
    expect(r.texto).not.toContain("Tarefa");
    await nadaAconteceu();
  });

  it("agendador em modo simulação: percorre a rotina e não registra cobrança", async () => {
    expect(await t.dispararNaHora("simulacao")).toMatchObject({ devidas: 1, executadas: 1, falhas: 0 });
    expect(await t.eventos("rotina.simulada")).toMatchObject([{ origem: "automatica", ok: true, mensagens: LIMITE }]);
    await nadaAconteceu();
  });

  it("agendador: envia a 10 pessoas e registra só as ações listadas nas mensagens", async () => {
    // Ver antes não gasta a vez de ninguém.
    await t.ensaiar("previa");
    await t.ensaiar("simular");
    expect(await t.dispararNaHora("real")).toMatchObject({ devidas: 1, executadas: 1, falhas: 0 });

    const enviadas = t.enviadas();
    expect(enviadas).toHaveLength(LIMITE);
    expect(new Set(enviadas.map((m) => m.chatId)).size).toBe(LIMITE);
    const daPrimeira = enviadas.find((m) => m.chatId.startsWith(pessoas[0]!.telefone))!;
    expect(tarefasEm([daPrimeira.text])).toHaveLength(ACOES_POR_MENSAGEM);
    expect(daPrimeira.text).toContain(`mais ${ACOES_DA_PRIMEIRA - ACOES_POR_MENSAGEM}`);

    const listadas = tarefasEm(enviadas.map((m) => m.text));
    expect(listadas).toHaveLength(LIMITE - 1 + ACOES_POR_MENSAGEM);
    expect(await t.cobradas()).toEqual(listadas);
  });

  it("pessoa em grupo da Organização, mesmo de número que não a atende: recebe no privado, na prévia e no envio", async () => {
    const outra = await t.store.createOrganizacao({ slug: "outra", nome: "Outra", tipo: "cliente" });
    await t.store.registrarSessaoWaha(outra.id, { sessionName: "numero-b", riskProfile: "farm" });
    const grupo = await t.store.registrarGrupoWhatsapp(t.org, { wahaGroupId: "1203630001@g.us", nome: "Grupo do Retiro", sessionId: "numero-b", todasAreas: true });
    const primeira = pessoas[0]!;
    await t.store.substituirParticipantesGrupo(t.org, grupo.id, [{ participante: `${primeira.telefone}@s.whatsapp.net`, telefone: primeira.telefone, nome: primeira.nome }]);

    const previa = PreviaAgendamentoResponseSchema.parse(JSON.parse((await t.ensaiar("previa")).texto));
    expect(previa.mensagens.some((m) => m.texto.includes("Tarefa 01-"))).toBe(true);
    expect(previa.mensagens.every((m) => m.canal === "privado")).toBe(true);
    await nadaAconteceu();

    const r = await t.ensaiar("executar", previa.versao);
    expect(r.status).toBe(200);
    expect(r.texto).not.toContain("Grupo do Retiro");
    expect(t.enviadas().map((m) => m.chatId.split("@")[0]).sort()).toEqual(pessoas.map((p) => p.telefone).sort());
  });

  it("controle: o limite é da execução automática; o clique em executar cobra todos", async () => {
    expect((await t.ensaiar("executar")).status).toBe(200);
    expect(t.enviadas()).toHaveLength(TOTAL);
    const [execucao] = await t.eventos("agendamento.execucao_manual");
    expect(execucao).toMatchObject({ ok: true, mensagens: TOTAL });
  });

  const PARCIAL = { [pessoas[1]!.telefone]: "recusa", [pessoas[2]!.telefone]: "sem_resposta" } as const;

  it("agendador com parte das mensagens sem sair: conta como falha e aparece na lista de Rotinas", async () => {
    t.comFalha(PARCIAL);
    expect(await t.dispararNaHora("real")).toMatchObject({ ok: false, devidas: 1, executadas: 0, falhas: 1 });
    const contagens = { enviadas: LIMITE - 2, falhas: 1, incertas: 1, adiadas: TOTAL - LIMITE, excecoes: 0 };
    expect(await t.eventos("cron.execucao")).toMatchObject([{ ok: false, ...contagens }]);
    expect((await t.naLista()).ultimaOcorrencia).toEqual({ em: as("09:00").toISOString(), origem: "automatica", situacao: "com_falhas", motivo: null, contagens });
  });

  it("clique com parte das mensagens sem sair: a resposta traz as contagens e não diz que deu certo", async () => {
    t.comFalha(PARCIAL);
    const r = ExecutarAgendamentoResponseSchema.parse(JSON.parse((await t.ensaiar("executar")).texto));
    const contagens = { enviadas: TOTAL - 2, falhas: 1, incertas: 1, adiadas: 0, excecoes: 0 };
    expect(r).toMatchObject({ ok: false, contagens, texto: expect.stringContaining("1 mensagem(ns) sem confirmação") });
    expect(r.erro).toBeUndefined();
    expect(await t.eventos("agendamento.execucao_manual")).toMatchObject([{ ok: false, ...contagens }]);
    expect((await t.naLista()).ultimaOcorrencia).toMatchObject({ origem: "manual", situacao: "com_falhas" });
  });

  it("segundo clique no mesmo dia: diz o que já foi cobrado e não repete", async () => {
    t.comFalha({ [pessoas[2]!.telefone]: "sem_resposta" });
    await t.ensaiar("executar");
    t.avancar("10:00");
    const antes = t.enviadas().length;
    const r = ExecutarAgendamentoResponseSchema.parse(JSON.parse((await t.ensaiar("executar")).texto));
    // As duas ações que não couberam na primeira mensagem saem agora: o texto conta o envio novo.
    expect(t.enviadas()).toHaveLength(antes + 1);
    expect(r).toMatchObject({ ok: true, contagens: { enviadas: 1 } });
    t.avancar("11:00");
    const terceiro = ExecutarAgendamentoResponseSchema.parse(JSON.parse((await t.ensaiar("executar")).texto));
    expect(terceiro).toMatchObject({ ok: true, contagens: { enviadas: 0 } });
    expect(terceiro.texto).toContain("hoje já foi cobrado: 12 aceitas, 1 sem confirmação. Não se repete hoje.");
    expect(terceiro.texto).not.toContain("nenhuma ação");
    expect(t.enviadas()).toHaveLength(antes + 1);
  });

  it("executar sem operador identificado é recusado e nada sai", async () => {
    const r = await t.executarSemOperador();
    expect(r.status).toBe(403);
    expect(r.texto).toContain("operador identificado");
    await nadaAconteceu();
  });
});
