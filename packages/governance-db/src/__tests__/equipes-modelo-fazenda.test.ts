/**
 * Equipes separadas e Modelo Fazenda (migration 0008, ADR-0012) — contrato do GovernanceStore:
 * escopo das camadas, ajustes por campo, status herdado, ocultar/restaurar, POPs por camada e
 * Pedidos de Agente. Mesma suíte para InMemory e (opcionalmente) Postgres real via GOVERNANCE_DB_TEST_URL.
 */
import { randomBytes, randomInt } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { AgentDefinition, SkillPopFrontmatter } from "@maxima/shared-types";
import { GovernanceError } from "../rules.js";
import { InMemoryGovernanceStore, PostgresGovernanceStore, type GovernanceStore } from "../repository.js";
import { runMigrations } from "../migrate.js";
import type { AprovadorRef, IdentidadeAgente, OrganizacaoRecord, UsuarioRecord } from "../types.js";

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
  gestorA: UsuarioRecord;
  diretorMaxima: UsuarioRecord;
  n4Maxima: AprovadorRef;
}

async function semear(store: GovernanceStore): Promise<Mundo> {
  const s = sufixo();
  const maxima = await store.createOrganizacao({ slug: `maxima-eq-${s}`, nome: "Máxima Agronegócios", tipo: "interna" });
  const fazA = await store.createOrganizacao({ slug: `faz-a-eq-${s}`, nome: "Fazenda A", tipo: "cliente" });
  const fazB = await store.createOrganizacao({ slug: `faz-b-eq-${s}`, nome: "Fazenda B", tipo: "cliente" });
  const gestorA = await store.createUsuario(fazA.id, { nome: "Gestor A", telefoneWhatsapp: telefone() });
  const diretorMaxima = await store.createUsuario(maxima.id, { nome: "Diretor Máxima", telefoneWhatsapp: telefone() });
  const papel = await store.createPapel(maxima.id, { nome: "Diretor", nivelPermissao: 4 });
  await store.atribuirPapel(maxima.id, diretorMaxima.id, papel.id);
  return { maxima, fazA, fazB, gestorA, diretorMaxima, n4Maxima: { userId: diretorMaxima.id, organizationId: maxima.id } };
}

function definicao(id: string, extra: Partial<AgentDefinition> = {}): AgentDefinition {
  return {
    id,
    nome: `Agente ${id}`,
    tier: 2,
    front: "cliente",
    parentDirectorId: "dir-negocios-pecuaria",
    subordinateIds: [],
    descricao: "Agente de teste das equipes.",
    minNivelPermissao: 1,
    defaultModel: "anthropic/claude-sonnet-5-5",
    deterministicToolIds: [],
    requiredExternalCapabilities: [],
    skillIds: [],
    requiresCrossModelAudit: false,
    hasIrreversibleActions: false,
    status: "ativo",
    ...extra,
  };
}

const IDENT_CONFINAMENTO: IdentidadeAgente = {
  nome: "Confinamento",
  tier: 2,
  front: "cliente",
  parentDirectorId: "dir-negocios-pecuaria",
};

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

const INSTR = "Conferir a leitura de cocho do trato da manhã contra a meta do lote.";

function contratoEquipes(nome: string, obterStore: () => GovernanceStore) {
  describe(`${nome} — Equipes: camadas e Modelo Fazenda`, () => {
    let store: GovernanceStore;
    let m: Mundo;
    beforeEach(async () => {
      store = obterStore();
      m = await semear(store);
    });

    it("o Modelo Fazenda vive só na Organização interna e não se mistura com a equipe da Máxima", async () => {
      const modelo = await store.upsertAgente(m.maxima.id, {
        definition: { id: "fazenda-confinamento", descricao: "Padrão das fazendas para o confinamento." },
        identidade: IDENT_CONFINAMENTO,
        origin: "canonical_override",
        escopo: "modelo_fazenda",
        atorUserId: m.diretorMaxima.id,
      });
      expect(modelo).toMatchObject({ escopo: "modelo_fazenda", status: null, nome: "Confinamento", tier: 2 });
      const propria = await store.upsertAgente(m.maxima.id, {
        definition: { id: "fazenda-confinamento", descricao: "Registro da camada da própria Máxima." },
        identidade: IDENT_CONFINAMENTO,
        origin: "canonical_override",
      });
      expect(propria.id).not.toBe(modelo.id);
      expect((await store.listAgentesEfetivos(m.maxima.id)).registros.map((r) => r.id)).toEqual([propria.id]);
      expect((await store.listAgentesEfetivos(m.maxima.id, { escopo: "modelo_fazenda" })).registros.map((r) => r.id)).toEqual([
        modelo.id,
      ]);
      expect((await store.getAgente(m.maxima.id, "fazenda-confinamento", { escopo: "modelo_fazenda" }))!.definition).toEqual({
        id: "fazenda-confinamento",
        descricao: "Padrão das fazendas para o confinamento.",
      });

      // Numa fazenda não existe Modelo.
      await expectGovErr(
        store.upsertAgente(m.fazA.id, {
          definition: { id: "fazenda-confinamento", descricao: "Tentativa de Modelo na fazenda." },
          identidade: IDENT_CONFINAMENTO,
          origin: "canonical_override",
          escopo: "modelo_fazenda",
        }),
        "ENTRADA_INVALIDA",
      );
      await expectGovErr(
        store.createSkillDinamica(m.fazA.id, { frontmatter: frontmatter("leitura-cocho"), instructions: INSTR, escopo: "modelo_fazenda" }),
        "ENTRADA_INVALIDA",
      );
      await expectGovErr(
        store.createAgenteDinamico(m.fazA.id, { definition: definicao("fazenda-brinco"), escopo: "modelo_fazenda" }),
        "ENTRADA_INVALIDA",
      );
      await expectGovErr(
        store.upsertAgente(m.fazA.id, {
          definition: { id: "fazenda-confinamento" },
          identidade: IDENT_CONFINAMENTO,
          origin: "canonical_override",
          escopo: "outro" as never,
        }),
        "ENTRADA_INVALIDA",
      );
      const logs = await store.listAuditLogs(m.maxima.id, { eventType: "agente.criado" });
      expect(logs.map((l) => l.payload.escopo).sort()).toEqual(["modelo_fazenda", "organizacao"]);
    });

    it("ajuste grava só os campos alterados; status ausente herda sem exigir aprovação", async () => {
      await expectGovErr(
        store.upsertAgente(m.fazA.id, {
          definition: { id: "fazenda-confinamento", descricao: "Sem identidade não dá para gravar." },
          origin: "canonical_override",
        }),
        "ENTRADA_INVALIDA",
      );
      const rec = await store.upsertAgente(m.fazA.id, {
        definition: { id: "fazenda-confinamento", descricao: "Ajuste da Fazenda A.", subordinateIds: ["x"] } as never,
        identidade: IDENT_CONFINAMENTO,
        trainingConfig: { toneRules: ["Formal, sem gírias."] },
        origin: "canonical_override",
      });
      expect(rec.definition).toEqual({ id: "fazenda-confinamento", descricao: "Ajuste da Fazenda A." });
      expect(rec.trainingConfig).toEqual({ toneRules: ["Formal, sem gírias."] });
      expect(rec).toMatchObject({ status: null, aprovadoPor: null, nome: "Confinamento", front: "cliente" });

      // Status explícito `ativo` continua exigindo Nível 4.
      await expectGovErr(
        store.upsertAgente(m.fazA.id, {
          definition: { id: "fazenda-confinamento", status: "ativo" },
          identidade: IDENT_CONFINAMENTO,
          origin: "canonical_override",
        }),
        "NIVEL_INSUFICIENTE",
      );

      // updateAgente mescla os campos; `status: null` volta a herdar.
      const nome = await store.updateAgente(m.fazA.id, "fazenda-confinamento", { definition: { nome: "Confinamento A" } });
      expect(nome.definition).toEqual({ id: "fazenda-confinamento", descricao: "Ajuste da Fazenda A.", nome: "Confinamento A" });
      expect(nome.nome).toBe("Confinamento A");
      expect(nome.trainingConfig).toEqual({ toneRules: ["Formal, sem gírias."] });
      const sandbox = await store.updateAgente(m.fazA.id, "fazenda-confinamento", { status: "sandbox" });
      expect(sandbox).toMatchObject({ status: "sandbox", definition: { status: "sandbox" } });
      const herda = await store.updateAgente(m.fazA.id, "fazenda-confinamento", { status: null });
      expect(herda.status).toBeNull();
      expect(herda.definition.status).toBeUndefined();

      // Regras de identidade valem no ajuste.
      await expectGovErr(
        store.upsertAgente(m.fazA.id, {
          definition: { id: "orquestrador" },
          identidade: { nome: "Max", tier: 2, front: "cliente", parentDirectorId: null },
          origin: "canonical_override",
        }),
        "ENTRADA_INVALIDA",
      );
      await expectGovErr(
        store.upsertAgente(m.fazA.id, {
          definition: { id: "fazenda-confinamento", front: "estrutural" },
          identidade: IDENT_CONFINAMENTO,
          origin: "canonical_override",
        }),
        "ENTRADA_INVALIDA",
      );
      await expectGovErr(
        store.upsertAgente(m.fazA.id, {
          definition: {
            id: "fazenda-confinamento",
            defaultModel: "anthropic/claude-sonnet-5-5",
            auditorModel: "anthropic/claude-haiku-5-5",
          },
          identidade: IDENT_CONFINAMENTO,
          origin: "canonical_override",
        }),
        "INDEPENDENCIA_CROSS_MODEL",
      );
      // Agente criado na camada não herda status.
      await store.upsertAgente(m.fazA.id, { definition: definicao("fazenda-sanidade-lote", { status: "sandbox" }), origin: "custom" });
      await expectGovErr(store.updateAgente(m.fazA.id, "fazenda-sanidade-lote", { status: null }), "ENTRADA_INVALIDA");
    });

    it("modelo_override: só numa fazenda e só para agentes criados no Modelo", async () => {
      const ajuste = await store.upsertAgente(m.fazA.id, {
        definition: { id: "modelo-sanidade", descricao: "Ajuste da fazenda no agente do Modelo." },
        identidade: { nome: "Sanidade", tier: 2, front: "cliente", parentDirectorId: "dir-negocios-pecuaria" },
        origin: "modelo_override",
      });
      expect(ajuste).toMatchObject({ origin: "modelo_override", escopo: "organizacao", status: null });
      await expectGovErr(
        store.upsertAgente(m.maxima.id, {
          definition: { id: "modelo-sanidade" },
          identidade: { nome: "Sanidade", tier: 2, front: "interna", parentDirectorId: null },
          origin: "modelo_override",
        }),
        "ENTRADA_INVALIDA",
      );
      await expectGovErr(
        store.upsertAgente(m.fazA.id, {
          definition: { id: "fazenda-confinamento" },
          identidade: IDENT_CONFINAMENTO,
          origin: "modelo_override",
        }),
        "CONFLITO",
      );
    });

    it("ocultar herdado grava tombstone mínimo; restaurar devolve o ajuste ou remove o registro", async () => {
      // Agente do Modelo sem ajuste na fazenda.
      expect(
        await store.deleteAgente(m.fazA.id, "modelo-sanidade", { canonicalSnapshot: definicao("modelo-sanidade") }),
      ).toEqual({ agentId: "modelo-sanidade", modo: "tombstone" });
      const tomb = await store.getAgente(m.fazA.id, "modelo-sanidade", { incluirExcluidos: true });
      expect(tomb).toMatchObject({ origin: "modelo_override", status: "inativo", trainingConfig: {} });
      expect(tomb!.definition).toEqual({ id: "modelo-sanidade", status: "inativo" });
      expect((await store.listAgentesEfetivos(m.fazA.id)).ocultos).toEqual(["modelo-sanidade"]);
      await expectGovErr(store.deleteAgente(m.fazA.id, "modelo-nada"), "NAO_ENCONTRADO");
      expect(await store.restaurarAgente(m.fazA.id, "modelo-sanidade")).toEqual({ agentId: "modelo-sanidade", modo: "removido" });
      expect(await store.getAgente(m.fazA.id, "modelo-sanidade", { incluirExcluidos: true })).toBeNull();
      await expectGovErr(store.restaurarAgente(m.fazA.id, "modelo-sanidade"), "NAO_ENCONTRADO");

      // Ajuste existente: ocultar preserva o ajuste; restaurar devolve-o com status herdado.
      await store.upsertAgente(m.fazA.id, {
        definition: { id: "fazenda-confinamento", descricao: "Ajuste que deve sobreviver." },
        identidade: IDENT_CONFINAMENTO,
        trainingConfig: { systemInstructions: "Pergunte o lote antes." },
        origin: "canonical_override",
      });
      expect((await store.deleteAgente(m.fazA.id, "fazenda-confinamento")).modo).toBe("tombstone");
      expect(await store.restaurarAgente(m.fazA.id, "fazenda-confinamento", { atorUserId: m.gestorA.id })).toEqual({
        agentId: "fazenda-confinamento",
        modo: "restaurado",
      });
      const volta = await store.getAgente(m.fazA.id, "fazenda-confinamento");
      expect(volta).toMatchObject({
        deletedAt: null,
        status: null,
        atualizadoPor: m.gestorA.id,
        trainingConfig: { systemInstructions: "Pergunte o lote antes." },
      });
      expect(volta!.definition).toEqual({ id: "fazenda-confinamento", descricao: "Ajuste que deve sobreviver." });

      // Ocultar no Modelo não mexe na camada da própria Máxima.
      await store.deleteAgente(m.maxima.id, "fazenda-pastagem-solo", {
        escopo: "modelo_fazenda",
        canonicalSnapshot: definicao("fazenda-pastagem-solo"),
      });
      expect((await store.listAgentesEfetivos(m.maxima.id, { escopo: "modelo_fazenda" })).ocultos).toEqual(["fazenda-pastagem-solo"]);
      expect((await store.listAgentesEfetivos(m.maxima.id)).ocultos).toEqual([]);
      // Tombstone de agente do Modelo (não canônico) só existe numa fazenda.
      await expectGovErr(
        store.deleteAgente(m.maxima.id, "modelo-sanidade", { canonicalSnapshot: definicao("modelo-sanidade") }),
        "ENTRADA_INVALIDA",
      );
      const eventos = await store.listAuditLogs(m.fazA.id, { eventType: "agente.restaurado" });
      expect(eventos.map((e) => e.payload.modo).sort()).toEqual(["removido", "restaurado"]);
    });

    it("apagarAjusteAgente remove só o ajuste vigente da camada", async () => {
      await store.upsertAgente(m.fazA.id, {
        definition: { id: "fazenda-confinamento", descricao: "Ajuste a desfazer." },
        identidade: IDENT_CONFINAMENTO,
        origin: "canonical_override",
      });
      expect(await store.apagarAjusteAgente(m.fazA.id, "fazenda-confinamento")).toEqual({
        agentId: "fazenda-confinamento",
        removido: true,
      });
      expect(await store.apagarAjusteAgente(m.fazA.id, "fazenda-confinamento")).toEqual({
        agentId: "fazenda-confinamento",
        removido: false,
      });
      await store.upsertAgente(m.fazA.id, { definition: definicao("fazenda-sanidade-lote", { status: "sandbox" }), origin: "custom" });
      expect((await store.apagarAjusteAgente(m.fazA.id, "fazenda-sanidade-lote")).removido).toBe(false);
      expect(await store.getAgente(m.fazA.id, "fazenda-sanidade-lote")).not.toBeNull();
      await store.deleteAgente(m.fazA.id, "fazenda-pastagem-solo", { canonicalSnapshot: definicao("fazenda-pastagem-solo") });
      expect((await store.apagarAjusteAgente(m.fazA.id, "fazenda-pastagem-solo")).removido).toBe(false);
      expect((await store.listAgentesEfetivos(m.fazA.id)).ocultos).toEqual(["fazenda-pastagem-solo"]);
      expect((await store.listAuditLogs(m.fazA.id, { eventType: "agente.ajuste_removido" })).length).toBe(1);
    });

    it("POPs: numeração e versão ativa são por camada", async () => {
      const modelo = await store.createSkillDinamica(m.maxima.id, {
        frontmatter: frontmatter("leitura-cocho"),
        instructions: INSTR,
        status: "ativo",
        aprovador: m.n4Maxima,
        escopo: "modelo_fazenda",
      });
      expect(modelo).toMatchObject({ versao: 1, escopo: "modelo_fazenda", status: "ativo" });
      const v1 = await store.createSkillDinamica(m.maxima.id, { frontmatter: frontmatter("leitura-cocho"), instructions: INSTR });
      expect(v1).toMatchObject({ versao: 1, escopo: "organizacao" });
      const v2 = await store.updateSkillDinamica(m.maxima.id, "leitura-cocho", { status: "ativo", aprovador: m.n4Maxima });
      expect(v2).toMatchObject({ versao: 2, status: "ativo", escopo: "organizacao" });
      // A versão ativa do Modelo continua ativa.
      expect((await store.listSkillVersions(m.maxima.id, "leitura-cocho", { escopo: "modelo_fazenda" })).map((s) => [s.versao, s.status])).toEqual([
        [1, "ativo"],
      ]);
      expect((await store.listSkillVersions(m.maxima.id, "leitura-cocho")).map((s) => s.versao)).toEqual([2, 1]);
      expect(await store.listSkillsDinamicas(m.maxima.id, { escopo: "modelo_fazenda" })).toHaveLength(1);
      expect(await store.listSkillsDinamicas(m.maxima.id)).toHaveLength(2);
      expect((await store.deleteSkillDinamica(m.maxima.id, "leitura-cocho", { escopo: "modelo_fazenda" })).versoesAfetadas).toBe(1);
      expect(await store.listSkillsDinamicas(m.maxima.id)).toHaveLength(2);
      await expectGovErr(
        store.updateSkillDinamica(m.maxima.id, "leitura-cocho", { instructions: INSTR, escopo: "modelo_fazenda" }),
        "NAO_ENCONTRADO",
      );
    });

    it("clone: a definição efetiva informada prevalece e o clone nasce na camada pedida", async () => {
      await store.upsertAgente(m.maxima.id, {
        definition: { id: "fazenda-confinamento", descricao: "Padrão do Modelo." },
        identidade: IDENT_CONFINAMENTO,
        origin: "canonical_override",
        escopo: "modelo_fazenda",
      });
      await expectGovErr(
        store.cloneAgente(m.maxima.id, {
          sourceAgentId: "fazenda-confinamento",
          novoAgentId: "confinamento-premium",
          novoNome: "Confinamento Premium",
          escopo: "modelo_fazenda",
        }),
        "ENTRADA_INVALIDA",
      );
      const clone = await store.cloneAgente(m.maxima.id, {
        sourceAgentId: "fazenda-confinamento",
        novoAgentId: "confinamento-premium",
        novoNome: "Confinamento Premium",
        escopo: "modelo_fazenda",
        sourceDefinition: definicao("fazenda-confinamento", { descricao: "Padrão do Modelo." }),
        sourceTrainingConfig: { systemInstructions: "Herdado e copiado.", toneRules: [], antiOverflowRules: [], fewShotExamples: [], customParameters: {} },
      });
      expect(clone).toMatchObject({ escopo: "modelo_fazenda", origin: "custom", status: "sandbox" });
      expect(clone.definition).toMatchObject({ descricao: "Padrão do Modelo.", nome: "Confinamento Premium" });
      expect(clone.trainingConfig.systemInstructions).toBe("Herdado e copiado.");
      expect(await store.getAgente(m.maxima.id, "confinamento-premium")).toBeNull();
      expect(await store.getAgente(m.maxima.id, "confinamento-premium", { escopo: "modelo_fazenda" })).not.toBeNull();
      await expectGovErr(
        store.cloneAgente(m.fazA.id, {
          sourceAgentId: "fazenda-confinamento",
          novoAgentId: "confinamento-premium",
          novoNome: "Confinamento Premium",
          escopo: "modelo_fazenda",
          sourceDefinition: definicao("fazenda-confinamento"),
        }),
        "ENTRADA_INVALIDA",
      );
    });
  });

  describe(`${nome} — Pedidos de Agente`, () => {
    let store: GovernanceStore;
    let m: Mundo;
    beforeEach(async () => {
      store = obterStore();
      m = await semear(store);
    });

    it("a fazenda registra; a Máxima analisa e atende ou recusa com motivo", async () => {
      const descricao = "Quero um agente que controle o calendário de vacinas do rebanho.";
      const pedido = await store.criarPedidoAgente(m.fazA.id, {
        descricao: `  ${descricao}  `,
        canal: "whatsapp_dm",
        solicitanteUsuarioId: m.gestorA.id,
        solicitanteNome: "Gestor A",
        solicitanteTelefone: m.gestorA.telefoneWhatsapp,
        chatId: `${m.gestorA.telefoneWhatsapp}@c.us`,
        sessionId: "fazenda-a",
        correlationId: "msg-123",
      });
      expect(pedido).toMatchObject({
        organizationId: m.fazA.id,
        descricao,
        status: "novo",
        motivo: null,
        agenteId: null,
        avisoStatus: null,
        correlationId: "msg-123",
      });
      await expectGovErr(store.criarPedidoAgente(m.maxima.id, { descricao, canal: "admin_web" }), "ENTRADA_INVALIDA");
      await expectGovErr(store.criarPedidoAgente(m.fazA.id, { descricao: "oi", canal: "whatsapp_dm" }), "ENTRADA_INVALIDA");
      await expectGovErr(store.criarPedidoAgente(m.fazA.id, { descricao, canal: "email" as never }), "ENTRADA_INVALIDA");

      const analise = await store.atualizarPedidoAgente(m.fazA.id, pedido.id, {
        status: "em_analise",
        atorUserId: m.diretorMaxima.id,
      });
      expect(analise).toMatchObject({ status: "em_analise", atualizadoPor: m.diretorMaxima.id });
      await expectGovErr(store.atualizarPedidoAgente(m.fazA.id, pedido.id, { status: "recusado" }), "ENTRADA_INVALIDA");
      const atendido = await store.atualizarPedidoAgente(m.fazA.id, pedido.id, {
        status: "atendido",
        agenteId: "fazenda-vacinas",
        agenteEscopo: "organizacao",
        avisoStatus: "enviado",
        avisoEm: "2026-12-18T12:00:00.000Z",
      });
      expect(atendido).toMatchObject({
        status: "atendido",
        agenteId: "fazenda-vacinas",
        agenteEscopo: "organizacao",
        avisoStatus: "enviado",
        avisoEm: "2026-12-18T12:00:00.000Z",
      });
      await expectGovErr(store.atualizarPedidoAgente(m.fazA.id, pedido.id, { status: "novo" }), "CONFLITO");

      const outro = await store.criarPedidoAgente(m.fazA.id, { descricao: "Agente para pesagem semanal.", canal: "admin_web" });
      const recusado = await store.atualizarPedidoAgente(m.fazA.id, outro.id, {
        status: "recusado",
        motivo: "Já existe o agente de pesagem; vamos ajustá-lo.",
        avisoStatus: "pendente",
      });
      expect(recusado).toMatchObject({ status: "recusado", avisoStatus: "pendente" });

      expect((await store.listPedidosAgente(m.fazA.id)).map((p) => p.id).sort()).toEqual([pedido.id, outro.id].sort());
      expect((await store.listPedidosAgente(m.fazA.id, { status: "recusado" })).map((p) => p.id)).toEqual([outro.id]);
      expect(await store.listPedidosAgente(m.fazB.id)).toEqual([]);
      expect(await store.getPedidoAgente(m.fazB.id, pedido.id)).toBeNull();
      expect(await store.getPedidoAgente(m.fazA.id, "nao-e-uuid")).toBeNull();
      await expectGovErr(store.atualizarPedidoAgente(m.fazB.id, pedido.id, { status: "em_analise" }), "NAO_ENCONTRADO");

      const logs = await store.listAuditLogs(m.fazA.id);
      expect(logs.some((l) => l.eventType === "pedido_agente.criado")).toBe(true);
      expect(logs.filter((l) => l.eventType === "pedido_agente.atualizado")).toHaveLength(3);
      expect(JSON.stringify(logs.map((l) => l.payload))).not.toContain("calendário de vacinas");
    });
  });
}

contratoEquipes("InMemoryGovernanceStore", () => new InMemoryGovernanceStore({ vaultKey: KEY_HEX }));

// ===========================================================================
// Integração opcional com Postgres real (GOVERNANCE_DB_TEST_URL) — banco descartável.
// ===========================================================================
const PG_URL = process.env.GOVERNANCE_DB_TEST_URL;

describe.skipIf(!PG_URL)("PostgresGovernanceStore — Equipes (Postgres real)", () => {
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

  it("CHECK do banco: só um ajuste herda o status; Pedido recusado exige motivo", async () => {
    const m = await semear(store);
    const rec = await store.upsertAgente(m.fazA.id, { definition: definicao("fazenda-sanidade-lote", { status: "sandbox" }), origin: "custom" });
    const pedido = await store.criarPedidoAgente(m.fazA.id, { descricao: "Agente para controle de vacinas.", canal: "admin_web" });
    const client = await pool.connect();
    try {
      await client.query("begin");
      await client.query("set local role maxima_app");
      await client.query("select set_config('app.current_organization_id', $1, true)", [m.fazA.id]);
      await client.query("savepoint s1");
      await expect(
        client.query("update public.agentes_dinamicos set status = null where id = $1", [rec.id]),
      ).rejects.toMatchObject({ code: "23514" });
      await client.query("rollback to savepoint s1");
      await expect(
        client.query("update public.solicitacoes_agente set status = 'recusado' where id = $1", [pedido.id]),
      ).rejects.toMatchObject({ code: "23514" });
      await client.query("rollback");
    } finally {
      client.release();
    }
  });

  contratoEquipes("PostgresGovernanceStore", () => store);
});
