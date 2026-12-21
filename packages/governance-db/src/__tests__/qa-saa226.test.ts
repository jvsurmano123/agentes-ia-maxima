/** PROVA QA (SAA-226), NÃO MERGEAR. Cenários independentes no Postgres 16 do CI. */
import { randomBytes, randomInt } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runMigrations } from "../migrate.js";
import { PostgresGovernanceStore } from "../repository.js";
import type { ModoEnvioRotina } from "@maxima/shared-types";

const KEY_HEX = "0f1e2d3c4b5a69788796a5b4c3d2e1f00112233445566778899aabbccddeeff0";
const PG_URL = process.env.GOVERNANCE_DB_TEST_URL;
const EVENTO = "agendamento.modo_alterado";

describe.skipIf(!PG_URL)("QA SAA-226 · Postgres 16", () => {
  let admin: pg.Pool;
  let store: PostgresGovernanceStore;
  let poolApp: pg.Pool;
  const appName = `qa226-${randomBytes(6).toString("hex")}`;

  beforeAll(async () => {
    admin = new pg.Pool({ connectionString: PG_URL });
    const c = await admin.connect();
    try {
      await runMigrations(c);
      const { rows } = await c.query("show server_version");
      console.log(`[QA] servidor Postgres ${rows[0].server_version}`);
    } finally {
      c.release();
    }
    poolApp = new pg.Pool({ connectionString: PG_URL, application_name: appName, max: 10 });
    store = new PostgresGovernanceStore({ pool: poolApp, vaultKey: KEY_HEX });
  });
  afterAll(async () => {
    await poolApp?.end();
    await admin?.end();
  });

  async function mundo() {
    const s = randomBytes(5).toString("hex");
    const org = await store.createOrganizacao({ slug: `qa226-a-${s}`, nome: "Org de teste A", tipo: "cliente" });
    const outra = await store.createOrganizacao({ slug: `qa226-b-${s}`, nome: "Org de teste B", tipo: "cliente" });
    const autor = await store.createUsuario(org.id, { nome: "Autor de Teste", telefoneWhatsapp: `55119${randomInt(10_000_000, 99_999_999)}` });
    const ag = await store.createAgendamento(org.id, { agentId: "fazenda-recria-suplementacao", cronExpr: "* * * * *" });
    return { org, outra, autor, ag };
  }
  const ler = async (orgId: string, id: string) => (await store.getAgendamento(orgId, id))!;
  const eventos = (orgId: string) => store.listAuditLogs(orgId, { eventType: EVENTO });
  const esperando = async () =>
    (await admin.query("select 1 from pg_stat_activity where application_name = $1 and wait_event_type = 'Lock'", [appName])).rowCount;
  const as = (v: string) => new Date(`2026-12-17T${v}:00Z`);

  it("SAA-226 QA-A1: autor inválido derruba a auditoria e a troca volta atrás", async () => {
    const { org, ag } = await mundo();
    await expect(store.alterarModoEnvioAgendamento(org.id, ag.id, "simulacao", "nao-e-uuid")).rejects.toThrow();
    expect(await ler(org.id, ag.id)).toMatchObject({ modoEnvio: "bloqueada", modoAlteradoEm: null, modoAlteradoPor: null });
    expect(await eventos(org.id)).toEqual([]);
  });

  it("SAA-226 QA-A2: erro do banco no INSERT da auditoria desfaz a troca; sem o erro, a mesma troca passa", async () => {
    const { org, ag, autor } = await mundo();
    const fn = `qa226_${randomBytes(4).toString("hex")}`;
    await admin.query(`create function public.${fn}() returns trigger language plpgsql as $f$ begin
      if new.organization_id = '${org.id}' and new.event_type = '${EVENTO}' then raise exception 'qa226 auditoria indisponivel'; end if;
      return new; end $f$`);
    await admin.query(`create trigger ${fn} before insert on public.audit_logs for each row execute function public.${fn}()`);
    try {
      await expect(store.alterarModoEnvioAgendamento(org.id, ag.id, "simulacao", autor.id)).rejects.toThrow();
      expect(await ler(org.id, ag.id)).toMatchObject({ modoEnvio: "bloqueada", modoAlteradoEm: null, modoAlteradoPor: null });
    } finally {
      await admin.query(`drop trigger ${fn} on public.audit_logs`);
      await admin.query(`drop function public.${fn}()`);
    }
    await store.alterarModoEnvioAgendamento(org.id, ag.id, "simulacao", autor.id);
    expect((await ler(org.id, ag.id)).modoEnvio).toBe("simulacao");
    expect(await eventos(org.id)).toHaveLength(1);
  });

  it("SAA-226 QA-B1: C6, troca sem commit em outra conexão; a reivindicação espera, relê e recusa", async () => {
    const { org, ag } = await mundo();
    await store.alterarModoEnvioAgendamento(org.id, ag.id, "real", null);
    const a = await admin.connect();
    try {
      await a.query("begin");
      await a.query("update public.agendamentos_org set modo_envio = 'bloqueada' where id = $1", [ag.id]);
      const reivindicacao = store.reivindicarExecucaoAgendamento(org.id, ag.id, as("09:00"));
      await expect.poll(esperando, { timeout: 10_000 }).toBe(1);
      await a.query("commit");
      expect(await reivindicacao).toBe(false);
    } finally {
      a.release(true);
    }
    expect(await ler(org.id, ag.id)).toMatchObject({ modoEnvio: "bloqueada", ultimaExecucaoEm: null });
  });

  it.each(["troca primeiro", "reivindicação primeiro"] as const)("SAA-226 QA-B2: C6, fila na mesma linha, %s", async (ordem) => {
    const { org, ag } = await mundo();
    await store.alterarModoEnvioAgendamento(org.id, ag.id, "real", null);
    const a = await admin.connect();
    try {
      await a.query("begin");
      await a.query("select 1 from public.agendamentos_org where id = $1 for update", [ag.id]);
      const troca = () => store.alterarModoEnvioAgendamento(org.id, ag.id, "bloqueada", null);
      const reivindica = () => store.reivindicarExecucaoAgendamento(org.id, ag.id, as("09:00"));
      const primeiro = ordem === "troca primeiro" ? troca() : reivindica();
      await expect.poll(esperando, { timeout: 10_000 }).toBe(1);
      const segundo = ordem === "troca primeiro" ? reivindica() : troca();
      await expect.poll(esperando, { timeout: 10_000 }).toBe(2);
      await a.query("commit");
      const [r1, r2] = await Promise.all([primeiro, segundo]);
      // Trocou antes: não dispara. Reivindicou antes: aquele minuto já era dela; o próximo não dispara.
      expect(ordem === "troca primeiro" ? r2 : r1).toBe(ordem !== "troca primeiro");
    } finally {
      a.release(true);
    }
    expect((await ler(org.id, ag.id)).modoEnvio).toBe("bloqueada");
    expect(await store.reivindicarExecucaoAgendamento(org.id, ag.id, as("09:01"))).toBe(false);
  });

  it("SAA-226 QA-B3: `bloqueada` e `simulacao` não reivindicam; `real` reivindica (controle)", async () => {
    const { org, ag } = await mundo();
    const obtido: Record<string, boolean> = {};
    for (const [i, modo] of (["bloqueada", "simulacao", "real"] as const).entries()) {
      await store.alterarModoEnvioAgendamento(org.id, ag.id, modo, null);
      obtido[modo] = await store.reivindicarExecucaoAgendamento(org.id, ag.id, as(`10:0${i}`));
    }
    expect(obtido).toEqual({ bloqueada: false, simulacao: false, real: true });
  });

  it("SAA-226 QA-C1: trocas simultâneas não perdem o `anterior` na auditoria", async () => {
    const { org, ag, autor } = await mundo();
    const modos: ModoEnvioRotina[] = ["real", "simulacao", "bloqueada", "real", "simulacao", "real", "bloqueada", "simulacao"];
    await Promise.all(modos.map((m) => store.alterarModoEnvioAgendamento(org.id, ag.id, m, autor.id)));
    const ev = await eventos(org.id);
    expect(ev).toHaveLength(modos.length);
    const final = (await ler(org.id, ag.id)).modoEnvio;
    const antes = ev.map((e) => String(e.payload.anterior));
    const depois = ev.map((e) => String(e.payload.novo));
    // Numa cadeia sem furo, cada `novo` vira o `anterior` da troca seguinte.
    expect([...antes, final].sort()).toEqual([...depois, "bloqueada"].sort());
  });

  it("SAA-226 QA-C2: criação e edição comum com `modoEnvio` a mais não mudam o modo, nem competindo com a troca", async () => {
    const { org, autor } = await mundo();
    const extra = { agentId: "fazenda-recria-suplementacao", cronExpr: "* * * * *", modoEnvio: "real", modoAlteradoPor: "x" };
    const ag = await store.createAgendamento(org.id, extra);
    expect(await ler(org.id, ag.id)).toMatchObject({ modoEnvio: "bloqueada", modoAlteradoPor: null });
    const patch = { cronExpr: "0 9 * * *", modoEnvio: "real" };
    await store.updateAgendamento(org.id, ag.id, patch);
    expect(await ler(org.id, ag.id)).toMatchObject({ modoEnvio: "bloqueada", cronExpr: "0 9 * * *", modoAlteradoPor: null });
    await Promise.all([
      store.alterarModoEnvioAgendamento(org.id, ag.id, "simulacao", autor.id),
      ...Array.from({ length: 4 }, () => store.updateAgendamento(org.id, ag.id, patch)),
    ]);
    expect(await ler(org.id, ag.id)).toMatchObject({ modoEnvio: "simulacao", modoAlteradoPor: autor.id });
  });

  it("SAA-226 QA-D1: C3, pela Organização errada dá NAO_ENCONTRADO e nada muda em nenhuma das duas", async () => {
    const { org, outra, ag, autor } = await mundo();
    await expect(store.alterarModoEnvioAgendamento(outra.id, ag.id, "real", autor.id)).rejects.toMatchObject({ code: "NAO_ENCONTRADO" });
    expect(await ler(org.id, ag.id)).toMatchObject({ modoEnvio: "bloqueada", modoAlteradoEm: null });
    expect([await eventos(org.id), await eventos(outra.id)]).toEqual([[], []]);
    expect(await store.reivindicarExecucaoAgendamento(outra.id, ag.id, as("09:00"))).toBe(false);
  });

  it("SAA-226 QA-D2: C2 lido direto nas colunas do banco, com autor, horário e auditoria", async () => {
    const { org, ag, autor } = await mundo();
    await store.alterarModoEnvioAgendamento(org.id, ag.id, "simulacao", autor.id);
    const linha = (await admin.query("select modo_envio, modo_alterado_em, modo_alterado_por from public.agendamentos_org where id = $1", [ag.id])).rows[0];
    expect(linha).toEqual({ modo_envio: "simulacao", modo_alterado_em: expect.any(Date), modo_alterado_por: autor.id });
    const log = (await admin.query("select user_id, payload from public.audit_logs where organization_id = $1 and event_type = $2", [org.id, EVENTO])).rows;
    expect(log).toEqual([
      { user_id: autor.id, payload: { agendamentoId: ag.id, autor: autor.id, anterior: "bloqueada", novo: "simulacao" } },
    ]);
  });
});
