import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { type GovernanceStore, InMemoryGovernanceStore, PostgresGovernanceStore, runMigrations } from "@maxima/governance-db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { CronDispatcher } from "../scheduler/cron-dispatcher.js";

const KEY = "0123456789abcdef".repeat(4);
const PG_URL = process.env.GOVERNANCE_DB_TEST_URL;

/** Só libera quando as `n` instâncias chegaram: todas já leram o agendamento e nenhuma reivindicou. */
function barreira(n: number) {
  let chegaram = 0;
  let liberar = () => {};
  let espera = new Promise<void>((r) => (liberar = r));
  return async () => {
    const minha = espera;
    if (++chegaram === n) {
      liberar();
      chegaram = 0;
      espera = new Promise<void>((r) => (liberar = r));
    }
    await minha;
  };
}

function contrato(nome: string, criarInstancias: () => Promise<[GovernanceStore, GovernanceStore]>, pular = false) {
  describe.skipIf(pular)(`SAA-97 · duas instâncias do agendador — ${nome}`, { timeout: 60_000 }, () => {
    let instancias: [GovernanceStore, GovernanceStore];
    beforeAll(async () => {
      instancias = await criarInstancias();
    }, 60_000);

    it("no mesmo minuto só uma executa; no minuto seguinte volta a disparar uma vez", async () => {
      const [storeA] = instancias;
      const sufixo = randomUUID().slice(0, 8);
      const org = await storeA.createOrganizacao({ slug: `saa97-${sufixo}`, nome: `SAA-97 ${sufixo}`, tipo: "cliente" });
      const ag = await storeA.createAgendamento(org.id, { agentId: "fazenda-recria-suplementacao", cronExpr: "* * * * *" });
      await storeA.alterarModoEnvioAgendamento(org.id, ag.id, "real", null);
      const execucoes: string[] = [];
      const chegar = barreira(2);
      const [a, b] = instancias.map(
        (store, i) =>
          new CronDispatcher({
            store,
            listOrganizationIds: () => [org.id],
            modoEnvio: () => "real",
            // Roda entre a leitura do agendamento e a reivindicação.
            resolveDefinition: async () => {
              await chegar();
              return undefined;
            },
            execute: async (job) => {
              execucoes.push(`${job.agendamento.id}@${job.firedAt.toISOString().slice(0, 16)}`);
              return { text: `instância ${i}` };
            },
          }),
      ) as [CronDispatcher, CronDispatcher];

      const minuto1 = await Promise.all([a.tick(new Date("2026-12-17T09:00:05Z")), b.tick(new Date("2026-12-17T09:00:40Z"))]);
      expect(execucoes).toEqual([`${ag.id}@2026-12-17T09:00`]);
      // A instância que perdeu pula sem erro e sem registrar execução.
      expect(minuto1.flat()).toMatchObject([{ agendamentoId: ag.id, ok: true }]);
      expect(await storeA.listAuditLogs(org.id, { eventType: "cron.execucao" })).toHaveLength(1);

      const minuto2 = await Promise.all([a.tick(new Date("2026-12-17T09:01:00Z")), b.tick(new Date("2026-12-17T09:01:00Z"))]);
      expect(execucoes).toEqual([`${ag.id}@2026-12-17T09:00`, `${ag.id}@2026-12-17T09:01`]);
      expect(minuto2.flat()).toHaveLength(1);
    });

    it("erro de banco na reivindicação: nada executa e nenhuma execução é registrada (SAA-204)", async () => {
      const [store] = instancias;
      const sufixo = randomUUID().slice(0, 8);
      const org = await store.createOrganizacao({ slug: `saa204-${sufixo}`, nome: `SAA-204 ${sufixo}`, tipo: "cliente" });
      const ag = await store.createAgendamento(org.id, { agentId: "fazenda-recria-suplementacao", cronExpr: "* * * * *" });
      await store.alterarModoEnvioAgendamento(org.id, ag.id, "real", null);
      const execute = vi.fn(async () => ({ text: "não deveria executar" }));
      const reivindicar = vi.spyOn(store, "reivindicarExecucaoAgendamento").mockRejectedValueOnce(new Error("banco indisponível"));
      const dispatcher = new CronDispatcher({ store, listOrganizationIds: () => [org.id], modoEnvio: () => "real", execute });

      await dispatcher.tick(new Date("2026-12-17T09:00:05Z")).catch(() => undefined);
      expect(reivindicar).toHaveBeenCalledOnce();
      reivindicar.mockRestore();
      expect(execute).not.toHaveBeenCalled();
      expect(await store.listAuditLogs(org.id, { eventType: "cron.execucao" })).toEqual([]);
    });

    it.each(["bloqueada", "simulacao"] as const)("rotina passa a %s entre a listagem e a reivindicação: nada executa (SAA-226)", async (modo) => {
      const [store, outra] = instancias;
      const sufixo = randomUUID().slice(0, 8);
      const org = await store.createOrganizacao({ slug: `saa226-${sufixo}`, nome: `SAA-226 ${sufixo}`, tipo: "cliente" });
      const ag = await store.createAgendamento(org.id, { agentId: "fazenda-recria-suplementacao", cronExpr: "* * * * *" });
      await store.alterarModoEnvioAgendamento(org.id, ag.id, "real", null);
      const execute = vi.fn(async () => ({ text: "não deveria executar" }));
      const resolveDefinition = vi.fn(async () => {
        await outra.alterarModoEnvioAgendamento(org.id, ag.id, modo, null);
        return undefined;
      });
      const dispatcher = new CronDispatcher({ store, listOrganizationIds: () => [org.id], modoEnvio: (a) => (a.modoEnvio === "real" ? "real" : "desligado"), resolveDefinition, execute });

      expect(await dispatcher.tick(new Date("2026-12-17T09:00:05Z"))).toEqual([]);
      expect(resolveDefinition).toHaveBeenCalledOnce();
      expect(execute).not.toHaveBeenCalled();
      expect((await store.getAgendamento(org.id, ag.id))?.ultimaExecucaoEm).toBeNull();
    });
  });
}

contrato("memória", async () => {
  const store = new InMemoryGovernanceStore({ vaultKey: KEY });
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
    // Um pool de conexões por instância, como em dois processos.
    const nova = () => new PostgresGovernanceStore({ connectionString: PG_URL!, vaultKey: KEY });
    abertos.push(nova(), nova());
    return [abertos[0]!, abertos[1]!];
  },
  !PG_URL,
);
afterAll(async () => {
  await Promise.all(abertos.map((s) => s.close()));
});
