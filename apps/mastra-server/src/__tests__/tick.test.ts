/** `GET /internal/agendador/tick` (ADR-0024): quem pode chamar, o que responde e quando sobe o runtime. */
import { randomBytes } from "node:crypto";
import { InMemoryGovernanceStore } from "@maxima/governance-db";
import { describe, expect, it, vi } from "vitest";
import { CronDispatcher } from "../scheduler/cron-dispatcher.js";
import type { RotinasModo } from "../scheduler/modo-envio.js";
import { criarTickHandler, ROTA_TICK } from "../scheduler/tick.js";

const SEGREDO = "segredo-do-agendador-de-teste";
const TELEFONE = "5565999990000";

function montar({ segredo = SEGREDO as string | undefined, modo = "real" as RotinasModo } = {}) {
  const base = new InMemoryGovernanceStore({ vaultKey: randomBytes(32).toString("hex"), now: () => new Date("2099-12-17T10:00:00Z") });
  const logs: string[] = [];
  const config = vi.fn(() => ({ rotinasModo: modo, databaseUrl: undefined, encryptionKey: "x" }));
  const store = vi.fn(() => base);
  const tick = vi.fn(async () => []);
  const runtime = vi.fn(async () => ({ cron: { tick } }));
  const handler = criarTickHandler({
    segredo: () => segredo,
    config,
    store,
    runtime,
    now: () => new Date("2099-12-17T12:05:00Z"),
    log: (linha) => logs.push(linha),
  });
  const chamar = async (authorization?: string) => {
    const res = await handler(new Request(`https://max.test${ROTA_TICK}`, { headers: authorization ? { authorization } : {} }));
    return { status: res.status, cache: res.headers.get("cache-control"), corpo: (await res.json()) as Record<string, unknown> };
  };
  return { base, logs, config, store, runtime, tick, chamar };
}

async function rotinaDevida(base: InMemoryGovernanceStore, slug = "org-tick") {
  const org = await base.createOrganizacao({ slug, nome: slug, tipo: "cliente" });
  const ag = await base.createAgendamento(org.id, { agentId: "fazenda-campo-rotina", cronExpr: "0 9 * * *" });
  await base.alterarModoEnvioAgendamento(org.id, ag.id, "real", null);
  return org.id;
}

describe("tick do agendador", () => {
  it.each([[undefined], [""], ["   "], ["curto"]])("sem CRON_SECRET que preste (%j): 503, sem ler configuração", async (segredo) => {
    const t = montar({ segredo });
    // Com `undefined`, o padrão do parâmetro entraria: cobre o caso ausente de verdade.
    const handler = criarTickHandler({ segredo: () => segredo, config: t.config, store: t.store, runtime: t.runtime });
    const res = await handler(new Request(`https://max.test${ROTA_TICK}`, { headers: { authorization: `Bearer ${segredo ?? ""}` } }));
    expect(res.status).toBe(503);
    expect(t.config).not.toHaveBeenCalled();
  });

  it.each([[undefined], ["Bearer "], [SEGREDO], [`Bearer ${SEGREDO}x`], [`Bearer ${SEGREDO.slice(1)}`]])("autorização %j: 401, sem tocar no banco", async (autorizacao) => {
    const t = montar();
    expect(await t.chamar(autorizacao)).toMatchObject({ status: 401, cache: "no-store" });
    expect(t.config).not.toHaveBeenCalled();
    expect(t.store).not.toHaveBeenCalled();
  });

  it("trava geral desligada: 200, sem runtime, mesmo com rotina na hora", async () => {
    const t = montar({ modo: "desligado" });
    await rotinaDevida(t.base);
    expect(await t.chamar(`Bearer ${SEGREDO}`)).toMatchObject({ status: 200, corpo: { modo: "desligado", devidas: 0 } });
    expect(t.runtime).not.toHaveBeenCalled();
  });

  it("trava geral desligada: o clique que caiu no meio vira interrompido no ciclo seguinte", async () => {
    const t = montar({ modo: "desligado" });
    const org = await rotinaDevida(t.base);
    const [ag] = await t.base.listAgendamentos(org);
    const agora = new Date("2099-12-17T11:50:00Z");
    await t.base.reservarExecucaoRotina(org, ag!.id, { origem: "manual", modo: "real", previstaEm: null, correlationId: "clique", agora, pedidoEm: agora });
    await t.chamar(`Bearer ${SEGREDO}`);
    expect(await t.base.listAuditLogs(org, { eventType: "rotina.interrompida" })).toMatchObject([{ payload: { agendamentoId: ag!.id, origem: "manual" } }]);
    expect(t.runtime).not.toHaveBeenCalled();
  });

  it("nada para agora: responde sem subir o runtime e registra a duração", async () => {
    const t = montar();
    await t.base.createOrganizacao({ slug: "org-vazia", nome: "Vazia", tipo: "cliente" });
    expect(await t.chamar(`Bearer ${SEGREDO}`)).toMatchObject({ status: 200, corpo: { ok: true, devidas: 0, executadas: 0, falhas: 0 } });
    expect(t.runtime).not.toHaveBeenCalled();
    expect(t.logs).toHaveLength(1);
    expect(JSON.parse(t.logs[0]!.replace("[agendador] ", ""))).toMatchObject({ devidas: 0, instanciaNova: true, duracaoMs: expect.any(Number) });
  });

  it("rotina na hora: sobe o runtime uma vez", async () => {
    const t = montar();
    await rotinaDevida(t.base);
    expect((await t.chamar(`Bearer ${SEGREDO}`)).corpo).toMatchObject({ devidas: 1 });
    expect(t.tick).toHaveBeenCalledOnce();
  });

  it("Organização desativada não dispara", async () => {
    const t = montar();
    await t.base.updateOrganizacao(await rotinaDevida(t.base), { ativa: false });
    expect((await t.chamar(`Bearer ${SEGREDO}`)).corpo).toMatchObject({ devidas: 0 });
  });

  it("uma Organização com erro no banco não esconde a rotina da outra, e o log não leva telefone", async () => {
    const t = montar();
    const quebrada = await rotinaDevida(t.base, "org-quebrada");
    await rotinaDevida(t.base, "org-boa");
    const listar = t.base.listAgendamentos.bind(t.base);
    vi.spyOn(t.base, "listAgendamentos").mockImplementation(async (id, opcoes) => {
      if (id === quebrada) throw new Error(`conexão caiu para ${TELEFONE}@c.us`);
      return listar(id, opcoes);
    });
    expect((await t.chamar(`Bearer ${SEGREDO}`)).corpo).toMatchObject({ ok: false, devidas: 1, falhas: 1 });
    expect(t.tick).toHaveBeenCalledOnce();
    expect(t.logs.join("\n")).toContain("conexão caiu");
    expect(t.logs.join("\n")).not.toContain(TELEFONE);
  });

  it.each(["desligado", "real"] as const)("modo %s: movimenta o banco uma vez por ciclo, mesmo sem rotina", async (modo) => {
    const t = montar({ modo });
    await t.base.createOrganizacao({ slug: "org-a", nome: "Org A", tipo: "cliente" });
    await t.base.createOrganizacao({ slug: "org-b", nome: "Org B", tipo: "cliente" });
    const ping = vi.spyOn(t.base, "pingBanco");
    expect((await t.chamar(`Bearer ${SEGREDO}`)).corpo).toMatchObject({ ok: true, falhas: 0 });
    expect(ping).toHaveBeenCalledOnce();
  });

  it("ping que falha aparece na contagem e não segura a rotina", async () => {
    const t = montar();
    await rotinaDevida(t.base);
    vi.spyOn(t.base, "pingBanco").mockRejectedValue(new Error("banco fora"));
    expect((await t.chamar(`Bearer ${SEGREDO}`)).corpo).toMatchObject({ ok: false, devidas: 1, falhas: 1 });
    expect(t.tick).toHaveBeenCalledOnce();
  });

  it("falha geral: 500 sem detalhe na resposta", async () => {
    const t = montar();
    vi.spyOn(t.base, "listAllOrganizacoes").mockRejectedValue(new Error(`segredo ${TELEFONE}`));
    const res = await t.chamar(`Bearer ${SEGREDO}`);
    expect(res).toMatchObject({ status: 500, corpo: { erro: "O ciclo do agendador falhou." } });
    expect(t.logs.join("\n")).not.toContain(TELEFONE);
  });
});

describe("limite de tempo da função", () => {
  it("conta desde o pedido: o que a subida do runtime gastou sai do tempo de envio", async () => {
    let agora = Date.parse("2099-12-17T12:05:00Z");
    const now = () => new Date(agora);
    const base = new InMemoryGovernanceStore({ vaultKey: randomBytes(32).toString("hex"), now: () => new Date("2099-12-17T10:00:00Z") });
    const orgs = [await rotinaDevida(base, "org-1"), await rotinaDevida(base, "org-2"), await rotinaDevida(base, "org-3")];
    const restante: number[] = [];
    const cron = new CronDispatcher({
      store: base,
      now,
      listOrganizationIds: () => orgs,
      modoEnvio: () => "real",
      limiteCicloMs: 180_000,
      limiteEnvioMs: 240_000,
      execute: async (job) => {
        restante.push(job.tempoRestanteMs!());
        agora += 80_000;
        restante.push(job.tempoRestanteMs!());
        return { text: "ok" };
      },
    });
    // 30 s já gastos: a terceira rotina começaria aos 190 s, depois do limite do ciclo.
    expect(await cron.tick(now(), 30_000)).toHaveLength(2);
    expect(restante).toEqual([210_000, 130_000, 130_000, 50_000]);
  });
});
