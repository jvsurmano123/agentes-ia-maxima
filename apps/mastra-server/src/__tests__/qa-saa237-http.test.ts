/** PROVA QA (SAA-237), NÃO MERGEAR. As rotas de verdade, em memória e sobre o Postgres 16 do CI. */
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
  const fechar = store.close.bind(store);
  let fechado: Promise<void> | undefined;
  store.close = () => (fechado ??= fechar());
  return store;
}

const NOVA = { agentId: "fazenda-campo-rotina", cronExpr: "0 7 * * *", payload: { sessionId: "maxima-fazendas", chatId: "grupo-teste@g.us" } };
const ROTAS = [
  ["criar", "POST", "", NOVA, 201],
  ["editar", "PUT", "/:id", { cronExpr: "0 9 * * *" }, 200],
  ["religar", "PUT", "/:id", { ativo: true }, 200],
  ["apagar", "DELETE", "/:id", undefined, 200],
  ["executar", "POST", "/:id/executar", undefined, 200],
] as const;
/** Operadores da equipe interna: [nível interno, Carteira na fazenda A, Carteira na fazenda B]. */
const OPERADORES = {
  semPapel: [null, null, null],
  interno1: [1, null, null],
  interno2: [2, null, null],
  interno3: [3, null, null],
  carteira0: [2, 0, null],
  carteira1: [2, 1, null],
  carteira2: [2, 2, null],
  carteira3: [3, 3, null],
  so4NaOutra: [3, 3, 4],
  so4NaOutraSemCarteira: [2, null, 4],
  carteira4: [2, 4, null],
  interno4: [4, null, null],
} as const;
type Operador = keyof typeof OPERADORES;
const PASSAM: Operador[] = ["carteira4", "interno4"];
const RECUSADOS = (Object.keys(OPERADORES) as Operador[]).filter((o) => !PASSAM.includes(o));

function suite(nome: string, criar: () => Promise<GovernanceStore>, pular = false) {
  describe.skipIf(pular)(`QA SAA-237 HTTP · ${nome}`, { timeout: 60_000 }, () => {
    let store: GovernanceStore;
    let runtime: MaximaRuntime;
    let fila: InMemoryMessageQueue;
    let app: ReturnType<typeof createApp>;
    let chamadasModelo = 0;
    let orgA = "";
    let orgB = "";
    const login = {} as Record<Operador | "fazendeiro4", string>;
    const ids = {} as Record<Operador | "fazendeiro4", string>;

    beforeAll(async () => {
      store = await criar();
      const s = randomBytes(5).toString("hex");
      const interna = (await store.createOrganizacao({ slug: `qa237-int-${s}`, nome: "Equipe de teste", tipo: "interna" })).id;
      orgA = (await store.createOrganizacao({ slug: `qa237-fa-${s}`, nome: "Fazenda de teste A", tipo: "cliente" })).id;
      orgB = (await store.createOrganizacao({ slug: `qa237-fb-${s}`, nome: "Fazenda de teste B", tipo: "cliente" })).id;
      const usuario = async (orgId: string, chave: Operador | "fazendeiro4", nivel: 1 | 2 | 3 | 4 | null) => {
        const u = await store.createUsuario(orgId, { nome: `Teste ${chave}`, telefoneWhatsapp: `55119${randomInt(10_000_000, 99_999_999)}` });
        if (nivel !== null) {
          const p = await store.createPapel(orgId, { nome: `Papel ${chave}`, nivelPermissao: nivel });
          await store.atribuirPapel(orgId, u.id, p.id);
        }
        login[chave] = randomUUID();
        ids[chave] = u.id;
        await store.updateUsuario(orgId, u.id, { authUserId: login[chave] });
      };
      for (const [chave, [nivel, naA, naB]] of Object.entries(OPERADORES) as Array<[Operador, readonly [1 | 2 | 3 | 4 | null, 0 | 1 | 2 | 3 | 4 | null, 4 | null]]>) {
        await usuario(interna, chave, nivel);
        if (naA !== null) await store.createCarteira(interna, { usuarioId: ids[chave], targetOrganizationId: orgA, nivelPermissao: naA });
        if (naB !== null) await store.createCarteira(interna, { usuarioId: ids[chave], targetOrganizationId: orgB, nivelPermissao: naB });
      }
      await usuario(orgA, "fazendeiro4", 4);
      const config = createTestConfig({ cronTickMs: 0, env: "production", rotinasModo: "real" });
      fila = new InMemoryMessageQueue();
      const modelo = createScriptedModel({
        modelId: "anthropic/claude-scripted",
        respond: () => {
          chamadasModelo += 1;
          return { text: "ok" };
        },
      });
      runtime = await createMaximaRuntime({
        config,
        store,
        modelResolver: {
          resolve: () => modelo.model,
          describe: ({ role }) => (role === "auditor" ? { modelId: "google/g", family: "google" } : { modelId: "anthropic/c", family: "anthropic" }),
        },
        toolRegistry: new ToolRegistry(),
        channel: { driver: new InMemoryChannelDriver({ sessions: config.waha.sessions }), queue: fila },
        enableMemory: false,
        enableObservability: false,
        env: {},
      });
      app = createApp(runtime);
    }, 60_000);
    afterAll(async () => {
      await runtime?.stop();
    });

    const chamar = async (metodo: string, caminho: string, corpo?: unknown, quem?: string) => {
      const res = await app.request(`/api/admin/organizacoes/${caminho}`, {
        method: metodo,
        headers: { authorization: "Bearer test-admin-token", "content-type": "application/json", ...(quem ? { "x-operator-id": quem } : {}) },
        ...(corpo !== undefined ? { body: JSON.stringify(corpo) } : {}),
      });
      return { status: res.status, body: (await res.json().catch(() => null)) as Record<string, any> | null };
    };
    /** Rotina liberada em `real` e desligada, para o religar ter efeito visível. */
    const nova = async (org = orgA) => {
      const ag = await store.createAgendamento(org, { ...NOVA, ativo: false });
      return store.alterarModoEnvioAgendamento(org, ag.id, "real", null);
    };
    const foto = async (org: string) => ({
      rotinas: (await store.listAgendamentos(org)).sort((a, b) => a.id.localeCompare(b.id)),
      // A recusa é auditada de propósito; qualquer outro evento novo seria efeito da rota.
      eventos: (await store.listAuditLogs(org, { limit: 500 })).filter((e) => e.eventType !== "admin.autorizacao_nivel").map((e) => e.id).sort(),
      fila: fila.getOutboundJobs().length,
      modelo: chamadasModelo,
    });
    const eventos = async (id: string, tipo: string) =>
      (await store.listAuditLogs(orgA, { eventType: tipo, limit: 500 })).filter((e) => e.payload.agendamentoId === id);

    describe.each(ROTAS)("SAA-237 QA-H1 %s", (acao, metodo, sufixo, corpo, sucesso) => {
      it.each(RECUSADOS)("C4, %s recebe 403 sem gravar nem executar", async (quem) => {
        const ag = await nova();
        const antes = await foto(orgA);
        const r = await chamar(metodo, `${orgA}/agendamentos${sufixo.replace(":id", ag.id)}`, corpo, login[quem]);
        expect(r.status).toBe(403);
        expect(r.body).toMatchObject({ error: "NIVEL_INSUFICIENTE", mensagem: expect.stringContaining("exige Nível de Permissão 4") });
        expect(await foto(orgA)).toEqual(antes);
      });

      it.each(PASSAM)("C4, %s passa", async (quem) => {
        const ag = await nova();
        const modelo = chamadasModelo;
        const naFila = fila.getOutboundJobs().length;
        const r = await chamar(metodo, `${orgA}/agendamentos${sufixo.replace(":id", ag.id)}`, corpo, login[quem]);
        expect(r.status).toBe(sucesso);
        const depois = await store.getAgendamento(orgA, ag.id);
        if (acao === "criar") expect(r.body).toMatchObject({ modoEnvio: "bloqueada", organizationId: orgA });
        if (acao === "editar") expect(depois).toMatchObject({ cronExpr: "0 9 * * *", modoEnvio: "bloqueada", modoAlteradoPor: ids[quem] });
        if (acao === "religar") expect(depois).toMatchObject({ ativo: true, modoEnvio: "real" });
        if (acao === "apagar") expect(depois).toBeNull();
        // Controle: prova que a contagem usada na recusa enxerga a execução.
        if (acao === "executar") {
          expect(r.body, JSON.stringify(r.body)).toMatchObject({ ok: true });
          expect(chamadasModelo).toBeGreaterThan(modelo);
          expect(fila.getOutboundJobs().length).toBeGreaterThan(naFila);
          expect(await eventos(ag.id, "agendamento.execucao_manual")).toHaveLength(1);
        }
      });

      it("C4, sem operador, `local`, login desconhecido ou Nível 4 da própria fazenda não passam", async () => {
        const ag = await nova();
        const antes = await foto(orgA);
        for (const quem of [undefined, "local", randomUUID(), login.fazendeiro4]) {
          const r = await chamar(metodo, `${orgA}/agendamentos${sufixo.replace(":id", ag.id)}`, corpo, quem);
          expect([401, 403]).toContain(r.status);
        }
        const depois = await foto(orgA);
        expect({ ...depois, eventos: 0 }).toEqual({ ...antes, eventos: 0 });
      });

      it("C5, rotina de outra Organização dá 404 e fica intacta", async () => {
        if (acao === "criar") return;
        const ag = await nova(orgB);
        const antes = await foto(orgB);
        for (const quem of PASSAM)
          expect((await chamar(metodo, `${orgA}/agendamentos/${ag.id}${sufixo.replace("/:id", "")}`, corpo, login[quem])).status).toBe(404);
        // Nível 4 só na dona da rotina também não a alcança pela rota da outra.
        expect((await chamar(metodo, `${orgA}/agendamentos/${ag.id}${sufixo.replace("/:id", "")}`, corpo, login.so4NaOutra)).status).toBe(403);
        expect(await foto(orgB)).toEqual(antes);
      });
    });

    it("SAA-237 QA-H2: quem só tem Nível 4 na outra Organização consegue nela (controle)", async () => {
      const ag = await nova(orgB);
      expect((await chamar("PUT", `${orgB}/agendamentos/${ag.id}`, { ativo: true }, login.so4NaOutra)).status).toBe(200);
    });

    it("SAA-237 QA-H3: C8, religar audita ator e rotina; a recusa não gera o evento", async () => {
      const ag = await nova();
      expect((await chamar("PUT", `${orgA}/agendamentos/${ag.id}`, { ativo: true }, login.carteira3)).status).toBe(403);
      expect(await store.getAgendamento(orgA, ag.id)).toMatchObject({ ativo: false, modoEnvio: "real" });
      expect(await eventos(ag.id, "agendamento.atualizado")).toEqual([]);
      expect((await chamar("PUT", `${orgA}/agendamentos/${ag.id}`, { ativo: true }, login.carteira4)).body).toMatchObject({ ativo: true, modoEnvio: "real" });
      expect(await eventos(ag.id, "agendamento.atualizado")).toMatchObject([{ userId: ids.carteira4, payload: { campos: ["ativo"], ativo: true } }]);
      expect((await eventos(ag.id, "agendamento.modo_alterado")).filter((e) => e.payload.novo === "bloqueada")).toEqual([]);
    });

    it("SAA-237 QA-H4: C1, religar com edição sensível no mesmo PUT bloqueia; `modoEnvio` no corpo não escapa", async () => {
      const ag = await nova();
      const r = await chamar("PUT", `${orgA}/agendamentos/${ag.id}`, { ativo: true, payload: { destino: { tipo: "grupo", grupoId: "g-9" } }, modoEnvio: "real" }, login.carteira4);
      expect(r).toMatchObject({ status: 200, body: { ativo: true, modoEnvio: "bloqueada" } });
      const ev = (await eventos(ag.id, "agendamento.modo_alterado")).filter((e) => e.payload.novo === "bloqueada");
      expect(ev).toMatchObject([{ userId: ids.carteira4, payload: { autor: ids.carteira4, anterior: "real", campos: ["payload"] } }]);
    });

    it("SAA-237 QA-H5: C2, o corpo do GET reenviado inteiro mantém `real`", async () => {
      const ag = await nova();
      const lista = (await chamar("GET", `${orgA}/agendamentos`, undefined, login.carteira4)).body!.agendamentos as Array<Record<string, unknown>>;
      const lido = lista.find((a) => a.id === ag.id)!;
      expect(await chamar("PUT", `${orgA}/agendamentos/${ag.id}`, lido, login.carteira4)).toMatchObject({ status: 200, body: { modoEnvio: "real" } });
    });

    it("SAA-237 QA-H6: corpo inválido por Nível 4 dá 400 e não muda nada", async () => {
      const ag = await nova();
      const antes = await foto(orgA);
      for (const corpo of [{}, { payload: null }, { cronExpr: null }, { cronExpr: "x" }, { timezone: "Marte/Base" }, { agentId: "nao-existe" }, { ativo: "sim" }])
        expect((await chamar("PUT", `${orgA}/agendamentos/${ag.id}`, corpo, login.carteira4)).status).toBe(400);
      expect(await foto(orgA)).toEqual(antes);
    });

    it("SAA-237 QA-H7: sonda, Organização inexistente", async () => {
      const r: Record<string, unknown> = {};
      for (const quem of ["interno4", "interno3"] as const) r[quem] = await chamar("POST", `${randomUUID()}/agendamentos`, NOVA, login[quem]);
      console.log(`[QA] ${nome}: Organização inexistente ${JSON.stringify(r)}`);
    });
  });
}

suite("memória", async () => new InMemoryGovernanceStore({ vaultKey: KEY }));
suite("Postgres real", lojaPg, !PG_URL);
