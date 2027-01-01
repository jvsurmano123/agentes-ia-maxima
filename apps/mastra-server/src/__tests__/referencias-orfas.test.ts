import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type GovernanceStore, InMemoryGovernanceStore, PostgresGovernanceStore, runMigrations } from "@maxima/governance-db";
import type { SkillPopFrontmatter } from "@maxima/shared-types";
import { limparReferenciasOrfas } from "../admin/referencias-orfas.js";

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const KEY = "0123456789abcdef".repeat(4);
const INSTR = "Conferir a leitura de cocho do trato da manhã contra a meta do lote.";
const EXTINTO = "fazenda-sal-rotas";
const VALIDO = "fazenda-recria-suplementacao";

function frontmatter(name: string, agentId = "fazenda-confinamento"): SkillPopFrontmatter {
  return {
    name, description: "POP de conferência de cocho do confinamento.", agentId, directorId: "dir-negocios-pecuaria",
    front: "cliente", minNivelPermissao: 1, triggers: ["leitura de cocho"], requiredDeterministicTools: [],
    requiredExternalCapabilities: [], requiresCrossModelAudit: false, requiresHitl: false, irreversibleAction: null,
    version: "1.0.0",
  };
}
const nomeUnico = (prefixo: string) => `${prefixo}-${randomUUID().slice(0, 8)}`;

async function orgNova(store: GovernanceStore, tipo: "cliente" | "interna") {
  if (tipo === "interna") {
    const existente = (await store.listAllOrganizacoes()).find((o) => o.tipo === "interna");
    if (existente) return existente;
  }
  const sufixo = randomUUID().slice(0, 8);
  return store.createOrganizacao({ slug: `saa42-${tipo}-${sufixo}`, nome: `SAA-42 ${sufixo}`, tipo });
}
const daOrg = <T extends { organizationId: string }>(achados: T[], orgId: string) =>
  achados.filter((a) => a.organizationId === orgId);

function contrato(nome: string, criar: () => Promise<GovernanceStore>, pular = false): void {
  describe.skipIf(pular)(`SAA-42 · referências órfãs — ${nome}`, { timeout: 120_000 }, () => {
    let store: GovernanceStore;
    beforeAll(async () => { store = await criar(); }, 120_000);
    it("POP órfão com 2 versões e POP válido: aplicar inativa só o órfão, preserva o válido e é idempotente", async () => {
      const org = await orgNova(store, "cliente");
      const nome = nomeUnico("pop-sal-extinto");
      const v1 = await store.createSkillDinamica(org.id, { frontmatter: frontmatter(nome, EXTINTO), instructions: INSTR });
      const v2 = await store.updateSkillDinamica(org.id, nome, { instructions: `${INSTR} Atualizado.` });
      const valido = await store.createSkillDinamica(org.id, { frontmatter: frontmatter(nomeUnico("pop-valido")), instructions: INSTR });
      const previa = await limparReferenciasOrfas(store, { aplicar: false });
      expect(daOrg(previa.achados, org.id)).toMatchObject([
        { tipo: "skill", id: v1.id, escopo: "organizacao", referencia: EXTINTO },
        { tipo: "skill", id: v2.id, escopo: "organizacao", referencia: EXTINTO },
      ]);
      expect((await store.listSkillsDinamicas(org.id)).map((s) => s.id).sort()).toEqual([v1.id, v2.id, valido.id].sort());
      const limpo = await limparReferenciasOrfas(store, { aplicar: true });
      expect(daOrg(limpo.achados, org.id).map((a) => a.id).sort()).toEqual([v1.id, v2.id].sort());
      expect((await store.listSkillsDinamicas(org.id)).map((s) => s.id)).toEqual([valido.id]);
      expect((await store.listSkillVersions(org.id, nome)).every((s) => s.deletedAt !== null)).toBe(true);
      expect(daOrg((await limparReferenciasOrfas(store, { aplicar: true })).achados, org.id)).toEqual([]);
    });
    it("na Organização interna, POP órfão em modelo_fazenda é inativado sem tocar o escopo da Organização", async () => {
      const interna = await orgNova(store, "interna");
      const modelo = await store.createSkillDinamica(interna.id, {
        frontmatter: frontmatter(nomeUnico("pop-modelo-extinto"), "max-planos-acao-onboarding"), instructions: INSTR, escopo: "modelo_fazenda",
      });
      const daOrganizacao = await store.createSkillDinamica(interna.id, { frontmatter: frontmatter(nomeUnico("pop-org-valido")), instructions: INSTR });
      const meus = (r: Awaited<ReturnType<typeof limparReferenciasOrfas>>) =>
        daOrg(r.achados, interna.id).filter((a) => [modelo.id, daOrganizacao.id].includes(a.id));
      expect(meus(await limparReferenciasOrfas(store, { aplicar: false }))).toEqual([
        expect.objectContaining({ tipo: "skill", id: modelo.id, escopo: "modelo_fazenda", referencia: "max-planos-acao-onboarding" }),
      ]);
      expect(meus(await limparReferenciasOrfas(store, { aplicar: true })).map((a) => a.id)).toEqual([modelo.id]);
      expect((await store.listSkillsDinamicas(interna.id, { escopo: "modelo_fazenda" })).map((s) => s.id)).not.toContain(modelo.id);
      expect((await store.listSkillVersions(interna.id, modelo.skillName, { escopo: "modelo_fazenda" })).every((s) => s.deletedAt !== null)).toBe(true);
      expect((await store.listSkillsDinamicas(interna.id, { escopo: "organizacao" })).map((s) => s.id)).toContain(daOrganizacao.id);
      expect(meus(await limparReferenciasOrfas(store, { aplicar: true }))).toEqual([]);
    });
    it("Q5 · POP corrigido (v1 extinta, v2 vigente válida) não gera achado nem inativação", async () => {
      const org = await orgNova(store, "cliente");
      const nome = nomeUnico("pop-corrigido");
      const v1 = await store.createSkillDinamica(org.id, { frontmatter: frontmatter(nome, EXTINTO), instructions: INSTR });
      const v2 = await store.updateSkillDinamica(org.id, nome, { frontmatter: frontmatter(nome, VALIDO) });
      expect(v2.versao).toBe(2);
      expect(daOrg((await limparReferenciasOrfas(store, { aplicar: false })).achados, org.id)).toEqual([]);
      expect(daOrg((await limparReferenciasOrfas(store, { aplicar: true })).achados, org.id)).toEqual([]);
      expect((await store.listSkillsDinamicas(org.id)).map((s) => s.id).sort()).toEqual([v1.id, v2.id].sort());
      expect((await store.listSkillVersions(org.id, nome)).every((s) => s.deletedAt === null)).toBe(true);
    });
    it("inverso · v1 válida e v2 vigente extinta: achados traz as 2 versões e ambas são soft-deletadas", async () => {
      const org = await orgNova(store, "cliente");
      const nome = nomeUnico("pop-inverso");
      const v1 = await store.createSkillDinamica(org.id, { frontmatter: frontmatter(nome), instructions: INSTR });
      const v2 = await store.updateSkillDinamica(org.id, nome, { frontmatter: frontmatter(nome, EXTINTO) });
      const previa = await limparReferenciasOrfas(store, { aplicar: false });
      expect(daOrg(previa.achados, org.id).map((a) => [a.tipo, a.id, a.escopo, a.referencia]).sort()).toEqual(
        [["skill", v1.id, "organizacao", EXTINTO], ["skill", v2.id, "organizacao", EXTINTO]].sort(),
      );
      const aplicado = await limparReferenciasOrfas(store, { aplicar: true });
      expect(daOrg(aplicado.achados, org.id).map((a) => a.id).sort()).toEqual([v1.id, v2.id].sort());
      const versoes = await store.listSkillVersions(org.id, nome);
      expect(versoes).toHaveLength(2);
      expect(versoes.every((s) => s.deletedAt !== null)).toBe(true);
    });
    it("C3 · cenário misto: ids soft-deletados por aplicar são iguais aos achados de skill da prévia", async () => {
      const cliente = await orgNova(store, "cliente");
      const interna = await orgNova(store, "interna");
      const nomeOrfao = nomeUnico("pop-misto-orfao");
      const o1 = await store.createSkillDinamica(cliente.id, { frontmatter: frontmatter(nomeOrfao, EXTINTO), instructions: INSTR });
      const o2 = await store.updateSkillDinamica(cliente.id, nomeOrfao, { instructions: `${INSTR} v2` });
      const o3 = await store.updateSkillDinamica(cliente.id, nomeOrfao, { instructions: `${INSTR} v3` });
      const nomeCorrigido = nomeUnico("pop-misto-corrigido");
      const c1 = await store.createSkillDinamica(cliente.id, { frontmatter: frontmatter(nomeCorrigido, EXTINTO), instructions: INSTR });
      const c2 = await store.updateSkillDinamica(cliente.id, nomeCorrigido, { frontmatter: frontmatter(nomeCorrigido, VALIDO) });
      const nomeValido = nomeUnico("pop-misto-valido");
      const valido = await store.createSkillDinamica(cliente.id, { frontmatter: frontmatter(nomeValido), instructions: INSTR });
      const nomeModelo = nomeUnico("pop-misto-modelo");
      const m1 = await store.createSkillDinamica(interna.id, {
        frontmatter: frontmatter(nomeModelo, "max-planos-acao-onboarding"), instructions: INSTR, escopo: "modelo_fazenda",
      });
      const m2 = await store.updateSkillDinamica(interna.id, nomeModelo, { instructions: `${INSTR} v2`, escopo: "modelo_fazenda" });
      const rastreados = [o1.id, o2.id, o3.id, c1.id, c2.id, valido.id, m1.id, m2.id];
      const todos: Array<[string, string, "organizacao" | "modelo_fazenda"]> = [
        [cliente.id, nomeOrfao, "organizacao"], [cliente.id, nomeCorrigido, "organizacao"],
        [cliente.id, nomeValido, "organizacao"], [interna.id, nomeModelo, "modelo_fazenda"],
      ];
      const vivas = async () => {
        const ids: string[] = [];
        for (const [orgId, nome, escopo] of todos) {
          for (const v of await store.listSkillVersions(orgId, nome, { escopo })) if (v.deletedAt === null) ids.push(v.id);
        }
        return ids.sort();
      };
      const antes = await vivas();
      const previa = await limparReferenciasOrfas(store, { aplicar: false });
      const achadosSkill = (r: typeof previa) =>
        r.achados.filter((a) => a.tipo === "skill" && rastreados.includes(a.id)).map((a) => a.id).sort();
      const previstos = achadosSkill(previa);
      expect(previstos).toEqual([o1.id, o2.id, o3.id, m1.id, m2.id].sort());
      expect(daOrg(previa.achados, cliente.id).filter((a) => a.tipo === "skill").map((a) => a.id).sort()).toEqual([o1.id, o2.id, o3.id].sort());
      const aplicado = await limparReferenciasOrfas(store, { aplicar: true });
      const depois = await vivas();
      expect(antes.filter((id) => !depois.includes(id)).sort()).toEqual(previstos);
      expect(depois).toEqual([c1.id, c2.id, valido.id].sort());
      expect(achadosSkill(aplicado)).toEqual(previstos);
    });
    it("dry-run aponta a rotina órfã sem alterar; aplicar pausa e devolve backup", async () => {
      const org = await orgNova(store, "cliente");
      const rotina = await store.createAgendamento(org.id, {
        agentId: EXTINTO, cronExpr: "0 6 * * *", timezone: "America/Sao_Paulo", payload: {}, ativo: true,
      });
      const previa = await limparReferenciasOrfas(store, { aplicar: false });
      expect(daOrg(previa.achados, org.id)).toMatchObject([{ tipo: "agendamento", id: rotina.id }]);
      expect((await store.getAgendamento(org.id, rotina.id))?.ativo).toBe(true);
      const limpo = await limparReferenciasOrfas(store, { aplicar: true });
      expect(daOrg(limpo.achados, org.id)[0]?.registro).toMatchObject({ id: rotina.id, ativo: true });
      expect((await store.getAgendamento(org.id, rotina.id))?.ativo).toBe(false);
      expect(daOrg((await limparReferenciasOrfas(store, { aplicar: true })).achados, org.id)).toEqual([]);
    });
  });
}
it("seed, fixtures e catálogo do repositório não citam agentes/POPs extintos", () => {
  for (const arquivo of [
    "apps/mastra-server/src/dev-seed.ts", "apps/mastra-server/src/hierarchy/catalog.ts",
    "packages/shared-types/src/hierarchy.ts", "apps/admin-web/src/lib/preview-data.ts", "apps/mastra-server/src/runtime.ts",
  ]) {
    const conteudo = readFileSync(path.join(raiz, arquivo), "utf8");
    for (const extinto of [EXTINTO, "max-planos-acao-onboarding"]) expect(conteudo, `${arquivo} cita ${extinto}`).not.toContain(extinto);
  }
});

type ClientePg = { query(sql: string, params?: unknown[]): Promise<{ rows: Array<{ checksum?: string }> }>; release(): void };
type PoolPg = { connect(): Promise<ClientePg>; end(): Promise<void> };
contrato("InMemory", async () => new InMemoryGovernanceStore({ vaultKey: KEY }));
const PG_URL = process.env.GOVERNANCE_DB_TEST_URL;
let storePg: PostgresGovernanceStore | undefined;
contrato("Postgres real", async () => {
  if (!PG_URL) throw new Error("GOVERNANCE_DB_TEST_URL ausente");
  const { Pool } = createRequire(import.meta.url)("pg") as { Pool: new (o: { connectionString: string }) => PoolPg };
  const pool = new Pool({ connectionString: PG_URL });
  const cliente = await pool.connect();
  try { await runMigrations(cliente as unknown as Parameters<typeof runMigrations>[0]); } finally { cliente.release(); await pool.end(); }
  storePg = new PostgresGovernanceStore({ connectionString: PG_URL, vaultKey: KEY, cadastroInicial: true });
  return storePg;
}, !PG_URL);
afterAll(async () => { await storePg?.close(); });
