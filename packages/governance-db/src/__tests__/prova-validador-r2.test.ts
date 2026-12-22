/** Cenários neutros do Validador (SAA-264). Só para o Actions; esta branch nunca é integrada. */
import { randomBytes, randomInt } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runMigrations } from "../migrate.js";
import { PostgresGovernanceStore as Novo } from "../repository.js";
import { versaoDaRotina } from "../rotinas.js";
// Cópia da main publicada, sem as colunas da 0013 no schema.
import { PostgresGovernanceStore as Antigo } from "../prova-antigo/repository.js";

const PG_URL = process.env.GOVERNANCE_DB_TEST_URL;
const KEY = "0f1e2d3c4b5a69788796a5b4c3d2e1f00112233445566778899aabbccddeeff0";
const AREA = "dir-pecuaria";
const AGENTE = "fazenda-recria-suplementacao";

class SemTrava extends Novo {}
(SemTrava.prototype as unknown as Record<string, unknown>).travarRotinas = async () => {};

describe.skipIf(!PG_URL)("prova do validador, 2ª rodada — Postgres", { timeout: 90_000 }, () => {
  let pool: pg.Pool;
  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: PG_URL, max: 12 });
    const c = await pool.connect();
    try {
      await runMigrations(c);
    } finally {
      c.release();
    }
  });
  afterAll(async () => {
    await pool?.end();
  });

  const cenario = async (store: Novo) => {
    const s = randomBytes(4).toString("hex");
    const org = (await store.createOrganizacao({ slug: `prova-${s}`, nome: "Prova", tipo: "cliente" })).id;
    // Números da própria Organização, usados nas trocas abaixo.
    const numero = (n: string) => `prova-${s}-${n}`;
    for (const n of ["s0", "trocado-pela-antiga"]) await store.registrarSessaoWaha(org, { sessionName: numero(n), riskProfile: "farm" });
    const grupo = await store.registrarGrupoWhatsapp(org, {
      wahaGroupId: `1203630${randomInt(1e9)}${randomInt(1e6)}@g.us`,
      nome: "Grupo",
      sessionId: numero("s0"),
      areas: [AREA],
    });
    const rotina = await store.createAgendamento(org, { agentId: AGENTE, cronExpr: "0 7 * * *", payload: {} });
    const versao = async () =>
      versaoDaRotina((await store.getAgendamento(org, rotina.id))!, { grupos: await store.listGruposWhatsapp(org), usuarios: await store.listUsuarios(org) }, AREA);
    return { org, grupo, rotina, versao, numero };
  };

  /** Quantas vezes sobrou rotina `real` com destino diferente do revisado. */
  async function corridaLiberarXGrupo(store: Novo, voltas: number): Promise<{ divergentes: number; liberadas: number }> {
    let divergentes = 0;
    let liberadas = 0;
    const { org, grupo, rotina, versao, numero } = await cenario(store);
    for (let i = 1; i <= voltas; i += 1) await store.registrarSessaoWaha(org, { sessionName: numero(`s${i}`), riskProfile: "farm" });
    for (let i = 0; i < voltas; i += 1) {
      const v = await versao();
      const [lib] = await Promise.allSettled([
        store.alterarModoEnvioAgendamento(org, rotina.id, "real", null, { versao: v, area: AREA }),
        store.updateGrupoWhatsapp(org, grupo.id, { sessionId: numero(`s${i + 1}`) }),
      ]);
      if (lib!.status === "fulfilled") liberadas += 1;
      const depois = (await store.getAgendamento(org, rotina.id))!;
      if (depois.modoEnvio === "real" && depois.versaoLiberada !== (await versao())) divergentes += 1;
      await store.alterarModoEnvioAgendamento(org, rotina.id, "bloqueada", null);
    }
    return { divergentes, liberadas };
  }

  it("liberar e trocar o grupo juntos nunca deixa liberada uma versão velha", async () => {
    const r = await corridaLiberarXGrupo(new Novo({ pool, vaultKey: KEY }), 80);
    console.log(`PROVA corrida liberar x grupo: ${JSON.stringify(r)}`);
    expect(r.divergentes).toBe(0);
  });

  it("controle: sem a trava da Organização (só informa)", async () => {
    const r = await corridaLiberarXGrupo(new SemTrava({ pool, vaultKey: KEY }), 80);
    console.log(`PROVA controle sem trava: ${JSON.stringify(r)}`);
  });

  it("duas instâncias, cliques e disparos juntos: um só reserva, em 30 voltas", async () => {
    const [a, b] = [new Novo({ pool, vaultKey: KEY }), new Novo({ connectionString: PG_URL!, vaultKey: KEY })];
    try {
      const { org, rotina } = await cenario(a);
      for (let i = 0; i < 30; i += 1) {
        const previstaEm = new Date(Date.now() + (i + 1) * 86_400_000);
        const agora = new Date(previstaEm.getTime() + 60_000);
        const v = versaoDaRotina((await a.getAgendamento(org, rotina.id))!, { grupos: await a.listGruposWhatsapp(org), usuarios: [] }, AREA);
        if (i === 0) await a.alterarModoEnvioAgendamento(org, rotina.id, "real", null, { versao: v, area: AREA });
        const auto = (s: Novo) => s.reservarExecucaoRotina(org, rotina.id, { origem: "automatica", modo: "real", previstaEm, correlationId: "p", agora, area: AREA });
        const manual = (s: Novo) => s.reservarExecucaoRotina(org, rotina.id, { origem: "manual", modo: "real", previstaEm, correlationId: "p", agora, pedidoEm: agora });
        const rs = await Promise.all([auto(a), auto(b), manual(a), manual(b), auto(a), auto(b)]);
        const ok = rs.filter((r) => r.ok);
        expect(ok).toHaveLength(1);
        const exec = (ok[0] as Extract<(typeof rs)[number], { ok: true }>).execucao;
        expect(await b.autorizarEnvioRotina(org, exec.id, agora)).toBe(true);
        await a.finalizarExecucaoRotina(org, exec.id, "concluida", agora);
        // Depois do envio, nem automático nem clique pedido antes do fim.
        expect((await auto(b)).ok).toBe(false);
        expect((await manual(a)).ok).toBe(false);
      }
    } finally {
      await b.close();
    }
  });

  it("todas as escritas misturadas não travam entre si", async () => {
    const store = new Novo({ pool, vaultKey: KEY });
    const { org, grupo, rotina, versao, numero } = await cenario(store);
    const pessoa = await store.createUsuario(org, { nome: "Pessoa", telefoneWhatsapp: `55119${randomInt(1e7, 1e8)}` });
    const erros: string[] = [];
    for (let i = 0; i < 25; i += 1) await store.registrarSessaoWaha(org, { sessionName: numero(`m${i}`), riskProfile: "farm" });
    for (let i = 0; i < 25; i += 1) {
      const v = await versao();
      const agora = new Date();
      const rs = await Promise.allSettled([
        store.alterarModoEnvioAgendamento(org, rotina.id, "real", null, { versao: v, area: AREA }),
        store.updateGrupoWhatsapp(org, grupo.id, { sessionId: numero(`m${i}`) }),
        store.updateUsuario(org, pessoa.id, { ativo: i % 2 === 0 }),
        store.updateAgendamento(org, rotina.id, { payload: { prompt: `t${i}` } }),
        store.reservarExecucaoRotina(org, rotina.id, { origem: "manual", modo: "real", previstaEm: null, correlationId: "m", agora, pedidoEm: agora }).then(async (r) => {
          if (r.ok) {
            await store.autorizarEnvioRotina(org, r.execucao.id, agora);
            await store.finalizarExecucaoRotina(org, r.execucao.id, "concluida", agora);
          }
        }),
        store.interromperExecucoesVencidas(org, new Date(agora.getTime() + 600_000)),
        store.upsertAgente(org, { definition: { id: AGENTE, nome: `Nome ${i}` }, origin: "canonical_override", identidade: { nome: `Nome ${i}`, tier: 2, front: "cliente", parentDirectorId: AREA } }),
        store.apagarAjusteAgente(org, AGENTE),
      ]);
      for (const r of rs) if (r.status === "rejected") erros.push(`${(r.reason as { code?: string }).code ?? "?"}: ${String((r.reason as Error).message).slice(0, 80)}`);
    }
    console.log(`PROVA mistura, erros: ${JSON.stringify([...new Set(erros)])}`);
    expect(erros.filter((e) => /deadlock|40P01|23505|25P02/i.test(e))).toEqual([]);
  });

  it("índices do banco recusam duas em curso e duas automáticas da mesma ocorrência", async () => {
    const store = new Novo({ pool, vaultKey: KEY });
    const { org, rotina } = await cenario(store);
    const inserir = (origem: string, status: string, prevista: string | null) =>
      pool.query(
        `insert into public.execucoes_rotina (organization_id, agendamento_id, origem, modo, prevista_em, status, correlation_id, versao, reservada_em, expira_em)
         values ($1,$2,$3,'real',$4,$5,'x','v',now(),now())`,
        [org, rotina.id, origem, prevista, status],
      );
    await inserir("automatica", "reservada", "2030-01-01T10:00:00Z");
    await expect(inserir("manual", "reservada", null)).rejects.toMatchObject({ code: "23505" });
    await expect(inserir("automatica", "concluida", "2030-01-01T10:00:00Z")).rejects.toMatchObject({ code: "23505" });
  });

  it("código publicado hoje continua funcionando com a 0013 no banco, e a versão nova desconfia do que ele libera", async () => {
    const novo = new Novo({ pool, vaultKey: KEY });
    const antigo = new Antigo({ pool, vaultKey: KEY });
    const { org, grupo, rotina, versao, numero } = await cenario(novo);
    const at = new Date("2030-01-02T10:01:00Z");
    const auto = (previstaEm: Date) =>
      novo.reservarExecucaoRotina(org, rotina.id, { origem: "automatica", modo: "real", previstaEm, correlationId: "p", agora: new Date(previstaEm.getTime() + 60_000), area: AREA });
    // Antigo lê, cria, edita, libera e registra execução.
    const criada = await antigo.createAgendamento(org, { agentId: AGENTE, cronExpr: "0 8 * * *" });
    expect(criada.modoEnvio).toBe("bloqueada");
    expect((await antigo.listAgendamentos(org)).length).toBe(2);
    await antigo.updateAgendamento(org, criada.id, { cronExpr: "0 9 * * *" });
    await antigo.alterarModoEnvioAgendamento(org, criada.id, "real", null);
    expect(await antigo.reivindicarExecucaoAgendamento(org, criada.id, at)).toBe(true);
    await antigo.deleteAgendamento(org, criada.id);
    // Liberada na nova, grupo trocado pela antiga: a nova não envia.
    await novo.alterarModoEnvioAgendamento(org, rotina.id, "real", null, { versao: await versao(), area: AREA });
    await antigo.updateGrupoWhatsapp(org, grupo.id, { sessionId: numero("trocado-pela-antiga") });
    expect(await auto(new Date("2030-01-03T10:00:00Z"))).toMatchObject({ ok: false, motivo: "desatualizada" });
    expect((await novo.getAgendamento(org, rotina.id))!.modoEnvio).toBe("bloqueada");
    // Liberada na nova, texto editado e religado pela antiga: idem.
    await novo.alterarModoEnvioAgendamento(org, rotina.id, "real", null, { versao: await versao(), area: AREA });
    await antigo.updateAgendamento(org, rotina.id, { payload: { prompt: "outro" } });
    await antigo.alterarModoEnvioAgendamento(org, rotina.id, "real", null);
    expect(await auto(new Date("2030-01-04T10:00:00Z"))).toMatchObject({ ok: false, motivo: "desatualizada" });
    // Apagar pela antiga com execução registrada na nova.
    const m = await novo.reservarExecucaoRotina(org, rotina.id, { origem: "manual", modo: "real", previstaEm: null, correlationId: "p", agora: at, pedidoEm: at });
    expect(m.ok).toBe(true);
    await antigo.deleteAgendamento(org, rotina.id);
    const { rows } = await pool.query("select count(*)::int n from public.execucoes_rotina where organization_id=$1", [org]);
    expect(rows[0].n).toBe(0);
  });

  it("migration rodada de novo não faz nada", async () => {
    const c = await pool.connect();
    try {
      expect((await runMigrations(c)).applied).toEqual([]);
    } finally {
      c.release();
    }
  });

  it("a conferência do número não muda o que a transação enxerga depois", async () => {
    const store = new Novo({ pool, vaultKey: KEY });
    const a = await cenario(store);
    const b = await cenario(store);
    // Escritas que conferem o número, seguidas de leituras na mesma conexão do pool.
    for (let i = 0; i < 20; i += 1) {
      const [x, y] = i % 2 === 0 ? [a, b] : [b, a];
      await store.updateAgendamento(x.org, x.rotina.id, { payload: { prompt: `v${i}` } });
      await Promise.all([
        store.createAgendamento(x.org, { agentId: AGENTE, cronExpr: "0 9 * * *", payload: { destino: { tipo: "grupo", grupoId: x.grupo.id } } }),
        store.createAgendamento(y.org, { agentId: AGENTE, cronExpr: "0 9 * * *", payload: { destino: { tipo: "grupo", grupoId: y.grupo.id } } }),
      ]);
      expect((await store.listSessoesWaha(x.org)).every((s) => s.organizationId === x.org)).toBe(true);
      expect((await store.listAgendamentos(y.org)).every((r) => r.organizationId === y.org)).toBe(true);
      expect(await store.getAgendamento(y.org, x.rotina.id)).toBeNull();
    }
    expect((await store.listAgendamentos(a.org)).length).toBe(21);
    expect((await store.listAgendamentos(b.org)).length).toBe(21);
  });

  it("tirar o número no meio: reserva e envio recusam, sem travar nem ficar pela metade", async () => {
    const store = new Novo({ pool, vaultKey: KEY });
    const { org, grupo, rotina, numero } = await cenario(store);
    // Número escrito na própria rotina e fora de uso por grupos: só assim o cadastro deixa apagar.
    await store.registrarSessaoWaha(org, { sessionName: numero("avulso"), riskProfile: "farm" });
    await store.updateAgendamento(org, rotina.id, { payload: { sessionId: numero("avulso"), chatId: grupo.wahaGroupId } });
    await expect(store.deleteSessaoWaha(org, numero("s0"))).rejects.toMatchObject({ code: "CONFLITO" });
    const agora = new Date();
    const clique = () => store.reservarExecucaoRotina(org, rotina.id, { origem: "manual", modo: "real", previstaEm: null, correlationId: "n", agora, pedidoEm: agora, area: AREA });
    const r = await clique();
    expect(r.ok).toBe(true);
    const id = (r as Extract<typeof r, { ok: true }>).execucao.id;
    await store.deleteSessaoWaha(org, numero("avulso"));
    expect(await store.autorizarEnvioRotina(org, id, agora)).toBe(false);
    await store.finalizarExecucaoRotina(org, id, "falhou", agora);
    const depois = new Date(agora.getTime() + 1000);
    expect(await store.reservarExecucaoRotina(org, rotina.id, { origem: "manual", modo: "real", previstaEm: null, correlationId: "n", agora: depois, pedidoEm: depois, area: AREA })).toMatchObject({ ok: false, motivo: "destino_invalido" });
    expect((await store.getAgendamento(org, rotina.id))!.modoEnvio).toBe("bloqueada");
  });
});
