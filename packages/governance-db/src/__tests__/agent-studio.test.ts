/**
 * Agent Studio — CRUD em tempo real de Agentes e POPs no GovernanceStore (migration 0002).
 * Mesma suíte de contrato para InMemory e (opcionalmente) Postgres real via GOVERNANCE_DB_TEST_URL.
 */
import { randomBytes, randomInt } from "node:crypto";
import { existsSync } from "node:fs";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  STRUCTURAL_AGENT_IDS,
  emptyTrainingConfig,
  type AgentDefinition,
  type AgentTrainingConfig,
  type SkillPopFrontmatter,
} from "@maxima/shared-types";
import { GovernanceError } from "../rules.js";
import { InMemoryGovernanceStore, PostgresGovernanceStore, type GovernanceStore } from "../repository.js";
import { runMigrations } from "../migrate.js";
import type { AprovadorRef, OrganizacaoRecord, UsuarioRecord } from "../types.js";

const KEY_HEX = "0f1e2d3c4b5a69788796a5b4c3d2e1f00112233445566778899aabbccddeeff0";

async function expectGovErr(p: Promise<unknown>, code: GovernanceError["code"]): Promise<void> {
  await expect(p).rejects.toSatisfy((e: unknown) => e instanceof GovernanceError && e.code === code);
}

const telefone = () => `55${randomInt(11, 99)}9${String(randomInt(0, 99_999_999)).padStart(8, "0")}`;
const sufixo = () => randomBytes(4).toString("hex");

interface Mundo {
  maxima: OrganizacaoRecord;
  fazA: OrganizacaoRecord;
  fazB: OrganizacaoRecord;
  diretorA: UsuarioRecord;
  gestorA: UsuarioRecord;
  diretorB: UsuarioRecord;
  diretorMaxima: UsuarioRecord;
  n4A: AprovadorRef;
  n2A: AprovadorRef;
  n4B: AprovadorRef;
  /** Usuário da Organização interna com Carteira Nível 4 para a Fazenda A. */
  carteiraN4A: AprovadorRef;
}

async function semear(store: GovernanceStore): Promise<Mundo> {
  const s = sufixo();
  const maxima = await store.createOrganizacao({ slug: `maxima-st-${s}`, nome: "Máxima Agronegócios", tipo: "interna" });
  const fazA = await store.createOrganizacao({ slug: `faz-a-st-${s}`, nome: "Grupo Pecuário A", tipo: "cliente" });
  const fazB = await store.createOrganizacao({ slug: `faz-b-st-${s}`, nome: "Grupo Pecuário B", tipo: "cliente" });
  const diretorA = await store.createUsuario(fazA.id, { nome: "Diretor A", telefoneWhatsapp: telefone() });
  const gestorA = await store.createUsuario(fazA.id, { nome: "Gestor A", telefoneWhatsapp: telefone() });
  const diretorB = await store.createUsuario(fazB.id, { nome: "Diretor B", telefoneWhatsapp: telefone() });
  const diretorMaxima = await store.createUsuario(maxima.id, { nome: "Diretor Máxima", telefoneWhatsapp: telefone() });
  const pA4 = await store.createPapel(fazA.id, { nome: "Diretor", nivelPermissao: 4 });
  const pA2 = await store.createPapel(fazA.id, { nome: "Gestor", nivelPermissao: 2 });
  const pB4 = await store.createPapel(fazB.id, { nome: "Diretor", nivelPermissao: 4 });
  const pM4 = await store.createPapel(maxima.id, { nome: "Diretor", nivelPermissao: 4 });
  await store.atribuirPapel(fazA.id, diretorA.id, pA4.id);
  await store.atribuirPapel(fazA.id, gestorA.id, pA2.id);
  await store.atribuirPapel(fazB.id, diretorB.id, pB4.id);
  await store.atribuirPapel(maxima.id, diretorMaxima.id, pM4.id);
  await store.createCarteira(maxima.id, { usuarioId: diretorMaxima.id, targetOrganizationId: fazA.id, nivelPermissao: 4 });
  return {
    maxima,
    fazA,
    fazB,
    diretorA,
    gestorA,
    diretorB,
    diretorMaxima,
    n4A: { userId: diretorA.id, organizationId: fazA.id },
    n2A: { userId: gestorA.id, organizationId: fazA.id },
    n4B: { userId: diretorB.id, organizationId: fazB.id },
    carteiraN4A: { userId: diretorMaxima.id, organizationId: maxima.id },
  };
}

function definicaoCanonica(id: string, extra: Partial<AgentDefinition> = {}): AgentDefinition {
  const estrutural = (STRUCTURAL_AGENT_IDS as readonly string[]).includes(id);
  return {
    id,
    nome: `Template ${id}`,
    tier: estrutural ? 0 : 2,
    front: estrutural ? "estrutural" : "cliente",
    parentDirectorId: estrutural ? null : "dir-negocios-pecuaria",
    subordinateIds: [],
    descricao: "Template canônico versionado no Git.",
    minNivelPermissao: 1,
    defaultModel: "anthropic/claude-sonnet-5-5",
    deterministicToolIds: ["calcularGMD"],
    requiredExternalCapabilities: [],
    skillIds: [],
    requiresCrossModelAudit: false,
    hasIrreversibleActions: false,
    status: "ativo",
    ...extra,
  };
}

function definicaoCustom(id: string, extra: Partial<AgentDefinition> = {}): AgentDefinition {
  return {
    id,
    nome: "Especialista Sanidade do Lote",
    tier: 2,
    front: "cliente",
    parentDirectorId: "dir-negocios-pecuaria",
    subordinateIds: [],
    descricao: "Especialista customizado criado no Studio.",
    minNivelPermissao: 1,
    defaultModel: "anthropic/claude-sonnet-5-5",
    deterministicToolIds: [],
    requiredExternalCapabilities: ["sanidade.leitura"],
    skillIds: [],
    requiresCrossModelAudit: false,
    hasIrreversibleActions: false,
    status: "sandbox",
    ...extra,
  };
}

const treinamento = (): AgentTrainingConfig => ({
  systemInstructions: "Sempre pergunte o lote antes de calcular o GMD.",
  toneRules: ["Direto, sem jargão de TI."],
  antiOverflowRules: ["No máximo 3 parágrafos curtos no WhatsApp."],
  fewShotExamples: [
    {
      userMessage: "qual o gmd?",
      expectedBehavior: "pergunta qual lote antes de calcular",
      idealResponse: "De qual lote você quer o GMD?",
    },
  ],
  customParameters: { limiarDesvioBalanca: 0.03 },
});

function frontmatter(name: string, agentId = "fazenda-confinamento", version = "1.0.0"): SkillPopFrontmatter {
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
    version,
  };
}

const INSTR = "Conferir a leitura de cocho do trato da manhã contra a meta do lote.";

function contratoAgentStudio(nome: string, obterStore: () => GovernanceStore) {
  describe(`${nome} — Agent Studio: agentes`, () => {
    let store: GovernanceStore;
    let m: Mundo;
    beforeEach(async () => {
      store = obterStore();
      m = await semear(store);
    });

    it("upsert canonical_override grava e devolve o treinamento (round-trip) e audita a origem", async () => {
      const rec = await store.upsertAgente(m.fazA.id, {
        definition: definicaoCanonica("fazenda-confinamento", { status: "sandbox" }),
        trainingConfig: treinamento(),
        origin: "canonical_override",
        atorUserId: m.diretorA.id,
      });
      expect(rec).toMatchObject({
        agentId: "fazenda-confinamento",
        origin: "canonical_override",
        status: "sandbox",
        deletedAt: null,
        atualizadoPor: m.diretorA.id,
        trainingConfig: treinamento(),
      });
      expect(rec.definition.status).toBe("sandbox");
      expect(await store.getAgente(m.fazA.id, "fazenda-confinamento")).toMatchObject({ trainingConfig: treinamento() });
      const logs = await store.listAuditLogs(m.fazA.id, { eventType: "agente.criado" });
      expect(logs[0]?.payload).toMatchObject({ origin: "canonical_override", status: "sandbox" });
      expect(JSON.stringify(logs[0]?.payload)).not.toContain("limiarDesvioBalanca");

      // Substitui o mesmo (org, agentId) sem duplicar; ajuste sem treinamento = herda todas as seções (0008).
      const ativo = await store.upsertAgente(m.fazA.id, {
        definition: definicaoCanonica("fazenda-confinamento"),
        origin: "canonical_override",
        aprovador: m.n4A,
      });
      expect(ativo).toMatchObject({ id: rec.id, status: "ativo", aprovadoPor: m.diretorA.id });
      expect(ativo.trainingConfig).toEqual({});
      expect((await store.listAgentesEfetivos(m.fazA.id)).registros).toHaveLength(1);
    });

    it("upsert valida origem x id canônico, tier, hierarquia e treinamento", async () => {
      await expectGovErr(
        store.upsertAgente(m.fazA.id, { definition: definicaoCustom("meu-agente"), origin: "canonical_override" }),
        "ENTRADA_INVALIDA",
      );
      await expectGovErr(
        store.upsertAgente(m.fazA.id, { definition: definicaoCanonica("fazenda-confinamento"), origin: "custom" }),
        "CONFLITO",
      );
      await expectGovErr(
        store.upsertAgente(m.fazA.id, {
          definition: definicaoCustom("meu-agente", { tier: 0, front: "estrutural", parentDirectorId: null }),
          origin: "custom",
        }),
        "ENTRADA_INVALIDA",
      );
      await expectGovErr(
        store.upsertAgente(m.fazA.id, {
          definition: definicaoCanonica("fazenda-confinamento", { tier: 0, status: "sandbox" }),
          origin: "canonical_override",
        }),
        "ENTRADA_INVALIDA",
      );
      await expectGovErr(
        store.upsertAgente(m.fazA.id, {
          definition: definicaoCustom("meu-agente", { parentDirectorId: "meu-agente" }),
          origin: "custom",
        }),
        "ENTRADA_INVALIDA",
      );
      await expectGovErr(
        store.upsertAgente(m.fazA.id, {
          definition: definicaoCustom("meu-agente"),
          origin: "custom",
          trainingConfig: { fewShotExamples: [{ userMessage: "" }] } as unknown as AgentTrainingConfig,
        }),
        "ENTRADA_INVALIDA",
      );
      await expectGovErr(
        store.upsertAgente(m.fazA.id, { definition: definicaoCustom("Agente Com Espaço"), origin: "custom" }),
        "ENTRADA_INVALIDA",
      );
      expect((await store.listAgentesEfetivos(m.fazA.id)).registros).toEqual([]);
    });

    it("custom nasce em sandbox; publicar 'ativo' exige Nível 4 efetivo (própria Org ou Carteira)", async () => {
      const sandbox = await store.upsertAgente(m.fazA.id, {
        definition: definicaoCustom("fazenda-sanidade-lote"),
        origin: "custom",
        atorUserId: m.gestorA.id,
      });
      expect(sandbox).toMatchObject({ status: "sandbox", origin: "custom", aprovadoPor: null, criadoPor: m.gestorA.id });

      const ativoDef = definicaoCustom("fazenda-pesagem-extra", { status: "ativo" });
      await expectGovErr(store.upsertAgente(m.fazA.id, { definition: ativoDef, origin: "custom" }), "NIVEL_INSUFICIENTE");
      await expectGovErr(
        store.upsertAgente(m.fazA.id, { definition: ativoDef, origin: "custom", aprovador: m.n2A }),
        "NIVEL_INSUFICIENTE",
      );
      // Nível 4 de outra Organização sem vínculo não aprova.
      await expectGovErr(
        store.upsertAgente(m.fazA.id, { definition: ativoDef, origin: "custom", aprovador: m.n4B }),
        "NAO_AUTORIZADO",
      );
      expect(await store.getAgente(m.fazA.id, "fazenda-pesagem-extra")).toBeNull();

      const ativo = await store.upsertAgente(m.fazA.id, { definition: ativoDef, origin: "custom", aprovador: m.carteiraN4A });
      expect(ativo).toMatchObject({ status: "ativo", aprovadoPor: m.diretorMaxima.id });
      expect(ativo.definition.status).toBe("ativo");
    });

    it("updateAgente aplica patch, troca treinamento/few-shot e mantém id/tier imutáveis", async () => {
      await store.upsertAgente(m.fazA.id, { definition: definicaoCustom("fazenda-sanidade-lote"), origin: "custom" });
      await expectGovErr(store.updateAgente(m.fazA.id, "inexistente", { trainingConfig: treinamento() }), "NAO_ENCONTRADO");

      const novo = treinamento();
      novo.fewShotExamples.push({
        userMessage: "tem boi doente no lote 7?",
        expectedBehavior: "consulta a ferramenta de sanidade antes de responder",
        idealResponse: "Vou checar o registro sanitário do lote 7.",
      });
      const atualizado = await store.updateAgente(m.fazA.id, "fazenda-sanidade-lote", {
        definition: { nome: "Sanidade do Lote (v2)", id: "hackeado", tier: 0 } as never,
        trainingConfig: novo,
        atorUserId: m.gestorA.id,
      });
      expect(atualizado).toMatchObject({
        agentId: "fazenda-sanidade-lote",
        tier: 2,
        nome: "Sanidade do Lote (v2)",
        status: "sandbox",
        atualizadoPor: m.gestorA.id,
      });
      expect(atualizado.definition).toMatchObject({ id: "fazenda-sanidade-lote", tier: 2, nome: "Sanidade do Lote (v2)" });
      expect(atualizado.trainingConfig.fewShotExamples).toHaveLength(2);

      // Só o nome: treinamento é preservado.
      const soNome = await store.updateAgente(m.fazA.id, "fazenda-sanidade-lote", { definition: { nome: "Sanidade" } });
      expect(soNome.trainingConfig).toEqual(novo);

      await expectGovErr(store.updateAgente(m.fazA.id, "fazenda-sanidade-lote", { status: "ativo" }), "NIVEL_INSUFICIENTE");
      const ativo = await store.updateAgente(m.fazA.id, "fazenda-sanidade-lote", { status: "ativo", aprovador: m.n4A });
      expect(ativo).toMatchObject({ status: "ativo", aprovadoPor: m.diretorA.id });
      expect(ativo.definition.status).toBe("ativo");
      const logs = await store.listAuditLogs(m.fazA.id, { eventType: "agente.atualizado" });
      expect(logs.length).toBe(3);
    });

    it("bloqueia executor e auditor na mesma família de modelo (INDEPENDENCIA_CROSS_MODEL)", async () => {
      await expectGovErr(
        store.upsertAgente(m.fazA.id, {
          definition: definicaoCustom("fazenda-sanidade-lote", {
            requiresCrossModelAudit: true,
            auditorModel: "anthropic/claude-haiku-5-5",
          }),
          origin: "custom",
        }),
        "INDEPENDENCIA_CROSS_MODEL",
      );
      await store.upsertAgente(m.fazA.id, {
        definition: definicaoCustom("fazenda-sanidade-lote", { auditorModel: "google/gemini-3.1-pro-preview" }),
        origin: "custom",
      });
      await expectGovErr(
        store.updateAgente(m.fazA.id, "fazenda-sanidade-lote", { definition: { defaultModel: "gemini-3-flash" } }),
        "INDEPENDENCIA_CROSS_MODEL",
      );
      expect((await store.getAgente(m.fazA.id, "fazenda-sanidade-lote"))!.definition.defaultModel).toBe(
        "anthropic/claude-sonnet-5-5",
      );
    });

    it("clona a partir de registro do store e de sourceDefinition (template do Git)", async () => {
      await store.upsertAgente(m.fazA.id, {
        definition: definicaoCanonica("fazenda-confinamento", { status: "sandbox" }),
        trainingConfig: treinamento(),
        origin: "canonical_override",
      });
      const doRegistro = await store.cloneAgente(m.fazA.id, {
        sourceAgentId: "fazenda-confinamento",
        novoAgentId: "fazenda-confinamento-recria",
        novoNome: "Confinamento da Recria",
        atorUserId: m.gestorA.id,
      });
      expect(doRegistro).toMatchObject({
        agentId: "fazenda-confinamento-recria",
        nome: "Confinamento da Recria",
        origin: "custom",
        status: "sandbox",
        parentDirectorId: "dir-negocios-pecuaria",
        trainingConfig: treinamento(),
      });
      expect(doRegistro.definition).toMatchObject({ id: "fazenda-confinamento-recria", deterministicToolIds: ["calcularGMD"] });
      // Cópia profunda: alterar o clone não altera a origem.
      await store.updateAgente(m.fazA.id, "fazenda-confinamento-recria", { trainingConfig: emptyTrainingConfig() });
      expect((await store.getAgente(m.fazA.id, "fazenda-confinamento"))!.trainingConfig).toEqual(treinamento());

      const doGit = await store.cloneAgente(m.fazA.id, {
        sourceAgentId: "fazenda-pastagem-solo",
        novoAgentId: "fazenda-pastagem-retiro",
        novoNome: "Pastagem Retiro Norte",
        parentDirectorId: "dir-adm-financeiro-fazenda",
        sourceDefinition: definicaoCanonica("fazenda-pastagem-solo"),
        sourceTrainingConfig: treinamento(),
      });
      expect(doGit).toMatchObject({ origin: "custom", status: "sandbox", parentDirectorId: "dir-adm-financeiro-fazenda" });
      expect(doGit.trainingConfig.systemInstructions).toBe(treinamento().systemInstructions);

      await expectGovErr(
        store.cloneAgente(m.fazA.id, { sourceAgentId: "fazenda-nada", novoAgentId: "fazenda-x", novoNome: "X X" }),
        "NAO_ENCONTRADO",
      );
      await expectGovErr(
        store.cloneAgente(m.fazA.id, {
          sourceAgentId: "fazenda-confinamento",
          novoAgentId: "fazenda-pastagem-retiro",
          novoNome: "Duplicado",
        }),
        "CONFLITO",
      );
      await expectGovErr(
        store.cloneAgente(m.fazA.id, {
          sourceAgentId: "fazenda-confinamento",
          novoAgentId: "fazenda-pastagem-solo",
          novoNome: "Canônico",
        }),
        "CONFLITO",
      );
      for (const estrutural of STRUCTURAL_AGENT_IDS) {
        await expectGovErr(
          store.cloneAgente(m.fazA.id, {
            sourceAgentId: estrutural,
            novoAgentId: `copia-${estrutural}`,
            novoNome: "Cópia",
            sourceDefinition: definicaoCanonica(estrutural),
          }),
          "ENTRADA_INVALIDA",
        );
      }
      await expectGovErr(
        store.cloneAgente(m.fazA.id, {
          sourceAgentId: "fazenda-confinamento",
          novoAgentId: "fazenda-confinamento-ativo",
          novoNome: "Publicado",
          status: "ativo",
        }),
        "NIVEL_INSUFICIENTE",
      );
      const publicado = await store.cloneAgente(m.fazA.id, {
        sourceAgentId: "fazenda-confinamento",
        novoAgentId: "fazenda-confinamento-ativo",
        novoNome: "Publicado",
        status: "ativo",
        aprovador: m.n4A,
      });
      expect(publicado).toMatchObject({ status: "ativo", aprovadoPor: m.diretorA.id });
      expect((await store.listAuditLogs(m.fazA.id, { eventType: "agente.clonado" })).length).toBe(3);
    });

    it("nunca apaga agentes estruturais de Nível 0 (AGENTE_ESTRUTURAL_PROTEGIDO)", async () => {
      for (const id of STRUCTURAL_AGENT_IDS) {
        await expectGovErr(
          store.deleteAgente(m.fazA.id, id, { canonicalSnapshot: definicaoCanonica(id) }),
          "AGENTE_ESTRUTURAL_PROTEGIDO",
        );
      }
      // O treinamento continua editável.
      const orq = await store.upsertAgente(m.fazA.id, {
        definition: definicaoCanonica("orquestrador", { status: "sandbox" }),
        trainingConfig: treinamento(),
        origin: "canonical_override",
      });
      expect(orq.tier).toBe(0);
      await expectGovErr(store.deleteAgente(m.fazA.id, "orquestrador"), "AGENTE_ESTRUTURAL_PROTEGIDO");
      expect(await store.getAgente(m.fazA.id, "orquestrador")).not.toBeNull();
    });

    it("apagar canônico grava tombstone só nesta Organização; novo upsert restaura", async () => {
      await expectGovErr(store.deleteAgente(m.fazA.id, "fazenda-pastagem-solo"), "ENTRADA_INVALIDA");
      const r = await store.deleteAgente(m.fazA.id, "fazenda-pastagem-solo", {
        canonicalSnapshot: definicaoCanonica("fazenda-pastagem-solo"),
        atorUserId: m.diretorA.id,
      });
      expect(r).toEqual({ agentId: "fazenda-pastagem-solo", modo: "tombstone" });
      expect(await store.listAgentesEfetivos(m.fazA.id)).toEqual({ registros: [], ocultos: ["fazenda-pastagem-solo"] });
      expect(await store.listAgentesEfetivos(m.fazB.id)).toEqual({ registros: [], ocultos: [] });
      expect(await store.getAgente(m.fazA.id, "fazenda-pastagem-solo")).toBeNull();
      expect(await store.getAgente(m.fazA.id, "fazenda-pastagem-solo", { incluirExcluidos: true })).toMatchObject({
        status: "inativo",
        origin: "canonical_override",
      });
      expect(await store.listAgentesDinamicos(m.fazA.id)).toEqual([]);
      await expectGovErr(store.updateAgente(m.fazA.id, "fazenda-pastagem-solo", { trainingConfig: treinamento() }), "NAO_ENCONTRADO");
      await expectGovErr(store.deleteAgente(m.fazA.id, "fazenda-pastagem-solo"), "NAO_ENCONTRADO");

      // Override existente também vira tombstone (preservando o treinamento para uma restauração futura).
      await store.upsertAgente(m.fazA.id, {
        definition: definicaoCanonica("fazenda-confinamento", { status: "sandbox" }),
        trainingConfig: treinamento(),
        origin: "canonical_override",
      });
      expect((await store.deleteAgente(m.fazA.id, "fazenda-confinamento")).modo).toBe("tombstone");
      expect((await store.listAgentesEfetivos(m.fazA.id)).ocultos).toEqual(["fazenda-confinamento", "fazenda-pastagem-solo"]);

      const restaurado = await store.upsertAgente(m.fazA.id, {
        definition: definicaoCanonica("fazenda-pastagem-solo", { status: "sandbox" }),
        origin: "canonical_override",
      });
      expect(restaurado).toMatchObject({ deletedAt: null, status: "sandbox" });
      expect(await store.listAgentesEfetivos(m.fazA.id)).toMatchObject({
        registros: [{ agentId: "fazenda-pastagem-solo" }],
        ocultos: ["fazenda-confinamento"],
      });
      const logs = await store.listAuditLogs(m.fazA.id, { eventType: "agente.excluido" });
      expect(logs.map((l) => l.payload.modo)).toEqual(["tombstone", "tombstone"]);
    });

    it("custom/arquiteto: hard delete; Diretor com subordinados vigentes => CONFLITO", async () => {
      await store.upsertAgente(m.fazA.id, {
        definition: definicaoCustom("dir-sanidade", { tier: 1, parentDirectorId: "orquestrador" }),
        origin: "custom",
      });
      await store.upsertAgente(m.fazA.id, {
        definition: definicaoCustom("sanidade-vacinas", { parentDirectorId: "dir-sanidade" }),
        origin: "custom",
      });
      const arquiteto = await store.createAgenteDinamico(m.fazA.id, {
        definition: definicaoCustom("fazenda-brinco", { status: "ativo" }),
      });
      expect(arquiteto).toMatchObject({ origin: "architect_sandbox", status: "sandbox", deletedAt: null });
      expect(arquiteto.trainingConfig).toEqual(emptyTrainingConfig());

      await expectGovErr(store.deleteAgente(m.fazA.id, "dir-sanidade"), "CONFLITO");
      // Diretor canônico com subagente customizado vigente também é protegido.
      await expectGovErr(
        store.deleteAgente(m.fazA.id, "dir-negocios-pecuaria", {
          canonicalSnapshot: definicaoCanonica("dir-negocios-pecuaria", { tier: 1, front: "cliente", parentDirectorId: "orquestrador" }),
        }),
        "CONFLITO",
      );
      expect(await store.deleteAgente(m.fazA.id, "sanidade-vacinas")).toEqual({ agentId: "sanidade-vacinas", modo: "hard_delete" });
      expect(await store.deleteAgente(m.fazA.id, "dir-sanidade")).toEqual({ agentId: "dir-sanidade", modo: "hard_delete" });
      expect((await store.deleteAgente(m.fazA.id, "fazenda-brinco")).modo).toBe("hard_delete");
      await expectGovErr(store.deleteAgente(m.fazA.id, "fazenda-brinco"), "NAO_ENCONTRADO");
      expect(await store.getAgente(m.fazA.id, "dir-sanidade", { incluirExcluidos: true })).toBeNull();
      expect(await store.listAgentesEfetivos(m.fazA.id)).toEqual({ registros: [], ocultos: [] });
    });

    it("isolamento: nenhum método novo enxerga ou altera agentes de outra Organização", async () => {
      await store.upsertAgente(m.fazB.id, {
        definition: definicaoCustom("fazenda-sanidade-lote"),
        trainingConfig: treinamento(),
        origin: "custom",
      });
      await store.deleteAgente(m.fazB.id, "fazenda-pastagem-solo", { canonicalSnapshot: definicaoCanonica("fazenda-pastagem-solo") });
      expect(await store.getAgente(m.fazA.id, "fazenda-sanidade-lote")).toBeNull();
      expect(await store.getAgente(m.fazA.id, "fazenda-pastagem-solo", { incluirExcluidos: true })).toBeNull();
      expect(await store.listAgentesEfetivos(m.fazA.id)).toEqual({ registros: [], ocultos: [] });
      await expectGovErr(
        store.updateAgente(m.fazA.id, "fazenda-sanidade-lote", { definition: { nome: "Invasão" } }),
        "NAO_ENCONTRADO",
      );
      await expectGovErr(store.deleteAgente(m.fazA.id, "fazenda-sanidade-lote"), "NAO_ENCONTRADO");
      await expectGovErr(
        store.cloneAgente(m.fazA.id, {
          sourceAgentId: "fazenda-sanidade-lote",
          novoAgentId: "copia-de-b",
          novoNome: "Cópia de B",
        }),
        "NAO_ENCONTRADO",
      );
      // Aprovador Nível 4 de B não publica em A.
      await expectGovErr(
        store.upsertAgente(m.fazA.id, {
          definition: definicaoCustom("fazenda-sanidade-lote", { status: "ativo" }),
          origin: "custom",
          aprovador: m.n4B,
        }),
        "NAO_AUTORIZADO",
      );
      // Mesmo agentId pode existir em A sem conflitar com B.
      await store.upsertAgente(m.fazA.id, { definition: definicaoCustom("fazenda-sanidade-lote"), origin: "custom" });
      expect((await store.getAgente(m.fazB.id, "fazenda-sanidade-lote"))!.trainingConfig).toEqual(treinamento());
      expect((await store.getAgente(m.fazA.id, "fazenda-sanidade-lote"))!.trainingConfig).toEqual(emptyTrainingConfig());
      expect((await store.listAgentesEfetivos(m.fazB.id)).ocultos).toEqual(["fazenda-pastagem-solo"]);
      expect(
        (await store.listAuditLogs(m.fazA.id)).every((l) => l.organizationId === m.fazA.id),
      ).toBe(true);
    });
  });

  describe(`${nome} — Agent Studio: POPs versionados`, () => {
    let store: GovernanceStore;
    let m: Mundo;
    beforeEach(async () => {
      store = obterStore();
      m = await semear(store);
    });

    it("gera versões 1..3, mantém uma única ativa e lista o histórico (mais recente primeiro)", async () => {
      const v1 = await store.createSkillDinamica(m.fazA.id, {
        frontmatter: frontmatter("leitura-cocho"),
        instructions: INSTR,
        criadoPor: m.gestorA.id,
        notaVersao: "Versão inicial",
      });
      expect(v1).toMatchObject({ versao: 1, status: "sandbox", criadoPor: m.gestorA.id, notaVersao: "Versão inicial", deletedAt: null });

      await expectGovErr(
        store.updateSkillDinamica(m.fazA.id, "leitura-cocho", { status: "ativo", aprovador: m.n2A }),
        "NIVEL_INSUFICIENTE",
      );
      await expectGovErr(store.updateSkillDinamica(m.fazA.id, "leitura-cocho", { status: "ativo" }), "NIVEL_INSUFICIENTE");
      const v2 = await store.updateSkillDinamica(m.fazA.id, "leitura-cocho", {
        instructions: `${INSTR} Registrar sobra acima de 5%.`,
        status: "ativo",
        aprovador: m.n4A,
        notaVersao: "Inclui sobra",
      });
      expect(v2).toMatchObject({ versao: 2, status: "ativo", notaVersao: "Inclui sobra" });
      expect(v2.frontmatter).toEqual(v1.frontmatter);

      // Status padrão = o da versão vigente (ativo) => exige aprovador; Carteira Nível 4 serve.
      await expectGovErr(
        store.updateSkillDinamica(m.fazA.id, "leitura-cocho", { frontmatter: frontmatter("leitura-cocho", undefined, "1.1.0") }),
        "NIVEL_INSUFICIENTE",
      );
      const v3 = await store.updateSkillDinamica(m.fazA.id, "leitura-cocho", {
        frontmatter: frontmatter("leitura-cocho", undefined, "1.1.0"),
        aprovador: m.carteiraN4A,
      });
      expect(v3).toMatchObject({ versao: 3, status: "ativo", instructions: v2.instructions });
      expect(v3.frontmatter.version).toBe("1.1.0");

      const versoes = await store.listSkillVersions(m.fazA.id, "leitura-cocho");
      expect(versoes.map((v) => [v.versao, v.status])).toEqual([
        [3, "ativo"],
        [2, "inativo"],
        [1, "sandbox"],
      ]);
      expect((await store.listSkillsDinamicas(m.fazA.id, { status: "ativo" })).map((s) => s.versao)).toEqual([3]);

      await expectGovErr(
        store.updateSkillDinamica(m.fazA.id, "leitura-cocho", {
          frontmatter: frontmatter("outro-nome"),
          aprovador: m.n4A,
        }),
        "ENTRADA_INVALIDA",
      );
      await expectGovErr(store.updateSkillDinamica(m.fazA.id, "nao-existe", { instructions: INSTR }), "NAO_ENCONTRADO");
      const logs = await store.listAuditLogs(m.fazA.id, { eventType: "skill_dinamica.versionada" });
      expect(logs.map((l) => l.payload.versao)).toEqual([3, 2]);
    });

    it("createSkillDinamica 'ativo' exige Nível 4 e desativa a versão ativa anterior", async () => {
      await expectGovErr(
        store.createSkillDinamica(m.fazA.id, { frontmatter: frontmatter("leitura-cocho"), instructions: INSTR, status: "ativo" }),
        "NIVEL_INSUFICIENTE",
      );
      const a1 = await store.createSkillDinamica(m.fazA.id, {
        frontmatter: frontmatter("leitura-cocho"),
        instructions: INSTR,
        status: "ativo",
        aprovador: m.n4A,
      });
      const a2 = await store.createSkillDinamica(m.fazA.id, {
        frontmatter: frontmatter("leitura-cocho"),
        instructions: INSTR,
        status: "ativo",
        aprovador: m.n4A,
      });
      expect([a1.versao, a2.versao]).toEqual([1, 2]);
      const versoes = await store.listSkillVersions(m.fazA.id, "leitura-cocho");
      expect(versoes.map((v) => v.status)).toEqual(["ativo", "inativo"]);
    });

    it("exclusão é soft-delete de todas as versões; recriar continua a numeração", async () => {
      await store.createSkillDinamica(m.fazA.id, { frontmatter: frontmatter("leitura-cocho"), instructions: INSTR });
      await store.updateSkillDinamica(m.fazA.id, "leitura-cocho", { status: "ativo", aprovador: m.n4A });
      await store.createSkillDinamica(m.fazA.id, { frontmatter: frontmatter("outro-pop", "fazenda-recria-suplementacao"), instructions: INSTR });

      expect(await store.deleteSkillDinamica(m.fazA.id, "leitura-cocho", { atorUserId: m.diretorA.id })).toEqual({
        skillName: "leitura-cocho",
        versoesAfetadas: 2,
      });
      await expectGovErr(store.deleteSkillDinamica(m.fazA.id, "leitura-cocho"), "NAO_ENCONTRADO");
      await expectGovErr(store.updateSkillDinamica(m.fazA.id, "leitura-cocho", { instructions: INSTR }), "NAO_ENCONTRADO");
      expect((await store.listSkillsDinamicas(m.fazA.id)).map((s) => s.skillName)).toEqual(["outro-pop"]);
      const historico = await store.listSkillVersions(m.fazA.id, "leitura-cocho");
      expect(historico.map((v) => [v.versao, v.status, v.deletedAt !== null])).toEqual([
        [2, "inativo", true],
        [1, "inativo", true],
      ]);
      await expectGovErr(store.definirStatusSkillDinamica(m.fazA.id, historico[0]!.id, "sandbox"), "NAO_ENCONTRADO");

      const v3 = await store.createSkillDinamica(m.fazA.id, { frontmatter: frontmatter("leitura-cocho"), instructions: INSTR });
      expect(v3).toMatchObject({ versao: 3, status: "sandbox", deletedAt: null });
      const v4 = await store.updateSkillDinamica(m.fazA.id, "leitura-cocho", { notaVersao: "Após recriação" });
      expect(v4.versao).toBe(4);
      expect((await store.listSkillVersions(m.fazA.id, "leitura-cocho")).map((v) => v.versao)).toEqual([4, 3, 2, 1]);
      expect((await store.listSkillsDinamicas(m.fazA.id, { agentId: "fazenda-confinamento" })).map((s) => s.versao)).toEqual([
        3, 4,
      ]);
      expect((await store.listAuditLogs(m.fazA.id, { eventType: "skill_dinamica.excluida" })).length).toBe(1);
    });

    it("isolamento: POPs e versões de outra Organização são invisíveis e intocáveis", async () => {
      await store.createSkillDinamica(m.fazB.id, { frontmatter: frontmatter("leitura-cocho"), instructions: INSTR });
      expect(await store.listSkillVersions(m.fazA.id, "leitura-cocho")).toEqual([]);
      await expectGovErr(store.updateSkillDinamica(m.fazA.id, "leitura-cocho", { instructions: INSTR }), "NAO_ENCONTRADO");
      await expectGovErr(store.deleteSkillDinamica(m.fazA.id, "leitura-cocho"), "NAO_ENCONTRADO");
      // Numeração é por Organização.
      const a1 = await store.createSkillDinamica(m.fazA.id, { frontmatter: frontmatter("leitura-cocho"), instructions: INSTR });
      expect(a1.versao).toBe(1);
      expect((await store.listSkillVersions(m.fazB.id, "leitura-cocho")).map((v) => v.versao)).toEqual([1]);
      expect((await store.deleteSkillDinamica(m.fazA.id, "leitura-cocho")).versoesAfetadas).toBe(1);
      expect((await store.listSkillsDinamicas(m.fazB.id)).length).toBe(1);
    });
  });
}

contratoAgentStudio("InMemoryGovernanceStore", () => new InMemoryGovernanceStore({ vaultKey: KEY_HEX }));

describe("migration 0002 — arquivo presente", () => {
  it("existe ao lado de 0001", () => {
    expect(existsSync(new URL("../../drizzle/0002_agent_studio_crud.sql", import.meta.url))).toBe(true);
    expect(existsSync(new URL("../../drizzle/0001_initial_governance_rls.sql", import.meta.url))).toBe(true);
  });
});

// ===========================================================================
// Integração opcional com Postgres real (GOVERNANCE_DB_TEST_URL) — banco descartável.
// ===========================================================================
const PG_URL = process.env.GOVERNANCE_DB_TEST_URL;

describe.skipIf(!PG_URL)("PostgresGovernanceStore — Agent Studio (Postgres real)", () => {
  let pool: pg.Pool;
  let store: PostgresGovernanceStore;

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: PG_URL });
    const client = await pool.connect();
    try {
      await runMigrations(client);
    } finally {
      client.release();
    }
    store = new PostgresGovernanceStore({ pool, vaultKey: KEY_HEX, cadastroInicial: true });
  });

  afterAll(async () => {
    await pool?.end();
  });

  it("0002 aplicada: novas colunas existem e RLS segue ENABLE + FORCE", async () => {
    const { rows } = await pool.query<{ table_name: string; column_name: string }>(
      `select table_name, column_name from information_schema.columns
       where table_schema = 'public' and table_name in ('agentes_dinamicos', 'skills_dinamicas')
         and column_name in ('training_config', 'origin', 'deleted_at', 'atualizado_em', 'atualizado_por', 'criado_por', 'nota_versao')`,
    );
    expect(rows.map((r) => `${r.table_name}.${r.column_name}`).sort()).toEqual(
      [
        "agentes_dinamicos.atualizado_em",
        "agentes_dinamicos.atualizado_por",
        "agentes_dinamicos.criado_por",
        "agentes_dinamicos.deleted_at",
        "agentes_dinamicos.origin",
        "agentes_dinamicos.training_config",
        "skills_dinamicas.criado_por",
        "skills_dinamicas.deleted_at",
        "skills_dinamicas.nota_versao",
      ].sort(),
    );
    const rls = await pool.query<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>(
      `select relname, relrowsecurity, relforcerowsecurity from pg_class
       where relnamespace = 'public'::regnamespace and relname in ('agentes_dinamicos', 'skills_dinamicas')`,
    );
    for (const r of rls.rows) expect([r.relrowsecurity, r.relforcerowsecurity]).toEqual([true, true]);
  });

  it("CHECK do banco: tombstone só para canonical_override inativo", async () => {
    const m = await semear(store);
    const rec = await store.upsertAgente(m.fazA.id, { definition: definicaoCustom("fazenda-sanidade-lote"), origin: "custom" });
    const client = await pool.connect();
    try {
      await client.query("begin");
      await client.query("set local role maxima_app");
      await client.query("select set_config('app.current_organization_id', $1, true)", [m.fazA.id]);
      await expect(
        client.query("update public.agentes_dinamicos set deleted_at = now(), status = 'inativo' where id = $1", [rec.id]),
      ).rejects.toMatchObject({ code: "23514" });
      await client.query("rollback");
    } finally {
      client.release();
    }
  });

  contratoAgentStudio("PostgresGovernanceStore", () => store);
});
