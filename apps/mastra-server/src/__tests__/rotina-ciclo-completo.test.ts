/**
 * Prova da ADR-0024 (SAA-264): a vida inteira de uma rotina com provedor falso, em duas instâncias do
 * servidor. A mesma suíte roda no store em memória e, com GOVERNANCE_DB_TEST_URL, no Postgres.
 */
import { randomInt, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { InMemoryChannelDriver, InMemoryMessageQueue } from "@maxima/channel-whatsapp";
import { InMemoryGovernanceStore, PostgresGovernanceStore, runMigrations, type GovernanceStore } from "@maxima/governance-db";
import { AgendamentoResponseSchema, PreviaAgendamentoResponseSchema, SESSAO_NUMERO_MAXIMA, SimularAgendamentoResponseSchema, type AgendamentoResponse } from "@maxima/shared-types";
import { ToolRegistry } from "@maxima/tool-registry";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../app.js";
import { createTestConfig } from "../config.js";
import { createScriptedModel } from "../models/scripted-model.js";
import { createMaximaRuntime, type MaximaRuntime } from "../runtime.js";
import { criarTickHandler, ROTA_TICK } from "../scheduler/tick.js";
import { criarOperador } from "./autorizacao-harness.js";

const KEY = "0123456789abcdef".repeat(4);
const PG_URL = process.env.GOVERNANCE_DB_TEST_URL;
const SEGREDO = "segredo-do-agendador-de-teste";
const TEXTO = "Rotina de campo pronta: tratos e leitura de cocho organizados.";

/** Quinta-feira, 17/12/2099, no horário de São Paulo (UTC-3); `dia` 2 = sexta. */
const as = (hora: string, dia = 1) => new Date(`2099-12-${16 + dia}T${hora}:00-03:00`);
let relogio = as("08:00");
const now = () => relogio;

interface Servidor {
  runtime: MaximaRuntime;
  driver: InMemoryChannelDriver;
  subidas: () => number;
  tick: (segredo?: string) => Promise<{ status: number; corpo: Record<string, unknown> }>;
  pedir: (metodo: string, caminho: string, corpo?: unknown) => Promise<{ status: number; corpo: unknown }>;
  /** Qualquer rota do Admin dentro da Organização. */
  naOrg: (metodo: string, caminho: string, corpo?: unknown) => Promise<{ status: number; corpo: unknown }>;
}

function contrato(nome: string, criarStores: () => Promise<[GovernanceStore, GovernanceStore]>, pular = false) {
  describe.skipIf(pular)(`rotina com envio seguro, do cadastro ao envio — ${nome}`, { timeout: 60_000 }, () => {
    let stores: [GovernanceStore, GovernanceStore];
    let org: string;
    let interna: string;
    let sessaoInterna: string;
    let operador: { id: string; login: string };
    let grupoId: string;
    let chat: string;
    let a: Servidor;
    let b: Servidor;
    let responderModelo: () => Promise<string>;
    let logs: string[];

    beforeAll(async () => {
      stores = await criarStores();
    }, 60_000);

    async function subir(original: GovernanceStore, sessionId: string, limiteEnvioRotinasMs?: number): Promise<Servidor> {
      // O banco do CI é dividido com outras suítes: aqui o ciclo só enxerga as Organizações deste teste e o número delas.
      const store = new Proxy(original, {
        get(alvo, chave) {
          if (chave === "listAllOrganizacoes") return async () => [(await alvo.getOrganizacao(org))!, (await alvo.getOrganizacao(interna))!];
          if (chave === "findSessaoWahaByName") return async (nome: string) => (nome === SESSAO_NUMERO_MAXIMA ? null : alvo.findSessaoWahaByName(nome));
          // O store é da suíte: parar o runtime não pode encerrar o pool dos testes seguintes.
          if (chave === "close") return async () => {};
          const valor = Reflect.get(alvo, chave) as unknown;
          return typeof valor === "function" ? valor.bind(alvo) : valor;
        },
      });
      const config = createTestConfig({ cronTickMs: 0, rotinasModo: "real" });
      const driver = new InMemoryChannelDriver({ sessions: { [sessionId]: "farm", [sessaoInterna]: "internal" } });
      const modelo = createScriptedModel({ modelId: "anthropic/claude-scripted", respond: async () => ({ text: await responderModelo() }) });
      const runtime = await createMaximaRuntime({
        config,
        store,
        now,
        modelResolver: { resolve: () => modelo.model, describe: () => ({ modelId: "anthropic/claude-scripted", family: "anthropic" }) },
        toolRegistry: new ToolRegistry(),
        channel: { driver, queue: new InMemoryMessageQueue() },
        enableMemory: false,
        enableObservability: false,
        env: {},
        ...(limiteEnvioRotinasMs !== undefined ? { limiteEnvioRotinasMs } : {}),
      });
      let subidas = 0;
      const handler = criarTickHandler({
        segredo: () => SEGREDO,
        config: () => config,
        store: () => store,
        runtime: async () => {
          subidas += 1;
          return runtime;
        },
        now,
      });
      const app = createApp(runtime, { now });
      const naOrg: Servidor["naOrg"] = async (metodo, caminho, corpo) => {
        const res = await app.request(`/api/admin/organizacoes/${org}${caminho}`, {
          method: metodo,
          headers: { authorization: "Bearer test-admin-token", "x-operator-id": operador.login, "content-type": "application/json" },
          ...(corpo !== undefined ? { body: JSON.stringify(corpo) } : {}),
        });
        return { status: res.status, corpo: await res.json() };
      };
      return {
        runtime,
        driver,
        subidas: () => subidas,
        tick: async (segredo = SEGREDO) => {
          const res = await handler(new Request(`https://max.test${ROTA_TICK}`, { headers: { authorization: `Bearer ${segredo}` } }));
          return { status: res.status, corpo: (await res.json()) as Record<string, unknown> };
        },
        naOrg,
        pedir: (metodo, caminho, corpo) => naOrg(metodo, `/agendamentos${caminho}`, corpo),
      };
    }

    beforeEach(async () => {
      relogio = as("08:00");
      responderModelo = async () => TEXTO;
      logs = [];
      for (const nivel of ["log", "info", "warn", "error"] as const) {
        vi.spyOn(console, nivel).mockImplementation((...partes: unknown[]) => void logs.push(partes.map(String).join(" ")));
      }
      const sufixo = randomUUID().slice(0, 8);
      ({ id: org } = await stores[0].createOrganizacao({ slug: `saa264-${sufixo}`, nome: `Fazenda ${sufixo}`, tipo: "cliente" }));
      ({ id: interna } = await stores[0].createOrganizacao({ slug: `saa264-equipe-${sufixo}`, nome: `Equipe ${sufixo}`, tipo: "interna" }));
      sessaoInterna = `interna-${sufixo}`;
      await stores[0].registrarSessaoWaha(interna, { sessionName: sessaoInterna, riskProfile: "internal" });
      operador = await criarOperador(stores[0], interna, 4, { [org]: 4 });
      await stores[0].envios.definirConfiguracaoEnvio(org, { modo: "aplicar" }, operador.id);
      const sessionId = `sessao-${sufixo}`;
      await stores[0].registrarSessaoWaha(org, { sessionName: sessionId, riskProfile: "farm" });
      chat = `1203630${randomInt(1e9, 9e9)}@g.us`;
      ({ id: grupoId } = await stores[0].registrarGrupoWhatsapp(org, { wahaGroupId: chat, nome: "Operação", sessionId, todasAreas: true }));
      [a, b] = await Promise.all([subir(stores[0], sessionId), subir(stores[1], sessionId)]);
    });
    afterEach(async () => {
      vi.restoreAllMocks();
      await Promise.all([a.runtime.stop(), b.runtime.stop()]);
    });

    const enviadas = () => [...a.driver.getSentMessages(), ...b.driver.getSentMessages()];
    const eventos = async (eventType: string) => (await stores[0].listAuditLogs(org, { eventType })).map((l) => l.payload);
    const criar = async (cronExpr = "0 9 * * *", payload: Record<string, unknown> = {}): Promise<AgendamentoResponse> => {
      const r = await a.pedir("POST", "", { agentId: "fazenda-campo-rotina", cronExpr, payload });
      expect(r.status).toBe(201);
      return AgendamentoResponseSchema.parse(r.corpo);
    };
    const liberar = (id: string, versao: string, modoEnvio = "real") => a.pedir("PUT", `/${id}/modo-envio`, { modoEnvio, versao });
    const atual = async (id: string) =>
      (((await a.pedir("GET", "")).corpo as { agendamentos: AgendamentoResponse[] }).agendamentos.find((r) => r.id === id))!;

    const executar = async (servidor: Servidor, id: string, versao?: string) =>
      servidor.pedir("POST", `/${id}/executar`, { versao: versao ?? (await atual(id)).versao });

    it("ao fim do ciclo, uma única mensagem saiu e todo o resto está explicado na auditoria", async () => {
      const rotina = await criar();
      expect(rotina.modoEnvio).toBe("bloqueada");

      // Prévia: mostra o texto e esconde o contato. Nada sai, nada fica gravado.
      const previa = PreviaAgendamentoResponseSchema.parse((await a.pedir("POST", `/${rotina.id}/previa`)).corpo);
      expect(previa).toMatchObject({ ok: true, versao: rotina.versao, mensagens: [{ para: `grupo:***${chat.slice(-9, -5)}`, canal: "grupo", texto: TEXTO }] });
      // Simulação: só contagens.
      const simulacao = await a.pedir("POST", `/${rotina.id}/simular`);
      expect(SimularAgendamentoResponseSchema.parse(simulacao.corpo)).toMatchObject({ ok: true, mensagens: 1, caracteres: TEXTO.length });
      expect(JSON.stringify(simulacao.corpo)).not.toContain(TEXTO);
      expect(await eventos("rotina.simulada")).toMatchObject([{ origem: "manual", ok: true, mensagens: 1 }]);
      expect(enviadas()).toEqual([]);

      relogio = as("08:10");
      expect((await liberar(rotina.id, previa.versao)).status).toBe(200);

      // Dois disparos e um clique ao mesmo tempo, em duas instâncias.
      relogio = as("09:02");
      responderModelo = async () => {
        await new Promise((r) => setTimeout(r, 60));
        return TEXTO;
      };
      const [, , clique] = await Promise.all([a.tick(), b.tick(), executar(b, rotina.id, rotina.versao)]);
      expect(enviadas()).toMatchObject([{ chatId: chat, text: TEXTO }]);
      const execucoes = [...(await eventos("cron.execucao")), ...(await eventos("agendamento.execucao_manual"))];
      expect(execucoes).toMatchObject([{ ok: true, mensagens: 1 }]);
      if (clique.status === 409) {
        expect(await eventos("agendamento.execucao_manual_recusada")).toHaveLength(1);
      } else {
        expect(clique.status).toBe(200);
        expect(await eventos("rotina.pulada")).toHaveLength(1);
      }

      // O destino mudou: a rotina volta a ficar bloqueada e não dispara no dia seguinte.
      relogio = as("09:20");
      await stores[0].updateGrupoWhatsapp(org, grupoId, { areas: ["dir-pecuaria"], todasAreas: false });
      expect(await atual(rotina.id)).toMatchObject({ modoEnvio: "bloqueada" });
      expect(await eventos("agendamento.modo_alterado")).toEqual(
        expect.arrayContaining([expect.objectContaining({ autor: "sistema", anterior: "real", novo: "bloqueada" })]),
      );
      expect((await liberar(rotina.id, previa.versao)).status).toBe(409);
      relogio = as("09:01", 2);
      expect((await a.tick()).corpo).toMatchObject({ devidas: 0, executadas: 0 });

      // Liberada de novo, o servidor cai no meio da execução seguinte.
      await stores[0].updateGrupoWhatsapp(org, grupoId, { areas: [], todasAreas: true });
      relogio = as("09:30", 2);
      expect((await liberar(rotina.id, (await atual(rotina.id)).versao)).status).toBe(200);
      relogio = as("09:01", 3);
      const comecou = new Promise<void>((iniciou) => {
        responderModelo = () => {
          iniciou();
          return new Promise<string>(() => {});
        };
      });
      void a.tick();
      await comecou;
      relogio = as("09:03", 3);
      expect((await executar(b, rotina.id)).status).toBe(409);
      responderModelo = async () => TEXTO;
      relogio = as("09:15", 3);
      expect((await b.tick()).corpo).toMatchObject({ devidas: 0 });
      expect(await eventos("rotina.interrompida")).toMatchObject([{ agendamentoId: rotina.id, origem: "automatica", envios: 0 }]);

      // Atraso além da janela: a ocorrência é perdida uma vez só.
      relogio = as("09:46", 4);
      expect((await b.tick()).corpo).toMatchObject({ devidas: 0 });
      relogio = as("10:00", 4);
      expect((await b.tick()).corpo).toMatchObject({ devidas: 0 });
      expect(await eventos("rotina.perdida")).toMatchObject([{ agendamentoId: rotina.id, quantidade: 1, motivo: "atraso" }]);

      expect(enviadas()).toHaveLength(1);
      const digitos = chat.replace("@g.us", "");
      const auditoria = JSON.stringify(await stores[0].listAuditLogs(org, { limit: 500 }));
      // O cadastro do grupo guarda o id dele; os eventos de rotina, nunca.
      const deRotina = JSON.stringify((await stores[0].listAuditLogs(org, { limit: 500 })).filter((l) => /^(rotina|cron|agendamento)\./.test(l.eventType)));
      expect(deRotina).not.toContain(digitos);
      expect(auditoria).not.toContain(TEXTO);
      expect(logs.join("\n")).not.toContain(digitos);
      expect(logs.join("\n")).not.toContain(TEXTO);
      expect(logs.some((l) => l.startsWith("[agendador]"))).toBe(true);
    });

    it("até 45 min de atraso sai; a liberação não ressuscita o horário que já passou", async () => {
      const rotina = await criar();
      relogio = as("09:10");
      expect((await liberar(rotina.id, rotina.versao)).status).toBe(200);
      expect((await a.tick()).corpo).toMatchObject({ devidas: 0 });
      relogio = as("09:45", 2);
      expect((await a.tick()).corpo).toMatchObject({ devidas: 1, executadas: 1, falhas: 0 });
      expect((await a.tick()).corpo).toMatchObject({ devidas: 0 });
      expect(enviadas()).toHaveLength(1);
    });

    it("clique antes da hora envia e pula a ocorrência do dia; a do dia seguinte sai", async () => {
      const rotina = await criar();
      await liberar(rotina.id, rotina.versao);
      relogio = as("08:30");
      expect((await executar(a, rotina.id)).status).toBe(200);
      expect(await eventos("rotina.pulada")).toMatchObject([{ previstaEm: as("09:00").toISOString() }]);
      relogio = as("09:00");
      expect((await a.tick()).corpo).toMatchObject({ devidas: 0 });
      relogio = as("09:00", 2);
      expect((await a.tick()).corpo).toMatchObject({ executadas: 1 });
      expect(enviadas()).toHaveLength(2);
    });

    it("clique depois da janela: o horário perdido fica registrado e a mensagem sai uma vez", async () => {
      const rotina = await criar();
      await liberar(rotina.id, rotina.versao);
      relogio = as("11:00");
      expect((await executar(a, rotina.id)).status).toBe(200);
      expect((await a.tick()).corpo).toMatchObject({ devidas: 0 });
      expect(await eventos("rotina.perdida")).toMatchObject([{ ultima: as("09:00").toISOString(), quantidade: 1 }]);
      expect(enviadas()).toHaveLength(1);
    });

    it("editada enquanto o clique roda: nada sai", async () => {
      const rotina = await criar();
      responderModelo = async () => {
        await stores[1].updateAgendamento(org, rotina.id, { payload: { prompt: "outro texto" } });
        return TEXTO;
      };
      expect((await executar(a, rotina.id)).corpo).toMatchObject({ ok: false, erro: expect.stringContaining("O envio parou") });
      expect(enviadas()).toEqual([]);
      expect(await eventos("agendamento.execucao_manual")).toMatchObject([{ ok: false, envios: 0 }]);
    });

    it("agente que passa do tempo é interrompido e nada sai", async () => {
      const rotina = await criar();
      const curto = await subir(stores[0], `curta-${rotina.id.slice(0, 8)}`, 150);
      try {
        responderModelo = async () => {
          await new Promise((r) => setTimeout(r, 400));
          return TEXTO;
        };
        expect((await executar(curto, rotina.id)).corpo).toMatchObject({ ok: false });
        expect(curto.driver.getSentMessages()).toEqual([]);
        expect(await eventos("agendamento.execucao_manual")).toMatchObject([{ ok: false, envios: 0 }]);
      } finally {
        await curto.runtime.stop();
      }
    });

    it("formato antigo apontando para grupo pausado não envia, nem no clique", async () => {
      const rotina = await criar("0 9 * * *", { sessionId: (await stores[0].listGruposWhatsapp(org))[0]!.sessionId, chatId: chat });
      await stores[0].updateGrupoWhatsapp(org, grupoId, { ativo: false });
      expect((await executar(a, rotina.id)).corpo).toMatchObject({ ok: false, erro: expect.stringContaining("pausado") });
      expect(enviadas()).toEqual([]);
    });

    it("destino de outra Organização é recusado no cadastro da rotina e do grupo", async () => {
      const sufixo = randomUUID().slice(0, 8);
      const outra = await stores[0].createOrganizacao({ slug: `saa264-b-${sufixo}`, nome: `Fazenda B ${sufixo}`, tipo: "cliente" });
      const sessaoB = `sessao-b-${sufixo}`;
      await stores[0].registrarSessaoWaha(outra.id, { sessionName: sessaoB, riskProfile: "farm" });
      const chatB = `1203633${randomInt(1e9, 9e9)}@g.us`;
      await stores[0].registrarGrupoWhatsapp(outra.id, { wahaGroupId: chatB, nome: "Grupo B", sessionId: sessaoB, todasAreas: true });
      const { sessionId } = (await stores[0].listGruposWhatsapp(org))[0]!;
      for (const payload of [{ sessionId: sessaoB, chatId: chatB }, { sessionId, chatId: chatB }, { sessionId: sessaoB, chatId: chat }, { rotina: "cobranca_plano_acao", sessionId: sessaoB }]) {
        const r = await a.pedir("POST", "", { agentId: "fazenda-campo-rotina", cronExpr: "0 9 * * *", payload });
        expect(r.status, JSON.stringify(payload)).toBe(400);
      }
      const novo = { wahaGroupId: `1203634${randomInt(1e9, 9e9)}@g.us`, nome: "Grupo novo", sessionId: sessaoB };
      expect((await a.naOrg("POST", "/grupos", novo)).status).toBe(404);
      expect((await a.naOrg("PUT", `/grupos/${grupoId}`, { sessionId: sessaoB })).status).toBe(404);
      expect((await stores[0].listGruposWhatsapp(org)).map((g) => g.sessionId)).toEqual([sessionId]);
      expect((await a.naOrg("POST", "/grupos", { ...novo, sessionId })).status).toBe(201);

      // Grupo gravado antes desta regra: na hora de sair, o número é conferido de novo.
      const rotina = await criar();
      await stores[0].updateGrupoWhatsapp(org, grupoId, { sessionId: sessaoB });
      expect((await a.pedir("POST", `/${rotina.id}/previa`)).corpo).toMatchObject({ ok: false, mensagens: [] });
      const recusada = await executar(a, rotina.id);
      expect(recusada).toMatchObject({ status: 409, corpo: { mensagem: expect.stringContaining("não atende esta Organização") } });
      expect((await liberar(rotina.id, (await atual(rotina.id)).versao)).status).toBe(400);
      expect(enviadas()).toEqual([]);
      expect(JSON.stringify(recusada.corpo)).not.toContain(sessaoB);
      expect((await a.naOrg("GET", "/whatsapp-conversas")).corpo).toMatchObject({ conversas: [] });
    });

    it.each([["nulo", { destino: null }], ["ausente", {}]])("destino %s: sai no grupo da área revisada e para quando a área do agente muda", async (_caso, payload) => {
      const { sessionId } = (await stores[0].listGruposWhatsapp(org))[0]!;
      const area = (await a.runtime.areaParaRotina(org, "fazenda-campo-rotina"))!;
      await stores[0].updateGrupoWhatsapp(org, grupoId, { areas: [area], todasAreas: false });
      await stores[0].registrarGrupoWhatsapp(org, { wahaGroupId: `1203635${randomInt(1e9, 9e9)}@g.us`, nome: "Outra área", sessionId, areas: ["dir-outra"] });
      const rotina = await criar("0 9 * * *", payload);
      expect((await liberar(rotina.id, rotina.versao)).status).toBe(200);
      relogio = as("09:00");
      expect((await a.tick()).corpo).toMatchObject({ executadas: 1 });
      expect(enviadas()).toMatchObject([{ chatId: chat }]);

      const manager = a.runtime.agentManager;
      const original = manager.getDefinition.bind(manager);
      vi.spyOn(manager, "getDefinition").mockImplementation(async (...args) => {
        const definicao = await original(...args);
        return definicao && args[1] === "fazenda-campo-rotina" ? { ...definicao, parentDirectorId: "dir-outra" } : definicao;
      });
      relogio = as("09:00", 2);
      expect((await a.tick()).corpo).toMatchObject({ executadas: 0 });
      expect(enviadas()).toHaveLength(1);
      expect((await stores[0].getAgendamento(org, rotina.id))!.modoEnvio).toBe("bloqueada");
    });

    it("executar sem a versão da tela pede para recarregar a página", async () => {
      const rotina = await criar();
      for (const corpo of [undefined, {}, { versao: "" }, { versao: 7 }]) {
        const r = await a.pedir("POST", `/${rotina.id}/executar`, corpo);
        expect(r, JSON.stringify(corpo)).toMatchObject({ status: 400, corpo: { mensagem: expect.stringContaining("Recarregue a página") } });
      }
      expect(enviadas()).toEqual([]);
      expect(await eventos("agendamento.execucao_manual")).toEqual([]);
    });

    it("chave geral e rotina em real, Organização só medindo: nada sai sozinho", async () => {
      const rotina = await criar();
      await liberar(rotina.id, rotina.versao);
      await stores[0].envios.definirConfiguracaoEnvio(org, { modo: "registrar" }, operador.id);
      relogio = as("09:00");
      expect((await a.tick()).status).toBe(200);
      // Direto no agendador, sem passar pela pergunta do tick.
      await a.runtime.cron.tick();
      expect(enviadas()).toEqual([]);
      expect((await eventos("cron.execucao")).filter((e) => e.ok === true && e.mensagens !== 0)).toEqual([]);
      // A mesma rotina sai com a Organização em `aplicar`: é isso que faz a diferença.
      await stores[0].envios.definirConfiguracaoEnvio(org, { modo: "aplicar" }, operador.id);
      relogio = as("09:00", 2);
      await a.tick();
      expect(enviadas()).toHaveLength(1);
    });

    it("dado sensível no texto não vai a grupo: a prévia avisa, o clique e o relógio explicam", async () => {
      const rotina = await criar();
      responderModelo = async () => `${TEXTO} Contato: 65999990000.`;
      expect((await a.pedir("POST", `/${rotina.id}/previa`)).corpo).toMatchObject({ ok: true, avisos: [expect.stringContaining("dado sensível")] });
      expect((await executar(a, rotina.id)).corpo).toMatchObject({ ok: false, erro: expect.stringContaining("dado sensível") });
      await liberar(rotina.id, (await atual(rotina.id)).versao);
      relogio = as("09:00", 2);
      expect((await a.tick()).corpo).toMatchObject({ falhas: 1 });
      expect(enviadas()).toEqual([]);
    });

    it("a mensagem entregue entra uma vez na conversa, com a rotina e o agente; a que falhou, não", async () => {
      const rotina = await criar();
      await liberar(rotina.id, rotina.versao);
      relogio = as("09:00");
      vi.spyOn(a.driver, "sendMessage").mockRejectedValueOnce(new Error("tempo esgotado"));
      expect((await a.tick()).corpo).toMatchObject({ falhas: 1 });
      expect((await stores[0].listWhatsappConversas(org)).conversas).toEqual([]);
      relogio = as("09:10");
      expect((await executar(a, rotina.id)).corpo).toMatchObject({ ok: true, texto: TEXTO });
      const { conversas } = await stores[0].listWhatsappConversas(org);
      expect(conversas).toHaveLength(1);
      const gravada = await stores[0].getWhatsappConversa(org, conversas[0]!.id);
      expect(gravada!.mensagens).toMatchObject([{ direcao: "outbound_rotina", texto: TEXTO, agenteId: "fazenda-campo-rotina" }]);
    });

    it("clique com a tela desatualizada: 409, nada sai e a recusa fica na auditoria", async () => {
      const rotina = await criar();
      await stores[0].updateAgendamento(org, rotina.id, { payload: { prompt: "outro texto" } });
      expect((await executar(a, rotina.id, rotina.versao)).status).toBe(409);
      expect((await a.pedir("POST", `/${rotina.id}/executar`, {})).status).toBe(400);
      expect(enviadas()).toEqual([]);
      expect(await eventos("agendamento.execucao_manual_recusada")).toMatchObject([{ motivo: "desatualizada" }]);
      expect((await executar(a, rotina.id)).status).toBe(200);
      expect(enviadas()).toHaveLength(1);
    });

    it("área do agente trocada entre a reserva e o disparo: nada sai", async () => {
      const rotina = await criar();
      await liberar(rotina.id, rotina.versao);
      relogio = as("09:00");
      const original = a.runtime.agentManager.getDefinition.bind(a.runtime.agentManager);
      const reservar = stores[0].reservarExecucaoRotina.bind(stores[0]);
      vi.spyOn(stores[0], "reservarExecucaoRotina").mockImplementation(async (...args) => {
        const r = await reservar(...args);
        vi.spyOn(a.runtime.agentManager, "getDefinition").mockImplementation(async (...alvo) => {
          const def = await original(...alvo);
          return def && ({ ...def, parentDirectorId: "dir-financeiro" } as typeof def);
        });
        return r;
      });
      expect((await a.tick()).corpo).toMatchObject({ devidas: 1, executadas: 0, falhas: 1 });
      expect(enviadas()).toEqual([]);
      expect(await eventos("cron.execucao")).toMatchObject([{ ok: false, envios: 0, erro: expect.stringContaining("área do agente mudou") }]);
    });

    it.each([["muda", "dir-outra", false], ["não muda", null, true]])("clique: a área do agente %s entre a reserva e o destino", async (_caso, novaArea, sai) => {
      const { sessionId } = (await stores[0].listGruposWhatsapp(org))[0]!;
      const outro = await stores[0].registrarGrupoWhatsapp(org, { wahaGroupId: `1203636${randomInt(1e9, 9e9)}@g.us`, nome: "Outra área", sessionId, areas: ["dir-outra"] });
      const rotina = await criar();
      const manager = a.runtime.agentManager;
      const original = manager.getDefinition.bind(manager);
      const reservar = stores[0].reservarExecucaoRotina.bind(stores[0]);
      vi.spyOn(stores[0], "reservarExecucaoRotina").mockImplementation(async (...args) => {
        const r = await reservar(...args);
        vi.spyOn(manager, "getDefinition").mockImplementation(async (...alvo) => {
          const def = await original(...alvo);
          return def && novaArea ? ({ ...def, parentDirectorId: novaArea } as typeof def) : def;
        });
        return r;
      });
      const { corpo } = await executar(a, rotina.id);
      expect(corpo).toMatchObject(sai ? { ok: true } : { ok: false, erro: expect.stringContaining("área do agente mudou durante a execução") });
      expect(enviadas().map((m) => m.chatId)).toEqual(sai ? [chat] : []);
      expect(enviadas().map((m) => m.chatId)).not.toContain(outro.wahaGroupId);
    });

    it.each(["destino", "versão"])("ocorrência recusada por %s aparece na lista de Rotinas com o motivo; rodar depois limpa", async (causa) => {
      const rotina = await criar();
      await liberar(rotina.id, rotina.versao);
      expect(await atual(rotina.id)).not.toHaveProperty("ultimaOcorrencia");
      relogio = as("09:00");
      const reservar = stores[0].reservarExecucaoRotina.bind(stores[0]);
      const espiao = vi.spyOn(stores[0], "reservarExecucaoRotina").mockImplementation(async (id, rotinaId, input) => {
        if (causa === "versão") return reservar(id, rotinaId, { ...input, area: "dir-outra" });
        await stores[0].alterarModoEnvioAgendamento(org, rotinaId, "bloqueada", null);
        return { ok: false, motivo: "destino_invalido" };
      });
      await a.tick();
      expect(enviadas()).toEqual([]);
      expect((await atual(rotina.id)).ultimaOcorrencia).toMatchObject({
        em: as("09:00").toISOString(),
        origem: "automatica",
        situacao: "nao_executada",
        motivo: expect.stringContaining(causa === "destino" ? "não atende esta Organização" : "libere de novo"),
      });
      espiao.mockRestore();
      relogio = as("10:00");
      expect((await executar(a, rotina.id)).corpo).toMatchObject({ ok: true });
      expect((await atual(rotina.id)).ultimaOcorrencia).toMatchObject({ origem: "manual", situacao: "concluida" });
    });

    it("bloqueio feito pelo sistema aparece com o motivo", async () => {
      const rotina = await criar();
      await liberar(rotina.id, rotina.versao);
      relogio = as("08:30");
      await stores[0].updateGrupoWhatsapp(org, grupoId, { ativo: false });
      expect((await atual(rotina.id)).ultimaOcorrencia).toMatchObject({ situacao: "bloqueada", motivo: "O grupo que recebe esta rotina mudou." });
      // Revista e liberada de novo, o aviso sai.
      await stores[0].updateGrupoWhatsapp(org, grupoId, { ativo: true });
      expect((await liberar(rotina.id, (await atual(rotina.id)).versao)).status).toBe(200);
      expect(await atual(rotina.id)).not.toHaveProperty("ultimaOcorrencia");
    });

    it("no privado, telefone não aparece em log nem em evento de rotina, mesmo se o provedor o devolver no erro", async () => {
      const telefone = `5500${randomInt(1e8, 9e8)}`;
      const pessoa = await stores[0].createUsuario(org, { nome: "Pessoa de teste", telefoneWhatsapp: `+${telefone}` });
      // Quem recebe precisa do Nível que o agente exige.
      const papel = await stores[0].createPapel(org, { nome: "Gestão", nivelPermissao: 4 });
      await stores[0].atribuirPapel(org, pessoa.id, papel.id);
      const { sessionId } = (await stores[0].listGruposWhatsapp(org))[0]!;
      const rotina = await criar("0 9 * * *", { sessionId, chatId: `${telefone}@s.whatsapp.net` });
      const { versao, mensagens } = PreviaAgendamentoResponseSchema.parse((await a.pedir("POST", `/${rotina.id}/previa`)).corpo);
      expect(JSON.stringify(mensagens)).not.toContain(telefone);
      await liberar(rotina.id, versao);
      relogio = as("09:00");
      const envio = vi.spyOn(a.driver, "sendMessage").mockRejectedValueOnce(new Error(`recusado: ${telefone}@s.whatsapp.net`));
      expect((await a.tick()).corpo).toMatchObject({ falhas: 1 });
      expect(envio).toHaveBeenCalledOnce();
      relogio = as("09:00", 2);
      expect((await a.tick()).corpo).toMatchObject({ executadas: 1 });
      expect(enviadas()).toHaveLength(1);
      const deRotina = (await stores[0].listAuditLogs(org, { limit: 500 })).filter((l) => /^(rotina|cron|agendamento)\./.test(l.eventType));
      expect(deRotina.length).toBeGreaterThan(0);
      expect(JSON.stringify(deRotina)).not.toContain(telefone.slice(4));
      expect(logs.length).toBeGreaterThan(0);
      expect(logs.join("\n")).not.toContain(telefone.slice(4));
    });

    it("rotina que muda entre a listagem e a reserva: a tentativa fica explicada", async () => {
      const rotina = await criar();
      await liberar(rotina.id, rotina.versao);
      relogio = as("09:00");
      const reservar = stores[0].reservarExecucaoRotina.bind(stores[0]);
      vi.spyOn(stores[0], "reservarExecucaoRotina").mockImplementation(async (...args) => {
        await stores[1].alterarModoEnvioAgendamento(org, rotina.id, "bloqueada", null);
        return reservar(...args);
      });
      await a.tick();
      expect(enviadas()).toEqual([]);
      expect(await eventos("rotina.nao_executada")).toMatchObject([{ agendamentoId: rotina.id, motivo: "bloqueada" }]);
    });

    it("a faixa das 7h às 19h segue o fuso da Organização", async () => {
      await stores[0].updateOrganizacao(org, { parametrosMetodologia: { fusoHorario: "America/Manaus" } });
      // 7h30 em São Paulo são 6h30 em Manaus; 18h30 são 17h30.
      const cedo = await criar("30 7 * * *");
      expect((await liberar(cedo.id, (await atual(cedo.id)).versao)).status).toBe(400);
      const tarde = await criar("30 18 * * *");
      expect((await liberar(tarde.id, (await atual(tarde.id)).versao)).status).toBe(200);
      relogio = as("19:05");
      expect((await a.tick()).corpo).toMatchObject({ executadas: 1 });
      expect(enviadas()).toHaveLength(1);
    });

    it("execução que cruza as 19h não envia: a mensagem fica guardada para a manhã", async () => {
      const rotina = await criar("15 18 * * *");
      await liberar(rotina.id, rotina.versao);
      relogio = as("18:58");
      responderModelo = async () => {
        relogio = as("19:00");
        return TEXTO;
      };
      expect((await a.tick()).corpo).toMatchObject({ devidas: 1, executadas: 1, falhas: 0 });
      expect(enviadas()).toEqual([]);
      expect(await eventos("cron.execucao")).toMatchObject([{ ok: true, mensagens: 0 }]);
      expect(await stores[0].envios.listarEnvios(org)).toMatchObject([{ classe: "rotina", motivo: "fora_do_horario", adiadoAte: as("07:00", 2) }]);
    });

    it("bloqueada enquanto o agente escreve: nada sai e a auditoria diz por quê", async () => {
      const rotina = await criar();
      await liberar(rotina.id, rotina.versao);
      relogio = as("09:00");
      responderModelo = async () => {
        await stores[1].alterarModoEnvioAgendamento(org, rotina.id, "bloqueada", null);
        return TEXTO;
      };
      expect((await a.tick()).corpo).toMatchObject({ devidas: 1, executadas: 0, falhas: 1 });
      expect(enviadas()).toEqual([]);
      expect(await eventos("cron.execucao")).toMatchObject([{ ok: false, erro: expect.stringContaining("O envio parou") }]);
    });

    it("provedor que falha não recebe segunda tentativa, nem no ciclo seguinte", async () => {
      const rotina = await criar();
      await liberar(rotina.id, rotina.versao);
      relogio = as("09:00");
      const enviar = vi.spyOn(a.driver, "sendMessage").mockRejectedValue(new Error(`tempo esgotado para ${chat}`));
      expect((await a.tick()).corpo).toMatchObject({ executadas: 0, falhas: 1 });
      relogio = as("09:15");
      expect((await a.tick()).corpo).toMatchObject({ devidas: 0 });
      expect(enviar).toHaveBeenCalledOnce();
      expect(JSON.stringify(await eventos("cron.execucao"))).not.toContain(chat.slice(0, 10));
    });

    it("queda depois que a mensagem saiu: ninguém envia de novo e a auditoria conta o envio", async () => {
      const rotina = await criar();
      await liberar(rotina.id, rotina.versao);
      relogio = as("09:00");
      const original = a.driver.sendMessage.bind(a.driver);
      const saiu = new Promise<void>((avisar) => {
        vi.spyOn(a.driver, "sendMessage").mockImplementation(async (m) => {
          await original(m);
          avisar();
          return new Promise<never>(() => {});
        });
      });
      void a.tick();
      await saiu;
      relogio = as("09:15");
      expect((await b.tick()).corpo).toMatchObject({ devidas: 0 });
      relogio = as("09:30");
      expect((await b.tick()).corpo).toMatchObject({ devidas: 0 });
      expect(enviadas()).toHaveLength(1);
      expect(await eventos("rotina.interrompida")).toMatchObject([{ agendamentoId: rotina.id, envios: 1 }]);
    });

    it("erro em uma rotina não segura a outra", async () => {
      const { sessionId } = (await stores[0].listGruposWhatsapp(org))[0]!;
      const pausado = await stores[0].registrarGrupoWhatsapp(org, { wahaGroupId: `1203632${randomInt(1e9, 9e9)}@g.us`, nome: "Pausado", sessionId, ativo: false });
      const semDestino = { destino: { tipo: "grupo", grupoId: pausado.id } };
      const [ruim, boa] = [await criar("0 9 * * *", semDestino), await criar("5 9 * * *")];
      await liberar(ruim.id, ruim.versao);
      await liberar(boa.id, boa.versao);
      relogio = as("09:10");
      expect((await a.tick()).corpo).toMatchObject({ devidas: 2, executadas: 1, falhas: 1 });
      expect(await eventos("cron.execucao")).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ agendamentoId: ruim.id, ok: false }),
          expect.objectContaining({ agendamentoId: boa.id, ok: true }),
        ]),
      );
      expect(enviadas()).toHaveLength(1);
    });

    it("liberar pede a versão e um horário entre 7h00 e 18h15", async () => {
      const rotina = await criar();
      expect((await a.pedir("PUT", `/${rotina.id}/modo-envio`, { modoEnvio: "real" })).status).toBe(400);
      for (const [cronExpr, status] of [["59 6 * * *", 400], ["0 7 * * *", 200], ["15 18 * * *", 200], ["16 18 * * *", 400]] as const) {
        const r = await criar(cronExpr);
        expect((await liberar(r.id, r.versao)).status, cronExpr).toBe(status);
      }
      // Bloquear nunca depende de versão.
      expect((await a.pedir("PUT", `/${rotina.id}/modo-envio`, { modoEnvio: "bloqueada" })).status).toBe(200);
    });

    it("liberada só para simulação: o disparo percorre o caminho todo e nada sai", async () => {
      const rotina = await criar();
      await liberar(rotina.id, rotina.versao, "simulacao");
      relogio = as("09:00");
      expect((await a.tick()).corpo).toMatchObject({ devidas: 1, executadas: 1 });
      expect(enviadas()).toEqual([]);
      const [evento] = await eventos("rotina.simulada");
      expect(evento).toMatchObject({ origem: "automatica", ok: true, mensagens: 1, caracteres: TEXTO.length });
      expect(JSON.stringify(evento)).not.toContain(TEXTO);
      expect(await eventos("cron.execucao")).toEqual([]);
    });

    it("o tick só sobe o runtime quando há rotina para agora", async () => {
      const rotina = await criar();
      expect((await a.tick()).corpo).toMatchObject({ ok: true, devidas: 0 });
      await liberar(rotina.id, rotina.versao);
      relogio = as("08:45");
      await a.tick();
      expect((await a.tick("outro-segredo-qualquer")).status).toBe(401);
      expect(a.subidas()).toBe(0);
      relogio = as("09:00");
      await a.tick();
      expect(a.subidas()).toBe(1);
    });
  });
}

contrato("memória", async () => {
  const store = new InMemoryGovernanceStore({ vaultKey: KEY, now, cadastroInicial: true });
  return [store, store];
});

type PoolPg = { connect(): Promise<{ release(): void }>; end(): Promise<void> };
const abertos: PostgresGovernanceStore[] = [];
contrato(
  "Postgres real",
  async () => {
    const { Pool } = createRequire(import.meta.url)("pg") as { Pool: new (o: { connectionString?: string }) => PoolPg };
    const pool = new Pool({ connectionString: PG_URL });
    const cliente = await pool.connect();
    try {
      await runMigrations(cliente as unknown as Parameters<typeof runMigrations>[0]);
    } finally {
      cliente.release();
      await pool.end();
    }
    // Um pool por instância, como em dois processos.
    const nova = () => new PostgresGovernanceStore({ connectionString: PG_URL!, vaultKey: KEY, now, cadastroInicial: true });
    abertos.push(nova(), nova());
    return [abertos[0]!, abertos[1]!];
  },
  !PG_URL,
);
afterAll(async () => {
  await Promise.all(abertos.map((s) => s.close()));
});
