/** PROVA QA (SAA-226), NÃO MERGEAR. A rota de verdade, em memória e sobre o Postgres 16 do CI. */
import { randomBytes, randomInt, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { InMemoryChannelDriver, InMemoryMessageQueue } from "@maxima/channel-whatsapp";
import { type GovernanceStore, InMemoryGovernanceStore, PostgresGovernanceStore, runMigrations } from "@maxima/governance-db";
import { ToolRegistry } from "@maxima/tool-registry";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../app.js";
import { createTestConfig } from "../config.js";
import { createScriptedModel } from "../models/scripted-model.js";
import { createMaximaRuntime, type MaximaRuntime } from "../runtime.js";

const PG_URL = process.env.GOVERNANCE_DB_TEST_URL;
const KEY = "0123456789abcdef".repeat(4);
const EVENTO = "agendamento.modo_alterado";
type PoolPg = { connect(): Promise<{ release(): void }>; end(): Promise<void> };

async function lojaPg(): Promise<PostgresGovernanceStore> {
  const { Pool } = createRequire(import.meta.url)("pg") as { Pool: new (o: { connectionString?: string }) => PoolPg };
  const pool = new Pool({ connectionString: PG_URL });
  const c = await pool.connect();
  try {
    await runMigrations(c as unknown as Parameters<typeof runMigrations>[0]);
  } finally {
    c.release();
    await pool.end();
  }
  const store = new PostgresGovernanceStore({ connectionString: PG_URL!, vaultKey: KEY });
  // Os dois runtimes dividem o store e cada `stop()` o fecha: fecha uma vez só.
  const fechar = store.close.bind(store);
  let fechado: Promise<void> | undefined;
  store.close = () => (fechado ??= fechar());
  return store;
}

function suite(nome: string, criar: () => Promise<GovernanceStore>, pular = false) {
  describe.skipIf(pular)(`QA SAA-226 HTTP · ${nome}`, { timeout: 60_000 }, () => {
    let store: GovernanceStore;
    let runtime: MaximaRuntime;
    let fila: InMemoryMessageQueue;
    let app: ReturnType<typeof createApp>;
    let appProducao: ReturnType<typeof createApp>;
    let runtimeProducao: MaximaRuntime;
    let orgA = "";
    let orgB = "";
    const logins = { n4: randomUUID(), n3: randomUUID(), carteira4: randomUUID(), carteira3: randomUUID(), fazendeiro4: randomUUID() };
    const ids: Record<string, string> = {};

    async function subir(env: "test" | "production") {
      const config = createTestConfig({ cronTickMs: 0, env, rotinasModo: "real" });
      const queue = new InMemoryMessageQueue();
      const modelo = createScriptedModel({ modelId: "anthropic/claude-scripted", respond: () => ({ text: "ok" }) });
      const rt = await createMaximaRuntime({
        config,
        store,
        modelResolver: {
          resolve: () => modelo.model,
          describe: ({ role }) => (role === "auditor" ? { modelId: "google/g", family: "google" } : { modelId: "anthropic/c", family: "anthropic" }),
        },
        toolRegistry: new ToolRegistry(),
        channel: { driver: new InMemoryChannelDriver({ sessions: config.waha.sessions }), queue },
        enableMemory: false,
        enableObservability: false,
        env: {},
      });
      return { rt, queue, app: createApp(rt) };
    }

    beforeAll(async () => {
      store = await criar();
      const s = randomBytes(5).toString("hex");
      const interna = await store.createOrganizacao({ slug: `qa226-int-${s}`, nome: "Equipe de teste", tipo: "interna" });
      orgA = (await store.createOrganizacao({ slug: `qa226-fa-${s}`, nome: "Fazenda de teste A", tipo: "cliente" })).id;
      orgB = (await store.createOrganizacao({ slug: `qa226-fb-${s}`, nome: "Fazenda de teste B", tipo: "cliente" })).id;
      const usuario = async (orgId: string, chave: keyof typeof logins, nivel: 2 | 3 | 4) => {
        const u = await store.createUsuario(orgId, { nome: `Teste ${chave}`, telefoneWhatsapp: `55119${randomInt(10_000_000, 99_999_999)}` });
        const p = await store.createPapel(orgId, { nome: `Papel ${chave}`, nivelPermissao: nivel });
        await store.atribuirPapel(orgId, u.id, p.id);
        await store.updateUsuario(orgId, u.id, { authUserId: logins[chave] });
        ids[chave] = u.id;
      };
      await usuario(interna.id, "n4", 4);
      await usuario(interna.id, "n3", 3);
      await usuario(interna.id, "carteira4", 2);
      await usuario(interna.id, "carteira3", 2);
      await usuario(orgA, "fazendeiro4", 4);
      await store.createCarteira(interna.id, { usuarioId: ids.carteira4!, targetOrganizationId: orgA, nivelPermissao: 4 });
      await store.createCarteira(interna.id, { usuarioId: ids.carteira3!, targetOrganizationId: orgA, nivelPermissao: 3 });
      const teste = await subir("test");
      ({ rt: runtime, queue: fila, app } = teste);
      const prod = await subir("production");
      ({ rt: runtimeProducao, app: appProducao } = prod);
    }, 60_000);
    afterAll(async () => {
      await runtime?.stop();
      await runtimeProducao?.stop();
    });

    const nova = () => store.createAgendamento(orgA, { agentId: "fazenda-campo-rotina", cronExpr: "* * * * *" });
    const chamar = async (metodo: string, caminho: string, corpo?: unknown, login?: string, alvo = app) => {
      const res = await alvo.request(`/api/admin/organizacoes/${caminho}`, {
        method: metodo,
        headers: { authorization: "Bearer test-admin-token", "content-type": "application/json", ...(login ? { "x-operator-id": login } : {}) },
        ...(corpo !== undefined ? { body: typeof corpo === "string" ? corpo : JSON.stringify(corpo) } : {}),
      });
      return { status: res.status, body: (await res.json().catch(() => null)) as Record<string, unknown> | null };
    };
    const mudar = (org: string, id: string, corpo: unknown, login?: string, alvo = app) =>
      chamar("PUT", `${org}/agendamentos/${id}/modo-envio`, corpo, login, alvo);
    const estado = async (id: string) => (await store.getAgendamento(orgA, id))!;
    const eventos = async (org: string, id: string) =>
      (await store.listAuditLogs(org, { eventType: EVENTO })).filter((e) => e.payload.agendamentoId === id);
    async function intacta(id: string) {
      expect(await estado(id)).toMatchObject({ modoEnvio: "bloqueada", modoAlteradoEm: null, modoAlteradoPor: null });
      expect(await eventos(orgA, id)).toEqual([]);
    }

    it("SAA-226 QA-H1: C1, Nível 3 (interno ou por Carteira) recebe 403 e nada muda", async () => {
      const ag = await nova();
      for (const login of [logins.n3, logins.carteira3]) {
        const r = await mudar(orgA, ag.id, { modoEnvio: "real" }, login);
        expect(r.status).toBe(403);
        expect(r.body).toMatchObject({ error: "NIVEL_INSUFICIENTE" });
      }
      await intacta(ag.id);
    });

    it("SAA-226 QA-H2: C2 e C7, Nível 4 interno e Carteira Nível 4 mudam, com autor certo e GET atualizado", async () => {
      const ag = await nova();
      const r = await mudar(orgA, ag.id, { modoEnvio: "simulacao" }, logins.n4);
      expect(r).toMatchObject({ status: 200, body: { id: ag.id, modoEnvio: "simulacao" } });
      expect(await estado(ag.id)).toMatchObject({ modoEnvio: "simulacao", modoAlteradoPor: ids.n4, modoAlteradoEm: expect.any(String) });
      expect(await mudar(orgA, ag.id, { modoEnvio: "bloqueada" }, logins.carteira4)).toMatchObject({ status: 200 });
      expect((await eventos(orgA, ag.id)).map((e) => [e.userId, e.payload.autor, e.payload.anterior, e.payload.novo]).sort()).toEqual(
        [
          [ids.n4, ids.n4, "bloqueada", "simulacao"],
          [ids.carteira4, ids.carteira4, "simulacao", "bloqueada"],
        ].sort(),
      );
      const lista = (await chamar("GET", `${orgA}/agendamentos`, undefined, logins.n4)).body!.agendamentos as Array<{ id: string; modoEnvio: string }>;
      expect(lista.find((a) => a.id === ag.id)?.modoEnvio).toBe("bloqueada");
    });

    it("SAA-226 QA-H3: C3, rotina fora da Organização da rota dá 404; sem Nível 4 nela dá 403; o modo não muda", async () => {
      const ag = await nova();
      expect((await mudar(orgB, ag.id, { modoEnvio: "real" }, logins.n4)).status).toBe(404);
      expect((await mudar(orgB, ag.id, { modoEnvio: "real" }, logins.carteira4)).status).toBe(403);
      expect((await mudar(orgA, randomUUID(), { modoEnvio: "real" }, logins.n4)).status).toBe(404);
      await intacta(ag.id);
      expect(await eventos(orgB, ag.id)).toEqual([]);
    });

    it("SAA-226 QA-H4: usuário Nível 4 da própria fazenda não entra no Admin", async () => {
      const ag = await nova();
      expect((await mudar(orgA, ag.id, { modoEnvio: "real" }, logins.fazendeiro4)).status).toBeGreaterThanOrEqual(401);
      expect((await mudar(orgA, ag.id, { modoEnvio: "real" }, randomUUID())).status).toBeGreaterThanOrEqual(401);
      await intacta(ag.id);
    });

    it.each([
      ["valor desconhecido", { modoEnvio: "ligado" }],
      ["maiúsculas", { modoEnvio: "REAL" }],
      ["sem campo", {}],
      ["nulo", { modoEnvio: null }],
      ["número", { modoEnvio: 1 }],
      ["booleano", { modoEnvio: true }],
      ["lista", { modoEnvio: ["real"] }],
      ["campo a mais", { modoEnvio: "real", ativo: true }],
      ["corpo lista", [{ modoEnvio: "real" }]],
      ["JSON quebrado", "{modoEnvio"],
    ])("SAA-226 QA-H5: C4, corpo inválido (%s) dá 400", async (_nome, corpo) => {
      const ag = await nova();
      expect((await mudar(orgA, ag.id, corpo, logins.n4)).status).toBe(400);
      await intacta(ag.id);
    });

    it("SAA-226 QA-H6: C5, PUT comum e POST de criação com `modoEnvio` não mudam o modo", async () => {
      const ag = await nova();
      const r = await chamar("PUT", `${orgA}/agendamentos/${ag.id}`, { cronExpr: "0 9 * * *", modoEnvio: "real" }, logins.n4);
      expect(r).toMatchObject({ status: 200, body: { cronExpr: "0 9 * * *", modoEnvio: "bloqueada" } });
      expect((await chamar("PUT", `${orgA}/agendamentos/${ag.id}`, { modoEnvio: "real" }, logins.n4)).status).toBe(400);
      await intacta(ag.id);
      const criada = await chamar("POST", `${orgA}/agendamentos`, { agentId: "fazenda-campo-rotina", cronExpr: "0 7 * * *", modoEnvio: "real" }, logins.n4);
      if (criada.status === 201) expect(criada.body).toMatchObject({ modoEnvio: "bloqueada" });
      else expect(criada.status).toBe(400);
      console.log(`[QA] ${nome}: POST de criação com modoEnvio respondeu ${criada.status}`);
    });

    it("SAA-226 QA-H7: em produção, sem operador ou com `local`, 401/403 e nada muda", async () => {
      const ag = await nova();
      expect((await mudar(orgA, ag.id, { modoEnvio: "real" }, undefined, appProducao)).status).toBe(401);
      expect([401, 403]).toContain((await mudar(orgA, ag.id, { modoEnvio: "real" }, "local", appProducao)).status);
      await intacta(ag.id);
      expect((await mudar(orgA, ag.id, { modoEnvio: "simulacao" }, logins.n4, appProducao)).status).toBe(200);
    });

    it("SAA-226 QA-H8: rotina `real` com variável geral `real` e sem o porteiro em `aplicar`: o disparador não envia nem reivindica", async () => {
      const ag = await nova();
      expect((await mudar(orgA, ag.id, { modoEnvio: "real" }, logins.n4)).status).toBe(200);
      const antes = fila.getOutboundJobs().length;
      const feitos = await runtime.cron.tick(new Date("2026-12-17T09:00:05Z"));
      expect(feitos.filter((f) => f.agendamentoId === ag.id)).toEqual([]);
      expect(fila.getOutboundJobs().length).toBe(antes);
      expect((await estado(ag.id)).ultimaExecucaoEm).toBeNull();
    });
  });
}

suite("memória", async () => new InMemoryGovernanceStore({ vaultKey: KEY }));
suite("Postgres real", lojaPg, !PG_URL);
