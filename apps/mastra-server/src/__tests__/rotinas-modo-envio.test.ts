/** Trava geral das rotinas (ADR-0024 §2, SAA-212): modo efetivo, variável e follow-up. */
import { randomBytes } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { InMemoryGovernanceStore } from "@maxima/governance-db";
import { loadConfig } from "../config.js";
import { createFollowUpWorkflow } from "../scheduler/cron-dispatcher.js";
import type { ResultadoDoPorteiro } from "../porteiro/porta.js";
import { modoEfetivo } from "../scheduler/modo-envio.js";
import { portaDeTeste } from "./cobranca-porta.js";

const nivelDoAgente = async () => 0;

describe("modoEfetivo = o menor entre variável, rotina e Organização", () => {
  it.each([
    ["desligado", "real", true, "desligado"],
    ["simulacao", "real", true, "simulacao"],
    ["real", "bloqueada", true, "desligado"],
    ["real", "simulacao", true, "simulacao"],
    ["real", "real", true, "real"],
    // C5: sem o porteiro da Organização em `aplicar`, `real` é recusado.
    ["real", "real", false, "simulacao"],
    ["real", null, false, "simulacao"],
    ["real", null, true, "real"],
    ["real", "ligada" as never, true, "desligado"],
  ] as const)("geral=%s rotina=%s porteiroAplicando=%s → %s", (geral, rotina, porteiroAplicando, esperado) => {
    expect(modoEfetivo({ geral, rotina, porteiroAplicando })).toBe(esperado);
  });
});

describe("MAXIMA_ROTINAS_MODO", () => {
  const env = { NODE_ENV: "test", MASTRA_ADMIN_API_TOKEN: "t", CREDENTIALS_ENCRYPTION_KEY: randomBytes(32).toString("hex") };
  it.each([
    [undefined, "desligado"],
    ["", "desligado"],
    ["ligado", "desligado"],
    ["REAL", "desligado"],
    ["simulacao", "simulacao"],
    ["real", "real"],
  ])("%s → %s", (valor, esperado) => {
    expect(loadConfig({ ...env, MAXIMA_ROTINAS_MODO: valor }).rotinasModo).toBe(esperado);
  });
});

describe("follow-up respeita a trava na hora de disparar (C4)", () => {
  it.each(["desligado", "simulacao", "real"] as const)("modo %s", async (modo) => {
    const store = new InMemoryGovernanceStore({ vaultKey: randomBytes(32).toString("hex") });
    const org = await store.createOrganizacao({ slug: "org-212", nome: "Org 212", tipo: "cliente" });
    await store.registrarSessaoWaha(org.id, { sessionName: "maxima-fazendas", riskProfile: "farm" });
    await store.createUsuario(org.id, { nome: "Pessoa Exemplo", telefoneWhatsapp: "5562999990000" });
    const agora = () => new Date("2099-12-17T12:00:00Z");
    const porta = await portaDeTeste(store, { agora });
    await store.envios.definirConfiguracaoEnvio(org.id, { modo: "aplicar" }, (await store.createUsuario(org.id, { nome: "Operadora", telefoneWhatsapp: "5500099990001" })).id);
    const modoEnvio = vi.fn(() => modo);
    const chatId = "5562999990000@c.us";
    const run = await createFollowUpWorkflow({ store, porteiro: porta.porteiro, nivelDoAgente, modoEnvio, now: agora }).createRun();
    const res = await run.start({
      inputData: { correlationId: "fu-212", organizationId: org.id, agentId: "fazenda-compras-cotacoes", sessionId: "maxima-fazendas", chatId, mensagem: "Lembrete.", followUpAt: new Date(Date.now() + 20).toISOString() },
    });
    const enviado = modo === "real";
    expect(modoEnvio).toHaveBeenCalledWith(org.id);
    expect(res.status === "success" && res.result.enviado).toBe(enviado);
    expect(porta.enviadas).toMatchObject(enviado ? [{ chatId, text: "Lembrete." }] : []);
    if (enviado) expect(porta.pedidos).toMatchObject([{ classe: "follow_up", origem: "follow_up:fazenda-compras-cotacoes", chaveIdempotencia: "follow_up:fu-212" }]);
    const bloqueio = await store.listAuditLogs(org.id, { eventType: "follow_up.bloqueado" });
    expect(bloqueio.map((l) => l.payload)).toEqual(enviado ? [] : [{ chatId: "***0000", modo }]);
  });
});

describe("follow-up confere o número e a conversa na hora de disparar", () => {
  it.each([
    ["número da Organização e pessoa dela", "numero-a", "5562999990000@c.us", true],
    ["Número da Máxima e grupo dela", "numero-interno", "1203630001@g.us", true],
    ["número de outra Organização", "numero-b", "5562999990000@c.us", false],
    ["número não registrado", "numero-x", "5562999990000@c.us", false],
    ["pessoa de outra Organização", "numero-a", "5562999991111@c.us", false],
    ["grupo de outra Organização", "numero-a", "1203630002@g.us", false],
  ])("%s", async (_caso, sessionId, chatId, sai) => {
    const store = new InMemoryGovernanceStore({ vaultKey: randomBytes(32).toString("hex") });
    const interna = await store.createOrganizacao({ slug: "interna", nome: "Interna", tipo: "interna" });
    const org = await store.createOrganizacao({ slug: "org-a", nome: "Org A", tipo: "cliente" });
    const outra = await store.createOrganizacao({ slug: "org-b", nome: "Org B", tipo: "cliente" });
    for (const [id, sessionName] of [[interna.id, "numero-interno"], [org.id, "numero-a"], [outra.id, "numero-b"]] as const) {
      await store.registrarSessaoWaha(id, { sessionName, riskProfile: "farm" });
    }
    await store.createUsuario(org.id, { nome: "Pessoa A", telefoneWhatsapp: "5562999990000" });
    await store.createUsuario(outra.id, { nome: "Pessoa B", telefoneWhatsapp: "5562999991111" });
    await store.registrarGrupoWhatsapp(org.id, { wahaGroupId: "1203630001@g.us", nome: "Grupo A", sessionId: "numero-interno", todasAreas: true });
    await store.registrarGrupoWhatsapp(outra.id, { wahaGroupId: "1203630002@g.us", nome: "Grupo B", sessionId: "numero-b", todasAreas: true });
    const enviar = vi.fn(async (): Promise<ResultadoDoPorteiro> => ({ tipo: "enviado", envioId: "e1", sessao: "numero-interno", providerMessageId: null }));
    const run = await createFollowUpWorkflow({ store, porteiro: { enviar }, nivelDoAgente, modoEnvio: () => "real", now: () => new Date("2099-12-17T12:00:00Z") }).createRun();
    const res = await run.start({
      inputData: { correlationId: "fu-r3", organizationId: org.id, agentId: "fazenda-compras-cotacoes", sessionId, chatId, mensagem: "Lembrete.", followUpAt: new Date(Date.now() + 20).toISOString() },
    });
    expect(res.status === "success" && res.result.enviado).toBe(sai);
    expect(enviar).toHaveBeenCalledTimes(sai ? 1 : 0);
    const bloqueio = (await store.listAuditLogs(org.id, { eventType: "follow_up.bloqueado" })).map((l) => l.payload);
    expect(bloqueio).toEqual(sai ? [] : [{ chatId: expect.stringMatching(/\*\*\*/), modo: "real", motivo: "destino_invalido" }]);
  });
});

it("follow-up liberado não sai fora das 7h às 19h da Organização", async () => {
  const store = new InMemoryGovernanceStore({ vaultKey: randomBytes(32).toString("hex") });
  const org = await store.createOrganizacao({ slug: "org-264", nome: "Org 264", tipo: "cliente" });
  const enviar = vi.fn();
  // 19h00 em São Paulo.
  const run = await createFollowUpWorkflow({ store, porteiro: { enviar }, nivelDoAgente, modoEnvio: () => "real", now: () => new Date("2099-12-17T22:00:00Z") }).createRun();
  await run.start({
    inputData: { correlationId: "fu-264", organizationId: org.id, agentId: "fazenda-compras-cotacoes", sessionId: "maxima-fazendas", chatId: "5562999990000@c.us", mensagem: "Lembrete.", followUpAt: new Date(Date.now() + 20).toISOString() },
  });
  expect(enviar).not.toHaveBeenCalled();
  expect(await store.listAuditLogs(org.id, { eventType: "follow_up.bloqueado" })).toMatchObject([{ payload: { modo: "real", foraDaFaixa: true } }]);
});

it.each([
  [{ tipo: "bloqueado", envioId: null, motivo: "pessoa_pediu_parar" }, "follow_up.bloqueado", "pessoa_pediu_parar"],
  [{ tipo: "registrado", envioId: "e1" }, "follow_up.bloqueado", "registrado"],
  [{ tipo: "incerto", envioId: "e1" }, "follow_up.bloqueado", "incerto"],
  [{ tipo: "adiado", envioId: "e1", ate: new Date("2099-12-18T10:00:00Z"), motivo: "fora_do_horario" }, "follow_up.adiado", "fora_do_horario"],
] satisfies [ResultadoDoPorteiro, string, string][])("follow-up que não saiu agora fica explicado: %o", async (resultado, eventType, motivo) => {
  const store = new InMemoryGovernanceStore({ vaultKey: randomBytes(32).toString("hex") });
  const org = await store.createOrganizacao({ slug: "org-257", nome: "Org 257", tipo: "cliente" });
  await store.registrarSessaoWaha(org.id, { sessionName: "numero-a", riskProfile: "farm" });
  const pessoa = await store.createUsuario(org.id, { nome: "Pessoa Exemplo", telefoneWhatsapp: "5500099990000" });
  const enviar = vi.fn(async (_pedido: unknown): Promise<ResultadoDoPorteiro> => resultado);
  const run = await createFollowUpWorkflow({ store, porteiro: { enviar }, nivelDoAgente: async () => 3, modoEnvio: () => "real", now: () => new Date("2099-12-17T12:00:00Z") }).createRun();
  const res = await run.start({
    inputData: { correlationId: "fu-257", organizationId: org.id, agentId: "fazenda-compras-cotacoes", sessionId: "numero-a", chatId: "5500099990000@c.us", mensagem: "Fale com 5500088887777.", followUpAt: new Date(Date.now() + 20).toISOString() },
  });
  expect(res.status === "success" && res.result.enviado).toBe(false);
  expect(enviar.mock.calls).toMatchObject([[{ destino: { tipo: "pessoa", usuarioId: pessoa.id }, nivelMinimo: 3, sensivel: true }]]);
  expect(await store.listAuditLogs(org.id, { eventType })).toMatchObject([{ payload: { chatId: "***0000", motivo } }]);
});
