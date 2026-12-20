import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { InMemoryGovernanceStore } from "@maxima/governance-db";
import type { SkillPopFrontmatter } from "@maxima/shared-types";
import { limparReferenciasOrfas } from "../admin/referencias-orfas.js";

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const INSTR = "Conferir a leitura de cocho do trato da manhã contra a meta do lote.";

function frontmatter(name: string, agentId = "fazenda-confinamento"): SkillPopFrontmatter {
  return {
    name,
    description: "POP de conferência de cocho do confinamento.",
    agentId,
    directorId: "dir-negocios-pecuaria",
    front: "cliente",
    minNivelPermissao: 1,
    triggers: ["leitura de cocho"],
    requiredDeterministicTools: [],
    requiredExternalCapabilities: [],
    requiresCrossModelAudit: false,
    requiresHitl: false,
    irreversibleAction: null,
    version: "1.0.0",
  };
}

function novaStore(): InMemoryGovernanceStore {
  return new InMemoryGovernanceStore({ vaultKey: "0123456789abcdef".repeat(4) });
}

describe("SAA-42 · referências órfãs nas Organizações/catálogo", () => {
  const extintos = ["fazenda-sal-rotas", "max-planos-acao-onboarding"];

  it("seed, fixtures e catálogo do repositório não citam agentes/POPs extintos", () => {
    const arquivos = [
      "apps/mastra-server/src/dev-seed.ts",
      "apps/mastra-server/src/hierarchy/catalog.ts",
      "packages/shared-types/src/hierarchy.ts",
      "apps/admin-web/src/lib/preview-data.ts",
      "apps/mastra-server/src/runtime.ts",
    ];
    for (const arquivo of arquivos) {
      const conteudo = readFileSync(path.join(raiz, arquivo), "utf8");
      for (const extinto of extintos) expect(conteudo, `${arquivo} cita ${extinto}`).not.toContain(extinto);
    }
  });

  it("POP órfão com 2 versões e POP válido: aplicar inativa só o órfão, preserva o válido e é idempotente", async () => {
    const store = novaStore();
    const org = await store.createOrganizacao({ slug: "fazenda-orfas", nome: "Fazenda Órfãs", tipo: "cliente" });
    const v1 = await store.createSkillDinamica(org.id, {
      frontmatter: frontmatter("pop-sal-extinto", "fazenda-sal-rotas"),
      instructions: INSTR,
    });
    const v2 = await store.updateSkillDinamica(org.id, "pop-sal-extinto", { instructions: `${INSTR} Atualizado.` });
    const valido = await store.createSkillDinamica(org.id, { frontmatter: frontmatter("pop-valido"), instructions: INSTR });

    const previa = await limparReferenciasOrfas(store, { aplicar: false });
    expect(previa.achados).toMatchObject([
      { organizationId: org.id, tipo: "skill", id: v1.id, escopo: "organizacao", referencia: "fazenda-sal-rotas" },
      { organizationId: org.id, tipo: "skill", id: v2.id, escopo: "organizacao", referencia: "fazenda-sal-rotas" },
    ]);
    expect((await store.listSkillsDinamicas(org.id)).map((s) => s.id).sort()).toEqual([v1.id, v2.id, valido.id].sort());

    const limpo = await limparReferenciasOrfas(store, { aplicar: true });
    expect(limpo.achados.map((a) => a.id).sort()).toEqual([v1.id, v2.id].sort());
    expect((await store.listSkillsDinamicas(org.id)).map((s) => s.id)).toEqual([valido.id]);
    expect((await store.listSkillVersions(org.id, "pop-sal-extinto")).every((s) => s.deletedAt !== null)).toBe(true);
    expect((await limparReferenciasOrfas(store, { aplicar: true })).achados).toEqual([]);
  });

  it("na Organização interna, POP órfão em modelo_fazenda é inativado sem tocar o escopo da Organização", async () => {
    const store = novaStore();
    const interna = await store.createOrganizacao({ slug: "maxima-orfas", nome: "Máxima Agronegócios", tipo: "interna" });
    const modelo = await store.createSkillDinamica(interna.id, {
      frontmatter: frontmatter("pop-modelo-extinto", "max-planos-acao-onboarding"),
      instructions: INSTR,
      escopo: "modelo_fazenda",
    });
    const daOrganizacao = await store.createSkillDinamica(interna.id, { frontmatter: frontmatter("pop-org-valido"), instructions: INSTR });

    const previa = await limparReferenciasOrfas(store, { aplicar: false });
    expect(previa.achados).toEqual([
      expect.objectContaining({
        organizationId: interna.id,
        tipo: "skill",
        id: modelo.id,
        escopo: "modelo_fazenda",
        referencia: "max-planos-acao-onboarding",
      }),
    ]);
    const limpo = await limparReferenciasOrfas(store, { aplicar: true });
    expect(limpo.achados).toHaveLength(1);
    expect(await store.listSkillsDinamicas(interna.id, { escopo: "modelo_fazenda" })).toEqual([]);
    expect((await store.listSkillsDinamicas(interna.id, { escopo: "organizacao" })).map((s) => s.id)).toEqual([daOrganizacao.id]);
    expect((await limparReferenciasOrfas(store, { aplicar: true })).achados).toEqual([]);
  });

  it("dry-run aponta a rotina órfã sem alterar; aplicar pausa e devolve backup", async () => {
    const store = novaStore();
    const org = await store.createOrganizacao({ slug: "fazenda-teste", nome: "Fazenda Teste", tipo: "cliente" });
    const rotina = await store.createAgendamento(org.id, {
      agentId: "fazenda-sal-rotas",
      cronExpr: "0 6 * * *",
      timezone: "America/Sao_Paulo",
      payload: {},
      ativo: true,
    });
    const previa = await limparReferenciasOrfas(store, { aplicar: false });
    expect(previa.achados).toMatchObject([{ organizationId: org.id, tipo: "agendamento", id: rotina.id }]);
    expect((await store.getAgendamento(org.id, rotina.id))?.ativo).toBe(true);

    const limpo = await limparReferenciasOrfas(store, { aplicar: true });
    expect(limpo.achados[0]?.registro).toMatchObject({ id: rotina.id, ativo: true });
    expect((await store.getAgendamento(org.id, rotina.id))?.ativo).toBe(false);
    expect((await limparReferenciasOrfas(store, { aplicar: true })).achados).toEqual([]);
  });
});
