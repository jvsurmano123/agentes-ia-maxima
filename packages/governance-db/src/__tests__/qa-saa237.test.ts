/** PROVA QA (SAA-237), NÃO MERGEAR. Cenários independentes no Postgres 16 do CI. */
import { randomBytes, randomInt } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runMigrations } from "../migrate.js";
import { PostgresGovernanceStore } from "../repository.js";

const KEY_HEX = "0f1e2d3c4b5a69788796a5b4c3d2e1f00112233445566778899aabbccddeeff0";
const PG_URL = process.env.GOVERNANCE_DB_TEST_URL;
const REBAIXA = "agendamento.modo_alterado";
const EDITA = "agendamento.atualizado";
const BASE = {
  agentId: "fazenda-recria-suplementacao",
  sopId: "pop-a",
  cronExpr: "* * * * *",
  timezone: "America/Sao_Paulo",
  payload: { tema: "sal", vazio: null, destino: { tipo: "grupo", grupoId: "g-1" }, fundo: { a: 1, b: { c: [1, 2], d: "x" } } },
};
type Patch = Parameters<PostgresGovernanceStore["updateAgendamento"]>[2];

describe.skipIf(!PG_URL)("QA SAA-237 · Postgres 16", () => {
  let admin: pg.Pool;
  let store: PostgresGovernanceStore;
  let poolApp: pg.Pool;
  const appName = `qa237-${randomBytes(6).toString("hex")}`;

  beforeAll(async () => {
    admin = new pg.Pool({ connectionString: PG_URL });
    const c = await admin.connect();
    try {
      await runMigrations(c);
    } finally {
      c.release();
    }
    poolApp = new pg.Pool({ connectionString: PG_URL, application_name: appName, max: 12 });
    store = new PostgresGovernanceStore({ pool: poolApp, vaultKey: KEY_HEX });
  });
  afterAll(async () => {
    await poolApp?.end();
    await admin?.end();
  });

  async function mundo(modo: "bloqueada" | "simulacao" | "real") {
    const s = randomBytes(5).toString("hex");
    const org = await store.createOrganizacao({ slug: `qa237-a-${s}`, nome: "Org de teste A", tipo: "cliente" });
    const outra = await store.createOrganizacao({ slug: `qa237-b-${s}`, nome: "Org de teste B", tipo: "cliente" });
    const pessoa = async (nome: string) =>
      (await store.createUsuario(org.id, { nome, telefoneWhatsapp: `55119${randomInt(10_000_000, 99_999_999)}` })).id;
    const liberador = await pessoa("Liberador de Teste");
    const editor = await pessoa("Editor de Teste");
    const ag = await store.createAgendamento(org.id, BASE);
    // Direto na tabela: a auditoria de rebaixamento começa vazia.
    if (modo !== "bloqueada")
      await admin.query("update public.agendamentos_org set modo_envio = $2, modo_alterado_por = $3, modo_alterado_em = '2026-01-01T00:00:00Z' where id = $1", [ag.id, modo, liberador]);
    const linha = async () => (await admin.query("select * from public.agendamentos_org where id = $1", [ag.id])).rows[0];
    const auditoria = async (evento: string) =>
      (await admin.query("select user_id, payload from public.audit_logs where organization_id = $1 and event_type = $2 order by criado_em", [org.id, evento])).rows;
    const editar = (patch: Patch) => store.updateAgendamento(org.id, ag.id, patch, editor);
    return { org, outra, liberador, editor, ag, linha, auditoria, editar };
  }
  const esperando = async () =>
    (await admin.query("select 1 from pg_stat_activity where application_name = $1 and wait_event_type = 'Lock'", [appName])).rowCount;
  const as = (v: string) => new Date(`2026-12-17T${v}:00Z`);

  const MUDANCAS: Array<[string, Patch, string[]]> = [
    ["payload", { payload: { ...BASE.payload, tema: "outro" } }, ["payload"]],
    ["payload.destino", { payload: { ...BASE.payload, destino: { tipo: "grupo", grupoId: "g-2" } } }, ["payload"]],
    ["agentId", { agentId: "fazenda-campo-rotina" }, ["agentId"]],
    ["sopId trocado", { sopId: "pop-b" }, ["sopId"]],
    ["sopId null", { sopId: null }, ["sopId"]],
    ["cronExpr", { cronExpr: "0 8 * * *" }, ["cronExpr"]],
    ["timezone", { timezone: "America/Cuiaba" }, ["timezone"]],
    ["vários campos", { sopId: null, cronExpr: "0 8 * * *", timezone: "America/Cuiaba" }, ["cronExpr", "sopId", "timezone"]],
    ["ativo mais cronExpr", { ativo: false, cronExpr: "0 8 * * *" }, ["cronExpr"]],
    ["formulário inteiro com um campo mudado", { ...BASE, ativo: true, timezone: "America/Cuiaba" }, ["timezone"]],
    ["valor aninhado", { payload: { ...BASE.payload, fundo: { a: 1, b: { c: [1, 2], d: "y" } } } }, ["payload"]],
    ["ordem de uma lista", { payload: { ...BASE.payload, fundo: { a: 1, b: { c: [2, 1], d: "x" } } } }, ["payload"]],
    ["chave null retirada", { payload: { tema: "sal", destino: BASE.payload.destino, fundo: BASE.payload.fundo } }, ["payload"]],
    ["payload esvaziado", { payload: {} }, ["payload"]],
    ["número virou texto", { payload: { ...BASE.payload, fundo: { a: "1", b: { c: [1, 2], d: "x" } } } }, ["payload"]],
  ];
  for (const modo of ["real", "simulacao"] as const)
    it.each(MUDANCAS)(`SAA-237 QA-A1: C1, de ${modo}, mudar %s bloqueia e audita`, async (_n, patch, campos) => {
      const m = await mundo(modo);
      await m.editar(patch);
      const l = await m.linha();
      expect(l).toMatchObject({ modo_envio: "bloqueada", modo_alterado_por: m.editor });
      expect(l.modo_alterado_em.getTime()).toBeGreaterThan(Date.parse("2026-01-02T00:00:00Z"));
      expect({ agentId: l.agent_id, sopId: l.sop_id, cronExpr: l.cron_expr, timezone: l.timezone, payload: l.payload, ativo: l.ativo }).toEqual({ ...BASE, ativo: true, ...patch });
      const ev = await m.auditoria(REBAIXA);
      expect(ev).toHaveLength(1);
      expect(ev[0]).toMatchObject({ user_id: m.editor, payload: { agendamentoId: m.ag.id, autor: m.editor, anterior: modo, novo: "bloqueada" } });
      expect([...ev[0].payload.campos].sort()).toEqual(campos);
      expect(await m.auditoria(EDITA)).toMatchObject([{ user_id: m.editor }]);
      expect(await store.reivindicarExecucaoAgendamento(m.org.id, m.ag.id, as("09:00"))).toBe(false);
    });

  it.each([
    ["só desligar", { ativo: false }],
    ["só ligar, já ligada", { ativo: true }],
    ["mesmos valores", { ...BASE, ativo: true }],
    ["mesmo sopId", { sopId: "pop-a" }],
    ["sopId undefined", { sopId: undefined, ativo: true }],
    ["chaves em outra ordem, também aninhadas", { payload: { fundo: { b: { d: "x", c: [1, 2] }, a: 1 }, destino: { grupoId: "g-1", tipo: "grupo" }, vazio: null, tema: "sal" } }],
    ["espaço nas pontas do cron", { cronExpr: " * * * * * " }],
  ] as Array<[string, Patch]>)("SAA-237 QA-A2: C2, %s mantém `real`, autor e horário da liberação", async (_n, patch) => {
    const m = await mundo("real");
    const antes = await m.linha();
    await m.editar(patch);
    expect(await m.linha()).toEqual({ ...antes, ...(patch.ativo === false ? { ativo: false } : {}) });
    expect(await m.auditoria(REBAIXA)).toEqual([]);
  });

  it("SAA-237 QA-A3: C2, sopId nulo reenviado como nulo ou ausente mantém `simulacao`", async () => {
    const m = await mundo("simulacao");
    await admin.query("update public.agendamentos_org set sop_id = null where id = $1", [m.ag.id]);
    await m.editar({ sopId: null });
    await m.editar({ ativo: false });
    expect(await m.linha()).toMatchObject({ modo_envio: "simulacao", sop_id: null });
    await m.editar({ sopId: "pop-a" });
    expect(await m.linha()).toMatchObject({ modo_envio: "bloqueada", sop_id: "pop-a" });
  });

  it.each(MUDANCAS)("SAA-237 QA-A4: C3, rotina já bloqueada, mudar %s não gera rebaixamento", async (_n, patch) => {
    const m = await mundo("bloqueada");
    await m.editar(patch);
    expect(await m.linha()).toMatchObject({ modo_envio: "bloqueada", modo_alterado_em: null, modo_alterado_por: null });
    expect(await m.auditoria(REBAIXA)).toEqual([]);
    expect(await m.auditoria(EDITA)).toHaveLength(1);
  });

  it("SAA-237 QA-A5: C8, desligar e religar mantém `real` e audita as duas vezes com o autor", async () => {
    const m = await mundo("real");
    await m.editar({ ativo: false });
    await m.editar({ ativo: true });
    expect(await m.linha()).toMatchObject({ ativo: true, modo_envio: "real", modo_alterado_por: m.liberador });
    expect(await m.auditoria(EDITA)).toMatchObject([
      { user_id: m.editor, payload: { agendamentoId: m.ag.id, campos: ["ativo"], ativo: false } },
      { user_id: m.editor, payload: { agendamentoId: m.ag.id, campos: ["ativo"], ativo: true } },
    ]);
  });

  it.each([REBAIXA, EDITA])("SAA-237 QA-B1: falha do banco ao auditar %s desfaz a edição inteira", async (evento) => {
    const m = await mundo("real");
    const antes = await m.linha();
    const fn = `qa237_${randomBytes(4).toString("hex")}`;
    await admin.query(`create function public.${fn}() returns trigger language plpgsql as $f$ begin
      if new.organization_id = '${m.org.id}' and new.event_type = '${evento}' then raise exception 'qa237 auditoria indisponivel'; end if;
      return new; end $f$`);
    await admin.query(`create trigger ${fn} before insert on public.audit_logs for each row execute function public.${fn}()`);
    try {
      await expect(m.editar({ cronExpr: "0 8 * * *" })).rejects.toThrow();
      expect(await m.linha()).toEqual(antes);
      expect([await m.auditoria(REBAIXA), await m.auditoria(EDITA)]).toEqual([[], []]);
    } finally {
      await admin.query(`drop trigger ${fn} on public.audit_logs`);
      await admin.query(`drop function public.${fn}()`);
    }
    await m.editar({ cronExpr: "0 8 * * *" });
    expect(await m.linha()).toMatchObject({ modo_envio: "bloqueada", cron_expr: "0 8 * * *" });
  });

  it("SAA-237 QA-C1: liberação sem commit em outra conexão; a edição espera, relê `real` e bloqueia", async () => {
    const m = await mundo("bloqueada");
    const a = await admin.connect();
    try {
      await a.query("begin");
      await a.query("update public.agendamentos_org set modo_envio = 'real' where id = $1", [m.ag.id]);
      const edicao = m.editar({ payload: { tema: "novo" } });
      await expect.poll(esperando, { timeout: 10_000 }).toBe(1);
      await a.query("commit");
      await edicao;
    } finally {
      a.release(true);
    }
    expect(await m.linha()).toMatchObject({ modo_envio: "bloqueada", payload: { tema: "novo" } });
    expect(await m.auditoria(REBAIXA)).toMatchObject([{ payload: { anterior: "real", novo: "bloqueada", campos: ["payload"] } }]);
  });

  it.each(["edição primeiro", "reivindicação primeiro"] as const)("SAA-237 QA-C2: fila na mesma linha, %s", async (ordem) => {
    const m = await mundo("real");
    const a = await admin.connect();
    try {
      await a.query("begin");
      await a.query("select 1 from public.agendamentos_org where id = $1 for update", [m.ag.id]);
      const edita = () => m.editar({ payload: { tema: "novo" } });
      const reivindica = () => store.reivindicarExecucaoAgendamento(m.org.id, m.ag.id, as("09:00"));
      const primeiro = ordem === "edição primeiro" ? edita() : reivindica();
      await expect.poll(esperando, { timeout: 10_000 }).toBe(1);
      const segundo = ordem === "edição primeiro" ? reivindica() : edita();
      await expect.poll(esperando, { timeout: 10_000 }).toBe(2);
      await a.query("commit");
      const r = await Promise.all([primeiro, segundo]);
      expect(ordem === "edição primeiro" ? r[1] : r[0]).toBe(ordem !== "edição primeiro");
    } finally {
      a.release(true);
    }
    expect((await m.linha()).modo_envio).toBe("bloqueada");
    expect(await store.reivindicarExecucaoAgendamento(m.org.id, m.ag.id, as("09:01"))).toBe(false);
  });

  it("SAA-237 QA-C3: edições parciais simultâneas não perdem campo e auditam um só rebaixamento", async () => {
    const m = await mundo("real");
    await Promise.all([
      m.editar({ cronExpr: "0 8 * * *" }),
      m.editar({ timezone: "America/Cuiaba" }),
      m.editar({ sopId: null }),
      m.editar({ agentId: "fazenda-campo-rotina" }),
      m.editar({ payload: { tema: "novo" } }),
      m.editar({ ativo: false }),
    ]);
    expect(await m.linha()).toMatchObject({
      modo_envio: "bloqueada", cron_expr: "0 8 * * *", timezone: "America/Cuiaba", sop_id: null, agent_id: "fazenda-campo-rotina", payload: { tema: "novo" }, ativo: false,
    });
    expect(await m.auditoria(REBAIXA)).toHaveLength(1);
    expect(await m.auditoria(EDITA)).toHaveLength(6);
  });

  it("SAA-237 QA-D1: C5, pela Organização errada dá NAO_ENCONTRADO e nada muda", async () => {
    const m = await mundo("real");
    const antes = await m.linha();
    await expect(store.updateAgendamento(m.outra.id, m.ag.id, { cronExpr: "0 8 * * *" }, null)).rejects.toMatchObject({ code: "NAO_ENCONTRADO" });
    await expect(store.deleteAgendamento(m.outra.id, m.ag.id)).rejects.toMatchObject({ code: "NAO_ENCONTRADO" });
    expect(await m.linha()).toEqual(antes);
    expect([await m.auditoria(REBAIXA), await m.auditoria(EDITA)]).toEqual([[], []]);
  });
});
